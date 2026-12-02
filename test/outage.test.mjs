import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readAuthConfig } from '../src/auth.mjs';
import { createApp } from '../src/server.mjs';
import { readProcessConfig } from '../src/process.mjs';
import { DOWN_MESSAGE } from '../src/outage.mjs';

const KEY = 'k'.repeat(40);
const ALERT = 'https://w.example/api/w/t/jobs/run/p/f/kms/kms_service_alert';
const SEARCH = 'https://w.example/api/w/t/jobs/run_wait_result/p/f/kms/retrieve_verified_chunks';
const PIPELINE = 'https://w.example/api/w/t/jobs/run/f/f/kms/process_approved_document_pipeline';

async function start({ searchDown = false, dropboxDown = false, alertDown = false, clock = { t: Date.parse('2026-12-02T06:00:00Z') } } = {}) {
  const calls = { alerts: [] };
  const fetchImpl = async (url, options) => {
    if (url === ALERT) { calls.alerts.push(JSON.parse(options.body)); return alertDown ? new Response('no', { status: 500 }) : Response.json('job-1'); }
    if (url === SEARCH) return searchDown ? new Response('down', { status: 503 }) : Response.json({ retrieved: true, matches: [] });
    if (url.includes('dropbox')) {
      if (dropboxDown) throw Object.assign(new Error('connect ECONNREFUSED'), { name: 'TypeError' });
      if (url.endsWith('/oauth2/token')) return Response.json({ access_token: 'a', expires_in: 14400 });
      if (url.endsWith('/files/list_folder')) return Response.json({ has_more: false, entries: [] });
    }
    if (url === PIPELINE) return Response.json('job-2');
    return new Response('unexpected', { status: 500 });
  };
  const app = createApp({ base: 'https://w.example', workspace: 't', token: 't', timeoutMs: 1000, maxParallel: 2, queueWaitMs: 1000 }, {
    auth: readAuthConfig({ MCP_USERS: `asha:employee:${KEY}` }), fetchImpl, now: () => clock.t,
    dropbox: { enabled: true, appKey: 'k', appSecret: 's', refreshToken: 'r', timeoutMs: 1000 },
    processing: readProcessConfig({ WINDMILL_WEBHOOK_URL: PIPELINE, WINDMILL_WEBHOOK_TOKEN: 'x' }),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (name, args = {}) => {
    const client = new Client({ name: 't', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${KEY}` } } }));
    try { return await client.callTool({ name, arguments: args }); } finally { await client.close(); }
  };
  return { base, calls, call, clock, close: () => server.close() };
}

test('search service down: one clear message, and the BI team is alerted at most once an hour', async () => {
  const s = await start({ searchDown: true });
  try {
    const first = await s.call('search_knowledge', { question: 'Leave policy?' });
    assert.equal(first.isError, true);
    assert.equal(first.content[0].text, `${DOWN_MESSAGE} The BI team has been alerted.`);
    assert.equal(s.calls.alerts.length, 1);
    assert.equal(s.calls.alerts[0].service, 'search');
    assert.equal(s.calls.alerts[0].tool, 'search_knowledge');
    const second = await s.call('search_knowledge', { question: 'Again?' });
    assert.equal(second.content[0].text, `${DOWN_MESSAGE} The BI team has been alerted.`);
    assert.equal(s.calls.alerts.length, 1, 'no second email within the hour');
    s.clock.t += 61 * 60 * 1000;
    await s.call('search_knowledge', { question: 'Later?' });
    assert.equal(s.calls.alerts.length, 2, 'a new email after an hour');
  } finally { s.close(); }
});

test('if the alert cannot be sent, the message does not claim it was', async () => {
  const s = await start({ searchDown: true, alertDown: true });
  try {
    const result = await s.call('search_knowledge', { question: 'Leave policy?' });
    assert.equal(result.content[0].text, DOWN_MESSAGE);
  } finally { s.close(); }
});

test('Dropbox down: list, links and the upload page show the same message', async () => {
  const s = await start({ dropboxDown: true });
  try {
    assert.match((await s.call('list_documents')).content[0].text, /temporarily unavailable.*24 hours/);
    assert.match((await s.call('get_document_link', { file_name: 'x.pdf' })).content[0].text, /temporarily unavailable/);
    const link = (await s.call('upload_document', { department: 'HR' })).structuredContent.upload_link;
    const page = await fetch(`${s.base}/upload/file`, { method: 'POST', body: Buffer.from('%PDF-1.7 x'), headers: { 'X-Upload-Token': link.split('#')[1], 'X-File-Name': 'a.pdf', 'Content-Type': 'application/octet-stream' } });
    assert.equal(page.status, 503);
    assert.match((await page.json()).error, /temporarily unavailable/);
    assert.equal(s.calls.alerts.filter(a => a.service === 'dropbox').length, 1, 'one email for Dropbox');
  } finally { s.close(); }
});

test('normal answers are not outages: nothing found and bad input keep their own messages, no alert', async () => {
  const s = await start();
  try {
    const empty = await s.call('search_knowledge', { question: 'Unknown topic?' });
    assert.notEqual(empty.isError, true);
    const bad = await s.call('upload_document', { department: 'marketing' });
    assert.equal(bad.isError, true);
    assert.doesNotMatch(bad.content[0].text, /temporarily unavailable/);
    assert.equal(s.calls.alerts.length, 0);
  } finally { s.close(); }
});
