import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readAuthConfig } from '../src/auth.mjs';
import { createApp } from '../src/server.mjs';

const SESHU = 's'.repeat(40);
const ASHA = 'a'.repeat(40);
const REPORT = 'https://w.example/api/w/t/jobs/run_wait_result/p/f/kms/kms_problem_report';
const SEARCH = 'https://w.example/api/w/t/jobs/run_wait_result/p/f/kms/retrieve_verified_chunks';
const REPORT_INPUT = {
  what_is_wrong: 'The policy says 12 sick leave days, not 10',
  question: 'How many sick leave days do we get?',
  answer: 'You get 10 sick leave days a year.',
  sources: [{ file_name: 'HR_POLICY_Leave_V2.pdf', folder: 'Team / HR', page: 'page 3' }],
  tool: 'search_knowledge',
};

async function start({ reportDown = false, clock = { t: Date.parse('2026-12-02T10:10:00Z') } } = {}) {
  const calls = { reports: [] };
  let next = 11;
  const fetchImpl = async (url, options) => {
    if (url === SEARCH) return Response.json({ retrieved: true, matches: [{ text: 'Sick leave: 12 days.', score: 0.9, file_name: 'HR_POLICY_Leave_V2.pdf', dropbox_path: '/Apps/KMS-Documents (1)/Team/HR/HR_POLICY_Leave_V2.pdf' }] });
    if (url === REPORT) { calls.reports.push(JSON.parse(options.body)); return reportDown ? new Response('down', { status: 503 }) : Response.json({ id: ++next }); }
    return new Response('unexpected', { status: 500 });
  };
  const app = createApp({ base: 'https://w.example', workspace: 't', token: 't', timeoutMs: 1000, maxParallel: 2, queueWaitMs: 1000 }, {
    auth: readAuthConfig({ MCP_USERS: `seshu:employee:${SESHU},asha:leader:${ASHA}` }), fetchImpl, now: () => clock.t,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const call = async (key, name, args) => {
    const client = new Client({ name: 't', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
    try { return await client.callTool({ name, arguments: args }); } finally { await client.close(); }
  };
  return { calls, call, clock, close: () => server.close() };
}

test('a report carries question, answer and sources from Claude, and who, level, time and the KMS results from the server', async () => {
  const s = await start();
  try {
    await s.call(SESHU, 'search_knowledge', { question: 'How many sick leave days do we get?' });
    await s.call(ASHA, 'search_knowledge', { question: 'Asha private question' });
    const result = await s.call(SESHU, 'report_problem', REPORT_INPUT);
    assert.equal(result.structuredContent.report_id, 12);
    assert.equal(result.structuredContent.message, 'Thanks, reported as #12. The BI team will look at it.');
    const sent = s.calls.reports[0];
    assert.equal(sent.reporter, 'seshu');
    assert.equal(sent.level, 'employee');
    assert.equal(sent.at, '2026-12-02T10:10:00.000Z');
    assert.equal(sent.question, REPORT_INPUT.question);
    assert.equal(sent.answer, REPORT_INPUT.answer);
    assert.deepEqual(sent.sources, REPORT_INPUT.sources);
    assert.equal(sent.kms_returned.length, 1, 'only this person\'s searches');
    assert.equal(sent.kms_returned[0].question, 'How many sick leave days do we get?');
    assert.match(sent.kms_returned[0].files[0], /HR_POLICY_Leave_V2\.pdf · Team \/ HR/);
    assert.ok(!JSON.stringify(sent).includes('Asha private question'));
  } finally { s.close(); }
});

test('the person cannot set who or when; searches older than an hour are not attached', async () => {
  const s = await start();
  try {
    await s.call(SESHU, 'search_knowledge', { question: 'Old question' });
    s.clock.t += 61 * 60 * 1000;
    await s.call(SESHU, 'report_problem', { ...REPORT_INPUT, reporter: 'ceo@beforest.co', at: '2020-01-01' });
    const sent = s.calls.reports[0];
    assert.equal(sent.reporter, 'seshu');
    assert.notEqual(sent.at, '2020-01-01');
    assert.deepEqual(sent.kms_returned, []);
  } finally { s.close(); }
});

test('at most 5 reports a person an hour; others are not affected', async () => {
  const s = await start();
  try {
    for (let i = 0; i < 5; i++) assert.notEqual((await s.call(SESHU, 'report_problem', REPORT_INPUT)).isError, true);
    const sixth = await s.call(SESHU, 'report_problem', REPORT_INPUT);
    assert.equal(sixth.isError, true);
    assert.match(sixth.content[0].text, /5 reports in the last hour/);
    assert.notEqual((await s.call(ASHA, 'report_problem', REPORT_INPUT)).isError, true);
    s.clock.t += 61 * 60 * 1000;
    assert.notEqual((await s.call(SESHU, 'report_problem', REPORT_INPUT)).isError, true);
  } finally { s.close(); }
});

test('if the report cannot be sent, the person is told to message the BI team', async () => {
  const s = await start({ reportDown: true });
  try {
    const result = await s.call(SESHU, 'report_problem', REPORT_INPUT);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /could not be sent right now.*BI team/);
  } finally { s.close(); }
});

test('question, answer and what is wrong are required, so Claude must fill them', async () => {
  const s = await start();
  try {
    const missing = await s.call(SESHU, 'report_problem', { what_is_wrong: 'Wrong', sources: [] });
    assert.equal(missing.isError, true);
    assert.equal(s.calls.reports.length, 0);
  } finally { s.close(); }
});
