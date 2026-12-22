// Unit test for app/mainutil.js (file and startup helpers of the main process). No Electron needed.  Usage: node build/test-mainutil.mjs
import { createRequire } from 'node:module';
const u = createRequire(import.meta.url)('../app/mainutil.js');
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
process.exit(bad ? 1 : 0);
