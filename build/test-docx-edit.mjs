// Editing Word documents with Docxodus: pinned package, files it may load, edit mode, "save a copy", nothing lost on tab switch and close, crash recovery, new documents, PDF export.
// Usage: node build/test-docx-edit.mjs <path to layr wrapper/exe>   (needs a display; unpackaged runs only, uses the md test hook)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { zip } from './docx-zip.mjs';

const exe = process.argv[2] && path.resolve(process.argv[2]); const PORT = 9351;
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-dxe-'), dir = fs.mkdtempSync(os.tmpdir() + '/layr-dxe-md-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile, APPDATA: profile, LAYR_MD_TEST_DIR: dir, LAYR_MD_TEST_LINKS: '1' };
const D = n => path.join(dir, n), rd = n => fs.readFileSync(D(n), 'utf8'), pick = n => fs.writeFileSync(D('pick.txt'), n);
const sleep = ms => new Promise(r => setTimeout(r, ms)), J = JSON.stringify;
let failed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' ' + J(extra) : ''}`); if (!cond) failed++; };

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
  waiting.set(id, v => { clearTimeout(t); res(v); }); ws.send(J({ id, method, params })); });
const ev = async code => { const r = await cdp('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(J(r.result.exceptionDetails).slice(0, 500)); return r.result?.result?.value; };
const HELP = `const w=n=>new Promise(r=>setTimeout(r,n)),$i=i=>document.getElementById(i),shown=i=>$i(i).getClientRects().length>0,toastText=()=>(document.querySelector('.toast')||{}).textContent||'';
  const type=(t,v)=>{t.md.ta.value=v;t.md.ta.dispatchEvent(new Event('input'))},flip=v=>{const c=$i('autoSave');c.checked=v;c.onchange({target:c})};
  const key=(k,o)=>{const e=new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...(o||{})});(document.activeElement||document.body).dispatchEvent(e);return e.defaultPrevented};`;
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
const open = async (n, kind) => { pick(n); return await run(`return await mdOpenFile(null${kind ? ',' + J(kind) : ''})`); };
const press = async (key, code, vk, modifiers = 0, text) => { for (const type of [text ? 'keyDown' : 'rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, modifiers, ...(text && type === 'keyDown' ? { text } : {}) }); await sleep(120); };
const typeText = async s => { await cdp('Input.insertText', { text: s }); await sleep(80); };
const click = async (x, y, clickCount = 1, modifiers = 0) => { for (let c = 1; c <= clickCount; c++) for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: c, modifiers }); await sleep(150); };
// the place of a text in the pages of the active Word tab
const at = async (needle, off = 0) => await run(`const tw=document.createTreeWalker(TAB.md.ew,4);let t;while(t=tw.nextNode()){const i=t.data.indexOf(${J(needle)});if(i<0||!t.parentElement.closest('.page-box'))continue;t.parentElement.scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,150));const g=document.createRange();g.setStart(t,i+${off});g.setEnd(t,i+${off}+1);const b=g.getBoundingClientRect();return{x:b.left+1,y:b.top+b.height/2}}return null`);
const clickAt = async (needle, off = 0, n = 1, mod = 0) => { const p = await at(needle, off); if (!p) throw new Error('not on the page: ' + needle); await click(p.x, p.y, n, mod); };
const shot = async n => { if (process.env.LAYR_SHOTS) fs.writeFileSync(path.join(process.env.LAYR_SHOTS, n + '.png'), Buffer.from((await cdp('Page.captureScreenshot', {})).result.data, 'base64')); };

// ---- a Word file with styles, a list, a link, a picture, a header and parts nobody touches
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"', X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const R = (t, pr = '') => `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`, PP = (c, pr = '') => `<w:p>${pr ? `<w:pPr>${pr}</w:pPr>` : ''}${c}</w:p>`;
const BODY = PP(R('Titelzeile'), '<w:pStyle w:val="Heading1"/>') + PP(R('Erster Absatz mit Text.')) + PP(R('Zweiter Absatz ') + R('kursiv', '<w:i/>') + R(' Ende.')) +
  PP(`<w:hyperlink r:id="rId5">${R('Weblink')}</w:hyperlink>` + R(' danach')) + PP(R('Letzter Absatz.')) +
  PP('<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="360000" cy="360000"/><wp:docPr id="1" name="Bild"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="Bild"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="360000" cy="360000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>');
const docx = (body = BODY, extra = []) => zip([
  { name: '[Content_Types].xml', data: `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/><Override PartName="/word/header1.xml" ContentType="${CT}.header+xml"/></Types>` },
  { name: '_rels/.rels', data: `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>` },
  { name: 'word/_rels/document.xml.rels', data: `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/header" Target="header1.xml"/><Relationship Id="rId3" Type="${REL}/image" Target="media/image1.png"/><Relationship Id="rId4" Type="${REL}/customXml" Target="../customXml/item1.xml"/><Relationship Id="rId5" Type="${REL}/hyperlink" Target="https://example.org/seite" TargetMode="External"/></Relationships>` },
  { name: 'word/document.xml', data: `${X}<w:document ${W}><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1134" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>` },
  { name: 'word/styles.xml', data: `${X}<w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>` },
  { name: 'word/header1.xml', data: `${X}<w:hdr ${W}>${PP(R('Kopfzeile'))}</w:hdr>` },
  { name: 'word/media/image1.png', data: png }, { name: 'customXml/item1.xml', data: `${X}<eigen xmlns="urn:x"><wert>unber\u00fchrt</wert></eigen>` }, ...extra]);
const openWord = async (n, buf) => { fs.writeFileSync(D(n), buf); return await open(n, 'docx'); };
// waits for the pages of the reading view (or for the fallback to the simple reader)
const viewed = async () => await run(`for(let i=0;i<300&&!(TAB.md.pg&&!TAB.md.pg.hidden&&!TAB.md.vp&&!TAB.md.reading)&&!TAB.md.noView;i++)await w(100);await w(200);const p=TAB.md.pg;return{pages:p?p.querySelectorAll('.page-box').length:0,ce:p?p.querySelectorAll('[contenteditable=true]').length:-1,old:TAB.md.rd.hidden,text:p?p.textContent:'',none:!!TAB.md.noView}`);
// switches the active tab to editing and waits for the pages
const edit = async () => await run(`$i('mdBtnEdit').click();for(let i=0;i<300&&!(TAB.md.view==='edit'&&TAB.md.ew)&&!TAB.md.noEdit;i++)await w(100);await w(300);return{view:TAB.md.view,ed:!!TAB.md.ed,boxes:TAB.md.ew?TAB.md.ew.querySelectorAll('.page-box').length:0,no:!!TAB.md.noEdit}`);
const { readIndex, inflate } = createRequire(import.meta.url)('../app/docx.js');
// XML parts without the declaration and the space some writers put before "/>"
const partsOf = b => new Map(Array.from(readIndex(b).entries, ([n, e]) => { const d = inflate(b, e); return [n, /\.(xml|rels)$/.test(n) ? d.toString('utf8').replace(/^\ufeff?<\?xml[^>]*\?>\s*/, '').replace(/\s+\/>/g, '/>') : d.toString('latin1')]; }));
// names of the parts that differ between two packages, added and removed ones included
const changed = (a, b) => { const x = partsOf(a), y = partsOf(b); return [...new Set([...x.keys(), ...y.keys()])].filter(n => x.get(n) !== y.get(n)).sort(); };
const textOf = b => partsOf(b).get('word/document.xml').replace(/<w:p[ >]/g, '\n$&').replace(/<[^>]*>/g, '').trim();
const root = fileURLToPath(new URL('..', import.meta.url));

// ---- the package: exact version, known content, nothing that runs at install time
{ const pkg = JSON.parse(fs.readFileSync(root + 'package.json', 'utf8')), lock = JSON.parse(fs.readFileSync(root + 'package-lock.json', 'utf8')).packages['node_modules/docxodus'];
  const inst = JSON.parse(fs.readFileSync(root + 'node_modules/docxodus/package.json', 'utf8'));
  ok('Docxodus is pinned to 17.3.0 with the checked integrity', pkg.dependencies.docxodus === '17.3.0' && lock.version === '17.3.0' && inst.version === '17.3.0' && lock.integrity === 'sha512-o9B91/8wH7CAH8ZLI5mHsvlKy+R+fno9mPNL1nv9XaBTQ5zycaXxpPaH1yxSdM2nVNKOJWk1zWog3jYnpPolTw==');
  ok('Docxodus has no install scripts and no dependencies', !lock.hasInstallScript && !inst.dependencies && !['preinstall', 'install', 'postinstall'].some(k => inst.scripts?.[k]));
  ok('The packaged app leaves the rest of the package out', ['!node_modules/docxodus/dist/!(embed.iife.js|wasm)', '!node_modules/docxodus/dist/wasm/_framework/!(*.js|*.wasm)'].every(x => pkg.build.files.includes(x))); }

try {
  await start();
  // a packaged app has no test hooks: native dialogs would block the run
  if ((await ev('werkbank.mdState()'))?.testHook !== true) { console.log('SKIP Word editing: needs the main-process test hooks (unpackaged only)'); await kill(); fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); process.exit(77); }
  await run(`$i('langDlg').hidden=true;flip(false)`);

  // ---- loading: only on demand, only the files it needs
  const net = await run(`const get=async p=>{try{return(await fetch(new URL('../../'+p,document.baseURI))).status}catch(e){return 0}};
    return{before:typeof window.Docxodus,ok:[await get('node_modules/docxodus/dist/embed.iife.js'),await get('node_modules/docxodus/dist/wasm/_framework/dotnet.js')],
      no:[await get('node_modules/docxodus/package.json'),await get('node_modules/docxodus/dist/ribbon.js'),await get('node_modules/docxodus/dist/wasm/_framework/dotnet.js.br'),await get('node_modules/sherpa-onnx-node/package.json'),await get('app/main.js'),await get('package.json')]}`);
  ok('Docxodus is not loaded at start; the page can read its runtime files and nothing else outside app/web', net.before === 'undefined' && net.ok.every(s => s === 200) && net.no.every(s => s !== 200), net);
  const ld = await run(`window.__csp=[];document.addEventListener('securitypolicyviolation',e=>__csp.push(e.effectiveDirective+' '+e.blockedURI));const t=performance.now(),D=await dxeLoad();return{ms:Math.round(performance.now()-t),fn:typeof D.createEditor,same:await dxeLoad()===D}`);
  ok('Docxodus starts under the unchanged content security policy, once', ld.fn === 'function' && ld.same && J(await ev('__csp')) === '[]', ld);

  // ---- edit mode
  await cdp('Network.enable', {}); await cdp('Page.enable', {}); const reqs = []; ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.method === 'Network.requestWillBeSent' && !/^(file|data|blob):/.test(m.params.request.url)) reqs.push(m.params.request.url); });
  await openWord('eins.docx', docx());
  const bar = () => run(`return{view:TAB.md.view,edit:shown('mdBtnEdit'),tools:shown('dxTools'),undo:!$i('bUndo').disabled&&shown('bUndo'),dirty:tabDirty(TAB),state:shown('hdrSave')?$i('hdrSave').textContent:'',save:shown('bSave')||shown('mdSaveAs'),copy:shown('dxSave')}`);
  const v0 = await viewed(), r0 = await bar(); await shot('read');
  ok('The reading view shows the same pages as edit mode, nothing on them can be edited', v0.pages === 1 && v0.ce === 0 && v0.old && /Erster Absatz/.test(v0.text) && !r0.copy && !r0.save && !r0.dirty, [v0, r0]);
  const e0 = await edit(), r1 = await bar(); await shot('edit');
  ok('A Word tab opens in the reading view and switches to white pages with an own toolbar, unchanged', r0.view === 'read' && r0.edit && !r0.tools && !r0.undo && e0.ed && e0.boxes === 1 && r1.view === 'edit' && r1.tools && !r1.undo && !r1.dirty && !r1.save && r1.copy, [r0, e0, r1]);
  const look = await run(`document.documentElement.setAttribute('data-theme','dark');await w(200);const b=TAB.md.ew.querySelector('.page-box'),c=getComputedStyle(b),r={bg:c.backgroundColor,ink:getComputedStyle(b.querySelector('p,h1')).color,font:c.fontFamily,desk:getComputedStyle(TAB.md.ew.querySelector('#pagination-container')).backgroundColor};document.documentElement.removeAttribute('data-theme');return r`);
  ok('The paper stays white with dark text in the dark design', look.bg === 'rgb(255, 255, 255)' && look.ink === 'rgb(0, 0, 0)' && look.desk === 'rgba(0, 0, 0, 0)', look);
  await clickAt('Erster Absatz', 0); await typeText('NEU ');
  const d1 = await bar(); ok('Typing makes the tab unsaved at once, before the paragraph is left', d1.dirty && d1.undo && d1.state === 'Nicht gespeichert', d1);
  await press('z', 'KeyZ', 90, 2); const u1 = await run(`return[TAB.md.ew.textContent.includes('NEU Erster'),$i('dxUndo').disabled,$i('dxRedo').disabled]`);
  await press('y', 'KeyY', 89, 2); const u2 = await run(`return[TAB.md.ew.textContent.includes('NEU Erster'),$i('dxUndo').disabled,$i('dxRedo').disabled]`);
  ok('Undo and redo of typed text (Ctrl+Z, Ctrl+Y) with matching buttons', u1[0] === false && u1[2] === false && u2[0] === true && u2[1] === false && u2[2] === true, [u1, u2]);
  const pt = await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());$i('dxB').click();return toastText()`);
  await clickAt('Zweiter', 2, 2); const on = [];
  for (const id of ['dxB', 'dxI', 'dxU']) on.push(await run(`$i('${id}').click();await w(150);const b=[...TAB.md.ew.querySelectorAll('.page-box *')].filter(x=>!x.children.length&&x.textContent.trim()==='Zweiter').pop(),c=b&&getComputedStyle(b);return[$i('${id}').getAttribute('aria-pressed'),getSelection().toString().trim(),!!b,c&&c.fontWeight>=600,c&&c.fontStyle,getComputedStyle(b&&b.parentElement).textDecorationLine+(c&&c.textDecorationLine)]`));
  ok('Bold, italic and underline change exactly the selected word; without a selection there is a hint', /markieren/.test(pt) && on.every(x => x[0] === 'true' && x[1] === 'Zweiter' && x[2]) && on[2][3] && on[2][4] === 'italic' && /underline/.test(on[2][5]), [pt, on]);
  await clickAt('Letzter', 3); await run(`$i('dxUl').click();await w(300)`); await shot('list');
  const z = await run(`const m=TAB.md,wd=()=>m.ew.querySelector('.page-box').getBoundingClientRect().width,a=wd();$i('dxOut').click();$i('dxOut').click();await w(200);const b=wd(),t=$i('dxZ').textContent;mdZoom(1);await w(200);return[a,b,t,wd()]`);
  ok('Zoom changes the size of the pages', Math.abs(z[1] / z[0] - .8) < .02 && z[2] === '80 %' && Math.abs(z[3] - z[0]) < 1, z);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 420, height: 800, deviceScaleFactor: 1, mobile: false }); await sleep(400); await shot('narrow');
  const nw = await run(`const f=[...$i('mdBar').querySelectorAll('button')].filter(b=>b.offsetWidth).map(b=>b.getBoundingClientRect()),p=TAB.md.ew.querySelector('.page-box').getBoundingClientRect();return[f.length,f.every(b=>b.right<=innerWidth&&b.left>=0),f.every(b=>Math.abs(b.top+b.height/2-f[0].top-f[0].height/2)<2),p.width<=420,$i('dxTools').scrollWidth>=$i('dxTools').clientWidth&&shown('dxSave')&&$i('dxSave').getBoundingClientRect().right<=innerWidth]`);
  await cdp('Emulation.clearDeviceMetricsOverride', {}); await sleep(300);
  ok('Narrow window (420 px): one row of buttons, the page is fitted to the width', nw[0] === 2 && nw.slice(1).every(Boolean), nw);
  await run(`await werkbank.mdLinkTest('reset')`); await clickAt('Weblink', 2); const l0 = await run(`return await werkbank.mdLinkTest('get')`); await clickAt('Weblink', 2, 1, 2); const l1 = await run(`await w(200);return{...await werkbank.mdLinkTest('get'),url:location.href.split('/').pop()}`);
  ok('A click on a link does nothing, Ctrl+click asks through the dialog of the main process', l0.dialogs.length === 0 && l1.dialogs.length === 1 && l1.opened[0] === 'https://example.org/seite' && l1.url === 'index.html', [l0, l1]);
  const f = await run(`key('f',{ctrlKey:true});$i('mdFindIn').value='absatz';mfRun();const a=MF.hits.length;mdFindClose();$i('mdBtnRead').click();for(let i=0;i<50&&TAB.md.view!=='read';i++)await w(100);return{a,view:TAB.md.view,text:TAB.md.doc.textContent,strong:[...TAB.md.doc.querySelectorAll('strong')].map(x=>x.textContent.trim()),li:TAB.md.doc.querySelectorAll('li').length,dirty:tabDirty(TAB),undo:shown('bUndo')}`);
  ok('Find works on the pages; the reading view shows the edited text and the tab stays unsaved', f.a === 3 && f.view === 'read' && /NEU Erster Absatz/.test(f.text) && f.strong.includes('Zweiter') && f.li === 1 && f.dirty && !f.undo, f);

  const v1 = await viewed();
  ok('The reading view pages are built again from the edited document', v1.pages === 1 && v1.ce === 0 && /NEU Erster Absatz/.test(v1.text), v1);

  // ---- nothing is lost on a tab switch; two editors do not disturb each other
  await run(`mdView(TAB,'edit',true);await w(200)`); await clickAt('NEU Erster', 0); await typeText('OFFEN ');
  await openWord('zwei.docx', docx(PP(R('Anderes Dokument.')))); const e2 = await edit(); await clickAt('Anderes', 0); await typeText('B ');
  const back = await run(`const a=TABS.find(t=>t.md&&t.md.name==='eins.docx'),b=TAB;await tabSwitch(a);await w(200);const r={a:a.md.ew.textContent.includes('OFFEN NEU Erster'),view:a.md.view,dirty:TABS.filter(tabDirty).map(t=>t.md.name),typed:[a.md.typed,b.md.typed],width:Math.round(a.md.ew.querySelector('.page-box').getBoundingClientRect().width)};await tabSwitch(b);r.b=b.md.ew.textContent.includes('B Anderes');r.b2=b.md.ew.textContent.includes('NEU');return r`);
  ok('Text typed right before a tab switch is kept in both documents', e2.ed && back.a && back.b && !back.b2 && back.view === 'edit' && J(back.dirty) === '["eins.docx","zwei.docx"]' && !back.typed.some(Boolean) && back.width > 300, back);
  const cl = await run(`const n=TABS.length,b=TAB;await tabClose(b);const r=[TABS.length===n,toastText()];await tabClose(b);return[...r,TABS.length===n-1,b.md.ed]`);
  ok('Closing an unsaved Word tab needs a second click', cl[0] && /Nicht gespeichert/.test(cl[1]) && cl[2] && cl[3] === null, cl);

  // ---- "save a copy"
  const orig = docx(); await openWord('quelle.docx', orig); await edit();
  const save = async n => { pick(n); return await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());const ok=await mdSaveCur(false);return{ok,dirty:tabDirty(TAB),toast:toastText(),name:TAB.md.name}`); };
  const s0 = await save('gleich.docx'), c0 = changed(orig, fs.readFileSync(D('gleich.docx')));
  ok('A copy without changes keeps every part of the package', s0.ok && !s0.dirty && c0.length === 0, [s0, c0]);
  await clickAt('Erster Absatz', 0); await typeText('GETIPPT '); const s1 = await save('kopie.docx'), b1 = fs.readFileSync(D('kopie.docx')), c1 = changed(orig, b1);
  ok('The paragraph that is still being typed is in the copy; only the text part changed, header, styles, picture, links and custom data are the same', s1.ok && !s1.dirty && s1.name === 'quelle.docx' && /Das Original ist unver\u00e4ndert/.test(s1.toast) && textOf(b1).includes('GETIPPT Erster Absatz mit Text.') && J(c1) === '["word/document.xml"]', [s1, c1]);
  ok('The original file was not touched', fs.readFileSync(D('quelle.docx')).equals(orig));
  await typeText('MEHR '); const x1 = await run('return tabDirty(TAB)'); await press('z', 'KeyZ', 90, 2); await press('z', 'KeyZ', 90, 2); const x2 = await run(`return[tabDirty(TAB),TAB.md.ew.textContent.includes('GETIPPT')]`);
  ok('Changes and undo after saving make the tab unsaved again', x1 === true && x2[0] === true && x2[1] === false, [x1, x2]);
  const before = fs.readdirSync(dir).sort().join(), s2 = await save('quelle.docx'), s3 = await save('eins.docx'), s4 = await save(''); fs.symlinkSync(D('quelle.docx'), D('link.docx')); const s5 = await save('link.docx'); fs.unlinkSync(D('link.docx')); fs.linkSync(D('quelle.docx'), D('hart.docx')); const s6 = await save('hart.docx'), same = fs.statSync(D('hart.docx')).ino === fs.statSync(D('quelle.docx')).ino; fs.unlinkSync(D('hart.docx'));
  ok('The original (also through a link or a second name of the same file), a file open in another tab and a cancelled dialog write nothing, the tab stays unsaved', same && [s2, s3, s4, s5, s6].every(x => x.ok === false && x.dirty) && /Original wird nicht/.test(s2.toast) && /anderen Tab/.test(s3.toast) && s4.toast === '' && /Original wird nicht/.test(s5.toast) && /Original wird nicht/.test(s6.toast) && fs.readFileSync(D('quelle.docx')).equals(orig) && fs.readdirSync(dir).sort().join() === before, [s2, s3, s4, s5, s6]);
  const raw = await run(`const id=TAB.id,u=s=>new TextEncoder().encode(s),b=TAB.md.ed.save();return[await werkbank.docxCopy(id,u('kein zip')),await werkbank.docxCopy('fremd1',b),await werkbank.mdSave(id,'x',true)]`);
  ok('The channel takes only Word data of a Word tab; saving as Markdown stays refused', raw[0].error === 'write' && raw[1].error === 'tab' && raw[2].error === 'ro', raw);
  await fs.promises.writeFile(D('hold'), ''); pick('waehrend.docx'); await run(`window.__p=mdSaveCur(false);return 1`); await sleep(300); await clickAt('Letzter', 0); await typeText('SPAET '); fs.unlinkSync(D('hold'));
  const wh = await run(`const r=await __p;return[r,tabDirty(TAB)]`);
  ok('Text typed while the dialog is open is not in the copy and stays unsaved', wh[1] === true && !textOf(fs.readFileSync(D('waehrend.docx'))).includes('SPAET'), wh);

  // ---- moving and closing
  const mv = await run(`const n=TABS.length,t=TAB;await tabMove(t);return[TABS.length===n,TAB===t,tabDirty(t),toastText()]`);
  ok('An unsaved Word tab does not move into another window', mv[0] && mv[1] && mv[2], mv);
  await clickAt('Titelzeile', 0); await typeText('ENDE ');
  const st = await run(`const a=await __wbState(),b=await __wbState();return[a.dirty,a.rev===b.rev,TAB.md.typed]`);
  ok('The close question counts typed text and its revision stays the same', st[0] && st[1] && st[2] === false, st);
  pick(''); const q0 = await run('return await __wbSaveForClose()');
  await run(`for(const t of TABS.slice())if(t.md&&t!==TAB){t.md.typed=false;t.md.base=t.md.ver;t.md.dirty=false}`); pick('schluss.docx'); const q1 = await run('return[await __wbSaveForClose(),(await __wbState()).dirty]');
  ok('Save on closing asks for the copy: cancelled keeps the window open, saved lets it close', q0 === false && q1[0] === true && q1[1] === false && textOf(fs.readFileSync(D('schluss.docx'))).includes('ENDE Titelzeile'), [q0, q1]);
  await openWord('wieder.docx', fs.readFileSync(D('schluss.docx'))); ok('The copy opens in Layr again', (await run('return TAB.md.doc.textContent')).includes('ENDE Titelzeile'));

  // ---- a refused paragraph: Docxodus puts the old text back, so the next attempt would succeed without it
  await openWord('abgelehnt.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('VERLOREN '); pick('nach-ablehnung.docx');
  const lost = await run(`const m=TAB.md,f=m.ed.flushActiveBlock;m.ed.flushActiveBlock=()=>{delete m.ed.flushActiveBlock;return false};document.querySelectorAll('.toast').forEach(x=>x.remove());
    const a=await __wbState(),b=await __wbState();const r={own:Object.hasOwn(m.ed,'flushActiveBlock'),dirty:[a.dirty,b.dirty,tabDirty(TAB)],first:await __wbSaveForClose(),msg:toastText()};r.file=await mdSaveCur(false);return r`);
  ok('Save and close stops once with a message when the last paragraph was refused, the next attempt saves', lost.own === false && lost.dirty.every(x => x === true) && lost.first === false && /letzte Absatz/.test(lost.msg) && lost.file === true && fs.existsSync(D('nach-ablehnung.docx')), lost);

  // ---- a bookmark named like a dialog of Layr
  await openWord('marke.docx', docx('<w:p><w:bookmarkStart w:id="0" w:name="pwDlg"/>' + R('Marke') + '<w:bookmarkEnd w:id="0"/><w:bookmarkStart w:id="1" w:name="mdName"/>' + R(' zwei') + '<w:bookmarkEnd w:id="1"/></w:p>')); await edit();
  const bmk = await run(`const all=[...document.querySelectorAll('#pwDlg')];return{first:!!all[0].closest('.dxe'),n:all.length,q:$('#pwDlg').className,g:$i('pwDlg').className,sub:!!document.querySelector('#pwDlg #pwIn'),name:$('#mdName').textContent,none:document.querySelector('#gibtesnicht'),hidden:$('#pwDlg').hidden}`);
  await clickAt('Marke', 0); await typeText('X'); pick('marke-kopie.docx'); const bms = await run('return[await __wbSaveForClose(),(await __wbState()).dirty]');
  ok('Bookmarks named like elements of Layr do not hide them', bmk.first && bmk.n === 3 && bmk.q === 'modal' && bmk.g === 'modal' && bmk.sub && bmk.name === 'marke.docx' && bmk.none === null && bmk.hidden === true && bms[0] === true && bms[1] === false, [bmk, bms]);

  // ---- messages: too large, reading view not possible
  await openWord('gross.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('Z '); pick('zu-gross.docx');
  const huge = docx(BODY, [{ name: 'word/footnotes.xml', data: '<a>' + ' '.repeat(9e6) + '</a>' }]).toString('base64');
  const msg = await run(`const b=Uint8Array.from(atob('${huge}'),c=>c.charCodeAt(0)),ed=TAB.md.ed,clear=()=>document.querySelectorAll('.toast').forEach(x=>x.remove()),r=[],l0=LANG;
    for(const l of ['de','en']){setLang(l);clear();ed.save=()=>b;await mdSaveCur(false);const big=toastText();clear();ed.save=()=>{throw new Error('x')};$i('mdBtnRead').click();await w(300);r.push(big,toastText(),TAB.md.view)}
    delete ed.save;setLang(l0);return r`);
  ok('A copy over the size limits is called too large, a failed switch to the reading view is not called a failed save (German and English)', /zu gro\u00df zum Speichern/.test(msg[0]) && /Leseansicht/.test(msg[1]) && /too large to save/.test(msg[3]) && /reading view/.test(msg[4]) && msg[2] === 'edit' && msg[5] === 'edit' && !fs.existsSync(D('zu-gross.docx')), msg);

  // ---- a large document: the reading view does not build pages on its own, editing stays possible
  await openWord('lang.docx', docx(PP(R('Lang ') + R('Absatz.')).repeat(1100)));
  const big = await viewed(), big2 = await run(`return[TAB.md.noView,!TAB.md.rd.hidden,!TAB.md.noEdit,!$i('mdBtnEdit').disabled]`);
  ok('A large document stays in the simple reader and can still be edited', big.pages === 0 && big2.every(Boolean), [big.pages, big2]);
  const cut = await run(`const m=TAB.md,note=()=>/gekürzt angezeigt/.test($i('dxNote').textContent),n=m.notes;m.notes=[...n,DX_CUT];mdBar(TAB);const a=note();const pg=m.pg;m.pg=document.createElement('div');mdBar(TAB);const b=note();m.pg=pg;m.notes=n;mdBar(TAB);return[a,b]`);
  ok('The "shortened" hint shows only while the simple reader is visible, not with pages', J(cut) === '[true,false]', cut);
  await run('await tabClose(TAB)');

  // ---- split view: the right column follows an edited Word tab
  await openWord('rechts.docx', docx()); await edit(); await openWord('links.docx', docx(PP(R('Links.'))));
  const right = `$i('spvBody').textContent`, sp = await run(`const r=TABS.find(t=>t.md&&t.md.name==='rechts.docx');await tabSwitch(r);await w(200);return 1`);
  await clickAt('Erster Absatz', 0); await typeText('NEUSTAND '); await run(`await tabSwitch(TABS.find(t=>t.md&&t.md.name==='links.docx'));return 1`);
  const s1r = await run(`spvOpenSrc('tab:'+TABS.find(t=>t.md&&t.md.name==='rechts.docx').id);for(let i=0;i<60&&!${right}.includes('NEUSTAND');i++)await w(100);return[${right}.includes('NEUSTAND Erster'),TAB.md.name]`);
  await run(`spvOpen(false);await tabSwitch(TABS.find(t=>t.md&&t.md.name==='rechts.docx'));spvOpenSrc('tab:'+TABS.find(t=>t.md&&t.md.name==='links.docx').id);spvOpen(false);spvOpen(true);await spvShow('self');return 1`);
  await clickAt('Letzter', 0); await typeText('LIVE '); await clickAt('Titelzeile', 0);
  const s2r = await run(`for(let i=0;i<60&&!${right}.includes('LIVE');i++)await w(100);const r=[${right}.includes('LIVE Letzter'),TAB.md.ew.contains(getSelection().anchorNode)];$i('mdBtnRead').click();for(let i=0;i<100&&TAB.md.view!=='read';i++)await w(100);return r`);
  const s3r = await viewed();
  ok('Split view: the right column shows the edited Word text, the caret stays, the reading view is rebuilt afterwards', s1r[0] && s1r[1] === 'links.docx' && s2r.every(Boolean) && /LIVE Letzter/.test(s3r.text), [s1r, s2r, s3r.pages]);
  await run(`spvOpen(false);for(const t of TABS.slice())if(t.md&&['rechts.docx','links.docx'].includes(t.md.name)){t.md.typed=false;t.md.base=t.md.ver;t.md.dirty=false;await tabClose(t)}return 1`);

  // ---- only the latest Word tabs keep their pages; unsaved edits are never dropped
  await openWord('alt.docx', docx()); await edit(); await clickAt('Erster Absatz', 0); await typeText('BLEIBT '); await run(`$i('mdBtnRead').click();return 1`); await viewed();
  for (const n of ['n1.docx', 'n2.docx', 'n3.docx']) { await openWord(n, docx()); await viewed(); }
  const lr = await run(`const a=TABS.find(t=>t.md&&t.md.name==='alt.docx');return[TABS.filter(t=>t.md&&t.md.pg).length,!a.md.pg,!!a.md.ed,tabDirty(a),a.md.doc.textContent.includes('BLEIBT')]`);
  await run(`await tabSwitch(TABS.find(t=>t.md&&t.md.name==='alt.docx'));return 1`); const lr2 = await viewed();
  const lr3 = await run(`return[TABS.filter(t=>t.md&&t.md.pg).length,tabDirty(TAB)]`);
  ok('Pages are kept for the three latest Word tabs; an older one with unsaved edits is rebuilt with them', lr[0] === 3 && lr.slice(1).every(Boolean) && lr2.pages === 1 && /BLEIBT Erster/.test(lr2.text) && lr3[0] === 3 && lr3[1], [lr, lr2.pages, lr3]);
  await run(`for(const t of TABS.slice())if(t.md&&['alt.docx','n1.docx','n2.docx','n3.docx'].includes(t.md.name)){t.md.typed=false;if(t.md.ed)t.md.base=t.md.ver;t.md.dirty=false;await tabClose(t)}return 1`);

  // ---- a file the editor checks refuse: the reading view already locks editing
  await openWord('farbe.docx', docx(PP(R('Farbe.', '<w:color w:val="rot;x"/>'))));
  await viewed(); const ref = await run(`return[TAB.md.noView,!!TAB.md.noEdit,$i('mdBtnEdit').disabled,shown('dxRo')]`);
  ok('A refusal of the editor checks disables editing as soon as the reading view is built', ref.every(Boolean), ref);
  await run('await tabClose(TAB)');

  // ---- links in the pages of the reading view: target as tooltip, Shift+click copies, a bookmark link scrolls
  await openWord('sprung.docx', docx(PP('<w:hyperlink w:anchor="ziel">' + R('Sprung') + '</w:hyperlink>') + PP('<w:hyperlink r:id="rId5">' + R('Weblink') + '</w:hyperlink>') + PP(R('Text.')).repeat(80) + PP('<w:bookmarkStart w:id="0" w:name="ziel"/>' + R('Zielstelle') + '<w:bookmarkEnd w:id="0"/>') + PP(R('Text.')).repeat(80)));
  await viewed();
  const linkAt = async (text, mod = 0) => { const p = await run(`const a=[...TAB.md.pg.querySelectorAll('a[href]')].find(a=>a.textContent===${J(text)});a.scrollIntoView({block:'center'});await w(150);const b=a.getBoundingClientRect();return{x:b.left+2,y:b.top+b.height/2}`); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); await click(p.x, p.y, 1, mod); };
  await run(`await werkbank.mdLinkTest('reset');window.__cu=[];window.__mc=mdCopyUrl;mdCopyUrl=u=>__cu.push(u);return 1`);
  await linkAt('Weblink', 8); const k1 = await run(`await w(200);const r=[__cu.slice(),(await werkbank.mdLinkTest('get')).dialogs.length,[...TAB.md.pg.querySelectorAll('a[href]')].find(a=>a.textContent==='Weblink').title];mdCopyUrl=__mc;return r`);
  await linkAt('Sprung'); const k2 = await run(`await w(200);const p=TAB.md.pg,a=p.querySelector('[id="ziel"]');return[Math.round(a.getBoundingClientRect().top-p.getBoundingClientRect().top),p.scrollTop>500,location.href.split('/').pop()]`);
  ok('Links in the reading view: the tooltip shows the target, Shift+click copies it, a link to a bookmark scrolls there', J(k1) === J([['https://example.org/seite'], 0, 'https://example.org/seite']) && Math.abs(k2[0] - 12) < 8 && k2[1] && k2[2] === 'index.html', [k1, k2]);
  await run('await tabClose(TAB)');

  // ---- Docxodus crashes: only its own tab is affected
  await openWord('nachbar.docx', docx(PP(R('Nachbar.')))); await edit(); await openWord('absturz.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('WEG ');
  const dead = await run(`const n=TABS.find(t=>t.md&&t.md.name==='nachbar.docx'),a=TAB,ds=[];const say=toast;toast=(...x)=>{if(/abgest\u00fcrzt/.test(x[0]))ds.push(1);return say(...x)};
    Object.defineProperty(a.md.ed,'version',{get(){throw new Error('wasm')}});a.md.ed.flushActiveBlock=a.md.ed.setZoom=()=>{throw new Error('wasm')};
    const r={dirty:tabDirty(a)};await tabSwitch(n);r.to=TAB===n;r.other=tabDirty(n);await tabSwitch(a);r.back=TAB===a;await tabSwitch(n);const s=await __wbState();r.state=s.dirty;r.told=ds.length;r.dead=a.md.dead;await tabSwitch(a);r.save=await mdSaveCur(false);toast=say;
    await tabClose(a);await tabClose(a);r.closed=!TABS.includes(a);return r`);
  ok('An editor that throws keeps its tab unsaved, says so once and blocks no other tab', dead.dirty && dead.to && dead.other === false && dead.back && dead.state && dead.told === 1 && dead.dead === true && dead.save === false && dead.closed, dead);

  // ---- the reading view falls back to the simple reader when Docxodus fails
  await run(`window.__dl=dxeLoad;dxeLoad=async()=>{throw new Error('test')};return 1`);
  await openWord('ohne.docx', docx()); const fb = await viewed(), fb2 = await run(`return[TAB.md.rd.hidden,/Erster Absatz/.test(TAB.md.doc.textContent),!!TAB.md.pane.querySelector('.dxe-view'),shown('mdBtnEdit')]`);
  await run(`dxeLoad=window.__dl;return 1`);
  ok('Without Docxodus pages the simple reader stays', fb.none && !fb.pages && J(fb2) === '[false,true,false,true]', [fb, fb2]);

  // ---- files that may only be read
  const no = async (n, buf) => { const o = await openWord(n, buf); const r = await edit(); return { o, ...r, ro: await run(`return[shown('dxRo'),$i('mdBtnEdit').disabled,toastText(),TAB.md.doc.textContent.length>0]`) }; };
  const bomb = await no('bombe.docx', docx(BODY, [{ name: 'word/fussnote9.xml', data: '<a>' + ' '.repeat(7e6) + '</a>' }])), deep = await no('tief.docx', docx(BODY, [{ name: 'customXml/item2.xml', data: '<a>'.repeat(300) + '</a>'.repeat(300) }]));
  const css = await no('farbe.docx', docx(PP(R('Farbe', '<w:color w:val="red;position:fixed"/>')))), many = await no('lang.docx', docx(Array.from({ length: 6001 }, (_, i) => PP(R('Absatz ' + i * 7919))).join('')));
  ok('CSS in a colour and far too many paragraphs refuse editing, reading still works', [css, many].every(x => x.o === true && x.view === 'read' && !x.ed && x.ro[0] && x.ro[1] && x.ro[3]), [css, many]);
  ok('A zip bomb or endless nesting in any part refuses editing, reading still works', [bomb, deep].every(x => x.o === true && x.view === 'read' && !x.ed && x.ro[0] && x.ro[1] && x.ro[3]), [bomb, deep]);
  fs.writeFileSync(D('fremd.docx'), docx()); await open('fremd.docx', 'docx'); await sleep(50); fs.writeFileSync(D('fremd.docx'), docx(PP(R('anders')))); const ch = await run(`$i('mdBtnEdit').click();await w(800);return[TAB.md.view,toastText()]`);
  ok('A file that was changed outside Layr is not edited from an old view', ch[0] === 'read' && /au\u00dferhalb/.test(ch[1]), ch);
  ok('No request leaves the computer, no violation of the content security policy', reqs.length === 0 && J(await ev('__csp')) === '[]', [reqs, await ev('__csp')]);
  // ---- crash recovery: a draft after a pause, the .docx stays as it is
  const userData = () => fs.readdirSync(profile).map(n => path.join(profile, n)).find(d => fs.existsSync(path.join(d, 'md-drafts')));
  const drafts = () => { const u = userData(); return u ? fs.readdirSync(path.join(u, 'md-drafts')).map(n => path.join(u, 'md-drafts', n)) : []; };
  const draftOf = n => drafts().map(f => ({ f, ...JSON.parse(fs.readFileSync(f, 'utf8')) })).find(d => d.p === D(n));
  const draftText = n => { const d = draftOf(n); return d ? textOf(Buffer.from(d.docx, 'base64')) : ''; };
  const tabs = () => run(`return TABS.filter(t=>t.md).map(t=>[t.md.name,tabDirty(t)])`);
  const show = n => run(`await tabSwitch(TABS.find(t=>t.md&&t.md.name===${J(n)}));return 1`);
  await kill(); for (const f of drafts()) fs.rmSync(f);
  await start(); await run(`$i('langDlg').hidden=true;flip(false)`);
  const rec = docx();
  await openWord('rest.docx', rec); await edit(); await clickAt('Erster Absatz', 0); await typeText('WIEDER '); await sleep(1000);
  const early = !!draftOf('rest.docx'); await sleep(3500);
  const t1 = draftText('rest.docx'); await typeText('DA '); await sleep(4500); const d2 = draftOf('rest.docx');
  ok('A draft is written after a pause, not while typing; typing goes on where the caret was; the file is not touched', !early && t1.includes('WIEDER Erster Absatz') && draftText('rest.docx').includes('WIEDER DA Erster Absatz') && (fs.statSync(d2.f).mode & 0o777) === 0o600 && fs.readFileSync(D('rest.docx')).equals(rec), [early, t1]);
  await openWord('weg.docx', docx()); await edit(); await clickAt('Letzter', 0); await typeText('FORT '); await sleep(4500);
  const had = !!draftOf('weg.docx'); await run(`await tabClose(TAB);await tabClose(TAB);return 1`); await sleep(300);
  ok('Closing without saving removes the draft', had && !draftOf('weg.docx'), had);
  await openWord('riesig.docx', docx()); await edit(); await clickAt('Erster', 0);
  await run(`const e=TAB.md.ed,s=e.save.bind(e);e.save=()=>{const a=new Uint8Array(11e6);a.set(s());return a};return 1`); await typeText('X '); await sleep(4500);
  const big2nd = await run(`return[!!TAB.md.noRec,shown('dxNoRec'),$i('dxNoRec').textContent]`);
  ok('A document over the size limit gets no draft and says so', big2nd[0] && big2nd[1] && /nicht mehr für die Wiederherstellung/.test(big2nd[2]) && !draftOf('riesig.docx'), big2nd);
  await openWord('zweit.docx', docx()); await edit(); await clickAt('Zweiter', 0); await typeText('AUCH '); await sleep(4500);
  await kill(); await start(); await run(`$i('langDlg').hidden=true;flip(false)`);
  const after = await tabs();
  ok('After a crash the edited documents come back as unsaved tabs', J(after.map(x => x[0]).sort()) === J(['rest.docx', 'zweit.docx']) && after.every(x => x[1]), after);
  await show('rest.docx'); const rv = await viewed(); const rb = await run(`return[shown('mdRestored'),shown('dxResTx'),shown('mdDiscard'),shown('dxSave'),TAB.md.doc.textContent.includes('WIEDER DA Erster'),/^[a-f0-9]{20}$/.test(TAB.md.key)&&!$i('etNotes').hidden]`);
  ok('The restored tab shows the recovered text, a note and "save a copy"', rv.pages === 1 && /WIEDER DA Erster/.test(rv.text) && J(rb) === '[true,true,false,true,true,true]', [rv.pages, rb]);
  const re = await edit(); const rd2 = await run(`return[tabDirty(TAB),TAB.md.ew.textContent.includes('WIEDER DA Erster')]`);
  pick('rest-kopie.docx'); const rs = await run(`const r=await mdSaveCur(false);await w(300);return[r,tabDirty(TAB),shown('mdRestored')]`);
  ok('Editing goes on with the recovered state; "save a copy" removes the draft', re.ed && rd2.every(Boolean) && J(rs) === '[true,false,false]' && !draftOf('rest.docx') && textOf(fs.readFileSync(D('rest-kopie.docx'))).includes('WIEDER DA Erster') && fs.readFileSync(D('rest.docx')).equals(rec), [re, rd2, rs]);
  await show('zweit.docx'); await viewed(); pick('zweit-kopie.docx'); const rs2 = await run(`const r=await mdSaveCur(false);return[r,tabDirty(TAB),!!TAB.md.ed]`);
  ok('A restored tab can be saved without switching to edit mode', J(rs2) === '[true,false,false]' && !draftOf('zweit.docx') && textOf(fs.readFileSync(D('zweit-kopie.docx'))).includes('AUCH Zweiter'), rs2);
  await kill(); await start(); ok('Saved documents do not come back', (await tabs()).length === 0, await tabs());
  // ---- a new, empty Word document
  await run(`$i('langDlg').hidden=true;flip(false)`);
  const nw0 = await run(`tabRender();document.querySelector('.tplus')?.click();await w(200);const b=[...document.querySelectorAll('button')].find(b=>b.offsetWidth&&/Neues Word-Dokument/.test(b.textContent));if(b){closeMenu()}await w(600);await mdNewWord();for(let i=0;i<300&&!(TAB.md&&TAB.md.ed);i++)await w(100);await w(300);return{menu:!!b,view:TAB.md?.view,name:TAB.md?.name,dirty:tabDirty(TAB),btn:$i('dxSave').textContent,pages:TAB.md?.ew?.querySelectorAll('.page-box').length,w:TAB.md?.ew?.querySelector('.page-box').style.width}`);
  ok('A new Word document opens as an untitled A4 tab in edit mode, unchanged', nw0.menu && nw0.view === 'edit' && nw0.name === 'Neues Dokument.docx' && !nw0.dirty && nw0.pages === 1 && /^595/.test(nw0.w) && nw0.btn === 'Speichern unter', nw0);
  // notes and edge tab of a new document: an own key from the start
  const nn = await run(`const k=TAB.md.key,et=[$i('etNotes').hidden,$i('etPanel').hidden,$i('etThumbs').hidden];$i('etNotes').click();await w(600);$i('ntText').value='Notiz neu';$i('ntText').dispatchEvent(new Event('input'));await w(700);$i('etNotes').click();await w(600);return[/^untitled:[a-f0-9]{18}$/.test(k),et]`);
  ok('A new Word document has its own notes key and the notes edge tab', J(nn) === '[true,[false,true,true]]', nn);
  const caret = () => run(`const p=TAB.md.ew.querySelector('.page-content [contenteditable=true]');const b=p.getBoundingClientRect();return{x:b.left+2,y:b.top+b.height/2}`);
  await sleep(800); let c = await caret(); await click(c.x, c.y); await typeText("Frisch getippt"); await sleep(4500);
  const ud = () => drafts().map(f => JSON.parse(fs.readFileSync(f, 'utf8'))).filter(d => /^untitled:/.test(d.p));
  const nu = ud(); await sleep(4000); await kill(); await start(); await run(`$i('langDlg').hidden=true;flip(false)`);
  const nb = await run(`const t=TABS.find(t=>t.md&&t.md.untitled);await tabSwitch(t);return[t.md.name,tabDirty(t),shown('dxSave'),$i('ntText').value,!$i('etNotes').hidden]`); const uv = await viewed();
  ok('An unsaved new document comes back after a crash', nu.length === 1 && J(nb) === '["Neues Dokument.docx",true,true,"Notiz neu",true]' && /Frisch getippt/.test(uv.text), [nu.length, nb, uv.text]);
  await openWord('belegt.docx', docx()); await run(`await tabSwitch(TABS.find(t=>t.md&&t.md.untitled));return 1`);
  const busy = fs.readFileSync(D('belegt.docx')); pick('belegt.docx'); const n1 = await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());return[await mdSaveCur(false),toastText(),tabDirty(TAB)]`);
  ok('"Save as" of a new document never overwrites a file open in another tab', n1[0] === false && /anderen Tab/.test(n1[1]) && n1[2] && fs.readFileSync(D('belegt.docx')).equals(busy), n1);
  pick('frisch.docx'); const n2 = await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());return[await mdSaveCur(false),toastText(),tabDirty(TAB),TAB.md.name,/^[a-f0-9]{20}$/.test(TAB.md.key),$i('ntText').value]`);
  ok('"Save as" writes the new document, renames the tab and removes the draft', n2[0] === true && n2[1] === 'Gespeichert als „frisch.docx“.' && !n2[2] && n2[3] === 'frisch.docx' && textOf(fs.readFileSync(D('frisch.docx'))).includes('Frisch getippt') && ud().length === 0, n2);
  await run('await tabClose(TAB)'); await open('frisch.docx', 'docx'); const n4 = await run(`await w(300);return $i('ntText').value`);
  ok('The notes of a new document go along to the saved file', n2[4] && n2[5] === 'Notiz neu' && n4 === 'Notiz neu', [n2, n4]);
  // ---- export to PDF: the sheets on screen, each with the size of its section
  {
  await run(`for(const t of TABS.slice())if(t.md)await tabClose(t);return 1`);
  const sect = (w, h) => `<w:sectPr><w:pgSz w:w="${w}" w:h="${h}"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1134" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;
  const two = docx(PP(R('Hochformat Seite.'), sect(11906, 16838)) + PP(R('Querformat Seite.')) + PP(R('Ende.'), '') + '<w:p><w:pPr>' + sect(16838, 11906) + '</w:pPr></w:p>' + PP(R('Letzter Teil.')));
  await openWord('seiten.docx', two); await viewed();
  await cdp('Network.enable', {}); const net2 = []; ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.method === 'Network.requestWillBeSent' && !/^(file|data|blob):/.test(m.params.request.url)) net2.push(m.params.request.url); });
  const sheets = await run(`return[...TAB.md.pg.querySelectorAll('.page-box')].map(b=>[parseFloat(b.style.width),parseFloat(b.style.height),b.querySelector('.page-content').textContent])`);
  const readPdf = n => run(`const d=await pdfjsLib.getDocument({data:Uint8Array.from(atob('${fs.readFileSync(D(n)).toString('base64')}'),c=>c.charCodeAt(0))}).promise,out=[];for(let i=1;i<=d.numPages;i++){const p=await d.getPage(i),v=p.getViewport({scale:1});out.push([v.width,v.height,(await p.getTextContent()).items.map(x=>x.str).join('')])}return out`);
  const squash = s => s.replace(/\s+/g, '');
  const matches = (pdf) => pdf.length === sheets.length && pdf.every((p, i) => Math.abs(p[0] - sheets[i][0]) < 1.5 && Math.abs(p[1] - sheets[i][1]) < 1.5 && squash(p[2]).includes(squash(sheets[i][2])));
  const exp = async n => { pick(n); const t = await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());await dxePdf(TAB);return toastText()`); return t; };
  await run(`window.__src=TAB;return 1`);
  const x1 = await exp('aus.pdf'); await sleep(3000);
  const p1 = await readPdf('aus.pdf');
  const opened = await run(`const r=[TABS.some(t=>t!==TAB?t.snap&&t.snap.name==='aus.pdf':S.name==='aus.pdf')&&!shown('dxPdf'),document.documentElement.classList.contains('printing'),$i('lpRoot').textContent.length];await tabSwitch(__src);return r`);
  ok('Export as PDF: one page per sheet on screen, same sizes and text (portrait and landscape section), the result opens in a tab', x1.startsWith('Exportiert als „aus.pdf“.') && new Set(sheets.map(s => s[0] > s[1])).size === 2 && matches(p1) && J(opened) === '[true,false,0]', [x1, sheets, p1, opened]);
  await edit(); await clickAt('Hochformat', 0); await typeText('EXPORT '); await run(`mdZoom(1.5);return 1`); await sleep(500);
  await exp('aus2.pdf'); await sleep(2000); const p2 = await readPdf('aus2.pdf');
  await run(`await tabSwitch(__src);mdZoom(1);return 1`);
  ok('Export in edit mode takes the typed text and ignores the zoom', p2.length === p1.length && squash(p2[0][2]).includes('EXPORTHochformat') && Math.abs(p2[0][0] - p1[0][0]) < 1, p2);
  const before = fs.readFileSync(D('aus.pdf')), x3 = await exp('aus.pdf'), x4 = await exp('');
  ok('Export never overwrites an open file; a cancelled dialog writes nothing', /anderen Tab/.test(x3) && x4 === 'Seiten werden aufgebaut…' && fs.readFileSync(D('aus.pdf')).equals(before), [x3, x4]);
  ok('Export loads nothing from the network', net2.length === 0, net2);
  }
  // ---- text frames (address block, information block): the body text goes around them
  {
  await run(`for(const t of TABS.slice())if(t.md)await tabClose(t);return 1`);
  const fr = (t, x, y, wd) => PP(R(t), `<w:framePr w:w="${wd}" w:hSpace="141" w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="${x}" w:y="${y}"/>`);
  const letter = docx(['Anschrift Eins', 'Anschrift Zwei', 'Anschrift Drei', 'Anschrift Vier', 'Anschrift Fuenf'].map(t => fr(t, 1417, 1700, 4800)).join('') +
    ['Info Eins', 'Info Zwei', 'Info Drei'].map(t => fr(t, 7090, 2000, 3400)).join('') + Array.from({ length: 14 }, (_, i) => PP(R('Rumpfzeile ' + (i + 1) + ' des Briefes.'))).join('') + BODY);   // BODY: uses the picture of the package
  // body lines that lie under a frame, and whether a click on such a line would reach it
  const under = pane => run(`const h=TAB.md.${pane},f=[...h.querySelectorAll('.page-box [data-docx-text-frame]')].map(e=>e.getBoundingClientRect());let n=0,miss=0,lines=0;
    for(const p of h.querySelectorAll('.page-content p')){if(p.closest('[data-docx-text-frame]')||!/Rumpfzeile/.test(p.textContent))continue;const g=document.createRange();g.selectNodeContents(p);
      for(const r of g.getClientRects()){if(r.width<2)continue;lines++;if(f.some(q=>r.left<q.right-1&&r.right>q.left+1&&r.top<q.bottom-1&&r.bottom>q.top+1))n++}
      p.scrollIntoView({block:'center'});const r=g.getClientRects()[0],e=document.elementFromPoint(r.left+3,r.top+r.height/2);if(!e||!p.contains(e))miss++}
    h.scrollTop=0;return{frames:f.length,lines,under:n,miss,floats:h.querySelectorAll('[data-layr-wrap]').length}`);
  const clear = u => u.frames === 2 && u.lines >= 14 && u.under === 0 && u.miss === 0 && u.floats === 2;
  await openWord('rahmen.docx', letter); await viewed(); const r1 = await under('pg'); await shot('frame-read');
  ok('Reading view: body text goes around the text frames', clear(r1), r1);
  await edit(); await sleep(300); const r2 = await under('ew'); await shot('frame-edit');
  ok('Edit mode: body text goes around the text frames and can be clicked', clear(r2), r2);
  pick('rahmen-gleich.docx'); await run(`return await mdSaveCur(false)`); const s0 = changed(letter, fs.readFileSync(D('rahmen-gleich.docx')));
  await clickAt('Rumpfzeile 3', 0); await typeText('BETREFF '); await press('Enter', 'Enter', 13, 0, '\r'); await sleep(500); const r3 = await under('ew');
  ok('Edit mode: typing and Enter next to a frame keep the text around it', r3.frames === 2 && r3.under === 0 && r3.floats === 2, r3);
  pick('rahmen-kopie.docx'); await run(`return await mdSaveCur(false)`); const b = fs.readFileSync(D('rahmen-kopie.docx')), xml = partsOf(b).get('word/document.xml');
  ok('The wrapping is never written into the Word file', s0.length === 0 && J(changed(letter, b)) === '["word/document.xml"]' && /BETREFF/.test(textOf(b)) && !/layr|shape-outside/i.test(xml), [s0, changed(letter, b)]);
  pick('rahmen.pdf'); await run(`await dxePdf(TAB);return 1`); await sleep(2000);
  const pdf = await run(`const d=await pdfjsLib.getDocument({data:Uint8Array.from(atob('${fs.readFileSync(D('rahmen.pdf')).toString('base64')}'),c=>c.charCodeAt(0))}).promise,p=await d.getPage(1),H=p.getViewport({scale:1}).height;
    return{pages:d.numPages,items:(await p.getTextContent()).items.filter(i=>i.str.trim()).map(i=>[i.str,i.transform[4],H-i.transform[5]])}`);
  // the frames in points from the top left of the sheet: x 70.85 to 310.85 from y 85, x 354.5 to 524.5 from y 100
  const hidden = pdf.items.filter(([t, x, y]) => !/Anschrift|Info|Kopfzeile/.test(t) && ((x > 70 && x < 309 && y > 90 && y < 150) || (x > 355 && x < 522 && y > 105 && y < 140)));
  ok('The exported PDF keeps the text around the frames', pdf.pages === 1 && pdf.items.some(i => /BETREFF/.test(i[0])) && hidden.length === 0, hidden);
  // full pages: the space is reserved before the page breaks are computed, so nothing under a frame and no line off the sheet
  const address = ['Anschrift Eins', 'Anschrift Zwei', 'Anschrift Drei', 'Anschrift Vier', 'Anschrift Fuenf'].map(t => fr(t, 1417, 1700, 4800)).join('') + ['Info Eins', 'Info Zwei', 'Info Drei'].map(t => fr(t, 7090, 2000, 3400)).join('');
  const lines = n => Array.from({ length: n }, (_, i) => PP(R('Rumpfzeile ' + (i + 1) + ' des Briefes.'))).join('');
  const sheets = pane => run(`const out=[];for(const box of TAB.md.${pane}.querySelectorAll('.page-box')){const c=box.querySelector('.page-content'),end=c.getBoundingClientRect().bottom+1,f=[...box.querySelectorAll('[data-docx-text-frame]')].map(e=>e.getBoundingClientRect());let under=0,cut=0;const nums=[];
    for(const p of c.querySelectorAll('p')){const m=!p.closest('[data-docx-text-frame]')&&/Rumpfzeile (\\d+)/.exec(p.textContent);if(!m)continue;nums.push(+m[1]);const g=document.createRange();g.selectNodeContents(p);
      for(const r of g.getClientRects()){if(r.width<2)continue;if(r.bottom>end)cut++;if(f.some(q=>r.left<q.right-1&&r.right>q.left+1&&r.top<q.bottom-1&&r.bottom>q.top+1))under++}}
    out.push({frames:f.length,under,cut,floats:c.querySelectorAll('[data-layr-wrap]').length,nums})}return out`);
  const whole = (s, n) => J(s.flatMap(p => p.nums)) === J(Array.from({ length: n }, (_, i) => i + 1)) && s.every(p => p.cut === 0);
  const brief = (s, n) => whole(s, n) && s[0].frames === 2 && s[0].floats === 2 && s.every(p => p.under === 0);
  for (const n of [40, 120]) {
    await run(`for(const t of TABS.slice())if(t.md){t.md.dirty=false;await tabClose(t)}return 1`);
    await openWord(`lang${n}.docx`, docx(address + lines(n) + BODY)); await viewed(); const v = await sheets('pg'); await shot('frame-long-read-' + n);
    await edit(); await sleep(300); const e = await sheets('ew'); await shot('frame-long-edit-' + n);
    ok(`A letter with ${n} lines keeps clear of the frames and on the sheets (reading and editing)`, brief(v, n) && brief(e, n) && (n < 100 || v.length > 2), [v, e].map(s => s.map(p => [p.under, p.cut, p.floats, p.nums.length])));
  }
  pick('lang.pdf'); await run(`await dxePdf(TAB);return 1`); await sleep(2500);
  const lp = await run(`const d=await pdfjsLib.getDocument({data:Uint8Array.from(atob('${fs.readFileSync(D('lang.pdf')).toString('base64')}'),c=>c.charCodeAt(0))}).promise,out=[];
    for(let i=1;i<=d.numPages;i++){const p=await d.getPage(i),H=p.getViewport({scale:1}).height;out.push((await p.getTextContent()).items.filter(i=>i.str.trim()).map(i=>[i.str,i.transform[4],H-i.transform[5],H]))}return out`);
  const under1 = lp[0].filter(([t, x, y]) => /Rumpf/.test(t) && ((x > 70 && x < 309 && y > 90 && y < 150) || (x > 355 && x < 522 && y > 105 && y < 140)));
  ok('The PDF of a long letter has every line, none under a frame or off the sheet', under1.length === 0 && lp.flat().filter(i => /Rumpfzeile/.test(i[0])).length === 120 && lp.flat().every(i => i[2] < i[3]), under1);
  // Docxodus does not break pages anew while typing (with or without frames): only the frames are checked here
  await run(`await tabSwitch(TABS.find(t=>t.md&&t.md.name==='lang120.docx'));await w(500);return 1`); await edit(); await sleep(500);
  await clickAt('Rumpfzeile 3 ', 0); await press('Enter', 'Enter', 13, 0, '\r'); await sleep(800); const en = await sheets('ew');
  ok('Edit mode: Enter on a full first page keeps the text around the frames', en[0].frames === 2 && en[0].floats === 2 && en[0].under === 0, en.map(p => [p.under, p.cut, p.floats, p.nums.length]));
  // the guard: frames on a full later page are not reserved in advance; there the floats are left out instead of pushing text off the sheet
  await run(`for(const t of TABS.slice())if(t.md){t.md.dirty=false;await tabClose(t)}return 1`);
  await openWord('seite2.docx', docx(lines(3) + PP('<w:r><w:br w:type="page"/></w:r>') + address + Array.from({ length: 80 }, (_, i) => PP(R('Rumpfzeile ' + (i + 4) + ' des Briefes.'))).join('') + BODY));
  await viewed(); const g = await sheets('pg'); const p2 = g.find(p => p.frames === 2);
  ok('Frames on a full later page: no text leaves the sheet, the floats are dropped there', whole(g, 83) && !!p2 && p2.floats === 0, g.map(p => [p.frames, p.under, p.cut, p.floats, p.nums.length]));
  // the holder of the floats counts as content: it must never leave page 1 empty
  const tall = PP(R('Hoch'), '<w:framePr w:w="9000" w:h="14300" w:hRule="exact" w:hSpace="141" w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="1417" w:y="1417"/>');
  for (const [n, what, body] of [['umbruch', 'a page break before the first block', PP(R('Rumpfzeile 1 des Briefes.'), '<w:pageBreakBefore/>') + address + lines(10).replace('Rumpfzeile 1 ', 'Zeile ')], ['hoch', 'a frame as high as the page', tall + lines(10)]]) {
    await run(`for(const t of TABS.slice())if(t.md){t.md.dirty=false;await tabClose(t)}return 1`);
    await openWord(n + '.docx', docx(body + BODY)); await viewed(); const v = await sheets('pg'); await shot('frame-' + n);
    ok(`Text frames with ${what}: no empty first page`, v.length === 1 && v[0].nums.includes(1), v.map(p => [p.frames, p.floats, p.nums.length]));
  }
  }
  // ---- review findings: each part starts from a fresh app without drafts
  const fresh = async () => { await kill(); fs.rmSync(D('close.txt'), { force: true }); for (const f of drafts()) fs.rmSync(f, { force: true }); await start(); await run(`$i('langDlg').hidden=true;flip(false)`); };
  const BREAK = `Object.defineProperty(TAB.md.ed,'version',{get(){throw new Error('wasm')}});tabDirty(TAB);await w(300);`;
  // a crashed editor: closing without saving keeps the draft
  await fresh(); await openWord('tot.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('RETTE '); await sleep(4500);
  await run(`${BREAK}await tabClose(TAB);await tabClose(TAB);return 1`); await sleep(500);
  const k1a = draftText('tot.docx');
  await open('tot.docx', 'docx'); const k1b = await viewed();
  await edit(); await run(`${BREAK}return 1`); fs.writeFileSync(D('close.txt'), '1'); await run(`setTimeout(()=>window.close(),50);return 1`); await sleep(4000);
  const k1c = draftText('tot.docx');
  ok('A crashed editor keeps its draft when the tab or the window is closed without saving; reopening restores it', k1a.includes('RETTE Erster') && /RETTE Erster/.test(k1b.text) && k1c.includes('RETTE Erster'), [k1a.slice(0, 40), k1b.text.slice(0, 40), k1c.slice(0, 40)]);
  // a slow or too large document never loses the draft it already has
  await fresh(); await openWord('langsam.docx', docx()); await edit(); await clickAt('Erster', 0);
  await run(`const e=TAB.md.ed,s=e.save.bind(e);window.__save=s;e.save=()=>{const a=performance.now();while(performance.now()-a<700);return s()};return 1`); await typeText('LANGSAM '); await sleep(6000);
  const k2a = [draftText('langsam.docx').includes('LANGSAM'), await run('return !!TAB.md.noRec')];
  await run(`TAB.md.ed.save=()=>{const a=new Uint8Array(11e6);a.set(__save());return a};return 1`); await typeText('ZUVIEL '); await sleep(10000);
  const k2b = [draftText('langsam.docx').includes('LANGSAM'), await run(`return[shown('dxNoRec'),/neuere Änderungen/i.test($i('dxNoRec').textContent)]`)];
  ok('A slow save still writes the draft; over the size limit the older draft stays and the note says so', J(k2a) === '[true,false]' && J(k2b) === '[true,[true,true]]', [k2a, k2b]);
  // the exported PDF keeps only web, mail and in-document links
  await fresh();
  const targets = ['https://example.org/ok', 'mailto:a@example.org', 'geheim/notiz.txt', '../x.docx', 'file:///etc/hostname', '\\\\server\\share\\x', 'ftp://example.org/f'];
  const lrel = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/header" Target="header1.xml"/>${targets.map((t, i) => `<Relationship Id="rL${i}" Type="${REL}/hyperlink" Target="${t}" TargetMode="External"/>`).join('')}</Relationships>`;
  const lbody = targets.map((t, i) => PP(`<w:hyperlink r:id="rL${i}">${R('Link' + i)}</w:hyperlink>`)).join('') + PP('<w:hyperlink w:anchor="fehlt">' + R('Anker') + '</w:hyperlink>');
  const lparts = []; { const { entries } = readIndex(docx(lbody)); const b = docx(lbody); for (const [n, e] of entries) lparts.push({ name: n, data: n === 'word/_rels/document.xml.rels' ? X + lrel : inflate(b, e) }); }
  await openWord('verweise.docx', zip(lparts)); await viewed(); pick('verweise.pdf');
  const hrefs = await run(`return[...TAB.md.pg.querySelectorAll('a[href]')].map(a=>a.getAttribute('href'))`);
  await run(`await dxePdf(TAB);return 1`); await sleep(2000);
  const urls = await run(`const d=await pdfjsLib.getDocument({data:Uint8Array.from(atob('${fs.readFileSync(D('verweise.pdf')).toString('base64')}'),c=>c.charCodeAt(0))}).promise,out=[];for(let i=1;i<=d.numPages;i++)for(const a of await(await d.getPage(i)).getAnnotations())if(a.subtype==='Link'&&(a.unsafeUrl||a.url))out.push(a.unsafeUrl||a.url);return out.sort()`);
  ok('The exported PDF has no relative, file, network-share or other links', J(urls) === J(['https://example.org/ok', 'mailto:a@example.org']), [hrefs, urls]);
  // a restored draft says when its file changed, is gone or cannot be read
  await fresh();
  for (const n of ['gleich4', 'neu4', 'weg4', 'kaputt4']) { await openWord(n + '.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('ENTWURF '); await sleep(4500); }
  await kill(); fs.writeFileSync(D('neu4.docx'), docx(PP(R('Neue Fassung.')))); fs.rmSync(D('weg4.docx')); fs.writeFileSync(D('kaputt4.docx'), 'kein zip');
  const notes4 = async () => { const o = {}; for (const n of ['gleich4', 'neu4', 'weg4', 'kaputt4']) o[n] = await run(`const t=TABS.find(t=>t.md&&t.md.name==='${n}.docx');if(!t)return null;await tabSwitch(t);await w(200);return['dxChg','dxGone','dxUnread'].filter(i=>$i(i)&&shown(i)).join()`); return o; };
  await start(); await run(`$i('langDlg').hidden=true;flip(false);await w(1000)`); const k4a = await notes4();
  await run(`await tabSwitch(TABS.find(t=>t.md&&t.md.name==='neu4.docx'));return 1`); await viewed(); await edit(); await clickAt('Erster', 0); await typeText('WEITER '); await sleep(4500);
  await kill(); await start(); await run(`$i('langDlg').hidden=true;flip(false);await w(1000)`); const k4b = await notes4();
  const want4 = { gleich4: '', neu4: 'dxChg', weg4: 'dxGone', kaputt4: 'dxUnread' };
  ok('A restored Word draft tells that its file changed, is missing or cannot be read, also after further edits', J(k4a) === J(want4) && J(k4b) === J(want4), [k4a, k4b]);
  // a draft that could not be taken is tried again without further typing
  await fresh(); await openWord('nochmal.docx', docx()); await edit(); await clickAt('Erster', 0);
  const dd = path.join(userData() || path.join(profile, 'Layr'), 'md-drafts'); fs.rmSync(dd, { recursive: true, force: true }); fs.mkdirSync(path.dirname(dd), { recursive: true }); fs.writeFileSync(dd, 'x');
  await typeText('SCHREIB '); await sleep(4500); fs.rmSync(dd); await sleep(5000);
  const k5a = draftText('nochmal.docx').includes('SCHREIB');
  await openWord('lehnt.docx', docx()); await edit(); await clickAt('Erster', 0);
  await run(`const m=TAB.md;m.ed.flushActiveBlock=()=>{delete m.ed.flushActiveBlock;return false};return 1`); await typeText('ABGELEHNT '); await sleep(9000);
  const k5b = draftText('lehnt.docx').includes('ABGELEHNT');
  await fresh(); await openWord('bleibt.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('OFFEN ');
  await run(`dxeCommit(TAB);const t=TAB,real=tabEnter;tabEnter=async()=>false;try{await tabClose(t);await tabClose(t)}finally{tabEnter=real}return TABS.includes(t)`); await sleep(5000);
  const k5c = draftText('bleibt.docx').includes('OFFEN');
  ok('A draft is planned again after a failed write, a refused paragraph and a close that was given up', k5a && k5b && k5c, [k5a, k5b, k5c]);
  // a new, never saved document with nothing but notes is unsaved: tab, window and crash keep it; a discard removes its notes
  await fresh();
  const newDoc = () => run(`await mdNewWord();for(let i=0;i<300&&!(TAB.md&&TAB.md.ed);i++)await w(100);await w(300);return TAB.md.key`);
  const note = v => run(`$i('ntText').value=${J(v)};$i('ntText').dispatchEvent(new Event('input'));await w(700);return tabDirty(TAB)`);
  const keys = () => run(`return Object.keys(localStorage).filter(k=>k.includes('untitled:'))`);
  const word = () => run(`return TABS.filter(t=>t.md).length`);
  // asks the window to close, like its close button (window.close() of the page would skip the question)
  const closeWindow = async () => { const b = new WebSocket((await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl);
    await new Promise((res, rej) => { b.onopen = res; b.onerror = rej; }); b.send(J({ id: 1, method: 'Browser.close' })); await sleep(500); try { b.close(); } catch (e) {} };
  await newDoc(); const ue1 = await note('NUR NOTIZ'), ue2 = await note(''); await note('NUR NOTIZ');
  const uc1 = await run(`await tabClose(TAB);await w(300);return[TABS.filter(t=>t.md).length,toastText()]`);
  await sleep(4000); await kill(); await start(); await run(`$i('langDlg').hidden=true;flip(false);await w(1000)`);
  const uc2 = await run(`const t=TABS.find(t=>t.md&&t.md.untitled);if(!t)return null;await tabSwitch(t);await w(300);return[tabDirty(t),$i('ntText').value]`);
  await run(`await tabClose(TAB);await tabClose(TAB);await w(300);return 1`); const uc3 = [await word(), await keys(), drafts().length];
  await newDoc(); const uc4 = await run(`addTask('NUR AUFGABE',false);await tabClose(TAB);return[TABS.filter(t=>t.md).length,(await __wbState()).dirty]`);
  await sleep(4500); fs.writeFileSync(D('close.txt'), '1'); await closeWindow(); await sleep(4000);
  await kill(); fs.rmSync(D('close.txt')); await start(); await run(`$i('langDlg').hidden=true;flip(false);await w(1000)`); const uc5 = [await word(), await keys()];
  await newDoc(); const uc6 = await run(`$i('ntText').value='SOFORT';$i('ntText').dispatchEvent(new Event('input'));await tabClose(TAB);return TABS.filter(t=>t.md).length`);
  pick('notiz.docx'); const uc7 = await run(`const r=await __wbSaveForClose();await w(300);return[r,tabDirty(TAB),$i('ntText').value]`), uc8 = await keys();
  ok('A new document with only notes or tasks is unsaved and survives a crash; discarding or saving it removes its untitled notes',
    ue1 === true && ue2 === false && uc1[0] === 1 && /Nicht gespeichert/.test(uc1[1]) && J(uc2) === '[true,"NUR NOTIZ"]' && J(uc3) === '[0,[],0]' && J(uc4) === '[1,true]' && J(uc5) === '[0,[]]' && uc6 === 1 && J(uc7) === '[true,false,"SOFORT"]' && uc8.length === 0 && fs.existsSync(D('notiz.docx')),
    [ue1, ue2, uc1, uc2, uc3, uc4, uc5, uc6, uc7, uc8]);
  // an editor that throws in one operation never costs the draft when the tab is closed without saving
  { const got = {};
    for (const [what, code] of Object.entries({ save: `TAB.md.ed.save=()=>{throw new Error('oom')};await mdSaveCur(false);`, undo: `TAB.md.ed.undo=()=>{throw new Error('x')};mdHistGo(-1);`,
      format: `TAB.md.ed.format=()=>{throw new Error('x')};const g=getSelection(),r=document.createRange(),n=document.createTreeWalker(TAB.md.ew.querySelector('.page-content'),4).nextNode();r.setStart(n,0);r.setEnd(n,3);g.removeAllRanges();g.addRange(r);dxeFormat('bold');`,
      list: `TAB.md.ed.toggleList=()=>{throw new Error('x')};dxeList('bullet');`, text: `const s=TAB.md.ed.save;TAB.md.ed.save=()=>{throw new Error('x')};await dxeText(TAB).catch(()=>{});TAB.md.ed.save=s;`,
      view: `const e=TAB.md.ed,s=e.save.bind(e);let n=0;e.save=()=>{if(n++)throw new Error('x');return s()};$i('mdBtnRead').click();await w(1000);` })) {   // the second save is the one of the reading view
      await fresh(); await openWord(what + '.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('RETTE '); await sleep(4500); pick(what + '-kopie.docx');
      await run(`try{${code}}catch(e){}await w(200);await tabClose(TAB);await tabClose(TAB);return 1`); await sleep(500);
      got[what] = draftText(what + '.docx').includes('RETTE Erster');
    }
    await fresh(); await openWord('danach.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('GUT '); await sleep(4500); pick('danach-kopie.docx');
    await run(`TAB.md.ed.toggleList=()=>{throw new Error('x')};try{dxeList('bullet')}catch(e){}await mdSaveCur(false);return 1`); await sleep(500);
    got.savedAfter = !draftOf('danach.docx');
    ok('A throwing editor keeps the recovery draft when the tab is closed; a successful save removes it again', Object.values(got).every(Boolean), got); }
  // a crash while the save dialog is open: the successful copy does not give up the draft
  { await fresh(); await openWord('dialog.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('RETTE '); await sleep(4500);
    await fs.promises.writeFile(D('hold'), ''); pick('dialog-kopie.docx'); await run(`window.__p=mdSaveCur(false);return 1`); await sleep(300);
    await run(`${BREAK}return 1`); fs.unlinkSync(D('hold'));
    await run(`await __p;await tabClose(TAB);await tabClose(TAB);return 1`); await sleep(500);
    ok('A crash while the save dialog is open keeps the recovery draft after the copy', fs.existsSync(D('dialog-kopie.docx')) && draftText('dialog.docx').includes('RETTE Erster')); }
  // typing without a pause still gets a draft after a while
  { await fresh(); await openWord('dauernd.docx', docx()); await edit(); await clickAt('Erster', 0);
    for (let i = 0; i < 16; i++) { await typeText('DAUER '); await sleep(900); }
    const got = draftText('dauernd.docx').includes('DAUER');
    ok('Typing without a pause gets a draft too', got); }
  // the file a new document was saved to counts as open in its tab
  { await fresh(); await run(`await mdNewWord();for(let i=0;i<300&&!(TAB.md&&TAB.md.ed);i++)await w(100);await w(300);return 1`);
    pick('neu-a.docx'); await run(`return await mdSaveCur(false)`); await openWord('daneben.docx', docx());
    const n = await run(`return TABS.filter(t=>t.md).length`); const o = await open('neu-a.docx', 'docx');
    const got = await run(`await w(300);return[TABS.filter(t=>t.md).length,TAB.md.name,!!TAB.md.untitled]`);
    ok('A saved new document cannot be opened a second time', o === false && got[0] === n && got[1] === 'neu-a.docx' && got[2], [o, n, got]); }
  // after a save, a document that was too large for a draft is tried again
  { await fresh(); await openWord('wachs.docx', docx()); await edit(); await clickAt('Erster', 0);
    await run(`const e=TAB.md.ed,s=e.save.bind(e);e.save=()=>{const a=new Uint8Array(11e6);a.set(s());return a};return 1`); await typeText('GROSS '); await sleep(4500);
    const a = await run(`return[!!TAB.md.noRec,shown('dxNoRec')]`);
    pick('wachs-kopie.docx'); const b = await run(`delete TAB.md.ed.save;await mdSaveCur(false);await w(300);return[!!TAB.md.noRec,shown('dxNoRec')]`);
    await clickAt('GROSS', 0); await typeText('KLEIN '); await sleep(4500);
    const c = draftText('wachs.docx').includes('KLEIN');
    ok('A save ends the "too large for recovery" state, later changes get a draft again', J(a) === '[true,true]' && J(b) === '[false,false]' && c, [a, b, c]); }
  // the editor does not break its pages again while typing: the PDF still holds every line (temporary layout, removed afterwards)
  { await fresh();
    const lines = (n) => Array.from({ length: n }, (_, i) => PP(R(`AA${String(i + 1).padStart(3, '0')} Zeile mit etwas Text.`))).join('');
    const names = (tag, n) => Array.from({ length: n }, (_, i) => tag + String(i + 1).padStart(3, '0'));
    await openWord('zaehlen.docx', docx(lines(100))); await viewed();
    const full = await run(`return TAB.md.pg.querySelector('.page-content').querySelectorAll('p').length`);
    const left = () => run(`return[TAB.md.pane.querySelectorAll('.dxe').length,document.querySelectorAll('#lpRoot > *').length,document.documentElement.classList.contains('printing')]`);
    const exp = async n => { pick(n); return await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());await dxePdf(TAB);return toastText()`); };
    const pdfText = n => run(`const d=await pdfjsLib.getDocument({data:Uint8Array.from(atob('${fs.readFileSync(D(n)).toString('base64')}'),c=>c.charCodeAt(0))}).promise,out=[];for(let i=1;i<=d.numPages;i++)out.push((await(await d.getPage(i)).getTextContent()).items.map(x=>x.str).join(''));return out.join('').replace(/\\s+/g,'')`);
    const hidden = () => run(`return[...TAB.md.ew.querySelectorAll('.page-box')].reduce((n,b)=>{const y=b.getBoundingClientRect().bottom-2;return n+[...b.querySelectorAll('.page-content p')].filter(p=>p.getBoundingClientRect().top>=y).length},0)`);
    for (const [what, count, added] of [['Enter on a full page', full, 8], ['several new pages', full * 2, full + 10]]) {
      const file = `voll${added}.docx`; await openWord(file, docx(lines(count))); await viewed(); await edit(); await run(`window.__src=TAB;TAB.md.noRec=true;return 1`);   // no recovery draft: its timer would take the typed line in first
      await clickAt('AA' + String(full).padStart(3, '0'), 0); await press('End', 'End', 35);
      for (let i = 0; i < added; i++) { await press('Enter', 'Enter', 13, 0, '\r'); await typeText(`NN${String(i + 1).padStart(3, '0')} neu`); }
      const before = [await hidden(), await run(`return TAB.md.typed`), await left()];
      const t = await exp(file + '.pdf'); await sleep(2000); await run(`await tabSwitch(__src);return 1`);
      const txt = await pdfText(file + '.pdf'), missing = [...names('AA', count), ...names('NN', added)].filter(m => !txt.includes(m));
      const after = await left();
      ok(`Export while editing keeps every line (${what}), also the one being typed`, before[0] > 0 && before[1] === true && t.startsWith('Exportiert als') && missing.length === 0 && J(after) === J(before[2]), [before, t, missing.length, missing.slice(0, 3), after]);
    }
    const base = await left(), cancelled = await exp(''), c = await left();
    await run(`window.__save=TAB.md.ed.save;TAB.md.ed.save=()=>{throw new Error('x')};return 1`);   // fails after the temporary pane is in place
    const failedText = await exp('fehler.pdf'), f = await left();
    await run(`TAB.md.ed.save=__save;return 1`);
    await typeText(' WEITER'); const goes = await run(`return TAB.md.ew.textContent.includes('WEITER')`);
    // afterprint of the first export must not empty the print view of the second one
    const big = 600; await openWord('gross.docx', docx(lines(big))); await viewed(); await edit(); await run(`window.__src=TAB;return 1`);
    pick(''); await run(`window.__ap=0;addEventListener('afterprint',()=>__ap++);await dxePdf(TAB);return 1`);
    const again = await exp('gross.pdf'); await sleep(2000); await run(`await tabSwitch(__src);return 1`);
    const txt = again.startsWith('Exportiert als') && await pdfText('gross.pdf');
    // the race itself depends on timing: check the guard directly, a late afterprint while an export is running
    const kept = await run(`const d=document.documentElement,r=$i('lpRoot');PR.busy=true;r.textContent='x';d.classList.add('printing');dispatchEvent(new Event('afterprint'));await w(600);const k=[r.textContent,d.classList.contains('printing')];PR.busy=false;prCleanup();return k`);
    ok('Cancel, then export again at once: the large PDF holds every line, a late afterprint leaves a running export alone', !!txt && names('AA', big).every(m => txt.includes(m)) && J(kept) === '["x",true]', [again, txt && names('AA', big).filter(m => !txt.includes(m)).length, kept, await run(`return __ap`)]);
    // left while the pages are built: a hint instead of silence, nothing is written
    pick('weg.pdf'); const pages = await left(), gone = await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());const t=TAB,p=dxePdf(t);await tabSwitch(TABS.find(x=>x!==t));await p;const r=toastText();await tabSwitch(t);return r`);
    ok('Switching tabs while the export builds says so and writes nothing', /Tab wurde gewechselt/.test(gone) && !fs.existsSync(D('weg.pdf')) && J(await left()) === J(pages), [gone, pages, await left()]);
    ok('A cancelled or failed export leaves no temporary pages behind, and typing goes on', cancelled === 'Seiten werden aufgebaut…' && /nicht erstellt/.test(failedText) && !fs.existsSync(D('fehler.pdf')) && J(c) === J(base) && J(f) === J(base) && goes, [base, c, f, failedText, goes]); }
  // ---- drawing with the pen: a floating, transparent PNG anchored to the nearest paragraph, saved in the .docx
  {
    let body = BODY; for (let i = 1; i <= 30; i++) body += PP(R(`Zeile ${String(i).padStart(2, '0')} mit etwas Fliesstext zum Bemalen.`));
    const orig = docx(body); await openWord('malen.docx', orig); await viewed(); await edit(); await run(`window.__src=TAB;return 1`);
    const imgs = () => run(`const ed=TAB.md.ed,B=ed.exports.DocxSessionBridge;return JSON.parse(B.ListImages(ed.sessionHandle,31)).filter(i=>i.altText==='layr-drawing').map(i=>{const e=[...TAB.md.ew.querySelectorAll('.page-box .page-content [data-anchor]')].find(e=>ed.anchorIdOf(e)===i.anchorId);return{para:e?e.textContent.slice(0,8):'?',place:i.placement}})`);
    const boxOf = (pane = 'ew') => run(`return[...TAB.md.${pane}.querySelectorAll('.page-box img[alt=layr-drawing]')].map(i=>{const b=i.getBoundingClientRect(),p=i.closest('.page-box').getBoundingClientRect(),k=i.closest('.page-box').offsetWidth/p.width;return[(b.left-p.left)*k,(b.top-p.top)*k,b.width*k,b.height*k].map(Math.round)})`);
    const rectOf = needle => run(`const e=[...TAB.md.ew.querySelectorAll('.page-box p')].find(e=>e.textContent.startsWith(${J(needle)}));e.scrollIntoView({block:'center'});await w(200);const b=e.getBoundingClientRect();return{x:b.left,y:b.top,h:b.height}`);
    const stroke = async pts => { for (const [i, [x, y]] of pts.entries()) await cdp('Input.dispatchMouseEvent', { type: i ? 'mouseMoved' : 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }); const [x, y] = pts.at(-1); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); await sleep(1500); };
    // where the picture has to be: the stroke's box plus half the line width and 1 px, in page coordinates at 100 %
    const want = (pts, page = 0) => run(`const P=${J(pts)},b=[...TAB.md.ew.querySelectorAll('.page-box')][${page}],p=b.getBoundingClientRect(),k=b.offsetWidth/p.width,pad=S.lw*96/72/2+1,x=P.map(a=>(a[0]-p.left)*k),y=P.map(a=>(a[1]-p.top)*k);return[Math.min(...x)-pad,Math.min(...y)-pad,Math.max(...x)-Math.min(...x)+2*pad,Math.max(...y)-Math.min(...y)+2*pad]`);
    const near = (a, b, t = 3) => !!a && a.every((v, i) => Math.abs(v - b[i]) <= t);
    const ui = () => run(`return{btn:shown('dxDraw'),on:$i('dxDraw').getAttribute('aria-pressed'),pen:shown('dxPen'),undo:!$i('dxUndo').disabled,dirty:tabDirty(TAB),toast:toastText()}`);

    await clickAt('Zeile 02', 0); await typeText('VOR ');
    const u0 = await ui(); await run(`$i('dxDraw').click();return 1`); await run(`$i('dxPen').querySelector('[data-c="#d62828"]').click();const r=$i('dxLw');r.value=4;r.dispatchEvent(new Event('input'));return 1`);
    const u1 = await ui();
    ok('Drawing: the toolbar toggle shows colour and width', u0.btn && u0.on === 'false' && !u0.pen && u1.on === 'true' && u1.pen && await run(`return S.color==='#d62828'&&S.lw===4&&$i('lw').value==='4'`), [u0, u1]);
    const a = await rectOf('Zeile 10'), pts = [[a.x + 250, a.y + 4], [a.x + 300, a.y + 60], [a.x + 360, a.y + 20], [a.x + 420, a.y + 90]], w1 = await want(pts);
    await stroke(pts); await shot('draw-one');
    const i1 = await imgs(), b1 = await boxOf(), u2 = await ui(), typed = await run(`return TAB.md.ew.textContent.includes('VOR Zeile 02')&&!TAB.md.typed`);
    ok('A stroke becomes one floating picture anchored to the nearest paragraph, where it was drawn; the typed paragraph is kept', i1.length === 1 && i1[0].para === 'Zeile 10' && i1[0].place === 'floating' && near(b1[0], w1) && u2.dirty && u2.undo && typed, [i1, b1, w1, u2, typed]);
    await typeText('NACH '); const caret = await run(`return TAB.md.ew.textContent.includes('VOR NACH Zeile 02')`);
    ok('Typing goes on where the caret was while drawing is on', caret, await run(`return[...TAB.md.ew.querySelectorAll('.page-box p')].filter(p=>/VOR|NACH/.test(p.textContent)).map(p=>p.textContent.slice(0,20))`));
    await press('z', 'KeyZ', 90, 2); await sleep(500); await press('z', 'KeyZ', 90, 2); await sleep(700);
    const z1 = [await imgs(), await boxOf(), await run(`return TAB.md.ew.textContent.includes('NACH')`)];
    await press('y', 'KeyY', 89, 2); await sleep(700); const z2 = [await imgs(), await boxOf()];
    ok('Undo takes the drawing away, redo brings it back', z1[0].length === 0 && z1[1].length === 0 && !z1[2] && z2[0].length === 1 && near(z2[1][0], w1), [z1, z2]);
    // a second one, zoomed out, and one that may not be: the header
    await run(`mdZoom(.8);return 1`); await sleep(500);
    const c = await rectOf('Zeile 20'), pts2 = [[c.x + 100, c.y + 5], [c.x + 180, c.y + 30]], w2 = await want(pts2); await stroke(pts2);
    const b2 = await boxOf(); await run(`mdZoom(1);return 1`); await sleep(500);
    ok('Drawing on zoomed pages lands where the pointer was', (await imgs()).length === 2 && b2.some(b => near(b, w2)), [b2, w2]);
    const h = await run(`const e=TAB.md.ew.querySelector('.page-box .page-header [data-anchor], .page-box .page-header p');e.scrollIntoView({block:'center'});await w(300);const b=e.getBoundingClientRect();document.querySelectorAll('.toast').forEach(x=>x.remove());return{x:b.left+10,y:b.top+b.height/2,v:TAB.md.ed.version}`);
    await stroke([[h.x, h.y], [h.x + 40, h.y + 2]]);
    const hr = await run(`return[TAB.md.ed.version,toastText()]`);
    ok('No drawing in the header: a hint, the document unchanged', hr[0] === h.v && /Kopf- und Fußzeilen/.test(hr[1]) && (await imgs()).length === 2, [h, hr]);
    // draw mode off: a click on the drawing reaches the text under it
    await run(`$i('dxDraw').click();return 1`);
    const d = await rectOf('Zeile 10'); const through = await run(`const i=[...TAB.md.ew.querySelectorAll('.page-box img[alt=layr-drawing]')][0],b=i.getBoundingClientRect();return[...[.1,.5,.9].map(f=>document.elementFromPoint(b.left+b.width*f,b.top+b.height*f).tagName),getComputedStyle(i).pointerEvents,TAB.md.ew.classList.contains('draw')]`);
    const v = await run(`return TAB.md.ed.version`); await click(d.x + 300, d.y + d.h / 2); await typeText('DURCH'); const t2 = await run(`return[...TAB.md.ew.querySelectorAll('.page-box p')].find(p=>p.textContent.includes('Zeile 10')).textContent`);
    ok('Outside draw mode clicks go through the drawing into the text', !through.slice(0, 3).includes('IMG') && through[3] === 'none' && through[4] === false && /DURCH/.test(t2) && (await imgs()).length === 2, [through, t2, v]);
    // the recovery draft holds the pictures
    await sleep(4500);
    const media = buf => [...partsOf(buf).keys()].filter(n => /media\//.test(n)).length;
    const dr = [draftOf('malen.docx')].filter(Boolean).map(d => Buffer.from(d.docx, 'base64'));
    ok('The recovery draft holds the drawings', dr.some(b => media(b) === 3), [drafts().map(f => path.basename(f)), dr.map(media)]);
    pick('gemalt.docx'); const saved = await run(`await dxeSave(TAB);return toastText()`); const out = fs.readFileSync(D('gemalt.docx'));
    const xml = partsOf(out).get('word/document.xml'), anchors = xml.match(/<(?:wp:)?anchor [\s\S]*?<\/(?:wp:)?anchor>/g) || [], diff = changed(orig, out), ids = [...xml.matchAll(/<(?:wp:)?docPr[^>]*\bid="(\d+)"/g)].map(m => m[1]);
    ok('The saved file has both drawings as anchored pictures, the other parts are untouched', /Gespeichert/.test(saved) && anchors.length === 2 && anchors.every(x => /wrapNone/.test(x) && /relativeFrom="paragraph"/.test(x) && /layr-drawing/.test(x)) && media(out) === 3 && new Set(ids).size === 3 &&
      diff.every(n => n === 'word/document.xml' || n === 'word/_rels/document.xml.rels' || n === '[Content_Types].xml' || /media\//.test(n)) && /VOR Zeile 02/.test(textOf(out)) && /Zeile 30/.test(textOf(out)), [saved, anchors.length, media(out), ids, diff]);
    await run(`mdView(TAB,'read',true);return 1`); await viewed();
    const rb = await boxOf('pg'); ok('The reading view shows the drawings', rb.length === 2 && rb.some(b => near(b, w1)), [rb, w1]);
    pick('gemalt.pdf'); await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());await dxePdf(TAB);return 1`); await sleep(3000);
    const n = await run(`const d=await pdfjsLib.getDocument({data:Uint8Array.from(atob('${fs.readFileSync(D('gemalt.pdf')).toString('base64')}'),c=>c.charCodeAt(0))}).promise,l=await(await d.getPage(1)).getOperatorList();return l.fnArray.filter(f=>f===pdfjsLib.OPS.paintImageXObject).length`);
    ok('The PDF export holds the drawings', n >= 3, n);
    await run(`await tabSwitch(__src);return 1`);
    await openWord('gemalt2.docx', out); await viewed(); await edit();
    const re = await boxOf(); ok('A reopened file shows the drawings at the same place', re.length === 2 && re.some(b => near(b, w1)) && (await imgs()).map(i => i.para).join() === 'Zeile 10,Zeile 20', [re, w1, await imgs()]);
    // a failure of the engine leaves the document as it was
    await run(`const B=TAB.md.ed.exports.DocxSessionBridge;window.__ins=B.InsertImage;B.InsertImage=()=>{throw new Error('x')};$i('dxDraw').click();document.querySelectorAll('.toast').forEach(x=>x.remove());return 1`);
    const f = await rectOf('Zeile 05'), v3 = await run(`return TAB.md.ed.version`); await stroke([[f.x + 50, f.y], [f.x + 90, f.y + 20]]);
    const er = await run(`const r=[TAB.md.ed.version,toastText(),document.querySelectorAll('.dx-stroke').length];TAB.md.ed.exports.DocxSessionBridge.InsertImage=__ins;return r`);
    ok('A failed insert leaves the document unchanged and says so', er[0] === v3 && /unverändert/.test(er[1]) && er[2] === 0 && (await imgs()).length === 2, [v3, er]);
    // a table cell, and a second page
    const cell = t => `<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>${PP(R(t))}</w:tc>`;
    let tb = PP(R('Vor der Tabelle.')) + `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid><w:tr>${cell('Zelle A')}${cell('Zelle B')}</w:tr></w:tbl>`;
    for (let i = 1; i <= 90; i++) tb += PP(R(`Reihe ${String(i).padStart(2, '0')} mit etwas Fliesstext.`));
    await openWord('tabelle.docx', docx(tb)); await viewed(); await edit(); await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());$i('dxDraw').click();return 1`);
    const tc = await rectOf('Zelle A'), cellB = await run(`const b=[...TAB.md.ew.querySelectorAll('.page-box p')].find(p=>p.textContent==='Zelle B').getBoundingClientRect();return{x:b.left,y:b.top}`);
    const p3 = [[cellB.x + 60, cellB.y + 3], [cellB.x + 130, cellB.y + 40]], w3 = await want(p3); await stroke(p3); const t3 = [await imgs(), await boxOf()];
    ok('A drawing in a table cell lands where it was drawn', t3[0].length === 1 && t3[0][0].para === 'Zelle B' && near(t3[1][0], w3), [t3, w3, tc.h]);
    const two = await run(`const e=[...TAB.md.ew.querySelectorAll('.page-box')][1].querySelector('.page-content p:nth-of-type(5)')||[...TAB.md.ew.querySelectorAll('.page-box')][1].querySelectorAll('.page-content p')[4];e.scrollIntoView({block:'center'});await w(300);const b=e.getBoundingClientRect();return{x:b.left,y:b.top,t:e.textContent.slice(0,8)}`);
    const p4 = [[two.x + 300, two.y + 3], [two.x + 380, two.y + 50]], w4 = await want(p4, 1); await stroke(p4);
    const t4 = [await imgs(), await run(`const P=[...TAB.md.ew.querySelectorAll('.page-box')][1],i=P.querySelector('img[alt=layr-drawing]');if(!i)return null;const b=i.getBoundingClientRect(),p=P.getBoundingClientRect(),k=P.offsetWidth/p.width;return[(b.left-p.left)*k,(b.top-p.top)*k,b.width*k,b.height*k].map(Math.round)`)];
    ok('A drawing on the second page stays on it, at the paragraph there', t4[0].length === 2 && t4[0].some(i => i.para === two.t) && near(t4[1], w4), [two.t, t4, w4]);
    // ---- buffered strokes: nothing typed or drawn is lost, pictures stay small
    const F = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> DATE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + R('Feldzeile') + '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const fresh = async (n, b = body) => { await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());return 1`); await openWord(n, docx(b)); await viewed(); await edit(); await run(`$i('dxDraw').click();window.__n=0;const ed=TAB.md.ed,f=ed.refresh.bind(ed);ed.refresh=()=>{__n++;f()};return 1`); };
    const mouse = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...(type === 'mouseReleased' ? {} : { buttons: 1 }) });
    const quick = async (x, y, dx = 40, dy = 20) => { await mouse('mousePressed', x, y); await mouse('mouseMoved', x + dx, y + dy); await mouse('mouseReleased', x + dx, y + dy); };
    const pics = () => run(`const ed=TAB.md.ed;return JSON.parse(ed.exports.DocxSessionBridge.ListImages(ed.sessionHandle,31)).filter(i=>i.altText==='layr-drawing').map(i=>i.intrinsicWidthPixels*i.intrinsicHeightPixels)`);
    const kept = async n => { pick(n); await run(`await dxeSave(TAB);return 1`); const p = partsOf(fs.readFileSync(D(n))); return { text: textOf(fs.readFileSync(D(n))), n: (p.get('word/document.xml').match(/<(?:wp:)?anchor /g) || []).length }; };
    { await fresh('waehrend.docx'); await run(`$i('dxDraw').click();return 1`); await clickAt('Zeile 02', 0); await run(`$i('dxDraw').click();return 1`);
      const p = await rectOf('Zeile 10'); await mouse('mousePressed', p.x + 250, p.y + 4); await typeText('WAEHREND '); await mouse('mouseMoved', p.x + 300, p.y + 30); await mouse('mouseReleased', p.x + 300, p.y + 30); await sleep(2000);
      const dom = await run(`return TAB.md.ew.textContent.includes('WAEHREND Zeile 02')`), f = await kept('waehrend-k.docx');
      ok('Text typed while a stroke is drawn stays on screen and in the saved file', dom && /WAEHREND Zeile 02/.test(f.text) && f.n === 1, [dom, f.n]); }
    { await fresh('gross-strich.docx'); const p = await rectOf('Zeile 03'); await quick(p.x, p.y, 500, 400); await sleep(2000); const q = await pics();
      ok('A large stroke is a picture of at most one megapixel', q.length === 1 && q[0] <= 1e6 && q[0] > 5e5, q);
      await run(`const B=TAB.md.ed.exports.DocxSessionBridge;window.__li=B.ListImages;B.ListImages=()=>JSON.stringify(Array.from({length:100},(x,i)=>({targetPartUri:'/m'+i,intrinsicWidthPixels:10,intrinsicHeightPixels:10})));document.querySelectorAll('.toast').forEach(x=>x.remove());return 1`);
      await quick(p.x, p.y + 100); await sleep(2000);
      const full = await run(`TAB.md.ed.exports.DocxSessionBridge.ListImages=__li;return[toastText(),TAB.md.ew.querySelectorAll('.dx-pending').length]`);
      ok('A document full of pictures takes no further drawing and says so', /zu viele oder zu große Bilder/.test(full[0]) && full[1] === 0 && (await pics()).length === 1, full); }
    { await fresh('buendel.docx'); const p = await rectOf('Zeile 10'); await quick(p.x + 100, p.y + 4); await quick(p.x + 150, p.y + 10); await quick(p.x + 190, p.y + 4);
      const before = await run(`return[__n,TAB.md.ew.querySelectorAll('.dx-pending').length,tabDirty(TAB)]`); await sleep(2000); const after = [await run(`return[__n,TAB.md.ew.querySelectorAll('.dx-pending').length]`), (await pics()).length];
      ok('Strokes in quick succession are shown at once and become one picture, the pages built once', J(before) === '[0,1,true]' && J(after) === '[[1,0],1]', [before, after]);
      await quick(p.x + 100, p.y + 150); await press('z', 'KeyZ', 90, 2); await sleep(1500);
      ok('Undo right after a stroke takes back exactly that stroke', (await pics()).length === 1 && await run(`return !TAB.md.strokes.length`), await pics());
      await quick(p.x + 100, p.y + 150); const f = await kept('sofort.docx');
      ok('Saving right after a stroke holds it', f.n === 2, f.n);
      await quick(p.x + 100, p.y + 250); await run(`mdView(TAB,'read',true);return 1`); await viewed();
      ok('Switching to the reading view right after a stroke keeps it', await run(`return TAB.md.pg.querySelectorAll('img[alt=layr-drawing]').length`) === 3);
      await edit(); const q = await rectOf('Zeile 20'); await run(`window.__src=TAB;return 1`); await mouse('mousePressed', q.x + 100, q.y + 4); await mouse('mouseMoved', q.x + 160, q.y + 20);
      await run(`await tabSwitch(TABS.find(x=>x!==__src));return 1`); const left = await run(`return document.querySelectorAll('.dx-stroke').length`); await mouse('mouseReleased', q.x + 160, q.y + 20); await run(`await tabSwitch(__src);return 1`); await sleep(1500);
      ok('Switching tabs in the middle of a stroke leaves no preview behind and keeps the stroke', left === 0 && (await pics()).length === 4, [left, await pics()]); }
    { await fresh('feld.docx', PP(R('Davor.')) + PP(F + R(' Ende')) + PP(R('Danach.')));
      const p = await rectOf('Feldzeile'); await quick(p.x + 200, p.y + p.h / 2, 40, 2); await sleep(2000);
      ok('A paragraph that takes no picture passes the drawing on to the next nearest', (await pics()).length === 1 && !/nicht eingefügt/.test(await run(`return toastText()`)), [await pics(), await run(`return toastText()`)]); }
    { await fresh('aufbau.docx'); const p = await rectOf('Zeile 10'); await run(`const ed=TAB.md.ed,f=ed.refresh;ed.refresh=()=>{ed.refresh=f;throw new Error('x')};return 1`);
      await quick(p.x + 100, p.y + 4); await sleep(2000); const a = (await pics()).length; await press('y', 'KeyY', 89, 2); await sleep(700); const b = (await pics()).length;
      ok('Pages that cannot be built leave no stroke waiting on the redo stack', a === b && a === 1, [a, b]); }
    // ---- the drawing follows its paragraph: the pages are built again in a pause after typing
    await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());return 1`); await openWord('folgen.docx', docx(body)); await viewed(); await edit(); await run(`$i('dxDraw').click();return 1`);
    const m10 = await rectOf('Zeile 10'); await stroke([[m10.x + 300, m10.y + 2], [m10.x + 360, m10.y + 30]]); await run(`$i('dxDraw').click();return 1`);
    // drawing top minus paragraph top, on screen
    const gap = () => run(`const i=TAB.md.ew.querySelector('.page-box img[alt=layr-drawing]'),p=[...TAB.md.ew.querySelectorAll('.page-box p')].find(p=>p.textContent.includes('Zeile 10'));return{gap:i.getBoundingClientRect().top-p.getBoundingClientRect().top,img:i.getBoundingClientRect().top+TAB.md.ew.scrollTop}`);
    await run(`window.__n=0;const ed=TAB.md.ed,f=ed.refresh.bind(ed);ed.refresh=()=>{__n++;f()};return 1`);
    const g0 = await gap(); await clickAt('Zeile 03', 0); await press('Enter', 'Enter', 13, 0, '\r'); await press('Enter', 'Enter', 13, 0, '\r'); await typeText('GETIPPT ');
    const s0 = await run(`return[TAB.md.ew.scrollTop,__n]`); await sleep(2500); const g1 = await gap(), s1 = await run(`return[TAB.md.ew.scrollTop,__n,TAB.md.pms|0]`);
    ok('Enter above: in the pause the drawing moves with its paragraph, the view does not scroll', s0[1] === 0 && s1[1] === 1 && g1.img - g0.img > 15 && Math.abs(g1.gap - g0.gap) <= 3 && s1[0] === s0[0], [g0, g1, s0, s1]);
    const lines = () => run(`return[...TAB.md.ew.querySelectorAll('.page-box .page-content p')].map(p=>p.textContent.replaceAll('\u00a0',' ').slice(0,16)).filter(x=>/GETIPPT|Zeile 0[23]|MARK|こん/.test(x))`);
    await typeText('MARK '); const l1 = await lines();
    ok('The caret stays where it was, the typed text is kept', l1.some(x => x.startsWith('GETIPPT MARK Zei')), l1);
    await sleep(2500);
    // a selection survives, and no repaint happens without a change
    await press('ArrowLeft', 'ArrowLeft', 37, 8); await press('ArrowLeft', 'ArrowLeft', 37, 8); await press('ArrowLeft', 'ArrowLeft', 37, 8);
    const sel0 = await run(`return[getSelection().toString(),__n]`); await sleep(1500);
    await run(`TAB.md.pk='';dxeCheck(TAB);return 1`); await sleep(2500);
    const sel1 = await run(`return[getSelection().toString(),__n]`);
    ok('A selection stays through a repaint; moving the caret alone does not repaint', sel0[0].length === 3 && sel1[0] === sel0[0] && sel1[1] === sel0[1] + 1, [sel0, sel1]);
    await press('ArrowRight', 'ArrowRight', 39); const n0 = await run(`return __n`);
    await cdp('Input.imeSetComposition', { text: 'こん', selectionStart: 2, selectionEnd: 2 }); await sleep(2500);
    const during = await run(`return[__n,!!TAB.md.composing]`); await typeText('こん'); await sleep(2500);
    const after = await run(`return[__n,!!TAB.md.composing]`), l2 = await lines();
    ok('No repaint during an IME composition; it follows afterwards with the text kept', during[0] === n0 && during[1] && after[0] === n0 + 1 && !after[1] && l2.some(x => x.startsWith('GETIPPT MARK こんZ')), [n0, during, after, l2]);
    pick('folgt.docx'); await run(`await dxeSave(TAB);return 1`); const ft = textOf(fs.readFileSync(D('folgt.docx')));
    ok('The saved file holds everything that was typed around the repaints', /GETIPPT MARK こんZeile 03/.test(ft) && /Zeile 30/.test(ft), ft.slice(0, 200));
    await openWord('ohne.docx', docx(body)); await viewed(); await edit();
    await run(`window.__n=0;const ed=TAB.md.ed,f=ed.refresh.bind(ed);ed.refresh=()=>{__n++;f()};return 1`); await clickAt('Zeile 03', 0); await press('Enter', 'Enter', 13, 0, '\r'); await typeText('X'); await sleep(2500);
    ok('A document without drawings is not repainted', await run(`return __n===0&&!TAB.md.pT`));
    // ---- a drawing that cannot be inserted, a stroke still being drawn, closing
    // at most 20 Word tabs can be open: the ones used so far are closed (the second close discards)
    const closeWord = () => run(`for(const t of TABS.filter(t=>t.md)){await tabClose(t);if(TABS.includes(t))await tabClose(t)}return TABS.filter(t=>t.md).length`);
    {
      ok('Word tabs of the checks so far are closed', await closeWord() === 0);
      // ---- shapes: line, arrow, rectangle, ellipse
      { await fresh('formen.docx'); const p = await rectOf('Zeile 10');
        // pixels of the waiting picture at a place given as a part of its size: is there ink?
        const ink = list => run(`const c=TAB.md.strokes.at(-1).cv,g=c.getContext('2d');return ${J(list)}.map(([x,y])=>{const d=g.getImageData(Math.round(x*(c.width-5)),Math.round(y*(c.height-5)),5,5).data;return d.some((v,i)=>i%4===3&&v>0)})`);
        const size = () => run(`const g=TAB.md.strokes.at(-1),l=g.list.at(-1);return{kind:l.kind,w:l.pts[1][0]-l.pts[0][0],h:l.pts[1][1]-l.pts[0][1]}`);
        const pickShape = id => run(`const b=$i('dxPen').querySelector('[data-s=${id}]');b.click();return[b.getAttribute('aria-pressed'),TAB.md.shape]`);
        const drag = async (x, y, dx, dy, shift) => { const m = (type, X, Y) => cdp('Input.dispatchMouseEvent', { type, x: X, y: Y, button: 'left', clickCount: 1, modifiers: shift ? 8 : 0, ...(type === 'mouseReleased' ? {} : { buttons: 1 }) });
          await m('mousePressed', x, y); await m('mouseMoved', x + dx, y + dy); const preview = await run(`const c=document.querySelector('.dx-stroke');return!!c&&c.getContext('2d').getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4===3&&v>0)`); await m('mouseReleased', x + dx, y + dy); return preview; };
        const tools = []; for (const id of ['line', 'arrow', 'rect', 'ellipse']) { tools.push(await pickShape(id)); await drag(p.x + 100, p.y + 4, 1, 1); }
        await sleep(1500);
        ok('The shape buttons are exclusive; a tiny drag creates nothing', J(tools) === J(['line', 'arrow', 'rect', 'ellipse'].map(i => ['true', i])) && (await pics()).length === 0 && await run(`return !TAB.md.strokes.length&&!tabDirty(TAB)`), tools);
        await pickShape('rect'); const pre = await drag(p.x + 100, p.y + 4, 120, 60); const r = await ink([[0, .5], [.5, 0], [.5, .5]]), rs = await size(); await sleep(1500);
        ok('A rectangle is previewed while dragging and drawn as an outline', pre && rs.kind === 'rect' && J(r) === '[true,true,false]' && (await pics()).length === 1, [pre, r, rs]);
        await drag(p.x + 300, p.y + 4, 80, 30, true); const sq = await size(); await sleep(1500);
        await pickShape('ellipse'); await drag(p.x + 100, p.y + 120, 90, 40, true); const ci = await size(), e = await ink([[0, .5], [.5, 0], [.03, .03], [.5, .5]]); await sleep(1500);
        ok('Shift makes a square and a circle', Math.abs(sq.w - sq.h) < .01 && sq.w > 70 && ci.kind === 'ellipse' && Math.abs(ci.w - ci.h) < .01 && J(e) === '[true,true,false,false]', [sq, ci, e]);
        await pickShape('line'); await drag(p.x + 250, p.y + 150, 100, 8, true); const li = await size(); await sleep(1500);
        await pickShape('arrow'); await drag(p.x + 250, p.y + 220, 100, 4, true); const ar = await size(), head = await ink([[.9, .33], [.1, .33]]); await sleep(1500);
        ok('Shift snaps a line to 15 degree steps; the arrow has its head at the end only', li.kind === 'line' && Math.abs(li.h) < .01 && li.w > 90 && ar.kind === 'arrow' && J(head) === '[true,false]' && (await pics()).length === 5, [li, ar, head, await pics()]);
        await press('z', 'KeyZ', 90, 2); await sleep(1500); const u = (await pics()).length; await press('y', 'KeyY', 89, 2); await sleep(1500);
        ok('A shape is one undo step', u === 4 && (await pics()).length === 5, u);
        // the flat line: a corner dragged outwards a little must not blow it up
        await run(`$i('dxPick').click();return 1`);
        const flat = () => run(`const m=TAB.md,d=dxsAll(m).sort((a,b)=>(a.y1-a.y0)-(b.y1-b.y0))[0],i=d.el;i.scrollIntoView({block:'center'});await w(300);const b=i.getBoundingClientRect();return{l:b.left,t:b.top,r:b.right,b:b.bottom,x:b.left+b.width/2,y:b.top+b.height/2,w:b.width}`);
        let q = await flat(); await drag(q.x, q.y, 0, 0); q = await flat(); await drag(q.r, q.b, 8, 8); await sleep(1500); const q2 = await flat();
        ok('A straight line can be selected and resized without jumping in size', await run(`return !!TAB.md.pick`) && q2.w >= q.w - 1 && q2.w < q.w * 1.2, [q, q2]);
        await drag(q2.r, q2.b, -q2.w - 40, -40); await sleep(1500); const q3 = await flat();
        ok('A flat line cannot be shrunk away', q3.b - q3.t >= 1.9 && q3.w >= 7, [q2, q3]);
        const f = await kept('formen-k.docx');
        await run(`mdView(TAB,'read',true);return 1`); await viewed();
        const rd3 = await run(`return TAB.md.pg.querySelectorAll('img[alt=layr-drawing]').length`);
        // the export opens in a tab of its own
        pick('formen.pdf'); await run(`window.__src=TAB;await dxePdf(TAB);return 1`); await sleep(2000); await run(`await tabSwitch(__src);return 1`); const pdf = fs.existsSync(D('formen.pdf')) ? fs.readFileSync(D('formen.pdf'), 'latin1') : '';
        ok('Saved file, reading view and PDF export hold the shapes', f.n === 5 && rd3 === 5 && /\/Subtype\s*\/Image/.test(pdf), [f.n, rd3, pdf.length]); }
      const none = Array.from({ length: 4 }, () => PP(F + R(' Ende'))).join('');
      // ---- text boxes: a textarea on the sheet, then a picture that keeps its source in the description
      { await fresh('text.docx'); await run(`$i('dxPen').querySelector('[data-s=text]').click();return 1`); let p = await rectOf('Zeile 10');
        const box = () => run(`const b=TAB.md.tbox;return b?{v:b.el.value,focus:document.activeElement===b.el,c:b.c,s:b.s}:null`);
        const src = () => run(`const ed=TAB.md.ed;return JSON.parse(ed.exports.DocxSessionBridge.ListImages(ed.sessionHandle,31)).filter(i=>i.altText?.startsWith('layr-text:')).map(i=>({...JSON.parse(i.altText.slice(10)),mark:i.title}))`);
        const open1 = async (x, y) => { await quick(x, y, 0, 0); await sleep(300); };
        const enter = async (mod = 2) => { await press('Enter', 'Enter', 13, mod, mod ? undefined : '\r'); await sleep(1500); };
        const ui = await run(`return[$i('dxPen').querySelector('[data-s=text]').getAttribute('aria-pressed'),$i('dxLw').min,$i('dxLw').max,$i('dxLwV').textContent]`);
        ok('The text tool is one of the pen tools and the slider sets the size', J(ui) === '["true","6","60","14 pt"]', ui);
        await open1(p.x + 200, p.y + 4); const b0 = await box(); await typeText('weg damit'); await press('Escape', 'Escape', 27); await sleep(300);
        const e1 = [await box(), (await src()).length, await run(`return tabDirty(TAB)`)];
        await open1(p.x + 200, p.y + 4); await typeText('   '); await enter(); const e2 = [await box(), (await src()).length, await run(`return tabDirty(TAB)`)];
        ok('Escape drops the text box, an empty one creates nothing', b0.focus && J(e1) === '[null,0,false]' && J(e2) === '[null,0,false]', [b0, e1, e2]);
        const T = 'Hallo "Welt" <b>&amp;\nzweite Zeile \u{1F600}';
        await open1(p.x + 200, p.y + 4); await typeText('Hallo "Welt" <b>&amp;'); await enter(0); await typeText('zweite Zeile \u{1F600}x'); await press('Backspace', 'Backspace', 8);
        await press('z', 'KeyZ', 90, 2); await press('y', 'KeyY', 89, 2); const b1 = await box(), doc = await run(`return TAB.md.ew.querySelector('.page-content').textContent.includes('Hallo')`);
        await enter(); const s1 = await src(), at1 = await run(`return TAB.md.ew.querySelectorAll('.page-box img[alt^="layr-text:"]').length`);
        ok('Ctrl+Enter takes the text in as one picture that keeps its source; the keys of the box stay in the box', b1.v === T && !doc && !(await box()) && s1.length === 1 && s1[0].t === T && s1[0].s === 14 && s1[0].mark === 'layr-drawing' && (await src()).length === 1 && at1 === 1, [b1, s1, at1]);
        // a click beside the box takes it in; no second box opens
        await open1(p.x + 200, p.y + 120); await typeText('Zwei'); await open1(p.x + 500, p.y + 200); await sleep(1500);
        ok('A click beside the box takes the text in', !(await box()) && (await src()).map(x => x.t).includes('Zwei') && (await src()).length === 2, await src());
        // select mode: double-click edits again
        await run(`$i('dxPick').click();return 1`);
        const pic = n => run(`const i=[...TAB.md.ew.querySelectorAll('.page-box img[alt^="layr-text:"]')].find(i=>JSON.parse(i.alt.slice(10)).t.startsWith(${J(n)}));i.scrollIntoView({block:'center'});await w(300);const b=i.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2,l:b.left,t:b.top,r:b.right,b:b.bottom,w:b.width}`);
        const dbl = async (x, y) => { for (const c of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: c }); await sleep(400); };
        let q = await pic('Zwei'); await dbl(q.x, q.y); const r0 = await box(); await typeText(' mehr'); await enter(); const r1 = await src();
        const r1s = await run(`return!!TAB.md.pick`); await press('z', 'KeyZ', 90, 2); await sleep(1500); const r2 = await src(); await press('y', 'KeyY', 89, 2); await sleep(1500);
        ok('A double-click opens the text again; the change is one undo step and the box stays selected', r0?.v === 'Zwei' && r1.length === 2 && r1.some(x => x.t === 'Zwei mehr') && r1s && r2.some(x => x.t === 'Zwei') && r2.length === 2 && (await src()).some(x => x.t === 'Zwei mehr'), [r0, r1, r2]);
        // resized, then edited: the size follows
        q = await pic('Zwei'); await click(q.x, q.y); q = await pic('Zwei'); await mouse('mousePressed', q.r, q.b); await mouse('mouseMoved', q.r + q.w, q.b + 40); await mouse('mouseReleased', q.r + q.w, q.b + 40); await sleep(1500);
        q = await pic('Zwei'); await dbl(q.x, q.y); const big = await box(); await press('Escape', 'Escape', 27); await sleep(300);
        ok('A resized text box is edited at its new size; Escape leaves it as it was', big?.s > 18 && !(await box()) && (await src()).length === 2, [big, await src()]);
        // moved: the source stays
        q = await pic('Hallo'); await click(q.x, q.y); q = await pic('Hallo'); await mouse('mousePressed', q.x, q.y); await mouse('mouseMoved', q.x + 20, q.y + 160); await mouse('mouseReleased', q.x + 20, q.y + 160); await sleep(1500);
        ok('A moved text box keeps its source', (await src()).some(x => x.t === T) && (await src()).length === 2, await src());
        // emptied: removed
        q = await pic('Zwei'); await click(q.x, q.y); q = await pic('Zwei'); await dbl(q.x, q.y); await press('a', 'KeyA', 65, 2, undefined); await run(`TAB.md.tbox.el.select();return 1`); await press('Delete', 'Delete', 46); await enter();
        const gone = await src(); await press('z', 'KeyZ', 90, 2); await sleep(1500);
        ok('Deleting all text removes the box, undoable', gone.length === 1 && (await src()).length === 2, [gone, await src()]);
        // ---- nothing typed is lost
        await run(`$i('dxDraw').click();return 1`); p = await rectOf('Zeile 20');
        await open1(p.x + 200, p.y + 4); await typeText('beim Speichern'); pick('text-k.docx'); await run(`await dxeSave(TAB);return 1`); const out = fs.readFileSync(D('text-k.docx'));
        const descr = [...new Set(partsOf(out).get('word/document.xml').match(/descr="layr-text:[^"]*"/g) || [])];
        ok('Saving with the box open takes the text in; the descriptions are XML-safe', !(await box()) && descr.length === 3 && descr.every(d => !/[<>\n]/.test(d)) && descr.some(d => d.includes('beim Speichern')), descr);
        await open1(p.x + 400, p.y + 4); await typeText('beim Tabwechsel'); const kd = await run(`await dxeKeep(TAB);return TAB.md.tbox?.el.value`);
        ok('The draft timer keeps the box open', kd === 'beim Tabwechsel', kd);
        await run(`window.__src=TAB;await tabSwitch(TABS.find(x=>x!==__src));await tabSwitch(__src);return 1`); await sleep(1500);
        ok('Switching tabs takes the text in', !(await box()) && (await src()).some(x => x.t === 'beim Tabwechsel'), await src());
        await open1(p.x + 200, p.y + 100); await typeText('beim Lesen'); await run(`mdView(TAB,'read',true);return 1`); await viewed();
        const rdn = await run(`return TAB.md.pg.querySelectorAll('img[alt^="layr-text:"]').length`); await edit();
        ok('Switching to the reading view takes the text in and shows it', rdn === 5 && !(await box()), rdn);
        await openWord('text-zu.docx', docx(body)); await viewed(); await edit(); await run(`$i('dxDraw').click();$i('dxPen').querySelector('[data-s=text]').click();return 1`); p = await rectOf('Zeile 10');
        await open1(p.x + 200, p.y + 4); await typeText('beim Schliessen');
        const cl1 = await run(`const t=TAB;document.querySelectorAll('.toast').forEach(x=>x.remove());await tabClose(t);await w(300);return[TABS.includes(t),toastText(),!!t.md.tbox]`);
        ok('Closing the tab with the box open takes the text in: the tab counts as unsaved', cl1[0] && /Nicht gespeichert/.test(cl1[1]) && !cl1[2] && (await src()).length === 1, cl1);
        await open1(p.x + 200, p.y + 100); await typeText('beim Fenster'); const wb = await run(`return(await __wbState()).dirty`); await sleep(2500);
        ok('The question at window close takes the text in', wb === true && !(await box()) && (await src()).length === 2, [wb, await src()]);
        // ---- reopened, and descriptions written by others
        await closeWord(); await openWord('text2.docx', out); await viewed(); await edit(); await run(`$i('dxPick').click();return 1`);
        q = await pic('Hallo'); await click(q.x, q.y); q = await pic('Hallo'); await dbl(q.x, q.y); const again = await box();
        await press('Escape', 'Escape', 27); ok('After save and reopen the source can be edited again', again?.v === T, again);
        const evil = '"><img src=x onerror="window.__x=1"><script>window.__x=2</script>';
        const made = await run(`const ed=TAB.md.ed,B=ed.exports.DocxSessionBridge,h=ed.sessionHandle;window.__x=0;
          const l=JSON.parse(B.ListImages(h,31)).filter(i=>i.altText?.startsWith('layr-text:')),png=TAB.md.ew.querySelector('img[alt^="layr-text:"]').src.split(',')[1],n=TAB.md.ew.querySelectorAll('.page-box img').length;
          const add=(alt,x)=>JSON.parse(B.InsertImage(h,l[0].anchorId,0,png,dxpPlace({x0:x,y0:600,x1:x+150,y1:660},600,251700000+x,alt))).success;
          const r=[add('layr-text:'+JSON.stringify({t:${J(evil)},c:'red;background:url(x)',s:1e9,w:-5}),100),add('layr-text:{broken <img src=x onerror="window.__x=3">',300)];
          ed.refresh();await w(800);return{r,n,n2:TAB.md.ew.querySelectorAll('.page-box img').length,inj:TAB.md.ew.querySelectorAll('.page-box :is(script,img[src=x],img[onerror])').length}`);
        pick('evil.docx'); await run(`await dxeSave(TAB);return 1`); await closeWord(); await openWord('evil2.docx', fs.readFileSync(D('evil.docx'))); await viewed();
        const inRead = await run(`return TAB.md.pg.querySelectorAll('script,img[src=x],img[onerror]').length`); await edit(); await run(`$i('dxPick').click();return 1`);
        q = await pic('">'); await click(q.x, q.y); q = await pic('">'); await dbl(q.x, q.y); const ev1 = await box(); await press('Escape', 'Escape', 27);
        const clean = await run(`return[window.__x,TAB.md.ew.querySelectorAll('script,img[src=x],img[onerror]').length]`);
        ok('A crafted description loads as plain text and injects nothing', made.r.every(Boolean) && made.n2 === made.n + 2 && !made.inj && !inRead && ev1?.v === evil && ev1.c === '#000000' && ev1.s <= 200 && J(clean) === '[null,0]' || made.r.every(Boolean) && made.n2 === made.n + 2 && !made.inj && !inRead && ev1?.v === evil && ev1.c === '#000000' && ev1.s <= 200 && J(clean) === '[0,0]', [made, inRead, ev1, clean]);
        // ---- a box no paragraph takes: the save stops once, the text is not lost
        await closeWord(); await fresh('text-nirgends.docx', none); await run(`$i('dxPen').querySelector('[data-s=text]').click();return 1`); p = await rectOf('Feldzeile');
        await open1(p.x + 200, p.y + p.h / 2); await typeText('bleibt'); pick('text-n.docx');
        const n1 = await run(`return[await dxeSave(TAB),toastText()]`), nf = fs.existsSync(D('text-n.docx')); await run(`await dxeSave(TAB);return 1`);
        await open1(p.x + 200, p.y + p.h / 2); const back = await box(); await press('Escape', 'Escape', 27);
        ok('A text box that cannot be inserted stops the save once; the text comes back in the next box', n1[0] === false && !nf && /Textfeld konnte nicht/.test(n1[1]) && fs.existsSync(D('text-n.docx')) && back?.v === 'bleibt', [n1, nf, back]);
        await run(`$i('dxPen').querySelector('[data-s=pen]').click();return 1`); }
      await fresh('nirgends.docx', none); let p = await rectOf('Feldzeile'); await quick(p.x + 200, p.y + p.h / 2, 40, 2);
      pick('nirgends-k.docx'); const r1 = await run(`return[await dxeSave(TAB),toastText()]`), first = fs.existsSync(D('nirgends-k.docx'));
      const r2 = await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());await dxeSave(TAB);return[toastText(),TAB.md.strokes.length]`);
      ok('A drawing that no paragraph takes stops the save once and says so', /Zeichnung konnte nicht/.test(r1[1]) && r1[0] === false && !first && fs.existsSync(D('nirgends-k.docx')) && r2[1] === 0, [r1, first, r2]);
      // a drawing that fails stays reported: asked twice, the window hears "unsaved" both times
      await fresh('zweimal.docx', none); p = await rectOf('Feldzeile'); await quick(p.x + 200, p.y + p.h / 2, 40, 2);
      const tw = await run(`return[(await __wbState()).dirty,(await __wbState()).dirty]`);
      const tw2 = await run(`const a=await __wbSaveForClose();return[a,(await __wbState()).dirty]`);
      ok('A drawing that failed keeps the window unsaved until it was told', J(tw) === '[true,true]' && J(tw2) === '[false,false]', [tw, tw2]);
      // a stroke that is refused while the pen is still down stops the save once
      await fresh('voll-unten.docx'); p = await rectOf('Zeile 10');
      await run(`const B=TAB.md.ed.exports.DocxSessionBridge;window.__li=B.ListImages;B.ListImages=()=>JSON.stringify(Array.from({length:100},(x,i)=>({targetPartUri:'/m'+i,intrinsicWidthPixels:10,intrinsicHeightPixels:10})));return 1`);
      await mouse('mousePressed', p.x + 250, p.y + 4); await mouse('mouseMoved', p.x + 330, p.y + 30);
      pick('voll-k.docx'); const v1 = await run(`return await dxeSave(TAB)`), v1f = fs.existsSync(D('voll-k.docx')); await mouse('mouseReleased', p.x + 330, p.y + 30);
      const v2 = await run(`TAB.md.ed.exports.DocxSessionBridge.ListImages=__li;await dxeSave(TAB);return 1`);
      ok('A refused stroke stops the save once', v1 === false && !v1f && v2 === 1 && fs.existsSync(D('voll-k.docx')), [v1, v1f]);
      // a real window close: answering "Save" must not close the window over the lost stroke
      await closeWord(); await fresh('fenster-weg.docx', none); p = await rectOf('Feldzeile'); fs.writeFileSync(D('close.txt'), '0'); fs.rmSync(D('close-asked.txt'), { force: true }); pick('fenster-weg-k.docx');
      await quick(p.x + 200, p.y + p.h / 2, 40, 2); await closeWindow(); await sleep(4000);
      const asked = fs.existsSync(D('close-asked.txt')), open1 = !!(await pages())?.length, told = open1 ? await run(`return toastText()`) : '';
      fs.rmSync(D('close.txt'), { force: true });
      ok('Window close with a failing drawing: answering "Save" keeps the window open and says so', asked && open1 && /Zeichnung konnte nicht/.test(told) && !fs.existsSync(D('fenster-weg-k.docx')), [asked, open1, told]);
      if (!open1) { await kill(); await start(); await run(`$i('langDlg').hidden=true;flip(false)`); }
      // the pen is still down
      const down = async () => { const q = await rectOf('Zeile 10'); await mouse('mousePressed', q.x + 250, q.y + 4); await mouse('mouseMoved', q.x + 330, q.y + 30); return q; };
      const up = async q => { await mouse('mouseReleased', q.x + 330, q.y + 30); await sleep(1500); };
      await fresh('unten.docx'); p = await down(); const k = await kept('unten-k.docx'); await up(p);
      ok('Saving while the pen is down holds the stroke', k.n === 1 && (await pics()).length === 1, [k.n, await pics()]);
      await fresh('unten-zu.docx'); p = await down();
      const c = await run(`const t=TAB;document.querySelectorAll('.toast').forEach(x=>x.remove());await tabClose(t);await w(300);return[TABS.includes(t),toastText()]`); await up(p);
      ok('Closing the tab while the pen is down does not lose the stroke: the tab counts as unsaved', c[0] && /Nicht gespeichert/.test(c[1]) && (await pics()).length === 1, c);
      await fresh('unten-fenster.docx'); p = await down(); const st = await run(`window.__wbState();return tabDirty(TAB)`); await up(p);
      ok('The question at window close counts a stroke being drawn', st === true && (await pics()).length === 1, [st, await pics()]);
      await fresh('unten-entwurf.docx'); await run(`$i('dxDraw').click();return 1`); await clickAt('Zeile 02', 0); await typeText('A'); await run(`$i('dxDraw').click();return 1`);
      p = await down(); const kp = await run(`await dxeKeep(TAB);return[document.querySelectorAll('.dx-stroke').length,!!TAB.md.stop]`); await up(p);
      ok('The draft timer waits while a stroke is being drawn', J(kp) === '[1,true]' && (await pics()).length === 1, kp);
      // the paragraph is found by its id when its element was replaced and others moved
      await fresh('kennung.docx'); p = await rectOf('Zeile 10'); await quick(p.x + 200, p.y + 4);
      const para = await run(`const m=TAB.md,g=m.strokes[0];g.el=document.createElement('p');g.idx-=3;dxeCommit(TAB);const ed=m.ed,i=dxsAll(m)[0].img;return[...m.ew.querySelectorAll('[data-anchor]')].find(e=>ed.anchorIdOf(e)===i.anchorId).textContent.slice(0,8)`);
      ok('A waiting stroke keeps the paragraph it was drawn at', para === 'Zeile 10', para);
      // closing: inserted at once, the pages built afterwards
      await fresh('zu.docx'); p = await rectOf('Zeile 10'); await quick(p.x + 200, p.y + 4);
      const z = await run(`window.__wbState();return[__n,TAB.md.strokes.length]`), zn = (await pics()).length; await sleep(2500);
      const z2 = await run(`return[__n,TAB.md.ew.querySelectorAll('.dx-pending').length,TAB.md.ew.querySelectorAll('img[alt=layr-drawing]').length]`);
      ok('The question at window close inserts the drawing without building the pages; they follow', J(z) === '[0,0]' && zn === 1 && J(z2) === '[1,0,1]', [z, zn, z2]);
    }
    // ---- selecting, moving, resizing and deleting drawings; pictures of the document stay untouched
    {
      const own = '<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="5" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>3600000</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="720000" cy="720000"/><wp:wrapNone/><wp:docPr id="7" name="Eigenes"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="7" name="Eigenes"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="720000" cy="720000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
      await closeWord();
      let long = BODY + PP(own + R('Mit eigenem Bild.')); for (let i = 1; i <= 60; i++) long += PP(R(`Zeile ${String(i).padStart(2, '0')} mit etwas Fliesstext zum Bemalen.`));
      await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());return 1`); const source = docx(long); await openWord('waehlen.docx', source); await viewed(); await edit(); await run(`$i('dxDraw').click();return 1`);
      const M = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
      const drag = async (a, b) => { await M('mousePressed', ...a); await M('mouseMoved', (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); await M('mouseMoved', ...b); await M('mouseReleased', ...b); await sleep(1500); };
      const tap = async (x, y) => { await M('mousePressed', x, y); await M('mouseReleased', x, y); await sleep(300); };
      const sel = () => run(`const m=TAB.md,all=dxsAll(m);return{on:!!m.pick,frames:m.ew.querySelectorAll('.dx-sel').length,del:shown('dxDel'),v:m.ed.version,dirty:tabDirty(TAB),d:all.map(d=>{const e=[...m.ew.querySelectorAll('[data-anchor]')].find(e=>m.ed.anchorIdOf(e)===d.img.anchorId);return{page:d.page,box:[d.x0,d.y0,d.x1-d.x0,d.y1-d.y0].map(Math.round),para:e?e.textContent.slice(0,8):'?'}})}`);
      // the picture that is the drawing (nth), scrolled into view, in screen coordinates
      const pic = (css = 'img[alt=layr-drawing]') => run(`const i=TAB.md.ew.querySelector(${J('.page-box ' + css)});i.scrollIntoView({block:'center'});await w(300);const b=i.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2,l:b.left,t:b.top,r:b.right,b:b.bottom}`);
      const l10 = await rectOf('Zeile 10'); await drag([l10.x + 200, l10.y + 2], [l10.x + 320, l10.y + 42]);
      // a second stroke right before the tool is switched on: it goes into the document first
      const l30 = await rectOf('Zeile 30'); await M('mousePressed', l30.x + 100, l30.y + 2); await M('mouseMoved', l30.x + 140, l30.y + 20); await M('mouseReleased', l30.x + 140, l30.y + 20);
      await run(`$i('dxPick').click();return 1`);
      const s0 = await sel(), tool = await run(`return[$i('dxPick').getAttribute('aria-pressed'),$i('dxDraw').getAttribute('aria-pressed'),TAB.md.strokes.length]`);
      ok('The select tool replaces the pen, buffered strokes go into the document first', J(tool) === '["true","false",0]' && s0.d.length === 2 && !s0.on && !s0.del, [tool, s0]);
      // the pictures of the document: inline and floating ones are never selected
      const sizes = () => run(`return[...TAB.md.ew.querySelectorAll('.page-box img:not([alt=layr-drawing])')].map(i=>[i.getBoundingClientRect().width,i.getBoundingClientRect().height].map(Math.round))`);
      const before = await sizes(), others = [];
      for (let n = 0; n < before.length; n++) {
        const q = await run(`const i=[...TAB.md.ew.querySelectorAll('.page-box img:not([alt=layr-drawing])')][${n}];i.scrollIntoView({block:'center'});await w(300);const b=i.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2}`);
        await tap(q.x, q.y); await drag([q.x, q.y], [q.x + 60, q.y + 60]); others.push(await sel());
      }
      ok('Pictures that belong to the document are not selected or moved', before.length === 2 && others.every(o => !o.on && !o.frames && !o.del && o.v === s0.v && o.d.length === 2) && J(await sizes()) === J(before), [before, await sizes(), others.map(o => o.on)]);
      // caret in the text, then the drawing: Delete and Backspace never reach the text
      await clickAt('Zeile 02', 2); let q = await pic(); await tap(q.x, q.y); const s1 = await sel(), textBefore = await run(`return TAB.md.ew.textContent`);
      await press('Escape', 'Escape', 27); const s2 = await sel();
      ok('A click selects a drawing, Escape deselects it', s1.on && s1.frames === 1 && s1.del && s1.v === s0.v && !s2.on && !s2.frames && !s2.del && s2.d.length === 2, [s1, s2]);
      q = await pic(); await tap(q.x, q.y); await drag([q.x, q.y], [q.x + 30, q.y + 4]); const m1 = await sel();
      ok('Dragging moves the drawing; it stays selected and at its paragraph', m1.on && m1.d[0].para === s0.d[0].para && Math.abs(m1.d[0].box[0] - s0.d[0].box[0] - 30) <= 2 && Math.abs(m1.d[0].box[1] - s0.d[0].box[1] - 4) <= 2, [s0.d[0], m1.d[0]]);
      q = await pic(); await drag([q.x, q.y], [q.x - 50, q.y + 150]); const m2 = await sel();
      await press('z', 'KeyZ', 90, 2); await sleep(1500); const m3 = await sel(); await press('y', 'KeyY', 89, 2); await sleep(1500); const m4 = await sel();
      ok('Moved further, it is anchored to the nearest paragraph there; one undo and one redo step', m2.on && m2.d.length === 2 && m2.d.some(d => d.para === 'Zeile 15' || d.para === 'Zeile 14' || d.para === 'Zeile 16') && J(m3.d.map(d => d.para).sort()) === J(m1.d.map(d => d.para).sort()) && J(m4.d.map(d => d.para).sort()) === J(m2.d.map(d => d.para).sort()), [m1.d, m2.d, m3.d, m4.d]);
      const moved = (s, t) => s.d.find(d => d.para === t);
      const tag = m2.d.find(d => !m1.d.some(x => x.para === d.para)).para;
      q = await pic(); await tap(q.x, q.y); q = await pic(); await drag([q.r, q.b], [q.r + 60, q.b + 40]); const r1 = await sel();
      const p0 = moved(m4, tag).box, p1 = moved(r1, tag).box;
      ok('A corner handle resizes in proportion with the opposite corner fixed', p1[2] > p0[2] + 30 && Math.abs(p1[2] / p1[3] - p0[2] / p0[3]) < .08 && Math.abs(p1[0] - p0[0]) <= 2 && Math.abs(p1[1] - p0[1]) <= 2, [p0, p1]);
      q = await pic(); await drag([q.l, q.t], [q.l + 20, q.t + 20]); const r2 = await sel(), p2 = moved(r2, tag).box;
      await press('z', 'KeyZ', 90, 2); await sleep(1500); const r3 = await sel();
      ok('From the top left corner the bottom right one stays; undo takes back one resize', p2[2] < p1[2] && Math.abs(p2[0] + p2[2] - p1[0] - p1[2]) <= 2 && Math.abs(p2[1] + p2[3] - p1[1] - p1[3]) <= 2 && J(moved(r3, tag).box) === J(p1), [p1, p2, moved(r3, tag)]);
      // onto the second page
      const to = await run(`return TAB.md.ew.querySelectorAll('.page-box').length`);
      await run(`const e=TAB.md.ew;e.scrollTop+=TAB.md.ew.querySelectorAll('.page-box')[1].getBoundingClientRect().top-innerHeight*.55;await w(300);return 1`);
      q = await run(`const b=TAB.md.ew.querySelector('.page-box img[alt=layr-drawing]').getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2}`);
      const two = await run(`const P=TAB.md.ew.querySelectorAll('.page-box')[1],e=P.querySelectorAll('.page-content p')[3],b=e.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top}`);
      await drag([q.x, q.y], [two.x, two.y + 10]); const pg = await sel();
      ok('A drawing can be moved to the next page', to > 1 && pg.on && pg.d.some(d => d.page === 1) && pg.d.length === 2, [to, two, pg.d]);
      // delete with the key, the button, and undo
      await press('Delete', 'Delete', 46); await sleep(1500); const x1 = await sel();
      await press('z', 'KeyZ', 90, 2); await sleep(1500); const x2 = await sel();
      q = await pic(); await tap(q.x, q.y); await press('Backspace', 'Backspace', 8); await sleep(1500); const x3 = await sel();
      q = await pic(); await tap(q.x, q.y); await run(`$i('dxDel').click();return 1`); await sleep(1500); const x4 = await sel(), textAfter = await run(`return TAB.md.ew.textContent`);
      ok('Delete, Backspace and the button remove the selected drawing only, undoable, and no text', x1.d.length === 1 && !x1.on && x2.d.length === 2 && x3.d.length === 1 && x4.d.length === 0 && textAfter === textBefore, [x1.d.length, x2.d.length, x3.d.length, x4.d.length, textAfter === textBefore]);
      // privacy: nothing of a removed drawing is in the saved file or the draft
      await sleep(4500);
      const pictures = buf => [...partsOf(buf).keys()].filter(n => /media\//.test(n));
      const entries = buf => { let n = 0; for (let i = 0; (i = buf.indexOf('PK\u0003\u0004', i, 'latin1')) >= 0; i += 4) n++; return [n, readIndex(buf).entries.size]; };
      const dr = draftOf('waehlen.docx'); pick('geloescht.docx'); await run(`await dxeSave(TAB);return 1`); const gone = fs.readFileSync(D('geloescht.docx'));
      ok('The saved file holds no bytes of removed drawings', J(pictures(gone)) === J(pictures(source)) && !partsOf(gone).get('word/document.xml').includes('layr-drawing') && entries(gone)[0] === entries(gone)[1] && !!dr && J(pictures(Buffer.from(dr.docx, 'base64'))) === J(pictures(source)), [pictures(gone), entries(gone), !!dr]);
      // saved, reopened: ids are read again, the drawing can be selected and moved
      await press('z', 'KeyZ', 90, 2); await sleep(1500); pick('gewaehlt.docx'); await run(`await dxeSave(TAB);return 1`); const kept = fs.readFileSync(D('gewaehlt.docx'));
      await openWord('gewaehlt2.docx', kept); await viewed(); await edit(); await run(`$i('dxPick').click();return 1`);
      const o0 = await sel(); q = await pic(); await tap(q.x, q.y); await drag([q.x, q.y], [q.x + 40, q.y]); const o1 = await sel();
      ok('A reopened drawing can be selected and moved; the file holds it once', pictures(kept).length === pictures(source).length + 1 && o0.d.length === 1 && o1.on && Math.abs(o1.d[0].box[0] - o0.d[0].box[0] - 40) <= 2 && o1.dirty, [pictures(kept), o0.d, o1.d]);
      await run(`mdView(TAB,'read',true);return 1`); await viewed(); const rd2 = await run(`return[TAB.md.pick,document.querySelectorAll('.dx-sel').length]`);
      ok('Leaving edit mode deselects', J(rd2) === '["",0]', rd2);
    }
    // what a repaint costs on a large document
    let big = ''; for (let i = 1; i <= 400; i++) big += PP(R(`Absatz ${String(i).padStart(4, '0')} mit etwas Fliesstext, damit die Zeile gefuellt ist und das Dokument gross wird.`));
    await openWord('wiegt.docx', docx(big)); await viewed(); await edit(); await run(`$i('dxDraw').click();return 1`);
    const bg = await rectOf('Absatz 0005'); await stroke([[bg.x + 100, bg.y], [bg.x + 140, bg.y + 20]]); await sleep(3000); await run(`$i('dxDraw').click();return 1`);
    await clickAt('Absatz 0003', 0); await typeText('GROSS '); await sleep(300);
    const big0 = await run(`return{ms:Math.round(TAB.md.pms),due:!!TAB.md.pT}`); for (let i = 0; i < 300 && await run(`return !!TAB.md.pT`); i++) await sleep(500);
    const big1 = await run(`return{ms:Math.round(TAB.md.pms),due:!!TAB.md.pT,text:TAB.md.ew.textContent.includes('GROSS Absatz 0003'),pages:TAB.md.ew.querySelectorAll('.page-box').length}`);
    ok('A large document is repainted after a longer pause and keeps the text', big0.due && !big1.due && big1.text, [big0, big1]);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false }); await sleep(600);
    await run(`document.querySelectorAll('.toast').forEach(x=>x.remove());return 1`); await openWord('bild.docx', docx(body)); await viewed(); await edit(); await run(`$i('dxDraw').click();document.querySelectorAll('.toast').forEach(x=>x.remove());return 1`);
    const g = await rectOf('Zeile 14'); await stroke([[g.x + 320, g.y - 20], [g.x + 380, g.y + 30], [g.x + 440, g.y - 10], [g.x + 500, g.y + 40], [g.x + 560, g.y]]); await sleep(1500);
    for (const [i, id] of ['line', 'arrow', 'rect', 'ellipse'].entries()) { await run(`$i('dxPen').querySelector('[data-s=${id}]').click();return 1`); const at0 = await rectOf('Zeile 18'); await stroke([[at0.x + 40 + i * 150, at0.y], [at0.x + 140 + i * 150, at0.y + 70]]); }
    await run(`$i('dxPen').querySelector('[data-s=text]').click();return 1`); const tx = await rectOf('Zeile 08'); for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: tx.x + 300, y: tx.y, button: 'left', clickCount: 1 }); await sleep(400); await typeText('Bitte bis Freitag prüfen'); await press('Enter', 'Enter', 13, 0, '\r'); await typeText('Danke!');
    await shot('draw-mode');
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 }); await sleep(1500); await shot('text-box');
    await run(`$i('dxPick').click();return 1`);
    const k = await run(`const b=TAB.md.ew.querySelector('.page-box img[alt=layr-drawing]').getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2}`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: k.x, y: k.y, button: 'left', clickCount: 1 });
    await sleep(600); await shot('draw-select');
    await cdp('Emulation.clearDeviceMetricsOverride', {}); await sleep(300);
  }
  // ---- review findings on text boxes
  {
    const F = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> DATE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + R('Feldzeile') + '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const none = docx(Array.from({ length: 4 }, () => PP(F + R(' Ende'))).join(''));
    const textTool = () => run(`if(!TAB.md.draw)$i('dxDraw').click();$i('dxPen').querySelector('[data-s=text]').click();return 1`);
    // opens a box by a click 200 px right of the start of a paragraph
    const boxAt = async needle => { const p = await run(`const e=[...TAB.md.ew.querySelectorAll('.page-box p')].find(e=>e.textContent.includes(${J(needle)}));e.scrollIntoView({block:'center'});await w(200);const b=e.getBoundingClientRect();return{x:b.left+200,y:b.top+b.height/2}`);
      await click(p.x, p.y); await sleep(300); };
    const state = () => run(`const m=TAB.md;return[m.ed.version,m.ver,m.redo,m.end,tabDirty(TAB),$i('dxUndo').disabled,$i('dxRedo').disabled,dxsAll(m).length,m.tbox?.el.value??null,document.activeElement===m.tbox?.el]`);
    const inDraft = n => { const d = draftOf(n); return d ? [...new Set(partsOf(Buffer.from(d.docx, 'base64')).get('word/document.xml').match(/descr="layr-text:[^"]*"/g) || [])] : []; };
    const boxes = () => run(`return dxsAll(TAB.md).map(d=>dxtSource(d.img.altText)?.t)`);
    // an open box does not stop the recovery draft
    await fresh(); await openWord('offen.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('ABSATZ '); await textTool(); await boxAt('Letzter'); await typeText('KASTEN');
    const a = await state(); await sleep(11000); const b = await state();
    ok('With a text box open the draft holds paragraph and box text; box, version, undo and redo stay as they were', draftText('offen.docx').includes('ABSATZ Erster') && inDraft('offen.docx').some(x => x.includes('KASTEN')) && J(a) === J(b) && b[8] === 'KASTEN' && b[9] && b[7] === 0, [a, b, inDraft('offen.docx')]);
    await kill(); await start(); await run(`$i('langDlg').hidden=true;flip(false);await w(1000)`);
    await run(`await tabSwitch(TABS.find(t=>t.md&&t.md.name==='offen.docx'));return 1`); await viewed(); await edit();
    const re = [await run(`return TAB.md.ew.textContent.includes('ABSATZ Erster')`), await boxes()];
    ok('After a kill paragraph and box text are recovered', J(re) === '[true,["KASTEN"]]', re);
    // an edited box: the draft holds the new text instead of the old one, the old picture stays in the session
    await textTool(); await run(`$i('dxPick').click();const d=dxsAll(TAB.md)[0];if(d)dxtOpen(TAB,d.page,d.x0,d.y0,d,dxtSource(d.img.altText));return 1`); await typeText(' NEU');
    const c = await state(); await run(`await dxeKeep(TAB);return 1`); await sleep(300); const c2 = await state(), dr = inDraft('offen.docx');
    await press('Escape', 'Escape', 27); const c3 = await boxes();
    ok('The draft of an edited box holds its new text once', dr.length === 1 && dr[0].includes('KASTEN NEU') && J(c) === J(c2) && J(c3) === '["KASTEN"]', [c, c2, dr, c3]);
    // Escape also takes back what the draft timer took of the box
    await textTool(); await run(`const d=dxsAll(TAB.md)[0];if(d)dxtOpen(TAB,d.page,d.x0,d.y0,d,dxtSource(d.img.altText));TAB.md.tbox.el.select();return 1`); await press('Delete', 'Delete', 46); await sleep(4500);
    const g1 = inDraft('offen.docx'); await press('Escape', 'Escape', 27); await sleep(4500); const g2 = inDraft('offen.docx');
    ok('Escape on an emptied box: the draft holds the old box again', g1.length === 0 && g2.length === 1 && g2[0].includes('KASTEN'), [g1, g2]);
    await fresh(); await openWord('verworfen.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('ABSATZ '); await textTool(); await boxAt('Letzter'); await typeText('FORT'); await sleep(4500);
    const n1 = inDraft('verworfen.docx'); await press('Escape', 'Escape', 27); await sleep(4500); const n2 = inDraft('verworfen.docx');
    ok('Escape on a new box: the draft holds the paragraph without the box text', n1.some(x => x.includes('FORT')) && n2.length === 0 && draftText('verworfen.docx').includes('ABSATZ Erster'), [n1, n2]);
    // a box taken in mid-composition ends composing with it, so the draft timer is not held up
    await fresh(); await openWord('komponiert.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('ABSATZ '); await textTool(); await boxAt('Letzter');
    await cdp('Input.imeSetComposition', { text: 'MITTEN', selectionStart: 6, selectionEnd: 6 }); await sleep(80);
    const i1 = await run(`const c=TAB.md.composing;dxeCommit(TAB);return c`); await sleep(4500); const i2 = await run(`return TAB.md.composing`), i3 = inDraft('komponiert.docx');
    ok('A box taken in mid-composition: composing ends and the draft holds the text', i1 === true && i2 === false && i3.some(x => x.includes('MITTEN')), [i1, i2, i3]);
    // Escape gives redo back, also after a draft was taken with the box open
    await fresh(); await openWord('wieder-vor.docx', docx()); await edit(); await clickAt('Erster', 0); await typeText('VORHER '); await press('z', 'KeyZ', 90, 2); await sleep(500);
    await textTool(); const e0 = (await state()).slice(2, 7); await boxAt('Letzter'); await typeText('weg'); await run(`await dxeKeep(TAB);return 1`); await press('Escape', 'Escape', 27); await sleep(300);
    const e1 = (await state()).slice(2, 7); await press('y', 'KeyY', 89, 2); await sleep(700); const e2 = await run(`return TAB.md.ew.textContent.includes('VORHER Erster')`);
    ok('Escape in a new box leaves redo as it was', J(e0) === J(e1) && e1[4] === false && e2, [e0, e1, e2]);
    // a box that does not go in keeps the tab unsaved; a second save writes the file
    await fresh(); await openWord('kein.docx', none); await edit(); await textTool(); await boxAt('Feldzeile'); await typeText('bleibt');
    await run(`dxeCommit(TAB);return 1`); const k0 = await run(`return[tabDirty(TAB),dxsAll(TAB.md).length]`);
    const k1 = await run(`const t=TAB;await tabClose(t);await w(200);return TABS.includes(t)`);
    pick('kein-k.docx'); const k2 = await run(`return[await __wbSaveForClose(),toastText()]`), k2f = fs.existsSync(D('kein-k.docx'));
    const k3 = await run(`const r=await __wbSaveForClose();return[r,(await __wbState()).dirty]`);
    await textTool(); await boxAt('Feldzeile'); const k4 = await run(`return TAB.md.tbox?.el.value`); await press('Escape', 'Escape', 27);
    ok('A text box that did not go in: unsaved, one save stops and says so, the next one saves and the window may close', J(k0) === '[true,0]' && k1 && k2[0] === false && /ohne ihn/.test(k2[1]) && !k2f && J(k3) === '[true,false]' && fs.existsSync(D('kein-k.docx')) && k4 === 'bleibt', [k0, k1, k2, k3, k4]);
    const two = await run(`const m=TAB.md,g=t=>({alt:'x',list:[{o:{text:t}}]});m.tkeep='';dxtLost(m,g('eins'));dxtLost(m,g('zwei'));return m.tkeep`);
    ok('A second text that did not go in does not replace the first', two === 'eins\nzwei', two);
    // long pasted text and a box taller than the page
    await fresh(); await openWord('lang-kasten.docx', docx()); await edit(); await textTool(); await boxAt('Letzter');
    const paste = n => run(`document.querySelectorAll('.toast').forEach(x=>x.remove());const d=new DataTransfer();d.setData('text/plain','x'.repeat(${n}));TAB.md.tbox.el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));await w(100);return toastText()`);
    const p1 = await paste(2000), p2 = await paste(2001);
    ok('Pasted text that will be cut says so', p1 === '' && /2000 Zeichen/.test(p2), [p1, p2]);
    const tall = await run(`const el=TAB.md.tbox.el;el.value='Zeile\\n'.repeat(80);el.dispatchEvent(new Event('input'));document.querySelectorAll('.toast').forEach(x=>x.remove());dxeCommit(TAB);await w(300);return toastText()`);
    ok('A box taller than the page says so', /höher als die Seite/.test(tall), tall);
    // a crashed editor leaves the box text on screen
    for (const [what, code] of [['found by a check', `Object.defineProperty(TAB.md.ed,'version',{get(){throw new Error('wasm')}});tabDirty(TAB);`], ['found while the box is taken in', `TAB.md.ed.flushActiveBlock=()=>{throw new Error('wasm')};`]]) {
      await fresh(); await openWord('kaputt.docx', docx()); await edit(); await textTool(); await boxAt('Letzter'); await typeText('KOPIERMICH');
      const got = await run(`${code}mdLeave(TAB);dxeCommit(TAB);await w(200);const b=TAB.md.ew.querySelector('textarea.dx-text');return[TAB.md.dead,b?.value,!!b&&b.getClientRects().length>0]`);
      ok(`A crashed editor keeps the box text visible (${what})`, J(got) === '[true,"KOPIERMICH",true]', got);
    }
  }
  // ---- security audit: a crafted file with hundreds of text frames must not freeze the window
  {
    const many = n => { const fr = (t, x, y) => PP(R(t), `<w:framePr w:w="3000" w:hSpace="141" w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="${x}" w:y="${y}"/>`);
      return docx(Array.from({ length: n }, (_, i) => fr('L' + i, 1417, 1500 + i * 20) + fr('R' + i, 7090, 1510 + i * 20)).join('') + PP(R('Rumpf.')) + BODY); };
    for (const [n, limit] of [[200, 15000], [400, 30000]]) {
      await fresh(); const t0 = Date.now(); let got;
      try { await openWord(`viele${n}.docx`, many(n)); const v = await viewed(); got = [v.pages, v.none, await run(`return TAB.md.pg?TAB.md.pg.querySelectorAll('[data-layr-wrap]').length:-1`), Date.now() - t0]; } catch (e) { got = [0, String(e).slice(0, 80), -1, Date.now() - t0]; }
      ok(`${n} + ${n} text frames show pages in time, without floats`, got[0] > 0 && got[2] === 0 && got[3] < limit, got);
    }
    ok('A colour in a description that is no string is ignored', await run(`return dxtSource('layr-text:'+JSON.stringify({t:'x',c:['#123456']})).c`) === '#000000');
  }
} catch (e) { ok('Run without an exception', false, String(e && e.stack || e)); }
await kill();
for (const d of [profile, dir]) try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {}
console.log(failed ? `${failed} failed` : 'All checks passed.');
process.exit(failed ? 1 : 0);
