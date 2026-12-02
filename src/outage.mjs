// When the KMS server is running but a service behind it is down (Windmill search, Dropbox, upload status),
// every tool answers with one clear message instead of a technical error, and the BI team is emailed
// (f/kms/kms_service_alert, at most once per service per hour). Normal answers ("nothing found", a wrong
// department, a file too large, an expired link) are not outages and keep their own messages.
export const ALERT_SCRIPT = 'f/kms/kms_service_alert';
export const DOWN_MESSAGE = 'The KMS is temporarily unavailable because one of its services is down. Please try again after 24 hours.';
const ALERTED = ' The BI team has been alerted.';
const HOUR = 3600 * 1000;

// Marks an error as "a service is down". `service`: 'search' | 'dropbox' | 'upload_status'.
export const down = (service, message) => Object.assign(new Error(message), { outage: service });

export function createOutage(config, fetchImpl = fetch, now = Date.now) {
  const lastAlert = new Map(); // service -> time of the last alert sent

  async function alert(service, reason, tool) {
    const response = await fetchImpl(`${config.base}/api/w/${encodeURIComponent(config.workspace)}/jobs/run/p/${ALERT_SCRIPT}`, {
      method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ service, reason, tool, at: new Date(now()).toISOString() }), signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  }

  // Returns the message to show. Says "alerted" only when an alert went out (now or within the last hour).
  async function report(error, tool) {
    const service = error.outage;
    const last = lastAlert.get(service);
    let alerted = last !== undefined && now() - last < HOUR;
    if (!alerted) {
      try { await alert(service, error.message, tool); lastAlert.set(service, now()); alerted = true; }
      catch (alertError) { console.log(JSON.stringify({ event: 'outage_alert_failed', service, error: alertError.message })); }
    }
    console.log(JSON.stringify({ event: 'outage', service, tool, reason: error.message, alerted }));
    return DOWN_MESSAGE + (alerted ? ALERTED : '');
  }

  // For tool handlers and pages: the outage message for outages, the error's own message otherwise.
  async function messageFor(error, tool) {
    return error?.outage ? report(error, tool) : error.message;
  }

  return { messageFor };
}
