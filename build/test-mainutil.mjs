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
{ let out = 0; const got = [], q = u.openQueue(x => got.push(x), () => out++); for (let i = 0; i < 105; i++) q.push(i); q.setReady(true); t('open queue: holds the first 100 and reports every file left out', got.length === 100 && got[0] === 0 && got[99] === 99 && out === 5, [got.length, got[0], out]); }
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
// preferred languages for Whisper: which language each part is recognized in, and that the helper switches it without loading the model again
{ const { LANGS, cleanLangs, decodeInLangs } = require('../app/asr-models.js');
  t('languages: only known codes, each once, in the order they were ticked', String(cleanLangs(['tr', 'xx', 'de', 'tr', '__proto__', 5])) === 'tr,de' && !cleanLangs('de').length && LANGS.length === 15);
  const runs = async (heard, langs, last, text = 'x') => { const used = []; const r = await decodeInLangs(async l => { used.push(l || 'auto'); return { text, lang: l || heard }; }, langs, last); return used.join('+') + '=' + r.lang; };
  const got = [await runs('en', []), await runs('en', ['tr']), await runs('en', ['de', 'en']), await runs('nl', ['de', 'en']), await runs('nl', ['de', 'en'], 'en'), await runs('nl', ['de', 'en'], 'tr'), await runs('', ['de', 'en']), await runs('nl', ['de', 'en'], '', '')];
  t('languages: none = automatic, one = always that one, several = a second pass only for another language', String(got) === 'auto=en,tr=tr,auto=en,auto+de=de,auto+en=en,auto+de=de,auto=,auto=nl', got);
  const kept = async second => (await decodeInLangs(async l => l ? second() : { text: 'first', lang: 'nl' }, ['de', 'en'], '')).text;
  const back = [await kept(() => ({ text: '', lang: 'de' })), await kept(() => { throw new Error('x'); })];
  t('languages: a second pass that fails or gives nothing keeps the first result', String(back) === 'first,first', back);
  // the helper itself, with a stand-in for sherpa-onnx that "hears" the languages in `heard`
  const { EventEmitter } = require('node:events'), log = [], heard = ['en', 'nl', 'nl', 'de'], out = new Map(), port = new EventEmitter(); let lang = null, busy = 0, overlap = false;
  class Rec { static async createAsync(c) { log.push('load:' + (c.modelConfig.whisper ? c.modelConfig.whisper.task : 'parakeet')); lang = c.modelConfig.whisper?.language; return new Rec(); }
    setConfig(c) { if (busy) overlap = true; lang = c.modelConfig.whisper.language; log.push('set:' + lang + ':' + c.modelConfig.whisper.task); }
    createStream() { return { acceptWaveform() {} }; }
    async decodeAsync() { if (busy++) overlap = true; await new Promise(r => setTimeout(r, 5)); busy--; const l = lang || heard.shift(); log.push('dec:' + l); return { text: ' ' + l + ' ', lang: l }; } }
  const file = require.resolve('sherpa-onnx-node'); require.cache[file] = { id: file, filename: file, loaded: true, exports: { OfflineRecognizer: Rec } };
  port.postMessage = m => { out.get(m.key)(m); }; process.parentPort = port; require('../app/asr-worker.js');
  const call = (key, m) => new Promise(r => { out.set(key, r); port.emit('message', { data: { ...m, key } }); }), dec = (key, langs) => call(key, { t: 'dec', samples: new Float32Array(1600), langs });
  await call('l', { t: 'load', kind: 'whisper', dir: '/nowhere', threads: 1 });
  const res = (await Promise.all([dec('a', ['de', 'en']), dec('b', ['de', 'en']), dec('c', ['tr']), dec('d', ['de', 'en']), dec('e', [])])).map(m => m.text);
  t('helper: transcribes, loads once, keeps to the preferred languages, one part after the other', String(res) === 'en,en,tr,de,de' && !overlap && String(log) === 'load:transcribe,dec:en,dec:nl,set:en:transcribe,dec:en,set:tr:transcribe,dec:tr,set::transcribe,dec:nl,set:de:transcribe,dec:de,set::transcribe,dec:de', [res, log, overlap]);
  log.length = 0; await call('l2', { t: 'load', kind: 'parakeet', dir: '/nowhere', threads: 1 }); lang = 'de'; await dec('p', ['tr']);
  t('helper: Parakeet is not asked for a language', String(log) === 'load:parakeet,dec:de', log);
  delete process.parentPort; }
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
// a tab dragged out of the window: where the new window goes
{ const size = { width: 1400, height: 900 }, main = { x: 0, y: 0, width: 1920, height: 1040 }, at = (x, y, s = size, a = main) => Object.values(u.placeWindow({ x, y }, s, a)).join();
  t('new window: at the pointer', at(400, 100) === '280,80,1400,900', at(400, 100));
  t('new window: kept inside the work area on every side', String([at(1900, 1030), at(0, 0), at(1900, 0), at(0, 1030)].join(' ')) === '520,140,1400,900 0,0,1400,900 520,0,1400,900 0,140,1400,900');
  const left = { x: -1920, y: -200, width: 1920, height: 1040 };
  t('new window: display with negative coordinates', at(-1700, -100, size, left) === '-1820,-120,1400,900' && at(-1910, -190, size, left) === '-1920,-200,1400,900' && at(-5, 830, size, left) === '-1400,-60,1400,900', [at(-1700, -100, size, left), at(-5, 830, size, left)]);
  const second = { x: 1920, y: 40, width: 1280, height: 680 };
  t('new window: second display smaller than the window', at(2500, 300, size, second) === '1920,40,1280,680', at(2500, 300, size, second));
  t('new window: whole numbers', at(400.4, 100.6) === '280,81,1400,900', at(400.4, 100.6)); }
// a tab dragged onto the tab bar of another window
{ const bar = { x: 0, y: 50, width: 600, height: 36 }, win = (id, x, y, order, b = bar) => ({ id, bounds: { x, y, width: 600, height: 500 }, bar: b, order });
  const hit = (x, y, wins, src = 'a') => u.barHit({ x, y }, wins, src), two = [win('a', 0, 0, 2), win('b', 700, 0, 1)];
  t('bar hit: on the bar of another window', hit(800, 60, two) === 'b');
  t('bar hit: off the bar, outside every window, on the own window', hit(800, 200, two) === null && hit(650, 60, two) === null && hit(100, 60, two) === null);
  const edges = [[700, 50], [1299, 85], [699, 50], [1300, 50], [700, 49], [700, 86]].map(([x, y]) => hit(x, y, two));
  t('bar hit: left and top edge belong to the bar, right and bottom do not', String(edges) === 'b,b,,,,', edges);
  const left = [win('a', 0, 0, 1), win('b', -1920, -200, 2)];
  t('bar hit: negative coordinates', hit(-1900, -140, left) === 'b' && hit(-1900, -200, left) === null && hit(-1921, -140, left) === null);
  const over = [win('a', 0, 0, 3), win('b', 700, 0, 1), win('c', 700, 0, 2)];
  t('bar hit: overlap, the window focused last wins', hit(800, 60, over) === 'c' && hit(800, 60, [over[0], { ...over[1], order: 4 }, over[2]]) === 'b');
  t('bar hit: a window in front hides the bar behind it', hit(800, 60, [two[0], two[1], win('c', 700, -100, 5)]) === null);
  t('bar hit: the source wins where it covers, even when focused earlier', hit(800, 60, [win('a', 750, 0, 1), win('b', 700, 0, 2)]) === null && hit(720, 60, [win('a', 750, 0, 1), win('b', 700, 0, 2)]) === 'b');
  t('bar hit: a window without a bar takes nothing', hit(800, 60, [two[0], win('b', 700, 0, 1, null)]) === null);
  t('bar hit: a bar reported larger than the window counts only inside it', hit(1350, 60, [two[0], win('b', 700, 0, 1, { x: -50, y: 0, width: 5000, height: 5000 })]) === null);
  t('bar rect: only finite positive numbers', !!u.barRect(bar) && [null, 'x', {}, { ...bar, x: '0' }, { ...bar, y: NaN }, { ...bar, width: Infinity }, { ...bar, height: 0 }, { ...bar, width: -1 }].every(r => u.barRect(r) === null) && JSON.stringify(u.barRect({ ...bar, extra: 1 })) === JSON.stringify(bar));
  const w = u.nativeWayland, env = { WAYLAND_DISPLAY: 'wayland-0' };
  t('native Wayland: only on Linux with a Wayland display and without the X11 switch', w('linux', env, '') && w('linux', env, 'wayland') && !w('linux', env, 'x11') && !w('linux', {}, '') && !w('win32', env, '')); }
// Windows taskbar: the ID set by the program equals build.appId, which the installer writes into the shortcuts
{ const fs = require('node:fs'), main = fs.readFileSync(new URL('../app/main.js', import.meta.url), 'utf8'), id = require('../package.json').build.appId;
  const set = [...main.matchAll(/setAppUserModelId\('([^']*)'\)/g)].map(m => m[1]);
  t('taskbar: the app user model id equals build.appId', set.length === 1 && set[0] === id, [set, id]); }
process.exit(bad ? 1 : 0);
