// Usage per person, for the pilot dashboard: after each tool call by a Zoho-signed-in person (an email), one event:
// who, which tool, OK or failed, time taken, and for searches how many passages came back. Never the question.
// Events are sent to Windmill (f/kms/kms_usage_record -> Postgres kms_usage) in batches, once a minute,
// after the answer has gone out, so tool calls are never slowed. A failed send is logged and dropped.
export const USAGE_SCRIPT = 'f/kms/kms_usage_record';
const FLUSH_MS = 60 * 1000;
const MAX_BUFFER = 500;

export function createUsage(config, fetchImpl = fetch, now = Date.now, { flushMs = FLUSH_MS } = {}) {
  let buffer = [];
  let timer;

  async function flush() {
    timer = undefined;
    if (!buffer.length) return;
    const events = buffer; buffer = [];
    try {
      const response = await fetchImpl(`${config.base}/api/w/${encodeURIComponent(config.workspace)}/jobs/run/p/${USAGE_SCRIPT}`, {
        method: 'POST', redirect: 'error',
        headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ events }), signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      console.log(JSON.stringify({ event: 'usage_record_failed', events: events.length, error: error.message }));
    }
  }

  // Only people signed in with Zoho (their name is an email); app keys and local use are not recorded.
  function record(viewer, tool, ok, ms, found = null) {
    if (!viewer?.name || !viewer.name.includes('@')) return;
    if (buffer.length >= MAX_BUFFER) return;
    buffer.push({ email: viewer.name.toLowerCase(), level: viewer.level, tool, ok: Boolean(ok), ms: Math.round(ms), found, at: new Date(now()).toISOString() });
    if (!timer) { timer = setTimeout(() => { void flush(); }, flushMs); timer.unref?.(); }
  }

  // Wraps a tool handler: times it and records the outcome after it returns.
  function track(viewer, tool, handler) {
    return async (...args) => {
      const started = now();
      const result = await handler(...args);
      const found = tool === 'search_knowledge' && !result?.isError ? (result?.structuredContent?.matches?.length ?? 0) : null;
      record(viewer, tool, !result?.isError, now() - started, found);
      return result;
    };
  }

  return { record, track, flush };
}
