import test from 'node:test';
import assert from 'node:assert/strict';
import { createUsage } from '../src/usage.mjs';

const USAGE = 'https://w.example/api/w/t/jobs/run/p/f/kms/kms_usage_record';
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));

test('records who, which tool, OK or failed, time and search result count; only Zoho sign-ins (emails); never the question', async () => {
  const sent = [];
  const usage = createUsage({ base: 'https://w.example', workspace: 't', token: 't' }, async (url, options) => { sent.push({ url, body: JSON.parse(options.body) }); return Response.json('job'); }, Date.now, { flushMs: 20 });
  const ravi = { name: 'Ravi@Beforest.co', level: 'employee' };
  const search = usage.track(ravi, 'search_knowledge', async () => ({ structuredContent: { matches: [{}, {}] } }));
  await search({ question: 'Secret salary question' });
  await usage.track(ravi, 'search_knowledge', async () => ({ isError: true }))({ question: 'x' });
  await usage.track(ravi, 'list_documents', async () => ({ structuredContent: {} }))({});
  await usage.track({ name: 'appkey', level: 'oceo' }, 'search_knowledge', async () => ({}))({ question: 'y' });
  await settle(80);
  assert.equal(sent.length, 1, 'one batch');
  assert.equal(sent[0].url, USAGE);
  assert.deepEqual(sent[0].body.events.map(e => [e.email, e.tool, e.ok, e.found]), [
    ['ravi@beforest.co', 'search_knowledge', true, 2], ['ravi@beforest.co', 'search_knowledge', false, null], ['ravi@beforest.co', 'list_documents', true, null],
  ]);
  assert.ok(!JSON.stringify(sent).includes('salary'), 'never the question');
});

test('a failed send is dropped and logged, never breaking anything', async () => {
  const usage = createUsage({ base: 'https://w.example', workspace: 't', token: 't' }, async () => { throw new Error('down'); }, Date.now, { flushMs: 10 });
  const tracked = usage.track({ name: 'a@beforest.co', level: 'employee' }, 'list_documents', async () => ({ content: [] }));
  assert.deepEqual(await tracked({}), { content: [] }, 'the tool result is returned unchanged');
  await usage.flush();
});
