// "What happened to my upload?" Each upload is noted (who, file, folder, indexing job) in Windmill's kms_uploads,
// and get_upload_status shows a person only their own recent uploads with the state of indexing.
// Writing the note never affects the upload: it runs after the upload has answered, and failures are only logged.
import { down } from './outage.mjs';

export const RECORD_SCRIPT = 'f/kms/kms_upload_record';
export const MINE_SCRIPT = 'f/kms/kms_my_uploads';

export function createUploadStatus(config, fetchImpl = fetch) {
  const url = (kind, script) => `${config.base}/api/w/${encodeURIComponent(config.workspace)}/jobs/${kind}/p/${script}`;
  const post = (kind, script, args, timeoutMs) => fetchImpl(url(kind, script), {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(timeoutMs),
  });

  // Fire and forget: queue the note in Windmill and return.
  function record(caller, result) {
    const args = {
      uploader: caller.name, file_name: result.file_name, folder: `${result.level} / ${result.department}`,
      dropbox_path: result.dropbox_destination, job_id: result.job_id ?? null,
    };
    return post('run', RECORD_SCRIPT, args, 10000)
      .then(response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); })
      .catch(error => console.log(JSON.stringify({ event: 'upload_record_failed', user: caller.name, file_name: result.file_name, error: error.message })));
  }

  async function mine(viewer) {
    if (!viewer?.name) throw new Error('Checking uploads needs a signed-in user.');
    let response;
    try { response = await post('run_wait_result', MINE_SCRIPT, { uploader: viewer.name, hours: 24, limit: 5 }, config.timeoutMs); }
    catch { throw down('upload_status', 'Upload status script did not answer.'); }
    if (!response.ok) throw down('upload_status', 'Upload status script did not answer.');
    const data = await response.json();
    const uploads = Array.isArray(data?.uploads) ? data.uploads : [];
    console.log(JSON.stringify({ event: 'upload_status', user: viewer.name, returned: uploads.length }));
    return {
      uploads: uploads.map(u => ({ file_name: u.file_name, folder: u.folder, uploaded_at: u.uploaded_at, status: u.status, detail: u.detail })),
      note: uploads.length ? 'Your own uploads from the last 24 hours (newest 5), newest first.' : 'No uploads from you in the last 24 hours.',
    };
  }

  return { record, mine };
}
