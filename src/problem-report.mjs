// report_problem: a person says a KMS answer or tool is wrong; Claude files it with the question, its answer and
// the sources, filled from the conversation. The server adds who, their level and the time, plus what the KMS
// actually returned to that person: their last 3 searches, kept in memory only for 1 hour, never logged or stored
// unless that person files a report. Saved and emailed by f/kms/kms_problem_report. At most 5 reports a person an hour.
import { z } from 'zod';
import { LEVELS } from './auth.mjs';

export const REPORT_SCRIPT = 'f/kms/kms_problem_report';
const HOUR = 3600 * 1000;
const MAX_REPORTS_PER_HOUR = 5;
const KEEP_SEARCHES = 3;
const TOOLS = ['search_knowledge', 'list_documents', 'get_document_link', 'list_departments', 'upload_document', 'get_upload_status', 'other'];

export const reportShape = {
  what_is_wrong: z.string().trim().min(1).max(1000).describe('What the person says is wrong, summarised from their own words in the conversation.'),
  question: z.string().trim().min(1).max(2000).describe('The question the person asked, taken from the conversation.'),
  answer: z.string().trim().min(1).max(6000).describe('The answer you gave to that question, copied from the conversation.'),
  sources: z.array(z.object({
    file_name: z.string().trim().min(1).max(300),
    folder: z.string().trim().max(200).optional(),
    page: z.string().trim().max(60).optional(),
  })).max(15).describe('The documents your answer used (file name, folder, page or section). Empty if none.'),
  tool: z.enum(TOOLS).optional().describe('The KMS tool involved, if one was.'),
};

export function createReporter(config, fetchImpl = fetch, now = Date.now) {
  const searches = new Map(); // person -> [{ question, at, files }]
  const sent = new Map();     // person -> [report times]

  // Called after each successful search: what the KMS returned to this person.
  function remember(viewer, question, matches) {
    if (!viewer?.name) return;
    const files = [...new Set(matches.map(m => [m.file_name, m.dropbox_path?.split('/').slice(-3, -1).join(' / ')].filter(Boolean).join(' · ')))];
    const recent = (searches.get(viewer.name) ?? []).filter(s => now() - Date.parse(s.at) < HOUR);
    recent.push({ question: String(question).slice(0, 300), at: new Date(now()).toISOString(), files });
    searches.set(viewer.name, recent.slice(-KEEP_SEARCHES));
  }

  async function report(rawInput, viewer) {
    if (!LEVELS.includes(viewer?.level)) throw new Error('Reporting a problem needs a signed-in user.');
    const input = z.object(reportShape).parse(rawInput);
    const times = (sent.get(viewer.name) ?? []).filter(t => now() - t < HOUR);
    if (times.length >= MAX_REPORTS_PER_HOUR) throw new Error('You have sent 5 reports in the last hour. Please message the BI team directly for anything more.');
    const kmsReturned = (searches.get(viewer.name) ?? []).filter(s => now() - Date.parse(s.at) < HOUR);
    const args = {
      reporter: viewer.name, level: viewer.level, at: new Date(now()).toISOString(),
      what_is_wrong: input.what_is_wrong, question: input.question, answer: input.answer,
      sources: input.sources, tool: input.tool ?? '', kms_returned: kmsReturned,
    };
    const unsent = new Error('The report could not be sent right now. Please message the BI team directly.');
    let response;
    try {
      response = await fetchImpl(`${config.base}/api/w/${encodeURIComponent(config.workspace)}/jobs/run_wait_result/p/${REPORT_SCRIPT}`, {
        method: 'POST', redirect: 'error',
        headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args), signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch { throw unsent; }
    if (!response.ok) throw unsent;
    const id = (await response.json().catch(() => ({})))?.id ?? null;
    sent.set(viewer.name, [...times, now()]);
    console.log(JSON.stringify({ event: 'problem_report', user: viewer.name, level: viewer.level, id, tool: input.tool ?? null }));
    return { reported: true, report_id: id, message: `Thanks, reported${id ? ` as #${id}` : ''}. The BI team will look at it.` };
  }

  return { remember, report };
}
