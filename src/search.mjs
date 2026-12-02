import { down } from './outage.mjs';
import { z } from 'zod';
import { LEVELS } from './auth.mjs';

export const inputShape = {
  question: z.string().trim().min(1).max(8000).describe('Question to search for in the Beforest knowledge base.'),
  department: z.string().trim().min(1).max(200).optional().describe('Optional exact department filter; this is not an access-control boundary.'),
  limit: z.number().int().min(1).max(20).default(5),
};
const inputSchema = z.object(inputShape).strict();
const matchSchema = z.object({
  text: z.string(), score: z.number().finite().optional(),
  file_name: z.string().nullable().optional(), dropbox_path: z.string().nullable().optional(),
  page_number: z.union([z.string(), z.number()]).nullable().optional(),
  section: z.string().nullable().optional(),
  min_role: z.string().nullable().optional(),
});
// The V1 check's note: how many passages the search returned and how many passed the score cut-off.
const verificationSchema = z.object({
  min_score: z.number().optional(), returned_by_search: z.number().int().nonnegative().optional(),
  kept: z.number().int().nonnegative().optional(), dropped: z.number().int().nonnegative().optional(),
}).partial();
const resultSchema = z.object({
  retrieved: z.boolean(), matches: z.array(matchSchema),
  document_count: z.number().int().nonnegative().optional(),
  verification: verificationSchema.optional(),
});
// V1 verification layer: runs f/kms/retrieve_qdrant_chunks unchanged, then keeps only passages
// scoring at least f/kms/KMS_MIN_SCORE (0.65), so off-topic passages never reach the answer.
export const SEARCH_SCRIPT = 'f/kms/retrieve_verified_chunks';

export function readConfig(env = process.env) {
  const base = env.WINDMILL_BASE_URL?.trim();
  const workspace = env.WINDMILL_WORKSPACE?.trim();
  const token = env.WINDMILL_TOKEN?.trim();
  if (!base || !workspace || !token) throw new Error('Set WINDMILL_BASE_URL, WINDMILL_WORKSPACE and WINDMILL_TOKEN.');
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid Windmill base URL.');
  const timeoutMs = Number(env.WINDMILL_TIMEOUT_MS || 30000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120000) throw new Error('Invalid Windmill timeout.');
  // Waiting line: at most this many searches inside Windmill at once; the rest wait here, up to queueWaitMs.
  const maxParallel = Number(env.KMS_MAX_PARALLEL_SEARCHES || 2);
  if (!Number.isInteger(maxParallel) || maxParallel < 1 || maxParallel > 50) throw new Error('Invalid KMS_MAX_PARALLEL_SEARCHES.');
  const queueWaitMs = Number(env.KMS_SEARCH_QUEUE_WAIT_MS || 20000);
  if (!Number.isInteger(queueWaitMs) || queueWaitMs < 0 || queueWaitMs > 120000) throw new Error('Invalid KMS_SEARCH_QUEUE_WAIT_MS.');
  return { base: base.replace(/\/+$/, ''), workspace, token, timeoutMs, maxParallel, queueWaitMs };
}

// Dropbox level folders (any depth) -> level. Folder names are matched case-insensitively.
const FOLDER_LEVELS = { 'office of the ceo': 'oceo', leadership: 'leader', confidential: 'leader', team: 'employee' };

// A passage's level is the stricter of its stored min_role and its Dropbox folder.
// Anything without a recognised level is treated as oceo, so new or misfiled documents start closed.
export function passageLevel(match) {
  const folder = (match.dropbox_path || '').split('/').map(part => FOLDER_LEVELS[part.trim().toLowerCase()]).find(Boolean);
  const stored = LEVELS.includes(match.min_role) ? match.min_role : undefined;
  if (!folder && !stored) return 'oceo';
  return LEVELS[Math.max(LEVELS.indexOf(folder ?? 'employee'), LEVELS.indexOf(stored ?? 'employee'))];
}

// The waiting line. Only `max` searches go to Windmill at the same time, so the KMS workers never jam
// (each search holds 2 Windmill workers: the V1 check and the search it waits for). Others wait their turn,
// first come first served; anyone still waiting after `waitMs` is told the KMS is busy.
// It only decides WHEN a search is sent; what is searched and returned is unchanged.
export function createLine(max = 2, waitMs = 20000) {
  let running = 0;
  const waiting = [];
  const release = () => {
    const next = waiting.shift();
    if (next) { clearTimeout(next.timer); next.resolve(); } else running--;
  };
  const enter = () => {
    if (running < max) { running++; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const entry = { resolve };
      entry.timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(entry), 1);
        reject(new Error('The KMS is busy right now. Please try again in a minute.'));
      }, waitMs);
      waiting.push(entry);
    });
  };
  return {
    async run(task) {
      const queuedAt = Date.now();
      await enter();
      const waitedMs = Date.now() - queuedAt;
      try { return { value: await task(), waitedMs }; } finally { release(); }
    },
    get running() { return running; },
    get waiting() { return waiting.length; },
  };
}

export function createSearch(config, fetchImpl = fetch, line = createLine(config.maxParallel, config.queueWaitMs)) {
  return async (rawInput, viewer) => {
    if (!LEVELS.includes(viewer?.level)) throw new Error('Knowledge search needs a signed-in user.');
    const input = inputSchema.parse(rawInput);
    const full = viewer.level === 'oceo';
    // Ask for more than needed when some passages may be filtered out below.
    // role lets the search filter by level before any passage leaves Windmill.
    const upstream = { ...(full ? input : { ...input, limit: Math.min(20, input.limit * 4) }), role: viewer.level };
    const waitingAhead = line.waiting;
    const { value: data, waitedMs } = await line.run(async () => {
    let response;
    try {
      response = await fetchImpl(`${config.base}/api/w/${encodeURIComponent(config.workspace)}/jobs/run_wait_result/p/${SEARCH_SCRIPT}`, {
        method: 'POST', redirect: 'error',
        headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(upstream), signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (error) {
      if (['TimeoutError', 'AbortError'].includes(error.name)) throw down('search', 'Knowledge search timed out. Please try again.');
      throw down('search', 'Knowledge search is unavailable. Please try again later.');
    }
    if (!response.ok) throw down('search', `Knowledge search failed (HTTP ${response.status}).`);
    try { return resultSchema.parse(await response.json()); }
    catch { throw down('search', 'Knowledge search returned an unexpected response.'); }
    });
    const allowed = data.matches.filter(match => LEVELS.indexOf(passageLevel(match)) <= LEVELS.indexOf(viewer.level));
    const sent = allowed.slice(0, input.limit);
    const scores = sent.map(match => match.score).filter(score => typeof score === 'number');
    // Scores stay in the log (and in Windmill) for us; they are not sent to Claude, so people never see them.
    console.log(JSON.stringify({ event: 'search', user: viewer.name, level: viewer.level, returned: sent.length, hidden: data.matches.length - allowed.length, v1_kept: data.verification?.kept ?? null, v1_dropped: data.verification?.dropped ?? null, top_score: scores.length ? Math.max(...scores) : null, lowest_score: scores.length ? Math.min(...scores) : null, waited_ms: waitedMs, waiting_ahead: waitingAhead }));
    return {
      question: input.question, department: input.department ?? null,
      // Total document count is only shown to full access; it says how much exists beyond a person's level.
      retrieved: data.retrieved, document_count: full ? data.document_count ?? null : null,
      // Best match first (Windmill orders by score); the score itself is not sent.
      matches: sent.map((match) => ({
        text: match.text, file_name: match.file_name ?? null,
        dropbox_path: match.dropbox_path ?? null, page_number: match.page_number ?? null, section: match.section ?? null,
      })),
    };
  };
}
