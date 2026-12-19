// Regression fingerprint for Layr's rendering and docking geometry.
//   node build/fingerprint.mjs <layr-executable> write <out.json>   record a fingerprint
//   node build/fingerprint.mjs <layr-executable> check <ref.json>   compare the current build with a reference
// <layr-executable> is the Layr binary or any wrapper that starts it (e.g. a script exec'ing electron with the app path).
// Run from the repo root. On Linux without a display start Xvfb first (xvfb-run or Xvfb :98 + DISPLAY=:98).
// Sections:
//   px  : SHA-256 of the pixels of EVERY built-in symbol (SYM registry) drawn at 2 fixed sizes, fixed colours, no label
//   geo : rounded (4 decimals) numbers of the docking/placement geometry on fixed scenes: template boxes (orgBBox, orgFit,
//         insertOrgTemplate), table grid, dock anchors of tables and symbols, pickAnchor, orgRelink of linked boxes, tblFit
// Output is independent of clock, window size and zoom (fixed viewport override, S.zoom pinned). Own debug port 9340
// (smoke-test.mjs uses 9339). Reference for a release: check out the shipped release commit and run `write` there.
// Current reference: build/fingerprint-ref-3.10.0-main.json, written from 5ffaacc (merge of feature/3.10 = shipped 3.10.0; local tag v3.10.0 pointed to a version-bump commit and is wrong).
// Exit codes: 0 ok, 1 differences or error, 2 usage.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const [exe, mode, file] = process.argv.slice(2);
if (!exe || !fs.existsSync(exe) || !['write', 'check'].includes(mode) || !file) {
  console.error('usage: node build/fingerprint.mjs <layr-executable> write|check <file.json>'); process.exit(2);
}
if (mode === 'check' && !fs.existsSync(file)) { console.error('reference missing: ' + file); process.exit(2); }
const PORT = 9340;
const args = [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1'];
if (process.platform === 'linux') args.push('--no-sandbox');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none' };
const profile = process.platform === 'linux' ? fs.mkdtempSync(os.tmpdir() + '/layr-fp-') : null;
if (profile) env.XDG_CONFIG_HOME = profile;
if (await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false)) { console.error(`port ${PORT} is already in use (stale Layr?)`); process.exit(1); }
const proc = spawn(exe, args, { env, stdio: 'ignore', detached: process.platform !== 'win32' }); // own process group so all Electron children can be stopped
const sleep = ms => new Promise(r => setTimeout(r, ms));
// The launcher pid exits right after Electron re-parents itself into its own process group, so killing the pid/group misses the app:
// close it through the debug port (Browser.close), wait until the port is free, kill launcher/group only as a fallback.
const done = async code => {
  setTimeout(() => process.exit(code), 20000).unref(); // hard cap if cleanup hangs
  try { const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1000) })).json(); const w = new WebSocket(v.webSocketDebuggerUrl); await new Promise((res, rej) => { w.onopen = res; w.onerror = rej; setTimeout(rej, 3000); }); w.send(JSON.stringify({ id: 1, method: 'Browser.close' })); } catch (e) {}
  for (let i = 0; i < 100 && await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false); i++) await sleep(100);
  try { process.platform === 'win32' ? proc.kill() : process.kill(-proc.pid, 'SIGKILL'); } catch (e) {} if (profile) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} } process.exit(code); };
setTimeout(() => { console.error('timeout'); done(1); }, 300000);

// Runs inside the page. Returns { px:{id:hash}, geo:{name:number|string} }
const PAGE = `(async()=>{
const R=v=>typeof v==='number'?(Math.round(v*1e4)/1e4)+0:v, geo={}, px={};
const put=(k,v)=>{geo[k]=R(v)};
const putBox=(k,b)=>{put(k+'.x',b.x);put(k+'.y',b.y);put(k+'.w',b.w);put(k+'.h',b.h)};
const hex=buf=>[...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');
// ---- px: every symbol at two sizes
const ids=Object.keys(SYM).sort();
for(const id of ids){const s=SYM[id];
  for(const[tag,w,h]of[['n',s.w,s.h],['m',Math.round(s.w*1.7),Math.round(s.h*.6)]]){
    try{const cv=document.createElement('canvas');cv.width=Math.ceil(w)+20;cv.height=Math.ceil(h)+20;const c=cv.getContext('2d',{willReadFrequently:true});
      c.fillStyle='#fff';c.fillRect(0,0,cv.width,cv.height);c.strokeStyle='#1b2a3a';c.fillStyle='#1b2a3a';c.lineWidth=1.5;c.lineJoin='round';c.lineCap='round';
      s.draw(c,{type:'sym',sym:id,color:'#1b2a3a',lw:1.5,fill:'white',fs:11,label:'',dash:false},10,10,w,h);
      px[id+'@'+tag]=hex(await crypto.subtle.digest('SHA-256',c.getImageData(0,0,cv.width,cv.height).data))}
    catch(e){px[id+'@'+tag]='ERR '+e.message}}}
// ---- geo: templates (pure geometry)
const TPL=[...ORG_TPL,...NET_TPL];
for(const t of TPL){const raw=t.b();putBox('tpl.'+t.k+'.raw',orgBBox(raw));put('tpl.'+t.k+'.n',raw.length);
  const fit=orgFit(t.b(),{w:595,h:842},0,t.max);putBox('tpl.'+t.k+'.fit',orgBBox(fit));
  let sum=0,ls=0;for(const o of fit){if(o.type==='sym')sum+=o.x+2*o.y+3*o.w+5*o.h+7*o.fs+11*o.lw;else if(o.type==='line')ls+=o.x1+2*o.y1+3*o.x2+5*o.y2}
  put('tpl.'+t.k+'.symsum',sum);put('tpl.'+t.k+'.linesum',ls)}
// ---- geo: insertOrgTemplate on a real page, fixed positions
S.autoSave=false;
await openPdf(await(async()=>{const d=await PDFLib.PDFDocument.create();d.addPage([595,842]);return d.save()})(),'fp.pdf');
for(let k=0;k<40&&!(S.pages.length&&S.pages[0].el);k++)await new Promise(r=>setTimeout(r,100));
S.zoom=1;const P=S.pages[0];put('page.w',P.w);put('page.h',P.h);
for(const t of TPL){for(const[tag,at]of[['c',{i:0,x:300,y:400}],['tl',{i:0,x:40,y:60,tl:true,sc:.8}]]){
  P.objs=[];insertOrgTemplate(t.k,{...at});const sy=P.objs.filter(o=>o.type==='sym');
  putBox('ins.'+t.k+'.'+tag,orgBBox(P.objs));let ls=0;for(const o of P.objs)if(o.type==='line')ls+=o.x1+2*o.y1+3*o.x2+5*o.y2;put('ins.'+t.k+'.'+tag+'.linesum',ls)}}
P.objs=[];
// ---- geo: table grid and dock anchors
const mkT=(x,y,rows,cols,w,h,cw,rh)=>{const t=newTable(x,y,rows,cols);t.w=w;t.h=h;if(cw)t.cw=cw;if(rh)t.rh=rh;t.color='#1b1f24';return t};
const T1=mkT(50,60,3,4,240,90,[.1,.4,.3,.2],[.5,.3,.2]);T1.oid='tT1';
for(const[i,v]of tblCols(T1).entries())put('tbl1.col'+i,v);for(const[i,v]of tblRows(T1).entries())put('tbl1.row'+i,v);
put('tbl1.cell.a',String(tblCell(T1,100,70)));put('tbl1.cell.b',String(tblCell(T1,289,149)));put('tbl1.cell.c',String(tblCell(T1,10,10)));
put('tbl1.border.c',String(tblBorderAt(T1,98,100,4)));put('tbl1.border.r',String(tblBorderAt(T1,150,119,4)));
const T2=mkT(10,10,2,2,30,30);T2.oid='tT2'; // short sides: some fixed points hidden
const anchors=(k,o)=>{const ids=dockIds(o);put(k+'.ids',ids.join(','));for(const id of ids){const p=orgAnchor(o,id);put(k+'.'+id+'.x',p[0]);put(k+'.'+id+'.y',p[1])}for(const f of[.2,.8]){const p=orgAnchor(o,'r',f);put(k+'.r@'+f+'.y',p[1])}};
anchors('anc.tbl1',T1);anchors('anc.tbl2',T2);
const symO=(s,x,y,w,h,extra)=>({type:'sym',sym:s,x,y,w,h,color:'#1b2a3a',lw:1.2,fill:'white',fs:11,label:'',dash:false,oid:'o_'+s,...extra});
const SA=['server','f_circle','decision','f_hex','cloud','org_unit','switch','router','f_tri','f_star5','cyl','db','user','pc'].filter(s=>SYM[s]);
for(const s of SA)anchors('anc.sym.'+s,symO(s,100,100,SYM[s].w,SYM[s].h));
anchors('anc.sym.neg',symO('f_hex',300,200,-80,-50));
anchors('anc.sym.below',symO('switch',100,100,SYM.switch.w,SYM.switch.h,{label:'Switch'}));
// ---- geo: pickAnchor on table and a server box
S.zoom=1;{const probes=[[50,60],[50,105],[170,60],[170,150],[290,105],[110,60],[230,150],[171,100],[300,300]];
  probes.forEach(([x,y],i)=>put('pick.tbl1.'+i,pickAnchor(T1,x,y)));
  const sv=symO('server',100,100,SYM.server.w,SYM.server.h);probes.forEach(([x,y],i)=>put('pick.srv.'+i,pickAnchor(sv,x+60,y+40)))}
// ---- geo: links between a table and symbols docked on each side (orgRelink)
const lineO=(a,b,ta,tb,el)=>({type:'line',x1:0,y1:0,x2:0,y2:0,color:'#000',lw:1,dash:false,elbow:el||false,start:'none',end:'none',link:{a:a.oid,b:b.oid,ta,tb}});
const scene=(name,boxes,lines)=>{const PP={objs:[...boxes,...lines]};orgRelink(PP);lines.forEach((l,i)=>{put(name+'.l'+i+'.x1',l.x1);put(name+'.l'+i+'.y1',l.y1);put(name+'.l'+i+'.x2',l.x2);put(name+'.l'+i+'.y2',l.y2);put(name+'.l'+i+'.dir',String(l.elbowDir))})};
const W=SYM.server.w,H=SYM.server.h,TB=()=>{const t=mkT(200,200,3,3,200,90);t.oid='tTB';return t};
{const sides={r:[460,215],l:[60,215],t:[260,60],b:[260,380]};
 for(const[sd,[x,y]]of Object.entries(sides)){const t=TB(),s=symO('server',x,y,W,H,{oid:'sv_'+sd});const o=sd==='r'||sd==='b';
   scene('lnk.auto.'+sd,[t,s],[lineO(t,s,'auto','auto'),lineO(s,t,'auto','auto')]);
   scene('lnk.fix.'+sd,[t,s],[lineO(t,s,sd+'1',o?'l2':'r2'),lineO(t,s,sd+'3','auto')]);
   scene('lnk.ang.'+sd,[t,s],[lineO(t,s,'a45','a225')])}
 const t=TB(),ss=[0,1,2].map(k=>symO('switch',150+k*100,20+k*10,SYM.switch.w,SYM.switch.h,{oid:'sw'+k}));
 scene('lnk.fan3',[t,...ss],ss.map(s=>lineO(t,s,'auto','auto')));
 const c=symO('cloud',250,30,SYM.cloud.w,SYM.cloud.h,{oid:'cl'}),d=symO('decision',20,400,SYM.decision.w,SYM.decision.h,{oid:'dc'});
 scene('lnk.mixed',[c,d,t],[lineO(c,d,'auto','auto'),lineO(c,t,'a90','t2'),lineO(d,t,'a0','l1')])}
// ---- geo: tblFit (text measuring, pinned by FONT and fixed sizes)
{const t=mkT(30,30,2,3,150,40);t.oid='tF';t.cells=[['Alpha','Beta','Gamma'],['1','22','333']];t.fs=11;let g;try{g=tblFit(t)}catch(e){g='ERR'}put('fit.grew',String(g));putBox('fit.box',t);t.rh.forEach((v,i)=>put('fit.rh'+i,v));t.cw.forEach((v,i)=>put('fit.cw'+i,v))}
P.objs=[];
return JSON.stringify({symbols:ids.length,px,geo,font:FONT})})()`;

let target = null;
for (let i = 0; i < 90 && !target; i++) {
  await sleep(1000);
  try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); target = l.find(t => t.type === 'page' && /index\.html/.test(t.url)) || null; } catch (e) {}
}
if (!target) { console.error('Layr did not start'); await done(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl); let id = 0; const pend = new Map();
ws.onmessage = m => { const j = JSON.parse(m.data); const r = pend.get(j.id); if (r) { pend.delete(j.id); r(j); } };
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
const send = (method, params) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async expr => {
  const j = await Promise.race([send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }), sleep(240000).then(() => ({ timeout: true }))]);
  if (j.timeout) throw new Error('page timeout');
  if (j.result && j.result.exceptionDetails) throw new Error((j.result.exceptionDetails.exception || {}).description || j.result.exceptionDetails.text);
  return j.result.result.value;
};
let out;
try {
  for (let i = 0; i < 60; i++) { if (await ev("typeof S==='object'&&typeof openPdf==='function'&&typeof PDFLib==='object'&&typeof SYM==='object'") === true) break; await sleep(500); }
  await send('Emulation.setDeviceMetricsOverride', { width: 1438, height: 900, deviceScaleFactor: 1, mobile: false });
  await ev("localStorage.setItem('pdfwerkbank:autosave','0')");
  out = JSON.parse(await ev(PAGE));
} catch (e) { console.error('error: ' + e.message); await done(1); }
const pxN = Object.keys(out.px).length, geoN = Object.keys(out.geo).length;
console.log(`symbols=${out.symbols} px-hashes=${pxN} geo-values=${geoN}`);
if (mode === 'write') {
  fs.writeFileSync(file, JSON.stringify(out, null, 0).replace(/,"(px|geo)":/g, ',\n"$1":') + '\n');
  console.log('written ' + file); await done(0);
} else {
  const ref = JSON.parse(fs.readFileSync(file, 'utf8')); const diffs = [];
  const cmp = (sec, a, b) => { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!(k in a)) diffs.push(`${sec} ${k}: only in new (${b[k]})`); else if (!(k in b)) diffs.push(`${sec} ${k}: missing in new (was ${a[k]})`); else if (a[k] !== b[k]) diffs.push(`${sec} ${k}: ${a[k]} -> ${b[k]}`); };
  cmp('px', ref.px, out.px); cmp('geo', ref.geo, out.geo);
  const pxd = diffs.filter(d => d.startsWith('px')).length, geod = diffs.length - pxd;
  console.log(geod ? `GEO DIFFERENT (${geod} of ${geoN})` : `IDENTICAL values=${geoN}`);
  console.log(pxd ? `PX-FP DIFFERENT (${pxd} of ${pxN} hashes)` : `PX-FP MATCH (${out.symbols} symbols)`);
  diffs.forEach(d => console.log('  ' + d));
  await done(diffs.length ? 1 : 0);
}
