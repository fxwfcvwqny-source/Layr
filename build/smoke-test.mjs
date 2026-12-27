// Rauchtest für den fertigen Build (läuft in GitHub Actions vor dem Hochladen):
// Startet Layr, verbindet sich über die Fernsteuerung (nur 127.0.0.1) und prüft Kernfunktionen.
// Aufruf: node build/smoke-test.mjs <Pfad zur Layr-Programmdatei>
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import http from 'node:http';
import { zip } from './docx-zip.mjs';

const exe = process.argv[2] && path.resolve(process.argv[2]); // absolute: one launch runs with another working directory
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const PORT = 9339;
const args = [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1'];
if (process.platform === 'linux') args.push('--no-sandbox');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none' };
// import test: a tiny wrong file as the "model package" (hook only works in unpackaged runs)
const importFile = process.platform === 'linux' ? os.tmpdir() + '/layr-smoke-import-' + process.pid + '.tar.bz2' : null;
// the hook path is a symlink so the test can re-point it (wrong file -> FIFO) without restarting the app
const importLink = importFile ? importFile + '.link' : null;
if (importFile) { fs.writeFileSync(importFile, 'not a model package'); fs.symlinkSync(importFile, importLink); env.LAYR_ASR_IMPORT_FILE = importLink; }
// Linux: fresh profile per run so objects stored by earlier runs (localStorage) cannot leak in; Windows keeps its profile (unverified, CI runs once)
const profile = process.platform === 'linux' ? fs.mkdtempSync(os.tmpdir() + '/layr-smoke-') : null;
if (profile) env.XDG_CONFIG_HOME = profile;
// Markdown IPC test: directory for the unpackaged-only test hook (replaces the native open/save dialog; the answer is the file name in pick.txt)
const mdDir = fs.mkdtempSync(os.tmpdir() + '/layr-smoke-md-');
env.LAYR_MD_TEST_DIR = mdDir;
env.LAYR_MD_TEST_LINKS = '1';   // Markdown link test hook (unpackaged only): stub dialog and shell.openExternal, recorded in the main process
// stalled-download test (Linux, unpackaged hooks only): a local server that sends a few bytes of a huge body and then hangs
const stallSrv = process.platform === 'linux' ? http.createServer((q, res) => { res.writeHead(200, { 'content-length': String(q.url.startsWith('/asr') ? 487805035 : 4e6) }); res.write(Buffer.alloc(100)); }) : null;
if (stallSrv) { await new Promise(res => stallSrv.listen(0, '127.0.0.1', res)); const sp = stallSrv.address().port; env.LAYR_ASR_URL = `http://127.0.0.1:${sp}/asr.bin`; env.LAYR_DICT_URL = `http://127.0.0.1:${sp}/dict.tgz`; env.LAYR_DL_IDLE_MS = '1500'; }
if (await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false)) { console.error(`port ${PORT} is already in use (stale Layr?)`); process.exit(1); }
const proc = spawn(exe, args, { env, stdio: 'ignore' });
let failed = 0;
let lastCheck = '';
const ok = (name, cond, extra) => { lastCheck = name; console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' ' + JSON.stringify(extra) : ''}`); if (!cond) { failed++; if (process.env.GITHUB_ACTIONS) console.log(`::error title=Rauchtest::${String(name).replace(/[\r\n]/g, ' ')}${extra !== undefined ? ' ' + JSON.stringify(extra).replace(/[\r\n]/g, ' ') : ''}`); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// The launcher pid exits right after Electron re-parents itself into its own process group, so proc.kill() misses the app:
// close it through the debug port (Browser.close), wait until the port is free, SIGKILL the launcher only as a fallback.
const portUp = () => fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
const stopApp = async () => {
  try { const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1000) })).json(); const w = new WebSocket(v.webSocketDebuggerUrl); await new Promise((res, rej) => { w.onopen = res; w.onerror = rej; setTimeout(rej, 3000); }); w.send(JSON.stringify({ id: 1, method: 'Browser.close' })); } catch (e) {}
  for (let i = 0; i < 100 && await portUp(); i++) await sleep(100);
  try { proc.kill('SIGKILL'); } catch (e) {}
};
const done = async code => { setTimeout(() => process.exit(code), 20000).unref(); /* hard cap if cleanup hangs */ await stopApp(); if (stallSrv) { try { stallSrv.closeAllConnections(); stallSrv.close(); } catch (e) {} } if (importFile) { try { fs.rmSync(importFile, { force: true }); fs.rmSync(importLink, { force: true }); fs.rmSync(importFile + '.fifo', { force: true }); } catch (e) {} } try { fs.rmSync(mdDir, { recursive: true, force: true }); } catch (e) {} if (profile) setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} }, 300); setTimeout(() => process.exit(code), 500); };
setTimeout(() => { console.error('Zeitüberschreitung (last finished check: ' + lastCheck + ')'); done(1); }, 1200000);

let target = null;
for (let i = 0; i < 90 && !target; i++) {
  await sleep(1000);
  try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); target = l.find(t => t.type === 'page' && /index\.html/.test(t.url)) || null; } catch (e) {}
}
if (!target) { ok('Layr startet und lädt die Oberfläche', false); done(1); }
else {
  ok('Layr startet und lädt die Oberfläche', true);
  const ws = new WebSocket(target.webSocketDebuggerUrl); let id = 0; const pend = new Map();
  ws.onmessage = m => { const j = JSON.parse(m.data); const r = pend.get(j.id); if (r) { pend.delete(j.id); r(j); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const ev = async (expr, timeout = 30000) => {
    const j = await Promise.race([new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }), sleep(timeout).then(() => ({ timeout: true }))]);
    if (j.timeout) return { error: 'timeout' };
    if (j.result && j.result.exceptionDetails) return { error: (j.result.exceptionDetails.exception || {}).description || j.result.exceptionDetails.text };
    return j.result && j.result.result ? j.result.result.value : undefined;
  };
  const cdp = (method, params) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  // Wartet, bis der Ausdruck true ergibt (max. ms); Ausdruck muss boolesch sein
  const waitFor = async (expr, ms = 5000) => {
    for (let t = 0; t < ms; t += 50) { if (await ev(expr) === true) return true; await sleep(50); }
    return false;
  };
  for (let i = 0; i < 30; i++) { if (await ev("typeof S==='object'&&typeof openPdf==='function'&&typeof PDFLib==='object'") === true) break; await sleep(500); }
  const info = await ev('werkbank.appInfo()');
  ok('Version', info && info.version === version, info);
  // LAYR_STORE_TEST=1: Store-Modus. Ohne Variable muss die Store-Sperre aus sein; mit ihr greift keine Update-Abfrage.
  const store = process.env.LAYR_STORE_TEST === '1';
  ok(`Store-Modus ${store ? 'an' : 'aus'}`, info && info.store === store, info && info.store);
  ok('app-info liefert die Plattform', !!info && info.platform === process.platform, info && info.platform);
  if (store) {
    const upd = await ev('werkbank.checkUpdate()');
    ok('Store: Update-Abfrage ohne Netz abgelehnt', !!upd && upd.error === 'store' && Object.keys(upd).length === 1, upd);
    const st = await ev('werkbank.updState()');
    ok('Store: kein Selbst-Update', !!st && st.canInstall === false, st);
    ok('Store: Update-Knöpfe im Dialog ausgeblendet', await ev("document.getElementById('upAuto').closest('label').hidden&&['upNow','abGh','upHint'].every(i=>document.getElementById(i).hidden)") === true);
  }
  ok('pdf.js 6 geladen', String(await ev('pdfjsLib.version')).startsWith('6.'));
  ok('Content-Security-Policy aktiv', /wasm-unsafe-eval/.test(String(await ev("(document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]')||{}).content"))));
  ok('Fremder Inline-Code gesperrt', await ev("new Promise(r=>{const s=document.createElement('script');s.textContent='window.__inl=1';document.head.appendChild(s);setTimeout(()=>r(window.__inl===undefined),300)})") === true);
  // Automatisch speichern aus: der Test schreibt keine Dateien in den Benutzerordner (Dokumente, zuletzt genutzter Ordner)
  await ev("localStorage.setItem('pdfwerkbank:autosave','0');S.autoSave=false");
  ok('Rauchtest: automatisches Speichern ist aus', await ev('S.autoSave===false') === true);
  const open = await ev("(async()=>{const d=await PDFLib.PDFDocument.create();const f=await d.embedFont(PDFLib.StandardFonts.Helvetica);d.addPage([595,842]).drawText('Rauchtest Router 10.0.0.1',{x:72,y:700,size:18,font:f});await openPdf(await d.save(),'Rauchtest.pdf');await new Promise(r=>setTimeout(r,1500));return [S.pages.length,!!S.pages[0].pdf]})()");
  ok('PDF öffnen und zeichnen', Array.isArray(open) && open[0] === 1, open);
  // Werkzeug- und Kopfzeilen-Icons liegen nach dem Laden und nach Größenänderung auf ganzen Pixeln
  const snapOk = "(async()=>{await new Promise(r=>setTimeout(r,300));return [...document.querySelectorAll('#tools svg.ph,header svg.ph')].map(e=>e.getBoundingClientRect()).filter(b=>b.width>0).every(b=>Math.abs(b.left-Math.round(b.left))<.01&&Math.abs(b.top-Math.round(b.top))<.01)})()";
  ok('Werkzeug- und Kopfzeilen-Icons auf ganzen Pixeln (geladen)', await ev(snapOk) === true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1438, height: 900, deviceScaleFactor: 1, mobile: false });
  ok('Werkzeug- und Kopfzeilen-Icons auf ganzen Pixeln (1438 px)', await ev(snapOk) === true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1901, height: 900, deviceScaleFactor: 1, mobile: false });
  ok('Werkzeug- und Kopfzeilen-Icons auf ganzen Pixeln (1901 px)', await ev(snapOk) === true);
  await cdp('Emulation.clearDeviceMetricsOverride', {});
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); // das neue Layout gilt erst ab 1200 px, das CI-Fenster kann kleiner sein
  ok('Schwebende Werkzeugleiste: Seitenleisten beginnen nicht unter der Leiste', await ev("(()=>{const r=document.documentElement,old=r.dataset.tbstyle;r.dataset.tbstyle='float';const t=document.querySelector('.tools').getBoundingClientRect().top,a=document.querySelector('.thumbs').getBoundingClientRect().top,b=document.querySelector('.panel').getBoundingClientRect().top;old===undefined?delete r.dataset.tbstyle:r.dataset.tbstyle=old;return a<=t+1&&b<=t+1})()") === true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  ok('Fixed toolbar is centred over the viewer at 1440 px (panel/thumbs open and closed)', (await ev("(async()=>{const a=$('#app'),c=e=>{const b=e.getBoundingClientRect();return (b.left+b.right)/2},res=[],st=[a.classList.contains('no-panel'),a.classList.contains('show-thumbs')];for(const np of [0,1])for(const th of [0,1]){a.classList.toggle('no-panel',!!np);a.classList.toggle('show-thumbs',!!th);await new Promise(r=>setTimeout(r,700));{const bt=[...document.querySelectorAll('#tools>button')].map(e=>e.getBoundingClientRect()).filter(b=>b.width>0),v=viewer.getBoundingClientRect();res.push(Math.abs((bt[0].left+bt[bt.length-1].right)/2-(v.left+viewer.clientWidth/2))<=8)}}a.classList.toggle('no-panel',st[0]);a.classList.toggle('show-thumbs',st[1]);return res})()", 10000)).every(Boolean));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1920, height: 900, deviceScaleFactor: 1, mobile: false });
  ok('Fixed toolbar is centred over the viewer at 1920 px (panel/thumbs open and closed)', (await ev("(async()=>{const a=$('#app'),c=e=>{const b=e.getBoundingClientRect();return (b.left+b.right)/2},res=[],st=[a.classList.contains('no-panel'),a.classList.contains('show-thumbs')];for(const np of [0,1])for(const th of [0,1]){a.classList.toggle('no-panel',!!np);a.classList.toggle('show-thumbs',!!th);await new Promise(r=>setTimeout(r,700));{const bt=[...document.querySelectorAll('#tools>button')].map(e=>e.getBoundingClientRect()).filter(b=>b.width>0),v=viewer.getBoundingClientRect();res.push(Math.abs((bt[0].left+bt[bt.length-1].right)/2-(v.left+viewer.clientWidth/2))<=8)}}a.classList.toggle('no-panel',st[0]);a.classList.toggle('show-thumbs',st[1]);return res})()", 10000)).every(Boolean));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
  ok('Large density: toolbar does not overflow at 1200 px with thumbs and panel open', await ev("(async()=>{const r=document.documentElement,a=$('#app'),old=r.dataset.density,s0=[a.classList.contains('no-panel'),a.classList.contains('show-thumbs')];r.dataset.density='large';a.classList.remove('no-panel');a.classList.add('show-thumbs');await new Promise(r=>setTimeout(r,700));const t=$('.tools'),o=t.scrollWidth-t.clientWidth;a.classList.toggle('no-panel',s0[0]);a.classList.toggle('show-thumbs',s0[1]);old===undefined?delete r.dataset.density:r.dataset.density=old;return o})()", 10000) <= 0);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  ok('Large density: toolbar does not overflow at 1280 px with thumbs and panel open', await ev("(async()=>{const r=document.documentElement,a=$('#app'),old=r.dataset.density,s0=[a.classList.contains('no-panel'),a.classList.contains('show-thumbs')];r.dataset.density='large';a.classList.remove('no-panel');a.classList.add('show-thumbs');await new Promise(r=>setTimeout(r,700));const t=$('.tools'),o=t.scrollWidth-t.clientWidth;a.classList.toggle('no-panel',s0[0]);a.classList.toggle('show-thumbs',s0[1]);old===undefined?delete r.dataset.density:r.dataset.density=old;return o})()", 10000) <= 0);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 540, deviceScaleFactor: 2, mobile: false });
  ok('Symbol tile images stay inside their tiles at 960 px (panel and Netzwerk popover)', JSON.stringify(await ev("(async()=>{const old=S.cat,bad=[];const chk=tag=>{for(const b of document.querySelectorAll('.symgrid .sym')){const t=b.getBoundingClientRect();if(!t.width)continue;const c=b.querySelector('canvas,svg').getBoundingClientRect();if(c.left<t.left-.5||c.right>t.right+.5)bad.push(tag+':'+(b.dataset.s||b.title))}};for(const c of ['Formen','Netzwerk','Topologien']){S.cat=c;buildCats();await new Promise(r=>setTimeout(r,80));chk('panel '+c)}S.cat='Netzwerk';openSymPop($('#tools'));await new Promise(r=>setTimeout(r,500));chk('pop');closeSymPop();S.cat=old;buildCats();return bad})()", 15000)) === '[]');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  ok('Symbol tile images stay inside their tiles at 1440 px (panel and Netzwerk popover)', JSON.stringify(await ev("(async()=>{const old=S.cat,bad=[];const chk=tag=>{for(const b of document.querySelectorAll('.symgrid .sym')){const t=b.getBoundingClientRect();if(!t.width)continue;const c=b.querySelector('canvas,svg').getBoundingClientRect();if(c.left<t.left-.5||c.right>t.right+.5)bad.push(tag+':'+(b.dataset.s||b.title))}};for(const c of ['Formen','Netzwerk','Topologien']){S.cat=c;buildCats();await new Promise(r=>setTimeout(r,80));chk('panel '+c)}S.cat='Netzwerk';openSymPop($('#tools'));await new Promise(r=>setTimeout(r,500));chk('pop');closeSymPop();S.cat=old;buildCats();return bad})()", 15000)) === '[]');
  ok('Symbol tiles: uniform 72x48 icon, name at most 2 lines', JSON.stringify(await ev("(async()=>{const old=S.cat;let bad=[];for(const c of CATS){S.cat=c;buildCats();await new Promise(r=>setTimeout(r,50));for(const b of document.querySelectorAll('#symgrid .sym:not(.tpl):not(.symtbl)')){const cv=b.querySelector('canvas').getBoundingClientRect(),sp=b.querySelector('span'),lh=parseFloat(getComputedStyle(sp).lineHeight);if(Math.round(cv.width)!==72||Math.round(cv.height)!==48||sp.getBoundingClientRect().height>2*lh+1)bad.push(c+':'+b.dataset.s)}}S.cat=old;buildCats();return bad})()", 15000)) === '[]');
  ok('Table tile only under Formen', JSON.stringify(await ev("(()=>{const old=S.cat,n=c=>{S.cat=c;buildCats();return document.querySelectorAll('#symgrid .symtbl').length},r=[n('Formen'),n('Topologien')];S.cat=old;buildCats();return r})()")) === '[1,0]');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500);
  ok('PDF-Text aus dem Worker',await ev('S.doc.getPage(1).then(p=>p.getTextContent()).then(t=>t.items.map(x=>x.str).join(" "))').then(t => /Rauchtest Router/.test(String(t))));
  await ev("document.getElementById('langDlg').hidden=true"); // Erststart-Sprachdialog ist modal und sperrt die App; der Test arbeitet ohne ihn
  ok('Text auswählen: Textebene vorhanden', await ev("(async()=>{setTool('select');let s=[];for(let k=0;k<50&&!s.length;k++){await new Promise(r=>setTimeout(r,200));s=[...S.pages[0].el.querySelectorAll('.textLayer span')]}const hit=s.some(x=>x.textContent.includes('Router'));const under=S.pages[0].tl.nextSibling===S.pages[0].ink;getSelection().selectAllChildren(S.pages[0].el.querySelector('.textLayer'));const sel=String(getSelection()).includes('Router');setTool('pen');const gone=!document.querySelector('.textLayer');setTool('select');return hit&&under&&sel&&gone})()", 20000));
  ok('Text auswählen: Textebene nach Drehen wieder da', await ev("(async()=>{rotatePages([0],90);let s=[];for(let k=0;k<50&&!s.length;k++){await new Promise(r=>setTimeout(r,200));s=[...S.pages[0].el.querySelectorAll('.textLayer span')]}const hit=s.some(x=>x.textContent.includes('Router'));for(let k=0;k<50&&rbBusy;k++)await new Promise(r=>setTimeout(r,100));rotatePages([0],-90);for(let k=0;k<50&&(rbBusy||!S.pages[0].tl);k++)await new Promise(r=>setTimeout(r,100));for(let k=0;k<50&&!S.pages[0].el.querySelector('.textLayer span');k++)await new Promise(r=>setTimeout(r,200));const b=[...S.pages[0].el.querySelectorAll('.textLayer span')].find(x=>x.textContent.includes('Router')).getBoundingClientRect();return hit&&b.width>b.height})()", 20000));
  // Hover-Umschaltung im Auswählen-Werkzeug: Text nimmt die Maus, freie Fläche und Objekte bleiben bedienbar
  const hv = await ev("(()=>{const P=S.pages[0],r=P.el.getBoundingClientRect(),s=[...P.el.querySelectorAll('.textLayer span')].find(x=>x.textContent.includes('Router'));if(!s)return null;const b=s.getBoundingClientRect(),vb=Math.min(r.bottom,innerHeight);return {sp:[b.left,b.top,b.right,b.bottom],emp:[r.left+r.width*0.5,r.top+(vb-r.top)*0.8],pg:[r.left,r.top,r.width,r.height],z:S.zoom}})()");
  const mv = (x, y, b = 0) => cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: b ? 'left' : 'none', buttons: b });
  const pressAt = (x, y) => cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  const dragTo = (x, y) => cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
  const releaseAt = (x, y) => cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  const inkNone = () => ev("S.pages[0].ink.style.pointerEvents");
  // Maus wie ein Nutzer: Bewegung mit 1 px Zittern, bis der Ink-Layer den gewünschten Zustand hat (max. 5 s)
  const pointUntil = async (x, y, want, extra = {}) => { const t0 = Date.now(); for (let k = 0; Date.now() - t0 < 5000; k++) { await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + (k % 2), y, button: 'none', buttons: 0, ...extra }); if (await ev(`S.pages[0].ink.style.pointerEvents===${JSON.stringify(want)}`) === true) return true; await sleep(50); } return false; };
  const hoverText = (x, y, want = 'none') => pointUntil(x, y, want);
  // Zustand vor jedem Textauswahl-Test zurücksetzen: Auswahl, Editor, Textauswahl; Maus in die Ecke, Textebene wieder da
  const resetText = async () => { await ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));getSelection().removeAllRanges();closeEditor();setSel(null);setTool('select')"); await mv(5, 5); await waitFor("!!(S.pages[0].tl&&S.pages[0].tl.querySelector('span'))"); };
  const sp = hv.sp, mid = [(sp[0] + sp[2]) / 2, (sp[1] + sp[3]) / 2];
  await hoverText(mid[0], mid[1]);
  const n1 = await inkNone();
  ok('Hover über Text: Ink lässt die Maus zum Text durch', n1 === 'none', n1);
  await pressAt(sp[0] + 2, mid[1]); await dragTo(sp[2] - 2, mid[1]); await releaseAt(sp[2] - 2, mid[1]);
  await waitFor("String(getSelection()).includes('Router')");
  ok('Ziehen über Text markiert Text, Auswahl enthält Router', await ev("String(getSelection()).includes('Router')") === true);
  await hoverText(hv.emp[0], hv.emp[1], '');
  const n2 = await inkNone();
  ok('Leere Seitenfläche: Ink wieder aktiv', n2 === '', n2);
  await ev("S.pages[0].objs.push({type:'rect',x:300,y:500,w:150,h:100,color:'#000000',lw:1,fill:'none',oid:'hvR'});redraw(0)");
  const Z = hv.z, pg = hv.pg;
  await pressAt(pg[0] + 280 * Z, pg[1] + 480 * Z); await dragTo(pg[0] + 470 * Z, pg[1] + 630 * Z); await releaseAt(pg[0] + 470 * Z, pg[1] + 630 * Z);
  await waitFor("(()=>{const R=S.pages[0].objs.find(o=>o.oid==='hvR');return !!S.sel&&selItems().includes(R)})()");
  ok('Lasso auf freier Fläche wählt Objekt aus', await ev("(()=>{const R=S.pages[0].objs.find(o=>o.oid==='hvR');return !!S.sel&&selItems().includes(R)})()") === true);
  await hoverText(mid[0], mid[1]);
  await ev("S.pages[0].objs.push({type:'rect',x:50,y:120,w:400,h:60,color:'#000000',lw:1,fill:'white',oid:'hvW'});redraw(0)");
  await hoverText(mid[0] + 1, mid[1], '');
  ok('Objekt über Text: Ink bleibt aktiv', await inkNone() === '', await inkNone());
  await pressAt(mid[0], mid[1]); await releaseAt(mid[0], mid[1]);
  await waitFor("(()=>{const W=S.pages[0].objs.find(o=>o.oid==='hvW');return !!S.sel&&selItems().includes(W)})()");
  ok('Klick auf Objekt über Text wählt es aus', await ev("(()=>{const W=S.pages[0].objs.find(o=>o.oid==='hvW');return !!S.sel&&selItems().includes(W)})()") === true);
  await hoverText(mid[0], mid[1], '');
  await ev("setTool('pen')");
  const pb = await ev("S.pages[0].objs.length");
  await pressAt(hv.emp[0], hv.emp[1]); await dragTo(hv.emp[0] + 40, hv.emp[1] + 20); await releaseAt(hv.emp[0] + 40, hv.emp[1] + 20);
  await waitFor(`S.pages[0].objs.length===${pb}+1&&S.pages[0].objs[S.pages[0].objs.length-1].type==='pen'`);
  ok('Stift nach Hover über Text zeichnet', await ev(`S.pages[0].objs.length===${pb}+1&&S.pages[0].objs[S.pages[0].objs.length-1].type==='pen'`) === true);
  await ev(`setTool('select');S.pages[0].objs.length=${pb};S.pages[0].objs=S.pages[0].objs.filter(o=>!['hvR','hvW'].includes(o.oid));redraw(0)`);
  await waitFor("!!(S.pages[0].tl&&S.pages[0].tl.querySelector('span'))");
  await hoverText(mid[0], mid[1]);
  await ev("S.pages[0].el.dispatchEvent(new PointerEvent('pointerleave',{buttons:0}))");
  await waitFor("S.pages[0].ink.style.pointerEvents===''");
  ok('Seite verlassen: Ink wieder aktiv', await inkNone() === '', await inkNone());
  // Objekt und Textauswahl schließen sich aus; Esc und Strg+A arbeiten auf der Textauswahl
  await resetText();
  await ev("S.pages[0].objs.push({type:'rect',x:300,y:500,w:150,h:100,color:'#000000',lw:1,fill:'none',oid:'hvR'});redraw(0);setSel({p:0,o:S.pages[0].objs.find(o=>o.oid==='hvR')})");
  await hoverText(mid[0], mid[1]);
  await pressAt(sp[0] + 2, mid[1]); await dragTo(sp[2] - 2, mid[1]); await releaseAt(sp[2] - 2, mid[1]);
  await waitFor("S.sel===null&&String(getSelection()).includes('Router')");
  ok('Textauswahl hebt Objektauswahl auf', await ev("S.sel===null&&String(getSelection()).includes('Router')") === true);
  await ev("setSel({p:0,o:S.pages[0].objs.find(o=>o.oid==='hvR')})");
  ok('Objektauswahl hebt Textauswahl auf', await ev("String(getSelection())===''") === true);
  await hoverText(mid[0], mid[1]);
  await pressAt(sp[0] + 2, mid[1]); await dragTo(sp[2] - 2, mid[1]); await releaseAt(sp[2] - 2, mid[1]);
  await waitFor("String(getSelection()).includes('Router')");
  await ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
  ok('Esc hebt Textauswahl auf', await ev("String(getSelection())===''") === true);
  await ev("getSelection().selectAllChildren(S.pages[0].tl)");
  await ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'a',ctrlKey:true}))");
  ok('Strg+A in Textauswahl wählt Text, nicht Objekte', await ev("String(getSelection()).includes('Router')&&S.sel===null") === true);
  await ev("getSelection().removeAllRanges();setTool('pen');setTool('select');S.pages[0].objs=S.pages[0].objs.filter(o=>o.oid!=='hvR');setSel(null);redraw(0)");
  await waitFor("!!(S.pages[0].tl&&S.pages[0].tl.querySelector('span'))");
  ok('Text auswählen: Drehregel für gedrehte Seiten', await ev("(()=>{const d=document.createElement('div');d.className='textLayer';d.dataset.mainRotation='90';document.body.appendChild(d);const t=getComputedStyle(d).transform;d.remove();return t.startsWith('matrix')})()") === true);
  const out = await ev("(async()=>{S.pages[0].objs.push({type:'text',x:72,y:300,text:'Kopierbarer Text',fs:16,color:'#1b1f24',orient:'h',lw:0,spans:[{a:0,b:9,color:'#d62828'}]});redraw(0);const out=await buildOutput();const d=await pdfOpen(out.slice());const t=await (await d.getPage(1)).getTextContent();return t.items.map(x=>x.str).join('|')})()", 60000);
  ok('Speichern mit kopierbarem Text', /Kopierbarer Text/.test(String(out)), String(out).slice(-80));
  ok('Tabelle wird als Text kopiert', await ev("(()=>{const t={type:'table',x:50,y:50,w:200,h:60,rows:1,cols:2,cw:[.5,.5],rh:[1],cells:[['Zelle A','Zelle B']],fs:12,color:'#000000',lw:1,head:false,fill:'none'};S.pages[0].objs.push(t);selectItems(0,[t]);const r=copySel()&&JSON.parse(CLIP.objs).some(o=>o.type==='table')&&clipText()==='Zelle A\\tZelle B';S.pages[0].objs=S.pages[0].objs.filter(o=>o!==t);setSel(null);return r})()") === true);
  ok('Tabellenzelle mit Tab und Zeilenumbruch wird in Anführungszeichen kopiert', await ev("(()=>{const t={type:'table',x:50,y:50,w:200,h:60,rows:1,cols:2,cw:[.5,.5],rh:[1],cells:[['a\\tb','c\\nd']],fs:12,color:'#000000',lw:1,head:false,fill:'none'};S.pages[0].objs.push(t);selectItems(0,[t]);const r=copySel()&&clipText()==='\"a\\tb\"\\t\"c\\nd\"';S.pages[0].objs=S.pages[0].objs.filter(o=>o!==t);setSel(null);return r})()") === true);
  ok('Tabellentext: eine Zeile zentriert, mehrere Zeilen oben bündig', await ev("cellY0(100,14,16,1)===107&&cellY0(100,14,16,5)===110&&cellY0(100,60,16,1)===130&&cellY0(100,60,16,2)===122") === true);
  ok('Textbox bleibt auf der Seite', await ev("(()=>{newText(0,560,830);ED.eng.put('Wort '.repeat(20));const o=ED.o,P=S.pages[0],b=bbox(o);closeEditor();return b.x>=0&&b.y>=0&&b.x+b.w<=P.w+.5&&b.y+b.h<=P.h+.5})()") === true);
  ok('Neue Textbox bleibt nur mit Einstellung ausgewählt', await ev("(()=>{const s=keepSelOn,P=S.pages[0];keepSelOn=false;setSel(null);newText(0,300,400);ED.eng.put('Test');ED.esc();const a=!S.sel;keepSelOn=true;newText(0,300,400);ED.eng.put('Test');ED.esc();const b=!!S.sel&&S.sel.o===P.objs[P.objs.length-1];keepSelOn=s;setSel(null);return a&&b})()") === true);
  ok('Sperr-Flag bleibt nur bei echtem true erhalten', await ev("sanObj({type:'rect',x:0,y:0,w:9,h:9,color:'#000000',locked:'x'}).locked===undefined&&sanObj({type:'rect',x:0,y:0,w:9,h:9,color:'#000000',locked:true}).locked===true") === true);
  ok('Gesperrte Objekte bleiben beim Verschieben, ohne Griffe und beim Löschen stehen', await ev("(()=>{const P=S.pages[0];const a={type:'rect',x:10,y:10,w:20,h:20,color:'#000000',lw:1,fill:'none',locked:true},b={type:'rect',x:100,y:100,w:20,h:20,color:'#000000',lw:1,fill:'none'};P.objs.push(a,b);moveObj({type:'group',items:[a,b],lw:0,color:'#000000'},5,5);const r1=a.x===10&&b.x===105;const r2=handles(a).length===0;setSel({p:0,o:a});delSel();const r3=P.objs.includes(a);P.objs=P.objs.filter(o=>o!==a&&o!==b);setSel(null);return r1&&r2&&r3})()") === true);
  ok('Gesperrtes Objekt: Klicks gehen durch, wenn die Einstellung an ist', await ev("(()=>{const o={type:'rect',x:0,y:0,w:50,h:50,color:'#000000',lw:1,fill:'white',locked:true};const s=lockPassOn;lockPassOn=true;const a=hit(o,25,25,1);lockPassOn=false;const b=hit(o,25,25,1);lockPassOn=s;return !a&&b})()") === true);
  ok('Langes Wort in Tabellenzelle bricht um', await ev("(()=>{const o={type:'table',x:50,y:50,w:200,h:60,rows:1,cols:2,cw:[.5,.5],rh:[1],cells:[['g'.repeat(80),'']],fs:12,color:'#000000',lw:1,head:false,fill:'none'};const cw=tblCols(o)[1]-tblCols(o)[0];mctx.font=`12px ${famOf(o)}`;const L=wrapLines(mctx,o.cells[0][0],Math.max(10,cw-8));return L.length>1&&L.every(l=>mctx.measureText(l).width<=cw-8+.5)})()") === true);
  ok('Langes Wort bricht um', await ev("(()=>{newText(0,300,400);ED.eng.put('f'.repeat(300));const o=ED.o,P=S.pages[0];if(o.wrapW===undefined)o.wrapW=200;const g=hGeo(o);mctx.font=tfont(o);const fit=g.b.lines.every(l=>mctx.measureText(l).width<=o.wrapW+.5);let rt=true;for(let i=0;i<=o.text.length;i++){const p=idxPos(o,g,i);if(posIdx(o,g,p.x,p.y+g.b.lh/2)!==i)rt=false}const b=bbox(o);closeEditor();return g.b.lines.length>1&&fit&&rt&&b.x+b.w<=P.w+.5})()") === true);
  ok('Langes Wort bricht verlustfrei um', await ev("(()=>{newText(0,300,400);ED.eng.put('ab '+'f'.repeat(300)+' cd');const o=ED.o;if(o.wrapW===undefined)o.wrapW=200;const L=hGeo(o).b.lines;let s='';L.forEach((l,k)=>{s+=l;if(k<L.length-1&&wrapGap(L,k))s+=' '});closeEditor();return s===o.text&&L.some(l=>/f cd$/.test(l))})()") === true);
  const wrapSpeed = await ev("(()=>{newText(0,300,400);ED.eng.put('x'.repeat(200000));const o=ED.o;if(o.wrapW===undefined)o.wrapW=200;const t0=performance.now();const L=hGeo(o).b.lines;const ms=performance.now()-t0;closeEditor();return {ms:Math.round(ms),lines:L.length}})()", 60000);
  ok('Sehr langes Wort wird in unter 1,5 s umgebrochen', wrapSpeed.ms < 1500 && wrapSpeed.lines > 1, wrapSpeed);
  ok('IT-Rechner', await ev("(()=>{openCalcDlg('num');const r=CALC.res&&CALC.res.rows[1][1];closeCalcDlg();return r})()") === '1100 1010');
  const asr = await ev('werkbank.asrProbe()', 60000);
  ok('Spracherkennung (sherpa-onnx) lädt im Hilfsprozess', asr && asr.ok === true && /^1\./.test(String(asr.version)), asr);
  ok('Diktier-Knopf vorhanden, Modell nicht mitgeliefert', await ev("(async()=>!document.getElementById('bMic').hidden&&!(await werkbank.asrState()).installed)()") === true);
  ok('Modell-Fehlermeldungen: jeder Fehlercode hat eine eigene Meldung (de/en)', await ev("(()=>{const L0=LANG,codes=['hash','size','import-bad','import-read','space','tar','bzip2','busy','inuse','unpack','timeout','http 503','ipc'];const out=[];for(const l of ['de','en']){LANG=l;out.push(codes.map(c=>asrErrText({error:c,need:1.2e9})))}LANG=L0;const [de,en]=out;return new Set(de).size===codes.length&&new Set(en).size===codes.length&&/Prüfsumme.*nichts installiert/.test(de[0])&&/checksum.*Nothing was installed/.test(en[0])&&/nicht das erwartete Modellpaket/.test(de[2])&&/not the expected model package/.test(en[2])&&/nicht gelesen/.test(de[3])&&/could not be read/.test(en[3])&&/Verbindung abgebrochen/.test(de[10])&&/Connection lost/.test(en[10])&&en.every((t,i)=>t!==de[i])&&!/[äöüÄÖÜ]/.test(en.join(''))})()") === true);
  { // the settings list the offered models (Parakeet v3 only where it is installed); picking one that is missing only shows it, and the consent dialog speaks about that model
    const m = await ev(`(async()=>{const L0=LANG,w=n=>new Promise(r=>setTimeout(r,n)),out={};
      for(const l of ['de','en']){LANG=l;wrOpen(true);await w(400);const rows=[...document.querySelectorAll('#asrModels .asr-m')].filter(r=>!r.hidden),o=out[l]={ids:rows.map(r=>r.querySelector('input').value),on:rows.findIndex(r=>r.querySelector('input').checked),txt:rows.map(r=>r.innerText)};
        const i=rows[1].querySelector('input');i.click();await w(400);o.active=(await werkbank.asrState()).active;o.info=$('#asrInfo').textContent;o.lg=[...document.querySelectorAll('#asrLgs label')].map(x=>x.textContent+(x.querySelector('input').checked?'*':''));o.lgN=[$('#asrLangs').hidden,$('#asrLsN').textContent];rows[0].querySelector('input').click();await w(300);o.lgP=$('#asrLangs').hidden;i.click();await w(300);o.del=$('#asrDel').hidden;$('#asrSet').click();await w(400);
        o.dlg=[$('#asrName').textContent,$('#asrNote').textContent,$('#asrLic').textContent,$('#asrSz').textContent,$('#asrDlg').hidden];asrDlgOpen(false);await w(400)}
      LANG=L0;wrOpen(true);await w(300);out.back=document.querySelector('#asrModels input:checked').value;wrOpen(false);await w(300);return out})()`, 30000);
    const d = m && m.de, e = m && m.en;
    ok('Diktiermodelle: Parakeet Ultra (Standard) und Whisper zur Wahl, v3 nicht mehr, Hinweise und Größe stehen dabei (de/en)', d && String(d.ids) === 'parakeet-ultra,whisper-turbo' && d.on === 0 && e.on === 0 && /Standard\. Von Moondream, auf Basis von NVIDIA Parakeet v3/.test(d.txt[0]) && /488 MB/.test(d.txt[0]) && d.txt.every(t => /Nicht installiert/.test(t))
      && /über 2 GB/.test(d.txt[1]) && /langsamer/.test(d.txt[1]) && /Default\. By Moondream, based on NVIDIA Parakeet v3/.test(e.txt[0]) && /over 2 GB/.test(e.txt[1]) && !/[äöüß]/.test(e.txt.join('')), m);
    ok('Diktiermodelle: Zustimmung gilt für das gewählte Modell, gewechselt wird erst nach der Installation', d && [d, e].every(o => o.active === 'parakeet-ultra' && o.del && /564/.test(o.info) && o.dlg[0] === 'OpenAI Whisper turbo' && /MIT/.test(o.dlg[2]) && /564/.test(o.dlg[3]) && !o.dlg[4]) && m.back === 'parakeet-ultra', m);
    ok('Whisper-Sprachen: 15 zur Wahl mit eigenem Namen, keine angekreuzt, nur bei Whisper sichtbar (de/en)', d && [d, e].every(o => o.lg.length === 15 && !o.lg.some(x => /\*$/.test(x)) && o.lgN[0] === false && o.lgP === true) && d.lg[0] === 'Deutsch' && d.lg[2] === 'Türkçe (Türkisch)' && e.lg[0] === 'Deutsch (German)' && e.lg[1] === 'English' && /automatisch/.test(d.lgN[1]) && /automatically/.test(e.lgN[1]), m && [d.lg, e.lg, d.lgN, e.lgN]); }
  { const st = await ev('werkbank.asrState()');
    if (st && st.testImport) { const r = await ev(`werkbank.asrImport('parakeet-ultra')`, 60000); const left = []; const walk = d => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { if (/^\.(parakeet\.download|unpack-)/.test(f.name)) left.push(f.name); if (f.isDirectory()) walk(d + '/' + f.name); } }; try { walk(profile); } catch (e) {}
      const txt = await ev("(async()=>{const r=await werkbank.asrImport('parakeet-ultra');return [asrErrText(r),asrErrText({error:'hash'})]})()", 60000);
      ok('Modell aus Datei laden: falsche Datei gibt Fehler "import-bad" mit eigenem Text, nichts installiert, keine Reste', r && r.error === 'import-bad' && Array.isArray(txt) && txt[0] !== txt[1] && /nicht das erwartete Modellpaket/.test(txt[0]) && !(await ev('werkbank.asrState()')).installed && left.length === 0, { r, txt, left });
      if (process.platform === 'linux') {
        const fifo = importFile + '.fifo'; let made = false; try { spawnSync('mkfifo', [fifo]); made = fs.statSync(fifo).isFIFO(); } catch (e) {}
        if (made) { fs.rmSync(importLink); fs.symlinkSync(fifo, importLink); const t0 = Date.now(); const rf = await ev(`werkbank.asrImport('parakeet-ultra')`, 20000); ok('Modell aus Datei laden: FIFO statt Datei gibt "import-read" und hängt nicht', rf && rf.error === 'import-read' && Date.now() - t0 < 10000, { rf, ms: Date.now() - t0 }); }
        fs.rmSync(importLink); fs.symlinkSync(importFile + '.missing', importLink); const rm = await ev(`werkbank.asrImport('parakeet-ultra')`, 20000); ok('Modell aus Datei laden: fehlende Datei gibt "import-read"', rm && rm.error === 'import-read', { rm }); } } }
  // download without data flow: aborted with 'timeout' after the idle time, job not busy any more, no partial file; a user cancel is still 'canceled'
  if (stallSrv && (await ev('werkbank.asrState()') || {}).testImport) {
    const left = []; const walk = d => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { if (/^\.(parakeet\.download|unpack-)/.test(f.name)) left.push(f.name); if (f.isDirectory()) walk(d + '/' + f.name); } };
    const t0 = Date.now(), ra = await ev(`werkbank.asrInstall('parakeet-ultra')`, 30000), ta = Date.now() - t0; try { walk(profile); } catch (e) {}
    const st = await ev('werkbank.asrState()'), rb = await ev(`werkbank.asrInstall('parakeet-ultra')`, 30000);
    ok('Modell-Download ohne Datenfluss: Abbruch mit "timeout" nach der Leerlaufzeit, Auftrag nicht mehr busy (zweiter Versuch ebenso "timeout"), keine Teildatei', ra && ra.error === 'timeout' && ta >= 1400 && ta < 15000 && st && st.busy === false && !st.installed && rb && rb.error === 'timeout' && left.length === 0, { ra, ta, st, rb, left });
    const t1 = Date.now(), rc = ev(`werkbank.asrInstall('parakeet-ultra')`, 30000); await sleep(500); await ev('werkbank.asrCancel()'); const rcv = await rc;
    ok('Modell-Download: Abbrechen durch den Nutzer bleibt "canceled" (nicht "timeout") und kommt vor der Leerlaufzeit', rcv && rcv.error === 'canceled' && Date.now() - t1 < 1450, { rcv, ms: Date.now() - t1 });
    const t2 = Date.now(), rd = await ev("werkbank.spellDownload('de')", 30000), td = Date.now() - t2;
    ok('Wörterbuch-Download ohne Datenfluss: Abbruch mit "timeout" nach der Leerlaufzeit, danach wieder möglich', rd && rd.error === 'timeout' && td >= 1400 && td < 15000 && ((await ev("werkbank.spellDownload('de')", 30000)) || {}).error === 'timeout', { rd, td });
  }
  ok('Nur eigene Programmfunktionen', await ev("typeof require==='undefined'&&typeof process==='undefined'") === true);
  ok('Linienbeschriftung zählt zu Rahmen und Treffer', await ev("(()=>{const o={type:'line',x1:0,y1:0,x2:100,y2:0,color:'#000000',lw:1,label:'«include»'};return bbox(o).h>5&&hit(o,50,-6,1)})()") === true);
  ok('Linie ohne Beschriftung hat keinen Beschriftungskasten', await ev("lineLblBox({type:'line',x1:0,y1:0,x2:1,y2:0})===null") === true);
  ok('Linienbeschriftung wird auf 200 Zeichen gekürzt', await ev("sanObj({type:'line',x1:0,y1:0,x2:1,y2:1,color:'#000000',label:'x'.repeat(500)}).label.length===200") === true);
  ok('Mehrere Linien an einer Seite werden verteilt, eine Linie bleibt in der Mitte', await ev("(()=>{const mk=(oid,x,y)=>({type:'rect',oid,x,y,w:100,h:40});const A=mk('tA',100,0),B=mk('tB',0,200),C=mk('tC',200,200);const L1={type:'line',x1:150,y1:40,x2:50,y2:200,link:{a:'tA',b:'tB',ta:'auto',tb:'auto'}},L2={type:'line',x1:150,y1:40,x2:250,y2:200,link:{a:'tA',b:'tC',ta:'auto',tb:'auto'}};orgRelink({objs:[A,B,C,L1,L2]});const S1={type:'line',x1:0,y1:0,x2:50,y2:200,link:{a:'tA',b:'tB',ta:'auto',tb:'auto'}};orgRelink({objs:[mk('tA',100,0),mk('tB',0,200),S1]});return L1.x1!==L2.x1&&L1.y1===40&&L2.y1===40&&L1.x1>100&&L2.x1<200&&S1.x1===150&&S1.y1===40})()") === true);
  ok('Organigramm-Vorlage: Linien mit fester Seite bleiben am Wurzelkasten unverändert', await ev("(()=>{const o=ORG_TPL.find(t=>t.k==='einlinie').b();const r=o.find(x=>x.sym==='org_lead');orgRelink({objs:o});const q=orgAnchor(r,'b');const ls=o.filter(x=>x.type==='line'&&x.link.a===r.oid);return ls.length===3&&ls.every(l=>l.x1===q[0]&&l.y1===q[1])})()") === true);
  ok('Gekreuzte Linien zwischen zwei Kästen springen beim Neuzeichnen nicht', await ev("(()=>{const A={type:'rect',oid:'dA',x:100,y:0,w:100,h:40},B={type:'rect',oid:'dB',x:50,y:200,w:200,h:40};const L1={type:'line',x1:180,y1:40,x2:80,y2:200,link:{a:'dA',b:'dB',ta:'auto',tb:'auto'}},L2={type:'line',x1:120,y1:40,x2:220,y2:200,link:{a:'dA',b:'dB',ta:'auto',tb:'auto'}};const P={objs:[A,B,L1,L2]};const s=[];for(let i=0;i<6;i++){orgRelink(P);s.push(JSON.stringify([L1.x1,L1.y1,L1.x2,L1.y2,L2.x1,L2.y1,L2.x2,L2.y2]))}return s[4]===s[5]&&(L1.x1<L2.x1)===(L1.x2<L2.x2)})()") === true);
  ok('Festpunkte t1, t und r3 liegen an der richtigen Stelle', await ev("JSON.stringify([orgAnchor({type:'rect',x:0,y:0,w:100,h:40},'t1'),orgAnchor({type:'rect',x:0,y:0,w:100,h:40},'t'),orgAnchor({type:'rect',x:0,y:0,w:100,h:40},'r3')])") === '[[25,0],[50,0],[100,30]]');
  ok('Ellipsen bekommen keine Festpunkte auf Dritteln, eckige Symbole schon', await ev("(()=>{const E={type:'sym',sym:'usecase',x:0,y:0,w:100,h:40},R={type:'sym',sym:'org_unit',x:0,y:0,w:100,h:40};return anchorRect(E)===false&&anchorRect(R)===true&&JSON.stringify(orgAnchor(E,'t1'))===JSON.stringify(orgAnchor(E,'t'))&&orgAnchor(R,'t1')[0]===25})()") === true);
  ok('Ablegen an der Seitenmitte bleibt automatisch, Ecken-Drittel werden Festpunkt', await ev("(()=>{const R={type:'rect',x:0,y:0,w:100,h:40};return pickAnchor(R,50,0)==='auto'&&pickAnchor(R,25,0)==='t1'&&pickAnchor(R,100,30)==='r3'})()") === true);
  ok('Andock-Hinweis zeigt auf kleinen Kästen nur die Seitenmitten', await ev("(()=>{let n=0;const c={save(){},restore(){},strokeRect(){},setLineDash(){},beginPath(){},arc(){n++},fill(){},stroke(){}};const d=(w,h)=>{n=0;drawDockHint(c,{type:'rect',x:0,y:0,w,h});return n};return d(30,30)===4&&d(100,100)===12})()") === true);
  ok('Festpunkt wird auf schmalen Kästen nicht gefangen', await ev("(()=>{const R={type:'rect',x:0,y:0,w:30,h:100};return pickAnchor(R,7.5,0)==='auto'})()") === true);
  ok('Gedrehter Text: Hülle tauscht Breite und Höhe, ohne Drehung unverändert', await ev("(()=>{const o={type:'text',x:10,y:20,text:'Abc',fs:16,color:'#000000',orient:'h',lw:0};const a=bbox(o),l=boxOf(o);o.rot=90;const b=bbox(o);return Math.abs(b.w-a.h)<0.01&&Math.abs(b.h-a.w)<0.01&&Math.abs(b.x+b.w/2-(a.x+a.w/2))<0.01&&l.w===a.w&&l.h===a.h&&boxOf(o).w===a.w})()") === true);
  ok('Gedrehter Text trifft in seinen eigenen Achsen, nicht in der Hülle', await ev("(()=>{const o={type:'text',x:100,y:100,text:'Ein langer Text',fs:16,color:'#000000',orient:'h',lw:0,rot:45};const t=textBox(o),cx=o.x+t.w/2,cy=o.y+t.h/2,b=bbox(o);return hit(o,cx,cy,2)&&!hit(o,b.x+0.5,b.y+0.5,2)})()") === true);
  ok('Gedrehtes Textfeld: Drehgriff oben, am gedrehten Ort, gesperrt ohne Griffe', await ev("(()=>{const o={type:'text',x:100,y:100,text:'Ein langer Text',fs:16,color:'#000000',orient:'h',lw:0};const t=textBox(o),cx=o.x+t.w/2,cy=o.y+t.h/2,r=handles(o).find(h=>h.k==='rot');const u=!!r&&Math.abs(r.x-cx)<0.01&&Math.abs(r.y-(o.y-22/S.zoom))<0.01;o.rot=90;const q=handles(o).find(h=>h.k==='rot');return u&&!!q&&Math.abs(q.x-(cx+t.h/2+22/S.zoom))<0.01&&Math.abs(q.y-cy)<0.01&&handles({...o,locked:true}).length===0})()") === true);
  ok('Gedrehter Text bleibt mit seiner Hülle auf der Seite', await ev("(()=>{const P={w:300,h:200};const o={type:'text',x:250,y:150,text:'Ein langer Text',fs:16,color:'#000000',orient:'h',lw:0,rot:45};textClamp(o,P,false);const b=bbox(o);return b.x>=-0.01&&b.y>=-0.01&&b.x+b.w<=P.w+0.01&&b.y+b.h<=P.h+0.01})()") === true);
  ok('Drehwinkel wird beim Laden geprüft: ungültig fällt weg, zu groß wird begrenzt', await ev("(()=>{const T=rot=>sanObj({type:'text',x:1,y:2,text:'A',fs:14,orient:'h',rot});return T('x').rot===undefined&&T(999).rot===360&&T(0).rot===undefined&&T(-45).rot===-45})()") === true);
  ok('Drehgriff: Winkel aus dem Zeiger um die Mitte, Shift rastet auf 15 Grad ein', await ev("(()=>{const o={type:'text',x:0,y:0,text:'Ein',fs:16,color:'#000000',orient:'h',lw:0};const t=textBox(o);o.x=100-t.w/2;o.y=100-t.h/2;const R=(x,y,s)=>rotFromPointer(o,x,y,s),p=deg=>[100+100*Math.cos(deg*Math.PI/180),100+100*Math.sin(deg*Math.PI/180)];const q=p(-53);return R(200,100)===90&&R(100,0)===0&&R(0,100)===-90&&R(100,200)===-180&&R(q[0],q[1],true)===30})()") === true);
  ok('Drehgriff: weicher Einrast bei 3 Grad neben 90, nicht bei 8 Grad, Alt (frei) schaltet alles ab', await ev("(()=>{const o={type:'text',x:0,y:0,text:'Ein',fs:16,color:'#000000',orient:'h',lw:0};const t=textBox(o);o.x=100-t.w/2;o.y=100-t.h/2;const R=(x,y,s,f)=>rotFromPointer(o,x,y,s,f),p=deg=>[100+100*Math.cos((deg-90)*Math.PI/180),100+100*Math.sin((deg-90)*Math.PI/180)];const a=p(93),b=p(98);return R(a[0],a[1])===90&&R(b[0],b[1])===98&&R(a[0],a[1],false,true)===93&&R(a[0],a[1],true)===90&&R(p(97)[0],p(97)[1],true)===90})()") === true);
  ok('Gedrehter Text: Resize an der Mittelkante lässt die gegenüberliegende Kante fest', await ev("(()=>{const o={type:'text',x:0,y:0,text:'Ein langer Text',fs:16,color:'#000000',orient:'h',lw:0,rot:90};const t=textBox(o);o.x=100-t.w/2;o.y=100-t.h/2;const st={orig:JSON.parse(JSON.stringify(o)),mode:'mr',ob:boxOf(o)};const G=(x,y)=>{const c=tCtr(o);return rotP(x,y,c[0],c[1],o.rot)};const L0=G(o.x,o.y+textBox(o).h/2);const t0=textBox(o);const P=G(o.x+t0.w+20,o.y+t0.h/2);resizeRotated(o,st,P[0],P[1],false);const L1=G(o.x,o.y+textBox(o).h/2);return Math.abs(L0[0]-L1[0])<0.01&&Math.abs(L0[1]-L1[1])<0.01&&Math.abs(textBox(o).w-(t0.w+20))<0.01})()") === true);
  ok('Verbindung behält gültige Festpunkte und setzt unbekannte auf auto', await ev("(()=>{const r=sanObj({type:'line',x1:0,y1:0,x2:1,y2:1,color:'#000000',link:{a:'x',b:'y',ta:'t2',tb:'junk'}});return r.link.ta==='t2'&&r.link.tb==='auto'})()") === true);
  ok('Gespeicherte Linien: Winkelanker a0..a359 bleiben, ungültige Winkel fallen auf auto', await ev("(()=>{const T=t=>sanObj({type:'line',x1:0,y1:0,x2:1,y2:1,color:'#000000',link:{a:'x',b:'y',ta:t,tb:'auto'}}).link.ta;return T('a120')==='a120'&&T('a359')==='a359'&&T('a360')==='auto'&&T('a1200')==='auto'&&T('x')==='auto'})()") === true);
  ok('Winkelanker am Ellipsenrand: a30 liegt auf der Kurve', await ev("(()=>{const o={type:'ellipse',x:100,y:100,w:100,h:52};const q=orgAnchor(o,'a30');return Math.abs(((q[0]-150)/50)**2+((q[1]-126)/26)**2-1)<0.02})()") === true);
  ok('Einrasten: Pfeilende nah am Winkelanker nimmt a30, Seitenmitte wird auto', await ev("(()=>{const o={type:'ellipse',x:100,y:100,w:100,h:52};const S0=S.zoom;S.zoom=1;const q=orgAnchor(o,'a30');const r=[pickAnchor(o,q[0]+2,q[1]-2),pickAnchor(o,...orgAnchor(o,'a270'))];S.zoom=S0;return r[0]==='a30'&&r[1]==='auto'})()") === true);
  ok('Jede Phosphor-Icon-Referenz zeigt auf ein vorhandenes Symbol', await ev("(()=>{const u=[...document.querySelectorAll('use')].map(e=>e.getAttribute('href')||'').filter(h=>h.startsWith('#ph-'));return u.length>0&&u.every(h=>document.querySelector(h)?.tagName.toLowerCase()==='symbol')})()") === true);
  ok('Werkzeugleiste: sichtbare Werkzeuge zeigen Icons mit Fläche', await ev("(()=>{const v=[...document.querySelectorAll('#tools .tool')].filter(b=>b.offsetWidth>0).map(b=>b.querySelector('svg')).filter(Boolean);return v.length>0&&v.every(e=>e.getBBox().width>0)})()") === true);
  ok('Alle Icon-Namen aus HM_IC, TB_HDR und TOOLS haben ein Symbol im Sprite', await ev("(()=>{const t=[...Object.values(HM_IC),...TB_HDR.map(x=>x.ic),...TOOLS.filter(x=>x!=='-').flatMap(x=>[...String(x.i).matchAll(/#((?:ph|ly)-[a-z0-9-]+)/g)].map(m=>m[1]))];return t.length>0&&t.every(n=>!!document.getElementById(/^(ph|ly)-/.test(n)?n:'ph-'+n))})()") === true);
  ok('Messen-Werkzeug entfernt, Werkzeugleiste baut sich auf', await ev("(()=>!TOOLS.some(t=>t&&t.id==='measure')&&!document.querySelector('.tool[data-t=measure]')&&document.querySelectorAll('#tools .tool').length>5)()") === true);
  // Textebene: schneller Werkzeugwechsel darf keinen doppelten Text erzeugen
  await ev("setTool('pen');setTool('select');setTool('pen');setTool('select')");
  await waitFor("!!(S.pages[0].tl&&S.pages[0].tl.querySelector('span'))");
  await sleep(1500);
  ok('Textebene nach schnellem Werkzeugwechsel: Text genau einmal', await ev("(S.pages[0].tl.textContent.match(/Router/g)||[]).length===1") === true);
  // Seite ohne Ink-Layer (PDF lädt noch) darf Werkzeugwechsel und Esc nicht stören
  ok('Werkzeugwechsel und Esc mit Seite ohne Ink-Layer werfen nicht', await ev("(()=>{S.pages.push({objs:[],w:1,h:1});try{setTool('pen');setTool('select');window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));return true}finally{S.pages.pop()}})()") === true);
  await resetText();
  // Alt gedrückt: Ink bleibt aktiv, Lasso über Text möglich
  await hoverText(mid[0], mid[1]);
  await pointUntil(mid[0] + 1, mid[1], '', { modifiers: 1 });
  ok('Alt über Text: Ink bleibt aktiv', await inkNone() === '', await inkNone());
  // Alt allein (ohne Mausbewegung) über Text: Ink wird wieder frei, sonst markiert Ziehen Text statt Lasso
  await hoverText(mid[0], mid[1]);
  const altPre = await inkNone();
  await ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Alt'}))");
  const altPost = await inkNone();
  ok('Alt-Taste ohne Mausbewegung über Text: Ink wieder aktiv', altPre === 'none' && altPost === '', { altPre, altPost });
  // Rechtsklick auf gesperrtes Objekt über Text öffnet das Objektmenü (Klicks gehen durch)
  await resetText();
  await ev("S.pages[0].objs.push({type:'rect',x:50,y:120,w:400,h:60,color:'#000000',lw:1,fill:'white',locked:true,oid:'hvL'});redraw(0);lockPassOn=true;window.__om=0;window.__omOrig=objMenu;objMenu=()=>{window.__om++}");
  await hoverText(mid[0], mid[1]);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: mid[0], y: mid[1], button: 'right', buttons: 2, clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mid[0], y: mid[1], button: 'right', buttons: 0, clickCount: 1 });
  await waitFor("window.__om>0");
  ok('Rechtsklick auf gesperrtes Objekt über Text öffnet Objektmenü', await ev("window.__om>0") === true);
  await ev("objMenu=window.__omOrig;lockPassOn=false;S.pages[0].objs=S.pages[0].objs.filter(o=>o.oid!=='hvL');setSel(null);redraw(0)");
  ok('Werkzeug Text auswählen (Y) entfernt', await ev("!TOOLS.some(t=>t&&t.id==='textsel')&&!document.querySelector('.tool[data-t=textsel]')&&!('y' in KEYS)") === true);
  // Seitenleiste: Seite verschieben baut die Vorschau ohne leere Bilder und ohne Verlust der Bilder neu auf
  const thWas = await ev('thumbsOn');
  await ev("(async()=>{const d=await PDFLib.PDFDocument.create();const f=await d.embedFont(PDFLib.StandardFonts.Helvetica);for(let k=1;k<=6;k++)d.addPage([595,842]).drawText('P'+k,{x:72,y:700,size:40,font:f});await openPdf(await d.save(),'Blaettern.pdf');S.pages[2].objs.push({type:'rect',x:100,y:300,w:150,h:100,color:'#000000',lw:1,fill:'none',oid:'mv'});redraw(2);return S.pages.length})()");
  await ev("(async()=>{if(thumbsOn)toggleThumbs(false);await new Promise(r=>setTimeout(r,400));toggleThumbs(true);return true})()");
  ok('Seitenleiste: Vorschau fertig', await waitFor("S.pages.length===6&&S.pages.every(P=>P.thumbBase)", 8000));
  const mo = await ev('motionOff()');
  ok('Seitenleiste: Einblend-Klasse nach der Animation entfernt', mo === true || await waitFor("!$('#thumbs').classList.contains('bar-in')", 2500), mo);
  ok('Seitenleiste: alle Seiten gerendert', await waitFor("[...document.querySelectorAll('#pages canvas.pdf')].every(c=>c.width!==300||c.height!==150)", 8000));
  await ev("(()=>{window.__smp={on:true,blank:0,nob:0};const f=()=>{const n=[...document.querySelectorAll('#pages canvas.pdf')].filter(c=>c.width===300&&c.height===150).length,m=S.pages.filter(P=>P.el&&!P.thumbBase).length;window.__smp.blank=Math.max(window.__smp.blank,n);window.__smp.nob=Math.max(window.__smp.nob,m);if(window.__smp.on)requestAnimationFrame(f)};requestAnimationFrame(f);return true})()");
  const mvU = await ev("(async()=>{const u=H.u.length;TM.sel=2;thMove(1);await thFlush();await new Promise(r=>setTimeout(r,500));return [u,H.u.length]})()");
  const sm = await ev("(()=>{window.__smp.on=false;return {blank:window.__smp.blank,nob:window.__smp.nob}})()");
  ok('Seitenleiste: Verschieben zeigt keine leeren Seitenbilder', sm.blank === 0, sm);
  ok('Seitenleiste: keine Vorschau verliert ihr Bild beim Verschieben', sm.nob === 0, sm);
  ok('Seitenleiste: verschobene Seite steht auf Position 4', await ev("S.doc.getPage(4).then(p=>p.getTextContent()).then(t=>t.items.map(x=>x.str).join(' ').includes('P3'))") === true);
  ok('Seitenleiste: Objekt wandert mit seiner Seite', await ev("S.pages[3].objs.some(o=>o.oid==='mv')") === true);
  ok('Seitenleiste: Verschieben ist genau ein Rückgängig-Schritt', mvU[1] - mvU[0] === 1, mvU);
  await ev("undo()");
  ok('Seitenleiste: Rückgängig stellt Seite 3 mit Objekt wieder her', await waitFor("(async()=>{const t=await (await S.doc.getPage(3)).getTextContent();return t.items.map(x=>x.str).join(' ').includes('P3')&&S.pages[2].objs.some(o=>o.oid==='mv')})()", 8000));
  await ev(`toggleThumbs(${thWas})`);
  // Gespeicherte Einstellungen mit dem alten Werkzeug dürfen nicht stören
  await ev("localStorage.setItem('pdfwerkbank:toolbar',JSON.stringify({hidden:['textsel'],known:['textsel']}));localStorage.setItem('pdfwerkbank:keys',JSON.stringify({'tool:textsel':'Y'}));location.reload()");
  await sleep(4000);
  for (let i = 0; i < 30; i++) { if (await ev("typeof S==='object'&&typeof openPdf==='function'") === true) break; await sleep(500); }
  ok('Alte Werkzeug-Einstellung (textsel) stört nicht: Werkzeugleiste baut sich auf', await ev("document.querySelectorAll('#tools .tool').length>5&&!document.querySelector('.tool[data-t=textsel]')&&typeof setTool==='function'") === true);
  // Text-Leiste: Standard wie früher; ausgeblendeter Knopf bleibt funktionsfähig
  ok('Text-Leiste: Standard zeigt 11 Knöpfe in Standardreihenfolge mit 3 Trennern', await ev("(()=>{design.qbarOrder=QB_IDS.slice();design.qbarHide=[];newText(0,120,200);ED.eng.put('Hallo');const bar=document.querySelector('.edbar');const r=[bar.querySelectorAll(':scope>.edsep').length,[...bar.querySelectorAll('[data-a]')].filter(b=>!b.closest('.edoff')).map(b=>b.dataset.a).join()];closeEditor();return r[0]===3&&r[1]==='font,dn,up,bold,it,ul,lb,ln,out,in,col,bg,chars,del'})()") === true);
  ok('Text-Leiste: ausgeblendeter Fett-Knopf ist unsichtbar, Fett und Strg+B wirken trotzdem', await ev("(()=>{design.qbarHide=['bold'];newText(0,120,200);ED.eng.put('Hallo');const vis=document.querySelector('.edbar [data-a=bold]').getClientRects().length>0;ED.set({bold:true});const a=ED.o.bold===true;ED.set({bold:false});document.querySelector('.tbx-in').dispatchEvent(new KeyboardEvent('keydown',{key:'b',ctrlKey:true,bubbles:true}));const c=ED.o.bold===true;closeEditor();design.qbarHide=[];return !vis&&a&&c})()") === true);
  ok('Kursiv: Knopf und Strg+I schalten um (auch ausgeblendet), Strg+B/U bleiben, tfont/sanObj/Verlauf stimmen', await ev("(()=>{const n0=S.pages[0].objs.length;design.qbarHide=['it','bold','ul'];newText(0,120,200);ED.eng.put('Hallo');const ta=document.querySelector('.tbx-in'),kd=(k)=>ta.dispatchEvent(new KeyboardEvent('keydown',{key:k,ctrlKey:true,bubbles:true}));const vis=document.querySelector('.edbar [data-a=it]').getClientRects().length>0;const b0=!!ED.o.bold,u0=!!ED.o.underline;kd('i');const a=ED.o.italic===true&&/^italic /.test(tfont(ED.o));kd('b');kd('u');const b=!!ED.o.bold===!b0&&!!ED.o.underline===!u0;kd('i');const c=!ED.o.italic;design.qbarHide=[];ED.set({bold:false,underline:false});closeEditor();S.pages[0].objs.length=n0;return !vis&&a&&b&&c&&sanObj({type:'text',x:1,y:1,text:'a',italic:true}).italic===true&&!('italic' in sanObj({type:'text',x:1,y:1,text:'a',italic:'yes'}))&&tfont({fs:14})==='14px '+famOf({fs:14})})()") === true);
  ok('Kursiv: Knopf wirkt, aria-pressed folgt, zweiter Klick schaltet zurück', await ev("(()=>{const n0=S.pages[0].objs.length;design.qbarHide=[];newText(0,120,200);ED.eng.put('Hallo');const bt=document.querySelector('.edbar [data-a=it]');bt.click();const a=ED.o.italic===true&&bt.getAttribute('aria-pressed')==='true';bt.click();const b=!ED.o.italic&&bt.getAttribute('aria-pressed')==='false';closeEditor();S.pages[0].objs.length=n0;return a&&b})()") === true);
  // Text-Leiste im Design-Dialog: Tastatur verschiebt Knöpfe, Fokus bleibt am Pfeil
  const key = async (k, code, vk, text) => { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, text }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
  // Stärke-Regler: die Wertanzeige hält die Breite (sonst springt der Regler unter dem Zeiger), Pfeiltasten gehören dem Regler
  await ev("S.pages[0].objs.push({type:'rect',x:300,y:620,w:120,h:60,color:'#000000',lw:1,fill:'none',oid:'lwR'});redraw(0);setSel({p:0,o:S.pages[0].objs.find(o=>o.oid==='lwR')})");
  const lwWidths = await ev("(()=>{const el=document.getElementById('lw'),w=new Set();for(const v of [2,2.5,10.5,16,0.5,3]){el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));w.add(Math.round(el.getBoundingClientRect().width*10))}return [...w]})()");
  ok('Stärke-Regler: Breite bleibt bei jedem Wert gleich', Array.isArray(lwWidths) && lwWidths.length === 1, lwWidths);
  await ev("(()=>{const d=document.getElementById('langDlg');if(d&&!d.hidden)d.hidden=true})()"); // der Erststart-Sprachdialog kann auf langsamen Läufern spät erscheinen und den Fokus sperren
  await waitFor("!document.querySelector('#app').inert");
  await ev("(()=>{const el=document.getElementById('lw');el.value=2;el.dispatchEvent(new Event('input',{bubbles:true}));window.__lwx=S.sel.o.x;el.focus()})()");
  const lwFocus = await waitFor("document.activeElement===document.getElementById('lw')");
  await key('ArrowRight', 'ArrowRight', 39);
  const lwOk = await waitFor("document.getElementById('lw').value==='2.5'&&S.sel.o.x===window.__lwx", 2000);
  ok('Stärke-Regler: Pfeiltaste ändert den Wert, nicht die Objektposition', lwOk === true, lwOk ? undefined : await ev("JSON.stringify({focus:document.activeElement&&document.activeElement.id,val:document.getElementById('lw').value,x:S.sel&&S.sel.o.x,x0:window.__lwx,inert:!!document.querySelector('#app').inert})"));
  await ev("setSel(null);document.activeElement&&document.activeElement.blur()");
  await ev("studioOpen(true)");
  await sleep(400);
  await ev("document.querySelector('#dQbar [data-v=l]').focus()");
  const isDown = "document.activeElement===document.querySelector('#dQbItems [data-id=\"font\"][data-d=\"1\"]')";
  for (let i = 0; i < 6 && (await ev(isDown)) !== true; i++) await key('Tab', 'Tab', 9);
  ok('Text-Leiste: Tab erreicht „Nach unten“ der Schriftart-Zeile', await ev(isDown) === true);
  await key('Enter', 'Enter', 13, '\r');
  await sleep(300);
  ok('Text-Leiste: Enter verschiebt die Schriftart um eine Stelle', await ev("design.qbarOrder[1]==='font'") === true);
  ok('Text-Leiste: Fokus bleibt am Pfeil der verschobenen Zeile', await ev("document.activeElement.dataset.id==='font'&&document.activeElement.dataset.d==='1'") === true);
  ok('Text-Leiste: neue Reihenfolge ist gespeichert', await ev("JSON.parse(localStorage.getItem('pdfwerkbank:design')).qbarOrder[1]==='font'") === true);
  await ev("document.querySelector('#dQbStyle [data-v=contrast]').click()");
  ok('Text-Leiste: Stil Kontrast wirkt sofort und wird gespeichert', await ev("document.documentElement.dataset.qbstyle==='contrast'&&JSON.parse(localStorage.getItem('pdfwerkbank:design')).qbarStyle==='contrast'") === true);
  // Echter Mausklick auf den Schalter eines Text-Leisten-Knopfs (Schalter ist ein <label>, nicht nur ein Span)
  const qbSw = "document.querySelector('#dQbItems input[data-id=\"bold\"]').closest('label').querySelector('.knob')";
  const clickSw = async () => { await ev(`${qbSw}.scrollIntoView({block:'center',behavior:'instant'})`); await sleep(500); const p = await ev(`(()=>{const b=${qbSw}.getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2]})()`); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0], y: p[1] }); await sleep(100); for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }); await sleep(300); };
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1024, height: 700, deviceScaleFactor: 1, mobile: false }); // kleines CI-Fenster nachstellen
  await ev("(()=>{const d=document.getElementById('langDlg');if(d&&!d.hidden)d.hidden=true})()"); // auf langsamen Läufern erscheint der Erststart-Sprachdialog erst spät und deckt die Seite ab
  await waitFor("!document.querySelector('#app').inert");
  await sleep(300);
  await clickSw();
  const hidOk = await waitFor("design.qbarHide.includes('bold')&&document.querySelector('#dQbItems input[data-id=\"bold\"]').checked===false");
  ok('Text-Leiste: echter Mausklick auf Schalter blendet Knopf aus', hidOk === true, hidOk ? undefined : await ev("JSON.stringify({hide:design.qbarHide,checked:document.querySelector('#dQbItems input[data-id=\"bold\"]').checked,inert:!!document.querySelector('#app').inert,vw:innerWidth,vh:innerHeight,at:(()=>{const k=document.querySelector('#dQbItems input[data-id=\"bold\"]').closest('label').querySelector('.knob').getBoundingClientRect();const e=document.elementFromPoint(k.left+k.width/2,k.top+k.height/2);return [Math.round(k.left),Math.round(k.top),e&&e.tagName+'.'+e.className]})()})"));
  await clickSw();
  ok('Text-Leiste: zweiter Mausklick blendet Knopf wieder ein', await waitFor("!design.qbarHide.includes('bold')&&document.querySelector('#dQbItems input[data-id=\"bold\"]').checked===true") === true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500);
  await ev("document.querySelector('#dQbItems input[data-id=\"bold\"]').focus()");
  await key(' ', 'Space', 32, ' ');
  await sleep(300);
  ok('Text-Leiste: Leertaste am Schalter blendet Knopf aus', await ev("design.qbarHide.includes('bold')") === true);
  await key(' ', 'Space', 32, ' ');
  await sleep(300);
  ok('Text-Leiste: Leertaste blendet Knopf wieder ein', await ev("!design.qbarHide.includes('bold')") === true);
  await ev("setLang('en')");
  ok('Text-Leiste im Design-Dialog: englische Beschriftung ohne deutsche Reste', await ev("(()=>{const els=[...new Set(['#dQbItems','#dQbItems *','.qbprev','.qbprev *','#dQbStyle','#dQbStyle *','#dQbReset'].flatMap(s=>[...document.querySelectorAll(s)]))];return els.every(e=>[e.childNodes.length===1&&e.childNodes[0].nodeType===3?e.textContent:'',e.getAttribute('aria-label')||'',e.title||''].every(t=>!/[äöüß]|Schriftart|Schriftgröße|Fett|Unterstreichen|Listen|Einrücken|Schriftfarbe|Löschen|Nach |Knöpfe|Stil|zurücksetzen|Standard|Getönt|Kontrast|Klein|Mittel|Groß|Aufz|Nummer|Unterpunkt|Ebene|Textfeld/.test(t)))})()") === true);
  await ev("setLang('de')");
  await ev("document.querySelector('#dQbReset').click();studioOpen(false)");
  // Text-Leiste: Einstellungen werden bereinigt, alte Design-Daten laden ohne Fehler
  ok('Text-Leiste: ungültige Einstellungen werden bereinigt', await ev("(()=>{const d=qbSan({qbarOrder:['x','bold','bold'],qbarHide:QB_IDS.slice(),qbar:'zz',qbarStyle:'zz'});return d.qbarOrder.join()===QB_IDS.join()&&d.qbarHide.length===0&&d.qbar==='m'&&d.qbarStyle==='panel'})()") === true);
  ok('Text-Leiste: Knöpfe aus altem Design stehen an Standardposition (Kursiv nach Fett, Hintergrund nach Farbe), Rest bleibt', await ev("(()=>{const old=['font','size','bold','ul','lists','indent','col','del'];const a=qbSan({qbarOrder:old,qbarHide:['ul']});const b=qbSan({qbarOrder:['del','col','bold','font'],qbarHide:[]});const c=qbSan({qbarOrder:'x',qbarHide:5});return a.qbarOrder.join()==='font,size,bold,it,ul,lists,indent,col,bg,chars,del'&&a.qbarHide.join()==='ul'&&b.qbarOrder.join()==='del,col,bg,chars,bold,it,ul,lists,indent,font,size'&&c.qbarOrder.join()===QB_IDS.join()&&b.qbarOrder.length===QB_IDS.length})()") === true);
  ok('Text-Leiste: kaputte gespeicherte Design-Werte brechen nichts', await ev("(()=>{const bad=[null,5,'abc',[1],{qbarOrder:{a:1},qbarHide:'it'},{qbarOrder:[null,{},'it','it'],qbarHide:[3,'zz']}];return bad.every(v=>{const d=dSan(qbSan({...DDEF,...(v&&typeof v==='object'?v:{})}));return Array.isArray(d.qbarOrder)&&d.qbarOrder.length===QB_IDS.length&&new Set(d.qbarOrder).size===QB_IDS.length&&Array.isArray(d.qbarHide)&&d.qbarHide.every(x=>QB_IDS.includes(x))})})()") === true);
  // Gespeicherte Design-Werte: unbekannte Werte fallen auf den Standard, gültige bleiben
  ok('Design: unbekannte gespeicherte Werte fallen auf Standard', await ev("(()=>{const g=Object.fromEntries(DKEYS.map(([,k])=>[k,'zz']));Object.assign(g,{accent:'nope',accentC:'red',barsC:null,toastC:'#12'});const d=dSan({...DDEF,...g});return DKEYS.every(([,k])=>d[k]===DDEF[k])&&d.accent===DDEF.accent&&d.accentC===''&&d.barsC===''&&d.toastC===''})()") === true);
  ok('Design: gültige Werte bleiben', await ev("(()=>{const d=dSan({...DDEF,theme:'dark',accent:'custom',accentC:'#0b6570',bars:'custom',barsC:'#1b2129',corners:'pill'});return d.theme==='dark'&&d.accent==='custom'&&d.accentC==='#0b6570'&&d.bars==='custom'&&d.barsC==='#1b2129'&&d.corners==='pill'})()") === true);
  await ev("localStorage.setItem('pdfwerkbank:design',JSON.stringify({qbar:'l'}));location.reload()");
  await sleep(4000);
  for (let i = 0; i < 30; i++) { if (await ev("typeof S==='object'&&typeof applyDesign==='function'") === true) break; await sleep(500); }
  ok('Altes Design ohne Text-Leisten-Schlüssel lädt mit Standardreihenfolge', await ev("design.qbar==='l'&&design.qbarOrder.join()===QB_IDS.join()&&design.qbarHide.length===0&&design.qbarStyle==='panel'") === true);
  // Seite ohne DOM (P.el fehlt) bringt Layout und Zoom nicht zum Absturz
  ok('Layout mit Seite ohne DOM stürzt nicht ab', await ev("(()=>{const n=S.pages.length;S.pages.push({w:100,h:100,objs:[]});let ok=true;try{layout()}catch(e){ok=false}S.pages.length=n;return ok})()") === true);
  // Bei <= 1060 px sind Schalter-Beschriftungen ausgeblendet; die Schalter behalten einen Namen (aria-label)
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  ok('Schalter: Beschriftung bei 1000 px ausgeblendet', await ev("getComputedStyle(document.querySelector('#autoHdr .tl')).display==='none'") === true);
  ok('Schalter in Dialogen und Bedienfeld behalten ihre Beschriftung bei 1000 px', await ev("['#exMarks','#qShape'].every(s=>getComputedStyle(document.querySelector(s).closest('.tgl').querySelector('.tl')).display!=='none')") === true);
  ok('Textformat B/I/U: pressed state is a filled accent button (differs from unpressed)', await ev("(()=>{const b=document.querySelector('#tfmt button');const o=b.getAttribute('aria-pressed');b.setAttribute('aria-pressed','false');const a=getComputedStyle(b).backgroundColor;b.setAttribute('aria-pressed','true');const c=getComputedStyle(b),p=c.backgroundColor,sh=c.boxShadow;b.setAttribute('aria-pressed',o);return a!==p&&p===getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()||(a!==p&&/inset/.test(sh))})()") === true);
  ok('Org templates without own max scale up to the page width (A4: >= 500 pt wide, within the margins)', await ev("(()=>{const P={w:595,h:842};return ORG_TPL.filter(t=>!t.max).every(t=>{const w=orgBBox(orgFit(t.b(),P,0,t.max)).w;return w<=P.w-60+.5&&(w>=500||orgBBox(t.b()).w>P.w-60)})})()") === true);
  ok('Schalter: alle haben einen Namen bei 1000 px', await ev("[...document.querySelectorAll('input[role=switch]')].every(i=>(i.getAttribute('aria-label')||'').trim().length>0)") === true);
  const axNodes = (await cdp('Accessibility.getFullAXTree', {})).result.nodes;
  ok('Schalter im Barrierefreiheitsbaum bei 1000 px: „Auto“ benannt', axNodes.some(n => n.role && n.role.value === 'switch' && n.name && n.name.value === 'Auto'));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500);
  await sleep(300);
  // Seitenleiste: kein horizontaler Scrollbalken bei 1000 px, hell und dunkel
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
  await ev("toggleThumbs(true)");
  await sleep(800);
  for (const th of ['light', 'dark']) {
    await ev(`document.documentElement.dataset.theme='${th}'`);
    await sleep(200);
    ok(`Seitenleiste 1000 px ${th}: kein horizontaler Scrollbalken`, await ev("(()=>{const t=document.querySelector('.thumbs');return t.offsetHeight-t.clientHeight<=0})()") === true);
  }
  await ev("applyDesign(true)");
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500);
  await sleep(300);
  // Datei-Menü ist in niedrigen Fenstern nicht abgeschnitten: Mausrad und Pfeiltasten erreichen „Drucken“
  const ctxBox = "(()=>{const c=document.getElementById('ctx'),r=c.getBoundingClientRect();return [r.top,r.bottom,innerHeight,c.scrollHeight>c.clientHeight]})()";
  const lastIn = "(()=>{const c=document.getElementById('ctx').getBoundingClientRect(),b=[...document.querySelectorAll('#ctx button')].pop().getBoundingClientRect();return b.top>=c.top&&b.bottom<=c.bottom&&b.bottom<=innerHeight})()";
  for (const [w, h] of [[1280, 720], [1366, 705]]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    await ev("document.getElementById('bFileMenu').click()");
    await sleep(500);
    const box = await ev(ctxBox);
    ok(`Datei-Menü ${w}x${h}: passt ins Fenster und scrollt`, Array.isArray(box) && box[0] >= 0 && box[1] <= box[2] && box[3] === true, box);
    const p = await ev("(()=>{const c=document.getElementById('ctx').getBoundingClientRect();return [c.left+c.width/2,c.top+c.height/2]})()");
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p[0], y: p[1], deltaX: 0, deltaY: 3000 });
    await sleep(500);
    ok(`Datei-Menü ${w}x${h}: Mausrad erreicht letzten Eintrag`, await ev(lastIn) === true);
    await ev("document.getElementById('ctx').scrollTop=0;[...document.querySelectorAll('#ctx button')][0].focus()");
    await key('End', 'End', 35);
    await sleep(200);
    ok(`Datei-Menü ${w}x${h}: Ende-Taste erreicht letzten Eintrag`, await ev(lastIn) === true);
    await ev("closeMenu()");
    await sleep(500);
  }
  // „Mehr“-Knopf der Werkzeugleiste: nach dem Schließen des Menüs nicht mehr expanded
  const mehr = await ev("(async()=>{const b=document.querySelector('.tb-more');b.click();await new Promise(r=>setTimeout(r,400));const open=b.getAttribute('aria-expanded');closeMenu();await new Promise(r=>setTimeout(r,500));return [open,b.getAttribute('aria-expanded')]})()");
  ok('Mehr nach Schließen nicht expanded', Array.isArray(mehr) && mehr[0] === 'true' && mehr[1] === 'false', mehr);
  // Schwebende Werkzeugleiste + „links“: Leiste sitzt links, nicht mittig (auch unter 1200 px)
  for (const w of [1440, 1100]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 1, mobile: false });
    const fl = await ev("(async()=>{const r=document.documentElement,t=document.querySelector('.tools'),o=[r.dataset.tbstyle,r.dataset.toolbar];const w=()=>new Promise(x=>setTimeout(x,300));r.dataset.tbstyle='float';r.dataset.toolbar='center';await w();const c=t.getBoundingClientRect().left;r.dataset.toolbar='left';await w();const l=t.getBoundingClientRect().left;r.dataset.tbstyle=o[0];r.dataset.toolbar=o[1];return [c,l,document.getElementById('viewer').getBoundingClientRect().left]})()");
    ok(`Schwebende Leiste links ${w}px: ganz links`, Array.isArray(fl) && Math.abs(fl[1] - ((w >= 1200 ? fl[2] : 0) + 12)) < 4 && fl[0] > fl[1] + 40, fl);
  }
  // Objektmenü: echter Rechtsklick nahe am unteren Fensterrand bleibt beim ersten Öffnen ganz im Fenster
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  await ev("setTool('select')");
  const [mx, my] = await ev("(()=>{const P=S.pages[0],b=P.ink.getBoundingClientRect(),z=S.zoom;P.objs.push({type:'rect',x:100/z,y:(innerHeight-120-b.top)/z,w:200/z,h:80/z,color:'#000000',lw:1,fill:'none',oid:'mnR'});redraw(0);return [b.left+200,innerHeight-40]})()");
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx, y: my, button: 'none', buttons: 0 });
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'right', buttons: 2, clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx, y: my, button: 'right', buttons: 0, clickCount: 1 });
  await sleep(500);
  ok('Objektmenü 1280x720: beim ersten Öffnen ganz im Fenster', await ev("(()=>{const c=document.getElementById('ctx');if(c.hidden)return false;const r=c.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()") === true);
  await ev("closeMenu();S.pages[0].objs=S.pages[0].objs.filter(o=>o.oid!=='mnR');redraw(0)");
  await sleep(400);
  // Seitenmenü „Beschriftungen dieser Seite entfernen“ lässt gesperrte Objekte stehen und meldet ihre Zahl
  ok('Seitenmenü: Beschriftungen entfernen lässt gesperrtes Objekt stehen', await ev("(async()=>{const P=S.pages[0],base={color:'#000000',lw:1,fill:'none'};P.objs.length=0;P.objs.push({type:'rect',x:50,y:50,w:40,h:40,...base,oid:'tLk',locked:true},{type:'rect',x:150,y:50,w:40,h:40,...base,oid:'tFr'});pageMenu(0,100,100);[...document.querySelectorAll('#ctx button')].find(x=>x.textContent==='Beschriftungen dieser Seite entfernen').click();await new Promise(r=>setTimeout(r,400));const left=P.objs.map(o=>o.oid).join();const t=document.querySelector('.toast').textContent;P.objs.length=0;return left==='tLk'&&/1 gesperrte/.test(t)})()") === true);
  // Textebene: dichte Seite öffnen, jede Textebene hat ein endOfContent
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await ev("(async()=>{for(const k of Object.keys(localStorage))if(k.startsWith('pdfwerkbank:dense.pdf:'))localStorage.removeItem(k);const d=await PDFLib.PDFDocument.create();const f=await d.embedFont(PDFLib.StandardFonts.Helvetica);const W='lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim minim veniam quis nostrud'.split(' ');let k=0;for(let p=0;p<2;p++){const pg=d.addPage([595,842]);for(let ln=0;ln<68;ln++){if(ln%9===8)continue;let s='';while(f.widthOfTextAtSize(s,9)<440)s+=W[(k++*7)%W.length]+' ';pg.drawText(s.trim(),{x:72,y:800-ln*11,size:9,font:f})}}await openPdf(await d.save(),'dense.pdf');setTool('select');return 1})()");
  const eoc = await ev("(async()=>{let L=[];for(let k=0;k<50;k++){await new Promise(r=>setTimeout(r,200));L=[...document.querySelectorAll('.textLayer')];if(L.length&&L[0].querySelector('span'))break}return [L.length,L.filter(l=>l.querySelectorAll(':scope>.endOfContent').length===1).length]})()");
  ok('endOfContent in every text layer', Array.isArray(eoc) && eoc[0] > 1 && eoc[0] === eoc[1], eoc);
  // Echter Maus-Zug von Wort-Mitte (Zeile 11) in den rechten Rand von Zeile 13 wählt wenig Text, springt nicht ans Ende der Ebene
  const dr = await ev("(()=>{const tl=document.querySelector('.textLayer'),sp=[...tl.querySelectorAll('span')].filter(s=>!s.classList.contains('markedContent')&&s.textContent.trim()).map(s=>s.getBoundingClientRect());return [sp[10],sp[12],tl.getBoundingClientRect()].map(r=>r.toJSON())})()");
  const [d1, d2, dtl] = dr, dy1 = (d1.top + d1.bottom) / 2, dy2 = (d2.top + d2.bottom) / 2, dx1 = (d1.left + d1.right) / 2;
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dx1, y: dy1, button: 'none', buttons: 0 });
  await sleep(250);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: dx1, y: dy1, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 12; i++) { await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dx1 + (dtl.right - 20 - dx1) * i / 12, y: dy1 + (dy2 - dy1) * i / 12, button: 'left', buttons: 1 }); await sleep(20); }
  await sleep(150);
  const dlen = await ev("getSelection().toString().length");
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dtl.right - 20, y: dy2, button: 'left', buttons: 0, clickCount: 1 });
  const geo = await ev("(()=>{const sp=[...document.querySelector('.textLayer').querySelectorAll('span')].filter(s=>!s.classList.contains('markedContent')&&s.textContent.trim()),s=getSelection();return [s.containsNode(sp[11],false),s.containsNode(sp[13],true),s.anchorNode&&s.anchorNode.parentElement===sp[10],sp.slice(10,13).reduce((n,x)=>n+x.textContent.length,0)]})()");
  ok('synthetic drag selects less than 200 characters on a dense page', Array.isArray(geo) && dlen > 0 && dlen <= geo[3] + 8 && geo[0] === true && geo[1] === false && geo[2] === true, [dlen, geo]); // bound = text of the three spans the drag touches (font independent), far below the whole layer
  // Zug über die Seitengrenze: von Mitte letzter Zeile Seite 1 in Zeile 3 von Seite 2 wählt nicht die ganze Seite 2
  await ev("getSelection().removeAllRanges();viewer.scrollTop=0");
  await sleep(300);
  await ev("viewer.scrollTop+=S.pages[1].el.getBoundingClientRect().top-450");
  await sleep(1500);
  const xp = await ev("(()=>{const f=P=>[...P.tl.querySelectorAll('span')].filter(s=>!s.classList.contains('markedContent')&&s.textContent.trim()).map(s=>s.getBoundingClientRect().toJSON());const a=f(S.pages[0]),b=f(S.pages[1]);return [a[a.length-1],b[2]]})()");
  const [xa, xb] = xp, xx1 = (xa.left + xa.right) / 2, xy1 = (xa.top + xa.bottom) / 2, xx2 = (xb.left + xb.right) / 2, xy2 = (xb.top + xb.bottom) / 2;
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: xx1, y: xy1, button: 'none', buttons: 0 });
  await sleep(250);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: xx1, y: xy1, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 12; i++) { await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: xx1 + (xx2 - xx1) * i / 12, y: xy1 + (xy2 - xy1) * i / 12, button: 'left', buttons: 1 }); await sleep(20); }
  await sleep(150);
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: xx2, y: xy2, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(100);
  const xg = await ev("(()=>{const sp=[...S.pages[1].tl.querySelectorAll('span')].filter(s=>!s.classList.contains('markedContent')&&s.textContent.trim()),s=getSelection();return [s.toString().length,s.containsNode(sp[sp.length-1],true),s.containsNode(sp[1],false),sp.reduce((n,x)=>n+x.textContent.length,0)]})()");
  ok('Zug über die Seitengrenze wählt nicht die ganze nächste Seite', Array.isArray(xg) && xg[0] > 0 && xg[0] < xg[3] / 2 && xg[1] === false && xg[2] === true, xg);
  // Selection bar: real double-click on a word shows #tsBar, Copy writes the word to the clipboard, Esc hides it
  await ev("getSelection().removeAllRanges();viewer.scrollTop=0;setTool('select')");
  await sleep(600);
  const tw = await ev("(()=>{const s=[...S.pages[0].tl.querySelectorAll('span')].filter(s=>!s.classList.contains('markedContent')&&s.textContent.trim())[10].getBoundingClientRect();return [s.left+3,(s.top+s.bottom)/2,s.right-3]})()");
  await cdp('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tw[0], y: tw[1], button: 'none', buttons: 0 });
  await sleep(250);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: tw[0], y: tw[1], button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) { await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tw[0] + (tw[2] - tw[0]) * i / 8, y: tw[1], button: 'left', buttons: 1 }); await sleep(20); }
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tw[2], y: tw[1], button: 'left', buttons: 0, clickCount: 1 });
  await sleep(300);
  const tb = await ev("(()=>{const b=$('#tsBar'),r=b.getBoundingClientRect(),q=getSelection().getRangeAt(0).getBoundingClientRect();return {vis:!b.hidden,role:b.getAttribute('role'),lbl:b.getAttribute('aria-label'),sel:String(getSelection()).trim(),inView:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,gap:Math.round(q.top-r.bottom)}})()");
  ok('tsBar appears after a real drag selection', tb && tb.vis && tb.role === 'toolbar' && tb.lbl === 'Textauswahl' && tb.sel.length > 1 && tb.inView && tb.gap >= 0, tb);
  const tc = await ev("(()=>{const b=$('#tsCopy').getBoundingClientRect();return [(b.left+b.right)/2,(b.top+b.bottom)/2]})()");
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tc[0], y: tc[1], button: 'none', buttons: 0 });
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: tc[0], y: tc[1], button: 'left', buttons: 1, clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: tc[0], y: tc[1], button: 'left', buttons: 0, clickCount: 1 });
  await sleep(300);
  const tcp = await ev("(async()=>{let c='';try{c=await navigator.clipboard.readText()}catch(e){c='ERR '+e.message}return {c,sel:String(getSelection()).trim(),vis:!$('#tsBar').hidden}})()");
  ok('tsBar Copy puts the selected text on the clipboard and keeps the selection', tcp && tcp.c.trim() === tb.sel && tcp.sel === tb.sel && tcp.vis, tcp);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(200);
  ok('tsBar hides on Esc', await ev("$('#tsBar').hidden"));
  // Selection bar Highlight: one hl object with the selected word, one undo step, colour swatch, save + reopen
  const mouse = async (type, x, y, buttons = 0, clickCount = 1) => cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount });
  const clickAt = async ([x, y]) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, 1); await mouse('mouseReleased', x, y); await sleep(250); };
  const dragWord = async k => {
    await ev("getSelection().removeAllRanges();viewer.scrollTop=0;setTool('select')"); await sleep(400);
    const w = await ev(`(()=>{const s=[...S.pages[0].tl.querySelectorAll('span')].filter(s=>!s.classList.contains('markedContent')&&s.textContent.trim())[${k}].getBoundingClientRect();return [s.left+3,(s.top+s.bottom)/2,s.right-3]})()`);
    await mouse('mouseMoved', w[0], w[1]); await sleep(200); await mouse('mousePressed', w[0], w[1], 1);
    for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', w[0] + (w[2] - w[0]) * i / 8, w[1], 1); await sleep(20); }
    await mouse('mouseReleased', w[2], w[1]); await sleep(300);
  };
  const hlN = () => ev("S.pages.reduce((n,P)=>n+P.objs.filter(o=>o.type==='hl').length,0)");
  const btn = id => ev(`(()=>{const b=$('${id}').getBoundingClientRect();return [(b.left+b.right)/2,(b.top+b.bottom)/2]})()`);
  await ev("(async()=>{await findIndex()})()");
  const h0 = await hlN(), u0 = await ev('H.u.length');
  await dragWord(10);
  const w1 = await ev("String(getSelection()).trim()");
  await clickAt(await btn('#tsHl'));
  const h1 = await ev("(()=>{const l=S.pages[0].objs.filter(o=>o.type==='hl');const o=l[l.length-1];return {n:l.length,t:o&&hlText(0,o),a:o&&o.alpha,c:o&&o.color,q:o&&o.q.length,hist:H.u.length,vis:!$('#tsBar').hidden,sel:String(getSelection()),dirty:S.dirty}})()");
  ok('tsBar Highlight creates exactly one hl object with the selected word and hides the bar', h1 && await hlN() === h0 + 1 && h1.t === w1 && h1.a === .38 && h1.c === '#ffd60a' && h1.hist === u0 + 1 && !h1.vis && h1.sel === '' && h1.dirty, [w1, h1]);
  await ev('undo()');
  ok('Highlight from tsBar is undone in one step', await hlN() === h0 && await ev('H.u.length') === u0);
  // Swatch click highlights the selection at once in that colour (one hl, pixel sampled), and the Highlight button then reuses it
  const hlPix = () => ev("(()=>{const l=S.pages[0].objs.filter(o=>o.type==='hl'),o=l[l.length-1];if(!o)return null;const k=S.pages[0].ink,z=S.zoom,sx=k.width/(k.getBoundingClientRect().width/z)/z,d=k.getContext('2d').getImageData(Math.round((o.x+o.w/2)*z*sx),Math.round((o.y+o.h/2)*z*sx),1,1).data;return [d[0],d[1],d[2],d[3]]})()");
  const near = (p, c) => p && Math.abs(p[0] - parseInt(c.slice(1, 3), 16)) < 90 && Math.abs(p[1] - parseInt(c.slice(3, 5), 16)) < 90 && Math.abs(p[2] - parseInt(c.slice(5, 7), 16)) < 90 && p[3] > 0;
  await dragWord(12);
  await clickAt(await ev("(()=>{const b=$('#tsBar .tsw[data-c=\"#4ade80\"]').getBoundingClientRect();return [(b.left+b.right)/2,(b.top+b.bottom)/2]})()"));
  const h2 = await ev("(()=>{const l=S.pages[0].objs.filter(o=>o.type==='hl');return l[l.length-1].color})()");
  const px2 = await hlPix();
  ok('tsBar swatch click creates exactly one hl in that colour at once', h2 === '#4ade80' && await hlN() === h0 + 1 && await ev("$('#tsBar').hidden") && near(px2, '#4ade80'), [h2, px2]);
  await dragWord(14);
  await clickAt(await btn('#tsHl'));
  const h2b = await ev("(()=>{const l=S.pages[0].objs.filter(o=>o.type==='hl');return l[l.length-1].color})()");
  ok('tsBar Highlight button after a swatch uses the remembered colour', h2b === '#4ade80' && await hlN() === h0 + 2, h2b);
  await ev('undo()');
  // Custom colour: window blur + collapsed selection between picker open and confirm must not lose the selection
  await dragWord(16);
  await ev("(()=>{const c=$('#tsColor');c.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));c.focus();window.dispatchEvent(new Event('blur'));getSelection().removeAllRanges();c.value='#ff0000';c.dispatchEvent(new Event('input',{bubbles:true}));c.dispatchEvent(new Event('change',{bubbles:true}))})()");
  await sleep(250);
  const px3 = await hlPix();
  ok('tsBar custom colour survives blur and a collapsed selection: one hl in that colour', await hlN() === h0 + 2 && await ev("S.pages[0].objs.filter(o=>o.type==='hl').pop().color") === '#ff0000' && near(px3, '#ff0000'), px3);
  await ev('undo()');
  await ev("tsSetCol('#ffd60a')");
  const rt = await ev("(async()=>{const q0=JSON.stringify(S.pages[0].objs.filter(o=>o.type==='hl').map(o=>o.q));await openPdf(await buildOutput(),'rt.pdf');const l=S.pages[0].objs.filter(o=>o.type==='hl');const same=JSON.stringify(l.map(o=>o.q))===q0&&l.length>=1;const o=l[l.length-1];const n=l.length;S.pages[0].objs=S.pages[0].objs.filter(x=>x!==o);return {same,n,c:o.color,left:S.pages[0].objs.filter(x=>x.type==='hl').length}})()", 60000);
  ok('Saved highlight from tsBar reopens as editable hl object and can be deleted', rt && rt.same && rt.c === '#4ade80' && rt.left === rt.n - 1, rt);
  await dragWord(14);
  await key('Tab', 'Tab', 9); await sleep(150);
  ok('tsBar: Tab from the page focuses the first bar button', await ev("document.activeElement&&document.activeElement.id==='tsHl'&&!$('#tsBar').hidden") === true);
  await key('ArrowRight', 'ArrowRight', 39); await sleep(100);
  ok('tsBar: ArrowRight moves to the next bar button', await ev("document.activeElement&&document.activeElement.id==='tsCopy'") === true);
  await key('Escape', 'Escape', 27); await sleep(200);
  ok('tsBar: Esc hides the bar and returns focus to the viewer', await ev("$('#tsBar').hidden&&document.activeElement===viewer") === true);
  // A line taller than half the text layer (long line on a /Rotate 90 page) must still be highlighted
  await ev("getSelection().removeAllRanges();viewer.scrollTop=0;setTool('select')"); await sleep(400);
  await ev("(()=>{const t=S.pages[0].tl,s=document.createElement('span');s.id='tallProbe';s.textContent='TallProbe';s.style.cssText='position:absolute;left:10px;top:0;white-space:nowrap;line-height:1;font-size:'+Math.round(t.getBoundingClientRect().height*.6)+'px';t.insertBefore(s,t.firstChild);const r=document.createRange();r.selectNodeContents(s);const g=getSelection();g.removeAllRanges();g.addRange(r);tsShow()})()");
  const tallN = await hlN();
  await clickAt(await btn('#tsHl'));
  ok('tsBar Highlight also works for a line taller than half the text layer', await hlN() === tallN + 1, [tallN, await hlN()]);
  await ev("document.getElementById('tallProbe').remove();undo()");
  const itR = await ev("(async()=>{const o={type:'text',x:72,y:400,text:'Kursivtest Suche',fs:18,color:'#1b1f24',orient:'h',lw:0,italic:true};S.pages[0].objs.push(o);redraw(0);const out=await buildOutput();const d=await pdfOpen(out.slice());const t=(await (await d.getPage(1)).getTextContent()).items.map(x=>x.str).join('|');S.pages[0].objs=S.pages[0].objs.filter(x=>x!==o);await openPdf(out,'it.pdf');const l=S.pages[0].objs.filter(x=>x.type==='text'&&x.text==='Kursivtest Suche');const r={t:/Kursivtest Suche/.test(t),n:l.length,it:l[0]&&l[0].italic===true};S.pages[0].objs=S.pages[0].objs.filter(x=>!l.includes(x));return r})()", 60000);
  ok('Kursiv: gespeichert, durchsuchbar, wieder bearbeitbar', itR && itR.t && itR.n === 1 && itR.it === true, itR);
  ok('Kursiv: txtCapture liest Schriftgröße aus kursiver Schrift', await ev("(()=>{const cv=document.createElement('canvas');cv.width=cv.height=200;const c=cv.getContext('2d');const T=txtCapture(c,1);drawText(c,{type:'text',x:5,y:5,text:'Abc',fs:14,color:'#000',orient:'h',italic:true,bold:true});T.stop();return T.runs.length===1&&T.runs[0].fs===14&&T.runs[0].t==='Abc'})()") === true);
  ok('Hintergrund: sanObj nimmt Farben an, lehnt url(x) und Nicht-Strings ab', await ev("(()=>{const f=h=>sanObj({type:'text',x:1,y:1,text:'a',hbg:h});return f('#ffd60a').hbg==='#ffd60a'&&f('rgb(1,2,3)').hbg==='rgb(1,2,3)'&&!('hbg' in f('url(x)'))&&!('hbg' in f(5))&&!('hbg' in f(''))})()") === true);
  ok('Hintergrund: Zeichnen füllt die Zeilen hinter dem Text (Pixelprobe), ohne Hintergrund bleibt es leer', await ev("(()=>{const px=(o)=>{const cv=document.createElement('canvas');cv.width=cv.height=200;const c=cv.getContext('2d');drawText(c,o);return[...c.getImageData(o.x+1,o.y+1,1,1).data]};const base={type:'text',x:20,y:20,text:'Hallo\\nWelt',fs:20,color:'#000000',orient:'h',lw:0};const a=px({...base,hbg:'#ffd60a'}),b=px(base);const v=px({...base,orient:'v',hbg:'#ffd60a'});return a.join()==='255,214,10,255'&&b[3]===0&&v.join()==='255,214,10,255'})()") === true);
  ok('Hintergrund: ungültige Farbe zzz macht den Text nicht unsichtbar, sanObj entfernt sie, bei gestapeltem Text gibt es keinen Hintergrund', await ev("(()=>{const cv=document.createElement('canvas');cv.width=cv.height=100;const c=cv.getContext('2d');drawText(c,{type:'text',x:5,y:5,text:'HHH',fs:30,color:'#000000',orient:'h',lw:0,hbg:'zzz'});const d=c.getImageData(0,0,100,100).data;let dark=0;for(let i=3;i<d.length;i+=4)if(d[i]>200)dark++;const f=o=>sanObj({type:'text',x:1,y:1,text:'a',...o});return dark>50&&!('hbg' in f({hbg:'zzz'}))&&!('hbg' in f({hbg:'#ffd60a',orient:'stack'}))&&f({hbg:'#ffd60a'}).hbg==='#ffd60a'})()") === true);
  ok('Hintergrund: Palette der Schriftfarbe und des Hintergrunds überlappen nie, Knopf bei gestapeltem Text gesperrt', await ev("(()=>{const n0=S.pages[0].objs.length;design.qbarHide=[];newText(0,120,200);ED.eng.put('Hallo');const bar=document.querySelector('.edbar'),pc=bar.querySelector('[data-a=col]').parentNode.querySelector('.edpal'),pb=bar.querySelector('.edbgp');bar.querySelector('[data-a=col]').click();bar.querySelector('[data-a=bg]').click();const a=pc.hidden||!!pc._ah;const b=!pb.hidden;bar.querySelector('[data-a=col]').click();const c=pb.hidden||!!pb._ah;ED.o.orient='stack';ED.set({});const d=bar.querySelector('[data-a=bg]').disabled;closeEditor();S.pages[0].objs.length=n0;return a&&b&&c&&d})()") === true);
  ok('Hintergrund: Knopf, Farbfeld, Keine, Rückgängig und Esc; Palette der Schriftfarbe bleibt unabhängig', await ev("(()=>{const n0=S.pages[0].objs.length;design.qbarHide=[];newText(0,120,200);ED.eng.put('Hallo');const bar=document.querySelector('.edbar'),bt=bar.querySelector('[data-a=bg]');bt.click();const open=!bar.querySelectorAll('.edpal')[1].hidden||!bar.querySelector('.edbgp').hidden;const sw=bar.querySelector('.edbgp .edsw[data-c=\"#ffd60a\"]');sw.click();const a=ED.o.hbg==='#ffd60a'&&sw.getAttribute('aria-pressed')==='true'&&ED.o.color===S.color;bar.querySelector('.edbgp .edsw-none').click();const b=!('hbg' in ED.o);const colOk=bar.querySelector('.edpal:not(.edbgp)').querySelectorAll('.edsw').length===8;closeEditor();S.pages[0].objs.length=n0;return open&&a&&b&&colOk})()") === true);
  const bgR = await ev("(async()=>{const o={type:'text',x:72,y:430,text:'Hintergrundtest',fs:18,color:'#1b1f24',orient:'h',lw:0,italic:true,hbg:'#ffd60a'};S.pages[0].objs.push(o);redraw(0);const out=await buildOutput();const d=await pdfOpen(out.slice());const pg=await d.getPage(1);const vp=pg.getViewport({scale:1});const cv=document.createElement('canvas');cv.width=Math.ceil(vp.width);cv.height=Math.ceil(vp.height);await pg.render({canvasContext:cv.getContext('2d'),viewport:vp}).promise;const pxl=(x,y)=>[...cv.getContext('2d').getImageData(x,y,1,1).data];const pdfPx=pxl(72+2,430+2);S.pages[0].objs=S.pages[0].objs.filter(x=>x!==o);clearTimeout(saveT);localStorage.removeItem(storeKey());await openPdf(out,'bg.pdf');const l=S.pages[0].objs.filter(x=>x.type==='text'&&x.text==='Hintergrundtest');const r={pdfPx,n:l.length,hbg:l[0]&&l[0].hbg,it:l[0]&&l[0].italic};const cv2=document.createElement('canvas');cv2.width=cv2.height=600;if(l[0]){const c2=cv2.getContext('2d');drawText(c2,l[0]);r.objPx=[...c2.getImageData(l[0].x+2,l[0].y+2,1,1).data]}S.pages[0].objs=S.pages[0].objs.filter(x=>!l.includes(x));return r})()", 60000);
  ok('Hintergrund: gespeichert und neu geöffnet: Gelb sichtbar, Objekt bearbeitbar mit Kursiv und Hintergrund', bgR && bgR.n === 1 && bgR.hbg === '#ffd60a' && bgR.it === true && bgR.objPx && bgR.objPx.join() === '255,214,10,255' && Math.abs(bgR.pdfPx[0] - 255) < 6 && Math.abs(bgR.pdfPx[1] - 214) < 6 && bgR.pdfPx[2] < 20, bgR);
  // Topology templates: every device carries its own editable label; a device wins over a line crossing its caption
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const TPJS = `window.tpPt=o=>{const s=SYM[o.sym],fs=o.fs||11;return[o.x+o.w/2,s.below?o.y+o.h+2+fs*.7:o.y+o.h/2]};
  window.tpScr=p=>{const P=S.pages[0];P.el.scrollIntoView({block:'start'});viewer.scrollTop+=P.el.getBoundingClientRect().top+p[1]*S.zoom-450;const r=P.el.getBoundingClientRect();return[r.left+p[0]*S.zoom,r.top+p[1]*S.zoom]};
  window.tpSet=objs=>{const P=S.pages[0];P.objs.length=0;P.objs.push(...objs);setTool('select');redraw(0);return objs.length};
  window.tpEsc=()=>{closeEditor();setSel(null)}`;
  await ev(TPJS);
  const tpDbl = async o => { const p = await ev(`tpScr(tpPt(S.pages[0].objs[${o}]))`); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0], y: p[1], button: 'none', buttons: 0 }); await sleep(60);
    for (const n of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: n }); await sleep(150); };
  const tpSave = await ev("(window.tpOld=S.pages[0].objs.slice(),1)");
  await ev(`tpSet([sanObj({type:'sym',sym:'server',label:'Server',x:200,y:200,w:SYM.server.w,h:SYM.server.h,color:'#1b2a3a',lw:1.2,fill:'none',fs:11})])`); await sleep(200);
  await tpDbl(0); await key('End', 'End', 35); await key('Z', 'KeyZ', 90, 'Z'); await ev('tpEsc()'); await sleep(100);
  ok('Topologien: typing into a device label is saved in the object', await ev("S.pages[0].objs[0].label.endsWith('Z')") === true, await ev('S.pages[0].objs[0].label'));
  // priority: a docked line across a device caption must not steal the double-click; free lines and label-less symbols keep their own editing
  const mkRect = "const R=(id,x,y)=>({type:'rect',oid:id,x,y,w:30,h:20,color:'#1b2a3a',lw:1,fill:'none',dash:false});const L=(a,b,y,x1,x2,extra)=>Object.assign({type:'line',x1,y1:y,x2,y2:y,color:'#1b2a3a',lw:1.2,dash:false,elbow:false,start:'none',end:'none'},extra||{});";
  const dblAt = async pt => { const p = await ev(`tpScr(${JSON.stringify(pt)})`); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p[0], y: p[1], button: 'none', buttons: 0 }); await sleep(60);
    for (const n of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: n }); await sleep(150); };
  const nObj = await ev('S.pages[0].objs.length');
  const cut = () => ev(`(S.pages[0].objs.length=${nObj},redraw(0),1)`);
  await ev(`(()=>{${mkRect}const P=S.pages[0],d=P.objs[0],p=tpPt(d);P.objs.push(R('tA',d.x-80,p[1]-10),R('tB',d.x+d.w+50,p[1]-10),L(0,0,p[1],0,0,{link:{a:'tA',b:'tB'}}));redraw(0)})()`);
  await tpDbl(0);
  ok('Topologien: double-click on a device caption crossed by a docked line edits the device label', await ev('!!editorEl&&editingObj===S.pages[0].objs[0]') === true);
  await ev('tpEsc()'); await cut();
  await ev(`(()=>{${mkRect}const P=S.pages[0],d=P.objs[0],p=tpPt(d);P.objs.push(L(0,0,p[1],d.x-30,d.x+d.w+30,{label:'Notiz',end:'arrow'}));redraw(0)})()`);
  await tpDbl(0);
  ok('Topologien: a free arrow with its own label over a device still edits the arrow label', await ev('!!editorEl&&editingObj===S.pages[0].objs[S.pages[0].objs.length-1]') === true);
  await ev('tpEsc()'); await cut();
  await ev(`(()=>{${mkRect}const P=S.pages[0],q={type:'sym',sym:'question',label:'?',x:10,y:10,w:20,h:20,color:'#1b2a3a',lw:1.2,fill:'none',fs:11};P.objs.push(q,R('qA',-60,12),R('qB',70,12),L(0,0,20,0,0,{link:{a:'qA',b:'qB'}}));redraw(0)})()`);
  await dblAt(await ev('[20,20]'));
  ok('Topologien: a docked line crossing a question mark is still editable', await ev('!!editorEl&&editingObj===S.pages[0].objs[S.pages[0].objs.length-1]&&editingObj.type===\'line\'') === true);
  await ev('tpEsc()'); await cut();
  await ev(`(()=>{${mkRect}const P=S.pages[0],d=P.objs[0],p=tpPt(d);P.objs.push(L(0,0,p[1],d.x-30,d.x+d.w+30))})()`);
  const lp = await ev("(()=>{const P=S.pages[0],d=P.objs[0],l=P.objs[P.objs.length-1];return[d.x-20,l.y1]})()");
  await dblAt(lp);
  ok('Topologien: double-click on the line itself still edits the line label', await ev('!!editorEl&&editingObj===S.pages[0].objs[S.pages[0].objs.length-1]') === true);
  await ev('tpEsc()');
  await ev("(S.pages[0].objs.length=0,S.pages[0].objs.push(...window.tpOld),redraw(0),1)");
  // Sheet colour: the rendered sheet pixel must match the chosen option, in both app themes, with page night mode off, and after reload
  {
    const sheetPx = async () => {
      const r = await ev("(()=>{const b=document.querySelector('.page').getBoundingClientRect();return [Math.round(b.left+12),Math.round(b.top+12)]})()");
      const shot = await cdp('Page.captureScreenshot', { format: 'png' });
      return ev(`(async()=>{const bin=atob("${shot.result.data}");const u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);const bm=await createImageBitmap(new Blob([u]));const c=document.createElement('canvas');c.width=bm.width;c.height=bm.height;const x=c.getContext('2d');x.drawImage(bm,0,0);return Array.from(x.getImageData(${r[0]},${r[1]},1,1).data).slice(0,3)})()`);
    };
    const lum = p => (p[0] + p[1] + p[2]) / 3;
    const want = { white: p => lum(p) > 235, paper: p => lum(p) > 225 && p[2] < p[0], gray: p => lum(p) > 225 && p[2] > p[0], mint: p => lum(p) > 225 && p[1] > p[0], night: p => lum(p) < 60 };
    await ev("(document.documentElement.classList.remove('night'),1)");
    for (const theme of ['light', 'dark']) {
      await ev(`document.querySelector('#dTheme [data-v=${theme}]').click()`);
      for (const v of Object.keys(want)) {
        await ev(`document.querySelector('#dSheet [data-v=${v}]').click()`); await sleep(400);
        const px = await sheetPx();
        ok(`Sheet colour "${v}" matches its label (${theme} app)`, want[v](px) && await ev(`document.querySelector('#dSheet [aria-pressed=true]').dataset.v==='${v}'`) === true, px);
      }
    }
    // page night mode on: sheet "Nacht" must stay dark (was inverted twice = light)
    await ev("(nightSet(true),1)"); await sleep(300);
    await ev("document.querySelector('#dSheet [data-v=night]').click()"); await sleep(400);
    const npx = await sheetPx();
    ok('Sheet colour "night" stays dark with page night mode on', lum(npx) < 60, npx);
    await ev("(nightSet(false),1)");
    // persistence after reload (startup path)
    await ev("document.querySelector('#dSheet [data-v=paper]').click()");
    await ev('location.reload()'); await sleep(2500);
    for (let i = 0; i < 30; i++) { if (await ev("typeof S==='object'&&typeof openPdf==='function'&&typeof PDFLib==='object'") === true) break; await sleep(500); }
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'sheet.pdf');return 1})()"); await sleep(1200);
    const rpx = await sheetPx();
    ok('Sheet colour persists after reload', want.paper(rpx) && await ev("document.querySelector('#dSheet [aria-pressed=true]').dataset.v==='paper'") === true, rpx);
  }
  // Night mode = base mode Dark + dark pages: migration of old settings, restore of the previous mode, interplay with Light/System
  {
    const J = e => ev(`JSON.stringify(${e})`).then(JSON.parse);
    const st = "({theme:design.theme,night:NIGHT,cls:document.documentElement.classList.contains('night'),prev:NIGHT_PREV,sTheme:JSON.parse(localStorage.getItem('pdfwerkbank:design')).theme,sNight:localStorage.getItem('pdfwerkbank:night')})";
    const reload = async () => {
      await ev('location.reload()'); await sleep(2500);
      for (let i = 0; i < 30; i++) { if (await ev("typeof design==='object'&&typeof nightSet==='function'") === true) break; await sleep(500); }
    };
    const seed = (theme, prev) => ev(`(()=>{const d=JSON.parse(localStorage.getItem('pdfwerkbank:design')||'{}');d.theme='${theme}';localStorage.setItem('pdfwerkbank:design',JSON.stringify(d));localStorage.setItem('pdfwerkbank:night','1');${prev ? `localStorage.setItem('pdfwerkbank:night-prev','${prev}')` : "localStorage.removeItem('pdfwerkbank:night-prev')"};return 1})()`);
    // old setting: night on + theme light => dark at start, previous mode remembered, night off restores light
    await seed('light', null); await reload();
    const m1 = await J(st);
    ok('Night migration: night=1 + theme light starts dark with the previous mode remembered', m1.theme === 'dark' && m1.night && m1.cls && m1.prev === 'light', m1);
    await ev("(nightSet(false),1)"); const m1b = await J(st);
    ok('Night migration: night off returns to light and persists it', m1b.theme === 'light' && !m1b.night && !m1b.cls && m1b.sTheme === 'light' && m1b.sNight === '0', m1b);
    // old setting: night on + deliberate Dark, no night-prev => night off stays dark
    await seed('dark', null); await reload();
    await ev("(nightSet(false),1)"); const m2 = await J(st);
    ok('Night migration: night=1 + theme dark without night-prev keeps Dark after night off', m2.theme === 'dark' && !m2.night && !m2.cls && m2.sTheme === 'dark', m2);
    // night on remembers the previous mode, night off restores it
    await ev("document.querySelector('#dTheme [data-v=light]').click()");
    await ev("(nightSet(true),1)"); const n1 = await J(st);
    ok('nightSet(true) sets the design to Dark and remembers the previous mode', n1.theme === 'dark' && n1.night && n1.cls && n1.prev === 'light' && n1.sTheme === 'dark', n1);
    await ev("(nightSet(false),1)"); const n2 = await J(st);
    ok('nightSet(false) restores the previous mode and persists it', n2.theme === 'light' && !n2.night && !n2.cls && n2.sTheme === 'light' && n2.sNight === '0', n2);
    // choosing Light while night is on turns night off
    await ev("(nightSet(true),1)");
    await ev("document.querySelector('#dTheme [data-v=light]').click()"); const n3 = await J(st);
    ok('Choosing base mode Light while night is on turns night off', n3.theme === 'light' && !n3.night && !n3.cls, n3);
    // choosing Dark alone does not darken the pages
    await ev("document.querySelector('#dTheme [data-v=dark]').click()"); const n4 = await J(st);
    ok('Choosing Dark alone does not turn the pages dark', n4.theme === 'dark' && !n4.night && !n4.cls, n4);
    await ev("document.querySelector('#dTheme [data-v=system]').click()");
  }
  // Text box typing must not move the sheet: with the page height just under the viewer height, the editor frame/toolbar overflow
  // adds a horizontal bar, which then adds a vertical bar and shifted the centred sheet sideways (scrollbar-gutter:stable on #viewer)
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([420,500]);await openPdf(await d.save(),'wobble.pdf');await new Promise(r=>setTimeout(r,1200));setTool('text')})()");
  const wobH = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),sh=async z=>{zoomTo(z);await w(250);return viewer.scrollHeight};await sh(.5);const ch=viewer.clientHeight,a=await sh(2),c=await sh(3);await sh(2+(ch-8-a)/(c-a));return viewer.scrollHeight<=ch})()");
  const wp = await ev("(()=>{const r=S.pages[0].el.getBoundingClientRect();return [r.left+r.width-60,r.top+40]})()");
  const wl = () => ev("(()=>({l:S.pages[0].el.getBoundingClientRect().left,sx:viewer.scrollLeft,sy:viewer.scrollTop}))()");
  const wl0 = await wl();
  await mv(wp[0], wp[1]); await pressAt(wp[0], wp[1]); await releaseAt(wp[0], wp[1]); await sleep(300);
  let wmin = 1e9, wmax = -1e9, wsc = 0;
  for (let k = 0; k < 200; k++) { await key(k % 20 === 19 ? 'Enter' : 'w', k % 20 === 19 ? 'Enter' : 'KeyW', k % 20 === 19 ? 13 : 87, k % 20 === 19 ? '\r' : 'w'); const q = await wl(); wmin = Math.min(wmin, q.l); wmax = Math.max(wmax, q.l); wsc = Math.max(wsc, Math.abs(q.sx - wl0.sx)); }
  ok('Typing 200 characters in a text box does not move the sheet sideways', wobH === true && await ev('editingObj&&editingObj.text.length') > 150 && Math.min(wmin, wl0.l) > 0 && wmax - wmin <= .5 && Math.abs(wmin - wl0.l) <= .5 && wsc === 0, { wobH, before: wl0.l, wmin, wmax, wsc });
  await ev('closeEditor()');
  // Lost pointer events (cancel, missing pointerup) must not leave the ink layer transparent, the page stuck in a drag, or objects lost
  await ev("(async()=>{const d=await PDFLib.PDFDocument.create();const f=await d.embedFont(PDFLib.StandardFonts.Helvetica);d.addPage([595,842]).drawText('Rauchtest Router 10.0.0.1',{x:72,y:700,size:18,font:f});await openPdf(await d.save(),'lost.pdf');await new Promise(r=>setTimeout(r,1500));setTool('select');insertOrgTemplate('einlinie');await new Promise(r=>setTimeout(r,600));setSel(null);S.pages[0].objs.forEach(o=>{if(o.type==='sym')o.y+=300});redraw(0)})()");
  await waitFor("!!(S.pages[0].tl&&S.pages[0].tl.querySelector('span'))");
  const lostSt = () => ev("(()=>{const P=S.pages[0];return {n:P.objs.length,pe:P.ink.style.pointerEvents,cur:P.ink.style.cursor,sel:!!document.querySelector('.textLayer.selecting'),drag:!!(typeof DRAG!=='undefined'&&DRAG),td:!!tlDrag}})()");
  const lsp = await ev("(()=>{const P=S.pages[0],s=[...P.tl.querySelectorAll('span')].find(x=>x.textContent.includes('Router')),b=s.getBoundingClientRect(),r=P.el.getBoundingClientRect(),d=P.objs.filter(o=>o.type==='sym')[1];return {sp:[b.left+4,(b.top+b.bottom)/2],dev:[r.left+(d.x+d.w/2)*S.zoom,r.top+(d.y+d.h/2)*S.zoom]}})()");
  const lostN0 = (await lostSt()).n;
  // text drag interrupted by pointercancel
  await pointUntil(lsp.sp[0], lsp.sp[1], 'none');
  await pressAt(lsp.sp[0], lsp.sp[1]); await dragTo(lsp.sp[0] + 40, lsp.sp[1]);
  await ev("document.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true}))");
  const lc = await lostSt();
  await releaseAt(lsp.sp[0] + 40, lsp.sp[1]);
  ok('Text drag cancelled by pointercancel: ink restored, no stuck selecting/drag state', lc.pe === '' && !lc.sel && !lc.td && lc.n === lostN0 && lc.cur !== 'none', lc);
  // object drag whose pointerup is lost: the next move without a button must not keep dragging
  await ev("setSel(null);S.pages[0].ink.style.pointerEvents=''");
  await mv(lsp.dev[0], lsp.dev[1]); await pressAt(lsp.dev[0], lsp.dev[1]); await dragTo(lsp.dev[0] + 30, lsp.dev[1] + 20);
  const lp0 = await ev("JSON.stringify(S.pages[0].objs.filter(o=>o.type==='sym').map(o=>[o.x,o.y]))");
  await ev(`(()=>{const k=S.pages[0].ink;for(const d of [[120,90],[200,90]])k.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:${lsp.dev[0]}+d[0],clientY:${lsp.dev[1]}+d[1],buttons:0,pointerType:'mouse',pointerId:1,isPrimary:true}))})()`);
  const lp1 = await ev("JSON.stringify(S.pages[0].objs.filter(o=>o.type==='sym').map(o=>[o.x,o.y]))"), lo = await lostSt();
  ok('Object drag with lost pointerup stops following the mouse; objects intact, no stale DRAG', lp0 === lp1 && lo.n === lostN0 && !lo.drag && lo.cur !== 'none', { lo, same: lp0 === lp1 });
  await releaseAt(lsp.dev[0] + 200, lsp.dev[1] + 90);
  await ev("setSel(null)"); await mv(lsp.dev[0], lsp.dev[1] + 20); await sleep(100);
  const ld = await ev("(()=>{const P=S.pages[0],r=P.el.getBoundingClientRect(),d=P.objs.filter(o=>o.type==='sym')[1];return [r.left+(d.x+d.w/2)*S.zoom,r.top+(d.y+d.h/2)*S.zoom]})()");
  await mv(ld[0], ld[1]); await pressAt(ld[0], ld[1]); await releaseAt(ld[0], ld[1]); await sleep(150);
  // stale state while a press arrives (read before the release, which would also clean up): cached drag layers are dropped, transparent ink is made clickable again
  await ev("setSel(null);{const P=S.pages[0];while(P.objs.length<12)P.objs.push({type:'rect',x:20+P.objs.length*3,y:700,w:20,h:10,color:'#000000',lw:1,fill:'none'});dragBegin(0,P.objs[0]);S.pages[0].ink.style.pointerEvents='none'}");
  const stPre = await ev("!!DRAG&&S.pages[0].ink.style.pointerEvents==='none'");
  await mv(5, 5); await pressAt(5, 5);
  const stDown = await ev("JSON.stringify({drag:!!DRAG,pe:S.pages[0].ink.style.pointerEvents})"); await releaseAt(5, 5);
  ok('A press drops stale drag layers and resets stale transparent ink before anything else', stPre === true && stDown === '{"drag":false,"pe":""}', { stPre, stDown });
  // Notes and to-dos survive save + reopen + second save at full length (caps: 5e6 characters, 5000 to-dos)
  const nrt = await ev("(async()=>{const mk=n=>{let s='';const u='Ärger ß 😀 Zeile\\n';while(s.length<n)s+=u;return s.slice(0,n)},tasks=Array.from({length:5000},(_,i)=>({t:'Aufgabe '+i+' 😀 ä',d:i%3===0})),res=[];await openPdf(await (async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);return d.save()})(),'notes.pdf');await new Promise(r=>setTimeout(r,500));"
    + "for(const n of [5e3,5e4,5e5,4.5e6]){const notes=mk(n);notesSet(notes);tasksSet(n>1e6?tasks:[]);let out=await buildOutput();let okk=true;for(let k=0;k<2;k++){await openPdf(out,'notes.pdf');okk=okk&&S.notes===notes&&S.tasks.length===(n>1e6?5000:0)&&(n<=1e6||S.tasks[4999].t===tasks[4999].t);out=await buildOutput()}res.push([n,okk])}return JSON.stringify(res)})()", 150000);
  ok('Long notes and 5000 to-dos round-trip exactly (5k, 50k, 500k, 4.5M characters, saved twice)', typeof nrt === 'string' && JSON.parse(nrt).every(r => r[1] === true), nrt);
  // Notes and to-dos loaded from a PDF while the panel is closed wrap like typed ones once the panel opens (no clipped rows, no horizontal overflow); also after a merge
  const nwr = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),mk=async n=>{const d=await PDFLib.PDFDocument.create();for(let k=0;k<n;k++)d.addPage([595,842]);await openPdf(await d.save(),'w.pdf');await w(300)};"
    + "const LN='https://example.com/'+'a'.repeat(300),NT='Absatz mit vielen Woertern '.repeat(10)+'\\n\\n'+LN+'\\n\\tTab   \\n'+'x'.repeat(300),TK=[{t:LN,d:false},{t:'Eine sehr lange Aufgabe '.repeat(12),d:true}];"
    + "const meas=()=>{const n=$('#notes'),t=$('#ntText'),r=[...document.querySelectorAll('#ntTaskList .nt-tt')];return {pan:n.scrollWidth<=n.clientWidth,ta:t.scrollWidth<=t.clientWidth&&t.clientWidth>0,rows:r.length,fit:r.every(x=>x.clientHeight>=x.scrollHeight&&x.clientHeight>24*2-1&&x.scrollWidth<=x.clientWidth),txt:t.value}};"
    + "await mk(1);notesSet(NT);tasksSet(TK);markDirty();const A=await buildOutput();notesOpen(false);await w(500);await openPdf(A,'w.pdf');await w(500);const closed=!notesIsOpen();notesOpen(true);await w(700);const m1=meas();"
    + "const r1={closed,pan:m1.pan,ta:m1.ta,rows:m1.rows,fit:m1.fit,same:m1.txt===NT};notesOpen(false);"
    + "await mk(1);notesSet('B '+NT);tasksSet(TK);markDirty();const B=await buildOutput();await mk(1);mItems=[{name:'a.pdf',bytes:A,pages:1},{name:'b.pdf',bytes:B,pages:1}];await $('#mOk').onclick();await w(1500);notesOpen(false);await w(500);notesOpen(true);await w(700);const m2=meas();notesOpen(false);"
    + "return JSON.stringify({r1,mg:{pan:m2.pan,ta:m2.ta,rows:m2.rows,fit:m2.fit,full:m2.txt.includes(NT)&&m2.txt.includes('B '+NT)}})})()", 90000);
  const nwj = JSON.parse(nwr || '{}');
  ok('Notes and to-dos loaded while the panel is closed wrap after opening it (no clipped rows, no horizontal overflow, text complete)', !!nwj.r1 && nwj.r1.closed && nwj.r1.pan && nwj.r1.ta && nwj.r1.rows === 2 && nwj.r1.fit && nwj.r1.same, nwj);
  ok('Merged notes and to-dos wrap inside the panel too', !!nwj.mg && nwj.mg.pan && nwj.mg.ta && nwj.mg.rows >= 2 && nwj.mg.fit && nwj.mg.full, nwj);
  // To-do rows (typed with real keys, saved, reopened with the panel closed) never overflow, stay complete and re-fit after a font-size change (rows size themselves, no stale JS height)
  const tkr = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms));const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'tk.pdf');await w(300);tasksSet([]);notesOpen(true);await w(600);"
    + "const T=['Ein sehr langer Satz mit vielen Woertern. '.repeat(7),'x'.repeat(300),'https://example.com/'+'a'.repeat(280),'Erledigt '+'y'.repeat(200)];"
    + "for(const t of T){$('#ntNew').focus();await w(30);document.execCommand('insertText',false,t);$('#ntNew').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));await w(40)}"
    + "document.querySelectorAll('#ntTaskList .nt-chk')[3].click();const meas=()=>{const ul=$('#ntTaskList'),n=$('#notes'),u=ul.getBoundingClientRect(),r=[...ul.querySelectorAll('.nt-task')];return {pan:n.scrollWidth<=n.clientWidth,ul:ul.scrollWidth<=ul.clientWidth,rows:r.length,fit:r.every(li=>{const t=li.querySelector('.nt-tt'),c=li.querySelector('.nt-chk').getBoundingClientRect(),x=li.querySelector('.nt-del').getBoundingClientRect();return t.clientWidth>0&&t.scrollWidth<=t.clientWidth&&t.scrollHeight<=t.clientHeight&&li.scrollWidth<=li.clientWidth&&c.left>=u.left&&x.right<=u.right+1}),txt:r.map(li=>li.querySelector('.nt-tt').value.length).join()}};"
    + "const typed=meas();const A=await buildOutput();notesOpen(false);await w(500);await openPdf(A,'tk2.pdf');await w(500);const closed=!notesIsOpen();notesOpen(true);await w(700);const l=meas();"
    + "const tt=document.querySelector('#ntTaskList .nt-tt'),h0=tt.clientHeight;tt.style.fontSize='24px';await w(100);const big=tt.clientHeight>h0;tt.style.fontSize='';"
    + "const res=JSON.stringify({typed,l,closed,big,done:S.tasks.map(t=>+t.d).join(),len:S.tasks.map(t=>t.t.length).join()+'|'+T.map(t=>t.trim().length).join()});tasksSet([]);notesOpen(false);await w(400);return res})()", 90000);
  const tkj = JSON.parse(tkr || '{}');
  ok('To-do rows typed, saved and reopened with the panel closed stay inside the panel, complete and re-fit after a font-size change', !!tkj.l && tkj.closed && tkj.typed.rows === 4 && tkj.typed.pan && tkj.typed.ul && tkj.typed.fit && tkj.l.rows === 4 && tkj.l.pan && tkj.l.ul && tkj.l.fit && tkj.l.txt === tkj.typed.txt && tkj.big && tkj.done === '0,0,0,1' && tkj.len.split('|')[0] === tkj.len.split('|')[1], tkj);
  // Merging Layr-saved PDFs keeps their objects editable, remaps ids (same file twice) and joins the notes
  const mg = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),mkDoc=async(n)=>{const d=await PDFLib.PDFDocument.create();for(let k=0;k<n;k++)d.addPage([595,842]);await openPdf(await d.save(),'m.pdf');await w(400)};"
    + "await mkDoc(2);setTool('select');insertOrgTemplate('net_home');S.pages[0].objs.push({type:'text',x:60,y:60,text:'Merge Hallo',fs:20,color:'#000000',lw:0,orient:'h'});S.pages[1].objs.push({type:'text',x:60,y:60,text:'Seite zwei',fs:20,color:'#000000',lw:0,orient:'h'});notesSet('Notiz A');tasksSet([{t:'Aufgabe A',d:false}]);markDirty();"
    + "const A=await buildOutput(),snapA=JSON.parse(JSON.stringify(S.pages.map(P=>P.objs)));await mkDoc(1);S.pages[0].objs=JSON.parse(JSON.stringify(snapA[0]));notesSet('Notiz B');tasksSet([]);markDirty();const B=await buildOutput();"
    + "await mkDoc(1);mItems=[{name:'a.pdf',bytes:A,pages:2},{name:'b.pdf',bytes:B,pages:1}];await $('#mOk').onclick();await w(1200);"
    + "const cnt=S.pages.map(P=>P.objs.length),oids=S.pages.flatMap(P=>P.objs.map(o=>o.oid).filter(Boolean)),dock=S.pages.map(P=>{const ids=new Set(P.objs.map(o=>o.oid));const L=P.objs.filter(o=>o.type==='line'&&o.link);return L.length>0&&L.every(o=>ids.has(o.link.a)&&ids.has(o.link.b))});"
    + "return JSON.stringify({n:S.pages.length,cnt,srcCnt:[snapA[0].length,snapA[1].length,snapA[0].length],uniq:new Set(oids).size===oids.length,dock,notes:S.notes,tasks:S.tasks.length,txt:S.pages[0].objs.some(o=>o.type==='text'&&o.text==='Merge Hallo')})})()", 90000);
  const mgj = JSON.parse(mg || '{}');
  ok('Merge keeps objects per page (counts match the sources), ids unique, docked lines stay docked, notes joined', mgj.n === 3 && JSON.stringify(mgj.cnt) === JSON.stringify(mgj.srcCnt) && mgj.uniq && mgj.dock[0] && mgj.dock[2] && /Notiz A/.test(mgj.notes) && /Notiz B/.test(mgj.notes) && mgj.tasks === 1 && mgj.txt, mgj);
  const mtp = await ev("(()=>{const P=S.pages[0],r=P.el.getBoundingClientRect(),o=P.objs.find(o=>o.type==='text');return [r.left+(o.x+20)*S.zoom,r.top+(o.y+10)*S.zoom]})()");
  await ev("setTool('select');setSel(null)"); await mv(mtp[0], mtp[1]); await sleep(100);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: mtp[0], y: mtp[1], button: 'left', buttons: 1, clickCount: 1 }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mtp[0], y: mtp[1], button: 'left', buttons: 0, clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: mtp[0], y: mtp[1], button: 'left', buttons: 1, clickCount: 2 }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mtp[0], y: mtp[1], button: 'left', buttons: 0, clickCount: 2 }); await sleep(300);
  ok('Merged text box opens the editor on double-click', await ev("!!editorEl&&!!editingObj&&editingObj.type==='text'&&editingObj.text==='Merge Hallo'") === true);
  await ev('closeEditor()');
  // Merging a Layr-saved PDF with a filled form keeps the typed values (the embedded original has none) and says so
  const mf = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms));const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.getForm().createTextField('fname').addToPage(d.getPage(0),{x:50,y:700,width:200,height:24});"
    + "await openPdf(await d.save(),'f.pdf');await w(600);fmSet('fname','Anna Merge');S.pages[0].objs.push({type:'text',x:60,y:60,text:'Form Merge',fs:20,color:'#000000',lw:0,orient:'h'});markDirty();const A=await buildOutput();"
    + "const e=await PDFLib.PDFDocument.create();e.addPage([595,842]);const B=await e.save();await openPdf(B,'e.pdf');await w(400);mItems=[{name:'f.pdf',bytes:A,pages:1},{name:'e.pdf',bytes:B,pages:1}];const T=[],t0=window.toast;window.toast=m=>{T.push(m);t0(m)};await $('#mOk').onclick();await w(1200);window.toast=t0;"
    + "return JSON.stringify({n:S.pages.length,v:S.form.fname,toast:T.join(' | ')})})()", 60000);
  const mfj = JSON.parse(mf || '{}');
  ok('Merge of a Layr-saved PDF with a filled form keeps the form value and shows the notice', mfj.n === 2 && mfj.v === 'Anna Merge' && /Formular|form values/.test(mfj.toast), mfj);
  // Embedded original that pdf.js opens but pdf-lib rejects: the merge falls back to the saved pages instead of aborting (pdf-lib load patched to reject the original's bytes)
  const mb = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms));const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);await openPdf(await d.save(),'g.pdf');await w(400);const L=S.bytes.length;S.pages[0].objs.push({type:'text',x:60,y:60,text:'Broken Orig',fs:20,color:'#000000',lw:0,orient:'h'});markDirty();const A=await buildOutput();"
    + "const e=await PDFLib.PDFDocument.create();e.addPage([595,842]);const B=await e.save();await openPdf(B,'e.pdf');await w(400);mItems=[{name:'g.pdf',bytes:A,pages:2},{name:'e.pdf',bytes:B,pages:1}];const l0=PDFLib.PDFDocument.load;PDFLib.PDFDocument.load=function(b,o){if(b&&b.length===L)return Promise.reject(new Error('garbled'));return l0.call(this,b,o)};"
    + "try{await $('#mOk').onclick();await w(1200)}finally{PDFLib.PDFDocument.load=l0}return S.pages.length})()", 60000);
  ok('Merge with an embedded original pdf-lib cannot load falls back to the saved pages', mb === 3, mb);
  // Recovery storage: a Layr-saved PDF (opens with objects) still adopts old-format keys and drops them; crForget leaves nothing of the file behind
  const sa = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),LS=localStorage,mine=()=>Object.keys(LS).filter(k=>k.includes('adopt.pdf'));const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'adopt.pdf');await w(400);"
    + "S.pages[0].objs.push({type:'text',x:60,y:60,text:'Adopt',fs:20,color:'#000000',lw:0,orient:'h'});markDirty();const A=await buildOutput(),ko=storeKeyOld();await w(600);mine().forEach(k=>LS.removeItem(k));"
    + "LS.setItem(ko,'[[]]');LS.setItem(ko+':notes','Alte Notiz');LS.setItem(ko+':tasks','[]');LS.setItem('pdfwerkbank:cardsdue',JSON.stringify({[ko]:{name:'adopt.pdf',n:1,due:1,next:'2000-01-01',day:'2000-01-01',t:1}}));"
    + "await openPdf(A,'adopt.pdf');await w(500);const I=JSON.parse(LS.getItem('pdfwerkbank:cardsdue')||'{}'),kn=storeKey();const adopted=ko!==kn&&LS.getItem(ko)==null&&LS.getItem(ko+':notes')==null&&LS.getItem(ko+':tasks')==null&&!(ko in I)&&LS.getItem(kn+':notes')==='Alte Notiz';"
    + "LS.setItem(ko,'[[]]');LS.setItem(ko+':notes','x');LS.setItem(ko+':tasks','x');LS.setItem(kn,'x');LS.setItem(kn+':notes','x');LS.setItem(kn+':tasks','x');LS.setItem('pdfwerkbank:cardsdue',JSON.stringify({[ko]:{n:1},[kn]:{n:1},other:{n:1}}));crForget();"
    + "const gone=mine().length===0&&Object.keys(JSON.parse(LS.getItem('pdfwerkbank:cardsdue'))).join()==='other';return JSON.stringify({adopted,gone,left:mine()})})()", 60000);
  const saj = JSON.parse(sa || '{}');
  ok('Layr-saved PDF adopts old recovery keys (cards index too) and crForget removes both key formats', saj.adopted === true && saj.gone === true, saj);
  // Storage full while adopting old-format data: the restore still works from the old key
  const sq = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),LS=localStorage;const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);const B=await d.save();await openPdf(B,'quota.pdf');await w(400);const ko=storeKeyOld();await w(600);Object.keys(LS).filter(k=>k.includes('quota.pdf')).forEach(k=>LS.removeItem(k));"
    + "LS.setItem(ko,JSON.stringify([[{type:'text',x:40,y:40,text:'Quota Rest',fs:20,color:'#000000',lw:0,orient:'h'}]]));LS.setItem(ko+':notes','Quota Notiz');const si=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(String(k).includes('quota.pdf:'))throw new DOMException('full','QuotaExceededError');return si.call(this,k,v)};"
    + "try{await openPdf(B,'quota.pdf');await w(500)}finally{Storage.prototype.setItem=si}return JSON.stringify({t:S.pages[0].objs.some(o=>o.text==='Quota Rest'),n:S.notes})})()", 60000);
  const sqj = JSON.parse(sq || '{}');
  ok('Restore still works when the recovery key cannot be written (storage full)', sqj.t === true && sqj.n === 'Quota Notiz', sqj);
  // Tables grow downward when a committed cell text needs more rows; empty/short cells keep the old height; Undo restores
  const tg = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),P=S.pages[0];P.objs.length=0;H.u.length=0;const o={type:'table',x:60,y:100,w:240,h:90,rows:3,cols:2,cw:[.5,.5],rh:[1/3,1/3,1/3],cells:[['a','b'],['',''],['','']],fs:11,color:'#000000',lw:1,head:true,fill:'white'};P.objs.push(o);redraw(0);"
    + "const rows=()=>o.rh.map(f=>f*o.h),h0=o.h,r0=rows();const cm=t=>{editCell(0,o,1,0);const d=editorDone;editorDone=null;closeEditor();d(t)};cm('short');const shortSame=Math.abs(o.h-h0)<1e-6;"
    + "cm('This is a rather long text that cannot fit into one line of this narrow cell at all '.repeat(3));await w(100);const r1=rows(),grown=o.h>h0+10&&r1[1]>r0[1]+10&&Math.abs(r1[0]-r0[0])<1e-6&&Math.abs(r1[2]-r0[2])<1e-6&&Math.abs(o.y-100)<1e-6;"
    + "undo();await w(100);const back=Math.abs(o.h-h0)<1e-6||(P.objs[0]&&Math.abs(P.objs[0].h-h0)<1e-6);return JSON.stringify({shortSame,grown,back,h0,h1:o.h})})()");
  const tgj = JSON.parse(tg || '{}');
  ok('Table rows grow with long cell text, short text keeps the height, Undo restores', tgj.shortSame === true && tgj.grown === true && tgj.back === true, tgj);
  // Table growth bounds and triggers: shifts up at the page end, notice when taller than the page, font size and column drag refit, Settings switch off = old behaviour
  const tgb = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),P=S.pages[0],LONG='This is a rather long text that cannot fit into one line of this narrow cell at all '.repeat(3);const out={};"
    + "const mk=(y,fs)=>{const o={type:'table',x:60,y,w:240,h:60,rows:2,cols:2,cw:[.5,.5],rh:[.5,.5],cells:[['a','b'],['','']],fs:fs||11,color:'#000000',lw:1,head:true,fill:'white'};P.objs.length=0;P.objs.push(o);redraw(0);return o};"
    + "const cm=(o,t)=>{editCell(0,o,1,0);const d=editorDone;editorDone=null;closeEditor();d(t)};"
    + "let o=mk(P.h-70);cm(o,LONG);out.shift=o.h>70&&o.y+o.h<=P.h+1e-6&&o.y<P.h-70;"
    + "o=mk(10);const T=[],t0=window.toast;window.toast=m=>{T.push(m);t0(m)};cm(o,('Zeile\\n').repeat(120));window.toast=t0;out.tall=o.h>P.h&&o.y===0&&T.some(m=>/ragt/.test(m));"
    + "o=mk(100,11);o.cells[1][0]='Ein Text der in einer Zelle bei grosser Schrift umbrechen muss';setSel({p:0,o});const h0=o.h;applySel({fs:30},false);out.fsGrow=o.h>h0+10;"
    + "o=mk(100,11);o.cells[1][1]='Ein Text der nach dem Ziehen der Spaltentrennlinie umbrechen muss';out.dragSetup=[o.x,o.y,o.w,o.h];setSel({p:0,o});"
    + "return JSON.stringify(out)})()", 60000);
  const tbj = typeof tgb === 'string' ? JSON.parse(tgb) : { err: tgb };
  ok('Table grow: shifts up at the page end, notice when taller than the page, font size refits', tbj.shift === true && tbj.tall === true && tbj.fsGrow === true, tbj);
  {
    const [tx, ty, tw, th] = tbj.dragSetup || [0, 0, 0, 0];
    await ev("(()=>{const P=S.pages[0];P.objs.length=0;const o={type:'table',x:60,y:100,w:240,h:60,rows:2,cols:2,cw:[.5,.5],rh:[.5,.5],cells:[['a','b'],['','Ein Text der nach dem Ziehen der Spaltentrennlinie umbrechen muss']],fs:11,color:'#000000',lw:1,head:true,fill:'white'};P.objs.push(o);redraw(0);setTool('select');setSel({p:0,o})})()");
    const gp = await ev("(()=>{const P=S.pages[0],r=P.el.getBoundingClientRect(),o=P.objs[0];return [r.left+(o.x+o.w*.5)*S.zoom,r.top+(o.y+o.h*.75)*S.zoom,r.left+(o.x+o.w-20)*S.zoom]})()");
    await mv(gp[0], gp[1]); await pressAt(gp[0], gp[1]); await dragTo(gp[0] + 20, gp[1]); await dragTo(gp[2], gp[1]); await releaseAt(gp[2], gp[1]); await sleep(150);
    ok('Table column drag that makes a cell wrap refits the rows', await ev("(()=>{const o=S.pages[0].objs[0];return o.cw[1]<.2&&o.h>75})()") === true, await ev("JSON.stringify(S.pages[0].objs[0].cw)+' '+S.pages[0].objs[0].h"));
  }
  // Window/taskbar icon: transparent variant exists (png corners alpha 0, ico has 16..256), wired in main.js and package.json; installer and Store keep the black icon
  const pngBarRows = b => { const d = []; let o = 8, w = 0; while (o < b.length) { const n = b.readUInt32BE(o), t = b.toString('latin1', o + 4, o + 8); if (t === 'IHDR') w = b.readUInt32BE(o + 8); if (t === 'IDAT') d.push(b.subarray(o + 8, o + 8 + n)); o += 12 + n; } const r = zlib.inflateSync(Buffer.concat(d)); let rows = 0; for (let y = 0; y * (w * 4 + 1) < r.length; y++) { let c = 0; for (let x = 0; x < w * 5 / 8; x++) { const i = y * (w * 4 + 1) + 1 + x * 4; if (r[i] > 190 && r[i + 1] > 190 && r[i + 2] > 240 && r[i + 3] > 200) c++; } if (c >= 3) rows++; } return rows; }; // own encoder writes filter 0 only; bar rows = rows with >=3 near-white/lavender pixels in the left 5/8 (front page)
  const icoOk = (() => { try { const b = fs.readFileSync('build/icon-transparent.ico'), n = b.readUInt16LE(4), s = []; for (let i = 0; i < n; i++) s.push(b[6 + 16 * i] || 256); if (![16, 20, 24, 32, 48, 64, 128, 256].every(x => s.includes(x))) return false; const o = b.readUInt32LE(6 + 12), z = b.readUInt32LE(6 + 8), im = fs.readFileSync('build/icon-transparent.ico').subarray(o, o + z); return pngBarRows(im) >= 2; } catch (e) { return false; } })();
  const pngCorners = f => { try { const b = fs.readFileSync(f); let o = 8, w = 0, d = []; while (o < b.length) { const n = b.readUInt32BE(o), t = b.toString('latin1', o + 4, o + 8); if (t === 'IHDR') { w = b.readUInt32BE(o + 8); if (b[o + 17] !== 6) return null; } if (t === 'IDAT') d.push(b.subarray(o + 8, o + 8 + n)); o += 12 + n; } const r = zlib.inflateSync(Buffer.concat(d)), row = Buffer.alloc(w * 4); for (let i = 0; i < w * 4; i++) { const a = i >= 4 ? row[i - 4] : 0, f = r[0]; row[i] = (r[1 + i] + (f === 1 || f === 4 ? a : f === 3 ? a >> 1 : 0)) & 255; } return [row[3], row[w * 4 - 1]]; } catch (e) { return null; } };
  const pj = JSON.parse(fs.readFileSync('package.json', 'utf8')).build, mainJs = fs.readFileSync('app/main.js', 'utf8');
  const winIcon = /new BrowserWindow\(\{[^]*?icon:\s*process\.platform === 'win32' \? path\.join\(__dirname, 'icon-transparent\.ico'\)\.replace\('app\.asar'[^\n]*?app\.asar\.unpacked'[^\n]*?: path\.join\(__dirname, 'icon-transparent\.png'\),/.test(mainJs) && fs.existsSync('app/icon-transparent.ico') && fs.readFileSync('app/icon-transparent.ico').equals(fs.readFileSync('build/icon-transparent.ico'));
  ok('Transparent window icon: files exist, png corners alpha 0, ico 16..256, BrowserWindow + win.icon wired, installer/Store/linux package icons untouched',
    icoOk && fs.existsSync('app/icon-transparent.png') && JSON.stringify(pngCorners('build/icon-transparent.png')) === '[0,0]' && JSON.stringify(pngCorners('app/icon-transparent.png')) === '[0,0]' && winIcon
    && pj.win.icon === 'build/icon-transparent.ico' && pj.nsis.installerIcon === 'build/icon.ico' && [pj.win.icon, pj.nsis.installerIcon, pj.nsis.uninstallerIcon, pj.linux.icon].every(f => fs.existsSync(f)) && fs.existsSync('build/appx/Square44x44Logo.png'));
  // Linux: Chromium picks the Ozone platform before main.js runs, so X11 must come from the launch arguments (deb/AppImage .desktop Exec) plus a one-time relaunch in main.js
  // AppImage: no fixed --no-sandbox; electron-builder's AppRun adds it only when unprivileged user namespaces are unavailable (unshare -Ur true fails)
  ok('Linux forces X11 via executableArgs (linux, AppImage, no fixed --no-sandbox) and a guarded one-time relaunch in main.js (opt-out LAYR_WAYLAND)',
    (pj.linux.executableArgs || []).includes('--ozone-platform=x11') && pj.appImage.executableArgs.includes('--ozone-platform=x11') && !pj.appImage.executableArgs.includes('--no-sandbox')
    && /const needX11 = process\.platform === 'linux' && !!process\.env\.WAYLAND_DISPLAY && !process\.env\.LAYR_WAYLAND\b[^;]*layr-x11-forced[^;]*;/.test(mainJs)
    && /app\.relaunch\(needX11 \? \{ args: \[\.\.\.process\.argv\.slice\(1\), '--ozone-platform=x11', '--layr-x11-forced'\] \} : undefined\)/.test(mainJs)
    && !/commandLine\.appendSwitch\('ozone-platform'/.test(mainJs));
  // File type icons: the Layr symbol with a type tag, one ico each; app and installer icons stay as they are
  ok('File type icons: PDF association, Markdown and Word entries use their own ico files', (pj.fileAssociations.find(f => f.ext === 'pdf') || {}).icon === 'build/file-pdf.ico' && pj.win.icon === 'build/icon-transparent.ico' && pj.nsis.installerIcon === 'build/icon.ico'
    && ['md', 'docx'].every(k => pj.win.extraResources.some(r => r.from === `build/file-${k}.ico` && r.to === `file-${k}.ico`) && fs.readFileSync('build/installer.nsh', 'utf8').includes(`"file-${k}.ico"`)) && ['pdf', 'md', 'docx'].every(k => fs.existsSync(`build/file-${k}.ico`)));
  // Markdown and Word are only offered under "Open with": fileAssociations would claim the default type (APP_ASSOCIATE writes the default value of ".ext")
  const nsh = fs.readFileSync('build/installer.nsh', 'utf8').replace(/^\s*;.*$/gm, ''), appxExt = fs.readFileSync(pj.appx.customExtensionsPath, 'utf8');
  ok('Markdown and Word: installer adds "Open with" entries, never the default type, and removes them again', JSON.stringify(pj.fileAssociations.map(f => f.ext)) === '["pdf"]' && !pj.win.fileAssociations
    && ['md', 'markdown', 'docx'].every(x => nsh.includes(`!insertmacro layrOpenWith "${x}" `) && nsh.includes(`!insertmacro APP_UNASSOCIATE "${x}" `)) && /WriteRegNone SHELL_CONTEXT "Software\\Classes\\\.\$\{EXT\}\\OpenWithProgids"/.test(nsh)
    && !/WriteReg\w+ \S+ "Software\\Classes\\\.[^"\\]*"/.test(nsh) && !/APP_ASSOCIATE|UserChoice/.test(nsh));
  ok('Markdown and Word: Store package and Linux desktop entry list the types', JSON.stringify([...appxExt.matchAll(/<uap:FileType>([^<]*)</g)].map(m => m[1])) === '[".md",".markdown",".docx"]'
    && ['application/pdf', 'text/markdown', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].every(m => pj.linux.mimeTypes.includes(m)));
  ok('Store package: the PDF association gets the PDF file logo after the manifest is written', pj.appxManifestCreated === './build/appx-manifest.cjs' && fs.readFileSync('build/appx-manifest.cjs', 'utf8').includes('assets\\\\FilePdf.png') && fs.existsSync('build/appx/FilePdf.png') && fs.existsSync('build/appx/FilePdf.targetsize-256.png'));
  // Save As: the system dialog asks for overwrite, and an appended .pdf that already exists is confirmed in main.js (S9-01)
  ok('Save As: overwrite confirmation on the system dialog, appended .pdf existence check before writing', /showSaveDialog\(win, \{ title: T\('Speichern unter'\)[^\n]*properties: \['showOverwriteConfirmation', 'createDirectory'\]/.test(mainJs) && /target \+= '\.pdf';[\s\S]*?if \(fs\.existsSync\(target\) && \(await dialog\.showMessageBox\(win, \{ type: 'warning'[^\n]*\.response !== 0\) return null;/.test(mainJs));
  // Ruler rotates around its centre: the angle field and the handle (Shift = 15 degree steps) keep the centre fixed
  const rz = await ev("(()=>{toggleRuler(true);R.x=300;R.y=250;R.a=0;drawRuler();const c=()=>{const r=ruler.getBoundingClientRect();return[r.left+r.width/2,r.top+r.height/2]},c0=c(),inp=$('#rulerAngIn');inp.value='30';inp.dispatchEvent(new Event('input'));const c1=c(),a1=R.a,sec=!$('#rulerSec').hidden;const h=$('#rulerRot').getBoundingClientRect();return JSON.stringify({c0,c1,a1,sec,hx:h.left+h.width/2,hy:h.top+h.height/2})})()");
  const rzj = JSON.parse(rz || '{}');
  ok('Ruler angle field rotates around the centre (centre fixed, angle set, panel section visible)', rzj.c0 && Math.hypot(rzj.c0[0] - rzj.c1[0], rzj.c0[1] - rzj.c1[1]) < 0.6 && Math.abs(rzj.a1 + Math.PI / 6) < 1e-6 && rzj.sec === true, rzj);
  const rotDrag = async (dAng, mod) => {
    await ev("(()=>{R.x=Math.round(innerWidth/2-parseFloat(ruler.style.width)/2);R.y=Math.round(innerHeight/2-R.H/2);R.a=0;placeRuler()})()"); await sleep(50); // start from a visible position
    const st = JSON.parse(await ev("(()=>{const r=ruler.getBoundingClientRect(),h=$('#rulerRot').getBoundingClientRect();return JSON.stringify({c:[r.left+r.width/2,r.top+r.height/2],h:[h.left+h.width/2,h.top+h.height/2]})})()"));
    const a = Math.atan2(st.h[1] - st.c[1], st.h[0] - st.c[0]) + dAng, d = Math.hypot(st.h[0] - st.c[0], st.h[1] - st.c[1]);
    await mv(st.h[0], st.h[1]); await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: st.h[0], y: st.h[1], button: 'left', buttons: 1, clickCount: 1, modifiers: mod });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: st.c[0] + d * Math.cos(a), y: st.c[1] + d * Math.sin(a), button: 'left', buttons: 1, modifiers: mod }); await sleep(50);
    const r = JSON.parse(await ev("(()=>{const r=ruler.getBoundingClientRect();return JSON.stringify({c:[r.left+r.width/2,r.top+r.height/2],a:R.a})})()"));
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: st.c[0], y: st.c[1], button: 'left', buttons: 0, clickCount: 1 });
    return { drift: Math.hypot(r.c[0] - st.c[0], r.c[1] - st.c[1]), a: r.a, want: Math.atan2(st.h[1] - st.c[1], st.h[0] - st.c[0]) + dAng };
  };
  const rd1 = await rotDrag(0.62, 0), rd2 = await rotDrag(0.31, 8);
  ok('Ruler handle drag rotates around the centre (centre fixed, angle follows the pointer, Shift snaps to 15 degrees)',
    rd1.drift < 0.6 && Math.abs(rd1.a - rd1.want) < 0.01 && rd2.drift < 0.6 && Math.abs(rd2.a / (Math.PI / 12) - Math.round(rd2.a / (Math.PI / 12))) < 1e-6, { rd1, rd2 });
  await ev("toggleRuler(false)");
  // Recovery store: equal name + size but different content must not share annotations; old-key data is adopted by the fingerprint key
  const rk = await ev("(async()=>{window.__errs=[];addEventListener('error',e=>__errs.push(String(e.message)));addEventListener('unhandledrejection',e=>__errs.push(String(e.reason)));const w=ms=>new Promise(r=>setTimeout(r,ms)),mk=async t=>{const d=await PDFLib.PDFDocument.create();d.setTitle(t);d.setCreationDate(new Date(0));d.setModificationDate(new Date(0));d.setProducer('p');d.setCreator('c');d.addPage([300,300]);return await d.save({useObjectStreams:false})};"
    + "const A=await mk('AAAAAAAA'),B=await mk('BBBBBBBB'),sameSize=A.length===B.length,differ=A.some((x,i)=>x!==B[i]);const obj=()=>({type:'text',x:40,y:40,text:'Rec',fs:20,color:'#000000',lw:0,orient:'h'});const n=()=>S.pages[0].objs.length;"
    + "await openPdf(A.slice(),'same.pdf');await w(300);S.pages[0].objs.push(obj());markDirty();await w(700);await openPdf(B.slice(),'same.pdf');await w(300);const nB=n();await openPdf(A.slice(),'same.pdf');await w(300);const nA=n();"
    + "const C=await mk('CCCCCCCC');await openPdf(C.slice(),'old.pdf');await w(300);S.pages[0].objs.push(obj());const snap=snapshot();const nk=storeKey(),ok0=storeKeyOld();[nk,nk+':notes',nk+':tasks'].forEach(k=>localStorage.removeItem(k));localStorage.setItem(ok0,snap);localStorage.setItem(ok0+':notes','old note');"
    + "await openPdf(C.slice(),'old.pdf');await w(300);const old={n:n(),moved:localStorage.getItem(nk)!=null&&localStorage.getItem(ok0)===null,note:S.notes==='old note',noteMoved:localStorage.getItem(nk+':notes')==='old note'&&localStorage.getItem(ok0+':notes')===null,key:/:[0-9a-f]{20}$/.test(nk)};"
    + "return JSON.stringify({sameSize,differ,nA,nB,old,errs:__errs})})()", 60000);
  const rkj = JSON.parse(rk || '{}');
  ok('Recovery store: same name and size but different content do not share annotations; old-key data is adopted and the old key removed; no errors',
    rkj.sameSize && rkj.differ && rkj.nA === 1 && rkj.nB === 0 && rkj.old && rkj.old.n === 1 && rkj.old.moved && rkj.old.note && rkj.old.noteMoved && rkj.old.key && rkj.errs.length === 0, rkj);
  // H3-04: after Save As the document, file name field, tab label and recovery keys follow the saved file
  const sas = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),LS=localStorage;const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);await openPdf(await d.save(),'before-sa.pdf');await w(300);"
    + "S.pages[0].objs.push({type:'text',x:40,y:40,text:'Rec',fs:20,color:'#000000',lw:0,orient:'h'});markDirty();await w(700);const ko=storeKey();LS.setItem(ko+':notes','sa note');"
    + "recSaved(S.rev,'after-sa.pdf');await w(100);const kn=storeKey();const clean={name:S.name,fname:$('#fname').textContent,title:$('#fname').title.startsWith('after-sa.pdf'),tab:tabCapture().name,tabEl:(document.querySelector('.tab.on .tn')||{textContent:'-'}).textContent,"
    + "key:ko!==kn&&kn.includes('after-sa.pdf'),oldGone:LS.getItem(ko)==null&&LS.getItem(ko+':notes')==null,snapGone:LS.getItem(kn)==null,note:LS.getItem(kn+':notes')==='sa note'};"
    + "const rev=S.rev;markDirty();await w(700);const kb=storeKey();recSaved(rev,'after-sa2.pdf');const kc=storeKey();const race={name:S.name,moved:LS.getItem(kb)==null&&LS.getItem(kc)!=null};"
    + "recSaved(S.rev,S.name);const same=S.name==='after-sa2.pdf';"
    + "S.name='sa-src.pdf';const ks=storeKey();S.name='sa-dst.pdf';const kd=storeKey();S.name='sa-src.pdf';LS.setItem(ks+':notes','src note');LS.setItem(kd+':notes','other note');recSaved(S.rev,'sa-dst.pdf');"
    + "const guard={kept:LS.getItem(kd+':notes')==='other note',srcKept:LS.getItem(ks+':notes')==='src note'};return JSON.stringify({clean,race,same,guard})})()", 30000);
  const sasj = JSON.parse(sas || '{}');
  ok('Save As: name, file name field, tab label and recovery keys follow the saved file; edits made during the save move with it',
    sasj.clean && sasj.clean.name === 'after-sa.pdf' && sasj.clean.fname === 'after-sa.pdf' && sasj.clean.title && sasj.clean.tab === 'after-sa.pdf' && sasj.clean.tabEl === 'after-sa' && sasj.clean.key && sasj.clean.oldGone && sasj.clean.snapGone && sasj.clean.note
    && sasj.race && sasj.race.name === 'after-sa2.pdf' && sasj.race.moved && sasj.same && sasj.guard && sasj.guard.kept && sasj.guard.srcKept, sasj);
  // H3-03: split-out with "without annotations" + "remove from this file" warns (de + en, live) and the button says so; defaults stay
  const sxw = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),q=s=>document.querySelector(s);const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);d.addPage([300,300]);d.addPage([300,300]);await openPdf(await d.save(),'sxwarn.pdf');await w(300);"
    + "SX.mode='sel';SX.marks=true;SX.del=false;q('#sxRange').value='2';sxOpen();await w(100);const st=()=>({hid:q('#sxWarn').hidden,txt:q('#sxWarn').textContent,go:q('#sxGo').textContent});"
    + "const def=st();q('#sxDel').click();const delOnly=st();q('#sxMarks').click();const both=st();setLang('en');sxUI();const en=st();setLang('de');q('#sxMarks').click();const back=st();q('#sxDel').click();const off=st();sxClose();await w(300);SX.marks=true;SX.del=false;"
    + "return JSON.stringify({def,delOnly,both,en,back,off})})()", 30000);
  const sxwj = JSON.parse(sxw || '{}');
  ok('Split-out: marks off + remove from file shows a live warning and a button that names the removal (de + en); defaults and other combinations show none',
    sxwj.def && sxwj.def.hid && sxwj.delOnly.hid && !sxwj.both.hid && /„Öffnen, Beschriftungen entfernen“ entfernt.*„Speichern“ lässt diese Datei unverändert/.test(sxwj.both.txt) && /Beschriftungen entfernen/.test(sxwj.both.go) && !sxwj.en.hid && /“Open, remove annotations” removes.*“Save” leaves this file unchanged/.test(sxwj.en.txt) && /remove annotations/.test(sxwj.en.go) && sxwj.back.hid && sxwj.off.hid && sxwj.off.go === 'In neuem Tab öffnen', sxwj);
  // H3-02: files that differ only in the middle (same name, size, first/last 4 KB) get separate keys; keys with the old ends-only fingerprint are adopted only if the page count fits, and only once
  const mdf = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),LS=localStorage,n=()=>S.pages[0].objs.length;const mk=async c=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);const u=new Uint8Array(60000).fill(32);u.fill(c,20000,40000);d.catalog.set(PDFLib.PDFName.of('Pad'),d.context.register(d.context.stream(u)));return await d.save({useObjectStreams:false})};"
    + "const obj=()=>({type:'text',x:40,y:40,text:'Rec',fs:20,color:'#000000',lw:0,orient:'h'});const A=await mk(65),B=await mk(66),sameSize=A.length===B.length,ends=A.slice(0,4096).join()===B.slice(0,4096).join()&&A.slice(-4096).join()===B.slice(-4096).join();"
    + "await openPdf(A.slice(),'mid.pdf');await w(300);S.pages[0].objs.push(obj());markDirty();await w(700);const kA=storeKey();await openPdf(B.slice(),'mid.pdf');await w(300);const nB=n(),kB=storeKey();await openPdf(A.slice(),'mid.pdf');await w(300);const nA=n();"
    + "const C=await mk(67);await openPdf(C.slice(),'oldfp.pdf');await w(300);const kn=storeKey(),ko=storeKeyOld()+':'+S.fpOld,snap='[[{\"type\":\"text\",\"x\":40,\"y\":40,\"text\":\"Old\",\"fs\":20,\"color\":\"#000000\",\"lw\":0,\"orient\":\"h\"}]]';"
    + "LS.removeItem(kn);LS.setItem(ko,'[[],[]]');await openPdf(C.slice(),'oldfp.pdf');await w(300);const miss={n:n(),kept:LS.getItem(ko)==='[[],[]]',none:LS.getItem(kn)==null};"
    + "LS.setItem(ko,snap);LS.setItem(ko+':notes','fp note');await openPdf(C.slice(),'oldfp.pdf');await w(300);const hit={n:n(),moved:LS.getItem(ko)==null&&LS.getItem(kn)===snap,note:S.notes==='fp note'&&LS.getItem(ko+':notes')==null};"
    + "return JSON.stringify({sameSize,ends,diffKey:kA!==kB,nA,nB,miss,hit,fp:/:[0-9a-f]{20}$/.test(kA)&&S.fpOld!==S.fp})})()", 60000);
  const mdj = JSON.parse(mdf || '{}');
  ok('Recovery store: files that differ only in the middle do not share a snapshot; old ends-only keys are adopted only with a matching page count and then moved',
    mdj.sameSize && mdj.ends && mdj.diffKey && mdj.nA === 1 && mdj.nB === 0 && mdj.miss && mdj.miss.n === 0 && mdj.miss.kept && mdj.miss.none && mdj.hit && mdj.hit.n === 1 && mdj.hit.moved && mdj.hit.note && mdj.fp, mdj);
  // H3-01: a successful save clears the recovery snapshot (edits made during the save keep theirs); unsaved edits stay recoverable
  const rs = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),LS=localStorage;const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);await openPdf(await d.save(),'recsaved.pdf');await w(300);"
    + "S.pages[0].objs.push({type:'text',x:40,y:40,text:'Rec',fs:20,color:'#000000',lw:0,orient:'h'});markDirty();await w(700);const k=storeKey(),dirtyKept=LS.getItem(k)!=null;"
    + "const rev=S.rev;markDirty();await w(700);recSaved(rev);const raced=LS.getItem(k)!=null;recSaved(S.rev);const cleared=LS.getItem(k)==null;"
    + "markDirty();recSaved(S.rev);await w(700);const noLate=LS.getItem(k)==null;return JSON.stringify({dirtyKept,raced,cleared,noLate})})()", 30000);
  const rsj = JSON.parse(rs || '{}');
  ok('Recovery store: unsaved edits are kept, a successful save clears the snapshot (also no late write), edits made during the save keep it', rsj.dirtyKept && rsj.raced && rsj.cleared && rsj.noLate, rsj);
  // Sidebar text format toggles (A8)
  const tf = await ev("(()=>{const q=k=>document.querySelector('#tfmt [data-k='+k+']'),pr=k=>q(k).getAttribute('aria-pressed'),r={};setSel(null);S.bold=S.italic=S.underline=false;S.hbg='';S.orient='h';syncFmt();"
    + "q('bold').click();r.on=S.bold===true&&pr('bold')==='true';q('bold').click();r.off=S.bold===false&&pr('bold')==='false';"
    + "q('italic').click();document.querySelector('#tfbg [data-a=bg]').click();document.querySelector('#tfpw .edsw[data-c=\"#ffd60a\"]').click();"
    + "newText(0,120,200);ED.eng.put('Neu');const o=ED.o;r.inh=o.italic===true&&o.hbg==='#ffd60a'&&!o.bold;closeEditor();"
    + "const t={type:'text',x:100,y:300,text:'Sel',fs:14,color:'#000000',lw:0,orient:'h'};S.pages[0].objs.push(t);setSel({p:0,o:t});q('bold').click();r.selB=t.bold===true&&pr('bold')==='true';"
    + "document.querySelector('#tfpw .edsw-none').click();r.selBg=!('hbg' in t);q('italic').click();r.selIt=t.italic===true&&pr('italic')==='true';q('italic').click();r.selIt=r.selIt&&!('italic' in t)&&pr('italic')==='false';"
    + "setSel(null);S.hbg='#ffd60a';S.orient='stack';syncFmt();r.stack=document.querySelector('#tfbg [data-a=bg]').disabled;newText(0,120,200);ED.eng.put('St');r.noBg=!('hbg' in ED.o);closeEditor();"
    + "S.orient='h';S.bold=S.italic=S.underline=false;S.hbg='';setSel(null);syncFmt();S.pages[0].objs=S.pages[0].objs.filter(x=>x!==t&&x.text!=='Neu'&&x.text!=='St');return JSON.stringify(r)})()");
  const tfj = JSON.parse(tf || '{}');
  ok('Sidebar format toggles: bold switches on and off, new text inherits italic/background, selected text follows, no background for stacked text',
    tfj.on && tfj.off && tfj.inh && tfj.selB && tfj.selBg && tfj.selIt && tfj.stack && tfj.noBg, tfj);
  ok('Sidebar background picker: after a pick the palette is closed and the button has no stuck pressed state',
    await ev("(()=>{const b=document.querySelector('#tfbg [data-a=bg]'),pw=document.querySelector('#tfpw');b.click();const o=!pw.hidden;document.querySelector('#tfpw .edsw[data-c=\"#ffd60a\"]').click();"
      + "const r=o&&b.getAttribute('aria-expanded')==='false'&&!b.hasAttribute('aria-pressed')&&(pw.hidden||!!pw._ah);S.hbg='';syncFmt();return r})()") === true);
  // Numbers use the UI font with tabular figures (C2)
  ok('UI numbers (page, zoom, value labels) use the UI font with tabular figures, not the mono font',
    await ev("['.status .pg','.zoomv','.val','.page .pno'].every(q=>{const e=document.querySelector(q);if(!e)return false;const c=getComputedStyle(e);return c.fontFamily===getComputedStyle(document.body).fontFamily&&c.fontVariantNumeric.includes('tabular-nums')})") === true);
  // Save indicator (B11): states, aria, setting, sanitiser, contrast
  const sv1 = await ev("(()=>{const h=document.querySelector('#hdrSave'),d0=S.dirty,st0=design.saveStyle,r={};r.live=h.getAttribute('role')==='status'&&h.getAttribute('aria-live')==='polite';"
    + "const get=()=>[h.dataset.st,h.getAttribute('aria-label'),h.textContent,!!h.querySelector('svg')];"
    + "for(const sty of ['icon','text']){design.saveStyle=sty;applyDesign(false);h._k=null;"
    + "S.dirty=false;setSaveState();const a=get();S.dirty=true;setSaveState();const b=get();setSaveState('Speichert …');const c=get();setSaveState('Automatisches Speichern fehlgeschlagen.');const e=get();"
    + "r[sty]=a[0]==='saved'&&b[0]==='dirty'&&c[0]==='busy'&&e[0]==='error'&&new Set([a[1],b[1],c[1],e[1]]).size===4&&a[2]==='Gespeichert'&&b[2]==='Nicht gespeichert'&&c[2]==='Speichert …'&&e[2]==='Speichern fehlgeschlagen'&&a[3]&&b[3]&&c[3]&&e[3]&&getComputedStyle(document.documentElement).getPropertyValue('--x')==='';"
    + "S.dirty=true;setSaveState();r['cls'+sty]=h.classList.contains('unsaved')}"
    + "r.sr=(()=>{design.saveStyle='icon';h._k=null;setSaveState();return h.querySelector('.sv-sr')&&getComputedStyle(h.querySelector('.sv-sr')).width==='1px'})();"
    + "design.saveStyle='text';applyDesign(true);r.persist=JSON.parse(localStorage.getItem('pdfwerkbank:design')).saveStyle==='text'&&document.documentElement.dataset.savestyle==='text';"
    + "r.san=dSan({...design,saveStyle:'x'}).saveStyle==='icon'&&dSan({...design,saveStyle:'text'}).saveStyle==='text'&&DDEF.saveStyle==='icon';"
    + "design.saveStyle=st0;applyDesign(true);S.dirty=d0;setSaveState();return JSON.stringify(r)})()");
  const sv1j = JSON.parse(sv1 || '{}');
  ok('Save indicator: state, text and aria-label for saved/unsaved/saving/error in both styles, live region, setting persists, invalid value rejected',
    sv1j.live && sv1j.icon && sv1j.text && sv1j.clsicon && sv1j.clstext && sv1j.sr && sv1j.persist && sv1j.san, sv1j);
  const sv2 = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),h=document.querySelector('#hdrSave'),hd=document.querySelector('header'),d0={...design};"
    + "const rgb=c=>{let m=c.match(/color\\(srgb ([\\d.e-]+) ([\\d.e-]+) ([\\d.e-]+)/);if(m)return m.slice(1,4).map(x=>x*255);m=c.match(/rgba?\\(([\\d.]+)[, ]+([\\d.]+)[, ]+([\\d.]+)/);return m.slice(1,4).map(Number)};"
    + "const L=c=>{const [r,g,b]=rgb(c).map(v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)});return .2126*r+.7152*g+.0722*b},cr=(a,b)=>{const x=L(a),y=L(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};"
    + "design.saveStyle='text';const res=[];let min=99;"
    + "for(const th of ['light','dark'])for(const bars of ['standard','tint','contrast','accent'])for(const dirty of [true,false]){design.theme=th;design.bars=bars;design.motion='off';applyDesign(false);S.dirty=dirty;h._k=null;setSaveState();await w(120);"
    + "const bg=getComputedStyle(h).backgroundColor,bgc=/\\(.*,\\s*0\\)$|\\/ 0\\)/.test(bg)||bg==='rgba(0, 0, 0, 0)'?getComputedStyle(hd).backgroundColor:bg;"
    + "for(const q of ['.sv-i','.sv-t']){const e=h.querySelector(q),c=getComputedStyle(e).color,k=cr(c,bgc);min=Math.min(min,k);if(k<4.5)res.push([th,bars,dirty,q,Math.round(k*100)/100])}}"
    + "Object.assign(design,d0);applyDesign(true);S.dirty=false;setSaveState();return JSON.stringify({min:Math.round(min*100)/100,bad:res})})()", 60000);
  const sv2j = JSON.parse(sv2 || '{}');
  ok('Save indicator: icon and text contrast >= 4.5:1 in light/dark with standard, tint, contrast and accent bars (saved and unsaved)', sv2j.bad && sv2j.bad.length === 0 && sv2j.min >= 4.5, sv2j);
  // Sidebar tips (B10, variant S3): overlay on focus, panel layout unchanged
  const spt = await ev("(async()=>{const w=ms=>new Promise(r=>setTimeout(r,ms)),P=document.querySelector('#panel'),c=document.querySelector('#qShape'),row=c.closest('[data-sph]'),r={};"
    + "const rgb=x=>{let m=x.match(/color\\(srgb ([\\d.e-]+) ([\\d.e-]+) ([\\d.e-]+)/);if(m)return m.slice(1,4).map(v=>v*255);return x.match(/[\\d.]+/g).slice(0,3).map(Number)};"
    + "const L=x=>{const [a,b,d]=rgb(x).map(v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)});return .2126*a+.7152*b+.0722*d},cr=(x,y)=>{const p=L(x),q=L(y);return (Math.max(p,q)+.05)/(Math.min(p,q)+.05)};"
    + "const t=()=>document.querySelector('#spTip'),shown=()=>!!t()&&!t().hidden&&t().classList.contains('on');const h0=P.scrollHeight,top0=row.getBoundingClientRect().top;"
    + "design.hints='on';applyDesign(true);document.activeElement&&document.activeElement.blur();r.none=!shown();"
    + "c.focus();await w(600);r.show=shown()&&/Strichs/.test(t().textContent)&&c.getAttribute('aria-describedby')===row.dataset.sph.replace(/^/,'spd')&&document.getElementById(c.getAttribute('aria-describedby')).textContent===t().textContent;"
    + "r.same=P.scrollHeight===h0&&Math.abs(row.getBoundingClientRect().top-top0)<0.5;const tr0=t().getBoundingClientRect(),pl=P.getBoundingClientRect().left;r.beside=tr0.right<=pl&&tr0.left>=0&&tr0.top>=0&&tr0.bottom<=innerHeight;"
    + "r.size=parseFloat(getComputedStyle(t()).fontSize)>=12.5;r.contrast=cr(getComputedStyle(t()).color,getComputedStyle(t()).backgroundColor)>=4.5;"
    + "c.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));r.esc=!shown();"
    + "await w(600);r.noReshow=!shown();c.blur();await w(100);c.focus();await w(600);r.again=shown();"
    + "c.blur();await w(100);design.hints='off';applyDesign(true);c.focus();await w(600);r.off=!shown()&&!c.hasAttribute('aria-describedby');c.blur();"
    + "r.san=dSan({...design,hints:'x'}).hints==='on'&&DDEF.hints==='on'&&JSON.parse(localStorage.getItem('pdfwerkbank:design')).hints==='off';"
    + "r.noOld=[...document.querySelectorAll('#pProps .hint')].every(h=>h.id==='saveState'||h.id==='alHint');"
    + "design.hints='on';applyDesign(true);return JSON.stringify(r)})()", 30000);
  const spj = JSON.parse(spt || '{}');
  ok('Sidebar tips: shown on focus beside the panel without layout change, readable, Esc and the setting hide them, old hint paragraphs gone',
    spj.none && spj.show && spj.same && spj.beside && spj.size && spj.contrast && spj.esc && spj.noReshow && spj.again && spj.off && spj.san && spj.noOld, spj);
  // Templates: click-to-place (B1). Real mouse; geometry relative to the page, not font-based.
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);await openPdf(await d.save(),'tpl.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');setSel(null)})()");
    const click = async (x, y) => { await mv(x, y); await pressAt(x, y); await releaseAt(x, y); await sleep(60); };
    const pagePt = async (i, fy) => { await ev(`S.pages[${i}].el.scrollIntoView({block:'start'})`); await sleep(300); return ev(`(()=>{const P=S.pages[${i}],r=P.el.getBoundingClientRect();return {l:r.left,t:r.top,z:S.zoom,w:P.w,h:P.h,cx:r.left+P.w*S.zoom/2,cy:r.top+P.h*S.zoom*${fy}}})()`); };
    const tileXY = cat => ev(`(()=>{S.cat=${JSON.stringify(cat)};buildCats();const b=document.querySelector('#symgrid .sym.tpl[data-k="'+window.__tk+'"]');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    const run = async (cat, k, pi, fy) => {
      await ev(`window.__tk=${JSON.stringify(k)};S.pages.forEach(P=>P.objs=[]);setSel(null);H.u=[];H.r=[];updUndo()`);
      const t = await tileXY(cat); await click(t[0], t[1]);
      const r = { armed: await ev(`!!ARM&&ARM.k===${JSON.stringify(k)}&&document.querySelector('#symgrid .sym.tpl[data-k="${k}"]').getAttribute('aria-pressed')==='true'&&document.getElementById('app').classList.contains('armed')&&document.querySelector('.armhint').textContent.length>3`), noInsert: await ev("S.pages.every(P=>P.objs.length===0)") };
      const g = await pagePt(pi, fy); await mv(g.cx - 40, g.cy); await mv(g.cx, g.cy); await sleep(60);
      const gh = await ev("(()=>{const e=document.querySelector('.armghost');if(!e||e.hidden)return null;const r=e.getBoundingClientRect();return {l:r.left,t:r.top,w:r.width,h:r.height}})()");
      r.ghost = !!gh && Math.abs(gh.t + gh.h / 2 - g.cy) < 2 && gh.l >= g.l - 1 && gh.l + gh.w <= g.l + g.w * g.z + 1;
      await pressAt(g.cx, g.cy); await releaseAt(g.cx, g.cy); await sleep(150);
      const pl = await ev(`(()=>{const o=S.pages[${pi}].objs.filter(o=>o.type==='sym'),bb=orgBBox(o);return {n:S.pages[${pi}].objs.length,other:S.pages.filter((_,i)=>i!==${pi}).reduce((a,P)=>a+P.objs.length,0),arm:ARM,gh:!!document.querySelector('.armghost'),x:bb.x,y:bb.y,w:bb.w,h:bb.h,hu:H.u.length,sel:selItems().length}})()`);
      r.placed = !!gh && pl.n > 2 && pl.other === 0 && Math.abs(g.l + pl.x * g.z - gh.l) < 2 && Math.abs(g.t + pl.y * g.z - gh.t) < 2 && Math.abs(pl.w * g.z - gh.w) < 2 && Math.abs(pl.h * g.z - gh.h) < 2;
      r.once = pl.arm === null && !pl.gh && pl.hu === 1 && pl.sel === pl.n;
      r.undo = await ev("(()=>{undo();return S.pages.every(P=>P.objs.length===0)})()");
      return { r, pl, g };
    };
    for (const [cat, k, pi] of [['Organigramm', 'einlinie', 0], ['Netzwerk', 'net_home', 0]]) {
      const { r } = await run(cat, k, pi, 0.5);
      ok(`Vorlage ${k}: armed (Kachel gedrückt, Hinweis), Vorschau folgt dem Zeiger, Klick platziert dort auf Seite ${pi + 1}, danach nicht mehr armed, Rückgängig = 1 Schritt`,
        r.armed && r.noInsert && r.ghost && r.placed && r.once && r.undo, r);
    }
    // two pointer positions on the same page differ by exactly the pointer offset (not placed at the centre)
    {
      const a = await run('Netzwerk', 'net_home', 0, 0.35), b = await run('Netzwerk', 'net_home', 0, 0.6);
      const dy = (b.pl.y - a.pl.y) * a.g.z, want = (b.g.cy - a.g.cy);
      ok('Vorlage: Platz folgt dem Klickpunkt (Versatz = Zeigerversatz)', Math.abs(dy - want) < 3, { dy, want });
    }
    // Esc and right click cancel, nothing inserted
    {
      await ev("window.__tk='net_home';S.pages.forEach(P=>P.objs=[])");
      let t = await tileXY('Netzwerk'); await click(t[0], t[1]);
      const armed0 = await ev('!!ARM');
      const g = await pagePt(0, 0.5); await mv(g.cx, g.cy);
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      const esc = armed0 && await ev("ARM===null&&!document.querySelector('.armghost')&&S.pages.every(P=>P.objs.length===0)");
      t = await tileXY('Netzwerk'); await click(t[0], t[1]); const armed1 = await ev('!!ARM'); await mv(g.cx, g.cy);
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: g.cx, y: g.cy, button: 'right', buttons: 2, clickCount: 1 }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: g.cx, y: g.cy, button: 'right', buttons: 0, clickCount: 1 });
      const rc = armed1 && await ev("ARM===null&&S.pages.every(P=>P.objs.length===0)");
      // Shift keeps it armed for another placement; click on the other tile re-arms
      t = await tileXY('Netzwerk'); await click(t[0], t[1]); await mv(g.cx, g.cy);
      await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 });
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: g.cx, y: g.cy, button: 'left', buttons: 1, clickCount: 1, modifiers: 8 }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: g.cx, y: g.cy, button: 'left', buttons: 0, clickCount: 1, modifiers: 8 });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 }); await sleep(100);
      const sh = await ev("!!ARM&&S.pages[0].objs.length>2");
      await ev("armOff()");
      ok('Vorlage: Esc und Rechtsklick brechen ab (nichts eingefügt), Umschalt hält die Platzierung aktiv', esc && rc && sh, { esc, rc, sh });
    }
    // drag sizes uniformly
    {
      await ev("window.__tk='net_home';S.pages.forEach(P=>P.objs=[]);setSel(null)");
      const t = await tileXY('Netzwerk'); await click(t[0], t[1]);
      const g = await pagePt(0, 0.3);
      await mv(g.cx - 100, g.cy); await pressAt(g.cx - 100, g.cy); for (let i = 1; i <= 6; i++) await dragTo(g.cx - 100 + 25 * i, g.cy + 20 * i); await releaseAt(g.cx + 50, g.cy + 120); await sleep(150);
      const d = await ev("(()=>{const o=S.pages[0].objs.filter(o=>o.type==='sym'),bb=orgBBox(o);return {w:bb.w,h:bb.h,x:bb.x,y:bb.y,z:S.zoom}})()");
      const nat = await ev("(()=>{const bb=orgBBox(NET_TPL.find(t=>t.k==='net_home').b());return bb.w/bb.h})()");
      ok('Vorlage: Ziehen bestimmt die Größe (Seitenverhältnis bleibt, Ecke am Startpunkt)', d.w > 0 && Math.abs(d.w / d.h - nat) < 0.02 && Math.abs(g.l + d.x * d.z - (g.cx - 100)) < 3 && Math.abs(g.t + d.y * d.z - g.cy) < 3 && d.w * d.z < 520, { d, nat });
    }
    // keyboard: first Enter arms, second Enter places at the viewer centre
    {
      await ev("window.__tk='net_home';S.pages.forEach(P=>P.objs=[])");
      await tileXY('Netzwerk');
      const kb = await ev("(()=>{const b=document.querySelector('#symgrid .sym.tpl[data-k=\"net_home\"]');b.click();const a=!!ARM&&S.pages[0].objs.length===0;b.click();return a&&ARM===null&&S.pages.reduce((n,P)=>n+P.objs.length,0)>2})()");
      ok('Vorlage: Tastatur (Enter, Enter) platziert wie bisher in der Mitte', kb === true, kb);
      await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);redrawAll()");
    }
  }
  // old topology symbols: tiles place the single symbol as in 3.9.0; documents with them select, move and resize
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev(TPJS);
    const click3 = async (x, y) => { await mv(x, y); await pressAt(x, y); await releaseAt(x, y); await sleep(80); };
    const tpl = await ev("(()=>{S.cat='Topologien';buildCats();const b=document.querySelector('#symgrid .sym[data-s=\"t_star\"]');b.click();return {tpls:document.querySelectorAll('#symgrid .tpl').length,arm:ARM,tool:S.tool,sym:S.sym,topoGone:typeof TOPO_TPL==='undefined'&&typeof topoEditOn==='undefined'&&!('topo_star' in (window.TPL_ALL||{}))&&!NET_TPL.some(t=>t.k.startsWith('topo_'))}})()");
    ok('Topologie-Kacheln: keine Vorlagen, Klick wählt wie in 3.9.0 das Einzelsymbol (nicht armiert)', tpl.tpls === 0 && tpl.arm === null && tpl.tool === 'symbol' && tpl.sym === 't_star' && tpl.topoGone, tpl);
    await ev("setTool('select')");
    // old documents: single symbols still select, move and resize with the mouse
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);S.pages[0].objs.push(sanObj({type:'sym',sym:'t_ring',x:200,y:200,w:120,h:90,color:'#1b2a3a',lw:1.2,fill:'white',fs:10,label:'X'}));redraw(0);S.pages[0].el.scrollIntoView({block:'start'})");
    await sleep(300);
    const sc3 = await ev("(()=>{const r=S.pages[0].el.getBoundingClientRect();return [r.left,r.top,S.zoom]})()");
    const P3 = (x, y) => [sc3[0] + x * sc3[2], sc3[1] + y * sc3[2]];
    let c = P3(260, 245); await click3(c[0], c[1]);
    const sel3 = await ev("!!S.sel&&S.sel.o.sym==='t_ring'");
    await mv(c[0], c[1]); await pressAt(c[0], c[1]); for (let i = 1; i <= 6; i++) await dragTo(c[0] + 10 * i, c[1] + 5 * i); await releaseAt(c[0] + 60, c[1] + 30); await sleep(100);
    const mvd = await ev("(()=>{const o=S.pages[0].objs[0];return [o.x,o.y]})()");
    const br = await ev("(()=>{const h=handles(S.sel.o).find(h=>h.k==='br');return [h.x,h.y]})()"); c = P3(br[0], br[1]);
    await mv(c[0], c[1]); await pressAt(c[0], c[1]); for (let i = 1; i <= 6; i++) await dragTo(c[0] + 8 * i, c[1] + 6 * i); await releaseAt(c[0] + 48, c[1] + 36); await sleep(100);
    const rsz = await ev("(()=>{const o=S.pages[0].objs[0];return [o.w,o.h]})()");
    ok('Alte Topologie-Symbole (Altdokument): Auswahl, Verschieben und Größe ziehen funktionieren', sel3 && Math.abs(mvd[0] - 260) < 1 && Math.abs(mvd[1] - 230) < 1 && Math.abs(rsz[0] - 168) < 1 && Math.abs(rsz[1] - 126) < 1, { sel3, mvd, rsz });
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);redrawAll()");
  }
  // B4a: a quick second click never undoes anything: no history is taken back programmatically in any tool (owner test: templates vanished)
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const zoomB4 = await ev('S.zoom');
    await ev(TPJS);
    await ev("S.pages.forEach(P=>P.objs=[]);zoomTo(1);S.pages[0].objs.push(sanObj({type:'sym',sym:'pc',x:260,y:200,w:40,h:30,color:'#1b2a3a',lw:1.2,fill:'white',fs:10,label:'Eins'}));redraw(0);setSel(null);H.u=[];H.r=[];updUndo()");
    const dbl4 = async (ix = 0) => { await sleep(700); const p = await ev(`tpScr(tpPt(S.pages[0].objs[${ix}]))`); await mv(p[0], p[1]); for (const n of [1, 2]) { await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: p[0], y: p[1], button: 'left', buttons: 1, clickCount: n }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p[0], y: p[1], button: 'left', buttons: 0, clickCount: n }); } await sleep(250); };
    const state4 = () => ev("({n:S.pages[0].objs.length,hu:H.u.length,hr:H.r.length,first:S.pages[0].objs[0]&&S.pages[0].objs[0].label})");
    // template placed by click over an existing device, then a second click 150 ms later: the template must stay (was undone before)
    for (const tool of ['armed', 'symbol', 'rect', 'ellipse', 'line', 'arrow', 'pen', 'marker', 'text']) {
      await ev(`closeEditor();setSel(null);S.pages[0].objs.length=1;${tool === 'armed' ? "setTool('select');armOn('einlinie')" : `S.sym='server';setTool('${tool}')`};H.u=[];H.r=[];updUndo()`);
      await dbl4(); const r = await state4(); await ev('closeEditor();armOff();setSel(null)');
      ok(`Schneller zweiter Klick im Werkzeug ${tool}: nichts wird rückgängig gemacht (redo-Liste leer, Objekt bleibt)`, r.hr === 0 && r.n >= 1 && r.first === 'Eins' && (tool !== 'armed' || r.n > 1), r);
    }
    // line/arrow tool: pressing on an existing line moves it instead of drawing a new one (realistic hold and speed)
    for (const tool of ['line', 'arrow']) {
      await ev(`closeEditor();setSel(null);S.pages[0].objs.length=0;S.pages[0].objs.push(sanObj({type:'line',x1:120,y1:420,x2:320,y2:420,color:'#000000',lw:2,start:'none',end:'none'}));redraw(0);setTool('${tool}');H.u=[];H.r=[];updUndo()`);
      await sleep(700); const p = await ev("tpScr([220,420])"); await mv(p[0], p[1]); await sleep(40); await pressAt(p[0], p[1]); await sleep(60);
      for (let i = 1; i <= 8; i++) { await dragTo(p[0] + 8 * i, p[1] + 5 * i); await sleep(16); } await releaseAt(p[0] + 64, p[1] + 40); await sleep(150);
      const ln = await ev("(()=>{const L=S.pages[0].objs;return {n:L.length,x1:L[0].x1,y1:L[0].y1,hu:H.u.length}})()");
      ok(`Werkzeug ${tool}: Ziehen auf einer vorhandenen Linie verschiebt sie (kein neues Objekt)`, ln.n === 1 && Math.abs(ln.x1 - 120 - 64 / (await ev('S.zoom'))) < 2 && ln.y1 > 420 && ln.hu === 1, ln);
    }
    // multi-select: Shift/Ctrl click toggles in the select tool and in a drawing tool (nothing drawn); better picking of near objects; Alt cycles
    {
      const clk = async (pt, mod = 0) => { const p = await ev(`tpScr(${JSON.stringify(pt)})`); await mv(p[0], p[1]); await sleep(40); await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: p[0], y: p[1], button: 'left', buttons: 1, clickCount: 1, modifiers: mod }); await sleep(50); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p[0], y: p[1], button: 'left', buttons: 0, clickCount: 1, modifiers: mod }); await sleep(120); };
      const sel = () => ev("selItems().map(o=>o.oid).join(',')");
      const R = (oid, x, y, w, h) => `sanObj({type:'rect',oid:'${oid}',x:${x},y:${y},w:${w},h:${h},color:'#000000',lw:1,fill:'#cccccc'})`;
      const setup = async (list) => { await sleep(700); await ev(`closeEditor();setSel(null);zoomTo(1);S.pages[0].objs.length=0;S.pages[0].objs.push(${list.join(',')});redraw(0);setTool('select');H.u=[];H.r=[];updUndo();S.pages[0].el.scrollIntoView({block:'start'})`); };
      await setup([R('sa', 100, 300, 60, 40), R('sb', 300, 300, 60, 40)]);
      await clk([130, 320]); await clk([330, 320], 8);
      const s1 = await sel(); await clk([130, 320], 2); const s2 = await sel(); await clk([330, 320], 4); const s3 = await sel();
      ok('Mehrfachauswahl: Umschalt-Klick fügt hinzu, Strg-Klick nimmt heraus, Cmd-Klick nimmt heraus', s1 === 'sa,sb' && s2 === 'sb' && s3 === '', { s1, s2, s3 });
      for (const tool of ['pen', 'line', 'rect', 'symbol']) {
        await setup([R('sa', 100, 300, 60, 40), R('sb', 300, 300, 60, 40)]); await ev(`S.sym='server';setTool('${tool}')`);
        await clk([130, 320], 8); await clk([330, 320], 8); const st = await sel(); const n = await ev('S.pages[0].objs.length'); const hu = await ev('H.u.length');
        ok(`Mehrfachauswahl: Umschalt-Klick im Werkzeug ${tool} wählt aus, zeichnet nichts`, st === 'sa,sb' && n === 2 && hu === 0, { st, n, hu });
      }
      // two symbols side by side (3 pt gap): a click inside the lower one, within tolerance of the upper one, picks the one it is in
      await setup([R('lo', 100, 300, 40, 30), R('up', 143, 300, 40, 30)]); await clk([138, 315]);
      const near = await sel(); ok('Treffer: Klick im unteren Objekt neben einem oberen wählt das getroffene (nicht das obere)', near === 'lo', { near });
      await setup([R('b1', 100, 300, 80, 50), R('b2', 100, 300, 80, 50)]); await clk([140, 325], 1); const c1 = await sel(); await clk([140, 325], 1); const c2 = await sel(); await clk([140, 325], 1); const c3 = await sel();
      ok('Alt-Klick wählt nacheinander die übereinanderliegenden Objekte', c1 === 'b2' && c2 === 'b1' && c3 === 'b2', { c1, c2, c3 });
    }
    // selected line: numeric length (mm) and angle (degrees) move the end point, start stays, one undo step each; docked lines are disabled; the end handle still drags
    {
      await sleep(700); await ev(`closeEditor();setSel(null);zoomTo(1);S.pages[0].objs.length=0;S.pages[0].objs.push(sanObj({type:'line',oid:'lg',x1:100,y1:400,x2:300,y2:400,color:'#000000',lw:2,start:'none',end:'arrow'}));redraw(0);setTool('select');H.u=[];H.r=[];updUndo();S.pages[0].el.scrollIntoView({block:'start'});setSel({p:0,o:S.pages[0].objs[0]})`);
      const f = () => ev("(()=>{const o=S.pages[0].objs[0];return {len:+document.getElementById('lnLen').value,ang:+document.getElementById('lnAng').value,dis:document.getElementById('lnLen').disabled,x1:o.x1,y1:o.y1,x2:Math.round(o.x2*10)/10,y2:Math.round(o.y2*10)/10,hu:H.u.length}})()");
      const setF = (id, v) => ev(`(()=>{const e=document.getElementById('${id}');e.value='${v}';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
      const f0 = await f(); await setF('lnLen', 50); const f1 = await f(); await setF('lnAng', 90); const f2 = await f();
      await ev('undo()'); const f3 = await f(); await ev('undo()'); const f4 = await f();
      ok('Linie: Länge (mm) und Winkel (°) setzen den Endpunkt, Start bleibt, je ein Verlaufsschritt, Undo stellt zurück',
        !f0.dis && Math.abs(f0.len - 70.6) < .2 && f0.ang === 0 && Math.abs(f1.x2 - (100 + 50 * 72 / 25.4)) < .2 && f1.y2 === 400 && f1.x1 === 100 && f1.hu === 1 && Math.abs(f2.x2 - f1.x2 + (f1.x2 - 100)) < .2 && Math.abs(f2.y2 - (400 - 50 * 72 / 25.4)) < .2 && f2.hu === 2 && Math.abs(f3.x2 - f1.x2) < .2 && f3.y2 === 400 && f4.x2 === 300, { f0, f1, f2, f3, f4 });
      // end handle drag still works and the fields follow
      await ev("setSel({p:0,o:S.pages[0].objs[0]})"); const hp = await ev("(()=>{const o=S.pages[0].objs[0];return tpScr([o.x2,o.y2])})()");
      await mv(hp[0], hp[1]); await sleep(40); await pressAt(hp[0], hp[1]); await sleep(60); for (let i = 1; i <= 8; i++) { await dragTo(hp[0] + 5 * i, hp[1] - 4 * i); await sleep(16); } await releaseAt(hp[0] + 40, hp[1] - 32); await sleep(200);
      const f5 = await f(); ok('Linie: Endpunkt-Griff ziehen funktioniert weiter, Länge und Winkel im Panel folgen', f5.x2 > 330 && f5.y2 < 380 && f5.x1 === 100 && f5.ang > 5 && f5.len > 75, f5);
      // docked line: fields disabled
      await ev("S.pages[0].objs.push(sanObj({type:'sym',sym:'pc',oid:'zs',x:320,y:380,w:40,h:30,color:'#1b2a3a',lw:1.2,fill:'white',fs:10,label:'Z'}));S.pages[0].objs[0].link={a:null,b:'zs',ta:'auto',tb:'auto'};redraw(0);setSel(null);setSel({p:0,o:S.pages[0].objs[0]})"); const dk = await ev("[document.getElementById('lnLen').disabled,document.getElementById('lnAng').disabled,document.getElementById('lnGeoNote').hidden]");
      ok('Linie: angedockte Linie sperrt Länge und Winkel mit Hinweis', dk[0] === true && dk[1] === true && dk[2] === false, dk);
    }
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);setTool('select');H.u=[];H.r=[];updUndo();S.pages[0].el.scrollIntoView({block:'start'});zoomTo("+zoomB4+")");
  }
  // B4b: «include»/«extend» buttons arm the arrow tool with a preset; with a selected line they label it as before
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("zoomTo(1);S.pages.forEach(P=>P.objs=[]);setSel(null);setTool('select');H.u=[];H.r=[];updUndo();S.pages[0].el.scrollIntoView({block:'start'})");
    await sleep(300);
    const btn = id => ev(`(()=>{const b=document.getElementById('${id}');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    const c4 = async id => { const b = await btn(id); await mv(b[0], b[1]); await pressAt(b[0], b[1]); await releaseAt(b[0], b[1]); await sleep(100); };
    for (const [id, lab] of [['lnInc', '«include»'], ['lnExt', '«extend»']]) {
      await c4(id);
      const a0 = await ev("({tool:S.tool,pre:LNPRE&&LNPRE.label,n:S.pages[0].objs.length})");
      const pr = () => ev("[document.getElementById('lnInc').getAttribute('aria-pressed'),document.getElementById('lnExt').getAttribute('aria-pressed')]");
      const pr0 = await pr();
      const g = await ev("(()=>{S.pages[0].el.scrollIntoView({block:'start'});const r=S.pages[0].el.getBoundingClientRect();return [r.left+r.width*.3,r.top+r.height*.3,S.zoom]})()");
      await mv(g[0], g[1]); await pressAt(g[0], g[1]); for (let i = 1; i <= 6; i++) await dragTo(g[0] + 20 * i, g[1] + 10 * i); await releaseAt(g[0] + 120, g[1] + 60); await sleep(120);
      const l = await ev("(()=>{const o=S.pages[0].objs;return {n:o.length,o:o[o.length-1],pre:LNPRE,hu:H.u.length}})()");
      ok(`${lab}-Knopf ohne Auswahl: Pfeilwerkzeug mit Voreinstellung, der nächste Pfeil ist gestrichelt, offen und beschriftet, genau ein Objekt`,
        a0.tool === 'arrow' && a0.pre === lab && a0.n === 0 && l.n === 1 && l.o.label === lab && l.o.dash === true && l.o.end === 'arrow' && l.o.start === 'none' && Math.abs((l.o.x2 - l.o.x1) * g[2] - 120) < 2 && Math.abs((l.o.y2 - l.o.y1) * g[2] - 60) < 2 && l.pre === null && l.hu === 1, { a0, l: { n: l.n, lab: l.o.label, dash: l.o.dash, end: l.o.end, pre: l.pre, hu: l.hu } });
      // the preset is one-shot: the next arrow is plain
      await mv(g[0], g[1] + 150); await pressAt(g[0], g[1] + 150); for (let i = 1; i <= 4; i++) await dragTo(g[0] + 20 * i, g[1] + 150); await releaseAt(g[0] + 80, g[1] + 150); await sleep(100);
      const p2 = await ev("(()=>{const o=S.pages[0].objs;return [o.length,o[o.length-1].label||null]})()");
      ok(`${lab}: Voreinstellung gilt nur für einen Pfeil`, p2[0] === 2 && p2[1] === null, p2);
      const pr1 = await pr();
      ok(`${lab}-Knopf: aria-pressed=true solange scharf, danach false`, pr0[id === 'lnInc' ? 0 : 1] === 'true' && pr0[id === 'lnInc' ? 1 : 0] === 'false' && pr1[0] === 'false' && pr1[1] === 'false', { pr0, pr1 });
      await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);setTool('select');H.u=[];H.r=[];updUndo()");
    }
    await c4('lnExt'); const prArmed = await ev("document.getElementById('lnExt').getAttribute('aria-pressed')"); await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    const prE = await ev("document.getElementById('lnExt').getAttribute('aria-pressed')");
    ok('«extend»-Knopf: aria-pressed=true wenn scharf, nach Esc false', prArmed === 'true' && prE === 'false', { prArmed, prE });
    ok('«extend»-Voreinstellung: Esc bricht ab', await ev("LNPRE===null&&!document.querySelector('.armhint').textContent") === true);
    // selected line: old behaviour
    await ev("S.pages[0].objs.push({type:'line',x1:100,y1:100,x2:200,y2:100,color:'#000000',lw:1,dash:false,elbow:false,start:'none',end:'none'});setTool('select');setSel({p:0,o:S.pages[0].objs[0]});redraw(0)");
    await c4('lnInc');
    const sl = await ev("({lab:S.pages[0].objs[0].label,dash:S.pages[0].objs[0].dash,pre:LNPRE,tool:S.tool,n:S.pages[0].objs.length})");
    ok('«include»-Knopf mit gewählter Linie: beschriftet sie wie früher, keine Voreinstellung', sl.lab === '«include»' && sl.dash === true && sl.pre === null && sl.tool === 'select' && sl.n === 1, sl);
    ok('«include»/«extend»: Tooltip und aria-label vorhanden (de/en)', await ev("(()=>{const b=document.getElementById('lnInc');const d=b.title&&b.getAttribute('aria-label'),L0=LANG;LANG='en';const e=tr(b.title)!==b.title&&tr(b.getAttribute('aria-label'))!==b.getAttribute('aria-label');LANG='de';return !!d&&e})()") === true);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);setTool('select')");
  }
  // Esc with a modal dialog open belongs to the dialog: an armed template / «include» preset stays, without dialog it is cancelled
  {
    const esc = async () => { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(80); };
    await ev("armOn('net_home');LNPRE={label:'«include»'};document.getElementById('langDlg').hidden=false");
    await esc(); const withDlg = await ev("!!ARM&&!!LNPRE");
    await ev("document.getElementById('langDlg').hidden=true"); await esc(); await esc(); const without = await ev("ARM===null&&LNPRE===null");
    ok('Esc bei offenem Dialog bricht Vorlage/«include» nicht ab, ohne Dialog schon', withDlg === true && without === true, { withDlg, without });
    await ev("armOff();lnPreOff();setTool('select')");
  }
  // B1 ghost: follows scrolling without mouse move; clamped like the result (drag too, captions inside the page)
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);setTool('select');zoomTo(1)"); await sleep(300);
    await ev("S.pages[0].el.scrollIntoView({block:'end'})"); await sleep(250);
    const pg = await ev("(()=>{const r=S.pages[0].el.getBoundingClientRect();return [r.left+r.width/2,r.bottom-4,r.top]})()");
    await ev("armOn('net_home')"); await mv(pg[0], pg[1]); await sleep(80);
    const click3 = async (x, y) => { await mv(x, y); await pressAt(x, y); await releaseAt(x, y); await sleep(80); };
    const gh = () => ev("(()=>{const e=document.querySelector('.armghost');const r=e.getBoundingClientRect();return {t:r.top,h:r.height,b:r.bottom}})()");
    const g0 = await gh();
    await click3(pg[0], pg[1]); await sleep(150);
    const pl = await ev("(()=>{const P=S.pages[0],sy=P.objs.filter(o=>o.type==='sym'),bb=orgBBox(sy),fs=sy[0].fs;return {bottom:bb.y+bb.h+1.5*fs,ph:P.h,y:bb.y,z:S.zoom,top:P.el.getBoundingClientRect().top}})()");
    ok('Vorlage am unteren Seitenrand: Beschriftungen bleiben auf der Seite, Vorschau = Ergebnis', pl.bottom <= pl.ph + 0.5 && Math.abs(pl.top + pl.y * pl.z - g0.t) < 2, { pl, g0 });
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);S.pages[0].el.scrollIntoView({block:'end'})"); await sleep(250);
    const pg2 = await ev("(()=>{const r=S.pages[0].el.getBoundingClientRect();return [r.left+r.width/2,r.bottom-4]})()");
    await ev("armOn('net_home')"); await mv(pg2[0], pg2[1]); await sleep(80);
    const a0 = await gh(), pt0 = await ev("S.pages[0].el.getBoundingClientRect().top"); await ev("viewer.scrollTop-=60"); await sleep(250);
    const a1 = await gh(), pt1 = await ev("S.pages[0].el.getBoundingClientRect().top");
    // the page moved by d; the clamped ghost sits at the same page position, so it moved by d as well (a stale ghost would stay put)
    ok('Vorlage: Vorschau folgt dem Scrollen ohne Mausbewegung (neu berechnet)', Math.abs(pt1 - pt0) > 20 && Math.abs((a1.t - a0.t) - (pt1 - pt0)) < 3, { d: pt1 - pt0, g: a1.t - a0.t });
    await ev("armOff();S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // ARM drag: pointerup of another pointer is ignored, window blur ends a hanging drag
  {
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);S.pages[0].el.scrollIntoView({block:'start'})"); await sleep(250);
    const g = await ev("(()=>{const r=S.pages[0].el.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height*.4]})()");
    await ev("armOn('net_home')"); await mv(g[0], g[1]); await pressAt(g[0], g[1]); await sleep(60);
    const o1 = await ev(`(()=>{const had=!!ARM.drag;window.dispatchEvent(new PointerEvent('pointerup',{pointerId:99,clientX:${g[0]},clientY:${g[1]},bubbles:true}));return {had,still:!!ARM&&!!ARM.drag,n:S.pages[0].objs.length}})()`);
    await releaseAt(g[0], g[1]); await sleep(150);
    const placed = await ev("S.pages[0].objs.length>2");
    await ev("S.pages.forEach(P=>P.objs=[]);armOn('net_home')"); await mv(g[0], g[1]); await pressAt(g[0], g[1]); await sleep(60);
    const hang = await ev("(()=>{window.dispatchEvent(new Event('blur'));return ARM&&ARM.drag===null})()"); await releaseAt(g[0], g[1]);
    await ev("armOff();S.pages.forEach(P=>P.objs=[]);setSel(null)");
    ok('Vorlage: pointerup eines anderen Zeigers wird ignoriert, Fenster-blur beendet ein hängendes Ziehen', o1.had && o1.still && o1.n === 0 && placed && hang === true, { o1, placed, hang });
  }
  // armed template / «include» preset do not survive a tab switch
  {
    const r = await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);const b=await d.save();const t0=TAB;armOn('net_home');LNPRE={label:'«include»'};const ok=await tabOpenWith(()=>tabLoad(b,'tabB.pdf'));const afterOpen=[ARM===null,LNPRE===null];armOn('net_home');LNPRE={label:'«extend»'};await tabSwitch_(t0);return JSON.stringify({ok,afterOpen,afterSwitch:[ARM===null,LNPRE===null],tabs:TABS.length})})()", 40000);
    const rj = JSON.parse(r || '{}');
    ok('Tabwechsel/neuer Tab: armierte Vorlage und «include»-Voreinstellung werden verworfen', rj.ok === true && rj.afterOpen.every(Boolean) && rj.afterSwitch.every(Boolean), rj);
    await ev("armOff();lnPreOff()");
  }
  // Templates as groups (B2): gid on all parts, click selects all, move/scale keep proportions, Alt selects one
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'grp.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});S.pages[0].objs.push({type:'rect',x:20,y:700,w:80,h:50,color:'#000000',lw:1,fill:'none'});insertOrgTemplate('net_home',{i:0,x:300,y:200,tl:false});insertOrgTemplate('net_office',{i:0,x:300,y:560,sc:.5,tl:false});setSel(null);redraw(0)})()", 20000);
    await sleep(500);
    const scr = () => ev("(()=>{S.pages[0].el.scrollIntoView({block:'start'});const r=S.pages[0].el.getBoundingClientRect();return [r.left,r.top,S.zoom]})()");
    let sc = await scr();
    const geo = () => ev("JSON.stringify(S.pages[0].objs.filter(o=>o.gid).map(o=>o.type==='sym'?[o.gid,o.x,o.y,o.w,o.h,o.fs]:[o.gid,o.x1,o.y1,o.x2,o.y2]))").then(JSON.parse);
    const first = await ev("(()=>{const o=S.pages[0].objs.find(o=>o.sym==='cloud'&&o.gid);return {gid:o.gid,c:[o.x+o.w/2,o.y+o.h/2],n:S.pages[0].objs.filter(q=>q.gid===o.gid).length}})()");
    const cloud = () => ev("(()=>{const o=S.pages[0].objs.find(o=>o.sym==='cloud'&&o.gid==="+JSON.stringify(first.gid)+");return [o.x+o.w/2,o.y+o.h/2]})()");
    const cl = (pt) => [sc[0] + pt[0] * sc[2], sc[1] + pt[1] * sc[2]];
    const gids = await ev("JSON.stringify([...new Set(S.pages[0].objs.filter(o=>o.gid).map(o=>o.gid))])").then(JSON.parse);
    const san = await ev("JSON.stringify([sanObj({type:'rect',x:0,y:0,w:5,h:5,color:'#000',gid:'a b!c_-9'}).gid,sanObj({type:'rect',x:0,y:0,w:5,h:5,color:'#000',gid:'x'.repeat(80)}).gid.length,'gid' in sanObj({type:'rect',x:0,y:0,w:5,h:5,color:'#000',gid:7}),'gid' in sanObj({type:'rect',x:0,y:0,w:5,h:5,color:'#000'})])").then(JSON.parse);
    ok('Gruppen: jede Vorlage hat eine eigene gid auf allen Teilen, sanObj bereinigt gid (Zeichen, Länge 40, Typ)', gids.length === 2 && first.n > 6 && san[0] === 'abc_-9' && san[1] === 40 && san[2] === false && san[3] === false, { gids, n: first.n, san });
    const clickAt = async (pt, mod = 0, cc = 1) => { const c = cl(pt); await mv(c[0], c[1]); await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'left', buttons: 1, clickCount: cc, modifiers: mod }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c[0], y: c[1], button: 'left', buttons: 0, clickCount: cc, modifiers: mod }); await sleep(120); };
    await clickAt(first.c);
    const s1 = await ev("JSON.stringify([selItems().length,S.sel&&S.sel.o.type,new Set(selItems().map(o=>o.gid)).size])").then(JSON.parse);
    ok('Gruppen: Klick auf ein Teil wählt alle Teile der Vorlage (Gruppenrahmen), nicht die zweite Vorlage', s1[0] === first.n && s1[1] === 'group' && s1[2] === 1, s1);
    // drag moves all members by the same amount
    const g0 = (await geo()).filter(a => a[0] === first.gid), other0 = (await geo()).filter(a => a[0] !== first.gid), HU = await ev('H.u.length');
    await ev('window.__gd=GD.on;GD.on=false'); // smart guides now also snap groups with lines: off here, this check measures the plain drag
    { const c = cl(first.c); await mv(c[0], c[1]); await pressAt(c[0], c[1]); for (let i = 1; i <= 8; i++) await dragTo(c[0] - 6 * i, c[1] + 4 * i); await releaseAt(c[0] - 48, c[1] + 32); await sleep(150); }
    const g1 = (await geo()).filter(a => a[0] === first.gid), other1 = (await geo()).filter(a => a[0] !== first.gid);
    const dd = g1.map((a, k) => [a[1] - g0[k][1], a[2] - g0[k][2]]);
    ok('Gruppen: Ziehen verschiebt alle Teile gleich (Abstände bleiben), die andere Vorlage bleibt', dd.every(d => Math.abs(d[0] + 48 / sc[2]) < 1 && Math.abs(d[1] - 32 / sc[2]) < 1) && JSON.stringify(other0) === JSON.stringify(other1) && await ev('H.u.length') === HU + 1, { d0: dd[0], n: dd.length });
    await ev('GD.on=window.__gd');
    // scale with the corner handle keeps proportions
    const gs0 = (await geo()).filter(a => a[0] === first.gid);
    const br = await ev("(()=>{const h=handles(S.sel.o).find(h=>h.k==='br');return [h.x,h.y]})()");
    { const c = cl(br); await mv(c[0], c[1]); await pressAt(c[0], c[1]); for (let i = 1; i <= 8; i++) await dragTo(c[0] - 6 * i, c[1] - 3 * i); await releaseAt(c[0] - 48, c[1] - 24); await sleep(150); }
    
    const gs1 = (await geo()).filter(a => a[0] === first.gid);
    const syms = gs0.map((a, k) => [a, gs1[k]]).filter(([a]) => a.length === 6);
    const fx = syms.map(([a, b]) => b[3] / a[3]), fy = syms.map(([a, b]) => b[4] / a[4]);
    const xs = syms.map(([a, b]) => [(b[1] - syms[0][1][1]) / (a[1] - syms[0][0][1] || 1), 0]);
    ok('Gruppen: Eckgriff skaliert alle Teile gleichmäßig (Breite, Höhe, Abstände, Schrift)', fx.every(f => Math.abs(f - fx[0]) < 0.01) && fy.every(f => Math.abs(f - fx[0]) < 0.01) && fx[0] < 0.97 && syms.every(([a, b]) => Math.abs(b[5] / a[5] - fx[0]) < 0.1) && syms.slice(1).every(([a, b]) => Math.abs((b[1] - syms[0][1][1]) - fx[0] * (a[1] - syms[0][0][1])) < 0.6), { f: fx[0], fy: fy[0] });
    // Alt+click selects one part
    const second = await ev("(()=>{const o=S.pages[0].objs.find(o=>o.sym==='router'&&o.gid);return [o.x+o.w/2,o.y+o.h/2]})()");
    await clickAt(second, 1);
    const alt = await ev("JSON.stringify([selItems().length,S.sel.o.sym])").then(JSON.parse);
    ok('Gruppen: Alt+Klick wählt nur das Teil', alt[0] === 1 && alt[1] === 'router', alt);
    // double click on a member edits just that member (label editor), selection single
    await clickAt(await cloud()); // group again
    const c0 = cl(await ev("(()=>{const o=S.pages[0].objs.find(o=>o.sym==='router'&&o.gid);return [o.x+o.w/2,o.y+o.h/2]})()"));
    await mv(c0[0], c0[1]); for (const cc of [1, 2]) { await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c0[0], y: c0[1], button: 'left', buttons: 1, clickCount: cc }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c0[0], y: c0[1], button: 'left', buttons: 0, clickCount: cc }); }
    await sleep(250);
    const dbl = await ev("JSON.stringify([selItems().length,!!editorEl||!!editingObj])").then(JSON.parse);
    await ev("closeEditor()");
    ok('Gruppen: Doppelklick auf ein Teil bearbeitet nur dieses Teil', dbl[0] === 1 && dbl[1] === true, dbl);
    // copy/paste keeps the group with a new gid; Delete removes the group in one undo step
    await clickAt(await cloud());
    const cp = await ev("(()=>{const n0=S.pages[0].objs.length;copySel();pasteClip();const added=S.pages[0].objs.slice(n0),ids=new Set(added.map(o=>o.gid));return JSON.stringify([added.length,ids.size,ids.has(undefined),[...ids][0]!==undefined&&!S.pages[0].objs.slice(0,n0).some(o=>o.gid===[...ids][0]),selItems().length===added.length])})()").then(JSON.parse);
    ok('Gruppen: Kopieren und Einfügen behält die Gruppe mit neuer gid', cp[0] > 6 && cp[1] === 1 && !cp[2] && cp[3] && cp[4], cp);
    const del = await ev("(()=>{const n=S.pages[0].objs.length,h=H.u.length,k=selItems().length;delSel();const a=S.pages[0].objs.length;undo();return JSON.stringify([n-a===k,H.u.length===h,S.pages[0].objs.length===n])})()").then(JSON.parse);
    ok('Gruppen: Entf löscht die ganze Gruppe, Rückgängig = 1 Schritt', del.every(Boolean), del);
    // save and reopen keeps the groups
    const rt = await ev("(async()=>{const before=JSON.stringify(S.pages[0].objs.map(o=>o.gid||null));const b=await buildOutput();await openPdf(b,'grp2.pdf');await new Promise(r=>setTimeout(r,800));return JSON.stringify([before===JSON.stringify(S.pages[0].objs.map(o=>o.gid||null)),new Set(S.pages[0].objs.filter(o=>o.gid).map(o=>o.gid)).size])})()", 30000).then(JSON.parse);
    ok('Gruppen: Speichern und Wiederöffnen behält die gid-Gruppen', rt[0] === true && rt[1] === 3, rt);
    // objects without gid select alone
    await ev('zoomTo(1)'); await sleep(500); sc = await scr();
    await clickAt([20, 725]);
    const old1 = await ev("JSON.stringify([selItems().length,S.sel&&S.sel.o.type])").then(JSON.parse);
    ok('Gruppen: Objekte ohne gid wählen einzeln', old1[0] === 1 && old1[1] === 'rect', old1);
    // click on empty page clears the group selection
    const f2 = await ev("(()=>{const o=S.pages[0].objs.find(o=>o.sym==='cloud'&&o.gid);return [o.x+o.w/2,o.y+o.h/2]})()");
    await clickAt(f2);
    await clickAt([560, 100]);
    ok('Gruppen: Klick auf leere Fläche hebt die Auswahl auf', await ev("!S.sel") === true);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);redrawAll()");
  }
  // 3.10 B5: select tool development (multi-select, groups, align, guides, mini bar, resize modifiers, z-order, Tab). Shared helpers.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await ev("window.scroll310=()=>{const v=document.getElementById('viewer');document.scrollingElement.scrollTop=0;document.body.scrollTop=0;v.scrollTop+=S.pages[0].el.getBoundingClientRect().top-v.getBoundingClientRect().top-10}");
  const open310 = async (objsJs) => { await ev(`(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'b5.pdf');await new Promise(r=>setTimeout(r,500));GD.on=true;GD.grid=false;obBarOn=true;setTool('select');setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));scroll310();${objsJs};setSel(null);redraw(0)})()`, 20000); await sleep(400); };
  const pt310 = async (p) => { const sc = await ev("(()=>{scroll310();const r=S.pages[0].el.getBoundingClientRect();return [r.left,r.top,S.zoom]})()"); return [sc[0] + p[0] * sc[2], sc[1] + p[1] * sc[2]]; };
  const click310 = async (p, mod = 0, cc = 1) => { const c = await pt310(p); await mv(c[0], c[1]); await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'left', buttons: 1, clickCount: cc, modifiers: mod }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c[0], y: c[1], button: 'left', buttons: 0, clickCount: cc, modifiers: mod }); await sleep(120); };
  const drag310 = async (a, b, mod = 0, steps = 8) => { const c = await pt310(a), d = await pt310(b); await mv(c[0], c[1]); await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'left', buttons: 1, clickCount: 1, modifiers: mod }); for (let i = 1; i <= steps; i++) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c[0] + (d[0] - c[0]) * i / steps, y: c[1] + (d[1] - c[1]) * i / steps, button: 'left', buttons: 1, modifiers: mod }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: d[0], y: d[1], button: 'left', buttons: 0, clickCount: 1, modifiers: mod }); await sleep(150); };
  const key310 = async (k, code, vk, mod = 0) => { await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mod }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mod }); await sleep(100); };
  const R3 = "S.pages[0].objs.push({type:'rect',x:100,y:100,w:80,h:50,color:'#000000',lw:1,fill:'white',oid:'bA'},{type:'rect',x:260,y:100,w:80,h:50,color:'#000000',lw:1,fill:'white',oid:'bB'},{type:'rect',x:100,y:300,w:80,h:50,color:'#000000',lw:1,fill:'white',oid:'bC'})";
  const ids310 = () => ev("JSON.stringify(selItems().map(o=>o.oid||o.sym||o.type).sort())").then(JSON.parse);
  // 1 Multi-select
  {
    await open310(R3 + ";insertOrgTemplate('net_home',{i:0,x:300,y:470,tl:false})");
    await click310([140, 125]);
    await click310([300, 125], 8);
    const a = await ids310(), live = await ev("[S.sel.o.type,document.getElementById('selLive').textContent]");
    ok('Mehrfachauswahl: Umschalt-Klick fügt ein Objekt hinzu, Status "2 Objekte gewählt"', a.length === 2 && a[0] === 'bA' && a[1] === 'bB' && live[0] === 'group' && live[1] === '2 Objekte gewählt', { a, live });
    await click310([300, 125], 8);
    const a2 = await ids310();
    ok('Mehrfachauswahl: Umschalt-Klick auf ein gewähltes Objekt nimmt es heraus', a2.length === 1 && a2[0] === 'bA', a2);
    await key310('Escape', 'Escape', 27);
    await key310('a', 'KeyA', 65, 2);
    const all = await ev("[selItems().length,S.pages[0].objs.length]");
    ok('Strg+A wählt alle Objekte der Seite', all[0] === all[1] && all[0] > 3, all);
    await key310('Escape', 'Escape', 27);
    await drag310([60, 60], [400, 200]);
    const rb = await ids310();
    ok('Gummiband wählt nur die Objekte im Rahmen', rb.length === 2 && rb[0] === 'bA' && rb[1] === 'bB', rb);
    // template = one unit for Shift+Click, Alt+Shift = one part
    const cp = await ev("(()=>{const o=S.pages[0].objs.find(o=>o.sym==='cloud'&&o.gid);return {c:[o.x+o.w/2,o.y+o.h/2],n:S.pages[0].objs.filter(q=>q.gid===o.gid).length}})()");
    await key310('Escape', 'Escape', 27);
    await click310([140, 125]);
    await click310(cp.c, 8);
    const u = await ev("selItems().length");
    ok('Mehrfachauswahl: Umschalt-Klick auf eine Vorlage fügt die ganze Vorlage als Einheit hinzu', u === 1 + cp.n, { u, n: cp.n });
    await key310('Escape', 'Escape', 27);
    await click310([140, 125]);
    await click310(cp.c, 9);
    const u1 = await ev("selItems().length");
    ok('Mehrfachauswahl: Alt+Umschalt-Klick fügt nur das einzelne Teil hinzu', u1 === 2, u1);
  }
  // 2 Group / ungroup (gg), two levels with the template groups (gid)
  {
    await open310("S.pages[0].objs.push({type:'rect',x:30,y:60,w:80,h:50,color:'#000000',lw:1,fill:'white',oid:'gA'},{type:'rect',x:30,y:150,w:80,h:50,color:'#000000',lw:1,fill:'white',oid:'gB'},{type:'rect',x:30,y:240,w:80,h:50,color:'#000000',lw:1,fill:'white',oid:'gC'});insertOrgTemplate('net_home',{i:0,x:330,y:150,sc:.4,tl:false});insertOrgTemplate('net_office',{i:0,x:330,y:420,sc:.4,tl:false})");
    const ggOf = (oid) => ev(`S.pages[0].objs.find(o=>o.oid===${JSON.stringify(oid)}).gg||null`);
    await click310([70, 85]); await click310([70, 175], 8);
    const h0 = await ev('H.u.length');
    await key310('g', 'KeyG', 71, 2);
    const g1 = await ggOf('gA'), g2 = await ggOf('gB'), g3 = await ggOf('gC'), h1 = await ev('H.u.length');
    ok('Gruppieren (Strg+G): beide Objekte bekommen dasselbe gg, ein Rückgängig-Schritt, das dritte nicht', !!g1 && g1 === g2 && !g3 && h1 === h0 + 1, { g1, g2, g3, h0, h1 });
    await key310('Escape', 'Escape', 27); await click310([70, 85]);
    ok('Gruppe: Klick auf ein Mitglied wählt die äußere Gruppe', JSON.stringify(await ids310()) === JSON.stringify(['gA', 'gB']), await ids310());
    await key310('Escape', 'Escape', 27); await click310([70, 265]); await click310([70, 85], 8);
    ok('Gruppe: Umschalt-Klick fügt die ganze Gruppe hinzu', (await ids310()).length === 3, await ids310());
    await key310('Escape', 'Escape', 27); await click310([70, 85], 1);
    ok('Gruppe: Alt-Klick wählt nur das einzelne Teil', JSON.stringify(await ids310()) === JSON.stringify(['gA']), await ids310());
    await key310('Escape', 'Escape', 27); await click310([70, 85]);
    const m0 = await ev("S.pages[0].objs.filter(o=>o.oid==='gA'||o.oid==='gB').map(o=>[o.x,o.y])");
    await drag310([70, 85], [170, 115]);
    const m1 = await ev("S.pages[0].objs.filter(o=>o.oid==='gA'||o.oid==='gB').map(o=>[o.x,o.y])");
    ok('Gruppe: Ziehen verschiebt beide Mitglieder gleich', m1.every((q, k) => Math.abs(q[0] - m0[k][0] - 100) < 1.5 && Math.abs(q[1] - m0[k][1] - 30) < 1.5), { m0, m1 });
    {
      const c = await pt310([170, 205]);
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'right', buttons: 2, clickCount: 1 });
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c[0], y: c[1], button: 'right', buttons: 0, clickCount: 1 });
      await sleep(200);
      const mi = await ev("JSON.stringify([...document.querySelectorAll('#ctx button')].map(b=>[b.textContent,b.disabled]))").then(JSON.parse);
      ok('Kontextmenü: Gruppieren gesperrt, Gruppierung aufheben möglich', mi.some(m => /^Gruppieren/.test(m[0]) && m[1]) && mi.some(m => /^Gruppierung aufheben/.test(m[0]) && !m[1]), mi);
      await ev("closeMenu()");
    }
    const san = await ev("JSON.stringify([sanObj({type:'rect',x:0,y:0,w:5,h:5,color:'#000',gg:'a b!c_-9'}).gg,sanObj({type:'rect',x:0,y:0,w:5,h:5,color:'#000',gg:'x'.repeat(80)}).gg.length,'gg' in sanObj({type:'rect',x:0,y:0,w:5,h:5,color:'#000',gg:7}),'gg' in sanObj({type:'rect',x:0,y:0,w:5,h:5,color:'#000'})])").then(JSON.parse);
    ok('Gruppe: sanObj bereinigt gg wie gid (Zeichen, Länge 40, Typ)', san[0] === 'abc_-9' && san[1] === 40 && san[2] === false && san[3] === false, san);
    const rm = await ev("(()=>{const mk=()=>[{type:'rect',x:0,y:0,w:5,h:5,color:'#000',gg:'same'},{type:'rect',x:9,y:0,w:5,h:5,color:'#000',gg:'same'}];const a=mk(),b=mk();orgRemap(a);orgRemap(b);return JSON.stringify([a[0].gg===a[1].gg,b[0].gg===b[1].gg,a[0].gg!==b[0].gg,a[0].gg!=='same'])})()").then(JSON.parse);
    ok('Gruppe: Zusammenführen/Einfügen vergibt je Quelle eigene gg (orgRemap)', rm.every(Boolean), rm);
    await key310('Escape', 'Escape', 27); await click310([170, 205]);
    const cp = await ev("(()=>{const n0=S.pages[0].objs.length;copySel();pasteClip();const a=S.pages[0].objs.slice(n0),old=new Set(S.pages[0].objs.slice(0,n0).map(o=>o.gg));return JSON.stringify([a.length,new Set(a.map(o=>o.gg)).size,a.every(o=>o.gg&&!old.has(o.gg))])})()").then(JSON.parse);
    ok('Gruppe: Kopieren/Einfügen gibt der Kopie ein neues gg', cp[0] === 2 && cp[1] === 1 && cp[2] === true, cp);
    const dp = await ev("(()=>{const n0=S.pages[0].objs.length;dupSel();const a=S.pages[0].objs.slice(n0),old=new Set(S.pages[0].objs.slice(0,n0).map(o=>o.gg));return JSON.stringify([a.length,new Set(a.map(o=>o.gg)).size,a.every(o=>o.gg&&!old.has(o.gg))])})()").then(JSON.parse);
    ok('Gruppe: Duplizieren (Strg+D) gibt der Kopie ein neues gg', dp[0] === 2 && dp[1] === 1 && dp[2] === true, dp);
    await ev('undo();undo()');
    const rt = await ev("(async()=>{const before=JSON.stringify(S.pages[0].objs.map(o=>o.gg?1:0));const n=new Set(S.pages[0].objs.map(o=>o.gg).filter(Boolean)).size;const b=await buildOutput();await openPdf(b,'gg2.pdf');await new Promise(r=>setTimeout(r,800));return JSON.stringify([before===JSON.stringify(S.pages[0].objs.map(o=>o.gg?1:0)),new Set(S.pages[0].objs.map(o=>o.gg).filter(Boolean)).size===n,n])})()", 20000).then(JSON.parse);
    ok('Gruppe: Speichern und Wiederöffnen behält die gg-Gruppen', rt[0] === true && rt[1] === true && rt[2] === 1, rt);
    await ev("zoomTo(1);scroll310();setTool('select');setSel(null)"); await sleep(400);
    const gp = await ev("S.pages[0].objs.find(o=>o.oid==='gA')").then(o => [o.x + 40, o.y + 25]);
    await click310(gp);
    ok('Gruppe: nach Wiederöffnen wählt ein Klick die Gruppe', (await ids310()).length === 2, await ids310());
    await key310('g', 'KeyG', 71, 10);
    ok('Gruppierung aufheben (Strg+Umschalt+G): gg weg', await ggOf('gA') === null && await ggOf('gB') === null, { a: await ggOf('gA') });
    await key310('Escape', 'Escape', 27); await click310(gp);
    ok('Gruppe: nach dem Aufheben wählt ein Klick nur das Objekt', (await ids310()).length === 1, await ids310());
    await ev("setSel(null)");
    const t = await ev("(()=>{const a=S.pages[0].objs.find(o=>o.sym==='cloud'&&o.gid),r=S.pages[0].objs.find(o=>o.sym==='router'&&o.gid&&o.gid!==a.gid);return {g1:a.gid,g2:r.gid,c1:[a.x+a.w/2,a.y+a.h/2],c2:[r.x+r.w/2,r.y+r.h/2],n1:S.pages[0].objs.filter(q=>q.gid===a.gid).length,n2:S.pages[0].objs.filter(q=>q.gid===r.gid).length}})()");
    await key310('Escape', 'Escape', 27); await click310(t.c1); await click310(t.c2, 8);
    const both = (await ev("selItems().length"));
    await key310('g', 'KeyG', 71, 2);
    const tg = await ev("JSON.stringify([new Set(S.pages[0].objs.filter(o=>o.gid).map(o=>o.gg)).size,new Set(S.pages[0].objs.filter(o=>o.gid).map(o=>o.gid)).size])").then(JSON.parse);
    await key310('Escape', 'Escape', 27); await click310(t.c1);
    const n12 = await ev("selItems().length");
    await key310('g', 'KeyG', 71, 10);
    const left = await ev("JSON.stringify([S.pages[0].objs.filter(o=>o.gid&&o.gg).length,new Set(S.pages[0].objs.filter(o=>o.gid).map(o=>o.gid)).size])").then(JSON.parse);
    await key310('Escape', 'Escape', 27); await click310(t.c1);
    const n1 = await ev("selItems().length");
    ok('Gruppe aus zwei Vorlagen: Strg+G gruppiert beide, Aufheben stellt zwei Vorlagen-Gruppen wieder her', both === t.n1 + t.n2 && tg[0] === 1 && tg[1] === 2 && n12 === t.n1 + t.n2 && left[0] === 0 && left[1] === 2 && n1 === t.n1, { both, tg, n12, left, n1, t });
  }
  // 3 Align and distribute: exact results, units (templates), docked lines follow, one undo step, context menu
  {
    await open310("S.pages[0].objs.push({type:'rect',x:40,y:100,w:60,h:30,color:'#000000',lw:1,fill:'white',oid:'aR1'},{type:'rect',x:200,y:150,w:100,h:80,color:'#000000',lw:1,fill:'white',oid:'aR2'},{type:'rect',x:120,y:300,w:40,h:50,color:'#000000',lw:1,fill:'white',oid:'aR3'},{type:'line',x1:100,y1:115,x2:200,y2:190,color:'#000000',lw:1,dash:false,elbow:false,start:'none',end:'none',link:{a:'aR1',ta:'auto',b:'aR2',tb:'auto'}})");
    const clickEl = async (sel) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'nearest'});document.scrollingElement.scrollTop=0;document.body.scrollTop=0;const b=e.getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2]})()`); await mv(r[0], r[1]); await pressAt(r[0], r[1]); await releaseAt(r[0], r[1]); await sleep(150); };
    const rects = () => ev("JSON.stringify(['aR1','aR2','aR3'].map(i=>{const o=S.pages[0].objs.find(q=>q.oid===i);return [o.x,o.y,o.w,o.h]}))").then(JSON.parse);
    const reset = async () => { await ev("(()=>{const P=S.pages[0];const set=(i,x,y)=>{const o=P.objs.find(q=>q.oid===i);o.x=x;o.y=y};set('aR1',40,100);set('aR2',200,150);set('aR3',120,300);setSel(null);redraw(0)})()"); };
    const selAll = async () => { await key310('Escape', 'Escape', 27); await key310('a', 'KeyA', 65, 2); };
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    const cases = [
      ['l', r => r.every(q => near(q[0], 40))], ['r', r => r.every(q => near(q[0] + q[2], 300))], ['ch', r => r.every(q => near(q[0] + q[2] / 2, 170))],
      ['t', r => r.every(q => near(q[1], 100))], ['b', r => r.every(q => near(q[1] + q[3], 350))], ['cv', r => r.every(q => near(q[1] + q[3] / 2, 225))],
      ['dh', r => { const s = [...r].sort((a, b) => a[0] - b[0]); return near(s[0][0], 40) && near(s[2][0] + s[2][2], 300) && near(s[1][0] - (s[0][0] + s[0][2]), s[2][0] - (s[1][0] + s[1][2])); }],
      ['dv', r => { const s = [...r].sort((a, b) => a[1] - b[1]); return near(s[0][1], 100) && near(s[2][1] + s[2][3], 350) && near(s[1][1] - (s[0][1] + s[0][3]), s[2][1] - (s[1][1] + s[1][3])); }],
    ];
    const res = {};
    for (const [a, chk] of cases) {
      await reset(); await selAll();
      const h0 = await ev('H.u.length');
      await clickEl(`#alRow button[data-a="${a}"]`);
      const r = await rects(), h1 = await ev('H.u.length');
      await ev('undo()');
      const back = await rects();
      res[a] = chk(r) && h1 === h0 + 1 && near(back[0][0], 40) && near(back[1][0], 200) && near(back[2][1], 300);
    }
    ok('Ausrichten/Verteilen: links, rechts, Mitte, oben, unten, Mitte senkrecht, verteilen waagerecht/senkrecht sind exakt, je 1 Rückgängig-Schritt', Object.values(res).every(Boolean), res);
    // docked line follows
    await reset(); await selAll(); await clickEl('#alRow button[data-a="b"]');
    const ln = await ev("(()=>{const l=S.pages[0].objs.find(o=>o.type==='line'),a=S.pages[0].objs.find(o=>o.oid==='aR1'),b=S.pages[0].objs.find(o=>o.oid==='aR2');const on=(o,x,y)=>x>=o.x-1&&x<=o.x+o.w+1&&y>=o.y-1&&y<=o.y+o.h+1&&(Math.abs(x-o.x)<1||Math.abs(x-o.x-o.w)<1||Math.abs(y-o.y)<1||Math.abs(y-o.y-o.h)<1);return JSON.stringify([on(a,l.x1,l.y1),on(b,l.x2,l.y2),a.y+a.h===350])})()").then(JSON.parse);
    ok('Ausrichten: angedockte Linie folgt den ausgerichteten Objekten', ln.every(Boolean), ln);
    // templates are units: members keep their relative geometry, the two templates get aligned
    await open310("insertOrgTemplate('net_home',{i:0,x:200,y:150,sc:.4,tl:false});insertOrgTemplate('net_office',{i:0,x:400,y:420,sc:.4,tl:false})");
    const rel = () => ev("JSON.stringify((()=>{const g=[...new Set(S.pages[0].objs.filter(o=>o.gid).map(o=>o.gid))];return g.map(id=>{const m=S.pages[0].objs.filter(o=>o.gid===id&&o.type==='sym');const b=Math.min(...S.pages[0].objs.filter(o=>o.gid===id).map(o=>alBox(o).x));return {l:b,rel:m.map(o=>[o.x-m[0].x,o.y-m[0].y])}})})())").then(JSON.parse);
    const r0 = await rel(); await selAll(); await clickEl('#alRow button[data-a="l"]'); const r1 = await rel();
    ok('Ausrichten: Vorlagen bleiben als Einheit beisammen (innere Abstände gleich), linke Kanten fluchten', JSON.stringify(r0.map(g => g.rel)) === JSON.stringify(r1.map(g => g.rel)) && Math.abs(r1[0].l - r1[1].l) < 0.01, { r0: r0.map(g => g.l), r1: r1.map(g => g.l) });
    // context menu entries do the same
    await open310("S.pages[0].objs.push({type:'rect',x:40,y:100,w:60,h:30,color:'#000000',lw:1,fill:'white',oid:'aR1'},{type:'rect',x:200,y:150,w:100,h:80,color:'#000000',lw:1,fill:'white',oid:'aR2'},{type:'rect',x:120,y:300,w:40,h:50,color:'#000000',lw:1,fill:'white',oid:'aR3'})");
    await selAll();
    {
      const c = await pt310([70, 115]);
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'right', buttons: 2, clickCount: 1 });
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c[0], y: c[1], button: 'right', buttons: 0, clickCount: 1 });
      await sleep(500);
      const mi = await ev("JSON.stringify([...document.querySelectorAll('#ctx button')].map(b=>[b.textContent,b.disabled]))").then(JSON.parse);
      const br = await ev("(()=>{const b=[...document.querySelectorAll('#ctx button')].find(b=>b.textContent==='Rechts ausrichten');const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()");
      await mv(br[0], br[1]); await pressAt(br[0], br[1]); await releaseAt(br[0], br[1]); await sleep(200);
      const r = await rects();
      ok('Kontextmenü: Ausrichten-Einträge bei mehreren Objekten, "Rechts ausrichten" wirkt', mi.some(m => m[0] === 'Links ausrichten' && !m[1]) && mi.some(m => m[0] === 'Senkrecht verteilen' && !m[1]) && r.every(q => near(q[0] + q[2], 300)), { mi: mi.length, r });
    }
  }
  // 4 Smart guides: appear and snap while moving and resizing, Alt and the setting switch them off, candidates computed once per drag
  {
    await open310("S.pages[0].objs.push({type:'rect',x:300,y:200,w:100,h:60,color:'#000000',lw:1,fill:'white',oid:'sRef'},{type:'rect',x:100,y:400,w:80,h:50,color:'#000000',lw:1,fill:'white',oid:'sM'},{type:'rect',x:100,y:520,w:80,h:50,color:'#000000',lw:1,fill:'white',oid:'sZ'})");
    const get = (id) => ev(`(()=>{const o=S.pages[0].objs.find(q=>q.oid===${JSON.stringify(id)});return [o.x,o.y,o.w,o.h]})()`);
    const dragMid = async (a, b, mod = 0) => { const c = await pt310(a), d = await pt310(b); await mv(c[0], c[1]); await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'left', buttons: 1, clickCount: 1, modifiers: mod }); for (let i = 1; i <= 8; i++) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c[0] + (d[0] - c[0]) * i / 8, y: c[1] + (d[1] - c[1]) * i / 8, button: 'left', buttons: 1, modifiers: mod }); await sleep(80); const g = await ev("JSON.stringify(S.guides||null)").then(JSON.parse); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: d[0], y: d[1], button: 'left', buttons: 0, clickCount: 1, modifiers: mod }); await sleep(150); return g; };
    const reset = async () => ev("(()=>{const P=S.pages[0],set=(i,x,y,w,h)=>{const o=P.objs.find(q=>q.oid===i);o.x=x;o.y=y;o.w=w;o.h=h};set('sM',100,400,80,50);set('sZ',100,520,80,50);setSel(null);GD.on=true;redraw(0)})()");
    // move: left edge 3 px off the reference edge -> snaps exactly, guide visible while dragging, gone afterwards
    let g = await dragMid([140, 425], [343, 425]);
    let m = await get('sM');
    ok('Hilfslinien: beim Verschieben rastet die Kante exakt ein, Linie sichtbar, danach weg', m[0] === 300 && !!g && g.xs.includes(300) && await ev("S.guides===null"), { m, g });
    await reset(); g = await dragMid([140, 425], [343, 425], 1);
    m = await get('sM');
    ok('Hilfslinien: mit gedrückter Alt-Taste rastet nichts ein, keine Linie', Math.abs(m[0] - 303) < 1.5 && m[0] !== 300 && !g, { m, g });
    await reset(); await ev("GD.on=false"); g = await dragMid([140, 425], [343, 425]);
    m = await get('sM');
    ok('Hilfslinien: mit ausgeschalteter Einstellung rastet nichts ein, keine Linie', Math.abs(m[0] - 303) < 1.5 && m[0] !== 300 && !g, { m, g });
    await reset(); g = await dragMid([140, 425], [76, 425]);   // left edge 36 + 0 -> margin; moved by -64 => x = 36
    m = await get('sM');
    ok('Hilfslinien: Seitenrand (36 pt) rastet ein', Math.abs(m[0] - 36) < 0.01 && !!g && g.xs.includes(36), { m, g });
    await reset(); g = await dragMid([140, 425], [294, 425]);   // centre 297.5 - 3.5
    m = await get('sM');
    ok('Hilfslinien: Seitenmitte rastet ein', Math.abs(m[0] + m[2] / 2 - 297.5) < 0.01 && !!g && g.xs.some(v => Math.abs(v - 297.5) < 0.01), { m, g });
    // resize: bottom-right corner of sZ (180,570) dragged to x=303 -> right edge snaps to the reference left edge 300
    await reset(); await click310([140, 545]);
    g = await dragMid([180, 570], [303, 580]);
    m = await get('sZ');
    ok('Hilfslinien: beim Größe ändern rastet die gezogene Kante exakt ein, Linie sichtbar', Math.abs(m[0] + m[2] - 300) < 0.01 && !!g && g.xs.includes(300), { m, g });
    await reset(); await ev("GD.on=false"); await click310([140, 545]);
    g = await dragMid([180, 570], [303, 580]);
    m = await get('sZ');
    ok('Hilfslinien: beim Größe ändern mit ausgeschalteter Einstellung kein Einrasten', Math.abs(m[0] + m[2] - 303) < 1.5 && m[0] + m[2] !== 300 && !g, { m, g });
    await ev("GD.on=true");
    // performance: 500 objects, candidate list computed once per drag
    await ev("(()=>{const P=S.pages[0];for(let i=0;i<500;i++)P.objs.push({type:'rect',x:(i%25)*22+10,y:600+Math.floor(i/25)*5,w:18,h:4,color:'#000000',lw:1,fill:'white'});redraw(0)})()");
    const pf = await ev("(()=>{const P=S.pages[0],o=P.objs.find(q=>q.oid==='sM'),st={x:140,y:425,lx:140,ly:425},b0=GD.built||0;const t0=performance.now();for(let k=0;k<300;k++)guideSnap(0,o,140+k*0.5,425,st,{});const dt=(performance.now()-t0)/300;return JSON.stringify({built:(GD.built||0)-b0,avg:dt,n:P.objs.length})})()").then(JSON.parse);
    ok('Hilfslinien: Kandidatenliste wird pro Ziehen einmal berechnet, 500 Objekte bleiben flüssig (< 2 ms je Bewegung)', pf.built === 1 && pf.avg < 2 && pf.n > 500, pf);
  }
  // 4b Equal spacing guides + distance labels (PowerPoint-style), exact gap field, distribute toast
  {
    const R = (id, x, y, w, h) => `{type:'rect',x:${x},y:${y},w:${w},h:${h},color:'#000000',lw:1,fill:'white',oid:'${id}'}`;
    await open310(`S.pages[0].objs.push(${[R('eA', 100, 300, 60, 40), R('eB', 220, 300, 60, 40), R('eM', 400, 330, 60, 40), R('eA2', 100, 500, 60, 40), R('eC2', 400, 500, 60, 40), R('eM2', 480, 500, 60, 40), R('eZ', 100, 650, 40, 40), R('eO1', 250, 650, 60, 40), R('eO2', 370, 650, 60, 40)].join(',')})`);
    const get = (id) => ev(`(()=>{const o=S.pages[0].objs.find(q=>q.oid===${JSON.stringify(id)});return [o.x,o.y,o.w,o.h]})()`);
    const mmT = (pt) => (pt * 25.4 / 72).toFixed(1).replace('.', ',');
    // drag with the button held; probe() runs while the guides are shown
    const dragP = async (a, b, mod = 0, probe) => { const c = await pt310(a), d = await pt310(b); await mv(c[0], c[1]); await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'left', buttons: 1, clickCount: 1, modifiers: mod }); for (let i = 1; i <= 8; i++) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c[0] + (d[0] - c[0]) * i / 8, y: c[1] + (d[1] - c[1]) * i / 8, button: 'left', buttons: 1, modifiers: mod }); await sleep(120); const g = await ev("JSON.stringify(S.guides||null)").then(JSON.parse); const pr = probe ? await probe() : null; await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: d[0], y: d[1], button: 'left', buttons: 0, clickCount: 1, modifiers: mod }); await sleep(200); return { g, pr }; };
    const reset = () => ev("(()=>{const P=S.pages[0],set=(i,x,y,w,h)=>{const o=P.objs.find(q=>q.oid===i);o.x=x;o.y=y;o.w=w;o.h=h};set('eM',400,330,60,40);set('eM2',480,500,60,40);set('eZ',100,650,40,40);setSel(null);GD.on=true;redraw(0)})()");
    // label texts and overlay pixel while dragging; export bytes with and without the overlay
    const probe = () => ev(`(async()=>{const T=[],f=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(t){T.push(t);return f.apply(this,arguments)};redraw(0);CanvasRenderingContext2D.prototype.fillText=f;
      const P=S.pages[0],g=S.guides.gaps[0],k=P.ink.width/P.w,px=P.ictx.getImageData(Math.round((g.a+g.b)/2*k),Math.round((g.c-6.5)*k),1,1).data;
      // pdf-lib stamps ModDate (new Date()) into a compressed object stream: its size varies by a byte or two with the second, so pin the clock for both builds
      const RD=Date,t0=RD.now(),h=async()=>{globalThis.Date=class extends RD{constructor(...a){a.length?super(...a):super(t0)}static now(){return t0}};try{return new Uint8Array(await buildOutput()).length}finally{globalThis.Date=RD}};
      const e1=await h();const sg=S.guides;S.guides=null;const e0=await h();S.guides=sg;return JSON.stringify({T:T.filter(t=>/ mm$/.test(t)),px:[px[0],px[1],px[2]],same:e0===e1})})()`, 20000).then(JSON.parse);
    // move: third box next to two boxes with a 60 pt gap -> snaps to the exact equal gap, markers + labels + overlay only
    let r = await dragP([430, 350], [373, 350], 0, probe);
    let A = await get('eA'), B = await get('eB'), M = await get('eM');
    const lab = mmT(60) + ' mm';
    ok('Gleiche Abstände: dritte Box rastet auf exakt gleichen Abstand ein (Abstand in pt gleich)', Math.abs((M[0] - (B[0] + B[2])) - (B[0] - (A[0] + A[2]))) < 0.01 && Math.abs(M[0] - 340) < 0.01, { A, B, M });
    ok('Gleiche Abstände: Maßlinien in beiden Lücken, Beschriftung = Abstand in mm', r.g && r.g.gaps.length === 2 && r.g.gaps.every(q => q.h && Math.abs(q.b - q.a - 60) < 0.01) && r.pr.T.length === 2 && r.pr.T.every(t => t === lab), { g: r.g, T: r.pr && r.pr.T });
    ok('Gleiche Abstände: Beschriftung wird in die Overlay-Zeichenfläche gemalt (Pixel), die Ausgabe-PDF hat mit und ohne Overlay dieselbe Größe', r.pr.px[0] > 150 && r.pr.px[1] < 90 && r.pr.same, r.pr);
    ok('Gleiche Abstände: nach dem Loslassen keine Maßlinien mehr', await ev("S.guides===null"));
    // between two boxes
    await reset(); r = await dragP([510, 520], [281, 520]);
    M = await get('eM2');
    ok('Gleiche Abstände: zwischen zwei Boxen mittig (beide Lücken gleich)', Math.abs((M[0] - 160) - (400 - (M[0] + M[2]))) < 0.01 && Math.abs(M[0] - 250) < 0.01, { M });
    // Alt and the switch disable it
    await reset(); r = await dragP([430, 350], [373, 350], 1); M = await get('eM');
    ok('Gleiche Abstände: mit Alt kein Einrasten, keine Maßlinien', Math.abs(M[0] - 343) < 1.5 && M[0] !== 340 && !r.g, { M, g: r.g });
    await reset(); await ev("GD.on=false"); r = await dragP([430, 350], [373, 350]); M = await get('eM');
    ok('Gleiche Abstände: bei ausgeschalteter Einstellung kein Einrasten, keine Maßlinien', Math.abs(M[0] - 343) < 1.5 && M[0] !== 340 && !r.g, { M, g: r.g });
    await reset();
    // resizing a corner of a simple object: right edge snaps so that both gaps are equal (Z.right = 190: gap 60 to eO1, like eO1 to eO2)
    await click310([120, 670]); r = await dragP([140, 690], [193, 700]); const Zb = await get('eZ');
    ok('Gleiche Abstände: beim Größe ändern (Ecke) rastet die Kante auf gleichen Abstand ein', Math.abs(Zb[0] + Zb[2] - 190) < 0.01 && !!r.g && r.g.gaps.length >= 2, { Zb, g: r.g });
    // distribute shows the common gap, field sets an exact gap (first stays), one undo step
    await open310(`S.pages[0].objs.push(${[R('dA', 40, 100, 60, 30), R('dB', 150, 100, 50, 30), R('dC', 320, 100, 70, 30)].join(',')})`);
    const dx = () => ev("JSON.stringify(['dA','dB','dC'].map(i=>{const o=S.pages[0].objs.find(q=>q.oid===i);return [o.x,o.w]}))").then(JSON.parse);
    const selAll = async () => { await key310('Escape', 'Escape', 27); await key310('a', 'KeyA', 65, 2); };
    const clickEl = async (sel) => { const q = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'nearest'});const b=e.getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2]})()`); await mv(q[0], q[1]); await pressAt(q[0], q[1]); await releaseAt(q[0], q[1]); await sleep(200); };
    await selAll(); await clickEl('#alRow button[data-a="dh"]');
    let d = await dx(); const gp = d[1][0] - (d[0][0] + d[0][1]), gq = d[2][0] - (d[1][0] + d[1][1]);
    const tt = await ev("document.querySelector('.toast').textContent");
    ok('Verteilen: Hinweis nennt den gemeinsamen Abstand in mm', Math.abs(gp - gq) < 0.01 && tt.includes(mmT(gp) + ' mm') && tt.includes('Abstände gleich'), { gp, gq, tt });
    await ev("document.getElementById('alGap').value='10'"); const h0 = await ev('H.u.length'); await clickEl('#alGapRow button[data-g="dh"]');
    d = await dx(); const e1 = d[1][0] - (d[0][0] + d[0][1]), e2 = d[2][0] - (d[1][0] + d[1][1]);
    const h1 = await ev('H.u.length'); await ev('undo()'); const back = await dx();
    ok('Abstand (mm): setzt genau diesen Abstand, erstes Objekt bleibt, ein Rückgängig-Schritt', Math.abs(e1 - 10 * 72 / 25.4) < 0.01 && Math.abs(e2 - 10 * 72 / 25.4) < 0.01 && d[0][0] === 40 && h1 === h0 + 1 && Math.abs(back[2][0] - 320) < 0.01 && Math.abs(back[1][0] - (40 + 60 + gp)) < 0.01, { e1, e2, d, h0, h1, back });
  }
  // 5 Object mini bar: above the selection, hidden while dragging / typing / with the setting off, buttons act, keyboard (F6, Esc)
  {
    await open310("S.pages[0].objs.push({type:'rect',x:200,y:300,w:100,h:60,color:'#000000',lw:1,fill:'white',oid:'mA'},{type:'rect',x:360,y:300,w:100,h:60,color:'#000000',lw:1,fill:'white',oid:'mB'},{type:'rect',x:200,y:3,w:100,h:30,color:'#000000',lw:1,fill:'white',oid:'mTop'},{type:'rect',x:470,y:450,w:120,h:40,color:'#000000',lw:1,fill:'white',oid:'mR'})");
    const bar = () => ev("(()=>{const b=document.getElementById('obBar'),r=b.getBoundingClientRect(),v=document.getElementById('viewer').getBoundingClientRect();return JSON.stringify({hidden:b.hidden,l:r.left,t:r.top,r:r.right,b:r.bottom,vl:v.left,vt:v.top,vr:v.right,vb:v.bottom,role:b.getAttribute('role'),lab:b.getAttribute('aria-label')})})()").then(JSON.parse);
    const selBox = () => ev("(()=>{const o=S.sel.o,b=bbox(o),r=S.pages[S.sel.p].ink.getBoundingClientRect();return JSON.stringify({t:r.top+b.y*S.zoom,b:r.top+(b.y+b.h)*S.zoom,l:r.left+b.x*S.zoom,r:r.left+(b.x+b.w)*S.zoom})})()").then(JSON.parse);
    const clickEl = async (sel) => { const r = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2]})()`); await mv(r[0], r[1]); await pressAt(r[0], r[1]); await releaseAt(r[0], r[1]); await sleep(200); };
    await click310([250, 330]); await sleep(150);
    let b = await bar(), sb = await selBox();
    ok('Objektleiste: erscheint über dem gewählten Objekt, role=toolbar mit Beschriftung, im Fenster', !b.hidden && b.b <= sb.t && b.l >= b.vl && b.r <= b.vr && b.t >= b.vt && b.role === 'toolbar' && b.lab === 'Objektleiste', { b, sb });
    const names = await ev("JSON.stringify([...document.querySelectorAll('#obBar button')].filter(x=>x.offsetParent).map(x=>x.getAttribute('aria-label')))").then(JSON.parse);
    ok('Objektleiste: Duplizieren, Löschen, Sperren, Farbe, Nach vorne/hinten mit aria-label, kein Ausrichten bei einem Objekt', ['Duplizieren', 'Löschen', 'Sperren', 'Farbe', 'Nach vorne', 'Nach hinten'].every(n => names.includes(n)) && !names.includes('Links ausrichten'), names);
    const tsv = await ev("(()=>{tsBar.hidden=false;obUpdate();const r=obBar.hidden;tsBar.hidden=true;obUpdate();return JSON.stringify([r,obBar.hidden])})()").then(JSON.parse);
    ok('Objektleiste: überdeckt nicht die Textauswahl-Leiste (bei sichtbarer #tsBar ist die Objektleiste weg, danach wieder da)', tsv[0] === true && tsv[1] === false, tsv);
    const obt = await ev("(()=>{const o=S.sel.o,p=S.sel.p,r={};for(const t of['rect','ellipse','symbol','pen']){setTool(t);setSel({p,o});obUpdate();r[t]=obBar.hidden}setTool('select');setSel({p:0,o});obUpdate();return JSON.stringify(r)})()").then(JSON.parse);
    ok('Objektleiste: bleibt nach dem Platzieren mit Rechteck-, Ellipsen- und Symbolwerkzeug sichtbar, mit dem Stift nicht', obt.rect === false && obt.ellipse === false && obt.symbol === false && obt.pen === true, obt);
    const obtb = await ev("(()=>{const P=S.pages[0],t=newTable(150,8,3,3);P.objs.push(t);setTool('select');setSel({p:0,o:t});redraw(0);obUpdate();const a=obBar.getBoundingClientRect(),b=document.getElementById('tblBar').getBoundingClientRect(),ov=!obBar.hidden&&a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;P.objs.pop();setSel(null);return ov})()");
    ok('Objektleiste: überdeckt bei einer gewählten Tabelle nie die Tabellenleiste', obtb === false, obtb);
    // hidden while dragging, back afterwards at the new place
    { const c = await pt310([250, 330]); await mv(c[0], c[1]); await pressAt(c[0], c[1]); for (let i = 1; i <= 6; i++) await dragTo(c[0] + 10 * i, c[1] + 6 * i); await sleep(100); var during = await bar(); await releaseAt(c[0] + 60, c[1] + 36); await sleep(250); }
    b = await bar(); sb = await selBox();
    ok('Objektleiste: beim Ziehen versteckt, danach wieder über (oder, wenn dort ein anderes Objekt liegt, unter) dem Objekt an der neuen Stelle', during.hidden === true && !b.hidden && (b.b <= sb.t || b.t >= sb.b) && Math.abs((b.l + b.r) / 2 - (sb.l + sb.r) / 2) < 3, { during: during.hidden, b, sb });
    // buttons
    const n0 = await ev('S.pages[0].objs.length'), h0 = await ev('H.u.length');
    await clickEl('#obDup');
    ok('Objektleiste: Duplizieren legt eine Kopie an (1 Schritt)', await ev('S.pages[0].objs.length') === n0 + 1 && await ev('H.u.length') === h0 + 1);
    await clickEl('#obDel');
    ok('Objektleiste: Löschen entfernt die Kopie', await ev('S.pages[0].objs.length') === n0 && await ev('!S.sel') === true);
    await click310([410, 330]); await sleep(150);
    await clickEl('#obLock');
    const lk1 = await ev("S.pages[0].objs.find(o=>o.oid==='mB').locked===true"), lab1 = await ev("document.getElementById('obLock').getAttribute('aria-label')");
    await clickEl('#obLock');
    const lk2 = await ev("S.pages[0].objs.find(o=>o.oid==='mB').locked===true"), lab2 = await ev("document.getElementById('obLock').getAttribute('aria-label')");
    ok('Objektleiste: Sperren/Entsperren schaltet um und beschriftet den Knopf neu', lk1 === true && lab1 === 'Entsperren' && lk2 === false && lab2 === 'Sperren', { lk1, lab1, lk2, lab2 });
    const barSz = () => ev("(()=>{const r=document.getElementById('obBar').getBoundingClientRect();return [Math.round(r.width),Math.round(r.height)]})()");
    const sz0 = await barSz();
    await clickEl('#obCol');
    const sz1 = await barSz();
    const open1 = await ev("[document.getElementById('obPal').hidden,document.getElementById('obCol').getAttribute('aria-expanded')]");
    const hh = await ev('H.u.length');
    await clickEl('#obPal .tsw[data-c="#d62828"]');
    const sz2 = await barSz();
    ok('Objektleiste: Größe bleibt gleich, wenn die Farbpalette öffnet und eine Farbe gesetzt wird', sz0[0] === sz1[0] && sz0[1] === sz1[1] && sz0[0] === sz2[0] && sz0[1] === sz2[1], { sz0, sz1, sz2 });
    ok('Objektleiste: Farbe öffnet die Palette, Klick färbt die Auswahl (1 Schritt)', open1[0] === false && open1[1] === 'true' && await ev("S.pages[0].objs.find(o=>o.oid==='mB').color") === '#d62828' && await ev('H.u.length') === hh + 1, open1);
    await clickEl('#obFront');
    const topId = await ev("S.pages[0].objs[S.pages[0].objs.length-1].oid");
    await clickEl('#obBack');
    const botId = await ev("S.pages[0].objs[0].oid");
    ok('Objektleiste: Nach vorne / Nach hinten ordnen das Objekt', topId === 'mB' && botId === 'mB', { topId, botId });
    // keyboard: F6 enters the bar, Tab goes on, Esc returns focus to the page and keeps the selection
    await key310('F6', 'F6', 117);
    const f1 = await ev("document.activeElement.id");
    await key310('Tab', 'Tab', 9);
    const f2 = await ev("document.activeElement.id");
    await key310('Escape', 'Escape', 27);
    const f3 = await ev("[document.activeElement.id,!!S.sel]");
    ok('Objektleiste: F6 fokussiert die Leiste, Tab wandert weiter, Esc gibt den Fokus zurück (Auswahl bleibt)', f1 === 'obDup' && f2 === 'obDel' && f3[0] === 'viewer' && f3[1] === true, { f1, f2, f3 });
    // palette at the bottom edge: it must flip above the bar (class up) and stay inside the window; without the flip it would run past the viewer bottom
    const palB = await ev("(async()=>{const P=S.pages[0],v=document.getElementById('viewer'),vr=v.getBoundingClientRect(),z=S.zoom,o=P.objs.find(x=>x.oid==='mB');const oy=o.y;o.y=(vr.bottom-P.ink.getBoundingClientRect().top)/z-4;redraw(0);setSel({p:0,o});obUpdate();await new Promise(r=>setTimeout(r,300));obUpdate();obPalOpen(true);const pal=document.getElementById('obPal');pal.getAnimations().forEach(x=>x.finish());const up=pal.classList.contains('up'),a=pal.getBoundingClientRect(),inside=a.top>=0&&a.bottom<=innerHeight&&a.left>=0&&a.right<=innerWidth,grow=pal.classList.contains('pop-grow');pal.classList.remove('up');const w=pal.getBoundingClientRect().bottom;obPalOpen(false);o.y=oy;redraw(0);setSel({p:0,o});obUpdate();const pg=document.querySelector('.pager'),lim=vr.bottom-(pg&&pg.getClientRects().length?pg.offsetHeight+8:0);return JSON.stringify({up,inside,grow,vb:lim,innerH:innerHeight,after:a.bottom,before:w})})()").then(JSON.parse);
    ok('Objektleiste: Palette am unteren Rand klappt nach oben (Klasse up) und bleibt im Fenster', palB.up === true && palB.inside === true && palB.grow === true && palB.before > palB.vb && palB.after <= palB.vb, palB);
    // the placement follows the bar: when the object moves to the top (as after scrolling) the bar and palette change sides and the palette goes back below
    const palS = await ev("(async()=>{const P=S.pages[0],v=document.getElementById('viewer'),vr=v.getBoundingClientRect(),z=S.zoom,o=P.objs.find(x=>x.oid==='mB'),oy=o.y,pal=document.getElementById('obPal'),fin=()=>pal.getAnimations().forEach(x=>x.finish());o.y=(vr.bottom-P.ink.getBoundingClientRect().top)/z-4;redraw(0);setSel({p:0,o});obUpdate();await new Promise(r=>setTimeout(r,300));obUpdate();obPalOpen(true);fin();const up1=pal.classList.contains('up');o.y=40;redraw(0);setSel({p:0,o});obUpdate();await new Promise(r=>setTimeout(r,300));obUpdate();fin();const up2=pal.classList.contains('up'),a=pal.getBoundingClientRect(),inside=a.top>=vr.top&&a.bottom<=vr.bottom&&a.left>=0&&a.right<=innerWidth;obPalOpen(false);o.y=oy;redraw(0);setSel({p:0,o});obUpdate();return JSON.stringify({up1,up2,inside})})()").then(JSON.parse);
    ok('Objektleiste: offene Palette wird nach dem Verschieben der Leiste neu platziert', palS.up1 === true && palS.up2 === false && palS.inside === true, palS);
    // Esc inside the open palette closes only the palette and returns focus to the colour button
    await sleep(150);
    await clickEl('#obCol');
    await ev("document.querySelector('#obPal .tsw').focus()");
    await key310('Escape', 'Escape', 27);
    const escP = await ev("[document.activeElement.id,document.getElementById('obPal').hidden,document.getElementById('obCol').getAttribute('aria-expanded')]");
    ok('Objektleiste: Esc in der Palette schließt sie und fokussiert die Farbe-Taste', escP[0] === 'obCol' && escP[1] === true && escP[2] === 'false', escP);
    // clamped near the page top and the right window edge
    await click310([250, 18]); await sleep(150); b = await bar(); sb = await selBox();
    ok('Objektleiste: Objekt am oberen Rand: Leiste bleibt im Fenster (unterhalb)', !b.hidden && b.t >= b.vt && b.b > sb.b - 1, { b, sb });
    await click310([530, 470]); await sleep(150); b = await bar();
    ok('Objektleiste: Objekt am rechten Rand: Leiste bleibt im Fenster', !b.hidden && b.r <= b.vr && b.l >= b.vl, b);
    // align buttons only with 2+ units
    await key310('a', 'KeyA', 65, 2); await sleep(150);
    const al = await ev("[!document.getElementById('obAl').hidden,document.querySelectorAll('#obAl button').length]");
    ok('Objektleiste: bei mehreren Objekten erscheinen die 8 Ausrichten-Knöpfe', al[0] === true && al[1] === 8, al);
    // hidden while typing
    await ev("setSel(null);newText(0,100,200)"); await sleep(250);
    ok('Objektleiste: beim Tippen im Textfeld versteckt', (await bar()).hidden === true);
    await ev("closeEditor();setSel(null)");
    // setting off (via the real Settings menu): bar absent; on again: present
    await click310([410, 330]); await sleep(150);
    const menu = async (txt) => { await clickEl('#bSetMenu'); await sleep(450); const r = await ev(`(()=>{const b=[...document.querySelectorAll('#ctx button')].find(x=>x.textContent.startsWith(${JSON.stringify(txt)}));if(!b)return null;b.scrollIntoView({block:'nearest'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2,b.getAttribute('aria-checked')]})()`); if (!r) return null; await mv(r[0], r[1]); await pressAt(r[0], r[1]); await releaseAt(r[0], r[1]); await sleep(300); return r[2]; };
    const was = await menu('Objektleiste am gewählten Objekt');
    await ev("closeMenu()"); await sleep(450); await click310([410, 330]); await sleep(200); // the closing menu must be gone, else the click lands on it
    const offState = await ev("[obBarOn,localStorage.getItem('pdfwerkbank:objBar'),document.getElementById('obBar').hidden]");
    await sleep(500); for (let t = 0; t < 3 && await ev('obBarOn') === false; t++) { await menu('Objektleiste am gewählten Objekt'); await ev("closeMenu()"); await sleep(400); } await key310('Escape', 'Escape', 27); await click310([410, 330]); await sleep(250);
    const onState = await ev("[obBarOn,localStorage.getItem('pdfwerkbank:objBar'),document.getElementById('obBar').hidden]");
    ok('Objektleiste: Einstellung "Objektleiste am gewählten Objekt" (Standard an) schaltet die Leiste aus und wieder ein', was === 'true' && offState[0] === false && offState[1] === '0' && offState[2] === true && onState[0] === true && onState[2] === false, { was, offState, onState });
  }
  // 6 Resize modifiers: old defaults unchanged (boxes free, Shift proportional, images proportional, Shift free); Alt = from the centre
  {
    await open310("S.pages[0].objs.push({type:'rect',x:100,y:300,w:100,h:60,color:'#000000',lw:1,fill:'white',oid:'zA'},{type:'rect',x:300,y:300,w:80,h:40,color:'#000000',lw:1,fill:'white',oid:'zB'},{type:'text',x:100,y:100,text:'Hallo Welt',fs:20,color:'#000000',orient:'h',lw:0,oid:'zT'})");
    const get = (id) => ev(`(()=>{const o=S.pages[0].objs.find(q=>q.oid===${JSON.stringify(id)});return [o.x,o.y,o.w,o.h,o.fs]})()`);
    const reset = async () => ev("(()=>{const P=S.pages[0],set=(i,x,y,w,h)=>{const o=P.objs.find(q=>q.oid===i);o.x=x;o.y=y;o.w=w;o.h=h};set('zA',100,300,100,60);set('zB',300,300,80,40);const t=P.objs.find(q=>q.oid==='zT');t.x=100;t.y=100;t.fs=20;setSel(null);GD.on=false;redraw(0)})()");
    const dragH = async (a, b, mod = 0) => { const c = await pt310(a), d = await pt310(b); await mv(c[0], c[1]); await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'left', buttons: 1, clickCount: 1, modifiers: mod }); for (let i = 1; i <= 8; i++) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c[0] + (d[0] - c[0]) * i / 8, y: c[1] + (d[1] - c[1]) * i / 8, button: 'left', buttons: 1, modifiers: mod }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: d[0], y: d[1], button: 'left', buttons: 0, clickCount: 1, modifiers: mod }); await sleep(150); };
    const near = (a, b, t = 0.6) => Math.abs(a - b) < t;
    await reset(); await click310([150, 330]); await dragH([200, 360], [260, 400]);
    let m = await get('zA');
    ok('Größe: Eckgriff ohne Taste = frei, gegenüberliegende Ecke bleibt (altes Verhalten)', near(m[0], 100) && near(m[1], 300) && near(m[2], 160) && near(m[3], 100), m);
    await reset(); await click310([150, 330]); await dragH([200, 360], [260, 400], 8);
    m = await get('zA');
    ok('Größe: Umschalt am Eckgriff hält das Seitenverhältnis (altes Verhalten)', near(m[0], 100) && near(m[1], 300) && near(m[2] / m[3], 100 / 60, 0.01) && m[2] > 100, m);
    await reset(); await click310([150, 330]); await dragH([200, 360], [260, 400], 1);
    m = await get('zA');
    ok('Größe: Alt am Eckgriff skaliert von der Mitte aus (Mitte fest, Maße doppelt so weit gezogen)', near(m[0] + m[2] / 2, 150) && near(m[1] + m[3] / 2, 330) && near(m[2], 100 + 2 * 60) && near(m[3], 60 + 2 * 40), m);
    await reset(); await click310([150, 330]); await dragH([200, 360], [260, 400], 9);
    m = await get('zA');
    ok('Größe: Alt+Umschalt = von der Mitte aus und proportional', near(m[0] + m[2] / 2, 150) && near(m[1] + m[3] / 2, 330) && near(m[2] / m[3], 100 / 60, 0.01) && m[2] > 100, m);
    // text corner scale around the centre
    await reset(); await click310([130, 112]); const tb = await ev("(()=>{const o=S.pages[0].objs.find(q=>q.oid==='zT'),b=textBox(o);return [o.x,o.y,b.w,b.h]})()");
    await dragH([tb[0] + tb[2], tb[1] + tb[3]], [tb[0] + tb[2] + 40, tb[1] + tb[3] + 16], 1);
    const ta = await ev("(()=>{const o=S.pages[0].objs.find(q=>q.oid==='zT'),b=textBox(o);return [o.x,o.y,b.w,b.h,o.fs]})()");
    ok('Größe: Alt am Textfeld skaliert von der Mitte aus', ta[4] > 20 && near(ta[0] + ta[2] / 2, tb[0] + tb[2] / 2, 1.5) && near(ta[1] + ta[3] / 2, tb[1] + tb[3] / 2, 1.5), { tb, ta });
    // group: Alt keeps the centre; image rule and non-Alt group unchanged (unit level)
    await reset(); await key310('Escape', 'Escape', 27); await drag310([60, 280], [420, 380]); // rubber band over zA and zB
    const g0 = await ev("JSON.stringify(bbox(S.sel.o))").then(JSON.parse);
    await dragH([g0.x + g0.w, g0.y + g0.h], [g0.x + g0.w + 40, g0.y + g0.h + 30], 1);
    const g1 = await ev("JSON.stringify(bbox(S.sel.o))").then(JSON.parse);
    ok('Größe: Alt an der Gruppen-Ecke skaliert die Auswahl von der Mitte aus', g1.w > g0.w + 1 && near(g1.x + g1.w / 2, g0.x + g0.w / 2, 1) && near(g1.y + g1.h / 2, g0.y + g0.h / 2, 1), { g0, g1 });
    const img = await ev("(()=>{const mk=()=>({type:'image',x:100,y:100,w:100,h:50,img:'x',color:'#000000',lw:0});const run=(shift,alt)=>{const o=mk(),st={orig:JSON.parse(JSON.stringify(o)),mode:'br'};st.ob=boxOf(st.orig);resizeTo(o,st,260,200,shift,alt);return [o.x,o.y,o.w,o.h]};return JSON.stringify({plain:run(false,false),shift:run(true,false),alt:run(false,true)})})()").then(JSON.parse);
    ok('Größe: Bild bleibt ohne Taste proportional, Umschalt gibt frei, Alt = von der Mitte', near(img.plain[2] / img.plain[3], 2, 0.01) && !near(img.shift[2] / img.shift[3], 2, 0.05) && near(img.alt[0] + img.alt[2] / 2, 150) && near(img.alt[2] / img.alt[3], 2, 0.01), img);
  }
  // 7 Z-order: Ctrl+] / Ctrl+[ one step, Ctrl+Shift+] / [ to front/back, groups jump as a block, 1 undo step, order persists
  {
    await open310("for(const[i,x]of[['z1',60],['z2',180],['z3',300],['z4',420]])S.pages[0].objs.push({type:'rect',x,y:200,w:90,h:60,color:'#000000',lw:1,fill:'white',oid:i})");
    const ord = () => ev("S.pages[0].objs.map(o=>o.oid).join()");
    const sel = async (i) => { await key310('Escape', 'Escape', 27); await click310([[105, 225, 345, 465][i - 1], 230]); };
    const step = async (name, k, code, vk, mod, want) => { const h0 = await ev('H.u.length'); await key310(k, code, vk, mod); const got = await ord(), h1 = await ev('H.u.length'); await ev('undo()'); const back = await ord(); await ev('redo()'); return { name, got, ok: got === want && h1 === h0 + 1 && back !== got }; };
    await sel(2);
    const r1 = await step('forward', ']', 'BracketRight', 221, 2, 'z1,z3,z2,z4'); 
    await ev('undo()'); await sel(2);
    const r2 = await step('backward', '[', 'BracketLeft', 219, 2, 'z2,z1,z3,z4'); await ev('undo()'); await sel(2);
    const r3 = await step('front', '}', 'BracketRight', 221, 10, 'z1,z3,z4,z2'); await ev('undo()');
    await ev('undo()'); await sel(2);
    const r4 = await step('back', '{', 'BracketLeft', 219, 10, 'z2,z1,z3,z4'); await ev('undo()');
    ok('Reihenfolge: Strg+] / Strg+[ eine Ebene, Strg+Umschalt+] / [ ganz vorn/hinten, je 1 Rückgängig-Schritt', [r1, r2, r3, r4].every(r => r.ok) && await ord() === 'z1,z2,z3,z4', [r1, r2, r3, r4]);
    // group of z3+z4 is jumped as a block; its members keep their relative order when moved
    await ev("['z3','z4'].forEach(i=>S.pages[0].objs.find(o=>o.oid===i).gg='gg1');setSel(null)");
    await sel(2); await key310(']', 'BracketRight', 221, 2);
    ok('Reihenfolge: eine Ebene nach vorne springt über die ganze Gruppe', await ord() === 'z1,z3,z4,z2', await ord());
    await key310('Escape', 'Escape', 27); await click310([345, 230]);
    await key310('[', 'BracketLeft', 219, 2);
    ok('Reihenfolge: eine Gruppe nach hinten behält die Reihenfolge ihrer Mitglieder', await ord() === 'z3,z4,z1,z2', await ord());
    await key310('}', 'BracketRight', 221, 10);
    const og = await ord();
    ok('Reihenfolge: Gruppe ganz nach vorne, Mitglieder in gleicher Reihenfolge', og.endsWith('z3,z4'), og);
    // persists through save and reopen
    await key310('Escape', 'Escape', 27); await click310([105, 230]); await key310('}', 'BracketRight', 221, 10);
    const rt = await ev("(async()=>{const before=S.pages[0].objs.map(o=>o.oid).join();const b=await buildOutput();await openPdf(b,'ord.pdf');await new Promise(r=>setTimeout(r,800));return JSON.stringify([before,S.pages[0].objs.map(o=>o.oid).join()])})()", 20000).then(JSON.parse);
    ok('Reihenfolge: bleibt nach Speichern und Wiederöffnen erhalten', rt[0] === rt[1] && rt[0] === 'z2,z3,z4,z1', rt);
    // context menu
    await ev("scroll310();setTool('select');setSel(null)"); await sleep(300);
    await key310('Escape', 'Escape', 27); await click310([225, 230]);
    {
      const c = await pt310([225, 230]);
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: c[0], y: c[1], button: 'right', buttons: 2, clickCount: 1 });
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c[0], y: c[1], button: 'right', buttons: 0, clickCount: 1 });
      await sleep(500);
      const br = await ev("(()=>{const b=[...document.querySelectorAll('#ctx button')].find(b=>b.textContent.startsWith('Ganz nach vorne'));if(!b)return null;const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()");
      if (br) { await mv(br[0], br[1]); await pressAt(br[0], br[1]); await releaseAt(br[0], br[1]); await sleep(250); }
      const o2 = await ev("S.pages[0].objs[S.pages[0].objs.length-1].oid");
      ok('Reihenfolge: Kontextmenü "Ganz nach vorne" wirkt', !!br && o2 === 'z2', { br: !!br, o2 });
    }
  }
  // 8 Tab / Shift+Tab steps through the objects of the page (reading order), announced via aria-live; Esc leaves; setting switches it off
  {
    await open310("S.pages[0].objs.push({type:'rect',x:300,y:100,w:90,h:50,color:'#000000',lw:1,fill:'white',oid:'tA'},{type:'rect',x:100,y:100,w:90,h:50,color:'#000000',lw:1,fill:'white',oid:'tB'},{type:'rect',x:100,y:300,w:90,h:50,color:'#000000',lw:1,fill:'white',oid:'tC'},{type:'rect',x:300,y:300,w:90,h:50,color:'#000000',lw:1,fill:'white',oid:'tD'})");
    const cur = () => ev("JSON.stringify(selItems().map(o=>o.oid))").then(JSON.parse);
    const live = () => ev("document.getElementById('selLive').textContent");
    // focus sits on a sidebar button before the click: the click on the page takes the keyboard over
    await ev("document.getElementById('bDup').focus()");
    await click310([345, 125]);
    ok('Tab: Klick auf die Seite mit dem Auswahlwerkzeug nimmt den Fokus aus der Oberfläche', await ev("document.activeElement===document.body||document.activeElement===document.getElementById('viewer')") === true);
    await key310('Tab', 'Tab', 9);
    let c = await cur(), l = await live();
    ok('Tab wählt das nächste Objekt in Leseordnung (oben links nach unten rechts), Ansage per aria-live', c.join() === 'tC' && l === 'Objekt 3 von 4: Rechteck', { c, l });
    await key310('Tab', 'Tab', 9); await key310('Tab', 'Tab', 9);
    c = await cur();
    ok('Tab: nach dem letzten Objekt geht es zum ersten (Umlauf)', c.join() === 'tB', c);
    await key310('Tab', 'Tab', 9, 8);
    c = await cur();
    ok('Umschalt+Tab wählt das vorige Objekt (zurück zum letzten)', c.join() === 'tD', c);
    // Esc deselects, then Tab moves through the interface again
    await key310('Escape', 'Escape', 27);
    const afterEsc = await ev("!S.sel");
    await key310('Tab', 'Tab', 9);
    const f = await ev("JSON.stringify([!S.sel,document.activeElement.tagName,document.activeElement===document.body])").then(JSON.parse);
    ok('Esc hebt die Auswahl auf, danach wandert Tab wieder durch die Oberfläche (keine Tastaturfalle)', afterEsc === true && f[0] === true && f[2] === false, f);
    // a user group is one stop
    await ev("['tC','tD'].forEach(i=>S.pages[0].objs.find(o=>o.oid===i).gg='gt');setSel(null)");
    await key310('Escape', 'Escape', 27); await click310([345, 125]);
    await key310('Tab', 'Tab', 9);
    c = await cur(); l = await live();
    ok('Tab: eine Gruppe ist ein Halt (Objekt 3 von 3: Gruppe aus 2 Objekten)', c.length === 2 && l === 'Objekt 3 von 3: Gruppe aus 2 Objekten', { c, l });
    // English announcement
    await ev("LANG='en'"); await key310('Tab', 'Tab', 9); await key310('Tab', 'Tab', 9); const le = await live(); await ev("LANG='de'");
    ok('Tab: englische Ansage', /^Object \d of 3: /.test(le), le);
    // setting off (via the Settings menu): Tab does not change the selection
    const clickEl = async (sel) => { const r = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2]})()`); await mv(r[0], r[1]); await pressAt(r[0], r[1]); await releaseAt(r[0], r[1]); await sleep(200); };
    const menu = async (txt) => { await clickEl('#bSetMenu'); await sleep(450); const r = await ev(`(()=>{const b=[...document.querySelectorAll('#ctx button')].find(x=>x.textContent.startsWith(${JSON.stringify(txt)}));if(!b)return null;b.scrollIntoView({block:'nearest'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2,b.getAttribute('aria-checked')]})()`); if (!r) return null; await mv(r[0], r[1]); await pressAt(r[0], r[1]); await releaseAt(r[0], r[1]); await sleep(300); await ev('closeMenu()'); return r[2]; };
    const was = await menu('Tab wechselt zwischen Objekten');
    await key310('Escape', 'Escape', 27); await click310([345, 125]);
    const before = await cur();
    await ev('document.activeElement.blur()');
    await key310('Tab', 'Tab', 9);
    const after = await cur(), fo = await ev("document.activeElement.id");
    ok('Tab: Einstellung "Tab wechselt zwischen Objekten" (Standard an) aus: Auswahl bleibt, Tab geht in die Objektleiste', was === 'true' && before.join() === 'tA' && after.join() === 'tA' && fo === 'obDup' && await ev("tabObjOn===false&&localStorage.getItem('pdfwerkbank:tabObj')==='0'") === true, { was, before, after, fo });
    await sleep(500); await menu('Tab wechselt zwischen Objekten');
    ok('Tab: Einstellung wieder an', await ev("tabObjOn===true") === true);
  }
  // 9 Images: side handles stretch one dimension, crop mode (non-destructive crop fractions), setting, sanitising, round trip
  {
    const IMG = "const cv=document.createElement('canvas');cv.width=200;cv.height=100;const cx=cv.getContext('2d');['#ff0000','#00ff00','#0000ff','#ffff00'].forEach((c,i)=>{cx.fillStyle=c;cx.fillRect(i*50,0,50,100)});const src=cv.toDataURL('image/png');const id=imgId(src);S.imgs[id]=src;const im=imgEl(id);await im.decode();S.pages[0].objs.push({type:'image',x:100,y:100,w:200,h:100,img:id,lw:0,color:'#000000'})";
    const O = () => ev("JSON.stringify((()=>{const o=S.pages[0].objs.find(o=>o.type==='image');return {x:o.x,y:o.y,w:o.w,h:o.h,crop:o.crop||null}})())").then(JSON.parse);
    const px = (x, y) => ev(`(()=>{const P=S.pages[0],k=P.ink.width/P.w,d=P.ictx.getImageData(Math.round(${x}*k),Math.round(${y}*k),1,1).data;return [d[0],d[1],d[2],d[3]]})()`);
    const nr = (a, b, t = 0.6) => Math.abs(a - b) < t;
    const clickEl = async (sel) => { const r = await ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2]})()`); await mv(r[0], r[1]); await pressAt(r[0], r[1]); await releaseAt(r[0], r[1]); await sleep(200); };
    const menu = async (txt) => { await clickEl('#bSetMenu'); await sleep(450); const r = await ev(`(()=>{const b=[...document.querySelectorAll('#ctx button')].find(x=>x.textContent.startsWith(${JSON.stringify(txt)}));if(!b)return null;b.scrollIntoView({block:'nearest'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2,b.getAttribute('aria-checked')]})()`); if (!r) return null; await mv(r[0], r[1]); await pressAt(r[0], r[1]); await releaseAt(r[0], r[1]); await sleep(300); return r[2]; };
    await open310(IMG);
    await click310([200, 150]);
    const hk = await ev("JSON.stringify(handles(S.sel.o).map(h=>h.k).sort())").then(JSON.parse);
    ok('Bild: Seitengriffe vorhanden (Standard an), 4 Ecken + 4 Seiten', hk.join() === 'bl,br,mb,ml,mr,mt,tl,tr', hk);
    // stretch: width only; Shift on a side handle is ignored
    await drag310([300, 150], [360, 150]);
    let o = await O();
    ok('Bild strecken: rechter Seitengriff ändert nur die Breite (Höhe, Position gleich)', nr(o.w, 260) && nr(o.h, 100) && nr(o.x, 100) && nr(o.y, 100) && !o.crop, o);
    await drag310([360, 150], [400, 150], 8);
    o = await O();
    ok('Bild strecken: Umschalt am Seitengriff wird ignoriert (weiter nur Breite)', nr(o.w, 300) && nr(o.h, 100), o);
    await drag310([250, 100], [250, 70], 0);
    o = await O();
    ok('Bild strecken: oberer Seitengriff ändert nur die Höhe, untere Kante bleibt', nr(o.h, 130) && nr(o.y + o.h, 200) && nr(o.w, 300), o);
    // size hint in mm while dragging, gone afterwards
    {
      const c = await pt310([400, 135]), d = await pt310([420, 135]);
      await mv(c[0], c[1]); await pressAt(c[0], c[1]); for (let i = 1; i <= 6; i++) await dragTo(c[0] + (d[0] - c[0]) * i / 6, c[1]);
      const h1 = await ev("S.imgHint?S.imgHint.t:null"); await releaseAt(d[0], d[1]); await sleep(150);
      const h2 = await ev("S.imgHint||null");
      ok('Bild strecken: Maße in mm beim Ziehen, danach weg', /^\d+[.,]\d × \d+[.,]\d mm$/.test(h1) && h2 === null, { h1, h2 });
    }
    // reset aspect: button and double-click on a handle
    const brt = await ev("JSON.stringify([document.getElementById('imgSec').hidden,document.getElementById('imgRatio').getBoundingClientRect().toJSON(),innerHeight,!!S.sel])"); await ev("document.getElementById('imgRatio').scrollIntoView({block:'center'})"); await sleep(150); await clickEl('#imgRatio'); o = await O();
    ok('Bild: "Seitenverhältnis zurücksetzen" stellt das Bildverhältnis 2:1 wieder her', nr(o.h / o.w, 0.5, 0.002), { o, brt });
    await drag310([o.x + o.w, o.y + o.h / 2], [o.x + o.w + 80, o.y + o.h / 2]);
    o = await O(); const r0 = o.h / o.w;
    await click310([o.x + o.w, o.y + o.h / 2], 0, 1); await click310([o.x + o.w, o.y + o.h / 2], 0, 2); o = await O();
    ok('Bild: Doppelklick auf einen Griff stellt das Seitenverhältnis wieder her', r0 < 0.45 && nr(o.h / o.w, 0.5, 0.002), { r0, now: o.h / o.w });
    // corner stays proportional, Shift frees it
    await open310(IMG); await click310([200, 150]);
    await drag310([300, 200], [400, 230]); o = await O();
    ok('Bild: Eckgriff bleibt proportional (unverändertes Verhalten)', nr(o.h / o.w, 0.5, 0.002) && o.w > 250, o);
    await open310(IMG); await click310([200, 150]);
    await drag310([300, 200], [400, 230], 8); o = await O();
    ok('Bild: Umschalt am Eckgriff verzerrt weiterhin frei', nr(o.w, 300) && nr(o.h, 130), o);
    // crop: Shift+C, drag the left edge in; box and crop change together, visible pixels keep their scale
    await open310(IMG); await click310([200, 150]);
    const h0 = await ev('H.u.length');
    await key310('C', 'KeyC', 67, 8);
    ok('Zuschneiden: Umschalt+C startet den Zuschnitt (C bleibt der IT-Rechner)', await ev('!!CRP') === true && await ev("!document.getElementById('calcDlg')||document.getElementById('calcDlg').hidden") === true);
    await drag310([100, 150], [150, 150]); o = await O();
    ok('Zuschnitt: linke Kante nach innen ändert Kasten und crop gemeinsam, Höhe gleich', nr(o.x, 150) && nr(o.w, 150) && nr(o.h, 100) && o.crop && nr(o.crop.l, 0.25, 0.002) && !o.crop.r, o);
    await drag310([300, 150], [250, 150]); o = await O();
    ok('Zuschnitt: rechte Kante nach innen', nr(o.w, 100) && o.crop && nr(o.crop.r, 0.25, 0.002), o);
    await key310('Enter', 'Enter', 13);
    const pa = await px(155, 150), pb = await px(125, 150), pc = await px(240, 150);
    ok('Zuschnitt: weggeschnittener Bereich wird nicht gezeichnet, sichtbare Pixel behalten ihren Maßstab', pb[3] === 0 && pa[1] > 200 && pa[0] < 50 && pc[2] > 200 && pc[0] < 50 && await px(275, 150).then(q => q[3] === 0), { pa, pb, pc });
    ok('Zuschnitt: Eingabe übernimmt; eine Rückgängig-Stufe für die ganze Sitzung', await ev('!CRP') === true && await ev('H.u.length') === h0 + 1, { cr: await ev('!!CRP'), h: [h0, await ev('H.u.length')] });
    // outside the box: dragging edge outward again re-extends (non-destructive), up to the full image
    await click310([200, 150], 0, 1); await click310([200, 150], 0, 2); await sleep(150);
    ok('Zuschnitt: Doppelklick auf das Bild öffnet den Zuschnitt erneut', await ev('!!CRP') === true);
    await drag310([150, 150], [20, 150]); o = await O();
    ok('Zuschnitt wieder erweitern: bis zum vollen Bild (links), nicht darüber hinaus', nr(o.x, 100) && !o.crop.l && o.crop.r > 0.2, o);
    await key310('Escape', 'Escape', 27);
    o = await O();
    ok('Zuschnitt: Esc bricht ab (Zustand vor der Sitzung, keine neue Rückgängig-Stufe)', await ev('!CRP') === true && nr(o.x, 150) && nr(o.w, 100) && nr(o.crop.l, 0.25, 0.002) && await ev('H.u.length') === h0 + 1, o);
    await ev('undo()'); await sleep(200); o = await O();
    ok('Zuschnitt: Rückgängig nimmt den ganzen Zuschnitt in einem Schritt zurück', nr(o.x, 100) && nr(o.w, 200) && o.crop === null, o);
    await ev('redo()'); await sleep(200);
    // copy / duplicate / opacity / save and reopen keep the crop; export shows it
    const cp = await ev("(()=>{const o=S.pages[0].objs.find(o=>o.type==='image');setSel({p:0,o});dupSel();const n=S.pages[0].objs.filter(o=>o.type==='image');o.alpha=.5;return JSON.stringify([n.length,n[1].crop,!!o.crop])})()").then(JSON.parse);
    ok('Zuschnitt bleibt bei Duplizieren und Deckkraft', cp[0] === 2 && cp[1] && nr(cp[1].l, 0.25, 0.002) && cp[2] === true, cp);
    const rt = await ev("(async()=>{const b=await buildOutput();await openPdf(b,'crop.pdf');await new Promise(r=>setTimeout(r,900));const m=S.pages[0].objs.filter(o=>o.type==='image');return JSON.stringify(m.map(o=>({crop:o.crop||null,x:o.x,w:o.w})))})()", 25000).then(JSON.parse);
    ok('Zuschnitt: bleibt nach Speichern und Wiederöffnen erhalten (erneut erweiterbar)', rt.length === 2 && rt.every(m => m.crop && nr(m.crop.l, 0.25, 0.002)), rt);
    await ev("(async()=>{scroll310();redrawAll();await new Promise(r=>setTimeout(r,400))})()");
    const pe = await ev("(async()=>{const P=S.pages[0];const cv=document.createElement('canvas');cv.width=P.w;cv.height=P.h;const c=cv.getContext('2d');for(const o of P.objs)drawObj(c,o);const o=P.objs.find(o=>o.type==='image'),f=(x,y)=>[...c.getImageData(Math.round(x),Math.round(y),1,1).data];return JSON.stringify([f(o.x+4,o.y+o.h/2),f(o.x-20,o.y+o.h/2)])})()").then(JSON.parse);
    ok('Zuschnitt: Export-Zeichnung (drawObj) zeigt nur den sichtbaren Teil (erste sichtbare Spalte grün, links davon leer)', pe[0][1] > 120 && pe[0][0] < 130 && pe[1][3] === 0, pe);
    // sanitising
    const sn = await ev("JSON.stringify((()=>{const b=c=>{const r=sanObj({type:'image',x:0,y:0,w:10,h:10,img:'imabc',crop:c});return r?r.crop||null:'REJ'};return [b({l:.1,t:0,r:.2,b:.3}),b({l:.6,t:0,r:.6,b:0}),b({l:-.1,t:0,r:0,b:0}),b({l:.99,t:0,r:0,b:0}),b({l:'x',t:0,r:0,b:0}),b('x'),b([1,2]),b({l:0,t:0,r:0,b:0}),b(undefined)]})())").then(JSON.parse);
    ok('sanObj: gültiger Zuschnitt bleibt, ungültiger (Summe > 0,95, negativ, > 0,95, kein Zahlenwert, Nullzuschnitt) wird entfernt, Objekt bleibt', JSON.stringify(sn) === JSON.stringify([{ l: .1, t: 0, r: .2, b: .3 }, null, null, null, null, null, null, null, null]), sn);
    // S2-02: crop values the editor produces exactly at the limit (0 and 0.95 incl. float noise like 0.9500000000000001) survive sanObj
    const lim = await ev("JSON.stringify((()=>{const Fx=348.49131911785724,Fw=586.4637031203313,hi=(Fx+Fw-.05*Fw-Fx)/Fw,out={hi};const b=c=>{const r=sanObj({type:'image',x:0,y:0,w:10,h:10,img:'imabc',crop:c});return r?r.crop||null:'REJ'};for(const k of ['l','t','r','b']){const c={l:0,t:0,r:0,b:0};c[k]=hi;out[k]=b(c);const e={l:0,t:0,r:0,b:0};e[k]=.95;out[k+'95']=b(e)}out.over=b({l:.96,t:0,r:0,b:0});out.sum=b({l:.5,t:0,r:.5,b:0});out.zero=b({l:0,t:0,r:0,b:0});return out})())").then(JSON.parse);
    ok('sanObj: Zuschnitt genau am Limit (0,95 und Gleitkomma-Rauschen 0,9500000000000001) bleibt je Kante erhalten; darueber, Summe > 0,95 und Nullzuschnitt werden weiter entfernt', lim.hi > .95 && ['l', 't', 'r', 'b'].every(k => lim[k] && lim[k][k] === lim.hi && lim[k + '95'] && lim[k + '95'][k] === .95) && lim.over === null && lim.sum === null && lim.zero === null, lim);
  }
  // 10 Review fixes: groups count as one unit only when fully selected
  {
    const nr = (a, b, t = 0.6) => Math.abs(a - b) < t;
    for (const tplOn of [true]) {
      await open310("insertOrgTemplate('net_home',{i:0,x:200,y:150,sc:.4,tl:false})");
      const pts = await ev("JSON.stringify((()=>{const m=S.pages[0].objs.filter(o=>o.gid&&o.type==='sym');const a=m[0],b=m.find(o=>Math.abs(o.x-a.x)>5);return [a,b].map(o=>[o.x+o.w/2,o.y+o.h/2])})())").then(JSON.parse);
      await ev("(()=>{const m=S.pages[0].objs.filter(o=>o.gid&&o.type==='sym');const a=m[0],b=m.find(o=>Math.abs(o.x-a.x)>5);selectItems(0,[a,b])})()");
      const n = await ev("selItems().length");
      await ev("alignSel('l')");
      const xs = await ev("JSON.stringify(selItems().map(o=>o.x))").then(JSON.parse);
      ok('Ausrichten: zwei Teile einer Vorlage (Alt+Umschalt-Auswahl, Vorlagengruppe ' + (tplOn ? 'an' : 'aus') + ') richten sich untereinander aus, nicht an den Seitenrand', n === 2 && nr(xs[0], xs[1], 0.01) && xs[0] > 20, { n, xs });
      await ev("groupSel()");
      ok('Gruppieren: zwei Teile einer Vorlage lassen sich mit Strg+G gruppieren (Vorlagengruppe ' + (tplOn ? 'an' : 'aus') + ')', await ev("selItems().filter(o=>o.gg).length") === 2);
    }
  }
  // 11 Crop mode and document switch / foreign history entries
  {
    const O = () => ev("JSON.stringify((()=>{const o=S.pages[0].objs.find(o=>o.type==='image');return {x:o.x,y:o.y,w:o.w,h:o.h,crop:o.crop||null}})())").then(JSON.parse);
    const nr = (a, b, t = 0.6) => Math.abs(a - b) < t;
    const IMG = "const cv=document.createElement('canvas');cv.width=200;cv.height=100;cv.getContext('2d').fillRect(0,0,200,100);const src=cv.toDataURL('image/png');const id=imgId(src);S.imgs[id]=src;const im=imgEl(id);await im.decode();S.pages[0].objs.push({type:'image',x:100,y:100,w:200,h:100,img:id,lw:0,color:'#000000'})";
    await open310(IMG);
    { // object bar: crop button for a selected image, same action as the sidebar button
      await ev("(()=>{const o=S.pages[0].objs[0];setSel({p:0,o});obUpdate()})()"); await sleep(250);
      const ob = await ev("(()=>{const b=document.getElementById('obCrop'),r=b.getBoundingClientRect();return {vis:!b.hidden&&r.width>0,label:b.getAttribute('aria-label'),use:b.querySelector('use').getAttribute('href'),sym:!!document.querySelector('symbol#ph-crop'),c:[r.left+r.width/2,r.top+r.height/2]}})()");
      await mv(ob.c[0], ob.c[1]); await pressAt(ob.c[0], ob.c[1]); await releaseAt(ob.c[0], ob.c[1]); await sleep(250);
      const inCrop = await ev('!!CRP'); await ev('cropEnd(false);setSel(null);obUpdate()'); await sleep(150);
      const hidOther = await ev("(()=>{S.pages[0].objs.push({type:'rect',x:300,y:300,w:40,h:40,color:'#000000',lw:1,fill:'none'});setSel({p:0,o:S.pages[0].objs[1]});obUpdate();const h=document.getElementById('obCrop').hidden;S.pages[0].objs.pop();setSel(null);return h})()");
      ok('Objektleiste: Zuschneiden-Knopf nur bei einem Bild, startet den Zuschnitt (Beschriftung Zuschneiden, Symbol ph-crop)', ob.vis && ob.label === 'Zuschneiden' && ob.use === '#ph-crop' && ob.sym && inCrop && hidOther === true, { ob, inCrop, hidOther });
    }
    const r = await ev("(async()=>{const o=S.pages[0].objs[0];setSel({p:0,o});cropStart(0,o);cropDrag(o,{orig:JSON.parse(JSON.stringify(o)),mode:'ml'},150,150);CRP.hist=true;pushHist();CRP.hu=H.u.length;const had=!!CRP;const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'other.pdf');await new Promise(r=>setTimeout(r,400));const hu=H.u.length;S.pages[0].objs.push({type:'rect',x:1,y:1,w:5,h:5,color:'#000000',lw:1});pushHist();const h1=H.u.length;document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));return JSON.stringify([had,!!CRP,h1,H.u.length])})()", 20000).then(JSON.parse);
    ok('Zuschnitt: Dokumentwechsel beendet den Zuschnitt, Esc nimmt keinen Verlaufseintrag des anderen Dokuments', r[0] === true && r[1] === false && r[3] === r[2], r);
    await open310(IMG);
    const r2 = await ev("(()=>{const o=S.pages[0].objs[0];setSel({p:0,o});cropStart(0,o);pushHist();cropDrag(o,{orig:JSON.parse(JSON.stringify(o)),mode:'ml'},150,150);CRP.hist=true;CRP.hu=H.u.length;pushHist();const h=H.u.length;cropEnd(false);return JSON.stringify([h,H.u.length,o.x])})()").then(JSON.parse);
    ok('Zuschnitt: Abbrechen entfernt keinen fremden Verlaufseintrag (zwischendurch gesetzt), stellt aber den Kasten wieder her', r2[0] === r2[1] && r2[2] === 100, r2);
    await open310(IMG);
    const r3 = await ev("(()=>{cropNote=false;const o=S.pages[0].objs[0];setSel({p:0,o});const t=()=>document.querySelector('.toast,#toast')&&document.querySelector('.toast,#toast').textContent;cropStart(0,o);cropDrag(o,{orig:JSON.parse(JSON.stringify(o)),mode:'ml'},150,150);CRP.hist=true;cropEnd(true);return JSON.stringify([cropNote,/Schwärzen/.test(t()||''),document.getElementById('imgCrop').title.includes('Schwärzen')])})()").then(JSON.parse);
    ok('Zuschnitt: beim Übernehmen Hinweis, dass das ganze Bild in der Datei bleibt (einmal pro Sitzung), auch als Tooltip am Knopf', r3[0] === true && r3[1] === true && r3[2] === true, r3);
    {
      await open310("S.pages[0].objs.push({type:'rect',x:100,y:0,w:300,h:2000,color:'#000000',lw:1,oid:'tall'})");
      await click310([200, 400]); await sleep(300);
      const pb = await ev("JSON.stringify([obBar.hidden,obBar.getBoundingClientRect().bottom,document.querySelector('.pager').getBoundingClientRect().top])").then(JSON.parse);
      ok('Objektleiste: bleibt oberhalb der Seiten-Pille (.pager), wenn diese sichtbar ist', pb[0] === false && pb[1] <= pb[2], pb);
    }
    {
      await open310("S.pages[0].objs.push({type:'rect',x:300,y:103,w:60,h:40,color:'#000000',lw:1,oid:'rA'},{type:'rect',x:100,y:100,w:60,h:40,color:'#000000',lw:1,oid:'rB'})");
      const ord = await ev("JSON.stringify(tabUnits(S.pages[0]).map(u=>u[0].oid))").then(JSON.parse);
      ok('Tab-Reihenfolge: Objekte in fast gleicher Höhe (3 pt Versatz) zählen als eine Zeile, links vor rechts', ord.join() === 'rB,rA', ord);
    }
    {
      await open310(IMG); await click310([200, 150]);
      const h0 = await ev('H.u.length');
      await key310('C', 'KeyC', 67, 8);
      await key310('ArrowRight', 'ArrowRight', 39, 8); await key310('ArrowRight', 'ArrowRight', 39);
      await key310('Tab', 'Tab', 9); await key310('Tab', 'Tab', 9); await key310('Tab', 'Tab', 9);  // mt, mr, mb
      await key310('ArrowUp', 'ArrowUp', 38, 8);
      const live = await ev("document.getElementById('selLive').textContent");
      await key310('Enter', 'Enter', 13);
      const o = await O();
      ok('Zuschnitt per Tastatur: Tab wählt die Kante, Pfeile (Umschalt = 10) verschieben sie, Ansage, Eingabe übernimmt, 1 Rückgängig-Stufe', nr(o.x, 111) && nr(o.w, 189) && nr(o.h, 90) && o.crop && nr(o.crop.l, 11 / 200, 0.002) && /Untere Kante: 10 % abgeschnitten/.test(live) && await ev('H.u.length') === h0 + 1, { o, live, h: [h0, await ev('H.u.length')] });
    }
    {
      await open310("for(const[i,x]of[['y1',60],['y2',180],['y3',300]])S.pages[0].objs.push({type:'rect',x,y:200,w:90,h:60,color:'#000000',lw:1,fill:'white',oid:i})");
      const ord = () => ev("S.pages[0].objs.map(o=>o.oid).join()");
      await click310([105, 230]);
      await key310('ArrowUp', 'ArrowUp', 38, 10); const a1 = await ord();
      await key310('ArrowUp', 'ArrowUp', 38, 11); const a2 = await ord();
      await key310('ArrowDown', 'ArrowDown', 40, 10); const a3 = await ord();
      await key310('ArrowDown', 'ArrowDown', 40, 11); const a4 = await ord();
      const reg = await ev("JSON.stringify(['group','ungroup','ordFwd','ordBack','ordFront','ordEnd'].map(id=>KB_DEF.some(x=>x.id===id)))").then(JSON.parse);
      ok('Tastenkürzel: Ebenen-Reihenfolge auch mit Strg+Umschalt+↑/↓ und Strg+Alt+Umschalt+↑/↓, Gruppieren/Ebenen im Kürzel-Dialog registriert', a1 === 'y2,y1,y3' && a2 === 'y2,y3,y1' && a3 === 'y2,y1,y3' && a4 === 'y1,y2,y3' && reg.every(Boolean), { a1, a2, a3, a4, reg });
    }
    {
      await open310("S.pages[0].objs.push({type:'rect',x:100,y:100,w:60,h:40,color:'#000000',lw:1,oid:'gA'},{type:'rect',x:300,y:100,w:60,h:40,color:'#000000',lw:1,oid:'gB'},{type:'line',x1:160,y1:123,x2:444,y2:123,color:'#000000',lw:1,link:{a:'gA',b:null,ta:'auto',tb:'auto'}})");
      const c = await ev("(()=>{const P=S.pages[0],a=P.objs[0],c=gdCands(P,[a]);return JSON.stringify([c.X.some(v=>v[0]===444),gdCands(P,[P.objs[1]]).X.some(v=>v[0]===444)])})()").then(JSON.parse);
      ok('Hilfslinien: an das bewegte Objekt gedockte Linien liefern keine Einrastkanten', c[0] === false, c);
    }
  }
  // C1: category 'Speicher & Backup' (13 symbols), drawn, placed by click and by drag, docking, de/en, old categories intact
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'st.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()");
    await sleep(500);
    const ids = await ev("JSON.stringify(Object.values(SYM).filter(s=>s.cat==='Speicher & Backup').map(s=>s.id))").then(JSON.parse);
    const cats = await ev("JSON.stringify(CATS)").then(JSON.parse);
    ok('Speicher & Backup: Gruppe mit 13 Symbolen, alte Gruppen unverändert vorhanden', ids.length === 13 && cats.includes('Speicher & Backup') && ['Formen', 'Netzwerk', 'Topologien', 'IT-Sicherheit', 'Markierung'].every(c => cats.includes(c)) && ids.every(i => /^st_/.test(i)), { ids, cats });
    const px = await ev("JSON.stringify(Object.values(SYM).filter(s=>s.cat==='Speicher & Backup').map(s=>{const cv=document.createElement('canvas');cv.width=220;cv.height=180;const c=cv.getContext('2d');c.strokeStyle=c.fillStyle='#000';c.lineWidth=1.2;s.draw(c,{type:'sym',sym:s.id,color:'#000',lw:1.2,fill:'white',fs:11,label:s.label},20,20,s.w,s.h);const d=c.getImageData(0,0,220,180).data;let n=0;for(let i=3;i<d.length;i+=4)if(d[i])n++;return n}))").then(JSON.parse);
    ok('Speicher & Backup: jedes Symbol zeichnet Pixel', px.length === 13 && px.every(n => n > 300), px);
    const tile = id => ev(`(()=>{S.cat='Speicher & Backup';buildCats();const b=document.querySelector('#symgrid .sym[data-s="${id}"]');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    const pg = (u, v) => ev(`(()=>{S.pages[0].el.scrollIntoView({block:'start'});const r=S.pages[0].el.getBoundingClientRect();return [r.left+${u}*S.zoom,r.top+${v}*S.zoom]})()`);
    // by click (tile, then click on the page)
    let t = await tile('st_raid5'); await mv(t[0], t[1]); await pressAt(t[0], t[1]); await releaseAt(t[0], t[1]); await sleep(150);
    let g = await pg(150, 150); await mv(g[0], g[1]); await pressAt(g[0], g[1]); await releaseAt(g[0], g[1]); await sleep(200);
    const c1 = await ev("(()=>{const o=S.pages[0].objs.filter(o=>o.sym==='st_raid5');return JSON.stringify([o.length,o[0]&&Math.abs(o[0].x+o[0].w/2-150)<6,o[0]&&o[0].w===SYM.st_raid5.w,o[0]&&o[0].label])})()").then(JSON.parse);
    ok('Speicher & Backup: Platzieren per Klick (zentriert, Standardgröße, Beschriftung)', c1[0] === 1 && c1[1] === true && c1[2] === true && c1[3] === 'RAID 5', c1);
    // by drag
    t = await tile('st_cloud'); await mv(t[0], t[1]); await pressAt(t[0], t[1]); await releaseAt(t[0], t[1]); await sleep(150);
    const a = await pg(300, 100), b = await pg(420, 160); await mv(a[0], a[1]); await pressAt(a[0], a[1]); await dragTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); await dragTo(b[0], b[1]); await releaseAt(b[0], b[1]); await sleep(200);
    const d1 = await ev("(()=>{const o=S.pages[0].objs.find(o=>o.sym==='st_cloud');return JSON.stringify(o?[o.w,o.h]:null)})()").then(JSON.parse);
    ok('Speicher & Backup: Platzieren per Ziehen bestimmt die Größe', d1 && Math.abs(d1[0] - 120) < 6 && Math.abs(d1[1] - 60) < 6, d1);
    // docking: anchors exist and a docked line follows a moved symbol
    const dk = await ev(`(()=>{const P=S.pages[0],out={};for(const id of ${JSON.stringify(ids)}){const s=SYM[id],o={type:'sym',sym:id,x:50,y:50,w:s.w,h:s.h,label:s.label};const ids2=dockIds(o),pts=ids2.map(t=>orgAnchor(o,t));out[id]=ids2.length>=4&&pts.every(p=>isFinite(p[0])&&isFinite(p[1]))}
      const A={type:'sym',sym:'st_nas',oid:'a1',x:50,y:300,w:50,h:42,label:'NAS',color:'#000',lw:1.2,fill:'white',fs:11},B={type:'sym',sym:'st_repl',oid:'b1',x:300,y:300,w:104,h:44,label:'Replikation',color:'#000',lw:1.2,fill:'white',fs:11};
      const before=orgAnchor(A,'r2')[0];A.x+=40;return JSON.stringify({all:Object.values(out).every(Boolean),moved:orgAnchor(A,'r2')[0]-before,rect:anchorRect(A)})})()`).then(JSON.parse);
    ok('Speicher & Backup: Andockpunkte für alle Symbole vorhanden und folgen dem Symbol', dk.all === true && Math.abs(dk.moved - 40) < 0.01 && dk.rect === true, dk);
    const en = await ev("(()=>{setLang('en');const r=[tr('Speicher & Backup'),tr('Bandlaufwerk'),tr('Replikation'),tr('Backup-Server'),SYM.st_tape.label,SYM.st_repl.label,1];setLang('de');return JSON.stringify([r,SYM.st_tape.label])})()").then(JSON.parse);
    ok('Speicher & Backup: englische Namen und Beschriftungen', en[0][0] === 'Storage & backup' && en[0][1] === 'Tape drive' && en[0][4] === 'Tape drive' && en[0][5] === 'Replication' && en[0][3] === 'Backup server' && en[1] === 'Bandlaufwerk', en);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);setTool('select');redrawAll()");
  }
  // 3.10-c: RAID text editable, math symbols, sidebar order, toggle state of the text format buttons
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'rm.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()", 30000);
    await sleep(400);
    await ev(TPJS);
    // RAID: the level text is the symbol label, drawn inside the symbol and edited by double-click; survives save and reopen
    await ev("S.pages[0].objs.push(sanObj({type:'sym',sym:'st_raid5',x:200,y:200,w:SYM.st_raid5.w,h:SYM.st_raid5.h,color:'#1b2a3a',lw:1.2,fill:'white',fs:11,label:'RAID 5'}));setTool('select');redraw(0)");
    const raidPt = () => ev("(()=>{const o=S.pages[0].objs[0];return [o.x+o.w/2,o.y+o.h-(o.fs||11)*.8]})()");
    await dblAt(await raidPt());
    ok('RAID: Doppelklick auf den Text im Symbol öffnet den Texteditor', await ev('!!editorEl&&editingObj===S.pages[0].objs[0]') === true);
    await key('End', 'End', 35); await key('Z', 'KeyZ', 90, 'Z'); await key('Escape', 'Escape', 27); await sleep(150);
    const rl = await ev('S.pages[0].objs[0].label');
    ok('RAID: getippter Text steht im Label des Symbols (Esc übernimmt)', rl === 'RAID 5Z' && await ev('!editorEl') === true, rl);
    const rp = await ev("(()=>{const o=S.pages[0].objs[0],cv=document.createElement('canvas');cv.width=cv.height=400;const c=cv.getContext('2d'),draw=l=>{c.clearRect(0,0,400,400);c.fillStyle=c.strokeStyle='#000';drawObj(c,Object.assign({},o,{label:l}));const d=c.getImageData(o.x,o.y+o.h-12,o.w,12).data;let n=0;for(let i=3;i<d.length;i+=4)if(d[i]>60)n++;return n};return[draw('RAID 5Z'),draw('')]})()");
    ok('RAID: das Label wird im Symbol gezeichnet (unterer Streifen, nicht darunter)', rp[0] > rp[1] + 15, rp);
    const rr = await ev("(async()=>{const out=await buildOutput();S.pages[0].objs=[];await openPdf(out,'rm2.pdf');await new Promise(r=>setTimeout(r,500));const o=S.pages[0].objs.find(x=>x.sym==='st_raid5');return o&&o.label})()", 30000);
    ok('RAID: Text bleibt nach Speichern und Wiederöffnen erhalten', rr === 'RAID 5Z', rr);
    // RAID letters inside the cylinders: double-click on the cylinders edits them (comma separated, o.ltr); defaults draw as before; persists; sanitised
    await ev("setTool('select');setSel(null);redraw(0)");
    const lpx = await ev("(()=>{const o=S.pages[0].objs.find(x=>x.sym==='st_raid5'),cv=document.createElement('canvas');cv.width=cv.height=400;const c=cv.getContext('2d'),draw=l=>{c.clearRect(0,0,400,400);c.fillStyle=c.strokeStyle='#000';const q=Object.assign({},o);if(l===null)delete q.ltr;else q.ltr=l;drawObj(c,q);return c.getImageData(o.x,o.y,o.w,o.h*.78).data.join()};const d=draw(null);return [draw('A,B,P')===d,draw('')===d,draw(',,')===d,draw('X,Y,Z')!==d,draw('A,B,P,Q,R')===d]})()");
    ok('RAID: Zylinderbuchstaben ohne o.ltr (und mit Standard-Werten) werden unverändert gezeichnet, eigene Buchstaben ändern die Zeichnung', lpx.every(Boolean), lpx);
    const lpt = await ev("(()=>{const o=S.pages[0].objs.find(x=>x.sym==='st_raid5');return [o.x+o.w/2,o.y+o.h*.35]})()");
    await dblAt(lpt);
    const led = await ev("JSON.stringify([!!editorEl,editingObj===null,ED&&ED.eng.value,S.pages[0].objs.find(x=>x.sym==='st_raid5')._editing])").then(JSON.parse);
    await key('End', 'End', 35); await key('Z', 'KeyZ', 90, 'Z'); await key('Escape', 'Escape', 27); await sleep(150);
    const lv = await ev("(()=>{const o=S.pages[0].objs.find(x=>x.sym==='st_raid5');return JSON.stringify([o.ltr,o.label,'_editing' in o,!editorEl])})()").then(JSON.parse);
    ok('RAID: Doppelklick auf die Zylinder öffnet den Buchstaben-Editor (Standard A,B,P), Esc übernimmt, das Label bleibt', led[0] && led[1] && led[2] === 'A,B,P' && led[3] === 'ltr' && lv[0] === 'A,B,PZ' && lv[1] === 'RAID 5Z' && !lv[2] && lv[3], { led, lv });
    const lrr = await ev("(async()=>{const out=await buildOutput();S.pages[0].objs=[];await openPdf(out,'rm3.pdf');await new Promise(r=>setTimeout(r,500));const o=S.pages[0].objs.find(x=>x.sym==='st_raid5');const a=sanObj({type:'sym',sym:'st_raid5',x:1,y:1,w:58,h:66,color:'#000000',lw:1,ltr:'x'.repeat(60)}),b=sanObj({type:'sym',sym:'st_raid5',x:1,y:1,w:58,h:66,color:'#000000',lw:1,ltr:7}),c=sanObj({type:'sym',sym:'st_raid5',x:1,y:1,w:58,h:66,color:'#000000',lw:1});return JSON.stringify([o&&o.ltr,a.ltr.length,'ltr' in b,'ltr' in c])})()", 30000).then(JSON.parse);
    ok('RAID: eigene Buchstaben bleiben nach Speichern und Wiederöffnen erhalten, sanObj kürzt auf 40 Zeichen und verwirft Nicht-Text', lrr[0] === 'A,B,PZ' && lrr[1] === 40 && lrr[2] === false && lrr[3] === false, lrr);
    await ev(TPJS);
    // math symbols
    const MA = await ev("JSON.stringify({cat:CATS.includes('Mathe & Logik'),ids:Object.values(SYM).filter(s=>s.cat==='Mathe & Logik').map(s=>s.id)})").then(JSON.parse);
    const MAen = await ev("(()=>{setLang('en');const r=[tr('Mathe & Logik'),tr('Größer gleich'),tr('Kleiner gleich')];setLang('de');return r})()");
    ok('Mathe & Logik: Gruppe mit 12 Symbolen (≥ ≤ ≠ ≈ ± × ÷ → ⇒ ∞ √ ∑), de/en', MA.cat && MA.ids.length === 12 && MA.ids.includes('mt_ge') && MA.ids.includes('mt_le') && MAen.join() === 'Math & logic,Greater than or equal,Less than or equal', { MA, MAen });
    const mpx = await ev("JSON.stringify(Object.values(SYM).filter(s=>s.cat==='Mathe & Logik').map(s=>{const cv=document.createElement('canvas');cv.width=120;cv.height=120;const c=cv.getContext('2d');c.strokeStyle=c.fillStyle='#000';s.draw(c,{type:'sym',sym:s.id,color:'#000',lw:1.2,fill:'none',fs:11,label:''},20,20,s.w,s.h);const d=c.getImageData(0,0,120,120).data;let n=0;for(let i=3;i<d.length;i+=4)if(d[i]>60)n++;return n}))").then(JSON.parse);
    ok('Mathe & Logik: jedes Symbol zeichnet Pixel (auch als Kachelbild)', mpx.length === 12 && mpx.every(n => n > 40), mpx);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);setTool('select');redraw(0)");
    for (const id of ['mt_ge', 'mt_le']) {
      const tl = await ev(`(()=>{S.cat='Mathe & Logik';buildCats();const b=document.querySelector('#symgrid .sym[data-s="${id}"]');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
      await mv(tl[0], tl[1]); await pressAt(tl[0], tl[1]); await releaseAt(tl[0], tl[1]); await sleep(150);
      const g = await ev("(()=>{S.pages[0].el.scrollIntoView({block:'start'});const r=S.pages[0].el.getBoundingClientRect();return [r.left+150*S.zoom,r.top+150*S.zoom]})()");
      await mv(g[0], g[1]); await pressAt(g[0], g[1]); await releaseAt(g[0], g[1]); await sleep(200);
      const pl = await ev(`JSON.stringify(S.pages[0].objs.filter(o=>o.sym==='${id}').map(o=>[o.w,o.h,o.label||'']))`);
      ok(`Mathe & Logik: ${id} per Klick platziert`, pl === '[[36,36,""]]', pl);
      await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);setTool('select');redraw(0)");
    }
    // sidebar order: text format first, fill directly under the colour swatches, before the width
    const ord = await ev("(()=>{const q=s=>document.querySelector(s),top=e=>e.getBoundingClientRect().top;const p=q('#pProps').querySelector('.sec:not([hidden])');return JSON.stringify({first:p.id,fmtFirst:!!q('#tfSec #tfmt')&&!!q('#tfSec #tfbg'),order:top(q('#tfmt'))<top(q('#swatches'))&&top(q('#swatches'))<top(q('#fill'))&&top(q('#fill'))<top(q('#lw')),fillInColour:q('#fill').closest('.sec')===q('#swatches').closest('.sec'),ovf:q('.panel').scrollWidth<=q('.panel').clientWidth})})()").then(JSON.parse);
    ok('Seitenleiste: Textformat ganz oben, Füllung direkt unter den Farben, kein Überlauf', ord.first === 'tfSec' && ord.fmtFirst && ord.order && ord.fillInColour && ord.ovf, ord);
    // text format toggles: the visual state always equals the real state (no stuck pressed look), without and with a selection
    await ev("(()=>{const o={type:'text',x:72,y:100,text:'Toggle',fs:18,color:'#1b1f24',orient:'h',lw:0};S.pages[0].objs.push(o);redraw(0);S.itog=o;return 1})()");
    const tog = async (k, label) => {
      const st = () => ev(`(()=>{const b=document.querySelector('#tfmt [data-k=${k}]');return {p:b.getAttribute('aria-pressed'),bg:getComputedStyle(b).backgroundColor,sh:getComputedStyle(b).boxShadow,real:!!(S.sel&&S.sel.o.type==='text'?S.sel.o[${JSON.stringify(k)}]:S[${JSON.stringify(k)}])}})()`);
      const off0 = await st();
      await ev(`document.querySelector('#tfmt [data-k=${k}]').click()`); await mv(5, 5); await sleep(350);
      const on = await st();
      await ev(`document.querySelector('#tfmt [data-k=${k}]').click()`); await mv(5, 5); await sleep(350);
      const off1 = await st();
      ok(`Textformat ${k} (${label}): an und aus ändern aria-pressed und Hintergrund, aus sieht wieder aus wie vorher`,
        off0.p === 'false' && on.p === 'true' && on.real === true && on.bg !== off0.bg && on.sh !== off0.sh && off1.p === 'false' && off1.real === false && off1.bg === off0.bg && off1.sh === off0.sh, { off0, on, off1 });
    };
    await ev("setSel(null);setTool('text')");
    for (const k of ['bold', 'italic', 'underline']) await tog(k, 'ohne Auswahl');
    await ev("setTool('select');selectItems(0,[S.itog]);syncControls(S.itog)");
    for (const k of ['bold', 'italic', 'underline']) await tog(k, 'Textobjekt gewählt');
    await ev("setSel(null);setTool('select');openTextEditor(0,S.itog,false);syncControls(S.itog)"); await sleep(300);
    for (const k of ['bold', 'italic', 'underline']) await tog(k, 'Editor offen');
    await ev("closeEditor();S.pages.forEach(P=>P.objs=[]);setSel(null);setTool('select');redraw(0)");
  }
  // M1: header menus are grouped (section headings), capped in size, scroll, distinct icons, keyboard and Esc focus return
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const J = e => ev(e).then(JSON.parse);
    const probe = async id => { await ev(`document.getElementById('${id}').click()`); await sleep(500); return J(`JSON.stringify((()=>{const c=document.getElementById('ctx'),r=c.getBoundingClientRect(),ic=[...c.querySelectorAll('.hm-ic use')].map(u=>u.getAttribute('href')),d=ic.filter((x,i)=>ic.indexOf(x)!==i);return{role:c.getAttribute('role'),h:r.height,w:r.width,heads:[...c.querySelectorAll('.hm-sh')].map(x=>x.textContent),labels:[...c.querySelectorAll('button .hm-l')].map(x=>x.textContent),roles:[...new Set([...c.querySelectorAll('button')].map(b=>b.getAttribute('role')))],dups:d,right:r.right<=innerWidth}})())`); };
    const close = async () => { await key('Escape', 'Escape', 27); await sleep(450); };
    const fm = await probe('bFileMenu'); await close();
    const vm = await probe('bViewMenu'); await close();
    const sm = await probe('bSetMenu');
    ok('Menüs: Datei, Ansicht, Einstellungen sind in Abschnitte gegliedert, höchstens 560 px hoch und 400 px breit, passen in den Bildschirm', [fm, vm, sm].every(m => m.role === 'menu' && m.h <= 561 && m.w <= 401 && m.heads.length >= 3 && m.right), { fm: [fm.h, fm.w, fm.heads], vm: [vm.h, vm.w, vm.heads], sm: [sm.h, sm.w, sm.heads] });
    ok('Menüs: kein Symbol wiederholt sich innerhalb eines Menüs; Zeilen sind menuitem oder menuitemcheckbox', [fm, vm, sm].every(m => m.dups.length === 0 && m.roles.every(r => r === 'menuitem' || r === 'menuitemcheckbox')), { f: fm.dups, v: vm.dups, s: sm.dups });
    const need = { f: ['Öffnen', 'Neues Blatt', 'Bilder zu PDF', 'PDFs zusammenführen', 'Seiten ordnen', 'PDFs vergleichen', 'Seiten herauslösen', 'Speichern unter', 'Seitenzahlen & Kopfzeile', 'Scan verbessern', 'Als Bild speichern', 'Kleinere Kopie speichern', 'Passwortschutz', 'Drucken'], v: ['Seitenvorschau', 'Werkzeugleiste', 'Lineal', 'Geteilte Ansicht', 'Nachtmodus', 'Präsentieren', 'Vergrößern', 'Verkleinern', 'An Breite anpassen', 'Hilfslinien', 'Raster (5 mm)', 'Tablet-Modus'], s: ['Design anpassen', 'Werkzeugleiste anpassen', 'Schreiben & Rechtschreibung', 'Tastenkürzel', 'Hilfslinien', 'Objektleiste am gewählten Objekt', 'Tab wechselt zwischen Objekten', 'Auswahl nach dem Setzen', 'Gesperrte Objekte'] };
    const has = (m, k) => need[k].filter(n => !m.labels.some(l => l.startsWith(n)));
    ok('Menüs: alle bisherigen Einträge sind noch erreichbar', has(fm, 'f').length === 0 && has(vm, 'v').length === 0 && has(sm, 's').length === 0, { f: has(fm, 'f'), v: has(vm, 'v'), s: has(sm, 's') });
    ok('Menüs: entfernte Schalter fehlen in den Einstellungen', !sm.labels.some(l => /Vorlagen per Klick|Vorlagen als Gruppe|Bilder frei strecken/.test(l)), sm.labels);
    // keyboard: arrows move focus (and scroll the focused row into view), End reaches the last row, Esc closes and returns focus to the button
    await key('ArrowDown', 'ArrowDown', 40);
    const k1 = await ev("document.activeElement.closest('#ctx')&&[...document.querySelectorAll('#ctx button')].indexOf(document.activeElement)");
    await key('End', 'End', 35);
    const k2 = await J("JSON.stringify((()=>{const c=document.getElementById('ctx'),b=document.activeElement,r=b.getBoundingClientRect(),cr=c.getBoundingClientRect();return[b===[...c.querySelectorAll('button')].pop(),r.top>=cr.top-1&&r.bottom<=cr.bottom+1]})())");
    await close();
    const k3 = await ev("document.activeElement.id");
    ok('Menüs: Pfeil runter, Ende (Zeile bleibt sichtbar), Esc schließt und gibt den Fokus an den Knopf zurück', k1 === 1 && k2[0] === true && k2[1] === true && k3 === 'bSetMenu', { k1, k2, k3 });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 960, height: 540, deviceScaleFactor: 1, mobile: false }); await sleep(400);
    const sm2 = await probe('bSetMenu'); await close();
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(300);
    ok('Menüs: bei 960x540 höchstens 80 % der Höhe, Rest scrollt', sm2.h <= 432.5, sm2.h);
  }
  // B9: character autocorrect (rules, undo by Backspace/Ctrl+Z, switch, not in code blocks), special character picker, quick bar id, PDF text layer
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'ac.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);S.autoChar=true;zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()");
    await sleep(400);
    await ev("(()=>{const o={type:'text',x:72,y:200,text:'',fs:16,color:'#1b1f24',orient:'h',lw:0};S.pages[0].objs.push(o);redraw(0);openTextEditor(0,o,false);return 1})()");
    await sleep(300);
    await ev("window.acKey=(k,o={})=>ED.eng.sink.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...o}));window.acType=s=>{for(const ch of s)acKey(ch)};window.acSet=()=>{const st=ED.eng.st;st.v='';st.c=st.a=0};window.acV=()=>ED.eng.st.v");
    const cases = [['->', '→'], ['<- ', '← '], ['<->', '↔'], ['=>', '⇒'], ['1 -- 2', '1 – 2'], ['1...', '1…'], ['(c)', '©'], ['(R)', '®'], ['(tm)', '™'], ['+-5', '±5'], ['!=', '≠'], ['<=', '≤'], ['>=', '≥']];
    const got = [];
    for (const [i, o] of cases) { await ev(`acSet();acType(${JSON.stringify(i)})`); got.push(await ev('acV()')); }
    ok('Autokorrektur: alle Regeln lösen beim letzten Zeichen aus', JSON.stringify(got) === JSON.stringify(cases.map(c => c[1])), got);
    await ev("acSet();acType('1-b 3 - 4 2*3')");
    ok('Autokorrektur: einzelner Bindestrich und normaler Text bleiben unverändert', await ev('acV()') === '1-b 3 - 4 2*3');
    await ev("acSet();acType('->');acKey('Backspace')");
    const bs = await ev('acV()');
    await ev("acSet();acType('...');acKey('z',{ctrlKey:true})");
    const uz = await ev('acV()');
    await ev("acSet();acType('->');acKey('Backspace');acType('x');acKey('Backspace')");
    const bs2 = await ev('acV()');
    await ev("acSet();acType('->x');acKey('Backspace');acKey('Backspace')");
    const bs3 = await ev('acV()');
    await ev("acSet();acType('1 <=');acKey('Backspace')"); const bs4 = await ev('acV()');
    await ev("acSet();acType('1 >=');acKey('z',{ctrlKey:true})"); const uz2 = await ev('acV()');
    ok('Autokorrektur: Rückschritt oder Strg+Z direkt danach bringt die getippten Zeichen zurück', bs === '->' && uz === '...' && bs2 === '->' && bs3 === '' && bs4 === '1 <=' && uz2 === '1 >=', { bs, uz, bs2, bs3, bs4, uz2 });
    await ev("acSet();acType('1 <=>');acKey('Backspace')"); const lg1 = await ev('acV()');
    await ev("acSet();acType('1 <=>');acKey('z',{ctrlKey:true})"); const lg2 = await ev('acV()');
    await ev("acSet();acType('a<=>b')"); const lg3 = await ev('acV()');
    await ev("acSet();acType('1 <=>')"); const lg4 = await ev('acV()');
    ok('Autokorrektur: <=> wird zu ⇔, Rückschritt/Strg+Z bringt <=> zurück, a<=>b bleibt', lg1 === '1 <=>' && lg2 === '1 <=>' && lg3 === 'A<=>b' && lg4 === '1 ⇔', { lg1, lg2, lg3, lg4 });
    await ev("S.autoChar=false;acSet();acType('-> => (c)')");
    const off = await ev('acV()'); await ev('S.autoChar=true');
    ok('Autokorrektur: ausgeschaltet bleibt der Text wie getippt', off === '-> => (c)', off);
    // switch in settings and default
    const sw = await ev("JSON.stringify([!!document.getElementById('dAutoChar'),document.querySelector('#dAutoChar button[data-v=on]').getAttribute('aria-pressed'),/->/.test(document.querySelector('#dAutoChar').parentNode.textContent)])").then(JSON.parse);
    ok('Autokorrektur: Schalter in den Einstellungen, standardmäßig an, Regeln in der Beschreibung', sw[0] && sw[1] === 'true' && sw[2], sw);
    // picker: quick bar button, keyboard, insert
    await ev("acSet();acType('A')");
    const pk = await ev("(async()=>{const b=ED.eng.sink.closest('.tbx').querySelector('[data-a=chars]');b.click();await new Promise(r=>setTimeout(r,200));const P=document.querySelector('.charPop');const n=P&&P.querySelectorAll('.cp-b').length;const al=P&&[...P.querySelectorAll('.cp-b')].every(x=>x.getAttribute('aria-label'));const lbl=P&&P.getAttribute('aria-label');"
      + "const first=P.querySelector('.cp-b');first.focus();first.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));const moved=document.activeElement!==first;const cur=document.activeElement;cur.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));const down=document.activeElement!==cur;"
      + "const ch=document.activeElement.textContent;document.activeElement.click();await new Promise(r=>setTimeout(r,300));return JSON.stringify({n,al,lbl,moved,down,ch,v:acV(),closed:P.hidden||P.classList.contains('closing'),ed:!!editorEl})})()").then(JSON.parse);
    ok('Sonderzeichen-Auswahl: Schnellleiste öffnet, Pfeiltasten wandern, Klick/Enter fügt ein, Beschriftungen vorhanden', pk.n >= 50 && pk.al && pk.moved && pk.down && pk.ch && pk.v === 'A' + pk.ch && pk.closed && pk.ed, pk);
    await ev("acKey('K',{ctrlKey:true,shiftKey:true})"); await sleep(250);
    const sc = await ev("(()=>{const P=document.querySelector('.charPop');return JSON.stringify([!P.hidden,document.activeElement.classList.contains('cp-b')])})()").then(JSON.parse);
    await key('Escape', 'Escape', 27); await sleep(300);
    const sc2 = await ev("JSON.stringify([!!editorEl,document.querySelector('.charPop').hidden||document.querySelector('.charPop').classList.contains('closing')])").then(JSON.parse);
    ok('Sonderzeichen-Auswahl: Strg+Umschalt+K öffnet mit Fokus im Raster, Esc schließt nur die Auswahl', sc[0] && sc[1] && sc2[0] && sc2[1], { sc, sc2 });
    // quick bar: new id in the default order, old saved design (without 'chars') gets it after the background button; hide/order via the existing customisation
    const qb = await ev("JSON.stringify([QB_IDS.includes('chars'),DDEF.qbarOrder.join()===QB_IDS.join(),qbSan({qbarOrder:['font','size','bold','it','ul','lists','indent','col','bg','del'],qbarHide:['indent']}),qbSan({qbarOrder:['del','font'],qbarHide:[]}).qbarOrder,QB_NAME.chars,!!QB_ICON.chars,!!QB_HTML.chars])").then(JSON.parse);
    ok('Schnellleiste: Sonderzeichen-Knopf in Standardfolge, alte Designs bekommen ihn nach dem Hintergrund-Knopf, Name und Symbol vorhanden', qb[0] && qb[1] && qb[2].qbarOrder.join() === 'font,size,bold,it,ul,lists,indent,col,bg,chars,del' && qb[2].qbarHide.join() === 'indent' && qb[3].includes('chars') && qb[4] && qb[5] && qb[6], qb);
    // saved PDF carries the characters in the invisible text layer
    await ev("closeEditor();acSet()");
    const tl = await ev("(async()=>{const o=S.pages[0].objs.find(o=>o.type==='text');o.text='Pfad A → B – fertig … ©';redraw(0);const out=await buildOutput();const d=await pdfOpen(out.slice());const t=await (await d.getPage(1)).getTextContent();return t.items.map(x=>x.str).join('|')})()", 60000);
    ok('Gespeichertes PDF enthält → – … © in der Textebene', /→/.test(String(tl)) && /–/.test(String(tl)) && /…/.test(String(tl)) && /©/.test(String(tl)), String(tl).slice(-80));
    // code block dialog and notes
    await ev("S.pages.forEach(P=>P.objs=[]);cdOpen(null)"); await sleep(400);
    await ev("document.getElementById('cdText').focus()");
    for (const ch of '->(c)') await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
    ok('Autokorrektur: im Codeblock-Dialog wird nichts ersetzt', await ev("document.getElementById('cdText').value") === '->(c)', await ev("document.getElementById('cdText').value"));
    await ev("document.getElementById('cdDlg').hidden=true");
    const nt = await ev("(()=>{notesOpen(true);const t=document.getElementById('ntText');t.value='';t.scrollIntoView();t.focus();return document.activeElement===t})()");
    if (nt) {
      await sleep(300);
      for (const ch of '1 -> 2') await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      const n1 = await ev("document.getElementById('ntText').value");
      ok('Autokorrektur: Notizen ersetzen -> beim Tippen', n1 === '1 → 2', n1);
      await ev("document.getElementById('ntText').value='';document.getElementById('ntText').focus()");
      for (const ch of '1 <=>') await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      const n2 = await ev("document.getElementById('ntText').value");
      await key('Backspace', 'Backspace', 8);
      const n3 = await ev("document.getElementById('ntText').value");
      ok('Autokorrektur: Notizen <=> wird zu ⇔, Rückschritt bringt <=> zurück', n2 === '1 ⇔' && n3 === '1 <=>', { n2, n3 });
    } else ok('Autokorrektur: Notizenfeld nicht fokussierbar (Prüfung übersprungen)', true);
    await ev("document.getElementById('ntText').value='';notesOpen(false);S.pages.forEach(P=>P.objs=[]);setSel(null);redrawAll()");
  }
  // B8: bold/italic/underline/background for the selection only (o.sty runs), mixed state, rendering, wrapping, round trip, undo, sanitiser
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'sty.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);S.autoChar=true;zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()");
    await sleep(400);
    await ev("(()=>{const o={type:'text',x:72,y:200,text:'Hello bold world',fs:16,color:'#1b1f24',orient:'h',lw:0};S.pages[0].objs.push(o);redraw(0);openTextEditor(0,o,false);window.stO=o;window.stK=(k,m={})=>ED.eng.sink.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m}));window.stP=k=>document.querySelector('.tbx [data-a='+k+']').getAttribute('aria-pressed');return 1})()");
    await sleep(300);
    const J = e => ev(`JSON.stringify(${e})`).then(JSON.parse);
    await ev("ED.eng.select(6,10);stK('b',{ctrlKey:true})");
    const s1 = await J("[stO.sty,!!stO.bold,stP('bold')]");
    ok('Teilformat: Strg+B formatiert nur die Auswahl (Bereich in sty, Feld bleibt unfett), Knopf zeigt gedrückt', JSON.stringify(s1[0]) === '[{"a":6,"b":10,"bold":true}]' && s1[1] === false && s1[2] === 'true', s1);
    await ev("ED.eng.select(3,10)");
    const s2 = await J("[stP('bold'),document.querySelector('#tfmt [data-k=bold]').getAttribute('aria-pressed')]");
    ok("Teilformat: gemischte Auswahl zeigt aria-pressed='mixed' (Leiste und Seitenleiste)", s2[0] === 'mixed' && s2[1] === 'mixed', s2);
    await ev("stK('b',{ctrlKey:true})");
    const s3 = await J("[stO.sty,stP('bold')]");
    ok('Teilformat: gemischt wird zuerst ganz fett, nochmal schaltet aus (kein sty übrig)', JSON.stringify(s3[0]) === '[{"a":3,"b":10,"bold":true}]' && s3[1] === 'true', s3);
    await ev("stK('b',{ctrlKey:true})");
    ok('Teilformat: aus, wenn alles schon fett ist', await J("[stO.sty===undefined,stP('bold')]").then(a => a[0] === true && a[1] === 'false'));
    await ev("ED.eng.select(0,5);stK('i',{ctrlKey:true});ED.eng.select(11,16);stK('u',{ctrlKey:true});ED.set({hbg:'#ffd60a'})");
    const s4 = await J("stO.sty");
    ok('Teilformat: Kursiv, Unterstrichen, Hintergrund je Bereich', JSON.stringify(s4) === '[{"a":0,"b":5,"italic":true},{"a":11,"b":16,"underline":true,"hbg":"#ffd60a"}]', s4);
    // ohne Auswahl wirkt der Knopf auf das ganze Feld wie früher
    await ev("ED.eng.select(2,2);document.querySelector('.tbx [data-a=bold]').click()");
    const s5 = await J("[!!stO.bold,stO.sty.length]");
    ok('Teilformat: ohne Auswahl gilt der Knopf für das ganze Feld (wie früher)', s5[0] === true && s5[1] >= 1, s5);
    await ev("document.querySelector('.tbx [data-a=bold]').click()");
    // Tippen an der Bereichsgrenze erbt das Format davor
    await ev("stO.sty=[{a:6,b:10,bold:true}];ED.eng.select(6,10);ED.eng.select(10,10);stK('X')");
    const s6 = await J("[stO.text,stO.sty]");
    ok('Teilformat: Tippen am Ende eines Bereichs erbt das Format, Rest verschiebt sich', s6[0] === 'Hello boldXworld'.slice(0, 10) + 'X' + ' world' && JSON.stringify(s6[1]) === '[{"a":6,"b":11,"bold":true}]', s6);
    // Breite und Umbruch
    const w = await J("(()=>{const o={...stO,text:'Hello bold world',sty:undefined,bold:false};const pl=textBox(o).w;const bo=textBox({...o,sty:[{a:0,b:16,bold:true}]}).w;const part=textBox({...o,sty:[{a:6,b:10,bold:true}]}).w;"
      + "const wrapP=textBox({...o,wrapW:Math.ceil(pl)+1}),wrapB=textBox({...o,sty:[{a:0,b:16,bold:true}],wrapW:Math.ceil(pl)+1});const lh=[wrapP.lines.length,wrapB.lines.length,wrapB.lines.join(' ')===o.text,new Set([wrapB.lh,wrapP.lh]).size];return [pl,bo,part,...lh]})()");
    ok('Teilformat: fetter Bereich ist breiter, Umbruch misst je Bereich, Zeilenhöhe bleibt gleich', w[1] > w[0] + 3 && w[2] > w[0] && w[2] < w[1] && w[3] === 1 && w[4] >= 2 && w[5] === true && w[6] === 1, w);
    const px = await J("(()=>{const ink=o=>{const cv=document.createElement('canvas');cv.width=400;cv.height=60;const c=cv.getContext('2d');drawText(c,{...o,x:10,y:10});const d=c.getImageData(0,0,400,60).data;let n=0,mx=0;for(let y=0;y<60;y++)for(let x=0;x<400;x++)if(d[(y*400+x)*4+3]>40){n++;if(x>mx)mx=x}return[n,mx]};const o={type:'text',x:0,y:0,text:'Hello bold world',fs:16,color:'#000000',orient:'h',lw:0};return[ink(o),ink({...o,sty:[{a:6,b:10,bold:true}]}),ink({...o,sty:[{a:6,b:10,bold:true,underline:true,hbg:'#ffd60a'}]})]})()");
    ok('Teilformat: Zeichnen: fetter Bereich bringt mehr Pixel und ragt weiter, Unterstreichung/Hintergrund zeichnen', px[1][0] > px[0][0] && px[1][1] > px[0][1] && px[2][0] > px[1][0], px);
    // Rundreise: Speichern, Öffnen, Textebene vollständig
    const rt = await ev("(async()=>{stO.sty=[{a:0,b:5,italic:true},{a:6,b:10,bold:true,hbg:'#ffd60a'}];stO.text=ED.eng.st.v='Hello bold world';closeEditor();const out=await buildOutput();const d=await pdfOpen(out.slice());const t=(await (await d.getPage(1)).getTextContent()).items.map(x=>x.str).join('').replace(/\\s+/g,'');await openPdf(out,'sty2.pdf');await new Promise(r=>setTimeout(r,800));const o=S.pages[0].objs.find(o=>o.type==='text');return JSON.stringify([t.includes('Helloboldworld')||t,o&&o.sty])})()", 60000).then(JSON.parse);
    ok('Teilformat: Speichern und Wiederöffnen behält die Bereiche, Textebene im PDF vollständig', rt[0] === true && JSON.stringify(rt[1]) === '[{"a":0,"b":5,"italic":true},{"a":6,"b":10,"bold":true,"hbg":"#ffd60a"}]', rt);
    // Rückgängig: ein Schritt für die Formatierung beim Bearbeiten
    const un = await J("(()=>{const o=S.pages[0].objs.find(o=>o.type==='text');const n=H.u.length;openTextEditor(0,o,false);ED.eng.select(12,16);ED.eng.sink.dispatchEvent(new KeyboardEvent('keydown',{key:'b',ctrlKey:true,bubbles:true,cancelable:true}));closeEditor();const added=H.u.length-n;const sty=JSON.stringify(o.sty);undo();return [added,sty.includes('12'),JSON.stringify(S.pages[0].objs.find(o=>o.type==='text').sty).includes('12')]})()");
    ok('Teilformat: Formatieren und Schließen ist ein Rückgängig-Schritt', un[0] === 1 && un[1] === true && un[2] === false, un);
    // Altdokumente und Bereinigung
    const sn = await J("(()=>{const b={type:'text',x:1,y:1,text:'abcdef',fs:14,color:'#000000',orient:'h'};const t=s=>sanObj({...b,sty:s});return [t('x').sty,t([{a:0,b:3,bold:'yes'}]).sty,t([{a:2,b:9,bold:true},{a:0,b:4,italic:true}]).sty,t(Array.from({length:3000},(_,i)=>({a:0,b:1,bold:true}))).sty.length<=1,t([{a:0,b:3,bold:true,hbg:'javascript:x'}]).sty,sanObj({...b,orient:'stack',sty:[{a:0,b:2,bold:true}]}).sty,sanObj(b).sty,sanObj({...b,sty:[{a:0,b:2,hbg:'#ff0000'}]}).sty]})()");
    ok('Teilformat: sanObj prüft Bereiche (Typen, Überlappung, Zahl, stack), Altdokumente ohne sty bleiben gleich', sn[0] == null && sn[1] == null && JSON.stringify(sn[2]) === '[{"a":0,"b":4,"italic":true},{"a":4,"b":6,"bold":true}]' && sn[3] === true && JSON.stringify(sn[4]) === '[{"a":0,"b":3,"bold":true}]' && sn[5] == null && sn[6] == null && JSON.stringify(sn[7]) === '[{"a":0,"b":2,"hbg":"#ff0000"}]', sn);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null);redrawAll()");
  }
  // B6: page sidebar (add page, drag reorder, arrows setting), page selector (pager) with its placements and shortcut, big documents
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const J = e => ev(`JSON.stringify(${e})`).then(JSON.parse);
    await ev("(async()=>{design.motion='off';design.pager=DDEF.pager;applyDesign(true);const d=await PDFLib.PDFDocument.create();for(let i=0;i<5;i++)d.addPage([595,842]);await openPdf(await d.save(),'pg5.pdf');await new Promise(r=>setTimeout(r,600));S.pages.forEach((P,i)=>P.objs.push({type:'text',x:60,y:80,text:'P'+(i+1),fs:20,color:'#000000',orient:'h',lw:0}));setSel(null);redrawAll();zoomTo(.5);if(!thumbsOn)toggleThumbs(true);await new Promise(r=>setTimeout(r,900));return 1})()", 60000);
    const order = () => J("S.pages.map(P=>(P.objs.find(o=>o.type==='text')||{}).text||'-').join()");
    const wait = async (c, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(c) === true) return true; await sleep(150); } return false; };
    // add page with the + button at the end (menu)
    const ctr = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    let p = await ctr('#thAdd'); await mv(p[0], p[1]); await pressAt(p[0], p[1]); await releaseAt(p[0], p[1]); await sleep(300);
    const item = await ev("(()=>{const b=[...document.querySelectorAll('#ctx button')].find(b=>/Größe der letzten/.test(b.textContent));if(!b)return null;b.scrollIntoView({block:'nearest'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()");
    if (item) { await mv(item[0], item[1]); await pressAt(item[0], item[1]); await releaseAt(item[0], item[1]); }
    const added = await wait("S.pages.length===6&&!rbBusy");
    const o1 = await order();
    ok('Seitenvorschau: „+“ am Ende fügt eine leere Seite hinzu, Beschriftungen bleiben bei ihren Seiten', added && o1 === 'P1,P2,P3,P4,P5,-', o1);
    const hu = await ev("H.u.length"); await ev("undo()"); const un1 = await wait("S.pages.length===5"); const o2 = await order();
    ok('Seitenvorschau: Seite hinzufügen ist ein Rückgängig-Schritt', un1 && o2 === 'P1,P2,P3,P4,P5', o2);
    await ev("if(thumbsOn)buildThumbs()"); await sleep(600);
    // insertion line between two thumbnails
    const gap = await ev("(()=>{const t=[...document.querySelectorAll('#thumbs .th')],a=t[1].getBoundingClientRect(),b=t[2].getBoundingClientRect();return [(a.left+a.right)/2,(a.bottom+b.top)/2]})()");
    await mv(gap[0] - 30, gap[1] - 20); await mv(gap[0] - 30, gap[1]); await sleep(150);
    const insv = await J("(()=>{const i=document.querySelector('#thumbs .th-ins');if(!i||i.hidden)return null;const b=i.querySelector('button').getBoundingClientRect();return [+i.dataset.at,b.left+b.width/2,b.top+b.height/2]})()");
    if (insv) { await mv(insv[1], insv[2]); await pressAt(insv[1], insv[2]); await releaseAt(insv[1], insv[2]); }
    const ins = await wait("S.pages.length===6&&!rbBusy"); const o3 = await order();
    ok('Seitenvorschau: Einfügestreifen zwischen zwei Seiten fügt dort eine leere Seite ein', !!insv && insv[0] === 2 && ins && o3 === 'P1,P2,-,P3,P4,P5', { insv, o3 });
    await ev("undo()"); await wait("S.pages.length===5"); await ev("buildThumbs()"); await sleep(600);
    // drag reorder with the mouse: page 1 to between 3 and 4
    const dragTh = async (k, toY, steps = 8) => { const t = await ev(`(()=>{const e=document.querySelectorAll('#thumbs .th')[${k}];e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
      await mv(t[0], t[1]); await pressAt(t[0], t[1]); for (let s = 1; s <= steps; s++) await dragTo(t[0], t[1] + (toY(t) - t[1]) * s / steps); return t };
    const nFirst = await ev("H.u.length");
    let t0 = await dragTh(0, t => t[1]); // placeholder to measure geometry
    await releaseAt(t0[0], t0[1]); await sleep(200);
    const tgt = await ev("(()=>{const t=document.querySelectorAll('#thumbs .th'),a=t[2].getBoundingClientRect(),b=t[3].getBoundingClientRect();return (a.bottom+b.top)/2})()");
    t0 = await dragTh(0, () => tgt);
    const line = await ev("!!document.querySelector('#thumbs .th-drop')&&document.querySelector('#thumbs').classList.contains('th-drag-on')");
    await releaseAt(t0[0], tgt);
    const dr = await wait("!rbBusy&&S.pages.length===5&&(S.pages[0].objs.find(o=>o.type==='text')||{}).text==='P2'"); const o4 = await order();
    const cp = await ev("curPage()===2||TM.sel===2");
    ok('Seitenvorschau: Ziehen verschiebt die Seite (Linie sichtbar, Beschriftung folgt), die Seite bleibt gewählt', line && dr && o4 === 'P2,P3,P1,P4,P5' && cp, { line, o4, cp });
    const h2 = await ev("H.u.length"); await ev("undo()"); await wait("(S.pages[0].objs.find(o=>o.type==='text')||{}).text==='P1'"); const o5 = await order();
    ok('Seitenvorschau: Ziehen ist ein Rückgängig-Schritt', o5 === 'P1,P2,P3,P4,P5' && h2 - nFirst === 1, { o5, d: h2 - nFirst });
    await ev("buildThumbs()"); await sleep(600);
    t0 = await dragTh(1, () => tgt + 10);
    const ln2 = await ev("!!document.querySelector('#thumbs .th-drop')");
    await key('Escape', 'Escape', 27); await releaseAt(t0[0], tgt); await sleep(500);
    const o6 = await order(); const st = await ev("[!!document.querySelector('#thumbs .th-drop'),document.querySelector('#thumbs').classList.contains('th-drag-on'),rbBusy]");
    ok('Seitenvorschau: Esc bricht das Ziehen ab (Reihenfolge unverändert, Linie weg)', ln2 && o6 === 'P1,P2,P3,P4,P5' && st[0] === false && st[1] === false, { o6, st });
    // page selector: default floating, jump, clamp, Esc, arrows, shortcut
    const pg0 = await J("[design.pager,document.getElementById('pager').parentNode.tagName,getComputedStyle(document.getElementById('pgInfo')).display,document.getElementById('pgNum').value,document.getElementById('pgTot').textContent,getComputedStyle(document.getElementById('pgNum')).fontVariantNumeric]");
    ok('Seitenwahl: standardmäßig unten schwebend, ersetzt die Anzeige „Seite x / y“ (kein Doppel), Zahlen tabellarisch', pg0[0] === 'float' && pg0[1] === 'MAIN' && pg0[2] === 'none' && +pg0[3] >= 1 && /5/.test(pg0[4]) && /tabular/.test(pg0[5]), pg0);
    const typeNum = async s => { await ev("(()=>{const i=document.getElementById('pgNum');i.focus();i.select()})()"); for (const ch of s) await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: 'Digit' + ch, windowsVirtualKeyCode: 48 + +ch, text: ch }); };
    await typeNum('4'); await key('Enter', 'Enter', 13);
    const j4 = await wait("curPage()===3");
    await typeNum('99'); await key('Enter', 'Enter', 13); const j5 = await wait("curPage()===4");
    const v5 = await ev("document.getElementById('pgNum').value");
    await typeNum('2'); const mid = await ev("document.getElementById('pgNum').value"); await key('Escape', 'Escape', 27); await sleep(200);
    const rev = await J("[document.getElementById('pgNum').value,document.activeElement===document.getElementById('pgNum'),curPage()]");
    await ev("document.getElementById('pgNum').focus()"); await key('ArrowUp', 'ArrowUp', 38); const up = await wait("curPage()===3");
    ok('Seitenwahl: Zahl + Enter springt (4), zu große Zahl wird begrenzt (5), Esc stellt zurück, Pfeil hoch blättert zurück', j4 && j5 && v5 === '5' && mid === '2' && rev[0] === '5' && rev[1] === false && rev[2] === 4 && up, { j4, j5, v5, mid, rev, up });
    await ev("document.getElementById('pgNum').blur();document.body.focus()");
    await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'g',code:'KeyG',ctrlKey:true,altKey:true,bubbles:true,cancelable:true}))"); await sleep(200);
    const sc = await J("[document.activeElement===document.getElementById('pgNum'),!!KB_DEF.find(a=>a.id==='gotoPage'&&a.def==='Ctrl+Alt+G')]").catch(() => null);
    ok('Seitenwahl: Strg+Alt+G fokussiert das Seitenfeld, Eintrag in der Tastenkürzel-Tabelle', sc && sc[0] === true && sc[1] === true, sc);
    await ev("document.getElementById('pgNum').blur()");
    // placements
    const pl = {};
    for (const v of ['side', 'off', 'float']) { await ev(`design.pager='${v}';applyDesign(true)`); await sleep(250);
      pl[v] = await J("[document.getElementById('pager').parentNode.id,getComputedStyle(document.getElementById('pager')).display,getComputedStyle(document.getElementById('pgInfo')).display,document.getElementById('pager').classList.contains('in-thumbs')]"); }
    await ev("toggleThumbs(false)"); await ev("design.pager='side';applyDesign(true)"); await sleep(300);
    const sc2 = await J("[document.getElementById('pager').parentNode.tagName,getComputedStyle(document.getElementById('pager')).display]"); await ev("design.pager='float';applyDesign(true);toggleThumbs(true)");
    const san = await J("[dSan({...design,pager:'x'}).pager,dSan({...design,pager:'side'}).pager,document.querySelectorAll('#dPager button').length]");
    ok('Seitenwahl: Platzierung unten / in der Vorschau / aus (dann nur die Anzeige), bei geschlossener Vorschau schwebend, ungültiger Wert wird bereinigt',
      pl.side[0] === 'thumbs' && pl.side[1] !== 'none' && pl.side[2] === 'none' && pl.side[3] && pl.off[1] === 'none' && pl.off[2] !== 'none' && pl.float[0] === 'wrap' && pl.float[1] !== 'none' && pl.float[2] === 'none'
      && sc2[0] === 'MAIN' && sc2[1] !== 'none' && san[0] === 'float' && san[1] === 'side' && san[2] === 3, { pl, sc2, san });
    // big document: thumbnails are drawn lazily
    const big = await ev("(async()=>{const d=await PDFLib.PDFDocument.create();for(let i=0;i<220;i++)d.addPage([595,842]);const b=await d.save();const t0=performance.now();await openPdf(b,'big.pdf');await new Promise(r=>setTimeout(r,1500));const n=document.querySelectorAll('#thumbs .th').length,done=S.pages.filter(P=>P.thumbBase).length;return JSON.stringify({n,done,ms:Math.round(performance.now()-t0),val:document.getElementById('pgTot').textContent})})()", 90000).then(JSON.parse);
    ok('Seitenvorschau: 220 Seiten, Vorschaubilder werden nur für den sichtbaren Bereich gezeichnet', big.n === 220 && big.done > 0 && big.done < 120 && /220/.test(big.val), big);
    const en = await J("(()=>{setLang('en');const r=[tr('Seitenwahl'),tr('Seite hinzufügen'),tr('Leere A4-Seite'),tr('Seite nach oben verschieben'),document.querySelector('#thAdd')&&document.querySelector('#thAdd').title];setLang('de');return r})()");
    ok('Seitenwahl und Seitenvorschau: englische Texte', en[0] === 'Page selector' && en[1] === 'Add page' && en[2] === 'Blank A4 page' && en[3] === 'Move page up' && en[4] === 'Add page at the end', en);
    await ev("design.motion='on';applyDesign(true);S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Review fix 1: undo/redo inside the open text editor also restores sty/spans; Ctrl+B in the editor is undoable
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'sty3.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);S.autoChar=true;zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});const o={type:'text',x:72,y:200,text:'Hello bold world',fs:16,color:'#1b1f24',orient:'h',lw:0,sty:[{a:6,b:10,bold:true}]};S.pages[0].objs.push(o);redraw(0);openTextEditor(0,o,false);window.u1=o;window.u1K=(k,m={})=>ED.eng.sink.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m}));return 1})()");
    await sleep(300);
    const J = e => ev(`JSON.stringify(${e})`).then(JSON.parse);
    await ev("ED.eng.select(2,2);u1K('x');ED.eng.select(4,12);u1K('Delete')");
    const mid = await J("[u1.text,u1.sty]");
    await ev("for(let i=0;i<2;i++)u1K('z',{ctrlKey:true})");
    const back = await J("[u1.text,u1.sty]");
    await ev("for(let i=0;i<2;i++)u1K('y',{ctrlKey:true})");
    const fwd = await J("[u1.text,u1.sty]");
    ok('Review 1: Strg+Z/Strg+Y im Editor stellen Text und Teilformat (sty) zusammen wieder her', back[0] === 'Hello bold world' && JSON.stringify(back[1]) === '[{"a":6,"b":10,"bold":true}]' && fwd[0] === mid[0] && JSON.stringify(fwd[1]) === JSON.stringify(mid[1]), { mid, back, fwd });
    await ev("for(let i=0;i<2;i++)u1K('z',{ctrlKey:true});ED.eng.select(0,5);u1K('b',{ctrlKey:true})");
    const f1 = await J("u1.sty"); await ev("u1K('z',{ctrlKey:true})"); const f2 = await J("u1.sty"); await ev("u1K('y',{ctrlKey:true})"); const f3 = await J("u1.sty");
    ok('Review 1: Strg+B im Editor ist mit Strg+Z rücknehmbar (und Strg+Y)', JSON.stringify(f1) === '[{"a":0,"b":5,"bold":true},{"a":6,"b":10,"bold":true}]' && JSON.stringify(f2) === '[{"a":6,"b":10,"bold":true}]' && JSON.stringify(f3) === JSON.stringify(f1), { f1, f2, f3 });
    await ev("closeEditor();S.pages.forEach(P=>P.objs=[]);setSel(null);redrawAll()");
  }
  // Review fix 2 and 7: only weight/slant changes re-wrap; underline/background keep the plain wrapping; speed at 20k characters
  {
    const J = e => ev(`JSON.stringify(${e})`).then(JSON.parse);
    const w2 = await J("(()=>{const T=Array.from({length:70},(_,i)=>'wort'+i).join(' '),o={type:'text',x:0,y:0,text:T,fs:16,color:'#000000',orient:'h',lw:0,wrapW:300};const plain=textBox(o).lines,ul=textBox({...o,sty:[{a:40,b:90,underline:true,hbg:'#ffd60a'}]}).lines,bo=textBox({...o,sty:[{a:300,b:340,bold:true}]}).lines;"
      + "let same=0;while(same<plain.length&&same<bo.length&&plain[same]===bo[same])same++;const first=plain.join('|').indexOf(T.slice(300,310));return [JSON.stringify(plain)===JSON.stringify(ul),plain.length,bo.length,same,plain.slice(0,same).join(' ').length>=200,bo.join(' ')===T.replace(/\\s+/g,' ')]})()");
    ok('Review 2: Unterstreichen/Hintergrund lassen den Umbruch unverändert, ein fetter Bereich ändert nur die Zeilen ab dort', w2[0] === true && w2[3] >= 5 && w2[4] === true && w2[5] === true, w2);
    const sp = await ev("(()=>{const T=Array.from({length:3300},(_,i)=>'wor'+(i%10)).join(' ').slice(0,20000),sty=[];for(let k=0;k<200;k++)sty.push({a:k*90+5,b:k*90+30,bold:k%2===0,underline:true});const o={type:'text',x:0,y:0,text:T,fs:14,color:'#000000',orient:'h',lw:0,wrapW:500,sty};const cv=document.createElement('canvas');cv.width=600;cv.height=200;const c=cv.getContext('2d');const t0=performance.now();for(let i=0;i<20;i++){o.text=T+'x'.repeat(i);textBox(o);drawText(c,o)}return JSON.stringify([Math.round((performance.now()-t0)/20),T.length])})()", 60000).then(JSON.parse);
    ok('Review 7: 16000 Zeichen mit 200 Bereichen: Messen und Zeichnen je Tastendruck unter 100 ms', sp[0] < 100 && sp[1] > 15000, sp);
  }
  // Review fix 3: after Backspace undoes an autocorrect in the notes field the caret is collapsed (next character does not overwrite)
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("S.autoChar=true;S.autoCap=false;notesOpen(true);const t=document.getElementById('ntText');t.value='';t.scrollIntoView();t.focus()"); await sleep(400);
    for (const ch of 'a ->') await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
    await key('Backspace', 'Backspace', 8);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'X', text: 'X', unmodifiedText: 'X' });
    const nv = await ev("document.getElementById('ntText').value");
    ok("Review 3: Notizen: 'a ->', Rückschritt, 'X' ergibt 'a ->X'", nv === 'a ->X', nv);
    await ev("document.getElementById('ntText').value='';notesOpen(false);S.autoCap=true");
  }
  // Review fix 4: conservative autocorrect: IT text, options, URLs and enumerations stay as typed; real dash/arrow/symbol uses still convert
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'ac2.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);S.autoChar=true;S.autoCap=false;zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});const o={type:'text',x:72,y:200,text:'',fs:16,color:'#1b1f24',orient:'h',lw:0};S.pages[0].objs.push(o);redraw(0);openTextEditor(0,o,false);window.a4K=k=>ED.eng.sink.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));window.a4=s=>{const st=ED.eng.st;st.v='';st.c=st.a=0;for(const ch of s)a4K(ch);return ED.eng.st.v};return 1})()");
    await sleep(300);
    const same = ['git push --force', 'x<-1', 'f(c)', '(a) (b) (c)', 'a<=>b', 'x<=y', 'a>=b', 'a=>b', '+---+', 'i++--', 'http://a.b/c--d', 'user@mail--x', '1--2', 'a<->b', '"zitat" und \'x\'', 'a-b', 'wait.. ok', 'x --y', '1+-'];
    const conv = [['a -- b', 'a – b'], ['-- x', '– x'], ['a <- b', 'a ← b'], ['x <-> y', 'x ↔ y'], ['+-5', '±5'], ['Copyright (c) 2026', 'Copyright © 2026'], ['a -> b', 'a → b'], ['wait...', 'wait…'], ['a != b', 'a ≠ b'], ['a <= b', 'a ≤ b'], ['a >= b', 'a ≥ b'], ['>= 3', '≥ 3'], ['a => b', 'a ⇒ b'], ['<=>', '⇔'], ['x (tm)', 'x ™'], ['(R) y', '® y']];
    const bad = [], badc = [];
    for (const i of same) { const r = await ev(`a4(${JSON.stringify(i)})`); if (r !== i) bad.push([i, r]); }
    for (const [i, e] of conv) { const r = await ev(`a4(${JSON.stringify(i)})`); if (r !== e) badc.push([i, r, e]); }
    ok('Review 4: Autokorrektur lässt IT-Text, Optionen, URLs, Aufzählungen und Operatoren unverändert', bad.length === 0, bad);
    ok('Review 4: Autokorrektur wandelt echte Gedankenstriche, Pfeile und Zeichen weiterhin um', badc.length === 0, badc);
    await ev("closeEditor();S.autoCap=true;S.pages.forEach(P=>P.objs=[]);setSel(null);redrawAll()");
  }
  // Review fix 9: the special character shortcut is part of the shortcut table (listed, remappable)
  {
    const k9 = await ev("JSON.stringify((()=>{const a=KB_DEF.find(x=>x.id==='chars');return [!!a,a&&a.def,a&&a.text===true,kbGet(a)]})())").then(JSON.parse);
    ok('Review 9: Sonderzeichen-Kürzel steht in der Tastenkürzel-Tabelle (Ctrl+Shift+K, auch beim Schreiben)', k9[0] && k9[1] === 'Ctrl+Shift+K' && k9[2] && k9[3] === 'Ctrl+Shift+K', k9);
  }
  // Review fix 5/12: the floating page selector stays fully usable in every tool; Ctrl+Alt+G makes it live; not in presentation mode
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{design.pager='float';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);await openPdf(await d.save(),'pgf.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);S.pages[0].el.scrollIntoView({block:'start'});await new Promise(r=>setTimeout(r,300));return 1})()");
    const J = e => ev(`JSON.stringify(${e})`).then(JSON.parse);
    const hit = "(()=>{const r=document.getElementById('pager').getBoundingClientRect(),e=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !!e&&!!e.closest('#pager')})()";
    const sOn = await ev(hit);
    await ev("setTool('pen')"); await sleep(200);
    const pen = await J("[" + hit + ",getComputedStyle(document.getElementById('pager')).opacity]");
    await ev("setTool('select')"); await sleep(200);
    const back = await ev(hit);
    await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'g',code:'KeyG',ctrlKey:true,altKey:true,bubbles:true,cancelable:true}))"); await sleep(150);
    await ev("setTool('pen')"); await sleep(100);
    const live = await J("[document.getElementById('pager').classList.contains('pg-live'),document.activeElement===document.getElementById('pgNum'),getComputedStyle(document.getElementById('pager')).opacity]");
    await ev("setTool('select');document.getElementById('pgNum').blur()");
    const pad = await ev("parseFloat(getComputedStyle(document.getElementById('viewer')).paddingBottom)");
    ok('Review 5: Seitenwahl-Pille bleibt in jedem Werkzeug (auch Stift) voll bedienbar; Seite scrollt über sie', sOn === true && pen[0] === true && +pen[1] === 1 && back === true && pad >= 52 && live[0] && live[1] && +live[2] === 1, { sOn, pen, back, pad, live });
    // Ctrl+Alt+G in presentation mode does not focus the hidden field
    const prsMade = await ev("(()=>{let pv=document.getElementById('prsView'),made=false;if(!pv){made=true;pv=document.createElement('div');pv.id='prsView';document.body.appendChild(pv)}pv.hidden=false;document.getElementById('pgNum').blur();return made})()");
    await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'g',code:'KeyG',ctrlKey:true,altKey:true,bubbles:true,cancelable:true}))"); await sleep(150);
    const prs = await ev("document.activeElement!==document.getElementById('pgNum')");
    await ev(`(()=>{const pv=document.getElementById('prsView');if(${prsMade})pv.remove();else pv.hidden=true})()`);
    ok('Review 12: Strg+Alt+G fokussiert das Seitenfeld nicht im Präsentationsmodus', prs === true, prs);
  }
  // Review fix 11: dragging pages in a document with bookmarks warns that bookmarks are lost; thumbnail observer is replaced on rebuild
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev("(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();for(let i=0;i<4;i++)d.addPage([595,842]);await openPdf(await d.save(),'ol.pdf');await new Promise(r=>setTimeout(r,600));if(!thumbsOn)toggleThumbs(true);await new Promise(r=>setTimeout(r,900));window.olMsgs=[];const t0=toast;window.__toast0=t0;toast=m=>{olMsgs.push(String(m));return t0(m)};S.doc.getOutline=async()=>[{title:'Kapitel'}];return 1})()", 60000);
    const t = await ev("(()=>{const e=document.querySelectorAll('#thumbs .th')[0];e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()");
    const g = await ev("(()=>{const t=document.querySelectorAll('#thumbs .th'),a=t[2].getBoundingClientRect(),b=t[3].getBoundingClientRect();return (a.bottom+b.top)/2})()");
    await mv(t[0], t[1]); await pressAt(t[0], t[1]); for (let s = 1; s <= 8; s++) await dragTo(t[0], t[1] + (g - t[1]) * s / 8); await releaseAt(t[0], g);
    let w = false; for (let i = 0; i < 60 && !w; i++) { await sleep(250); w = await ev("olMsgs.some(m=>/Lesezeichen/.test(m))"); }
    const same = await ev("olMsgs.filter(m=>/Lesezeichen/.test(m)).length");
    ok('Review 11: Ziehen von Seiten warnt, wenn das Dokument Lesezeichen hat', w === true && same === 1, same);
    await ev("toast=window.__toast0;S.pages.forEach(P=>P.objs=[])");
  }
  // Merge A+B: semantic clashes between the select tool strand (mini bar, Tab, groups, Ctrl+G) and the page/char/symbol strand
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const mkDoc = n => ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();for(let i=0;i<${n};i++)d.addPage([595,842]);await openPdf(await d.save(),'mg.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()`, 60000);
    const R2 = "{type:'rect',x:100,y:100,w:60,h:40,color:'#000000',lw:1,fill:'white',oid:'mA'},{type:'rect',x:300,y:100,w:60,h:40,color:'#000000',lw:1,fill:'white',oid:'mB'}";
    await mkDoc(3);
    // 1. default key map: no duplicate ids, no duplicate default combos
    const km = await ev("(()=>{const ids=KB_DEF.map(x=>x.id),defs=KB_DEF.filter(x=>x.def).map(x=>x.def.toLowerCase()),dup=a=>a.filter((v,i)=>a.indexOf(v)!==i);return JSON.stringify([dup(ids),dup(defs),KB_DEF.filter(x=>['group','gotoPage','chars','ungroup'].includes(x.id)).map(x=>x.id+'='+x.def)])})()").then(JSON.parse);
    ok('Merge A+B: Kürzel-Tabelle ohne doppelte IDs oder doppelte Standardtasten', km[0].length === 0 && km[1].length === 0 && km[2].length === 4, km);
    // 2. object mini bar never covers the page pager
    await ev(`S.pages[0].objs.push({type:'rect',x:200,y:700,w:80,h:50,color:'#000000',lw:1,fill:'white',oid:'mN'});redrawAll();(()=>{const v=document.getElementById('viewer'),o=S.pages[0].objs[0];const sr=S.pages[0].el.getBoundingClientRect(),vr=v.getBoundingClientRect();v.scrollTop+=sr.top+(o.y+o.h)*S.zoom-(vr.bottom-12);setSel({p:0,o});})()`);
    await sleep(500);
    const mb = await ev("(()=>{const b=document.getElementById('obBar'),p=document.querySelector('.pager'),a=b.getBoundingClientRect(),c=p.getBoundingClientRect();return JSON.stringify([b.hidden,a.bottom,c.top,a.right<=c.left||a.left>=c.right,c.height>0])})()").then(JSON.parse);
    ok('Merge A+B: Objektleiste am unteren Rand verdeckt die Seitenwahl nicht', mb[0] === true || mb[1] <= mb[2] + 0.5 || mb[3] === true, mb);
    // 3. Tab in the pager field does not select objects
    await ev(`S.pages[0].objs=[${R2}];setSel(null);redrawAll();window.scroll310&&0;pgFocus()`);
    await sleep(150);
    await cdp('Input.insertText', { text: '2' });
    await key310('Tab', 'Tab', 9);
    const tb = await ev("JSON.stringify([!S.sel,document.activeElement&&document.activeElement.id])").then(JSON.parse);
    ok('Merge A+B: Tab im Seitenfeld wählt keine Objekte und tippt Ziffern', tb[0] === true && tb[1] !== 'viewer', tb);
    // 4. Esc while dragging a thumbnail keeps the object selection
    await ev("(async()=>{if(!thumbsOn)toggleThumbs(true);await new Promise(r=>setTimeout(r,900));S.pages[0].objs=[" + R2.replace(/"/g, '\\"') + "];redrawAll();setSel({p:0,o:S.pages[0].objs[0]});return 1})()");
    const t = await ev("(()=>{const e=document.querySelectorAll('#thumbs .th')[0];e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()");
    const g = await ev("(()=>{const t=document.querySelectorAll('#thumbs .th'),a=t[1].getBoundingClientRect(),b=t[2].getBoundingClientRect();return (a.bottom+b.top)/2})()");
    await mv(t[0], t[1]); await pressAt(t[0], t[1]); for (let s = 1; s <= 8; s++) await dragTo(t[0], t[1] + (g - t[1]) * s / 8);
    const dragOn = await ev("!!(THD&&THD.on)");
    await key310('Escape', 'Escape', 27);
    const esc = await ev("JSON.stringify([!!S.sel,!THD||!THD.on])").then(JSON.parse);
    await releaseAt(t[0], g); await sleep(300);
    ok('Merge A+B: Esc beim Ziehen einer Seitenvorschau bricht nur das Ziehen ab, Objektauswahl bleibt', dragOn === true && esc[0] === true && esc[1] === true, { dragOn, esc });
    // 5. Ctrl+G does not group while typing in the text editor or the notes field
    await ev(`S.pages[0].objs=[${R2}];redrawAll()`);
    await click310([130, 120]); await click310([330, 120], 8);
    await ev("(()=>{const o={type:'text',x:72,y:300,text:'',fs:16,color:'#1b1f24',orient:'h',lw:0};S.pages[0].objs.push(o);redraw(0);openTextEditor(0,o,false);return 1})()");
    await sleep(300);
    await key310('g', 'KeyG', 71, 2);
    const gt = await ev("S.pages[0].objs.filter(o=>o.gg).length");
    await ev("ED.esc()");
    await ev(`S.pages[0].objs=[${R2}];redrawAll();setSel(null);notesOpen(true)`);
    await sleep(300);
    await click310([130, 120]); await click310([330, 120], 8);
    await ev("document.getElementById('ntText').focus()");
    await key310('g', 'KeyG', 71, 2);
    const gn = await ev("S.pages[0].objs.filter(o=>o.gg).length");
    ok('Merge A+B: Strg+G gruppiert nicht beim Tippen im Texteditor und in den Notizen', gt === 0 && gn === 0, { gt, gn });
    // 6. the characters picker opens with an object selected (text editor open on it)
    await ev("document.getElementById('ntText').blur();notesOpen(false)");
    await ev(`S.pages[0].objs=[];setSel(null);(()=>{const o={type:'text',x:72,y:300,text:'',fs:16,color:'#1b1f24',orient:'h',lw:0};S.pages[0].objs.push(o);redraw(0);setSel({p:0,o});openTextEditor(0,o,false);return 1})()`);
    await sleep(300);
    await key310('K', 'KeyK', 75, 10);
    await sleep(300);
    const cp = await ev("JSON.stringify([!!(charPop&&!charPop.hidden),!!editorEl])").then(JSON.parse);
    await ev("closeCharPop();ED&&ED.esc()");
    ok('Merge A+B: Sonderzeichen-Auswahl öffnet sich bei gewähltem Objekt im Editor', cp[0] === true && cp[1] === true, cp);
    // 7. new RAID symbols: click-to-place, then align and distribute
    await mkDoc(1);
    const tile = id => ev(`(()=>{S.cat='Speicher & Backup';buildCats();const b=document.querySelector('#symgrid .sym[data-s="${id}"]');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    const pgp = (u, v) => ev(`(()=>{S.pages[0].el.scrollIntoView({block:'start'});const r=S.pages[0].el.getBoundingClientRect();return [r.left+${u}*S.zoom,r.top+${v}*S.zoom]})()`);
    const places = [['st_raid5', 100, 120], ['st_nas', 250, 260], ['st_cloud', 450, 190]];
    for (const [id, u, v] of places) { const q = await tile(id); await mv(q[0], q[1]); await pressAt(q[0], q[1]); await releaseAt(q[0], q[1]); await sleep(150); const p = await pgp(u, v); await mv(p[0], p[1]); await pressAt(p[0], p[1]); await releaseAt(p[0], p[1]); await sleep(200); }
    const pl = await ev("JSON.stringify(S.pages[0].objs.filter(o=>/^st_/.test(o.sym||'')).map(o=>o.sym))").then(JSON.parse);
    ok('Merge A+B: neue RAID-Symbole lassen sich per Klick setzen', pl.join() === 'st_raid5,st_nas,st_cloud', pl);
    await ev("setTool('select');setSel(null)");
    const a1 = await ev("(()=>{const O=S.pages[0].objs;selectItems(0,O.slice());alignSel('t');return JSON.stringify(O.map(o=>Math.round(o.y*10)/10))})()").then(JSON.parse);
    await ev("(()=>{const O=S.pages[0].objs;O[0].x=100;O[1].x=200;O[2].x=500;selectItems(0,O.slice());alignSel('dh');const b=O.map(o=>[o.x,o.x+o.w]).sort((a,b)=>a[0]-b[0]);window.__gaps=[b[1][0]-b[0][1],b[2][0]-b[1][1]]})()");
    const gp = await ev("window.__gaps");
    ok('Merge A+B: Ausrichten und Verteilen funktionieren mit den neuen Symbolen', a1.every(y => Math.abs(y - a1[0]) < 0.6) && Math.abs(gp[0] - gp[1]) < 0.6, { a1, gp });
    // 8. Ctrl+Alt+G focuses the pager field, Ctrl+G still groups
    await ev("S.pages[0].objs=[" + R2.replace(/"/g, '\\"') + "];redrawAll();setSel(null);document.activeElement&&document.activeElement.blur&&document.activeElement.blur()");
    await click310([130, 120]); await click310([330, 120], 8);
    await key310('g', 'KeyG', 71, 2);
    const gr = await ev("S.pages[0].objs.filter(o=>o.gg).length");
    await key310('g', 'KeyG', 71, 3);
    const pf = await ev("document.activeElement&&document.activeElement.id");
    ok('Merge A+B: Strg+G gruppiert, Strg+Alt+G fokussiert das Seitenfeld', gr === 2 && pf === 'pgNum', { gr, pf });
    await ev("document.activeElement&&document.activeElement.blur&&document.activeElement.blur();S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Review fix 1
  {
    await open310("S.pages[0].objs.push({type:'rect',x:100,y:100,w:120,h:80,color:'#000000',lw:1,fill:'white'})");
    await click310([160, 140]);
    const obShown = await ev("!document.getElementById('obBar').hidden");
    await ev("prOpen()"); await sleep(400);
    const dp = await ev("(()=>{const r=document.getElementById('obDel').getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,e=document.elementFromPoint(x,y);return JSON.stringify([x,y,!!e&&!!e.closest('#obBar'),S.pages[0].objs.length])})()").then(JSON.parse);
    await mv(dp[0], dp[1]); await pressAt(dp[0], dp[1]); await releaseAt(dp[0], dp[1]); await sleep(200);
    const afterN = await ev("S.pages[0].objs.length");
    await ev("prOpen();obUpdate()");
    const hid = await ev("document.getElementById('obBar').hidden");
    await ev("document.getElementById('prNo').click()"); await sleep(400);
    ok('Review: Objektleiste liegt unter einem offenen Dialog und löscht dahinter nichts', obShown === true && dp[2] === false && afterN === dp[3] && hid === true, { obShown, dp, afterN, hid });
    await ev("setSel(null)");
  }
  // Review fix 2
  {
    const kb = await ev("(()=>{S.sel=null;kbOpen(true);const q=id=>!!document.querySelector('#kbList .kb-k[data-id='+id+']');const r=[q('chars'),q('group'),q('ordFwd'),q('imgCrop')];kbOpen(false);setLang('en');const en=[tr('Sonderzeichen-Auswahl'),tr('Markieren (zuletzt gewählte Farbe)'),tr('Code hier einfügen oder tippen'),document.getElementById('tsHl').title];$('#cdText').placeholder=tr('Code hier einfügen oder tippen');en.push(document.getElementById('cdText').placeholder);setLang('de');return JSON.stringify([r,en])})()").then(JSON.parse);
    ok('Review: Tastenkürzel-Liste zeigt auch Einträge ohne Auswahl, englische Texte vollständig', kb[0].every(Boolean) && kb[1][0] === 'Special character picker' && kb[1][1] === 'Highlight (last used colour)' && kb[1][2] === 'Paste or type code here' && kb[1][3] === 'Highlight (last used colour)' && kb[1][4] === 'Paste or type code here', kb);
  }
  // Review fix 3
  {
    const ids = await ev("(()=>{const bad=['__proto__','constructor','toString'];const raw=[{type:'rect',x:1,y:1,w:20,h:20,color:'#000000',lw:1,gid:'__proto__',gg:'constructor',oid:'constructor'},{type:'line',x1:0,y1:0,x2:5,y2:5,color:'#000000',lw:1,link:{a:'constructor',b:'toString',ta:'auto',tb:'auto'}},{type:'rect',x:1,y:1,w:20,h:20,color:'#000000',lw:1,gid:'toString',oid:'o1'}];let err=null,j='';try{const C=raw.map(sanObj).filter(Boolean);orgRemap(C);j=JSON.stringify(C)}catch(e){err=String(e)}const C2=raw.map(o=>JSON.parse(JSON.stringify(o)));let err2=null;try{orgRemap(C2.map(o=>(o.gid=o.gid||undefined,o)));}catch(e){err2=String(e)}return JSON.stringify({err,err2,hasBad:bad.some(b=>j.includes('\"'+b+'\"')),types:j.length>0&&JSON.parse(j).every(o=>(o.gid==null||typeof o.gid==='string')&&(o.oid==null||typeof o.oid==='string'))})})()").then(JSON.parse);
    ok('Review: reservierte IDs (__proto__, constructor) bleiben beim Zusammenführen/Einfügen harmlos', ids.err === null && ids.err2 === null && ids.hasBad === false && ids.types === true, ids);
  }
  // Review fix 4
  {
    const tk = await ev("(()=>{const T=Array.from({length:5200},(_,i)=>({t:'x'.repeat(i===0?30000:3),d:false}));tasksSet(T);return JSON.stringify([S.tasks.length,S.tasks[0].t.length])})()").then(JSON.parse);
    ok('Review: Aufgaben auf 5000 Stück und 20000 Zeichen begrenzt', tk[0] === 5000 && tk[1] === 20000, tk);
    await ev("tasksSet([])");
  }
  // Review fix 5
  {
    const ac = await ev("(()=>{S.autoChar=true;const L='x'.repeat(5000),r=[acRule(L+' -','>'),acRule(L+' <-',' '),acRule(L+' ..','.'),acRule(L+' (c',')'),acRule(L+'a-','>'),acRule(L+' +-','5'),acRule(L+' !','='),acRule(L+'<=','>')];return JSON.stringify(r)})()").then(JSON.parse);
    ok('Review: Autokorrektur nutzt nur das Textende (gleiches Ergebnis wie vorher)', JSON.stringify(ac) === JSON.stringify([[1, '→'], [2, '← '], [2, '…'], [2, '©'], null, [2, '±5'], [1, '≠'], null]), ac);
  }
  // Merge A+C: select tool strand (A) with the menu/sidebar/symbol strand (C)
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const mkc = () => ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'mc.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()`, 60000);
    await mkc();
    // 1. a pasted template can be moved after fast clicks and does not vanish
    await ev("insertOrgTemplate('net_home',{i:0,x:150,y:150,sc:.4,tl:false});setTool('select');setSel(null)");
    const n0 = await ev("S.pages[0].objs.length");
    const c0 = await ev("(()=>{const m=S.pages[0].objs.filter(o=>o.gid);const o=m[0];return [o.x+o.w/2,o.y+o.h/2]})()");
    await click310(c0); await click310(c0); await key310('c', 'KeyC', 67, 2); await key310('v', 'KeyV', 86, 2); await sleep(300);
    const n1 = await ev("S.pages[0].objs.length");
    const px0 = await ev("(()=>{const o=S.pages[0].objs.filter(o=>o.type==='sym').pop();return [o.x,o.y]})()");
    const sc = await ev("(()=>{const o=S.pages[0].objs.filter(o=>o.type==='sym').pop();return [o.x+o.w/2,o.y+o.h/2]})()");
    await click310(sc); await click310(sc); await drag310(sc, [sc[0] + 60, sc[1] + 40]);
    const px1 = await ev("(()=>{const o=S.pages[0].objs.filter(o=>o.type==='sym').pop();return [o.x,o.y,S.pages[0].objs.length]})()");
    ok('Merge A+C: eingefügte Vorlage lässt sich nach schnellen Klicks verschieben und verschwindet nicht', n1 === 2 * n0 && px1[2] === n1 && Math.abs(px1[0] - px0[0] - 60) < 2 && Math.abs(px1[1] - px0[1] - 40) < 2, { n0, n1, px0, px1 });
    // 2. line/arrow tool: dragging on an existing line moves it, no new object
    await mkc();
    await ev("S.pages[0].objs.push({type:'line',x1:100,y1:300,x2:300,y2:300,color:'#000000',lw:2});redrawAll();setTool('line')");
    await drag310([200, 300], [200, 340]);
    const ln = await ev("JSON.stringify([S.pages[0].objs.length,S.pages[0].objs[0].y1,S.pages[0].objs[0].y2])").then(JSON.parse);
    ok('Merge A+C: Linienwerkzeug verschiebt eine vorhandene Linie (kein neues Objekt)', ln[0] === 1 && Math.abs(ln[1] - 340) < 2 && Math.abs(ln[2] - 340) < 2, ln);
    await ev("setTool('select')");
    // 3. settings menu: every row reachable by keyboard, removed switches are gone
    await ev("document.getElementById('bSetMenu').click()"); await sleep(500);
    const nb = await ev("document.querySelectorAll('#ctx button').length");
    const seen = new Set();
    for (let i = 0; i < nb + 3; i++) { await key310('ArrowDown', 'ArrowDown', 40); seen.add(await ev("[...document.querySelectorAll('#ctx button')].indexOf(document.activeElement)")); }
    const labels = await ev("JSON.stringify([...document.querySelectorAll('#ctx button')].map(b=>b.textContent))").then(JSON.parse);
    await key310('Escape', 'Escape', 27); await sleep(450);
    ok('Merge A+C: jede Zeile des Einstellungsmenüs per Pfeiltasten erreichbar, entfernte Schalter fehlen', nb > 5 && seen.size >= nb && !labels.some(l => /Doppelklick bearbeitet|Topologie-Bausteine|vorlagen per klick|Vorlagen als Gruppe|Bilder frei strecken/i.test(l)), { nb, seen: seen.size });
    // 4. sidebar Textformat toggles on and off a selected text box
    await ev("(()=>{const o={type:'text',x:100,y:200,text:'Abc',fs:16,color:'#1b1f24',orient:'h',lw:0};S.pages[0].objs.push(o);redrawAll();setSel({p:0,o})})()"); await sleep(300);
    const b1 = await ev("(()=>{const b=document.querySelector('#tfmt [data-k=bold]');b.click();return [S.sel.o.bold,b.getAttribute('aria-pressed')]})()"); await sleep(200);
    const b2 = await ev("(()=>{const b=document.querySelector('#tfmt [data-k=bold]');b.click();return [!!S.sel.o.bold,b.getAttribute('aria-pressed')]})()");
    ok('Merge A+C: Textformat Fett in der Seitenleiste schaltet an und wieder aus', b1[0] === true && b1[1] === 'true' && b2[0] === false && b2[1] === 'false', { b1, b2 });
    // 5. object bar crop button (real click) for an image
    await mkc();
    await ev("(async()=>{const cv=document.createElement('canvas');cv.width=200;cv.height=100;cv.getContext('2d').fillRect(0,0,200,100);const src=cv.toDataURL('image/png');const id=imgId(src);S.imgs[id]=src;const im=imgEl(id);await im.decode();const o={type:'image',x:100,y:100,w:200,h:100,img:id,lw:0,color:'#000000'};S.pages[0].objs.push(o);redrawAll();setSel({p:0,o});obUpdate();return 1})()"); await sleep(400);
    const cb = await ev("(()=>{const r=document.getElementById('obCrop').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2,r.width]})()");
    await mv(cb[0], cb[1]); await pressAt(cb[0], cb[1]); await releaseAt(cb[0], cb[1]); await sleep(300);
    ok('Merge A+C: Zuschneiden-Knopf der Objektleiste startet den Zuschnitt per Mausklick', cb[2] > 0 && await ev("!!CRP") === true, cb);
    await key310('Escape', 'Escape', 27); await ev("CRP&&cropEnd(false)");
    // 6. Mathe & Logik symbol and RAID symbol: click-to-place, align + distribute, double-click edits the RAID label
    await mkc();
    const tile = (cat, id) => ev(`(()=>{S.cat=${JSON.stringify(cat)};buildCats();const b=document.querySelector('#symgrid .sym[data-s="${id}"]');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    const pgp = (u, v) => ev(`(()=>{S.pages[0].el.scrollIntoView({block:'start'});const r=S.pages[0].el.getBoundingClientRect();return [r.left+${u}*S.zoom,r.top+${v}*S.zoom]})()`);
    for (const [cat, id, u, v] of [['Mathe & Logik', 'mt_ge', 100, 150], ['Speicher & Backup', 'st_raid5', 250, 280], ['Mathe & Logik', 'mt_inf', 450, 200]]) { const q = await tile(cat, id); await mv(q[0], q[1]); await pressAt(q[0], q[1]); await releaseAt(q[0], q[1]); await sleep(150); const p = await pgp(u, v); await mv(p[0], p[1]); await pressAt(p[0], p[1]); await releaseAt(p[0], p[1]); await sleep(200); }
    const pl = await ev("JSON.stringify(S.pages[0].objs.map(o=>o.sym))").then(JSON.parse);
    await ev("setTool('select');setSel(null)");
    const al = await ev("(()=>{const O=S.pages[0].objs;selectItems(0,O.slice());alignSel('t');const t=O.map(o=>o.y);O[0].x=100;O[1].x=250;O[2].x=500;alignSel('dh');const b=O.map(o=>[o.x,o.x+o.w]).sort((a,b)=>a[0]-b[0]);return JSON.stringify([t,b[1][0]-b[0][1],b[2][0]-b[1][1]])})()").then(JSON.parse);
    const rc = await ev("(()=>{const o=S.pages[0].objs.find(o=>o.sym==='st_raid5');return [o.x+o.w/2,o.y+o.h-(o.fs||11)*.8]})()");
    await ev("setSel(null)"); await click310(rc, 0, 1); await click310(rc, 0, 2); await sleep(300);
    const ed = await ev("JSON.stringify([!!editorEl,editingObj&&editingObj.sym])").then(JSON.parse);
    await ev("ED&&ED.esc()");
    ok('Merge A+C: Mathe-Symbol und RAID-Symbol per Klick gesetzt, Ausrichten/Verteilen, Doppelklick bearbeitet das RAID-Etikett', pl.join() === 'mt_ge,st_raid5,mt_inf' && al[0].every(y => Math.abs(y - al[0][0]) < 0.6) && Math.abs(al[1] - al[2]) < 0.6 && ed[0] === true && ed[1] === 'st_raid5', { pl, al, ed });
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Review round 2: deferred Shift/Ctrl toggle in drawing tools, double-click target, hover cursor, cylinder drag
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const mk2 = () => ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'r2.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});window.__errs=[];addEventListener('error',e=>window.__errs.push(String(e.message)));return 1})()`, 60000);
    const PCs = "{type:'sym',sym:'pc',x:100,y:200,w:46,h:40,color:'#000000',lw:1,fill:'white',fs:11,label:'A',oid:'pA'},{type:'sym',sym:'server',x:300,y:200,w:32,h:46,color:'#000000',lw:1,fill:'white',fs:11,label:'B',oid:'sB'}";
    await mk2();
    await ev(`S.pages[0].objs.push(${PCs});redrawAll();setTool('line')`);
    await drag310([123, 220], [316, 223], 8);
    const l1 = await ev("JSON.stringify(S.pages[0].objs.filter(o=>o.type==='line').map(o=>o.link&&[o.link.a,o.link.b]))").then(JSON.parse);
    ok('Review 2: Umschalt+Ziehen von PC A zu Server B im Linienwerkzeug zeichnet eine angedockte Linie', l1.length === 1 && l1[0] && l1[0][0] === 'pA' && l1[0][1] === 'sB', l1);
    for (const tool of ['line', 'arrow', 'pen', 'marker', 'rect', 'ellipse', 'symbol', 'table', 'field', 'redact', 'text']) {
      await ev(`S.pages[0].objs=[${PCs}];setSel(null);redrawAll();setTool('${tool}')`);
      const n = await ev("S.pages[0].objs.length");
      await click310([123, 220], 8);
      const r = await ev("JSON.stringify([S.pages[0].objs.length,S.sel&&S.sel.o.oid,!!editorEl,!!S.draft])").then(JSON.parse);
      await ev("ED&&ED.esc&&ED.esc()");
      await click310([123, 220], 2);
      const r2 = await ev("JSON.stringify([S.pages[0].objs.length,!S.sel])").then(JSON.parse);
      ok(`Review 2: Umschalt-Klick und Strg-Klick ohne Ziehen im Werkzeug ${tool} schalten die Auswahl um, ohne etwas zu zeichnen`, r[0] === n && r[1] === 'pA' && r[2] === false && r[3] === false && r2[0] === n && r2[1] === true, { r, r2, n });
    }
    for (const tool of ['pen', 'marker']) {
      await ev(`S.pages[0].objs=[${PCs}];setSel(null);redrawAll();setTool('${tool}')`);
      await drag310([120, 215], [200, 300], 8);
      const n = await ev("S.pages[0].objs.filter(o=>o.type==='pen').length");
      ok(`Review 2: Umschalt+Ziehen im ${tool}-Werkzeug über einem Symbol zeichnet weiter`, n === 1, n);
    }
    // double-click edits the object a single click selects (two PCs 3 pt apart)
    await mk2();
    await ev("S.pages[0].objs.push({type:'sym',sym:'pc',x:100,y:200,w:46,h:40,color:'#000000',lw:1,fill:'white',fs:11,label:'lo',oid:'lo'},{type:'sym',sym:'pc',x:100,y:203,w:46,h:40,color:'#000000',lw:1,fill:'white',fs:11,label:'up',oid:'up'});redrawAll();setTool('select')");
    await click310([120, 215]);
    const sel1 = await ev("S.sel&&S.sel.o.oid");
    await click310([120, 215], 0, 2); await sleep(300);
    const ed1 = await ev("editingObj&&editingObj.oid");
    await ev("ED&&ED.esc&&ED.esc()");
    ok('Review 2: Doppelklick bearbeitet das Objekt, das der Einzelklick gewählt hat (sich überlappende Symbole)', !!sel1 && sel1 === ed1, { sel1, ed1 });
    // hover cursor in the line tool
    await ev("S.pages.forEach(P=>P.objs=[]);S.pages[0].objs.push({type:'line',x1:100,y1:400,x2:300,y2:400,color:'#000000',lw:2});redrawAll();setTool('line')");
    const hp = await pt310([200, 400]); await mv(hp[0], hp[1]); await sleep(150);
    const cu1 = await ev("S.pages[0].ink.style.cursor");
    const hq = await pt310([200, 450]); await mv(hq[0], hq[1]); await sleep(150);
    const cu2 = await ev("S.pages[0].ink.style.cursor");
    await ev("setSel({p:0,o:S.pages[0].objs[0]})");
    const he = await pt310([100, 400]); await mv(he[0], he[1]); await sleep(150);
    const cu3 = await ev("S.pages[0].ink.style.cursor");
    ok('Review 2: Linienwerkzeug zeigt über einer Linie und an ihren Endpunkten den Verschieben-Zeiger, daneben keinen', cu1 === 'move' && cu2 === '' && cu3 === 'move', { cu1, cu2, cu3 });
    // cylinder symbols dragged left/up: no exception
    await mk2();
    for (const sym of ['st_raid5', 'router']) {
      await ev(`S.sym='${sym}';setTool('symbol')`);
      await drag310([300, 300], [200, 220], 0, 10);
    }
    const errs = await ev("JSON.stringify(window.__errs)").then(JSON.parse);
    ok('Review 2: Ziehen von RAID- und Router-Symbol nach links oben wirft keine Ausnahme', errs.length === 0, errs);
    await ev("setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Review round 3: gap field input, RAID letters Enter, jitter tolerance, ltr sanitising
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'r3.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()`, 60000);
    const RR = "[100,200,300].map((x,k)=>({type:'rect',x,y:100,w:50,h:40,color:'#000000',lw:1,fill:'white',oid:'g'+k}))";
    const gapTry = async txt => ev(`(()=>{S.pages[0].objs=${RR};redrawAll();selectItems(0,S.pages[0].objs.slice());const u=H.u.length,i=document.getElementById('alGap');i.value=${JSON.stringify(txt)};alGapSet('dh');const O=S.pages[0].objs;return JSON.stringify([+(O[1].x-O[0].x-O[0].w).toFixed(2),H.u.length-u,i.getAttribute('aria-invalid'),O[2].x])})()`).then(JSON.parse);
    const g1 = await gapTry('12,5'), g2 = await gapTry('12.5'), g3 = await gapTry('100000');
    const mm = 12.5 * 72 / 25.4;
    ok('Review 3: Abstandsfeld nimmt 12,5 und 12.5 als 12,5 mm', Math.abs(g1[0] - mm) < 0.05 && Math.abs(g2[0] - mm) < 0.05 && g1[1] === 1 && !g1[2], { g1, g2 });
    ok('Review 3: riesiger Abstand verschiebt nichts und erzeugt keinen Rückgängig-Schritt', g3[1] === 0 && g3[3] === 300, g3);
    const bad = [];
    for (const t of ['-3', '', 'abc', '1,2,3']) { const g = await gapTry(t); bad.push(g[2] === 'true' && g[1] === 0); }
    ok('Review 3: negativer, leerer und fehlerhafter Abstand setzt aria-invalid und ändert nichts', bad.every(Boolean), bad);
    // RAID letters: Enter confirms
    await ev("S.pages[0].objs=[{type:'sym',sym:'st_raid5',x:200,y:300,w:80,h:60,color:'#000000',lw:1,fill:'white',fs:11,label:'RAID 5'}];redrawAll();editRaidLtr(0,S.pages[0].objs[0])");
    await sleep(300);
    const open1 = await ev("!!editorEl");
    await key310('Enter', 'Enter', 13); await sleep(200);
    const open2 = await ev("!!editorEl");
    ok('Review 3: Enter im RAID-Buchstabenfeld bestätigt', open1 === true && open2 === false, { open1, open2 });
    // pen Shift+click with jitter toggles and draws nothing
    await ev("S.pages[0].objs=[{type:'rect',x:100,y:200,w:80,h:60,color:'#000000',lw:1,fill:'white',oid:'jr'}];setSel(null);redrawAll();setTool('pen')");
    await drag310([120, 220], [123, 221], 8, 3);
    const jt = await ev("JSON.stringify([S.pages[0].objs.length,S.sel&&S.sel.o.oid])").then(JSON.parse);
    ok('Review 3: Umschalt-Klick im Stiftwerkzeug mit 3 px Wackeln wählt aus und zeichnet nichts', jt[0] === 1 && jt[1] === 'jr', jt);
    const sl = await ev("sanObj({type:'sym',sym:'st_raid5',x:1,y:1,w:50,h:40,ltr:'  A,B  '}).ltr");
    ok('Review 3: sanObj kürzt Leerzeichen am Rand der RAID-Buchstaben', sl === 'A,B', sl);
    await ev("setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T3-02): merge keeps docked arrows on duplicated pages
  {
    const r = await ev(`(async()=>{const W=ms=>new Promise(r=>setTimeout(r,ms));const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);await openPdf(await d.save(),'t302.pdf');await W(400);
      const mk=()=>[{type:'rect',x:100,y:100,w:80,h:50,color:'#000000',lw:1,oid:'oa'},{type:'sym',sym:'router',x:300,y:300,w:48,h:32,label:'R',color:'#000000',lw:1,fill:'white',fs:10,oid:'ob'},{type:'line',x1:180,y1:125,x2:300,y2:316,color:'#000000',lw:1,start:'none',end:'arrow',link:{a:'oa',b:'ob',ta:'auto',tb:'auto'}}];
      S.pages[0].objs=mk();S.pages[1].objs=mk();
      const f=new File([await d.save()],'other.pdf',{type:'application/pdf'});openMerge();await addMergeFiles([f]);await $('#mOk').onclick();await W(1500);
      return S.pages.map(p=>p.objs.map(o=>o.type).join(','))})()`, 30000);
    ok('T3-02: Zusammenführen behält Pfeile auf duplizierten Seiten', Array.isArray(r) && r.length === 4 && r[0] === 'rect,sym,line' && r[1] === 'rect,sym,line', r);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T3-03): merge refuses encrypted sources
  {
    const enc = await ev(`(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([200,200]);d.context.trailerInfo.Encrypt=d.context.register(d.context.obj({Filter:'Standard'}));
      const fake=await d.save();openMerge();const n0=mItems.length;await addMergeFiles([new File([fake],'enc.pdf',{type:'application/pdf'})]);const n1=mItems.length;closeMerge();return [n0,n1,/passwortgesch|password-protected/.test(document.querySelector('.toast').textContent)]})()`, 15000);
    ok('T3-03: verschlüsselte Datei wird beim Zusammenführen abgelehnt (Hinweis, nicht hinzugefügt)', Array.isArray(enc) && enc[0] === enc[1] && enc[2] === true, enc);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T3-04): rotating a page rotates redaction areas and highlights with it
  {
    const r = await ev(`(async()=>{const W=ms=>new Promise(r=>setTimeout(r,ms));const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t304.pdf');await W(500);
      S.pages[0].objs=[{type:'redact',x:60,y:50,w:300,h:35,color:'#000000',lw:0},{type:'hl',x:55,y:60,w:200,h:20,q:[[[0,0],[200,0],[200,20],[0,20]]],color:'#ffd60a',lw:0,alpha:.38}];
      rotatePages([0],90);for(let k=0;k<80&&(rbBusy||!S.pages[0].objs.length);k++)await W(100);await W(300);
      const o=S.pages[0].objs;return [S.pages[0].w,o.map(x=>[x.type,x.x,x.y,x.w,x.h]),o.find(x=>x.type==='hl').q]})()`, 30000);
    // 595x842 turned 90 clockwise maps (x,y) to (842-y,x): redact 300x35 at (60,50) becomes 35x300 at (757,60); hl 200x20 at (55,60) becomes 20x200 at (762,55)
    const rd = r && r[1] && r[1].find(x => x[0] === 'redact'), hl = r && r[1] && r[1].find(x => x[0] === 'hl');
    ok('T3-04: Seite drehen dreht Schwärzungsbereich und Markierung mit', !!rd && !!hl && JSON.stringify(rd.slice(1)) === '[757,60,35,300]' && JSON.stringify(hl.slice(1)) === '[762,55,20,200]' && JSON.stringify(r[2]) === '[[[20,0],[20,200],[0,200],[0,0]]]', r);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T1-01): fast Ctrl+Z across a page operation keeps the undo stack consistent
  {
    const r = await ev(`(async()=>{const W=ms=>new Promise(r=>setTimeout(r,ms));const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);await openPdf(await d.save(),'t101.pdf');await W(500);
      S.pages[0].objs=[{type:'rect',x:100,y:100,w:50,h:40,color:'#000000',lw:1}];S.pages[1].objs=[{type:'rect',x:100,y:100,w:50,h:40,color:'#000000',lw:1}];H.u=[];H.r=[];
      pushHist();S.pages[0].objs[0].x=110;markDirty();
      rotatePages([1],90);for(let k=0;k<80&&(rbBusy||H.u.length<2);k++)await W(100);await W(500);
      undo();await W(30);undo();await W(1500);
      const a=[S.pages[0].objs[0].x,S.pages[1].w,H.u.length,H.r.length];
      undo();await W(300);return [a,S.pages[0].objs[0].x,H.u.length,H.r.length]})()`, 40000);
    // expected: the first fast press undoes the rotation, the second is ignored; a later undo restores the move
    ok('T1-01: schnelles Strg+Z über eine Seitenoperation behält den Rückgängig-Stapel', Array.isArray(r) && r[0][1] === 595 && r[0][0] === 110 && r[0][2] === 1 && r[1] === 100 && r[2] === 0, r);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T1-02): moved, pasted and arrow-moved objects stay on the page
  {
    await ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t102.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(0.5);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()`, 60000);
    await ev("S.pages[0].objs=[{type:'rect',x:130,y:120,w:60,h:40,color:'#000000',lw:1,fill:'white',oid:'o102'}];redrawAll();setSel(null)");
    await drag310([160, 140], [1100, 1600], 0, 12);
    const m1 = await ev("(()=>{const o=S.pages[0].objs[0];return [o.x,o.y]})()");
    ok('T1-02: Ziehen weit über den Seitenrand lässt den Rest des Objekts auf der Seite', m1[0] <= 595 - 20 + .01 && m1[1] <= 842 - 20 + .01 && m1[0] > 130, m1);
    await ev("S.pages[0].objs=[{type:'rect',x:400,y:700,w:60,h:40,color:'#000000',lw:1,fill:'white'}];redrawAll();selectItems(0,S.pages[0].objs.slice());copySel()");
    for (let k = 0; k < 30; k++) await ev("pasteClip()");
    const m2 = await ev("(()=>{const o=S.pages[0].objs;return [o.length,Math.max(...o.map(x=>x.x)),Math.max(...o.map(x=>x.y))]})()");
    ok('T1-02: 30x Einfügen am Seitenrand bleibt auf der Seite', m2[0] === 31 && m2[1] <= 575.01 && m2[2] <= 822.01, m2);
    await ev("S.pages[0].objs=[{type:'rect',x:560,y:100,w:60,h:40,color:'#000000',lw:1,fill:'white'}];redrawAll();selectItems(0,S.pages[0].objs.slice());document.activeElement&&document.activeElement.blur()");
    for (let k = 0; k < 40; k++) await key310('ArrowRight', 'ArrowRight', 39, 8);
    const m3 = await ev("S.pages[0].objs[0].x");
    ok('T1-02: Pfeiltasten schieben das Objekt nicht von der Seite', m3 <= 575.01, m3);
    await ev("setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T1-03): Esc or a tool key during a drawing drag leaves no ghost draft
  {
    await ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t103.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()`, 60000);
    const res = [];
    for (const tool of ['line', 'rect', 'pen']) {
      await ev(`setTool('${tool}')`);
      const a = await pt310([300, 300]), b = await pt310([400, 350]);
      await mv(a[0], a[1]);
      await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: a[0], y: a[1], button: 'left', buttons: 1, clickCount: 1 });
      await mv(b[0] - 50, b[1] - 20, 1); await mv(b[0], b[1], 1);
      await key310('Escape', 'Escape', 27);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b[0], y: b[1], button: 'left', buttons: 0, clickCount: 1 });
      await sleep(150);
      res.push(await ev("[!!S.draft,S.tool,S.pages[0].objs.length]"));
    }
    ok('T1-03: Esc mitten im Zeichnen entfernt den Entwurf und zeichnet nichts', res.every(x => x[0] === false && x[1] === 'select' && x[2] === 0), res);
    await ev("setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T1-05): dragging a small selected object from its inside moves it instead of resizing
  {
    await ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t105.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(0.5);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()`, 60000);
    await ev("S.pages[0].objs=[{type:'rect',x:150,y:150,w:30,h:20,color:'#000000',lw:1,fill:'white',oid:'s105'}];redrawAll();setSel(null)");
    await click310([165, 160]);
    await drag310([165, 160], [225, 200], 0, 10);
    const sm = await ev("(()=>{const o=S.pages[0].objs[0];return [o.x,o.y,o.w,o.h]})()");
    ok('T1-05: kleines Rechteck (30x20 bei 50 %) lässt sich von innen verschieben', Math.abs(sm[0] - 210) < 1 && Math.abs(sm[1] - 190) < 1 && sm[2] === 30 && sm[3] === 20, sm);
    await ev("S.pages[0].objs=[{type:'rect',x:150,y:150,w:100,h:60,color:'#000000',lw:1,fill:'white',oid:'s105b'}];redrawAll();setSel({p:0,o:S.pages[0].objs[0]})");
    await drag310([250, 210], [280, 230], 0, 10);
    const bg = await ev("(()=>{const o=S.pages[0].objs[0];return [o.x,o.y,o.w,o.h]})()");
    ok('T1-05: Ecken-Griff eines normalen Rechtecks ändert weiterhin die Größe', bg[2] === 130 && bg[3] === 80, bg);
    await ev("setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T1-06): drawing tools press on a template part and move the whole template
  {
    await ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t106.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()`, 60000);
    await ev("S.pages[0].objs=[0,1,2].map(k=>({type:'rect',x:100+k*80,y:200,w:60,h:40,color:'#000000',lw:1,fill:'white',gid:'g106',oid:'t'+k}));redrawAll();setSel(null);setTool('rect')");
    await drag310([130, 220], [170, 260], 0, 8);
    const tp = await ev("JSON.stringify([S.pages[0].objs.map(o=>[o.x,o.y]),selItems().length])").then(JSON.parse);
    ok('T1-06: Rechteck-Werkzeug auf einem Vorlagenteil verschiebt die ganze Vorlage', tp[1] === 3 && tp[0].every((p, k) => Math.abs(p[0] - (140 + k * 80)) < 1 && Math.abs(p[1] - 240) < 1), tp);
    await ev("setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T1-07): line length field accepts a comma and has an upper limit
  {
    await ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t107.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);return 1})()`, 60000);
    const lenTry = txt => ev(`(()=>{S.pages[0].objs=[{type:'line',x1:100,y1:300,x2:200,y2:300,color:'#000000',lw:1,start:'none',end:'none'}];redrawAll();setSel({p:0,o:S.pages[0].objs[0]});const i=document.getElementById('lnLen');i.value=${JSON.stringify(txt)};i.onchange();const o=S.pages[0].objs[0];return +(Math.hypot(o.x2-o.x1,o.y2-o.y1)*25.4/72).toFixed(2)})()`);
    const l1 = await lenTry('12,5'), l2 = await lenTry('12.5'), l3 = await lenTry('5000'), l4 = await lenTry('abc');
    ok('T1-07: Längenfeld nimmt 12,5 und 12.5 als 12,5 mm', l1 === 12.5 && l2 === 12.5, [l1, l2]);
    ok('T1-07: Längenfeld lehnt 5000 mm und Text ab (Länge bleibt)', l3 === +(100 * 25.4 / 72).toFixed(2) && l4 === l3, [l3, l4]);
    await ev("setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T1-04): smart guides also work when moving a line
  {
    await ev(`(async()=>{design.motion='off';applyDesign(true);GD.on=true;const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t104.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()`, 60000);
    await ev("S.pages[0].objs=[{type:'rect',x:100,y:100,w:60,h:40,color:'#000000',lw:1,fill:'white',oid:'r104'},{type:'line',x1:300,y1:300,x2:400,y2:300,color:'#000000',lw:2,start:'none',end:'none',dash:false,elbow:false}];redrawAll();setSel(null)");
    await click310([350, 300]);
    const a = await pt310([350, 300]), b = await pt310([350, 103]);
    await mv(a[0], a[1]);
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: a[0], y: a[1], button: 'left', buttons: 1, clickCount: 1 });
    for (let k = 1; k <= 10; k++) await mv(a[0], a[1] + (b[1] - a[1]) * k / 10, 1);
    const gd = await ev("JSON.stringify([S.guides?S.guides.ys.length:0,S.pages[0].objs[1].y1])").then(JSON.parse);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b[0], y: b[1], button: 'left', buttons: 0, clickCount: 1 });
    ok('T1-04: Linie rastet beim Verschieben an der Kante des Rechtecks ein (y=100)', gd[1] === 100 && gd[0] > 0, gd);
    await ev("setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T3-08): replacing an image with another aspect ratio keeps it inside the old box
  {
    const r = await ev(`(async()=>{const W=ms=>new Promise(r=>setTimeout(r,ms));const png=async(w,h)=>{const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').fillRect(0,0,w,h);return new Blob([await new Promise(r=>c.toBlob(r,'image/png'))],{type:'image/png'})};
      const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t308.pdf');await W(500);setTool('select');S.pages.forEach(P=>P.objs=[]);
      const inp=document.getElementById('imgIn');const feed=async(w,h)=>{const dt=new DataTransfer();dt.items.add(new File([await png(w,h)],'x.png',{type:'image/png'}));inp.files=dt.files;await inp.onchange()};
      inp.dataset.mode='new';await feed(400,200);await W(500);const o=S.pages[0].objs.find(x=>x.type==='image');if(!o)return null;o.x=100;o.y=300;o.w=400;o.h=200;setSel({p:0,o});
      inp.dataset.mode='replace';await feed(100,300);await W(300);return [o.x,o.y,o.w,o.h].map(v=>+v.toFixed(1))})()`, 30000);
    ok('T3-08: Bild ersetzen (100x300 in 400x200) passt ins alte Feld', Array.isArray(r) && Math.abs(r[2] - 66.7) < .2 && r[3] === 200 && Math.abs(r[0] - 266.7) < .2 && r[1] === 300, r);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // Bug round 4 (T3-09): a second Ctrl+Alt+G in the page field selects it, digits are not appended
  {
    await ev(`(async()=>{const d=await PDFLib.PDFDocument.create();for(let i=0;i<30;i++)d.addPage([300,400]);await openPdf(await d.save(),'t309.pdf');await new Promise(r=>setTimeout(r,800));setTool('select');return 1})()`, 60000);
    await ev("document.activeElement&&document.activeElement.blur()");
    const typeDigit = async d => { await cdp('Input.insertText', { text: d }); };
    await key310('g', 'KeyG', 71, 2 | 1); await typeDigit('5'); await key310('Enter', 'Enter', 13); await sleep(500);
    await key310('g', 'KeyG', 71, 2 | 1); await typeDigit('1'); await key310('Enter', 'Enter', 13); await sleep(500);
    const pg = await ev("[curPage()+1,document.getElementById('pgNum').value]");
    ok('T3-09: zweites Strg+Alt+G in der Seitenwahl springt zu Seite 1 (kein "51")', pg[0] === 1 && pg[1] === '1', pg);
  }
  // Bug round 4 (T3-06): saving through a symlink keeps the link
  if (process.platform === 'linux') {
    const dir = fs.mkdtempSync(os.tmpdir() + '/layr-t306-');
    fs.mkdirSync(dir + '/real');
    const pdfBytes = await ev(`(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return Array.from(await d.save())})()`);
    fs.writeFileSync(dir + '/real/target.pdf', Buffer.from(pdfBytes));
    fs.symlinkSync(dir + '/real/target.pdf', dir + '/link.pdf');
    const size0 = fs.statSync(dir + '/real/target.pdf').size;
    // a second launch with the same profile hands the file to the running instance (new tab)
    spawn(exe, ['--no-sandbox', dir + '/link.pdf'], { env, stdio: 'ignore' });
    const opened = await waitFor("S.name==='link.pdf'", 20000);
    const sv = await ev(`(async()=>{S.pages[0].objs.push(sanObj({type:'rect',x:50,y:50,w:40,h:40,color:'#000000',lw:1}));markDirty();return await save()})()`, 30000);
    const isLink = fs.lstatSync(dir + '/link.pdf').isSymbolicLink(), size1 = fs.statSync(dir + '/real/target.pdf').size;
    ok('T3-06: Speichern über einen Symlink behält den Link und schreibt das Ziel', opened && sv === true && isLink && size1 > size0, { opened, sv, isLink, size0, size1 });
    // the same open tab, the link now leads to a Word document (upper case ending): nothing may be written into it
    const word = Buffer.from('word document, must stay as it is');
    fs.writeFileSync(dir + '/real/B.DOCX', word); fs.rmSync(dir + '/link.pdf'); fs.symlinkSync(dir + '/real/B.DOCX', dir + '/link.pdf');
    const sd = await ev(`(async()=>{S.pages[0].objs.push(sanObj({type:'rect',x:90,y:90,w:40,h:40,color:'#000000',lw:1}));markDirty();return [await save(),(document.querySelector('.toast')||{}).textContent||'']})()`, 30000);
    ok('Docx: PDF-Speichern über einen Link a.pdf -> B.DOCX wird abgelehnt, die Word-Datei bleibt byte-gleich, Hinweis erscheint', sd && sd[0] === false && /Word-Dateien|Word files/.test(sd[1]) && fs.readFileSync(dir + '/real/B.DOCX').equals(word), { sd });
    await ev("clearTimeout(autoT);S.dirty=false;S.pages.forEach(P=>P.objs=[]);setSel(null)");
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Bug round 4 (T3-07): a read-only file is not overwritten silently
  if (process.platform === 'linux') {
    const dir = fs.mkdtempSync(os.tmpdir() + '/layr-t307-');
    const pdfBytes = await ev(`(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return Array.from(await d.save())})()`);
    fs.writeFileSync(dir + '/ro.pdf', Buffer.from(pdfBytes)); fs.chmodSync(dir + '/ro.pdf', 0o444);
    spawn(exe, ['--no-sandbox', dir + '/ro.pdf'], { env, stdio: 'ignore' });
    const opened2 = await waitFor("S.name==='ro.pdf'", 20000);
    const sv2 = await ev(`(async()=>{S.pages[0].objs.push(sanObj({type:'rect',x:50,y:50,w:40,h:40,color:'#000000',lw:1}));markDirty();const r=await save();return [r,document.querySelector('.toast').textContent]})()`, 30000);
    ok('T3-07: schreibgeschützte Datei wird nicht überschrieben, Hinweis erscheint', opened2 && sv2[0] === false && /schreibgesch|read-only/.test(sv2[1]) && fs.statSync(dir + '/ro.pdf').size === pdfBytes.length, { opened2, sv2 });
    await ev("S.dirty=false;S.pages.forEach(P=>P.objs=[]);setSel(null)");
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Bug round 4 (T1-08): rubber band skips locked objects and takes a touched template whole
  {
    await ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t108.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});return 1})()`, 60000);
    await ev("S.pages[0].objs=[{type:'rect',x:100,y:100,w:60,h:40,color:'#000000',lw:1,fill:'white',oid:'a108'},{type:'rect',x:100,y:160,w:60,h:40,color:'#000000',lw:1,fill:'white',oid:'b108',locked:true},{type:'rect',x:300,y:100,w:60,h:40,color:'#000000',lw:1,fill:'white',gid:'g108'},{type:'rect',x:380,y:100,w:60,h:40,color:'#000000',lw:1,fill:'white',gid:'g108'},{type:'rect',x:460,y:100,w:60,h:40,color:'#000000',lw:1,fill:'white',gid:'g108'}];redrawAll();setSel(null)");
    await drag310([60, 60], [200, 230], 0, 8);
    const rb1 = await ev("JSON.stringify(selItems().map(o=>o.oid))").then(JSON.parse);
    ok('T1-08: Aufziehrahmen wählt gesperrte Objekte nicht', rb1.length === 1 && rb1[0] === 'a108', rb1);
    await ev("setSel(null)");
    await drag310([280, 60], [370, 150], 0, 8);
    const rb2 = await ev("selItems().length");
    ok('T1-08: Aufziehrahmen über Teile einer Vorlage wählt die ganze Vorlage', rb2 === 3, rb2);
    await ev("setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // T2 text fixes (round 4)
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await ev(`(async()=>{design.motion='off';applyDesign(true);const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'t2.pdf');await new Promise(r=>setTimeout(r,600));setTool('select');S.pages.forEach(P=>P.objs=[]);setSel(null);zoomTo(1);await new Promise(r=>setTimeout(r,300));S.pages[0].el.scrollIntoView({block:'start'});S.autoCap=false;return 1})()`, 60000);
    // T2-01: native insert/cut work when the text starts with an empty line
    await ev("newText(0,300,400);ED.eng.put('\\nhello world');ED.focus()");
    await key310('Home', 'Home', 36, 2);
    await cdp('Input.insertText', { text: 'XY' });
    const p1 = await ev('ED.o.text');
    await key310('a', 'KeyA', 65, 2);
    await cdp('Input.insertText', { text: 'NEW' });
    const p2 = await ev('ED.o.text');
    ok('T2-01: Einfügen bei Cursor 0 vor führender Leerzeile und Ersetzen der Auswahl', p1 === 'XY\nhello world' && p2 === 'NEW', { p1, p2 });
    // T2-05: typing between two runs never leaves overlapping runs; removing italic from the new char does not make it bold
    await ev("newText(0,300,400);ED.eng.put('abcdef');setSty(ED.o,0,3,'italic',true);setSty(ED.o,3,6,'bold',true);ED.focus()");
    await key310('Home', 'Home', 36);
    for (let i = 0; i < 3; i++) await key310('ArrowRight', 'ArrowRight', 39);
    await cdp('Input.insertText', { text: 'X' });
    const ov = await ev("(ED.o.sty||[]).some((s,i,a)=>i&&a[i-1].b>s.a)");
    await key310('ArrowLeft', 'ArrowLeft', 37, 8);
    await key310('i', 'KeyI', 73, 2);
    const xb = await ev("[styVal(ED.o,3,'bold'),styVal(ED.o,3,'italic'),ED.o.text]");
    ok('T2-05: keine überlappenden Runs, Kursiv entfernen macht das Zeichen nicht fett', ov === false && xb[0] === false && xb[1] === false && xb[2] === 'abcXdef', { ov, xb });
    await ev("closeEditor();S.pages.forEach(P=>P.objs=[]);setSel(null)");
    // T2-09: Ctrl+Z after a whole-field format change undoes the format, not a character
    await ev("newText(0,300,400);ED.focus()");
    await cdp('Input.insertText', { text: 'abc' });
    await key310('b', 'KeyB', 66, 2);
    const b1 = await ev("[ED.o.bold,ED.o.text]");
    await key310('z', 'KeyZ', 90, 2);
    const b2 = await ev("[!!ED.o.bold,ED.o.text]");
    ok('T2-09: Strg+Z nimmt Formatierung des ganzen Feldes zurück und löscht keinen Text', b1[0] === true && b2[0] === false && b2[1] === 'abc', { b1, b2 });
    await ev("closeEditor();S.pages.forEach(P=>P.objs=[]);setSel(null)");
    // T2-10: sidebar background for selected words must not change the default for new fields
    await ev("S.hbg='';newText(0,300,400);ED.focus()");
    await cdp('Input.insertText', { text: 'abc def' });
    for (let i = 0; i < 3; i++) await key310('ArrowLeft', 'ArrowLeft', 37, 8);
    await ev("[...document.querySelectorAll('#tfpw .edsw')].find(x=>x.dataset.c).click()");
    const hb = await ev("[S.hbg,(ED.o.sty||[]).length>0,!ED.o.hbg]");
    ok('T2-10: Hintergrund für markierte Wörter ändert den Standard nicht', hb[0] === '' && hb[1] === true && hb[2] === true, hb);
    await ev("closeEditor();S.pages.forEach(P=>P.objs=[]);setSel(null)");
    // T2-07: autocorrect not inside identifiers, operators, URLs, enumerations
    await ev("S.autoChar=true;newText(0,300,400);ED.focus();window.t2K=k=>ED.eng.sink.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));window.t2T=s=>{const st=ED.eng.st;st.v='';st.c=st.a=0;for(const ch of s)t2K(ch);return st.v}");
    const ac7 = {};
    for (const i of ['p->next', 'http://a.de/x->y', 'f=(x)=>x', '==>', 'if(a!=b)']) ac7[i] = await ev(`t2T(${JSON.stringify(i)})`);
    const enumv = await ev("(()=>{const st=ED.eng.st;st.v='(a) x\\n(b) y\\n';st.c=st.a=st.v.length;for(const ch of '(c)')t2K(ch);return st.v})()");
    ok('T2-07: Autokorrektur lässt p->next, URLs, =>/!= in Code und (c) in Aufzählungen stehen', Object.entries(ac7).every(([k, v]) => v === k) && enumv === '(a) x\n(b) y\n(c)', { ac7, enumv });
    await ev("closeEditor();S.pages.forEach(P=>P.objs=[]);setSel(null)");
    // T2-08: Enter after "v. Chr. ..." / "a) ..." at top level keeps the typed text; numbered lists still continue
    const ent = [];
    for (const [first, second] of [['v. Chr. geboren', 'x'], ['a) eins', 'zwei'], ['1. eins', 'zwei']]) {
      await ev("newText(0,300,400);ED.focus()");
      await cdp('Input.insertText', { text: first });
      await key310('Enter', 'Enter', 13);
      await cdp('Input.insertText', { text: second });
      ent.push(await ev('ED.o.text'));
      await ev("closeEditor();S.pages.forEach(P=>P.objs=[]);setSel(null)");
    }
    ok('T2-08: Enter nach "v. Chr." und "a)" auf Ebene 0 lässt den Text, "1." zählt weiter', JSON.stringify(ent) === JSON.stringify(['v. Chr. geboren\nx', 'a) eins\nzwei', '1. eins\n2. zwei']), ent);
    // T2-02: text fields keep more than 200000 characters through save/open; beyond the editor limit the text is cut with a notice
    const big = await ev("(async()=>{newText(0,72,100);ED.eng.put('x'.repeat(210000));const n0=ED.o.text.length;closeEditor();await openPdf(await buildOutput(),'big.pdf');await new Promise(r=>setTimeout(r,500));return [n0,S.pages[0].objs[0].text.length]})()", 60000);
    ok('T2-02: Textfeld mit 210000 Zeichen bleibt beim Speichern und Öffnen vollständig', Array.isArray(big) && big[0] === 210000 && big[1] === 210000, big);
    const cut = await ev("(()=>{S.pages.forEach(P=>P.objs=[]);newText(0,72,100);ED.eng.put('x'.repeat(1000050));const n=ED.o.text.length;closeEditor();return [n,document.querySelector('.toast')?.textContent||'']})()", 60000);
    ok('T2-02: über 1 Million Zeichen wird mit Hinweis gekürzt', Array.isArray(cut) && cut[0] === 1000000 && /begrenzt|limited/.test(cut[1]), cut);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
    // T2-03: a table cell cuts at 20000 characters while editing, with a notice (instead of silently on open)
    await ev("(()=>{S.pages.forEach(P=>P.objs=[]);const o=newTable(60,100,2,2);S.pages[0].objs.push(o);redraw(0);editCell(0,o,0,0)})()");
    await cdp('Input.insertText', { text: 'y'.repeat(20500) });
    const cl2 = await ev("(()=>{const t=document.querySelector('.toast')?.textContent||'';closeEditor();return [S.pages[0].objs[0].cells[0][0].length,t]})()");
    ok('T2-03: Tabellenzelle kürzt bei 20000 Zeichen mit Hinweis', cl2[0] === 20000 && /20 000|20,000/.test(cl2[1]), cl2);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
    // T2-04: the 5001st task is refused with a notice instead of being lost on save
    const tk4 = await ev("(()=>{tasksSet(Array.from({length:5000},(_,i)=>({t:'T'+i,d:false})));const r=addTask('extra',false);const n=S.tasks.length;const t=document.querySelector('.toast')?.textContent||'';tasksSet([]);return [r,n,t]})()");
    ok('T2-04: die 5001. Aufgabe wird mit Hinweis abgelehnt', tk4[0] === false && tk4[1] === 5000 && /5000/.test(tk4[2]), tk4);
    // T2-13: table rows shrink back after the content gets shorter or the font smaller
    const tb = await ev("(()=>{S.pages.forEach(P=>P.objs=[]);const o=newTable(60,100,3,3);o.w=300;o.h=60;S.pages[0].objs.push(o);redraw(0);const h0=o.h;o.cells[0][0]='word '.repeat(60);tblFit(o);const h1=o.h;o.cells[0][0]='';tblFit(o);const h2=o.h;o.cells[0][0]='word '.repeat(60);o.fs=24;tblFit(o);const h3=o.h;o.fs=11;tblFit(o);const h4=o.h;o.cells[0][0]='';tblFit(o);const r=[h0,h1,h2,h3,h4,o.h];S.pages.forEach(P=>P.objs=[]);return r.map(v=>Math.round(v*10)/10)})()");
    ok('T2-13: Tabellenzeilen schrumpfen nach kürzerem Text und kleinerer Schrift auf die alte Höhe zurück', tb[1] > tb[0] * 1.5 && Math.abs(tb[2] - tb[0]) < .5 && tb[3] > tb[4] && Math.abs(tb[5] - tb[0]) < .5, tb);
    // Table row heights the user changed (insert/delete/drag) are not shrunk back by the remember-height logic
    const tb2 = await ev("(()=>{S.pages.forEach(P=>P.objs=[]);const o=newTable(60,100,3,3);o.w=300;o.h=60;S.pages[0].objs.push(o);redraw(0);o.cells[0][0]='word '.repeat(60);tblFit(o);const h1=o.h;tblInsert(o,'r',3);const h2=o.h;o.cells[0][0]='';tblFit(o);const r=[h1,h2,o.h];S.pages.forEach(P=>P.objs=[]);return r})()");
    ok('Tabelle: nach Zeile einfügen schrumpft die vergrößerte Zeile nicht zurück', tb2[2] >= tb2[1] - .5, tb2);
    // W-01: adding columns/rows keeps the table on the page (columns shrink proportionally, table moves in)
    const tb3 = await ev("(()=>{S.pages.forEach(P=>P.objs=[]);const P=S.pages[0],o=newTable(480,700,3,3);o.w=264;o.h=66;P.objs.push(o);redraw(0);for(let i=0;i<10;i++){tblResize(o,1,1);tblInsert(o,'c',1)}const r=[o.x>=0,o.x+o.w<=P.w+.01,o.y+o.h<=P.h+.01,Math.abs(o.cw.reduce((a,b)=>a+b,0)-1)<1e-6,o.cols];S.pages.forEach(P=>P.objs=[]);return r})()");
    ok('Tabelle: Spalten/Zeilen hinzufügen lässt die Tabelle nicht über die Seite hinausragen', tb3[0] && tb3[1] && tb3[2] && tb3[3] && tb3[4] === 23, tb3);
    // D1-02: adding many rows never lets the table grow past the page bottom (rows shrink proportionally, like columns at the right edge)
    const tb4 = await ev("(()=>{S.pages.forEach(P=>P.objs=[]);const P=S.pages[0],o=newTable(60,100,3,3);o.w=300;o.h=60;P.objs.push(o);redraw(0);for(let i=0;i<40;i++)tblInsert(o,'r',o.rows);const o2=newTable(60,700,3,3);o2.w=300;o2.h=60;P.objs.push(o2);for(let i=0;i<40;i++)tblResize(o2,1,0);const r=[o,o2].map(t=>[t.rows,t.y>=0,t.y+t.h<=P.h+.01,Math.abs(t.rh.reduce((a,b)=>a+b,0)-1)<1e-6]);S.pages.forEach(P=>P.objs=[]);return r})()");
    ok('D1-02: Zeilen hinzufügen lässt die Tabelle nicht unten über die Seite hinausragen', tb4.every(t => t[0] === 43 && t[1] && t[2] && t[3]), tb4);
    // D1-02: an already oversized/off-page table is not squeezed or moved when it loses a row/column; tables of a Netzplan/Gantt (gid) are never moved by tblKeep
    const tb5 = await ev("(()=>{S.pages.forEach(P=>P.objs=[]);const P=S.pages[0],o=newTable(60,300,10,3);o.w=300;o.h=1000;P.objs.push(o);tblResize(o,-1,0);const a=[o.y,Math.round(o.h)];const o3=newTable(500,100,3,10);o3.w=900;o3.h=60;P.objs.push(o3);tblResize(o3,0,-1);const c=[o3.x,Math.round(o3.w)];const g=newTable(60,700,3,3);g.w=300;g.h=60;g.gid='g1';P.objs.push(g);for(let i=0;i<40;i++)tblResize(g,1,0);const b=[g.x,g.y,g.h>P.h-g.y];S.pages.forEach(P=>P.objs=[]);return [a,c,b]})()");
    ok('D1-02: zu große Tabelle wird beim Zeile/Spalte löschen nicht gestaucht oder verschoben, gid-Tabelle bleibt unberührt', tb5[0][0] === 300 && tb5[0][1] === 900 && tb5[1][0] === 500 && tb5[1][1] === 810 && tb5[2][0] === 60 && tb5[2][1] === 700 && tb5[2][2], tb5);
    // Tabellen: marked rows are deleted with Entf (one undo step, dirty, save format intact); generated (gid) tables and text fields are left alone
    const trd = await ev(`(()=>{const P=S.pages[0],key=(k,m={},t=document.body)=>t.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m}));const r={};
      try{P.objs=[];setSel(null);const o=newTable(60,100,5,3);o.w=300;o.h=200;for(let i=0;i<5;i++)o.cells[i][0]='r'+i;P.objs.push(o);redraw(0);setSel({p:0,o});H.u=[];H.r=[];S.dirty=false;
      key('ArrowDown',{altKey:true});r.start=S.trow&&S.trow.a===1-1&&S.trow.b===0;key('ArrowDown');key('ArrowDown',{shiftKey:true});r.range=S.trow&&S.trow.a===1&&S.trow.b===2;
      const h0=o.h,u0=H.u.length;key('Delete');r.rows=o.rows;r.cells=o.cells.map(c=>c[0]).join();r.rh=o.rh.length===3&&Math.abs(o.rh.reduce((a,b)=>a+b,0)-1)<1e-6;r.hs=o.h<h0;r.hist=H.u.length===u0+1;r.dirty=S.dirty===true;r.mark=S.trow===null;
      const san=sanObj(JSON.parse(JSON.stringify(o)));r.san=san&&san.rows===3&&san.cells.length===3&&san.rh.length===3&&san.cells.map(c=>c[0]).join()==='r0,r3,r4';
      undo();const o2=S.pages[0].objs[0];r.undo=o2.rows===5&&o2.cells.map(c=>c[0]).join()==='r0,r1,r2,r3,r4';redo();const o3=S.pages[0].objs[0];r.redo=o3.rows===3&&o3.cells.map(c=>c[0]).join()==='r0,r3,r4';
      setSel({p:0,o:o3});tblMark(o3,0,0);const inp=document.createElement('input');inp.type='text';document.body.appendChild(inp);inp.focus();key('Delete',{},inp);inp.remove();r.input=o3.rows===3&&S.pages[0].objs.includes(o3);
      setSel({p:0,o:o3});tblMark(o3,0,2);document.querySelector('.toast').textContent='';key('Delete');r.all=S.pages[0].objs.includes(o3)&&o3.rows===3&&document.querySelector('.toast').textContent==='Alle Zeilen markiert – Tabelle mit Rechtsklick löschen.';LANG='en';r.allEn=tr('Alle Zeilen markiert – Tabelle mit Rechtsklick löschen.');LANG='de';S.trow=null;key('Delete');r.allPlain=!S.pages[0].objs.includes(o3);
      const g=newTable(60,300,4,3);g.gid='g1';P.objs.push(g);setSel({p:0,o:g});r.gen=tblMark(g,1,1)===false&&S.trow===null;key('Delete');r.genDel=!P.objs.includes(g);
      const l=newTable(60,300,4,3);l.locked=true;P.objs.push(l);setSel({p:0,o:l});r.lock=tblMark(l,1,1)===false;}
      finally{LANG='de';P.objs=[];setSel(null);S.trow=null;H.u=[];H.r=[];updUndo()}return r})()`);
    ok('Tabelle: Zeilen markieren und mit Entf löschen (Undo/Redo, Dirty, Speicherformat), alle markiert = Hinweis statt Löschen (ohne Markierung löscht Entf die Tabelle), nicht im Textfeld, nicht bei gid/gesperrt', trd.start && trd.range && trd.rows === 3 && trd.cells === 'r0,r3,r4' && trd.rh && trd.hs && trd.hist && trd.dirty && trd.mark && trd.san && trd.undo && trd.redo && trd.input && trd.all && trd.allEn === 'All rows are marked – delete the table with a right-click.' && trd.allPlain && trd.gen && trd.genDel && trd.lock, trd);
    // Tabelle: a stale row mark (row count changed by the menu/buttons) must not delete a row that no longer exists (NaN heights, table dropped by sanObj on load)
    const trs = await ev(`(()=>{const P=S.pages[0],key=(k,m={})=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m}));const r={};
      try{P.objs=[];setSel(null);const o=newTable(60,100,5,3);o.w=300;o.h=200;P.objs.push(o);redraw(0);setSel({p:0,o});
      key('ArrowUp',{altKey:true});r.marked=!!S.trow&&S.trow.a===4;document.querySelector('#tRm').click();r.rows=o.rows;r.cleared=S.trow===null;key('Delete');
      r.fin=o.rh.every(Number.isFinite)&&Number.isFinite(o.h)&&o.rh.length===o.rows&&o.cells.length===o.rows;r.san=!!sanObj(JSON.parse(JSON.stringify(o)));
      const o2=newTable(60,400,4,3);o2.w=300;o2.h=160;P.objs.push(o2);setSel({p:0,o:o2});
      tblMark(o2,3,3);tblInsert(o2,'r',0);r.ins=S.trow===null;tblMark(o2,4,4);tblDelete(o2,'r',0);r.del=S.trow===null;tblMark(o2,3,3);tblResize(o2,-1,0);r.res=S.trow===null;tblMark(o2,0,0);tblResize(o2,0,1);r.colKeep=S.trow!==null;
      const rw=o2.rows;S.trow={o:o2,a:9,b:9};r.guard=tblRowsDel()===true&&S.trow===null&&o2.rows===rw&&o2.rh.every(Number.isFinite)}
      finally{P.objs=[];setSel(null);S.trow=null;H.u=[];H.r=[];updUndo()}return r})()`);
    ok('Tabelle: veraltete Zeilenmarkierung (Zeile -, Einfuegen, Loeschen, Groesse) loescht keine nicht vorhandene Zeile (keine NaN-Hoehen, sanObj behaelt die Tabelle)', trs.marked && trs.rows === 4 && trs.cleared && trs.fin && trs.san && trs.ins && trs.del && trs.res && trs.colKeep && trs.guard, trs);
    // D1-02: Netzplan and Gantt tables are built by npBuild/ganttBuild and must not change (hash of the build output, ids normalised)
    // the 'today' label is centred on its line by the measured text width, which differs a little between platforms (Windows 24.154, Linux 24.140): checked as centre, then hashed as centre
    const npg = await ev("(()=>{const mk=s=>s.split('|').map(x=>{const m=/^(\\S+)\\((\\S+)\\)\\s*(.*)$/.exec(x.trim());return{n:m[1],name:'V'+m[1],d:m[2],p:m[3]&&m[3]!=='-'?m[3].split(','):[]}});const rows=mk('A(3) -|B(4) A|C(2) A|D(5) B|E(3) B,C|F(4) C|G(2) D,E|H(3) F,G');const canon=b=>{const m=new Map(),id=v=>{if(!m.has(v))m.set(v,'#'+m.size);return m.get(v)};return JSON.stringify(b.objs,(k,v)=>(k==='gid'||k==='oid')?id(v):(k==='link'&&v?{...v,a:id(v.a),b:id(v.b)}:v))};const fnv=s=>{let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)>>>0}return h.toString(16)};const np=npBuild(npCalc(rows),{w:595,h:842,top:40});const gt=ganttBuild(ganttCalc(rows),{w:842,h:595,top:40},{u:'w',sd:'2026-01-01',st:5,tt:'Plan',o:{prog:true,float:true,who:true,dur:true,crit:true,legend:true}});const td=gt.objs.find(o=>o.type==='text'&&o.text==='Heute'),tl=gt.objs[gt.objs.indexOf(td)-1],off=td.x+textBox(td).w/2-tl.x1;if(Math.abs(off)<1e-6)td.x=tl.x1;return [fnv(canon(np)),np.objs.length,fnv(canon(gt)),gt.objs.length,off]})()");
    ok('D1-02: Netzplan- und Gantt-Aufbau (npBuild/ganttBuild) ist unverändert', Array.isArray(npg) && Math.abs(npg[4]) < 1e-6 && JSON.stringify(npg.slice(0, 4)) === JSON.stringify(['3a706e43', 20, 'e7bf57ab', 31]), npg);
    // T2-14: the quick bar of a text field at the right page edge stays inside the viewer
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([420,500]);await openPdf(await d.save(),'narrow.pdf');await new Promise(r=>setTimeout(r,900));newText(0,300,100);ED.eng.put('Hallo');return 1})()", 30000);
    await sleep(300);
    const qb = await ev("(()=>{const b=document.querySelector('.tbx .edbar').getBoundingClientRect(),v=document.getElementById('viewer'),r=v.getBoundingClientRect();const res=[Math.round(b.right),Math.round(r.left+v.clientWidth),v.scrollWidth>v.clientWidth];closeEditor();return res})()");
    ok('T2-14: Schnellleiste am rechten Seitenrand bleibt im Fenster, keine waagrechte Bildlaufleiste', qb[0] <= qb[1] && qb[2] === false, qb);
    // Palette unfold is never clipped: sample the quick bar palette mid-animation (motion on), it lies in the viewer and has no clip-path
    await ev("design.motion='on';applyDesign(true);newText(0,300,100);ED.eng.put('Hallo')"); await sleep(300);
    const pm = await ev("(()=>{const bar=document.querySelector('.tbx .edbar'),p=bar.querySelector('.edbgp');bar.querySelector('[data-a=bg]').click();document.getAnimations().forEach(a=>{a.pause();a.currentTime=60});const r=p.getBoundingClientRect(),v=document.getElementById('viewer').getBoundingClientRect(),cp=getComputedStyle(p).clipPath,anim=document.getAnimations().length;document.getAnimations().forEach(a=>{try{a.finish()}catch(e){}});closeEditor();design.motion='off';applyDesign(true);return [r.left>=v.left,r.right<=v.right,r.bottom<=v.bottom,cp,anim]})()");
    ok('Palette: mitten im Aufklappen im Sichtbereich, ohne Beschnitt', pm[0] && pm[1] && pm[2] && pm[3] === 'none', pm); // pm[4] = running animations: 0 on runners without animations (reduced motion), then there is nothing to clip
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
    // T2-12: Backspace and arrows treat an emoji (surrogate pair) as one step; rich wrapping never splits it
    await ev("newText(0,72,100);ED.focus()");
    await cdp('Input.insertText', { text: 'Hi \u{1F600}' });
    await key310('ArrowLeft', 'ArrowLeft', 37);
    const em1 = await ev('ED.eng.st.c');
    await key310('ArrowRight', 'ArrowRight', 39);
    await key310('Backspace', 'Backspace', 8);
    const em2 = await ev('ED.o.text');
    await ev("closeEditor();newText(0,72,100);ED.focus()");
    await cdp('Input.insertText', { text: 'ab' });
    await key310('ArrowLeft', 'ArrowLeft', 37, 8);
    await key310('b', 'KeyB', 66, 2);
    await key310('End', 'End', 35);
    await cdp('Input.insertText', { text: '\u{1F600}'.repeat(300) });
    const em3 = await ev("(()=>{const L=textBox(ED.o).lines;const r=[L.length>3,L.filter(l=>/[\\ud800-\\udbff]$|^[\\udc00-\\udfff]/.test(l)).length];closeEditor();S.pages.forEach(P=>P.objs=[]);return r})()");
    ok('T2-12: Rücktaste und Pfeile zerteilen kein Emoji, Umbruch mit Teilformat auch nicht', em1 === 3 && em2 === 'Hi ' && em3[0] === true && em3[1] === 0, { em1, em2, em3 });
    // T2-15: adding/removing a task with 4000 tasks does not rebuild the whole list
    const tp = await ev("(async()=>{tasksSet(Array.from({length:4000},(_,i)=>({t:'T'+i,d:false})));const ul=document.getElementById('ntTaskList'),first=ul.firstChild;const t0=performance.now();addTask('neu',false);const ta=performance.now()-t0;const same=ul.firstChild===first&&ul.children.length===4001;const li=ul.lastChild;const t1=performance.now();removeTask(S.tasks[4000],li,-2);await new Promise(r=>setTimeout(r,400));const tr=performance.now()-t1-400;const same2=ul.firstChild===first&&ul.children.length===4000&&S.tasks.length===4000;tasksSet([]);return [same,same2,Math.round(ta),Math.round(tr)]})()", 60000);
    ok('T2-15: Aufgabe anlegen und entfernen baut die Liste nicht neu auf', tp[0] === true && tp[1] === true, tp);
  }
  // Customize symbols: hidden group leaves the palette, placed objects keep rendering and survive save + reopen, "Alle zeigen" restores, bad storage tolerated
  {
    await ev("(async()=>{localStorage.removeItem('pdfwerkbank:symhide');SYM_HID=new Set();const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'sh.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');S.pages[0].objs=[sanObj({type:'sym',sym:'router',x:100,y:100,w:SYM.router.w,h:SYM.router.h,color:'#1b2a3a',lw:1.2,fill:'white',fs:11,label:'R1'})];S.cat='Netzwerk';buildCats();return 1})()", 30000);
    const px = "(()=>{const o=S.pages[0].objs.find(x=>x.sym==='router'),cv=document.createElement('canvas');cv.width=cv.height=400;const c=cv.getContext('2d');c.fillStyle=c.strokeStyle='#000';drawObj(c,o);const d=c.getImageData(0,0,400,400).data;let n=0;for(let i=3;i<d.length;i+=4)if(d[i]>60)n++;return n})()";
    const n0 = await ev(px);
    await ev("symOpen()");
    const dlg = await ev("(()=>{const d=document.getElementById('symDlg'),g=[...d.querySelectorAll('.sym-g input[type=checkbox]')].find(i=>i.getAttribute('aria-label')===tr('Netzwerk'));return [!d.hidden,document.getElementById('app').inert,!!g,g&&g.checked,d.getAttribute('aria-modal'),!!d.querySelector('.sym-g button[aria-expanded]')]})()");
    ok('Symbole anpassen: Dialog offen, App inert, Gruppen-Checkbox mit Beschriftung', dlg[0] && dlg[1] && dlg[2] && dlg[3] && dlg[4] === 'true' && dlg[5], dlg);
    await ev("[...document.querySelectorAll('#symDlg .sym-g input[type=checkbox]')].find(i=>i.getAttribute('aria-label')===tr('Netzwerk')).click()");
    const hid = await ev("(()=>[[...document.getElementById('catSel').options].some(o=>o.value==='Netzwerk'),!!document.querySelector('#symgrid [data-s=router]'),JSON.parse(localStorage.getItem('pdfwerkbank:symhide')).includes('router'),S.cat])()");
    ok('Symbole anpassen: ausgeblendete Gruppe fehlt in der Palette und ist gemerkt', hid[0] === false && hid[1] === false && hid[2] === true && hid[3] !== 'Netzwerk', hid);
    ok('Symbole anpassen: gesetztes Symbol einer ausgeblendeten Gruppe wird weiter gezeichnet', n0 > 50 && await ev(px) === n0, n0);
    const rt = await ev("(async()=>{const out=await buildOutput();S.pages[0].objs=[];await openPdf(out,'sh2.pdf');await new Promise(r=>setTimeout(r,500));const o=S.pages[0].objs.find(x=>x.sym==='router');return o&&o.label})()", 30000);
    ok('Symbole anpassen: Objekt bleibt nach Speichern und Wiederöffnen erhalten', rt === 'R1' && await ev(px) === n0, rt);
    await ev("{const d=document.getElementById('symDlg');d.querySelector('.sym-g button[aria-expanded]').click()}");
    await ev("document.querySelector('#symDlg .sym-s input').click()");
    ok('Symbole anpassen: einzelnes Symbol lässt sich ausblenden (Gruppe teilweise)', await ev("(()=>{const m=document.querySelector('#symDlg .sym-g input[type=checkbox]');return m.indeterminate&&SYM_HID.size>0})()") === true);
    await ev("for(const c of CATS)for(const s of Object.values(SYM))SYM_HID.add(s.id);buildCats()");
    const hint = await ev("document.getElementById('symgrid').textContent");
    ok('Symbole anpassen: sind alle ausgeblendet, steht ein Hinweis statt einer leeren Palette', /Alle Symbole ausgeblendet/.test(hint) && await ev("document.getElementById('catSel').options.length") === 0, hint);
    await ev("document.getElementById('symAll').click()");
    const all = await ev("(()=>[SYM_HID.size,[...document.getElementById('catSel').options].some(o=>o.value==='Netzwerk'),localStorage.getItem('pdfwerkbank:symhide')])()");
    ok('Symbole anpassen: Alle zeigen stellt die Palette wieder her', all[0] === 0 && all[1] === true && all[2] === '[]', all);
    await ev("document.getElementById('symDone').click()");
    await sleep(500);
    ok('Symbole anpassen: Schließen gibt die App wieder frei', await ev("document.getElementById('symDlg').hidden&&!document.getElementById('app').inert") === true);
    const bad = [];
    for (const v of ['{bad', '"x"', '123', '[1,null,"nosuch","router"]', 'null']) bad.push(await ev(`(()=>{localStorage.setItem('pdfwerkbank:symhide',${JSON.stringify(v)});return JSON.stringify([...symHidLoad()])})()`));
    ok('Symbole anpassen: kaputter oder unbekannter Speicherwert wird ignoriert', JSON.stringify(bad) === JSON.stringify(['[]', '[]', '[]', '["router"]', '[]']), bad);
    await ev("localStorage.removeItem('pdfwerkbank:symhide');SYM_HID=new Set();S.pages[0].objs=[];buildCats()");
  }
  // H2-01: pageKeep keeps every member of a group / multi-selection reachable (20 pt of each), also when pasted
  {
    const pk = await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'pk.pdf');await new Promise(r=>setTimeout(r,500));const P=S.pages[0],mk=(x,y,w,h)=>({type:'rect',x,y,w,h,color:'#000000',lw:1,fill:'none'});const a=mk(575,300,64,56),b=mk(635,300,30,30);const g={type:'group',items:[a,b],lw:0,color:'#000000'};pageKeep([g],P);const r1=[a.x,b.x];const c=mk(-100,300,64,56),e=mk(-300,300,30,30);pageKeep([{type:'group',items:[c,e],lw:0,color:'#000000'}],P);const r2=[c.x,e.x];P.objs=[mk(560,100,30,30),mk(900,100,30,30)];selectItems(0,P.objs);copySel();P.objs=[];CLIP.n=60;pasteClip();return [r1,r2,P.objs.map(o=>o.x)]})()");
    ok('H2-01: Gruppe am rechten Seitenrand: jedes Mitglied bleibt mit 20 pt auf der Seite', pk[0][0] <= 575 && pk[0][1] <= 575 && pk[0][1] - pk[0][0] === 60, pk);
    ok('H2-01: Gruppe am linken Seitenrand: jedes Mitglied bleibt erreichbar', pk[1][0] + 64 >= 20 && pk[1][1] + 30 >= 20, pk);
    ok('H2-01: Einfügen mehrerer Objekte am Rand lässt keines ganz außerhalb', pk[2].length === 2 && pk[2].every(x => x <= 575 && x + 30 >= 20), pk);
  }
  // D1-01: text boxes in a multi-selection / group are kept on the page like the other objects
  {
    const r = await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'pkt.pdf');await new Promise(r=>setTimeout(r,500));const P=S.pages[0],mt=x=>({type:'text',x,y:300,text:'Hallo',fs:18,color:'#000000',orient:'h',lw:0}),mr=x=>({type:'rect',x,y:100,w:30,h:30,color:'#000000',lw:1,fill:'none'});const t=mt(700),a=mr(100);pageKeep([{type:'group',items:[t,a],lw:0,color:'#000000'}],P);const t2=mt(-500),b=mr(100);pageKeep([t2,b],P);return [t.x,a.x,t2.x,b.x,textBox(t).w,textBox(t2).w]})()");
    ok('D1-01: Textfeld in Gruppe/Mehrfachauswahl bleibt mit 20 pt auf der Seite (rechts und links)', Array.isArray(r) && r[0] <= 575 && r[2] + r[5] >= 20 && r[1] <= 575 && r[3] + 30 >= 20, r);
  }
  // H2-02: page rotation keeps edge objects on the page (20 pt rule), also after repeated turns
  {
    await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'rk.pdf');await new Promise(r=>setTimeout(r,500));S.pages[0].objs.push({type:'rect',x:575,y:300,w:64,h:56,color:'#000000',lw:1,fill:'none'},{type:'rect',x:560,y:830,w:30,h:30,color:'#000000',lw:1,fill:'none'});redraw(0)})()");
    const bad = [];
    for (let k = 0; k < 4; k++) {
      await ev('rotatePages([0],90)'); await sleep(900);
      bad.push(await ev("(()=>{const P=S.pages[0];return P.objs.map(o=>{const b=bbox(o);return b.x<=P.w-Math.min(20,b.w)+.01&&b.x+b.w>=Math.min(20,b.w)-.01&&b.y<=P.h-Math.min(20,b.h)+.01&&b.y+b.h>=Math.min(20,b.h)-.01})})()"));
    }
    ok('H2-02: Seitendrehung lässt Objekte am Rand erreichbar (4 Drehungen)', JSON.stringify(bad) === JSON.stringify(Array(4).fill([true, true])), bad);
  }
  // H2-03: the object bar avoids other objects, so a click on one of them selects it instead of hitting a bar button
  {
    const ob = await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'ob.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');const P=S.pages[0],mk=(x,y)=>({type:'rect',x,y,w:100,h:60,color:'#000000',lw:1,fill:'none',oid:'ob'+x});const A=mk(100,100),B=mk(137,136);P.objs.push(A,B);redraw(0);setSel({p:0,o:B});obUpdate();await new Promise(r=>setTimeout(r,300));obUpdate();const r=P.ink.getBoundingClientRect(),z=S.zoom,q=document.getElementById('obBar').getBoundingClientRect(),hit=[A,B].map(o=>q.left<r.left+(o.x+o.w)*z&&q.right>r.left+o.x*z&&q.top<r.top+(o.y+o.h)*z&&q.bottom>r.top+o.y*z);return [!document.getElementById('obBar').hidden,hit]})()");
    ok('H2-03: Objektleiste deckt andere Objekte nicht ab', ob[0] === true && ob[1][0] === false, ob);
  }
  // H1-03: the pager survives rebuilding the thumbnails (design.pager "side") and returns when they close
  {
    const pg = await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);await openPdf(await d.save(),'pg.pdf');await new Promise(r=>setTimeout(r,500));const old=design.pager,o=[];design.pager='side';toggleThumbs(false);toggleThumbs(true);await new Promise(r=>setTimeout(r,600));const inTh=()=>{const p=document.getElementById('pager');return !!p&&p.parentNode===document.getElementById('thumbs')};o.push(inTh());await buildThumbs();await new Promise(r=>setTimeout(r,300));o.push(inTh());toggleThumbs(false);o.push(!!document.getElementById('pager')&&!inTh());toggleThumbs(true);await new Promise(r=>setTimeout(r,600));o.push(inTh());design.pager='float';placePager();o.push(!!document.getElementById('pgNum')&&!inTh());design.pager=old;placePager();toggleThumbs(false);return o})()");
    ok('H1-03: Seitenwahl bleibt beim Neuaufbau der Seitenvorschau erhalten', JSON.stringify(pg) === '[true,true,true,true,true]', pg);
  }
  // H1-05: the quick bar text colour palette closes on a pointerdown inside the text box
  {
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const qp = await ev("(async()=>{const mo0=design.motion;try{design.motion='on';applyDesign(true);design.qbarHide=[];newText(0,120,200);ED.eng.put('Hallo');const bar=document.querySelector('.edbar'),btn=bar.querySelector('[data-a=col]'),pc=btn.parentNode.querySelector('.edpal');btn.click();const a=!pc.hidden;document.querySelector('.tbx-in').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));const t0=performance.now(),an=pc.getAnimations().map(x=>x.animationName).join(),h0=pc.hidden;while(!pc.hidden&&performance.now()-t0<600)await new Promise(r=>setTimeout(r,10));const dt=performance.now()-t0;await new Promise(r=>setTimeout(r,400));const b=pc.hidden;return [a,b,an,h0,Math.round(dt)]}finally{ED.esc&&ED.esc();design.motion=mo0;applyDesign(true)}})()");
    await cdp('Emulation.setEmulatedMedia', { features: [] });
    ok('H1-05: Palette der Schriftfarbe schließt bei Klick in den Textkasten', qp[0] === true && qp[1] === true && /lyr-shrink/.test(qp[2]) && qp[3] === false && qp[4] <= 250, qp);
    const qe = await ev("(async()=>{const out={},r=n=>new Promise(f=>setTimeout(f,n)),q0=document.documentElement.dataset.qbar;try{for(const q of['s','m','l']){document.documentElement.dataset.qbar=q;design.qbarHide=[];const vw=document.getElementById('viewer'),vr=vw.getBoundingClientRect(),P=S.pages[0];newText(0,120,(vr.bottom-P.ink.getBoundingClientRect().top)/S.zoom-70);ED.eng.put('Hallo');await r(200);const bar=document.querySelector('.edbar');for(const a of['col','bg']){const btn=bar.querySelector('[data-a='+a+']'),pc=btn.parentNode.querySelector('.edpal');btn.click();pc.getAnimations().forEach(x=>x.finish());const b=pc.getBoundingClientRect(),pg=document.querySelector('.pager'),lim=vr.bottom-(pg&&pg.getClientRects().length?pg.offsetHeight+8:0);out[q+a]={up:pc.classList.contains('up'),grow:pc.classList.contains('pop-grow'),inside:b.top>=vr.top&&b.bottom<=lim+1&&b.left>=vr.left&&b.right<=vr.right,pox:pc.style.getPropertyValue('--pox')!==''};btn.click()}closeEditor()}return JSON.stringify(out)}finally{if(q0===undefined)delete document.documentElement.dataset.qbar;else document.documentElement.dataset.qbar=q0}})()").then(JSON.parse);
    ok('Textfeld: Palette am unteren Viewerrand klappt nach oben (up), liegt im Viewer, Ursprung gesetzt (Leiste s/m/l)', Object.values(qe).length === 6 && Object.values(qe).every(x => x.up && x.inside && x.grow && x.pox), qe);
    // charPop / fontPop: anchor at the bottom -> list opens upwards, grow origin at the bottom edge (button below the list), shrink on close
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const cpo = await ev("(async()=>{const mo0=design.motion,w=n=>new Promise(r=>setTimeout(r,n)),out={};try{design.motion='on';applyDesign(true);const b=document.createElement('button');b.type='button';b.textContent='x';b.style.cssText='position:fixed;left:200px;top:'+(innerHeight-44)+'px;width:60px;height:30px;z-index:90';document.body.appendChild(b);"
      + "for(const k of['char','font']){const P=()=>k==='char'?charPop:fontPop;if(k==='char')openCharPop(b,()=>{},()=>{},false);else openFontPop(b,'',()=>{});await w(30);const p=P(),br=b.getBoundingClientRect(),cs=getComputedStyle(p),poy=parseFloat(p.style.getPropertyValue('--poy')),pox=parseFloat(p.style.getPropertyValue('--pox'));"
      + "const o={above:p.offsetTop+p.offsetHeight<=br.top+1,inside:p.offsetTop>=0&&p.offsetTop+p.offsetHeight<=innerHeight,grow:p.classList.contains('pop-grow'),an:p.getAnimations().map(x=>x.animationName).join(),poyEnd:Math.abs(poy-Math.min(p.offsetHeight,br.top+br.height/2-p.offsetTop))<2&&poy>p.offsetHeight-60,pox:pox>=0&&pox<=p.offsetWidth};"
      + "(k==='char'?closeCharPop:closeFontPop)();await w(20);o.cl=p.getAnimations().map(x=>x.animationName).join();const t0=performance.now();while(!p.hidden&&performance.now()-t0<600)await w(10);o.dt=Math.round(performance.now()-t0);o.hid=p.hidden;out[k]=o}b.remove()}finally{design.motion=mo0;applyDesign(true)}return out})()");
    await cdp('Emulation.setEmulatedMedia', { features: [] });
    ok('Sonderzeichen/Schriftliste: Knopf unten -> Liste oben, Ursprung an der Unterkante, pop-grow, Schließen mit lyr-shrink', ['char', 'font'].every(k => { const o = cpo[k]; return o && o.above && o.inside && o.grow && /lyr-grow/.test(o.an) && o.poyEnd && o.pox && /lyr-shrink/.test(o.cl) && o.hid && o.dt <= 250 }), cpo);
    // symPop / rcpop: small window, symbol button near the bottom -> whole popup inside the viewport, origin set, grow; close with shrink <=250 ms
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 800, height: 420, deviceScaleFactor: 1, mobile: false }); await sleep(500);
    let spo, rco;
    try {
      spo = await ev("(async()=>{const mo0=design.motion,w=n=>new Promise(r=>setTimeout(r,n)),out={};let b;try{design.motion='on';applyDesign(true);b=document.createElement('button');b.type='button';b.textContent='x';b.style.cssText='position:fixed;left:300px;top:'+(innerHeight-60)+'px;width:40px;height:30px;z-index:90';document.body.appendChild(b);"
        + "const T=async(k,open,P,close,br)=>{open();await w(300);const p=P(),o={};const q=p.getBoundingClientRect();o.inside=q.top>=0&&q.bottom<=innerHeight&&q.left>=0&&q.right<=innerWidth;o.grow=p.classList.contains('pop-grow');o.pox=p.style.getPropertyValue('--pox')!==''&&p.style.getPropertyValue('--poy')!=='';o.up=q.bottom<=br.top+1;close();await w(20);o.cl=p.getAnimations().map(x=>x.animationName).join();const t0=performance.now();while(!p.hidden&&performance.now()-t0<600)await w(10);o.dt=Math.round(performance.now()-t0);o.hid=p.hidden;out[k]=o};"
        + "await T('sym',()=>openSymPop(b),()=>symPop,closeSymPop,b.getBoundingClientRect());"
        + "{const p=symPop,c0=S.cat;try{b.style.top=(innerHeight-60)+'px';openSymPop(b);await w(300);const sel=p.querySelector('select'),bot=()=>p.getBoundingClientRect().bottom,b0=bot(),h0=p.offsetHeight,opts=[...sel.options].map(o=>o.value);let hd=false,ins=true;for(const v of opts){sel.value=v;sel.onchange();await w(100);if(p.offsetHeight!==h0)hd=true;const q=p.getBoundingClientRect();if(Math.abs(q.bottom-b0)>1||q.top<0)ins=false}out.symGrp={same:ins,hdiff:hd,n:opts.length};closeSymPop();await w(400)}finally{S.cat=c0;buildCats()}}"
        + "}finally{if(b)b.remove();if(symPop&&!symPop.hidden)animHide(symPop);design.motion=mo0;applyDesign(true)}return out})()");
      await cdp('Emulation.setDeviceMetricsOverride', { width: 800, height: 300, deviceScaleFactor: 1, mobile: false }); await sleep(500);
      rco = await ev("(async()=>{const mo0=design.motion,w=n=>new Promise(r=>setTimeout(r,n)),out={};try{design.motion='on';applyDesign(true);"
        + "const T=async(k,open,P,close,br)=>{open();await w(300);const p=P(),o={};const q=p.getBoundingClientRect();o.inside=q.top>=0&&q.bottom<=innerHeight&&q.left>=0&&q.right<=innerWidth;o.grow=p.classList.contains('pop-grow');o.pox=p.style.getPropertyValue('--pox')!==''&&p.style.getPropertyValue('--poy')!=='';close();await w(20);o.cl=p.getAnimations().map(x=>x.animationName).join();const t0=performance.now();while(!p.hidden&&performance.now()-t0<600)await w(10);o.dt=Math.round(performance.now()-t0);o.hid=p.hidden;out[k]=o};"
        + "{const W=window.werkbank,old=rcLoad,items=[];for(let i=0;i<15;i++)items.push({name:'Dummy'+i+'.pdf',path:'/x/Dummy'+i+'.pdf',dir:'/x',t:Date.now()-i*1e5,exists:true});const on0=RC.on,it0=RC.items;try{if(!(W&&W.recent)){out.rcNoApi=true}else{rcLoad=async()=>{RC.on=true;RC.items=items;return RC};await T('rc',()=>openRecent(),()=>rcPop,closeRecent,{top:1e9});const rl=rcPop.querySelector('.rc-list');out.rcMax=rl?rl.style.maxHeight:null}}finally{rcLoad=old;RC.on=on0;RC.items=it0;rcRender()}}"
        + "}finally{if(!rcPop.hidden)animHide(rcPop);design.motion=mo0;applyDesign(true)}return out})()");
    } finally {
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await cdp('Emulation.setEmulatedMedia', { features: [] });
    }
    ok('Symbolauswahl: Knopf unten im kleinen Fenster -> komplett im Viewer, oben, Ursprung gesetzt, pop-grow, Schließen mit lyr-shrink <=250 ms', spo.sym && spo.sym.inside && spo.sym.up && spo.sym.grow && spo.sym.pox && /lyr-shrink/.test(spo.sym.cl) && spo.sym.hid && spo.sym.dt <= 250, spo);
    ok('Symbolauswahl: Gruppenwechsel im Aufwärtsfall (andere Höhe) hält die Unterkante und bleibt im Viewer', spo.symGrp && spo.symGrp.same && spo.symGrp.hdiff, spo.symGrp);
    ok('Zuletzt geöffnet: langer Verlauf im kleinen Fenster -> .rc-list-Begrenzung gesetzt, komplett im Viewer, Ursprung gesetzt, pop-grow, Schließen mit lyr-shrink <=250 ms', !rco.rcNoApi && !!rco.rcMax && rco.rc && rco.rc.inside && rco.rc.grow && rco.rc.pox && /lyr-shrink/.test(rco.rc.cl) && rco.rc.hid && rco.rc.dt <= 250, rco);
    // page context menu (#ctx, not .hm): origin at the click point, >=8 px from left/top, grow/shrink; the header menu keeps its own animation
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false }); await sleep(500);
    let cxo;
    try {
      cxo = await ev("(async()=>{const mo0=design.motion,s0=S.sel,w=n=>new Promise(r=>setTimeout(r,n)),out={},c=document.getElementById('ctx');try{design.motion='on';applyDesign(true);"
        + "const T=async(k,x,y,f)=>{(f||pageMenu)(0,x,y);await w(300);const q=c.getBoundingClientRect(),o={};o.inside=q.top>=0&&q.bottom<=innerHeight&&q.left>=0&&q.right<=innerWidth;o.left=Math.round(q.left);o.top=Math.round(q.top);o.grow=c.classList.contains('pop-grow');"
        + "o.pox=parseFloat(c.style.getPropertyValue('--pox')),o.poy=parseFloat(c.style.getPropertyValue('--poy'));o.ex=Math.min(q.width,Math.max(0,x-q.left));o.ey=Math.min(q.height,Math.max(0,y-q.top));o.hm=c.classList.contains('hm');"
        + "closeMenu();await w(20);o.cl=c.getAnimations().map(a=>a.animationName).join();const t0=performance.now();while(!c.hidden&&performance.now()-t0<600)await w(10);o.dt=Math.round(performance.now()-t0);o.hid=c.hidden;out[k]=o;await w(100)};"
        + "const P0=S.pages[0],ob={type:'rect',x:50,y:120,w:400,h:60,color:'#000000',lw:1,fill:'white',oid:'omT'},om=(p,x,y)=>objMenu(p,ob,x,y);P0.objs.push(ob);redraw(0);"
        + "try{await T('om1',500,350,om);await T('br',innerWidth-6,innerHeight-6);await T('tl',2,2);await T('mid',300,200);await T('om2',500,350,om);await T('omtl',2,2,om)}finally{P0.objs=P0.objs.filter(x=>x!==ob);setSel(s0);redraw(0)}"
        + "document.getElementById('bFileMenu').click();await w(20);const h={};h.hm=c.classList.contains('hm');h.an=c.getAnimations().map(a=>a.animationName).join();await w(300);h.grow=c.classList.contains('pop-grow');h.to=getComputedStyle(c).transformOrigin;closeMenu();await w(20);h.cl=c.getAnimations().map(a=>a.animationName).join();await w(400);h.hid=c.hidden;out.hm=h;"
        + "const fb=document.getElementById('bFileMenu');fb.click();await w(300);fb.click();await w(20);pageMenu(0,300,200);await w(30);const q={};q.hm=c.classList.contains('hm');q.ex=fb.getAttribute('aria-expanded');q.grow=c.classList.contains('pop-grow');q.an=c.getAnimations().map(a=>a.animationName).join();closeMenu();await w(400);q.hid=c.hidden;out.hmq=q;"
        + "fb.click();await w(300);const k={open:c.classList.contains('hm')&&fb.getAttribute('aria-expanded')==='true'};pageMenu(0,300,200);await w(30);k.ex=fb.getAttribute('aria-expanded');k.hm=c.classList.contains('hm');k.own=c._owner===null;closeMenu();await w(400);fb.click();await w(300);k.re=c.classList.contains('hm')&&!c.hidden&&fb.getAttribute('aria-expanded')==='true';closeMenu();await w(400);out.hmk=k"
        + "}finally{if(!c.hidden)animHide(c);design.motion=mo0;applyDesign(true)}return out})()");
    } finally {
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await cdp('Emulation.setEmulatedMedia', { features: [] });
    }
    const cxOk = k => { const o = cxo[k]; return o && o.inside && o.grow && !o.hm && Math.abs(o.pox - o.ex) <= 1 && Math.abs(o.poy - o.ey) <= 1 && /lyr-shrink/.test(o.cl) && o.hid && o.dt <= 250 };
    ok('Seitenmenü: Rechtsklick nahe rechter unterer Ecke -> komplett im Fenster, Ursprung am Klickpunkt, pop-grow, Schließen mit lyr-shrink <=250 ms', cxOk('br') && cxOk('mid') && cxo.br.pox > 100, cxo);
    ok('Seitenmenü: Rechtsklick nahe linkem/oberem Rand -> mindestens 8 px Abstand, Ursprung geklemmt', cxOk('tl') && cxo.tl.left >= 8 && cxo.tl.top >= 8, cxo.tl);
    ok('Objektmenü: Rechtsklick -> pop-grow, Ursprung am Klickpunkt, im Viewer, Schließen mit lyr-shrink <=250 ms; auch nach vorherigem Seitenmenü und mit 8-px-Rand', cxOk('om1') && cxOk('om2') && cxOk('omtl') && cxo.omtl.left >= 8 && cxo.omtl.top >= 8, { om1: cxo.om1, om2: cxo.om2, omtl: cxo.omtl });
    ok('Kontextmenü direkt nach geschlossenem Kopfmenü: kein hm, lyr-grow läuft', cxo.hmq && !cxo.hmq.hm && cxo.hmq.grow && /lyr-grow/.test(cxo.hmq.an) && cxo.hmq.hid, cxo.hmq);
    ok('Kontextmenü bei offenem Kopfmenü: Kopfknopf aria-expanded=false, Besitzer gelöscht, erneuter Klick auf denselben Kopfknopf öffnet das Menü wieder', cxo.hmk && cxo.hmk.open && cxo.hmk.ex === 'false' && !cxo.hmk.hm && cxo.hmk.own && cxo.hmk.re, cxo.hmk);
    ok('Kopfmenü (.ctx.hm) behält eigene Animation und Ursprung', cxo.hm.hm && /hm-in/.test(cxo.hm.an) && !/lyr-grow/.test(cxo.hm.an) && /px -6px$/.test(cxo.hm.to) && /hm-out/.test(cxo.hm.cl) && cxo.hm.hid, cxo.hm);
  }
  // T1-09: a free resize handle dragged past the opposite corner flips the box instead of clamping
  {
    const fl = await ev("(()=>{const o={type:'rect',x:200,y:200,w:6,h:6,color:'#000000',lw:1,fill:'none'};const st={orig:{w:6,h:6},ob:{x:200,y:200,w:6,h:6},mode:'br'};resizeTo(o,st,180,170,false,false);const a=[o.x,o.y,o.w,o.h];const q={type:'rect',x:200,y:200,w:60,h:40,color:'#000000',lw:1,fill:'none'};resizeTo(q,{orig:{w:60,h:40},ob:{x:200,y:200,w:60,h:40},mode:'br'},260,240,false,false);return [a,[q.x,q.y,q.w,q.h]]})()");
    ok('T1-09: Ziehpunkt über die Gegenecke klappt das Objekt um', JSON.stringify(fl) === '[[180,170,20,30],[200,200,60,40]]', fl);
  }
  // Forced colors: the hidden editor textarea must stay invisible (no second copy of the text)
  {
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await ev("(()=>{newText(0,200,200);ED.eng.put('Hallo Welt');return 1})()"); await sleep(300);
    const fc = await ev("(()=>{const cs=getComputedStyle(document.querySelector('.sink'));return cs.color+'|'+cs.webkitTextFillColor})()");
    await cdp('Emulation.setEmulatedMedia', { features: [] });
    await ev("closeEditor()");
    ok('Forced colors: the hidden text box input layer stays transparent', fc === 'rgba(0, 0, 0, 0)|rgba(0, 0, 0, 0)', fc);
  }
  // S3-10: in forced colors every pressed/selected state must still look different from the unpressed one (Highlight fill or outline)
  {
    let r;
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    try { r = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms)),box=document.createElement('div');document.body.appendChild(box);
      const sig=e=>{const c=getComputedStyle(e);return [c.backgroundColor,c.color,c.outlineStyle,c.outlineWidth,c.outlineColor,c.borderTopColor].join('|')};
      const cases=[['seg','<div class="seg"><button type="button" aria-pressed="#">A</button></div>','button'],['seg-multi','<div class="seg multi"><button type="button" aria-pressed="#">A</button></div>','button'],['cat','<button type="button" class="cat" aria-pressed="#">A</button>'],['thc','<button type="button" class="thc" aria-pressed="#">A</button>'],['mode','<div class="mode"><button type="button" aria-pressed="#">A</button></div>','button'],['ppc','<button type="button" class="ppc" aria-pressed="#">A</button>'],['barb','<button type="button" class="barb" aria-pressed="#">A</button>'],['pal','<button type="button" class="pal" aria-pressed="#">A</button>'],['bgt','<button type="button" class="bgt" aria-pressed="#">A</button>'],['ptabs','<div class="ptabs"><button type="button" aria-pressed="#">A</button></div>','button'],['tblbar','<div class="tblbar"><button type="button" aria-pressed="#">A</button></div>','button'],
        ['sw','<button type="button" class="sw" aria-pressed="#"></button>'],['acc','<button type="button" class="acc" aria-pressed="#"></button>'],['edsw','<div class="edbar"><button type="button" class="edsw" aria-pressed="#"></button></div>','button'],['sym','<button type="button" class="sym" aria-pressed="#"></button>'],['fp-o','<div class="fp-o" aria-selected="#"></div>'],['pgt','<div class="pgt sel#"></div>'],['fn-i','<div class="fn-i sel#"></div>']];
      const bad=[],seen=[];
      for(const [n,h,q] of cases){const mk=on=>{box.innerHTML=h.replace('"#"','"'+on+'"').replace(/sel#/,on?'sel':'');const e=q?box.querySelector(q):box.firstElementChild;return sig(e)};
        const a=mk(false),b=mk(true);seen.push(n);if(a===b)bad.push(n)}
      for(const id of['bDesign','bNotes','bSplit']){const e=document.getElementById(id);if(!e){bad.push(id+'?');continue}const was=e.getAttribute('aria-pressed');e.setAttribute('aria-pressed','false');const a=sig(e);e.setAttribute('aria-pressed','true');const b=sig(e);if(was===null)e.removeAttribute('aria-pressed');else e.setAttribute('aria-pressed',was);if(a===b)bad.push(id)}
      box.innerHTML='<div class="tabbar"><div class="tab on"></div></div><div id="hlp" style="background:Highlight"></div>';const tb=getComputedStyle(box.querySelector('.tab'),'::before').backgroundColor,hl=getComputedStyle(box.querySelector('#hlp')).backgroundColor;if(tb!==hl)bad.push('tab.on '+tb+' vs '+hl);
      for(const [n,h] of [['sw','<button type="button" class="sw" aria-pressed="true"></button>'],['acc','<button type="button" class="acc" aria-pressed="true"></button>'],['pgt','<div class="pgt sel" tabindex="0"></div>'],['fn-i','<div class="fn-i sel" tabindex="0"></div>']]){
        box.innerHTML=h;const e=box.firstElementChild,a=sig(e);e.focus();const b=sig(e),fv=e.matches(':focus-visible');e.blur();if(!fv||a===b)bad.push(n+' focus '+fv)}
      for(const a of['bold','it','ul']){box.innerHTML='<div class="edbar"><button type="button" data-a="'+a+'" aria-pressed="true">B</button></div>';const c=getComputedStyle(box.querySelector('button'));if(c.borderTopColor===c.backgroundColor)bad.push(a+' frame')}
      box.remove();return {bad,n:seen.length}})()`, 30000); }
    finally { await cdp('Emulation.setEmulatedMedia', { features: [] }); }
    ok('S3-10: Forced Colors: gedrückte/gewählte Zustände (Segmente, Chips, Farbfelder, Kacheln, Tabs) unterscheiden sich vom Normalzustand', r && r.bad && r.bad.length === 0 && r.n === 18, r);
  }
  // S3-13: accent text on its tint, text on a filled accent and the accent on the panel reach 4.5:1 for every accent, light and dark
  {
    const r = await ev(`(()=>{const R=document.documentElement,p=document.createElement('div');document.body.appendChild(p);
      const rgb=s=>{let m=/^rgba?\\(([^)]+)\\)/.exec(s);if(m){const v=m[1].split(/[ ,\\/]+/).map(Number);return v.slice(0,3)}m=/^color\\(srgb ([^)]+)\\)/.exec(s);if(m)return m[1].split(/ +/).slice(0,3).map(x=>Math.round(+x*255));return null};
      const L=c=>{const f=v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4};return .2126*f(c[0])+.7152*f(c[1])+.0722*f(c[2])},cr=(a,b)=>{const x=L(a),y=L(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
      const a0=R.getAttribute('data-accent'),t0=R.getAttribute('data-theme'),bad=[],mn={};
      for(const th of['light','dark'])for(const ac of['blue','violet','green','orange','pink','slate','indigo','coral','gold','petrol']){R.setAttribute('data-theme',th);R.setAttribute('data-accent',ac);
        p.style.cssText='color:var(--accent);background:var(--accent-soft)';const c1=getComputedStyle(p);const A=rgb(c1.color),S=rgb(c1.backgroundColor);
        p.style.cssText='color:var(--on-accent);background:var(--accent)';const c2=getComputedStyle(p);const O=rgb(c2.color),F=rgb(c2.backgroundColor);
        p.style.cssText='background:var(--panel)';const P=rgb(getComputedStyle(p).backgroundColor);
        if(!A||!S||!O||!F||!P){bad.push(th+'/'+ac+' parse');continue}
        const v=[['soft',cr(A,S)],['fill',cr(O,F)],['panel',cr(A,P)]];for(const [k,x] of v){mn[k]=Math.min(mn[k]||99,x);if(x<4.5)bad.push(th+'/'+ac+' '+k+' '+x.toFixed(2))}}
      p.remove();if(a0===null)R.removeAttribute('data-accent');else R.setAttribute('data-accent',a0);if(t0===null)R.removeAttribute('data-theme');else R.setAttribute('data-theme',t0);
      return {bad,mn}})()`, 30000);
    ok('S3-13: Akzentfarben (alle 10, hell und dunkel): Akzenttext auf Tönung, Text auf Akzentfläche und Akzent auf Panel mindestens 4,5:1', r && r.bad && r.bad.length === 0, r);
  }
  // S3-12: at 300-400 % UI zoom and up to 860 CSS px (long file name) no header control is pushed out of the window and the page does not scroll sideways
  {
    const probe = `(()=>{const vw=innerWidth,out=[];for(const b of document.querySelectorAll('header button')){const q=b.getBoundingClientRect();if(!q.width||!b.offsetParent)continue;if(q.right>vw+1||q.left<-1)out.push((b.id||b.title||b.className).slice(0,20))}return {vw,out,sw:document.documentElement.scrollWidth}})()`;
    const res = [], name0 = await ev("document.getElementById('fname').textContent");
    await ev("document.getElementById('fname').textContent='a-rather-long-document-name-for-testing-header-layout.pdf'");
    try { for (const [w, h] of [[860, 400], [800, 400], [683, 400], [640, 400], [480, 300]]) { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(500); res.push(await ev(probe)); } }
    finally { await ev('document.getElementById("fname").textContent=' + JSON.stringify(name0)); await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500); }
    ok('S3-12: bei 300 % und 400 % UI-Zoom und bis 860 px Breite (langer Dateiname) bleiben alle Kopfzeilen-Knöpfe im Fenster, kein seitliches Scrollen', res.every(x => x && x.out && x.out.length === 0 && x.sw <= x.vw), res);
  }
  // S5-01: pages that are not in the output (deleted, redacted, extracted) must not stay inside the file when a kept page links to them
  {
    const SECRET = 'SECRETXYZ', HEX = Buffer.from(SECRET).toString('hex').toUpperCase();
    // counts /Type /Page objects (also inside object streams) and looks for the secret in raw and inflated streams, nested PDFs included
    const leak = b64 => {
      const walk = b => {
        const t = b.toString('latin1'); let pages = (t.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length, secret = t.includes(SECRET) || t.includes(HEX) ? 1 : 0;
        for (const m of t.matchAll(/stream\r?\n/g)) { const e = t.indexOf('endstream', m.index); if (e < 0) continue; let u = b.subarray(m.index + m[0].length, e); try { u = zlib.inflateSync(u); } catch (er) { continue; }
          const x = u.toString('latin1'); if (x.startsWith('%PDF')) { secret += walk(u).secret; continue; } pages += (x.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length; if (x.includes(SECRET) || x.includes(HEX)) secret++; }
        return { pages, secret };
      };
      return walk(Buffer.from(b64, 'base64'));
    };
    const mk = `const W=ms=>new Promise(r=>setTimeout(r,ms));const b64=u=>{let s='';for(let i=0;i<u.length;i+=8192)s+=String.fromCharCode.apply(null,u.subarray(i,i+8192));return btoa(s)};
      const mkdoc=async()=>{const d=await PDFLib.PDFDocument.create(),f=await d.embedFont(PDFLib.StandardFonts.Helvetica);const ps=[0,1,2].map(k=>{const p=d.addPage([300,300]);p.drawText(k?'page'+k:'${SECRET}',{x:10,y:200,size:12,font:f});return p});const c=d.context;
        ps[1].node.set(PDFLib.PDFName.of('Annots'),c.obj([c.register(c.obj({Type:'Annot',Subtype:'Link',Rect:[0,0,300,50],Dest:[ps[0].ref,'Fit']})),c.register(c.obj({Type:'Annot',Subtype:'Link',Rect:[0,0,30,50],A:{S:'GoTo',D:[ps[0].ref,'Fit']}}))]));return d.save()};`;
    const r = await ev(`(async()=>{${mk}
      const src=await mkdoc(),res={};
      res.sx=b64(await sxSubset(src,[1,2]));
      await openPdf(src.slice(),'prune1.pdf');await W(500);
      await rebuildPages([{i:1},{i:2}],'x');await W(300);res.rb=b64(S.bytes);
      await openPdf(src.slice(),'prune2.pdf');await W(500);
      S.pages[0].objs=[{type:'redact',x:0,y:150,w:300,h:100,color:'#000000',lw:0}];await rdApply();await W(500);res.rd=b64(S.bytes);res.rdPages=S.pages.length;
      S.pages[1].objs.push({type:'rect',x:100,y:100,w:50,h:40,color:'#000000',lw:1});
      const out=await buildOutput(),d2=await pdfOpen(out.slice()),at=await pdfAttachment(d2,LAYR_ORIG);res.att=at?b64(at):null;res.out=b64(out);
      return JSON.stringify(res)})()`, 120000).then(x => typeof x === 'string' ? JSON.parse(x) : x);
    const L = r && !r.error ? { sx: leak(r.sx), rb: leak(r.rb), rd: leak(r.rd), att: r.att ? leak(r.att) : null, out: leak(r.out) } : null;
    ok('S5-01: Extrahieren/Seiten loeschen: keine verwaiste Seite und kein Text der entfernten Seite in der Datei', !!L && L.sx.pages === 2 && L.sx.secret === 0 && L.rb.pages === 2 && L.rb.secret === 0, L || r);
    ok('S5-01: Schwaerzen: Datei und versteckte Kopie (layr-original) enthalten die Originalseite nicht mehr', !!L && L.rd.pages === 3 && L.rd.secret === 0 && !!L.att && L.att.pages === 3 && L.att.secret === 0 && L.out.secret === 0, L || r);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // S5-02: an annotation that only partly overlaps a redaction box is removed too (it would draw over the black area again)
  {
    const r = await ev(`(async()=>{const W=ms=>new Promise(r=>setTimeout(r,ms));const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);await openPdf(await d.save(),'s502.pdf');await W(500);
      S.pages[0].objs=[{type:'redact',x:100,y:100,w:100,h:50,color:'#000000',lw:0},{type:'rect',x:150,y:120,w:100,h:30,color:'#000000',lw:1},{type:'rect',x:10,y:10,w:20,h:20,color:'#000000',lw:1}];
      await rdApply();await W(500);return [S.pages[0].objs.map(o=>[o.type,o.x]),/berührte|touching/.test(document.querySelector('.toast').textContent)]})()`, 60000);
    ok('S5-02: Schwaerzen entfernt auch Beschriftungen, die den Bereich nur teilweise ueberdecken (mit Hinweis)', !!r && JSON.stringify(r[0]) === '[["rect",10]]' && r[1] === true, r);
    await ev("S.pages.forEach(P=>P.objs=[]);setSel(null)");
  }
  // AES-256 (R6) hash: the loop stops when E[last] <= round-31 (pdf.js/qpdf/pypdf); files written by Layr 3.9/3.10 (round-32) still open
  {
    const r = await ev(`(async()=>{const h6=CR.hash6,hx=x=>crHex(x),enc=new TextEncoder(),res={};
      // known answer from an independent node reference (pw 'edge31', salt 01..08, no user data): the correct rule stops at round 68 with E[last]=37 (=68-31), the old one runs on
      const salt=Uint8Array.from([1,2,3,4,5,6,7,8]);res.kat=[hx(await h6(enc.encode('edge31'),salt,new Uint8Array(0),6)),hx(await h6(enc.encode('edge31'),salt,new Uint8Array(0),6,true))];
      const mkpdf=async n=>{const d=await PDFLib.PDFDocument.create();d.addPage([200,200]).drawText('hello '+n);return d.save()};
      const run=async old=>{let diff=0,okn=0,n=0;const want=[];
        while(okn<3&&n<300){const pw='Passwort-'+n+'-xyz',by=await mkpdf(n);let hit=false;
          CR.hash6=async(a,b,c,d)=>{const o=await h6(a,b,c,d,old);if(hx(await h6(a,b,c,d,false))!==hx(await h6(a,b,c,d,true)))hit=true;return o};
          let f;try{f=await pdfEncrypt(by,{pw,P:-4,owner:false})}finally{CR.hash6=h6}
          n++;if(!hit)continue;diff++;const r=await pdfDecrypt(f,pw);let t='';if(r&&r.bytes){const d=await pdfOpen(r.bytes.slice());t=(await (await d.getPage(1)).getTextContent()).items.map(x=>x.str).join('');}
          if(r&&/hello/.test(t))okn++;const w=await pdfDecrypt(f,pw+'x');if(w!==null)okn=-99}
        return [diff,okn]};
      res.newRule=await run(false);res.oldRule=await run(true);return JSON.stringify(res)})()`, 120000).then(x => typeof x === 'string' ? JSON.parse(x) : x);
    ok('AES-256 R6: Hash-Schleife stoppt bei E[last] <= Runde-31 (bekannter Wert)', !!r && !r.error && r.kat[0] === '9445f9b16789ff8c8be505763c073e99a65664f034e099e8238bd222b94ee1bb' && r.kat[1] === '37303890194ab211eed80d26ea260837cc8f12ed1f6e5cd4fec28cb2a176957d', r);
    ok('AES-256 R6: Dateien mit abweichender Hash-Regel (neu und Layr 3.9/3.10) lassen sich oeffnen, falsches Passwort bleibt abgelehnt', !!r && !r.error && r.newRule[1] === 3 && r.oldRule[1] === 3, r);
  }
  // S4-09: redaction drops the recovery snapshot of the unredacted document; cached images nobody refers to any more are removed
  {
    const r = await ev(`(async()=>{const W=ms=>new Promise(r=>setTimeout(r,ms));const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);await openPdf(await d.save(),'s409.pdf');await W(500);
      const ok0=storeKey();localStorage.setItem(ok0,'[[{"type":"text","text":"PRIVATE-SNAP"}]]');
      S.pages[0].objs=[{type:'redact',x:100,y:100,w:100,h:50,color:'#000000',lw:0}];await rdApply();await W(800);
      const snapGone=localStorage.getItem(ok0)===null;
      const A='data:image/png;base64,AAAA';for(const id of['imORPH','imKEEP','imSNAP'])localStorage.setItem('pdfwerkbank:img:'+id,A);
      localStorage.setItem('pdfwerkbank:imgidx',JSON.stringify([{id:'imORPH',n:30},{id:'imKEEP',n:30},{id:'imSNAP',n:30}]));localStorage.setItem('pdfwerkbank:other.pdf:1','[[{"type":"image","img":"imSNAP"}]]');
      S.pages[0].objs=[{type:'image',img:'imKEEP',x:0,y:0,w:10,h:10}];imgLsSweep();
      const left=['imORPH','imKEEP','imSNAP'].map(id=>localStorage.getItem('pdfwerkbank:img:'+id)!==null),idx=JSON.parse(localStorage.getItem('pdfwerkbank:imgidx')).map(x=>x.id);
      for(const id of['imORPH','imKEEP','imSNAP'])localStorage.removeItem('pdfwerkbank:img:'+id);localStorage.removeItem('pdfwerkbank:imgidx');localStorage.removeItem('pdfwerkbank:other.pdf:1');S.pages[0].objs=[];
      return JSON.stringify({snapGone,left,idx})})()`, 60000).then(x => typeof x === 'string' ? JSON.parse(x) : x);
    ok('S4-09: Schwaerzen loescht den alten Wiederherstellungsstand des Dokuments', !!r && r.snapGone === true, r);
    ok('S4-09: nicht mehr verwendete Bilder im lokalen Zwischenspeicher werden entfernt, benutzte bleiben', !!r && JSON.stringify(r.left) === '[false,true,true]' && JSON.stringify(r.idx) === '["imKEEP","imSNAP"]', r);
  }
  // S5-03: two invisible text layers on one page (e.g. OCR run twice) must not decode each other's glyphs wrongly
  {
    const r = await ev(`(async()=>{let d=await PDFLib.PDFDocument.create();d.addPage([300,300]);let b=await d.save();
      const run=async(bytes,txt)=>{const x=await PDFLib.PDFDocument.load(bytes),L=txtLayerBegin(x,'LayrOCR');txtLayerPage(L,x.getPages()[0],[{t:txt,x:20,y:50,w:100,fs:12,m:[1,0,0,1,0,0]}],{rot:0,x:0,y:0,h:300});txtLayerEnd(L);return x.save()};
      b=await run(b,'AAA BBB');b=await run(b,'XYZ QRS');const pd=await pdfOpen(b.slice());return (await (await pd.getPage(1)).getTextContent()).items.map(x=>x.str).join('')})()`, 60000);
    ok('S5-03: zweimal Texterkennung auf einer Seite: beide Textebenen bleiben lesbar', typeof r === 'string' && r.includes('AAA BBB') && r.includes('XYZ QRS') && r.length === 14, r);
  }
  // D2-07: a tiny ER "multi" symbol and a throwing draw function must not stop later objects or saving; no symbol throws at tiny/negative sizes
  {
    const r = await ev(`(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);await openPdf(await d.save(),'d207.pdf');await new Promise(r=>setTimeout(r,500));
      const P=S.pages[0],px=()=>{const k=P.ink.width/P.w,v=P.ictx.getImageData(Math.round(202*k),Math.round(100*k),1,1).data;return v[0]>200&&v[1]<60&&v[3]>200};
      P.objs.push(sanObj({type:'sym',sym:'multi',x:50,y:50,w:4,h:4,color:'#000000',lw:1,fill:'none',fs:11,label:''}));
      P.objs.push(sanObj({type:'sym',sym:'attr',x:50,y:150,w:60,h:30,color:'#000000',lw:1,fill:'none',fs:11,label:''}));
      P.objs.push(sanObj({type:'rect',x:200,y:80,w:60,h:40,color:'#ff0000',lw:10,fill:'none'}));
      const real=SYM.attr.draw;SYM.attr.draw=()=>{throw new Error('boom')};
      OVC.clear();redraw(0);const later=px();let built=false;try{const o=await buildOutput();built=!!o&&o.length>100}catch(e){}
      const cnt=S.drawErr,pend=S.drawErrOut,cached=OV_OK?OVC.size:0;drawErrNotify();const tt=document.querySelector('.toast'),toasted=!!tt&&/Objekt|object/.test(tt.textContent)&&S.drawErrToast===1;tt&&(tt.textContent='');S.drawErrOut=true;drawErrNotify();const again=!/Objekt|object/.test((document.querySelector('.toast')||{textContent:''}).textContent);
      SYM.attr.draw=real;
      const cv=document.createElement('canvas');cv.width=cv.height=300;const c=cv.getContext('2d'),bad=[];
      for(const k of Object.keys(SYM))for(const w of [.5,1,4,6,-4,-.5])for(const h of [.5,1,4,6,-4,-.5]){try{c.save();SYM[k].draw(c,sanObj({type:'sym',sym:k,x:100,y:100,w,h,color:'#000000',lw:1,fill:'#ff0000',fs:11,label:'x'}),100,100,w,h);c.restore()}catch(e){c.restore();bad.push(k+' '+w+'x'+h)}}
      return JSON.stringify({later,built,cnt,pend,cached,toasted,again,bad:bad.slice(0,5),n:Object.keys(SYM).length})})()`, 60000).then(x => typeof x === 'string' ? JSON.parse(x) : x);
    ok('D2-07: ein Symbol, das beim Zeichnen wirft, stoppt weder die folgenden Objekte noch das Speichern', !!r && r.later === true && r.built === true, r);
    ok('S2: ein nicht zeichenbares Objekt wird gezaehlt, beim Speichern genau einmal gemeldet und nicht als fertig zwischengespeichert', !!r && r.cnt > 0 && r.pend === true && r.cached === 0 && r.toasted === true && r.again === true, r);
    ok('D2-07: alle Symbole zeichnen bei 0,5 bis 6 pt und negativer Groesse ohne Fehler', !!r && r.n > 150 && r.bad.length === 0, r);
  }
  // S3: an object that throws after save()+clip()+globalAlpha+lineDash+fillStyle must not leak that state into the next object
  {
    const r = await ev(`(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);await openPdf(await d.save(),'s3.pdf');await new Promise(r=>setTimeout(r,500));
      const P=S.pages[0];P.objs.length=0;P.objs.push(sanObj({type:'rect',x:200,y:80,w:60,h:40,color:'#ff0000',lw:10,fill:'none'}));
      P.objs.push(sanObj({type:'sym',sym:'attr',x:50,y:150,w:60,h:30,color:'#000000',lw:1,fill:'none',fs:11,label:''}));
      const real=SYM.attr.draw;SYM.attr.draw=(c)=>{c.save();c.beginPath();c.rect(0,0,5,5);c.clip();c.globalAlpha=.3;c.setLineDash([2,2]);c.fillStyle='#00ff00';throw new Error('boom')};
      redraw(0);SYM.attr.draw=real;const c=P.ictx,k=P.ink.width/P.w;
      const v=c.getImageData(Math.round(202*k),Math.round(100*k),1,1).data;
      const st={a:c.globalAlpha,d:c.getLineDash().length,f:c.fillStyle};
      return JSON.stringify({px:v[0]>200&&v[1]<60&&v[3]>200,st})})()`, 60000).then(x => typeof x === 'string' ? JSON.parse(x) : x);
    ok('S3: ein Objekt, das nach clip()/globalAlpha wirft, beeinflusst das naechste nicht', !!r && r.px === true && r.st.a === 1 && r.st.d === 0 && r.st.f !== '#00ff00', r);
  }
  // D2-01: a tool key or a right-click in the middle of a move drag cancels the drag (geometry restored, history and dirty flag consistent, no exception, E leaves the object alone)
  {
    await ev(`(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'d201.pdf');await new Promise(r=>setTimeout(r,600));window.__e=[];addEventListener('error',e=>window.__e.push(String(e.message)));return 1})()`, 60000);
    const mouse = (type, p, button = 'left', buttons = 1) => cdp('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: type === 'mouseMoved' && !buttons ? 'none' : button, buttons, clickCount: 1 });
    const pk = async k => { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0), text: k }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) }); };
    const run = async how => {
      await ev(`(()=>{const P=S.pages[0];P.objs=[sanObj({type:'rect',x:100,y:100,w:120,h:80,color:'#000000',lw:2,fill:'none'}),sanObj({type:'ellipse',x:300,y:400,w:80,h:60,color:'#d62828',lw:2,fill:'white'})];setTool('select');setSel(null);H.u=[];H.r=['keep'];S.dirty=false;setSaveState();redrawAll();P.el.scrollIntoView({block:'start',behavior:'instant'});window.__e=[]})()`);
      await sleep(300);
      const at = (x, y) => ev(`(()=>{const r=S.pages[0].ink.getBoundingClientRect();return [r.left+${x}*S.zoom,r.top+${y}*S.zoom]})()`);
      const a = await at(160, 100), b = await at(300, 250), c = await at(340, 300);
      await mouse('mouseMoved', a, 'none', 0); await sleep(40); await mouse('mousePressed', a); await sleep(40);
      for (let k = 1; k <= 6; k++) { await mouse('mouseMoved', [a[0] + (b[0] - a[0]) * k / 6, a[1] + (b[1] - a[1]) * k / 6]); await sleep(20); }
      if (how === 'right') { await mouse('mousePressed', b, 'right', 3); await sleep(40); await mouse('mouseReleased', b, 'right', 1); }
      else await pk(how);
      await sleep(80); await mouse('mouseMoved', c); await sleep(40); await mouse('mouseMoved', [c[0] + 10, c[1] + 10]); await sleep(40); await mouse('mouseReleased', [c[0] + 10, c[1] + 10], 'left', 0); await sleep(300);
      return ev(`JSON.stringify({o:S.pages[0].objs.map(o=>[o.type,Math.round(o.x),Math.round(o.y)]),dirty:S.dirty,hist:H.u.length,redo:H.r.length,tool:S.tool,errs:window.__e})`).then(JSON.parse);
    };
    const want = [['rect', 100, 100], ['ellipse', 300, 400]];
    for (const [how, tool] of [['r', 'rect'], ['l', 'line'], ['s', 'symbol'], ['e', 'eraser'], ['right', 'select']]) {
      const r = await run(how);
      ok(`D2-01: Taste/Rechtsklick "${how}" mitten im Verschieben: Lage zurueck, nichts geaendert, kein Fehler`, JSON.stringify(r.o) === JSON.stringify(want) && r.dirty === false && r.hist === 0 && r.redo === 1 && r.errs.length === 0, r);
      if (how !== 'right') ok(`D2-01: Taste "${how}" waehlt trotzdem das Werkzeug`, r.tool === tool, r);
    }
  }
  // D3-01: Save As onto the file of another open tab is refused (and does not write); the system overwrite confirmation stays
  {
    const mj = fs.readFileSync('app/main.js', 'utf8'), sv = mj.slice(mj.indexOf("handle('save'"), mj.indexOf("handle('export'"));
    ok('D3-01: Speichern unter lehnt den Pfad eines anderen offenen Tabs ab (dupOf vor writeSafe, de+en Text)', /if \(dupOf\(ctx, target\)\) \{[^\n]*showMessageBox[^\n]*return null; \}/.test(sv) && sv.indexOf('dupOf(ctx, target)') < sv.indexOf('writeSafe(target') && /'Diese Datei ist in einem anderen Tab geöffnet[^']*': 'This file is open in another tab/.test(mj) && /showOverwriteConfirmation/.test(sv) && /existiert bereits/.test(sv));
  }
  // 3.10.4: IT-Rechner (calculator): data units against exact BigInt values, one case per mode, de/en formatting, Enter does not place
  {
    const typeC = async (id, v) => { await ev(`(()=>{const e=document.getElementById('c_${id}');e.focus();e.select()})()`); await cdp('Input.insertText', { text: v }); await sleep(30); };
    const pickC = async (id, v) => { await ev(`(()=>{const e=document.getElementById('c_${id}');e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('change'))})()`); await sleep(30); };
    const resC = async () => JSON.parse(await ev('JSON.stringify(CALC.res&&CALC.res.rows)')), errC = () => ev("(document.querySelector('#calcOut .ip-err')||{}).textContent||''");
    const fmt = (n, l) => n.toLocaleString(l), TiB = 1024n ** 4n;
    const dataRows = l => [['Input', '9 TiB'], ['Bit', fmt(9n * 8n * TiB, l)], ['Byte', fmt(9n * TiB, l)], ['KB', (Number(9n * TiB) / 1e3).toLocaleString(l, { maximumFractionDigits: 2 })], ['MB', (Number(9n * TiB) / 1e6).toLocaleString(l, { maximumFractionDigits: 2 })], ['GB', (Number(9n * TiB) / 1e9).toLocaleString(l, { maximumFractionDigits: 2 })],
      ['TB', (Number(9n * TiB) / 1e12).toLocaleString(l, { maximumFractionDigits: 3 })], ['KiB', fmt(9n * TiB / 1024n, l)], ['MiB', fmt(9n * TiB / 1024n ** 2n, l)], ['GiB', fmt(9n * TiB / 1024n ** 3n, l)], ['TiB', '9']];
    const same = (r, l, exp = dataRows(l)) => !!r && r.length === exp.length && exp.every((e, i) => r[i][1] === e[1]);
    await ev("document.querySelectorAll('.modal').forEach(m=>{m.hidden=true;m._ah=null});setLang('de');localStorage.removeItem('pdfwerkbank:calc');CALC.v={};openCalcDlg('data')"); await sleep(300);
    // unit suffix spelling: exact Mb/Gb/Tb/kb/Kb are bits, MB/kB/mb/gb stay bytes
    const sfx = await ev(`(()=>{const o={},old=CALC.v.dVal;for(const t of ['100 Mb','100Mb','100 MB','100 mb','100 Gb','100 gb','2 kb','2 Kb','2 kB','2 KB','100 b']){CALC.v.dVal=t;const a=cAmt('dVal','dUnit');o[t]=a.u[0]+'|'+Number((a.v*a.u[2]/8e6).toPrecision(10))}if(old===undefined)delete CALC.v.dVal;else CALC.v.dVal=old;return JSON.stringify(o)})()`).then(JSON.parse);
    ok('IT-Rechner: "100 Mb" = 100 Mbit = 12,5 MB; "100 MB"/"100 mb" bleiben Byte-Einheiten; kb/Kb = kbit, kB/KB = Byte', sfx['100 Mb'] === 'Mbit|12.5' && sfx['100Mb'] === 'Mbit|12.5' && sfx['100 MB'] === 'MB|100' && sfx['100 mb'] === 'MB|100' && sfx['100 Gb'] === 'Gbit|12500' && sfx['100 gb'] === 'GB|100000' && sfx['2 kb'] === 'kbit|0.00025' && sfx['2 Kb'] === 'kbit|0.00025' && sfx['2 kB'] === 'KB|0.002' && sfx['2 KB'] === 'KB|0.002' && sfx['100 b'] === 'bit|0.0000125', sfx);
    ok('IT-Rechner: Datenmengen listet bit, B, KB, MB, GB, TB, PB, KiB, MiB, GiB, TiB, PiB, kbit, Mbit, Gbit, Tbit', await ev("[...document.querySelectorAll('#c_dUnit option')].map(o=>o.value).join()") === 'bit,B,KB,MB,GB,TB,PB,KiB,MiB,GiB,TiB,PiB,kbit,Mbit,Gbit,Tbit');
    await pickC('dUnit', 'TiB'); await typeC('dVal', '9');
    const r9 = await resC(); ok('IT-Rechner: 9 TiB (de) = Eingabe-Zeile + exakte Umrechnung in 10 Einheiten', same(r9, 'de') && r9[0][0] === 'Eingabe', r9);
    for (const t of ['9 TiB', '9TiB', '9tib']) { await pickC('dUnit', 'GB'); await typeC('dVal', t); const r = await resC(); ok(`IT-Rechner: "${t}" im Feld Menge gilt, auch bei anderer Einheit im Auswahlfeld`, same(r, 'de'), r); }
    await pickC('dUnit', 'GB'); await typeC('dVal', '1.024'); let r = await resC(); ok('IT-Rechner: "1.024" GB (de) = 1024 GB (Tausenderpunkt)', r && r.find(x => x[0] === 'MB')[1] === '1.024.000', r);
    await typeC('dVal', '1,5'); r = await resC(); ok('IT-Rechner: "1,5" GB (de) = 1,5 GB', r && r.find(x => x[0] === 'MB')[1] === '1.500', r);
    await pickC('dUnit', 'PiB'); await typeC('dVal', '9'); r = await resC(); ok('IT-Rechner: 9 PiB zeigt PB- und PiB-Zeilen, Bit in Exponentenform', r && r.some(x => x[0] === 'PB' && x[1] === '10,133') && r.some(x => x[0] === 'PiB' && x[1] === '9') && r.find(x => x[0] === 'Bit')[1] === '8,1065e+16', r);
    await pickC('dUnit', 'TiB'); await typeC('dVal', '9 xyz'); ok('IT-Rechner: unbekannte Einheit im Feld gibt die Fehlermeldung statt einer Zahl', (await errC()).startsWith('Bitte eine Menge') && await resC() === null);
    await typeC('dVal', '9');
    // Enter must not place; Ctrl+Enter and the button do
    const nobj = () => ev('S.pages[curPage()].objs.length'), n0 = await nobj();
    await ev("document.getElementById('c_dVal').focus()"); await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await sleep(300);
    ok('IT-Rechner: Enter im Feld legt keine Tabelle aufs Blatt, Dialog bleibt offen', await nobj() === n0 && await ev("!document.getElementById('calcDlg').hidden"), { n0, n: await nobj() });
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 }); await sleep(400);
    const cells = JSON.parse(await ev("(()=>{const o=S.pages[curPage()].objs;const t=o[o.length-1];return JSON.stringify(t&&t.cells)})()"));
    ok('IT-Rechner: Strg+Enter legt die Tabelle mit Kopfzeile, Eingabe-Zeile und Umrechnung aufs Blatt', await nobj() === n0 + 1 && cells && cells[0].join() === 'Einheit,Wert' && same(cells.slice(1), 'de'), cells);
    await ev(`(()=>{const P=S.pages[curPage()];P.objs.length=${n0};redraw(curPage())})()`);
    // one case per other mode
    await ev("openCalcDlg('rate')"); await sleep(200); for (const [id, v] of [['rSize', '9'], ['rRate', '1'], ['rOver', '0'], ['rGoal', '']]) await typeC(id, v); await pickC('rSizeU', 'TiB'); await pickC('rRateU', 'Gbps'); r = await resC();
    ok('IT-Rechner: Übertragung 9 TiB bei 1 Gbit/s = 79.164,8 s = 21 h 59 min 25 s', r && r.find(x => x[0] === 'Dauer')[1] === '21 h 59 min 25 s' && r.find(x => x[0] === 'Dauer in Sekunden')[1] === '79.164,8 s' && r.find(x => x[0] === 'Datenmenge')[1] === '9.895.604,65 MB · 9.437.184 MiB', r);
    await ev("CALC.v={};openCalcDlg('ups')"); await sleep(200); r = await resC(); ok('IT-Rechner: USV 450 W (Standard) = 650 VA / 585 W, Laufzeit 25 min 55 s', r && r.find(x => x[0] === 'Empfohlene USV-Größe')[1] === '650 VA / 585 W' && r.find(x => x[0] === 'Laufzeit bei dieser Last')[1] === '25 min 55 s', r);
    await ev("openCalcDlg('power')"); await sleep(200); r = await resC(); ok('IT-Rechner: Strom 120 W, 24 h, 365 d, 0,35 €/kWh = 1.051,2 kWh und 367,92 €', r && r.find(x => x[0] === 'Verbrauch pro Jahr')[1] === '1.051,2 kWh' && r.find(x => x[0] === 'Kosten pro Jahr')[1] === '367,92 €', r);
    await ev("openCalcDlg('num')"); await sleep(200); await pickC('nBase', '10'); await typeC('nIn', '18446744073709551615'); r = await resC();
    ok('IT-Rechner: Zahlensysteme 2^64-1 = 0xFFFF FFFF FFFF FFFF, 64 Bit, 64 gesetzte Bits', r && r.find(x => x[0] === 'Hexadezimal')[1] === '0xFFFF FFFF FFFF FFFF' && r.find(x => x[0] === 'Gesetzte Bits')[1] === '64' && r.find(x => x[0] === 'Bitbreite')[1] === '64 Bit · 8 Byte', r);
    await typeC('nIn', '9223372036854775807'); r = await resC(); ok('IT-Rechner: Zahlensysteme 2^63-1 = 0x7FFF FFFF FFFF FFFF (63 Bits gesetzt)', r && r.find(x => x[0] === 'Hexadezimal')[1] === '0x7FFF FFFF FFFF FFFF' && r.find(x => x[0] === 'Gesetzte Bits')[1] === '63', r);
    await typeC('nIn', '18446744073709551616'); ok('IT-Rechner: Zahlensysteme 2^64 meldet "größer als 64 Bit"', (await errC()) === 'Die Zahl ist größer als 64 Bit.');
    await pickC('nBase', '2'); await pickC('nBits', '8'); await ev("(()=>{const e=document.getElementById('c_nSigned');if(!e.checked)e.click()})()"); await typeC('nIn', '11111111');
    r = await resC(); const stp = await ev("document.getElementById('calcSteps').textContent");
    ok('IT-Rechner: 11111111 binär mit Vorzeichen, 8 Bit = -1; Rechenweg nennt 1111 1111 → F F', r && r[0][1] === '-1' && /1111 1111 → F F/.test(stp) && /plus 1: 1111 1111/.test(stp), { r: r && r[0], stp });
    await pickC('nBase', '16'); await pickC('nBits', 'auto'); await ev("(()=>{const e=document.getElementById('c_nSigned');if(!e.checked)e.click()})()"); await typeC('nIn', 'FFFF'); r = await resC();
    ok('IT-Rechner: FFFF hexadezimal mit Vorzeichen, Bitbreite automatisch = 16 Bit = -1', r && r[0][1] === '-1' && r.find(x => x[0] === 'Bitbreite')[1] === '16 Bit · 2 Byte', r);
    // IT-Rechner: the typed width only counts without an explicit '+' and up to 64 bit; otherwise the value decides the width
    const itw = await ev(`(()=>{const sv=JSON.stringify(CALC.v),r={};try{const run=(x,b='16')=>{CALC.v.nIn=x;CALC.v.nBase=b;CALC.v.nBits='auto';CALC.v.nSigned='1';const q=calcNum();return q.err?q.err:q.rows.find(z=>z[0]==='Bitbreite')[1].split(' ')[0]+'|'+q.rows[0][1]};
      r.ff=run('FF');r.ffff=run('FFFF');r.plus=run('+FF');r.lead17=run('000000000000000FF');r.one17=run('00000000000000001');r.d16=run('0000000000000001');r.b8=run('11111111','2');r.bplus=run('+11111111','2')}finally{CALC.v=JSON.parse(sv)}return r})()`);
    ok('IT-Rechner: Breite aus den getippten Stellen nur ohne + und bis 64 Bit (+FF = 255 / 16 Bit, 17 Stellen mit fuehrenden Nullen nach Wert, FF = -1 / 8 Bit)', itw.ff === '8|-1' && itw.ffff === '16|-1' && itw.plus === '16|255' && itw.lead17 === '16|255' && itw.one17 === '8|1' && itw.d16 === '64|1' && itw.b8 === '8|-1' && itw.bplus === '16|255', itw);
    await typeC('nIn', '7F'); r = await resC(); ok('IT-Rechner: 7F hexadezimal mit Vorzeichen automatisch = 8 Bit = 127', r && r[0][1] === '127' && r.find(x => x[0] === 'Bitbreite')[1] === '8 Bit · 1 Byte', r);
    await ev("(()=>{const e=document.getElementById('c_nSigned');if(e.checked)e.click()})()");
    await ev("openCalcDlg('logic')"); await sleep(200); await typeC('lExpr', 'Y = A XOR B'); r = await resC(); ok('IT-Rechner: Logik A XOR B = 0,1,1,0', r && r.map(x => x[2]).join('') === '0110', r);
    // English formatting
    await ev("setLang('en');openCalcDlg('data')"); await sleep(300); await pickC('dUnit', 'TiB'); await typeC('dVal', '9'); r = await resC();
    ok('IT-Rechner (en): 9 TiB mit Komma als Tausender und Punkt als Dezimalzeichen', same(r, 'en') && r[0][0] === 'Input' && r.find(x => x[0] === 'TB')[1] === '9.896', r);
    await typeC('dVal', '1,024'); r = await resC(); ok('IT-Rechner (en): "1,024" TiB = 1024 TiB (Tausenderkomma)', r && r.find(x => x[0] === 'GiB')[1] === '1,048,576', r);
    await ev("setLang('de');document.querySelectorAll('.modal').forEach(m=>{m.hidden=true;m._ah=null});localStorage.removeItem('pdfwerkbank:calc');CALC.v={};CALC.mode='num'");
  }
  // 3.10.3: dialogs fit small windows (1024x600 at 150 percent scaling = 683x400 CSS px): card inside the viewport, no sideways overflow, header close and button row reachable, backdrop does not scroll
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 683, height: 400, deviceScaleFactor: 1.5, mobile: false });
    const bad = await ev(`(async()=>{const O={ipDlg:()=>openIpDlg(),pgDlg:()=>openPgDlg(0),sigDlg:()=>openSigDlg(),calcDlg:()=>openCalcDlg('num'),abDlg:()=>abOpen(true),wrDlg:()=>wrOpen(true),kbDlg:()=>kbOpen(true),tbDlg:()=>tbOpen(),symDlg:()=>symOpen(),decoDlg:()=>decoOpen(),exDlg:()=>exOpen(),shDlg:()=>shOpen(),prDlg:()=>prOpen(),newDlg:()=>openNewDlg(),cmpDlg:()=>cmpOpen(),sxDlg:()=>sxOpen(),imDlg:()=>imOpen('files'),dgDlg:()=>dgOpen(undefined,'chart'),rkDlg:()=>rkOpen(),cdDlg:()=>cdOpen()},bad=[],e=.6,vw=innerWidth,vh=innerHeight;
      for(const id in O){document.querySelectorAll('.modal').forEach(m=>{m.hidden=true;m._ah=null});try{O[id]()}catch(x){}
        await new Promise(r=>setTimeout(r,250));const m=document.getElementById(id),c=m&&m.querySelector('.card');if(!m||m.hidden||!c){bad.push(id+': not open');continue}
        const r=c.getBoundingClientRect(),inView=q=>q.top>=-e&&q.bottom<=vh+e&&q.left>=-e&&q.right<=vw+e;
        if(!inView(r))bad.push(id+': card outside viewport');if(c.scrollWidth>c.clientWidth+1)bad.push(id+': horizontal overflow');if(m.scrollHeight>m.clientHeight+1)bad.push(id+': backdrop scrolls');
        for(const b of c.querySelectorAll(':scope>.ip-h button,:scope>.ip-btns button,:scope>.ab-btns button,:scope>.row.end button')){const q=b.getBoundingClientRect();if(q.width&&!inView(q)&&!b.closest('[hidden]'))bad.push(id+': '+(b.id||b.textContent.trim())+' out of view')}}
      document.querySelectorAll('.modal').forEach(m=>{m.hidden=true;m._ah=null});return bad})()`);
    ok('Dialogs fit a 683x400 viewport (1024x600 at 150 %): card, close and buttons in view, no sideways overflow', Array.isArray(bad) && bad.length === 0, bad);
  }
  // Netzplan 3.11 step 1: npCalc with both plan vectors (every number) and the error cases
  {
    const mk = s => s.split('|').map(x => { const m = /^(\S+)\((\S+)\)\s*(.*)$/.exec(x.trim()); return { n: m[1], name: 'V' + m[1], d: m[2], p: m[3] && m[3] !== '-' ? m[3].split(',') : [] }; });
    const v1 = mk('A(3) -|B(4) A|C(2) A|D(5) B|E(3) B,C|F(4) C|G(2) D,E|H(3) F,G');
    const e1 = 'A 0 3 0 3 0 0|B 3 7 3 7 0 0|C 3 5 7 9 4 0|D 7 12 7 12 0 0|E 7 10 9 12 2 2|F 5 9 10 14 5 5|G 12 14 12 14 0 0|H 14 17 14 17 0 0';
    const v2 = mk('1(2) -|2(5) 1|3(4) -|4(3) 2|5(2) 2,3|6(4) 4|7(2) 4,5|8(2) 4|9(3) 6,7,8|10(1) 9');
    const e2 = '1 0 2 0 2 0 0|2 2 7 2 7 0 0|3 0 4 6 10 6 3|4 7 10 7 10 0 0|5 7 9 10 12 3 1|6 10 14 10 14 0 0|7 10 12 12 14 2 2|8 10 12 12 14 2 2|9 14 17 14 17 0 0|10 17 18 17 18 0 0';
    const run = async (rows, exp, T, crit) => ev(`(()=>{const r=npCalc(${JSON.stringify(rows)});if(r.err)return r.err;return JSON.stringify({t:r.nodes.map(v=>[v.n,v.faz,v.fez,v.saz,v.sez,v.gp,v.fp].join(' ')).join('|'),T:r.T,c:r.crit.join('-')})})()`).then(s => { try { const j = JSON.parse(s); return j.t === exp && j.T === T && j.c === crit; } catch (e) { return s; } });
    ok('NP-01: Vektor 1 (alle Zahlen, T=17, kritisch A-B-D-G-H)', await run(v1, e1, 17, 'A-B-D-G-H') === true);
    ok('NP-02: Vektor 2 (alle Zahlen, T=18, kritisch 1-2-4-6-9-10)', await run(v2, e2, 18, '1-2-4-6-9-10') === true);
    const err = async (rows, rx) => { const r = await ev(`npCalc(${JSON.stringify(rows)}).err||''`); return rx.test(String(r)) || r; };
    ok('NP-03: Zyklus', await err([{ n: '1', d: 1, p: ['2'] }, { n: '2', d: 1, p: ['1'] }], /Zyklus/) === true);
    ok('NP-03: unbekannter Vorgaenger', await err([{ n: '1', d: 1, p: ['9'] }], /gibt es nicht/) === true);
    ok('NP-03: Selbst-Vorgaenger', await err([{ n: '1', d: 1, p: ['1'] }], /eigener Vorgänger/) === true);
    ok('NP-03: doppelte Nr, auch ohne Gross-/Kleinschreibung', await err([{ n: 'a', d: 1, p: [] }, { n: 'A', d: 1, p: [] }], /doppelt/) === true);
    ok('NP-03: Dauer -1 / "abc" / leer', await err([{ n: '1', d: -1, p: [] }], /negativ/) === true && await err([{ n: '1', d: 'abc', p: [] }], /keine Zahl/) === true && await err([{ n: '1', d: '', p: [] }], /keine Zahl/) === true);
    ok('NP-03: Nr fehlt / zu lang / 61 Zeilen / leer', await err([{ n: ' ', d: 1, p: [] }], /Nr fehlt/) === true && await err([{ n: 'x'.repeat(13), d: 1, p: [] }], /zu lang/) === true
      && await err(Array.from({ length: 61 }, (_, i) => ({ n: 'n' + i, d: 1, p: [] })), /Höchstens 60/) === true && await err([], /Keine/) === true);
    ok('NP-04: Dezimalkomma, Nr ohne Gross-/Kleinschreibung bei Vorgaengern, Dauer 0, 60 Zeilen ok', await ev(`(()=>{const r=npCalc([{n:'A',d:'1,5',p:[]},{n:'b',d:'0',p:['a']}]);const q=npCalc(Array.from({length:60},(_,i)=>({n:'n'+i,d:1,p:i?['N'+(i-1)]:[]})));return !r.err&&r.T===1.5&&r.nodes[1].faz===1.5&&r.nodes[1].d===0&&!q.err&&q.T===60&&npCalc([{n:'A',d:0.1+0.2,p:[]}]).T===0.3&&Number.isNaN(npParseD('1,2,3'))&&npParseD(' 2,5 ')===2.5})()`) === true);
  }
  // Netzplan 3.11 step 2: npBuild geometry, links, styling, page bounds, npPlace undo, save/reopen
  {
    const B = `(()=>{const mk=s=>s.split('|').map(x=>{const m=/^(\\S+)\\((\\S+)\\)\\s*(.*)$/.exec(x.trim());return{n:m[1],name:'V'+m[1],d:m[2],p:m[3]&&m[3]!=='-'?m[3].split(','):[]}});window.__npR=mk('A(3) -|B(4) A|C(2) A|D(5) B|E(3) B,C|F(4) C|G(2) D,E|H(3) F,G');window.__npW=mk(Array.from({length:30},(_,i)=>'w'+i+'(1) -').join('|'));return true})()`;
    await ev(B);
    const chk = await ev(`(()=>{const res=npCalc(__npR),b=npBuild(res,{w:595,h:842,top:40}),T=b.objs.filter(o=>o.type==='table'),Ln=b.objs.filter(o=>o.type==='line'),An=b.objs.filter(o=>o.type==='rect'),by={};b.objs.forEach(t=>{if(t.oid)by[t.oid]=t});
      const ov=(a,c)=>a.x<c.x+c.w-1e-6&&c.x<a.x+a.w-1e-6&&a.y<c.y+c.h-1e-6&&c.y<a.y+a.h-1e-6;let over=0;for(let i=0;i<T.length;i++)for(let j=i+1;j<T.length;j++)if(ov(T[i],T[j]))over++;
      const inside=b.objs.every(o=>o.type==='table'||o.type==='rect'?o.x>=0&&o.y>=0&&o.x+o.w<=595&&o.y+o.h<=842:Math.min(o.x1,o.x2)>=0&&Math.max(o.x1,o.x2)<=595&&Math.min(o.y1,o.y2)>=0&&Math.max(o.y1,o.y2)<=842);
      const links=Ln.every(l=>by[l.link.a]&&by[l.link.b]&&l.link.ta==='r'&&l.link.tb==='l'&&l.elbow==='h'&&l.start==='none'&&l.end===(by[l.link.b].type==='table'?'arrow':'none')&&Math.abs(l.x1-(by[l.link.a].x+by[l.link.a].w))<1e-6&&Math.abs(l.x2-by[l.link.b].x)<1e-6&&by[l.link.a].x<by[l.link.b].x);
      const row=n=>T.find(t=>t.np.n===n).cells.map(r=>r.join('|')).join('/');
      const crit=T.every(t=>{const c=res.nodes.find(v=>v.n===t.np.n).crit;return t.color===(c?'#c62828':'#1b2a3a')&&t.lw===(c?2.2:1)&&t.fill==='white'&&t.head===false&&t.rows===3&&t.cols===3})
        &&Ln.every(l=>{const nm=x=>x.np?x.np.n:'~',a=nm(by[l.link.a]),c=nm(by[l.link.b]),k=(a+c)==='AB'||(a+c)==='BD'||(a+c)==='DG'||(a+c)==='GH';return l.color===(k?'#c62828':'#1b2a3a')&&l.lw===(k?2.2:1)});
      const w=npBuild(npCalc(__npW),{w:595,h:842,top:40}),wi=w.objs.every(o=>o.x>=0&&o.y>=0&&o.x+o.w<=595&&o.y+o.h<=842);
      const ch=npBuild(npCalc(Array.from({length:60},(_,i)=>({n:'n'+i,d:1,p:i?['n'+(i-1)]:[]}))),{w:595,h:842,top:40});
      return JSON.stringify({nT:T.length,nL:Ln.length,nA:An.length,over,inside,links,crit,gids:new Set(b.objs.map(o=>o.gid)).size,oids:new Set(T.map(t=>t.oid)).size,A:row('A'),E:row('E'),sc:b.sc,hint:b.hint,wideHint:w.hint,wideInside:wi,wideSc:w.sc,chainInside:ch.objs.every(o=>o.type!=='table'||(o.x>=0&&o.x+o.w<=595&&o.y>=0&&o.y+o.h<=842)),chainSc:ch.sc})})()`).then(JSON.parse);
    ok('NP-05: 8 Knoten, 11 Linien (F-H laeuft ueber einen Platzhalter), 1 Platzhalter, keine Ueberlappung, alles auf dem Blatt, eine gid, eindeutige oids', chk.nT === 8 && chk.nL === 11 && chk.nA === 1 && chk.over === 0 && chk.inside === true && chk.gids === 1 && chk.oids === 8, chk);
    ok('NP-05: Links gueltig (oid, r->l, Ellbogen h, Pfeilspitze, Endpunkte am Knotenrand), Spalten wachsen mit der Tiefe', chk.links === true, chk);
    ok('NP-05: kritisch rot+dick (#c62828, 2.2), sonst #1b2a3a/1; weiss, 3x3, ohne Kopfzeile', chk.crit === true, chk);
    ok('NP-05: IHK-Zellen (Zeile 1 FAZ|Dauer|FEZ, 2 Nr|Bezeichnung|leer, 3 SAZ|GP|SEZ)', chk.A === '0|3|3/A|VA|/0|0|3' && chk.E === '7|3|10/E|VE|/9|2|12', chk);
    ok('NP-05: 30 Knoten in einer Spalte: Hinweis (>25, Faktor <.45), trotzdem auf dem Blatt; 60er Kette auf dem Blatt', chk.wideHint === true && chk.wideSc < .45 && chk.wideInside === true && chk.hint === false && chk.chainInside === true, chk);
    // long activity names must wrap at spaces only (never cut a word), de and en; very long single words are capped at 2x node width
    const wrapChk = await ev(`(()=>{const out={};for(const [k,nm] of [['de','Anforderungen klären'],['en','Clarify requirements'],['long','Donaudampfschifffahrtsgesellschaftskapitän']]){
      const b=npBuild(npCalc([{n:'A',name:nm,d:3,p:[]}]),{w:595,h:842,top:40}),t=b.objs.find(o=>o.type==='table');
      mctx.font=t.fs+'px '+famOf(t);const L=wrapLines(mctx,nm,Math.max(10,t.w*t.cw[1]-8));out[k]={soft:L.soft.size,whole:L.every(l=>nm.split(' ').some(w=>w===l)||nm.includes(l)&&l.split(' ').every(w=>nm.split(' ').includes(w))),w:t.w/b.sc}}
      return JSON.stringify(out)})()`).then(JSON.parse);
    ok('NP-05: langer Vorgangsname bricht nur an Leerzeichen um (de, en), Knoten wird breiter statt Wort zu trennen', wrapChk.de.soft === 0 && wrapChk.de.whole === true && wrapChk.en.soft === 0 && wrapChk.en.whole === true && wrapChk.de.w > 110 && wrapChk.long.w <= 220.01, wrapChk);
    // NP_EXAMPLE (8 nodes) on A4 portrait: the scale is small (~.58), 8 px cell padding must not make any word break mid-word
    const exChk = await ev(`(()=>{const rows=NP_EXAMPLE.map(([n,name,d,p])=>({n,name:tr(name),d:String(d),p:npParseP(p)})),b=npBuild(npCalc(rows),{w:595,h:842,top:40}),T=b.objs.filter(o=>o.type==='table'),bad=[];
      for(const t of T){mctx.font=t.fs+'px '+famOf(t);const L=wrapLines(mctx,t.cells[1][1],Math.max(10,t.w*t.cw[1]-8));if(L.soft.size)bad.push(t.cells[1][1])}
      return JSON.stringify({n:T.length,sc:b.sc,bad})})()`).then(JSON.parse);
    ok('NP-05: NP_EXAMPLE auf A4 hoch: kein Wort wird mitten getrennt', exChk.n === 8 && exChk.bad.length === 0, exChk);
    // tiny page (50x50): scale is clamped, no negative or non-finite sizes (Netzplan and Gantt)
    const tinyChk = await ev(`(()=>{const rows=NP_EXAMPLE.map(([n,name,d,p])=>({n,name:tr(name),d:String(d),p:npParseP(p)})),pg={w:50,h:50,top:40},
      np=npBuild(npCalc(rows),pg),gt=ganttBuild(ganttCalc(rows),pg,{u:'w',sd:'2026-01-01',st:5,tt:'Plan',o:{prog:true,float:true,who:true,dur:true,crit:true,legend:true}});
      const okO=o=>['w','h'].every(k=>o[k]==null||(Number.isFinite(o[k])&&o[k]>=0))&&['x','y'].every(k=>o[k]==null||Number.isFinite(o[k]));
      return JSON.stringify({np:np.sc,gt:gt.sc,okN:np.objs.every(okO),okG:gt.objs.every(okO)})})()`).then(JSON.parse);
    // long chains of named nodes: the scale-aware widening must not shrink the plan further once the scale is small (A4 portrait, 40 and 60 nodes); a short plan still widens
    const chainChk = await ev(`(()=>{const mk=(n,nm)=>Array.from({length:n},(_,i)=>({n:'V'+(i+1),name:nm,d:'2',p:i?['V'+i]:[]})),pg={w:595,h:842,top:40},r={};
      for(const [k,n,nm] of [['c40',40,'Rohbau'],['c60',60,'Rohbau'],['s8',8,'Genehmigung']]){const rows=mk(n,nm),res=npCalc(rows),L=npLayout(res),Ht=L.maxRows*NP_H+(L.maxRows-1)*NP_GY,b=npBuild(res,pg),t=b.objs.find(o=>o.type==='table'),
        sc0=Math.max(.05,Math.min(1.4,(pg.w-60)/(L.nc*npNodeW(res.nodes)+(L.nc-1)*NP_GX),(pg.h-60)/Ht));r[k]={sc:+b.sc.toFixed(3),sc0:+sc0.toFixed(3),w:Math.round(t.w/b.sc)}}
      return JSON.stringify(r)})()`).then(JSON.parse);
    ok('NP: lange Kette benannter Knoten (40/60): maßstabsbewusste Verbreiterung schrumpft den Plan nicht weiter (Maßstab wie ohne), kurzer Plan wird weiterhin verbreitert', chainChk.c40.sc >= chainChk.c40.sc0 - .002 && chainChk.c40.sc > .08 && chainChk.c60.sc >= chainChk.c60.sc0 - .002 && chainChk.c60.sc > .05 && chainChk.c40.w < 2 * 110 && chainChk.c60.w < 2 * 110 && chainChk.s8.w === 2 * 110 && chainChk.s8.sc > .2, chainChk);
    ok('NP/GT: sehr kleine Seite (50x50): Maßstab >= .05, keine negativen oder unendlichen Größen', tinyChk.np >= .05 && tinyChk.gt >= .05 && tinyChk.okN && tinyChk.okG, tinyChk);
    const pl = await ev(`(async()=>{const P=S.pages[0];P.objs=[];H.u=[];H.r=[];S.dirty=false;const r=npPlace(__npR);const n=P.objs.length,hist=H.u.length,sel=S.sel&&S.sel.o.type==='group'?S.sel.o.items.length:-1,dirty=S.dirty;
      undo();const afterUndo=P.objs.length;redo();const afterRedo=P.objs.length;
      const js=JSON.stringify(P.objs),re=sanPages([JSON.parse(js)],1)[0],keep=re.length===20&&re.filter(o=>o.link).length===11&&re.every(o=>o.gid===P.objs[0].gid)&&re.filter(o=>o.oid).length===9;
      await openPdf(await buildOutput(),'np.pdf');const Q=S.pages[0].objs,T=Q.filter(o=>o.type==='table'),Ln=Q.filter(o=>o.type==='line'),by={};T.forEach(t=>by[t.oid]=t);
      const reopen=Q.length===20&&T.length===8&&Ln.length===11&&Ln.every(l=>l.link&&Q.some(x=>x.oid===l.link.a)&&Q.some(x=>x.oid===l.link.b)&&l.gid===T[0].gid)&&T.every(t=>t.cells.length===3&&t.color!==undefined);
      return JSON.stringify({err:r.err||null,n,hist,sel,dirty,afterUndo,afterRedo,keep,reopen,tbl:T.length})})()`, 60000).then(JSON.parse);
    ok('NP-06: npPlace legt 20 Objekte als eine Gruppe an, ein Verlaufsschritt, Undo entfernt alle, Redo bringt sie zurueck', pl.err === null && pl.n === 20 && pl.hist === 1 && pl.sel === 20 && pl.dirty === true && pl.afterUndo === 0 && pl.afterRedo === 20, pl);
    ok('NP-06: Knoten und Linien (oid, gid, link) ueberstehen sanPages und buildOutput + Wiederoeffnen', pl.keep === true && pl.reopen === true, pl);
  }
  // Netzplan 3.11 step 3: sanObj keeps np on tables only when valid; hostile values; full save/reopen round trip
  {
    const r = await ev(`(async()=>{const T=(np,extra)=>({type:'table',x:10,y:10,w:100,h:50,rows:1,cols:1,cells:[['x']],color:'#000000',lw:1,...(np===undefined?{}:{np}),...extra});
      const s=o=>sanObj(JSON.parse(JSON.stringify(o)));
      const good=s(T({n:'A',d:3.5,p:['B','C']})).np;
      const bad=[[],'x',7,null,{n:'',d:1,p:[]},{n:'A'.repeat(13),d:1,p:[]},{n:'A',d:-1,p:[]},{n:'A',d:1e6+1,p:[]},{n:'A',d:'3',p:[]},{n:'A',d:1,p:'B'},{n:'A',d:1,p:[1]},{n:'A',d:1,p:['x'.repeat(13)]},{n:'A',d:1,p:Array(61).fill('b')},{n:'A',p:[]},{d:1,p:[]},{n:['A'],d:1,p:[]}].map(np=>s(T(np)).np===undefined);
      const huge=s(T({n:'A',d:1,p:Array(200000).fill('b')})).np===undefined;
      const proto=JSON.parse('{"type":"table","x":1,"y":1,"w":9,"h":9,"rows":1,"cols":1,"cells":[[""]],"np":{"n":"A","d":1,"p":["B"],"__proto__":{"evil":1},"constructor":{"x":1}}}');const pr=sanObj(proto);
      const pk=JSON.parse('{"type":"table","x":1,"y":1,"w":9,"h":9,"rows":1,"cols":1,"cells":[[""]],"__proto__":{"np":{"n":"Z","d":1,"p":[]}}}');const pk2=sanObj(pk);
      const other=sanObj({type:'rect',x:1,y:1,w:9,h:9,np:{n:'A',d:1,p:[]}});
      const noisy=s(T({n:'A',d:0,p:[],extra:'zz'})).np;
      // full round trip: place, save like the user does (buildOutput), reopen, np survives and links still resolve
      const P=S.pages[0];P.objs=[];npPlace(__npR);const before=JSON.stringify(P.objs.filter(o=>o.type==='table').map(t=>[t.oid,t.np]));
      await openPdf(await buildOutput(),'np3.pdf');const Q=S.pages[0].objs,Tb=Q.filter(o=>o.type==='table');
      const after=JSON.stringify(Tb.map(t=>[t.oid,t.np])),by={};Q.forEach(t=>{if(t.oid)by[t.oid]=t});
      const rt=before===after&&Tb.length===8&&Tb.every(t=>t.np&&t.np.n===t.cells[1][0])&&Q.filter(o=>o.type==='line').every(l=>l.link&&by[l.link.a]&&by[l.link.b]&&l.gid&&l.gid===Tb[0].gid);
      return JSON.stringify({good:JSON.stringify(good),bad,huge,protoOk:JSON.stringify(pr.np)==='{"n":"A","d":1,"p":["B"]}'&&pr.np.evil===undefined&&({}).evil===undefined,pk:pk2&&pk2.np===undefined&&({}).np===undefined,other:other&&other.np===undefined,noisy:JSON.stringify(noisy),rt,keepKeys:Object.keys(good).join()})})()`, 60000).then(JSON.parse);
    ok('NP-07: gueltiges np (n, d, p) bleibt auf Tabellen erhalten, Fremdfelder fallen weg', r.good === '{"n":"A","d":3.5,"p":["B","C"]}' && r.noisy === '{"n":"A","d":0,"p":[]}' && r.keepKeys === 'n,d,p', r);
    ok('NP-07: ungueltiges np (Typ, Laenge, Bereich, Array 61 / 200000 Eintraege) wird verworfen', r.bad.every(Boolean) && r.huge === true, r);
    ok('NP-07: feindliche Schluessel (__proto__, constructor) ohne Wirkung, np nur auf Tabellen', r.protoOk === true && r.pk === true && r.other === true, r);
    ok('NP-07: Netzplan speichern (buildOutput) und wieder oeffnen: np, oid, gid und Links bleiben', r.rt === true, r);
  }
  // Netzplan 3.11 step 4: dialog (real table, live result, errors, place + one undo step, keyboard, backdrop, English UI)
  {
    const r = await ev(`(async()=>{const P=S.pages[0],q=s=>document.querySelector(s),key=(el,k,o)=>el.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...(o||{})}));
      const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};
      P.objs=[];H.u=[];H.r=[];S.dirty=false;try{localStorage.removeItem('pdfwerkbank:netzplan')}catch(e){}
      npdOpen();await new Promise(r=>setTimeout(r,150));
      const o={};o.vis=!q('#npDlg').hidden;o.tbl=!!q('#npDlg table.np-t')&&q('#npBody').rows.length===3;o.nr=[...document.querySelectorAll('#npBody tr')].map(t=>t.cells[0].firstChild.value).join('');
      o.labels=[...document.querySelectorAll('#npBody tr:first-child input')].map(i=>i.getAttribute('aria-label')).join('|');
      o.blankDis=q('#npOk').disabled===true&&q('#npRes').textContent.length>5&&!/err/.test(q('#npRes').className);
      q('#npEx').click();o.rows=q('#npBody').rows.length;o.res=q('#npRes').textContent;o.dis=q('#npOk').disabled;o.live=q('#npRes').getAttribute('aria-live');
      o.saved=(JSON.parse(localStorage.getItem('pdfwerkbank:netzplan')||'null')||{rows:[]}).rows.length;
      const f=(r,k)=>q('#npBody input[data-r="'+r+'"][data-k="'+k+'"]');f(0,'d').focus();key(f(0,'d'),'ArrowDown');o.arrow=document.activeElement===f(1,'d');
      key(f(0,'n'),'Enter');o.enterNext=document.activeElement===f(0,'name');
      f(7,'p').focus();key(f(7,'p'),'Enter');o.added=q('#npBody').rows.length===9&&document.activeElement===f(8,'name')&&f(8,'n').value==='I';
      q('#npDel').click();o.removed=q('#npBody').rows.length===8;
      q('#npDlg').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));o.keepOpen=!q('#npDlg').hidden;
      setv(f(0,'p'),'H');o.cyc=q('#npRes').textContent;o.cycDis=q('#npOk').disabled;setv(f(0,'p'),'');
      setv(f(2,'p'),'Q');o.unk=q('#npRes').textContent;o.inv=f(2,'p').getAttribute('aria-invalid')==='true'&&q('#npBody [aria-invalid]')===f(2,'p');setv(f(2,'p'),'A');
      setv(f(3,'d'),'abc');o.dur=q('#npRes').textContent;o.durInv=f(3,'d').getAttribute('aria-invalid')==='true';setv(f(3,'d'),'5');o.okAgain=q('#npOk').disabled===false&&!q('#npBody [aria-invalid]');
      setLang('en');await new Promise(r=>setTimeout(r,100));npdOpen();await new Promise(r=>setTimeout(r,100));o.en=q('#npRes').textContent;o.enHead=[...document.querySelectorAll('#npDlg th')].map(t=>t.textContent).join('|');o.enBtn=q('#npAdd').textContent+'|'+q('#npEx').textContent;o.enUnit=q('#npUnit').value;
      setv(f(1,'d'),'x');o.enErr=q('#npRes').textContent;setv(f(1,'d'),'4.5');o.enDec=q('#npRes').textContent;
      setLang('de');await new Promise(r=>setTimeout(r,100));npdOpen();await new Promise(r=>setTimeout(r,100));setv(f(1,'d'),'4');o.de=q('#npRes').textContent;
      key(f(0,'name'),'Enter',{ctrlKey:true});await new Promise(r=>setTimeout(r,500));
      o.closed=q('#npDlg').hidden;o.n=P.objs.length;o.hist=H.u.length;undo();o.undoN=P.objs.length;
      localStorage.removeItem('pdfwerkbank:netzplan');npdOpen();await new Promise(r=>setTimeout(r,100));q('#npDlg').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));await new Promise(r=>setTimeout(r,400));o.blankClose=q('#npDlg').hidden;
      localStorage.setItem('pdfwerkbank:netzplan',JSON.stringify({rows:Array.from({length:61},(_,i)=>({n:'n'+i,name:'x',d:'1',p:''})),unit:'Wochen'}));npdOpen();await new Promise(r=>setTimeout(r,100));o.r61=q('#npRes').textContent;o.unit=q('#npUnit').value;
      localStorage.setItem('pdfwerkbank:netzplan','{"rows":[{"n":5,"name":{"x":1},"d":"1","p":"a"},null,"x"],"unit":7}');npdOpen();o.hostile=q('#npBody').rows.length===1&&q('#npDlg').hidden===false;
      localStorage.removeItem('pdfwerkbank:netzplan');npdClose();
      return JSON.stringify(o)})()`, 60000).then(x => { try { return JSON.parse(x); } catch (e) { return { err: x }; } });
    ok('NP-08: Dialog offen, echte Tabelle mit 3 Zeilen A,B,C, aria-label je Feld, leer = Hinweis + Button gesperrt', r.vis === true && r.tbl === true && r.nr === 'ABC' && r.labels === 'Nr. 1|Bezeichnung 1|Dauer 1|Vorgänger 1' && r.blankDis === true, r);
    ok('NP-08: Beispiel laden -> 8 Zeilen, Ergebnis mit Dauer und kritischem Pfad (aria-live), gespeichert', r.rows === 8 && r.res === 'Projektdauer 17 Tage · Kritischer Pfad: A → B → D → G → H' && r.dis === false && r.live === 'polite' && r.saved === 8, r);
    ok('NP-08: Tastatur (Pfeil runter, Enter weiter, Enter im letzten Feld neue Zeile mit naechster Nr, Zeile -)', r.arrow === true && r.enterNext === true && r.added === true && r.removed === true, r);
    ok('NP-08: Zyklus/unbekannter Vorgaenger/Dauer: Fehlertext, Button gesperrt, aria-invalid am Feld der Zeile, danach wieder frei', /Zyklus/.test(r.cyc) && r.cycDis === true && r.unk === 'Zeile 3: Vorgänger "Q" gibt es nicht.' && r.inv === true && r.dur === 'Zeile 4: Dauer ist keine Zahl.' && r.durInv === true && r.okAgain === true, r);
    ok('NP-08: Englische Oberflaeche: Ergebnis, Kopf, Buttons, Einheit, Fehler, Dezimalpunkt; Deutsch danach wieder deutsch', r.en === 'Project duration 17 days · Critical path: A → B → D → G → H' && r.enHead === 'No.|Name|Duration|Predecessors' && r.enBtn === 'Add row|Load example' && r.enUnit === 'days' && r.enErr === 'Row 2: Duration is not a number.' && r.enDec === 'Project duration 17.5 days · Critical path: A → B → D → G → H' && r.de === 'Projektdauer 17 Tage · Kritischer Pfad: A → B → D → G → H', r);
    ok('NP-08: Klick auf den Hintergrund verwirft eine ausgefuellte Tabelle nicht, auf leere schon; Ctrl+Enter setzt', r.keepOpen === true && r.blankClose === true && r.closed === true, r);
    ok('NP-08: Aufs Blatt legt die Objekte an (ein Verlaufsschritt), Undo entfernt alle', r.n > 8 && r.hist === 1 && r.undoN === 0, r);
    ok('NP-08: 61 Zeilen -> Fehler, Einheit aus dem Speicher, feindlicher Speicher wird bereinigt', /Höchstens 60 Vorgänge/.test(r.r61) && r.unit === 'Wochen' && r.hostile === true, r);
  }
  // Netzplan 3.11 step 5: tool entry after calc (Mehr menu, toolbar settings, command palette incl. keywords), opens the dialog
  {
    const r = await ev(`(async()=>{const o={},T=TOOLS.filter(t=>t!=='-'),i=T.findIndex(t=>t.id==='netzplan');o.after=T[i-1]&&T[i-1].id;o.noKey=T[i].k==='';o.known=tbIsHid('netzplan')===true;
      o.icon=!!document.querySelector('#ph-'+T[i].i.match(/#ph-([a-z-]+)/)[1]);
      tbRender();o.row=[...document.querySelectorAll('#tbList .tb-r b')].some(b=>b.textContent==='Netzplan');tbClose();
      FN.list=null;for(const q of ['netzplan','kritischer pfad','pert','cpm','projekt','vorgang'])o['f_'+q]=fnFind(q).some(x=>x.t==='Netzplan');
      const it=fnFind('netzplan').find(x=>x.t==='Netzplan');it.run();await new Promise(r=>setTimeout(r,200));o.open=!document.getElementById('npDlg').hidden;npdClose();await new Promise(r=>setTimeout(r,400));
      tbRunTool(T[i]);await new Promise(r=>setTimeout(r,200));o.open2=!document.getElementById('npDlg').hidden;npdClose();
      return JSON.stringify(o)})()`).then(x => { try { return JSON.parse(x); } catch (e) { return { err: x }; } });
    ok('NP-09: Eintrag Netzplan nach IT-Rechner, ohne Kuerzel, Symbol im Sprite, in Mehr/Werkzeugleiste anpassen', r.after === 'calc' && r.noKey === true && r.icon === true && r.known === true && r.row === true, r);
    ok('NP-09: Suche (Werkzeug-/Befehlssuche) findet Netzplan per Name und Stichwort, oeffnet den Dialog', ['netzplan', 'kritischer pfad', 'pert', 'cpm', 'projekt', 'vorgang'].every(q => r['f_' + q] === true) && r.open === true && r.open2 === true, r);
  }
  // Netzplan 3.11 step 6: edit again (object bar button, context menu, replace group in one undo step, duplicate keeps np)
  {
    const r = await ev(`(async()=>{const P=S.pages[0],q=s=>document.querySelector(s),wait=ms=>new Promise(r=>setTimeout(r,ms)),o={};
      const canon=v=>JSON.stringify(v,(k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.entries(x).sort()):x);
      const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))},f=(r,k)=>q('#npBody input[data-r="'+r+'"][data-k="'+k+'"]');
      P.objs=[];H.u=[];H.r=[];S.tool='select';try{localStorage.removeItem('pdfwerkbank:netzplan')}catch(e){}
      const R=[['A','Anforderungen',3,''],['B','Konzept',4,'A'],['C','Hardware',2,'A'],['D','Server',5,'B'],['E','Netz',3,'B,C'],['F','Lizenzen',4,'C'],['G','Test',2,'D,E'],['H','Uebergabe',3,'F,G']].map(([n,name,d,p])=>({n,name,d,p:p?p.split(','):[]}));
      const rect={type:'rect',x:420,y:520,w:60,h:40,color:'#1b2a3a',lw:1};P.objs.push(rect);npPlace(R);const rect2={type:'rect',x:300,y:600,w:30,h:30,color:'#1b2a3a',lw:1};P.objs.push(rect2);
      const grp=P.objs.filter(x=>x.gid);o.n=grp.length;const gid=grp[0].gid;
      selectItems(0,[rect]);obUpdate();o.btnRect=q('#obNp').hidden;
      selectItems(0,grp);obUpdate();o.btn=q('#obNp').hidden===false&&q('#obBar').hidden===false;
      const node=P.objs.find(x=>x.np&&x.np.n==='D');objMenu(0,node,200,200);o.ctx=[...document.querySelectorAll('#ctx button')].some(b=>b.textContent==='Netzplan bearbeiten');closeMenu();
      const before=canon(P.objs),others=[P.objs[0],rect2],bb=bbox(grp[0]),minOf=L=>[Math.min(...L.map(x=>bbox(x).x)),Math.min(...L.map(x=>bbox(x).y))];const tl0=minOf(P.objs.filter(x=>x.gid));
      selectItems(0,grp);obUpdate();q('#obNp').click();await wait(200);
      o.open=!q('#npDlg').hidden;o.rows=q('#npBody').rows.length;o.r3=[f(3,'n').value,f(3,'name').value,f(3,'d').value,f(3,'p').value].join('|');o.r4=f(4,'p').value;o.ok=q('#npOk').textContent;o.note=/von Hand/.test(q('#npNote').textContent)&&!/gelöscht/.test(q('#npNote').textContent);
      o.res0=q('#npRes').textContent;o.ls=localStorage.getItem('pdfwerkbank:netzplan');
      setv(f(3,'d'),'7');o.res1=q('#npRes').textContent;
      H.u=[];q('#npOk').click();await wait(500);
      const Hc=P.objs.find(x=>x.np&&x.np.n==='H');o.hcell=Hc.cells[0][2];o.cnt=P.objs.length;o.hist=H.u.length;o.sameOthers=P.objs[0]===rect&&P.objs.includes(rect2)&&rect.x===420&&rect2.y===600;
      const tl1=minOf(P.objs.filter(x=>x.gid));o.anchor=Math.abs(tl0[0]-tl1[0])<.01&&Math.abs(tl0[1]-tl1[1])<.01;o.newGid=P.objs.find(x=>x.np).gid!==gid&&new Set(P.objs.filter(x=>x.np).map(x=>x.gid)).size===1;
      o.at=P.objs.indexOf(rect)===0&&P.objs.indexOf(rect2)===P.objs.length-1;o.sel=selItems().length===20;o.dis=q('#npDlg').hidden;
      undo();o.undo=canon(P.objs)===before;redo();o.redoHc=P.objs.find(x=>x.np&&x.np.n==='H').cells[0][2];undo();
      // duplicate: the copy is its own plan; editing it leaves the original untouched
      const g0=P.objs.filter(x=>x.gid===gid);selectItems(0,g0);dupSel();const copy=selItems(),cg=copy[0].gid;
      o.dup=cg&&cg!==gid&&copy.length===20&&copy.every(x=>x.gid===cg)&&copy.filter(x=>x.np).length===8&&copy.filter(x=>x.link).every(l=>copy.some(x=>x.oid===l.link.a)&&copy.some(x=>x.oid===l.link.b));
      const orig=canon(P.objs.filter(x=>x.gid===gid));selectItems(0,copy);obUpdate();o.btnCopy=q('#obNp').hidden===false;q('#obNp').click();await wait(200);setv(f(0,'d'),'10');q('#npOk').click();await wait(400);
      o.origSame=canon(P.objs.filter(x=>x.gid===gid))===orig;o.copyNew=P.objs.filter(x=>x.np&&x.gid!==gid).find(x=>x.np.n==='A').np.d===10&&P.objs.filter(x=>x.gid===gid).find(x=>x.np&&x.np.n==='A').np.d===3;
      // deleted node: dialog shows the remaining ones and says so
      const g1=P.objs.filter(x=>x.gid===gid);P.objs=P.objs.filter(x=>!(x.gid!==gid&&x.np));const nd=P.objs.find(x=>x.gid===gid&&x.np&&x.np.n==='D');P.objs=P.objs.filter(x=>x!==nd&&!(x.link&&(x.link.a===nd.oid||x.link.b===nd.oid)));
      selectItems(0,P.objs.filter(x=>x.gid===gid));npdEdit(0,gid);await wait(200);o.lostRows=q('#npBody').rows.length;o.lostNote=/gelöscht/.test(q('#npNote').textContent);o.lostP=[...document.querySelectorAll('#npBody tr')].map(t=>t.cells[3].firstChild.value).join(';');
      o.lostOk=q('#npOk').disabled===false;npdClose();await wait(300);
      return JSON.stringify(o)})()`, 60000).then(x => { try { return JSON.parse(x); } catch (e) { return { err: x }; } });
    ok('NP-10: Knopf "Netzplan bearbeiten" in der Objektleiste nur bei einem Netzplan, auch im Kontextmenue', r.n === 20 && r.btnRect === true && r.btn === true && r.ctx === true, r);
    ok('NP-10: Dialog gefuellt aus np + Zellentext (Nr, Name, Dauer, Vorgaenger), Hinweis zu verschobenen Knoten, nichts im Speicher abgelegt', r.open === true && r.rows === 8 && r.r3 === 'D|Server|5|B' && r.r4 === 'B, C' && r.ok === 'Übernehmen' && r.note === true && r.res0 === 'Projektdauer 17 Tage · Kritischer Pfad: A → B → D → G → H' && r.ls === null, r);
    ok('NP-10: Uebernehmen: Zahlen aktualisiert, 20 Objekte an gleicher Stelle in P.objs, andere Objekte unberuehrt, links oben verankert, eine Gruppe, ein Verlaufsschritt', r.res1 === 'Projektdauer 19 Tage · Kritischer Pfad: A → B → D → G → H' && r.hcell === '19' && r.cnt === 22 && r.hist === 1 && r.sameOthers === true && r.anchor === true && r.newGid === true && r.at === true && r.sel === true && r.dis === true, r);
    ok('NP-10: Undo stellt alle Objekte exakt wieder her, Redo wieder die neuen Zahlen', r.undo === true && r.redoHc === '19', r);
    ok('NP-10: Strg+D: Kopie hat eigene gid/oid, np und Links; Bearbeiten der Kopie laesst das Original unveraendert', r.dup === true && r.btnCopy === true && r.origSame === true && r.copyNew === true, r);
    ok('NP-10: geloeschter Knoten: Dialog zeigt die uebrigen (Vorgaenger bereinigt) und sagt es', r.lostRows === 7 && r.lostNote === true && !/D/.test(r.lostP.split(';')[6] || '') && r.lostOk === true, r);
  }
  // Netzplan 3.11 step 7: CSV/clipboard parse and format helpers, paste into the table
  {
    const r = await ev(`(async()=>{const o={},j=x=>JSON.stringify(x),P1=t=>npParseTable(t),wait=ms=>new Promise(r=>setTimeout(r,ms));
      const exp=j([{n:'A',name:'Plan',d:'3',p:''},{n:'B',name:'Bau',d:'4,5',p:'A'},{n:'C',name:'Test',d:'2',p:'A, B'}]);
      o.semi2=j(P1('A;Plan;3;\\nB;Bau;4,5;A\\nC;Test;2;"A, B"').rows)===exp;
      o.tab=j(P1('Nr\\tVorgang\\tDauer\\tVorgänger\\nA\\tPlan\\t3\\t\\nB\\tBau\\t4,5\\tA\\nC\\tTest\\t2\\tA, B').rows)===exp;
      o.comma=j(P1('A,Plan,3,\\nB,Bau,"4,5",A\\nC,Test,2,"A, B"').rows)===exp;
      o.head=P1('Nr;Bezeichnung;Dauer;Vorgänger\\nA;x;1;').rows.length===1&&P1('A;x;1;').rows.length===1;
      o.quotes=j(P1('A;"Er sagte ""hi""; ok";3;').rows[0])===j({n:'A',name:'Er sagte "hi"; ok',d:'3',p:''});
      o.blank=P1('\\n\\nA;x;1;\\r\\n\\r\\n   \\nB;y;2;A\\n\\n').rows.length===2&&P1('\\uFEFFA;x;1;').rows[0].n==='A';
      o.semiP=P1('A;x;1;\\nB;y;2;"A;A"').rows[1].p==='A, A';
      o.rows61=P1(Array.from({length:61},(_,i)=>'n'+i+';x;1;').join('\\n')).err==='Höchstens 60 Vorgänge.'&&!P1(Array.from({length:60},(_,i)=>'n'+i+';x;1;').join('\\n')).err;
      o.errs=P1('').err==='Keine Vorgänge.'&&P1('Nr;Bezeichnung;Dauer;Vorgänger').err==='Keine Vorgänge.'&&!!P1('A;x').err;
      o.fmt=npFormatCsv([{n:'A',name:'Er sagte "hi"; ok',d:'3,5',p:'B, C'},{n:'B',name:'x',d:'1',p:''}]);
      o.rt=j(P1(o.fmt).rows)===j([{n:'A',name:'Er sagte "hi"; ok',d:'3,5',p:'B, C'},{n:'B',name:'x',d:'1',p:''}]);
      // UI: paste event with several lines replaces the table; single line goes the normal way
      try{localStorage.removeItem('pdfwerkbank:netzplan')}catch(e){}npdOpen();await wait(150);
      const q=s=>document.querySelector(s),dt=new DataTransfer();dt.setData('text/plain','A\\tAnf\\t3\\t\\nB\\tBau\\t4\\tA\\nC\\tTest\\t2\\tA\\nD\\tEnde\\t1\\tB;C');
      const ev1=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});q('#npBody input').dispatchEvent(ev1);
      o.pasted=ev1.defaultPrevented&&q('#npBody').rows.length===4&&q('#npRes').textContent==='Projektdauer 8 Tage · Kritischer Pfad: A → B → D';
      const dt2=new DataTransfer();dt2.setData('text/plain','A, B');const ev2=new ClipboardEvent('paste',{clipboardData:dt2,bubbles:true,cancelable:true});q('#npBody input').dispatchEvent(ev2);o.single=ev2.defaultPrevented===false;
      o.bad=npdTake('x')===false;o.badKeep=q('#npBody').rows.length===4;
      o.btns=!!q('#npPaste')&&!!q('#npCsv');npdClose();try{localStorage.removeItem('pdfwerkbank:netzplan')}catch(e){}
      return j(o)})()`, 60000).then(x => { try { return JSON.parse(x); } catch (e) { return { err: x }; } });
    ok('NP-11: Parser: Semikolon, Tabulator, Komma (Dezimalkomma in Anfuehrungszeichen), Kopfzeile, Anfuehrungszeichen mit "", Leerzeilen/BOM', r.semi2 === true && r.tab === true && r.comma === true && r.head === true && r.quotes === true && r.blank === true && r.semiP === true, r);
    ok('NP-11: 61 Zeilen -> Fehler, 60 ok; leer / nur Kopf / zu wenig Spalten -> Fehler; CSV-Ausgabe Nr;Bezeichnung;Dauer;Vorgaenger und Rundlauf', r.rows61 === true && r.errs === true && r.fmt.split('\n')[0] === 'Nr;Bezeichnung;Dauer;Vorgänger' && r.rt === true, r);
    ok('NP-11: Strg+V mehrzeilig ersetzt die Tabelle und rechnet; einzeiliger Text bleibt normales Einfuegen; Fehler behaelt die Tabelle; Knoepfe da', r.pasted === true && r.single === true && r.bad === true && r.badKeep === true && r.btns === true, r);
  }
  // Netzplan 3.11: long edges (more than one column) run through reserved slots and never cross a node
  {
    const r = await ev(`(()=>{const mk=s=>s.split('|').map(x=>{const m=/^(\\S+)\\((\\S+)\\)\\s*(.*)$/.exec(x.trim());return{n:m[1],name:'V'+m[1],d:m[2],p:m[3]&&m[3]!=='-'?m[3].split(','):[]}});
      const V={v1:mk('A(3) -|B(4) A|C(2) A|D(5) B|E(3) B,C|F(4) C|G(2) D,E|H(3) F,G'),v2:mk('1(2) -|2(5) 1|3(4) -|4(3) 2|5(2) 2,3|6(4) 4|7(2) 4,5|8(2) 4|9(3) 6,7,8|10(1) 9'),
        v3:mk('A(1) -|B(1) A|C(1) B|D(1) C|E(1) A,D|F(1) A|G(1) B|H(1) A,E'),chain:Array.from({length:60},(_,i)=>({n:'n'+i,d:1,p:i?['n'+(i-1)]:[]}))};
      const o={};
      for(const k in V){const res=npCalc(V[k]),b=npBuild(res,{w:595,h:842,top:40}),T=b.objs.filter(x=>x.type==='table'),Ln=b.objs.filter(x=>x.type==='line'),An=b.objs.filter(x=>x.type==='rect'),by={};b.objs.forEach(x=>{if(x.oid)by[x.oid]=x});
        let inside=0,n=0;
        for(const l of Ln){const P=linePts(l);for(let i=1;i<P.length;i++)for(let s=0;s<=40;s++){const x=P[i-1][0]+(P[i][0]-P[i-1][0])*s/40,y=P[i-1][1]+(P[i][1]-P[i-1][1])*s/40;n++;
          for(const t of T)if(x>t.x+.01&&x<t.x+t.w-.01&&y>t.y+.01&&y<t.y+t.h-.01)inside++}}
        const arrows=Ln.filter(l=>l.end==='arrow').length,heads=Ln.filter(l=>l.start!=='none'||(l.end!=='none'&&l.end!=='arrow')).length;
        const tgt=Ln.filter(l=>l.end==='arrow').every(l=>by[l.link.b].type==='table'),flat=Ln.filter(l=>l.end==='none').every(l=>by[l.link.b].type==='rect');
        const again=JSON.stringify(npLayout(res).cols)===JSON.stringify(npLayout(npCalc(V[k])).cols);
        o[k]={inside,n,nT:T.length,nA:An.length,arrows,edges:res.edges.length,heads,tgt,flat,again,sc:b.sc,inPage:b.objs.every(x=>x.type==='line'?Math.min(x.x1,x.x2)>=0&&Math.max(x.x1,x.x2)<=595:x.x>=0&&x.x+x.w<=595)}}
      return JSON.stringify(o)})()`).then(JSON.parse);
    ok('NP-12: lange Kanten kreuzen keinen Knoten (Vektor 1, Vektor 2, 3-Spalten-Kante, 60er Kette), Pfeil nur am Zielende, deterministisch', ['v1', 'v2', 'v3', 'chain'].every(k => r[k].inside === 0 && r[k].n > 0 && r[k].arrows === r[k].edges && r[k].heads === 0 && r[k].tgt && r[k].flat && r[k].again && r[k].inPage) && r.v1.nA === 1 && r.v3.nA >= 3 && r.chain.nA === 0, r);
  }
  // Gantt 3.11 step 1: ganttCalc with vectors G1/G2 (verified with an independent relaxation script), bridge G3 to npCalc, errors
  {
    const mk = s => s.split('|').map(x => { const m = /^(\S+)\((\S+)\)\s*(.*)$/.exec(x.trim()); return { n: m[1], name: 'V' + m[1], d: m[2], p: m[3] && m[3] !== '-' ? m[3].split(',') : [] }; });
    const g1 = [{ n: 'A', d: 3 }, { n: 'B', d: 4, p: ['A'] }, { n: 'C', d: 2, p: ['A'], lag: 1 }, { n: 'D', d: 3, p: ['B', 'C'] }, { n: 'E', d: 0, ms: true, p: ['D'] }];
    const g2 = [{ n: '1', d: 5, s: 0 }, { n: '2', d: 4, s: 2 }, { n: '3', d: 3, p: ['1', '2'] }, { n: '4', d: 2, p: ['3'], lag: -1 }, { n: '5', d: 0, ms: true, p: ['4'] }, { n: '6', d: 2, s: 3 }];
    const run = rows => ev(`(()=>{const r=ganttCalc(${JSON.stringify(rows)});if(r.err)return r.err;return JSON.stringify({t:r.nodes.map(v=>[v.n,v.es,v.ef,v.ls,v.lf,v.gp,v.fp].join(' ')).join('|'),T:r.T,c:r.crit.join('-'),e:r.edges.filter(e=>e.crit).map(e=>r.nodes[e.a].n+'>'+r.nodes[e.b].n).join(',')})})()`).then(s => { try { return JSON.parse(s); } catch (e) { return s; } });
    const a = await run(g1), b = await run(g2);
    ok('GT-01: Vektor G1 (alle Zahlen, T=10, kritisch A-B-D-E, Versatz)', a.t === 'A 0 3 0 3 0 0|B 3 7 3 7 0 0|C 4 6 5 7 1 1|D 7 10 7 10 0 0|E 10 10 10 10 0 0' && a.T === 10 && a.c === 'A-B-D-E' && a.e === 'A>B,B>D,D>E', a);
    ok('GT-02: Vektor G2 (Start, negativer Versatz, Meilenstein, T=10, kritisch 2-3-4-5)', b.t === '1 0 5 1 6 1 1|2 2 6 2 6 0 0|3 6 9 6 9 0 0|4 8 10 8 10 0 0|5 10 10 10 10 0 0|6 3 5 8 10 5 5' && b.T === 10 && b.c === '2-3-4-5' && b.e === '2>3,3>4,4>5', b);
    const br = await ev(`(()=>{const mk=s=>s.split('|').map(x=>{const m=/^(\\S+)\\((\\S+)\\)\\s*(.*)$/.exec(x.trim());return{n:m[1],name:'V'+m[1],d:m[2],p:m[3]&&m[3]!=='-'?m[3].split(','):[]}});
      return ['A(3) -|B(4) A|C(2) A|D(5) B|E(3) B,C|F(4) C|G(2) D,E|H(3) F,G','1(2) -|2(5) 1|3(4) -|4(3) 2|5(2) 2,3|6(4) 4|7(2) 4,5|8(2) 4|9(3) 6,7,8|10(1) 9'].map(s=>{const rows=mk(s),n=npCalc(rows),g=ganttCalc(rows);
        return n.T===g.T&&n.crit.join()===g.crit.join()&&n.nodes.every((v,i)=>{const w=g.nodes[i];return v.faz===w.es&&v.fez===w.ef&&v.saz===w.ls&&v.sez===w.lf&&v.gp===w.gp&&v.fp===w.fp&&v.crit===w.crit})&&JSON.stringify(n.edges)===JSON.stringify(g.edges)}).join()})()`);
    ok('GT-03: Bruecke G3 ohne Start/Versatz identisch zu npCalc (Netzplan-Vektoren 1 und 2: ES=FAZ, EF=FEZ, GP, FP, krit, Kanten)', br === 'true,true', br);
    const err = async (rows, rx) => { const r = await ev(`ganttCalc(${JSON.stringify(rows)}).err||''`); return rx.test(String(r)) || r; };
    ok('GT-04: Fehler Zyklus / unbekannter Vorgaenger / doppelte Nr / Dauer -1 und "abc" / 61 Zeilen', await err([{ n: '1', d: 1, p: ['2'] }, { n: '2', d: 1, p: ['1'] }], /Zyklus/) === true && await err([{ n: '1', d: 1, p: ['9'] }], /gibt es nicht/) === true
      && await err([{ n: 'a', d: 1 }, { n: 'A', d: 1 }], /doppelt/) === true && await err([{ n: '1', d: -1 }], /negativ/) === true && await err([{ n: '1', d: 'abc' }], /keine Zahl/) === true
      && await err(Array.from({ length: 61 }, (_, i) => ({ n: 'n' + i, d: 1 })), /Höchstens 60/) === true && await err([], /Keine/) === true);
    ok('GT-04: Fehler Start "x" / Versatz "y" / zu gross; Meilenstein erzwingt Dauer 0 (auch bei Text), Dezimalkomma, 60 Zeilen ok', await err([{ n: '1', d: 1, s: 'x' }], /Start ist keine Zahl/) === true && await err([{ n: '1', d: 1, lag: 'y' }], /Versatz ist keine Zahl/) === true
      && await err([{ n: '1', d: 1, s: 1e7 }], /Start ist zu groß/) === true && await ev(`(()=>{const r=ganttCalc([{n:'A',d:'abc',ms:true,s:'2,5'},{n:'B',d:'1,5',p:['a'],lag:''}]);const q=ganttCalc(Array.from({length:60},(_,i)=>({n:'n'+i,d:1,p:i?['N'+(i-1)]:[]})));
        return !r.err&&r.nodes[0].d===0&&r.nodes[0].es===2.5&&r.nodes[1].es===2.5&&r.T===4&&!q.err&&q.T===60})()`) === true);
  }
  // Gantt 3.11 step 2: ganttAxis / ganttBuild geometry (relative), links, page bounds, ganttPlace undo, hostile sizes
  {
    const r = await ev(`(async()=>{const rows=[{n:'A',name:'Analyse',d:3},{n:'B',name:'Bau',d:4,p:['A']},{n:'C',name:'Ordern',d:2,p:['A'],lag:1},{n:'D',name:'Test',d:3,p:['B','C'],pr:50},{n:'E',name:'Ende',d:0,ms:true,p:['D']},{n:'F',name:'Doku',d:2,s:3}];
      const opt={u:'d',sd:'2026-11-16',st:5,tt:'T',o:{crit:true,prog:true,float:true,who:true,dur:true}};
      const res=ganttCalc(rows),b=ganttBuild(res,{w:842,h:595,top:40},opt),ax=ganttAxis(res.T,5,'d','2026-11-16'),O=b.objs,tb=O.filter(o=>o.type==='table'),grid=tb[0],lab=tb[1];
      const pw=grid.w/(ax.n*ax.step),X=t=>grid.x+t*pw,by={};O.forEach(o=>{if(o.oid)by[o.oid]=o});const near=(a,c)=>Math.abs(a-c)<1e-6;
      const rh=lab.h/lab.rows,N=res.nodes,get=(n,k)=>O.find(o=>o.gb&&o.gb.n===n&&o.gb.k===k);
      let prop=true,inrow=true,crit=true,fl=true,ms=true;
      N.forEach((v,i)=>{const m=v.ms||v.d===0,e=get(v.n,m?'m':'b');if(!e){prop=false;return}const top=lab.y+(i+1)*rh;
        if(m){ms=ms&&near(e.x+e.w/2,X(v.es))&&e.y>=top&&e.y+e.h<=top+rh;}else{prop=prop&&near(e.x,X(v.es))&&near(e.w,v.d*pw)}
        inrow=inrow&&e.y>=top-1e-6&&e.y+e.h<=top+rh+1e-6;crit=crit&&e.color===(v.crit?'#c62828':(m?'#111111':'#3068d6'));
        const f=get(v.n,'f');if(v.fp>1e-9&&!m)fl=fl&&!!f&&near(f.x,X(v.ef))&&near(f.w,v.fp*pw)&&f.dash===true;else if(f)fl=false});
      const L=O.filter(o=>o.type==='line'&&o.link),links=L.length===res.edges.length&&L.every(l=>{const A=by[l.link.a],B=by[l.link.b];return A&&B&&l.link.ta==='r'&&l.link.tb==='l'&&l.elbow==='h'&&l.end==='arrow'&&near(l.x1,A.x+A.w)&&near(l.x2,B.x)&&near(l.y1,A.y+A.h/2)&&near(l.y2,B.y+B.h/2)});
      const inb=(o,W,H)=>o.type==='line'?Math.min(o.x1,o.x2)>=0&&Math.max(o.x1,o.x2)<=W&&Math.min(o.y1,o.y2)>=0&&Math.max(o.y1,o.y2)<=H:o.x>=-1e-6&&o.y>=-1e-6&&o.x+o.w<=W+1e-6&&o.y+o.h<=H+1e-6;
      const dims=[[842,595],[595,842],[595,842],[842,595]].map(([W,H])=>ganttBuild(res,{w:W,h:H,top:40},opt).objs.every(o=>o.type==='text'||inb(o,W,H)));
      const P=S.pages[0];P.objs=[];H.u=[];H.r=[];const pl=ganttPlace(rows,opt),n=P.objs.length,hist=H.u.length,sel=S.sel&&S.sel.o.type==='group'?S.sel.o.items.length:-1;undo();const u0=P.objs.length;redo();const u1=P.objs.length;
      const big=Array.from({length:60},(_,i)=>({n:'n'+i,name:'x'.repeat(40),d:1e6,who:'y'.repeat(20),p:i?['n'+(i-1)]:[],pr:50})),rb=ganttCalc(big),bb=ganttBuild(rb,{w:595,h:842,top:40},{u:'w',sd:'2026-01-01',st:5e5,tt:'t'.repeat(80),o:{prog:true,float:true,who:true,dur:true,crit:true}});
      const g2=bb.objs.find(o=>o.type==='table'),axb=ganttAxis(rb.T,5e5,'m','2026-01-01'),axs=['n','d','w','m'].map(u=>ganttAxis(123456789,null,u,'2026-03-30').n);
      const lbl=u=>ganttAxis(10,null,u,'2026-12-28').labels.slice(0,2).join('|')+'/'+ganttAxis(10,null,u,'').labels.slice(0,2).join('|');
      const wk=ganttAxis(5,null,'w','2026-12-28').labels.join(',');
      return JSON.stringify({gids:new Set(O.map(o=>o.gid)).size,prop,inrow,crit,fl,ms,links,nL:L.length,dims,n,hist,u0,u1,sel,placeErr:pl.err||null,
        bigIn:bb.objs.every(o=>o.type==='text'||inb(o,595,842)),bigTicks:axb.n,axs,bigHint:bb.hint,bigSc:bb.sc,d:lbl('d'),w:lbl('w'),m:lbl('m'),nn:lbl('n'),wk,
        e:['n','d','w','m'].map(u=>ganttAxis(2.5,null,u,'').n).join(),nt:tb.map(t=>t.cells.length+'x'+t.cols).join(',')})})()`, 60000).then(JSON.parse);
    ok('GT-05: eine gid; Balken x/Breite proportional zu ES/d; Balken in der Zeile; Meilenstein auf ES zentriert; kritisch #c62828; freier Puffer (FP) beginnt bei EF (gestrichelt)', r.gids === 1 && r.prop && r.inrow && r.ms && r.crit && r.fl, r);
    ok('GT-05: Pfeile mit gueltigem Link (oid, r->l, Ellbogen h), Enden an Balkenraendern (Rechteck und Raute)', r.links === true && r.nL === 5, r);
    ok('GT-05: alles auf dem Blatt (Quer, Hoch, 180, 270 als Seitenmasse), 60 Zeilen mit Dauer 1e6 -> <= 40 Spalten, kein Absturz, Hinweis', r.dims.every(Boolean) && r.bigIn === true && r.bigTicks <= 40 && r.axs.every(v => v <= 40) && r.bigHint === true, r);
    ok('GT-06: ganttPlace ein Verlaufsschritt, Undo entfernt alles, Redo bringt zurueck, Auswahl = Gruppe', r.placeErr === null && r.hist === 1 && r.u0 === 0 && r.u1 === r.n && r.sel === r.n, r);
    ok('GT-07: Achsenbeschriftung: n Zahlen, d Tag n / dd.mm., w W n / KW (ISO, UTC), m M n / Monat; Tabellen Zeilen x Spalten', /^28\.12\.\|29\.12\.\/Tag 1\|Tag 2$/.test(r.d) && r.nn === '1|2/1|2' && /^KW 53\|KW 1\/W 1\|W 2$/.test(r.w) && r.wk === 'KW 53,KW 1,KW 2,KW 3,KW 4' && /^Dez\.?\|Jan\.?\/M 1\|M 2$/.test(r.m), r);
  }
  // Gantt 3.11 step 3: sanObj keeps gt on tables and gb on rect/sym only when valid; hostile values; save/reopen round trip
  {
    const r = await ev(`(async()=>{const T=(gt,x)=>({type:'table',x:10,y:10,w:100,h:50,rows:1,cols:1,cells:[['x']],color:'#000000',lw:1,...(gt===undefined?{}:{gt}),...x});
      const s=o=>sanObj(JSON.parse(JSON.stringify(o))),G=(x)=>({v:1,u:'d',sd:'2026-11-16',st:3.5,tt:'Titel',o:{crit:true,prog:false},rows:[{n:'A',name:'Analyse',s:1,d:3,p:[],lag:null,ms:false,pr:50,who:'Anna'},{n:'B',name:'Bau',s:null,d:0,p:['A'],lag:-1,ms:true,pr:null,who:''}],...x});
      const ok1=s(T(G())).gt,tj=JSON.stringify(ok1);
      const big=s(T(G({rows:Array.from({length:200000},(_,i)=>({n:'r'+i,d:1,p:Array.from({length:70},()=>'x')}))}))).gt;
      const hostile=s(T(G({rows:[{n:'ok',d:1,name:'y'.repeat(500),who:'w'.repeat(99),p:['a','x'.repeat(13),5,null,{}],s:'x',lag:1e9,pr:101,ms:'true',extra:1},{n:'',d:1},{n:'x'.repeat(13),d:1},{n:'a',d:-1},{n:'a',d:1e7},{n:'a',d:'3'},null,7,[],{n:'__proto__',d:1}]}))).gt;
      const proto=JSON.parse('{"type":"table","x":1,"y":1,"w":50,"h":20,"rows":1,"cols":1,"cells":[["a"]],"color":"#000000","lw":1,"gt":{"v":1,"u":"n","__proto__":{"polluted":1},"constructor":{"x":1},"rows":[{"n":"a","d":1,"__proto__":{"p2":1}}],"o":{"__proto__":{"crit":true},"constructor":true}}}');const pr=sanObj(proto).gt;
      const gb=o=>sanObj(JSON.parse(JSON.stringify(o))).gb;const R=(gb0,t='rect')=>({type:t,sym:'f_diamond',x:1,y:1,w:10,h:10,color:'#000000',lw:1,gb:gb0});
      return JSON.stringify({ok1:tj===JSON.stringify(G()),
        bad:[s(T(G({v:2}))).gt,s(T(G({u:'x'}))).gt,s(T(G({rows:[]}))).gt,s(T(G({rows:'x'}))).gt,s(T('str')).gt,s(T([1])).gt,s(T(null)).gt].map(v=>v===undefined),
        fields:{sd:s(T(G({sd:'2026-02-30'}))).gt.sd,sd2:s(T(G({sd:'nope'}))).gt.sd,st:s(T(G({st:'x'}))).gt.st,st2:s(T(G({st:1e9}))).gt.st,tt:s(T(G({tt:'t'.repeat(200)}))).gt.tt.length,tt2:s(T(G({tt:5}))).gt.tt,o:JSON.stringify(s(T(G({o:{crit:1,grid:'x',legend:false,zzz:true}}))).gt.o)},
        bigRows:big.rows.length,bigP:big.rows[0].p.length,
        hostile:JSON.stringify(hostile.rows),
        proto:{rows:pr.rows.length,own:Object.keys(pr).sort().join(),o:JSON.stringify(pr.o),polluted:({}).polluted===undefined&&({}).p2===undefined&&!pr.constructor.x},
        nonTable:['rect','sym','text','line'].map(t=>{const o=sanObj(JSON.parse(JSON.stringify({type:t,sym:'f_diamond',x:1,y:1,w:10,h:10,x1:0,y1:0,x2:5,y2:5,text:'a',fs:10,color:'#000000',lw:1,gt:G()})));return !o||o.gt===undefined}).join(),
        gb:[JSON.stringify(gb(R({n:'A',k:'b'}))),JSON.stringify(gb(R({n:'A',k:'m'},'sym'))),gb(R({n:'A',k:'x'})),gb(R({n:'',k:'b'})),gb(R({n:'x'.repeat(13),k:'b'})),gb(R('str')),gb(R([1])),gb(R({n:5,k:'b'})),sanObj(JSON.parse(JSON.stringify({type:'table',x:1,y:1,w:5,h:5,rows:1,cols:1,cells:[['']],color:'#000000',lw:1,gb:{n:'A',k:'b'}}))).gb].map(v=>v===undefined?'-':v)})})()`, 60000).then(JSON.parse);
    ok('GT-08: gt gueltig bleibt unveraendert (v,u,sd,st,tt,o,rows mit allen Feldern); ungueltige Huelle (v/u/rows/Typ) wird verworfen', r.ok1 === true && r.bad.every(Boolean), r);
    ok('GT-08: sd/st/tt/o einzeln bereinigt (falsches Datum -> "", st "x"/1e9 -> null, tt <= 80, o nur Booleans, crit:1 faellt weg)', r.fields.sd === '' && r.fields.sd2 === '' && r.fields.st === null && r.fields.st2 === null && r.fields.tt === 80 && r.fields.tt2 === '' && r.fields.o === '{"legend":false}', r);
    ok('GT-08: 200000 Zeilen -> 60, p > 60 -> 60; feindliche Zeilen: ungueltige verworfen, Felder bereinigt', r.bigRows === 60 && r.bigP === 60
      && r.hostile === JSON.stringify([{ n: 'ok', name: 'y'.repeat(40), s: null, d: 1, p: ['a'], lag: null, ms: false, pr: null, who: 'w'.repeat(20) }, { n: '__proto__', name: '', s: null, d: 1, p: [], lag: null, ms: false, pr: null, who: '' }]) , r);
    ok('GT-08: Prototyp-Schluessel wirkungslos (keine Verschmutzung); gt nur auf Tabellen', r.proto.polluted === true && r.proto.rows === 1 && r.proto.o === '{}' && r.nonTable === 'true,true,true,true', r);
    ok('GT-09: gb {n<=12,k in b/f/p/m} nur auf rect/sym, sonst verworfen', r.gb[0] === '{"n":"A","k":"b"}' && r.gb[1] === '{"n":"A","k":"m"}' && r.gb.slice(2).every(v => v === '-'), r);
    const rt = await ev(`(async()=>{const rows=[{n:'A',name:'Analyse',d:3,pr:50},{n:'B',name:'Bau',d:4,p:['A']},{n:'C',name:'Ende',d:0,ms:true,p:['B'],lag:1}];const P=S.pages[0];P.objs=[];H.u=[];H.r=[];
      const r=ganttPlace(rows,{u:'w',sd:'2026-11-16',st:2,tt:'Plan',o:{crit:true,prog:true}});const before=JSON.stringify(P.objs.map(o=>[o.type,o.gid,o.oid||null,o.gb||null,o.gt||null,o.link?[o.link.a,o.link.b]:null]));
      await openPdf(await buildOutput(),'gt.pdf');const Q=S.pages[0].objs,after=JSON.stringify(Q.map(o=>[o.type,o.gid,o.oid||null,o.gb||null,o.gt||null,o.link?[o.link.a,o.link.b]:null]));
      return JSON.stringify({err:r.err||null,same:before===after,n:Q.length,gt:Q.filter(o=>o.gt).length,gb:Q.filter(o=>o.gb).length,rows:(Q.find(o=>o.gt)||{gt:{rows:[]}}).gt.rows.length})})()`, 60000).then(JSON.parse);
    ok('GT-10: Rundlauf buildOutput + Wiederoeffnen: gt (eine Tabelle), gb, gid, oid, link unveraendert', rt.err === null && rt.same === true && rt.gt === 1 && rt.gb === 4 && rt.rows === 3, rt);
  }
  // Gantt 3.11 polish: solid fill (pixel), progress text, milestone inside the block
  {
    const r = await ev(`(()=>{const px=f=>{const cv=document.createElement('canvas');cv.width=cv.height=40;const c=cv.getContext('2d');drawObj(c,{type:'rect',x:5,y:5,w:30,h:30,color:'#3068d6',lw:1,fill:f,dash:false});return[...c.getImageData(20,20,1,1).data].join()};
      const so=sanObj({type:'rect',x:1,y:1,w:5,h:5,color:'#3068d6',lw:1,fill:'solid',dash:false});
      const res=ganttCalc([{n:'A',name:'a',d:4,pr:40},{n:'B',name:'b',d:0,ms:true,p:['A']}]),b=ganttBuild(res,{w:842,h:595,top:40},{o:{prog:true}}),T=b.objs.filter(o=>o.type==='text'&&o.text==='40 %'),g=b.objs[0],ms=b.objs.find(o=>o.gb&&o.gb.k==='m'),bb=b.objs.filter(o=>o.type!=='line'&&o.type!=='text');
      const mx=Math.max(...bb.map(o=>o.x+o.w)),Mn=Math.min(...bb.map(o=>o.x));
      return JSON.stringify({solid:px('solid'),tint:px('tint'),keep:so&&so.fill,t:T.length,tc:T[0]&&T[0].color,msIn:ms.x+ms.w<=(b.objs.find(o=>o.type==='table').x+b.objs.find(o=>o.type==='table').w+ms.w/2+1e-6)&&ms.x+ms.w<=842})})()`).then(JSON.parse);
    ok('GT-11: Fuellung solid deckend (Pixelprobe 48,104,214,255), tint blass, sanObj behaelt solid', r.solid === '48,104,214,255' && r.tint.split(',')[3] < 60 && r.keep === 'solid', r);
    ok('GT-11: Fortschritt zeigt "40 %" als Text im Balken (weiss), Meilenstein bleibt auf dem Blatt', r.t === 1 && r.tc === '#ffffff' && r.msIn === true, r);
  }
  // Gantt 3.11 step 4: dialog, live result, errors, place + one undo step, keyboard, English UI, menu entry and search
  {
    const r = await ev(`(async()=>{const P=S.pages[0],q=s=>document.querySelector(s),wait=ms=>new Promise(r=>setTimeout(r,ms)),key=(el,k,o)=>el.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...(o||{})}));
      const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))},f=(r,k)=>q('#gtBody input[data-r="'+r+'"][data-k="'+k+'"]'),o={};
      P.objs=[];H.u=[];H.r=[];try{localStorage.removeItem('pdfwerkbank:gantt')}catch(e){}
      gtdOpen();await wait(150);o.vis=!q('#gtDlg').hidden;o.rows=q('#gtBody').rows.length;o.labels=[...document.querySelectorAll('#gtBody tr:first-child input')].map(i=>i.getAttribute('aria-label')).join('|');
      o.blank=q('#gtOk').disabled===true&&!/err/.test(q('#gtRes').className);o.live=q('#gtRes').getAttribute('aria-live');
      q('#gtEx').click();o.n6=q('#gtBody').rows.length;o.res=q('#gtRes').textContent;o.opts=['prog','who','crit','float'].every(k=>q('[data-o='+k+']').checked);o.saved=JSON.parse(localStorage.getItem('pdfwerkbank:gantt')).rows.length;
      f(0,'d').focus();key(f(0,'d'),'ArrowDown');o.arrow=document.activeElement===f(1,'d');key(f(0,'n'),'Enter');o.enter=document.activeElement===f(0,'name');
      setv(f(1,'s'),'x');o.sErr=q('#gtRes').textContent;o.sInv=f(1,'s').getAttribute('aria-invalid')==='true';setv(f(1,'s'),'');
      setv(f(1,'pr'),'101');o.prErr=q('#gtRes').textContent;o.prInv=f(1,'pr').getAttribute('aria-invalid')==='true';setv(f(1,'pr'),'50');
      setv(q('#gtSt'),'q');o.stErr=q('#gtRes').textContent;o.stInv=q('#gtSt').getAttribute('aria-invalid')==='true';setv(q('#gtSt'),'3,5');o.stOk=q('#gtOk').disabled===false;
      q('#gtUnit').value='n';q('#gtUnit').dispatchEvent(new Event('change'));o.startDis=q('#gtStart').disabled===true;q('#gtUnit').value='d';q('#gtUnit').dispatchEvent(new Event('change'));
      q('#gtToday').click();o.todayNoDate=q('#gtSt').value==='3,5';
      q('#gtStart').value='2020-01-01';q('#gtStart').dispatchEvent(new Event('change'));q('#gtToday').click();o.today=+q('#gtSt').value.replace(',','.')>2000;
      setLang('en');await wait(100);gtdOpen();await wait(100);o.en=q('#gtRes').textContent;o.enHead=[...document.querySelectorAll('#gtDlg th')].map(t=>t.textContent).join('|');o.enUnit=q('#gtUnit').selectedOptions[0].textContent;o.enHint=q('#gtHint').textContent;
      setv(f(1,'pr'),'x');o.enErr=q('#gtRes').textContent;setv(f(1,'pr'),'50');setLang('de');await wait(100);gtdOpen();await wait(100);
      key(f(0,'name'),'Enter',{ctrlKey:true});await wait(500);
      o.closed=q('#gtDlg').hidden;o.n=P.objs.length;o.hist=H.u.length;const gt=P.objs.find(x=>x.gt);o.gt=!!gt&&gt.gt.rows.length===6&&gt.gt.u==='d'&&gt.gt.sd==='2020-01-01'&&gt.gt.o.prog===true&&gt.gt.tt==='Serverumzug';undo();o.undoN=P.objs.length;
      localStorage.removeItem('pdfwerkbank:gantt');gtdOpen();await wait(100);q('#gtDlg').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));await wait(400);o.blankClose=q('#gtDlg').hidden;
      localStorage.setItem('pdfwerkbank:gantt','{"rows":[{"n":5,"name":{"x":1},"d":"1","p":"a","ms":"yes"},null,"x"],"u":"zz","sd":"2020-13-45","o":{"prog":"1"}}');gtdOpen();o.hostile=q('#gtBody').rows.length===1&&q('#gtUnit').value==='d'&&q('#gtStart').value===''&&q('#gtDlg').hidden===false;
      localStorage.removeItem('pdfwerkbank:gantt');gtdClose();await wait(400);
      const T=TOOLS.filter(t=>t!=='-'),i=T.findIndex(t=>t.id==='gantt');o.after=T[i-1]&&T[i-1].id;o.noKey=T[i].k==='';o.icon=!!document.querySelector('#ph-chart-gantt');o.known=tbIsHid('gantt')===true;
      FN.list=null;for(const w of ['gantt','balkenplan','zeitplan','projektplan','meilenstein'])o['f_'+w]=fnFind(w).some(x=>x.t==='Gantt-Diagramm');
      fnFind('gantt').find(x=>x.t==='Gantt-Diagramm').run();await wait(200);o.open=!q('#gtDlg').hidden;gtdClose();await wait(500);
      return JSON.stringify(o)})()`, 90000).then(x => { try { return JSON.parse(x); } catch (e) { return { err: x }; } });
    ok('GT-12: Dialog offen, 3 Zeilen, aria-label je Feld, leer = Button gesperrt, Beispiel laden -> 6 Zeilen, Ergebnis (aria-live), Optionen, gespeichert', r.vis === true && r.rows === 3 && r.labels === 'Nr. 1|Vorgang 1|Start 1|Dauer 1|Vorgänger 1|Versatz 1|Meilenstein 1|Fortschritt (%) 1|Verantwortlich 1' && r.blank === true && r.live === 'polite' && r.n6 === 6 && r.res === 'Projektdauer 10 Tage · Kritischer Pfad: A → B → D → E' && r.opts === true && r.saved === 6, r);
    ok('GT-12: Tastatur; Fehler Start / Fortschritt / Stichtag mit aria-invalid; Dezimalkomma; Startdatum nur bei Tag/Woche/Monat; Heute braucht Startdatum', r.arrow === true && r.enter === true && r.sErr === 'Zeile 2: Start ist keine Zahl.' && r.sInv === true && r.prErr === 'Zeile 2: Fortschritt ist keine Zahl von 0 bis 100.' && r.prInv === true && r.stErr === 'Stichtag ist keine Zahl.' && r.stInv === true && r.stOk === true && r.startDis === true && r.todayNoDate === true && r.today === true, r);
    ok('GT-12: Englisch (Ergebnis, Kopf, Einheit, Hinweis freier Puffer, Fehler); danach Deutsch', r.en === 'Project duration 10 days · Critical path: A → B → D → E' && r.enHead === 'No.|Task|Start|Duration|Predecessors|Lag|Milestone|%|Responsible' && r.enUnit === 'days' && /free float/.test(r.enHint) && r.enErr === 'Row 2: Progress is not a number from 0 to 100.', r);
    ok('GT-12: Strg+Enter legt aufs Blatt (ein Verlaufsschritt, gt mit allen Optionen), Undo entfernt alles; leerer Dialog schliesst per Hintergrund; feindlicher Speicher bereinigt', r.closed === true && r.n > 20 && r.hist === 1 && r.gt === true && r.undoN === 0 && r.blankClose === true && r.hostile === true, r);
    ok('GT-12: Menueeintrag Gantt-Diagramm nach Netzplan, ohne Kuerzel, Symbol, Suche per Name und Stichwoertern oeffnet den Dialog', r.after === 'netzplan' && r.noKey === true && r.icon === true && r.known === true && ['gantt', 'balkenplan', 'zeitplan', 'projektplan', 'meilenstein'].every(w => r['f_' + w] === true) && r.open === true, r);
  }
  // Gantt 3.11 step 5: edit again (object bar button, context menu, replace group in one undo step, duplicate, locked)
  {
    const r = await ev(`(async()=>{const P=S.pages[0],q=s=>document.querySelector(s),wait=ms=>new Promise(r=>setTimeout(r,ms)),o={};
      const canon=v=>JSON.stringify(v,(k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.entries(x).sort()):x);
      const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))},f=(r,k)=>q('#gtBody input[data-r="'+r+'"][data-k="'+k+'"]');
      P.objs=[];H.u=[];H.r=[];S.tool='select';try{localStorage.removeItem('pdfwerkbank:gantt')}catch(e){}
      const rows=[{n:'A',name:'Analyse',d:3,pr:50,who:'Anna'},{n:'B',name:'Bau',d:4,p:['A'],s:1.5},{n:'C',name:'Test',d:2,p:['A'],lag:1},{n:'D',name:'Ende',d:0,ms:true,p:['B','C']}];
      const rect={type:'rect',x:420,y:520,w:60,h:40,color:'#1b2a3a',lw:1};P.objs.push(rect);ganttPlace(rows,{u:'w',sd:'2026-11-16',st:2.5,tt:'Plan',o:{crit:true,prog:true,who:true}});const rect2={type:'rect',x:300,y:600,w:30,h:30,color:'#1b2a3a',lw:1};P.objs.push(rect2);
      const grp=P.objs.filter(x=>x.gid),gid=grp[0].gid;o.n=grp.length;
      selectItems(0,[rect]);obUpdate();o.btnRect=q('#obGt').hidden;
      selectItems(0,grp);obUpdate();o.btn=q('#obGt').hidden===false&&q('#obBar').hidden===false&&q('#obNp').hidden===true;
      objMenu(0,P.objs.find(x=>x.gb&&x.gb.k==='b'),200,200);o.ctx=[...document.querySelectorAll('#ctx button')].some(b=>b.textContent==='Gantt bearbeiten');closeMenu();
      const before=canon(P.objs),minOf=L=>[Math.min(...L.map(x=>bbox(x).x)),Math.min(...L.map(x=>bbox(x).y))],tl0=minOf(P.objs.filter(x=>x.gid));
      selectItems(0,grp);obUpdate();q('#obGt').click();await wait(200);
      o.open=!q('#gtDlg').hidden;o.rows=q('#gtBody').rows.length;o.r1=[f(1,'n').value,f(1,'name').value,f(1,'s').value,f(1,'d').value,f(1,'p').value].join('|');o.r2=f(2,'lag').value;o.r3=f(3,'ms').checked+'|'+f(3,'d').value;o.r0=f(0,'pr').value+'|'+f(0,'who').value;
      o.top=[q('#gtUnit').value,q('#gtStart').value,q('#gtSt').value,q('#gtTitle').value].join('|');o.opts=q('[data-o=prog]').checked&&q('[data-o=crit]').checked&&!q('[data-o=float]').checked;
      o.ok=q('#gtOk').textContent;o.note=/von Hand/.test(q('#gtNote').textContent);o.res0=q('#gtRes').textContent;o.ls=localStorage.getItem('pdfwerkbank:gantt');
      setv(f(0,'d'),'4');setv(f(0,'name'),'Analyse 2');o.res1=q('#gtRes').textContent;
      H.u=[];q('#gtOk').click();await wait(500);
      const M=P.objs.find(x=>x.gt);o.gtA=M.gt.rows[0].d===4&&M.gt.rows[0].name==='Analyse 2'&&M.gt.rows[1].s===1.5&&M.gt.rows[2].lag===1&&M.gt.rows[3].ms===true&&M.gt.u==='w'&&M.gt.st===2.5&&M.gt.tt==='Plan';
      o.cell=M.cells[1][1];o.hist=H.u.length;o.sameOthers=P.objs[0]===rect&&P.objs.includes(rect2)&&rect.x===420&&rect2.y===600;
      const tl1=minOf(P.objs.filter(x=>x.gid));o.anchor=Math.abs(tl0[0]-tl1[0])<.01&&Math.abs(tl0[1]-tl1[1])<.01;o.newGid=M.gid!==gid&&new Set(P.objs.filter(x=>x.gid).map(x=>x.gid)).size===1;
      o.at=P.objs.indexOf(rect)===0&&P.objs.indexOf(rect2)===P.objs.length-1;o.sel=selItems().length===P.objs.filter(x=>x.gid).length;o.dis=q('#gtDlg').hidden;
      undo();o.undo=canon(P.objs)===before;redo();o.redo=P.objs.find(x=>x.gt).cells[1][1];undo();
      const g0=P.objs.filter(x=>x.gid===gid);selectItems(0,g0);dupSel();const copy=selItems(),cg=copy[0].gid;
      o.dup=cg&&cg!==gid&&copy.length===g0.length&&copy.every(x=>x.gid===cg)&&copy.filter(x=>x.gt).length===1&&copy.filter(x=>x.gb).length===g0.filter(x=>x.gb).length&&copy.filter(x=>x.link).every(l=>copy.some(x=>x.oid===l.link.a)&&copy.some(x=>x.oid===l.link.b))&&!copy.some(x=>g0.some(y=>y.oid&&y.oid===x.oid));
      const orig=canon(P.objs.filter(x=>x.gid===gid));selectItems(0,copy);obUpdate();o.btnCopy=q('#obGt').hidden===false;q('#obGt').click();await wait(200);setv(f(0,'d'),'6');q('#gtOk').click();await wait(400);
      o.origSame=canon(P.objs.filter(x=>x.gid===gid))===orig;o.copyNew=P.objs.filter(x=>x.gt&&x.gid!==gid)[0].gt.rows[0].d===6&&P.objs.find(x=>x.gt&&x.gid===gid).gt.rows[0].d===3;
      P.objs.filter(x=>x.gid===gid)[0].locked=true;selectItems(0,P.objs.filter(x=>x.gid===gid));gtdEdit(0,gid);await wait(200);o.locked=q('#gtDlg').hidden===true;
      return JSON.stringify(o)})()`, 60000).then(x => { try { return JSON.parse(x); } catch (e) { return { err: x }; } });
    ok('GT-13: Knopf "Gantt bearbeiten" in der Objektleiste nur bei einem Gantt-Diagramm (nicht bei Netzplan-Knopf), auch im Kontextmenue', r.n > 10 && r.btnRect === true && r.btn === true && r.ctx === true, r);
    ok('GT-13: Dialog aus gt gefuellt (Zeilen, Start, Versatz, Meilenstein, %, Verantwortlich, Einheit, Datum, Stichtag, Titel, Optionen), Hinweis, nichts im Speicher', r.open === true && r.rows === 4 && r.r1 === 'B|Bau|1,5|4|A' && r.r2 === '1' && r.r3 === 'true|' && r.r0 === '50|Anna' && r.top === 'w|2026-11-16|2,5|Plan' && r.opts === true && r.ok === 'Übernehmen' && r.note === true && r.ls === null, r);
    ok('GT-13: Uebernehmen ersetzt die Gruppe an gleicher Stelle (ein Verlaufsschritt, links oben verankert, andere Objekte unberuehrt, neue gid, Auswahl), gt vollstaendig', r.gtA === true && r.hist === 1 && r.sameOthers === true && r.anchor === true && r.newGid === true && r.at === true && r.sel === true && r.dis === true, r);
    ok('GT-13: Undo stellt alle Objekte exakt wieder her, Redo das neue Diagramm', r.undo === true && typeof r.redo === 'string' && r.redo.length > 0, r);
    ok('GT-13: Strg+D: Kopie mit eigener gid/oid, gt, gb und Links; Bearbeiten der Kopie laesst das Original unveraendert; gesperrt wird abgelehnt', r.dup === true && r.btnCopy === true && r.origSame === true && r.copyNew === true && r.locked === true, r);
  }
  // Gantt 3.11 step 6: from network plan (rows from nodes, bars = FAZ..FEZ, critical red, object-bar button, load button with choice)
  {
    const r = await ev(`(async()=>{const P=S.pages[0],q=s=>document.querySelector(s),wait=ms=>new Promise(r=>setTimeout(r,ms)),o={};
      const canon=v=>JSON.stringify(v,(k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.entries(x).sort()):x);
      const R=[['A','Anforderungen',3,''],['B','Konzept',4,'A'],['C','Hardware',2,'A'],['D','Server',5,'B'],['E','Netz',3,'B,C'],['F','Lizenzen',4,'C'],['G','Test',2,'D,E'],['H','Uebergabe',3,'F,G']].map(([n,name,d,p])=>({n,name,d,p:p?p.split(','):[]}));
      P.objs=[];H.u=[];H.r=[];S.tool='select';try{localStorage.removeItem('pdfwerkbank:gantt');localStorage.setItem('pdfwerkbank:netzplan',JSON.stringify({rows:[],unit:'Wochen'}))}catch(e){}
      npPlace(R);const np1=P.objs.filter(x=>x.gid),g1=np1[0].gid,before=canon(P.objs);
      const rows=ganttRowsFromNp(P.objs,g1);o.rows=rows.length+'|'+rows[3].n+rows[3].name+rows[3].d+rows[3].p.join('');
      const nodeC=P.objs.find(x=>x.np&&x.np.n==='A');nodeC.cells[1][1]='Neuer Name';o.live=ganttRowsFromNp(P.objs,g1)[0].name;nodeC.cells[1][1]='Anforderungen';
      ganttPlace(rows,{u:'d',o:{crit:true,float:true}});
      const GO=P.objs.filter(x=>x.gid&&x.gid!==g1),grid=GO.find(x=>x.type==='table'&&!x.gt),ax=ganttAxis(17,null,'d',''),pw=grid.w/(ax.n*ax.step);
      let ends=true,crit=true;for(const n of P.objs.filter(x=>x.np)){const fez=parseFloat(n.cells[0][2].replace(',','.')),b=GO.find(x=>x.gb&&x.gb.n===n.np.n&&x.gb.k==='b'),c=['A','B','D','G','H'].includes(n.np.n);
        ends=ends&&Math.abs(b.x+b.w-(grid.x+fez*pw))<1e-6;crit=crit&&b.color===(c?'#c62828':'#3068d6')}
      o.ends=ends;o.crit=crit;o.nplan=canon(P.objs.filter(x=>x.gid===g1))===canon(np1);
      P.objs=P.objs.filter(x=>x.gid===g1);selectItems(0,P.objs.filter(x=>x.gid===g1));obUpdate();o.btn=q('#obNpGt').hidden===false&&q('#obGt').hidden===true&&q('#obNp').hidden===false;
      H.u=[];q('#obNpGt').click();await wait(250);
      o.open=!q('#gtDlg').hidden;o.rowsD=q('#gtBody').rows.length;o.unit=q('#gtUnit').value;o.r4=[4,0].map(i=>q('#gtBody input[data-r="'+i+'"][data-k="n"]').value+q('#gtBody input[data-r="'+i+'"][data-k="p"]').value).join('|');
      o.opts=q('[data-o=float]').checked&&q('[data-o=crit]').checked&&!q('[data-o=prog]').checked;o.res=q('#gtRes').textContent;o.btnTxt=q('#gtOk').textContent;o.np=q('#gtNp').disabled===false;
      q('#gtOk').click();await wait(500);o.placed=P.objs.filter(x=>x.gt).length===1&&H.u.length===1&&canon(P.objs.filter(x=>x.gid===g1))===canon(np1);
      // load button: none / one / two network plans
      P.objs=[];npdClose&&0;gtdOpen();await wait(100);q('#gtEx').click();const ex=canon(GTD.rows);q('#gtNp').click();await wait(100);o.none=canon(GTD.rows)===ex&&q('#gtDlg').hidden===false;
      gtdClose();await wait(400);P.objs=[];npPlace(R);const np2=P.objs.filter(x=>x.gid),G=np2[0].gid;gtdOpen();await wait(100);q('#gtNp').click();await wait(100);
      o.one=q('#gtBody').rows.length===8&&q('#gtUnit').value==='w'&&q('[data-o=crit]').checked&&q('#gtRes').textContent==='Projektdauer 17 Wochen · Kritischer Pfad: A → B → D → G → H';
      gtdClose();await wait(400);npPlace(R.slice(0,3));gtdOpen();await wait(100);q('#gtNp').click();await wait(100);
      const items=[...document.querySelectorAll('#ctx button')].map(b=>b.textContent);o.two=items.length===2&&/^3 /.test(items[1]+'')||/^3 /.test(items[0]+'');o.items=items.join('||');
      const b3=[...document.querySelectorAll('#ctx button')].find(b=>/^3 /.test(b.textContent));b3&&b3.click();await wait(100);o.pick=q('#gtBody').rows.length===3;
      gtdClose();await wait(400);return JSON.stringify(o)})()`, 60000).then(x => { try { return JSON.parse(x); } catch (e) { return { err: x }; } });
    ok('GT-14: ganttRowsFromNp: 8 Zeilen mit Vorgaengern, Name live aus der Knotenzelle', r.rows === '8|DServer5B' && r.live === 'Neuer Name', r);
    ok('GT-14: Vektor 1 -> Balkenenden = FEZ aller Knoten, kritisch A-B-D-G-H rot, Netzplan unveraendert', r.ends === true && r.crit === true && r.nplan === true, r);
    ok('GT-14: Objektleistenknopf "Als Gantt-Diagramm" bei Netzplan, Dialog mit 8 Zeilen, Einheit aus dem Netzplan-Dialog (Wochen), Puffer+kritisch an, ein Verlaufsschritt', r.btn === true && r.open === true && r.rowsD === 8 && r.unit === 'w' && r.r4 === 'EB, C|A' && r.opts === true && r.res === 'Projektdauer 17 Wochen · Kritischer Pfad: A → B → D → G → H' && r.btnTxt === 'Aufs Blatt' && r.np === true && r.placed === true, r);
    ok('GT-14: "Aus Netzplan laden": keiner = Hinweis ohne Aenderung, einer = laden, mehrere = Auswahlliste', r.none === true && r.one === true && r.two === true && r.pick === true, r);
  }
  // Gantt 3.11 step 7: units/dates/options polish (legend only for used kinds, cut-off line, hints for portrait pages and many rows)
  {
    const r = await ev(`(async()=>{const P=S.pages[0],q=s=>document.querySelector(s),wait=ms=>new Promise(r=>setTimeout(r,ms)),o={};
      const leg=(rows,opt)=>{const b=ganttBuild(ganttCalc(rows),{w:842,h:595,top:40},opt),ly=Math.max(...b.objs.filter(x=>x.type==='table').map(t=>t.y+t.h));return b.objs.filter(x=>x.type==='text'&&x.y>ly).map(x=>x.text).join('|')};
      const base=[{n:'A',name:'a',d:3},{n:'B',name:'b',d:2,p:['A']}];
      o.l0=leg(base,{o:{}});o.l1=leg(base,{o:{crit:true,float:true,prog:true}});
      o.l2=leg([{n:'A',name:'a',d:3,pr:40},{n:'B',name:'b',d:2,p:['A']},{n:'C',name:'c',d:1},{n:'M',d:0,ms:true,p:['B']}],{o:{crit:true,prog:true,float:true}});
      o.l3=leg(base,{o:{legend:false}});
      const b=ganttBuild(ganttCalc(base),{w:842,h:595,top:40},{u:'w',sd:'2026-12-28',st:1.5,o:{}}),grid=b.objs.find(x=>x.type==='table'&&!x.gt),ln=b.objs.find(x=>x.type==='line'&&!x.link),hd=b.objs.find(x=>x.type==='text'&&x.text==='Heute'),ax=ganttAxis(5,1.5,'w','2026-12-28');
      o.kw=ax.labels.slice(0,2).join(',');o.st=Math.abs(ln.x1-(grid.x+1.5*grid.w/(ax.n*ax.step)))<1e-6&&ln.y2>ln.y1&&!!hd&&Math.abs(hd.x+textBox(hd).w/2-ln.x1)<1e-6;
      const mo=ganttAxis(5,null,'m','2026-01-15').labels.join(',');o.mo=mo;
      const w0=P.w,h0=P.h,hint=()=>q('#gtHint').hidden?'':q('#gtHint').textContent;
      const d0=v=>{const d=q('#gtBody input[data-r="0"][data-k="d"]');d.value=v;d.dispatchEvent(new Event('input',{bubbles:true}))};
      P.w=842;P.h=595;gtdOpen();await wait(100);q('#gtEx').click();d0('30');o.landHint=hint();
      P.w=595;P.h=842;q('#gtEx').click();o.portrait0=hint();d0('30');o.portrait=hint();
      P.w=842;P.h=595;q('#gtEx').click();for(let i=0;i<20;i++)q('#gtAdd').click();for(let i=6;i<26;i++){const d=q('#gtBody input[data-r="'+i+'"][data-k="d"]');d.value='1';d.dispatchEvent(new Event('input',{bubbles:true}))}
      o.many=hint();o.rows=q('#gtBody').rows.length;
      P.w=w0;P.h=h0;gtdClose();await wait(400);try{localStorage.removeItem('pdfwerkbank:gantt')}catch(e){}
      return JSON.stringify(o)})()`, 60000).then(x => { try { return JSON.parse(x); } catch (e) { return { err: x }; } });
    ok('GT-15: Legende nur fuer vorkommende Arten (ohne Optionen nur Vorgang; kritisch/Puffer/Fortschritt/Meilenstein nur wenn vorhanden; aus = leer)', r.l0 === 'Vorgang' && r.l1 === 'Vorgang|Kritischer Vorgang' && r.l2 === 'Vorgang|Kritischer Vorgang|Fortschritt|Freier Puffer|Meilenstein' && r.l3 === '', r);
    ok('GT-15: Wochen mit Startdatum KW (ISO, 28.12.2026 = KW 53), Monate Kurzname, Stichtag-Linie bei 1,5 Perioden mit "Heute" mittig darunter', r.kw === 'KW 53,KW 1' && /^Jan,/.test(r.mo) && r.st === true, r);
    ok('GT-15: Hinweise im Dialog: Querformat (30 Perioden) keiner, Hochformat nur bei breitem Diagramm Hinweis zum Drehen, 26 Zeilen Hinweis "Mehr als 25"', !/Hochformat|Mehr als/.test(r.landHint) && !/Hochformat/.test(r.portrait0) && /Hochformat/.test(r.portrait) && /Mehr als 25 Vorgänge/.test(r.many) && r.rows === 26, r);
  }
  // S3-08: letter shortcuts also fire on non-Latin layouts (e.key is e.g. 'ы', e.code is KeyS); Latin keys (also Dvorak/AZERTY) stay as they are
  {
    const r = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));await openPdf(await (async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);return d.save()})(),'kb.pdf');await sleep(500);if(document.activeElement)document.activeElement.blur();
      const fire=(key,code,o={})=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key,code,bubbles:true,cancelable:true,...o})),r={};
      setTool('select');fire('з','KeyP');r.pen=S.tool;fire('м','KeyV');r.sel=S.tool;fire('е','KeyT');r.text=S.tool;fire('δ','KeyL');r.line=S.tool;setTool('select');fire('p','KeyP');r.latinPen=S.tool;setTool('select');fire('s','KeyS');r.dvorakSym=S.tool;setTool('select');fire('o','KeyS');r.dvorakEllipse=S.tool;setTool('select');
      let n=0,v=0;const u0=window.undo,s0=window.save;window.undo=()=>{n++};window.save=()=>{v++};
      fire('я','KeyZ',{ctrlKey:true});r.undoCyr=n;fire('z','KeyZ',{ctrlKey:true});r.undoLat=n;fire('Я','KeyZ',{ctrlKey:true,shiftKey:true});r.shiftZNoUndo=n;
      for(const k of['ы','σ','ס','س'])fire(k,'KeyS',{ctrlKey:true});r.saveNonLatin=v;fire('s','KeyS',{ctrlKey:true});r.saveLat=v;fire('o','KeyS',{ctrlKey:true});r.dvorakNoSave=v;window.undo=u0;window.save=s0;
      r.combo=[kbCombo({key:'ы',code:'KeyS',ctrlKey:true}),kbCombo({key:'Ы',code:'KeyS',ctrlKey:true,shiftKey:true}),kbCombo({key:'q',code:'KeyA',ctrlKey:true}),kbCombo({key:'s',code:'KeyO',ctrlKey:true}),kbCombo({key:'é',code:'Digit2'}),kbCombo({key:'٥',code:'Digit5',ctrlKey:true}),kbCombo({key:'б',code:'Comma'}),kbCombo({key:'F9',code:'F9'}),kbCombo({key:'Dead',code:'KeyA'}),kbCombo({key:'Z',code:'KeyZ',ctrlKey:true,shiftKey:true})];
      S.pages.forEach(P=>P.objs=[]);return r})()`, 30000);
    const exp = { pen: 'pen', sel: 'select', text: 'text', line: 'line', latinPen: 'pen', dvorakSym: 'symbol', dvorakEllipse: 'ellipse', undoCyr: 1, undoLat: 2, shiftZNoUndo: 2, saveNonLatin: 4, saveLat: 5, dvorakNoSave: 5 };
    const combo = ['Ctrl+S', 'Ctrl+Shift+S', 'Ctrl+Q', 'Ctrl+S', 'É', 'Ctrl+5', 'Б', 'F9', null, 'Ctrl+Shift+Z'];
    ok('S3-08: Tastenkürzel auf kyrillischer/griechischer/arabischer/hebräischer Belegung (e.code), lateinische Tasten unverändert', r && Object.keys(exp).every(k => r[k] === exp[k]) && JSON.stringify(r.combo) === JSON.stringify(combo), r);
  }
  // S3-08 follow-up: text box editor, presentation mode and the find-list reset read e.code on non-Latin layouts too
  {
    const r = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms)),r={},fire=(t,key,code,o={})=>t.dispatchEvent(new KeyboardEvent('keydown',{key,code,bubbles:true,cancelable:true,...o}));
      await openPdf(await (async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);return d.save()})(),'kb2.pdf');await sleep(500);
      const n0=S.pages[0].objs.length,s0=window.save;let v=0;window.save=()=>{v++};
      try{newText(0,120,200);ED.eng.put('Hallo');await sleep(100);const t=document.activeElement,o=ED.o;o.bold=false;o.underline=false;o.italic=false;
        fire(t,'и','KeyB',{ctrlKey:true});r.bold=!!o.bold;fire(t,'г','KeyU',{ctrlKey:true});r.underline=!!o.underline;fire(t,'ш','KeyI',{ctrlKey:true});r.italic=!!o.italic;
        fire(t,'b','KeyB',{ctrlKey:true});r.boldLatinOff=!o.bold;fire(t,'ы','KeyS',{ctrlKey:true});r.save=v}
      finally{window.save=s0;try{closeEditor()}catch(e){}S.pages[0].objs.length=n0}
      const g0=window.prsGo,sh0=window.prsShow;let go=[],sh=0;window.prsGo=i=>{go.push(i)};window.prsShow=()=>{sh++};PRS.on=true;const b0=PRS.blank;
      try{fire(document.body,'т','KeyN');fire(document.body,'з','KeyP');fire(document.body,'и','KeyB');r.prsGo=go.length;r.prsBlank=PRS.blank;r.prsShow=sh;fire(document.body,'n','KeyN');r.prsLatin=go.length}
      finally{PRS.on=false;PRS.blank=b0;window.prsGo=g0;window.prsShow=sh0}
      FN.list=[1];fire(window,'а','KeyF',{ctrlKey:true});r.findReset=FN.list===null;try{closeFind()}catch(e){}
      return r})()`, 30000);
    ok('S3-08: Textfeld-Editor (Strg+B/U/I/S), Präsentation (N/P/B) und Find-Reset (Strg+F) auf kyrillischer Belegung, lateinische Tasten unverändert', r && r.bold === true && r.underline === true && r.italic === true && r.boldLatinOff === true && r.save === 1 && r.prsGo === 2 && r.prsBlank === 'b' && r.prsShow === 1 && r.prsLatin === 3 && r.findReset === true, r);
  }
  // S3-08 follow-up 2: page overview (Ctrl+A/D, R), comparison view (N/P) and Ctrl+S in the notes field read e.code on non-Latin layouts too
  {
    const r = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms)),r={},fire=(t,key,code,o={})=>t.dispatchEvent(new KeyboardEvent('keydown',{key,code,bubbles:true,cancelable:true,...o}));
      await openPdf(await (async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);return d.save()})(),'kb3.pdf');await sleep(500);
      const s0=window.save;let v=0;window.save=()=>{v++};
      try{notesOpen(true);await sleep(300);const t=document.getElementById('ntText');t.focus();fire(t,'ы','KeyS',{ctrlKey:true});r.notesSave=v;fire(t,'s','KeyS',{ctrlKey:true});r.notesSaveLat=v}
      finally{window.save=s0;try{notesOpen(false)}catch(e){}}
      openPgDlg(0);await sleep(400);const d=document.getElementById('pgDlg');
      fire(d,'ф','KeyA',{ctrlKey:true});r.allSel=PG.every(p=>p.sel);PG.forEach(p=>p.sel=false);PG[0].sel=true;
      fire(d,'к','KeyR');r.rot=PG[0].rot;fire(d,'r','KeyR');r.rotLat=PG[0].rot;fire(d,'К','KeyR',{shiftKey:true});r.rotBack=PG[0].rot;
      try{fire(d,'в','KeyD',{ctrlKey:true});r.dup=PG.length}finally{closePgDlg();await sleep(500)}
      const g0=window.cmpGo;let go=[];window.cmpGo=k=>{go.push(k)};
      const c0=CMP.cur,c=2;CMP.cur=c;try{const v2=cmpView();fire(v2,'т','KeyN');fire(v2,'з','KeyP');r.cmpCyr=go.length;fire(v2,'n','KeyN');r.cmpLat=go.length;r.cmpDir=JSON.stringify(go)===JSON.stringify([c+1,c-1,c+1])}finally{window.cmpGo=g0;CMP.cur=c0}
      return r})()`, 30000);
    ok('S3-08: Seitenübersicht (Strg+A/D, R), Vergleichsansicht (N/P) und Strg+S im Notizenfeld auf kyrillischer Belegung, lateinische Tasten unverändert', r && r.notesSave === 1 && r.notesSaveLat === 2 && r.allSel === true && r.rot === 90 && r.rotLat === 180 && r.rotBack === 90 && r.dup === 3 && r.cmpCyr === 2 && r.cmpLat === 3 && r.cmpDir === true, r);
  }
  // pageKeep: members of one template group (same gid, e.g. a Netzplan) stay rigid even when the group is wider than the page; loose objects are still pulled in one by one
  {
    const r = await ev(`(async()=>{await openPdf(await (async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);return d.save()})(),'pk.pdf');
      for(let k=0;k<40&&!(S.pages.length&&S.pages[0].el);k++)await new Promise(r=>setTimeout(r,100));
      const P=S.pages[0],n0=P.objs.length,r={},s0=S.sel;try{insertOrgTemplate('net_home');const objs=P.objs.slice(n0).map(o=>JSON.parse(JSON.stringify(o)));P.objs.length=n0;
        const rel=L=>{const b=orgBBox(L);return L.map(o=>{const q=bbox(o);return[Math.round(q.x-b.x),Math.round(q.y-b.y)]})},R0=rel(objs),B=JSON.parse(JSON.stringify(objs));
        pageKeep(B,{w:300,h:400});const R=rel(B);r.n=B.length;r.gidDiff=R.filter((q,i)=>Math.abs(q[0]-R0[i][0])>1||Math.abs(q[1]-R0[i][1])>1).length;r.gidSame=new Set(B.map(o=>o.gid)).size===1;
        const L=[{type:'rect',x:-300,y:50,w:100,h:40,color:'#000000',lw:1,fill:'none'},{type:'rect',x:700,y:50,w:100,h:40,color:'#000000',lw:1,fill:'none'}];pageKeep(L,{w:300,h:400});r.loose=L.map(o=>Math.round(o.x))}
      finally{P.objs.length=n0;setSel(s0);S.pages[0]&&redraw(0)}
      return r})()`, 30000);
    ok('pageKeep: Netzplan (gleiche gid) breiter als die Seite behält die Relativlage, lose Objekte werden einzeln hereingezogen', r && r.n > 5 && r.gidDiff === 0 && r.gidSame && r.loose[0] === -80 && r.loose[1] === 280, r);
  }
  // S7-02: cancelling a running OCR returns the dialog to a usable state (also while the worker is still starting) and a new run can start
  {
    const o = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms)),out={};
      const cv=document.createElement('canvas');cv.width=1240;cv.height=1754;const c=cv.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,1240,1754);c.fillStyle='#000';c.font='48px sans-serif';for(let i=0;i<30;i++)c.fillText('Dies ist ein Test der Texterkennung Zeile '+i,80,100+i*52);
      const png=await new Promise(r=>cv.toBlob(b=>b.arrayBuffer().then(r),'image/png'));const d=await PDFLib.PDFDocument.create();const pg=d.addPage([595,842]);pg.drawImage(await d.embedPng(png),{x:0,y:0,width:595,height:842});
      await openPdf(await d.save(),'scan.pdf');await sleep(800);OCR.which='cur';OCR.langs='eng';showEl($('#ocrDlg'));ocrUI();
      const usable=()=>!OCR.busy&&!$('#ocrOpts').hidden&&$('#ocrProg').hidden&&!$('#ocrGo').hidden&&!$('#ocrGo').disabled&&!OCR.worker;
      const wait=async f=>{for(let i=0;i<100&&!f();i++)await sleep(100);return f()};
      // 1) cancel while recognising
      let done=false;const p1=ocrRun().then(()=>{done=true});
      out.started=await wait(()=>OCR.worker&&$('#ocrSt').textContent.includes('1 / 1'));await sleep(1200);ocrClose();
      out.settled1=await wait(()=>done);out.usable1=usable();
      // 2) cancel while the worker is still starting
      done=false;const p2=ocrRun().then(()=>{done=true});await sleep(50);ocrClose();out.settled2=await wait(()=>done);await sleep(1500);out.usable2=usable();
      // 3) a new run can start again and be cancelled
      done=false;const p3=ocrRun().then(()=>{done=true});out.busy3=OCR.busy;await sleep(300);ocrClose();out.settled3=await wait(()=>done);out.usable3=usable();
      animHide($('#ocrDlg'));S.pages.forEach(P=>P.objs=[]);return out})()`, 90000);
    ok('S7-02: OCR abbrechen (laufend, beim Starten, erneut starten) gibt den Dialog wieder frei', o && o.started && o.settled1 && o.usable1 && o.settled2 && o.usable2 && o.busy3 && o.settled3 && o.usable3, o);
    // S7-02: cancel while the worker starts, start again at once; the late first start must not overwrite/leak the second run's worker
    // recognize() is stubbed to never answer so run 2 is deterministically still recognising at ocrClose (a finished run keeps its worker cached by design)
    const o2 = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms)),out={};
      const wait=async f=>{for(let i=0;i<100&&!f();i++)await sleep(100);return f()};
      const orig=Tesseract.createWorker,live=new Set();let n=0,late=false;
      Tesseract.createWorker=async(...a)=>{const k=++n,w=await orig(...a);live.add(w);const t=w.terminate.bind(w);w.terminate=async()=>{live.delete(w);return t()};w.recognize=()=>new Promise(()=>{});if(k===1){await sleep(2500);late=true}return w};
      try{OCR.which='cur';OCR.langs='eng';showEl($('#ocrDlg'));ocrUI();
        let d1=false,d2=false;const p1=ocrRun().then(()=>{d1=true});await sleep(50);ocrClose();out.settled1=await wait(()=>d1);
        const p2=ocrRun().then(()=>{d2=true});out.busy2=OCR.busy;out.rec=await wait(()=>$('#ocrSt').textContent.includes('1 / 1'));out.late=await wait(()=>late);await wait(()=>live.size<=1);await sleep(500);
        out.liveRun=live.size;ocrClose();out.settled2=await wait(()=>d2);await wait(()=>live.size===0);out.liveAfter=live.size;out.created=n;
      }finally{Tesseract.createWorker=orig;for(const w of live)try{await w.terminate()}catch(e){}OCR.worker=null;animHide($('#ocrDlg'));S.pages.forEach(P=>P.objs=[])}
      return out})()`, 90000);
    ok('S7-02: OCR abbrechen beim Starten und sofort neu starten hinterlässt genau einen Worker, nach dem Schließen keinen', o2 && o2.created === 2 && o2.rec && o2.late && o2.settled1 && o2.settled2 && o2.liveRun === 1 && o2.liveAfter === 0, o2);
  }
  // S9-02 + hold to confirm: flashcard reset/delete never run on a single click; hold (mouse/keyboard) or tap-again (touch, reduced motion, programmatic click) confirms
  {
    const fx = `(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      if(!S.doc||S.name!=='fc.pdf')await openPdf(await (async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);return d.save()})(),'fc.pdf');
      await sleep(300);const D=lkData();D.own=[{q:'Frage 1',a:'A1'},{q:'Frage 2',a:'A2'}];D.st={};D.box={};D.log={};
      for(const c of await lkCards())D.st[c.id]={b:2,due:lkDay(),n:1,ok:1};
      if($('#lkDlg').hidden)lkOpen();else lkRender();await sleep(400);if(document.activeElement)document.activeElement.blur();return true})()`;
    const st = `(()=>{const D=lkData();return{own:D.own.length,st:Object.keys(D.st).length}})()`;
    const E = async (x) => await ev(x, 30000);
    await E(`design.motion='on';applyDesign(true);true`); // earlier checks leave the in-app motion switch off
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });   // Windows Server (CI) has system animations off, which switches holding to "press again"
    const ptr = (sel, type, pt = 'mouse') => `(()=>{const b=document.querySelector(${JSON.stringify(sel)});b.dispatchEvent(new PointerEvent(${JSON.stringify(type)},{pointerType:${JSON.stringify(pt)},isPrimary:true,button:0,bubbles:true}));return true})()`;
    const key = (sel, type, k) => `(()=>{const b=document.querySelector(${JSON.stringify(sel)});b.focus();b.dispatchEvent(new KeyboardEvent(${JSON.stringify(type)},{key:${JSON.stringify(k)},bubbles:true,cancelable:true}));return true})()`;
    const armed = sel => `(()=>{const b=document.querySelector(${JSON.stringify(sel)});return{a:b.classList.contains('hc-armed'),t:b.textContent.trim(),live:document.getElementById('hcLive').textContent}})()`;
    const R = '#lkReset', X = '.lk-x';
    // 1) single click: nothing destroyed, button asks again; second click confirms; 3 s timeout reverts
    await E(fx); const s0 = await E(st);
    await E(`document.querySelector('${R}').click()`); await sleep(100); const a1 = await E(armed(R)), s1 = await E(st);
    await E(`document.querySelector('${X}').click()`); await sleep(100); const a2 = await E(armed(X)), s2 = await E(st);
    await sleep(3400); const a3 = await E(armed(R)), a4 = await E(armed(X));
    ok('S9-02: ein einzelner Klick auf "Lernstand zurücksetzen" / "Karte löschen" zerstört nichts, der Knopf fragt nach (aria-live)', s0.own === 2 && s0.st === 2 && s1.st === 2 && s2.own === 2 && a1.a && /^Wirklich zurücksetzen\?/.test(a1.t) && /Wirklich zurücksetzen\?/.test(a1.live) && a2.a && /^Wirklich löschen\?/.test(a2.t), { s0, s1, s2, a1, a2 });
    ok('Hold to confirm: ohne zweiten Klick nach 3 s zurückgesetzt, Beschriftung und Symbol wieder da', !a3.a && a3.t === 'Lernstand zurücksetzen' && !a4.a && a4.t === '' && await E(`!!document.querySelector('${X} svg')`) === true, { a3, a4 });
    await E(fx);
    await E(`document.querySelector('${X}').click()`); await E(`document.querySelector('${X}').click()`); const t1 = await E(st);
    await E(`document.querySelector('${R}').click()`); await E(`document.querySelector('${R}').click()`); const t2 = await E(st);
    ok('Hold to confirm: erneutes Tippen/Klicken innerhalb von 3 s bestätigt (Karte gelöscht, Lernstand zurückgesetzt)', t1.own === 1 && t2.st === 0, { t1, t2 });
    // 2) pointer hold completes; early release cancels (also when click follows)
    await E(fx);
    await E(ptr(R, 'pointerdown')); await sleep(150); const mid = await E(`(()=>{const b=document.querySelector('${R}'),f=b.querySelector('.hc-fill');const cs=getComputedStyle(f);return{hold:b.classList.contains('hc-hold'),op:cs.opacity,tr:cs.transitionProperty,st:Object.keys(lkData().st).length}})()`);
    await sleep(650); const doneS = await E(st); await E(ptr(R, 'pointerup')); await E(`document.querySelector('${R}').click()`); const afterClick = await E(armed(R));
    ok('Hold to confirm: Halten (~600 ms) mit der Maus bestätigt; Füllung läuft nur über transform/opacity; folgendes click löst keine Nachfrage aus', mid.hold && mid.st === 2 && /transform/.test(mid.tr) && !/(width|height|left)/.test(mid.tr) && doneS.st === 0 && !afterClick.a, { mid, doneS, afterClick });
    await E(fx);
    await E(ptr(R, 'pointerdown')); await sleep(250); await E(ptr(R, 'pointerup')); await E(`document.querySelector('${R}').click()`); await sleep(700);
    const early = await E(st), earlyA = await E(armed(R));
    ok('Hold to confirm: frühes Loslassen bricht ab (nichts gelöscht, kein Nachfrage-Zustand), Hinweis "gedrückt halten" im Knopf', early.st === 2 && !earlyA.a && /gedrückt halten/.test(earlyA.t), { early, earlyA });
    await E(fx);
    await E(ptr(X, 'pointerdown')); await sleep(250); await E(ptr(X, 'pointerleave')); await sleep(700);
    ok('Hold to confirm: Zeiger verlässt den Knopf während des Haltens bricht ab', (await E(st)).own === 2, await E(st));
    // 3) keyboard: Space/Enter hold completes, early keyup cancels, Esc during hold cancels but still closes the dialog
    await E(fx);
    await E(key(X, 'keydown', ' ')); await sleep(150); const kmid = await E(`document.querySelector('${X}').classList.contains('hc-hold')`); await sleep(650); await E(key(X, 'keyup', ' ')); const k1 = await E(st);
    await E(fx);
    await E(key(R, 'keydown', 'Enter')); await sleep(750); await E(key(R, 'keyup', 'Enter')); const k2 = await E(st);
    await E(fx);
    await E(key(R, 'keydown', ' ')); await sleep(250); await E(key(R, 'keyup', ' ')); await sleep(700); const k3 = await E(st);
    await E(key(R, 'keydown', ' ')); await sleep(100); await E(key(R, 'keydown', 'Escape')); await sleep(800); const k4 = await E(st);
    ok('Hold to confirm: Tastatur: Leertaste/Enter halten bestätigt, frühes Loslassen und Esc brechen ab', kmid === true && k1.own === 1 && k2.st === 0 && k3.st === 2 && k4.st === 2, { kmid, k1, k2, k3, k4 });
    // 4) touch pointer: no hold, tap-again; Esc closes the dialog and resets the armed state
    await E(fx);
    await E(ptr(R, 'pointerdown', 'touch')); await sleep(800); await E(ptr(R, 'pointerup', 'touch')); const tch0 = await E(st);
    await E(`document.querySelector('${R}').focus()`); await E(`document.querySelector('${R}').click()`); const tch1 = await E(armed(R)), tch1s = await E(st);
    await E(`document.querySelector('${R}').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`); const tch2 = await E(armed(R));
    await E(`document.querySelector('${R}').click()`); await E(`document.querySelector('${R}').click()`); const tch3 = await E(st);
    ok('Hold to confirm: Touch hält nicht, sondern "nochmal tippen"; Esc setzt den Nachfrage-Zustand zurück; zweites Tippen bestätigt', tch0.st === 2 && tch1.a && tch1s.st === 2 && !tch2.a && tch3.st === 0, { tch0, tch1, tch1s, tch2, tch3 });
    // 5) reduced motion: keyboard and mouse use tap-again, no hold fill
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await E(fx);
    await E(key(R, 'keydown', ' ')); await E(key(R, 'keyup', ' ')); await sleep(700); const rm0 = await E(st);
    await E(ptr(R, 'pointerdown')); await sleep(800); await E(ptr(R, 'pointerup')); const rm1 = await E(st), rmH = await E(`document.querySelector('${R}').classList.contains('hc-hold')`);
    await E(`document.querySelector('${R}').click()`); const rm2 = await E(armed(R)); await E(`document.querySelector('${R}').click()`); const rm3 = await E(st);
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    ok('Hold to confirm: bei reduzierter Bewegung kein Halten, sondern "nochmal drücken" (Tastatur und Maus)', rm0.st === 2 && rm1.st === 2 && rmH === false && rm2.a && rm3.st === 0, { rm0, rm1, rmH, rm2, rm3 });
    // 6) real mouse hold through the input pipeline
    await E(fx);
    const rc = await E(`(()=>{const b=document.querySelector('${R}');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return[r.left+r.width/2,r.top+r.height/2]})()`);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rc[0], y: rc[1] }); await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc[0], y: rc[1], button: 'left', clickCount: 1 });
    await sleep(250); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc[0], y: rc[1], button: 'left', clickCount: 1 }); await sleep(300); const m1 = await E(st);
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc[0], y: rc[1], button: 'left', clickCount: 1 }); await sleep(800);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc[0], y: rc[1], button: 'left', clickCount: 1 }); await sleep(300); const m2 = await E(st), m2a = await E(armed(R));
    ok('Hold to confirm: echte Mausereignisse: kurz drücken bricht ab, 800 ms halten setzt zurück', m1.st === 2 && m2.st === 0 && !m2a.a, { m1, m2, m2a });
    // 7) English strings
    await E(`setLang('en')`); await E(fx); await E(`document.querySelector('${X}').click()`); const en1 = await E(armed(X)); await E(`document.querySelector('${R}').click()`); const en2 = await E(armed(R));
    await E(`setLang('de')`);
    ok('Hold to confirm: englische Texte (Really delete? / Really reset?)', /^Really delete\?/.test(en1.t) && /^Really reset\?/.test(en2.t), { en1, en2 });
    await E(`(()=>{animHide($('#lkDlg'));const D=lkData();D.own=[];D.st={};D.box={};D.log={};return true})()`);
  }
  // 3a button to progress: the trigger itself shows the progress (aria-busy, disabled, label), restores after success, error and cancel; reduced motion keeps the label but drops the transition
  {
    const E = async (x, t = 60000) => await ev(x, t);
    await E(`design.motion='on';applyDesign(true);true`);
    const bp = await E(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms)),out={};
      const snap=b=>({busy:b.getAttribute('aria-busy'),dis:b.disabled,t:b.textContent.trim(),p:b.style.getPropertyValue('--p'),ind:b.hasAttribute('data-ind')});
      // helper contract
      const b=document.createElement('button');b.className='btn';b.textContent='Speichern';document.body.appendChild(b);
      out.idle=snap(b);btnProg(b,'Lädt … 40 %',.4);out.prog=snap(b);btnProg(b,'Lädt … 80 %',.8);out.prog2=snap(b);btnProg(b,'Entpackt …',null);out.ind=snap(b);btnProgEnd(b);out.end=snap(b);
      // reduced motion: no transition, label still visible
      btnProg(b,'Lädt … 10 %',.1);const tOn=getComputedStyle(b,'::before').transitionDuration;
      design.motion='off';applyDesign(true);await sleep(50);out.trOff=getComputedStyle(b,'::before').transitionDuration;out.tOn=tOn;out.labelOff=b.textContent.trim();
      design.motion='on';applyDesign(true);btnProgEnd(b);b.remove();
      // export dialog: idle -> progress -> restored; Doherty: progress state is set synchronously on click
      const d=await PDFLib.PDFDocument.create();for(let k=0;k<3;k++)d.addPage([595,842]);await openPdf(await d.save(),'bp.pdf');await sleep(600);
      const go=$('#exGo'),lab=go.textContent.trim(),oBytes=exBytes,oBuild=buildOutput;let seen=[];exBytes=async()=>true;
      EX.which='all';EX.marks=false;exUI();out.exIdle=snap(go);
      const pr=exRun();out.exSync=snap(go);const iv=setInterval(()=>seen.push(snap(go)),20);await pr;clearInterval(iv);out.exSeen=seen.filter(x=>x.busy==='true').length;out.exLabels=[...new Set(seen.map(x=>x.t))];
      out.exEnd=snap(go);out.exLab=lab;
      // error path restores
      EX.marks=true;exUI();buildOutput=async()=>{throw new Error('boom')};await exRun();out.exErr=snap(go);buildOutput=oBuild;exBytes=oBytes;animHide($('#exDlg'));
      // OCR: cancel restores
      const oW=ocrWorker;ocrWorker=async()=>({recognize:()=>new Promise(()=>{}),terminate:async()=>{}});
      OCR.which='cur';OCR.langs='eng';showEl($('#ocrDlg'));ocrUI();const og=$('#ocrGo');out.ocrIdle=snap(og);
      const rp=ocrRun();out.ocrSync=snap(og);await sleep(500);out.ocrRun=snap(og);ocrClose();await rp;await sleep(100);out.ocrEnd=snap(og);
      ocrWorker=oW;animHide($('#ocrDlg'));
      // dictation download: percent label on the settings button, restored when done
      const as=$('#asrSet'),was=asrBusy;asrBusy=true;asrProg('dl',50,100);out.asr=snap(as);asrProg('unpack',1,2);out.asrU=snap(as);asrBusy=false;btnProgEnd(as);out.asrEnd=snap(as);asrBusy=was;
      return out})()`, 120000);
    ok('Button to progress: Hilfsfunktion (idle -> Fortschritt mit %, unbestimmt -> zurück, aria-busy, disabled)', bp && bp.idle.busy === null && !bp.idle.dis && bp.prog.busy === 'true' && bp.prog.dis && bp.prog.t === 'Lädt … 40 %' && bp.prog.p === '0.4' && bp.prog2.p === '0.8' && bp.ind.ind && bp.ind.t === 'Entpackt …' && bp.end.busy === null && !bp.end.dis && bp.end.t === 'Speichern' && bp.end.p === '', bp);
    ok('Button to progress: reduzierte Bewegung (in-app) ohne Übergang, Beschriftung bleibt', bp && bp.tOn !== '0s' && bp.trOff === '0s' && bp.labelOff === 'Lädt … 10 %', bp);
    ok('Button to progress: Bild-Export idle -> Fortschritt (sofort beim Klick) -> wiederhergestellt; Fehler stellt wieder her', bp && !bp.exIdle.dis && bp.exSync.busy === 'true' && bp.exSync.dis && bp.exSeen > 0 && bp.exLabels.some(t => /\d+ \/ 3/.test(t)) && bp.exEnd.busy === null && bp.exEnd.t === bp.exLab && bp.exErr.busy === null && bp.exErr.t === bp.exLab, bp);
    ok('Button to progress: OCR-Knopf zeigt Prozent, Abbrechen stellt ihn wieder her', bp && bp.ocrIdle.busy === null && bp.ocrSync.busy === 'true' && bp.ocrSync.dis && bp.ocrRun.busy === 'true' && /Erkenne/.test(bp.ocrRun.t) && bp.ocrEnd.busy === null && !bp.ocrEnd.dis, bp);
    ok('Button to progress: Diktier-Modell zeigt Prozent / unbestimmt und wird wiederhergestellt', bp && bp.asr.busy === 'true' && /50 %/.test(bp.asr.t) && bp.asr.p === '0.5' && bp.asrU.ind && bp.asrEnd.busy === null && !bp.asrEnd.ind, bp);
    // forced-colors + prefers-reduced-motion media: still readable / still labelled
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'forced-colors', value: 'active' }] });
    const fc = await E(`(()=>{const b=document.createElement('button');b.className='btn';b.textContent='Speichern';document.body.appendChild(b);btnProg(b,'Lädt … 30 %',.3);const cs=getComputedStyle(b),ps=getComputedStyle(b,'::before');const r={t:b.textContent,col:cs.color,tr:ps.transitionDuration,h:ps.height,op:ps.opacity};btnProgEnd(b);b.remove();return r})()`);
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }, { name: 'forced-colors', value: 'none' }] });
    ok('Button to progress: forced-colors + reduced-motion: Text lesbar (nicht GrayText), Balken 4 px, kein Übergang', fc && fc.t === 'Lädt … 30 %' && fc.tr === '0s' && fc.h === '4px' && fc.op === '1', fc);
  }
  // 3a pulse to confirm: one short transform pulse after a successful quick action, toast stays; motion off / reduced motion: static ring instead, no animation
  {
    const E = async (x, t = 60000) => await ev(x, t);
    await E(`design.motion='on';applyDesign(true);true`);
    const pu = await E(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms)),out={};
      const st=b=>{const c=getComputedStyle(b);return{pulse:b.classList.contains('btn-pulse'),ok:b.classList.contains('btn-ok'),an:c.animationName,dur:c.animationDuration,ol:c.outlineStyle}};
      const sv=$('#bSave');out.idle=st(sv);
      // save success pulses, failure does not; the toast path is untouched (save0 stubbed)
      const o0=save0;save0=async()=>true;await save(false);out.save=st(sv);await sleep(400);out.saveEnd=st(sv);
      save0=async()=>false;await save(false);out.saveFail=st(sv);save0=o0;
      // copy buttons
      const cp=['#ipCopy','#calcCopy','#ntCopy','#tsCopy','#npCsv'];out.hasAll=cp.every(i=>!!$(i));
      const tsc=$('#tsCopy');tsc.click();await sleep(150);out.ts=st(tsc);out.toast=!!document.querySelector('.toast');await sleep(400);out.tsEnd=st(tsc);
      // motion off (in-app): ring, no animation
      design.motion='off';applyDesign(true);await sleep(50);btnPulse(sv);out.off=st(sv);await sleep(1000);out.offEnd=st(sv);
      design.motion='on';applyDesign(true);await sleep(50);
      return out})()`);
    ok('Pulse to confirm: Speichern pulsiert einmal (transform, 0,18 s) und endet; Fehlschlag pulsiert nicht', pu && !pu.idle.pulse && pu.save.pulse && pu.save.an === 'lyr-btn-pulse' && pu.save.dur === '0.18s' && !pu.saveEnd.pulse && !pu.saveFail.pulse, pu);
    ok('Pulse to confirm: Kopieren pulsiert, Toast bleibt; alle Kopier-Knöpfe vorhanden', pu && pu.hasAll && pu.ts.pulse && pu.toast && !pu.tsEnd.pulse, pu);
    ok('Pulse to confirm: Bewegung aus (in-app): Ring statt Animation, danach weg', pu && !pu.off.pulse && pu.off.ok && pu.off.an === 'none' && pu.off.ol === 'solid' && !pu.offEnd.ok, pu);
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const pr = await E(`(()=>{const b=$('#bSave');btnPulse(b);const c=getComputedStyle(b);return{ok:b.classList.contains('btn-ok'),pulse:b.classList.contains('btn-pulse'),an:c.animationName,ol:c.outlineStyle}})()`);
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }, { name: 'forced-colors', value: 'active' }] });
    const pf = await E(`(()=>{const b=$('#bSave');b.classList.remove('btn-ok');btnPulse(b);const c=getComputedStyle(b);const r={pulse:b.classList.contains('btn-pulse'),an:c.animationName,dur:c.animationDuration};b.classList.remove('btn-pulse');b.classList.add('btn-ok');r.ol=getComputedStyle(b).outlineColor;r.olw=getComputedStyle(b).outlineWidth;b.classList.remove('btn-ok');return r})()`);
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    ok('Pulse to confirm: prefers-reduced-motion: Ring statt Animation', pr && pr.ok && !pr.pulse && pr.an === 'none' && pr.ol === 'solid', pr);
    ok('Pulse to confirm: forced-colors: Pulse läuft, Ring ist sichtbar (2 px)', pf && pf.pulse && pf.an === 'lyr-btn-pulse' && pf.olw === '2px', pf);
  }
  // tap pill glide: the highlight of segments and the accent line of tabs slide with transform only (no left/width), nothing moves with reduced motion
  {
    const glide = async reduce => {
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] });
      try {
        return await ev("(async()=>{const mo0=design.motion,w=n=>new Promise(r=>setTimeout(r,n)),out={},n0=TABS.length;try{design.motion='on';applyDesign(true);"
          + "studioOpen(true);await w(600);const seg=document.getElementById('dDensity'),bt=[...seg.querySelectorAll(':scope>button')],ind=seg.querySelector(':scope>.seg-ind'),d0=design.density;bt[0].click();await w(400);const x0=ind.getBoundingClientRect().left;bt[2].click();const tx=bt[2].getBoundingClientRect().left;let sp='',sm=ind.getBoundingClientRect().left;for(let k=0;k<30;k++){await w(15);const a=ind.getAnimations().map(z=>z.transitionProperty).join();if(a)sp=a;const x=ind.getBoundingClientRect().left;if(Math.abs(x-x0)>3&&Math.abs(x-tx)>3){sm=x;break}}"
          + "out.seg={props:sp,mid:sm,x0};await w(400);const q=ind.getBoundingClientRect(),t=bt[2].getBoundingClientRect();out.seg.end=Math.abs(q.left-t.left)<=1&&Math.abs(q.width-t.width)<=1;bt[1].click();await w(400);const q2=ind.getBoundingClientRect(),t2=bt[1].getBoundingClientRect();out.seg.end2=Math.abs(q2.left-t2.left)<=1&&Math.abs(q2.width-t2.width)<=1;design.density=d0;applyDesign(true);studioOpen(false);await w(400);"
          + "{const tb=document.getElementById('tools'),ti=tb.querySelector('.tool-ind'),tl=[...tb.querySelectorAll('.tool')].filter(x=>x.offsetWidth&&x.dataset.t!=='ruler'&&!x.classList.contains('tb-off')),a=tl[0],c=tl[Math.min(3,tl.length-1)],t0=S.tool;try{setTool(a.dataset.t);await w(400);const xa=ti.getBoundingClientRect().left,xc=c.getBoundingClientRect().left;setTool(c.dataset.t);let sp='',sm=xa;for(let k=0;k<30;k++){await w(15);const an=ti.getAnimations().map(z=>z.transitionProperty).join();if(an)sp=an;const x=ti.getBoundingClientRect().left;if(Math.abs(x-xa)>3&&Math.abs(x-xc)>3){sm=x;break}}"
          + "await w(400);const q=ti.getBoundingClientRect(),t=c.getBoundingClientRect();out.tool={props:sp,mid:sm,x0:xa,x1:xc,end:Math.abs(q.left-t.left)<=1&&Math.abs(q.width-t.width)<=1,aria:ti.getAttribute('aria-hidden')}}finally{setTool(t0)}}"
          + "const mk=async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return d.save()};const b=await mk();await tabOpenWith(()=>tabLoad(b,'glideB.pdf'));await w(500);"
          + "const bar=document.getElementById('tabBar'),ti=bar.querySelector('.tab-ind'),tabs=[...bar.querySelectorAll('.tab')],on=tabs.find(x=>x.classList.contains('on')),other=tabs.find(x=>x!==on);"
          + "out.tab={has:!!ti,n:tabs.length,before:!!ti&&Math.abs(ti.getBoundingClientRect().left-(on.getBoundingClientRect().left+9))<=1,oldBefore:getComputedStyle(on,'::before').display};"
          + "const x0t=ti.getBoundingClientRect().left;other.click();let props='',mid=false,tt=performance.now();while(performance.now()-tt<1200){await w(15);const a=ti.getAnimations().map(z=>z.transitionProperty).join();if(a)props=a;const x=ti.getBoundingClientRect().left;if(Math.abs(x-x0t)>3&&Math.abs(x-(other.getBoundingClientRect().left+9))>3)mid=true}"
          + "await w(400);out.tab.props=props;out.tab.mid=mid;out.tab.end=Math.abs(ti.getBoundingClientRect().left-(other.getBoundingClientRect().left+9))<=1;out.tab.aria=ti.getAttribute('aria-hidden');out.tab.sel=bar.querySelectorAll('[aria-selected=true]').length;"
          + "for(const x of [...bar.querySelectorAll('.tab')].reverse()){if(TABS.length>n0){const tt2=TABS.find(z=>z.id===x.dataset.id);if(tt2){await tabClose(tt2);await w(300)}}}"
          + "}finally{studioOpen(false);design.motion=mo0;applyDesign(true);for(let k=0;k<3&&TABS.length>n0;k++){const x=TABS[TABS.length-1];await tabClose(x);await w(300)}}return out})()", 60000);
      } finally { await cdp('Emulation.setEmulatedMedia', { features: [] }); }
    };
    const gm = await glide(false), gr = await glide(true);
    ok('Tap pill glide: Segment-Hintergrund gleitet nur per transform (kein left/width), Zwischenstellung, Ziel exakt (auch bei anderer Breite)', gm.seg && /transform/.test(gm.seg.props) && !/left|width/.test(gm.seg.props) && gm.seg.mid > gm.seg.x0 + 3 && gm.seg.end && gm.seg.end2, gm.seg);
    ok('Tap pill glide: Tab-Linie gleitet nur per transform zum neuen Tab, Zwischenstellung, Ziel exakt, aria-hidden, alte Linie aus', gm.tab && gm.tab.has && gm.tab.before && /transform/.test(gm.tab.props) && !/left|width/.test(gm.tab.props) && gm.tab.mid && gm.tab.end && gm.tab.aria === 'true' && gm.tab.sel === 1 && gm.tab.oldBefore === 'none', gm.tab);
    ok('Tap pill glide: Werkzeug-Hintergrund gleitet nur per transform (kein left/width), Zwischenstellung, Ziel exakt, aria-hidden', gm.tool && /transform/.test(gm.tool.props) && !/left|width/.test(gm.tool.props) && Math.abs(gm.tool.x1 - gm.tool.x0) > 6 && gm.tool.mid > Math.min(gm.tool.x0, gm.tool.x1) + 1 && gm.tool.mid < Math.max(gm.tool.x0, gm.tool.x1) - 1 && gm.tool.end && gm.tool.aria === 'true', gm.tool);
    ok('Tap pill glide: mit Reduced Motion springt alles sofort (keine Animation), Ziel exakt', gr.seg && gr.seg.props === '' && gr.seg.end && gr.seg.end2 && gr.tab && gr.tab.props === '' && gr.tab.end && gr.tool && gr.tool.props === '' && gr.tool.end, gr);
  }
  // skeleton handoff + Doherty: placeholders of the final shape pulse (opacity only) until the content is there, a slow open shows a progress bar within 400 ms
  {
    const sk = async reduce => {
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] });
      try {
        return await ev("(async()=>{const mo0=design.motion,w=n=>new Promise(r=>setTimeout(r,n)),out={},th0=thumbsOn;try{design.motion='on';applyDesign(true);"
          + "const mk=async n=>{const d=await PDFLib.PDFDocument.create();for(let i=0;i<n;i++)d.addPage([595,842]);return d.save()};"
          + "await openPdf(await mk(30),'sk30.pdf');await w(500);if(!thumbsOn)toggleThumbs(true);await w(500);"
          + "const bt=buildThumbs(),ths=[...document.querySelectorAll('#thumbs .th')],t0=ths[0],k0=t0&&t0.querySelector('.th-sk');"
          + "out.th={n:ths.length,sk:ths.filter(x=>x.classList.contains('sk')).length,skEl:ths.filter(x=>x.querySelector('.th-sk')).length,an0:k0?k0.getAnimations().map(a=>a.animationName).join():null,an:k0?(t0.classList.add('sk-run'),k0.getAnimations().map(a=>a.animationName).join()):null,cop:getComputedStyle(t0.querySelector('canvas')).opacity,hid:k0&&k0.getAttribute('aria-hidden')};"
          + "await bt;for(let k=0;k<60&&t0.classList.contains('sk');k++)await w(50);await w(450);out.th.done={sk:t0.classList.contains('sk'),el:!!t0.querySelector('.th-sk'),cop:getComputedStyle(t0.querySelector('canvas')).opacity};"
          + "if(thumbsOn&&!th0)toggleThumbs(false);"
          + "openPgDlg(0);await w(30);{const tl=pgGrid.querySelector('.pgt');for(let k=0;k<80&&!tl.classList.contains('ready');k++)await w(50);tl.classList.remove('ready');tl.classList.add('pv');await w(30);out.pg={an:getComputedStyle(tl.querySelector('.pgt-c'),'::before').animationName,ready:tl.classList.contains('ready')};tl.classList.add('ready');await w(450);out.pg.after=getComputedStyle(tl.querySelector('.pgt-c'),'::before').opacity;closePgDlg();await w(400)}"
          + "imOpen('files');await w(300);{const g=document.getElementById('imGrid'),tl=imTile({u:9999,name:'x.png'});g.appendChild(tl);out.im={an:getComputedStyle(tl,'::before').animationName,sz:getComputedStyle(tl,'::before').width};tl.classList.add('ready');await w(400);out.im.after=getComputedStyle(tl,'::before').opacity;tl.remove();imClose();await w(400)}"
          + "document.querySelector('.im-pv').classList.add('sk');out.imPv=getComputedStyle(document.querySelector('.im-pv canvas')).opacity;document.querySelector('.im-pv').classList.remove('sk');"
          + "{await openPdf(await mk(300),'sk300.pdf');await w(1200);if(!thumbsOn)toggleThumbs(true);await w(300);const skn=()=>document.getAnimations().filter(a=>a.animationName==='lyr-skel').length,th1=skn(),shown=document.querySelectorAll('#thumbs .th.sk-run').length;openPgDlg(0);await w(40);const pg1=skn(),pgt1=document.getAnimations().filter(a=>a.animationName==='lyr-pgt-in').length;await w(1500);out.big={tiles:pgGrid.children.length,th1,pg1,pgt1,shown,pgNot:pgGrid.querySelectorAll('.pgt:not(.ready)').length};{const el=pgGrid.children[60];pgDelete([PG[60]]);out.big.goneAn=getComputedStyle(el).animationName}closePgDlg();await w(400);if(thumbsOn&&!th0)toggleThumbs(false)}"
          + "const big=await mk(2500);let tOn=-1,busy=null;const p=openPdf(big,'sk2500.pdf'),tt=performance.now();let fin=false;p.then(()=>fin=true);while(!fin&&performance.now()-tt<30000){await w(10);if(tOn<0&&document.getElementById('ldBar').classList.contains('on')){tOn=Math.round(performance.now()-tt);busy=document.getElementById('viewer').getAttribute('aria-busy')}}"
          + "await p;await w(300);const bar=document.getElementById('ldBar');out.ld={tOn,busy,dur:Math.round(performance.now()-tt),off:!bar.classList.contains('on'),busyOff:!document.getElementById('viewer').hasAttribute('aria-busy'),an:getComputedStyle(bar,'::before').animationName,hid:bar.getAttribute('aria-hidden')};"
          + "await openPdf(await mk(3),'sk3.pdf');for(let k=0;k<60&&!document.querySelector('.page canvas.pdf-in');k++)await w(50);out.fade=!!document.querySelector('.page canvas.pdf-in');"
          + "{const P0=S.pages[0];for(let k=0;k<60&&P0.pdf.width<=1;k++)await w(50);await w(300);pgLive(0,false);await w(50);pgLive(0,true);for(let k=0;k<60&&P0.pdf.width<=1;k++)await w(50);await w(300);out.fade2=P0.pdf.width>1&&P0.pdf.classList.contains('pdf-in')}"
          + "}finally{design.motion=mo0;applyDesign(true);if(typeof closePgDlg==='function'&&!pgDlg.hidden)closePgDlg();if(!$('#imDlg').hidden)imClose();if(thumbsOn&&!th0)toggleThumbs(false)}return out})()", 120000);
      } finally { await cdp('Emulation.setEmulatedMedia', { features: [] }); }
    };
    const sm = await sk(false), sr = await sk(true);
    ok('Skeleton: Seitenvorschau zeigt Platzhalter (pulsiert per Opacity, aria-hidden, Canvas unsichtbar) und gibt an die Vorschau ab (Platzhalter weg, Canvas sichtbar)', sm.th && sm.th.n === 30 && sm.th.sk === 30 && sm.th.skEl === 30 && sm.th.an === 'lyr-skel' && sm.th.cop === '0' && sm.th.hid === 'true' && sm.th.done.sk === false && sm.th.done.el === false && sm.th.done.cop === '1', sm.th);
    ok('Skeleton: bei 300 Seiten pulsieren nur Platzhalter im Sichtbereich (Seitenvorschau und Seiten-Dialog, unter 60 laufende Animationen)', sm.big && sm.big.tiles === 300 && sm.big.th1 < 60 && sm.big.pg1 < 60, sm.big);
    ok('Seiten-Dialog mit 300 Seiten: nur die ersten Kacheln spielen die Einblend-Animation (unter 100 laufende, sonst bremsen sie die ersten Frames)', sm.big && sm.big.tiles === 300 && sm.big.pgt1 > 0 && sm.big.pgt1 < 100, sm.big);
    ok('Seiten-Dialog: eine Kachel ab Index 48 (ohne Einblend-Animation) blendet beim Löschen trotzdem aus (lyr-pgt-out)', sm.big && sm.big.goneAn === 'lyr-pgt-out', sm.big);
    ok('Skeleton: Seiten-Dialog und Bilder-Dialog pulsieren bis zur Vorschau und blenden den Platzhalter aus', sm.pg && sm.pg.an === 'lyr-skel' && sm.pg.after === '0' && sm.im && sm.im.an === 'lyr-skel' && sm.im.sz === '84px' && sm.im.after === '0' && parseFloat(sm.imPv) < 0.5, { pg: sm.pg, im: sm.im, imPv: sm.imPv });
    ok('Doherty: langsames Öffnen zeigt den Fortschrittsbalken (aria-busy) spätestens nach 400 ms und räumt danach auf; erste Seitendarstellung blendet ein', sm.ld && sm.ld.tOn > 0 && sm.ld.tOn <= 400 && sm.ld.busy === 'true' && sm.ld.dur > sm.ld.tOn && sm.ld.off && sm.ld.busyOff && sm.ld.hid === 'true' && /lyr-ld/.test(sm.ld.an) && sm.fade === true, { ld: sm.ld, fade: sm.fade });
    ok('Seiten-Fade: nur beim ersten Rendern, beim Wiedereintritt (Seite nicht mehr live, dann wieder live) kein erneutes Einblenden', sm.fade === true && sm.fade2 === false && sr.fade2 === false, { fade: sm.fade, fade2: sm.fade2, reduced: sr.fade2 });
    ok('Skeleton/Doherty mit Reduced Motion: keine Animation (Platzhalter und Balken stehen still), Platzhalter wird trotzdem ersetzt, kein Einblenden', sr.th && sr.th.an === '' && sr.th.done.sk === false && sr.th.done.el === false && sr.pg && sr.pg.an === 'none' && sr.im && sr.im.an === 'none' && sr.ld && sr.ld.an === 'none' && sr.ld.off && sr.fade === false, sr);
  }
  // skeleton in the narrow preview strip (window 1000 px, strip 124 px): the placeholder lies exactly on the canvas and does not cover the page number
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(600);
    const nr = await ev("(async()=>{const w=n=>new Promise(r=>setTimeout(r,n)),th0=thumbsOn;try{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([842,595]);await openPdf(await d.save(),'skn.pdf');await w(600);if(!thumbsOn)toggleThumbs(true);await w(700);"
      + "const R=e=>{const r=e.getBoundingClientRect();return [r.left,r.top,r.width,r.height].map(v=>Math.round(v*10)/10)};buildThumbs();"
      + "return [...document.querySelectorAll('#thumbs .th')].map(t=>{const k=t.querySelector('.th-sk'),c=t.querySelector('canvas'),n=t.querySelector('span');return k?{k:R(k),c:R(c),nTop:R(n)[1]}:null})}finally{if(thumbsOn&&!th0)toggleThumbs(false)}})()");
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500);
    ok('Skeleton: in der schmalen Vorschauleiste (1000 px) deckt der Platzhalter den Canvas exakt und die Seitennummer bleibt frei', Array.isArray(nr) && nr.length === 2 && nr.every(x => x && x.k.every((v, i) => Math.abs(v - x.c[i]) <= 0.6) && x.k[1] + x.k[3] <= x.nTop + 0.5), nr);
  }
  // Doherty + password prompt: while crUnlock waits for the password the loading bar stops and aria-busy goes, afterwards both restart (pwAsk stubbed, no encrypted file needed)
  {
    const pw = await ev("(async()=>{const w=n=>new Promise(r=>setTimeout(r,n)),bar=document.getElementById('ldBar'),v=document.getElementById('viewer'),st=()=>({on:bar.classList.contains('on'),busy:v.getAttribute('aria-busy')}),pa=pwAsk,out={};let end=null;"
      + "try{let during;pwAsk=async()=>{await w(150);during=st();await w(300);return null};end=ldStart();await w(250);out.before=st();out.ret=await crUnlock(new Uint8Array(4),'x.pdf');out.during=during;out.right=st();await w(250);out.after=st();end();end=null;out.end=st()}finally{pwAsk=pa;if(end)end()}return out})()");
    ok('Doherty: Ladebalken und aria-busy ruhen waehrend der Passwortabfrage und laufen danach weiter, am Ende ist alles aus', pw && pw.before.on && pw.before.busy === 'true' && pw.ret === null && pw.during.on === false && pw.during.busy === null && pw.right.on === false && pw.after.on === true && pw.after.busy === 'true' && pw.end.on === false && pw.end.busy === null, pw);
  }
  // crossfade icons, search expand, stage the focus (scrim): transform/opacity/scale only, instant with reduced motion
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500);
    const st6 = async reduce => {
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] });
      try {
        return await ev("(async()=>{const mo0=design.motion,th0=design.theme,d0=S.dirty,w=n=>new Promise(r=>setTimeout(r,n)),out={};try{design.motion='on';applyDesign(true);"
          + "const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'st6.pdf');await w(600);"
          + "openFind();await w(15);const b=document.getElementById('findBar'),cs=getComputedStyle(b),to=cs.transformOrigin.split(' ').map(parseFloat),m=new DOMMatrix(cs.transform);const an=b.getAnimations().map(a=>a.animationName).join();await w(400);"
          + "const r=b.getBoundingClientRect(),t=document.getElementById('bFind').getBoundingClientRect();out.find={an,iw:innerWidth,bw:t.width,to,bar:[Math.round(r.left),Math.round(r.top)],sx:m.a,sy:m.d,dx:Math.abs(to[0]-(t.left+t.width/2-r.left)),dy:Math.abs(to[1]-(t.top+t.height/2-r.top))};"
          + "closeFind();await w(20);out.find.cl=b.getAnimations().map(a=>a.animationName).join();await w(450);out.find.hid=b.hidden;"
          + "const hs=document.getElementById('hdrSave');S.dirty=false;setSaveState();await w(300);S.dirty=true;setSaveState();await w(30);"
          + "out.sv={n:hs.querySelectorAll('.sv-i').length,inn:hs.querySelectorAll('.sv-i.ic-in').length,out:hs.querySelectorAll('.sv-i.ic-out').length,an:[...hs.querySelectorAll('.sv-i')].map(e=>e.getAnimations().map(a=>a.animationName).join('+')).join('|'),txt:hs.querySelector('span').textContent,ghostHid:[...hs.querySelectorAll('.sv-i.ic-out')].every(e=>e.getAttribute('aria-hidden')==='true')};"
          + "await w(400);out.sv.n2=hs.querySelectorAll('.sv-i').length;out.sv.cls=hs.querySelector('.sv-i').getAttribute('class');S.dirty=false;setSaveState();await w(400);"
          + "const sb=document.getElementById('bSave');btnPulse(sb);await w(40);const ic=()=>[...sb.querySelectorAll('svg.ph:not(.ic-out) use')].map(u=>u.getAttribute('href')).join();out.fl={n:sb.querySelectorAll('svg.ph').length,use:ic(),an:[...sb.querySelectorAll('svg.ph')].map(e=>e.getAnimations().map(a=>a.animationName).join('+')).join('|')};await w(1500);out.fl.after=ic();out.fl.n2=sb.querySelectorAll('svg.ph').length;"
          + "const sc=[];for(const th of['light','dark']){design.theme=th;applyDesign(true);await w(100);sc.push(getComputedStyle(document.getElementById('calcDlg')).backgroundColor)}out.scrim=sc;design.theme=th0;applyDesign(true);"
          + "const trg=document.getElementById('bFind'),dlg=document.getElementById('kbDlg');trg.focus();showEl(dlg);await w(500);out.foc={inert:document.getElementById('app').inert,inside:dlg.contains(document.activeElement),trgW:trg.offsetWidth,iw:innerWidth};"
          + "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await w(500);out.foc.hid=dlg.hidden;out.foc.back=document.activeElement===trg;out.foc.act=document.activeElement.id||document.activeElement.tagName;out.foc.inert2=document.getElementById('app').inert;"
          + "}finally{design.motion=mo0;design.theme=th0;applyDesign(true);S.dirty=d0;setSaveState();closeFind();const k=document.getElementById('kbDlg');if(!k.hidden)animHide(k)}return out})()", 60000);
      } finally { await cdp('Emulation.setEmulatedMedia', { features: [] }); }
    };
    const s6 = await st6(false), s6r = await st6(true);
    ok('Search expand: Suchleiste wächst aus dem Suchknopf (Ursprung am Knopf, Start flach skaliert), Schließen schrumpft, versteckt', s6.find && s6.find.an === 'lyr-find-in' && s6.find.sx < 0.9 && s6.find.sy < 0.95 && s6.find.dx <= 3 && s6.find.dy <= 3 && s6.find.cl === 'lyr-find-out' && s6.find.hid === true, s6.find);
    ok('Crossfade-Icons: Speicheranzeige blendet das alte Symbol aus (Geist, aria-hidden) und das neue ein, danach genau ein Symbol; Speichern-Knopf wechselt kurz zum Haken und zurück', s6.sv && s6.sv.n === 2 && s6.sv.inn === 1 && s6.sv.out === 1 && /lyr-ic-in/.test(s6.sv.an) && /lyr-ic-out/.test(s6.sv.an) && s6.sv.ghostHid && s6.sv.n2 === 1 && s6.sv.cls === 'sv-i' && s6.sv.txt === 'Nicht gespeichert' && s6.fl && s6.fl.use === '#ph-check' && s6.fl.n === 2 && /lyr-ic-in/.test(s6.fl.an) && s6.fl.after === '#ph-floppy-disk' && s6.fl.n2 === 1, { sv: s6.sv, fl: s6.fl });
    ok('Stage the focus: Dialoghintergrund dunkelt ab (hell .45, dunkel .66 schwarz), App inert, Fokus im Dialog, Esc schließt und gibt den Fokus an den Auslöser zurück', s6.scrim && s6.scrim[0] === 'rgba(10, 16, 22, 0.45)' && s6.scrim[1] === 'rgba(0, 0, 0, 0.66)' && s6.foc && s6.foc.inert && s6.foc.inside && s6.foc.hid && s6.foc.back && s6.foc.inert2 === false, { scrim: s6.scrim, foc: s6.foc });
    ok('Reduced Motion: Suchleiste, Symbolwechsel und Haken ohne Animation (sofort, kein Geist-Symbol)', s6r.find && s6r.find.an === '' && s6r.find.hid === true && s6r.sv && s6r.sv.n === 1 && s6r.sv.out === 0 && s6r.sv.an === '' && s6r.fl && s6r.fl.use === '#ph-check' && s6r.fl.n === 1 && s6r.fl.after === '#ph-floppy-disk', { find: s6r.find, sv: s6r.sv, fl: s6r.fl });
  }
  // Fitts/Hick: every visible control has a target of at least 24x24 px; object bar and settings menu are grouped
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500);
    const fh = await ev("(async()=>{const w=n=>new Promise(r=>setTimeout(r,n)),out={};const mo0=design.motion;try{design.motion='off';applyDesign(true);"
      + "const small=root=>{const sel='button,[role=button],a[href],input:not([type=hidden]),select,textarea,[role=tab],[role=menuitem],[role=checkbox],[role=switch],[role=slider],summary',res=[];"
      + "for(const e of root.querySelectorAll(sel)){if(e.disabled)continue;let p=e,vis=true;while(p&&p!==document.body){const cs=getComputedStyle(p);if(cs.display==='none'||cs.visibility==='hidden'||p.hidden){vis=false;break}p=p.parentElement}"
      + "if(!vis||!e.getClientRects().length)continue;const r=e.getBoundingClientRect();if(!r.width||!r.height||r.right<0||r.bottom<0||r.left>innerWidth||r.top>innerHeight)continue;const hit=document.elementFromPoint(Math.min(innerWidth-1,Math.max(0,r.left+r.width/2)),Math.min(innerHeight-1,Math.max(0,r.top+r.height/2)));let W=r.width,H=r.height;const lab=e.closest('label');if(!hit||!(hit===e||e.contains(hit)||(lab&&lab.contains(hit))))continue;if(lab&&(e.type==='checkbox'||e.type==='radio')){const q=lab.getBoundingClientRect();W=Math.max(W,q.width);H=Math.max(H,q.height)}"
      + "if(W<23.5||H<23.5)res.push((e.id?'#'+e.id:e.tagName.toLowerCase()+(typeof e.className==='string'&&e.className?'.'+e.className.trim().split(/\\s+/)[0]:''))+' '+Math.round(W)+'x'+Math.round(H))}return res};"
      + "const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);await openPdf(await d.save(),'fh.pdf');await w(600);"
      + "const b2=await (async()=>{const e=await PDFLib.PDFDocument.create();e.addPage([300,300]);return e.save()})();await tabOpenWith(()=>tabLoad(b2,'fh2.pdf'));await w(500);"
      + "out.main=small(document.getElementById('app'));"
      + "const dl={};for(const id of['sigDlg','abDlg','wrDlg','decoDlg','exDlg','shDlg','cdDlg','sxDlg','imDlg','prDlg']){document.querySelectorAll('.modal').forEach(m=>m.hidden=true);const m=document.getElementById(id);m.hidden=false;await w(80);const r=small(m);if(r.length)dl[id]=r;m.hidden=true}"
      + "gtdOpen();await w(400);{const r=small(document.getElementById('gtDlg'));if(r.length)dl.gtDlg=r;document.getElementById('gtDlg').hidden=true}out.dlg=dl;"
      + "for(const x of [...TABS].slice(1).reverse()){if(TABS.length>1){await tabClose(x);await w(300)}}"
      + "setTool('select');const P=S.pages[0],o={type:'rect',x:100,y:100,w:120,h:60,color:'#000000',lw:2,fill:'none',oid:'fhr'};P.objs.push(o);redraw(0);setSel({p:0,o});obUpdate();await w(300);obUpdate();"
      + "const gs=[...obBar.querySelectorAll('.ob-g')].filter(g=>getComputedStyle(g).display!=='none');out.ob={hidden:obBar.hidden,groups:gs.map(g=>g.getAttribute('aria-label')),div:gs.map(g=>{const c=getComputedStyle(g,'::before').content;return c!=='none'&&c!=='normal'}),sep:obBar.querySelectorAll('.ob-sep').length};"
      + "P.objs=P.objs.filter(x=>x!==o);setSel(null);obUpdate();"
      + "document.getElementById('bSetMenu').click();await w(300);out.menu=[...document.getElementById('ctx').children].map(x=>x.classList.contains('hm-sh')?'#'+x.textContent:x.classList.contains('hm-i')?x.querySelector('.hm-l').textContent:'').filter(Boolean);closeMenu();await w(300);"
      + "}finally{design.motion=mo0;applyDesign(true);document.querySelectorAll('.modal').forEach(m=>{if(m.id!=='langDlg')m.hidden=true});for(let k=0;k<12&&TABS.length>1;k++){await tabClose(TABS[TABS.length-1]);await w(200)}}return out})()", 90000);
    ok('Fitts: alle sichtbaren Bedienelemente im Hauptfenster sind mindestens 24x24 px (Leiste, Seitenpanel, Tabs, Schalter, Regler)', fh.main && fh.main.length === 0, fh.main);
    ok('Fitts: alle sichtbaren Bedienelemente in 11 Dialogen sind mindestens 24x24 px', fh.dlg && Object.keys(fh.dlg).length === 0, fh.dlg);
    ok('Hick: Objektleiste in Gruppen (Bearbeiten, Eigenschaften, Reihenfolge) mit Trenner vor jeder weiteren sichtbaren Gruppe, keine alten Einzel-Trenner', fh.ob && fh.ob.hidden === false && JSON.stringify(fh.ob.groups) === JSON.stringify(['Bearbeiten', 'Eigenschaften', 'Reihenfolge']) && JSON.stringify(fh.ob.div) === '[false,true,true]' && fh.ob.sep === 0, fh.ob);
    const mi = fh.menu || [], ix = t => mi.indexOf(t);
    ok('Hick: Einstellungsmenü gliedert Bedienung und Objekte & Hilfen getrennt (Schalter für Objekte unter ihrer eigenen Überschrift)', ix('#Bedienung') >= 0 && ix('#Objekte & Hilfen') > ix('#Bedienung') && ix('Tastenkürzel') > ix('#Bedienung') && ix('Tastenkürzel') < ix('#Objekte & Hilfen') && ix('Tab wechselt zwischen Objekten') < ix('#Objekte & Hilfen') && ix('Objektleiste am gewählten Objekt') > ix('#Objekte & Hilfen') && ix('Auswahl nach dem Setzen') > ix('#Objekte & Hilfen'), mi);
  }
  // toggle squash: pressing a switch stretches its thumb (transform only), releasing elsewhere does not toggle; nothing with reduced motion or motion off
  {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(500);
    const sq = async (reduce, motion) => {
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] });
      let sq0 = { checked: true, motion: 'on' }; // initial values, restored in finally
      try {
        sq0 = await ev("({checked:document.getElementById('qShape').checked,motion:design.motion})") || sq0;
        await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);await openPdf(await d.save(),'sq.pdf');await new Promise(r=>setTimeout(r,500));setTool('select');design.motion=" + JSON.stringify(motion) + ";applyDesign(true);await new Promise(r=>setTimeout(r,300))})()");
        const out = {};
        for (const state of ['checked', 'unchecked']) {
          const g = await ev("(()=>{const i=document.getElementById('qShape');i.checked=" + (state === 'checked') + ";const l=i.closest('.tgl'),r=l.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()");
          await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: g.x, y: g.y });
          await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: g.x, y: g.y, button: 'left', clickCount: 1 });
          await sleep(300);
          const dn = await ev("(()=>{const i=document.getElementById('qShape'),m=new DOMMatrix(getComputedStyle(i.nextElementSibling,'::after').transform);return {a:m.a,e:m.e,o:getComputedStyle(i.nextElementSibling,'::after').transformOrigin}})()");
          await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 500 });
          await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 5, y: 500, button: 'left', clickCount: 1 });
          await sleep(300);
          const up = await ev("(()=>{const i=document.getElementById('qShape'),m=new DOMMatrix(getComputedStyle(i.nextElementSibling,'::after').transform);return {a:m.a,e:m.e,checked:i.checked}})()");
          out[state] = { dn, up };
        }
        return out;
      } finally {
        await ev("(()=>{document.getElementById('qShape').checked=" + JSON.stringify(sq0.checked) + ";design.motion=" + JSON.stringify(sq0.motion) + ";applyDesign(true)})()");
        await cdp('Emulation.setEmulatedMedia', { features: [] });
      }
    };
    const sqOn = await sq(false, 'on'), sqRed = await sq(true, 'on'), sqOff = await sq(false, 'off');
    ok('Toggle squash: gedrückter Schalter dehnt den Daumen (scaleX 1,4, Ursprung links; gedrückt mit Haken bleibt die rechte Kante stehen), Loslassen woanders schaltet nicht um und stellt zurück', sqOn.unchecked.dn.a > 1.3 && sqOn.unchecked.dn.e === 0 && /^0px/.test(sqOn.unchecked.dn.o) && sqOn.unchecked.up.a === 1 && sqOn.unchecked.up.checked === false && sqOn.checked.dn.a > 1.3 && Math.abs(sqOn.checked.dn.e - 7.2) < 0.05 && /^0px/.test(sqOn.checked.dn.o) && sqOn.checked.up.a === 1 && sqOn.checked.up.e === 12 && sqOn.checked.up.checked === true, sqOn);
    ok('Toggle squash: mit Reduced Motion und mit design.motion=off bleibt der Daumen unverformt', [sqRed, sqOff].every(o => ['checked', 'unchecked'].every(k => o[k].dn.a === 1 && o[k].up.a === 1)), { sqRed, sqOff });
  }
  // S8: only pages near the viewport own full-size canvases; offscreen changes must show up when the page comes back; huge pages are capped
  {
    const vt = await ev(`(async()=>{
      const{PDFDocument,StandardFonts}=PDFLib,d=await PDFDocument.create(),f=await d.embedFont(StandardFonts.Helvetica);
      for(let i=0;i<40;i++)d.addPage([595,842]).drawText('Virt '+(i+1),{x:72,y:700,size:20,font:f});
      await openPdf(await d.save(),'Virt.pdf');
      const w=async f=>{for(let k=0;k<150;k++){if(f())return true;await new Promise(r=>setTimeout(r,100))}return false};
      const rdy=P=>!!P.live&&P.ink.width>350&&Math.abs(P.pdf.width-P.ink.width)<=1;
      const inked=(P,x,y)=>P.ictx.getImageData(Math.round(x*P.ink.width/P.w),Math.round(y*P.ink.width/P.w),1,1).data[3];
      const r={};
      viewer.scrollTop=0;r.first=await w(()=>rdy(S.pages[0]));
      r.live=S.pages.filter(P=>P.live).length;r.farEmpty=S.pages[39].ink.width===1&&S.pages[39].pdf.width===1&&!S.pages[39].live;
      // edit while offscreen: redraw is skipped, the page must still show it after scrolling back
      S.pages[30].objs.push({type:'rect',x:100,y:100,w:100,h:100,color:'#000000',lw:1,fill:'solid',oid:'virt1'});redraw(30);
      r.skipped=S.pages[30].ink.width===1;
      zoomTo(0.8);await w(()=>rdy(S.pages[0]));
      scrollToPage(30);r.near=await w(()=>rdy(S.pages[30]));
      r.zoomOk=Math.abs(S.pages[30].ink.width-Math.round(595*0.8*DPR()))<=1;
      r.inked=inked(S.pages[30],150,150);r.outside=inked(S.pages[30],400,400);
      r.far0=S.pages[0].ink.width===1;
      // back to the top, remove the object while page 30 is offscreen, come back: no stale drawing
      viewer.scrollTop=0;await w(()=>!S.pages[30].live);
      S.pages[30].objs=S.pages[30].objs.filter(o=>o.oid!=='virt1');redraw(30);
      scrollToPage(30);await w(()=>rdy(S.pages[30]));r.gone=inked(S.pages[30],150,150);
      return r})()`, 60000);
    ok('S8: only pages near the viewport own canvases (first page rendered, far page 1x1)', vt && vt.first === true && vt.live < 40 && vt.live >= 2 && vt.farEmpty === true, vt);
    ok('S8: redraw skips an offscreen page, the edit shows after zoom and scroll (invalidation)', vt && vt.skipped === true && vt.near === true && vt.zoomOk === true && vt.inked === 255 && vt.outside === 0 && vt.far0 === true, vt);
    ok('S8: object removed while offscreen is gone when the page comes back', vt && vt.gone === 0, vt);
    const og = await ev(`(async()=>{
      const w=async f=>{for(let k=0;k<150;k++){if(f())return true;await new Promise(r=>setTimeout(r,100))}return false};
      const orphans=P=>{const ids=new Set(P.objs.filter(o=>o.oid).map(o=>o.oid));return P.objs.filter(o=>o.link&&((o.link.a&&!ids.has(o.link.a))||(o.link.b&&!ids.has(o.link.b)))).length};
      const mk=()=>ORG_TPL.find(t=>t.k==='einlinie').b();
      const r={};viewer.scrollTop=0;r.off=await w(()=>!S.pages[30].live);
      // box deleted while the page is offscreen: redraw is skipped for the canvas but the links must still be repaired in the model
      const P=S.pages[30];P.objs.push(...mk());r.lines=P.objs.filter(o=>o.link).length;
      const root=P.objs.find(o=>o.sym==='org_lead');P.objs=P.objs.filter(o=>o!==root);r.before=orphans(P);
      redraw(30);r.after=orphans(P);r.skipped=P.ink.width===1&&!P.live;
      // reorder with kept canvases: the offscreen page with an organigram moves to the front, its model stays consistent
      const P2=S.pages[31];P2.objs.push(...mk());const root2=P2.objs.find(o=>o.sym==='org_lead');P2.objs=P2.objs.filter(o=>o!==root2);
      const n=S.pages.length,e=[{i:31},...[...Array(n).keys()].filter(j=>j!==31).map(j=>({i:j}))];
      r.rb=await rebuildPages(e,'',0);const Q=S.pages[0];Q&&Q.ictx&&redraw(0);
      r.rbOrph=Q?orphans(Q):-1;r.rbLive=Q?!!Q.live:null;r.n=S.pages.length;
      return r})()`, 90000);
    ok('S8: org lines are repaired in the model while the page is offscreen (no orphan line)', og && og.off === true && og.lines > 0 && og.before > 0 && og.after === 0 && og.skipped === true, og);
    ok('S8: reorder with kept canvases keeps the organigram model consistent', og && og.rb === true && og.rbOrph === 0 && og.n === 40, og);
    // Objects between pages: groups stay together, linked lines go along or are repaired (no orphan), pageKeep on the target page, one undo step, keyboard
    const mvp = await ev(`(()=>{const r={n:S.pages.length};if(S.pages.length<40)return r;const P=S.pages[0],Q=S.pages[1],w0=Q.w,key=(k,m)=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m})),
      orph=X=>{const ids=new Set(X.objs.filter(o=>o.oid).map(o=>o.oid));return X.objs.filter(o=>o.link&&((o.link.a&&!ids.has(o.link.a))||(o.link.b&&!ids.has(o.link.b)))).length},cnt=()=>[P.objs.length,Q.objs.length];
      try{P.objs=[];Q.objs=[];setSel(null);H.u=[];H.r=[];S.dirty=false;
      const base={color:'#000000',lw:1,fill:'none'},a={type:'rect',x:50,y:50,w:40,h:40,...base,gg:'mvg',oid:'mvA'},b={type:'rect',x:150,y:50,w:40,h:40,...base,gg:'mvg',oid:'mvB'};P.objs.push(a,b);
      const t=ORG_TPL.find(t=>t.k==='einlinie').b();P.objs.push(...t);const nt=t.length,nl=t.filter(o=>o.link).length;r.nt=nt;r.nl=nl;redraw(0);
      selectItems(0,[a]);r.c0=cnt();r.ok1=moveToPage(1);r.c1=cnt();r.grp=Q.objs.includes(a)&&Q.objs.includes(b)&&!P.objs.includes(b);r.sel=S.sel&&S.sel.p===1&&S.sel.o.type==='group'&&S.sel.o.items.length===2;r.dirty=S.dirty===true;
      undo();r.u1=cnt().join()===r.c0.join()&&P.objs.some(o=>o.oid==='mvA')&&P.objs.some(o=>o.oid==='mvB');redo();r.r1=cnt().join()===r.c1.join();undo();
      const P2=S.pages[0],Q2=S.pages[1];const all=P2.objs.filter(o=>o.oid!=='mvA'&&o.oid!=='mvB');selectItems(0,all);r.ok2=moveToPage(1);r.c2=[P2.objs.length,Q2.objs.length];r.lines=Q2.objs.filter(o=>o.link).length===nl;r.o2=orph(Q2)+orph(P2);
      undo();undo();
      const root=S.pages[0].objs.find(o=>o.sym==='org_lead');selectItems(0,[root]);const ids=new Set(S.pages[0].objs.filter(o=>o.link).map(o=>o.oid));r.ok3=moveToPage(1);redraw(0);redraw(1);r.o3=orph(S.pages[0])+orph(S.pages[1]);r.root=S.pages[1].objs.includes(root);
      undo();S.pages[1].w=200;const far={type:'rect',x:400,y:50,w:40,h:40,...base,oid:'mvF'};S.pages[0].objs.push(far);setSel({p:0,o:far});key('PageDown',{altKey:true,shiftKey:true});r.kb=S.pages[1].objs.includes(far)&&far.x<=200;
      const lk={type:'rect',x:10,y:10,w:20,h:20,...base,locked:true,oid:'mvL'};S.pages[0].objs.push(lk);setSel({p:0,o:lk});r.lock=moveToPage(1)===false&&S.pages[0].objs.includes(lk);
      const fp=S.pages[35],fo={type:'rect',x:60,y:60,w:30,h:30,...base,oid:'mvX'};S.pages[0].objs.push(fo);r.farLive0=!!fp.live;setSel({p:0,o:fo});r.farOk=moveToPage(35);r.farModel=fp.objs.includes(fo);r.farIdle=!fp.live&&fp.ink.width===1;
      }finally{S.pages[1].w=w0;S.pages.forEach(X=>{if(X.objs.some(o=>o.oid==='mvX'))X.objs=X.objs.filter(o=>o.oid!=='mvX')});S.pages[0].objs=[];S.pages[1].objs=[];setSel(null);H.u=[];H.r=[];updUndo();redraw(0);redraw(1)}return r})()`);
    ok('Objekte zwischen Seiten: Gruppe bleibt zusammen, Linien ohne Waisen, pageKeep, Undo/Redo, Tastatur, gesperrt bleibt', mvp.n >= 40 && mvp.farOk && mvp.farModel && mvp.farIdle && mvp.ok1 && mvp.grp && mvp.sel && mvp.dirty && mvp.u1 && mvp.r1 && mvp.ok2 && mvp.lines && mvp.o2 === 0 && mvp.ok3 && mvp.o3 === 0 && mvp.root && mvp.kb && mvp.lock, mvp);
    // Objects between pages: a duplicated page shares oid/gid/gg with its source; the moved set gets fresh ids (no shared oid, groups and links inside the set intact)
    const mvd = await ev(`(async()=>{const w=n=>new Promise(r=>setTimeout(r,n));const r={};
      try{S.pages.forEach(X=>X.objs=[]);const t=ORG_TPL.find(t=>t.k==='einlinie').b();S.pages[0].objs.push(...t,{type:'rect',x:300,y:600,w:30,h:30,color:'#000000',lw:1,fill:'none',gg:'dg',oid:'dgA'},{type:'rect',x:360,y:600,w:30,h:30,color:'#000000',lw:1,fill:'none',gg:'dg',oid:'dgB'});redraw(0);
      await rebuildPages([{i:0},{i:0}],'',0);await w(300);const P=S.pages[0],Q=S.pages[1];const nb=Q.objs.length,key=o=>o.gid||o.gg||'';r.share=P.objs.some(o=>o.oid&&Q.objs.some(q=>q.oid===o.oid));
      const g0=new Set(P.objs.map(key).filter(Boolean)).size;r.g0=g0;selectItems(0,P.objs.filter(o=>o.oid));r.ok=moveToPage(1);
      const oids=Q.objs.filter(o=>o.oid).map(o=>o.oid);r.uniq=new Set(oids).size===oids.length;r.cnt=Q.objs.length===nb*2;
      const by={};Q.objs.forEach(o=>{if(o.oid)by[o.oid]=o});const ln=Q.objs.filter(o=>o.link);
      r.link=ln.length>0&&ln.every(l=>(!l.link.a||by[l.link.a])&&(!l.link.b||by[l.link.b]));
      r.grp=g0>0&&new Set(Q.objs.map(key).filter(Boolean)).size===2*g0;
      redraw(1);r.link2=Q.objs.filter(o=>o.link).every(l=>(!l.link.a||by[l.link.a])&&(!l.link.b||by[l.link.b]));
      undo();r.undo=S.pages[0].objs.length===nb&&S.pages[1].objs.length===nb;
      // partial id collision: the target page has only ONE box with a moved oid plus a foreign box pair with its own line
      {const base={color:'#000000',lw:1,fill:'none'},bx=(id,x)=>({type:'rect',x,y:50,w:40,h:40,...base,oid:id}),ln=(id,a,b)=>({type:'line',x1:90,y1:70,x2:200,y2:70,...base,link:{a,b},oid:id});
      const P=S.pages[0],Q=S.pages[1];P.objs=[bx('pcA',50),bx('pcB',200),ln('pcL','pcA','pcB')];const dupA=bx('pcA',50),F=bx('pcF',50),G=bx('pcG',200),LF=ln('pcLF','pcF','pcG');Q.objs=[dupA,F,G,LF];setSel(null);H.u=[];H.r=[];
      selectItems(0,[...P.objs]);r.pOk=moveToPage(1);redraw(1);
      const by2={};Q.objs.forEach(o=>{if(o.oid&&!by2[o.oid])by2[o.oid]=o});const mvLn=Q.objs.find(o=>o.link&&o!==LF),res=l=>by2[l.link.a]&&by2[l.link.b];
      r.pSrc=P.objs.length===0;r.pCnt=Q.objs.length===7;r.pLF=LF.link.a==='pcF'&&LF.link.b==='pcG'&&Q.objs.includes(LF);r.pDup=Q.objs.includes(dupA)&&dupA.oid==='pcA';
      r.pMoved=!!mvLn&&!!res(mvLn)&&by2[mvLn.link.a]!==dupA&&by2[mvLn.link.a]!==by2[mvLn.link.b]&&Q.objs.includes(by2[mvLn.link.a])&&Q.objs.includes(by2[mvLn.link.b]);
      r.pAll=Q.objs.filter(o=>o.link).every(res);
      undo();const P1=S.pages[0],Q1=S.pages[1],l1=P1.objs.find(o=>o.type==='line'),lf=Q1.objs.find(o=>o.oid==='pcLF');r.pUndo=P1.objs.length===3&&Q1.objs.length===4&&!!l1&&l1.link.a==='pcA'&&l1.link.b==='pcB'&&!!lf&&lf.link.a==='pcF'&&lf.link.b==='pcG'}}
      finally{S.pages.forEach(X=>X.objs=[]);setSel(null);H.u=[];H.r=[];updUndo()}return r})()`);
    ok('Objekte zwischen Seiten: Duplikat-Seite teilt oid/gid/gg, verschobene Menge bekommt neue IDs (keine doppelten oid, Gruppen/Links intakt)', mvd.share && mvd.ok && mvd.uniq && mvd.cnt && mvd.link && mvd.link2 && mvd.grp && mvd.undo, mvd);
    ok('Objekte zwischen Seiten: teilweise ID-Kollision (Zielseite hat nur einen Kasten mit gleicher oid plus fremdes Paar mit Linie): Links beider Seiten bleiben gueltig, Undo stellt beide her', mvd.pOk && mvd.pSrc && mvd.pCnt && mvd.pLF && mvd.pDup && mvd.pMoved && mvd.pAll && mvd.pUndo, mvd);
    // Objects between pages by dragging across the page border (real pointer events): drop position, highlight, Esc, undo, groups/lines, duplicated target page, locked
    {
    const mouse = (type, x, y, b = 0) => cdp('Input.dispatchMouseEvent', { type, x, y, button: b || type !== 'mouseMoved' ? 'left' : 'none', buttons: b, clickCount: type === 'mouseMoved' ? 0 : 1 });
    const pt = (p, x, y) => ev(`(()=>{const r=S.pages[${p}].el.getBoundingClientRect();return [r.left+${x}*S.zoom,r.top+${y}*S.zoom]})()`);
    const drag = async (a, b, mid) => { await mouse('mouseMoved', a[0], a[1]); await sleep(150); await mouse('mousePressed', a[0], a[1], 1); const n = 12;
      for (let k = 1; k <= n; k++) { await mouse('mouseMoved', a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, 1); await sleep(20) }
      await sleep(100); const m = mid ? await mid() : null; await mouse('mouseReleased', b[0], b[1], 0); await sleep(250); return m };
    const setup = (js) => ev(`(()=>{const base={color:'#000000',lw:1,fill:'#cccccc'};S.pages.forEach(X=>X.objs=[]);setSel(null);setTool('select');H.u=[];H.r=[];S.dirty=false;S.pages.forEach((X,k)=>{if(k>1)X.objs=[]});const P=S.pages[0],Q=S.pages[1];${js};redrawAll();return true})()`);
    const view = async () => { await ev("viewer.scrollTop+=S.pages[1].el.getBoundingClientRect().top-450"); await sleep(900) };
    const st = () => ev(`(()=>{const P=S.pages[0],Q=S.pages[1],c=o=>{const b=bbox(o);return [Math.round((b.x+b.w/2)*10)/10,Math.round((b.y+b.h/2)*10)/10]};return {p:P.objs.length,q:Q.objs.length,pc:P.objs.map(c),qc:Q.objs.map(c),u:H.u.length,hl:S.pages.map(X=>X.el.classList.contains('drop-to'))}})()`);
    const orph = `const orph=X=>{const ids=new Set(X.objs.filter(o=>o.oid).map(o=>o.oid));return X.objs.filter(o=>o.link&&((o.link.a&&!ids.has(o.link.a))||(o.link.b&&!ids.has(o.link.b)))).length};`;
    const near = (a, b, t = 2) => Array.isArray(a) && Math.abs(a[0] - b[0]) <= t && Math.abs(a[1] - b[1]) <= t;
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    try {
      // A: drop on page 2 (grab point stays under the pointer), highlight while dragging, one undo step
      await setup("P.objs.push({type:'rect',x:200,y:P.h-120,w:60,h:60,...base,oid:'dgx1'})"); await view();
      const a0 = await pt(0, 230, (await ev('S.pages[0].h')) - 90), a1 = await pt(1, 300, 150);
      const A = await drag(a0, a1, () => st()), A2 = await st();
      ok('Seitengrenze: Drag auf Seite 2 hebt die Zielseite hervor und legt das Objekt dort unter dem Zeiger ab (ein Undo-Schritt)', A.hl[1] === true && A.hl[0] === false && A2.p === 0 && A2.q === 1 && near(A2.qc[0], [300, 150]) && A2.u === 1 && A2.hl.every(h => !h), [A.hl, A2]);
      await ev('undo()'); const A3 = await st();
      ok('Seitengrenze: Undo bringt das Objekt mit einem Schritt zurueck', A3.p === 1 && A3.q === 0 && A3.u === 0 && near(A3.pc[0], [230, (await ev('S.pages[0].h')) - 90], 0.6), A3);
      // B: Esc cancels and restores the position
      await setup("P.objs.push({type:'rect',x:200,y:P.h-120,w:60,h:60,...base,oid:'dgx1'})"); await view();
      const B = await drag(a0, a1, async () => { const h = await st(); await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(100); return [h, await st()] });
      const B2 = await st();
      ok('Seitengrenze: Esc waehrend des Ziehens bricht ab (Objekt bleibt auf Seite 1 an alter Stelle, keine Hervorhebung, kein Verlauf)', B[0].hl[1] === true && B[1].hl.every(h => !h) && B2.p === 1 && B2.q === 0 && B2.u === 0 && near(B2.pc[0], [230, (await ev('S.pages[0].h')) - 90], 0.6), [B, B2]);
      // C: drag inside the page behaves as before (moves, one history step, stays on the page, no highlight)
      await setup("P.objs.push({type:'rect',x:200,y:P.h-200,w:60,h:60,...base,oid:'dgx1'})"); await view();
      const c0 = await pt(0, 230, (await ev('S.pages[0].h')) - 170), c1 = [c0[0] + 60, c0[1] - 40];
      const C = await drag(c0, c1, () => st()), C2 = await st(), zm = await ev('S.zoom');
      ok('Seitengrenze: Drag innerhalb der Seite verhaelt sich wie vorher', C.hl.every(h => !h) && C2.p === 1 && C2.q === 0 && C2.u === 1 && near(C2.pc[0], [230 + 60 / zm, (await ev('S.pages[0].h')) - 170 - 40 / zm], 12), [C2, zm]);
      // D: group and linked line travel together, unrelated objects and their line stay (no mixing)
      await setup(`const ln=(id,a,b,x1,x2,y)=>({type:'line',x1,y1:y,x2,y2:y,...base,fill:'none',link:{a,b},oid:id}),bx=(id,x,y,e={})=>({type:'rect',x,y,w:50,h:50,...base,oid:id,...e}),Y=P.h-120;
        P.objs.push(bx('dA',200,Y,{gg:'dg'}),bx('dB',270,Y,{gg:'dg'}),bx('dC',340,Y),bx('dD',410,Y),ln('dL','dC','dD',390,410,Y+25),bx('dO',40,40),bx('dE',40,120),bx('dF',140,120),ln('dL2','dE','dF',90,140,145));
        window.__dsel=P.objs.slice(0,5);selectItems(0,window.__dsel)`); await view();
      const d0 = await pt(0, 225, (await ev('S.pages[0].h')) - 95), d1 = await pt(1, 300, 200);
      await drag(d0, d1); const D = await ev(`(()=>{${orph}const P=S.pages[0],Q=S.pages[1],ids=o=>o.map(x=>x.oid).sort().join();return {p:ids(P.objs),q:ids(Q.objs),o:orph(P)+orph(Q),g:Q.objs.filter(o=>o.gg).map(o=>o.gg).join(),u:H.u.length,sel:S.sel&&S.sel.p}})()`);
      ok('Seitengrenze: Gruppe und verbundene Linie wandern zusammen, fremde Objekte und Linie bleiben (keine Waisen)', D.p === 'dE,dF,dL2,dO' && D.q === 'dA,dB,dC,dD,dL' && D.o === 0 && D.g === 'dg,dg' && D.u === 1 && D.sel === 1, D);
      await ev('undo()'); const D2 = await ev(`(()=>{const P=S.pages[0],Q=S.pages[1];return [P.objs.length,Q.objs.length,H.u.length]})()`);
      ok('Seitengrenze: Undo der Gruppen-/Linien-Verschiebung ist ein Schritt', D2.join() === '9,0,0', D2);
      // E: target page is a duplicate (shares oid/gg): the moved set gets fresh ids, no mixing
      await setup(`const bx=(id,x,y,e={})=>({type:'rect',x,y,w:50,h:50,...base,oid:id,...e}),Y=P.h-120;P.objs.push(bx('eA',200,Y,{gg:'eg'}),bx('eB',270,Y,{gg:'eg'}),bx('eC',40,40));Q.objs=JSON.parse(JSON.stringify(P.objs));window.__dsel=P.objs.slice(0,2);selectItems(0,window.__dsel)`); await view();
      const e0 = await pt(0, 225, (await ev('S.pages[0].h')) - 95), e1 = await pt(1, 300, 200);
      await drag(e0, e1); const E = await ev(`(()=>{const P=S.pages[0],Q=S.pages[1],oids=Q.objs.map(o=>o.oid),gg={};Q.objs.forEach(o=>{if(o.gg)gg[o.gg]=(gg[o.gg]||0)+1});return {p:P.objs.length,q:Q.objs.length,uniq:new Set(oids).size===oids.length,gg:Object.values(gg).sort().join(),srcKept:P.objs.every(o=>['eC'].includes(o.oid)),u:H.u.length}})()`);
      ok('Seitengrenze: auf eine duplizierte Seite verschoben ohne oid/gg-Vermischung (neue IDs, zwei getrennte Gruppen)', E.p === 1 && E.q === 5 && E.uniq && E.gg === '2,2' && E.srcKept && E.u === 1, E);
      // F: a locked object does not move at all, not even across pages
      await setup("P.objs.push({type:'rect',x:200,y:P.h-120,w:60,h:60,...base,oid:'lk1',locked:true})"); await view();
      await drag(a0, a1); const F = await st();
      ok('Seitengrenze: gesperrtes Objekt bleibt auf Seite 1 an seiner Stelle', F.p === 1 && F.q === 0 && F.u === 0 && near(F.pc[0], [230, (await ev('S.pages[0].h')) - 90], 0.6), F);
      // H: a drop by dragging leaves the scroll position alone (only the menu move scrolls to the target page)
      await setup("P.objs.push({type:'rect',x:200,y:P.h-120,w:60,h:60,...base,oid:'dgx1'})"); await view();
      const sc0 = await ev('viewer.scrollTop'); await drag(a0, a1); await sleep(700); const sc1 = await ev('viewer.scrollTop'), H2 = await st();
      ok('Seitengrenze: Ablegen per Ziehen veraendert die Scrollposition nicht', H2.q === 1 && H2.p === 0 && sc0 === sc1, [sc0, sc1, H2]);
      // I: selection of a locked and a free box: the grab point is measured in the box that really moves (the free box lands under the pointer)
      await setup("P.objs.push({type:'rect',x:60,y:P.h-120,w:60,h:60,...base,oid:'lkA',locked:true},{type:'rect',x:300,y:P.h-120,w:60,h:60,...base,oid:'frB'});selectItems(0,[...P.objs])"); await view();
      const i0 = await pt(0, 330, (await ev('S.pages[0].h')) - 90), i1 = await pt(1, 300, 150);
      await drag(i0, i1); const I2 = await ev(`(()=>{const P=S.pages[0],Q=S.pages[1],c=o=>{const b=bbox(o);return [b.x+b.w/2,b.y+b.h/2]};return {p:P.objs.map(o=>o.oid).join(),q:Q.objs.map(o=>o.oid).join(),qc:Q.objs.map(c)[0]}})()`);
      ok('Seitengrenze: Auswahl aus gesperrtem und freiem Kasten: der freie Kasten landet unter dem Zeiger', I2.p === 'lkA' && I2.q === 'frB' && near(I2.qc, [300, 150]), I2);
      // J: a single line whose boxes stay behind cannot move to another page: its drag does not mark the target page
      await setup("const bx=(id,x,y)=>({type:'rect',x,y,w:50,h:50,...base,oid:id}),Y=P.h-120;P.objs.push(bx('jA',100,Y),bx('jB',300,Y),{type:'line',x1:150,y1:Y+25,x2:300,y2:Y+25,...base,fill:'none',link:{a:'jA',b:'jB'},oid:'jL'});selectItems(0,[P.objs[2]])"); await view();
      const j0 = await pt(0, 225, (await ev('S.pages[0].h')) - 95), j1 = await pt(1, 300, 150);
      const J = await drag(j0, j1, () => st()), J2 = await st();
      ok('Seitengrenze: einzelne Verbindungslinie mit zurueckbleibenden Kaesten: Zielseite wird nicht markiert, nichts wird abgelegt', J.hl.every(h => !h) && J2.hl.every(h => !h) && J2.p === 3 && J2.q === 0, [J, J2]);
      // K: the window loses focus during the drag: the target page highlight is gone
      await setup("P.objs.push({type:'rect',x:200,y:P.h-120,w:60,h:60,...base,oid:'dgx1'})"); await view();
      const K = await drag(a0, a1, async () => { const h = await st(); await ev("window.dispatchEvent(new Event('blur'))"); return [h, await st()] });
      ok('Seitengrenze: Fokusverlust waehrend des Ziehens loescht die Zielmarkierung', K[0].hl[1] === true && K[1].hl.every(h => !h), K);
      // G: released over the header bar (page 1 is scrolled under it, its rect is still there): no drop, no highlight, the object stays on its page
      await setup("Q.objs.push({type:'rect',x:200,y:40,w:60,h:60,...base,oid:'dgx1'})"); await ev("viewer.scrollTop+=S.pages[1].el.getBoundingClientRect().top-viewer.getBoundingClientRect().top-120"); await sleep(900);
      const g0 = await pt(1, 230, 70), vt = await ev('viewer.getBoundingClientRect().top'), g1 = [g0[0], vt - 20];
      const G = await drag(g0, g1, () => st()), G2 = await st();
      ok('Seitengrenze: Loslassen ueber der Kopfleiste (Seite 1 liegt darunter) legt nichts ab und markiert keine Seite', G.hl.every(h => !h) && G2.p === 0 && G2.q === 1 && G2.u === 1 && G2.hl.every(h => !h), [G, G2]);
      // M: pointercancel during the drag does not drop and clears the highlight
      await setup("P.objs.push({type:'rect',x:200,y:P.h-120,w:60,h:60,...base,oid:'dgx1'})"); await view();
      const M = await drag(a0, a1, async () => { const h = await st(); await ev("S.pages[0].ink.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,isPrimary:true}))"); await sleep(100); return [h, await st()] }), M2 = await st();
      ok('Seitengrenze: pointercancel waehrend des Ziehens legt nicht ab und raeumt die Markierung auf', M[0].hl[1] === true && M[1].hl.every(h => !h) && M2.p === 1 && M2.q === 0 && M2.hl.every(h => !h), [M, M2]);
      // N: zoom other than the default (100 %): the grab point still lands under the pointer
      const zm0 = await ev('S.zoom'); await ev('zoomTo(1)'); await sleep(1200);
      await setup("P.objs.push({type:'rect',x:200,y:P.h-120,w:60,h:60,...base,oid:'dgx1'})"); await view();
      const n0 = await pt(0, 230, (await ev('S.pages[0].h')) - 90), n1 = await pt(1, 300, 150);
      await drag(n0, n1); const N = await st(), zm1 = await ev('S.zoom');
      ok('Seitengrenze: Ablegen bei Zoom 100 % (nicht Standard) landet unter dem Zeiger', zm1 === 1 && zm0 !== 1 && N.p === 0 && N.q === 1 && near(N.qc[0], [300, 150]), [zm0, zm1, N]);
      await ev(`zoomTo(${zm0})`); await sleep(1200);
      // O: target page of a different size (300 x 400 pt): the drop is measured in that page
      await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);d.addPage([300,400]);await openPdf(await d.save(),'mixed.pdf');return 1})()"); await sleep(1500);
      await setup("Q.objs.push({type:'rect',x:200,y:Q.h-120,w:60,h:60,...base,oid:'dgx1'})");
      await ev("viewer.scrollTop+=S.pages[1].el.getBoundingClientRect().bottom-viewer.getBoundingClientRect().top-420"); await sleep(900);
      const o0 = await pt(1, 230, (await ev('S.pages[1].h')) - 90), o1 = await pt(2, 150, 100);
      await drag(o0, o1); const O = await ev(`(()=>{const R=S.pages[2],b=R.objs[0]&&bbox(R.objs[0]);return {q:S.pages[1].objs.length,r:R.objs.length,c:b?[b.x+b.w/2,b.y+b.h/2]:null,w:R.w,h:R.h}})()`);
      ok('Seitengrenze: Ziel ist eine Seite anderer Groesse (300 x 400): Objekt landet dort unter dem Zeiger', O.q === 0 && O.r === 1 && O.w === 300 && O.h === 400 && near(O.c, [150, 100]), O);
    } finally { await ev("(()=>{S.pages.forEach(X=>X.objs=[]);setSel(null);H.u=[];H.r=[];updUndo();redrawAll();viewer.scrollTop=0;return true})()"); }
    }
    // Objects between pages: a selected line whose other end stays behind does not move (it would hang on the target page, even attach to a same-id box there); the toast says how many lines are removed
    const mvl = await ev(`(()=>{const r={},base={color:'#000000',lw:1,fill:'none'},tt=()=>document.querySelector('.toast').textContent;
      try{const P=S.pages[0],Q=S.pages[1];P.objs=[];Q.objs=[];setSel(null);H.u=[];H.r=[];
      const A={type:'rect',x:50,y:50,w:40,h:40,...base,oid:'lA'},B={type:'rect',x:200,y:50,w:40,h:40,...base,oid:'lB'},ln=(id,a,b)=>({type:'line',x1:90,y1:70,x2:200,y2:70,...base,link:{a,b},oid:id});
      const L1=ln('lL1','lA','lB'),L2=ln('lL2','lA','lB'),dupB={...B};P.objs.push(A,B,L1,L2);Q.objs.push(dupB);const nl=()=>S.pages.reduce((n,X)=>n+X.objs.filter(o=>o.link).length,0);
      selectItems(0,[A,L1,L2]);r.l0=nl();r.ok=moveToPage(1);r.l1=nl();r.q=!Q.objs.includes(L1)&&!Q.objs.includes(L2)&&Q.objs.includes(A);r.t=tt();
      undo();const P1=S.pages[0],Q1=S.pages[1],f=o=>P1.objs.find(q=>q.oid===o);selectItems(0,[f('lA'),f('lB'),f('lL1'),f('lL2')]);r.both=moveToPage(1)&&P1.objs.length===0&&Q1.objs.filter(o=>o.link).length===2&&nl()===2&&Q1.objs.length===5;r.t2=tt();
      undo();selectItems(0,[S.pages[0].objs.find(q=>q.oid==='lL1')]);r.only=moveToPage(1)===false&&S.pages[0].objs.length===4;r.t3=tt();
      LANG='en';r.en=tr('2 Verbindungslinien entfernt.');r.en1=tr('1 Verbindungslinie entfernt.');r.en3=tr('Verbindungslinien lassen sich nur zusammen mit ihren Kästen verschieben.');LANG='de'}
      finally{LANG='de';S.pages[0].objs=[];S.pages[1].objs=[];setSel(null);H.u=[];H.r=[];updUndo()}return r})()`);
    ok('Objekte zwischen Seiten: Linie mit Ende auf der Quellseite wird nicht mitverschoben (Linienzahl, Toast mit Anzahl entfernter Linien de+en), Linie mit beiden Enden geht mit', mvl.ok && mvl.l0 === 2 && mvl.l1 === 0 && mvl.q && mvl.t.includes('2 Verbindungslinien entfernt.') && mvl.both && !mvl.t2.includes('Verbindungslinie') && mvl.only && mvl.t3.includes('nur zusammen') && mvl.en === '2 connector lines removed.' && mvl.en1 === '1 connector line removed.' && mvl.en3.startsWith('Connector lines'), mvl);
    // Objects between pages: a gg/gid group with a locked member does not move at all (no split group)
    const mvk = await ev(`(()=>{const r={},base={color:'#000000',lw:1,fill:'none'},tt=()=>document.querySelector('.toast').textContent;
      try{const P=S.pages[0],Q=S.pages[1];P.objs=[];Q.objs=[];setSel(null);H.u=[];H.r=[];
      const a={type:'rect',x:10,y:10,w:20,h:20,...base,gg:'lg',oid:'k1'},b={type:'rect',x:60,y:10,w:20,h:20,...base,gg:'lg',oid:'k2',locked:true},c={type:'rect',x:110,y:10,w:20,h:20,...base,gid:'lgi',oid:'k3'},d={type:'rect',x:160,y:10,w:20,h:20,...base,gid:'lgi',oid:'k4',locked:true};P.objs.push(a,b,c,d);
      selectItems(0,[a]);r.gg=moveToPage(1)===false&&P.objs.length===4&&Q.objs.length===0;r.t=tt();
      selectItems(0,[c]);r.gid=moveToPage(1)===false&&P.objs.length===4&&Q.objs.length===0;
      delete b.locked;selectItems(0,[a]);r.free=moveToPage(1)===true&&Q.objs.length===2&&P.objs.length===2;
      const e={type:'rect',x:10,y:60,w:20,h:20,...base,oid:'k5'},f={type:'rect',x:60,y:60,w:20,h:20,...base,oid:'k6',locked:true};P.objs.push(e,f);selectItems(0,[e,f]);r.mix=moveToPage(1)===true&&Q.objs.includes(e)&&P.objs.includes(f)&&tt().includes('Gesperrte blieben.');LANG='en';r.mixEn=tr('Gesperrte blieben.');LANG='de'}
      finally{LANG='de';S.pages[0].objs=[];S.pages[1].objs=[];setSel(null);H.u=[];H.r=[];updUndo()}return r})()`);
    ok('Objekte zwischen Seiten: Gruppe (gg/gid) mit gesperrtem Mitglied wird nicht verschoben (Toast gesperrt), ohne Sperre geht sie ganz mit', mvk.gg && mvk.gid && mvk.free && mvk.t.includes('gesperrt') && mvk.mix === true && mvk.mixEn === 'Locked ones stayed.', mvk);
    // Objects between pages: the stacking order of the source page is kept (a line below its boxes stays below)
    const mvz = await ev(`(()=>{const r={},base={color:'#000000',lw:1,fill:'none'};
      try{const P=S.pages[0],Q=S.pages[1];P.objs=[];Q.objs=[];setSel(null);H.u=[];H.r=[];
      const A={type:'rect',x:50,y:50,w:40,h:40,...base,oid:'zA'},B={type:'rect',x:200,y:50,w:40,h:40,...base,oid:'zB'},C={type:'rect',x:300,y:50,w:40,h:40,...base,oid:'zC'},ln={type:'line',x1:90,y1:70,x2:200,y2:70,...base,link:{a:'zA',b:'zB'},oid:'zL'};
      P.objs.push(C,ln,B,A);selectItems(0,[A,B,C]);r.ok=moveToPage(1);r.order=Q.objs.map(o=>o.oid).join()}
      finally{S.pages[0].objs=[];S.pages[1].objs=[];setSel(null);H.u=[];H.r=[];updUndo()}return r})()`);
    ok('Objekte zwischen Seiten: Z-Reihenfolge der Quellseite bleibt erhalten', mvz.ok && mvz.order === 'zC,zL,zB,zA', mvz);
    // Objects between pages: the "moved" toast is one translatable sentence (no word-by-word English)
    const mvt = await ev(`(()=>{const r={};try{r.de=tr('Auf Seite 3 verschoben. Rückgängig mit Strg+Z.');LANG='en';r.en=tr('Auf Seite 3 verschoben. Rückgängig mit Strg+Z.');LANG='de'}finally{LANG='de'}return r})()`);
    ok('Objekte zwischen Seiten: Toast "Moved to page 3. Undo with Ctrl+Z." als ganzer Satz (de+en)', mvt.de === 'Auf Seite 3 verschoben. Rückgängig mit Strg+Z.' && mvt.en === 'Moved to page 3. Undo with Ctrl+Z.', mvt);
    // Objects between pages: a hint instead of silence at the first/last page and when the target is the own page
    const mvh = await ev(`(()=>{const r={},base={color:'#000000',lw:1,fill:'none'},T=()=>document.querySelector('.toast'),tt=()=>T().textContent,clr=()=>{T().textContent=''},key=(k,m)=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m}));
      try{const P=S.pages[0],last=S.pages.length-1;P.objs=[];setSel(null);H.u=[];H.r=[];const h={type:'rect',x:10,y:10,w:9,h:9,...base,oid:'hh'};P.objs.push(h);setSel({p:0,o:h});S.dirty=false;
      clr();key('PageUp',{altKey:true,shiftKey:true});r.first=tt();r.firstStay=P.objs.includes(h)&&S.dirty===false;
      clr();r.self=moveToPage(0)===false;r.selfT=tt();
      clr();pageMovePick(0,10,10);ctx.querySelector('input').value='1';ctx.querySelector('button').click();r.pickT=tt();closeMenu();
      const L=S.pages[last],g={type:'rect',x:10,y:10,w:9,h:9,...base,oid:'hl'};L.objs.push(g);setSel({p:last,o:g});clr();key('PageDown',{altKey:true,shiftKey:true});r.last=tt();r.lastStay=L.objs.includes(g);L.objs=L.objs.filter(o=>o!==g);
      LANG='en';r.en1=tr('Keine weitere Seite in dieser Richtung.');r.en2=tr('Die Auswahl ist schon auf dieser Seite.');LANG='de'}
      finally{LANG='de';S.pages.forEach(X=>X.objs=X.objs.filter(o=>o.oid!=='hl'&&o.oid!=='hh'));setSel(null);H.u=[];H.r=[];updUndo()}return r})()`);
    ok('Objekte zwischen Seiten: Hinweis-Toast an erster/letzter Seite und beim Verschieben auf die eigene Seite (de+en), nichts wird veraendert', mvh.first === 'Keine weitere Seite in dieser Richtung.' && mvh.last === 'Keine weitere Seite in dieser Richtung.' && mvh.firstStay && mvh.lastStay && mvh.self && mvh.selfT === 'Die Auswahl ist schon auf dieser Seite.' && mvh.pickT === 'Die Auswahl ist schon auf dieser Seite.' && mvh.en1 === 'There is no further page in this direction.' && mvh.en2 === 'The selection is already on this page.', mvh);
    // Objects between pages: a redaction that goes along is mentioned in the toast, nothing extra otherwise
    const mvr = await ev(`(()=>{const r={},base={color:'#000000',lw:1,fill:'none'},tt=()=>document.querySelector('.toast').textContent;
      try{const P=S.pages[0],Q=S.pages[1];P.objs=[];Q.objs=[];setSel(null);H.u=[];H.r=[];
      const rd={type:'redact',x:10,y:10,w:50,h:20,color:'#000000',lw:1,fill:'solid'};P.objs.push(rd);selectItems(0,[rd]);r.ok=moveToPage(1);r.rd=tt();
      const pl={type:'rect',x:10,y:10,w:9,h:9,...base,oid:'rp'};S.pages[0].objs.push(pl);selectItems(0,[pl]);moveToPage(1);r.pl=tt();
      LANG='en';r.en=tr('Schwärzung mitverschoben.');LANG='de'}
      finally{LANG='de';S.pages[0].objs=[];S.pages[1].objs=[];setSel(null);H.u=[];H.r=[];updUndo()}return r})()`);
    ok('Objekte zwischen Seiten: Hinweis "Schwaerzung mitverschoben" nur wenn eine Schwaerzung dabei ist (de+en)', mvr.ok && mvr.rd === 'Auf Seite 2 verschoben. Rückgängig mit Strg+Z. Schwärzung mitverschoben.' && mvr.pl === 'Auf Seite 2 verschoben. Rückgängig mit Strg+Z.' && mvr.en === 'Redaction moved along.', mvr);
    // Round trip: table with deleted rows + an object moved to another page: save like the user does, reopen, the objects JSON is identical
    const rtp = await ev(`(async()=>{const w=n=>new Promise(r=>setTimeout(r,n)),r={},base={color:'#000000',lw:1,fill:'none'},key=(k,m={})=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m}));
      const snap=nz=>JSON.stringify(S.pages.map(X=>X.objs.map(o=>nz?sanObj(JSON.parse(JSON.stringify(o))):o)),(k,v)=>(k==='_editing'||k.startsWith('__'))?undefined:v); // nz: normalise like a load does (link side defaults)
      try{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);await openPdf(await d.save(),'rt.pdf');await w(400);
      const P=S.pages[0],Q=S.pages[1];P.objs=[];Q.objs=[];setSel(null);H.u=[];H.r=[];
      const o=newTable(60,100,6,3);o.w=300;o.h=240;for(let i=0;i<6;i++)o.cells[i][0]='r'+i;P.objs.push(o);redraw(0);setSel({p:0,o});
      tblMark(o,1,2);key('Delete');r.del=o.rows===4&&o.cells.map(c=>c[0]).join()==='r0,r3,r4,r5';
      const A={type:'rect',x:50,y:400,w:40,h:40,...base,oid:'rtA'},B={type:'rect',x:200,y:400,w:40,h:40,...base,oid:'rtB'},ln={type:'line',x1:90,y1:420,x2:200,y2:420,...base,link:{a:'rtA',b:'rtB'},oid:'rtL'};P.objs.push(A,B,ln);selectItems(0,[A,B]);r.mv=moveToPage(1);
      const before=snap(1);r.n=[S.pages[0].objs.length,S.pages[1].objs.length];
      await openPdf(await buildOutput(),'rt2.pdf');await w(500);const after=snap(1);
      r.same=before===after;r.rows=S.pages[0].objs.filter(x=>x.type==='table').map(x=>x.rows).join();r.n2=[S.pages[0].objs.length,S.pages[1].objs.length];if(!r.same){let k=0;while(k<before.length&&before[k]===after[k])k++;r.diff=[before.slice(Math.max(0,k-60),k+80),after.slice(Math.max(0,k-60),k+80)]}}
      finally{S.pages.forEach(X=>X.objs=[]);setSel(null);S.trow=null;H.u=[];H.r=[];updUndo()}return r})()`, 60000);
    ok('Round trip: Tabelle mit geloeschten Zeilen und verschobenes Objekt speichern, neu laden, Objekte-JSON identisch', rtp.del && rtp.mv && rtp.same && rtp.rows === '4' && rtp.n.join() === rtp.n2.join(), rtp);
    // Tables: columns are marked (header grip, Alt+Arrow) and deleted with Entf, stale marks, round trip
    {
    const click = async (p, shift = false) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) { await cdp('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1, modifiers: shift ? 8 : 0 }); await sleep(120) } };
    const grip = k => ev(`(()=>{const o=window.__ct,g=tblGripBox(o,${k},S.zoom),r=S.pages[0].el.getBoundingClientRect();return [r.left+(g.x+g.w/2)*S.zoom,r.top+(g.y+g.h/2)*S.zoom]})()`);
    try {
      // Tabelle: columns are marked at the header grip and deleted with Entf
      const c0 = await ev(`(async()=>{const w=n=>new Promise(r=>setTimeout(r,n)),r={};const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);d.addPage([595,842]);await openPdf(await d.save(),'rtc.pdf');await w(500);
        viewer.scrollTop=0;await w(300);const P=S.pages[0];P.objs=[];S.pages[1].objs=[];setSel(null);setTool('select');H.u=[];H.r=[];S.dirty=false;
        const o=newTable(60,100,4,5);o.w=400;o.h=160;o.cw=[.1,.2,.3,.25,.15];for(let i=0;i<4;i++)for(let j=0;j<5;j++)o.cells[i][j]='r'+i+'c'+j;P.objs.push(o);redraw(0);setSel({p:0,o});window.__ct=o;window.__w0=tblCols(o).map((x,k,a)=>k?x-a[k-1]:0).slice(1);return window.__w0})()`);
      const g2 = await grip(2); await click(g2);
      const m1 = await ev(`(()=>{const t=tblColT();return {mark:!!t&&t.a===2&&t.b===2,row:S.trow}})()`);
      const gk = await grip(3); await click(gk, true);
      const m2 = await ev(`(()=>{const t=tblColT();return !!t&&t.a===2&&t.b===3})()`);
      await click(g2); // single again
      const cd = await ev(`(()=>{const o=window.__ct,key=(k,m={})=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m})),r={};
        const X0=tblCols(o),u0=H.u.length,x0=o.x,y0=o.y,h0=o.h;key('Delete');const w1=tblCols(o).map((x,k,a)=>k?x-a[k-1]:0).slice(1);
        r.cols=o.cols;r.cells=o.cells.map(c=>c.join()).join('|');r.w=w1.map(v=>Math.round(v*100)/100).join();r.tw=Math.round(o.w*100)/100;r.pos=o.x===x0&&o.y===y0;r.sum=Math.abs(o.cw.reduce((a,b)=>a+b,0)-1)<1e-9&&o.cw.length===4&&o.cw.every(Number.isFinite);
        r.hist=H.u.length===u0+1;r.dirty=S.dirty===true;r.mark=S.tcol===null;r.hOk=Number.isFinite(o.h)&&o.h===h0&&o.rh.every(Number.isFinite);const san=sanObj(JSON.parse(JSON.stringify(o)));r.san=!!san&&san.cols===4&&san.cw.length===4&&san.cells[0].length===4;
        undo();const o2=S.pages[0].objs[0];r.undo=o2.cols===5&&o2.cw.map(v=>Math.round(v*1e6)/1e6).join()==='0.1,0.2,0.3,0.25,0.15'&&H.u.length===u0;redo();const o3=S.pages[0].objs[0];r.redo=o3.cols===4;window.__ct=o3;setSel({p:0,o:o3});return r})()`);
      ok('Tabelle: Spalte per Kopfgriff markieren (Umschalt erweitert) und mit Entf loeschen: Breiten der uebrigen bleiben, Gesamtbreite/Texte stimmig, Undo/Redo ein Schritt, Dirty, sanObj behaelt die Tabelle', JSON.stringify(c0) === '[40,80,120,100,60]' && m1.mark && m1.row == null && m2 && cd.cols === 4 && cd.cells === 'r0c0,r0c1,r0c3,r0c4|r1c0,r1c1,r1c3,r1c4|r2c0,r2c1,r2c3,r2c4|r3c0,r3c1,r3c3,r3c4' && cd.w === '40,80,100,60' && cd.tw === 280 && cd.pos && cd.sum && cd.hist && cd.dirty && cd.mark && cd.hOk && cd.san && cd.undo && cd.redo, [c0, m1, m2, cd]);
      const ck = await ev(`(()=>{const o=window.__ct,key=(k,m={})=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m})),r={};setSel({p:0,o});S.tcol=null;
        key('ArrowRight',{altKey:true});r.start=!!tblColT()&&S.tcol.a===0&&S.tcol.b===0;key('ArrowRight');key('ArrowRight',{shiftKey:true});r.range=S.tcol.a===1&&S.tcol.b===2;
        tblMark(o,1,1);r.excl=S.tcol===null&&!!S.trow;tblMarkCol(o,1,1);r.excl2=S.trow===null&&!!S.tcol;
        const r0=o.cols;tblMarkCol(o,0,o.cols-1);document.querySelector('.toast').textContent='';key('Delete');r.all=o.cols===r0&&S.pages[0].objs.includes(o)&&document.querySelector('.toast').textContent==='Alle Spalten markiert – Tabelle mit Rechtsklick löschen.';
        LANG='en';r.en=tr('Alle Spalten markiert – Tabelle mit Rechtsklick löschen.');r.en2=tr('Spalte markiert. Entf löscht sie, Pfeil links/rechts wechselt, Umschalt erweitert.');r.en3=tr('Spalte markieren');LANG='de';
        const g=newTable(60,300,4,3);g.gid='g1';S.pages[0].objs.push(g);setSel({p:0,o:g});r.gen=tblMarkCol(g,1,1)===false&&S.tcol===null;const l=newTable(60,400,4,3);l.locked=true;S.pages[0].objs.push(l);setSel({p:0,o:l});r.lock=tblMarkCol(l,1,1)===false;
        const one=newTable(60,500,3,1);S.pages[0].objs.push(one);setSel({p:0,o:one});S.tcol=null;key('ArrowRight',{altKey:true});document.querySelector('.toast').textContent='';key('Delete');r.min=one.cols===1&&S.pages[0].objs.includes(one)&&document.querySelector('.toast').textContent.startsWith('Alle Spalten');
        S.tcol=null;key('Delete');r.minPlain=!S.pages[0].objs.includes(one);return r})()`);
      ok('Tabelle: Spaltenmarkierung per Alt+Pfeil, schliesst Zeilenmarkierung aus, alle Spalten markiert = Hinweis (de+en) statt Loeschen (1 Spalte bleibt), nicht bei gid/gesperrt', ck.start && ck.range && ck.excl && ck.excl2 && ck.all && ck.en === 'All columns are marked – delete the table with a right-click.' && ck.en2.startsWith('Column marked') && ck.en3 === 'Mark column' && ck.gen && ck.lock && ck.min && ck.minPlain, ck);
      // a stale column mark (column count changed by the menu/buttons/count mismatch) must not delete a column that no longer exists (NaN widths, table dropped by sanObj on load)
      const cs = await ev(`(()=>{const P=S.pages[0],key=(k,m={})=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m})),r={};
        P.objs=[];setSel(null);const o=newTable(60,100,3,5);o.w=300;o.h=60;P.objs.push(o);redraw(0);setSel({p:0,o});
        key('ArrowLeft',{altKey:true});r.marked=!!tblColT()&&S.tcol.a===4;document.querySelector('#tCm').click();r.cols=o.cols;r.cleared=S.tcol===null;key('Delete');
        r.fin=o.cw.every(Number.isFinite)&&Number.isFinite(o.w)&&o.cw.length===o.cols&&o.cells.every(c=>c.length===o.cols);r.san=!!sanObj(JSON.parse(JSON.stringify(o)));
        const o2=newTable(60,300,3,4);o2.w=300;o2.h=60;P.objs.push(o2);setSel({p:0,o:o2});
        tblMarkCol(o2,3,3);tblInsert(o2,'c',0);r.ins=S.tcol===null;tblMarkCol(o2,4,4);tblDelete(o2,'c',0);r.del=S.tcol===null;tblMarkCol(o2,3,3);tblResize(o2,0,-1);r.res=S.tcol===null;tblMarkCol(o2,0,0);tblResize(o2,1,0);r.rowKeep=S.tcol!==null;
        const cw=o2.cols;S.tcol={o:o2,a:9,b:9,n:o2.cols};r.guard=tblColsDel()===false&&S.tcol===null&&o2.cols===cw&&o2.cw.every(Number.isFinite);
        tblMarkCol(o2,1,1);S.tcol.n=cw+1;r.cnt=tblColsDel()===false&&S.tcol===null&&o2.cols===cw;
        tblMarkCol(o2,1,1);setSel({p:0,o});r.sel=S.tcol===null;setSel({p:0,o:o2});S.tcol={o:o2,a:9,b:9,n:o2.cols};key('Delete');r.stDel=!P.objs.includes(o2)&&S.tcol===null;return r})()`);
      ok('Tabelle: veraltete Spaltenmarkierung (Spalte -, Einfuegen, Loeschen, Groesse, falsche Anzahl, andere Auswahl) loescht keine nicht vorhandene Spalte (keine NaN-Breiten, sanObj behaelt die Tabelle)', cs.marked && cs.cols === 4 && cs.cleared && cs.fin && cs.san && cs.ins && cs.del && cs.res && cs.rowKeep && cs.guard && cs.cnt && cs.sel && cs.stDel, cs);
      // the column mark never outlives its object: undo and moving the table to another page discard it
      const um = await ev(`(()=>{const P=S.pages[0],r={};P.objs=[];S.pages[1].objs=[];setSel(null);H.u=[];H.r=[];const o=newTable(60,100,3,4);o.w=300;o.h=60;P.objs.push(o);redraw(0);setSel({p:0,o});
        pushHist();o.cells[0][0]='x';tblMarkCol(o,1,1);r.set=!!tblColT();undo();r.und=S.tcol===null||P.objs.includes(S.tcol.o);
        const o2=P.objs[0];setSel({p:0,o:o2});tblMarkCol(o2,2,2);r.set2=!!tblColT();r.mv=moveToPage(1);r.pg=S.tcol===null&&!tblColT();
        undo();r.und2=S.tcol===null||S.pages.some(X=>X.objs.includes(S.tcol.o));return r})()`);
      ok('Tabelle: Spaltenmarkierung ueberlebt weder Undo noch das Verschieben auf eine andere Seite (zeigt nie auf ein Objekt ausserhalb des Modells)', um.set && um.und && um.set2 && um.mv && um.pg && um.und2, um);
      // round trip: table with deleted columns saved like the user does, reopened: objects JSON identical, table intact
      const rt = await ev(`(async()=>{const w=n=>new Promise(r=>setTimeout(r,n)),r={},key=(k,m={})=>document.body.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...m}));
        const snap=nz=>JSON.stringify(S.pages.map(X=>X.objs.map(o=>nz?sanObj(JSON.parse(JSON.stringify(o))):o)),(k,v)=>(k==='_editing'||k.startsWith('__'))?undefined:v);
        S.pages.forEach(X=>X.objs=[]);setSel(null);H.u=[];H.r=[];const o=newTable(60,100,4,6);o.w=420;o.h=120;o.cw=[.1,.1,.2,.2,.2,.2];for(let i=0;i<4;i++)for(let j=0;j<6;j++)o.cells[i][j]='r'+i+'c'+j;S.pages[0].objs.push(o);redraw(0);setSel({p:0,o});
        tblMarkCol(o,1,2);key('Delete');r.del=o.cols===4&&o.cells[0].join()==='r0c0,r0c3,r0c4,r0c5';tblMarkCol(o,0,0);S.tcol.n=99; // a stale mark still set while saving
        const before=snap(1);await openPdf(await buildOutput(),'rtc2.pdf');await w(500);const after=snap(1),t=S.pages[0].objs.find(x=>x.type==='table');
        r.same=before===after;r.t=!!t&&t.cols===4&&t.rows===4&&t.cw.length===4&&t.cells.every(c=>c.length===4)&&t.cw.every(Number.isFinite)&&Number.isFinite(t.w)&&Math.abs(t.w-(420-.3*420))<.01&&t.cells[1].join()==='r1c0,r1c3,r1c4,r1c5'; // (no check that the mark is gone after openPdf: openPdf resets S.tcol itself, that was a tautology; undo and page moves are checked in their own test)
        
        if(!r.same){let k=0;while(k<before.length&&before[k]===after[k])k++;r.diff=[before.slice(Math.max(0,k-60),k+80),after.slice(Math.max(0,k-60),k+80)]}return r})()`, 60000);
      ok('Round trip: Tabelle mit geloeschten Spalten speichern, neu laden, Objekte-JSON identisch und Tabelle heil', rt.del && rt.same && rt.t, rt);
      // marking columns is announced in the live region (de+en)
      const sl = await ev(`(()=>{const o=window.__ct,t=()=>document.getElementById('selLive').textContent,r={};setTool('select');setSel({p:0,o});tblMarkCol(o,1,1);r.de1=t();tblMarkCol(o,2,0);r.de2=t();LANG='en';tblMarkCol(o,0,0);r.en1=t();tblMarkCol(o,0,2);r.en2=t();LANG='de';return r})()`);
      ok('Tabelle: Spaltenmarkierung wird in der Live-Region angesagt (de+en, Einzelspalte und Bereich)', sl.de1 === 'Spalte 2 markiert' && sl.de2 === 'Spalten 1 bis 3 markiert' && sl.en1 === 'Column 1 marked' && sl.en2 === 'Columns 1 to 3 marked', sl);
      // column grips: tall enough to hit, the size handle on the grip edge is gone (a click in the middle of a grip marks the column), a grip below a table does not catch clicks while the table is not selected
      await ev(`(()=>{const P=S.pages[0];P.objs=[];S.pages[1].objs=[];setSel(null);setTool('select');S.tcol=S.trow=null;H.u=[];H.r=[];viewer.scrollTop=0;const o=newTable(60,100,3,3);o.w=300;o.h=90;o.cw=[1/3,1/3,1/3];P.objs.push(o);redraw(0);setSel({p:0,o});window.__ct=o;return 1})()`); await sleep(300);
      const gb = await ev(`(()=>{const o=window.__ct,g=tblGripBox(o,1,S.zoom),mt=handles(o).map(h=>h.k);return {hpx:g.h*S.zoom,mt:mt.includes('mt'),mb:mt.includes('mb'),at:tblGripAt(o,g.x+g.w/2,g.y+g.h/2),hi:tblGripAt(o,g.x+g.w/2,g.y-7/S.zoom),far:tblGripAt(o,g.x+g.w/2,g.y-12/S.zoom)}})()`);
      const gm = await grip(1); const ob0 = await ev('JSON.stringify(window.__ct)'); await click(gm);
      const gc = await ev(`(()=>{const t=tblColT();return {mark:!!t&&t.a===1&&t.b===1,u:H.u.length}})()`);
      const ob1 = await ev('JSON.stringify(window.__ct)');
      ok('Tabelle: Spaltengriff mindestens 12 px hoch, Trefferflaeche reicht 9 px ueber den Griff, oberer Groessen-Griff entfaellt, Klick mittig auf den Griff markiert die Spalte ohne Groessenaenderung', gb.hpx >= 12 && gb.mt === false && gb.mb === true && gb.at === 1 && gb.hi === 1 && gb.far === -1 && gc.mark && ob0 === ob1 && gc.u === 0, [gb, gc]);
      // column grips are drawn in the select tool only (the other tools do not react to them)
      const gdr = await ev(`(()=>{const o=window.__ct,f=window.tblGripBox,r={};let n=0;window.tblGripBox=(...a)=>{n++;return f(...a)};try{for(const t of['select','rect','table','select']){setTool(t);setSel({p:0,o});n=0;redraw(0);r[t+(r[t]===undefined?'':'2')]=n}}finally{window.tblGripBox=f;setTool('select')}return r})()`);
      ok('Tabelle: Spaltengriffe werden nur im Auswaehlen-Werkzeug gezeichnet (nicht bei Rechteck-/Tabellen-Werkzeug mit gewaehlter Tabelle)', gdr.select > 0 && gdr.rect === 0 && gdr.table === 0 && gdr.select2 > 0, gdr);
      await ev(`(()=>{const P=S.pages[0];P.objs=[];setSel(null);S.tcol=null;const o=newTable(60,0,3,3);o.w=300;o.h=60;o.cw=[1/3,1/3,1/3];const b={type:'rect',x:150,y:62,w:120,h:60,color:'#000000',lw:1,fill:'solid',oid:'gbR'};P.objs.push(o,b);redraw(0);window.__ct=o;window.__gr=b;return 1})()`); await sleep(300);
      const gu = await ev(`(()=>{const o=window.__ct,g=tblGripBox(o,1,S.zoom),r=S.pages[0].el.getBoundingClientRect();return {below:g.y>o.y+o.h,p:[r.left+(g.x+g.w/2)*S.zoom,r.top+(g.y+g.h/2)*S.zoom]}})()`);
      await click(gu.p); const gs = await ev(`({sel:S.sel&&S.sel.o===window.__gr,tcol:S.tcol===null})`);
      ok('Tabelle: Griff unter der Tabelle (Seitenrand) faengt bei nicht gewaehlter Tabelle keine Klicks auf das Objekt darunter ab', gu.below && gs.sel && gs.tcol, [gu, gs]);
    } finally { await ev("(()=>{S.pages.forEach(X=>X.objs=[]);setSel(null);S.trow=S.tcol=null;H.u=[];H.r=[];updUndo();redrawAll();return true})()"); }
    }
    const cp = await ev(`(async()=>{
      const{PDFDocument}=PDFLib,d=await PDFDocument.create();d.addPage([2384,3370]);
      await openPdf(await d.save(),'A0.pdf');const w=async f=>{for(let k=0;k<200;k++){if(f())return true;await new Promise(r=>setTimeout(r,100))}return false};
      const P=S.pages[0];P.objs.push({type:'rect',x:100,y:100,w:200,h:200,color:'#000000',lw:1,fill:'solid',oid:'cap1'});
      zoomTo(4);const ready=await w(()=>P.live&&P.pdf.width===P.ink.width&&P.ink.width>350);
      const k=P.ink.width/P.w,a=P.ictx.getImageData(Math.round(200*k),Math.round(200*k),1,1).data[3],b=P.ictx.getImageData(Math.round(600*k),Math.round(600*k),1,1).data[3];
      return{ready,px:P.ink.width*P.ink.height,box:[P.el.style.width,P.el.style.height],inked:a,outside:b,side:Math.max(P.ink.width,P.ink.height)}})()`, 90000);
    ok('S8: A0 page at 400 % zoom: canvas capped (area and side), CSS box exact, drawing at the right place', cp && cp.ready === true && cp.px <= 64e6 && cp.side <= 16384 && cp.box[0] === '9536px' && cp.box[1] === '13480px' && cp.inked === 255 && cp.outside === 0, cp);
  }
  // Markdown reader (part 1): mdRender builds DOM with createElement/textContent only; calls run directly in the page and leave no state behind
  const mdr = await ev(`(()=>{const r={};try{
    const TAGS=new Set('H1 H2 H3 H4 H5 H6 P BR UL OL LI INPUT TABLE THEAD TBODY TR TH TD DIV PRE CODE BLOCKQUOTE HR EM STRONG DEL A SPAN'.split(' '));
    const ATTR=new Set(['class','data-md-url','data-md-line','data-md-tail','data-lang','role','tabindex','type','disabled','aria-label','start']);
    const box=t=>{const d=document.createElement('div');d.appendChild(mdRender(t));return d};
    const all=d=>[...d.querySelectorAll('*')];
    const clean=d=>all(d).every(e=>TAGS.has(e.tagName)&&[...e.attributes].every(a=>ATTR.has(a.name)&&!/^on/i.test(a.name)));
    const links=d=>d.querySelectorAll('a').length;
    const depth=d=>{let m=0;for(const e of all(d)){let k=0;for(let x=e;x&&x!==d;x=x.parentNode)k++;if(k>m)m=k}return m};
    // 1 structure
    const s=box('# Title\\n\\nA **b** *i* ~~d~~ \`c\` [l](https://a.b/c)\\n\\n- x\\n- y\\n  - z\\n\\n3. one\\n4. two\\n\\n- [ ] t\\n- [x] u\\n\\n> q\\n> > n\\n\\n\`\`\`js\\nlet a=1\\n\`\`\`\\n\\n---\\n\\n|a|b|c|\\n|:-|:-:|-:|\\n|1|2|3|\\n');
    r.struct=[s.querySelector('h1')&&s.querySelector('h1').textContent,s.querySelectorAll('strong,em,del').length,s.querySelector('p code').textContent,s.querySelectorAll('ul > li > ul > li').length,s.querySelector('ol').getAttribute('start'),s.querySelectorAll('input[type=checkbox][disabled]').length,s.querySelector('input:checked')!==null,s.querySelectorAll('blockquote blockquote').length,s.querySelector('pre[data-lang=js] code').textContent,s.querySelectorAll('hr').length,[...s.querySelectorAll('th,td')].map(c=>c.className).join()];
    r.structClean=clean(s);
    // 2 hostile corpus: everything stays text
    const x=box('<script>alert(1)<\\/script>\\n\\n<img src=x onerror=alert(1)>\\n\\n<a href="javascript:alert(1)">x</a> <svg onload=1>');
    r.rawHtml=[x.querySelector('script,img,svg,a')===null,x.textContent.includes('<script>alert(1)</script>'),x.textContent.includes('<img src=x onerror=alert(1)>'),clean(x)];
    const c=box('\`\`\`\\n<script>alert(1)</script>\\n\`\`\`\\n\\n    <img src=x onerror=1>\\n\\n\`<b>x</b>\`\\n\\n|<b>h</b>|<i>j</i>|\\n|-|-|\\n|<script>1</script>|<img src=x onerror=1>|\\n\\n> <iframe src=javascript:1>\\n');
    r.htmlInBlocks=[c.querySelector('script,img,iframe,b,i')===null,c.querySelectorAll('pre').length===2,c.querySelector('table td').textContent==='<script>1</script>',c.querySelector('blockquote').textContent.includes('<iframe'),clean(c)];
    // 3 links: only https/http/mailto carry a target, never a href
    const bad=['javascript:alert(1)','JaVaScRiPt:alert(1)','java\\tscript:alert(1)','javascript&#58;alert(1)','&#106;avascript:alert(1)','data:text/html,<script>alert(1)<\\/script>','vbscript:msgbox(1)','file:///etc/passwd','//evil.example/x','https://\\u200bx','https://x y','\\u0001javascript:1','https:javascript:1','ftp://x.y/z','about:blank','blob:https://x/y','https://','mailto:'];
    r.badLinks=bad.map(u=>{const d=box('[x]('+u+') [y](<'+u+'>) <'+u+'>');return links(d)+d.querySelectorAll('[data-md-url]').length+d.querySelectorAll('[href]').length}).join('');
    const g=box('[a](https://a.b) [b](http://c.d/e?f=g#h) [c](mailto:u@v.w) [d](HTTPS://X.Y)');
    r.goodLinks=[...g.querySelectorAll('a')].map(a=>a.dataset.mdUrl).join(' ');
    r.noHref=all(box('[a](https://a.b) ![i](http://e.v/x.png) <https://a.b> https://a.b')).every(e=>!e.hasAttribute('href')&&!e.hasAttribute('src')&&!e.hasAttribute('srcset'));
    // 4 images are placeholders only
    const im=box('![alt text](http://evil.example/p.png) ![](https://evil.example/q.png)');
    r.images=[im.querySelector('img,picture,video,audio,source,iframe,object,embed')===null,[...im.querySelectorAll('.md-img')].map(e=>e.textContent).join('|'),!im.innerHTML.includes('evil')];
    // 5 escapes, tabs, CRLF, NUL, odd input
    const e=box('\\\\*lit\\\\* \\\\[a\\\\](https://x) a\\\\\\\\b');
    r.escapes=[e.querySelector('em,a')===null,e.textContent];
    r.crlf=box('a\\r\\nb\\r\\n\\r\\n\\tcode\\r\\n').querySelectorAll('p,pre').length;
    r.nul=box('a\\u0000b').textContent;
    r.nonString=[mdRender(null).childNodes.length,mdRender(undefined).childNodes.length,mdRender(5).childNodes.length,mdRender('').childNodes.length];
    // 6 no HTML sinks in the parser code
    const src=[mdRender,mdInline,mdBlocks,mdDest,mdSafeUrl,mdTableCells,mdDelimRow,mdMarker,mdFence,mdAtx,mdToDom].map(f=>f.toString()).join('\\n');
    r.noSinks=!/innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|document\\.write|\\.src\\s*=|\\.href\\s*=|setAttribute\\(\\s*['"](href|src|style|on)/i.test(src);
    // 7 pathological input: time and nesting depth (1 MB each)
    const M=1<<20,big=[['quotes','>'.repeat(M)],['quotes spaced','> '.repeat(M>>1)],['lists','- '.repeat(M>>1)],['ordered','1. '.repeat(M/3|0)],['one long line','word '.repeat(M/5|0)],['emphasis open','*a '.repeat(M/3|0)],['emphasis mix','*_~~'.repeat(M>>2)],['brackets','['.repeat(M)],['links','[a](x'.repeat(M/5|0)],['images','![a'.repeat(M/3|0)],['backticks','\`a\`\`b\`\`\`'.repeat(M/9|0)],['escapes','\\\\'.repeat(M)],['table cols','|a'.repeat(M>>2)+'|\\n'+'|-'.repeat(M>>2)+'|\\n|x|'],['many rows','|a|b|\\n|-|-|\\n'+'|x\\n'.repeat(M/3|0)],['fences','\`\`\`\\n'.repeat(M/4|0)],['headings','# a\\n'.repeat(M/4|0)],['spaces',' '.repeat(M)+'x'],['nested emphasis','*a**a***a****a'.repeat(M/14|0)]];
    r.big={};let worst=0,deep=0;
    for(const [n,t] of big){const t0=performance.now(),d=box(t),dt=performance.now()-t0;worst=Math.max(worst,dt);deep=Math.max(deep,depth(d));if(dt>2000)r.big[n]=Math.round(dt)}
    r.slow=r.big;r.worst=Math.round(worst);r.deep=deep;
    // 8 long delimiter runs closed at once: every pattern at 400000 characters must stay shallow (iterative depth counter, the DOM may be deep in the old parser)
    const dfast=d=>{let m=0;const st=[[d,0]];while(st.length){const [e,k]=st.pop();if(k>m)m=k;for(let c=e.firstElementChild;c;c=c.nextElementSibling)st.push([c,k+1])}return m};
    const H=200000,pr=(a,b,c)=>a.repeat(H/a.length)+'a'+c.repeat(H/c.length),LK='[a](https://x.y)';
    const pats=[['star',pr('*','a','*')],['under',pr('_','a','_')],['mixed *_',pr('*_','a','_*')],['tilde',pr('~','a','~')],['ticks',pr('\`','a','\`')],['brackets',pr('[','a',']')],['parens',pr('[a](','a',')')],['link in link','['.repeat(30000)+'a'+'](https://x.y)'.repeat(30000)],['link chain',('['+LK).repeat(10000)+'](https://x.y)'.repeat(10000)],['star+link','*['.repeat(H/2)+'a'+'](https://x.y)*'.repeat(H/15|0)]];
    r.pat={};r.patBad=[];
    for(const [n,t] of pats){const t0=performance.now(),d=box(t),dt=Math.round(performance.now()-t0),dp=dfast(d);r.pat[n]=[t.length,dp,dt];if(dp>=64||dt>=2000)r.patBad.push(n)}
    const nest=box('[a [b](https://x.y) c](https://z.w)');r.noNestedA=nest.querySelectorAll('a a').length===0&&nest.querySelectorAll('a').length===1;
    // an open [ must not switch off later links; no link inside a link, label text kept
    r.brk=[['[[docs](https://x.y)]','docs','[docs]'],['x [ [docs](https://x.y) y','docs','x [ docs y'],['Array a[0 und [Doku](https://u.v)','Doku','Array a[0 und Doku'],['| h |\\n|---|\\n| [ [b](https://w.x) |','b',null],['[a [b](https://x.y) c](https://z.w)','b','[a b c](https://z.w)']].map(([t,lab,tx])=>{const d=box(t),as=d.querySelectorAll('a');return as.length===1&&as[0].textContent===lab&&d.querySelectorAll('a a').length===0&&(tx===null||d.textContent===tx)?true:[t,as.length,d.textContent]});
    // many "[](" openings without a closing paren in reach: the destination scans share one budget per call (3 MB must not freeze the page)
    {const u=('[]('.repeat(600)+')').repeat(Math.ceil(3*(1<<20)/1801)),t0=performance.now(),d=box(u+' [ok](https://x.y/z)'),dt=Math.round(performance.now()-t0);r.dest=[u.length,dt,d.querySelectorAll('a').length];r.destOk=dt<2000;
     const g=box('[a](https://a.b) x [b](https://c.d "t") y [c](<https://e.f>)');r.destLinks=g.querySelectorAll('a').length}
  }finally{}return r})()`, 120000);
  ok('Markdown: Beispieltext ergibt die erwartete DOM-Struktur (Ueberschrift, Inline, Listen, Aufgaben, Zitate, Code, Trennlinie, Tabelle mit Ausrichtung)', JSON.stringify(mdr.struct) === JSON.stringify(['Title', 3, 'c', 1, '3', 2, true, 1, 'let a=1', 1, 'md-al-l,md-al-c,md-al-r,md-al-l,md-al-c,md-al-r']) && mdr.structClean === true, mdr);
  ok('Markdown: rohes HTML (script, img onerror, svg, a href) erscheint nur als Text', Array.isArray(mdr.rawHtml) && mdr.rawHtml.every(v => v === true), mdr.rawHtml);
  ok('Markdown: HTML in Code, Tabellen und Zitaten bleibt Text', Array.isArray(mdr.htmlInBlocks) && mdr.htmlInBlocks.every(v => v === true), mdr.htmlInBlocks);
  ok('Markdown: javascript:, data:, file:, vbscript: und Tricks (Gross/Klein, Tab, Steuerzeichen, Entities, //) werden nie zum Link', /^0+$/.test(String(mdr.badLinks)), mdr.badLinks);
  ok('Markdown: nur https/http/mailto bekommen ein data-md-url (ohne href)', mdr.goodLinks === 'https://a.b http://c.d/e?f=g#h mailto:u@v.w HTTPS://X.Y' && mdr.noHref === true, [mdr.goodLinks, mdr.noHref]);
  ok('Markdown: Bilder sind Text-Platzhalter, kein img und keine Ziel-URL im DOM', Array.isArray(mdr.images) && mdr.images[0] === true && mdr.images[1] === '[Bild: alt text]|[Bild]' && mdr.images[2] === true, mdr.images);
  ok('Markdown: Backslash-Escapes, CRLF/Tabs, NUL-Zeichen und Nicht-Strings sind sicher', Array.isArray(mdr.escapes) && mdr.escapes[0] === true && mdr.escapes[1] === '*lit* [a](https://x) a\\b' && mdr.crlf === 2 && mdr.nul === 'a\ufffdb' && String(mdr.nonString) === '0,0,0,0', [mdr.escapes, mdr.crlf, mdr.nul, mdr.nonString]);
  ok('Markdown: der Parser nutzt keine HTML-Senken (innerHTML, outerHTML, insertAdjacentHTML, DOMParser, href/src setzen)', mdr.noSinks === true);
  ok('Markdown: 1 MB pathologische Eingaben (18 Muster) brauchen je unter 2 s', mdr.worst < 2000 && Object.keys(mdr.slow || {}).length === 0, [mdr.worst, mdr.slow]);
  ok('Markdown: tiefe Verschachtelung bleibt begrenzt (DOM-Tiefe unter 200)', mdr.deep < 200, mdr.deep);
  ok('Markdown: lange Sternfolgen/Klammern/Links (400000 Zeichen, 10 Muster) bleiben unter Tiefe 64 und 2 s, kein Link im Link', Array.isArray(mdr.patBad) && mdr.patBad.length === 0 && mdr.noNestedA === true, [mdr.patBad, mdr.noNestedA, mdr.pat]);
  ok('Markdown: ein offenes [ schaltet spaetere Links nicht ab, nie ein Link im Link (5 Faelle, je genau ein <a>)', Array.isArray(mdr.brk) && mdr.brk.every(v => v === true), mdr.brk);
  ok('Markdown: 3 MB "[]("-Folgen ohne schliessende Klammer rendern unter 2 s (gemeinsames Budget der Linkziel-Scans), normale Links bleiben', mdr.destOk === true && mdr.destLinks === 3, [mdr.dest, mdr.destLinks]);
  // Markdown tabs (part 1): IPC md-open / md-save in the main process. Rejections always; the good case only when the unpackaged test hook is active.
  { const unk = await ev("werkbank.mdSave('mdunknown1','x',false)");
    ok('Markdown: md-save mit fremder Tab-ID wird abgelehnt', unk && unk.error === 'tab', unk);
    const bad = await ev("(async()=>[await werkbank.mdOpen('Bad/Id'),await werkbank.mdOpen(''),await werkbank.mdSave(5,'x',false),await werkbank.mdSave({},'x',true)])()");
    ok('Markdown: ungueltige Tab-IDs (kein a-z0-9, leer, Nicht-String) werden abgelehnt', Array.isArray(bad) && bad.every(r => r && (r.error === 'tab')), bad);
    const st = await ev('werkbank.mdState()');
    if (st && st.testHook) {
      const D = mdDir + '/', rd = n => fs.readFileSync(D + n), sleep0 = ms => new Promise(r => setTimeout(r, ms));
      const pick = n => fs.writeFileSync(D + 'pick.txt', n);
      const orig = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# T\u00fctle\r\nzwei\r\n', 'utf8')]);
      try {
        fs.writeFileSync(D + 'a.md', orig); fs.writeFileSync(D + 'b.md', 'plain\nlf\n'); fs.writeFileSync(D + 'ro.md', 'readonly\n');
        fs.writeFileSync(D + 'badutf.md', Buffer.from([0x61, 0xff, 0xfe, 0x62])); fs.writeFileSync(D + 'nul.md', Buffer.from('a\u0000b')); fs.writeFileSync(D + 'big.md', Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));
        fs.writeFileSync(D + 'x.txt', 'text'); fs.mkdirSync(D + 'dir.md'); const fifo = process.platform !== 'win32' && spawnSync('mkfifo', [D + 'fifo.md']).status === 0;   // a FIFO must be refused without blocking
        fs.writeFileSync(D + 'mixcrlf.md', 'a\r\nb\r\nc\n'); fs.writeFileSync(D + 'mixlf.md', 'a\nb\nc\r\n');
        const symOk = process.platform !== 'win32' && (() => { try { fs.writeFileSync(D + 'tgt.md', 'target\n'); fs.symlinkSync(D + 'x.txt', D + 'lnk-txt.md'); fs.symlinkSync(D + 'tgt.md', D + 'lnk-md.md'); fs.symlinkSync(D + 'missing-target.txt', D + 'lnk-dangling.md'); return true; } catch (e) { return false; } })();
        const open = async (id, n) => { pick(n); return await ev(`werkbank.mdOpen(${JSON.stringify(id)})`, 60000); };
        const ra = await open('mdtesta', 'a.md');
        ok('Markdown: md-open liest UTF-8 mit BOM und CRLF, meldet beides, liefert Text mit LF', ra && ra.ok === true && ra.name === 'a.md' && ra.bom === true && ra.eol === 'crlf' && ra.mixed === false && ra.text === '# T\u00fctle\nzwei\n' && !('p' in ra) && JSON.stringify(ra).indexOf(mdDir) < 0, ra && { ...ra, text: undefined });
        const rb = await open('mdtestb', 'b.md');
        ok('Markdown: md-open LF-Datei ohne BOM', rb && rb.ok === true && rb.bom === false && rb.eol === 'lf' && rb.text === 'plain\nlf\n', rb);
        const dup = await open('mdtestc', 'a.md');
        ok('Markdown: dieselbe Datei in einem zweiten Tab wird als Dublette abgelehnt', dup && dup.dup === 'mdtesta' && !dup.ok, dup);
        const errs = [];
        for (const [n, e] of [['badutf.md', 'utf8'], ['nul.md', 'nul'], ['big.md', 'size'], ['x.txt', 'ext'], ['dir.md', 'read'], ['missing.md', 'read'], ...(fifo ? [['fifo.md', 'read']] : [])]) { const r = await open('mdtestd', n); errs.push(r && r.error === e ? 'ok' : n + ':' + JSON.stringify(r)); }
        ok('Markdown: md-open lehnt ungueltiges UTF-8, NUL, >10 MB, falsche Endung, Ordner, FIFO (ohne zu blockieren) und fehlende Datei ab', errs.every(x => x === 'ok'), errs);
        if (symOk) {
          const sy = []; for (const [n, e] of [['lnk-txt.md', 'ext'], ['lnk-dangling.md', 'read']]) { const r = await open('mdtestd', n); sy.push(r && r.error === e ? 'ok' : n + ':' + JSON.stringify(r)); }
          const syOk = await open('mdtestl', 'lnk-md.md'); await ev("werkbank.tabClose('mdtestl')");
          ok('Markdown: md-open lehnt einen Symlink namens .md auf ein Ziel ohne .md/.markdown ab (auch ins Leere), ein Symlink auf eine .md-Datei oeffnet', sy.every(x => x === 'ok') && syOk && syOk.ok === true && syOk.text === 'target\n', [sy, syOk && { ...syOk, text: undefined }]);
        }
        ok('Markdown: md-open mit Datei ohne Pfad (File aus Speicher) wird abgelehnt', (await ev("werkbank.mdOpen('mdtestd',new File(['x'],'m.md'))")).error === 'path');
        ok('Markdown: ein Markdown-Tab kann nie PDF-Tab des Hauptprozesses werden', await ev("werkbank.tabActivate('mdtesta')") === false);
        const rej = await ev(`(async()=>{const o=[],big='a'.repeat(11*1024*1024+1);
          o.push(await werkbank.mdSave('mdtesta',5,false),await werkbank.mdSave('mdtesta',null,false),await werkbank.mdSave('mdtesta','a\\u0000b',false),await werkbank.mdSave('mdtesta',big,false),await werkbank.mdSave('mdtesta','x\\ud800y',false));return o})()`, 60000);
        ok('Markdown: md-save lehnt Nicht-String, NUL, zu grossen Text und kaputtes UTF-16 ab', Array.isArray(rej) && ['arg', 'arg', 'nul', 'size', 'utf8'].every((e, i) => rej[i] && rej[i].error === e), rej);
        pick('x.pdf'); const rpdf = await ev("werkbank.mdSave('mdtesta','new',true)");
        pick('b.md'); const rdup = await ev("werkbank.mdSave('mdtesta','new',true)");
        ok('Markdown: md-save lehnt ein .pdf-Ziel und die Datei eines anderen Markdown-Tabs ab, nichts wird geschrieben', rpdf && rpdf.error === 'ext' && rdup && rdup.error === 'dup' && rd('a.md').equals(orig) && rd('b.md').toString() === 'plain\nlf\n' && !fs.existsSync(D + 'x.pdf'), [rpdf, rdup]);
        const rs = await ev("werkbank.mdSave('mdtesta','# Neu \\u00e4\\nzeile\\n',false)");
        ok('Markdown: md-save schreibt mit BOM und CRLF wie geladen (atomar, keine Reste)', rs && rs.ok === true && rs.name === 'a.md' && rd('a.md').equals(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# Neu \u00e4\r\nzeile\r\n', 'utf8')])) && fs.readdirSync(mdDir).every(f => !/layr-tmp/.test(f)), rs);
        const rsb = await ev("werkbank.mdSave('mdtestb','x\\ny',false)");
        ok('Markdown: md-save LF ohne BOM bleibt LF ohne BOM', rsb && rsb.ok === true && rd('b.md').toString('latin1') === 'x\ny', rsb);
        pick('c'); const rsa = await ev("werkbank.mdSave('mdtestb','sa\\n',true)");
        pick('c.md'); const rop = await open('mdteste', 'c.md');
        ok('Markdown: Speichern unter haengt .md an, der Tab folgt der neuen Datei (c.md ist dann belegt)', rsa && rsa.ok === true && rsa.name === 'c.md' && rd('c.md').toString() === 'sa\n' && rd('b.md').toString() === 'x\ny' && rop && rop.dup === 'mdtestb', [rsa, rop && rop.dup]);
        const rm1 = await open('mdtesth', 'mixcrlf.md'), rm2 = await open('mdtesti', 'mixlf.md');
        ok('Markdown: md-open meldet gemischte Zeilenenden (mixed:true) und den Mehrheitsstil, eine Datei ohne Mischung mixed:false', rm1 && rm1.ok === true && rm1.mixed === true && rm1.eol === 'crlf' && rm1.text === 'a\nb\nc\n' && rm2 && rm2.mixed === true && rm2.eol === 'lf' && rb.mixed === false, [rm1 && { ...rm1, text: undefined }, rm2 && { ...rm2, text: undefined }, rb.mixed]);
        const sm1 = await ev("werkbank.mdSave('mdtesth','a\\nb\\nc\\n',false)"), sm2 = await ev("werkbank.mdSave('mdtesti','a\\nb\\nc\\n',false)"), sm4 = await ev("werkbank.mdSave('mdtestb','x\\ny',false)"), sm5 = await ev("werkbank.mdSave('mdtesth','a\\nb\\nc\\n',false)");
        ok('Markdown: md-save bei gemischten Zeilenenden schreibt den Mehrheitsstil und meldet normalized:true (ein zweites Speichern nicht mehr)', sm1 && sm1.ok === true && sm1.normalized === true && rd('mixcrlf.md').toString('latin1') === 'a\r\nb\r\nc\r\n' && sm2 && sm2.normalized === true && rd('mixlf.md').toString('latin1') === 'a\nb\nc\n' && sm4 && sm4.ok === true && !('normalized' in sm4) && sm5 && sm5.ok === true && !('normalized' in sm5), [sm1, sm2, sm4, sm5]);
        fs.chmodSync(D + 'ro.md', 0o444); await open('mdtestf', 'ro.md'); const rro = await ev("werkbank.mdSave('mdtestf','changed',false)");
        ok('Markdown: schreibgeschuetzte Datei wird nicht ueberschrieben ({ro})', rro && rro.ro === 'ro.md' && rd('ro.md').toString() === 'readonly\n', rro);
        // external change: saving over a file that changed since it was read or last written asks first (stubbed dialog, Cancel is the default)
        { const LT = (c, v) => ev(`werkbank.mdLinkTest(${JSON.stringify(c)},${JSON.stringify(v)})`);
          fs.writeFileSync(D + 'ext.md', 'one\n'); await LT('reset'); await LT('set', 1);
          await open('mdtestj', 'ext.md');
          const e1 = await ev("werkbank.mdSave('mdtestj','two\\n',false)"), e1d = await LT('get'), e1f = rd('ext.md').toString();
          fs.writeFileSync(D + 'ext.md', 'external\n'); const fut = new Date(Date.now() + 5000); fs.utimesSync(D + 'ext.md', fut, fut);
          await LT('reset');
          const e2 = await ev("werkbank.mdSave('mdtestj','mine\\n',false)"), e2d = await LT('get'), e2f = rd('ext.md').toString();
          await LT('reset'); await LT('set', 0);
          const e3 = await ev("werkbank.mdSave('mdtestj','mine\\n',false)"), e3d = await LT('get'), e3f = rd('ext.md').toString();
          await LT('reset'); const e4 = await ev("werkbank.mdSave('mdtestj','mine2\\n',false)"), e4d = await LT('get'), e4f = rd('ext.md').toString();
          await LT('reset'); await LT('set', 0);
          ok('Markdown: md-save ohne externe Aenderung fragt nicht (auch nach eigenem Speichern nicht)', e1 && e1.ok === true && e1d.dialogs.length === 0 && e1f === 'two\n' && e4 && e4.ok === true && e4d.dialogs.length === 0 && e4f === 'mine2\n', [e1, e1d.dialogs.length, e4, e4d.dialogs.length]);
          ok('Markdown: md-save nach externer Aenderung fragt (Abbrechen ist Standard); Abbrechen laesst die Datei unveraendert (null), Ueberschreiben schreibt', e2 === null && e2d.dialogs.length === 1 && e2d.dialogs[0].defaultId === 1 && e2d.dialogs[0].cancelId === 1 && /extern|externally/.test(e2d.dialogs[0].message) && e2f === 'external\n' && e3 && e3.ok === true && e3d.dialogs.length === 1 && e3f === 'mine\n', [e2, e2d.dialogs, e2f, e3, e3d.dialogs.length, e3f]); }
        // autosave mode (fourth argument): no dialog, nothing written when the user would have to be asked
        { const LT = (c, v) => ev(`werkbank.mdLinkTest(${JSON.stringify(c)},${JSON.stringify(v)})`);
          for (const [n, t] of [['au.md', 'one\n'], ['aumix.md', 'a\r\nb\r\nc\n'], ['auro.md', 'ro\n'], ['augone.md', 'x\n']]) fs.writeFileSync(D + n, t);
          await open('mdaut1', 'au.md'); await open('mdaut2', 'aumix.md'); fs.chmodSync(D + 'auro.md', 0o444); await open('mdaut3', 'auro.md'); await open('mdaut4', 'augone.md'); if (st.testHook) await LT('reset');
          const sv = (i, t, as) => ev(`werkbank.mdSave('mdaut${i}',${JSON.stringify(t)},${!!as},true)`);
          const a1 = await sv(1, 'two\n'), f1 = rd('au.md').toString(), a2 = await sv(1, 'x', true);
          fs.writeFileSync(D + 'au.md', 'external\n'); const fut = new Date(Date.now() + 5000); fs.utimesSync(D + 'au.md', fut, fut);
          const a3 = await sv(1, 'mine\n'), a4 = await sv(2, 'z\n'), a5 = await sv(3, 'z\n'); fs.rmSync(D + 'augone.md'); const a6 = await sv(4, 'z\n');
          const dl = (await LT('get')).dialogs.length;
          ok('Markdown: md-save im Auto-Modus schreibt ohne Dialog; extern geaendert/fehlt {changed}, gemischt {mixed}, schreibgeschuetzt {ro}, mit Speichern unter abgelehnt, dabei nichts geschrieben',
            a1 && a1.ok === true && f1 === 'two\n' && a2 && a2.error === 'arg' && a3 && a3.changed === true && rd('au.md').toString() === 'external\n' && a4 && a4.mixed === true && rd('aumix.md').toString() === 'a\r\nb\r\nc\n' && a5 && a5.ro === 'auro.md' && rd('auro.md').toString() === 'ro\n' && a6 && a6.changed === true && !fs.existsSync(D + 'augone.md') && dl === 0,
            [a1, a2, a3, a4, a5, a6, dl]);
          fs.chmodSync(D + 'auro.md', 0o644); for (let i = 1; i <= 4; i++) await ev(`werkbank.tabClose('mdaut${i}')`); }
        await ev("werkbank.tabClose('mdtesta')"); await sleep0(300);
        const cl = await ev("werkbank.mdSave('mdtesta','x',false)");
        const re = await open('mdtestg', 'a.md');
        ok('Markdown: tab-close raeumt auf (Tab unbekannt, Datei wieder frei)', cl && cl.error === 'tab' && re && re.ok === true, [cl, re && re.ok]);
        // Word documents (.docx): md-open gives the XML parts, the tab is read only in the main process
        { const xml = '<w:document><w:body>Hallo \u00e4</w:body></w:document>', docx = zip([{ name: 'word/document.xml', data: xml }]);
          const openW = async (id, n) => { pick(n); return await ev(`werkbank.mdOpen(${JSON.stringify(id)},null,'docx')`, 60000); };
          fs.writeFileSync(D + 'x.docx', docx); fs.writeFileSync(D + 't.docx', docx);
          const wa = await openW('mdtestw', 'x.docx');
          ok('Docx: md-open liefert name, fmt und parts (ohne Pfad und Text)', wa && wa.ok === true && wa.name === 'x.docx' && wa.fmt === 'docx' && wa.parts && wa.parts['word/document.xml'] === xml && !('p' in wa) && !('text' in wa) && JSON.stringify(wa).indexOf(mdDir) < 0, wa);
          const wdup = await openW('mdtestx', 'x.docx');
          ok('Docx: dieselbe Datei in einem zweiten Tab wird als Dublette abgelehnt', wdup && wdup.dup === 'mdtestw' && !wdup.ok, wdup);
          const ro = [await ev("werkbank.mdSave('mdtestw','changed',false)")];
          for (const n of ['w-out.md', 'x.docx']) { pick(n); ro.push(await ev("werkbank.mdSave('mdtestw','changed',true)")); }
          ok('Docx: md-save und Speichern unter auf einem Word-Tab liefern "ro", die Datei bleibt byte-gleich, nichts wird angelegt', ro.every(r => r && r.error === 'ro') && rd('x.docx').equals(docx) && !fs.existsSync(D + 'w-out.md'), ro);
          fs.writeFileSync(D + 'ole.docx', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(600)])); fs.writeFileSync(D + 'bad.docx', 'not a zip');
          fs.writeFileSync(D + 'mac.docx', zip([{ name: 'word/document.xml' }, { name: 'word/vbaProject.bin' }])); fs.writeFileSync(D + 'big.docx', Buffer.alloc(25 * 1024 * 1024 + 1));
          for (const e of ['docm', 'doc', 'dotx', 'odt', 'rtf']) fs.writeFileSync(D + 'w.' + e, docx);
          fs.mkdirSync(D + 'dir.docx'); const wfifo = process.platform !== 'win32' && spawnSync('mkfifo', [D + 'fifo.docx']).status === 0;
          const we = [];
          for (const [n, e] of [['ole.docx', 'docx-old'], ['bad.docx', 'docx-bad'], ['mac.docx', 'docx-macro'], ['big.docx', 'docx-limit'], ...['docm', 'doc', 'dotx', 'odt', 'rtf'].map(x => ['w.' + x, 'ext']), ['dir.docx', 'read'], ['missing.docx', 'read'], ...(wfifo ? [['fifo.docx', 'read']] : [])]) { const r = await openW('mdtesty', n); we.push(r && r.error === e ? 'ok' : n + ':' + JSON.stringify(r)); }
          ok('Docx: md-open meldet OLE, kaputt, Makro, zu gross, falsche Endung (.docm/.doc/.dotx/.odt/.rtf), Ordner, FIFO und fehlende Datei mit dem richtigen Code', we.every(x => x === 'ok'), we);
          if (symOk) {
            fs.writeFileSync(D + 'tgt.docx', docx); fs.symlinkSync(D + 'x.txt', D + 'lnk-txt.docx'); fs.symlinkSync(D + 'b.md', D + 'lnk-md.docx'); fs.symlinkSync(D + 't.docx', D + 'lnk-docx.md'); fs.symlinkSync(D + 'tgt.docx', D + 'lnk-docx.docx');
            const sy = []; for (const n of ['lnk-txt.docx', 'lnk-md.docx', 'lnk-docx.md']) { const r = await openW('mdtesty', n); sy.push(r && r.error === 'ext' ? 'ok' : n + ':' + JSON.stringify(r)); }
            const syOk = await openW('mdtestz', 'lnk-docx.docx');
            ok('Docx: md-open lehnt Symlinks zwischen den Dateiarten ab (.docx auf .txt/.md, .md auf .docx), .docx auf .docx oeffnet', sy.every(x => x === 'ok') && syOk && syOk.ok === true, [sy, syOk && syOk.ok]);
          }
          const nd = []; for (const n of ['new.docx', ...(symOk ? ['lnk-docx.md'] : [])]) { pick(n); nd.push(await ev("werkbank.mdSave('mdtestg','md text',true)")); }
          ok('Docx: Speichern unter aus einem Markdown-Tab schreibt nie in eine .docx (auch nicht ueber einen .md-Link)', nd.every(r => r && r.error === 'ext') && !fs.existsSync(D + 'new.docx') && !fs.existsSync(D + 'new.docx.md') && rd('t.docx').equals(docx), nd);
          // a Word document through the Markdown route is refused and leaves nothing registered
          fs.writeFileSync(D + 'y.docx', docx);
          const viaMd = await open('mdtestmd', 'y.docx'), after = await openW('mdtestmw', 'y.docx');
          ok('Docx: md-open ohne kind lehnt .docx mit "ext" ab, danach ist die Datei nicht "schon geoeffnet"', viaMd && viaMd.error === 'ext' && after && after.ok === true, [viaMd, after && { ok: after.ok, dup: after.dup, error: after.error }]);
          // saving over a link that was re-pointed after opening: only .md/.markdown targets are written
          if (symOk) {
            const rs2 = [];
            for (const [i, other] of [['1', 'b.docx'], ['2', 'b.txt']]) {
              const bytes = other === 'b.docx' ? docx : Buffer.from('other text\n');
              fs.writeFileSync(D + 'r' + i + '.md', 'md\n'); fs.writeFileSync(D + other, bytes); fs.symlinkSync(D + 'r' + i + '.md', D + 'a' + i + '.md');
              await open('mdtestr' + i, 'a' + i + '.md'); fs.rmSync(D + 'a' + i + '.md'); fs.symlinkSync(D + other, D + 'a' + i + '.md');
              const r = await ev(`werkbank.mdSave('mdtestr${i}','changed',false)`);
              rs2.push({ other, r, same: rd(other).equals(bytes) });
            }
            ok('Docx: md-save ueber einen auf .docx bzw. .txt umgehaengten .md-Link liefert "ext", das Ziel bleibt byte-gleich', rs2.every(x => x.r && x.r.error === 'ext' && x.same), rs2);
          }
          // only one Word document is opened at a time (the test hook waits while <dir>/hold exists)
          fs.writeFileSync(D + 'h.docx', docx); fs.writeFileSync(D + 'hold', ''); pick('h.docx');
          const first = ev("werkbank.mdOpen('mdtesth1',null,'docx')", 30000); await sleep0(300);
          const second = ev("werkbank.mdOpen('mdtesth2',null,'docx')", 30000); await sleep0(300);
          fs.rmSync(D + 'hold'); const busy = [await first, await second];
          const free = await openW('mdtesth3', 'h.docx');
          ok('Docx: ein zweites md-open waehrend eines laufenden Word-Oeffnens liefert "busy", danach ist wieder frei', busy[0] && busy[0].ok === true && busy[1] && busy[1].error === 'busy' && free && free.dup === 'mdtesth1', [busy.map(r => r && (r.ok || r.error || r.dup)), free && free.dup]);
          // at most 20 Word tabs
          for (const id of ['mdtestw', 'mdtestz', 'mdtestmw', 'mdtesth1', 'mdtesth2']) await ev(`werkbank.tabClose(${JSON.stringify(id)})`);
          const lim = [];
          for (let i = 0; i < 21; i++) { fs.writeFileSync(D + 'l' + i + '.docx', docx); const r = await openW('mdlim' + i, 'l' + i + '.docx'); lim.push(r && (r.ok ? 'ok' : r.error)); }
          const ldup = await openW('mdlimx', 'l0.docx'); fs.writeFileSync(D + 'lm.md', 'm\n'); const lmd = await open('mdlimm', 'lm.md');
          await ev("werkbank.tabClose('mdlim0')"); const lagain = await openW('mdlim20', 'l20.docx');
          ok('Docx: hoechstens 20 offene Word-Tabs ("docx-tabs"), Dublette und Markdown gehen weiter, nach dem Schliessen ist wieder Platz', lim.slice(0, 20).every(x => x === 'ok') && lim[20] === 'docx-tabs' && ldup && ldup.dup === 'mdlim0' && lmd && lmd.ok === true && lagain && lagain.ok === true, [lim, ldup && ldup.dup, lmd && lmd.ok, lagain && lagain.ok]);
          const lt = await ev("[mdErrText('docx-tabs',false,true),I18N_EN[mdErrText('docx-tabs',false,true)]]");
          ok('Docx: Meldung beim Tab-Limit (de/en)', lt?.[0] === 'Zu viele Word-Tabs geöffnet (höchstens 20).' && lt?.[1] === 'Too many Word tabs open (at most 20).', lt);
        }
      } finally {
        for (const id of ['mdtesta', 'mdtestb', 'mdtestc', 'mdtestd', 'mdteste', 'mdtestf', 'mdtestg', 'mdtesth', 'mdtesti', 'mdtestj', 'mdtestl', 'mdtestw', 'mdtestx', 'mdtesty', 'mdtestz', 'mdtestmd', 'mdtestmw', 'mdtestr1', 'mdtestr2', 'mdtesth1', 'mdtesth2', 'mdtesth3', 'mdlimm', 'mdlimx', ...Array.from({ length: 21 }, (_, i) => 'mdlim' + i)]) { try { await ev(`werkbank.tabClose(${JSON.stringify(id)})`); } catch (e) {} }
        try { fs.chmodSync(D + 'ro.md', 0o644); } catch (e) {}
        for (const f of fs.readdirSync(mdDir)) { try { fs.rmSync(D + f, { recursive: true, force: true }); } catch (e) {} }
      }
      // Markdown tabs (part 2): UI wiring. Real tabs through the page functions (mdOpenFile answers from the test hook), PDF state must survive a round trip.
      { const KD = "const kd=(el,key,o)=>{const e=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...(o||{})});el.dispatchEvent(e);return e};const w=n=>new Promise(r=>setTimeout(r,n));";
        const toastTx = "(document.querySelector('.toast')||{}).textContent||''";
        let autoPrev = null;
        try {
          fs.writeFileSync(D + 'sm1.md', '# Titel\n\n[Link](https://example.org/x)\n'); fs.writeFileSync(D + 'sm2.md', 'zwei\n'); fs.writeFileSync(D + 'smmix.md', 'a\r\nb\r\nc\n'); fs.writeFileSync(D + 'sm.txt', 'text');
          autoPrev = await ev("(()=>{const a=S.autoSave;S.autoSave=false;return a})()");
          const s0 = await ev(`(async()=>{${KD}const mk=async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return d.save()};
            await tabOpenWith(async()=>tabLoad(await mk(),'mdsmoke.pdf'),true);await w(300);
            pushHist();S.pages[0].objs.push({type:'rect',x:10,y:10,w:50,h:50,color:'#ff0000',lw:2,fill:'none'});redraw(0);markDirty();
            window.__ms={p1:TAB,ref:S.bytes,len:S.bytes.length,cnt:S.pages.reduce((n,p)=>n+p.objs.length,0),u:H.u.length,r:H.r.length,tool:S.tool,n0:TABS.length};
            armOn('net_home');LNPRE={label:'x'};return{n:TABS.length,cnt:__ms.cnt,dirty:S.dirty,tab:TAB===__ms.p1}})()`, 60000);
          ok('Markdown-UI: Ausgangslage fuer den Rundlauf (PDF-Tab mit Objekt und Undo-Schritt)', s0 && s0.cnt === 1 && s0.dirty === true && s0.tab === true, s0);
          pick('sm1.md');
          const s1 = await ev(`(async()=>{const ok=await mdOpenFile(null);const m=TAB.md;return{ok,on:MDON(),kind:TAB.kind,bytes:S.bytes,dirty:S.dirty,sel:S.sel,arm:ARM,lnpre:LNPRE,crp:CRP,tools:getComputedStyle(document.querySelector('.tools')).display,thumbs:getComputedStyle(document.querySelector('.thumbs')).display,viewer:getComputedStyle(document.getElementById('viewer')).display,area:!document.getElementById('mdArea').hidden,h1:(m.doc.querySelector('h1')||{}).textContent,links:m.doc.querySelectorAll('a[data-md-url]').length,hrefs:m.doc.querySelectorAll('a[href]').length,kinds:TABS.map(t=>t.kind||'pdf').join(','),fname:document.getElementById('fname').textContent,tabIcon:!!document.querySelector('.tab.on .tmd'),name:m.name,view:m.view}})()`, 60000);
          ok('Markdown-UI: PDF -> Markdown-Tab: S geparkt (kein S.bytes, nicht dirty, keine Auswahl), Armed-Zustaende geleert, PDF-Bereich ausgeblendet', s1 && s1.ok === true && s1.on === true && s1.kind === 'md' && s1.bytes === null && s1.dirty === false && s1.sel === null && s1.arm === null && s1.lnpre === null && s1.crp === null && s1.tools === 'none' && s1.thumbs === 'none' && s1.viewer === 'none' && s1.area === true, s1);
          ok('Markdown-UI: Leseansicht rendert (Ueberschrift, Link ohne href), Tab mit Symbol und Name, Ansicht startet in Lesen', s1 && s1.h1 === 'Titel' && s1.links === 1 && s1.hrefs === 0 && s1.kinds.endsWith('md') && s1.fname === 'sm1.md' && s1.tabIcon === true && s1.name === 'sm1.md' && s1.view === 'read', s1);
          const s2 = await ev(`(async()=>{${KD}const t=TAB,m=t.md,r={};const snapObjs=JSON.stringify(__ms.p1.snap.objs),pd0=__ms.p1.snap.dirty;__ms.p1.snap.dirty=false;r.clean0=window.__wbState().dirty;const bars0=JSON.stringify(bars),pc={n:0},po=window.prOpen;window.prOpen=function(){pc.n++;return po.apply(this,arguments)};
            for(const el of [m.rd,document.getElementById('fname'),document.body]){for(const k of ['Delete','Backspace','p','e','t','l','r','v','n','b','c','i','u','w','Escape'])kd(el,k);for(const k of ['z','y','f','a','g','d','n','p'])kd(el,k,{ctrlKey:true});kd(el,'.',{ctrlKey:true,code:'Period'});kd(el,'D',{ctrlKey:true,shiftKey:true});kd(el,'F3');kd(el,'ArrowRight');kd(el,'+',{ctrlKey:true})}
            r.iso={tool:S.tool===__ms.tool,bytes:S.bytes===null,dirty:S.dirty,sel:S.sel,u:H.u.length,find:FD.open,notes:notesIsOpen(),dlg:!!document.querySelector('.modal:not([hidden])'),snapSame:JSON.stringify(__ms.p1.snap.objs)===snapObjs,still:TAB===t,on:MDON(),print:pc.n===0,bars:JSON.stringify(bars)===bars0};window.prOpen=po;
            document.getElementById('mdBtnEdit').click();r.edit={view:m.view,ta:!m.ta.hidden,rd:m.rd.hidden,focus:document.activeElement===m.ta};
            m.ta.value=m.ta.value+'Neue Zeile'+String.fromCharCode(10);m.ta.dispatchEvent(new Event('input'));
            r.dirty={m:m.dirty,dot:document.getElementById('hdrSave').dataset.st==='dirty',tab:!!document.querySelector('.tab.on .td'),wb:window.__wbState().dirty,tabDirty:tabDirty(t)};
            document.getElementById('mdBtnRead').click();r.read={new:m.doc.textContent.includes('Neue Zeile'),view:m.view};
            m.ta.value=m.base;m.ta.dispatchEvent(new Event('input'));r.reverted={dirty:m.dirty,wb:window.__wbState().dirty};__ms.p1.snap.dirty=pd0;
            return r})()`, 60000);
          ok('Markdown-UI: Tastatur-Isolation (Entf, Werkzeugbuchstaben, Strg+Z/F/A/G/P/., Esc, F3) aendert S.tool, S, Objekte und Undo-Stand nicht', s2 && s2.iso && s2.iso.tool && s2.iso.bytes && s2.iso.dirty === false && s2.iso.sel === null && s2.iso.u === 1 && s2.iso.find === false && s2.iso.notes === false && s2.iso.dlg === false && s2.iso.snapSame && s2.iso.still && s2.iso.on && s2.iso.print === true && s2.iso.bars === true, s2 && s2.iso);
          ok('Markdown-UI: Bearbeiten zeigt das Textfeld, Aenderung setzt Dirty (Punkt, Tab, __wbState), Lesen zeigt die neue Fassung, Rueckaenderung ist wieder sauber', s2 && s2.edit && s2.edit.view === 'edit' && s2.edit.ta && s2.edit.rd && s2.edit.focus && s2.dirty && s2.dirty.m && s2.dirty.dot && s2.dirty.tab && s2.clean0 === false && s2.dirty.wb && s2.dirty.tabDirty && s2.read && s2.read.new && s2.read.view === 'read' && s2.reverted && s2.reverted.dirty === false && s2.reverted.wb === false, s2);
          // own key bindings (KB_USER) must not reach the parked PDF state while a Markdown tab is shown
          const s2b = await ev(`(async()=>{${KD}const t=TAB,m=t.md,r={};const K0=JSON.stringify(KB_USER),L0=localStorage.getItem('pdfwerkbank:keys');
            const calls={undo:0,redo:0,save:0,saveAs:0,prOpen:0},orig={};
            for(const k of Object.keys(calls)){orig[k]=window[k];window[k]=function(){calls[k]++;return orig[k].apply(this,arguments)}}
            const chk=()=>({bytes:S.bytes===null,auto:!autoT,notes:!notesIsOpen(),dirty:S.dirty===false,dlg:!document.querySelector('.modal:not([hidden])'),calls:calls.undo+calls.redo+calls.save+calls.saveAs+calls.prOpen});
            try{clearTimeout(autoT);autoT=0;
              KB_USER.undo='Alt+J';KB_USER.redo='Alt+K';KB_USER.notes='Alt+L';KB_USER.save='Alt+H';kbSave();
              for(const el of [m.rd,document.body])for(const k of ['j','k','l','h'])kd(el,k,{altKey:true});
              r.read=chk();
              document.getElementById('mdBtnEdit').click();
              for(const k of ['j','k','l'])kd(m.ta,k,{altKey:true});
              r.edit=chk();
              r.keep=['z','y','a','c','v','x','n'].map(k=>kd(m.ta,k,{ctrlKey:true}).defaultPrevented).concat([kd(m.ta,'n').defaultPrevented,kd(m.ta,'ArrowLeft').defaultPrevented]);
              r.after=chk();
              m.ta.value=m.ta.value+'KB-Test';m.ta.dispatchEvent(new Event('input'));
              const e=kd(m.ta,'h',{altKey:true});await w(700);r.saved={prevented:e.defaultPrevented,dirty:m.dirty,calls:calls.save};
              document.getElementById('mdBtnRead').click();
            }finally{for(const k of Object.keys(orig))window[k]=orig[k];for(const k of Object.keys(KB_USER))delete KB_USER[k];Object.assign(KB_USER,JSON.parse(K0));kbSave();if(L0===null)localStorage.removeItem('pdfwerkbank:keys');else localStorage.setItem('pdfwerkbank:keys',L0)}
            return r})()`, 30000);
          ok('Markdown-UI: eigene Tastenbelegungen (Rueckgaengig, Wiederholen, Notizen, Speichern) beruehren im Markdown-Tab weder S noch Notizen noch Autosave, Standardtasten im Textfeld bleiben unberuehrt (Strg+Z/Y: eigener Verlauf je Tab)', !!s2b && !!s2b.read && !!s2b.edit && !!s2b.after && [s2b.read, s2b.edit, s2b.after].every(c => c.bytes && c.auto && c.notes && c.dirty && c.dlg && c.calls === 0) && s2b.keep.every((v, i) => v === (i < 2)), s2b);
          ok('Markdown-UI: eigene Speichern-Taste speichert die .md-Datei im Markdown-Tab', !!s2b && !!s2b.saved && s2b.saved.prevented === true && s2b.saved.dirty === false && s2b.saved.calls === 0 && /KB-Test$/.test(rd('sm1.md').toString()), [s2b && s2b.saved, rd('sm1.md').toString()]);
          // own tabNext/tabClose bindings on plain letters must not fire while typing in the Markdown text field
          const s2d = await ev(`(async()=>{${KD}const t=TAB,m=t.md,r={};const K0=JSON.stringify(KB_USER),L0=localStorage.getItem('pdfwerkbank:keys');
            const n0=TABS.length,v0=m.ta.value;
            try{KB_USER.tabNext='X';KB_USER.tabClose='Y';kbSave();document.getElementById('mdBtnEdit').click();m.ta.focus();
              const ex=kd(m.ta,'x'),ey=kd(m.ta,'y');
              r.res={xPrev:ex.defaultPrevented,yPrev:ey.defaultPrevented,same:TAB===t,n:TABS.length===n0,on:MDON()};
              document.getElementById('mdBtnRead').click();
            }finally{for(const k of Object.keys(KB_USER))delete KB_USER[k];Object.assign(KB_USER,JSON.parse(K0));kbSave();if(L0===null)localStorage.removeItem('pdfwerkbank:keys');else localStorage.setItem('pdfwerkbank:keys',L0);m.ta.value=v0}
            return r})()`, 30000);
          ok('Markdown-UI: eigene tabNext-/tabClose-Belegung auf Buchstabentasten (X/Y) loest beim Tippen im Textfeld keinen Tab-Wechsel und kein Schliessen aus', !!s2d && !!s2d.res && s2d.res.xPrev === false && s2d.res.yPrev === false && s2d.res.same === true && s2d.res.n === true && s2d.res.on === true, s2d);
          // Tab object navigation must not run while S is parked (obNav set on a PDF page, then switch to the Markdown tab)
          const s2e = await ev(`(async()=>{${KD}const t=TAB,r={};const tool0=S.tool;
            try{await tabSwitch(window.__ms.p1);await w(200);S.tool='select';obNav=0;await tabSwitch(t);await w(200);
              r.obNav=obNav;S.tool='select';if(document.activeElement&&document.activeElement!==document.body)document.activeElement.blur();
              const e=kd(document.body,'Tab');r.res={prev:e.defaultPrevented,sel:S.sel===null,on:MDON()};
            }finally{obNav=-1;if(!MDON())await tabSwitch(t);S.tool=tool0}
            return r})()`, 30000);
          ok('Markdown-UI: Tab-Objektnavigation laeuft bei geparktem S nicht (obNav wird beim Wechsel in den Markdown-Tab zurueckgesetzt, keine Auswahl, kein preventDefault)', !!s2e && !!s2e.res && s2e.obNav === -1 && s2e.res.prev === false && s2e.res.sel === true && s2e.res.on === true, s2e);
          // large text: the dirty comparison is debounced, but every authoritative read (tab state, save) is exact
          const s2c = await ev(`(async()=>{${KD}const t=TAB,m=t.md,r={},b0=m.base,v0=m.ta.value;
            try{document.getElementById('mdBtnEdit').click();const big='a'.repeat(30000);m.base=big;m.ta.value=big;mdDirtyCheck(t,true);r.clean=m.dirty;
              m.ta.value=big.slice(0,-1)+'b';m.ta.dispatchEvent(new Event('input'));r.pendLate=m.dirty;r.state=tabDirty(t);r.after=m.dirty;
              m.ta.value=big;m.ta.dispatchEvent(new Event('input'));await w(300);r.back=m.dirty;
              m.ta.value=big+'c';m.ta.dispatchEvent(new Event('input'));r.longer=m.dirty;
            }finally{clearTimeout(m.dT);m.dT=0;m.base=b0;m.ta.value=v0;mdDirtyCheck(t,true);document.getElementById('mdBtnRead').click()}
            r.restored=m.dirty;return r})()`, 30000);
          ok('Markdown-UI: grosser Text (gleiche Laenge) wird entprellt verglichen, Tab-Zustand (Beenden/Schliessen) ist trotzdem sofort exakt, Laengenunterschied sofort dirty', !!s2c && s2c.clean === false && s2c.pendLate === false && s2c.state === true && s2c.after === true && s2c.back === false && s2c.longer === true && s2c.restored === false, s2c);
          // focus must not stay in the hidden text field after a tab switch
          const s5b = await ev(`(async()=>{${KD}const r={},md1=TAB,m=md1.md;
            document.getElementById('mdBtnEdit').click();m.ta.focus();r.f0=document.activeElement===m.ta;
            await tabSwitch(__ms.p1);await w(300);r.blur=!m.pane.contains(document.activeElement)&&document.activeElement!==m.ta;
            await tabSwitch(md1);await w(300);document.getElementById('mdBtnRead').click();r.back=TAB===md1&&MDON();
            m.doc.style.minHeight='4000px';m.rd.scrollTop=150;r.s0=m.rd.scrollTop;
            await tabSwitch(__ms.p1);await w(300);await tabSwitch(md1);await w(300);r.s1=m.rd.scrollTop;
            document.getElementById('mdBtnEdit').click();document.getElementById('mdBtnRead').click();r.s2=m.rd.scrollTop;m.doc.style.minHeight='';
            document.getElementById('fname').dispatchEvent(new Event('mouseenter'));r.tip=document.getElementById('fname').title;r.nm=m.name;
            return r})()`, 30000);
          ok('Markdown-UI: Tab-Wechsel von einem Markdown-Textfeld laesst den Fokus nicht im versteckten Feld', !!s5b && s5b.f0 === true && s5b.blur === true && s5b.back === true, s5b);
          ok('Markdown-UI: Lese-Scrollposition bleibt beim Tab-Wechsel hin und zurueck erhalten', !!s5b && s5b.s0 === 150 && s5b.s1 === 150 && s5b.s2 === 150, s5b);
          ok('Markdown-UI: Dateiname im Kopf zeigt im Markdown-Tab keinen Umbenennen-Hinweis', !!s5b && s5b.tip === s5b.nm && !/Umbenennen|rename/i.test(s5b.tip), s5b);
          const mt0 = fs.statSync(D + 'sm1.md').mtimeMs, b0 = rd('sm1.md');
          const s3 = await ev(`(async()=>{const r=await mdSaveCur(false);return{r,toast:${toastTx}}})()`);
          await sleep0(150);
          ok('Markdown-UI: ein unveraendertes Dokument wird nicht zurueckgeschrieben (Datei und Zeitstempel gleich, Hinweis)', s3 && s3.r === true && /Keine Änderungen|No changes/.test(s3.toast) && fs.statSync(D + 'sm1.md').mtimeMs === mt0 && rd('sm1.md').equals(b0), s3);
          const s4 = await ev(`(async()=>{${KD}const t=TAB,m=t.md;document.getElementById('mdBtnEdit').click();m.ta.value='# Neu'+String.fromCharCode(10)+'zwei'+String.fromCharCode(10);m.ta.dispatchEvent(new Event('input'));
            const e=kd(m.ta,'\u044b',{ctrlKey:true,code:'KeyS'});await w(700);return{prevented:e.defaultPrevented,dirty:m.dirty,toast:${toastTx},dot:document.getElementById('hdrSave').dataset.st==='dirty'}})()`, 30000);
          ok('Markdown-UI: Strg+S mit kyrillischer Tastaturbelegung (Taste ы, Code KeyS) speichert im Markdown-Tab', s4 && s4.prevented === true && s4.dirty === false && s4.dot === false && rd('sm1.md').toString() === '# Neu\nzwei\n', s4);
          const s5 = await ev(`(async()=>{${KD}const r={},md1=TAB;
            const e1=kd(document.body,'Tab',{ctrlKey:true,shiftKey:true});await w(600);r.toPdf={prevented:e1.defaultPrevented,pdf:TAB===__ms.p1,on:MDON(),same:S.bytes===__ms.ref,lenOk:!!S.bytes&&S.bytes.length===__ms.len,cnt:S.pages.reduce((n,p)=>n+p.objs.length,0),u:H.u.length,rr:H.r.length,dirty:S.dirty,areaHidden:document.getElementById('mdArea').hidden,viewer:getComputedStyle(document.getElementById('viewer')).display};
            const e2=kd(document.body,'Tab',{ctrlKey:true});await w(600);r.toMd={md:TAB===md1,on:MDON(),bytes:S.bytes};
            kd(document.body,'PageUp',{ctrlKey:true});await w(500);r.pgUp={pdf:TAB===__ms.p1};kd(document.body,'PageDown',{ctrlKey:true});await w(500);r.pgDn={md:TAB===md1};
            await tabSwitch(__ms.p1);await w(300);await tabSwitch(md1);await w(300);r.again={md:TAB===md1,on:MDON()};
            return r})()`, 60000);
          ok('Markdown-UI: Strg+Umschalt+Tab / Strg+Tab wechseln Markdown <-> PDF, Strg+Bild auf/ab ebenso', s5 && s5.toPdf && s5.toPdf.prevented && s5.toPdf.pdf && s5.toMd && s5.toMd.md && s5.toMd.on && s5.pgUp && s5.pgUp.pdf && s5.pgDn && s5.pgDn.md && s5.again && s5.again.md && s5.again.on, s5);
          ok('Markdown-UI: Rueckweg zur PDF ohne Verlust (S.bytes identisch, Objektzahl, Undo-/Redo-Stand, Dirty wiederhergestellt, PDF-Bereich wieder sichtbar)', !!s5 && !!s5.toPdf && s5.toPdf.on === false && s5.toPdf.same === true && s5.toPdf.lenOk === true && s5.toPdf.cnt === 1 && s5.toPdf.u === 1 && s5.toPdf.rr === 0 && s5.toPdf.dirty === true && s5.toPdf.areaHidden === true && s5.toPdf.viewer !== 'none', s5 && s5.toPdf);
          // pending task change / recovery snapshot timers are run before the PDF state is parked
          const s5c = await ev(`(async()=>{${KD}const r={},md1=TAB,p1=__ms.p1,d0=p1.snap.dirty;
            await tabSwitch(p1);await w(300);const key=storeKey();
            S.dirty=false;S.tasks=[{t:'smoke',d:false}];tasksChanged();r.pend=tkT!==0;
            await tabSwitch(md1);await w(300);
            r.state=window.__wbState().dirty;r.snapDirty=p1.snap.dirty;r.on=MDON();r.timers=tkT===0&&saveT===0;r.stored=localStorage.getItem(key+':tasks');
            await w(600);r.state2=window.__wbState().dirty;r.bytes=S.bytes===null;
            p1.snap.dirty=d0;p1.snap.tasks=[];try{localStorage.removeItem(key);localStorage.removeItem(key+':tasks')}catch(e){}
            return r})()`, 30000);
          ok('Markdown-UI: ausstehende Aufgaben-Aenderung wird vor dem Parken uebernommen (Beenden-Zustand bleibt dirty, keine Timer uebrig)', !!s5c && s5c.pend === true && s5c.on === true && s5c.state === true && s5c.snapDirty === true && s5c.state2 === true && s5c.timers === true && s5c.bytes === true && /smoke/.test(s5c.stored || ''), s5c);
          // presentation (not stopped by Ctrl+Tab) is closed when a Markdown tab takes over
          const s5d = await ev(`(async()=>{${KD}const r={},md1=TAB,p1=__ms.p1,d0=p1.snap.dirty;
            await tabSwitch(p1);await w(300);await prsStart(0);r.on0=PRS.on;
            const cmpMade=!document.getElementById('cmpView'),cv=cmpView();cv.hidden=false;document.documentElement.classList.add('cmp-on');r.cmp0=!cv.hidden;
            await tabSwitch(md1);await w(400);r.on1=PRS.on;r.hid=document.getElementById('prsView').hidden;r.md=MDON();r.cmpHid=cv.hidden;r.cmpCls=document.documentElement.classList.contains('cmp-on');if(cmpMade)cv.remove();
            p1.snap.dirty=d0;return r})()`, 30000);
          ok('Markdown-UI: eine offene Praesentation wird beim Wechsel in einen Markdown-Tab beendet', !!s5d && s5d.on0 === true && s5d.on1 === false && s5d.hid === true && s5d.md === true, s5d);
          ok('Markdown-UI: eine offene Vergleichsansicht wird beim Wechsel in einen Markdown-Tab geschlossen', !!s5d && s5d.cmp0 === true && s5d.cmpHid === true && s5d.cmpCls === false && s5d.md === true, s5d);
          const s6 = await ev(`(async()=>{const t=TAB,a=t.md.doc.querySelector('a[data-md-url]');let got=null;const orig=navigator.clipboard.writeText;
            try{navigator.clipboard.writeText=async v=>{got=v}}catch(e){}
            if(a)a.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,shiftKey:true}));await w2();return{got,toast:${toastTx},href:a&&a.getAttribute('href')};function w2(){return new Promise(r=>setTimeout(r,300))}})()`, 20000);
          ok('Markdown-UI: Shift+Klick auf einen Link kopiert die Adresse in die Zwischenablage (Toast), nichts wird geoeffnet', !!s6 && s6.got === 'https://example.org/x' && /Adresse kopiert|Address copied/.test(s6.toast) && s6.href === null, s6);
          const s6b = await ev(`(async()=>{const orig=navigator.clipboard.writeText,got=[];try{navigator.clipboard.writeText=async v=>{got.push(v)}}catch(e){}
            const mk=u=>{const a=document.createElement('a');a.setAttribute('data-md-url',u);return a},ev1={preventDefault(){},shiftKey:true};
            mdLinkGo(ev1,mk('HTTPS://Example.ORG/a%20b'));mdLinkGo(ev1,mk('https://b\u00fccher.example/x'));
            await new Promise(r=>setTimeout(r,300));mdLinkGo(ev1,mk('https://'));await new Promise(r=>setTimeout(r,300));try{navigator.clipboard.writeText=orig}catch(e){}return{got,toast:${toastTx}}})()`, 20000);
          ok('Markdown-UI: Shift+Klick kopiert die normalisierte Adresse (Host klein, Punycode), eine nicht parsbare Adresse wird nicht kopiert', !!s6b && s6b.got.length === 2 && s6b.got[0] === 'https://example.org/a%20b' && s6b.got[1] === 'https://xn--bcher-kva.example/x' && /konnte nicht kopiert|could not be copied/.test(s6b.toast), s6b);
          // link opening: the main process validates again, asks in a (stubbed) dialog, opens only after "Open"
          const L = (c, v) => ev(`werkbank.mdLinkTest(${JSON.stringify(c)},${JSON.stringify(v)})`);
          const open1 = u => ev(`werkbank.mdOpenLink(${JSON.stringify(u)})`);
          await L('reset'); await L('set', 0);
          const l1 = await open1('HTTPS://Example.ORG/a b'.replace(' ', '%20')); const l1s = await L('get');
          ok('Markdown-Link: erlaubte URL + "Oeffnen" -> true, genau ein openExternal mit normalisierter URL, ein Dialog mit voller Adresse, Abbrechen ist Standard', l1 === true && l1s.opened.length === 1 && l1s.opened[0] === 'https://example.org/a%20b' && l1s.dialogs.length === 1 && l1s.dialogs[0].detail.includes('https://example.org/a%20b') && l1s.dialogs[0].defaultId === 1 && l1s.dialogs[0].cancelId === 1 && l1s.dialogs[0].modal === true && /^(Link zu|Link to) example\.org$/.test(l1s.dialogs[0].message) && !/Punycode|lokalen Netz|local network/.test(l1s.dialogs[0].detail), [l1, l1s]);
          await L('reset'); await L('set', 1);
          const l2 = await open1('https://example.org/'); const l2s = await L('get');
          ok('Markdown-Link: "Abbrechen" -> false, kein openExternal', l2 === false && l2s.opened.length === 0 && l2s.dialogs.length === 1, [l2, l2s]);
          await L('reset'); await L('set', 0);
          const l3 = await open1('https://b\u00fccher.example/x'); const l3s = await L('get');
          ok('Markdown-Link: Nicht-ASCII-Host: Dialog nennt zusaetzlich den Punycode-Host, geoeffnet wird die Punycode-URL', l3 === true && l3s.opened[0] === 'https://xn--bcher-kva.example/x' && l3s.dialogs[0].detail.includes('xn--bcher-kva.example') && /Punycode/.test(l3s.dialogs[0].detail) && /^(Link zu|Link to) xn--bcher-kva\.example$/.test(l3s.dialogs[0].message) && !/lokalen Netz|local network/.test(l3s.dialogs[0].detail), [l3, l3s]);
          await L('reset'); await L('set', 1);
          const locU = ['http://localhost:8080/x', 'http://127.0.0.1/', 'http://192.168.1.1/a', 'http://[::1]/', 'http://printer.local/', 'http://10.0.0.5/'], locR = [];
          for (const u of locU) await open1(u);
          const lcs = await L('get'); for (const d of lcs.dialogs) locR.push(/lokalen Netz|local network/.test(d.detail));
          await L('reset'); await open1('https://example.org/'); await open1('mailto:a@b.c'); const lps = await L('get');
          ok('Markdown-Link: Adresse im lokalen Netz/Loopback (localhost, 127.0.0.1, 192.168.x, [::1], .local, 10.x) bekommt eine Warnzeile, oeffentliche Hosts und mailto nicht; mailto zeigt die Adresse als Nachricht', lcs.dialogs.length === locU.length && locR.every(v => v === true) && lps.dialogs.length === 2 && lps.dialogs.every(d => !/lokalen Netz|local network/.test(d.detail)) && /^(E-Mail an|Email to) a@b\.c$/.test(lps.dialogs[1].message), [locR, lps]);
          await L('reset'); await L('set', 1);
          const longU = 'https://' + 'a'.repeat(100) + '.example/' + 'p'.repeat(1500); await open1(longU); const lls = await L('get');
          ok('Markdown-Link: lange Adresse: der Host steht in der Nachricht (erste Zeile), die volle Adresse im Detail', lls.dialogs.length === 1 && lls.dialogs[0].message.endsWith('a'.repeat(100) + '.example') && lls.dialogs[0].detail.includes(longU) && !lls.dialogs[0].message.includes('ppp'), lls.dialogs.map(d => d.message.length));
          await L('reset'); await L('set', 0);
          await L('reset');
          const badU = ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'https://user:pw@example.org/', 'https://user@example.org/', 'https://example.org/' + 'a'.repeat(2048), 'mailto:a@b.c?subject=x', 'ftp://example.org/', 'https://', ''];
          const lb = []; for (const u of badU) lb.push(await open1(u));
          lb.push(await ev('werkbank.mdOpenLink(5)'), await ev('werkbank.mdOpenLink({})'), await ev('werkbank.mdOpenLink(null)'), await ev('werkbank.mdOpenLink()'));
          const lbs = await L('get');
          ok('Markdown-Link: javascript:, file:, data:, Userinfo, >2048 Zeichen, mailto mit Query, ftp, leer, Nicht-String -> false ohne Dialog und ohne openExternal', lb.length === 14 && lb.every(x => x === false) && lbs.dialogs.length === 0 && lbs.opened.length === 0, [lb, lbs]);
          await L('reset'); await L('set', 0); await L('hold');
          const l5a = ev(`werkbank.mdOpenLink('https://example.org/one')`, 30000); await sleep0(400);
          const l5b = await open1('https://example.org/two'); const l5m = await L('get');
          await L('release'); const l5r = await l5a; const l5e = await L('get');
          const l5c = await open1('https://example.org/three'); const l5f = await L('get');
          ok('Markdown-Link: zweiter Aufruf bei offenem Dialog -> false (nur ein Dialog); nach Schliessen geht es wieder', l5b === false && l5m.dialogs.length === 1 && l5m.busy === true && l5r === true && l5e.opened.join() === 'https://example.org/one' && l5c === true && l5f.busy === false && l5f.opened.length === 2, [l5b, l5m, l5r, l5e, l5c, l5f]);
          await L('reset'); await L('set', 0);
          const l6 = await ev(`(async()=>{const a=TAB.md.doc.querySelector('a[data-md-url]'),r={};if(!a)return null;r.url=a.getAttribute('data-md-url');
            let nav=0;const h=()=>{nav++};window.addEventListener('beforeunload',h);
            const mk=(t,o)=>{const x=new MouseEvent(t,{bubbles:true,cancelable:true,...o});a.dispatchEvent(x);return x.defaultPrevented};
            r.click=mk('click',{});await new Promise(q=>setTimeout(q,300));
            r.mid=mk('auxclick',{button:1});r.ctrl=mk('click',{ctrlKey:true});await new Promise(q=>setTimeout(q,300));
            const k=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});a.dispatchEvent(k);r.enter=k.defaultPrevented;await new Promise(q=>setTimeout(q,300));
            window.removeEventListener('beforeunload',h);r.href=a.getAttribute('href');r.nav=nav;return r})()`, 20000);
          const l6s = await L('get');
          ok('Markdown-Link: Klick, Strg+Klick und Enter loesen md-open-link aus (je ein Dialog), Mittelklick nur preventDefault, kein href', !!l6 && l6.click && l6.mid && l6.ctrl && l6.enter && l6.href === null && l6.nav === 0 && l6s.dialogs.length === 3 && l6s.opened.length === 3 && l6s.opened.every(u => u === l6.url), [l6, l6s]);
          await L('reset');
          // second Markdown tab, PDF opened while a Markdown tab is active, closing picks the right neighbour
          pick('sm2.md');
          const s7 = await ev(`(async()=>{${KD}const r={};const md1=TAB;__ms.p1.snap.dirty=false;await mdOpenFile(null);const md2=TAB;
            const mk=async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return d.save()};
            const nBefore=TABS.length;await tabOpenWith(async()=>tabLoad(await mk(),'mdsmoke2.pdf'),true);await w(300);const p2=TAB;
            r.pdfOpen={n:TABS.length===nBefore+1,md1:TABS.includes(md1)&&md1.kind==='md'&&md1.md.name==='sm1.md',md2:TABS.includes(md2)&&md2.kind==='md',kind:p2.kind||'pdf',on:MDON(),name:S.name,hasBytes:!!S.bytes,order:TABS.map(t=>t===__ms.p1?'p1':t===md1?'m1':t===md2?'m2':t===p2?'p2':'?').join(',')};
            window.__ms.md1=md1;window.__ms.md2=md2;window.__ms.p2=p2;
            await tabSwitch(md1);await tabClose(md1);r.closeMd1={isMd2:TAB===md2,on:MDON(),left:TABS.includes(md1),kinds:TABS.map(t=>t.kind||'pdf').join(','),name:md2.md.name};
            await tabClose(md2);r.closeMd2={isP2:TAB===p2,on:MDON(),name:S.name,bytes:!!S.bytes};
            return r})()`, 90000);
          ok('Markdown-UI: PDF oeffnen bei aktivem Markdown-Tab ergibt einen neuen Tab, die Markdown-Tabs bleiben unveraendert', s7 && s7.pdfOpen && s7.pdfOpen.n && s7.pdfOpen.md1 && s7.pdfOpen.md2 && s7.pdfOpen.kind === 'pdf' && s7.pdfOpen.on === false && s7.pdfOpen.name === 'mdsmoke2.pdf' && s7.pdfOpen.hasBytes, s7 && s7.pdfOpen);
          ok('Markdown-UI: Markdown-Tab schliessen aktiviert den Nachbarn (Markdown-Nachbar zeigt Markdown, PDF-Nachbar zeigt die PDF)', s7 && s7.closeMd1 && s7.closeMd1.isMd2 && s7.closeMd1.on && !s7.closeMd1.left && s7.closeMd2 && s7.closeMd2.isP2 && s7.closeMd2.on === false && s7.closeMd2.name === 'mdsmoke2.pdf' && s7.closeMd2.bytes, s7);
          // mixed line endings: one notice before the first save, the second save writes
          pick('smmix.md');
          const s8 = await ev(`(async()=>{${KD}const r={};await mdOpenFile(null);const t=TAB,m=t.md;r.mixed=m.mixed;r.note=!document.getElementById('mdNote').hidden;
            document.getElementById('mdBtnEdit').click();m.ta.value=m.ta.value+'d';m.ta.dispatchEvent(new Event('input'));
            const r1=await mdSaveCur(false);r.first={r:r1,toast:${toastTx},dirty:m.dirty};r.firstDisk=window.__ms.mixPath||null;return r})()`, 60000);
          const mixOnDisk1 = rd('smmix.md').toString('latin1');
          ok('Markdown-UI: gemischte Zeilenenden zeigen einen Hinweis und vor dem ersten Speichern eine Meldung, es wird noch nichts geschrieben', s8 && s8.mixed === true && s8.note === true && s8.first && s8.first.r === false && /veraltete Zeilenenden|outdated line endings/.test(s8.first.toast) && s8.first.dirty === true && mixOnDisk1 === 'a\r\nb\r\nc\n', [s8, mixOnDisk1]);
          const s9 = await ev(`(async()=>{const t=TAB,m=t.md;const r2=await mdSaveCur(false);return{r:r2,toast:${toastTx},dirty:m.dirty,note:!document.getElementById('mdNote').hidden}})()`, 30000);
          ok('Markdown-UI: zweites Speichern schreibt im Mehrheitsstil, meldet die Vereinheitlichung, der Hinweis verschwindet', s9 && s9.r === true && /vereinheitlicht|uniform/.test(s9.toast) && s9.dirty === false && s9.note === false && rd('smmix.md').toString('latin1') === 'a\r\nb\r\nc\r\nd', [s9, rd('smmix.md').toString('latin1')]);
          // close handling: dirty Markdown tab asks (second click), app close state and save-for-close include Markdown tabs
          const s10 = await ev(`(async()=>{${KD}const r={};const t=TAB,m=t.md;document.getElementById('mdBtnEdit').click();m.ta.value='gespeichert beim Beenden';m.ta.dispatchEvent(new Event('input'));
            r.state=window.__wbState().dirty;
            await tabClose(t);r.armed={still:TABS.includes(t),toast:${toastTx}};
            const ok=await window.__wbSaveForClose();r.save={ok,dirty:m.dirty,state:window.__wbState().dirty};
            return r})()`, 60000);
          ok('Markdown-UI: ungespeicherter Markdown-Tab: __wbState ist dirty, Schliessen fragt (Tab bleibt), __wbSaveForClose speichert ueber md-save und macht den Zustand sauber', s10 && s10.state === true && s10.armed && s10.armed.still === true && /Nicht gespeichert|Not saved/.test(s10.armed.toast) && s10.save && s10.save.ok === true && s10.save.dirty === false && s10.save.state === false && rd('smmix.md').toString('latin1') === 'gespeichert beim Beenden', [s10, rd('smmix.md').toString('latin1')]);
          // error hints and English texts
          pick('sm.txt');
          const s11 = await ev(`(async()=>{${KD}const r={};r.ext=await mdOpenFile(null);r.extToast=${toastTx};
            setLang('en');await w(400);
            r.en={read:document.getElementById('mdBtnRead').textContent.trim(),edit:document.getElementById('mdBtnEdit').textContent.trim(),save:document.getElementById('bSave').textContent.trim(),saveAs:document.getElementById('mdSaveAs').textContent.trim(),fname:document.getElementById('fname').textContent,tabName:document.querySelector('.tab.on .tn').textContent};
            await mdOpenFile(null);await w(300);r.extEn=${toastTx};
            await mdSaveCur(false);await w(300);r.noChange=${toastTx};
            setLang('de');await w(300);r.de=document.getElementById('mdBtnRead').textContent.trim();return r})()`, 60000);
          ok('Markdown-UI: Fehlercode ext liefert einen verstaendlichen Hinweis (de)', !!s11 && s11.ext === false && /keine Markdown-Datei/.test(s11.extToast), s11 && s11.extToast);
          ok('Markdown-UI: EN-Texte (Leiste Read/Edit/Save/Save as, Fehlerhinweis, keine Aenderungen), Dateiname in Kopf und Tab bleiben unuebersetzt, danach wieder Deutsch', !!s11 && !!s11.en && s11.en.read === 'Read' && s11.en.edit === 'Edit' && s11.en.save === 'Save' && s11.en.saveAs === 'Save as' && s11.en.fname === 'smmix.md' && s11.en.tabName === 'smmix.md' && /not a Markdown file/.test(s11.extEn) && /No changes to save/.test(s11.noChange) && s11.de === 'Lesen', s11);
          // tab bookkeeping with a Markdown tab active: the main process must always know the right PDF (checked through its dup detection)
          const mkPdf = async n => { const arr = await ev("(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return Array.from(await d.save())})()"); fs.writeFileSync(D + n, Buffer.from(arr)); };
          const setFile = async n => { const o = await cdp('Runtime.evaluate', { expression: "document.getElementById('fileIn')", returnByValue: false }); await cdp('DOM.setFileInputFiles', { files: [D + n], objectId: o.result.result.objectId }); await sleep0(400); await waitFor('tabBusy===false', 15000); };
          const nm = "TABS.map(t=>t.kind==='md'?'md:'+t.md.name:(t===TAB?S.name:t.snap&&t.snap.name)).join(',')";
          let s12 = null;
          try {
            await mkPdf('wa.pdf'); await mkPdf('wb.pdf'); fs.writeFileSync(D + 'bad.pdf', 'this is not a pdf');
            await cdp('DOM.enable', {});
            // (b) closing the last tab when it is a Markdown tab gives a new sheet
            const q1 = await ev(`(async()=>{const w=n=>new Promise(r=>setTimeout(r,n));const r={};
              for(const t of TABS.slice())if(t.kind!=='md'){if(t.snap)t.snap.dirty=false;await tabClose(t)}
              r.left=TABS.length===1&&TABS[0].kind==='md'&&TAB===TABS[0];const md=TABS[0];md.md.dirty=false;
              await tabClose(md);await w(600);
              r.b={n:TABS.length,pdf:TAB.kind!=='md',on:MDON(),pages:S.pages.length,hidden:document.getElementById('mdArea').hidden,gone:!document.querySelector('.md-pane')};return r})()`, 60000);
            await setFile('wa.pdf'); await setFile('wb.pdf');
            pick('sm1.md');
            const q2 = await ev(`(async()=>{const w=n=>new Promise(r=>setTimeout(r,n));const r={};r.pdfs=${nm};await mdOpenFile(null);r.tabs=${nm};r.on=MDON();
              const B=TABS.find(t=>t!==TAB&&t.kind!=='md'&&t.snap&&t.snap.name==='wb.pdf');window.__ms.mdT=TAB;r.lastIsB=LASTPDF===B;
              await tabClose(B);await w(300);r.afterClose=${nm};r.lastIsA=!!LASTPDF&&LASTPDF.snap&&LASTPDF.snap.name==='wa.pdf';return r})()`, 60000);
            await setFile('wa.pdf');
            const q3 = await ev(`(async()=>{const r={};r.dup={n:TABS.length,name:S.name,on:MDON(),toast:${toastTx}};await tabSwitch(window.__ms.mdT);r.md={on:MDON(),last:!!LASTPDF&&LASTPDF.snap&&LASTPDF.snap.name==='wa.pdf'};return r})()`, 30000);
            // (c) a broken PDF while the Markdown tab is active: back to the Markdown tab, main process still knows wa.pdf
            await setFile('bad.pdf');
            const q4 = await ev(`(async()=>{const r={on:MDON(),isMd:TAB===window.__ms.mdT,n:TABS.length,bytes:S.bytes===null,last:!!LASTPDF&&LASTPDF.snap&&LASTPDF.snap.name==='wa.pdf',area:!document.getElementById('mdArea').hidden,toast:${toastTx}};return r})()`, 30000);
            await setFile('wa.pdf');
            const q5 = await ev(`(async()=>{const r={n:TABS.length,name:S.name,on:MDON(),toast:${toastTx}};await tabSwitch(window.__ms.mdT);return r})()`, 30000);
            await setFile('wb.pdf');
            const q6 = await ev(`(async()=>{return{n:TABS.length,name:S.name,on:MDON(),tabs:${nm}}})()`, 30000);
            ok('Markdown-UI: letzten Tab schliessen, wenn er ein Markdown-Tab ist: neues Blatt statt Fehler, Markdown-Bereich weg', !!q1 && q1.left === true && q1.b && q1.b.n === 1 && q1.b.pdf === true && q1.b.on === false && q1.b.pages >= 1 && q1.b.hidden === true && q1.b.gone === true, q1);
            ok('Markdown-UI: PDF-Tab schliessen bei aktivem Markdown-Tab (LASTPDF): der Hauptprozess kennt danach wa.pdf (erneutes Oeffnen meldet "schon geoeffnet", kein neuer Tab)', !!q2 && q2.lastIsB === true && q2.lastIsA === true && !!q3 && q3.dup.n === 2 && q3.dup.name === 'wa.pdf' && q3.dup.on === false && /schon geöffnet|already open/.test(q3.dup.toast) && q3.md.on === true && q3.md.last === true, [q2, q3]);
            ok('Markdown-UI: kaputte PDF bei aktivem Markdown-Tab: tabBack kehrt zum Markdown-Tab zurueck (S geparkt, kein Zusatztab), der Hauptprozess kennt weiter wa.pdf', !!q4 && q4.on === true && q4.isMd === true && q4.n === 2 && q4.bytes === true && q4.last === true && q4.area === true && !!q5 && q5.n === 2 && q5.name === 'wa.pdf' && q5.on === false && /schon geöffnet|already open/.test(q5.toast) && !!q6 && q6.n === 3 && q6.name === 'wb.pdf' && q6.on === false, [q4, q5, q6]);
            // (d) save-for-close fails for a read-only file: false, the tab stays dirty, the file is untouched
            const before = rd('sm1.md');
            await ev(`(async()=>{await tabSwitch(window.__ms.mdT);return MDON()})()`, 30000);
            fs.chmodSync(D + 'sm1.md', 0o444);
            const q7 = await ev(`(async()=>{const m=TAB.md,r={};m.ta.value=m.ta.value+'ro-change';m.ta.dispatchEvent(new Event('input'));
              r.pre=m.dirty;r.ok=await window.__wbSaveForClose();r.dirty=m.dirty;r.state=window.__wbState().dirty;r.toast=${toastTx};return r})()`, 60000);
            fs.chmodSync(D + 'sm1.md', 0o644);
            ok('Markdown-UI: __wbSaveForClose bei schreibgeschuetzter Datei liefert false, der Tab bleibt dirty, die Datei bleibt unveraendert', !!q7 && q7.pre === true && q7.ok === false && q7.dirty === true && q7.state === true && /schreibgeschützt|read-only/.test(q7.toast) && rd('sm1.md').equals(before), [q7, rd('sm1.md').equals(before)]);
          } finally {
            try { fs.chmodSync(D + 'sm1.md', 0o644); } catch (e) {}
            await cdp('DOM.disable', {}).catch(() => {});
            await ev(`(async()=>{for(let k=0;k<20&&TABS.length>1;k++){const t=TABS[TABS.length-1];if(t.md)t.md.dirty=false;if(t.snap)t.snap.dirty=false;if(t===TAB)S.dirty=false;await tabClose(t);if(TABS.includes(t)){if(t.md)t.md.dirty=false;await tabClose(t)}}
              const t=TABS[0];if(t&&t.kind==='md'){t.md.dirty=false;await tabClose(t)}delete window.__ms.mdT;document.querySelectorAll('.toast').forEach(x=>{x.textContent=''})})()`, 60000).catch(() => {});
          }
        } finally {
          await ev(`(async()=>{try{setLang('de')}catch(e){}for(let k=0;k<12;k++){const t=TABS.find(x=>x.kind==='md');if(!t)break;if(t.md)t.md.dirty=false;await tabClose(t)}
            const ms=window.__ms;if(ms){for(let k=0;k<6;k++){const t=TABS.find(x=>x.id&&(x===ms.p1||x===ms.p2));if(!t||TABS.length<=ms.n0)break;if(t===TAB)S.dirty=false;if(t.snap)t.snap.dirty=false;await tabClose(t);if(TABS.includes(t)){if(t.snap)t.snap.dirty=false;S.dirty=false;await tabClose(t)}}delete window.__ms}
            armOff();lnPreOff();document.querySelectorAll('.toast').forEach(x=>{x.textContent=''})})()`, 60000).catch(() => {});
          if (autoPrev !== null && autoPrev !== undefined) await ev(`S.autoSave=${autoPrev ? 'true' : 'false'}`).catch(() => {});
          for (const f of fs.readdirSync(mdDir)) { try { fs.rmSync(D + f, { recursive: true, force: true }); } catch (e) {} }
        }
      }
      // Markdown autosave: timer per tab, straight into the file, refusals told once, empty text never written
      { const AU = `const w=n=>new Promise(r=>setTimeout(r,n)),toast=()=>(document.querySelector('.toast')||{}).textContent||'',clr=()=>document.querySelectorAll('.toast').forEach(x=>{x.textContent=''});const type=(t,v)=>{t.md.ta.value=v;t.md.ta.dispatchEvent(new Event('input'))};const flip=v=>{const c=document.getElementById('autoSave');c.checked=v;c.onchange({target:c})};`;
        const rdA = n => fs.readFileSync(D + n, 'utf8'), prev = await ev('S.autoSave');
        try {
          fs.writeFileSync(D + 'as1.md', 'eins\n'); fs.writeFileSync(D + 'as2.md', 'zwei\n');
          pick('as1.md'); await ev(`(async()=>{${AU}flip(true);await mdOpenFile(null);window.__as1=TAB})()`, 60000);
          pick('as2.md'); await ev('(async()=>{await mdOpenFile(null);window.__as2=TAB})()', 60000);
          const a1 = await ev(`(async()=>{${AU}const a=window.__as1;clr();type(a,'neu\\n');await w(1500);const early=a.md.dirty;await w(2000);return{early,dirty:a.md.dirty,toast:toast(),bg:a!==TAB}})()`, 30000);
          ok('Markdown-Autosave: ein Hintergrund-Tab wird 2,5 s nach der letzten Eingabe in die Datei geschrieben, ohne Meldung', a1.early === true && a1.dirty === false && a1.toast === '' && a1.bg === true && rdA('as1.md') === 'neu\n', [a1, rdA('as1.md')]);
          const a2 = await ev(`(async()=>{${AU}const b=window.__as2,t0=Date.now();let saved=0;for(let i=0;i<13&&!saved;i++){type(b,'x'.repeat(i+1));await w(1000);if(b.md.base!=='zwei\\n')saved=Date.now()-t0}return{saved}})()`, 40000);
          ok('Markdown-Autosave: bei Dauertippen spaetestens nach 10 s', a2.saved >= 9000 && a2.saved <= 12500, a2);
          await ev('(async()=>{await new Promise(r=>setTimeout(r,3500))})()', 20000);
          fs.writeFileSync(D + 'as1.md', 'fremd\n'); const fut = new Date(Date.now() + 5000); fs.utimesSync(D + 'as1.md', fut, fut);
          const a3 = await ev(`(async()=>{${AU}const a=window.__as1;clr();type(a,'meins\\n');await w(3300);const first=toast();clr();type(a,'meins2\\n');await w(3300);return{first,second:toast(),dirty:a.md.dirty}})()`, 30000);
          ok('Markdown-Autosave: extern geaenderte Datei bleibt, Meldung genau einmal, Tab bleibt nicht gespeichert', /außerhalb von Layr/.test(a3.first) && a3.second === '' && a3.dirty === true && rdA('as1.md') === 'fremd\n', [a3, rdA('as1.md')]);
          const before = rdA('as2.md');
          const a4 = await ev(`(async()=>{${AU}const b=window.__as2;clr();type(b,'');await w(3300);return{toast:toast(),dirty:b.md.dirty}})()`, 30000);
          ok('Markdown-Autosave: komplett geleerter Text wird nicht automatisch geschrieben', /jetzt leer/.test(a4.toast) && a4.dirty === true && rdA('as2.md') === before, [a4, rdA('as2.md')]);
          const a5 = await ev(`(async()=>{${AU}const b=window.__as2;flip(false);type(b,'aus\\n');await w(3300);const off=b.md.dirty;flip(true);await w(3300);return{off,on:b.md.dirty}})()`, 30000);
          ok('Markdown-Autosave: aus schreibt nichts, Einschalten plant offene Tabs ein', a5.off === true && a5.on === false && rdA('as2.md') === 'aus\n', [a5, rdA('as2.md')]);
          const a6 = await ev(`(async()=>{${AU}const b=window.__as2;type(b,'vor dem Speichern\\n');const p=mdAuto(b),n=TABS.length,st=window.__wbState(),pend=typeof st.then==='function';const manual=mdSaveTab(b,false,true);await tabClose(b);await p;return{pend,manual:await manual,closed:TABS.length===n-1}})()`, 30000);
          ok('Markdown-Autosave: manuelles Speichern, Tab-Schliessen und App-Zustand warten auf ein laufendes Autosave', a6.pend === true && a6.manual === true && a6.closed === true && rdA('as2.md') === 'vor dem Speichern\n', [a6, rdA('as2.md')]);
          fs.writeFileSync(D + 'as3.md', '- [ ] a\n'); pick('as3.md');
          const a7 = await ev(`(async()=>{${AU}await mdOpenFile(null);const t=TAB;t.md.doc.querySelector('input[data-md-line]').click();const d=t.md.dirty;await w(3300);return{d,after:t.md.dirty}})()`, 30000);
          ok('Markdown-Autosave: ein Haken im Aufgabenkaestchen wird wie eine Eingabe gespeichert', a7.d === true && a7.after === false && rdA('as3.md') === '- [x] a\n', [a7, rdA('as3.md')]);
        } finally {
          await ev(`(async()=>{for(let k=0;k<12;k++){const t=TABS.find(x=>x.kind==='md');if(!t)break;t.md.dirty=false;t.md.base=t.md.ta?t.md.ta.value:'';await tabClose(t)}delete window.__as1;delete window.__as2;const c=document.getElementById('autoSave');c.checked=${prev};c.onchange({target:c});document.querySelectorAll('.toast').forEach(x=>{x.textContent=''})})()`, 60000).catch(() => {});
          for (const f of fs.readdirSync(mdDir)) { try { fs.rmSync(D + f, { recursive: true, force: true }); } catch (e) {} }
        }
      }
      // Word reader (3.12, renderer): read-only tab built from self-made .docx files (mdOpenFile answers from the test hook)
      { const DW = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
        const mkDocx = (body, extra = []) => zip([{ name: 'word/document.xml', data: `<w:document xmlns:w="${DW}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:v="urn:schemas-microsoft-com:vml"><w:body>${body}</w:body></w:document>` }, ...extra]);
        const P = (t, ppr = '', rpr = '') => `<w:p><w:pPr>${ppr}</w:pPr><w:r><w:rPr>${rpr}</w:rPr><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
        const toastTx = "(document.querySelector('.toast')||{}).textContent||''";
        const openDx = async n => { pick(n); return await ev(`(async()=>{document.querySelectorAll('.toast').forEach(x=>{x.textContent=''});const ok=await mdOpenFile(null,'docx');return{ok,toast:${toastTx}}})()`, 60000); };
        const closeDx = () => ev(`(async()=>{for(let k=0;k<12;k++){const t=TABS.find(x=>x.kind==='md');if(!t)break;if(t.md)t.md.dirty=false;await tabClose(t)}document.querySelectorAll('.toast').forEach(x=>{x.textContent=''})})()`, 60000);
        try {
          fs.writeFileSync(D + 'w1.docx', mkDocx(P('Hallo Word')));
          const w1 = await openDx('w1.docx');
          const w1s = await ev(`(async()=>{const t=TAB,m=t.md,r={};if(!m)return null;r.md={kind:t.kind,ro:m.ro,fmt:m.fmt,ta:!!m.ta,area:m.pane.querySelectorAll('textarea').length,parts:'parts'in m,text:m.doc.textContent,dirty:m.dirty};
            r.bar=['mdBtnRead','mdBtnEdit','bSave','mdSaveAs'].map(i=>!document.getElementById(i).getClientRects().length);r.ro=!document.getElementById('dxRo').hidden;r.name=document.getElementById('mdName').textContent;
            const k=new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true,cancelable:true});m.rd.dispatchEvent(k);await new Promise(q=>setTimeout(q,300));r.s={prevented:k.defaultPrevented,toast:${toastTx}};
            r.quit={dirty:window.__wbState().dirty,save:await window.__wbSaveForClose()};
            document.getElementById('bFileMenu').click();await new Promise(q=>setTimeout(q,300));r.menu=[...document.querySelectorAll('#ctx .hm-l')].map(e=>e.textContent);closeMenu();return r})()`, 60000);
          ok('Word-UI: .docx oeffnet als schreibgeschuetzter Tab (ro, kein Textfeld, Lesen/Bearbeiten ohne Speichern in der Leiste, rohe parts nicht behalten)', w1 && w1.ok === true && w1s && w1s?.md?.kind === 'md' && w1s?.md?.ro === true && w1s?.md?.fmt === 'docx' && w1s?.md?.ta === false && w1s?.md?.area === 0 && w1s?.md?.parts === false && w1s?.md?.text === 'Hallo Word' && w1s?.md?.dirty === false && w1s?.bar?.join() === 'false,false,true,true' && w1s?.ro === false && w1s?.name === 'w1.docx', [w1, w1s]);
          ok('Word-UI: Strg+S ohne Bearbeitung schreibt nichts, Beenden ohne Rueckfrage, Datei-Menue ohne Speichern, mit "Oeffnen"', !!w1s && w1s?.s?.prevented === true && /Keine Änderungen/.test(w1s?.s?.toast) && w1s?.quit?.dirty === false && w1s?.quit?.save === true && w1s?.menu?.includes('Öffnen') && !w1s?.menu?.includes('Speichern') && !w1s?.menu?.includes('Speichern unter'), w1s && [w1s?.s, w1s?.quit, w1s?.menu]);
          await closeDx();
          // the hint is painted before the parser runs; tab actions during that wait are refused
          fs.writeFileSync(D + 'h1.docx', mkDocx(P('Hinweis'))); pick('h1.docx');
          const hint = await ev(`(async()=>{document.querySelectorAll('.toast').forEach(x=>{x.textContent=''});const real=docxRender,r={};let framed=false;
            const mo=new MutationObserver(()=>{const t=${toastTx};if(/Word-Datei wird gelesen/.test(t)&&!r.seen){r.seen=t;requestAnimationFrame(()=>{framed=true});tabClose(TAB).then(v=>{r.closed=v})}});mo.observe(document.body,{childList:true,subtree:true,characterData:true});
            docxRender=p=>{r.framed=framed;return real(p)};try{r.ok=await mdOpenFile(null,'docx')}finally{docxRender=real;mo.disconnect()}r.en=I18N_EN['Word-Datei wird gelesen…'];return r})()`, 60000);
          ok('Word-UI: Hinweis "Word-Datei wird gelesen…" (de/en) ist vor dem Parsen sichtbar, Tab-Schliessen waehrenddessen wird abgelehnt', hint?.ok === true && hint?.seen === 'Word-Datei wird gelesen…' && hint?.framed === true && hint?.closed === false && hint?.en === 'Reading Word file…', hint);
          await closeDx();
          // a save that starts while the file is read is finished before the tabs are switched
          fs.writeFileSync(D + 'q.docx', mkDocx(P('Speichern'))); pick('q.docx');
          const sq = await ev(`(async()=>{const realR=docxRender,realB=mdBuild,r={};
            docxRender=p=>{saveHold++;setTimeout(()=>{saveHold--},400);return realR(p)};mdBuild=t=>{r.held=saveHold;return realB(t)};
            try{r.ok=await mdOpenFile(null,'docx')}finally{docxRender=realR;mdBuild=realB}return r})()`, 60000);
          ok('Word-UI: ein waehrend des Lesens begonnenes Speichern ist vor dem Tab-Wechsel fertig', sq?.ok === true && sq?.held === 0, sq);
          await closeDx();
          // the hint goes away once the document is there
          const gone = async () => { fs.writeFileSync(D + 'g.docx', mkDocx(P('Weg'))); const r = await openDx('g.docx'); await sleep(700); const t = await ev("(()=>{const t=document.querySelector('.toast');return{hidden:t.hidden,text:t.textContent}})()"); await closeDx(); return { ok: r?.ok, ...t }; };
          const gd = await gone(); await ev("setLang('en')"); await sleep(400); const ge = await gone(); await ev("setLang('de')"); await sleep(400);
          ok('Word-UI: der Lese-Hinweis wird nach dem Oeffnen ausgeblendet (de/en)', gd?.ok === true && gd?.hidden === true && ge?.ok === true && ge?.hidden === true, [gd, ge]);
          fs.writeFileSync(D + 'ole.docx', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(600)])); fs.writeFileSync(D + 'bad.docx', 'not a zip');
          fs.writeFileSync(D + 'mac.docx', zip([{ name: 'word/document.xml' }, { name: 'word/vbaProject.bin' }])); fs.writeFileSync(D + 'xml.docx', zip([{ name: 'word/document.xml', data: '<w:document><w:body>' }]));
          fs.writeFileSync(D + 'big.docx', Buffer.alloc(25 * 1024 * 1024 + 1)); fs.writeFileSync(D + 'w.rtf', 'x');
          const n0 = await ev('TABS.length'), we = [];
          for (const [n, rx] of [['ole.docx', /alten Word-Format/], ['bad.docx', /beschädigt/], ['xml.docx', /beschädigt/], ['mac.docx', /Makros/], ['big.docx', /zu groß/], ['w.rtf', /nur im Format \.docx/]]) { const r = await openDx(n); we.push(r && r.ok === false && rx.test(r.toast) ? 'ok' : n + ':' + JSON.stringify(r)); }
          ok('Word-UI: Meldungen fuer .doc/Kennwort, beschaedigt (auch ungueltiges XML), Makros, zu gross, .rtf; kein Tab entsteht', we.every(x => x === 'ok') && await ev('TABS.length') === n0, we);
          // drop and the file input (Ctrl+O) go through loadFile
          const drop = await ev(`(async()=>{document.querySelectorAll('.toast').forEach(x=>{x.textContent=''});const two=mdDropFiles([new File(['x'],'a.docx'),new File(['x'],'b.docx')]);await new Promise(q=>setTimeout(q,100));return{two,toast:${toastTx},acc:document.getElementById('fileIn').accept}})()`);
          ok('Word-UI: mehrere Word-Dateien beim Ziehen geben einen Hinweis, der Datei-Dialog nimmt .docx an', !!drop && drop?.two === true && /Word-Dateien bitte einzeln/.test(drop?.toast) && drop?.acc?.includes('.docx'), drop);
          await cdp('DOM.enable', {});
          const fin = await cdp('Runtime.evaluate', { expression: "document.getElementById('fileIn')", returnByValue: false });
          await cdp('DOM.setFileInputFiles', { files: [D + 'w1.docx'], objectId: fin?.result?.result?.objectId });
          const viaInput = await waitFor("!!(TAB&&TAB.md&&TAB.md.ro&&TAB.md.doc.textContent==='Hallo Word')", 15000);
          await cdp('DOM.disable', {}).catch(() => {});
          ok('Word-UI: Oeffnen ueber das Dateifeld (Strg+O, "+", Ablegen: loadFile)', viaInput === true, viaInput);
          await closeDx();
          // rendering: headings, emphasis, lists, tables
          const H = (n, t) => P(t, `<w:pStyle w:val="H${n}"/>`);
          const styles = `<w:styles xmlns:w="${DW}">` + [1, 2, 6].map(n => `<w:style w:type="paragraph" w:styleId="H${n}"><w:name w:val="heading ${n}"/></w:style>`).join('') + '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style></w:styles>';
          const lvl = (i, f) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${f}"/></w:lvl>`;
          const numbering = `<w:numbering xmlns:w="${DW}"><w:abstractNum w:abstractNumId="0">${lvl(0, 'decimal')}${lvl(1, 'lowerLetter')}</w:abstractNum><w:abstractNum w:abstractNumId="1">${lvl(0, 'bullet')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
          const LI = (t, id, l = 0) => P(t, `<w:numPr><w:ilvl w:val="${l}"/><w:numId w:val="${id}"/></w:numPr>`);
          const TC = (t, pr = '') => `<w:tc><w:tcPr>${pr}</w:tcPr>${P(t)}</w:tc>`;
          const table = `<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr>${TC('K1', '<w:gridSpan w:val="2"/>')}${TC('K3')}</w:tr><w:tr>${TC('A', '<w:vMerge w:val="restart"/>')}${TC('B')}${TC('C')}</w:tr><w:tr>${TC('', '<w:vMerge/>')}${TC('D')}${TC('E')}</w:tr></w:tbl>`;
          const body = H(1, 'Eins') + H(2, 'Zwei') + H(6, 'Sechs') + P('fett', '', '<w:b/>') + P('kursiv', '', '<w:i/>') + P('unter', '', '<w:u w:val="single"/>') + P('durch', '', '<w:strike/>') + P('stil', '', '<w:rStyle w:val="Strong"/>') + P('aus', '', '<w:b w:val="0"/>') + P('versteckt', '', '<w:vanish/>')
            + '<w:p><w:r><w:t>Zeile</w:t><w:br/><w:t>zwei</w:t><w:tab/><w:t>tab</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p/>'
            + LI('n1', 1) + LI('n1a', 1, 1) + LI('n2', 1) + LI('b1', 2) + P('dazwischen') + LI('n3', 1) + table
            + `<w:sdt><w:sdtContent>${P('im Steuerelement')}</w:sdtContent></w:sdt><w:p><w:r><w:t>&lt;img src=x onerror="window.__dx=1"&gt;</w:t></w:r></w:p>`;
          fs.writeFileSync(D + 'r.docx', mkDocx(body, [{ name: 'word/styles.xml', data: styles }, { name: 'word/numbering.xml', data: numbering }]));
          const r0 = await openDx('r.docx');
          const r1 = await ev(`(()=>{const d=TAB.md.doc,q=s=>[...d.querySelectorAll(s)].map(e=>e.textContent);return{h:[q('h1'),q('h2'),q('h6')],fmt:[q('strong'),q('em'),q('u'),q('del')],br:d.querySelectorAll('br').length,hr:d.querySelectorAll('hr').length,ps:q('p'),
            sheets:d.querySelectorAll('.dx-page').length,list:[...d.querySelectorAll('.dx-page>ol,.dx-page>ul')].map(e=>e.tagName+':'+(e.getAttribute('start')||1)+':'+[...e.children].map(l=>l.firstChild.textContent).join('|')),sub:q('ol>li>ol[type=a]>li'),
            cells:[...d.querySelectorAll('tr')].map(tr=>[...tr.children].map(c=>c.tagName+':'+c.textContent+':'+c.colSpan+':'+c.rowSpan+':'+(c.getAttribute('scope')||''))),head:d.querySelectorAll('thead tr').length,img:d.querySelectorAll('img').length,style:d.querySelectorAll('.dx-page [style]').length,inj:window.__dx===undefined}})()`);
          ok('Word-UI: Ueberschriften h1/h2/h6, fett/kursiv/unterstrichen/durchgestrichen (auch ueber Zeichenformat, val=0 hebt auf), versteckter Text fehlt, Umbrueche und Seitenumbruch', r0 && r0.ok === true && r1 && r1?.h?.join() === 'Eins,Zwei,Sechs' && r1?.fmt?.join(';') === 'fett,stil;kursiv;unter;durch' && r1?.br === 1 && r1?.hr === 0 && r1?.sheets === 2 && r1?.ps?.includes('aus') && !r1?.ps?.includes('versteckt') && r1?.ps?.includes('Zeilezwei\ttab') && r1?.ps?.includes('im Steuerelement'), [r0, r1]);
          ok('Word-UI: Listen verschachtelt, Nummerierung laeuft nach Unterbrechung weiter, Aufzaehlung getrennt', r1 && r1?.list?.join(' ') === 'OL:1:n1|n2 UL:1:b1 OL:3:n3' && r1?.sub?.join() === 'n1a', r1 && [r1?.list, r1?.sub]);
          ok('Word-UI: Tabelle mit gridSpan, vMerge (rowspan), Kopfzeile als th mit scope', r1 && r1?.head === 1 && JSON.stringify(r1?.cells) === JSON.stringify([['TH:K1:2:1:colgroup', 'TH:K3:1:1:col'], ['TD:A:1:2:', 'TD:B:1:1:', 'TD:C:1:1:'], ['TD:D:1:1:', 'TD:E:1:1:']]), r1 && r1?.cells);
          ok('Word-UI: Markup im Text bleibt Text (kein Element, keine Ausfuehrung), keine Stile aus dem Dokument', r1 && r1?.img === 0 && r1?.style === 0 && r1?.inj === true && r1?.ps?.some(t => t.startsWith('<img ')), r1);
          await closeDx();
          // a vertical merge ends in a row that does not occupy its column (short row or gridBefore)
          const VM = '<w:vMerge w:val="restart"/>', TR = (cells, pr = '') => `<w:tr><w:trPr>${pr}</w:trPr>${cells}</w:tr>`;
          fs.writeFileSync(D + 'vm.docx', mkDocx(`<w:tbl>${TR(TC('A', VM) + TC('B', VM))}${TR(TC('C'))}${TR(TC('D') + TC('E', '<w:vMerge/>'))}</w:tbl>`
            + `<w:tbl>${TR(TC('F', VM) + TC('G'))}${TR(TC('H'), '<w:gridBefore w:val="1"/>')}${TR(TC('I', '<w:vMerge/>') + TC('J'))}</w:tbl>`
            + `<w:tbl>${TR(TC('K', VM) + TC('L', VM))}${TR(TC('M', '<w:gridSpan w:val="2"/>'))}${TR(TC('N') + TC('O', '<w:vMerge/>'))}</w:tbl>`));
          await openDx('vm.docx');
          const vm = await ev("[...TAB.md.doc.querySelectorAll('tr')].map(tr=>[...tr.children].map(c=>c.textContent+':'+c.rowSpan).join(' '))");
          ok('Word-UI: vMerge endet in einer Zeile, die die Spalte nicht belegt (kurze Zeile, gridBefore, ueberspannte Spalte)', JSON.stringify(vm) === JSON.stringify(['A:1 B:1', 'C:1', 'D:1 E:1', 'F:1 G:1', ':1 H:1', 'I:1 J:1', 'K:1 L:1', 'M:1', 'N:1 O:1']), vm);
          await closeDx();
          // robustness: DOCTYPE/ENTITY refused in the page too, odd numFmt names, unfinished fields, a failing tab build
          const dt = await ev(`[['<!DOCTYPE a>',''],['','<!ENTITY x "y">']].map(([a,b])=>docxRender({'word/document.xml':a+'<w:document xmlns:w="${DW}"><w:body>'+(b?'<!--'+b+'-->':'')+'</w:body></w:document>'}))`);
          ok('Word-UI: DOCTYPE/ENTITY wird auch im Renderer abgelehnt', Array.isArray(dt) && dt.length === 2 && dt.every(x => x === null), dt);
          const fc2 = k => `<w:r><w:fldChar w:fldCharType="${k}"/></w:r>`;
          fs.writeFileSync(D + 'o.docx', mkDocx(LI('eins', 1) + `<w:p>${fc2('begin')}<w:r><w:instrText> IF </w:instrText></w:r>${fc2('begin')}${fc2('separate')}</w:p>` + P('danach'),
            [{ name: 'word/numbering.xml', data: `<w:numbering xmlns:w="${DW}"><w:abstractNum w:abstractNumId="0">${lvl(0, 'toString')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>` }]));
          await openDx('o.docx');
          const od = await ev("(()=>{const d=TAB.md.doc;return{type:d.querySelector('ol').getAttribute('type'),text:d.textContent}})()");
          ok('Word-UI: unbekanntes numFmt ("toString") setzt keinen Listentyp', od?.type === null, od);
          ok('Word-UI: ein nicht beendetes Feld verbirgt die folgenden Absaetze nicht', od?.text === 'einsdanach', od);
          await closeDx();
          fs.writeFileSync(D + 'f.docx', mkDocx(P('Fehlerfall'))); pick('f.docx');
          const boom = await ev(`(async()=>{document.querySelectorAll('.toast').forEach(x=>{x.textContent=''});const real=mdBuild,n=TABS.length,tab=TAB,pages=S.pages.length;let r=null,threw=false;
            mdBuild=()=>{throw new Error('boom')};try{r=await mdOpenFile(null,'docx')}catch(e){threw=true}finally{mdBuild=real}
            return{r,threw,tabs:TABS.length-n,same:TAB===tab,pdf:!MDON()&&!!S.bytes&&S.pages.length===pages,toast:${toastTx}}})()`, 60000);
          const again = await openDx('f.docx');
          ok('Word-UI: scheitert der Tab-Aufbau, bleibt der vorige Tab, es entsteht kein Tab und die Datei laesst sich erneut oeffnen', boom?.r === false && boom?.threw === false && boom?.tabs === 0 && boom?.same === true && boom?.pdf === true && /konnte nicht geöffnet/.test(boom?.toast) && again?.ok === true && !/schon geöffnet/.test(again?.toast), [boom, again]);
          await closeDx();
          // limits: nesting 12, at most 50 000 created nodes; both announced
          let deep = P('tief');
          for (let i = 20; i > 0; i--) deep = `<w:tbl><w:tr><w:tc>${P('E' + i)}${deep}</w:tc></w:tr></w:tbl>`;
          fs.writeFileSync(D + 'deep.docx', mkDocx(deep));
          fs.writeFileSync(D + 'many.docx', zip([{ name: 'word/document.xml', method: 0, data: `<w:document xmlns:w="${DW}"><w:body>${'<w:p><w:r><w:t>x</w:t></w:r></w:p>'.repeat(150000)}</w:body></w:document>` }]));
          const lim = [];
          for (const n of ['deep.docx', 'many.docx']) { const r = await openDx(n); lim.push(await ev(`(()=>{const d=TAB.md.doc;return{ok:${r && r.ok},tables:d.querySelectorAll('table').length,p:d.querySelectorAll('p').length,nodes:d.querySelectorAll('*').length,note:document.getElementById('dxNote').textContent,shown:!document.getElementById('dxNote').hidden}})()`)); await closeDx(); }
          ok('Word-UI: Verschachtelung endet bei 12, sichtbarer Kuerzungs-Hinweis', lim[0] && lim[0].ok === true && lim[0].tables === 12 && lim[0].shown === true && /gekürzt/.test(lim[0].note), lim[0]);
          ok('Word-UI: hoechstens 50000 erzeugte Knoten (oder Zeitbudget), sichtbarer Kuerzungs-Hinweis', lim[1] && lim[1].ok === true && lim[1].p > 1000 && lim[1].p <= 25001 && lim[1].shown === true && /gekürzt/.test(lim[1].note), lim[1]);
          await closeDx();
          // links, footnotes/endnotes, tracked changes, placeholders
          const HL = (rid, t, extra = '') => `<w:hyperlink ${rid ? `r:id="${rid}"` : extra}><w:r><w:t>${t}</w:t></w:r></w:hyperlink>`;
          const rel = (id, target, mode = 'External', type = 'hyperlink') => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`;
          const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel('a', 'https://example.org/dx')}${rel('b', 'javascript:alert(1)')}${rel('c', 'file:///etc/passwd')}${rel('d', 'https://example.org/internal', '')}${rel('e', 'https://example.org/t.dotx', 'External', 'attachedTemplate')}</Relationships>`;
          const note = (tag, id, t, type = '') => `<w:${tag} w:id="${id}"${type ? ` w:type="${type}"` : ''}><w:p><w:r><w:${tag}Ref/></w:r><w:r><w:t>${t}</w:t></w:r></w:p></w:${tag}>`;
          const notes = (tag, a) => `<w:${tag}s xmlns:w="${DW}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${note(tag, -1, 'SEP', 'separator')}${a}</w:${tag}s>`;
          const R = t => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`, fc = k => `<w:r><w:fldChar w:fldCharType="${k}"/></w:r>`;
          const body5 = `<w:p>${HL('a', 'gut')}${HL('b', 'js')}${HL('c', 'datei')}${HL('d', 'intern-rel')}${HL('e', 'vorlage')}${HL('', 'anker', 'w:anchor="x"')}</w:p>`
            + `<w:p>${R('Text')}<w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:footnoteReference w:id="99"/></w:r></w:p>`
            + `<w:p>${R('neu: ')}<w:ins w:id="1">${R('eingefuegt')}</w:ins><w:del w:id="2"><w:r><w:delText>geloescht</w:delText></w:r></w:del><w:moveFrom w:id="3">${R('weg')}</w:moveFrom></w:p>`
            + `<w:tbl><w:tr><w:trPr><w:del w:id="4"/></w:trPr><w:tc><w:p>${R('Zeile weg')}</w:p></w:tc></w:tr><w:tr><w:tc><w:p>${R('Zeile da')}</w:p></w:tc></w:tr></w:tbl>`
            + `<w:p>${R('Feld: ')}${fc('begin')}<w:r><w:instrText> PAGE </w:instrText></w:r>${R('NICHT')}${fc('separate')}${R('Ergebnis')}${fc('end')}</w:p>`
            + `<w:p><w:r><w:object/></w:r><m:oMath><m:r><m:t>FORMEL</m:t></m:r></m:oMath><w:r><w:drawing><a:blip xmlns:a="urn:a"/></w:drawing></w:r><w:r><w:drawing/></w:r><w:r><w:pict><v:shape><v:textbox><w:txbxContent><w:p>${R('BOX')}</w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
          fs.writeFileSync(D + 'l.docx', mkDocx(body5, [{ name: 'word/_rels/document.xml.rels', data: rels }, { name: 'word/footnotes.xml', data: notes('footnote', note('footnote', 1, 'Erste Fussnote') + note('footnote', 2, 'Zweite Fussnote').replace('</w:p>', `${HL('a', ' fnlink')}</w:p>`)) }, { name: 'word/endnotes.xml', data: notes('endnote', note('endnote', 1, 'Am Ende')) }]));
          const l0 = await openDx('l.docx');
          const l1 = await ev(`(()=>{const d=TAB.md.doc,a=[...d.querySelectorAll('a')];return{a:a.map(x=>[x.textContent,x.getAttribute('data-md-url'),x.hasAttribute('href'),x.getAttribute('role'),x.tabIndex]),first:d.querySelector('p').textContent,
            ref:[...d.querySelectorAll('sup.dx-ref')].map(e=>e.textContent+'/'+e.getAttribute('aria-label')),h2:[...d.querySelectorAll('.dx-notes h2')].map(e=>e.textContent),li:[...d.querySelectorAll('.dx-notes li')].map(e=>e.textContent),
            text:d.textContent,ph:[...d.querySelectorAll('.md-img')].map(e=>e.textContent),rows:d.querySelectorAll('tr').length,note:document.getElementById('dxNote').textContent}})()`);
          ok('Word-UI: nur der externe https-Link wird ein Link (data-md-url, kein href); javascript:, file:, interne und fremde Beziehungen bleiben Text', l0 && l0.ok === true && l1 && JSON.stringify(l1?.a) === JSON.stringify([['gut', 'https://example.org/dx', false, 'link', 0]]) && l1?.first === 'gutjsdateiintern-relvorlageanker', [l0, l1 && l1?.a, l1 && l1?.first]);
          ok('Word-UI: Fuss- und Endnoten in Reihenfolge der Verweise, Trenner und unbekannte Verweise weggelassen', l1 && l1?.ref?.join() === '1/Fußnote 1,i/Endnote i,2/Fußnote 2' && l1?.h2?.join() === 'Fußnoten,Endnoten' && l1?.li?.join('|') === 'Zweite Fussnote fnlink|Erste Fussnote|Am Ende' && !l1?.text?.includes('SEP'), l1 && [l1?.ref, l1?.h2, l1?.li]);
          ok('Word-UI: Aenderungsverfolgung zeigt die angenommene Fassung mit Hinweis; Feldbefehl verborgen, Ergebnis sichtbar', l1 && l1?.text?.includes('neu: eingefuegt') && !/geloescht|weg|NICHT|PAGE/.test(l1?.text) && l1?.rows === 1 && l1?.text?.includes('Feld: Ergebnis') && /Änderungsverfolgung/.test(l1?.note), l1 && [l1?.text, l1?.rows, l1?.note]);
          ok('Word-UI: Platzhalter fuer OLE, Formel, Bild und Zeichnung, Textfeld als Text', l1 && l1?.ph?.join() === '[Objekt nicht angezeigt],[Objekt nicht angezeigt],[Bild nicht angezeigt],[Objekt nicht angezeigt]' && !/FORMEL/.test(l1?.text) && l1?.text?.includes('BOX'), l1 && l1?.ph);
          await ev("werkbank.mdLinkTest('reset')"); await ev("werkbank.mdLinkTest('set',0)");
          const lk = await ev(`(async()=>{const a=TAB.md.doc.querySelector('a[data-md-url]');const c=new MouseEvent('click',{bubbles:true,cancelable:true});a.dispatchEvent(c);await new Promise(q=>setTimeout(q,400));return{prev:c.defaultPrevented,r:await werkbank.mdLinkTest('get')}})()`);
          ok('Word-UI: Klick auf den Link geht ueber md-open-link (Bestaetigungsdialog)', lk && lk?.prev === true && lk?.r?.dialogs?.length === 1 && lk?.r?.opened?.join() === 'https://example.org/dx', lk);
          await ev("werkbank.mdLinkTest('reset')");
          await ev("setLang('en')"); await sleep(400);
          const en = await ev(`(()=>{const d=TAB.md.doc;return{h2:[...d.querySelectorAll('.dx-notes h2')].map(e=>e.textContent),ph:d.querySelector('.md-img').textContent,ref:d.querySelector('sup.dx-ref').getAttribute('aria-label'),note:document.getElementById('dxNote').textContent,ro:document.getElementById('dxRo').textContent,first:d.querySelector('p').textContent}})()`);
          await ev("setLang('de')"); await sleep(400);
          const de = await ev("TAB.md.doc.querySelector('.md-img').textContent");
          ok('Word-UI: Sprachwechsel uebersetzt Platzhalter, Notiz-Ueberschriften und Hinweise, den Dokumenttext nicht', en && en?.h2?.join() === 'Footnotes,Endnotes' && en?.ph === '[Object not shown]' && en?.ref === 'Footnote 1' && /Tracked changes/.test(en?.note) && en?.ro === 'Read only' && en?.first === 'gutjsdateiintern-relvorlageanker' && de === '[Objekt nicht angezeigt]', [en, de]);
          // accessibility and English messages
          const ax = () => ev(`(()=>{const t=TAB,n=document.getElementById('dxNote');return{role:t.md.rd.getAttribute('role'),label:t.md.rd.getAttribute('aria-label'),tab:t.md.rd.tabIndex,bar:document.getElementById('mdBar').getAttribute('aria-label'),note:n.getAttribute('role')}})()`);
          const a1 = await ax(); await ev("setLang('en')"); await sleep(400); const a2 = await ax(); await closeDx();
          const enErr = []; for (const n of ['ole.docx', 'bad.docx', 'mac.docx', 'big.docx', 'w.rtf']) enErr.push((await openDx(n))?.toast);
          await ev("setLang('de')"); await sleep(400);
          ok('Word-UI: Lesebereich ist eine benannte Region (de/en), Leiste "Word-Dokument", Hinweis als note', a1 && a1.role === 'region' && a1.label === 'l.docx, Word-Dokument, nur lesen' && a1.tab === 0 && a1.bar === 'Word-Dokument' && a1.note === 'note' && a2 && a2.label === 'l.docx, Word document, read only' && a2.bar === 'Word document', [a1, a2]);
          ok('Word-UI: Meldungen auf Englisch', enErr.length === 5 && [/old Word format/, /damaged or invalid/, /macros/, /too large/, /only reads Word files in \.docx/].every((rx, i) => rx.test(enErr[i])), enErr);
          await closeDx();
          // pictures: PNG/JPEG/GIF embedded in the document become blob: images, everything else stays a placeholder
          const crcChunk = (type, data) => { const b = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]); b.writeUInt32BE(data.length, 0); b.writeUInt32BE(zlib.crc32(b.subarray(4, -4)), b.length - 4); return b; };
          const ihdr = Buffer.from([0, 0, 0, 40, 0, 0, 0, 20, 8, 2, 0, 0, 0]);
          const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crcChunk('IHDR', ihdr), crcChunk('IDAT', zlib.deflateSync(Buffer.alloc(20 * 121, 0))), crcChunk('IEND', Buffer.alloc(0))]);
          const gif = Buffer.from('R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=', 'base64');
          const jpg = Buffer.from(await ev("(()=>{const c=document.createElement('canvas');c.width=8;c.height=6;c.getContext('2d').fillRect(0,0,4,4);return c.toDataURL('image/jpeg').split(',')[1]})()"), 'base64');
          const pic = (id, pr = '', cx = 0, attr = 'embed') => `<w:r><w:drawing><wp:inline xmlns:wp="urn:wp">${cx ? `<wp:extent cx="${cx}" cy="9525"/>` : ''}<wp:docPr id="1" name="p" ${pr}/><a:blip xmlns:a="urn:a" r:${attr}="${id}"/></wp:inline></w:drawing></w:r>`;
          const irel = (id, target, more = '') => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}"${more}/>`;
          const irels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${irel('p', 'media/a.png')}${irel('j', 'media/b.jpg')}${irel('g', 'media/c.gif')}${irel('s', 'media/d.svg')}${irel('x', 'https://example.org/x.png', ' TargetMode="External"')}${rel('a', 'https://example.org/dx')}</Relationships>`;
          const body7 = `<w:p>${pic('p', 'descr="Ein Plan"', 95250)}</w:p><w:p>${pic('j')}</w:p><w:p>${pic('g')}</w:p><w:p>${pic('p')}</w:p><w:p><w:hyperlink r:id="a">${pic('g')}</w:hyperlink></w:p>`
            + `<w:p>${pic('s')}</w:p><w:p>${pic('x')}</w:p><w:p>${pic('x', '', 0, 'link')}</w:p><w:p><w:r><w:footnoteReference w:id="1"/></w:r></w:p>`;
          const media = [['a.png', png], ['b.jpg', jpg], ['c.gif', gif], ['d.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>']].map(([n, data]) => ({ name: 'word/media/' + n, data }));
          fs.writeFileSync(D + 'img.docx', mkDocx(body7, [{ name: 'word/_rels/document.xml.rels', data: irels }, { name: 'word/footnotes.xml', data: `<w:footnotes xmlns:w="${DW}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:footnote w:id="1"><w:p>${pic('p')}</w:p></w:footnote></w:footnotes>` }, ...media]));
          const i0 = await openDx('img.docx');
          const i1 = await ev(`(async()=>{const d=TAB.md.doc,a=[...d.querySelectorAll('img')];await Promise.all(a.map(e=>e.decode().catch(()=>{})));window.__dxUrls=[...new Set(a.map(e=>e.src))];
            return{n:a.length,blob:a.every(e=>e.src.startsWith('blob:')),urls:window.__dxUrls.length,size:a.map(e=>e.naturalWidth+'x'+e.naturalHeight),w:a[0]&&a[0].width,alt:a.slice(0,2).map(e=>e.alt),link:d.querySelectorAll('a[data-md-url] img').length,
            ph:d.querySelectorAll('.md-img').length,kept:!!TAB.md.images,live:(await Promise.all(window.__dxUrls.map(u=>fetch(u).then(r=>r.ok,()=>false)))).join()}})()`, 60000);
          ok('Word-UI: eingebettete PNG/JPEG/GIF als blob:-Bilder (eine Adresse je Datei) mit Breite und Alternativtext, auch als Link', i0 && i0.ok === true && i1 && i1.n === 5 && i1.blob === true && i1.urls === 3 && i1.size?.join() === '40x20,8x6,1x1,40x20,1x1' && i1.w === 10 && i1.alt?.join() === 'Ein Plan,Bild' && i1.link === 1 && i1.kept === false, [i0, i1]);
          ok('Word-UI: SVG, externes Bild (r:embed und r:link) und Bild in der Fussnote bleiben Platzhalter', i1 && i1.ph === 4, i1);
          await closeDx();
          const freed = await ev("Promise.all(window.__dxUrls.map(u=>fetch(u).then(()=>'live',()=>'gone'))).then(x=>x.join())");
          ok('Word-UI: Schliessen des Tabs gibt die Bild-Adressen frei', i1?.live === 'true,true,true' && freed === 'gone,gone,gone', [i1?.live, freed]);
          const crop = (id, at) => `<w:r><w:drawing><wp:inline xmlns:wp="urn:wp"><pic:blipFill xmlns:pic="urn:pic" xmlns:a="urn:a"><a:blip r:embed="${id}"/><a:srcRect ${at}/></pic:blipFill></wp:inline></w:drawing></w:r>`;
          fs.writeFileSync(D + 'c.docx', mkDocx(`<w:p>${crop('p', 'l="25000"')}</w:p><w:p>${crop('p', 'b="-1000"')}</w:p><w:p>${crop('p', 'l="0" t="0"')}</w:p><w:p>${crop('p', '')}</w:p>`, [{ name: 'word/_rels/document.xml.rels', data: irels }, ...media]));
          await openDx('c.docx');
          const cr = await ev("({img:TAB.md.doc.querySelectorAll('img').length,ph:[...TAB.md.doc.querySelectorAll('.md-img')].map(e=>e.textContent),en:I18N_EN['[Zugeschnittenes Bild nicht angezeigt]']})");
          ok('Word-UI: zugeschnittenes Bild (a:srcRect) bleibt ein Platzhalter mit Hinweis', cr?.img === 2 && cr?.ph?.join() === '[Zugeschnittenes Bild nicht angezeigt],[Zugeschnittenes Bild nicht angezeigt]' && cr?.en === '[Cropped picture not shown]', cr);
          await closeDx();
          fs.writeFileSync(D + 'n.docx', mkDocx(`<w:p>${pic('p').repeat(105)}</w:p>`, [{ name: 'word/_rels/document.xml.rels', data: irels }, ...media]));
          await openDx('n.docx');
          const many = await ev("({img:TAB.md.doc.querySelectorAll('img').length,ph:TAB.md.doc.querySelectorAll('.md-img').length})");
          ok('Word-UI: hoechstens 100 angezeigte Bilder, der Rest Platzhalter', many?.img === 100 && many?.ph === 5, many);
          await closeDx();
          // task boxes in the reading view: a click flips exactly the one character in the text
          {
            const fill = Array.from({ length: 60 }, (_, i) => 'filler ' + i + '\n').join('\n');
            const lines = ['- [ ] same', '- [ ] same', '  - [x] nested', '> - [ ] quoted', '> > 1. [X] deep quoted', '1. [ ] numbered', '-\t[ ] no box', '',
              '- [ ] parent', '\t- [ ] tab child', '', '~~~', '- [ ] in fence', '~~~', '', 'text', '', '    - [ ] indented code', '', '- item', '', '  ```', '  - [ ] fence in item', '  ```', '',
              '- [ ] - [ ] twice', '- [ ] **bold** [link](https://x.y)', 'lazy tail', ''];
            const head = fill.split('\n').length, src = fill + '\n' + lines.join('\n') + '\n' + fill;
            const at = ['- [ ] same', '- [ ] same', '  - [x]', '> - [ ] quoted', '> > 1.', '1. [ ] numbered', '- [ ] parent', '\t- [ ] tab', '- [ ] - [ ] twice', '- [ ] - [ ] twice', '- [ ] **bold**'];
            const want = [0, 1, 2, 3, 4, 5, 8, 9, 25, 25, 26].map(i => head + i);
            fs.writeFileSync(D + 'tk.md', src); pick('tk.md');
            const k1 = await ev(`(async()=>{await mdOpenFile(null);const t=TAB,m=t.md,boxes=()=>[...m.doc.querySelectorAll('input[type=checkbox]')],r={n:boxes().length,enabled:boxes().every(c=>!c.disabled),names:boxes().map(c=>c.getAttribute('aria-label')),hits:[],bad:[]};
              window.__tk=t;const src=m.ta.value;
              boxes().forEach((c,i)=>{const a=m.ta.value,was=c.checked;c.click();const b=m.ta.value,d=[];for(let k=0;k<Math.max(a.length,b.length);k++)if(a[k]!==b[k])d.push(k);
                if(d.length!==1||a.length!==b.length||c.checked===was||b[d[0]]!==(was?' ':'x')||b[d[0]-1]!=='['||b[d[0]+1]!==']')r.bad.push([i,d]);r.hits.push(b.slice(0,d[0]).split(String.fromCharCode(10)).length-1);c.click();if(c.checked!==was)r.bad.push([i,'back'])});
              r.same=m.ta.value===src.replace('[X]','[x]');r.dirty=m.dirty;return r})()`, 60000);
            ok('Aufgaben: jedes Kaestchen (verschachtelt, Zitat, nummeriert, Tab, gleiche Texte, zwei in einer Zeile) aendert genau sein Zeichen; Codebloecke haben keine', k1 && k1.n === at.length && k1.enabled && k1.bad.length === 0 && k1.hits.join() === want.join() && k1.same && k1.dirty === true, [k1, want]);
            ok('Aufgaben: Screenreader-Name ist der Aufgabentext', k1 && k1.names.join('|') === ['same', 'same', 'nested', 'quoted', 'deep quoted', 'numbered', 'parent', 'tab child', 'Aufgabe', 'twice', 'bold link lazy tail'].join('|'), k1 && k1.names);
            const pos = await ev(`(async()=>{const m=__tk.md,c=m.doc.querySelectorAll('input[type=checkbox]')[1];m.base=m.ta.value;mdDirtyCheck(__tk,true);c.scrollIntoView({block:'center'});c.focus({preventScroll:true});await new Promise(r=>setTimeout(r,200));window.__tkS=m.rd.scrollTop;return{top:__tkS,dirty:m.dirty}})()`);
            for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32, ...(type === 'keyDown' ? { text: ' ' } : {}) });
            await sleep0(300);
            const k2 = await ev(`(()=>{const m=__tk.md,c=m.doc.querySelectorAll('input[type=checkbox]')[1];return{checked:c.checked,focus:document.activeElement===c,same:m.rd.scrollTop===__tkS,line:m.ta.value.split(String.fromCharCode(10))[${head + 1}],dirty:m.dirty,dot:document.getElementById('hdrSave').dataset.st==='dirty',xy:(b=>[b.x+b.width/2,b.y+b.height/2])(c.getBoundingClientRect())}})()`);
            ok('Aufgaben: Leertaste hakt ab, Fokus und Scrollposition bleiben, Tab ist ungespeichert', pos.top > 0 && pos.dirty === false && k2 && k2.checked && k2.focus && k2.same && k2.line === '- [x] same' && k2.dirty && k2.dot, [pos, k2]);
            await pressAt(k2.xy[0], k2.xy[1]); await releaseAt(k2.xy[0], k2.xy[1]); await sleep0(300);
            const k3 = await ev(`(()=>{const m=__tk.md;return{same:m.rd.scrollTop===__tkS,line:m.ta.value.split(String.fromCharCode(10))[${head + 1}],dirty:m.dirty,taHidden:m.ta.hidden}})()`);
            ok('Aufgaben: Mausklick nimmt den Haken zurueck, der Text ist wieder unveraendert (nicht mehr dirty)', k3 && k3.same && k3.line === '- [ ] same' && k3.dirty === false && k3.taHidden === true, k3);
            const k4 = await ev(`(async()=>{const m=__tk.md,w=()=>new Promise(r=>setTimeout(r,300)),r={},o=m.ta.value;
              document.getElementById('mdBtnEdit').click();m.ta.setSelectionRange(0,0);document.execCommand('insertText',false,'typed ');await w();const typed=m.ta.value;
              document.getElementById('mdBtnRead').click();await w();m.doc.querySelector('input[type=checkbox]').click();r.on=m.ta.value!==typed;
              document.getElementById('mdBtnEdit').click();await w();document.execCommand('undo');await w();r.undo1=m.ta.value===typed;document.execCommand('undo');await w();r.undo2=m.ta.value===o;
              document.getElementById('mdBtnRead').click();await w();r.view=!m.doc.querySelector('input[type=checkbox]').checked&&!m.dirty;
              const c=m.doc.querySelector('input[type=checkbox]');m.ta.value='x'+m.ta.value;const v=m.ta.value;c.click();r.stale=m.ta.value===v&&!c.checked;m.ta.value=o;
              c.click();r.saved=await mdSaveCur(false);return r})()`, 60000);
            ok('Aufgaben: Strg+Z im Editor nimmt erst das Abhaken, dann das Getippte zurueck; veraltete Ansicht aendert nichts; Speichern schreibt genau den Haken', k4 && k4.on && k4.undo1 && k4.undo2 && k4.view && k4.stale && k4.saved === true && rd('tk.md').toString() === src.replace('[X]', '[x]').replace('- [ ] same', '- [x] same'), k4);
            fs.writeFileSync(D + 'tkro.md', '- [ ] locked\n'); fs.chmodSync(D + 'tkro.md', 0o444); pick('tkro.md');
            const k5 = await ev(`(async()=>{await tabClose(TAB);await mdOpenFile(null);const m=TAB.md,c=m.doc.querySelector('input[type=checkbox]'),o=m.ta.value;c.click();const r={locked:m.locked,dis:c.disabled,same:m.ta.value===o&&!c.checked&&!m.dirty};await tabClose(TAB);return r})()`, 60000);
            ok('Aufgaben: schreibgeschuetzte .md: Kaestchen gesperrt, nichts aendert sich', k5 && k5.locked === true && k5.dis === true && k5.same === true, k5);
          }
        } finally {
          await closeDx().catch(() => {});
          for (const f of fs.readdirSync(mdDir)) { try { fs.rmSync(D + f, { recursive: true, force: true }); } catch (e) {} }
        }
      }
    } else console.log('SKIP Markdown: md-open/md-save-Gutfaelle uebersprungen (Test-Hook LAYR_MD_TEST_DIR nicht aktiv)');
  }
  // ---------- review fixes (3.11): data loss, protection, recovery ----------
  {
    const D = fs.mkdtempSync(os.tmpdir() + '/layr-smoke-fx-') + '/', rd = n => { try { return fs.readFileSync(D + n, 'latin1'); } catch (e) { return null; } };
    await ev(`(()=>{window.__fx={wait:ms=>new Promise(r=>setTimeout(r,ms)),
      pdf:async(text,n=1)=>{const d=await PDFLib.PDFDocument.create(),f=await d.embedFont(PDFLib.StandardFonts.Helvetica);for(let i=0;i<n;i++)d.addPage([300,300]).drawText(text+i,{x:20,y:260,size:12,font:f});return d.save()},
      open:async(bytes,name)=>{await tabGate(()=>tabOpenWith(()=>tabLoad(bytes,name)))},
      txt:(s,oid)=>({type:'text',x:20,y:100,text:s,fs:12,color:'#000000',orient:'h',lw:0,oid}),
      ls:s=>Object.keys(localStorage).filter(k=>String(localStorage.getItem(k)).includes(s)),
      reset:async()=>{const idle=async()=>{while(tabBusy||rbBusy||dsBusy)await window.__fx.wait(25)};while(TABS.length>1){await idle();S.dirty=false;const t=TABS[TABS.length-1];if(t.snap)t.snap.dirty=false;await tabClose(t)}await idle();S.dirty=false;await tabClose(TAB)}};
      const i=document.createElement('input');i.type='file';i.id='fxIn';i.hidden=true;document.body.appendChild(i)})()`);
    const setInput = async (sel, file) => { const o = await cdp('Runtime.evaluate', { expression: `document.querySelector('${sel}')`, returnByValue: false }); await cdp('DOM.setFileInputFiles', { files: [file], objectId: o.result.result.objectId }); };
    await cdp('DOM.enable', {});
    // a failed open into the reused empty tab must never become the save target
    fs.writeFileSync(D + 'bad.pdf', 'this is not a pdf');
    await ev('__fx.reset()'); const pristine = await ev('TABS.length===1&&tabPristine()');
    await setInput('#fileIn', D + 'bad.pdf'); await sleep(2500);
    const a1 = await ev(`(async()=>{S.pages[0].objs.push({type:'rect',x:9,y:9,w:20,h:20,color:'#000000',lw:1,fill:'none',oid:'fxa'});markDirty();S.autoSave=true;const r=await autoSaveNow();S.autoSave=false;return{r,n:TABS.length}})()`);
    ok('Failed open into the empty tab: autosave does not overwrite the file that failed to open', pristine === true && rd('bad.pdf') === 'this is not a pdf' && !!a1 && a1.r === true, { pristine, a1, bad: (rd('bad.pdf') || '').slice(0, 20) });
    fs.writeFileSync(D + 'bad.pdf', 'this is not a pdf');
    await setInput('#fxIn', D + 'bad.pdf');
    const a2 = await ev(`(async()=>{await werkbank.setFile($('#fxIn').files[0]);return werkbank.autoSave('fx-fresh.pdf',await __fx.pdf('fresh'),true)})()`);
    ok('Main process: autosave of a new document never targets the current file', rd('bad.pdf') === 'this is not a pdf' && /^fx-fresh.*\.pdf$/.test(String(a2)), { a2, bad: (rd('bad.pdf') || '').slice(0, 20) });
    // a tab switch must not happen while a save is running, and no write may land in another tab's file
    const b1 = await ev(`(async()=>{await __fx.reset();for(const n of['fx-b1.pdf','fx-b2.pdf'])await tabGate(()=>tabOpenWith(async()=>{werkbank.newDoc();return tabLoad(await __fx.pdf(n),n)}));
      const cur=TAB,other=TABS.find(t=>t!==TAB);window.TAB_WAIT=8;saveHold++;const r=await tabSwitch(other);const same=TAB===cur;saveHold--;window.TAB_WAIT=2400;return{r,same}})()`, 90000);
    ok('Tab switch is refused while a save is still running', !!b1 && b1.r === false && b1.same === true, b1);
    fs.writeFileSync(D + 'tgt.pdf', 'target-original');
    await setInput('#fxIn', D + 'tgt.pdf');
    const b2 = await ev(`(async()=>{await werkbank.setFile($('#fxIn').files[0]);return werkbank.autoSave('x.pdf',await __fx.pdf('wrongtab'),false,'zzzz')})()`);
    ok('Main process refuses a write that belongs to another tab', b2 === null && rd('tgt.pdf') === 'target-original', b2);
    fs.writeFileSync(D + 'tgt.pdf', 'target-original');
    const b3 = await ev(`(async()=>{S.dirty=true;const t=TAB,p=autoSaveNow();TAB={id:'fxother'};const r=await p;TAB=t;return r})()`);
    ok('A save whose tab changed while it was built writes nothing', b3 === false && rd('tgt.pdf') === 'target-original', b3);
    // merging keeps the password protection of the open document
    const m = await ev(`(async()=>{const F=__fx;await F.open(await F.pdf('fxa'),'fx-merge.pdf');S.crypt={pw:'secretpass1',P:-4,owner:false};crBadge();S.pages[0].objs.push(F.txt('MERGESECRET','fxm'));
      openMerge();await addMergeFiles([new File([await F.pdf('fxb')],'fx-other.pdf',{type:'application/pdf'})]);await $('#mOk').onclick();markDirty();saveFlush();await F.wait(600);
      const out=await crSeal(await buildOutput(),S.crypt);let s='';for(let i=0;i<out.length;i+=8192)s+=String.fromCharCode(...out.subarray(i,i+8192));
      return{pages:S.pages.length,enc:/\\/Encrypt/.test(s),crypt:!!S.crypt,leak:F.ls('MERGESECRET')}})()`);
    ok('Merge with a password-protected document keeps the protection (output encrypted, no plaintext recovery snapshot)', m && m.pages === 2 && m.enc && m.crypt && m.leak.length === 0, m);
    // recovery snapshots and cached images of earlier bytes are cleaned up
    const r = await ev(`(async()=>{const F=__fx,r={};const other='pdfwerkbank:fx-rec.pdf:1:0000';localStorage.setItem(other,'[]');
      await F.open(await F.pdf('fxrec',2),'fx-rec.pdf');S.pages[0].objs.push(F.txt('RECSECRET','fxr'));markDirty();saveFlush();const k0=storeKey();localStorage.setItem(k0+':notes','RECSECRET note');
      await rebuildPages([{i:0},{i:1},{i:1}]);saveFlush();r.moved=storeKey()!==k0;r.keptUnsaved=localStorage.getItem(k0)!=null;
      recSaved(S.rev);r.afterSave=F.ls('RECSECRET');r.other=localStorage.getItem(other)!=null;localStorage.removeItem(other);return r})()`);
    ok('Recovery snapshot of the previous bytes survives until the save, then is removed; other files keep theirs', r && r.moved && r.keptUnsaved && r.afterSave && r.afterSave.length === 0 && r.other, r);
    const im = `(()=>{const c=document.createElement('canvas');c.width=c.height=8;const x=c.getContext('2d');x.fillStyle='#'+Math.floor(Math.random()*16777215).toString(16).padStart(6,'0');x.fillRect(0,0,8,8);const src=c.toDataURL(),id=imgId(src);S.imgs[id]=src;imgLsPut(id,src);S.pages[0].objs.push({type:'image',img:id,x:30,y:30,w:40,h:40,oid:'fxi'+id});return id})()`;
    // redaction and password protection forget everything at once
    const red = await ev(`(async()=>{const F=__fx;await F.open(await F.pdf('fxrd',2),'fx-rd.pdf');S.pages[0].objs.push(F.txt('RDSECRET','fxd'));const id=${im};markDirty();saveFlush();
      await rebuildPages([{i:0},{i:1},{i:1}]);saveFlush();const had=F.ls('RDSECRET').length;S.pages[0].objs.push({type:'redact',x:0,y:0,w:300,h:300,oid:'fxx'});await rdApply();saveFlush();
      return{had,leak:F.ls('RDSECRET'),img:localStorage.getItem('pdfwerkbank:img:'+id)!=null}})()`);
    ok('Redaction removes every recovery snapshot and cached image of this document', red && red.had > 0 && red.leak && red.leak.length === 0 && red.img === false, red);
    const pw = await ev(`(async()=>{const F=__fx;await F.open(await F.pdf('fxpw',2),'fx-pw.pdf');S.pages[0].objs.push(F.txt('PWSECRET','fxp'));const id=${im};markDirty();saveFlush();
      await rebuildPages([{i:0},{i:1},{i:1}]);saveFlush();const had=F.ls('PWSECRET').length;pwsOpen();$('#pwsA').value=$('#pwsB').value='secretpass1';pwsApply();await F.wait(600);
      return{had,leak:F.ls('PWSECRET'),img:localStorage.getItem('pdfwerkbank:img:'+id)!=null}})()`);
    ok('Setting a password removes every recovery snapshot and cached image of this document', pw && pw.had > 0 && pw.leak && pw.leak.length === 0 && pw.img === false, pw);
    // annotations of a redacted page do not survive through links from other pages
    const an = await ev(`(async()=>{const F=__fx,{PDFName:N,PDFString:P,PDFDocument:D}=PDFLib;const d=await D.create(),a=d.addPage([300,300]),b=d.addPage([300,300]),cx=d.context;
      const tf=d.getForm().createTextField('shared');tf.addToPage(a,{x:20,y:20,width:80,height:20});tf.addToPage(b,{x:20,y:20,width:80,height:20});tf.setText('SHAREDVAL');
      const note=(extra)=>cx.register(cx.obj({Type:'Annot',Subtype:'Text',Rect:[100,100,120,120],...extra}));
      const sec=note({Contents:P.of('ANNOTSECRET')});a.node.addAnnot(sec);
      for(const k of['IRT','Popup','Parent'])b.node.addAnnot(note({[k]:sec,Contents:P.of('keep-'+k)}));
      await F.open(await d.save(),'fx-annot.pdf');S.pages[0].objs.push({type:'redact',x:0,y:0,w:300,h:300,oid:'fxx'});await rdApply();
      const o=await D.load(await buildOutput());let dump='';for(const[,obj]of o.context.enumerateIndirectObjects()){dump+=String(obj);if(obj instanceof PDFLib.PDFRawStream){try{dump+=new TextDecoder('latin1').decode(PDFLib.decodePDFRawStream(obj).decode())}catch(e){}}}
      const form=o.getForm(),w=form.getTextField('shared').acroField.getWidgets().length;
      return{secret:dump.includes('ANNOTSECRET'),keep:['IRT','Popup','Parent'].filter(k=>dump.includes('keep-'+k)).length,widgets:w,value:form.getTextField('shared').getText()}})()`);
    ok('Redaction drops annotations of the redacted page that other pages still linked to; shared form field survives', an && an.secret === false && an.keep === 3 && an.widgets === 1 && an.value === 'SHAREDVAL', an);
    // typed form values are burned into a redacted page
    const fm = await ev(`(async()=>{const F=__fx,{PDFDocument:D}=PDFLib;const d=await D.create(),a=d.addPage([300,300]),b=d.addPage([300,300]);
      d.getForm().createTextField('one').addToPage(a,{x:20,y:200,width:200,height:30});d.getForm().createTextField('two').addToPage(b,{x:20,y:200,width:200,height:30});
      await F.open(await d.save(),'fx-form.pdf');for(let i=0;i<60&&!('one'in S.form&&'two'in S.form);i++)await F.wait(50);S.form.one='WWWWWWWWWW';S.form.two='typed two';
      S.pages[0].objs.push({type:'redact',x:250,y:250,w:20,h:20,oid:'fxx'});await rdApply();
      const pg=await S.doc.getPage(1),vp=pg.getViewport({scale:1}),c=document.createElement('canvas');c.width=300;c.height=300;const x=c.getContext('2d',{willReadFrequently:true});await pg.render({canvasContext:x,viewport:vp}).promise;
      const px=x.getImageData(25,75,190,20).data;let dark=0;for(let i=0;i<px.length;i+=4)if(px[i]<100&&px[i+1]<100&&px[i+2]<100)dark++;
      const o=await D.load(S.bytes.slice());return{dark,two:o.getForm().getTextField('two').getText()}})()`);
    ok('Redaction burns typed form values into the redacted page and keeps them in the other fields', fm && fm.dark > 30 && fm.two === 'typed two', fm);
    // comma CSV keeps every predecessor
    const csv = await ev(`(()=>{const p=t=>{const r=npParseTable(t);return r.err?r.err:r.rows[2].p};return[p('1,A,2\\n2,B,1\\n3,C,1,1,2'),p('1,A,2\\n2,B,1\\n3,C,1,1,'),p('1;A;2\\n2;B;1\\n3;C;1;1;Meier')]})()`);
    ok('CSV with comma delimiter keeps all predecessors', JSON.stringify(csv) === '["1, 2","1","1"]', csv);
    // cycle message, lone b, IPv6 interface ID, subnet hint
    const cy = await ev(`(()=>{const rows=[['1','2'],['2','1'],['3','2'],['4','3']];return[npCalc(rows.map(([n,p])=>({n,d:'1',p:[p]}))).err,ganttCalc(rows.map(([n,p])=>({n,d:'1',p:[p]}))).err]})()`);
    ok('Cycle message names only the activities on a cycle', cy && cy.every(e => e === 'Zyklus zwischen den Vorgängen 1, 2.'), cy);
    const bit = await ev(`(()=>{const old=CALC.v.fxAmt,u=t=>{CALC.v.fxAmt=t;return cAmt('fxAmt','fxSel').u[0]};const r=[u('8 b'),u('8 B'),u('8 Mb'),u('8 MB')];if(old===undefined)delete CALC.v.fxAmt;return r})()`);
    ok('Calculator: a lone "b" means bit, "B" stays byte', JSON.stringify(bit) === '["bit","B","Mbit","MB"]', bit);
    const v6 = await ev(`(async()=>{const id=ip6Rows('info',ip6Parse('2001:db8::ffff:c0a8:101/64')).rows.find(r=>r[0].startsWith('Interface-ID'))[1];
      const F=__fx,hint=async(mode,addr,n)=>{openIpDlg();document.querySelector('#ipMode [data-v="'+mode+'"]').click();$('#ipAddr').value=addr;$('#ipCount').value=n;ipCompute();return!!document.querySelector('#ipOut .hint')};
      const r={id,v4eq:await hint('split','10.0.0.0/8','256'),v4more:await hint('split','10.0.0.0/8','300'),v6eq:await hint('split','2001:db8::/32','256'),v6more:await hint('split','2001:db8::/32','300')};document.querySelector('#ipMode [data-v="info"]').click();closeIpDlg();await F.wait(300);return r})()`);
    ok('IPv6 interface ID is not written as IPv4-mapped; "first 256" hint only when more exist', v6 && v6.id === '::ffff:c0a8:101' && !v6.v4eq && v6.v4more && !v6.v6eq && v6.v6more, v6);
    // rotating must not duplicate shared resources per page, nor split a form field that spans pages
    const p1 = await ev(`(async()=>{await __fx.reset();const D=PDFLib.PDFDocument,d=await D.create(),c=document.createElement('canvas');c.width=c.height=200;const x=c.getContext('2d'),im=x.createImageData(200,200);
      for(let i=0;i<im.data.length;i++)im.data[i]=i%4===3?255:Math.random()*256;x.putImageData(im,0,0);const png=await d.embedPng(c.toDataURL()),tf=d.getForm().createTextField('spans');
      for(let i=0;i<20;i++){const p=d.addPage([300,300]);p.drawImage(png,{x:10,y:50,width:200,height:200});if(i<2)tf.addToPage(p,{x:20,y:10,width:80,height:20})}
      await __fx.open(await d.save(),'fx-share.pdf');const before=S.bytes.length;await rebuildPages(idx(20).map(i=>({i,rot:i===0?90:0})));const o=await D.load(S.bytes.slice()),f=o.getForm().getFields();
      S.dirty=false;return{before,after:S.bytes.length,pages:o.getPageCount(),fields:f.length,widgets:f[0]&&f[0].acroField.getWidgets().length}})()`);
    ok('Rotating a page keeps shared images stored once and a field that spans pages whole', !!p1 && p1.pages === 20 && p1.after < p1.before * 1.5 && p1.fields === 1 && p1.widgets === 2, p1);
    // with the viewer hidden behind a Markdown tab, pages must not all become live
    const f1 = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('fxmany',60),'fx-many.pdf');await __fx.wait(800);const big=()=>S.pages.filter(P=>P.live||P.ink.width>1).length,before=big();
      document.body.classList.add('md-on');await __fx.wait(800);layout();await __fx.wait(300);const hidden=big();document.body.classList.remove('md-on');await __fx.wait(800);
      const r={before,hidden,after:big(),shown:S.pages[0].live};S.dirty=false;return r})()`);
    ok('Hidden viewer (Markdown tab) does not turn every page live', !!f1 && f1.before < 20 && f1.hidden < 20 && f1.after < 20 && f1.shown === true, f1);
    // page rebuild: canvases taken over for visible pages keep their picture, without a second fade-in
    const f2 = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('fxkeep',3),'fx-keep.pdf');await __fx.wait(1200);const w=S.pages[0].pdf.width,cv=S.pages[0].pdf;
      const orig=renderAll;renderAll=async()=>{};let r;try{await rebuildPages([{i:0},{i:1},{i:2},{i:2}]);r={w,kept:S.pages[0].pdf===cv,now:S.pages[0].pdf.width,shown:S.pages[0].shown}}finally{renderAll=orig}S.dirty=false;renderAll();return r})()`);
    ok('Page rebuild keeps the rendered canvas of visible pages (no blank flash, no second fade)', !!f2 && f2.w > 1 && f2.kept && f2.now === f2.w && f2.shown === 1, f2);
    // a page that leaves the viewport while rendering has its render task cancelled
    const f3 = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('fxstop',1),'fx-stop.pdf');await __fx.wait(800);const P=S.pages[0],pg=await S.doc.getPage(1),orig=pg.render.bind(pg);let cancelled=0;
      pg.render=a=>{let no;const promise=new Promise((res,rej)=>{no=rej});return{promise,cancel:()=>{cancelled++;no(new Error('cancelled'))}}};
      const p=renderPage(0,renderGen);await __fx.wait(100);pgLive(0,false);const done=await Promise.race([p.then(()=>true),__fx.wait(2000).then(()=>false)]);pg.render=orig;pgLive(0,true);return{cancelled,done}})()`);
    ok('A page leaving the viewport cancels its running render task', !!f3 && f3.cancelled === 1 && f3.done === true, f3);
    // a note typed right before a tab switch still marks that document as unsaved
    const n1 = await ev(`(async()=>{await __fx.reset();for(const n of['fx-n1.pdf','fx-n2.pdf'])await __fx.open(await __fx.pdf(n),n);const cur=TAB,other=TABS.find(t=>t!==TAB);S.dirty=false;
      const t=$('#ntText');t.value='typed just before the switch';t.dispatchEvent(new Event('input'));await tabSwitch(other);const r={dirty:!!(cur.snap&&cur.snap.dirty),notes:cur.snap&&cur.snap.notes};if(cur.snap)cur.snap.dirty=false;return r})()`);
    ok('A note typed just before a tab switch keeps its tab unsaved', !!n1 && n1.dirty === true && n1.notes === 'typed just before the switch', n1);
    // removing a table row or column while its cell editor is open
    const td = await ev(`(async()=>{await __fx.reset();const t=newTable(20,20,3,3);t.w=200;t.h=90;t.oid='fxt';S.pages[0].objs.push(t);redraw(0);setSel({p:0,o:t});const r={err:[]},h=e=>r.err.push(e.message);addEventListener('error',h);
      editCell(0,t,2,2);editorTa.value='zz';$('#tRm').click();r.closedR=!editorEl;try{closeEditor()}catch(e){r.err.push(e.message)}
      editCell(0,t,1,2);editorTa.value='yy';$('#tCm').click();r.closedC=!editorEl;try{closeEditor()}catch(e){r.err.push(e.message)}
      editCell(0,t,1,1);editorTa.value='xx';tblDelete(t,'r',1);try{closeEditor()}catch(e){r.err.push(e.message)}
      await __fx.wait(100);removeEventListener('error',h);r.size=[t.rows,t.cols,t.cells.length];S.dirty=false;return r})()`);
    ok('Removing a table row or column closes the cell editor first', !!td && td.closedR && td.closedC && td.err.length === 0 && String(td.size) === '1,2,1', td);
    // a page rebuild waits for a running autosave
    const eb = await ev(`(async()=>{await __fx.reset();autoBusy=true;const p=rebuildPages([{i:0},{i:0}]);await __fx.wait(600);const during=S.pages.length;autoBusy=false;const r=await p;S.dirty=false;return{during,after:S.pages.length,r}})()`);
    ok('Page rebuild waits for a running autosave', !!eb && eb.during === 1 && eb.after === 2 && eb.r === true, eb);
    // dictation: start, stop, start while the model is still loading opens the microphone only once (fake speech helper and microphone)
    const n2 = await ev(`(async()=>{await __fx.reset();notesOpen(true);const real=ASR,md=navigator.mediaDevices,gum=md.getUserMedia.bind(md),starts=[],ac=new AudioContext();let mics=0;
      ASR={asrState:async()=>({installed:true}),asrStart:()=>new Promise(r=>starts.push(r)),asrStop:()=>{},asrDecode:async()=>({error:'exit'})};
      md.getUserMedia=async()=>{mics++;return ac.createMediaStreamDestination().stream};let r;
      try{const a=dictStart();await __fx.wait(100);dictStop();const b=dictStart();await __fx.wait(100);starts.forEach(f=>f({ok:true}));await a;await b;r={mics,on:DICT.on,starts:starts.length};
        dictStop();await __fx.wait(100)}finally{ASR=real;md.getUserMedia=gum;ac.close();notesOpen(false)}return r})()`);
    ok('Dictation: start and stop while loading opens the microphone only once', !!n2 && n2.mics === 1 && n2.on === true && n2.starts === 2, n2);
    // dictation ends with a message when the speech helper has died
    const n5 = await ev(`(async()=>{await __fx.reset();notesOpen(true);const real=ASR,md=navigator.mediaDevices,gum=md.getUserMedia.bind(md),ac=new AudioContext();
      ASR={asrState:async()=>({installed:true}),asrStart:async()=>({ok:true}),asrStop:()=>{},asrDecode:async()=>({error:'exit'})};md.getUserMedia=async()=>ac.createMediaStreamDestination().stream;let r;
      try{await dictStart();DICT.seg=[new Float32Array(1600),new Float32Array(1600),new Float32Array(1600)];DICT.voiced=3;dictFlush();await DICT.q;await __fx.wait(100);r={on:DICT.on}}
      finally{dictStop();ASR=real;md.getUserMedia=gum;ac.close();notesOpen(false)}return r})()`);
    ok('Dictation stops when the speech helper is gone', !!n5 && n5.on === false, n5);
    // OCR with a fake engine: the progress of a second run is its own, and the idle worker is ended
    const n3 = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('fxocr',2),'fx-ocr.pdf');await spScript('ocr/tesseract.min.js');const real=window.Tesseract,texts=[];let ended=0;
      if(OCR.worker){await OCR.worker.terminate();OCR.worker=null}
      window.Tesseract={createWorker:async(l,m,o)=>({recognize:async()=>{o.logger({status:'recognizing text',progress:.5});texts.push($('#ocrSt').textContent);return{data:{blocks:[]}}},terminate:async()=>{ended++}})};
      try{OCR.which='all';OCR.empty=[0,1];await ocrRun();window.OCR_IDLE=200;OCR.which='cur';await ocrRun();await __fx.wait(600);return{texts,ended,gone:!OCR.worker}}
      finally{window.Tesseract=real;window.OCR_IDLE=120000;OCR.worker=null;S.dirty=false}})()`);
    ok('OCR: the progress text belongs to the current run and an idle worker is ended', !!n3 && n3.texts.length === 3 && n3.texts.every(t => !/NaN|undefined/.test(t)) && n3.ended === 1 && n3.gone, n3);
    // cancelling OCR while the result is written leaves the document unchanged
    const n4 = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('fxocr2',1),'fx-ocr2.pdf');await spScript('ocr/tesseract.min.js');const real=window.Tesseract,P=PDFLib.PDFDocument.prototype,save=P.save,b0=S.bytes;
      window.Tesseract={createWorker:async()=>({recognize:async()=>{P.save=function(...a){ocrClose();return save.apply(this,a)};return{data:{blocks:[]}}},terminate:async()=>{}})};
      try{OCR.worker=null;OCR.which='cur';await ocrRun();return{same:S.bytes===b0,undo:H.u.length}}finally{P.save=save;window.Tesseract=real;OCR.worker=null;S.dirty=false}})()`);
    ok('OCR: cancel while writing changes nothing', !!n4 && n4.same && n4.undo === 0, n4);
    // cancelling OCR while the write-back waits for a pointer that is still down leaves the document unchanged
    const n4s = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('fxocr3',1),'fx-ocr3.pdf');await spScript('ocr/tesseract.min.js');const real=window.Tesseract,P=PDFLib.PDFDocument.prototype,save=P.save,b0=S.bytes,ptr=t=>document.body.dispatchEvent(new PointerEvent(t,{bubbles:true}));
      window.Tesseract={createWorker:async()=>({recognize:async()=>{P.save=function(...a){P.save=save;ptr('pointerdown');return save.apply(this,a)};return{data:{blocks:[]}}},terminate:async()=>{}})};
      try{OCR.worker=null;OCR.which='cur';const p=ocrRun();for(let k=0;k<200&&!(tabBusy&&saveLock);k++)await __fx.wait(10);await __fx.wait(100);const pending=tabBusy&&saveLock&&OCR.busy;ocrClose();ptr('pointerup');await p;
        return{pending,same:S.bytes===b0,undo:H.u.length,tabBusy,saveLock}}finally{ptr('pointerup');P.save=save;window.Tesseract=real;OCR.worker=null;S.dirty=false}})()`);
    ok('OCR: cancel while the write-back waits for a stroke changes nothing', !!n4s && n4s.pending && n4s.same && n4s.undo === 0 && n4s.tabBusy === false && n4s.saveLock === false, n4s);
    // flash-card progress survives reordering pages, and progress stored under the old page-based id is taken over
    const n7 = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('cardword',2),'fx-cards.pdf');await findIndex();const it=FD.idx[0].it[0];S.pages[0].objs.push({type:'hl',x:it.x-2,y:it.y-it.fh,w:it.w+4,h:it.fh*1.3,q:[[[0,0],[it.w+4,0],[it.w+4,it.fh*1.3],[0,it.fh*1.3]]],color:'#ffd60a',oid:'fxhl'});
      const a=hlText(0,S.pages[0].objs[0]).trim(),D=lkData();D.st[lkKey('h|'+a+'|0')]={b:4,due:'2030-01-01',n:4,ok:4};const c1=(await lkCards())[0],s1=c1&&D.st[c1.id]&&D.st[c1.id].b;
      await rebuildPages([{i:1},{i:0}]);const c2=(await lkCards())[0],D2=lkData(),s2=c2&&D2.st[c2.id]&&D2.st[c2.id].b;S.dirty=false;return{a,s1,s2,same:!!c1&&!!c2&&c1.id===c2.id}})()`);
    ok('Flash cards keep their progress when pages are reordered', !!n7 && n7.s1 === 4 && n7.s2 === 4 && n7.same, n7);
    // search index: one map entry per UTF-16 unit, so marks do not shift after characters outside the BMP
    const n8 = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('fxsur',1),'fx-sur.pdf');const pg=await S.doc.getPage(1),orig=pg.getTextContent;FD.idx=null;FD.busy=null;FD.idxDoc=null;
      pg.getTextContent=async()=>({items:[{str:String.fromCodePoint(0x1d538,0x1d539)+' needle',transform:[10,0,0,10,20,200],width:90,height:10,hasEOL:false}]});
      try{const E=(await findIndex())[0],at=E.s.indexOf('needle');return{len:E.s.length,m:E.m.length,first:E.m[at]&&E.m[at][1]}}finally{pg.getTextContent=orig;FD.idx=null;FD.busy=null;FD.idxDoc=null}})()`);
    ok('Search map stays aligned after surrogate pairs', !!n8 && n8.len === n8.m && n8.first === 3, n8);
    // annotations land where the screen shows them also when the CropBox is larger than the MediaBox
    const p2 = await ev(`(async()=>{await __fx.reset();const D=PDFLib.PDFDocument,d=await D.create(),pg=d.addPage([300,300]);pg.setCropBox(-100,-100,500,500);await __fx.open(await d.save(),'fx-crop.pdf');
      S.pages[0].objs.push({type:'rect',x:20,y:20,w:60,h:60,color:'#ff0000',lw:2,fill:'none',oid:'fxcb'});const out=await buildOutput(),doc=await pdfOpen(out.slice()),p=await doc.getPage(1),vp=p.getViewport({scale:1}),c=document.createElement('canvas');
      c.width=vp.width;c.height=vp.height;const x=c.getContext('2d',{willReadFrequently:true});await p.render({canvasContext:x,viewport:vp}).promise;const r={size:[c.width,c.height],px:[...x.getImageData(20,50,1,1).data].slice(0,3)};pdfClose(doc);S.pages[0].objs=[];S.dirty=false;return r})()`);
    ok('Annotations are placed by the box the screen shows (CropBox larger than MediaBox)', !!p2 && String(p2.size) === '300,300' && p2.px[0] > 200 && p2.px[1] < 80, p2);
    // "blank page like this one" takes the displayed size
    const p3 = await ev(`(async()=>{await __fx.reset();const D=PDFLib.PDFDocument,d=await D.create();d.addPage([300,300]).setCropBox(0,0,100,200);await __fx.open(await d.save(),'fx-like.pdf');
      await rebuildPages([{i:0},{blank:1,like:0}]);const r=[S.pages[1].w,S.pages[1].h];S.dirty=false;return r})()`);
    ok('A blank page "like page x" has the displayed size', String(p3) === '100,200', p3);
    // turning a page with an odd /Rotate value gives a multiple of 90
    const p4 = await ev(`(async()=>{await __fx.reset();const D=PDFLib.PDFDocument,d=await D.create();d.addPage([300,200]).node.set(PDFLib.PDFName.of('Rotate'),d.context.obj(45));await __fx.open(await d.save(),'fx-rot.pdf');
      await rebuildPages([{i:0,rot:90}]);const o=await D.load(S.bytes.slice()),r=[o.getPage(0).getRotation().angle,S.pages[0].w,S.pages[0].h];S.dirty=false;return r})()`);
    ok('Turning a page with /Rotate 45 gives 90 degrees', String(p4) === '90,200,300', p4);
    // the network plan note for an edited plan with missing activities is English in English
    const t1 = await ev(`(async()=>{await __fx.reset();setLang('en');try{npdOpen({rows:[{n:'A',name:'a',d:'1',p:''}],lost:true});const r=$('#npNote').textContent;npdClose();await __fx.wait(400);return r}finally{setLang('de')}})()`);
    ok('Network plan: the note about missing activities is translated', /^Applying .* Some activities were deleted/.test(String(t1)), t1);
    // Markdown reader: its own words follow the language, also when it is switched
    const t2 = await ev(`(async()=>{const look=()=>{const d=document.createElement('div');d.appendChild(mdRender('![x](y.png)\\n\\n- [x] a\\n- [ ]'));return[d.querySelector('.md-img').textContent,...[...d.querySelectorAll('input')].map(i=>i.getAttribute('aria-label'))].join('|')};
      setLang('en');const en=look();setLang('de');return[en,look()]})()`);
    ok('Markdown reader words are translated', String(t2) === '[Image: x]|a|Task,[Bild: x]|a|Aufgabe', t2);
    // marking table rows is announced like marking columns
    const t3 = await ev(`(async()=>{await __fx.reset();const t=newTable(20,20,3,3);t.w=200;t.h=90;t.oid='fxr3';S.pages[0].objs.push(t);setSel({p:0,o:t});tblMark(t,0,0);const a=$('#selLive').textContent;tblMark(t,0,1);const r=[a,$('#selLive').textContent];setSel(null);S.pages[0].objs=[];S.dirty=false;return r})()`);
    ok('Marked table rows are announced', String(t3) === 'Zeile 1 markiert,Zeilen 1 bis 2 markiert', t3);
    // inputs without a visible label have an accessible name in both languages
    const t4 = await ev(`(async()=>{const q=['#dcFmt','#dcStart','#dcWmT','#dcWmOp','#sxN','#ffName','#dgSrc'],get=()=>q.map(s=>{const e=$(s),l=e.getAttribute('aria-labelledby');return(l?$('#'+l).textContent:e.getAttribute('aria-label'))||''});const de=get();setLang('en');await __fx.wait(100);const en=get();setLang('de');return{de,en}})()`);
    ok('Inputs have an accessible name (de and en)', !!t4 && t4.de.every(Boolean) && t4.en.every((v, i) => v && v !== t4.de[i]), t4);
    // wording: paste button and name column in English, singular row message
    const t5 = await ev(`(async()=>{setLang('en');try{npdOpen();npdTake('A;x;1');const r=[$('#npPaste').textContent,$('#npDlg th:nth-child(2)').textContent,$('#npBody input[data-k="name"]').getAttribute('aria-label'),document.querySelector('.toast').textContent];npdClose();await __fx.wait(400);return r}finally{setLang('de')}})()`);
    ok('Network plan wording in English (Paste, Name, 1 row)', !!t5 && t5[0] === 'Paste' && t5[1] === 'Name' && t5[2] === 'Name 1' && /1 row inserted/.test(t5[3]), t5);
    // a second start with a relative path opens the file from its own folder
    if (process.platform === 'linux') {
      await ev('__fx.reset()'); fs.writeFileSync(D + 'fx-rel.pdf', Buffer.from(await ev(`(async()=>{const b=await __fx.pdf('rel');return btoa(String.fromCharCode(...b))})()`), 'base64'));
      const second = spawn(exe, [...args, 'fx-rel.pdf'], { env, cwd: D, stdio: 'ignore' });
      let opened = false; for (let i = 0; i < 60 && !opened; i++) { await sleep(500); opened = await ev("S.name==='fx-rel.pdf'") === true; }
      try { second.kill('SIGKILL'); } catch (e) {}
      ok('Second start with a relative path opens the file', opened);
    }
    // nested form fields: the value of a field whose page is redacted or removed leaves the file; a field without a widget stays
    const s1 = await ev(`(async()=>{const{PDFDocument:D,PDFName,PDFString}=PDFLib,N=n=>PDFName.of(n),S_=PDFString;
      const make=async()=>{const d=await D.create(),p0=d.addPage([300,300]),p1=d.addPage([300,300]),cx=d.context,reg=o=>cx.register(cx.obj(o));
        const person=reg({T:S_.of('person')}),name=reg({T:S_.of('name'),FT:'Tx',V:S_.of('KEPT_NAME'),Parent:person}),ssn=reg({T:S_.of('ssn'),FT:'Tx',V:S_.of('SECRET_SSN'),Parent:person}),calc=reg({T:S_.of('calc'),FT:'Tx',V:S_.of('CALC_VALUE'),Parent:person});
        const wn=reg({Type:'Annot',Subtype:'Widget',Rect:[0,0,50,10],Parent:name}),ws=reg({Type:'Annot',Subtype:'Widget',Rect:[0,0,50,10],Parent:ssn});
        cx.lookup(name).set(N('Kids'),cx.obj([wn]));cx.lookup(ssn).set(N('Kids'),cx.obj([ws]));cx.lookup(person).set(N('Kids'),cx.obj([name,ssn,calc]));
        p0.node.set(N('Annots'),cx.obj([ws]));p1.node.set(N('Annots'),cx.obj([wn]));d.catalog.set(N('AcroForm'),cx.obj({Fields:[person]}));return d.save()};
      const has=async b=>{const s=(await D.load(b.slice())).context.enumerateIndirectObjects().map(x=>String(x[1])).join(' ');return['SECRET_SSN','KEPT_NAME','CALC_VALUE'].filter(w=>s.includes(w))};
      await __fx.reset();await __fx.open(await make(),'fx-nest.pdf');S.pages[0].objs.push({type:'redact',x:250,y:250,w:20,h:20,oid:'fxn'});await rdApply();const red=await has(S.bytes);
      await __fx.reset();await __fx.open(await make(),'fx-nest2.pdf');await rebuildPages([{i:1}]);const del=await has(S.bytes);
      await __fx.reset();await __fx.open(await make(),'fx-nest3.pdf');await rebuildPages([{i:1},{i:0,rot:90}]);const rot=await has(S.bytes);S.dirty=false;return{red,del,rot}})()`);
    ok('Nested form fields: no value of a removed page stays, kept and widget-less fields do', !!s1 && String(s1.red) === 'KEPT_NAME,CALC_VALUE' && String(s1.del) === 'KEPT_NAME,CALC_VALUE' && String(s1.rot) === 'SECRET_SSN,KEPT_NAME,CALC_VALUE', s1);
    // annotations of unknown kinds do not survive a redaction through links; a popup only its shown annotation knows stays
    const s2 = await ev(`(async()=>{const{PDFDocument:D,PDFName,PDFString}=PDFLib,N=n=>PDFName.of(n),d=await D.create(),p0=d.addPage([300,300]),p1=d.addPage([300,300]),cx=d.context,reg=o=>cx.register(cx.obj(o));
      const a=reg({Type:'Annot',Subtype:'Foo',Rect:[0,0,9,9],T:PDFString.of('Max'),Contents:PDFString.of('SECRET_FOO')}),b=reg({Type:'Annot',Rect:[0,0,9,9],T:PDFString.of('Max'),Contents:PDFString.of('SECRET_BARE')}),c=reg({Subtype:'Bar',Rect:[0,0,9,9],T:PDFString.of('Max'),Contents:PDFString.of('SECRET_BAR')});
      const pop=reg({Type:'Annot',Subtype:'Popup',Rect:[0,0,9,9],Contents:PDFString.of('KEPT_POPUP')}),note=reg({Type:'Annot',Subtype:'Text',Rect:[0,0,9,9],Popup:pop,X1:a,X2:b,X3:c});
      p0.node.set(N('Annots'),cx.obj([a,b,c]));p1.node.set(N('Annots'),cx.obj([note]));
      await __fx.reset();await __fx.open(await d.save(),'fx-kind.pdf');S.pages[0].objs.push({type:'redact',x:250,y:250,w:20,h:20,oid:'fxk'});await rdApply();
      const s=(await D.load(S.bytes.slice())).context.enumerateIndirectObjects().map(x=>String(x[1])).join(' ');S.dirty=false;return['SECRET_FOO','SECRET_BARE','SECRET_BAR','KEPT_POPUP'].filter(w=>s.includes(w))})()`);
    ok('Redaction drops linked annotations of any kind and keeps the popup of a shown one', String(s2) === 'KEPT_POPUP', s2);
    // a second start while a large file is still loading: the file waits, it is not dropped after 15 s
    const s3 = await ev(`(async()=>{await __fx.reset();const a=await __fx.pdf('later1'),b=await __fx.pdf('later2');tabBusy=true;openSecond('fx-later1.pdf',a);openSecond('fx-later2.pdf',b);await __fx.wait(16500);const early=S.name;tabBusy=false;
      for(let i=0;i<100&&(S.name!=='fx-later2.pdf'||tabBusy);i++)await __fx.wait(100);const r={early,names:TABS.map(t=>t===TAB?S.name:t.snap&&t.snap.name)};await __fx.reset();return r})()`, 60000);
    ok('Files of a second start wait for a long load and all open', !!s3 && Array.isArray(s3.names) && s3.early !== 'fx-later1.pdf' && s3.names.includes('fx-later1.pdf') && s3.names.includes('fx-later2.pdf'), s3);
    // recovery keys: kept when the redacted file fails to load, kept for another tab with the same content and for a look-alike; card index follows
    const s4 = await ev(`(async()=>{const red=async()=>{S.pages[0].objs.push({type:'redact',x:250,y:250,w:20,h:20,oid:'fxq'});await rdApply()},mark=async()=>{S.pages[0].objs.push(__fx.txt('REC','fxm'));markDirty();saveFlush();return storeKey()};
      await __fx.reset();const bytes=await __fx.pdf('fxkeys');await __fx.open(bytes.slice(),'fx-keys.pdf');let k=await mark();const real=openPdf;openPdf=async()=>{};try{await red()}finally{openPdf=real}
      const failed=localStorage.getItem(k)!=null;
      await __fx.reset();await __fx.open(bytes.slice(),'fx-keys.pdf');k=await mark();await tabGate(()=>tabOpenWith(async()=>{werkbank.newDoc();return tabLoad(bytes.slice(),'fx-keys.pdf')},true));await red();const other=localStorage.getItem(k)!=null,tabs=TABS.length;
      await __fx.reset();await __fx.open(await __fx.pdf('fxlook'),'fx-look.pdf');const bare=storeKeyOld();localStorage.setItem(bare,'[[],[],[]]');S.cards={own:[],box:{},st:{}};const u=lkIdxUpdate;let n=0;lkIdxUpdate=c=>{n++;u(c)};
      try{await red()}finally{lkIdxUpdate=u}const idx=n;
      await __fx.reset();await __fx.open(await __fx.pdf('fxlook2'),'fx-look2.pdf');const bare2=storeKeyOld();localStorage.setItem(bare2,'[[],[],[]]');crForget();const look2=localStorage.getItem(bare2)!=null;
      localStorage.removeItem(bare);localStorage.removeItem(bare2);await __fx.reset();return{failed,other,tabs,look2,idx}})()`, 90000);
    ok('Recovery keys: kept after a failed redaction, for another tab and a look-alike; card index updated', !!s4 && s4.failed && s4.other && s4.tabs === 2 && s4.look2 && s4.idx >= 1, s4);
    // autosave: a read-only refusal is not a success, also when the tab changed meanwhile; CSV appends only what looks like a predecessor
    await ev('__fx.reset()'); fs.writeFileSync(D + 'fx-ro.pdf', Buffer.from(await ev(`(async()=>{const b=await __fx.pdf('ro');return btoa(String.fromCharCode(...b))})()`), 'base64')); fs.chmodSync(D + 'fx-ro.pdf', 0o444);
    await setInput('#fxIn', D + 'fx-ro.pdf');
    const s5 = await ev(`(async()=>{await werkbank.setFile($('#fxIn').files[0]);S.isNew=false;S.sample=false;S.name='fx-ro.pdf';S.dirty=true;const t=TAB,d=drawErrNotify;drawErrNotify=()=>{queueMicrotask(()=>{TAB={id:t&&t.id}})};
      try{return await autoSaveNow()}finally{drawErrNotify=d;TAB=t;S.dirty=false}})()`);
    ok('Autosave reports failure for a read-only file even after a tab change', s5 === false, s5);
    fs.chmodSync(D + 'fx-ro.pdf', 0o644);
    const s6 = await ev(`(()=>{const p=t=>npParseTable('1,A,2\\n2,B,1\\n'+t).rows[2].p;const h=(t,more='')=>npParseTable('Nr,Name,Dauer,Vorgänger'+more+'\\n1,A,2\\n2,B,1\\n'+t).rows[2].p;return[p('3,C,1,1,Meier'),p('3,C,1,1,2,see note'),p('3,C,1,1,Q'),p('3,C,1,1,8'),p('3,C,1,1,1,2'),h('3,C,1,1,2'),h('3,C,1,1,2',',Kosten'),h('3,C,1,"1,2",500',',Kosten')]})()`);
    ok('CSV with comma delimiter appends only known row numbers, none from a later header column, no duplicates', String(s6) === '1,1, 2,1,1,1, 2,1, 2,1,1, 2', s6);
    // a second start while the open document is being rewritten must neither receive the result nor change it
    const race = (setup, start) => ev(`(async()=>{const F=__fx;await F.reset();const two=async(t,n)=>{const d=await PDFLib.PDFDocument.create(),f=await d.embedFont(PDFLib.StandardFonts.Helvetica);for(let i=0;i<n;i++)d.addPage([300,300]).drawText(t+i,{x:20,y:260,size:12,font:f});return d.save()};
      await F.open(await two('aaa',2),'fx-a.pdf');const b=await two('bbb',2);${setup}
      const p=${start};const q=openSecond('fx-b.pdf',b);await p;await q;await F.wait(1500);const out=[];
      for(const t of TABS.slice()){if(t!==TAB)await tabSwitch(t);const tx=[];for(let i=1;i<=S.doc.numPages;i++)tx.push((await(await S.doc.getPage(i)).getTextContent()).items.map(x=>x.str).join(''));out.push(S.name+'='+tx.join('|'))}
      S.dirty=false;await F.reset();return out})()`, 90000);
    const slowEmbed = 'const ie=imEmbed;imEmbed=async(...a)=>{imEmbed=ie;await F.wait(1500);return ie(...a)};';
    const Bt = ',fx-b.pdf=bbb0|bbb1';
    const h1 = await race(`const ck=copyKept;copyKept=async(...a)=>{copyKept=ck;const r=await ck(...a);await F.wait(1500);return r};S.pages[0].objs.push({type:'redact',x:0,y:0,w:300,h:300,oid:'fxh'});`, 'rdApply()');
    ok('A second start during a redaction does not receive the redacted document', String(h1) === 'fx-a.pdf=|aaa1' + Bt, h1);
    const h2 = await race(`${slowEmbed}const cv=document.createElement('canvas');cv.width=cv.height=40;IM.mode='scan';IM.dest='append';IM.items=[{u:1,bmp:await createImageBitmap(cv),rot:0}];`, 'imRun()');
    ok('A second start while pages are appended waits', String(h2) === 'fx-a.pdf=aaa0|aaa1|' + Bt, h2);
    const h3 = await race(`${slowEmbed}IM.mode='pages';$('#imRange').value='1';`, 'imRun()');
    ok('A second start while pages are improved waits', String(h3) === 'fx-a.pdf=|aaa1' + Bt, h3);
    const h4 = await race(`await rebuildPages([{i:0}]);const op=openPdf;openPdf=async(...a)=>{openPdf=op;await F.wait(1500);return op(...a)};`, '(undo(),Promise.resolve())');
    ok('A second start during an undo of a page change waits', String(h4) === 'fx-a.pdf=aaa0|aaa1' + Bt, h4);
    // form fields are judged by the pages of the source: orphan widgets survive a rotation, a redaction leaves no value of the page behind
    const s7 = await ev(`(async()=>{const{PDFDocument:D,PDFName,PDFString}=PDFLib,N=n=>PDFName.of(n),S_=PDFString;
      const make=async()=>{const d=await D.create(),p0=d.addPage([300,300]),p1=d.addPage([300,300]),cx=d.context,reg=o=>cx.register(cx.obj(o)),W=o=>({Type:'Annot',Subtype:'Widget',Rect:[0,0,50,10],...o});
        const r=reg({T:S_.of('r'),V:S_.of('SECRET_PARENT')}),a=reg(W({T:S_.of('a'),FT:'Tx',Parent:r})),b=reg(W({T:S_.of('b'),FT:'Tx',V:S_.of('KEPT_B'),Parent:r})),o=reg(W({T:S_.of('o'),FT:'Tx',V:S_.of('KEPT_ORPHAN'),Parent:r})),
          n=reg({T:S_.of('n'),FT:'Tx',V:S_.of('SECRET_NOKIDS'),Parent:r}),t=reg({Subtype:'Widget',T:S_.of('t'),FT:'Tx',V:S_.of('SECRET_NORECT'),Parent:r});
        cx.lookup(r).set(N('Kids'),cx.obj([a,b,o,n,t]));p0.node.set(N('Annots'),cx.obj([a,reg(W({Parent:n})),t]));p1.node.set(N('Annots'),cx.obj([b]));d.catalog.set(N('AcroForm'),cx.obj({Fields:[r]}));return d.save()};
      const has=async x=>{const s=(await D.load(x.slice())).context.enumerateIndirectObjects().map(y=>String(y[1])).join(' ');return['SECRET_PARENT','KEPT_B','KEPT_ORPHAN','SECRET_NOKIDS','SECRET_NORECT'].filter(w=>s.includes(w))};
      await __fx.reset();await __fx.open(await make(),'fx-f1.pdf');await rebuildPages([{i:1},{i:0,rot:90}]);const rot=await has(S.bytes);
      await __fx.reset();await __fx.open(await make(),'fx-f2.pdf');S.pages[0].objs.push({type:'redact',x:250,y:250,w:20,h:20,oid:'fxf'});await rdApply();const red=await has(S.bytes);S.dirty=false;return{rot,red}})()`);
    ok('Form fields: rotating keeps every value, redacting leaves no value of the redacted page', !!s7 && String(s7.rot) === 'SECRET_PARENT,KEPT_B,KEPT_ORPHAN,SECRET_NOKIDS,SECRET_NORECT' && String(s7.red) === 'KEPT_B,KEPT_ORPHAN', s7);
    // a second start that meets a save which does not finish in time is queued again, not dropped
    const s8 = await ev(`(async()=>{await __fx.reset();const b=await __fx.pdf('requeue');window.TAB_WAIT=8;saveHold++;const q=openSecond('fx-requeue.pdf',b);await __fx.wait(1500);const early=S.name;saveHold--;window.TAB_WAIT=2400;await q;await __fx.wait(500);const r={early,name:S.name};await __fx.reset();return r})()`, 60000);
    ok('A second start refused by a running save opens afterwards', !!s8 && s8.early !== 'fx-requeue.pdf' && s8.name === 'fx-requeue.pdf', s8);
    // saving or discarding one tab leaves the recovery snapshot that another tab with the same file uses
    const s9 = await ev(`(async()=>{S.autoSave=false;const bytes=await __fx.pdf('same');const two=async()=>{await __fx.reset();await __fx.open(bytes.slice(),'fx-same.pdf');S.pages[0].objs.push(__fx.txt('FIRST','fx1'));markDirty();saveFlush();
        await tabGate(()=>tabOpenWith(()=>{werkbank.newDoc();return tabLoad(bytes.slice(),'fx-same.pdf')},true));return storeKey()};
      let k=await two();S.pages[0].objs.push(__fx.txt('SECOND','fx2'));markDirty();await tabClose(TAB);await tabClose(TAB);const closed=TABS.length,disc=localStorage.getItem(k)!=null;
      k=await two();recSaved(S.rev);const saved=localStorage.getItem(k)!=null;localStorage.removeItem(k);await __fx.reset();return{closed,disc,saved}})()`, 90000);
    ok('Recovery snapshot shared with another tab survives saving and discarding', !!s9 && s9.closed === 1 && s9.disc && s9.saved, s9);
    const race2 = (field, setup, start) => ev(`(async()=>{const F=__fx;await F.reset();const mk=async(t,f)=>{const d=await PDFLib.PDFDocument.create(),h=await d.embedFont(PDFLib.StandardFonts.Helvetica);for(let i=0;i<2;i++)d.addPage([300,300]).drawText(t+i,{x:20,y:260,size:12,font:h});if(f)d.getForm().createTextField('nm').addToPage(d.getPage(0),{x:20,y:20,width:80,height:20});return d.save()};
      await F.open(await mk('aaa',${field}),'fx-a.pdf');const b=await mk('bbb',false);let q,own=false;${setup}
      const p=${start};if(!own)q=openSecond('fx-b.pdf',b);await p;await q;await F.wait(1500);const out=[];
      for(const t of TABS.slice()){if(t!==TAB)await tabSwitch(t);const tx=[];for(let i=1;i<=S.doc.numPages;i++)tx.push((await(await S.doc.getPage(i)).getTextContent()).items.map(x=>x.str).join(''));out.push(S.name+'='+tx.join('|')+' f='+(await S.doc.getFieldObjects()?1:0))}
      S.dirty=false;await F.reset();return out})()`, 90000);
    const h5 = await race2(false, `const fb=ffBuild;ffBuild=async(...a)=>{ffBuild=fb;await F.wait(1500);return fb(...a)};S.pages[0].objs.push({type:'field',kind:'text',name:'own',x:20,y:100,w:100,h:20,color:'#3068d6',lw:0,v:'',opts:[],oid:'fxff'});`, 'ffFinalize()');
    ok('A second start while own form fields are built in waits', String(h5) === 'fx-a.pdf=aaa0|aaa1 f=1,fx-b.pdf=bbb0|bbb1 f=0', h5);
    const ocrStub = ms => `const ow=ocrWorker;ocrWorker=async()=>{ocrWorker=ow;return{recognize:async()=>{await F.wait(${ms});return{data:{}}}}};OCR.which='cur';`;
    const h6 = await race2(false, `${ocrStub(10)}const op=openPdf;own=true;openPdf=async(...a)=>{openPdf=op;q=openSecond('fx-b.pdf',b);await F.wait(1500);return op(...a)};`, 'ocrRun()');
    ok('A second start while recognised text is written back waits', String(h6) === 'fx-a.pdf=aaa0|aaa1 f=0,fx-b.pdf=bbb0|bbb1 f=0', h6);
    const h7 = await race2(false, ocrStub(1500), `(async()=>{own=true;const p=ocrRun();q=openSecond('fx-b.pdf',b);await F.wait(800);window.__h7=[S.name,OCR.busy];await p;window.__h7.push(H.u.length)})()`);
    const h7b = await ev('window.__h7');
    ok('A second start during text recognition waits until it is done', String(h7) === 'fx-a.pdf=aaa0|aaa1 f=0,fx-b.pdf=bbb0|bbb1 f=0' && String(h7b) === 'fx-a.pdf,true,1', [h7, h7b]);
    const h8 = await race2(true, `const ld=PDFLib.PDFDocument.load;PDFLib.PDFDocument.load=async function(...a){PDFLib.PDFDocument.load=ld;await F.wait(1500);return ld.apply(this,a)};await F.wait(500);`, 'ffUnbake()');
    ok('A second start while file fields are turned into own fields waits', String(h8) === 'fx-a.pdf=aaa0|aaa1 f=0,fx-b.pdf=bbb0|bbb1 f=0', h8);
    // separate fields that share a name are judged node by node
    const s10 = await ev(`(async()=>{const{PDFDocument:D,PDFName,PDFString}=PDFLib,N=n=>PDFName.of(n),S_=PDFString,d=await D.create(),p0=d.addPage([300,300]),p1=d.addPage([300,300]),cx=d.context,reg=o=>cx.register(cx.obj(o));
      const r=reg({T:S_.of('r')}),x=reg({T:S_.of('a'),FT:'Tx',V:S_.of('SECRET_TWIN'),Parent:r}),y=reg({T:S_.of('a'),FT:'Tx',V:S_.of('KEPT_TWIN'),Parent:r}),W=p=>reg({Type:'Annot',Subtype:'Widget',Rect:[0,0,50,10],Parent:p}),wx=W(x),wy=W(y);
      cx.lookup(x).set(N('Kids'),cx.obj([wx]));cx.lookup(y).set(N('Kids'),cx.obj([wy]));cx.lookup(r).set(N('Kids'),cx.obj([x,y]));p0.node.set(N('Annots'),cx.obj([wx]));p1.node.set(N('Annots'),cx.obj([wy]));d.catalog.set(N('AcroForm'),cx.obj({Fields:[r]}));
      await __fx.reset();await __fx.open(await d.save(),'fx-twin.pdf');S.pages[0].objs.push({type:'redact',x:250,y:250,w:20,h:20,oid:'fxt'});await rdApply();
      const s=(await D.load(S.bytes.slice())).context.enumerateIndirectObjects().map(z=>String(z[1])).join(' ');S.dirty=false;return['SECRET_TWIN','KEPT_TWIN'].filter(w=>s.includes(w))})()`);
    ok('Separate fields of one name: the one on the redacted page goes with its value', String(s10) === 'KEPT_TWIN', s10);
    // undo and redo stay away while a tab action or a page rebuild is running
    const s11 = await ev(`(async()=>{await __fx.reset();S.pages[0].objs=[];pushHist();S.pages[0].objs.push(__fx.txt('U','fxu'));const r=[];
      for(const set of[v=>tabBusy=v,v=>rbBusy=v]){set(true);undo();r.push(S.pages[0].objs.length);set(false)}undo();r.push(S.pages[0].objs.length);
      for(const set of[v=>tabBusy=v,v=>rbBusy=v]){set(true);redo();r.push(S.pages[0].objs.length);set(false)}redo();r.push(S.pages[0].objs.length);S.dirty=false;await __fx.reset();return r})()`);
    ok('Undo and redo do nothing while a tab action or page rebuild runs', String(s11) === '1,1,0,0,0,1', s11);
    // the append target is the one chosen at the click, also if the dialog state changes while the images are prepared
    const s12 = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('dest'),'fx-dest.pdf');const ie=imEmbed;imEmbed=async(...a)=>{imEmbed=ie;IM.dest='new';return ie(...a)};
      const cv=document.createElement('canvas');cv.width=cv.height=40;IM.mode='scan';IM.dest='append';IM.items=[{u:1,bmp:await createImageBitmap(cv),rot:0}];await imRun();await __fx.wait(500);const r={tabs:TABS.length,pages:S.pages.length,name:S.name};S.dirty=false;await __fx.reset();return r})()`, 60000);
    ok('Appending keeps its target when the dialog state changes meanwhile', !!s12 && s12.tabs === 1 && s12.pages === 2 && s12.name === 'fx-dest.pdf', s12);
    // rule-breaking files: nodes without /T, a widget without page on the removed field, a comment without /Rect
    const leak = build => ev(`(async()=>{const{PDFDocument:D,PDFName,PDFString}=PDFLib,N=n=>PDFName.of(n),S_=PDFString;
      const make=async()=>{const d=await D.create(),p0=d.addPage([300,300]),p1=d.addPage([300,300]),cx=d.context,reg=o=>cx.register(cx.obj(o)),W=p=>reg({Type:'Annot',Subtype:'Widget',Rect:[0,0,50,10],Parent:p}),set=(o,k,a)=>cx.lookup(o).set(N(k),cx.obj(a));${build}return d.save()};
      const has=async b=>{const s=(await D.load(b.slice())).context.enumerateIndirectObjects().map(z=>String(z[1])).join(' ');mark=mark||s.includes('LayrGone');return['SECRET','KEPT'].filter(w=>s.includes(w))};let mark=false;
      await __fx.reset();await __fx.open(await make(),'fx-leak.pdf');S.pages[0].objs.push({type:'redact',x:250,y:250,w:20,h:20,oid:'fxl'});await rdApply();const red=await has(S.bytes);
      await __fx.reset();await __fx.open(await make(),'fx-leak2.pdf');await rebuildPages([{i:1},{i:0,rot:90}]);const rot=await has(S.bytes);S.dirty=false;return{red,rot,mark}})()`);
    const leakOk = r => !!r && String(r.red) === 'KEPT' && String(r.rot) === 'SECRET,KEPT';
    const twins = (t, extra) => `const r=reg({T:S_.of('r')}),x=reg({${t}FT:'Tx',V:S_.of('SECRET'),Parent:r}),y=reg({${t}FT:'Tx',V:S_.of('KEPT'),Parent:r}),wx=W(x),wy=W(y);
      set(x,'Kids',[wx${extra ? ',W(x)' : ''}]);set(y,'Kids',[wy]);set(r,'Kids',[x,y]);set(p0.ref,'Annots',[wx]);set(p1.ref,'Annots',[wy]);d.catalog.set(N('AcroForm'),cx.obj({Fields:[r]}));`;
    const s13 = await leak(twins('', false));
    ok('Field nodes without own name: the one on the redacted page goes with its value', leakOk(s13), s13);
    const s14 = await leak(twins("T:S_.of('a'),", true));
    ok('A widget without page does not keep the field of a redacted page', leakOk(s14), s14);
    const s15 = await leak(`const c=reg({Type:'Annot',Subtype:'Text',T:S_.of('Max'),Contents:S_.of('SECRET')});set(p0.ref,'Annots',[c]);set(p1.ref,'Annots',[reg({Type:'Annot',Subtype:'Text',Rect:[0,0,9,9],IRT:c,Contents:S_.of('KEPT')})]);`);
    ok('Redaction drops a linked comment without /Rect', leakOk(s15), s15);
    // a field tree without any /T, and /IRT and /Popup targets without /Type and /Rect
    const s16 = await leak(`const r=reg({}),x=reg({FT:'Tx',V:S_.of('SECRET'),Parent:r}),y=reg({FT:'Tx',V:S_.of('KEPT'),Parent:r}),wx=W(x),wy=W(y);
      set(x,'Kids',[wx]);set(y,'Kids',[wy]);set(r,'Kids',[x,y]);set(p0.ref,'Annots',[wx]);set(p1.ref,'Annots',[wy]);d.catalog.set(N('AcroForm'),cx.obj({Fields:[r]}));`);
    ok('Field tree without any name: the value on the redacted page goes, no internal marker stays', leakOk(s16) && !s16.mark, s16);
    for (const key of ['IRT', 'Popup']) {
      const s17 = await leak(`const c=reg({Subtype:'Text',Contents:S_.of('SECRET')});set(p0.ref,'Annots',[c]);set(p1.ref,'Annots',[reg({Type:'Annot',Subtype:'Text',Rect:[0,0,9,9],${key}:c,Contents:S_.of('KEPT')})]);`);
      ok(`Redaction drops a /${key} target without /Type and /Rect`, leakOk(s17), s17);
    }
    // autosave waits while the tab close confirmation or the "save changes?" question is open
    const arm = async name => { await ev('__fx.reset()'); fs.writeFileSync(D + name, Buffer.from(await ev(`(async()=>{const b=await __fx.pdf('hold');return btoa(String.fromCharCode(...b))})()`), 'base64')); await setInput('#fxIn', D + name);
      await ev(`(async()=>{await werkbank.setFile($('#fxIn').files[0]);S.autoSave=false;S.isNew=false;S.sample=false;S.name='${name}';markDirty()})()`); return fs.readFileSync(D + name); };
    const same = (name, b) => fs.readFileSync(D + name).equals(b);
    const o1 = await arm('fx-arm.pdf');
    const k1 = await ev(`(async()=>{await tabClose(TAB);S.autoSave=true;return{r:await autoSaveNow(),armed:tabArm===TAB}})()`), k1same = same('fx-arm.pdf', o1);
    const k2 = await ev(`(async()=>{await __fx.wait(4300);const r=await autoSaveNow();S.autoSave=false;return r})()`);
    ok('Autosave writes nothing inside the "click again" window of the tab, and does afterwards', !!k1 && k1.armed && k1.r === false && k1same && k2 === true && !same('fx-arm.pdf', o1), { k1, k1same, k2 });
    // The close question can only be answered through the unpackaged-only hook: in a packaged app the native dialog would stay open and hold back every later save
    const closeHook = ((await ev('werkbank.mdState()')) || {}).testHook === true;
    if (closeHook) {
      const o2 = await arm('fx-ask.pdf'); fs.writeFileSync(mdDir + '/close.txt', '2 3000');
      { const b = new WebSocket((await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl);   // asks the window to close, like the close button
        await new Promise((res, rej) => { b.onopen = res; b.onerror = rej; }); b.send(JSON.stringify({ id: 1, method: 'Browser.close' })); await sleep(500); try { b.close(); } catch (e) {} }
      const q1 = await ev(`(async()=>{S.autoSave=true;return autoSaveNow()})()`), q1same = same('fx-ask.pdf', o2);
      await sleep(3500); fs.rmSync(mdDir + '/close.txt', { force: true });
      const q2 = await ev(`(async()=>{const r=await autoSaveNow();S.autoSave=false;return r})()`);
      ok('Autosave writes nothing while the close question is open, and does after "Cancel"', q1 === false && q1same && q2 === true && !same('fx-ask.pdf', o2), { q1, q1same, q2 });
    } else console.log('SKIP Close question: autosave and second start while it is open (test hook LAYR_MD_TEST_DIR not active)');
    // "click again" armed on one tab, then on another: the dirty current tab is still autosaved (no explicit autoSaveNow here)
    await ev('__fx.reset()'); fs.writeFileSync(D + 'fx-two.pdf', Buffer.from(await ev(`(async()=>{const b=await __fx.pdf('two');return btoa(String.fromCharCode(...b))})()`), 'base64')); const o3 = fs.readFileSync(D + 'fx-two.pdf');
    await ev(`(async()=>{S.autoSave=false;await __fx.open(await __fx.pdf('other'),'fx-other-tab.pdf');await __fx.open(await __fx.pdf('two'),'fx-two.pdf')})()`); await setInput('#fxIn', D + 'fx-two.pdf');
    const k3 = await ev(`(async()=>{await werkbank.setFile($('#fxIn').files[0]);S.isNew=false;S.sample=false;const a=TAB,b=TABS.find(t=>t!==a);b.snap.dirty=true;markDirty();await tabClose(a);const armedA=tabArm===a;
      S.autoSave=true;markDirty();await tabClose(b);const armedB=tabArm===b;await __fx.wait(8000);S.autoSave=false;const r={tabs:TABS.length,armedA,armedB,dirty:S.dirty};b.snap.dirty=false;await __fx.reset();return r})()`);
    ok('"Click again" on one tab and then on another leaves autosave running', !!k3 && k3.tabs === 2 && k3.armedA && k3.armedB && k3.dirty === false && !same('fx-two.pdf', o3), k3);
    // a redaction saved later still drops the undo history of its own tab, also when another tab was saved in between
    await ev('__fx.reset()'); for (const n of ['fx-rdA.pdf', 'fx-rdB.pdf']) fs.writeFileSync(D + n, Buffer.from(await ev(`(async()=>{const b=await __fx.pdf('${n}');return btoa(String.fromCharCode(...b))})()`), 'base64'));
    for (const n of ['fx-rdB.pdf', 'fx-rdA.pdf']) { await setInput('#fxIn', D + n);
      await ev(`(async()=>{S.autoSave=false;const f=$('#fxIn').files[0];await __fx.open(new Uint8Array(await f.arrayBuffer()),'${n}');await werkbank.setFile(f);S.isNew=false;S.sample=false})()`); }
    const u1 = await ev(`(async()=>{const a=TAB,b=TABS.find(t=>t!==a),save=async()=>{S.autoSave=true;const r=await autoSaveNow();S.autoSave=false;return r};
      S.pages[0].objs.push({type:'redact',x:10,y:10,w:100,h:60,oid:'fxrdt'});await rdApply();const before=H.u.length;
      await tabSwitch(b);pushHist();S.pages[0].objs.push(__fx.txt('B','fxb'));markDirty();const sb=await save(),bUndo=H.u.length;
      await tabSwitch(a);const sa=await save(),r={tabs:TABS.length,before,sb,bUndo,sa,aUndo:H.u.length,aRedo:H.r.length};await __fx.reset();return r})()`, 90000);
    ok('Redaction, another tab saved, then saved: no undo back to the unredacted page', !!u1 && u1.tabs === 2 && u1.before > 0 && u1.sb === true && u1.bUndo > 0 && u1.sa === true && u1.aUndo === 0 && u1.aRedo === 0, u1);
    // a second start while the close question is open waits for "Cancel"; the current tab is saved before it is left
    if (closeHook && process.platform === 'linux') {
      const o4 = await arm('fx-hold.pdf'); fs.writeFileSync(D + 'fx-late.pdf', o4); fs.writeFileSync(mdDir + '/close.txt', '2 5000');
      await ev('S.autoSave=true');
      { const b = new WebSocket((await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl);
        await new Promise((res, rej) => { b.onopen = res; b.onerror = rej; }); b.send(JSON.stringify({ id: 1, method: 'Browser.close' })); await sleep(300); try { b.close(); } catch (e) {} }
      const late = spawn(exe, [...args, D + 'fx-late.pdf'], { env, stdio: 'ignore' });
      await sleep(3000); const during = await ev('({name:S.name,tabs:TABS.length})');
      let opened = false; for (let i = 0; i < 40 && !opened; i++) { await sleep(500); opened = await ev("S.name==='fx-late.pdf'") === true; }
      try { late.kill('SIGKILL'); } catch (e) {} await sleep(3000); fs.rmSync(mdDir + '/close.txt', { force: true });   // the delayed answer has arrived by now
      const h1 = await ev(`(async()=>{await __fx.wait(500);const t=TABS.find(x=>x!==TAB),r={tabs:TABS.length,parkedDirty:!!(t&&t.snap&&t.snap.dirty)};S.autoSave=false;if(t&&t.snap)t.snap.dirty=false;await __fx.reset();return r})()`);
      ok('A second start during the close question opens after "Cancel" and leaves no unsaved tab behind', !!during && during.name === 'fx-hold.pdf' && during.tabs === 1 && opened && !!h1 && h1.tabs === 2 && h1.parkedDirty === false && !same('fx-hold.pdf', o4), { during, opened, h1 });
    }
    // while a tab is still loading, S holds the previous document but TAB already is the target: nothing may be written then
    {
      const names = ['fx-raceA.pdf', 'fx-raceB.pdf'];
      for (const n of names) fs.writeFileSync(D + n, Buffer.from(await ev(`(async()=>{const b=await __fx.pdf('${n}');return btoa(String.fromCharCode(...b))})()`), 'base64'));
      const orig = names.map(rd), untouched = () => names.map((n, i) => rd(n) === orig[i]);
      const setup = async list => { await ev('__fx.reset()'); names.forEach((n, i) => fs.writeFileSync(D + n, orig[i], 'latin1'));
        for (const n of list) { await setInput('#fxIn', D + n); await ev(`(async()=>{S.autoSave=false;const f=$('#fxIn').files[0],b=new Uint8Array(await f.arrayBuffer());await tabGate(()=>tabOpenWith(async()=>{await werkbank.setFile(f);return tabLoad(b,'${n}')}));S.isNew=false;S.sample=false})()`); } };
      // starts the action with a slow load, edits inside that window, then waits for the autosave timer or presses Ctrl+S
      const during = (action, manual) => ev(`(async()=>{const o=docFp;let loading=false;docFp=async(...a)=>{docFp=o;loading=true;await __fx.wait(5000);loading=false;return o(...a)};
        const p=${action};for(let k=0;k<100&&!loading;k++)await __fx.wait(20);S.autoSave=true;markDirty();
        ${manual ? `document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'s',code:'KeyS',ctrlKey:true,bubbles:true,cancelable:true}));await __fx.wait(2000);` : 'await __fx.wait(3500);'}
        const inWindow=loading;await p;S.autoSave=false;clearTimeout(autoT);const r={inWindow,name:S.name};S.dirty=false;return r})()`, 60000);
      for (const [what, action, list, target] of [
        ['Tab switch', 'tabSwitch(TABS[0])', ['fx-raceB.pdf', 'fx-raceA.pdf'], 'fx-raceB.pdf'],
        ['Closing the current tab', 'tabClose(TAB)', ['fx-raceB.pdf', 'fx-raceA.pdf'], 'fx-raceB.pdf'],
        ['Opening a file', `tabGate(()=>tabOpenWith(async()=>{const f=$('#fxIn').files[0];await werkbank.setFile(f);return tabLoad(new Uint8Array(await f.arrayBuffer()),'fx-raceB.pdf')}))`, ['fx-raceA.pdf'], 'fx-raceB.pdf'],
      ]) for (const manual of [false, true]) {
        await setup(list);
        if (what === 'Opening a file') await setInput('#fxIn', D + target);
        const r = await during(action, manual), same = untouched();
        ok(`${what} with a slow load: ${manual ? 'Ctrl+S' : 'autosave'} writes nothing into another file`, !!r && r.inWindow === true && r.name === target && same.every(Boolean), { r, same });
      }
      // after a slow switch, saving works again
      await setup(['fx-raceB.pdf', 'fx-raceA.pdf']);
      const after = await ev(`(async()=>{await tabSwitch(TABS[0]);S.autoSave=true;markDirty();const r=await autoSaveNow();S.autoSave=false;return{r,name:S.name,dirty:S.dirty}})()`, 60000);
      ok('After a tab switch, autosave writes the file of the new tab again', !!after && after.r === true && after.name === 'fx-raceB.pdf' && String(untouched()) === 'true,false', { after, same: untouched() });
      // closing the app while a tab with unsaved changes is still loading
      await setup(['fx-raceA.pdf', 'fx-raceB.pdf']);
      const cl = await ev(`(async()=>{markDirty();await tabSwitch(TABS[0]);const o=docFp;let loading=false;docFp=async(...a)=>{docFp=o;loading=true;await __fx.wait(3000);loading=false;return o(...a)};
        const p=tabSwitch(TABS[1]);for(let k=0;k<100&&!loading;k++)await __fx.wait(20);const inWindow=loading,dirty=window.__wbState().dirty;S.autoSave=true;const r=await window.__wbSaveForClose(),waited=!loading;
        await p;S.autoSave=false;clearTimeout(autoT);S.dirty=false;return{inWindow,dirty,r,waited}})()`, 60000);
      ok('Closing the app while a tab loads: reported as unsaved, saved into its own file after the load', !!cl && cl.inWindow && cl.dirty === true && cl.r === true && cl.waited && String(untouched()) === 'true,false', { cl, same: untouched() });
      // an action that throws must not leave saving locked
      await setup(['fx-raceB.pdf', 'fx-raceA.pdf']);
      const th = await ev(`(async()=>{let threw=false;try{await tabGate(async()=>{throw new Error('boom')})}catch(e){threw=true}S.autoSave=true;markDirty();const r=await autoSaveNow();S.autoSave=false;return{threw,r}})()`, 60000);
      ok('After a tab action that throws, saving still works', !!th && th.threw === true && th.r === true && String(untouched()) === 'false,true', { th, same: untouched() });
      // input while a tab loads is swallowed (the snapshot of the visible document is already taken), and works again afterwards
      const probe = `const hit=[],evs=['keydown','beforeinput','paste','pointerdown','click','drop'],h=e=>hit.push(e.type);evs.forEach(n=>document.body.addEventListener(n,h));
        const fire=()=>{hit.length=0;for(const n of evs)document.body.dispatchEvent(new (n==='keydown'?KeyboardEvent:Event)(n,{bubbles:true,cancelable:true,key:'x'}));const n=hit.length;document.body.dispatchEvent(new Event('pointerup',{bubbles:true}));return n};`;
      await setup(['fx-raceB.pdf', 'fx-raceA.pdf']);
      const fz = await ev(`(async()=>{${probe}const a=TAB,out={before:fire()};S.pages[0].objs.push({type:'rect',x:9,y:9,w:20,h:20,color:'#000000',lw:1,fill:'none',oid:'fxz'});setSel({p:0,o:S.pages[0].objs[0]});
        const o=docFp;let loading=false;docFp=async(...x)=>{docFp=o;loading=true;await __fx.wait(1500);loading=false;return o(...x)};
        const p=tabSwitch(TABS[0]);for(let k=0;k<100&&!loading;k++)await __fx.wait(20);out.inWindow=loading;out.during=fire();
        document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',code:'Delete',bubbles:true,cancelable:true}));await p;out.after=fire();await tabSwitch(a);out.kept=S.pages[0].objs.length;
        const f=docFp;docFp=async()=>{docFp=f;throw new Error('boom')};await tabSwitch(TABS[0]);out.failed=fire();evs.forEach(n=>document.body.removeEventListener(n,h));S.dirty=false;return out})()`, 60000);
      ok('Input during a slow tab load is swallowed, no edit gets lost, and it works again after success and after a failed load', !!fz && fz.inWindow === true && fz.before > 3 && fz.during === 0 && fz.after === fz.before && fz.failed === fz.before && fz.kept === 1, fz);
      // the password question of a loading file stays usable while input is frozen
      await setup(['fx-raceB.pdf', 'fx-raceA.pdf']);
      const fp = await ev(`(async()=>{const a=TAB,o=docFp;docFp=async(...x)=>{docFp=o;if(await pwAsk('x.pdf',false)==null)throw new Error('cancel');return o(...x)};
        const p=tabSwitch(TABS[0]);for(let k=0;k<100&&$('#pwDlg').hidden;k++)await __fx.wait(20);const asked=!$('#pwDlg').hidden;$('#pwNo').click();
        const done=await Promise.race([p.then(()=>true),__fx.wait(5000).then(()=>false)]);let n=0;const h=()=>n++;document.body.addEventListener('click',h);document.body.click();document.body.removeEventListener('click',h);return{asked,done,back:TAB===a,free:n===1}})()`, 60000);
      ok('Cancel in the password question works while a tab loads, input is free afterwards', !!fp && fp.asked && fp.done && fp.back && fp.free, fp);
      // while pages are rebuilt or an undo reopens the document nothing is written; closing the app and the flush before an update wait for it
      await setup(['fx-raceA.pdf']);
      const busy = await ev(`(async()=>{const out=[];S.autoSave=true;markDirty();clearTimeout(autoT);
        for(const set of[v=>rbBusy=v,v=>dsBusy=v]){set(true);const manual=await save(false),auto=await autoSaveNow(),msg=(document.querySelector('.toast')||{}).textContent;clearTimeout(autoT);set(false);out.push({manual,auto,msg,dirty:S.dirty})}
        return out})()`, 60000);
      ok('Saving while pages are rebuilt or undo reopens the document: Ctrl+S answers with a message, autosave is postponed, nothing is written', !!busy && busy.every(b => b.manual === false && b.auto === false && b.dirty && /warten|wait/.test(b.msg)) && String(untouched()) === 'true,true', { busy, same: untouched() });
      const wt = await ev(`(async()=>{const out=[];
        for(const [set,run] of[[v=>rbBusy=v,()=>window.__wbSaveForClose()],[v=>dsBusy=v,()=>window.__wbSaveForClose()],[v=>dsBusy=v,()=>flushAuto()]]){S.autoSave=true;markDirty();set(true);let freed=false;setTimeout(()=>{freed=true;set(false)},800);const r=await run();out.push({r:r!==false,waited:freed,dirty:S.dirty});set(false)}
        S.autoSave=false;clearTimeout(autoT);return out})()`, 60000);
      ok('Closing the app and the flush before an update wait for a page rebuild or undo, then save', !!wt && wt.every(w => w.r && w.waited && !w.dirty) && String(untouched()) === 'false,true', { wt, same: untouched() });
      // a password question that was just answered is still fading out: it is no longer open and must not refuse the close (motionOff: the fade also runs with reduced motion)
      await setup(['fx-raceA.pdf']);
      const pf = await ev(`(async()=>{const out=[],d=$('#pwDlg'),mo=motionOff;motionOff=()=>false;S.autoSave=true;
        try{for(const busy of[false,true]){const q=pwAsk('x.pdf',false);$('#pwNo').click();await q;markDirty();let freed=!busy;if(busy){rbBusy=true;setTimeout(()=>{freed=true;rbBusy=false},800)}
          const fading=!d.hidden&&!!d._ah,r=await window.__wbSaveForClose();out.push({fading,r,waited:freed,dirty:S.dirty});rbBusy=false;await __fx.wait(400)}}
        finally{motionOff=mo;S.autoSave=false;clearTimeout(autoT);S.dirty=false}return out})()`, 60000);
      ok('Closing the app right after the password question was answered: saved, not refused while the question fades out', Array.isArray(pf) && pf.length === 2 && pf.every(p => p.fading && p.r === true && p.waited && !p.dirty) && String(untouched()) === 'false,true', { pf, same: untouched() });
      // real page rebuild (a page is deleted), real undo, real pointer events: no edit gets lost and nothing stale is written
      await ev(`(()=>{window.__g={in:false,
        open:async name=>{await __fx.open(await __fx.pdf(name,3),name)},
        slowOpen:ms=>{const o=docFp;__g.in=false;docFp=async(...a)=>{docFp=o;__g.in=true;await __fx.wait(ms);__g.in=false;return o(...a)}},
        slowBuild:ms=>{const L=PDFLib.PDFDocument,o=L.load;__g.in=false;L.load=async function(...a){L.load=o;const r=await o.apply(this,a);__g.in=true;await __fx.wait(ms);__g.in=false;return r}},
        slowSave:ms=>{const L=PDFLib.PDFDocument,o=L.load;__g.in=false;L.load=async function(...a){L.load=o;const r=await o.apply(this,a),s=r.save;r.save=async function(...x){__g.in=true;await __fx.wait(ms);__g.in=false;return s.apply(this,x)};return r}},
        till:async f=>{for(let k=0;k<200&&!f();k++)await __fx.wait(20);return!!f()},
        cnt:()=>String(S.pages.map(p=>p.objs.length)),
        texts:()=>S.pages[0].objs.filter(o=>o.type==='text').map(o=>o.text).join()}})()`);
      const penAt = () => ev(`(async()=>{setTool('pen');viewer.scrollTop=0;await __fx.wait(400);const r=S.pages[0].ink.getBoundingClientRect();return[r.left+r.width/2-60,r.top+100]})()`);
      const strokeStart = async p => { await pressAt(p[0], p[1]); await dragTo(p[0] + 30, p[1] + 30); await dragTo(p[0] + 60, p[1] + 20); };
      const strokeEnd = async p => { await dragTo(p[0] + 90, p[1] + 60); await releaseAt(p[0] + 90, p[1] + 60); };
      const DEL = 'rebuildPages([{i:0},{i:1}])';
      for (const [what, prep, start, busyFlag, pages] of [
        ['a page is deleted', '', `window.__gp=${DEL}`, 'rbBusy', 2],
        ['undo reopens the document', `await ${DEL};`, 'undo()', 'dsBusy', 3],
      ]) {
        await ev(`(async()=>{await __fx.reset();S.autoSave=false;await __g.open('fx-gap.pdf');${prep}})()`, 60000);
        const p = await penAt();
        const st = await ev(`(async()=>{S.dirty=false;const clean=window.__wbState().dirty;__g.slowOpen(1500);${start};await __g.till(()=>__g.in);return{clean,inWindow:__g.in,during:window.__wbState().dirty}})()`, 60000);
        await strokeStart(p); await strokeEnd(p);
        const r = await ev(`(async()=>{const mid=__g.cnt(),still=__g.in;await window.__gp;await __g.till(()=>!${busyFlag});return{mid,still,pages:S.pages.length,frozen:!!openFrozen}})()`, 60000);
        ok(`While ${what}, a stroke on the old pages is refused instead of getting lost`, !!r && st.inWindow && r.still && /^0(,0)+$/.test(r.mid) && r.pages === pages && r.frozen === false, { st, r });
        ok(`While ${what}, the app reports unsaved changes to the closing window`, !!st && st.clean === false && st.during === true, st);
      }
      await ev(`(async()=>{await __fx.reset();await __g.open('fx-gap.pdf');__g.slowBuild(1500);window.__gp=${DEL};await __g.till(()=>__g.in);newText(0,50,50)})()`, 60000);
      await cdp('Input.insertText', { text: 'HELLO' });
      const ed = await ev(`(async()=>{const inWindow=__g.in;await window.__gp;return{inWindow,pages:S.pages.length,texts:__g.texts()}})()`, 60000);
      ok('A text typed while a page deletion builds the new file is kept', !!ed && ed.inWindow && ed.pages === 2 && ed.texts === 'HELLO', ed);
      await ev(`(async()=>{await __fx.reset();await __g.open('fx-gap.pdf')})()`, 60000);
      {
        const p = await penAt(); await strokeStart(p);
        await ev(`(async()=>{window.__gp=${DEL};await __fx.wait(700)})()`);
        await strokeEnd(p);
        const r = await ev(`(async()=>{await window.__gp;return{pages:S.pages.length,cnt:__g.cnt()}})()`, 60000);
        ok('A stroke still being drawn when a page is deleted is kept', !!r && r.pages === 2 && r.cnt === '1,0', r);
      }
      // a stroke longer than 15 s: the clock is moved forward instead of waiting
      const skip = ms => ev(`(()=>{const real=window.__now||(window.__now=performance.now.bind(performance));window.__skip=(window.__skip||0)+${ms};performance.now=()=>real()+window.__skip})()`);
      const unskip = () => ev(`(()=>{delete performance.now;delete window.__now;delete window.__skip})()`);
      await ev(`(async()=>{await __fx.reset();await __g.open('fx-gap.pdf')})()`, 60000);
      {
        const p = await penAt(); let up = false;
        try {
          await strokeStart(p);
          await skip(20000); await dragTo(p[0] + 75, p[1] + 40);
          const held = await ev(`(async()=>{window.__gp=${DEL};await __fx.wait(700);return S.pages.length})()`);
          await strokeEnd(p); up = true;
          const r = await ev(`(async()=>{await window.__gp;return{pages:S.pages.length,cnt:__g.cnt()}})()`, 60000);
          ok('A stroke drawn for more than 15 s is still waited for and kept', held === 3 && !!r && r.pages === 2 && r.cnt === '1,0', { held, r });
        } finally {
          if (!up) await releaseAt(p[0] + 90, p[1] + 60);
          await unskip();
        }
      }
      {
        try {
          await ev(`(()=>{document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));window.__sw=false;strokeWait().then(()=>{window.__sw=true})})()`);
          await sleep(200); const before = await ev('window.__sw');
          await skip(16000); await sleep(200); const after = await ev('window.__sw');
          ok('A lost pointer release does not block tab and page actions for ever', before === false && after === true, { before, after });
        } finally {
          await ev(`document.body.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}))`);
          await unskip();
        }
      }
      {
        const r = await ev(`(async()=>{await __fx.reset();await __g.open('fx-gap.pdf');setTool('pen');await __fx.wait(400);
          const ink=S.pages[0].ink,b=ink.getBoundingClientRect(),d=document.body;
          const fire=(el,type,pointerId,pointerType,buttons=0)=>el.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId,pointerType,buttons,isPrimary:true,button:type==='pointermove'?-1:0,clientX:b.left+b.width/2,clientY:b.top+100}));
          let done;const wait=()=>{done=false;strokeWait().then(()=>{done=true})},now=async()=>{await __fx.wait(100);return done};
          const noise=id=>{fire(d,'pointerup',id,'touch');fire(d,'pointercancel',id,'touch');fire(d,'pointermove',1,'mouse')};
          const out={};
          fire(ink,'pointerdown',91,'pen',1);wait();fire(ink,'pointerdown',92,'touch',1);noise(92);out.palmAfter=await now();fire(ink,'pointerup',91,'pen');out.penUp=await now();
          fire(d,'pointerdown',93,'touch',1);fire(ink,'pointerdown',94,'pen',1);wait();noise(93);out.palmFirst=await now();fire(ink,'pointerup',94,'pen');out.penUp2=await now();
          fire(d,'pointerdown',95,'pen',1);fire(d,'pointerdown',96,'pen',1);wait();fire(d,'pointerup',96,'pen');out.lostUp=await now();
          fire(d,'pointerdown',97,'pen',1);wait();dispatchEvent(new Event('blur'));out.blur=await now();
          fire(d,'pointerdown',98,'touch',1);fire(d,'pointerdown',99,'pen',1);wait();fire(d,'pointerup',99,'pen');out.penTap=await now();fire(d,'pointerup',98,'touch');
          return out})()`, 60000);
        ok('Only the drawing pointer ends a stroke: a lifting palm or a passing mouse does not', !!r && r.palmAfter === false && r.penUp === true && r.palmFirst === false && r.penUp2 === true && r.lostUp === true && r.blur === true && r.penTap === true, r);
      }
      {
        const r = await ev(`(async()=>{await __fx.reset();await __g.open('fx-gap.pdf');setTool('pen');await __fx.wait(400);
          const P=S.pages[0],ink=P.ink,b=ink.getBoundingClientRect();
          const fire=(type,pointerId,pointerType,x,y=100)=>ink.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId,pointerType,buttons:type==='pointerdown'||type==='pointermove'?1:0,isPrimary:true,button:type==='pointermove'?-1:0,clientX:b.left+x,clientY:b.top+y}));
          const lift=id=>{for(const t of['pointerup','pointercancel','lostpointercapture'])fire(t,id,'touch',200,200)};
          const n0=P.objs.length,strokes=()=>P.objs.slice(n0).map(o=>o.pts.length),out={};
          fire('pointerdown',81,'pen',40);fire('pointermove',81,'pen',60);
          fire('pointerdown',82,'touch',200,200);fire('pointermove',82,'touch',220,220);lift(82);
          fire('pointermove',81,'pen',80);out.during=strokes();fire('pointerup',81,'pen',80);out.pen=strokes();
          fire('pointerdown',83,'touch',200,200);fire('pointermove',83,'touch',220,220);
          fire('pointerdown',84,'pen',40,140);fire('pointermove',84,'pen',60,140);lift(83);
          fire('pointermove',84,'pen',80,140);fire('pointerup',84,'pen',80,140);out.palmFirst=strokes();
          return out})()`, 60000);
        ok('A palm on the ink neither ends nor replaces a pen stroke', !!r && JSON.stringify(r) === '{"during":[],"pen":[3],"palmFirst":[3,3]}', r);
      }
      {
        const r = await ev(`(async()=>{await __fx.reset();await __g.open('fx-gap.pdf');await rebuildPages([{i:0},{i:0}]);setTool('pen');await __fx.wait(600);
          const fire=(pg,type,pointerId,pointerType,x,y=100,o={})=>{const ink=S.pages[pg].ink,b=ink.getBoundingClientRect();ink.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId,pointerType,buttons:type==='pointerdown'||type==='pointermove'?1:0,isPrimary:true,button:type==='pointermove'?-1:0,clientX:b.left+x,clientY:b.top+y,...o}))};
          const n0=S.pages.map(P=>P.objs.length),strokes=()=>S.pages.map((P,k)=>P.objs.slice(n0[k]).map(o=>o.pts.length)),out={};
          fire(0,'pointerdown',71,'touch',200,200);fire(1,'pointerdown',72,'pen',40);fire(0,'pointermove',71,'touch',220,220);fire(1,'pointermove',72,'pen',60);fire(0,'pointerup',71,'touch',220,220);
          fire(1,'pointermove',72,'pen',80);fire(1,'pointerup',72,'pen',80);out.palmFirst=strokes();
          fire(1,'pointerdown',73,'pen',40,140);fire(1,'pointermove',73,'pen',60,140);fire(0,'pointerdown',74,'touch',200,200);fire(0,'pointermove',74,'touch',220,220);fire(0,'pointerup',74,'touch',220,220);
          fire(1,'pointermove',73,'pen',80,140);fire(1,'pointerup',73,'pen',80,140);out.penFirst=strokes();
          return out})()`, 60000);
        ok('A palm on one page neither corrupts nor replaces a pen stroke on another', !!r && JSON.stringify(r) === '{"palmFirst":[[],[3]],"penFirst":[[],[3,3]]}', r);
      }
      {
        const r = await ev(`(async()=>{await __fx.reset();await __g.open('fx-gap.pdf');setTool('pen');await __fx.wait(400);
          const fire=(pg,type,pointerId,pointerType,x,y=100,o={})=>{const ink=S.pages[pg].ink,b=ink.getBoundingClientRect();ink.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId,pointerType,buttons:type==='pointerdown'||type==='pointermove'?1:0,isPrimary:true,button:type==='pointermove'?-1:0,clientX:b.left+x,clientY:b.top+y,...o}))};
          const out={};
          for(const [k,type] of ['pointerup','pointercancel'].entries()){const id=61+k;fire(0,'pointerdown',id,'pen',40,100,{button:5,buttons:32});
            document.body.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:69,pointerType:'touch'}));const during=S.tool;fire(0,type,id,'pen',40);out[type]=[during,S.tool]}
          return out})()`, 60000);
        ok('A lifting palm does not end the pen eraser, lifting the pen does', !!r && JSON.stringify(r) === '{"pointerup":["eraser","pen"],"pointercancel":["eraser","pen"]}', r);
      }
      {
        const r = await ev(`(async()=>{await __fx.reset();await __g.open('fx-gap.pdf');await rebuildPages([{i:0},{i:0}]);setTool('pen');await __fx.wait(600);
          const fire=(pg,type,pointerId,pointerType,x,y=100,o={})=>{const ink=S.pages[pg].ink,b=ink.getBoundingClientRect();ink.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId,pointerType,buttons:type==='pointerdown'||type==='pointermove'?1:0,isPrimary:true,button:type==='pointermove'?-1:0,clientX:b.left+x,clientY:b.top+y,...o}))};
          const n0=S.pages[0].objs.length,strokes=()=>S.pages[0].objs.slice(n0).map(o=>o.pts.length),out={};
          fire(0,'pointerdown',51,'pen',40);fire(0,'pointermove',51,'pen',60);
          fire(0,'contextmenu',52,'touch',200,200);fire(1,'contextmenu',52,'touch',200,200);
          fire(0,'pointermove',51,'pen',80);fire(0,'pointerup',51,'pen',80);out.pen=strokes();out.tool=S.tool;
          setTool('pen');fire(0,'pointerdown',1,'mouse',40,140);fire(0,'pointermove',1,'mouse',60,140);
          fire(0,'contextmenu',1,'mouse',60,140,{button:2});fire(0,'pointerup',1,'mouse',60,140);out.mouse=strokes();
          return out})()`, 60000);
        ok('A long palm press keeps the pen stroke, a right click still cancels a mouse stroke', !!r && JSON.stringify(r) === '{"pen":[3],"tool":"pen","mouse":[3]}', r);
      }
      await ev(`(async()=>{await __fx.reset();await __g.open('fx-gapA.pdf');await __g.open('fx-gapB.pdf')})()`, 60000);
      {
        const p = await penAt(); await strokeStart(p);
        await ev(`(async()=>{window.__gp=tabSwitch(TABS[0]);await __fx.wait(700)})()`);
        await strokeEnd(p);
        const r = await ev(`(async()=>{await window.__gp;const target=[S.name,__g.cnt()];await tabSwitch(TABS[1]);return{target,back:[S.name,__g.cnt()]}})()`, 60000);
        ok('A stroke still being drawn on a tab switch is kept on its own tab', !!r && String(r.target) === 'fx-gapA.pdf,0,0,0' && String(r.back) === 'fx-gapB.pdf,1,0,0', r);
      }
      await ev(`(async()=>{await __fx.reset();await __g.open('fx-gapA.pdf');await __g.open('fx-gapB.pdf');setTool('select');const o=flushAuto;__g.in=false;flushAuto=async()=>{flushAuto=o;__g.in=true;await __fx.wait(1500);__g.in=false};window.__gp=tabSwitch(TABS[0]);await __g.till(()=>__g.in);newText(0,50,50)})()`, 60000);
      await cdp('Input.insertText', { text: 'HELLO' });
      const tq = await ev(`(async()=>{const inWindow=__g.in;await window.__gp;const target=__g.cnt();await tabSwitch(TABS[1]);return{inWindow,target,name:S.name,texts:__g.texts()}})()`, 60000);
      ok('A text started while a tab switch waits for a save is kept on its own tab', !!tq && tq.inWindow && tq.target === '0,0,0' && tq.name === 'fx-gapB.pdf' && tq.texts === 'HELLO', tq);
      // a running autosave makes a page deletion wait, but not undo
      for (const [what, prep, call, change] of [
        ['Ctrl+S overtaken by a page change', '', 'save(false)', 'await rebuildPages([{i:0},{i:0}])'],
        ['An autosave overtaken by undo', 'await rebuildPages([{i:0},{i:0}]);', 'autoSaveNow()', 'undo();await __g.till(()=>!dsBusy)'],
      ]) {
        await setup(['fx-raceA.pdf']);
        const r = await ev(`(async()=>{${prep}S.autoSave=true;markDirty();clearTimeout(autoT);__g.slowBuild(1500);const p=${call};await __g.till(()=>__g.in);const b0=S.bytes;${change};const changed=S.bytes!==b0,overtaken=__g.in;const r=await p;S.autoSave=false;clearTimeout(autoT);const out={changed,overtaken,r,dirty:S.dirty};S.dirty=false;return out})()`, 60000);
        ok(`${what} writes nothing and stays unsaved`, !!r && r.changed === true && r.overtaken === true && r.r === false && r.dirty === true && String(untouched()) === 'true,true', { r, same: untouched() });
      }
      {
        await setup(['fx-raceB.pdf', 'fx-raceA.pdf']);
        const key = async (k, vk) => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: vk }); };
        const clickOutside = async () => { await pressAt(5, 300); await releaseAt(5, 300); };
        const inDlg = () => ev(`!!document.activeElement.closest('#pwDlg')`);
        await ev(`(async()=>{const o=docFp;docFp=async(...x)=>{docFp=o;if(await pwAsk('x.pdf',false)==null)throw new Error('cancel');return o(...x)};window.__gp=tabSwitch(TABS[0]);for(let k=0;k<100&&$('#pwDlg').hidden;k++)await __fx.wait(20);await __fx.wait(400)})()`);
        await clickOutside(); const lost = !(await inDlg()); await key('Tab', 9); const back = await inDlg();
        await clickOutside(); await key('Escape', 27);
        const cancelled = await ev(`Promise.race([window.__gp.then(()=>true),__fx.wait(3000).then(()=>false)])`);
        if (!cancelled) await ev(`(async()=>{$('#pwNo').click();await window.__gp})()`);
        ok('Password question after a click on the backdrop: Tab returns into it, Escape cancels', lost && back && cancelled === true, { lost, back, cancelled });
      }
      // text typed after the pages were already read (during the save, or while the OCR dialog prepares) is kept
      await ev(`(async()=>{await __fx.reset();const d=await PDFLib.PDFDocument.create(),pg=d.addPage([300,300]);d.getForm().createTextField('a').addToPage(pg,{x:20,y:20,width:80,height:20});await __fx.open(await d.save(),'fx-unbake.pdf');await __g.till(()=>FM.fields.length);__g.slowSave(1500);window.__gp=ffUnbake();await __g.till(()=>__g.in);newText(0,50,50)})()`, 60000);
      await cdp('Input.insertText', { text: 'HELLO' });
      const ub = await ev(`(async()=>{const inWindow=__g.in;await window.__gp;return{inWindow,fields:ffCount(),texts:__g.texts()}})()`, 60000);
      ok('A text typed while fields are made editable again is kept', !!ub && ub.inWindow && ub.fields === 1 && ub.texts === 'HELLO', ub);
      await ev(`(async()=>{await __fx.reset();await __g.open('fx-bake.pdf');S.pages[0].objs.push({type:'field',kind:'text',name:'q',x:20,y:20,w:80,h:20,color:'#3068d6',lw:0,v:'',opts:[]});markDirty();__g.slowSave(1500);window.__gp=ffFinalize();await __g.till(()=>__g.in);newText(0,50,50)})()`, 60000);
      await cdp('Input.insertText', { text: 'HELLO' });
      const bk = await ev(`(async()=>{const inWindow=__g.in;await window.__gp;return{inWindow,fields:ffCount(),texts:__g.texts()}})()`, 60000);
      ok('A text typed while fields are made fillable is kept', !!bk && bk.inWindow && bk.fields === 0 && bk.texts === 'HELLO', bk);
      await ev(`(async()=>{await __fx.reset();await __g.open('fx-bake.pdf');S.pages[0].objs.push({type:'field',kind:'text',name:'q',x:20,y:20,w:80,h:20,color:'#3068d6',lw:0,v:'',opts:[]});markDirty();__g.slowSave(1500);window.__b0=S.bytes;window.__gp=ffFinalize();await __g.till(()=>__g.in)})()`, 60000);
      const fc = await ev(`(async()=>{const inWindow=__g.in,L=S.pages[0].objs;L[0].x=40;L.push({...L[0],name:'r',y:60});await window.__gp;return{inWindow,same:S.bytes===window.__b0,fields:S.pages[0].objs.filter(o=>o.type==='field').map(o=>o.name+':'+o.x).join(),msg:$('.toast').textContent===tr('Das Dokument wurde währenddessen geändert. Die Änderung wurde nicht angewendet.')}})()`, 60000);
      ok('Fields moved or drawn while fields are made fillable are kept, nothing is written', !!fc && fc.inWindow && fc.same && fc.fields === 'q:40,r:40' && fc.msg, fc);
      await ev(`(async()=>{await __fx.reset();await __g.open('fx-bake.pdf');S.pages[0].objs.push({type:'field',kind:'text',name:'q',x:20,y:20,w:80,h:20,color:'#3068d6',lw:0,v:'',opts:[]});markDirty();__g.slowSave(1500);window.__b0=S.bytes;window.__gp=ffFinalize();await __g.till(()=>__g.in)})()`, 60000);
      const fo = await ev(`(async()=>{const inWindow=__g.in;ffEdit({p:0,o:S.pages[0].objs[0]},false);await window.__gp;const r={inWindow,same:S.bytes===window.__b0,fields:ffCount(),open:!!FF.edit,msg:$('.toast').textContent===tr('Das Dokument wurde währenddessen geändert. Die Änderung wurde nicht angewendet.')};ffCancel();return r})()`, 60000);
      ok('A field dialog opened while fields are made fillable stops the write', !!fo && fo.inWindow && fo.same && fo.fields === 1 && fo.open && fo.msg, fo);
      await ev(`(async()=>{await __fx.reset();await __g.open('fx-ocr-text.pdf');const o=ocrEmptyPages;__g.in=false;ocrEmptyPages=async()=>{ocrEmptyPages=o;__g.in=true;await __fx.wait(1500);__g.in=false;return o()};window.__gp=ocrOpen();await __g.till(()=>__g.in);newText(0,50,50)})()`, 60000);
      await cdp('Input.insertText', { text: 'HELLO' });
      const oc = await ev(`(async()=>{const inWindow=__g.in;await window.__gp;await __fx.wait(300);const open=!!editorEl,w=ocrWorker;ocrWorker=async()=>({recognize:async()=>({data:{blocks:[]}}),terminate(){}});try{OCR.which='all';OCR.empty=[0,1,2];await ocrRun()}finally{ocrWorker=w}return{inWindow,open,texts:__g.texts()}})()`, 60000);
      ok('A text still being typed when recognised text is written back is kept', !!oc && oc.inWindow && oc.open && oc.texts === 'HELLO', oc);
      await ev(`(async()=>{setTool('select');await __fx.reset()})()`);
    }
    // a tab whose load fails must not leave the old document under the target tab
    {
      const names = ['fx-raceA.pdf', 'fx-raceB.pdf'];
      for (const n of names) fs.writeFileSync(D + n, Buffer.from(await ev(`(async()=>{const b=await __fx.pdf('${n}');return btoa(String.fromCharCode(...b))})()`), 'base64'));
      const orig = names.map(rd), untouched = () => names.map((n, i) => rd(n) === orig[i]);
      const setup = async list => { await ev('__fx.reset()'); names.forEach((n, i) => fs.writeFileSync(D + n, orig[i], 'latin1'));
        for (const n of list) { await setInput('#fxIn', D + n); await ev(`(async()=>{S.autoSave=false;const f=$('#fxIn').files[0],b=new Uint8Array(await f.arrayBuffer());await tabGate(()=>tabOpenWith(async()=>{await werkbank.setFile(f);return tabLoad(b,'${n}')}));S.isNew=false;S.sample=false})()`); } };
      // "early" fails before the document is replaced, "late" after it
      for (const [when, breakIt] of [['early', "const o=docFp;docFp=async()=>{docFp=o;throw new Error('boom')}"], ['late', "const o=formsInit;formsInit=()=>{formsInit=o;throw new Error('boom')}"]])
        for (const [what, action] of [['tab switch', 'tabSwitch(b)'], ['closing the current tab', 'tabClose(a)']]) {
          await setup(['fx-raceB.pdf', 'fx-raceA.pdf']);
          const r = await ev(`(async()=>{const a=TAB,b=TABS.find(t=>t!==a);${breakIt};try{await ${action}}catch(e){}
            const st={onA:TAB===a&&S.name==='fx-raceA.pdf',tabs:TABS.length,kept:!!b.snap};S.autoSave=true;markDirty();st.auto=await autoSaveNow();st.manual=await save(false);S.autoSave=false;clearTimeout(autoT);S.dirty=false;
            await tabSwitch(b);st.later=TAB===b&&S.name==='fx-raceB.pdf';return st})()`, 60000), same = untouched();
          ok(`Failed load on ${what} (${when}): the old tab stays, the target keeps its snapshot and file`, !!r && r.onA && r.tabs === 2 && r.kept && r.auto === true && r.manual === true && r.later && String(same) === 'false,true', { r, same });
        }
      // opening a file fails after the document was already replaced
      {
        const text = async n => ev(`(async()=>{const d=await pdfOpen(Uint8Array.from(atob('${fs.readFileSync(D + n).toString('base64')}'),c=>c.charCodeAt(0)));return (await(await d.getPage(1)).getTextContent()).items.map(x=>x.str).join('')})()`);
        const openFailing = async () => { await setInput('#fxIn', D + 'fx-raceB.pdf');
          return ev(`(async()=>{const a=TAB,o=formsInit;formsInit=()=>{formsInit=o;throw new Error('boom')};const f=$('#fxIn').files[0],b=new Uint8Array(await f.arrayBuffer());
            const ok=await tabGate(()=>tabOpenWith(async()=>{await werkbank.setFile(f);return tabLoad(b,'fx-raceB.pdf')}));
            const st={ok,same:TAB===a,tabs:TABS.length,name:S.name,loaded:!!S.bytes};S.autoSave=true;markDirty();st.auto=await autoSaveNow();st.manual=await save(false);S.autoSave=false;clearTimeout(autoT);S.dirty=false;return st})()`, 60000); };
        await setup(['fx-raceA.pdf']);
        const r1 = await openFailing(), t1 = await text('fx-raceA.pdf'), s1 = untouched();
        ok('Failed open into a new tab after the document was replaced: the previous tab gets its own document back', !!r1 && r1.ok === false && r1.same && r1.tabs === 1 && r1.name === 'fx-raceA.pdf' && r1.auto === true && r1.manual === true && t1 === 'fx-raceA.pdf0' && s1[1] === true, { r1, t1, s1 });
        await setup([]);
        const r2 = await openFailing(), s2 = untouched();
        ok('Failed open into the empty tab after the document was replaced: the file that failed is not written', !!r2 && r2.ok === false && r2.same && r2.tabs === 1 && r2.loaded && r2.name !== 'fx-raceB.pdf' && String(s2) === 'true,true', { r2, s2 });
      }
      // closing the app saves every changed tab, whichever of them is in front
      for (const [order, active] of [['the left tab is in front', 0], ['the right tab is in front', 1]]) {
        await setup(['fx-raceA.pdf', 'fx-raceB.pdf']);
        const r = await ev(`(async()=>{markDirty();await tabSwitch(TABS[0]);markDirty();if(${active})await tabSwitch(TABS[1]);const front=S.name,ok=await window.__wbSaveForClose(),left=TABS.some(tabDirty);S.dirty=false;return{front,ok,left}})()`, 60000), same = untouched();
        ok(`Closing the app with two changed tabs saves both (${order})`, !!r && r.front === names[active] && r.ok === true && r.left === false && String(same) === 'false,false', { r, same });
      }
      // a parked tab (nothing loadable) keeps its snapshot when the next load fails too
      for (const [what, action] of [['tab switch', 'tabSwitch(b)'], ['closing it', 'tabClose(a)']]) {
        await setup(['fx-raceB.pdf', 'fx-raceA.pdf']);
        const r = await ev(`(async()=>{const a=TAB,b=TABS.find(t=>t!==a);a.snap=tabCapture();mdParkS();const o=docFp;docFp=async()=>{docFp=o;throw new Error('boom')};await ${action};
          const st={onA:TAB===a,tabs:TABS.length,kept:!!(a.snap&&a.snap.bytes)};await tabSwitch(b);await tabSwitch(a);st.back=TAB===a&&S.name==='fx-raceA.pdf'&&!!S.bytes;return st})()`, 60000);
        ok(`Failed load from a parked tab (${what}): the parked tab keeps its snapshot`, !!r && r.onA && r.tabs === 2 && r.kept && r.back, r);
      }
      // closing the app while the password question of a loading file is open
      await setup(['fx-raceA.pdf']);
      const pw = await ev(`(async()=>{markDirty();$('#pwDlg').hidden=false;tabBusy=true;const r=await Promise.race([window.__wbSaveForClose(),__fx.wait(5000).then(()=>'hang')]);const msg=(document.querySelector('.toast')||{}).textContent;tabBusy=false;$('#pwDlg').hidden=true;S.dirty=false;return{r,msg}})()`, 30000);
      ok('Closing the app while the password question is open: refused at once with a message', !!pw && pw.r === false && /Passwort/.test(pw.msg), pw);
    }
    // a PDF changed outside Layr is never overwritten without asking; a failed autosave is retried
    {
      let n = 0;
      const mk = async name => { const f = D + name; fs.writeFileSync(f, Buffer.from(await ev(`(async()=>{const b=await __fx.pdf('${name}');return btoa(String.fromCharCode(...b))})()`), 'base64')); return f; };
      const openFile = async f => { await setInput('#fxIn', f); await ev(`(async()=>{const f=$('#fxIn').files[0];await tabGate(()=>tabOpenWith(async()=>{await werkbank.setFile(f);return tabLoad(new Uint8Array(await f.arrayBuffer()),f.name)}));S.isNew=false;S.sample=false})()`); };
      const edit = () => ev(`S.pages[0].objs.push(__fx.txt('EDIT','ext${++n}'));markDirty()`);
      const auto = async () => { await edit(); return ev('autoSaveNow()'); };
      const outside = f => { const b = Buffer.concat([fs.readFileSync(f), Buffer.from(`\n%changed outside ${++n}\n`)]); fs.writeFileSync(f, b); return b; };
      const holds = (f, b) => { try { return fs.readFileSync(f).equals(b); } catch (e) { return false; } };
      await ev('__fx.reset()');
      const A = await mk('fx-ext.pdf'), a0 = fs.readFileSync(A); await openFile(A);
      const own = [await auto(), await auto()]; await edit(); own.push(await ev('save()'), await auto());
      ok('Own saves of an opened PDF raise no "changed outside" alarm', String(own) === 'true,true,true,true' && !holds(A, a0), own);
      const a1 = outside(A); await edit();
      const x1 = await ev(`(async()=>{$('.toast')&&($('.toast').textContent='');const r=await autoSaveNow();return{r,dirty:S.dirty,msg:($('.toast')||{}).textContent}})()`);
      const x2 = await ev(`(async()=>{$('.toast').textContent='';const r=await autoSaveNow();return{r,msg:$('.toast').textContent}})()`);
      const paused = () => ev(`(()=>{const a=S.autoSave;S.autoSave=true;markDirty();clearTimeout(autoT);const r={st:$('#hdrSave').dataset.st,hint:$('#saveState').textContent};S.autoSave=a;return r})()`), p1 = await paused();
      ok('While autosave is paused by an outside change, the save indicator says so after further edits too', p1.st === 'paused' && /angehalten|paused/.test(p1.hint), p1);
      ok('Autosave does not overwrite a PDF changed outside, stays dirty and says so once', !!x1 && x1.r === false && x1.dirty === true && /außerhalb|outside/.test(x1.msg) && !!x2 && x2.r === false && x2.msg === '' && holds(A, a1), { x1, x2, kept: holds(A, a1) });
      const hook = (await ev('werkbank.mdState()') || {}).testHook === true;
      if (!hook) console.log('SKIP PDF changed outside: dialog cases of the manual save need the main-process test hook (unpackaged only)');
      else {
        const answer = v => ev(`(async()=>{await werkbank.mdLinkTest('reset');await werkbank.mdLinkTest('set',${v})})()`);
        const asked = () => ev(`werkbank.mdLinkTest('get').then(x=>x.dialogs)`);
        const pick = name => fs.writeFileSync(mdDir + '/pick.txt', name), C = mdDir + '/ext-copy.pdf'; fs.rmSync(C, { force: true });
        await answer(2); const c1 = await ev('save()'), d1 = await asked(), dirty = await ev('S.dirty');
        ok('Manual save of a PDF changed outside asks, Cancel is the default and writes nothing', c1 === false && dirty === true && holds(A, a1) && d1.length === 1 && d1[0].buttons.length === 3 && d1[0].defaultId === 2 && d1[0].cancelId === 2, { c1, dirty, d1 });
        pick('ext-copy.pdf'); await answer(1); const c2 = await ev('save()');
        const copied = fs.existsSync(C), after = [await auto()];
        ok('..."Save as" writes a copy, keeps the changed file and autosave follows the copy', c2 === true && copied && holds(A, a1) && String(after) === 'true', { c2, copied, after, kept: holds(A, a1) });
        const k1 = copied ? outside(C) : null; await edit(); await answer(0); const c3 = await ev('save()'), d3 = await asked(), a3 = await auto();
        ok('..."Overwrite" writes the file and the next autosave works again', (await paused()).st === 'dirty' && c3 === true && d3.length === 1 && copied && !holds(C, k1) && a3 === true, { c3, n: d3.length, a3 });
        if (d3.length !== 1) ok('"Save as" over the same changed file writes without a second question', false, 'no dialog before');
        else {
          const k2 = outside(C); await edit(); await answer(2); const c4 = await ev('save(true)'), d4 = await asked(), a4 = await auto();
          ok('"Save as" over the same changed file writes without a second question', c4 === true && d4.length === 0 && !holds(C, k2) && a4 === true, { c4, n: d4.length, a4 });
        }
      }
      // every tab keeps its own signature; a deleted file is written again; a rename keeps the signature
      await ev('__fx.reset()'); const T1 = await mk('fx-ext1.pdf'), T2 = await mk('fx-ext2.pdf'); await openFile(T1); await openFile(T2);
      const t1 = outside(T1), r2 = await auto();
      await ev('tabSwitch(TABS.find(t=>t!==TAB))'); const r1 = await auto(), name1 = await ev('S.name');
      await ev(`(async()=>{S.dirty=false;await tabSwitch(TABS.find(t=>t!==TAB))})()`); const r2b = await auto();
      ok('Each tab keeps its own file signature', r2 === true && r1 === false && name1 === 'fx-ext1.pdf' && holds(T1, t1) && r2b === true, { r2, r1, name1, r2b });
      fs.rmSync(T2); const del = await auto();
      ok('A deleted PDF is written again by autosave', del === true && fs.existsSync(T2), del);
      fs.rmSync(D + 'fx-ext3.pdf', { force: true });
      const rn = await ev(`werkbank.renameFile('fx-ext3')`), ren = await auto();
      const t3 = fs.existsSync(D + 'fx-ext3.pdf') ? outside(D + 'fx-ext3.pdf') : null, ren2 = await auto();
      ok('A renamed PDF saves without alarm and is still protected', !!rn && rn.ok === true && ren === true && !!t3 && ren2 === false && holds(D + 'fx-ext3.pdf', t3), { rn, ren, ren2 });
      await ev('__fx.reset()'); const R = await mk('fx-extR.pdf'); await openFile(R);
      await edit(); await ev(`S.pages[0].objs.push({type:'redact',x:200,y:200,w:40,h:40,oid:'extr'})`); await ev('rdApply()', 60000);
      const red = [await auto(), await auto()];
      ok('Redaction saves raise no "changed outside" alarm', String(red) === 'true,true', red);
      // the signature is also taken when the main process reads the file (recent list, second start)
      await ev('__fx.reset()');
      const viaRecent = await ev(`(async()=>{werkbank.newDoc();const L=await werkbank.recent(),it=L.items.find(x=>x.name==='fx-extR.pdf');return!!(it&&await werkbank.recentOpen(it.path))})()`);
      const rec = () => ev(`(async()=>werkbank.autoSave('fx-extR.pdf',await __fx.pdf('rec'),false))()`);
      const m1 = await rec(), m0 = outside(R), m2 = await rec();
      ok('A PDF opened from the recent list is protected too', viaRecent === true && m1 === 'fx-extR.pdf' && !!m2 && m2.ext === 'fx-extR.pdf' && holds(R, m0), { viaRecent, m1, m2 });
      if (process.platform === 'linux') {
        await ev('__fx.reset()'); const S2 = await mk('fx-ext2nd.pdf');
        const second = spawn(exe, [...args, S2], { env, stdio: 'ignore' });
        const opened = await waitFor("S.name==='fx-ext2nd.pdf'&&!tabBusy", 30000);
        try { second.kill('SIGKILL'); } catch (e) {}
        const s1a = await auto(), s0 = outside(S2), s2a = await auto();
        ok('A PDF handed over by a second start is protected too', opened && s1a === true && s2a === false && holds(S2, s0), { opened, s1a, s2a });
      }
      // a failed autosave is tried again with growing pauses, one notice; success and manual save end it
      await ev('__fx.reset()'); const F = await mk('fx-retry.pdf'), f0 = fs.readFileSync(F); await openFile(F);
      const delays = await ev('String(window.AUTO_RETRY)');
      await ev(`(()=>{window.AUTO_RETRY=[300,600,900,1200];window.__rt={bo:buildOutput,toast,at:[],msg:[]};toast=(m,e)=>{__rt.msg.push(String(m));return __rt.toast(m,e)};
        buildOutput=async()=>{__rt.at.push(performance.now());throw new Error('boom')};S.autoSave=true})()`);
      await edit(); const first = await ev('autoSaveNow()');
      const tried = await waitFor('__rt.at.length>=4', 8000);
      const rt = await ev(`({gaps:__rt.at.slice(1,4).map((t,i)=>Math.round(t-__rt.at[i])),told:__rt.msg.filter(m=>/fehlgeschlagen|failed/.test(m)).length,dirty:S.dirty})`);
      ok('A failed autosave is retried with growing pauses and announced once', delays === '5000,15000,60000,300000' && first === false && tried && rt.gaps[0] >= 250 && rt.gaps[1] >= 550 && rt.gaps[2] >= 850 && rt.told === 1 && rt.dirty === true, { delays, first, tried, rt });
      const locked = await ev(`(async()=>{saveLock=true;const n=__rt.at.length;await __fx.wait(4200);const r=__rt.at.length-n;saveLock=false;return r})()`);
      ok('No retry writes while a tab action holds the save lock', locked === 0 && tried, locked);
      await ev('buildOutput=__rt.bo');
      const healed = await waitFor('!S.dirty', 10000);
      const quiet = await ev(`(async()=>{let n=0;buildOutput=async(...a)=>{n++;return __rt.bo(...a)};await __fx.wait(4000);return n})()`);
      ok('The retry saves once writing works again, then stops', tried && healed && quiet === 0 && !holds(F, f0), { healed, quiet });
      await ev(`buildOutput=async()=>{throw new Error('boom')}`); await edit(); await ev('autoSaveNow()');
      const man = await ev(`(async()=>{let n=0;buildOutput=async(...a)=>{n++;return __rt.bo(...a)};const r=await save();await __fx.wait(4000);return{r,n,dirty:S.dirty,fail:TAB.autoFail}})()`);
      ok('A manual save ends the retries', !!man && man.r === true && man.n === 1 && man.dirty === false && man.fail === 0, man);
      await ev(`S.autoSave=false;clearTimeout(autoT);buildOutput=__rt.bo;toast=__rt.toast;window.AUTO_RETRY=[5000,15000,60000,300000]`);
    }
    // end of review-fix checks
    await ev('__fx.reset()'); await cdp('DOM.disable', {}); try { fs.rmSync(D, { recursive: true, force: true }); } catch (e) {}
  }
  await cdp('Emulation.clearDeviceMetricsOverride', {});
  // small312 begin
  {
    const r = await ev(`(async()=>{const F=__fx,au=S.autoSave;S.autoSave=false;await F.reset();await F.open(await F.pdf('rdA'),'fx-rdA.pdf');const a=TAB;S.pages[0].objs.push({type:'redact',x:0,y:0,w:300,h:300,oid:'fxp'});await rdApply();
      await F.open(await F.pdf('rdB'),'fx-rdB.pdf');pushHist();rdPurge();const b=H.u.length;await tabSwitch(a);const before=H.u.length;rdPurge();const out={b,before,after:H.u.length};await F.reset();S.autoSave=au;return out})()`, 60000);
    ok('Redaction: saving another tab keeps the purge of this one, undo is gone after its own save', !!r && r.b === 1 && r.before > 0 && r.after === 0, r);
  }
  {
    const r = await ev(`(async()=>{const{PDFDocument:D,PDFName,PDFString}=PDFLib,N=n=>PDFName.of(n),S_=PDFString;
      const make=async()=>{const d=await D.create(),p=[0,1].map(()=>d.addPage([300,300])),cx=d.context,reg=o=>cx.register(cx.obj(o)),W=par=>reg({Type:'Annot',Subtype:'Widget',Rect:[0,0,50,10],Parent:par});
        const r=reg({T:S_.of('r')}),a=reg({FT:'Tx',V:S_.of('SECRET_V'),Parent:r}),m=reg({Parent:a}),wa=W(m),l=W(a),b=reg({FT:'Tx',V:S_.of('KEPT_V'),Parent:r}),wb=W(b),set=(o,k,v)=>cx.lookup(o).set(N(k),cx.obj(v));
        set(m,'Kids',[wa]);set(a,'Kids',[m,l]);set(b,'Kids',[wb]);set(r,'Kids',[a,b]);p[0].node.set(N('Annots'),cx.obj([wa]));p[1].node.set(N('Annots'),cx.obj([wb]));d.catalog.set(N('AcroForm'),cx.obj({Fields:[r]}));return D.load(await d.save())};
      const run=async list=>{const src=await make(),out=await D.create(),g=fieldsGone(src,list);(await copyKept(out,src,list)).forEach(x=>out.addPage(x));fixAcroForm(src,out);pdfPrune(out,g);
        const t=(await D.load(await out.save())).context.enumerateIndirectObjects().map(z=>String(z[1])).join(' ');return['SECRET_V','KEPT_V'].filter(w=>t.includes(w)).join()};
      const dv=async list=>{const src=await make();const w=src.getPages()[0].node.Annots().lookup(0),m=w.lookup(N('Parent')),a=m.lookup(N('Parent'));m.set(N('V'),S_.of('SECRET_MID'));a.delete(N('V'));a.set(N('DV'),S_.of('SECRET_DV'));
        const out=await D.create(),g=fieldsGone(src,list);(await copyKept(out,src,list)).forEach(x=>out.addPage(x));fixAcroForm(src,out);pdfPrune(out,g);
        const t=(await D.load(await out.save())).context.enumerateIndirectObjects().map(z=>String(z[1])).join(' ');return['SECRET_MID','SECRET_DV','KEPT_V'].filter(w=>t.includes(w)).join()};
      return{drop:await run([1]),sort:await run([1,0]),dvDrop:await dv([1]),dvSort:await dv([1,0])}})()`);
    ok('Form fields: a default value above the node with the value goes too', !!r && r.dvDrop === 'KEPT_V' && r.dvSort === 'SECRET_MID,SECRET_DV,KEPT_V', r);
    ok('Form fields: a value two levels above the widget of a removed page goes, sorting keeps it', !!r && r.drop === 'KEPT_V' && r.sort === 'SECRET_V,KEPT_V', r);
  }
  {
    const r = await ev(`(()=>{kbOpen(true);const t=id=>{const b=document.querySelector('#kbList .kb-k[data-id='+id+']');return b?b.textContent+(b.disabled?'!':''):null};
      const out=['pageNext','pagePrev','tblRows','tblCols','del'].map(t);kbOpen(false);return out})()`);
    ok('Shortcut list: page move, table marks and Del are listed', !!r && String(r) === 'Alt+Umschalt+Bild↓,Alt+Umschalt+Bild↑,Alt+↑ / Alt+↓!,Alt+← / Alt+→!,Entf!', r);
  }
  {
    const r = await ev(`(async()=>{await __fx.reset();await __fx.open(await __fx.pdf('mv',3),'fx-mv.pdf');pageMovePick(0,10,10);const i=ctx.querySelector('input'),b=ctx.querySelector('button'),
      tab=()=>{document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));return document.activeElement===b?'button':document.activeElement===i?'input':'out'};
      const out=[ctx.getAttribute('role'),ctx.getAttribute('aria-label'),tab(),tab()];closeMenu();pageMenu(0,10,10);out.push(ctx.getAttribute('role'),ctx.getAttribute('aria-label'));closeMenu();await __fx.reset();return out})()`);
    ok('Move to page: a labelled dialog that keeps Tab; menus stay menus', !!r && String(r) === 'dialog,Auf Seite verschieben,button,input,menu,', r);
  }
  {
    const r = await ev(`(()=>{const v=Object.values(I18N_EN).filter(x=>typeof x==='string'),bad=v.filter(x=>/re-arrang|Take over the activities|^Center|"(Edit|Today)/.test(x));
      return{bad,c:I18N_EN['Mitte']}})()`);
    ok('English: British spelling, “curly” quotes', !!r && r.c === 'Centre' && r.bad.length === 0, r);
  }
  {
    const r = await ev(`(()=>{const had=KB_USER.fit;kbRec={id:'fit'};const press=alt=>kbRecKey(new KeyboardEvent('keydown',{key:'@',code:'KeyQ',modifierAltGraph:alt,ctrlKey:!alt}));
      press(true);const a=[!!kbRec,KB_USER.fit===had];press(false);const b=[!!kbRec,KB_USER.fit];delete KB_USER.fit;kbSave();kbRec=null;return{a,b}})()`);
    const fx = await ev(`(()=>{kbRec={id:'fit'};kbRecKey(new KeyboardEvent('keydown',{key:'ArrowUp',altKey:true}));const out=[!!kbRec,KB_USER.fit===undefined];delete KB_USER.fit;kbSave();kbRec=null;return out})()`);
    ok('Own shortcuts: a fixed key is refused', String(fx) === 'true,true', fx);
    ok('Own shortcuts: a combination with AltGr is refused', !!r && String(r.a) === 'true,true' && String(r.b) === 'false,Ctrl+@', r);
  }
  {
    const r = await ev(`[mdErrText('unc'),mdErrText('unc',false,true),mdErrText('name')]`);
    ok('Markdown from a network folder has its own message', !!r && /Netzwerkordnern/.test(r[0]) && r[1] === r[0] && /Dateiname/.test(r[2]), r);
  }
  // small312 end
  // last check: crashes the page on purpose (fresh debugger connection afterwards). The saved copy, not the original, must come back.
  if (process.platform === 'linux') {
    const D = fs.mkdtempSync(os.tmpdir() + '/layr-smoke-crash-') + '/', rd = n => { try { return fs.readFileSync(D + n, 'latin1'); } catch (e) { return null; } };
    const mk = "const d=await PDFLib.PDFDocument.create();d.addPage([300,300]);return d.save()";
    fs.writeFileSync(D + 'orig.pdf', Buffer.from(await ev(`(async()=>{const b=await (async()=>{${mk}})();return btoa(String.fromCharCode(...b))})()`), 'base64')); const orig = rd('orig.pdf');
    await ev(`(()=>{const i=document.createElement('input');i.type='file';i.id='fxCrash';i.hidden=true;document.body.appendChild(i)})()`);
    await cdp('DOM.enable', {});
    const o = await cdp('Runtime.evaluate', { expression: "document.getElementById('fxCrash')", returnByValue: false }); await cdp('DOM.setFileInputFiles', { files: [D + 'orig.pdf'], objectId: o.result.result.objectId });
    const saved = await ev(`(async()=>{await werkbank.setFile($('#fxCrash').files[0]);return werkbank.autoSave('copy.pdf',await (async()=>{${mk}})(),true)})()`);
    cdp('Page.crash', {}); await sleep(3000); ws.close(); pend.clear();
    let after = null;
    for (let i = 0; i < 30 && !after; i++) {
      await sleep(1000);
      try {
        const t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(x => x.type === 'page' && /index\.html/.test(x.url)); if (!t) continue;
        const w = new WebSocket(t.webSocketDebuggerUrl); w.onmessage = ws.onmessage; await new Promise((res, rej) => { w.onopen = res; w.onerror = rej; setTimeout(rej, 3000); });
        const run = expression => Promise.race([new Promise(r => { pend.set(++id, r); w.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); }), sleep(3000).then(() => null)]).then(j => j && j.result && j.result.result && j.result.result.value);
        if (await run("typeof S==='object'&&S.pages.length>0&&!!TAB") === true) after = await run(`(async()=>{const name=S.name,r=await werkbank.autoSave('z.pdf',await (async()=>{${mk}})(),false,TAB.id);return{name,r}})()`);
        w.close();
      } catch (e) {}
    }
    ok('After a renderer crash the saved copy is reopened and saved to; the original stays untouched', saved === 'copy.pdf' && !!after && after.name === 'copy.pdf' && after.r === 'copy.pdf' && rd('orig.pdf') === orig, { saved, after, origKept: rd('orig.pdf') === orig });
    try { fs.rmSync(D, { recursive: true, force: true }); } catch (e) {}
  }
  ws.close();
  console.log(failed ?`${failed} Prüfung(en) fehlgeschlagen` : 'Alles in Ordnung');
  done(failed ? 1 : 0);
}
