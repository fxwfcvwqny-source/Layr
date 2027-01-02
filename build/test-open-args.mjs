// Files handed over on the command line ("Open with" of the file manager): first start and second start, for Markdown, Word and PDF.
// Usage: node build/test-open-args.mjs <path to layr wrapper/exe>   (needs a display; unpackaged runs only, uses the md test hook)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { zip } from './docx-zip.mjs';

const exe = process.argv[2] && path.resolve(process.argv[2]); const PORT = 9348;
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-args-'), dir = fs.mkdtempSync(os.tmpdir() + '/layr-args-files-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile, APPDATA: profile, LAYR_MD_TEST_DIR: dir };
const D = n => path.join(dir, n), J = JSON.stringify, sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' ' + J(extra) : ''}`); if (!cond) failed++; };

const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(t => t.type === 'page'); } catch (e) { return null; } };
// only processes of this run: they carry the debug port or the temporary profile in their command line
const mine = () => process.platform !== 'linux' ? [] : fs.readdirSync('/proc').filter(n => /^\d+$/.test(n) && +n !== process.pid).filter(n => {
  try { const c = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8'); return c.includes(`--remote-debugging-port=${PORT}`) || c.includes(profile); } catch (e) { return false; } }).map(Number);
let proc = null, ws = null, ev = null;
const kill = async () => {
  if (ws) { try { ws.close(); } catch (e) {} ws = null; }
  for (const p of [proc && proc.pid, ...mine()]) { if (p) try { process.kill(p, 'SIGKILL'); } catch (e) {} }
  for (let i = 0; i < 50 && ((await pages()) || mine().length); i++) await sleep(200);
};
const start = async (...files) => {
  await kill();
  if (await pages()) throw new Error(`port ${PORT} is already in use`);
  proc = spawn(exe, [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox', ...files], { env, cwd: dir, stdio: 'ignore' });
  let t = null; for (let i = 0; i < 60 && !t; i++) { await sleep(500); t = ((await pages()) || []).find(x => /index\.html/.test(x.url)); }
  if (!t) throw new Error('window did not open');
  ws = new WebSocket(t.webSocketDebuggerUrl); const waiting = new Map(); let seq = 0;
  ws.onmessage = e => { const m = JSON.parse(e.data); const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ev = code => new Promise((res, rej) => { const id = ++seq; const timer = setTimeout(() => { waiting.delete(id); rej(new Error('timeout ' + code.slice(0, 80))); }, 30000);
    waiting.set(id, m => { clearTimeout(timer); if (m.result?.exceptionDetails) rej(new Error(J(m.result.exceptionDetails).slice(0, 500))); else res(m.result?.result?.value); });
    ws.send(J({ id, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true } })); });
};
// a second start hands its file to the running one and ends
const second = (...files) => new Promise(res => { const p = spawn(exe, ['--no-sandbox', ...files], { env, cwd: dir, stdio: 'ignore' });
  const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) {} }, 20000); p.on('exit', () => { clearTimeout(t); res(); }); });
const until = async code => { let v; for (let i = 0; i < 60; i++) { v = await ev(code).catch(() => false); if (v) return v; await sleep(250); } return v; };
// the tab in front once nothing is running any more
const front = n => until(`!tabBusy&&TAB&&TAB.md&&TAB.md.name===${J(n)}&&{ro:!!TAB.md.ro,text:TAB.md.rd.textContent.trim(),val:TAB.md.ta?TAB.md.ta.value:null,draft:!!TAB.md.hasDraft}`);
const spy = () => ev(`(()=>{const o=toast;window.__t=[];toast=(...a)=>{__t.push(String(a[0]));return o(...a)}})()`);
const refused = async (file, rx) => { const n = await ev('__t.length=0,TABS.length'); await second(file); const hit = await until(`__t.find(x=>${rx}.test(x))`); return [!!hit && (await ev('TABS.length')) === n, hit || await ev('__t')]; };
const count = 'TABS.length';

try {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const docx = zip([{ name: 'word/document.xml', data: `<w:document ${W}><w:body><w:p><w:r><w:t>Hallo Word</w:t></w:r></w:p></w:body></w:document>` }]);
  fs.writeFileSync(D('first.md'), '# Erste\n'); fs.writeFileSync(D('zwei ä.markdown'), 'Zwei\n'); fs.writeFileSync(D('w.docx'), docx); fs.writeFileSync(D('x.docx'), docx);
  fs.writeFileSync(D('old.doc'), Buffer.from('d0cf11e0a1b11ae1', 'hex')); fs.writeFileSync(D('fake.docx'), Buffer.from('d0cf11e0a1b11ae1', 'hex'));
  fs.writeFileSync(D('big.md'), Buffer.alloc(10 * 1024 * 1024 + 1, 97)); fs.writeFileSync(D('bin.md'), 'a\0b'); fs.mkdirSync(D('folder.md'));

  await start('first.md');
  await until('typeof S==="object"&&!!S.bytes&&!tabBusy');
  // a packaged app has no test hooks
  if ((await ev('werkbank.mdState()'))?.testHook !== true) { console.log('SKIP Open with: needs the main-process test hooks (unpackaged only)'); await kill(); fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); process.exit(77); }
  const f1 = await front('first.md');
  ok('First start: a Markdown file (relative path) opens in front', !!f1 && f1.text === 'Erste' && f1.val === '# Erste\n', f1);
  // what the tab bar holds: the name of a Markdown / Word tab, 'sheet' for a PDF tab
  const tabs = () => ev(`TABS.map(t=>t.md?t.md.name:'sheet')`);
  ok('First start: no blank start sheet beside the Markdown file', J(await tabs()) === J(['first.md']), await tabs());
  await spy();

  // the ticket of a Markdown file is no ticket for a PDF tab: a PDF save must never get its path
  await ev(`werkbank.onOpen((n,d,t)=>{if(d===null)window.__o={n,d:d===null,claim:werkbank.tabClaim(t)}})`);
  await second(D('zwei ä.markdown'));
  const f2 = await front('zwei ä.markdown'), o = await ev('__o.claim.then(claim=>({...__o,claim}))');
  ok('Second start: a .markdown file opens in front', !!f2 && f2.val === 'Zwei\n', f2);
  ok('Second start: the page gets name and ticket only, and the ticket is refused for a PDF tab', o.n === 'zwei ä.markdown' && o.d === true && o.claim === null, o);

  await second('w.docx');
  const f3 = await front('w.docx');
  ok('Second start: a .docx (path relative to the folder of the second start) opens read only', !!f3 && f3.ro && f3.text === 'Hallo Word' && fs.readFileSync(D('w.docx')).equals(docx), f3);

  const n = await ev(count); await second(D('first.md'));
  ok('Second start: a file that is already open is only brought to the front', !!(await front('first.md')) && (await ev(count)) === n);

  for (const [name, file, rx] of [['the old .doc format', 'old.doc', '/nur im Format \\.docx/'], ['a .doc renamed to .docx', 'fake.docx', '/im alten Word-Format/'], ['a Markdown file over 10 MB', 'big.md', '/größer als 10 MB/'], ['a binary file named .md', 'bin.md', '/Binärdaten/']]) {
    const r = await refused(D(file), rx); ok(`Second start: ${name} is refused with the known message`, r[0], r[1]);
  }
  const quiet = await ev('__t.length=0,TABS.length'); await second(D('folder.md')); await second(D('missing.md')); await sleep(1000);
  ok('Second start: a folder or a missing file opens nothing', (await ev(count)) === quiet && (await ev('__t.length')) === 0);

  const bytes = Buffer.from(await ev('(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return Array.from(await d.save())})()'));
  fs.writeFileSync(D('p.pdf'), bytes); await second(D('p.pdf'));
  ok('Second start: a PDF still opens', !!(await until(`!tabBusy&&!TAB.md&&/^p(\\.pdf)?$/.test(S.name)`)), await ev('S.name'));

  await start(D('x.docx'));
  const f4 = await front('x.docx');
  ok('First start: a .docx opens read only in front', !!f4 && f4.ro && f4.text === 'Hallo Word', f4);
  ok('First start: no blank start sheet beside the Word file', J(await tabs()) === J(['x.docx']), await tabs());

  // the start sheet goes only for a document that really opens, and only while nobody has used it
  const ready = () => until('typeof S==="object"&&!!S.bytes&&!tabBusy&&!!TAB');
  await start(); await ready(); await spy();
  const bad = await refused(D('old.doc'), '/\\.docx/');
  ok('Start sheet: stays when the file cannot be opened', bad[0] && J(await tabs()) === J(['sheet']), [bad, await tabs()]);
  await second(D('first.md')); await front('first.md');
  ok('Start sheet: an untouched one gives way to a Markdown file of a second start', J(await tabs()) === J(['first.md']), await tabs());
  for (const [what, touch] of [['a note', `S.notes='keep'`], ['a task', `S.tasks=[{t:'keep',d:false}]`], ['an undone step', `(pushHist(),S.notes='',undo())`]]) {
    await start(); await ready(); await ev(touch + ';0'); await second(D('first.md')); await front('first.md');
    ok(`Start sheet: stays with ${what}`, J(await tabs()) === J(['sheet', 'first.md']), await tabs());
  }
  await start(); await ready();
  await ev(`openNewDlg('doc');document.getElementById('nOk').click();0`); await sleep(1500); await until('!tabBusy');
  await second(D('first.md')); await front('first.md');
  ok('Start sheet: a sheet made with "Neues Blatt" stays', J(await tabs()) === J(['sheet', 'first.md']), await tabs());

  // unsaved text of an earlier run: it comes back, in the tab of the file that was asked for
  await start(D('first.md')); await front('first.md');
  await ev(`(()=>{const c=document.getElementById('autoSave');c.checked=false;c.onchange({target:c});TAB.md.ta.value='Entwurf\\n';TAB.md.ta.dispatchEvent(new Event('input'))})()`);
  const drafts = path.join(profile, 'PDF-Werkbank', 'md-drafts');
  for (let i = 0; i < 40 && !(fs.existsSync(drafts) && fs.readdirSync(drafts).some(x => x.endsWith('.json'))); i++) await sleep(250);
  await start(D('first.md'));
  const f5 = await front('first.md');
  ok('First start: the draft of the file is restored, one tab only', !!f5 && f5.draft && f5.val === 'Entwurf\n' && (await ev(`TABS.filter(t=>t.md&&t.md.name==='first.md').length`)) === 1, f5);
  await start(D('x.docx'));
  const f6 = await front('x.docx'); await sleep(1500);
  ok('First start: a restored draft of another file does not cover the file that was asked for', !!f6 && (await ev(`TAB.md&&TAB.md.name`)) === 'x.docx' && (await ev(`TABS.some(t=>t.md&&t.md.name==='first.md')`)));

  if (process.platform === 'linux') {
    await start(pathToFileURL(D('zwei ä.markdown')).href);
    ok('First start (Linux): a file:// address from the file manager opens', !!(await front('zwei ä.markdown')));
    await second(pathToFileURL(D('p.pdf')).href);
    ok('Second start (Linux): a file:// address of a PDF opens', !!(await until(`!tabBusy&&!TAB.md&&/^p(\\.pdf)?$/.test(S.name)`)));
  }
  // several files at once (multi-select, %U): every supported one gets its tab
  const has = names => until(`!tabBusy&&${J(names)}.every(n=>TABS.some(t=>String(t.md?t.md.name:t===TAB?S.name:t.snap&&t.snap.name).replace(/\\.pdf$/,'')===n))`);
  await start(D('p.pdf'), D('missing.md'), D('w.docx'), D('zwei ä.markdown'));
  ok('First start: several files open, a missing one is left out', !!(await has(['p', 'w.docx', 'zwei ä.markdown'])));
  fs.copyFileSync(D('p.pdf'), D('q.pdf'));
  await second(D('x.docx'), D('q.pdf'));
  ok('Second start: several files open', !!(await has(['x.docx', 'q'])));
  await start(D('p.pdf'));   // the restored draft may be in front of it
  ok('First start: a PDF still opens', !!(await until(`!tabBusy&&TABS.some(t=>!t.md&&/^p(\\.pdf)?$/.test(t===TAB?S.name:t.snap&&t.snap.name))`)));
} catch (e) { ok('test run', false, String(e && e.stack || e)); }
finally {
  await kill();
  fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
