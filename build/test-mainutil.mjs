// Unit test for app/mainutil.js (file and startup helpers of the main process) and app/asr-models.js (table of the speech models). No Electron needed.  Usage: node build/test-mainutil.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), u = require('../app/mainutil.js');
let bad = 0;
const t = (name, ok, extra) => { console.log((ok ? 'OK   ' : 'FAIL ') + name + (ok || extra === undefined ? '' : ' ' + JSON.stringify(extra))); if (!ok) bad++; };
const err = code => Object.assign(new Error(code), { code });
// fake file system: a set of names, with operations that can be told to fail
const fake = (names, fail = {}) => ({ names: new Set(names), existsSync(p) { return this.names.has(p); },
  linkSync(a, b) { if (fail.link) throw err(fail.link); if (this.names.has(b)) throw err('EEXIST'); this.names.add(b); },
  unlinkSync(p) { if (fail.unlink === p) throw err('EPERM'); this.names.delete(p); },
  renameSync(a, b) { if (fail.rename) throw err(fail.rename); this.names.delete(a); this.names.add(b); } });
{ const f = fake(['a']); t('move', u.moveNoReplace('a', 'b', f).ok === true && String([...f.names]) === 'b'); }
{ const f = fake(['a', 'b']); t('move never replaces', u.moveNoReplace('a', 'b', f).error === 'exists' && f.names.size === 2); }
{ const f = fake(['a'], { unlink: 'a' }), r = u.moveNoReplace('a', 'b', f); t('locked source: new name taken back, error fs', r.error === 'fs' && String([...f.names]) === 'a', [r, [...f.names]]); }
{ const f = fake(['a'], { link: 'EPERM' }); t('no hard links: rename', u.moveNoReplace('a', 'b', f).ok === true && String([...f.names]) === 'b'); }
const busy = (times, code = 'EBUSY') => { let n = 0; return { calls: () => n, renameSync() { if (++n <= times) throw err(code); } }; };
const run = (fsx, platform) => { const waits = []; try { u.replaceFile('t', 'x', { platform, fsx, wait: ms => waits.push(ms) }); return { waits }; } catch (e) { return { waits, code: e.code }; } };
{ const f = busy(3), r = run(f, 'win32'); t('win32: retries a locked target', !r.code && f.calls() === 4 && r.waits.length === 3, r); }
{ const f = busy(99, 'EPERM'), r = run(f, 'win32'); t('win32: gives up with LOCKED', r.code === 'LOCKED' && f.calls() === 6, r); }
{ const f = busy(1), r = run(f, 'linux'); t('linux: no retry', r.code === 'EBUSY' && f.calls() === 1, r); }
{ const f = busy(1, 'ENOSPC'), r = run(f, 'win32'); t('other errors pass through', r.code === 'ENOSPC' && f.calls() === 1, r); }
{ let checks = 0; const f = busy(99), waits = []; let code; try { u.replaceFile('t', 'x', { platform: 'win32', fsx: f, wait: ms => waits.push(ms), check: () => ++checks < 3 }); } catch (e) { code = e.code; }
  t('check runs before every attempt: a change during the retries stops them with CHANGED', code === 'CHANGED' && checks === 3 && f.calls() === 2, { code, checks, calls: f.calls() }); }
{ const got = [], q = u.openQueue(x => got.push(x)); q.push(1); q.push(2); const early = got.length; q.setReady(true); q.push(3); q.setReady(false); q.push(4);
  t('open queue: held until ready, then in order', early === 0 && String(got) === '1,2,3', got); q.setReady(true); t('open queue: held again during a reload', String(got) === '1,2,3,4', got); }
{ const f = busy(99, 'EACCES'), r = run(f, 'win32'); t('win32: EACCES is reported as missing access, not as open elsewhere', r.code === 'DENIED' && f.calls() === 6, r); }
{ const got = [], q = u.openQueue(x => got.push(x)); for (let i = 0; i < 25; i++) q.push(i); q.setReady(true); t('open queue: holds at most 10', String(got) === '15,16,17,18,19,20,21,22,23,24', got); }
{ const got = [], q = u.openQueue(x => got.push(x)); q.push(1); q.close?.(); q.push(2); q.setReady(true); t('open queue: a closed queue keeps and accepts nothing', got.length === 0, got); q.push(3); t('open queue: open again once a page is ready', String(got) === '3', got); }
{ const got = [], q = u.openQueue(x => got.push(x)); q.setReady(true); q.hold(true); q.push(1); q.setReady(false); q.setReady(true); const early = got.length; q.hold(false);
  t('open queue: held while the close question is open', early === 0 && String(got) === '1', [early, got]); }
{ const got = [], q = u.openQueue(x => got.push(x)); q.setReady(true); q.hold(true); q.push(1); q.push(2); const taken = q.take(); q.hold(false);
  t('open queue: take() hands over what waits and leaves nothing behind', String(taken) === '1,2' && got.length === 0, [taken, got]); }
// speech models: which package is installed, judged by the file sizes of one package together
{ const { MODELS, DEFAULT, isModel, installedState, pickModel } = require('../app/asr-models.js'), sizes = o => f => { if (!(f in o)) throw err('ENOENT'); return o[f]; };
  const now = id => Object.fromEntries(Object.entries(MODELS[id].files).map(([f, [n]]) => [f, n])), v3 = MODELS['parakeet-v3'];
  const offered = Object.keys(MODELS).filter(id => MODELS[id].offered);
  t('models: Ultra (default) and Whisper are offered, v3 is only known and has no download', String(offered) === 'parakeet-ultra,whisper-turbo' && String(Object.keys(MODELS)) === 'parakeet-ultra,parakeet-v3,whisper-turbo' && DEFAULT === 'parakeet-ultra' && !v3.url && !v3.sha256);
  { const U = 'parakeet-ultra', V = 'parakeet-v3', W = 'whisper-turbo', pick = (saved, ...have) => pickModel(saved, id => have.includes(id));
    const got = [pick(''), pick('', V), pick('', V, W), pick('', V, U), pick('', W), pick(V, V, U), pick(V), pick(V, W), pick(V, U), pick(W, V), pick('__proto__', V)];
    t('models: v3 stays in use until Ultra is installed, a saved choice is kept, nobody is sent to a missing v3', String(got) === String([U, V, V, U, W, V, U, W, U, W, V]), got); }
  t('models: every package and file is pinned, folders differ', offered.map(id => MODELS[id]).every(m => m.url.startsWith('https://github.com/fxwfcvwqny-source/Layr/releases/download/') && m.size > 1e8 && /^[0-9a-f]{64}$/.test(m.sha256)) && Object.values(MODELS).every(m => Object.values(m.files).every(([n, h]) => n > 0 && /^[0-9a-f]{64}$/.test(h))) && new Set(Object.values(MODELS).map(m => m.folder)).size === 3);
  t('models: the pinned files count as current', Object.keys(MODELS).every(id => installedState(id, sizes(now(id))) === 'current'));
  t('models: the earlier four-file packages of v3 stay installed', v3.old.length === 3 && v3.old.every(o => Object.keys(o).length === 4 && installedState('parakeet-v3', sizes(o)) === 'old'));
  t('models: a missing file or a mix of packages is not installed', installedState('parakeet-v3', sizes({})) === null && installedState('parakeet-v3', sizes({ ...now('parakeet-v3'), 'encoder.int8.weights': 5 })) === null
    && installedState('parakeet-v3', sizes({ ...v3.old[0], 'encoder.int8.onnx': now('parakeet-v3')['encoder.int8.onnx'] })) === null && installedState('parakeet-v3', sizes({ ...v3.old[1], 'encoder.int8.onnx': 652282294 })) === null);
  t('models: unknown names are refused', !isModel('__proto__') && !isModel('../x') && !isModel(undefined) && isModel('whisper-turbo')); }
// replacing a folder: the backup next to it survives a failed swap (real file system, renames made to fail)
{ const fs = require('node:fs'), path = require('node:path'), root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'layr-swap-'));
  const dst = path.join(root, 'model'), src = path.join(root, '.unpack-x'), bak = dst + '.previous', read = d => fs.existsSync(d) ? fs.readFileSync(path.join(d, 'f'), 'utf8') : null;
  const put = (d, x) => { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'f'), x); };
  const failing = n => ({ ...fs, existsSync: fs.existsSync, renameSync(a, b) { if (b === dst && n-- > 0) throw err('EPERM'); fs.renameSync(a, b); } });
  const swap = n => { try { u.replaceDir(src, dst, { fsx: failing(n), wait: () => {} }); return 'ok'; } catch (e) { return e.code; } };
  put(dst, 'old'); put(src, 'new'); const a = [swap(0), read(dst), read(bak)];
  t('replace folder: new content in place, backup gone', String(a) === 'ok,new,', a);
  put(src, 'newer'); const b = [swap(2), read(dst), read(bak)];
  t('replace folder: a failed swap restores the old one, also after a failed restore', String(b) === 'EPERM,new,', b);
  const c = [swap(99), read(dst), read(bak)];
  t('replace folder: if restoring keeps failing the backup stays', String(c) === 'EPERM,,new', c);
  u.restorePrevious(dst); const d = [read(dst), read(bak)];
  t('replace folder: a lone backup is put back', String(d) === 'new,', d);
  fs.rmSync(root, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
