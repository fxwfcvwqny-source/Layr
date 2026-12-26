// Markdown autosave drafts and recovery: a second profile run after SIGKILL gets the unsaved text back.
// Usage: node build/test-md-recovery.mjs <path to layr wrapper/exe>   (needs a display; unpackaged runs only, uses the md test hook)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exe = process.argv[2] && path.resolve(process.argv[2]); const PORT = 9342;
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-rec-'), dir = fs.mkdtempSync(os.tmpdir() + '/layr-rec-md-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile, APPDATA: profile, LAYR_MD_TEST_DIR: dir, LAYR_MD_TEST_LINKS: '1' };
const D = n => path.join(dir, n), rd = n => fs.readFileSync(D(n), 'utf8'), pick = n => fs.writeFileSync(D('pick.txt'), n);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' ' + JSON.stringify(extra) : ''}`); if (!cond) failed++; };

const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(t => t.type === 'page'); } catch (e) { return null; } };
// only processes of this run: they carry the debug port or the temporary profile in their command line
const mine = () => process.platform !== 'linux' ? [] : fs.readdirSync('/proc').filter(n => /^\d+$/.test(n) && +n !== process.pid).filter(n => {
  try { const c = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8'); return c.includes(`--remote-debugging-port=${PORT}`) || c.includes(profile); } catch (e) { return false; } }).map(Number);
let proc = null, ws = null, seq = 0; const waiting = new Map();
const kill = async () => {
  try { ws && ws.close(); } catch (e) {}
  for (const p of [proc && proc.pid, ...mine()]) { if (p) try { process.kill(p, 'SIGKILL'); } catch (e) {} }
  for (let i = 0; i < 50 && ((await pages()) || mine().length); i++) await sleep(200);
};
const cdp = (method, params) => new Promise((res, rej) => { const id = ++seq; const t = setTimeout(() => { waiting.delete(id); rej(new Error('timeout ' + method)); }, 30000);
  waiting.set(id, v => { clearTimeout(t); res(v); }); ws.send(JSON.stringify({ id, method, params })); });
const ev = async code => { const r = await cdp('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500)); return r.result?.result?.value; };
const HELP = `const w=n=>new Promise(r=>setTimeout(r,n)),toast=()=>(document.querySelector('.toast')||{}).textContent||'';const type=(t,v)=>{t.md.ta.value=v;t.md.ta.dispatchEvent(new Event('input'))};const flip=v=>{const c=document.getElementById('autoSave');c.checked=v;c.onchange({target:c})};const md=n=>TABS.find(t=>t.md&&t.md.name===n);`;
const run = code => ev(`(async()=>{${HELP}${code}})()`);
const start = async (...files) => {
  if (await pages()) throw new Error(`port ${PORT} is already in use`);
  proc = spawn(exe, [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox', ...files], { env, stdio: 'ignore' });
  let t = null; for (let i = 0; i < 60 && !t; i++) { await sleep(500); t = ((await pages()) || []).find(x => /index\.html/.test(x.url)); }
  if (!t) throw new Error('app did not start');
  ws = new WebSocket(t.webSocketDebuggerUrl); waiting.clear();
  ws.onmessage = e => { const m = JSON.parse(e.data); const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  for (let i = 0; i < 60; i++) { if (await ev('typeof S==="object"&&!!S.bytes&&!tabBusy&&typeof mdAuto==="function"').catch(() => false)) break; await sleep(500); }
  await sleep(1500);
};
const open = async n => { pick(n); return await run('return await mdOpenFile(null)'); };

// drafts live next to the other settings of the profile
const userData = () => { for (const n of fs.readdirSync(profile)) if (fs.existsSync(path.join(profile, n, 'md-drafts'))) return path.join(profile, n); return null; };
const draftDir = () => { const u = userData(); return u ? path.join(u, 'md-drafts') : null; };
const drafts = () => { const d = draftDir(); return d ? fs.readdirSync(d).map(n => ({ n, f: path.join(d, n), ...(n.endsWith('.json') ? JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')) : {}) })) : []; };
const draftOf = n => drafts().find(x => x.p === D(n));

try {
  for (const n of ['a.md', 'b.md', 'c.md']) fs.writeFileSync(D(n), n + ' original\n');
  await start();
  // a packaged app has no test hooks: native dialogs would block the run
  if ((await ev('werkbank.mdState()'))?.testHook !== true) { console.log('SKIP Markdown drafts and recovery: needs the main-process test hooks (unpackaged only)'); await kill(); fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); process.exit(77); }
  await run('flip(false)');
  await open('a.md'); await open('b.md');
  await run(`type(md('a.md'),'a unsaved\\n');await w(3300)`);
  const d = draftOf('a.md'), mode = f => fs.statSync(f).mode & 0o777;
  ok('Draft: written when autosave is off (path, signature, time, text), file untouched', !!d && d.text === 'a unsaved\n' && d.sig && d.t > 0 && rd('a.md') === 'a.md original\n', d);
  ok('Draft: folder 0700, file 0600, name is sha256 of the path, no temp files', !!d && mode(draftDir()) === 0o700 && mode(d.f) === 0o600 && d.n === crypto.createHash('sha256').update(D('a.md')).digest('hex') + '.json' && drafts().length === 1, d && [mode(draftDir()), mode(d.f), d.n]);
  const lim = await run(`const t=md('a.md');return[await werkbank.mdDraft(t.id,'x'.repeat(11*1024*1024+1)),await werkbank.mdDraft(t.id,'a\\u0000'),await werkbank.mdDraft('nope','x')]`);
  ok('Draft: same limits as md-save, unknown tab refused', lim[0].error === 'size' && lim[1].error === 'nul' && lim[2].error === 'tab' && draftOf('a.md').text === 'a unsaved\n', lim);
  await run(`await mdSaveTab(md('a.md'),false,true)`);
  ok('Draft: removed after a successful save', !draftOf('a.md') && rd('a.md') === 'a unsaved\n');
  await run(`type(md('b.md'),'b unsaved\\n');await w(3300)`);
  const had = !!draftOf('b.md');
  await run(`type(md('b.md'),'b.md original\\n');await w(3300)`);
  ok('Draft: removed when the text is back to the saved one', had && !draftOf('b.md'));
  await run(`type(md('b.md'),'b again\\n');await w(3300);const t=md('b.md');await tabClose(t);await tabClose(t);await w(3300)`);
  ok('Draft: removed when the tab is discarded, a late timer does not bring it back', !draftOf('b.md') && rd('b.md') === 'b.md original\n' && !(await run(`return !!md('b.md')`)));
  await open('c.md');
  fs.writeFileSync(D('c.md'), 'c foreign\n'); fs.utimesSync(D('c.md'), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  await run(`flip(true);type(md('c.md'),'c mine\\n');await w(3300)`);
  ok('Draft: written when autosave may not write (changed outside)', draftOf('c.md')?.text === 'c mine\n' && rd('c.md') === 'c foreign\n');
  fs.writeFileSync(D('close.txt'), '1');
  // Browser.close asks the window to close, like the close button
  { const b = new WebSocket((await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl);
    await new Promise((res, rej) => { b.onopen = res; b.onerror = rej; }); b.send(JSON.stringify({ id: 1, method: 'Browser.close' })); await sleep(500); try { b.close(); } catch (e) {} }
  for (let i = 0; i < 50 && ((await pages()) || []).length; i++) await sleep(200);
  ok('Draft: "Don\'t save" at quit removes the drafts', !draftOf('c.md') && rd('c.md') === 'c foreign\n', drafts());
  fs.rmSync(D('close.txt'));
  await kill();

  // SIGKILL with unsaved text, then a new start of the same profile
  for (const n of ['r.md', 'gone.md', 'open.md', 'bad.md', 'link.md']) fs.writeFileSync(D(n), n + ' original\n');
  await start();
  await run('flip(false)');
  for (const n of ['r.md', 'gone.md', 'open.md', 'bad.md', 'link.md']) await open(n);
  await run(`for(const n of ['r.md','gone.md','open.md','bad.md','link.md'])type(md(n),n+' draft\\n');await w(3300)`);
  ok('Recovery: five drafts before the kill', drafts().length === 5, drafts().length);
  await kill();
  fs.rmSync(D('gone.md'));
  fs.writeFileSync(D('bad.md'), 'a\u0000b');   // cannot be opened any more
  fs.writeFileSync(D('other.txt'), 'x'); fs.rmSync(D('link.md')); fs.symlinkSync(D('other.txt'), D('link.md'));   // refused: this restore fails
  const skip = draftOf('open.md'); fs.writeFileSync(skip.f, JSON.stringify({ ...skip, f: undefined, n: undefined, tries: 2 }));
  await start();
  const s = await run(`await w(1500);return TABS.filter(t=>t.md).map(t=>({n:t.md.name,v:t.md.ta.value,dirty:t.md.dirty,paused:t.md.paused,gone:!!t.md.force}))`);
  const of = n => s.find(x => x.n === n);
  ok('Recovery: tabs come back with the draft text, unsaved, autosave paused; the file is untouched', s.length === 3 && of('r.md')?.v === 'r.md draft\n' && of('r.md').dirty && of('r.md').paused && rd('r.md') === 'r.md original\n', s);
  ok('Recovery: a draft whose original is gone opens anyway', of('gone.md')?.v === 'gone.md draft\n' && of('gone.md').dirty && of('gone.md').gone && !fs.existsSync(D('gone.md')), s);
  const bad = await run(`const t=md('bad.md');if(!t)return null;await tabSwitch(t);return{v:t.md.ta.value,dirty:t.md.dirty,paused:t.md.paused,note:!!document.getElementById('mdUnread')&&!document.getElementById('mdUnread').hidden}`);
  ok('Recovery: an unreadable original still shows the draft, with a note', bad?.v === 'bad.md draft\n' && bad.dirty && bad.paused && bad.note && rd('bad.md') === 'a\u0000b', bad);
  ok('Recovery: after two failed tries a draft is left alone; a shown draft counts from zero again', !of('open.md') && draftOf('link.md').tries === 1 && draftOf('r.md').tries === 0, [draftOf('link.md')?.tries, draftOf('r.md')?.tries]);
  const h = await run(`await tabSwitch(md('r.md'));const a={note:!document.getElementById('mdRestored').hidden,dot:document.getElementById('hdrSave').dataset.st==='dirty'};flip(true);type(md('r.md'),'r.md more\\n');await w(3500);return a`);
  ok('Recovery: note shown; no autosave before a manual save, the draft follows the text', h.note && h.dot && rd('r.md') === 'r.md original\n' && draftOf('r.md').text === 'r.md more\n', [h, rd('r.md')]);
  const m = await run(`await mdSaveTab(md('r.md'),false,true);const note=!document.getElementById('mdRestored').hidden;type(md('r.md'),'r.md after\\n');await w(3500);return{note,dirty:md('r.md').md.dirty}`);
  ok('Recovery: the first manual save writes, removes the draft and autosave runs again', m.note === false && m.dirty === false && rd('r.md') === 'r.md after\n' && !draftOf('r.md'), [m, rd('r.md')]);
  await open('open.md');
  const c = await run(`const t=md('open.md');type(t,'open.md original\\n');await mdSaveTab(t,false);const note=!document.getElementById('mdRestored').hidden;return{note,paused:t.md.paused}`);
  ok('Recovery: saving after going back to the file text ends the pause too', c.note === false && c.paused === false && rd('open.md') === 'open.md original\n', c);
  await run(`await tabClose(md('open.md'))`);
  fs.writeFileSync(draftDir() + '/' + crypto.createHash('sha256').update(D('open.md')).digest('hex') + '.json', JSON.stringify({ ...skip, f: undefined, n: undefined, text: 'open.md draft\n' }));
  await open('open.md');
  const o = await run(`const t=md('open.md');return t&&{v:t.md.ta.value,paused:t.md.paused,dirty:t.md.dirty}`);
  ok('Recovery: opening a file with a draft restores it', o?.v === 'open.md draft\n' && o.paused && o.dirty, o);
  await kill();
  await start(); await kill();   // second failed try for link.md
  await start();
  ok('Recovery: a restore that failed twice is not tried again; the draft stays', draftOf('link.md')?.tries === 3, draftOf('link.md')?.tries);
  await kill();

  // nothing may decide for the user while a confirmation is open
  const closeWin = async () => { const b = new WebSocket((await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl);
    await new Promise((res, rej) => { b.onopen = res; b.onerror = rej; }); b.send(JSON.stringify({ id: 1, method: 'Browser.close' })); await sleep(300); try { b.close(); } catch (e) {} };
  const gone = async () => { for (let i = 0; i < 100 && ((await pages()) || []).length; i++) await sleep(200); await kill(); };
  const part = async (name, fn, ...files) => {
    try { for (const n of ['close.txt', 'race']) fs.rmSync(D(n), { force: true }); fs.rmSync(draftDir0, { recursive: true, force: true }); await start(...files); await fn(); }
    catch (e) { ok(name, false, String(e && e.stack || e).slice(0, 400)); }
    await kill();
  };
  const fresh = async n => { fs.writeFileSync(D(n), n + ' original\n'); await open(n); }, same = n => rd(n) === n + ' original\n';
  const craft = (p, extra) => { fs.mkdirSync(draftDir0, { recursive: true }); const f = path.join(draftDir0, crypto.createHash('sha256').update(p).digest('hex') + '.json');
    fs.writeFileSync(f, JSON.stringify({ p, sig: null, bom: false, eol: 'lf', mixed: false, t: 1, text: 'crafted\n', tries: 0, ...extra })); return f; };
  const draftDir0 = path.join(profile, 'PDF-Werkbank', 'md-drafts');

  await part('Close: don\'t save', async () => {
    await run('flip(true)'); await fresh('q.md'); fs.writeFileSync(D('close.txt'), '1 6000');
    await run(`type(md('q.md'),'typed\\n')`); await closeWin(); await gone();
    ok('Close: nothing is autosaved while the close question is open ("Don\'t save")', same('q.md') && !draftOf('q.md'), rd('q.md'));
  });
  await part('Close: cancel', async () => {
    await fresh('q2.md'); fs.writeFileSync(D('close.txt'), '2 5000');
    await run(`type(md('q2.md'),'typed\\n')`); await closeWin(); await sleep(4200);
    const during = rd('q2.md'), kept = draftOf('q2.md')?.text; await sleep(5000);
    ok('Close: the text is kept as a draft while autosave has to wait', kept === 'typed\n' && !draftOf('q2.md'), [kept, !!draftOf('q2.md')]);
    ok('Close: autosave waits for the answer and goes on after "Cancel"', during === 'q2.md original\n' && rd('q2.md') === 'typed\n', [during, rd('q2.md')]);
  });
  await part('Second start during the close question', async () => {
    await run('flip(false)'); await fresh('q5.md'); fs.writeFileSync(D('close.txt'), '2 5000'); fs.writeFileSync(D('late.pdf'), await ev('(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return Array.from(await d.save())})()').then(a => Buffer.from(a)));
    await run(`type(md('q5.md'),'typed\\n')`); await closeWin(); await sleep(1000);
    spawn(exe, ['--no-sandbox', D('late.pdf')], { env, stdio: 'ignore' }); await sleep(2500);
    const has = () => run('return tabGate&&JSON.stringify([...document.querySelectorAll("#tabBar .tn")].map(x=>x.textContent))').then(s => /late/.test(s));
    const during = await has(); await sleep(5000);
    const after = await has();
    ok('Close: a file from a second start waits for the answer and opens after "Cancel"', !during && after, [during, after]);
  });
  await part('Second start already waiting at the close question', async () => {
    await run('flip(false)'); await fresh('q6.md'); fs.writeFileSync(D('close.txt'), '2 5000'); fs.writeFileSync(D('wait.pdf'), fs.readFileSync(D('late.pdf')));
    const has = () => run('return [...document.querySelectorAll("#tabBar .tn")].some(x=>/wait/.test(x.textContent))');
    await run(`type(md('q6.md'),'typed\\n');OCR.busy=true`);
    spawn(exe, ['--no-sandbox', D('wait.pdf')], { env, stdio: 'ignore' }); await sleep(2500);
    await closeWin(); await sleep(1000); await run('OCR.busy=false'); await sleep(1500);
    const during = await has(); await sleep(5000); const after = await has();
    ok('Close: a file the page already holds back also waits for the answer', !during && after, [during, after]);
  });
  await part('Tab close', async () => {
    await run('flip(true)');
    await fresh('q3.md'); await run(`type(md('q3.md'),'typed\\n');await tabClose(md('q3.md'));await w(3300)`);
    const during = rd('q3.md'); await run(`await tabClose(md('q3.md'));await w(3000)`);
    ok('Tab close: no autosave inside the "click again" window, discarding leaves the file', during === 'q3.md original\n' && same('q3.md'), [during, rd('q3.md')]);
    await fresh('q4.md'); await run(`type(md('q4.md'),'typed\\n');await tabClose(md('q4.md'));await w(6500)`);
    ok('Tab close: autosave goes on when the window has passed', rd('q4.md') === 'typed\n', rd('q4.md'));
  });

  await start(); const pdf = await ev('(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return Array.from(await d.save())})()'); await kill();
  const orig = Buffer.from(pdf), unchanged = n => fs.readFileSync(D(n)).equals(orig);
  for (const n of ['x.pdf', 'y.pdf', 'z.pdf']) fs.writeFileSync(D(n), orig);
  await part('PDF close', async () => {
    fs.writeFileSync(D('close.txt'), '1 6000'); await run('flip(true);markDirty()'); await closeWin(); await gone();
    ok('PDF: nothing is autosaved while the close question is open', unchanged('x.pdf'));
  }, D('x.pdf'));
  await part('PDF tab close', async () => {
    await run('flip(false);markDirty();await tabClose(TAB);flip(true);await w(3300)');
    const during = unchanged('y.pdf'); await run('await tabClose(TAB);await w(3000)');
    ok('PDF: no autosave inside the "click again" window of the tab', during && unchanged('y.pdf'), [during, unchanged('y.pdf')]);
  }, D('y.pdf'));

  await part('Undo keys in the reading view', async () => {
    await fresh('uz.md'); const r = await run(`const t=md('uz.md');const press=(el,key)=>{const e=new KeyboardEvent('keydown',{key,ctrlKey:true,bubbles:true,cancelable:true});el.dispatchEvent(e);return e.defaultPrevented};
      mdView(t,'read',true);const read=[press(t.md.rd,'z'),press(t.md.rd,'y'),press(document.body,'z')];mdView(t,'edit',true);return{read,edit:[press(t.md.ta,'z'),press(t.md.ta,'y')],same:t.md.ta.value===t.md.base&&!t.md.dirty}`);
    ok('Ctrl+Z / Ctrl+Y never reach the undo of the browser (Layr keeps one per tab); without a change they do nothing', String(r.read) === 'true,true,true' && String(r.edit) === 'true,true' && r.same, r);
  });
  await part('PDF autosave after a tab action', async () => {
    await run('flip(false)'); await fresh('zb.md');
    await run('await tabSwitch(TABS.find(t=>t.kind!=="md"));markDirty();await tabClose(TAB);flip(true);await tabClose(md("zb.md"));await w(9000)');
    ok('PDF: autosave goes on after another tab was closed inside the "click again" window', !unchanged('z.pdf'), unchanged('z.pdf'));
  }, D('z.pdf'));

  await part('Draft that failed twice', async () => {
    fs.writeFileSync(D('k.md'), 'k\n'); craft(D('k.md'), { tries: 2 }); await run('await mdRestoreDrafts()'); await sleep(300);
    const kept = draftOf('k.md')?.tries;
    craft(D('k.md'), { tries: 2 }); fs.writeFileSync(D('ask.txt'), '1'); await kill(); await start(); await sleep(500);
    ok('Draft that failed twice: asked once, kept or deleted as chosen', kept === 3 && !draftOf('k.md'), [kept, !!draftOf('k.md')]);
    fs.rmSync(D('ask.txt'));
    const there = rd('asked.txt'); craft(D('lost.md'), { tries: 2 }); await kill(); await start(); await sleep(500);
    const lost = rd('asked.txt');
    ok('Draft that failed twice: without the original the question names the draft folder', /beim Öffnen/.test(there) && !/beim Öffnen/.test(lost) && lost.includes(draftDir0), [there, lost]);
  });
  await part('Draft paths', async () => {
    fs.writeFileSync(D('n.md'), 'n\n');
    const bad = [craft(dir + '/./n.md'), craft(D('evil.txt'))];
    await run('await mdRestoreDrafts()');
    const r = await run('return TABS.filter(t=>t.md).length');
    ok('Draft file with a path that is not a normalised Markdown path is ignored', r === 0 && bad.every(f => JSON.parse(fs.readFileSync(f, 'utf8')).tries === 0), [r, bad.map(f => JSON.parse(fs.readFileSync(f, 'utf8')).tries)]);
  });
  fs.mkdirSync(draftDir0, { recursive: true });
  try {
    fs.writeFileSync(path.join(draftDir0, 'left.json.0011.tmp'), 'x'); await start();
    ok('Left-over temp files of drafts are removed at restore', !fs.existsSync(path.join(draftDir0, 'left.json.0011.tmp')));
  } catch (e) { ok('tmp', false, String(e)); }
  await kill();
  await part('Clean draft', async () => {
    await run('flip(false)'); await fresh('cl.md'); await run(`type(md('cl.md'),'typed\\n');await w(3300)`);
    const had = !!draftOf('cl.md'); await run(`type(md('cl.md'),'cl.md original\\n');await w(300)`);
    ok('Draft: dropped at once when the text is clean again (before the timer)', had && !draftOf('cl.md'), [had, !!draftOf('cl.md')]);
  });
  await part('Draft error', async () => {
    fs.writeFileSync(draftDir0, 'not a folder'); await fresh('e.md');
    const t = await run(`flip(false);type(md('e.md'),'a\\n');await w(3300);const first=toast();document.querySelectorAll('.toast').forEach(x=>{x.textContent=''});type(md('e.md'),'b\\n');await w(3300);return{first,second:toast()}`);
    ok('Draft: a failed write is told once', /Entwurf/.test(t.first) && t.second === '', t);
    fs.rmSync(draftDir0);
  });
  await part('Restore busy', async () => {
    fs.writeFileSync(D('z.md'), 'z\n'); craft(D('z.md'));
    const n = await run(`const k=TAB_WAIT;TAB_WAIT=4;saveHold=1;const p=mdRestoreDrafts();await w(400);saveHold=0;TAB_WAIT=k;await p;await w(1000);return TABS.filter(t=>t.md).length`);
    ok('Restore: a busy app is asked again instead of giving up', n === 1, n);
  });
  await part('Undone while saving', async () => {
    await fresh('un.md'); fs.writeFileSync(D('un.md'), 'other\n');
    await run(`flip(true);const t=md('un.md');type(t,'typed\\n');const p=mdAuto(t);t.md.ta.value=t.md.base;await p`);
    ok('Autosave: no draft when the text is clean again after a failed save', !draftOf('un.md') && rd('un.md') === 'other\n', [!!draftOf('un.md'), rd('un.md')]);
  });
  await part('Race', async () => {
    await fresh('ra.md'); fs.writeFileSync(D('race'), ''); await run(`flip(true);type(md('ra.md'),'typed\\n');await w(3500)`);
    ok('Autosave: a file changed between the check and the replace is kept', rd('ra.md') === 'raced\n' && !fs.readdirSync(dir).some(n => n.endsWith('.layr-tmp')), rd('ra.md'));
  });
  // manual save: the same check runs right before the replace, and a change found there asks (again)
  await part('Race, manual save', async () => {
    await fresh('rm.md'); await run('flip(false)');
    const save = answer => run(`await werkbank.mdLinkTest('reset');await werkbank.mdLinkTest('set',${answer});type(md('rm.md'),'typed\\n');const r=await mdSaveTab(md('rm.md'),false,true);return{r,n:(await werkbank.mdLinkTest('get')).dialogs.length,dirty:md('rm.md').md.dirty}`);
    fs.writeFileSync(D('race'), ''); const c = await save(1), kept = rd('rm.md');
    ok('Manual save: a file changed between the check and the replace asks, "Cancel" keeps it', c.r === false && c.n === 1 && c.dirty === true && kept === 'raced\n', [c, kept]);
    fs.writeFileSync(D('race'), ''); const two = await save(0);
    ok('Manual save: changed again after "Overwrite" asks once more, then writes', two.r === true && two.n === 2 && two.dirty === false && rd('rm.md') === 'typed\n' && !fs.readdirSync(dir).some(n => n.endsWith('.layr-tmp')), [two, rd('rm.md')]);
  });
  // a stat error other than "not there" (here: a link to itself, ELOOP) fails the save; a failed autosave is retried until it works
  if (process.platform !== 'win32') await part('Unreadable state', async () => {
    await fresh('el.md'); await run('flip(false);window.AUTO_RETRY=[400,800,1200,1200];window.__told=[];const o=window.toast;window.toast=(t,...a)=>{__told.push(t);return o(t,...a)}');
    fs.renameSync(D('el.md'), D('aside.md')); fs.symlinkSync(D('el.md'), D('el.md'));
    const link = () => { try { return fs.lstatSync(D('el.md')).isSymbolicLink(); } catch (e) { return false; } };
    const direct = await run(`const id=md('el.md').id;return[await werkbank.mdSave(id,'x\\n',false,false),await werkbank.mdSave(id,'x\\n',false,true)]`);
    ok('Save: a stat error fails manual save and autosave, nothing is replaced', direct.every(r => r?.error === 'write') && link(), direct);
    const f = await run(`flip(true);type(md('el.md'),'typed\\n');await w(5500);return{fail:md('el.md').md.fail,told:__told.filter(t=>/nicht automatisch gespeichert|not be saved automatically/.test(t)).length,dirty:md('el.md').md.dirty}`);
    ok('Autosave: a failed Markdown save is retried, told once, the text stays unsaved and is kept as a draft', f.fail >= 3 && f.told === 1 && f.dirty === true && link() && draftOf('el.md')?.text === 'typed\n', f);
    fs.rmSync(D('el.md')); fs.renameSync(D('aside.md'), D('el.md'));
    const h = await run(`await w(3000);return{fail:md('el.md').md.fail,dirty:md('el.md').md.dirty}`);
    ok('Autosave: the retry saves by itself once writing works again', h.fail === 0 && h.dirty === false && rd('el.md') === 'typed\n' && !draftOf('el.md'), [h, rd('el.md')]);
  });
} catch (e) { ok('test run', false, String(e && e.stack || e)); }
finally {
  await kill();
  fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
