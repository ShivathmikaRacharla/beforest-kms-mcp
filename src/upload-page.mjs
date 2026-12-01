// The upload page: shows where the file will go, then one file picker (click or drop).
// No inline script (strict CSP); all text is set with textContent. The server calls are unchanged:
// GET /upload/check and POST /upload/file with the X-Upload-Token header.
export const FONT_ORIGIN = 'https://files.ops.beforest.co';

export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Add to Beforest KMS</title>
<style>
@font-face{font-family:"ABC Arizona Flare";src:url(${FONT_ORIGIN}/fonts_beforest_arizona/ABCArizonaFlare-Light.e9c1597c.woff2) format("woff2");font-weight:300}
@font-face{font-family:"ABC Arizona Flare";src:url(${FONT_ORIGIN}/fonts_beforest_arizona/ABCArizonaFlare-Regular.cbcc518c.woff2) format("woff2");font-weight:400}
@font-face{font-family:"ABC Arizona Flare";src:url(${FONT_ORIGIN}/fonts_beforest_arizona/ABCArizonaFlare-Medium.7ce0f1db.woff2) format("woff2");font-weight:500}
:root { --bg:#fdfbf7; --card:#ffffff; --fg:#000000; --muted:#51514d; --line:#e7e4df;
  --green:#344736; --green-mid:#415c43; --green-soft:#b8dc99; --red:#86312b; --red-soft:#ff774a; }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:400 16px/1.55 "ABC Arizona Flare",Georgia,serif; }
main { max-width:560px; margin:0 auto; padding:48px 16px 56px; }
.label { font-weight:500; font-size:.72rem; letter-spacing:.16em; text-transform:uppercase; color:var(--muted); margin:0 0 10px; }
h1 { font-weight:400; font-size:2rem; line-height:1.1; margin:0 0 6px; }
.lede { font-weight:300; color:var(--muted); margin:0 0 28px; }
.steps { display:flex; gap:0; margin:0 0 20px; padding:0; list-style:none; border:1px solid var(--line); background:var(--card); }
.steps li { flex:1; padding:10px 12px; font-weight:500; font-size:.7rem; letter-spacing:.14em; text-transform:uppercase; color:var(--muted); border-right:1px solid var(--line); }
.steps li:last-child { border-right:0; }
.steps li span { display:block; font-weight:300; font-size:.72rem; letter-spacing:0; text-transform:none; margin-top:2px; }
.steps li.on { background:var(--green); color:var(--green-soft); }
.steps li.on span { color:#fdfbf7; }
.steps li.done { color:var(--green-mid); }
.dest { background:var(--green); color:#fdfbf7; padding:18px 20px; display:grid; grid-template-columns:auto 1fr; gap:8px 18px; margin:0; }
.dest dt { font-weight:500; font-size:.7rem; letter-spacing:.14em; text-transform:uppercase; color:var(--green-soft); padding-top:4px; }
.dest dd { margin:0; overflow-wrap:anywhere; }
.panel { background:var(--card); border:1px solid var(--line); border-top:0; padding:20px; display:flex; flex-direction:column; gap:14px; }
.drop { position:relative; display:flex; flex-direction:column; align-items:center; gap:4px; text-align:center; padding:34px 16px; border:1px dashed var(--green-mid); cursor:pointer; transition:background .15s; }
.drop:hover, .drop.over { background:#f4f8ef; }
.drop strong { font-weight:500; font-size:1.05rem; }
.drop small { font-weight:300; color:var(--muted); font-size:.85rem; }
.drop input { position:absolute; inset:0; opacity:0; cursor:pointer; width:100%; }
.drop input:focus-visible + strong { outline:2px solid var(--green-mid); outline-offset:4px; }
.file { display:flex; align-items:center; gap:12px; padding:12px 14px; border:1px solid var(--line); background:var(--bg); }
.badge { flex:none; min-width:46px; padding:6px 0; text-align:center; font-weight:500; font-size:.68rem; letter-spacing:.12em; background:var(--green); color:var(--green-soft); }
.file .name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.file .size { font-weight:300; color:var(--muted); font-size:.85rem; display:block; }
.clear { flex:none; font:500 .68rem/1 "ABC Arizona Flare",Georgia,serif; letter-spacing:.14em; text-transform:uppercase; background:none; border:1px solid var(--line); color:var(--muted); padding:8px 10px; cursor:pointer; }
.clear:hover { border-color:var(--muted); color:var(--fg); }
.go { font:500 .82rem/1 "ABC Arizona Flare",Georgia,serif; letter-spacing:.16em; text-transform:uppercase; padding:17px; border:0; background:var(--green); color:#fdfbf7; cursor:pointer; }
.go:hover:not(:disabled) { background:var(--green-mid); }
.go:disabled { background:var(--line); color:var(--muted); cursor:default; }
.bar { height:6px; background:var(--line); }
.bar i { display:block; height:100%; width:0; background:var(--green-mid); transition:width .2s; }
.pct { font-weight:300; font-size:.85rem; color:var(--muted); margin:-6px 0 0; }
.limits { font-weight:300; font-size:.82rem; color:var(--muted); margin:0; }
.msg { padding:18px 20px; margin:0; }
.msg h2 { font-weight:500; font-size:.72rem; letter-spacing:.16em; text-transform:uppercase; margin:0 0 6px; }
.msg p { margin:0; }
.msg p + p { margin-top:8px; font-weight:300; }
.ok { background:var(--green); color:#fdfbf7; } .ok h2 { color:var(--green-soft); }
.bad { background:var(--red); color:#fdfbf7; } .bad h2 { color:var(--red-soft); }
.foot { font-weight:300; font-size:.82rem; color:var(--muted); margin:20px 0 0; }
.loading { font-weight:300; color:var(--muted); }
[hidden] { display:none !important; }
</style>
</head>
<body>
<main>
  <p class="label">Beforest knowledge base</p>
  <h1>Add a Document</h1>
  <p class="lede">Your file is saved to the KMS and made searchable for the people who can see this folder.</p>
  <ol class="steps" id="steps">
    <li class="on" id="s1">1 · Choose<span>Pick your file</span></li>
    <li id="s2">2 · Upload<span>Saved to the KMS</span></li>
    <li id="s3">3 · Indexing<span>About 2–5 minutes</span></li>
  </ol>
  <p id="loading" class="loading">Checking your link…</p>
  <section id="form" hidden>
    <dl class="dest">
      <dt>Goes to</dt><dd id="f-folder"></dd>
      <dt>Visible to</dt><dd id="f-visible"></dd>
    </dl>
    <div class="panel">
      <label class="drop" id="drop">
        <input id="file" type="file" accept=".pdf,.docx,.pptx,.xlsx,.csv,.txt,.md" aria-label="Choose the file">
        <strong>Drop your file here</strong>
        <small>or click to choose</small>
      </label>
      <div class="file" id="chosen" hidden>
        <span class="badge" id="c-type"></span>
        <span class="name"><span id="c-name"></span><span class="size" id="c-size"></span></span>
        <button class="clear" id="clear" type="button">Change</button>
      </div>
      <p id="limits" class="limits"></p>
      <button class="go" id="send" type="button" disabled>Upload</button>
      <div class="bar" id="bar" hidden><i id="bar-fill"></i></div>
      <p class="pct" id="pct" hidden></p>
    </div>
  </section>
  <div id="result" class="msg" hidden><h2 id="r-head"></h2><p id="r-text"></p><p id="r-next" hidden></p></div>
  <p class="foot" id="foot">This private link works once. Please don't forward it.</p>
</main>
<script src="/upload/app.js"></script>
</body>
</html>`;

export const PAGE_JS = `(() => {
  const $ = id => document.getElementById(id);
  const token = location.hash.slice(1);
  const step = n => ['s1', 's2', 's3'].forEach((id, i) => { $(id).className = i + 1 < n ? 'done' : i + 1 === n ? 'on' : ''; });
  const show = (head, text, good, next) => {
    $('loading').hidden = true;
    $('r-head').textContent = head;
    $('r-text').textContent = text;
    $('r-next').textContent = next || '';
    $('r-next').hidden = !next;
    $('result').className = 'msg ' + (good ? 'ok' : 'bad');
    $('result').hidden = false;
  };
  const size = b => b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
  if (!token) return show('Link incomplete', 'This link is incomplete. Open the full link from Claude.', false);
  let limits;
  fetch('/upload/check', { headers: { 'X-Upload-Token': token }, cache: 'no-store' })
    .then(r => r.json().then(data => ({ ok: r.ok, data })))
    .then(({ ok, data }) => {
      if (!ok) return show('Link not usable', data.error || 'This link cannot be used.', false);
      limits = data;
      $('f-folder').textContent = data.folder;
      $('f-visible').textContent = data.visible_to;
      $('limits').textContent = 'PDF, Word, PowerPoint, Excel, CSV, TXT or MD · up to ' + Math.round(data.max_bytes / 1048576) + ' MB';
      const until = new Date(data.expires_at);
      if (!isNaN(until)) $('foot').textContent = 'This private link works once and expires at ' + until.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '. Please don\\'t forward it.';
      $('loading').hidden = true;
      $('form').hidden = false;
    })
    .catch(() => show('Server not reachable', 'Could not reach the KMS server. Please try again.', false));

  const picked = () => {
    const file = $('file').files[0];
    $('result').hidden = true;
    $('send').disabled = !file;
    $('chosen').hidden = !file;
    $('drop').hidden = !!file;
    if (!file) return;
    $('c-name').textContent = file.name;
    $('c-size').textContent = size(file.size);
    $('c-type').textContent = (file.name.split('.').pop() || '').slice(0, 4).toUpperCase();
    if (file.size > limits.max_bytes) { $('send').disabled = true; show('File too large', 'This file is larger than ' + Math.round(limits.max_bytes / 1048576) + ' MB.', false); }
  };
  $('file').addEventListener('change', picked);
  $('clear').addEventListener('click', () => { $('file').value = ''; picked(); });
  ['dragenter', 'dragover'].forEach(e => $('drop').addEventListener(e, ev => { ev.preventDefault(); $('drop').classList.add('over'); }));
  ['dragleave', 'drop'].forEach(e => $('drop').addEventListener(e, () => $('drop').classList.remove('over')));
  $('drop').addEventListener('drop', ev => {
    ev.preventDefault();
    if (!ev.dataTransfer || !ev.dataTransfer.files.length) return;
    const list = new DataTransfer();
    list.items.add(ev.dataTransfer.files[0]);
    $('file').files = list.files;
    picked();
  });

  $('send').addEventListener('click', () => {
    const file = $('file').files[0];
    if (!file) return;
    $('send').disabled = true; $('file').disabled = true; $('clear').disabled = true;
    $('send').textContent = 'Uploading…';
    $('bar').hidden = false; $('pct').hidden = false; $('pct').textContent = '0%';
    step(2);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/upload/file');
    xhr.setRequestHeader('X-Upload-Token', token);
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = e => {
      if (!e.lengthComputable) return;
      const p = Math.round(e.loaded / e.total * 100);
      $('bar-fill').style.width = p + '%';
      $('pct').textContent = p < 100 ? p + '%' : 'Saving to the KMS…';
    };
    const retry = () => { $('send').disabled = false; $('file').disabled = false; $('clear').disabled = false; $('send').textContent = 'Upload'; step(1); };
    xhr.onload = () => {
      $('bar').hidden = true; $('pct').hidden = true;
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status !== 200) { retry(); return show('Not uploaded', data.error || 'Upload failed. Please try again.', false); }
      $('form').hidden = true;
      history.replaceState(null, '', location.pathname);
      $('foot').textContent = 'You can close this page.';
      const where = data.file_name + ' is saved in ' + data.level + ' / ' + data.department + '.';
      if (data.indexing === 'started') {
        step(3);
        show('Saved', where, true, 'Indexing takes about ' + (data.searchable_in || '2–5 minutes').replace(/^about /, '') + '. Then you can search it in the KMS. To check, ask Claude: "Is my document indexed?"');
      } else show('Saved, not indexed yet', where, true, data.message);
    };
    xhr.onerror = () => { $('bar').hidden = true; $('pct').hidden = true; retry(); show('Not uploaded', 'Upload failed. Check your connection and try again.', false); };
    xhr.send(file);
  });
})();`;
