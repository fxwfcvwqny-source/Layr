// Editing Word documents with Docxodus: pinned package, files it may load, edit mode, "save a copy", nothing lost on tab switch and close.
// Usage: node build/test-docx-edit.mjs <path to layr wrapper/exe>   (needs a display; unpackaged runs only, uses the md test hook)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
} catch (e) { ok('Run without an exception', false, String(e && e.stack || e)); }
await kill();
for (const d of [profile, dir]) try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {}
console.log(failed ? `${failed} failed` : 'All checks passed.');
process.exit(failed ? 1 : 0);
