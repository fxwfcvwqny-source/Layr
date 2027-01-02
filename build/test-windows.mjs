// Several windows: a file open in one window is locked for the others, and closing a window releases it.
// Usage: node build/test-windows.mjs <path to layr wrapper/exe>   (needs a display; unpackaged runs only, uses the window and md test hooks)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { zip } from './docx-zip.mjs';

const exe = process.argv[2] && path.resolve(process.argv[2]); const PORT = 9343;
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-win-'), dir = fs.mkdtempSync(os.tmpdir() + '/layr-win-files-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile, APPDATA: profile, LAYR_MD_TEST_DIR: dir, LAYR_TEST_WINDOWS: '1', LAYR_MD_TEST_LINKS: '1' };
// a model download that never ends (test hook, unpackaged only): the installation stays busy until it is cancelled
const stall = http.createServer((q, res) => { res.writeHead(200, { 'content-length': '1000000' }); res.write(Buffer.alloc(100)); });
await new Promise(r => stall.listen(0, '127.0.0.1', r)); env.LAYR_ASR_URL = `http://127.0.0.1:${stall.address().port}/asr.bin`;
const { placeWindow } = createRequire(import.meta.url)('../app/mainutil.js');
const errLog = path.join(profile, 'stderr.txt');
const D = n => path.join(dir, n), J = JSON.stringify, pick = n => fs.writeFileSync(D('pick.txt'), n);
const sleep = ms => new Promise(r => setTimeout(r, ms));
// the fault file is swapped in as a whole: a plain rewrite empties it first, and the app that polls it would read '' and let the move succeed
const setFault = how => { fs.writeFileSync(D('move-fault.tmp'), how); fs.renameSync(D('move-fault.tmp'), D('move-fault')); };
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
const HELP = `const w=n=>new Promise(r=>setTimeout(r,n));const type=(t,v)=>{t.md.ta.value=v;t.md.ta.dispatchEvent(new Event('input'))};const flip=v=>{const c=document.getElementById('autoSave');c.checked=v;c.onchange({target:c})};const md=n=>TABS.find(t=>t.md&&t.md.name===n);const mds=()=>TABS.filter(t=>t.md).map(t=>t.md.name);`;
// connects to the next window that is not connected yet and returns its evaluate function
const attach = async (ready = true) => {
  let t = null; for (let i = 0; i < 60 && !t; i++) { await sleep(500); t = ((await pages()) || []).find(x => /index\.html/.test(x.url) && !known.has(x.id)); }
  if (!t) throw new Error('window did not open');
  known.add(t.id);
  const ws = new WebSocket(t.webSocketDebuggerUrl), waiting = new Map(); let seq = 0; sockets.push(ws);
  ws.onmessage = e => { const m = JSON.parse(e.data); const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const ev = code => new Promise((res, rej) => { const id = ++seq; const timer = setTimeout(() => { waiting.delete(id); rej(new Error('timeout ' + code.slice(0, 80))); }, 30000);
    waiting.set(id, m => { clearTimeout(timer); if (m.result?.exceptionDetails) rej(new Error(J(m.result.exceptionDetails).slice(0, 500))); else res(m.result?.result?.value); });
    ws.send(J({ id, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true } })); });
  for (let i = 0; ready && i < 60; i++) { if (await ev('typeof S==="object"&&!!S.bytes&&!tabBusy&&typeof mdAuto==="function"').catch(() => false)) break; await sleep(500); }
  await sleep(1500);
  const run = c => ev(`(async()=>{${HELP}${c}})()`);
  const cdp = (method, params) => new Promise(res => { const id = ++seq; waiting.set(id, res); ws.send(J({ id, method, params })); });
  return { id: t.id, ev, run, cdp, send: (method, params) => ws.send(J({ id: ++seq, method, params })), open: async n => { pick(n); return await run('return await mdOpenFile(null)'); } };
};
const start = async (...files) => {
  if (await pages()) throw new Error(`port ${PORT} is already in use`);
  proc = spawn(exe, [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox', ...files], { env, stdio: ['ignore', 'ignore', fs.openSync(errLog, 'a')] });
  return attach();
};
// a second start of the program hands its file to the running one and ends
const second = file => new Promise(res => { const p = spawn(exe, ['--no-sandbox', file], { env, stdio: 'ignore' }); const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) {} }, 20000); p.on('exit', () => { clearTimeout(t); setTimeout(res, 3000); }); });
const names = 'return TABS.filter(t=>!t.md).map(t=>t===TAB?S.name:t.snap&&t.snap.name)';
const count = async n => { let c = 0; for (let i = 0; i < 50; i++) { c = ((await pages()) || []).length; if (c === n) break; await sleep(200); } return c; };
const draftDir = path.join(profile, 'PDF-Werkbank', 'md-drafts');
const drafts = () => { try { return fs.readdirSync(draftDir).filter(n => n.endsWith('.json')).map(n => JSON.parse(fs.readFileSync(path.join(draftDir, n), 'utf8'))); } catch (e) { return []; } };

try {
  const first = await start();
  // a packaged app has no test hooks: native dialogs would block the run
  if ((await first.ev('werkbank.mdState()'))?.testHook !== true) { console.log('SKIP Multiple windows: needs the main-process test hooks (unpackaged only)'); await kill(); fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); process.exit(77); }
  const bytes = await first.ev('(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return Array.from(await d.save())})()');
  await kill();
  const orig = Buffer.from(bytes);
  for (const n of ['a.pdf', 'b.pdf']) fs.writeFileSync(D(n), orig);
  for (const n of ['one.md', 'two.md', 'draft.md', 'other.md']) fs.writeFileSync(D(n), n + ' original\n');

  const w1 = await start(D('a.pdf'));
  await w1.run('flip(false)');
  await w1.open('one.md');
  await w1.ev(`werkbank.winTest('open')`);
  const w2 = await attach();
  ok('Windows: the hook opens a second window that can call the main process', (await count(2)) === 2 && (await w2.ev(`werkbank.winTest('count')`)) === 2);

  const pdfDup = await w2.ev(`werkbank.recentOpen(${J(D('a.pdf'))})`);
  ok('Windows: a PDF open in the first window is refused in the second', !!pdfDup?.dup && !pdfDup.data, pdfDup);
  pick('one.md');
  const mdDup = await w2.ev(`werkbank.mdOpen(tabNewId(),null)`);
  ok('Windows: a Markdown file open in the first window is refused in the second', !!mdDup?.dup, mdDup);

  await w2.open('two.md');
  pick('one.md');
  const saveAs = await w2.run(`return await werkbank.mdSave(md('two.md').id,'from window two\\n',true,false)`);
  ok('Windows: "save as" onto a Markdown file of another window is refused', saveAs?.error === 'dup' && fs.readFileSync(D('one.md'), 'utf8') === 'one.md original\n', saveAs);

  const exp = async (name, target) => { pick(target); return await w2.ev(`werkbank.exportFile(${J(name)},new Uint8Array(${name.endsWith('.pdf') ? J(bytes) : J([...Buffer.from('exported text\n')])}))`); };
  const e1 = await exp('x.pdf', 'a.pdf'), e2 = await exp('x.md', 'one.md'), e3 = await exp('x.md', 'free.md');
  ok('Windows: export never overwrites a file of another window (a free name works)', e1 === null && e2 === null && e3 === 'free.md' && fs.readFileSync(D('a.pdf')).equals(orig) && fs.readFileSync(D('one.md'), 'utf8') === 'one.md original\n', [e1, e2, e3]);

  await w1.open('draft.md');
  await w1.run(`type(md('draft.md'),'unsaved\\n');await w(3300)`);
  const had = drafts().some(d => d.p === D('draft.md'));
  await w2.ev(`werkbank.winTest('open')`);
  const w3 = await attach(); await w3.run('await w(1500)');
  const left = drafts().find(d => d.p === D('draft.md')), seen = await w3.run('return mds()');
  ok('Windows: a new window leaves the draft of a file open elsewhere alone (no tab, no try counted)', had && left?.tries === 0 && left.text === 'unsaved\n' && !seen.includes('draft.md'), [had, left?.tries, seen]);
  await w3.ev(`setTimeout(()=>werkbank.winTest('close'),100)`);
  await count(2);

  await w2.ev(`werkbank.winTest('open',${J(D('a.pdf'))})`);
  const w4 = await attach();
  const name = await w4.ev('S.name');
  ok('Windows: a new window does not load a PDF that is already open', !/^a(\.pdf)?$/.test(name), name);
  await w4.ev(`setTimeout(()=>werkbank.winTest('close'),100)`);
  await count(2);

  await w2.ev(`werkbank.winTest('open',${J(D('b.pdf'))})`);
  const w5 = await attach();
  const held = await w1.ev(`werkbank.recentOpen(${J(D('b.pdf'))})`);
  await w5.open('other.md');
  pick('other.md');
  const heldMd = await w1.ev(`werkbank.mdOpen(tabNewId(),null)`);
  await w5.ev(`setTimeout(()=>werkbank.winTest('close'),100)`);
  const n = await count(2);
  const freeMd = await w1.open('other.md'), free = await w1.ev(`werkbank.recentOpen(${J(D('b.pdf'))}).then(r=>r&&{dup:r.dup,name:r.name})`);
  ok('Windows: closing a window releases its files', !!held?.dup && !!heldMd?.dup && n === 2 && freeMd === true && free?.name === 'b.pdf' && !free.dup, [held?.dup, heldMd, n, freeMd, free]);

  // w1 holds a.pdf again; it is gone from the disk but still belongs to that window
  await w1.ev(`werkbank.recentOpen(${J(D('a.pdf'))})`);
  fs.rmSync(D('a.pdf'));
  fs.writeFileSync(D('c.pdf'), orig);
  await w2.ev(`werkbank.winTest('open',${J(D('c.pdf'))})`);
  const w6 = await attach();
  const ren = await w6.ev(`werkbank.renameFile('a')`);
  ok('Windows: rename never takes the name of a file another window holds (gone from the disk)', ren?.error === 'exists' && fs.existsSync(D('c.pdf')), ren);
  await w6.ev(`werkbank.newDoc()`);
  const auto = await w6.ev(`werkbank.autoSave('a',new Uint8Array(${J(bytes)}),true,TAB.id)`);
  ok('Windows: autosave of a new sheet skips that name too', auto === 'a (2).pdf' && !fs.existsSync(D('a.pdf')), auto);
  await w6.ev(`setTimeout(()=>werkbank.winTest('close'),100)`);
  await count(2);
  fs.writeFileSync(D('a.pdf'), orig);

  await w2.ev(`werkbank.recentOpen(${J(D('a.pdf'))})`);
  ok('Windows: asking for a file of another window brings that window to the front', (await w1.ev(`werkbank.winTest('front')`)) === true && (await w2.ev(`werkbank.winTest('front')`)) === false);
  await w1.run(`flip(false)`);
  await w1.run(`type(md('draft.md'),'unsaved two\\n');await w(3300)`);
  fs.writeFileSync(D('close.txt'), '2');
  await w2.ev(`setTimeout(()=>werkbank.winTest('closeAll'),100)`); await sleep(2000);
  ok('Windows: closing all asks first; "Cancel" keeps every window and draft', (await count(2)) === 2 && drafts().some(d => d.p === D('draft.md')));
  fs.writeFileSync(D('close.txt'), '1');
  await w2.ev(`setTimeout(()=>werkbank.winTest('closeAll'),100)`);
  ok('Windows: closing all with "Don\'t save" closes every window and drops the draft', (await count(0)) === 0 && !drafts().some(d => d.p === D('draft.md')));

  // per window: close, crash, second start
  await kill();
  for (const n of ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf']) fs.writeFileSync(D(n), orig);
  fs.rmSync(D('close.txt')); fs.rmSync(draftDir, { recursive: true, force: true });
  const m1 = await start(D('a.pdf'));
  await m1.run('flip(false)');
  await m1.ev(`window.__mark=1;werkbank.winTest('open',${J(D('b.pdf'))})`);
  let m2 = await attach();
  await second(D('a.pdf'));
  const s1 = await m1.run(names), s2 = await m2.run(names);
  ok('Windows: a second start with a file that is open goes to the window that has it', (await m1.ev(`werkbank.winTest('front')`)) === true && J(s1) === J(['a.pdf']) && J(s2) === J(['b.pdf']), [s1, s2]);
  await second(D('c.pdf'));
  const n1 = await m1.run(names), n2 = await m2.run(names);
  ok('Windows: a second start with a new file goes to the window used last', J(n1) === J(['a.pdf', 'c.pdf']) && J(n2) === J(['b.pdf']), [n1, n2]);

  await m2.open('two.md');
  await m2.run(`type(md('two.md'),'typed\\n')`);
  fs.writeFileSync(D('close.txt'), '2');
  await m2.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await sleep(2000);
  const kept = await count(2);
  fs.writeFileSync(D('close.txt'), '1');
  await m2.ev(`setTimeout(()=>werkbank.winTest('close'),100)`);
  ok('Windows: each window asks and closes on its own', kept === 2 && (await count(1)) === 1 && (await m1.ev('window.__mark')) === 1 && fs.readFileSync(D('two.md'), 'utf8') === 'two.md original\n', [kept]);
  fs.rmSync(D('close.txt'));

  await m1.ev(`werkbank.winTest('open',${J(D('b.pdf'))})`);
  m2 = await attach();
  await m2.ev('window.__mark=2');
  const u = await m1.ev(`Promise.all([werkbank.updInstall(false),werkbank.updTerminal(),werkbank.updInstall(true)])`);
  const told = await m1.run(`const o=toast,seen=[];toast=(t,...a)=>{seen.push(t);return o(t,...a)};await updInstall();toast=o;return seen.join(' ')`);
  ok('Windows: installing an update is refused with a message while another window is open', u[0]?.error === 'windows' && u[1]?.error === 'windows' && u[2]?.error === 'nopending' && /alle anderen Layr-Fenster|all other Layr windows/.test(told), [u, told]);
  m2.send('Page.crash', {});
  await sleep(3000); known.delete(m2.id);
  const again = await attach();
  const back = await again.ev('[window.__mark||0,S.name]');
  ok('Windows: a crash reloads only the window it happened in, with its own file', again.id === m2.id && J(back) === J([0, 'b.pdf']) && (await m1.ev('window.__mark')) === 1, back);

  // "open in new window"
  await kill();
  for (const n of ['a.pdf', 'b.pdf']) fs.writeFileSync(D(n), orig);
  fs.rmSync(D('close.txt'), { force: true }); fs.rmSync(draftDir, { recursive: true, force: true });
  const t1 = await start(D('a.pdf'));
  const menu = name => t1.run(`const t=TABS.find(t=>(t===TAB?S.name:t.snap&&t.snap.name)===${J(name)});document.querySelector('.tab[data-id="'+t.id+'"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await w(200);const b=[...document.querySelectorAll('.hm-i')].map(b=>b.textContent+(b.getAttribute('aria-disabled')==='true'?' (off)':''));closeMenu();await w(400);return b`);
  const has = l => l.some(x => /^(In neuem Fenster öffnen|Open in new window)$/.test(x)), refused = l => l.some(x => /^(In neuem Fenster öffnen.*zuerst speichern|Open in new window.*save first).*\(off\)$/.test(x));
  await t1.run('flip(false)');
  await second(D('b.pdf'));
  await t1.run('await w(1500)');
  const l1 = await menu('b.pdf');
  await t1.run('markDirty();await w(300)');
  const l2 = await menu('b.pdf'), l3 = await menu('a.pdf');
  ok('Move: the menu item is ready for saved, unchanged PDF tabs and says "save first" for others', has(l1) && !has(l2) && refused(l2) && has(l3), [l1, l2, l3]);
  await t1.run('await tabMove(TAB);await w(500)');
  ok('Move: a changed tab is refused with "save first" and stays', (await count(1)) === 1 && J(await t1.run(names)) === J(['a.pdf', 'b.pdf']) && /zuerst speichern|save first/.test(await t1.ev(`(document.querySelector('.toast')||{}).textContent||''`)));
  const slow = await t1.run(`const o=tabRemove_,seen=[];tabRemove_=async(...a)=>{await w(700);seen.push(document.querySelector('.toast').textContent);return o(...a)};try{await tabMove(TABS.find(t=>t!==TAB))}finally{tabRemove_=o}await w(500);seen.push(document.querySelector('.toast').hidden);return seen`);
  ok('Move: a slow move says so after 300 ms, the message goes when it is done', /Neues Fenster wird geöffnet|Opening new window/.test(slow[0]) && slow[1] === true, slow);
  const t2 = await attach();
  const moved = [await t1.run(names), await t2.run(names)];
  ok('Move: the tab leaves the first window and opens in a new one', (await count(2)) === 2 && J(moved) === J([['b.pdf'], ['a.pdf']]), moved);
  ok('Move: the file now belongs to the new window only', !!(await t1.ev(`werkbank.recentOpen(${J(D('a.pdf'))})`))?.dup && (await t2.ev(`werkbank.autoSave('a',new Uint8Array(${J(bytes)}),false,TAB.id)`)) === 'a.pdf');
  ok('Move: a made-up ticket opens nothing', (await t1.ev(`werkbank.tabWindow('0123456789abcdef01')`)) === false && (await count(2)) === 2);
  await t2.run('flip(true);await w(500)');
  const on = await t1.run(`return [S.autoSave,document.getElementById('autoSave').checked]`);
  await t2.run('flip(false);await w(500)');
  const off = await t1.run(`return [S.autoSave,document.getElementById('autoSave').checked]`);
  ok('Windows: the autosave switch follows a change in another window', J(on) === J([true, true]) && J(off) === J([false, false]), [on, off]);

  // the move with real tickets, failures and changes in between
  await kill();
  for (const n of ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf']) fs.writeFileSync(D(n), orig);
  fs.rmSync(draftDir, { recursive: true, force: true });
  const v1 = await start(D('a.pdf'));
  await v1.run('flip(false)');
  await second(D('b.pdf')); await v1.run('await w(1500)');
  const toastSeen = 'const o=toast,seen=[];toast=(t,...a)=>{seen.push(t);return o(t,...a)};';
  const idOf = name => `TABS.find(t=>(t===TAB?S.name:t.snap&&t.snap.name)===${J(name)})`;
  const real1 = await v1.run(`const t=await werkbank.tabTicket(${idOf('a.pdf')}.id);return [typeof t,await werkbank.tabWindow(t),await werkbank.tabWindow(t)]`);
  ok('Move: a real ticket opens nothing while the tab still holds the file', J(real1) === J(['string', false, false]) && (await count(1)) === 1, real1);

  fs.rmSync(D('a.pdf'));
  const gone = await v1.run(`${toastSeen}await tabMove(${idOf('a.pdf')});await w(500);toast=o;return seen`);
  ok('Move: a missing file keeps the tab and says so', gone.some(x => /nicht lesen|cannot be read/.test(x)) && J(await v1.run(names)) === J(['a.pdf', 'b.pdf']) && (await count(1)) === 1, gone);
  fs.writeFileSync(D('a.pdf'), 'no pdf');
  const notPdf = await v1.run(`return await werkbank.tabTicket(${idOf('a.pdf')}.id)`);
  ok('Move: a file that is no PDF any more gives a read error', notPdf?.error === 'read', notPdf);
  fs.writeFileSync(D('a.pdf'), orig);

  fs.writeFileSync(D('hold-move'), '');
  await v1.run(`window.__seen=[];const o=toast;toast=(t,...a)=>{__seen.push(t);return o(t,...a)};window.__move=tabMove(TAB);await w(400)`);
  const locked = await v1.run(`const n=S.pages[0].objs.length;const e=new KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true});document.body.dispatchEvent(e);return [document.body.inert,e.defaultPrevented,tabMoving]`);
  await v1.run('markDirty()');
  fs.rmSync(D('hold-move'));
  const after = await v1.run(`await __move;await w(500);return [__seen,document.body.inert,tabMoving,TABS.length]`);
  ok('Move: input is locked during the move', J(locked) === J([true, true, true]), locked);
  ok('Move: a change during the move stops it', after[0].some(x => /währenddessen|meanwhile/.test(x)) && after[1] === false && after[2] === false && after[3] === 2 && (await count(1)) === 1, after);
  await v1.run('S.dirty=false;setSaveState()');

  await v1.ev(`werkbank.winTest('installing','1')`);
  const inst = await v1.run(`${toastSeen}await tabMove(TAB);await w(300);toast=o;return seen`);
  ok('Move: no new window while an update is being installed', inst.some(x => /Update/.test(x)) && J(await v1.run(names)) === J(['a.pdf', 'b.pdf']) && (await count(1)) === 1, inst);
  await v1.ev(`werkbank.winTest('installing','0')`);

  const broken = await v1.run(`${toastSeen}const keep=tabRemove_;tabRemove_=async()=>{throw new Error('test')};await tabMove(TAB);tabRemove_=keep;await w(300);toast=o;return [seen,tabMoving,document.body.inert]`);
  ok('Move: an error while removing the tab is reported and opens no window', broken[0].some(x => /nicht verschieben|could not be moved/.test(x)) && broken[1] === false && broken[2] === false && (await count(1)) === 1, broken);

  await v1.open('one.md');
  const real = await v1.run(`const id=${idOf('a.pdf')}.id;await tabMove(TABS.find(t=>t.id===id));await w(500);return [TABS.map(t=>t.kind==='md'?t.md.name:t.snap&&t.snap.name),TAB.kind]`);
  const v2 = await attach();
  ok('Move: works while a Markdown tab is in front', J(real) === J([['b.pdf', 'one.md'], 'md']) && J(await v2.run(names)) === J(['a.pdf']), real);
  const once = await v1.run(`const t=TABS.find(t=>t.kind!=='md');const k=await werkbank.tabTicket(t.id);await werkbank.tabActivate('zz9');tabMainClose(t.id);await w(100);return [typeof k,await werkbank.tabWindow(k),await werkbank.tabWindow(k)]`);
  const v3 = await attach();
  ok('Move: a real ticket opens exactly one window', J(once) === J(['string', true, false]) && (await count(3)) === 3 && (await v3.ev('S.name')) === 'b.pdf', once);
  // the signature moves with the tab: own saves raise no alarm, a file changed after its bytes were read is not overwritten
  const autoB = w => w.ev(`werkbank.autoSave('b',new Uint8Array(${J(bytes)}),false,TAB.id)`), foreign = Buffer.concat([orig, Buffer.from('\n%foreign\n')]);
  const own = [await autoB(v3), await autoB(v3)]; fs.writeFileSync(D('b.pdf'), foreign);
  const ext = [await autoB(v3), await autoB(v3)];
  ok('Move: the moved tab saves without a false alarm and is protected against outside changes', J(own) === J(['b.pdf', 'b.pdf']) && J(ext) === J([{ ext: 'b.pdf', first: true }, { ext: 'b.pdf', first: false }]) && fs.readFileSync(D('b.pdf')).equals(foreign), [own, ext]);
  const ticket = await v3.run(`const id=TAB.id,k=await werkbank.tabTicket(id);await werkbank.tabActivate('zz8');tabMainClose(id);await w(100);return k`);
  fs.writeFileSync(D('b.pdf'), orig);
  await v3.ev(`werkbank.tabWindow(${J(ticket)})`);
  const v3b = await attach(), late = await autoB(v3b);
  ok('Move: a file changed between reading it and opening the window is noticed', late?.ext === 'b.pdf' && fs.readFileSync(D('b.pdf')).equals(orig), late);
  for (const w of [v3b, v3]) await w.ev(`setTimeout(()=>werkbank.winTest('close'),100)`);
  await count(2);

  await v2.run(`Storage.prototype.__set=Storage.prototype.setItem;window.__n=0;Storage.prototype.setItem=function(k,v){if(k==='pdfwerkbank:autosave')__n++;return this.__set(k,v)}`);
  await v1.run('flip(true);await w(500)');
  const sync = await v2.run('return [S.autoSave,__n]');
  ok('Windows: following the autosave switch does not store it again', J(sync) === J([true, 0]), sync);

  // a file that a new window has not loaded yet already counts as open
  pick('c.pdf');
  const early = await v1.ev(`werkbank.winTest('open',${J(D('c.pdf'))}).then(()=>werkbank.exportFile('x.pdf',new Uint8Array(${J(bytes)})))`);
  const v4 = await attach();
  ok('Windows: the file of a window that is still loading is never overwritten', early === null && (await v4.ev('S.name')) === 'c.pdf', early);
  await v4.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await count(2);
  await v1.ev(`werkbank.winTest('open',${J(D('d.pdf'))})`); fs.rmSync(D('d.pdf'));
  const v5 = await attach();
  const said = await v5.ev(`[...document.querySelectorAll('.toast')].map(x=>x.textContent).join(' ')`);
  ok('Windows: a new window that cannot read its file says so', /nicht öffnen|cannot be opened|can’t be opened|can't be opened/.test(said), said);
  await v5.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await count(2);

  // a window that crashed twice is no target any more
  await v1.ev('1'); await second(D('a.pdf'));   // v2 holds a.pdf and becomes the front window
  v2.send('Page.crash', {}); await sleep(3000); known.delete(v2.id);
  const v2b = await attach();
  v2b.send('Page.crash', {}); await sleep(2000);
  fs.writeFileSync(D('d.pdf'), orig);
  await second(D('d.pdf'));
  const to = await v1.run(names);
  ok('Windows: a window that crashed twice gets no more files', to.includes('d.pdf'), to);

  // drag a tab with real pointer events: out of the window, near the edge, inside the bar
  {
  await kill();
  for (const n of ['a.pdf', 'b.pdf']) fs.writeFileSync(D(n), orig);
  fs.writeFileSync(D('one.md'), 'one.md original\n'); fs.writeFileSync(D('two.md'), 'two.md original\n');
  const p = b => `<w:p><w:r><w:t>${b}</w:t></w:r></w:p>`;
  fs.writeFileSync(D('w.docx'), zip([{ name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: 'word/document.xml', data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Moved text')}</w:body></w:document>` }]));
  const d1 = await start(D('a.pdf')); await d1.run(`document.getElementById('langDlg').hidden=true;flip(false)`);
  const NAME = `const nameOf=t=>t.md?t.md.name:t===TAB?S.name:t.snap&&t.snap.name,byName=n=>TABS.find(t=>nameOf(t)===n);`;
  const all = w => w.run(`${NAME}return TABS.map(nameOf)`);
  // to: [x, y] from the size of the page; esc / lost: how the drag ends instead of letting go there. Returns what is seen before the end and the toasts after it
  const drag = async (w, name, to, how = '') => {
    const g = await w.run(`${NAME}const r=document.querySelector('.tab[data-id="'+byName(${J(name)}).id+'"]').getBoundingClientRect(),W=innerWidth,H=innerHeight;window.__t=[];if(!window.__o){window.__o=toast;toast=(t,...a)=>{__t.push(t);return __o(t,...a)}}return[r.x+20,r.y+r.height/2,...(${to})(W,H)]`);
    const m = (type, x, y, buttons) => w.cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
    await m('mouseMoved', g[0], g[1], 0); await m('mousePressed', g[0], g[1], 1);
    for (let i = 1; i <= 10; i++) { await m('mouseMoved', g[0] + (g[2] - g[0]) * i / 10, g[1] + (g[3] - g[1]) * i / 10, 1); await sleep(20); }
    const seen = await w.run(`const g=document.querySelector('.tab-ghost'),o=document.querySelector('.snap-ov'),r=g&&g.getBoundingClientRect();return{label:g&&g.textContent,inside:!!r&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,zone:!!o&&!o.hidden}`);
    if (how === 'esc') await w.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    if (how === 'lost') { await m('mouseMoved', 600, 400, 0); await sleep(50); }   // the pointer comes back without a pressed button
    await m('mouseReleased', g[2], g[3], 0); await w.run('await w(700);while(tabBusy)await w(50)');
    return { ...seen, ...await w.run(`return{ghost:!!document.querySelector('.tab-ghost'),split:SPV.on,toasts:__t}`) };
  };
  const OUT = /^(In neuem Fenster öffnen|Open in new window)$/, SAVE = /zuerst speichern|save first/, ONLY = /einzige Tab|only tab/;
  const right = '(W,H)=>[W+200,H/2]', gone = s => !s.ghost && !s.zone && !s.split;

  await d1.open('one.md'); await d1.run(`await tabClose(TABS.find(t=>!t.md));await w(500)`);   // a single PDF tab has no bar, a single Markdown tab does
  const o1 = await drag(d1, 'one.md', right);
  ok('Drag out: the only tab stays, with a hint', ONLY.test(o1.label) && o1.inside && o1.toasts.some(x => ONLY.test(x)) && gone(o1) && J(await all(d1)) === J(['one.md']) && (await count(1)) === 1, o1);
  await d1.run(`await tabClose(TAB);await w(500)`); await second(D('a.pdf'));
  await d1.open('one.md'); pick('w.docx'); await d1.run(`await mdOpenFile(null,'docx')`); await d1.open('two.md');
  const bar = await drag(d1, 'two.md', `()=>{const r=document.querySelector('.tab').getBoundingClientRect();return[r.x+20,r.y+r.height/2]}`);
  ok('Drag out: inside the bar the tabs are sorted as before', J(await all(d1)) === J(['two.md', 'a.pdf', 'one.md', 'w.docx']) && !OUT.test(bar.label) && gone(bar) && (await count(1)) === 1, [bar, await all(d1)]);
  const near = await drag(d1, 'one.md', '(W,H)=>[W+20,H/2]');
  ok('Drag out: just past the edge still docks', near.zone && near.split && !OUT.test(near.label) && (await count(1)) === 1, near);
  await d1.run('spvOpen(false)');
  const order = J(await all(d1));
  const esc = await drag(d1, 'one.md', right, 'esc'), lost = await drag(d1, 'one.md', right, 'lost');
  ok('Drag out: Esc and a lost release cancel', [esc, lost].every(s => OUT.test(s.label) && s.inside && gone(s) && !s.toasts.length) && J(await all(d1)) === order && (await count(1)) === 1, [esc, lost]);
  await d1.run(`type(md('two.md'),'typed\\n')`);
  const uns = await drag(d1, 'two.md', right);
  ok('Drag out: an unsaved tab stays and says "save first"', SAVE.test(uns.label) && uns.toasts.some(x => SAVE.test(x)) && gone(uns) && J(await all(d1)) === order && (await count(1)) === 1, uns);
  await d1.run(`md('two.md').md.ta.value='two.md original\\n';md('two.md').md.ta.dispatchEvent(new Event('input'));await w(300)`);
  const state = await d1.run(`const r=[],m=md('two.md');for(const k of ['paused','force','busy','saving','hasDraft']){const v=m.md[k];m.md[k]=true;r.push(tabSaved(m));m.md[k]=v}m.md.disc='x';r.push(tabSaved(m));m.md.disc=null;r.push(tabSaved(m));return r`);
  ok('Move: recovered, saving or busy Markdown tabs are refused', J(state) === J([false, false, false, false, false, false, true]), state);

  const place = w => w.ev(`werkbank.winTest('place')`);
  const pdfOut = await drag(d1, 'a.pdf', '(W,H)=>[W/2,H+100]');
  const d2 = await attach(), from = await place(d1), pl = await place(d2);
  ok('Drag out: below the window the PDF gets its own window', OUT.test(pdfOut.label) && gone(pdfOut) && (await count(2)) === 2 && J(await all(d2)) === J(['a.pdf']) && !(await all(d1)).includes('a.pdf'), pdfOut);
  const want = placeWindow(pl.at, from.win, pl.area);
  ok('Drag out: the new window opens at the pointer, as large as the first one', Math.abs(pl.win.x - want.x) <= 2 && Math.abs(pl.win.y - want.y) <= 2 && Math.abs(pl.win.width - want.width) <= 2 && Math.abs(pl.win.height - want.height) <= 2, [pl, want]);

  // Markdown in front, over the title bar
  await d1.run(`await tabSwitch(md('one.md'))`);
  const mdOut = await drag(d1, 'one.md', '(W,H)=>[W/2,-15]');
  const d3 = await attach(); await d3.run('while(!mds().length)await w(100)');
  pick('one.md'); const mdHeld = await d1.ev(`werkbank.mdOpen(tabNewId(),null)`);
  const wrote = await d3.run(`type(md('one.md'),'from the new window\\n');return await mdSaveTab(md('one.md'))`);
  ok('Drag out: a Markdown tab moves over the title bar and belongs to the new window only', OUT.test(mdOut.label) && !(await all(d1)).includes('one.md') && (await d3.run('return mds()')).join() === 'one.md' && !!mdHeld?.dup && wrote === true && fs.readFileSync(D('one.md'), 'utf8') === 'from the new window\n' && (await count(3)) === 3, [mdOut, await all(d1), mdHeld, wrote]);
  const dxOut = await drag(d1, 'w.docx', '(W,H)=>[-100,H/2]');
  const d4 = await attach(); await d4.run('while(!mds().length)await w(100)');
  pick('w.docx'); const dxHeld = await d1.ev(`werkbank.mdOpen(tabNewId(),null,'docx')`);
  const dx = await d4.run(`const t=md('w.docx');return [t.md.ro,t.md.doc.textContent.includes('Moved text')]`);
  ok('Drag out: a Word tab moves and belongs to the new window only', OUT.test(dxOut.label) && J(await all(d1)) === J(['two.md']) && J(dx) === J([true, true]) && !!dxHeld?.dup && (await count(4)) === 4, [dxOut, await all(d1), dx, dxHeld]);
  const only = [await d3.run('return TABS.map(t=>t.md?t.md.name:"sheet")'), await d4.run('return TABS.map(t=>t.md?t.md.name:"sheet")')];
  ok('Move: the new window of a Markdown or Word tab holds that tab only, no blank start sheet', J(only) === J([['one.md'], ['w.docx']]), only);
  for (const w of [d3, d4]) await w.ev(`setTimeout(()=>werkbank.winTest('close'),100)`);
  const closed = await count(2);
  pick('w.docx');
  const free = [closed, await d1.run(`return await mdOpenFile(null,'docx')`), await d1.open('one.md')];
  ok('Move: closing the new window frees the file again', J(free) === J([2, true, true]), free);

  // the menu item, and moves that fail: the tab and its file stay in the first window
  const item = await d1.run(`const t=md('one.md');document.querySelector('.tab[data-id="'+t.id+'"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await w(200);const b=[...document.querySelectorAll('.hm-i')].find(b=>/^(In neuem Fenster öffnen|Open in new window)$/.test(b.textContent));const r=!!b&&b.getAttribute('aria-disabled')!=='true';closeMenu();await w(300);return r`);
  ok('Move: the menu offers it for a Markdown tab', item === true, item);
  fs.writeFileSync(D('one.md'), 'changed outside, longer\n');
  const chg = await d1.run(`__t=[];await tabMove(md('one.md'));return __t`);
  ok('Move: a Markdown file changed by another program keeps the tab and says so', chg.some(x => /anderen Programm|another program/.test(x)) && (await all(d1)).includes('one.md') && (await count(2)) === 2, chg);
  fs.rmSync(D('one.md'));
  const miss = await d1.run(`__t=[];await tabMove(md('one.md'));return __t`);
  ok('Move: a missing Markdown file keeps the tab and says so', miss.some(x => /nicht lesen|cannot be read/.test(x)) && (await all(d1)).includes('one.md') && (await count(2)) === 2, miss);
  // damaged after the ticket was made: the new window cannot open it
  await d1.run(`await tabSwitch(md('two.md'))`);
  const good = fs.readFileSync(D('two.md'));
  const late = d1.run(`__t=[];const id=md('two.md').id,k=await werkbank.tabTicket(id);await w(1500);const r=await werkbank.tabWindow(k);return [typeof k,r]`);
  await sleep(700); fs.writeFileSync(D('two.md'), Buffer.from([0, 1, 2]));
  const lateR = await late, left = await count(2);
  pick('two.md'); const still = await d2.ev(`werkbank.mdOpen(tabNewId(),null)`);
  ok('Move: if the new window cannot open the file it closes, the tab keeps the file', J(lateR) === J(['string', false]) && left === 2 && !!still?.dup && (await all(d1)).includes('two.md'), [lateR, left, still]);
  fs.writeFileSync(D('two.md'), good);

  // the new window has the answer but cannot show the file, or its page crashes: the source keeps tab and file
  const fault = D('move-fault'); fs.writeFileSync(D('three.md'), 'three\n'); await d1.open('three.md');
  for (const [how, name] of [['fail', 'three.md'], ['crash', 'three.md']]) {
    setFault(how); const t0 = Date.now();
    const r = await d1.run(`__t=[];await tabMove(md(${J(name)}));return __t`), took = Date.now() - t0;
    const left = await count(2); pick(name); const held = await d2.ev(`werkbank.mdOpen(tabNewId(),null)`);
    ok(`Move: a ${how === 'fail' ? 'render failure' : 'crash'} in the new window keeps the source tab and its file`, r.some(x => /nicht verschieben|could not be moved/.test(x)) && took < 15000 && left === 2 && !!held?.dup && (await all(d1)).includes(name), [r, took, left, held]);
  }
  await sleep(8000);
  const rejected = fs.readFileSync(errLog, 'utf8').split('\n').filter(l => /Unhandled/.test(l));
  ok('Move: a crash in the new window leaves no unhandled error in the main process', !rejected.length, rejected);
  // a second start while a move is pending goes to a window that stays
  setFault('hold'); fs.writeFileSync(D('c.pdf'), orig);
  const pending = d1.run(`await tabMove(md('three.md'));return 1`);
  await sleep(4000); await second(D('c.pdf'));
  setFault('fail'); await pending; await count(2); await sleep(1000);
  const got = [await all(d1), await all(d2)], stays = got[0].includes('three.md');
  ok('Move: files opened during a pending move do not go to the new window', stays && got[0].includes('c.pdf'), got);
  // the move fails while "close all" asks about another tab, then the user cancels
  setFault('hold'); fs.writeFileSync(D('close.txt'), '2 8000');
  await d1.run(`type(md('two.md'),'typed\\n');tabMove(md('three.md'));await w(4000)`);
  const opened = await count(3);
  await d2.ev(`setTimeout(()=>werkbank.winTest('closeAll'),100)`); await sleep(2500);
  setFault('fail'); await sleep(2000);
  const asking = await d1.ev('closeAsked'); await sleep(6000);
  const rest = [opened, asking, await count(2), (await all(d1)).includes('three.md')];
  ok('Move: a move that fails during a cancelled "close all" leaves no empty window', J(rest) === J([3, true, 2, true]), rest);
  fs.rmSync(D('close.txt')); await d1.run(`type(md('two.md'),md('two.md').md.base);await w(300)`);
  // the new window shows the tab only after the wait is over (30 s) and stays open because it has changes of its own
  setFault('hold'); fs.writeFileSync(D('close.txt'), '2');
  await d1.run(`window.__mv=0;tabMove(md('three.md')).then(()=>{__mv=1})`);
  const slowWin = await attach(false);
  await slowWin.ev('window.__wbState=()=>({dirty:true,auto:false,rev:0});1');
  for (let i = 0; i < 80 && !(await d1.ev('__mv')); i++) await sleep(500);
  fs.rmSync(fault); await sleep(3000);
  const tooLate = [await count(3), await slowWin.run('return mds()'), (await all(d1)).includes('three.md')];
  ok('Move: a tab that comes too late is dropped by the new window, the old one keeps it', J(tooLate) === J([3, [], true]), tooLate);
  await slowWin.ev(`window.__wbState=()=>({dirty:false,auto:false,rev:0});setTimeout(()=>werkbank.winTest('close'),100)`); await count(2);
  fs.rmSync(D('close.txt'));
  // the page of the old window is reloaded during the move: its tab is gone, so a failed move gives nothing back
  setFault('hold');
  await d1.run(`tabMove(md('three.md'));await w(3000)`);
  await d1.cdp('Page.reload', {}); await sleep(5000);
  setFault('fail'); await count(2); await sleep(500);
  const freed = await d1.open('three.md');
  ok('Move: a file does not stay locked when the old window was reloaded and the move fails', freed === true, freed);
  fs.rmSync(fault);

  // into a window that was there before (test hook): a failure, a crash or a reload gives the handover up, the window stays
  await kill();
  fs.writeFileSync(D('into.md'), 'into\n');
  const src = await start(D('a.pdf')); await src.open('into.md');
  await src.ev(`werkbank.winTest('open')`); let dst = await attach(false); await sleep(3000);
  const into = `const t=md('into.md'),k=await werkbank.tabTicket(t.id);return await werkbank.winTest('moveInto',k)`;
  for (const how of ['fail', 'crash', 'reload']) {
    setFault(how === 'reload' ? 'hold' : how);
    const moving = src.run(into);
    if (how === 'reload') { await sleep(3000); await dst.cdp('Page.reload', {}); }
    const r = await moving; await sleep(3000);
    const n = await count(2); known.delete(dst.id); dst = await attach(false);   // the same window, reloaded after a crash or reload
    const got = await dst.run('return mds()'); pick('into.md'); await src.ev(`werkbank.winTest('open')`); const held = await attach(false);
    const dup = await held.ev(`werkbank.mdOpen(tabNewId(),null)`);
    await held.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await count(2);
    ok(`Move into a window: a ${how === 'fail' ? 'render failure' : how} leaves it open and the file with the source`, r === false && n === 2 && !got.length && !!dup?.dup && (await src.run('return mds()')).join() === 'into.md', [r, n, got, dup]);
    fs.rmSync(fault);
  }

  // the page chooses an existing window by its id
  fs.writeFileSync(D('peer.md'), 'peer\n'); await dst.open('peer.md');
  const listA = await src.ev('werkbank.tabWindows()'), listB = await dst.ev('werkbank.tabWindows()');
  const bare = l => l.length === 1 && J(Object.keys(l[0])) === J(['id', 'name']) && !J(l).includes(dir) && !/[\\/]/.test(l[0].name);
  ok('Move target: the list gives id and file name of the other windows, no path', bare(listA) && bare(listB) && listB[0].name === 'into.md' && listA[0].name === 'peer.md' && listA[0].id !== listB[0].id, [listA, listB]);
  const idB = listA[0].id, idA = listB[0].id;
  const ticketTo = (w, name, to) => w.run(`return await werkbank.tabTicket(md(${J(name)}).id,false,${J(to)})`);
  const stay = async () => [(await src.run('return mds()')).join(), (await dst.run('return mds()')).join()];
  const both = J(['into.md', 'peer.md']), refused = r => r?.error === 'target';
  const bad = [await ticketTo(src, 'into.md', '0123456789abcdef01'), await ticketTo(src, 'into.md', idA), await ticketTo(src, 'into.md', '')];
  ok('Move target: an unknown id and the own window are refused, the tabs stay', bad.every(refused) && J(await stay()) === both, bad);
  await src.ev(`werkbank.winTest('installing','1')`);
  const upd = await ticketTo(src, 'into.md', idB);
  await src.ev(`werkbank.winTest('installing','0')`);
  ok('Move target: refused while an update is being installed', upd?.error === 'install' && J(await stay()) === both, upd);
  const loading = await src.run(`const before=(await werkbank.tabWindows()).map(x=>x.id);await werkbank.winTest('open');const n=(await werkbank.tabWindows()).find(x=>!before.includes(x.id));return await werkbank.tabTicket(md('into.md').id,false,n.id)`);
  const extra = await attach(); await extra.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await count(2);
  ok('Move target: a window that is still loading is refused', refused(loading) || loading?.error === 'busy', loading);   // loading, or by now loaded and at work
  const kA = await ticketTo(src, 'into.md', idB), kB = await ticketTo(dst, 'peer.md', idA);
  setFault('hold');
  const first = src.ev(`werkbank.tabWindow(${J(kA)})`); await sleep(3000);
  const back = [await dst.ev(`werkbank.tabWindow(${J(kB)})`), await ticketTo(dst, 'peer.md', idA)];
  setFault('fail');
  const firstR = await first; await sleep(1500); fs.rmSync(fault);
  ok('Move target: B->A is refused while A->B runs, the tabs stay', typeof kA === 'string' && typeof kB === 'string' && back[0] === false && refused(back[1]) && firstR === false && J(await stay()) === both, [back, firstR, await stay()]);
  const moved = await src.run(`const id=md('into.md').id,k=await werkbank.tabTicket(id,false,${J(idB)});return [await werkbank.tabWindow(k),await werkbank.tabWindow(k)]`);
  await sleep(1000);
  ok('Move target: the chosen window takes the tab, the used ticket does nothing more', J(moved) === J([true, false]) && (await count(2)) === 2 && (await dst.run('return mds()')).join() === 'peer.md,into.md', [moved, await stay()]);
  await dst.run(`type(md('peer.md'),'typed\\n')`);
  await src.open('two.md');
  fs.writeFileSync(D('close.txt'), '2 8000');
  await dst.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await sleep(1500);
  const closing = await ticketTo(src, 'two.md', idB);
  ok('Move target: a window that asks about closing is refused', refused(closing), closing);
  await sleep(8000); fs.rmSync(D('close.txt'));
  }

  // two moves into one window at once (test hook, which asks no moveTarget): the second is refused; own tabs of the target stay
  {
  await kill(); fs.rmSync(D('close.txt'), { force: true }); fs.rmSync(draftDir, { recursive: true, force: true });
  for (const n of ['own.md', 'from-a.md', 'from-b.md']) fs.writeFileSync(D(n), n + ' original\n');
  const peer = await start(D('a.pdf')); await peer.run('flip(false)'); await peer.open('own.md'); await peer.run(`type(md('own.md'),'typed\\n')`);   // the first window: the hook's target for the others
  const source = async name => { await peer.ev(`werkbank.winTest('open')`); const w = await attach(); await w.open(name); return w; };
  const ma = await source('from-a.md'), mb = await source('from-b.md');
  const hookMove = name => `const t=md(${J(name)}),k=await werkbank.tabTicket(t.id);return await werkbank.winTest('moveInto',k)`;
  const ownState = () => peer.run(`return [mds().join(),md('own.md').md.ta.value]`);
  const fault = D('move-fault');
  setFault('fail');
  const lost = await ma.run(hookMove('from-a.md')); await sleep(2000); fs.rmSync(fault);
  const kept = await ownState();
  ok('Move into a window: a failed move keeps the own tabs of the target', lost === false && J(kept) === J(['own.md', 'typed\n']) && (await ma.run('return mds()')).join() === 'from-a.md', [lost, kept]);
  setFault('hold');
  const one = ma.run(hookMove('from-a.md')); await sleep(2000);
  const two = await Promise.race([mb.run(hookMove('from-b.md')), sleep(5000).then(() => 'waiting')]);
  fs.rmSync(fault);
  const oneR = await Promise.race([one, sleep(10000).then(() => 'waiting')]); await sleep(1500);
  const after = await ownState(), bHeld = (pick('from-b.md'), await ma.ev(`werkbank.mdOpen(tabNewId(),null)`));
  ok('Move into a window: a second move into the same window is refused, the first goes through', oneR === true && two === false && (await mb.run('return mds()')).join() === 'from-b.md' && !!bHeld?.dup, [oneR, two, bHeld]);
  ok('Move into a window: the moved tab joins the own tabs of the target', J(after) === J(['own.md,from-a.md', 'typed\n']), after);
  }

  // the page moves Markdown and Word into a chosen window: tabMove(tab,false,id), no menu offers it yet
  {
  await kill(); fs.rmSync(draftDir, { recursive: true, force: true });
  for (const n of ['keep.md', 'first.md', 'last.md', 'stay.md']) fs.writeFileSync(D(n), n + ' original\n');
  const words = Array.from({ length: 21 }, (_, i) => `w${i}.docx`);
  for (const n of words) fs.writeFileSync(D(n), zip([{ name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: 'word/document.xml', data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${n}</w:t></w:r></w:p></w:body></w:document>` }]));
  const NOTE = `if(!window.__o){window.__o=toast;toast=(t,...a)=>{__t.push(t);return __o(t,...a)}}window.__t=[];`;
  let to = await start(D('a.pdf')); await to.run(`document.getElementById('langDlg').hidden=true;flip(false)`); await to.open('keep.md');
  await to.ev(`werkbank.winTest('open')`);
  const fr = await attach(); await fr.open('first.md'); await fr.open('last.md');
  await fr.ev('window.__leave=tabLeave;tabLeave=()=>{}');   // the source stays for the checks below
  const id = (await fr.ev('werkbank.tabWindows()'))[0].id;
  const move = name => `window.__mv=0;tabMove(md(${J(name)}),false,${J(id)}).then(()=>{__mv=1});`;
  const moved = async () => { for (let i = 0; i < 90 && !(await fr.ev('__mv')); i++) await sleep(500); await sleep(1000); return await fr.ev('__mv'); };
  const holds = async (w, name) => (pick(name), !!(await w.ev(`werkbank.mdOpen(tabNewId(),null${name.endsWith('.docx') ? ",'docx'" : ''})`))?.dup);
  const word = n => (pick(n), `return await mdOpenFile(null,'docx')`);

  await fr.run(`${NOTE}await tabSwitch(md('last.md'))`);
  const oldId = await fr.run(`return md('last.md').id`);
  await fr.run(`const t=document.getElementById('ntText');t.value='just typed';t.dispatchEvent(new Event('input'));addTask('just added');${move('last.md')}`);
  await moved();
  const n1 = [await fr.run('return mds()'), await to.run('return mds()'), await to.run('return [TAB.md&&TAB.md.name,S.notes,(S.tasks||[]).map(x=>x.t)]'), await fr.ev('__t'), await count(2)];
  ok('Move to window: the Markdown tab changes windows, notes and tasks typed just before go along', J(n1) === J([['first.md'], ['keep.md', 'last.md'], ['last.md', 'just typed', ['just added']], [], 2]), n1);
  const srcSave = await fr.ev(`werkbank.mdSave(${J(oldId)},'from the source\\n',false,false)`);
  const own = await holds(fr, 'last.md');
  await to.run(`type(md('last.md'),'from the target\\n');await mdSaveTab(md('last.md'));await w(500)`);
  ok('Move to window: only the target holds the file and only it can save it', own && !srcSave?.ok && fs.readFileSync(D('last.md'), 'utf8') === 'from the target\n', [own, srcSave]);

  // the last tab of a window; the source removes it late, after the target has written a draft
  await fr.run(`for(const x of TABS.filter(x=>!x.md))await tabClose(x);const o=mdClose;mdClose=async(t,k)=>{await w(9000);return o(t,k)};window.__close=o`);
  const only = await fr.run('return TABS.length');
  await fr.run(move('first.md'));
  for (let i = 0; i < 20 && !(await to.run(`return !!md('first.md')`)); i++) await sleep(500);
  await to.run(`await w(500);type(md('first.md'),'draft in the target\\n');await w(3500)`);
  const early = [await fr.ev('__mv'), drafts().some(d => d.p === D('first.md'))];
  await moved(); await fr.run('mdClose=__close');
  const left = drafts().find(d => d.p === D('first.md'));
  ok('Move to window: a draft written in the target survives the source removing its tab', J(early) === J([0, true]) && left?.text === 'draft in the target\n', [early, left?.text]);
  const empty = await fr.run('return [TABS.length,mds().length,!!S.bytes,__t]');
  ok('Move to window: the last tab may go, the window stays with an empty sheet', only === 1 && J(empty.slice(0, 3)) === J([1, 0, true]) && !empty[3].some(x => /nicht verschieben|could not be moved/.test(x)) && (await count(2)) === 2, [only, empty]);
  await to.run(`await mdSaveTab(md('first.md'));await w(500)`);

  // the target fails: the tab, here the last one, stays where it was
  await fr.open('stay.md'); await fr.run(`for(const x of TABS.filter(x=>!x.md))await tabClose(x)`);
  const failMsg = /nicht verschieben|could not be moved/;
  for (const how of ['hold', 'fail', 'crash']) {
    await to.run(NOTE); setFault(how); await fr.run(`${NOTE}${move('stay.md')}`);
    const done = await moved(); fs.rmSync(D('move-fault')); await sleep(3000);
    if (how === 'crash') { known.delete(to.id); to = await attach(false); }
    const r = [done, await fr.run('return TABS.map(t=>t.md&&t.md.name)'), await to.run('return mds()'), await holds(to, 'stay.md'), await count(2)], said = await fr.ev('__t');
    ok(`Move to window: with a ${how === 'fail' ? 'render failure' : how === 'hold' ? 'target that does not answer' : 'crash'} the tab stays and both windows stay`,
      done === 1 && (how !== 'hold' || !(await to.ev('__t')).some(x => !/wird verschoben|being moved/.test(x))) && J(r[1]) === J(['stay.md']) && !r[2].includes('stay.md') && (how === 'crash' || r[2].join() === 'keep.md,last.md,first.md') && r[3] === true && r[4] === 2 && said.some(x => failMsg.test(x)), [r, said]);
  }

  // refused targets
  const refusal = /nicht in das andere Fenster|into the other window/;
  await fr.run(`${NOTE}await tabMove(md('stay.md'),false,'0123456789abcdef01')`);
  const unknown = await fr.ev('__t');
  ok('Move to window: an unknown target is refused with a message', unknown.some(x => refusal.test(x)) && (await fr.run('return mds()')).join() === 'stay.md' && (await count(2)) === 2, unknown);

  // Word, up to the limit of the target
  for (const n of words.slice(0, 19)) await to.run(word(n));
  await fr.run(word(words[19]));
  await fr.run(`${NOTE}${move(words[19])}`); await moved();
  const wordCount = () => to.run('return TABS.filter(t=>t.md&&t.md.ro).length');
  const w20 = [await wordCount(), await to.run('return TAB.md.name'), await fr.run('return mds()'), await holds(fr, words[19])];
  ok('Move to window: a Word tab changes windows', J(w20) === J([20, words[19], ['stay.md'], true]), w20);
  await fr.run(word(words[20]));
  await fr.run(`${NOTE}${move(words[20])}`); await moved();
  const w21 = [await wordCount(), await fr.run('return mds()'), await holds(to, words[20]), await count(2)], full = await fr.ev('__t');
  ok('Move to window: with 20 Word tabs in the target the tab stays in the source', J(w21) === J([20, ['stay.md', words[20]], true, 2]) && full.some(x => failMsg.test(x)), [w21, full]);
  }

  // PDF tabs into a chosen window: tabMove(tab,false,id); the source gives the file up only after the target shows it
  {
  const NOTE = `if(!window.__o){window.__o=toast;toast=(t,...a)=>{__t.push(t);return __o(t,...a)}}window.__t=[];`;
  const PDF = `const pdf=n=>TABS.find(t=>!t.md&&(t===TAB?S.name:t.snap&&t.snap.name)===n);`;
  const pdfs = w => w.run(names), notMoved = /nicht verschieben|could not be moved/;
  const load = async (w, n) => {
    const root = (await w.cdp('DOM.getDocument', {})).result.root.nodeId, node = (await w.cdp('DOM.querySelector', { nodeId: root, selector: '#fileIn' })).result.nodeId;
    await w.cdp('DOM.setFileInputFiles', { nodeId: node, files: [D(n)] });
    for (let i = 0; i < 40 && !(await w.run(`return !tabBusy&&S.name===${J(n)}`)); i++) await sleep(250);
    await sleep(500);
  };
  const holds = async (w, n) => !!(await w.ev(`werkbank.recentOpen(${J(D(n))})`))?.dup;   // another window has the file
  const move = (w, n, id) => w.run(`${PDF}${NOTE}window.__mv=0;tabMove(pdf(${J(n)}),false,${J(id)}).then(()=>{__mv=1})`);
  const moved = async w => { for (let i = 0; i < 120 && !(await w.ev('__mv')); i++) await sleep(500); await sleep(800); return [await w.ev('__mv'), (await w.ev('__t')).filter(x => !/wird verschoben|being moved/.test(x))]; };   // without the "please wait" notice
  const prompt = async w => { for (let i = 0; i < 40 && await w.ev(`document.getElementById('pwDlg').hidden`); i++) await sleep(250); return !(await w.ev(`document.getElementById('pwDlg').hidden`)); };
  const answer = (w, pw) => w.ev(pw === null ? `document.getElementById('pwNo').click()` : `document.getElementById('pwIn').value=${J(pw)};document.getElementById('pwGo').click()`);
  const dialogs = async w => (await w.ev(`werkbank.mdLinkTest('get')`)).dialogs.length;
  const protect = w => w.run(`S.crypt={pw:'secret123',P:-4,owner:false};markDirty();return await save(false)`);
  const setup = async names_ => {
    await kill(); fs.rmSync(draftDir, { recursive: true, force: true });
    for (const n of names_) fs.writeFileSync(D(n), orig);
    fs.writeFileSync(D('own.pdf'), orig);
    const to = await start(D('own.pdf')); await to.run(`document.getElementById('langDlg').hidden=true;flip(false)`);
    await to.ev(`werkbank.winTest('open',${J(D(names_[0]))})`);
    const fr = await attach(); await fr.run(`document.getElementById('langDlg').hidden=true;flip(false)`);
    for (const n of names_.slice(1)) await load(fr, n);
    return { to, fr, id: (await fr.ev('werkbank.tabWindows()'))[0].id };
  };

  let { to, fr, id } = await setup(['p1.pdf', 'p2.pdf', 'p3.pdf']);
  await fr.ev('window.__leave=tabLeave;tabLeave=()=>{}');   // the source stays for the check below
  // p3 is in front, with a note and an annotation, saved
  const made = await fr.run(`const t=document.getElementById('ntText');t.value='moved note';t.dispatchEvent(new Event('input'));S.pages[0].objs.push({type:'rect',x:20,y:20,w:60,h:40,color:'#000000',width:2});redraw(0);markDirty();await w(200);ntFlush();return [await save(false),S.pages[0].objs.length]`);
  await move(fr, 'p3.pdf', id); const m1 = await moved(fr);
  const got = await to.run('return [S.name,S.notes,S.pages[0].objs.map(o=>o.type),S.dirty]');
  const r1 = [m1, await pdfs(fr), await pdfs(to), got, await holds(fr, 'p3.pdf')];
  ok('Move PDF: the tab in front changes windows with notes and annotations', J(made) === J([true, 1]) && J(r1) === J([[1, []], ['p1.pdf', 'p2.pdf'], ['own.pdf', 'p3.pdf'], ['p3.pdf', 'moved note', ['rect'], false], true]), [made, r1]);
  const saved = await to.run(`await werkbank.mdLinkTest('reset');S.pages[0].objs.push({type:'rect',x:100,y:100,w:60,h:40,color:'#000000',width:2});redraw(0);markDirty();return [await save(false),S.dirty]`);
  ok('Move PDF: saving in the target asks nothing about an external change', J(saved) === J([true, false]) && (await dialogs(to)) === 0, saved);
  fs.appendFileSync(D('p3.pdf'), '\n% changed outside\n'); const outside = fs.readFileSync(D('p3.pdf'));
  const ext = await to.run(`await werkbank.mdLinkTest('set',2);markDirty();return [await save(false),S.dirty]`);
  ok('Move PDF: a change from outside is still found in the target', J(ext) === J([false, true]) && (await dialogs(to)) === 1 && fs.readFileSync(D('p3.pdf')).equals(outside), ext);
  await move(fr, 'p1.pdf', id); const m2 = await moved(fr);   // p1 is behind p2
  const r2 = [m2, await pdfs(fr), await pdfs(to), await holds(fr, 'p1.pdf')];
  ok('Move PDF: a tab in the background changes windows', J(r2) === J([[1, []], ['p2.pdf'], ['own.pdf', 'p3.pdf', 'p1.pdf'], true]), r2);
  await move(fr, 'p2.pdf', id); const m3 = await moved(fr);
  const r3 = [m3, await fr.run('return [TABS.length,!!S.isNew]'), await pdfs(to), await holds(fr, 'p2.pdf'), await count(2)];
  ok('Move PDF: the only tab may go, the window shows an empty sheet', J(r3) === J([[1, []], [1, true], ['own.pdf', 'p3.pdf', 'p1.pdf', 'p2.pdf'], true, 2]), r3);
  await fr.ev('__leave()'); const again = await count(1);
  ok('Move PDF: the request to close counts only right after the handover, and only once', again === 1, again);

  // Markdown in front of the source; a tab with unsaved changes; a file changed by another program
  ({ to, fr, id } = await setup(['p1.pdf', 'p2.pdf']));
  fs.writeFileSync(D('front.md'), 'front\n'); await fr.open('front.md');
  await move(fr, 'p2.pdf', id); const m4 = await moved(fr);   // the PDF tab the main process still has as its active one
  const r4 = [m4, await pdfs(fr), await fr.run('return TAB.md&&TAB.md.name'), await pdfs(to), await holds(fr, 'p2.pdf'), await holds(to, 'p1.pdf')];
  ok('Move PDF: from a window with Markdown in front', J(r4) === J([[1, []], ['p1.pdf'], 'front.md', ['own.pdf', 'p2.pdf'], true, true]), r4);
  await fr.run(`${PDF}await tabSwitch(pdf('p1.pdf'));markDirty()`);
  await move(fr, 'p1.pdf', id); const m5 = await moved(fr);
  ok('Move PDF: unsaved changes are refused', m5[1].some(x => /zuerst speichern|save first|Save first/i.test(x)) && (await pdfs(fr)).join() === 'p1.pdf' && (await pdfs(to)).join() === 'own.pdf,p2.pdf', m5);
  await fr.run('await save(false)'); fs.appendFileSync(D('p1.pdf'), '\n% changed outside\n');
  await move(fr, 'p1.pdf', id); const m6 = await moved(fr);
  ok('Move PDF: a file changed by another program stays where it was', m6[1].some(x => /anderen Programm|another program/.test(x)) && (await pdfs(fr)).join() === 'p1.pdf' && (await pdfs(to)).join() === 'own.pdf,p2.pdf', m6);

  // a broken file that looks unchanged (same size and time)
  await kill();
  const stamp = () => fs.utimesSync(D('broken.pdf'), 1000000, 1000000);
  fs.writeFileSync(D('broken.pdf'), orig); stamp();
  for (const n of ['own.pdf', 'p1.pdf']) fs.writeFileSync(D(n), orig);
  to = await start(D('own.pdf')); await to.ev(`werkbank.winTest('open',${J(D('p1.pdf'))})`); fr = await attach(); await load(fr, 'broken.pdf');
  id = (await fr.ev('werkbank.tabWindows()'))[0].id;
  fs.writeFileSync(D('broken.pdf'), Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(orig.length - 5, 'x')])); stamp();
  await move(fr, 'broken.pdf', id); const m7 = await moved(fr);
  const r7 = [await pdfs(fr), await fr.run('return S.name'), await pdfs(to), await to.run('return S.name'), await holds(to, 'broken.pdf')];
  ok('Move PDF: a file the target cannot read stays where it was', m7[1].some(x => notMoved.test(x)) && J(r7) === J([['p1.pdf', 'broken.pdf'], 'broken.pdf', ['own.pdf'], 'own.pdf', true]), [m7, r7]);

  // password: cancelled, then answered after more than the 30 s of the other moves
  ({ to, fr, id } = await setup(['p1.pdf', 'lock.pdf']));
  await protect(fr);
  await move(fr, 'lock.pdf', id); const asked = await prompt(to); const onTop = await to.ev(`werkbank.winTest('front')`);
  ok('Move PDF: the target comes to the front, so that its password prompt is seen', asked && onTop === true, onTop);
  await answer(to, null); const m8 = await moved(fr);
  const r8 = [await pdfs(fr), await pdfs(to), await to.run('return S.name'), await holds(to, 'lock.pdf'), await holds(fr, 'lock.pdf')];
  ok('Move PDF: cancelled password, the tab stays and the target keeps its own', asked && m8[1].some(x => notMoved.test(x)) && J(r8) === J([['p1.pdf', 'lock.pdf'], ['own.pdf'], 'own.pdf', true, false]), [asked, m8, r8]);
  const onDisk = fs.readFileSync(D('lock.pdf'));
  await move(fr, 'lock.pdf', id); await prompt(to);
  const blocked = await to.run(`const b=new TextEncoder().encode('%PDF-1.7 nothing'),n=TAB.id;return [await werkbank.save('lock.pdf',b,false,n),await werkbank.save('x.pdf',b,true,n),await werkbank.autoSave('lock.pdf',b,false,n),await werkbank.renameFile('other')]`);
  ok('Move PDF: before the confirmation the target can neither save, autosave nor rename', J(blocked) === J([null, null, { later: true }, { error: 'moving' }]) && fs.readFileSync(D('lock.pdf')).equals(onDisk) && !fs.existsSync(D('other.pdf')), blocked);
  await sleep(35000);
  const waiting = [await fr.ev('__mv'), await pdfs(fr)];
  await answer(to, 'secret123'); const m9 = await moved(fr);
  const r9 = [await pdfs(fr), await pdfs(to), await to.run('return [S.name,!!S.crypt]'), await holds(fr, 'lock.pdf')];
  ok('Move PDF: a password entered after 35 s still moves the tab', waiting[0] === 0 && waiting[1].includes('lock.pdf') && J(m9) === J([1, []]) && J(r9) === J([['p1.pdf'], ['own.pdf', 'lock.pdf'], ['lock.pdf', true], true]), [waiting, m9, r9]);

  // the wait ends while the target asks for the password (test hook shortens it): one owner, the source
  const TOASTS = `if(!window.__o){window.__o=toast;toast=(t,...a)=>{__t.push(t);return __o(t,...a)}}window.__t=[];`;
  const expire = async (stub) => {
    env.LAYR_MOVE_CLAIM_MS = '4000';
    ({ to, fr, id } = await setup(['p1.pdf', 'lock.pdf']));
    delete env.LAYR_MOVE_CLAIM_MS;
    if (stub) await to.ev('moveExpired=()=>{}');   // a prompt that stays open, as if the page had not heard of the end
    await protect(fr); await to.run(TOASTS);
    await move(fr, 'lock.pdf', id); await prompt(to); const m = await moved(fr);
    await sleep(1000);
    return m;
  };
  const owners = async () => [await pdfs(fr), await pdfs(to), await to.run('return [S.name,tabBusy]'), await holds(to, 'lock.pdf'), await holds(fr, 'lock.pdf')];
  const source = J([['p1.pdf', 'lock.pdf'], ['own.pdf'], ['own.pdf', false], true, false]);
  const m10 = await expire(false);
  const shut = await to.ev(`document.getElementById('pwDlg').hidden`), said = await to.ev('__t'), r10 = await owners();
  ok('Move PDF: the password prompt is closed when the wait ends, with a message, the source stays the only owner',
    m10[1].some(x => notMoved.test(x)) && shut && said.length === 1 && /zu lange gedauert|took too long/.test(said[0]) && J(r10) === source, [m10, shut, said, r10]);
  await expire(true); await answer(to, 'secret123'); await sleep(2500);
  const late = await to.ev('__t'), r11 = await owners();
  ok('Move PDF: a late answer is dropped by the target without a message', J(late) === J([]) && J(r11) === source, [late, r11]);
  await expire(true); to.send('Page.crash', {}); await sleep(3000); known.delete(to.id); to = await attach();
  const r12 = [await pdfs(to), await to.run('return S.name'), await holds(fr, 'own.pdf'), await holds(to, 'lock.pdf')];
  ok('Move PDF: a target that crashes after the wait has ended shows its own document again', J(r12) === J([['own.pdf'], 'own.pdf', true, true]), r12);

  // the only tab is changed while the other window takes the file: it stays, as a document without a path
  ({ to, fr, id } = await setup(['lock.pdf']));
  await protect(fr);
  await move(fr, 'lock.pdf', id); await prompt(to);
  await fr.run(`S.pages[0].objs.push({type:'rect',x:20,y:20,w:60,h:40,color:'#000000',width:2});redraw(0);markDirty()`);
  await answer(to, 'secret123'); const m13 = await moved(fr);
  const r13 = [await pdfs(fr), await fr.run('return [!!S.isNew,S.savedName,S.dirty,S.pages[0].objs.length]'), await pdfs(to), await holds(fr, 'lock.pdf'), await count(2)];
  ok('Move PDF: a change that arrives during the move stays in the source as an unsaved document',
    m13[1].some(x => /während des Verschiebens|while it was being moved/.test(x)) && J(r13) === J([['lock.pdf'], [true, null, true, 1], ['own.pdf', 'lock.pdf'], true, 2]), [m13, r13]);

  // the same without a password: the kept copy has its own recovery data, the entries of the file stay; with automatic saving on it is saved as a file of its own
  for (const auto of [false, true]) {
    const file = auto ? 'p3.pdf' : 'p1.pdf';   // two names: the data of the first copy stays in the profile
    ({ to, fr, id } = await setup([file]));
    await to.ev('window.__load=tabLoad;tabLoad=async(...a)=>{await new Promise(r=>setTimeout(r,4000));return __load(...a)}');   // the target takes its time
    await fr.run(`${auto ? "flip(true);S.notes='kept note';localStorage.setItem(storeKey()+':notes','kept note');" : ''}window.__old=storeKey()`);
    await move(fr, file, id); await sleep(1500);
    await fr.run(`${auto ? '' : "S.notes='kept note';"}S.pages[0].objs.push({type:'rect',x:20,y:20,w:60,h:40,color:'#000000',width:2});redraw(0);markDirty()`);   // without automatic saving the note is new too
    const m = await moved(fr); await sleep(4000);
    const said = m[1].some(x => /als eigene Kopie|a copy of its own/.test(x));
    if (auto) {
      const c = await fr.run('return [S.savedName,!!S.isNew,S.dirty]');
      ok('Move PDF: changed during the move with automatic saving on, the tab is saved as a copy and says so', said && !!c[0] && c[0] !== file && c[2] === false && fs.readFileSync(D(file)).equals(orig) && (await pdfs(to)).join() === `own.pdf,${file}`, [m, c]);
    } else {
      const k = await fr.run(`await w(600);return [__old,storeKey(),localStorage.getItem(__old+':notes'),localStorage.getItem(storeKey()+':notes'),JSON.parse(localStorage.getItem(storeKey())||'[]').length]`);
      // nothing of the kept copy shows up in the file in the target: as handed over, after a tab switch, after closing and opening it again
      const shown = () => to.run(`await w(600);return [S.name,S.pages[0].objs.length,S.notes||'']`);
      const seen = [await shown()];
      await to.run(`${PDF}await tabSwitch(pdf('own.pdf'));await tabSwitch(pdf(${J(file)}))`); seen.push(await shown());
      await to.run(`${PDF}await tabClose(pdf(${J(file)}))`); await load(to, file); seen.push(await shown());
      ok('Move PDF: nothing of the kept copy shows up in the file in the target, also after a tab switch and after reopening', J(seen) === J(Array(3).fill([file, 0, ''])), seen);
      const inTarget = await to.run(`S.pages[0].objs.push({type:'rect',x:100,y:100,w:60,h:40,color:'#000000',width:2});redraw(0);markDirty();return await save(false)`);
      const after = await fr.run(`return [localStorage.getItem(storeKey()+':notes'),JSON.parse(localStorage.getItem(storeKey())||'[]').length]`);
      ok('Move PDF: the kept copy has its own recovery key, its snapshot survives saving in the target', said && k[0] !== k[1] && J(k.slice(2)) === J([null, 'kept note', 1]) && inTarget === true && J(after) === J(['kept note', 1]), [m, k, inTarget, after]);
    }
  }

  // a file handed over while the target still asks for the password: the source takes it and stays open
  for (const extra of ['extra.pdf', 'extra.md']) {
    ({ to, fr, id } = await setup(['lock.pdf']));
    await protect(fr);
    fs.writeFileSync(D(extra), extra.endsWith('.pdf') ? orig : 'extra\n');
    await fr.ev('openChain=new Promise(r=>setTimeout(r,20000));0');   // the page is slow to take the file: it is still only announced when the window asks to close
    await move(fr, 'lock.pdf', id); await prompt(to);
    await second(D(extra)); await answer(to, 'secret123'); await sleep(22000);
    const n = await count(2), r = [n, n === 2 ? await fr.run(extra.endsWith('.pdf') ? names : 'return mds()') : [], await pdfs(to)];   // a closed window cannot be asked
    ok(`Move: ${extra} opened during a handover of the last tab is not lost, the window stays`, r[0] === 2 && r[1].includes(extra) && J(r[2]) === J(['own.pdf', 'lock.pdf']), r);
  }

  // an update starts to be installed while the target is asked whether it is busy
  ({ to, fr, id } = await setup(['p1.pdf', 'p2.pdf']));
  await to.ev('window.__wbBusy=()=>new Promise(r=>setTimeout(()=>r(false),500))');
  const late2 = await fr.run(`${PDF}const k=await werkbank.tabTicket(pdf('p2.pdf').id,false,${J(id)}),p=werkbank.tabWindow(k);await w(100);await werkbank.winTest('installing','1');const r=await p;await werkbank.winTest('installing','0');return [typeof k,r]`);
  ok('Move: no handover when an installation starts while the target is asked', J(late2) === J(['string', false]) && J([await pdfs(fr), await pdfs(to)]) === J([['p1.pdf', 'p2.pdf'], ['own.pdf']]), late2);

  // the target is closed or crashes while it asks for the password
  for (const how of ['crash', 'close']) {
    ({ to, fr, id } = await setup(['p1.pdf', 'lock.pdf']));
    await protect(fr);
    await move(fr, 'lock.pdf', id); await prompt(to);
    if (how === 'crash') to.send('Page.crash', {}); else await to.ev(`setTimeout(()=>werkbank.winTest('close'),100)`);
    const m = await moved(fr);
    const a = [await pdfs(fr), await fr.run('return S.name'), await count(how === 'crash' ? 2 : 1)];
    let own = null;
    if (how === 'crash') { await sleep(3000); known.delete(to.id); to = await attach(); own = [await pdfs(to), await holds(fr, 'own.pdf'), await holds(to, 'lock.pdf')]; }
    ok(`Move PDF: target ${how === 'crash' ? 'crashes' : 'is closed'}, the tab stays in the source`, m[0] === 1 && m[1].some(x => notMoved.test(x)) && J(a) === J([['p1.pdf', 'lock.pdf'], 'lock.pdf', how === 'crash' ? 2 : 1]) && (how !== 'crash' || J(own) === J([['own.pdf'], true, true])), [m, a, own]);
  }
  }

  // no move while the source dictates or the target is busy; the label of a window is never empty
  {
  await kill(); fs.rmSync(draftDir, { recursive: true, force: true });
  for (const n of ['a.pdf', 'b.pdf']) fs.writeFileSync(D(n), orig);
  fs.writeFileSync(D('one.md'), 'one\n');
  const NOTE = `if(!window.__o){window.__o=toast;toast=(t,...a)=>{__t.push(t);return __o(t,...a)}}window.__t=[];`;
  const to = await start(D('b.pdf')); await to.run(`document.getElementById('langDlg').hidden=true;flip(false)`);
  await to.ev(`werkbank.winTest('open')`);
  const fr = await attach(); await fr.run(`document.getElementById('langDlg').hidden=true;flip(false)`); await fr.open('one.md');
  const [{ id }] = await fr.ev('werkbank.tabWindows()'), [back] = await to.ev('werkbank.tabWindows()');
  const stays = async () => [await fr.run('return mds()'), await to.run('return mds()'), await count(2)], kept = J([['one.md'], [], 2]);
  for (const [what, set, reset] of [['is on', 'DICT.on=true', 'DICT.on=false'], ['is starting', 'DICT.busy=true', 'DICT.busy=false'], ['still recognises', 'DICT.pending=1', 'DICT.pending=0']]) {
    const said = await fr.run(`${NOTE}${set};await tabMove(md('one.md'),false,${J(id)});${reset};return __t`);
    ok(`Move: refused with a hint while dictation ${what}`, said.some(x => /Diktat|dictation/.test(x)) && J(await stays()) === kept, said);
  }
  for (const [name, set, reset] of [['text recognition', 'OCR.busy=true', 'OCR.busy=false'], ['a tab action', 'tabBusy=true', 'tabBusy=false']]) {
    await to.run(set); const t0 = Date.now();
    const said = await fr.run(`${NOTE}await tabMove(md('one.md'),false,${J(id)});return __t`), ms = Date.now() - t0;
    await to.run(reset);
    ok(`Move: a target busy with ${name} answers at once`, ms < 10000 && said.some(x => /beschäftigt|is busy/.test(x)) && J(await stays()) === kept, [ms, said]);
  }
  const k = await fr.run(`return await werkbank.tabTicket(md('one.md').id,false,${J(id)})`);
  await to.run('OCR.busy=true'); const lateBusy = await fr.ev(`werkbank.tabWindow(${J(k)})`); await to.run('OCR.busy=false');
  ok('Move: a target that got busy after the ticket is reported as busy', lateBusy === 'busy' && J(await stays()) === kept, lateBusy);
  // the other window: a new, unsaved Word document is its only one with an entry in the main process
  await to.ev(`werkbank.winTest('open')`); const neu = await attach(); await neu.run(`document.getElementById('langDlg').hidden=true;flip(false);await mdNewWord()`);
  const label = async () => (await fr.ev('werkbank.tabWindows()')).find(x => x.id !== id).name;
  const word = await neu.run('return TAB.md.name');
  const front = await label(); await neu.run('await tabSwitch(TABS.find(t=>!t.md))'); const sheet = [await label(), await neu.run('return S.name')];
  await neu.run('window.__wbTitle=undefined'); const fallback = await label();
  ok('Move target: a window is named after its front tab, without a report after its new document', !!word && front === word && sheet[0] === sheet[1] && fallback === word, [word, front, sheet, fallback]);
  }

  // the window whose last tab moved away closes, unless something else is going on or open there
  {
  const open2 = async file => {
    await kill(); fs.rmSync(draftDir, { recursive: true, force: true });
    for (const n of ['a.pdf', 'b.pdf']) fs.writeFileSync(D(n), orig);
    for (const n of ['one.md', 'two.md']) fs.writeFileSync(D(n), n + '\n');
    const to = await start(D('b.pdf')); await to.run(`document.getElementById('langDlg').hidden=true;flip(false)`);
    await to.ev(`werkbank.winTest('open',${J(file || null)})`);
    const fr = await attach(); await fr.run(`document.getElementById('langDlg').hidden=true;flip(false)`);
    return { to, fr, id: (await fr.ev('werkbank.tabWindows()'))[0].id };
  };
  const go = (w, tab, id) => w.ev(`setTimeout(()=>tabMove(${tab},false,${J(id)}),50)`);
  const arrived = async (w, code) => { for (let i = 0; i < 40 && !(await w.run(code)); i++) await sleep(250); return !!(await w.run(code)); };
  for (const kind of ['Markdown', 'PDF']) {
    let { to, fr, id } = await open2(kind === 'PDF' ? D('a.pdf') : null);
    if (kind === 'Markdown') { await fr.open('one.md'); await fr.run(`for(const x of TABS.filter(x=>!x.md))await tabClose(x)`); }
    const only = await fr.run('return TABS.length');
    await go(fr, 'TAB', id);
    const n = await count(1), there = await arrived(to, kind === 'Markdown' ? `return !!md('one.md')` : `return S.name==='a.pdf'`);
    ok(`Move: the window whose last tab (${kind}) moved away closes`, only === 1 && n === 1 && there, [only, n, there]);
  }
  // a model import runs in the source: it stays open
  let { to, fr, id } = await open2();
  await fr.open('one.md'); await fr.run(`for(const x of TABS.filter(x=>!x.md))await tabClose(x)`);
  fs.writeFileSync(D('hold-import'), ''); await fr.ev(`window.__job=werkbank.asrImport('whisper-turbo');0`); await sleep(1500);
  await go(fr, 'TAB', id); await arrived(to, `return !!md('one.md')`); await sleep(3000);
  const kept = [await count(2), await fr.run('return [TABS.length,!!TAB.md,!!S.isNew]')];
  ok('Move: a window that imports a speech model stays, with its empty sheet', J(kept) === J([2, [1, false, true]]), kept);
  await fr.ev('werkbank.asrCancel()'); await fr.ev('__job'); fs.rmSync(D('hold-import'));
  // a request without a handover does nothing
  await fr.ev('werkbank.tabLeave()'); await sleep(2000);
  ok('Move: a request to close without a handover is ignored', (await count(2)) === 2);
  // something else is unsaved on the empty sheet by the time the request comes
  await fr.open('two.md'); await fr.run(`for(const x of TABS.filter(x=>!x.md))await tabClose(x);window.__leave=tabLeave;tabLeave=()=>{}`);
  await fr.run(`await tabMove(md('two.md'),false,${J(id)});const t=document.getElementById('ntText');t.value='new note';t.dispatchEvent(new Event('input'));ntFlush();__leave();werkbank.tabLeave()`);
  await sleep(2500);
  const noted = [await count(2), await fr.run('return [S.notes,closeAsked]')];
  ok('Move: with something new on the empty sheet the window stays, without a question', J(noted) === J([2, ['new note', false]]), noted);
  }

  // the tab menu offers one entry per other window; the tab bar shows as soon as there are two windows
  {
  await kill(); fs.rmSync(draftDir, { recursive: true, force: true });
  for (const n of ['a.pdf', 'b.pdf']) fs.writeFileSync(D(n), orig);
  fs.writeFileSync(D('one.md'), 'one\n');
  const fr = await start(D('a.pdf')); await fr.run(`document.getElementById('langDlg').hidden=true;flip(false)`);
  const bar = w => w.run('await w(300);return [!document.getElementById("tabBar").hidden,TABS.length]');
  const menu = w => w.run(`closeMenu();await w(500);document.querySelector('#tabBar .tab.on').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await w(1200);
    const c=document.getElementById('ctx'),h=c.querySelector('.hm-sh'),b=[];for(let n=h&&h.nextElementSibling;n&&n.tagName==='BUTTON';n=n.nextElementSibling)b.push([n.querySelector('.hm-l').textContent,n.getAttribute('aria-disabled')==='true',(n.querySelector('.hm-d')||{}).textContent||'']);
    return [c.hidden,h?h.textContent:'',b]`);
  const lone = [await bar(fr), await menu(fr)];
  ok('Menu: with one window there is no tab bar for a single PDF and no move section', J(lone[0]) === J([false, 1]) && lone[1][1] === '' && !lone[1][2].length, lone);
  await fr.ev(`closeMenu();werkbank.winTest('open',${J(D('b.pdf'))})`);
  const to = await attach(); await to.run(`document.getElementById('langDlg').hidden=true;flip(false)`);
  const two = [await bar(fr), await bar(to)];
  ok('Menu: with two windows both show the tab bar, also for a single tab', J(two) === J([[true, 1], [true, 1]]), two);
  await to.ev(`werkbank.winTest('open')`); const third = await attach();
  const m1 = await menu(fr), head = /In anderes Fenster verschieben|Move to another window/;
  ok('Menu: one entry per other window, named after its front tab', head.test(m1[1]) && m1[2].length === 2 && m1[2].map(x => x[0]).includes('b.pdf') && m1[2].every(x => x[0] && !x[1]), m1);
  await third.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await count(2);
  await fr.run(`closeMenu();markDirty()`);
  const m2 = await menu(fr);
  ok('Menu: with unsaved changes the entries are greyed with a hint', m2[2].length === 1 && m2[2][0][1] === true && /zuerst speichern|save first/i.test(m2[2][0][2]), m2);
  await fr.run(`document.querySelector('#ctx .hm-sh').nextElementSibling.click();await w(800)`);
  ok('Menu: a greyed entry moves nothing', (await count(2)) === 2 && (await bar(fr))[1] === 1 && (await to.run('return TABS.length')) === 1);
  await fr.run('await save(false)'); await fr.open('one.md');
  await menu(fr);
  await fr.run(`document.querySelector('#ctx .hm-sh').nextElementSibling.click();await w(300)`);
  let there = []; for (let i = 0; i < 40 && !there.includes('one.md'); i++) { await sleep(250); there = await to.run('return mds()'); }
  await sleep(1000);
  ok('Menu: the entry moves the tab into that window', J(there) === J(['one.md']) && !(await fr.run('return mds()')).length, there);
  await fr.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await count(1);
  const after = await to.run(`for(const x of TABS.filter(x=>x.md))await tabClose(x);await w(500);return [!document.getElementById('tabBar').hidden,TABS.length]`);
  ok('Menu: the tab bar goes again when the second window is closed', J(after) === J([false, 1]), after);
  }

  // a tab dragged onto the tab bar of another window (the pointer position comes from a test hook)
  {
  await kill(); fs.rmSync(draftDir, { recursive: true, force: true });
  for (const n of ['a.pdf', 'b.pdf']) fs.writeFileSync(D(n), orig);
  for (const n of ['one.md', 'two.md']) fs.writeFileSync(D(n), n + ' original\n');
  const hook = (w, cmd, arg) => w.ev(`werkbank.winTest(${J(cmd)},${J(arg)})`);
  const ready = `document.getElementById('langDlg').hidden=true;flip(false)`;
  const NAME = `const nameOf=t=>t.md?t.md.name:t===TAB?S.name:t.snap&&t.snap.name,byName=n=>TABS.find(t=>nameOf(t)===n);`;
  const all = w => w.run(`${NAME}return TABS.map(nameOf)`);
  const place = (w, x, y) => hook(w, 'bounds', J({ x, y, width: 600, height: 500 }));
  const point = (x, y) => fs.writeFileSync(D('cursor.txt'), `${Math.round(x)} ${Math.round(y)}`);
  // a point on the tab bar of a window, or dy pixels below the bar
  const onBar = async (w, dy = 0, fx = 0.8) => { const b = await hook(w, 'bounds'), r = await w.run(`await w(200);const r=document.getElementById('tabBar').getBoundingClientRect();return[r.x,r.y,r.width,r.height]`); point(b.x + r[0] + r[2] * fx, b.y + r[1] + r[3] / 2 + dy); };
  const hint = w => w.run(`const h=document.querySelector('.tab-drop');return h?h.textContent:''`);
  // drags a tab out of the right edge of its window and holds it there; drop(how) ends the drag
  const hold = async (w, name) => {
    const g = await w.run(`${NAME}const r=document.querySelector('.tab[data-id="'+byName(${J(name)}).id+'"]').getBoundingClientRect();window.__t=[];if(!window.__o){window.__o=toast;toast=(t,...a)=>{__t.push(t);return __o(t,...a)}}return[r.x+20,r.y+r.height/2,innerWidth+200,innerHeight/2]`);
    const m = (type, x, y, buttons) => w.cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
    await m('mouseMoved', g[0], g[1], 0); await m('mousePressed', g[0], g[1], 1);
    for (let i = 1; i <= 10; i++) { await m('mouseMoved', g[0] + (g[2] - g[0]) * i / 10, g[1] + (g[3] - g[1]) * i / 10, 1); await sleep(20); }
    await sleep(400);
    const label = await w.run(`const g=document.querySelector('.tab-ghost');return g&&g.textContent`);
    return { label, drop: async (how = '') => {
      if (how === 'esc') await w.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      if (how === 'lost') { await m('mouseMoved', 300, 200, 0); await sleep(50); }
      await m('mouseReleased', g[2], g[3], 0); await w.run('await w(1500);while(tabBusy)await w(50)');
    } };
  };
  const HINT = /^(In dieses Fenster verschieben|Move to this window)$/;
  const a = await start(D('a.pdf')); await a.run(ready); await a.open('one.md'); await a.open('two.md');
  await hook(a, 'open', D('b.pdf')); const b = await attach(); await b.run(ready);
  await place(a, 0, 0); await place(b, 650, 0);

  await onBar(b);
  let h = await hold(a, 'one.md');
  const shown = [h.label, await hint(b), await hint(a)];
  ok('Drag to window: the target shows the hint over its tab bar', HINT.test(shown[0]) && HINT.test(shown[1]) && shown[2] === '', shown);
  await onBar(b, 150); await a.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 260, button: 'left', buttons: 1 }); await sleep(400);
  const offBar = [await hint(b), await a.run(`return document.querySelector('.tab-ghost').textContent`)];
  ok('Drag to window: off the bar the hint goes', offBar[0] === '' && /neuem Fenster|new window/.test(offBar[1]), offBar);
  await onBar(b); await a.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 250, button: 'left', buttons: 1 }); await sleep(400);
  await h.drop();
  const moved = [await all(a), await all(b), await hint(b), await count(2)];
  ok('Drag to window: dropped on the bar the tab moves there', J(moved) === J([['a.pdf', 'two.md'], ['b.pdf', 'one.md'], '', 2]), moved);

  for (const how of ['esc', 'lost']) {
    await onBar(b); h = await hold(a, 'two.md'); const before = await hint(b);
    await h.drop(how);
    const r = [before, await hint(b), await all(a), await count(2)];
    ok(`Drag to window: ${how === 'esc' ? 'Esc' : 'a lost release'} removes the hint and moves nothing`, HINT.test(r[0]) && r[1] === '' && J(r.slice(2)) === J([['a.pdf', 'two.md'], 2]), r);
  }
  await a.run(`type(md('two.md'),'typed\\n')`);
  await onBar(b); h = await hold(a, 'two.md'); const un = [h.label, await hint(b)];
  await h.drop(); un.push(await a.ev('__t'), await all(a), await count(2));
  ok('Drag to window: an unsaved tab is refused, no hint', /zuerst speichern|save first/.test(un[0]) && un[1] === '' && un[2].some(x => /zuerst speichern|save first/.test(x)) && J(un.slice(3)) === J([['a.pdf', 'two.md'], 2]), un);
  await a.run(`md('two.md').md.ta.value='two.md original\\n';md('two.md').md.ta.dispatchEvent(new Event('input'));await w(300)`);

  // overlap: a third window exactly over the second one; hidden windows and the covering source take nothing
  await hook(a, 'open'); const c = await attach(); await c.run(ready); await place(c, 650, 0);
  const over = async () => { const x = await hold(a, 'two.md'); const r = [await hint(b), await hint(c)].map(t => (HINT.test(t) ? 1 : 0)); await x.drop('esc'); return r; };
  await onBar(b);
  await hook(c, 'focus'); const o1 = await over();
  await hook(b, 'focus'); const o2 = await over();
  await hook(b, 'hide'); const o3 = await over();
  await hook(c, 'hide'); const o4 = await over();
  await hook(b, 'show'); await hook(c, 'show'); await place(b, 650, 0); await place(c, 650, 0);
  ok('Drag to window: the window focused last wins, hidden windows take nothing', J([o1, o2, o3, o4]) === J([[0, 1], [1, 0], [0, 1], [0, 0]]), [o1, o2, o3, o4]);
  await hook(c, 'close'); await count(2);
  await place(a, 500, 0); await onBar(b, 0, 0.5); h = await hold(a, 'two.md'); const covered = await hint(b); await h.drop('esc'); await place(a, 0, 0);
  ok('Drag to window: where the source covers the other bar there is no target', covered === '', covered);

  // beside the bar, over the other window: a new window as before
  await onBar(b, 150); h = await hold(a, 'two.md'); await h.drop();
  const torn = await attach(); await torn.run('while(!mds().length)await w(100)');
  const beside = [await all(a), await all(b), await torn.run('return mds()'), await count(3)];
  ok('Drag to window: dropped beside the bar a new window opens as before', J(beside) === J([['a.pdf'], ['b.pdf', 'one.md'], ['two.md'], 3]), beside);
  await hook(torn, 'close'); await count(2);

  // the only tab: stays when dropped elsewhere, moves onto another bar and its window closes
  point(3000, 3000); h = await hold(a, 'a.pdf'); await h.drop();
  const only = [h.label, await a.ev('__t'), await all(a), await count(2)];
  ok('Drag to window: the only tab dropped elsewhere stays, with a hint', /einzige Tab|only tab/.test(only[0]) && only[1].some(x => /einzige Tab|only tab/.test(x)) && J(only.slice(2)) === J([['a.pdf'], 2]), only);
  // the source crashes while it drags: the hint goes
  await hook(a, 'open', null); const s = await attach(); await s.run(ready); await s.open('two.md'); await place(s, 0, 0);
  await onBar(b); await hold(s, 'two.md'); const was = await hint(b);
  s.send('Page.crash', {}); await sleep(3000);
  const crashed = [was, await hint(b)];
  ok('Drag to window: a crash of the source removes the hint', HINT.test(crashed[0]) && crashed[1] === '', crashed);
  known.delete(s.id); const s2 = await attach(false); await hook(s2, 'close'); await count(2);

  await onBar(b); h = await hold(a, 'a.pdf'); const lastLabel = h.label;
  await h.drop().catch(() => {});   // the source window closes after the move
  const left = await count(1);
  ok('Drag to window: the only tab moves onto another bar and its window closes', HINT.test(lastLabel) && left === 1 && (await all(b)).includes('a.pdf') && (await hint(b)) === '', [lastLabel, left, await all(b)]);
  fs.rmSync(D('cursor.txt'));
  }

  // second start and close all while a window asks "save changes?"
  await kill();
  for (const n of ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf']) fs.writeFileSync(D(n), orig);
  for (const n of ['two.md', 'draft.md', 'other.md']) fs.writeFileSync(D(n), n + ' original\n');
  fs.rmSync(draftDir, { recursive: true, force: true }); fs.rmSync(D('asked.txt'), { force: true });
  const q1 = await start(D('a.pdf'));
  await q1.run('flip(false)');
  const dirtyWindow = async () => {   // a second window: b.pdf behind an unsaved Markdown tab
    await q1.ev(`werkbank.winTest('open',${J(D('b.pdf'))})`);
    const w = await attach(); await w.open('two.md'); await w.run(`type(md('two.md'),'typed\\n')`); return w;
  };
  const kind = w => w.ev(`TAB.kind==='md'?TAB.md.name:S.name`);
  let q2 = await dirtyWindow();
  fs.writeFileSync(D('close.txt'), '2 15000');
  await q2.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await sleep(1500);
  await second(D('b.pdf')); await second(D('c.pdf'));
  const during = [await q1.run(names), await kind(q2), await q2.ev('closeAsked')];
  ok('Ask: a new file goes to the other window, a file of the asking window waits', J(during) === J([['a.pdf', 'c.pdf'], 'two.md', true]), during);
  await sleep(12000);
  const keptAsk = [await count(2), await kind(q2), await q2.ev('closeAsked')];
  ok('Ask: after "Cancel" the waiting file is delivered to its window', J(keptAsk) === J([2, 'b.pdf', false]), keptAsk);

  await q2.run(`await tabSwitch(md('two.md'))`);
  fs.writeFileSync(D('close.txt'), '2');
  await q1.ev(`setTimeout(()=>werkbank.winTest('closeAll'),100)`); await sleep(2500);
  await second(D('b.pdf'));
  const backAsk = [await count(2), await kind(q2), await q2.ev('closeAsked')];
  ok('Ask: "Cancel" at close all releases the waiting files and the autosave again', J(backAsk) === J([2, 'b.pdf', false]), backAsk);

  await q2.run(`await tabSwitch(md('two.md'))`);
  fs.writeFileSync(D('close.txt'), '1 9000');
  await q2.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await sleep(1500);
  await second(D('b.pdf'));
  const before = await q1.run(names);
  const leftAsk = await count(1); await sleep(10000); await count(1); await sleep(2000);
  const got = await q1.run(names);
  ok('Ask: after "Don\'t save" the waiting file moves to the other window', !before.includes('b.pdf') && got.includes('b.pdf') && (await count(1)) === 1, [before, leftAsk, got]);
  fs.rmSync(D('close.txt'));

  // a draft that failed twice, with two windows
  const craft = n => { fs.mkdirSync(draftDir, { recursive: true }); fs.writeFileSync(path.join(draftDir, crypto.createHash('sha256').update(D(n)).digest('hex') + '.json'), J({ p: D(n), sig: null, bom: false, eol: 'lf', mixed: false, t: 1, text: 'crafted\n', tries: 2 })); };
  const tries = n => drafts().find(d => d.p === D(n))?.tries;
  fs.writeFileSync(D('ask.txt'), '0');
  await q1.open('draft.md'); craft('draft.md');
  await q1.ev(`werkbank.winTest('open')`);
  const q3 = await attach(); await q3.run('await w(1500)');
  ok('Draft asked: not about a file that is open in another window', !fs.existsSync(D('asked.txt')) && tries('draft.md') === 2, tries('draft.md'));
  await q3.ev(`setTimeout(()=>werkbank.winTest('close'),100)`); await count(1);
  craft('other.md');
  await q1.ev(`werkbank.winTest('open')`);
  const q4 = await attach(); await q4.run('await w(1500)');
  ok('Draft asked: once, about a file that is open nowhere', fs.existsSync(D('asked.txt')) && fs.readFileSync(D('asked.txt'), 'utf8').startsWith(D('other.md')) && tries('other.md') === 3 && tries('draft.md') === 2, [tries('other.md'), tries('draft.md')]);

  // speech models: empty files of the right sizes stand in for installed ones (v3 in the layout before 3.12)
  {
  const { MODELS } = createRequire(import.meta.url)('../app/asr-models.js'), mdl = (id, f = '') => path.join(profile, 'PDF-Werkbank', 'models', MODELS[id].folder, f);
  const put = (id, files) => { fs.mkdirSync(mdl(id), { recursive: true }); for (const [f, n] of Object.entries(files)) { fs.writeFileSync(mdl(id, f), ''); fs.truncateSync(mdl(id, f), n); } };
  const putNow = id => put(id, Object.fromEntries(Object.entries(MODELS[id].files).map(([f, [n]]) => [f, n])));
  put('parakeet-v3', MODELS['parakeet-v3'].old[0]);
  // models in the order of the table: Ultra, v3, Whisper
  const stateOf = async w => { const s = await w.ev('werkbank.asrState()'); return [s.active, s.installed, s.models.map(m => (m.installed ? m.old ? 'old' : 'yes' : 'no')).join()]; };
  const s0 = await stateOf(q1);
  ok('Models: an installed v3 stays in use while Ultra is missing', J(s0) === J(['parakeet-v3', true, 'no,yes,no']), s0);
  await q4.run('wrOpen(true);await w(500)');
  const ui = await q4.run(`const r=[document.querySelector('#asrModels input:checked').value,asrSet.hidden,asrSet.textContent,asrDel.hidden,asrDelV3.hidden,asrInfo.textContent];asrSet.click();await w(500);r.push(asrName.textContent,asrQ.textContent);asrDlgOpen(false);await w(300);wrOpen(true);await w(500);return r`);
  ok('Models: with v3 the switch to Ultra is offered, and the consent dialog is about Ultra', J(ui.slice(0, 2)) === J(['parakeet-v3', false]) && /Ultra/.test(ui[2]) && ui[3] === false && ui[4] === true && /488/.test(ui[5]) && ui[6] === 'Parakeet Ultra' && /v3/.test(ui[7]), ui);
  const noV3 = [await q1.ev(`werkbank.asrInstall('parakeet-v3')`), await q1.ev(`werkbank.asrImport('parakeet-v3')`)];
  ok('Models: v3 can no longer be downloaded or imported', noV3.every(r => r.error === 'missing') && fs.existsSync(mdl('parakeet-v3', 'tokens.txt')), noV3);
  putNow('parakeet-ultra');
  const bad = await q1.ev(`Promise.all(['whisper-turbo','__proto__','../x'].map(x=>werkbank.asrSelect(x)))`);
  ok('Models: a model that is not installed or unknown cannot be chosen', bad.every(r => r.error === 'missing') && (await stateOf(q1))[0] === 'parakeet-v3', bad);
  const used = await q1.ev(`Promise.all([werkbank.asrStart(),werkbank.asrSelect('parakeet-ultra')]).then(r=>r[1])`);
  const usedB = await q1.ev(`Promise.all([werkbank.asrStart(),werkbank.asrRemove('parakeet-v3')]).then(r=>r[1])`);
  ok('Models: no change and no removal while a dictation starts', used?.error === 'inuse' && usedB?.error === 'inuse' && fs.existsSync(mdl('parakeet-v3', 'tokens.txt')), [used, usedB]);
  const job = q1.ev(`werkbank.asrInstall('whisper-turbo')`); await sleep(1500);
  const busyB = [await q4.ev(`werkbank.asrSelect('parakeet-ultra')`), await q4.ev(`werkbank.asrRemove('parakeet-ultra')`), await q4.ev(`werkbank.asrInstall('whisper-turbo')`), await q4.run(`await w(200);const r=[...document.querySelectorAll('#asrModels input')];return [r.every(i=>i.disabled),r.find(i=>i.checked).value]`)];
  await q4.ev('werkbank.asrCancel()'); const ended = await job;
  ok('Models: nothing can be changed in another window while one is being installed', busyB.slice(0, 3).every(r => r.error === 'busy') && J(busyB[3]) === J([true, 'whisper-turbo']) && ended?.error === 'canceled', [busyB, ended]);
  await q1.ev(`werkbank.asrSelect('parakeet-ultra')`); await sleep(500);
  const both = [(await stateOf(q4))[0], await q4.run(`return document.querySelector('#asrModels input:checked').value`), fs.readFileSync(path.join(profile, 'PDF-Werkbank', 'asr-model.txt'), 'utf8'), fs.existsSync(mdl('parakeet-v3', 'tokens.txt')), await q4.run(`return asrDelV3.hidden`)];
  ok('Models: the choice counts for every window and is kept', J(both.slice(0, 3)) === J(['parakeet-ultra', 'parakeet-ultra', 'parakeet-ultra']), both);
  ok('Models: after the switch v3 stays on disk and can be removed', both[3] === true && both[4] === false, both);
  const gone = [await q1.ev(`werkbank.asrRemove('parakeet-ultra')`), await stateOf(q4), fs.existsSync(mdl('parakeet-ultra'))];
  ok('Models: after removing the model in use the other installed one is used', J(gone) === J([{ ok: true }, ['parakeet-v3', true, 'no,yes,no'], false]), gone);
  putNow('parakeet-ultra'); await q1.ev(`werkbank.asrSelect('parakeet-ultra')`); await sleep(500);
  const v3gone = [await q4.run(`asrDelV3.click();await w(100);asrDelV3.click();await w(800);return [asrDelV3.hidden,[...document.querySelectorAll('#asrModels .asr-m')].filter(r=>!r.hidden).length]`), await stateOf(q1), fs.existsSync(mdl('parakeet-v3'))];
  ok('Models: removing v3 needs a second click, leaves Ultra in use and drops v3 from the list', J(v3gone) === J([[true, 2], ['parakeet-ultra', true, 'yes,no,no'], false]), v3gone);
  const langFile = () => fs.readFileSync(path.join(profile, 'PDF-Werkbank', 'asr-langs.txt'), 'utf8');
  await q4.run(`document.querySelector('#asrModels input[value=whisper-turbo]').click();await w(400);for(const c of ['tr','de']){document.querySelector('#asrLgs input[value='+c+']').click();await w(300)}`);
  const lg = [await q1.ev(`werkbank.asrState().then(s=>s.langs)`), langFile(), await q1.ev(`werkbank.asrLang('xx',true)`), await q1.ev(`werkbank.asrLang('tr',false)`), await q4.run(`await w(300);return [...document.querySelectorAll('#asrLgs input:checked')].map(i=>i.value)`), langFile()];
  ok('Languages: the choice counts for every window and is kept', J(lg) === J([['tr', 'de'], 'tr,de', { error: 'missing' }, { ok: true }, ['de'], 'de']), lg);
  }
} catch (e) { ok('test run', false, String(e && e.stack || e)); }
finally {
  stall.closeAllConnections(); stall.close();
  await kill();
  fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
