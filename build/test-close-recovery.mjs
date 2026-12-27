// Closing, crashing and several windows must not lose work: close question, recovery snapshots, shared settings.
// Usage: node build/test-close-recovery.mjs <path to layr wrapper/exe> [text in the part name]   (needs a display; unpackaged runs only, uses the window and md test hooks)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exe = process.argv[2] && path.resolve(process.argv[2]), only = process.argv[3] || ''; const PORT = 9344;
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-cr-'), dir = fs.mkdtempSync(os.tmpdir() + '/layr-cr-files-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile, APPDATA: profile, LAYR_MD_TEST_DIR: dir, LAYR_TEST_WINDOWS: '1', LAYR_MD_TEST_LINKS: '1' };
const D = n => path.join(dir, n), J = JSON.stringify, rd = n => fs.readFileSync(D(n), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' ' + J(extra) : ''}`); if (!cond) failed++; };

const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(t => t.type === 'page'); } catch (e) { return null; } };
// only processes of this run: they carry the debug port or the temporary profile in their command line
const mine = () => process.platform !== 'linux' ? [] : fs.readdirSync('/proc').filter(n => /^\d+$/.test(n) && +n !== process.pid).filter(n => {
  try { const c = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8'); return c.includes(`--remote-debugging-port=${PORT}`) || c.includes(profile); } catch (e) { return false; } }).map(Number);
let proc = null; const known = new Set(), sockets = [];
const kill = async () => {
  for (const s of sockets.splice(0)) { try { s.close(); } catch (e) {} }
  for (const p of [proc && proc.pid, ...mine()]) { if (p) try { process.kill(p, 'SIGKILL'); } catch (e) {} }
  for (let i = 0; i < 50 && ((await pages()) || mine().length); i++) await sleep(200);
};
const HELP = `const w=n=>new Promise(r=>setTimeout(r,n));const type=(t,v)=>{t.md.ta.value=v;t.md.ta.dispatchEvent(new Event('input'))};const flip=v=>{const c=document.getElementById('autoSave');c.checked=v;c.onchange({target:c})};const md=n=>TABS.find(t=>t.md&&t.md.name===n);
  const add=t=>{S.pages[0].objs.push({type:'text',x:20,y:20,w:120,h:20,text:t,fs:14,color:'#000000',lw:0,orient:'h'});markDirty()};const texts=()=>S.pages[0].objs.map(o=>o.text);`;
// connects to the next window that is not connected yet
const attach = async () => {
  let t = null; for (let i = 0; i < 60 && !t; i++) { await sleep(500); t = ((await pages()) || []).find(x => /index\.html/.test(x.url) && !known.has(x.id)); }
  if (!t) throw new Error('window did not open');
  known.add(t.id);
  const ws = new WebSocket(t.webSocketDebuggerUrl), waiting = new Map(); let seq = 0; sockets.push(ws);
  ws.onmessage = e => { const m = JSON.parse(e.data); const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const ev = code => new Promise((res, rej) => { const id = ++seq; const timer = setTimeout(() => { waiting.delete(id); rej(new Error('timeout ' + code.slice(-80))); }, 30000);
    waiting.set(id, m => { clearTimeout(timer); if (m.result?.exceptionDetails) rej(new Error(J(m.result.exceptionDetails).slice(0, 500))); else res(m.result?.result?.value); });
    ws.send(J({ id, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true } })); });
  for (let i = 0; i < 60; i++) { if (await ev('typeof S==="object"&&(!!S.bytes||TAB?.kind==="md")&&!tabBusy&&typeof mdAuto==="function"').catch(() => false)) break; await sleep(500); }
  await sleep(1500);
  const run = c => ev(`(async()=>{${HELP}${c}})()`);
  return { id: t.id, ev, run, send: (method, params) => ws.send(J({ id: ++seq, method, params })), open: async n => { fs.writeFileSync(D('pick.txt'), n); return await run('return await mdOpenFile(null)'); } };
};
const start = async (...files) => {
  if (await pages()) throw new Error(`port ${PORT} is already in use`);
  proc = spawn(exe, [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox', ...files], { env, stdio: 'ignore' });
  return attach();
};
const another = async (w, file) => { await w.ev(`werkbank.winTest('open'${file ? ',' + J(file) : ''})`); return attach(); };
// a second start of the program hands its file to the running one and ends
const second = file => new Promise(res => { const p = spawn(exe, ['--no-sandbox', file], { env, stdio: 'ignore' }); const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) {} }, 20000); p.on('exit', () => { clearTimeout(t); setTimeout(res, 2000); }); });
const count = async n => { let c = 0; for (let i = 0; i < 50; i++) { c = ((await pages()) || []).length; if (c === n) break; await sleep(200); } return c; };
const answer = a => fs.writeFileSync(D('close.txt'), a);   // of the close question: button number, optionally a delay in ms
const close = (w, cmd = 'close') => w.ev(`setTimeout(()=>werkbank.winTest(${J(cmd)}),100)`);
// close request from outside, for a page that does not answer
const closeOutside = async () => { const b = new WebSocket((await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl);
  await new Promise((res, rej) => { b.onopen = res; b.onerror = rej; }); b.send(J({ id: 1, method: 'Browser.close' })); await sleep(300); try { b.close(); } catch (e) {} };
const draftDir = path.join(profile, 'PDF-Werkbank', 'md-drafts');
const draftOf = n => { try { return fs.readdirSync(draftDir).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(draftDir, f), 'utf8'))).find(d => d.p === D(n)); } catch (e) { return undefined; } };
let orig = null;
// every part starts without a running app, with fresh files and settings
const part = async (name, fn) => {
  if (!name.includes(only)) return;
  try {
    for (const n of ['close.txt', 'pick.txt', 'close-asked.txt']) fs.rmSync(D(n), { force: true });
    fs.rmSync(path.join(profile, 'PDF-Werkbank'), { recursive: true, force: true });
    for (const n of ['a.pdf', 'b.pdf', 'c.pdf']) fs.writeFileSync(D(n), orig);
    for (const n of ['one.md', 'two.md']) fs.writeFileSync(D(n), n + ' original\n');
    await fn();
  } catch (e) { ok(name, false, String(e && e.stack || e).slice(0, 600)); }
  await kill();
};

try {
  const first = await start();
  // a packaged app has no test hooks: native dialogs would block the run
  if ((await first.ev('werkbank.mdState()'))?.testHook !== true) { console.log('SKIP Closing and recovery: needs the main-process test hooks (unpackaged only)'); await kill(); fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); process.exit(77); }
  orig = Buffer.from(await first.ev('(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return Array.from(await d.save())})()'));
  await kill();

  await part('Second start while the window saves and closes', async () => {
    const a = await start(D('a.pdf')); await a.run('flip(false)');
    const b = await another(a, D('b.pdf')); await b.run(`add('NEW WORK');await w(800)`);
    answer('0 9000'); await close(b); await sleep(1500);
    await second(D('b.pdf')); await count(1); await sleep(3000);
    const seen = await a.run('return [S.name,texts()]');
    ok('Second start: a file that waited for the close question opens as it was saved', !fs.readFileSync(D('b.pdf')).equals(orig) && J(seen) === J(['b.pdf', ['NEW WORK']]), seen);
  });
  await part('Open text editor', async () => {
    const a = await start(D('a.pdf')); await a.run(`flip(false);add('BASE');await save(false);await w(500)`);
    const typed = t => a.run(`editText(0,S.pages[0].objs[0]);await w(500);const e=document.getElementById('textEditor');e.value=${J(t)};e.setSelectionRange(e.value.length,e.value.length);e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));await w(200);return [!!editorEl,S.dirty]`);
    const before = await typed('BASE TYPED');
    answer('2'); await close(a); await sleep(2500);
    const kept = await count(1), text = kept && await a.run('return [texts(),S.dirty]');
    ok('Close: text in an open editor counts as unsaved, "Cancel" keeps it', J(before) === J([true, false]) && kept === 1 && J(text) === J([['BASE TYPED'], true]), [before, kept, text]);
    await a.run('undo()'); await typed('BASE SAVED'); answer('0'); await close(a);
    const left = await count(0); await kill();
    const b = await start(D('a.pdf')), again = await b.run('return texts()');
    ok('Close: "Save" writes the text of the open editor', left === 0 && J(again) === J(['BASE SAVED']), [left, again]);
  });
  const noAnswer = async (name, breakPage) => part(name, async () => {
    const a = await start(D('a.pdf')); await a.run('flip(false)'); await a.open('one.md');
    await a.run(`type(md('one.md'),'precious\\n');await w(3300)`);
    const had = draftOf('one.md')?.text; await breakPage(a);
    answer('1'); await closeOutside(); await sleep(8500);
    const kept = [(await count(1)), draftOf('one.md')?.text], asked = fs.existsSync(D('close-asked.txt')) && rd('close-asked.txt');
    ok(name + ': the question offers only close and cancel, "Cancel" keeps window and draft', had === 'precious\n' && J(kept) === J([1, 'precious\n']) && /^(Schließen\|Abbrechen|Close\|Cancel)$/.test(asked), [had, kept, asked]);
    answer('0'); await closeOutside(); await sleep(6000);
    const left = await count(0); for (let i = 0; i < 25 && mine().length; i++) await sleep(200);
    ok(name + ': "Close" closes and keeps the draft', left === 0 && mine().length === 0 && draftOf('one.md')?.text === 'precious\n', [left, mine().length, draftOf('one.md')?.text]);
  });
  await noAnswer('Page hangs', async a => { a.send('Runtime.evaluate', { expression: 'for(;;);' }); await sleep(500); });
  await noAnswer('Page crashed twice', async a => { a.send('Page.crash', {}); await sleep(3000); known.delete(a.id); (await attach()).send('Page.crash', {}); await sleep(2000); });
  // edits after a save are only in the recovery snapshot (written to disk by the browser a few seconds later)
  const unsaved = async (a, more = '') => { await a.run(`flip(false);add('SAVED');await save(false);await w(500);${more}add('UNSAVED');S.notes='note';markDirty();await w(1200)`); await sleep(7000); };
  const state = w => w.run('return [texts(),S.notes,S.dirty]');
  await part('Recovery of a saved PDF', async () => {
    await unsaved(await start(D('a.pdf'))); await kill();
    const b = await start(D('a.pdf')), got = await state(b), back = await b.run('undo();return texts()');
    ok('Recovery: edits after the last save come back after a crash, unsaved; undo leads to the saved version', J(got) === J([['SAVED', 'UNSAVED'], 'note', true]) && J(back) === J(['SAVED']), [got, back]);
  });
  await part('Recovery, other version on disk', async () => {
    const a = await start(D('a.pdf')); await a.run(`flip(false);add('SAVED');await save(false);await w(500)`);
    const v1 = fs.readFileSync(D('a.pdf')); await unsaved(a); await kill();
    fs.writeFileSync(D('a.pdf'), v1);
    const got = await state(await start(D('a.pdf')));
    ok('Recovery: a snapshot of another version of the file never wins', J(got) === J([['SAVED'], '', false]), got);
  });
  await part('Recovery after "Don\'t save"', async () => {
    const a = await start(D('a.pdf')); await unsaved(a); answer('1'); await close(a); await count(0); await kill();
    const b = await start(D('a.pdf')), got = await state(b);
    await b.run(`add('AGAIN');await w(600);await openBlank();const t=TABS.find(t=>t!==TAB);await tabClose(t);await tabClose(t);await w(300);return TABS.length`); await sleep(7000); await kill();
    const again = await state(await start(D('a.pdf')));
    ok('Recovery: changes thrown away with "Don\'t save" or with their tab do not come back', J(got) === J([['SAVED'], '', false]) && J(again) === J(got), [got, again]);
  });
  await part('Recovery, edit during the save', async () => {
    const a = await start(D('a.pdf')); await a.run(`flip(false);add('SAVED');const p=save(false);await w(0);const f=werkbank;const o=buildOutput;await p;await w(500);buildOutput=async()=>{const r=await o();add('DURING');return r};await save(false);buildOutput=o;await w(300)`);
    await sleep(7000); await kill();
    const got = await state(await start(D('a.pdf')));
    ok('Recovery: an edit made while the file was being saved comes back', J(got) === J([['SAVED', 'DURING'], '', true]), got);
  });
  await part('Copies of a file in two folders', async () => {
    const f = ['k1', 'k2'].map(k => { fs.mkdirSync(D(k), { recursive: true }); fs.writeFileSync(path.join(D(k), 'sheet.pdf'), orig); return path.join(D(k), 'sheet.pdf'); });
    const a = await start(f[0]); await a.run(`flip(false);add('ONLY K1');await w(800)`);
    const b = await another(a, f[1]), seen = await b.run('return texts()');
    await b.run(`add('K2');await w(800)`); await a.run('await save(false);await w(500)');
    const r = await b.run('const v=localStorage.getItem(storeKey());return [v&&JSON.parse(v)[0].map(o=>o.text),storeKey()]');
    ok('Recovery: copies of a file in two folders do not share a snapshot', J(seen) === '[]' && J(r[0]) === '["K2"]' && !/k2|layr-cr/.test(r[1]), [seen, r]);
    await sleep(7000); await kill();
    const c = await start(f[1]), again = await c.run('return texts()');
    ok('Recovery: the snapshot is found again under the path', J(again) === '["K2"]', again);
    await kill(); fs.writeFileSync(D('old.pdf'), orig);
    const d = await start(D('a.pdf'));
    const took = await d.run(`const k=storeKey(),o=k.slice(0,-S.pk.length-1).replace(':a.pdf:',':old.pdf:');localStorage.setItem(o,JSON.stringify([[{type:'text',x:20,y:20,text:'OLD KEY',fs:14,color:'#000000',lw:0,orient:'h'}]]));localStorage.setItem(o+':notes','old note');window.__o=o;return S.pk.length`);
    await second(D('old.pdf'));
    const t = await d.run(`await w(1500);return [S.name,texts(),S.notes,localStorage.getItem(__o),localStorage.getItem(__o+':notes'),localStorage.getItem(storeKey()+':notes')]`);
    ok('Recovery: data under a key without the path is taken over', took === 20 && J(t) === J(['old.pdf', ['OLD KEY'], 'old note', null, null, 'old note']), [took, t]);
  });
  await part('Recovery after "save as"', async () => {
    const a = await start(D('a.pdf')); 
    fs.writeFileSync(D('pick.txt'), 'copy.pdf');
    await a.run(`flip(false);add('COPY');await save(true);await w(500);add('LATER');await w(1200)`); await sleep(7000); await kill();
    const got = await (await start(D('copy.pdf'))).run('return texts()'); await kill();
    const src = await (await start(D('a.pdf'))).run('return texts()');
    ok('Recovery: after "save as" the snapshot belongs to the copy', J(got) === J(['COPY', 'LATER']) && J(src) === '[]', [got, src]);
    await kill(); fs.rmSync(D('ren.pdf'), { force: true });
    const c = await start(D('c.pdf')); await c.run(`flip(false);add('RENAMED');await w(800);fnStart();const i=document.querySelector('.fname-in');i.value='ren';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));await w(1000)`); await sleep(7000); await kill();
    const ren = await (await start(D('ren.pdf'))).run('return texts()');
    ok('Recovery: the snapshot follows a rename', J(ren) === J(['RENAMED']), ren);
  });
  await part('Settings changed in two windows', async () => {
    const a = await start(D('a.pdf')), b = await another(a);
    const change = n => `spAdd('Wort${n}');KB_USER[KB_DEF[${n}].id]='Ctrl+Alt+${n}';kbSave();const s=Object.keys(SYM)[${n}];SYM_HID.add(s);symHidSave();const t=TOOLS.filter(t=>t!=='-'&&t.id!=='select'&&t.bar!==false)[${n}];TB_HID.add(t.id);tbSave();await w(700);return [KB_DEF[${n}].id,s,t.id]`;
    const x = await a.run(change(1)), y = await b.run(change(2));
    const all = w => w.run(`const g=k=>JSON.parse(localStorage.getItem('pdfwerkbank:'+k));const has=(n,i,s,t)=>[g('dict').includes(n)&&SP.user.has(n),!!g('keys')[i]&&!!KB_USER[i],g('symhide').includes(s)&&SYM_HID.has(s),g('toolbar').hidden.includes(t)&&document.querySelector('.tool[data-t="'+t+'"]').classList.contains('tb-off')===TB_HID.has(t)&&TB_HID.has(t)];return [has('Wort1',...${J(x)}),has('Wort2',...${J(y)})].flat()`);
    await a.run('tbApply()'); await b.run('tbApply()');
    const r = [await all(a), await all(b)];
    ok('Windows: dictionary, shortcuts, hidden symbols and toolbar of both windows are kept', r.flat().length === 16 && r.flat().every(v => v === true), r);
    await b.run(`spRemove(['Wort1']);await w(500)`);
    ok('Windows: a word removed in one window does not come back from the other', J(await a.run(`spAdd('Wort3');await w(300);return JSON.parse(localStorage.getItem('pdfwerkbank:dict'))`)) === J(['Wort2', 'Wort3']));
  });
  await part('Old Mac line endings', async () => {
    fs.writeFileSync(D('mac.md'), 'a\rb\r'); const a = await start(D('a.pdf')); await a.run('flip(true)'); await a.open('mac.md');
    const r = await a.run(`const t=md('mac.md'),note=!document.getElementById('mdNote').hidden;type(t,t.md.ta.value+'c');await w(3500);return [note,t.md.mixed,t.md.dirty]`), disk = rd('mac.md');
    const s = await a.run(`return [await mdSaveTab(md('mac.md'),false),await mdSaveTab(md('mac.md'),false)]`);
    ok('Markdown: a file with only old Mac line endings is not rewritten silently', J(r) === J([true, true, true]) && disk === 'a\rb\r' && J(s) === J([false, true]) && rd('mac.md') === 'a\nb\nc', [r, disk, s, rd('mac.md')]);
  });
  await part('Closing all, change while another window is asked', async () => {
    const a = await start(D('a.pdf')); await a.run('flip(false)'); await a.open('one.md');
    const b = await another(a, D('b.pdf')); await b.open('two.md'); await b.run(`type(md('two.md'),'thrown away\\n')`);
    answer('1 5000'); await close(a, 'closeAll'); await sleep(2500);
    answer('2'); await a.run(`type(md('one.md'),'typed late\\n')`); await sleep(5000);
    const n = await count(2), text = n === 2 && await a.run(`return [md('one.md').md.ta.value,md('one.md').md.dirty,closeAsked]`);
    ok('Close all: a window changed while another one was asked is asked itself', n === 2 && J(text) === J(['typed late\n', true, false]), [n, text]);
    answer('1'); await close(a, 'closeAll');
    const left = await count(0);
    ok('Close all: closes once every answer holds', left === 0 && rd('two.md') === 'two.md original\n', left);
  });
  await part('Closing a Markdown tab fails', async () => {
    const a = await start(D('a.pdf')); await a.run('flip(false)'); await a.open('one.md');
    await a.run(`type(md('one.md'),'typed\\n');await w(3300)`); const had = draftOf('one.md')?.text;
    const r = await a.run(`const p=TABS.find(t=>t.kind!=='md'),b=p.snap.bytes;p.snap.bytes=new Uint8Array([1,2,3]);const t=md('one.md');await tabClose(t);await tabClose(t);await w(500);p.snap.bytes=b;return [TAB===t,t.md.dirty,t.md.ta.value]`);
    ok('Markdown: a tab that stays because its neighbour cannot be loaded keeps its draft', had === 'typed\n' && J(r) === J([true, true, 'typed\n']) && draftOf('one.md')?.text === 'typed\n', [had, r, draftOf('one.md')?.text]);
    await a.run(`await w(4500);const t=md('one.md');await tabClose(t);await tabClose(t);await w(500)`);
    ok('Markdown: closing it for real removes the draft', !draftOf('one.md') && !(await a.run(`return !!md('one.md')`)));
  });
  // blocks the page for a while, like a very large file does
  const busy = (w, ms) => w.send('Runtime.evaluate', { expression: `{const t=Date.now();while(Date.now()-t<${ms});}` });   // no timer: they run late in a covered window
  const asked = () => { try { return rd('close-asked.txt'); } catch (e) { return ''; } }, SAVE = /^(Speichern\|Nicht speichern\|Abbrechen|Save\|.*\|Cancel)$/;
  await part('Busy page is not a dead page', async () => {
    let a = await start(D('a.pdf')); await a.run(`flip(false);add('BUSY');await w(600)`);
    answer('2'); await busy(a, 4000); await sleep(200); await closeOutside(); await sleep(6000);
    const one = [await count(1), asked()];
    ok('Close: a page that is busy for a few seconds gets the normal question', one[0] === 1 && SAVE.test(one[1]), one);
    fs.rmSync(D('close-asked.txt')); answer('0 8000'); await busy(a, 11000); await sleep(200); await closeOutside(); await sleep(9000); const dead = asked();
    answer('2'); await sleep(9000);
    const two = [await count(1), asked(), await a.run('return S.dirty')];
    ok('Close: a page that comes back while "does not answer" is shown gets the normal question', /^(Schließen|Close)\|/.test(dead) && two[0] === 1 && SAVE.test(two[1]) && two[2] === true, [dead, two]);
    await a.run('undo();S.dirty=false'); fs.rmSync(D('close-asked.txt')); await busy(a, 4000); await sleep(200); await closeOutside();
    const left = await count(0); ok('Close: a busy page without changes closes without a question', left === 0 && !asked(), [left, asked()]);
  });
  await part('Closing all, dead page comes back', async () => {
    const a = await start(D('a.pdf')); await a.run(`flip(false);add('BACK');await w(600)`);
    const b = await another(a, D('b.pdf')); await b.run(`add('B');await w(600)`);
    answer('0'); await busy(a, 13000); await sleep(200); await close(b, 'closeAll'); await sleep(7500); const dead = asked();
    answer('1 7000'); await sleep(4000); answer('2'); await sleep(7000);
    const n = await count(2), r = n === 2 && await a.run('return [S.dirty,texts()]');
    ok('Close all: a window that did not answer is asked properly once it does', /^(Schließen|Close)\|/.test(dead) && n === 2 && J(r) === J([true, ['BACK']]) && SAVE.test(asked()), [dead, n, r, asked()]);
  });
  await part('Closing all, discarded window changed again', async () => {
    const a = await start(D('a.pdf')); await a.run('flip(false)'); await a.open('one.md'); await a.run(`type(md('one.md'),'throw away\\n')`);
    const b = await another(a, D('b.pdf')); await b.run(`add('B');await w(600)`);
    answer('1 2500'); await close(b, 'closeAll'); await sleep(1500); answer('1 6000'); await sleep(3500);
    await a.run(`type(md('one.md'),'typed after the answer\\n')`); answer('2'); await sleep(6000);
    const n = await count(2), text = n === 2 && await a.run(`return [md('one.md').md.ta.value,md('one.md').md.dirty]`);
    ok('Close all: changes made after "Don\'t save" are asked about again', n === 2 && J(text) === J(['typed after the answer\n', true]), [n, text]);
    answer('1'); await close(a, 'closeAll');
    const left = await count(0);
    ok('Close all: "Don\'t save" for every window closes without asking twice', left === 0 && rd('one.md') === 'one.md original\n', left);
  });
  await part('Closing all, change while a busy window is polled', async () => {
    const a = await start(D('a.pdf')); await a.run('flip(false)'); await a.open('one.md'); await a.run(`type(md('one.md'),'throw away\\n');await w(3300)`);
    const b = await another(a, D('b.pdf')); await b.run(`add('B');await w(600)`);
    answer('1 2500'); await close(b, 'closeAll'); await sleep(1500); answer('1 4000'); await sleep(2000);
    await busy(b, 7000); await sleep(4300); answer('2'); await a.run(`type(md('one.md'),'typed while waiting\\n')`); await sleep(7000);
    const n = await count(2), text = n === 2 && await a.run(`return [md('one.md').md.ta.value,md('one.md').md.dirty]`);
    ok('Close all: a window changed while a busy one was polled is asked again and keeps the text', n === 2 && J(text) === J(['typed while waiting\n', true]) && draftOf('one.md')?.text === 'typed while waiting\n', [n, text, draftOf('one.md')?.text]);
  });
  await part('Change after "Don\'t save"', async () => {
    const a = await start(D('a.pdf')); await a.run('flip(false)'); await a.open('one.md'); await a.run(`type(md('one.md'),'throw away\\n');await w(3300)`);
    answer('1 3000'); await close(a); await sleep(1500); answer('2'); await a.run(`type(md('one.md'),'typed after\\n')`); await sleep(5000);
    const n = await count(1), text = n === 1 && await a.run(`return md('one.md').md.ta.value`);
    ok('Close: the page refuses to discard what was typed after the answer, and it is asked again', n === 1 && text === 'typed after\n' && draftOf('one.md')?.text === 'typed after\n', [n, text, draftOf('one.md')?.text]);
  });
  await part('Closing all, discarded window goes silent', async () => {
    const a = await start(D('a.pdf')); await a.run('flip(false)'); await a.open('one.md'); await a.run(`type(md('one.md'),'maybe more\\n');await w(3300)`);
    const b = await another(a, D('b.pdf')); await b.run(`add('B');await w(600)`);
    answer('1 2500'); await close(b, 'closeAll'); await sleep(1500); answer('1 4000'); await sleep(2500);
    await busy(a, 25000); await sleep(200); answer('1'); await sleep(20000);
    const n = await count(2), q = asked(), text = await a.run(`return md('one.md').md.ta.value`);
    ok('Close all: a window that goes silent after "Don\'t save" is asked again and keeps its draft', n === 2 && /^(Schließen|Close)\|/.test(q) && text === 'maybe more\n' && draftOf('one.md')?.text === 'maybe more\n', [n, q, text, draftOf('one.md')?.text]);
    answer('1 2500'); await close(b, 'closeAll'); await sleep(3500); await busy(a, 5500);
    const left = await count(0);
    ok('Close all: a window that is only busy for a few seconds closes without another question', left === 0 && SAVE.test(asked()) && !draftOf('one.md'), [left, asked()]);
  });
  await part('Recovery, stale base', async () => {
    const a = await start(D('a.pdf'));
    const r = await a.run(`flip(false);const k=storeKey()+':b';localStorage.setItem(k,'{"b":"old"}');add('X');await w(800);return [S.recB,localStorage.getItem(k),localStorage.getItem(storeKey())!=null]`);
    ok('Recovery: a snapshot of a file without Layr data keeps no base of an older version', J(r) === J(['', null, true]), r);
  });
  await part('Recovery with full storage', async () => {
    const a = await start(D('a.pdf'));
    // 3.10 keys while nothing more can be stored; c.pdf: the snapshot of a look-alike with two pages
    await a.run(`const len=S.bytes.length,o=n=>'pdfwerkbank:'+n+':'+len+':'+S.fpOld,pg=[{type:'text',x:20,y:20,text:'FROM 3.10',fs:14,color:'#000000',lw:0,orient:'h'}];
      localStorage.setItem(o('b.pdf'),JSON.stringify([pg]));localStorage.setItem(o('b.pdf')+':notes','old note');localStorage.setItem(o('c.pdf'),JSON.stringify([pg,[]]));localStorage.setItem(o('c.pdf')+':notes','not mine');
      Storage.prototype.setItem=()=>{throw new Error('full')}`);
    const look = 'await w(1500);return [S.name,texts(),S.notes]';
    await second(D('b.pdf')); const b = await a.run(look); await second(D('c.pdf')); const c = await a.run(look);
    ok('Recovery: data under a 3.10 key is found even when the storage is full, not that of a look-alike', J(b) === J(['b.pdf', ['FROM 3.10'], 'old note']) && J(c) === J(['c.pdf', [], '']), [b, c]);
  });
  await part('Recovery while the folder is gone', async () => {
    const put = (n, b) => { fs.mkdirSync(D(n), { recursive: true }); fs.writeFileSync(path.join(D(n), 'sheet.pdf'), b); return path.join(D(n), 'sheet.pdf'); };
    for (const n of ['m1', 'm2', 'away']) fs.rmSync(D(n), { recursive: true, force: true });
    const f = put('m1', orig), list = path.join(profile, 'PDF-Werkbank', 'recovery-paths.json');
    await unsaved(await start(f)); await kill();
    const saved = fs.readFileSync(f); fs.writeFileSync(list, '{}'); fs.renameSync(D('m1'), D('away'));
    const copy = await start(put('m2', saved)), c = await state(copy), listed = fs.existsSync(list);
    await copy.run(`flip(false);add('COPY');await w(800);await save(false);await w(500)`); await sleep(7000); await kill();
    fs.renameSync(D('away'), D('m1'));
    const back = await state(await start(f));
    ok('Recovery: a copy opened while the folder of the original is gone leaves the changes of the original alone', J(c) === J([['SAVED'], '', false]) && J(back) === J([['SAVED', 'UNSAVED'], 'note', true]), [c, back]);
    ok('Recovery: the path list of an earlier build is deleted at the start', !listed);
  });
  await part('Rename while the tab is left', async () => {
    fs.rmSync(D('ren2.pdf'), { force: true });
    const a = await start(D('a.pdf')); await a.run('flip(false)'); await a.open('one.md');
    const r = await a.run(`const p=TABS.find(t=>t.kind!=='md'),m=md('one.md');await tabSwitch(p);add('LEFT');await w(800);
      const f=tabSwitch_;fnStart();const i=document.querySelector('.fname-in');i.value='ren2';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));f(m);
      await w(1000);const r=[document.getElementById('fname').textContent,p.snap&&p.snap.name];await tabSwitch(p);await w(500);r.push(S.name,texts(),S.pk===await werkbank.docKey(),JSON.parse(localStorage.getItem(storeKey())||'[[]]')[0].length);return r`);
    ok('Rename: a tab that was left meanwhile gets the new name and keeps its snapshot, the tab in front keeps its own', J(r) === J(['one.md', 'ren2.pdf', 'ren2.pdf', ['LEFT'], true, 1]) && fs.existsSync(D('ren2.pdf')), r);
  });
  await part('Discard that does not end in closing', async () => {
    const a = await start(D('a.pdf')); await a.run(`flip(false);add('STAYS');await w(600)`);
    const late = await a.run(`const f=tkFlush;tkFlush=()=>{const t=Date.now();while(Date.now()-t<300);f()};const r=__wbDiscard((S.rev||0)+mdRev,Date.now()+100);tkFlush=f;return [r,recOff]`);
    ok('Close: a discard that runs out of time while flushing does nothing', J(late) === J([false, false]), late);
    // the page discards, but main gets no confirmation: it asks again, and that question is cancelled
    await a.run(`S.recB='[]';saveRun();const f=__wbDiscard,b=()=>localStorage.getItem(storeKey()+':b')!==null;window.__b=[b()];__wbDiscard=(r,u)=>{window.__off=f(r,u)&&recOff;__b.push(b());return false}`);
    answer('1 2000'); await close(a); await sleep(1000); answer('2'); await sleep(4000);
    const r = [await count(1), await a.run(`return [window.__off,recOff,__b[0],__b[1],localStorage.getItem(storeKey()+':b')!==null]`)];
    ok('Close: a window that stays open after a discard writes recovery snapshots again', J(r) === J([1, [true, false, true, false, true]]), r);
  });
  await part('Recovery of a PDF without Layr data', async () => {
    let a = await start(D('a.pdf')); await a.run(`flip(false);add('WORK');await w(1200)`); await sleep(7000); await kill();
    a = await start(D('a.pdf')); const got = await a.run('return [texts(),S.dirty,TABS.some(tabDirty)]');
    await a.run(`S.pages[0].objs=[];markDirty();await w(1200)`); await sleep(7000); await kill();
    const empty = await (await start(D('a.pdf'))).run('return [texts(),S.dirty]');
    ok('Recovery: objects that the file lacks come back unsaved, an empty snapshot changes nothing', J(got) === J([['WORK'], true, true]) && J(empty) === J([[], false]) && fs.readFileSync(D('a.pdf')).equals(orig), [got, empty]);
  });
  await part('Discard of PDFs without Layr data', async () => {
    let a = await start(D('a.pdf')); await a.run(`flip(false);add('GONE A');await w(600)`);
    for (const n of ['b', 'c']) { await second(D(n + '.pdf')); await a.run(`add('GONE ${n.toUpperCase()}');await w(600)`); }
    const had = await a.run(`return [S.name,...TABS.map(t=>localStorage.getItem(snapKey(t===TAB?S:t.snap))!==null)]`);
    await sleep(7000);
    const tab = await a.run(`const t=TABS.find(t=>t.snap&&t.snap.name==='b.pdf'),k=snapKey(t.snap);await tabClose(t);await tabClose(t);return [TABS.length,localStorage.getItem(k)]`);
    answer('1'); await close(a); const left = await count(0); await kill();
    a = await start(D('a.pdf')); await a.run('flip(true)'); const got = [];
    for (const n of ['a', 'b', 'c']) { if (n !== 'a') await second(D(n + '.pdf')); got.push(await a.run('const r=[S.name,texts(),S.dirty];await w(4000);return r')); }
    const same = ['a.pdf', 'b.pdf', 'c.pdf'].map(n => fs.readFileSync(D(n)).equals(orig));
    ok('Discard: closing a tab in the background, or the window with several tabs, brings nothing back and autosave leaves the files alone',
      J([had, tab, left]) === J([['c.pdf', true, true, true], [2, null], 0]) && J(got) === J([['a.pdf', [], false], ['b.pdf', [], false], ['c.pdf', [], false]]) && J(same) === J([true, true, true]), [had, tab, left, got, same]);
  });
  await part('Cancelled discard, then a crash', async () => {
    let a = await start(D('a.pdf')); await a.run(`flip(false);add('KEEP A');await w(600)`);
    await second(D('b.pdf')); await a.run(`add('KEEP B');await w(600);const f=__wbDiscard;__wbDiscard=(r,u)=>{f(r,u);window.__n=TABS.filter(t=>localStorage.getItem(snapKey(t===TAB?S:t.snap))!==null).length;return false}`);
    answer('1 2000'); await close(a); await sleep(1000); answer('2'); await sleep(4000);
    const n = [await count(1), await a.run('return window.__n')]; await sleep(7000); await kill();
    a = await start(D('a.pdf')); const got = [await a.run('flip(false);return [texts(),S.dirty]')]; await second(D('b.pdf')); got.push(await a.run('return [texts(),S.dirty]'));
    ok('Discard: when the window stays open after all, a later crash still restores every tab', J(n) === J([1, 0]) && J(got) === J([[['KEEP A'], true], [['KEEP B'], true]]), [n, got]);
  });
  await part('Discard next to the same document', async () => {
    const a = await start(D('a.pdf'));
    const r = await a.run(`flip(false);const b=S.bytes.slice(),two=()=>tabGate(()=>tabOpenWith(()=>{werkbank.newDoc();return tabLoad(b.slice(),'same.pdf')},true)),kept=()=>JSON.parse(localStorage.getItem(k)||'[[]]')[0].map(o=>o.text),r=[];
      await two();add('MINE');await w(600);const k=storeKey(),first=TAB;await two();S.pages[0].objs=[];add('OTHER');await w(600);const t=TAB;r.push(storeKey()===k,kept());
      await tabSwitch(first);await tabClose(t);await tabClose(t);r.push(TABS.includes(t),kept());
      await two();S.pages[0].objs=[];add('OTHER');await w(600);const u=TAB;await tabClose(u);await tabClose(u);r.push(TABS.includes(u),kept());return r`);
    ok('Discard: another tab with the same document keeps the snapshot of its own changes', J(r) === J([true, ['OTHER'], false, ['MINE'], false, ['MINE']]), r);
  });
  await part('Discard in one of two folders', async () => {
    const put = n => { fs.mkdirSync(D(n), { recursive: true }); const f = path.join(D(n), 'twin.pdf'); fs.writeFileSync(f, orig); return f; }, f1 = put('t1'), f2 = put('t2');
    let a = await start(f1); await a.run(`flip(false);add('ONE');await w(600)`);
    const b = await another(a, f2); await b.run(`flip(false);add('TWO');await w(600)`);
    answer('1'); await close(a); const left = await count(1); await sleep(7000); await kill();
    const got = []; for (const f of [f1, f2]) { a = await start(f); got.push(await a.run('flip(false);return texts()')); await kill(); }
    ok('Discard: an equal file from another folder in another window still comes back after a crash', left === 1 && J(got) === J([[], ['TWO']]), [left, got]);
  });
  // a 3.10 snapshot (no path in its key) of a look-alike, then an untouched copy in another folder is opened with autosave on
  const lookAlike = async (n = 'copy') => {
    const f = path.join(D(n), 'a.pdf'); fs.rmSync(D(n), { recursive: true, force: true }); fs.mkdirSync(D(n)); fs.writeFileSync(f, orig);
    const a = await start(D('b.pdf'));
    await a.run(`flip(true);localStorage.setItem('pdfwerkbank:a.pdf:'+S.bytes.length+':'+S.fpOld,JSON.stringify([[{type:'text',x:20,y:20,w:120,h:20,text:'FOREIGN',fs:14,color:'#000000',lw:0,orient:'h'}]]))`);
    await second(f); return { a, f, same: () => fs.readFileSync(f).equals(orig) };
  };
  const held = `[texts(),S.dirty,S.autoSave]`, HELD = [['FOREIGN'], true, true];
  await part('Restored objects and autosave', async () => {
    const { a, same } = await lookAlike(), r = [], step = async (name, code) => { const v = await a.run(`${code};await w(3500);return ${held}`); r.push([name, v, same()]); };
    await step('open', '');
    await step('tab switch', `const t=TAB,o=TABS.find(x=>x!==t);await tabSwitch(o);window.__o=[S.dirty,texts()];await w(3000);await tabSwitch(t)`);
    await a.open('one.md'); await step('Markdown tab', `await w(3000);await tabSwitch(TABS.find(t=>t.snap&&t.snap.name==='a.pdf'))`);
    await step('split view', `await spvOpen(true);await w(500);await spvOpen(false)`);
    await step('click without a change', 'markDirty()');
    await step('autosave off and on', 'flip(false);flip(true)');
    ok('Restored objects: unsaved, but autosave never writes them by itself', r.every(([, v, eq]) => J(v) === J(HELD) && eq) && J(await a.run('return window.__o')) === J([false, []]), r);
    const other = await a.run(`const t=TAB;await tabSwitch(TABS.find(t=>t.snap&&t.snap.name==='b.pdf'));add('OWN');await w(4000);const r=[S.name,S.dirty];await tabSwitch(t);return r`);
    ok('Restored objects: other tabs are still saved automatically', J(other) === J(['b.pdf', false]) && !fs.readFileSync(D('b.pdf')).equals(orig) && same(), other);
    const back = await a.run(`undo();const r=[texts()];await w(3500);redo();r.push(texts());await w(3500);return r`);
    ok('Restored objects: undo removes them, the file stays as it is', J(back) === J([[], ['FOREIGN']]) && same(), back);
    const edit = await a.run(`add('MINE');await w(4000);return [texts(),S.dirty]`), saved = !same();
    ok('Restored objects: after a real change autosave writes again', J(edit) === J([['FOREIGN', 'MINE'], false]) && saved, [edit, saved]);
  });
  await part('Restored objects, closing', async () => {
    let { a, f, same } = await lookAlike();
    await a.run('const t=TAB;await tabSwitch(TABS.find(x=>x!==t));await w(500)');
    answer('2'); await close(a); await sleep(4000); const kept = [await count(1), fs.existsSync(D('close-asked.txt')), same()];
    answer('1'); await close(a); const left = await count(0); await kill();
    a = await start(f); const got = await a.run('await w(3500);return [texts(),S.dirty]');
    ok('Restored objects: closing asks, "Don\'t save" leaves the file alone and nothing comes back', J([kept, left, got]) === J([[1, true, true], 0, [[], false]]) && same(), [kept, left, got, same()]);
    await kill(); ({ a, f, same } = await lookAlike('copy2'));
    const tab = await a.run(`const t=TAB,n=TABS.length;await tabClose(t);const r=[TABS.length===n];await tabClose(t);r.push(TABS.length===n-1,Object.keys(localStorage).some(k=>/:a\\.pdf:/.test(k)));return r`);
    await second(f); const again = await a.run('await w(3500);return [S.name,texts(),S.dirty]');
    ok('Restored objects: closing the tab asks first, nothing comes back', J(tab) === J([true, true, false]) && J(again) === J(['a.pdf', [], false]) && same(), [tab, again, same()]);
    await kill(); ({ a, f, same } = await lookAlike('copy3'));
    const b = await another(a, D('c.pdf')); fs.rmSync(D('close-asked.txt'), { force: true });
    answer('2'); await close(b, 'closeAll'); await sleep(4000); const all = [await count(2), fs.existsSync(D('close-asked.txt')), same()];
    answer('0'); await close(b, 'closeAll'); all.push(await count(0), same()); await kill();
    a = await start(f); all.push(await a.run('return [texts(),S.dirty]'));
    ok('Restored objects: closing everything asks, only "Save" writes them', J(all) === J([2, true, true, 0, false, [['FOREIGN'], false]]), all);
  });
  await part('Cancelled discard after a page change', async () => {
    let a = await start(D('a.pdf'));
    // the file on disk still has one page, so only the entry under the key of its bytes can bring the work back
    const grow = `add('BEFORE '+S.name);await w(700);{const d=await PDFLib.PDFDocument.load(S.bytes);d.addPage([300,300]);const nb=await d.save(),objs=S.pages.map(p=>p.objs).concat([[]]);__k.push(storeKey());await openPdf(nb,S.name,{objs,keepHist:true});markDirty();await w(700)}`;
    await a.run(`flip(false);window.__k=[];${grow}`); await second(D('b.pdf'));
    await a.run(`${grow};const f=__wbDiscard;__wbDiscard=(r,u)=>{f(r,u);window.__n=__k.filter(k=>localStorage.getItem(k)!==null).length;return false}`);
    answer('1 2000'); await close(a); await sleep(1000); answer('2'); await sleep(4000);
    const n = [await count(1), await a.run('return [__k.length,__n,__k.filter(k=>localStorage.getItem(k)!==null).length,typeof recGone==="undefined"?0:recGone.size]')]; await sleep(7000); await kill();
    a = await start(D('a.pdf')); const got = [await a.run('flip(false);return [texts(),S.dirty]')]; await second(D('b.pdf')); got.push(await a.run('return [texts(),S.dirty]'));
    ok('Discard: when the window stays open, the entries of earlier page versions come back too', J(n) === J([1, [2, 0, 2, 0]]) && J(got) === J([[['BEFORE a.pdf'], true], [['BEFORE b.pdf'], true]]), [n, got]);
    // a tab that is really closed gets nothing back
    const gone = await a.run(`window.__k=[];${grow};const o=TABS.find(t=>t!==TAB),t=TAB;await tabSwitch(o);await tabClose(t);await tabClose(t);return [TABS.length,__k.filter(k=>localStorage.getItem(k)!==null).length,typeof recGone==="undefined"?0:recGone.size]`);
    ok('Discard: a tab that is closed gets no entries back', J(gone) === J([1, 0, 0]), gone);
  });
  await part('Restored objects after a filled form', async () => {
    let a = await start(D('b.pdf'));
    const form = Buffer.from(await a.run(`const d=await PDFLib.PDFDocument.create(),p=d.addPage([300,300]),t=d.getForm().createTextField('n1');t.setText('x');t.addToPage(p,{x:20,y:200,width:120,height:24});return Array.from(await d.save())`)); await kill();
    fs.writeFileSync(D('form.pdf'), form);
    a = await start(D('form.pdf')); const f = path.join(D('copy4'), 'a.pdf'); fs.rmSync(D('copy4'), { recursive: true, force: true }); fs.mkdirSync(D('copy4')); fs.writeFileSync(f, orig);
    // the file of the look-alike is not the one that is open: its 3.10 key needs the length and fingerprint of its own bytes
    const filled = await a.run(`flip(true);const b=new Uint8Array(${J([...orig])});localStorage.setItem('pdfwerkbank:a.pdf:'+b.length+':'+await docFp(b,1),JSON.stringify([[{type:'text',x:20,y:20,w:120,h:20,text:'FOREIGN',fs:14,color:'#000000',lw:0,orient:'h'}]]));fmSet('n1','CHANGED');await w(4000);return [S.form.n1,S.formInit.n1]`);
    await second(f); const r = await a.run(`await w(1500);markDirty();const r=[S.name,recHeld()];await w(3500);return [...r,...${held}]`);
    ok('Restored objects: opened after a filled form, a click without a change still writes nothing', J(filled) === J(['CHANGED', 'x']) && J(r) === J(['a.pdf', true, ...HELD]) && fs.readFileSync(f).equals(orig), [filled, r]);
  });
  await part('Discarded tab whose neighbour does not load', async () => {
    let a = await start(D('b.pdf')); await second(D('a.pdf'));
    // the file on disk still has one page, so only the entries under the key of its bytes can bring the work back
    const r = await a.run(`flip(false);add('BEFORE');await w(700);const k=storeKey(),sfx=['',':notes',':tasks',':b'],due=()=>JSON.parse(localStorage.getItem('pdfwerkbank:cardsdue')||'{}'),has=()=>[...sfx.map(x=>localStorage.getItem(k+x)),due()[k]?.n];
      const d=await PDFLib.PDFDocument.load(S.bytes);d.addPage([300,300]);await openPdf(await d.save(),S.name,{objs:S.pages.map(p=>p.objs).concat([[]]),keepHist:true});markDirty();await w(700);
      localStorage.setItem(k+':notes','old note');localStorage.setItem(k+':tasks','[{"t":"old","d":false}]');localStorage.setItem(k+':b','{"b":"x"}');localStorage.setItem('pdfwerkbank:cardsdue',JSON.stringify({...due(),[k]:{name:'a.pdf',n:3,due:3,next:'2020-01-01',day:'2020-01-01',t:1}}));
      const before=has(),nb=TABS.find(x=>x!==TAB),good=nb.snap.bytes;nb.snap.bytes=new Uint8Array([1,2,3]);const t=TAB;await tabClose(t);await tabClose(t);await w(1000);
      const r=[TABS.length,TAB===t,S.dirty,before.every(v=>v!=null),JSON.stringify(has())===JSON.stringify(before),localStorage.getItem(storeKey())!==null,typeof recGone==='undefined'?0:recGone.size];
      window.__close=async()=>{nb.snap.bytes=good;const c=storeKey();await tabClose(t);await tabClose(t);await w(500);return [TABS.length,S.name,has().every(v=>v==null),localStorage.getItem(c),recGone.size]};return r`);
    ok('Discard: a tab that stays because its neighbour does not load keeps all its recovery entries', J(r) === J([2, true, true, true, true, true, 0]), r);
    const gone = await a.run('return await __close()');
    ok('Discard: once the neighbour loads, the closed tab leaves nothing behind', J(gone) === J([1, 'b.pdf', true, null, 0]), gone);
  });
  // NEXT PART
} catch (e) { ok('test run', false, String(e && e.stack || e)); }
finally {
  await kill();
  fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
