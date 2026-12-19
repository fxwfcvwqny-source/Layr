// Render benchmark (page rendering, canvas size, thumbnails, redraw with many objects).
// Starts Layr like the smoke test (remote control on 127.0.0.1 only, fresh profile), builds its test documents
// in memory with pdf-lib (nothing is written to disk, nothing is sent anywhere) and prints median and spread.
// Usage: node build/bench-render.mjs <path to Layr executable> [--runs N] [--only a,b] [--profile [scenario]] [--json file]
// Scenarios: open200, sweep200, zoom200, big, thumbs200, objs5000; roundtrip (only with --only roundtrip: prints hashes of the saved file, not timings)
// Run it alone (never in parallel with smoke or fingerprint): DISPLAY=:97 env -u NODE_OPTIONS flock /tmp/layr-electron.lock node build/bench-render.mjs <exe>
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const argv = process.argv.slice(2);
const exe = argv[0];
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const opt = k => { const i = argv.indexOf('--' + k); return i < 0 ? null : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const RUNS = +opt('runs') || 5;
const ONLY = opt('only') ? String(opt('only')).split(',') : null;
const PROFILE = opt('profile') ? (typeof opt('profile') === 'string' ? opt('profile') : 'open200') : null;
const JSON_OUT = typeof opt('json') === 'string' ? opt('json') : null;
const PORT = +process.env.BENCH_PORT || 9347;
const args = [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1'];
if (process.platform === 'linux') args.push('--no-sandbox');
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-bench-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile };
const proc = spawn(exe, args, { env, stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const done = code => { try { proc.kill(); } catch (e) {} setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} process.exit(code); }, 500); };
setTimeout(() => { console.error('Zeitüberschreitung'); done(1); }, 3300000);

// RSS (MB) of the app's process tree (browser, gpu, renderer, workers)
function rssMB() {
  try {
    const ps = spawnSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).stdout.trim().split('\n').map(l => l.trim().split(/\s+/).map(Number));
    const kids = new Map(); for (const [p, pp, r] of ps) { if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push([p, r]); }
    let sum = 0; const walk = p => { for (const [c, r] of kids.get(p) || []) { sum += r; walk(c); } };
    const me = ps.find(x => x[0] === proc.pid); if (me) sum += me[2]; walk(proc.pid);
    return sum / 1024;
  } catch (e) { return -1; }
}
const med = a => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
const fmt = x => Number.isFinite(x) ? (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2)) : 'n/a';

let target = null;
for (let i = 0; i < 90 && !target; i++) {
  await sleep(1000);
  try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); target = l.find(t => t.type === 'page' && /index\.html/.test(t.url)) || null; } catch (e) {}
}
if (!target) { console.error('Layr startet nicht'); done(1); }
else {
  const ws = new WebSocket(target.webSocketDebuggerUrl); let id = 0; const pend = new Map();
  ws.onmessage = m => { const j = JSON.parse(m.data); const r = pend.get(j.id); if (r) { pend.delete(j.id); r(j); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const cdp = (method, params) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr, timeout = 240000) => {
    const j = await Promise.race([new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }), sleep(timeout).then(() => ({ timeout: true }))]);
    if (j.timeout) return { error: 'timeout' };
    if (j.result && j.result.exceptionDetails) return { error: (j.result.exceptionDetails.exception || {}).description || j.result.exceptionDetails.text };
    return j.result && j.result.result ? j.result.result.value : undefined;
  };
  for (let i = 0; i < 30; i++) { if (await ev("typeof S==='object'&&typeof openPdf==='function'&&typeof PDFLib==='object'") === true) break; await sleep(500); }
  await ev("document.getElementById('langDlg').hidden=true;localStorage.setItem('pdfwerkbank:autosave','0');S.autoSave=false");
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Performance.enable', {});
  const taskMs = async () => { const r = await cdp('Performance.getMetrics', {}); const m = (r.result && r.result.metrics || []).find(x => x.name === 'TaskDuration'); return m ? m.value * 1000 : 0; };

  // ---- helpers inside the page ----
  const setup = await ev(`(()=>{
    const B=window.__B={};
    B.raf=()=>new Promise(r=>requestAnimationFrame(r));
    B.rdy=P=>!!(P&&P.pdf&&P.ink&&P.ink.width>350&&Math.abs(P.pdf.width-P.ink.width)<=1);
    B.vis=P=>{if(!P.el)return false;const r=P.el.getBoundingClientRect(),v=viewer.getBoundingClientRect();return r.bottom>v.top&&r.top<v.bottom};
    B.visIdx=()=>S.pages.map((P,i)=>B.vis(P)?i:-1).filter(i=>i>=0);
    B.allVis=()=>{const v=B.visIdx();return v.length>0&&v.every(i=>B.rdy(S.pages[i]))};
    B.rdyCount=()=>S.pages.reduce((n,P)=>n+(B.rdy(P)?1:0),0);
    B.waitVis=async(t0,max=180000)=>{while(performance.now()-t0<max){if(B.allVis())return performance.now()-t0;await B.raf()}return -1};
    B.canvas=()=>{let b=0,n=0;for(const c of document.querySelectorAll('canvas')){b+=c.width*c.height*4;n++}return{mb:b/1048576,n}};
    B.heap=()=>performance.memory?performance.memory.usedJSHeapSize/1048576:-1;
    B.docs={};
    B.gen=async kind=>{if(B.docs[kind])return B.docs[kind];const{PDFDocument,StandardFonts,rgb}=PDFLib,d=await PDFDocument.create(),f=await d.embedFont(StandardFonts.Helvetica);
      const mk=(w,h,lines,step,fs,tag)=>{const p=d.addPage([w,h]);p.drawText(tag,{x:40,y:h-60,size:fs*2,font:f});for(let i=0;i<lines;i++){p.drawText('Router 10.0.'+(i%250)+'.1 line '+i+' lorem ipsum dolor sit amet consectetur',{x:40,y:h-100-i*step,size:fs,font:f});if(i%7===0)p.drawRectangle({x:30,y:h-104-i*step,width:w-60,height:fs+4,borderColor:rgb(.6,.6,.7),borderWidth:.5})}for(let i=0;i<30;i++)p.drawLine({start:{x:40+i*8,y:60},end:{x:w-40-i*8,y:h-200},thickness:.4,color:rgb(.3,.3,.8)})};
      if(kind==='mid')for(let i=0;i<30;i++)mk(595,842,55,13,10,'Page '+(i+1));
      else if(kind==='many')for(let i=0;i<200;i++)mk(595,842,55,13,10,'Page '+(i+1));
      else if(kind==='big')mk(2384,3370,230,13*4,36,'A0 poster');
      else mk(595,842,55,13,10,'Page 1');
      return B.docs[kind]=await d.save()};
    B.open=async kind=>{const bytes=await B.gen(kind);const t0=performance.now();await openPdf(bytes,'bench-'+kind+'.pdf');return t0};
    B.objs=n=>{const o=[];let s=12345;const rnd=()=>(s=(s*1103515245+12345)&0x7fffffff)/0x7fffffff;
      for(let i=0;i<n;i++){const t=i%5,x=rnd()*480,y=rnd()*740,c='#'+((rnd()*0xffffff)|0).toString(16).padStart(6,'0');
        if(t===0||t===1)o.push({type:'rect',x,y,w:10+rnd()*80,h:8+rnd()*40,color:c,lw:1,fill:t?'none':'#ffe9a8',oid:'b'+i});
        else if(t===2)o.push({type:'line',x1:x,y1:y,x2:x+rnd()*90,y2:y+rnd()*50,color:c,lw:1.2,dash:false,elbow:false,start:'none',end:'none',oid:'b'+i});
        else if(t===3)o.push({type:'text',x,y,text:'Obj '+i,fs:10,color:c,orient:'h',bold:false,underline:false,lw:0,oid:'b'+i});
        else{const pts=[];let px=x,py=y;for(let k=0;k<20;k++){px+=rnd()*6-2;py+=rnd()*6-3;pts.push([px,py])}o.push({type:'pen',pts,color:c,lw:1.5,alpha:1,oid:'b'+i})}}
      return o};
    return true})()`);
  if (setup !== true) { console.error('Setup fehlgeschlagen', setup); done(1); }

  // wait until the main thread and the visible/ready page count are quiet (two windows in a row); returns total main-thread ms since t0Task
  const settle = async (t0Task) => {
    let q = 0, last = await taskMs(), lastN = await ev('__B.rdyCount()');
    for (let k = 0; k < 400 && q < 2; k++) { await sleep(750); const t = await taskMs(), n = await ev('__B.rdyCount()'); q = (t - last < 8 && n === lastN) ? q + 1 : 0; last = t; lastN = n; }
    return last - t0Task;
  };
  const snapMem = async () => { const c = await ev('__B.canvas()'); return { canvasMB: c.mb, canvasN: c.n, rssMB: rssMB(), heapMB: await ev('__B.heap()') }; };

  const S_ = {};
  S_.open200 = async () => {
    const bytesReady = await ev('__B.gen("many").then(b=>b.length)'); if (!(bytesReady > 0)) throw new Error('gen');
    const T0 = await taskMs();
    const r = await ev(`(async()=>{const t0=performance.now();await openPdf(await __B.gen('many'),'bench.pdf');const tOpen=performance.now()-t0;const tFirst=await __B.waitVis(t0);return{tOpen,tFirst}})()`);
    if (r.error) throw new Error(r.error);
    const busy = await settle(T0); const m = await snapMem();
    return { tOpen: r.tOpen, tFirst: r.tFirst, busyMs: busy, readyPages: await ev('__B.rdyCount()'), ...m };
  };
  S_.sweep200 = async () => {
    await ev('__B.open("many")'); await ev('__B.waitVis(performance.now())'); await settle(await taskMs());
    const T0 = await taskMs();
    const r = await ev(`(async()=>{viewer.scrollTop=0;await __B.raf();const max=viewer.scrollHeight-viewer.clientHeight,dts=[];let blank=0,frames=0,prev=performance.now();
      while(viewer.scrollTop<max-1){viewer.scrollTop=Math.min(max,viewer.scrollTop+400);const now=await new Promise(r=>requestAnimationFrame(r));dts.push(now-prev);prev=now;frames++;if(!__B.allVis())blank++}
      const tEnd=performance.now(),tSettle=await __B.waitVis(tEnd);dts.sort((a,b)=>a-b);const q=p=>dts[Math.min(dts.length-1,Math.floor(p*dts.length))];
      return{frames,p50:q(.5),p95:q(.95),max:dts[dts.length-1],slow:dts.filter(x=>x>34).length,blank,tSettle,sweepMs:tEnd-(tEnd-dts.reduce((a,b)=>a+b,0))}})()`);
    if (r.error) throw new Error(r.error);
    const busy = await settle(T0); const m = await snapMem();
    return { frameP50: r.p50, frameP95: r.p95, frameMax: r.max, slowFrames: r.slow, blankFrames: r.blank, blankPct: 100 * r.blank / r.frames, tSettle: r.tSettle, busyMs: busy, ...m };
  };
  S_.zoom200 = async () => {
    await ev('__B.open("many")'); await ev('__B.waitVis(performance.now())'); await settle(await taskMs());
    await ev('viewer.scrollTop=viewer.scrollHeight*0.4');await sleep(300);await settle(await taskMs());
    const out = {}; const T0 = await taskMs();
    for (const z of [0.8, 2.5]) {
      const r = await ev(`(async()=>{const t0=performance.now();zoomTo(${z});const tSync=performance.now()-t0;const t=await __B.waitVis(t0);return{tSync,t}})()`);
      if (r.error) throw new Error(r.error);
      out['tSync_' + z] = r.tSync; out['tReady_' + z] = r.t;
    }
    out.busyMs = await settle(T0); Object.assign(out, await snapMem()); return out;
  };
  S_.big = async () => {
    const out = {};
    const r = await ev(`(async()=>{const t0=await __B.open('big');const tOpen=performance.now()-t0;const tFirst=await __B.waitVis(t0);return{tOpen,tFirst}})()`);
    if (r.error) throw new Error(r.error); out.tOpen = r.tOpen; out.tFirst = r.tFirst;
    for (const z of [3, 4]) {
      const T0 = await taskMs();
      const q = await ev(`(async()=>{const t0=performance.now();zoomTo(${z});const tSync=performance.now()-t0;const t=await __B.waitVis(t0,120000);const P=S.pages[0];let okCtx=true;try{P.ictx.getImageData(0,0,1,1)}catch(e){okCtx=false}return{tSync,t,w:P.ink.width,h:P.ink.height,okCtx}})()`);
      if (q.error) throw new Error(q.error);
      out['tSync_' + z] = q.tSync; out['tReady_' + z] = q.t; out['inkPx_' + z] = q.w * q.h / 1e6;
      out['busy_' + z] = await settle(T0); const m = await snapMem(); out['canvasMB_' + z] = m.canvasMB; out['rssMB_' + z] = m.rssMB; out['ctxOk_' + z] = q.okCtx ? 1 : 0;
    }
    return out;
  };
  S_.thumbs200 = async () => {
    await ev('toggleThumbs(false)'); await ev('__B.open("many")'); await ev('__B.waitVis(performance.now())'); await settle(await taskMs());
    const before = await snapMem(); const T0 = await taskMs();
    const r = await ev(`(async()=>{const t0=performance.now();toggleThumbs(true);let tFirst=-1;while(performance.now()-t0<60000){if(S.pages.slice(0,6).every(P=>P.thumbBase)){tFirst=performance.now()-t0;break}await __B.raf()}return{tFirst}})()`);
    const busy = await settle(T0); const m = await snapMem();
    const n = await ev('S.pages.filter(P=>P.thumbBase).length');
    const thumbMB = await ev('S.pages.reduce((b,P)=>b+(P.thumb?P.thumb.width*P.thumb.height*4:0)+(P.thumbBase?P.thumbBase.width*P.thumbBase.height*4:0),0)/1048576');
    await ev('toggleThumbs(false)');
    return { tFirstThumbs: r.tFirst, busyMs: busy, thumbsDrawn: n, thumbMB, rssMB: m.rssMB, heapMB: m.heapMB };
  };
  S_.objs5000 = async () => {
    await ev('toggleThumbs(false)'); await ev('__B.open("one")'); await ev('__B.waitVis(performance.now())'); await settle(await taskMs());
    const r = await ev(`(async()=>{const P=S.pages[0];P.objs=__B.objs(5000);const t0=performance.now();redraw(0);const first=performance.now()-t0;const ts=[];for(let i=0;i<20;i++){const a=performance.now();redraw(0);ts.push(performance.now()-a)}ts.sort((a,b)=>a-b);
      const z0=performance.now();zoomTo(S.zoom*1.4);const zSync=performance.now()-z0;await __B.waitVis(z0);const zReady=performance.now()-z0;
      // hover/select redraw: select one object and redraw as the pointer does
      S.sel={p:0,o:P.objs[100]};const s=[];for(let i=0;i<20;i++){const a=performance.now();redraw(0);s.push(performance.now()-a)}S.sel=null;s.sort((a,b)=>a-b);
      const imgs=P.ictx.getImageData(0,0,P.ink.width,P.ink.height).data;let nz=0;for(let i=3;i<imgs.length;i+=4*97)if(imgs[i])nz++;
      return{first,med:ts[10],p90:ts[18],zSync,zReady,selMed:s[10],nz}})()`);
    if (r.error) throw new Error(r.error);
    await ev('S.pages[0].objs=[];redraw(0)');
    return { redrawFirst: r.first, redrawMed: r.med, redrawP90: r.p90, zoomSync: r.zSync, zoomReady: r.zReady, redrawSelMed: r.selMed, inkPixelsDrawn: r.nz };
  };

  S_.roundtrip = async () => {
    const r = await ev(`(async()=>{const hx=async u8=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',u8))].map(b=>b.toString(16).padStart(2,'0')).join('').slice(0,16);
      await __B.open('mid');for(const i of [0,15,29])S.pages[i].objs=__B.objs(300).map(o=>({...o,oid:'p'+i+o.oid}));
      const objs0=JSON.stringify(S.pages.map(P=>P.objs));
      const out=await buildOutput();const h1=await hx(out);
      const {PDFDocument}=PDFLib,d=await PDFDocument.load(out);
      const imgs=[],txt=[];const{PDFName,PDFRawStream}=PDFLib;
      for(const pg of d.getPages()){const res=pg.node.Resources(),xo=res&&res.lookupMaybe(PDFName.of('XObject'),PDFLib.PDFDict);let h='';
        if(xo)for(const [k,v] of xo.entries()){const st=d.context.lookup(v);if(st&&st.contents&&/LayrIm/.test(String(k)))h+=await hx(st.contents)}
        imgs.push(h);const c=pg.node.Contents();let t=0,tj=0;const arr=c&&c.asArray?c.asArray():[c];for(const ref of arr){const st=d.context.lookup(ref);if(st&&st.getContents){const str=new TextDecoder('latin1').decode(PDFLib.decodePDFRawStream?PDFLib.decodePDFRawStream(st).decode():st.getContents());t+=str.length;tj+=(str.match(/T[jJ]/g)||[]).length}}txt.push(t+':'+tj)}
      await openPdf(out,'rt.pdf');await __B.waitVis(performance.now());
      const objs1=JSON.stringify(S.pages.map(P=>P.objs));
      const out2=await buildOutput();
      return{bytes:out.length,outHash:h1,out2Hash:await hx(out2),imgHash:await hx(new TextEncoder().encode(imgs.join('|'))),textLayer:await hx(new TextEncoder().encode(txt.join('|'))),objsHash:await hx(new TextEncoder().encode(objs0)),objsAfterReload:await hx(new TextEncoder().encode(objs1)),objsEqual:objs0===objs1}})()`);
    return r;
  };

  const names = Object.keys(S_).filter(n => ONLY ? ONLY.includes(n) : n !== 'roundtrip');
  const results = {};
  console.log(`bench-render: runs=${RUNS} (plus 1 warm-up each), window 1440x900, DPR 1, ${os.cpus().length} cores`);
  for (const name of names) {
    const rows = [];
    for (let k = 0; k <= RUNS; k++) {
      let r;
      try { await ev('toggleThumbs(false);__B.open("one")'); await sleep(2000); r = await S_[name](); } catch (e) { r = { error: String(e && e.message || e) }; }
      if (k > 0) rows.push(r);
      console.log(`  ${name} ${k === 0 ? 'warm-up' : 'run ' + k}: ${JSON.stringify(Object.fromEntries(Object.entries(r).map(([a, b]) => [a, typeof b === 'number' ? +fmt(b) : b])))}`);
      if (r.error) { await sleep(2000); }
    }
    const ok = rows.filter(r => !r.error);
    const keys = ok.length ? Object.keys(ok[0]) : [];
    const sum = {};
    for (const key of keys) { const v = ok.map(r => r[key]).filter(Number.isFinite); sum[key] = { median: med(v), min: Math.min(...v), max: Math.max(...v) }; }
    results[name] = { failed: rows.length - ok.length, summary: sum };
    console.log(`== ${name}: ${ok.length}/${rows.length} ok`);
    for (const key of keys) console.log(`   ${key.padEnd(18)} median ${fmt(sum[key].median).padStart(8)}   min ${fmt(sum[key].min).padStart(8)}   max ${fmt(sum[key].max).padStart(8)}`);
  }

  if (PROFILE) {
    await cdp('Profiler.enable', {}); await cdp('Profiler.setSamplingInterval', { interval: 500 });
    console.log(`== profile: ${PROFILE} (single run, then settle)`);
    await cdp('Profiler.start', {});
    try { await S_[PROFILE](); } catch (e) { console.log('profile run failed ' + e); }
    const pr = await cdp('Profiler.stop', {});
    const prof = pr.result && pr.result.profile;
    if (prof) {
      const self = new Map(), byId = new Map(prof.nodes.map(n => [n.id, n]));
      const dt = prof.timeDeltas; let total = 0;
      prof.samples.forEach((sid, i) => { const n = byId.get(sid), cf = n.callFrame, key = (cf.functionName || '(anon)') + ' ' + (cf.url || '').split('/').pop() + ':' + cf.lineNumber; const d = (dt[i] || 0) / 1000; total += d; self.set(key, (self.get(key) || 0) + d); });
      const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
      for (const [k, v] of top) console.log(`   ${fmt(v).padStart(9)} ms ${(100 * v / total).toFixed(1).padStart(5)} %  ${k}`);
      console.log(`   sampled total ${fmt(total)} ms`);
    }
  }
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(results, null, 1));
  done(0);
}
