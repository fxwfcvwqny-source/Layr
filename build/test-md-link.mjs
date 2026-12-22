// Unit test for app/mdlink.js (Markdown link check of the main process). No Electron needed.  Usage: node build/test-md-link.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { mdLinkOk, mdWinNameBad, mdHostLocal, mdWinPathBad, mdFdMatches } = createRequire(import.meta.url)('../app/mdlink.js');
let bad = 0;
const t = (name, ok) => { console.log((ok ? 'OK   ' : 'FAIL ') + name); if (!ok) bad++; };
for (const u of ['https://a.b', 'http://c.d/e?f=g#h', 'mailto:u@v.w', 'HTTPS://X.Y/Z', 'https://[::1]/x', 'http://127.0.0.1:8080/']) t('accepts ' + u, typeof mdLinkOk(u) === 'string');
for (const u of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://x.y/z', 'about:blank', 'blob:https://x/y', '//evil.example', 'https://', 'https:///x', 'mailto:', 'https:x',
  'https://user@x.y/', 'https://user:pw@x.y/', 'https://:pw@x.y/', 'https://x y', 'https://x\ty', 'https://x.y/\n', ' https://x.y', 'https://x.y\\z', 'https://\u200bx.y', 'https://x.y/<', '', 'x', 'https://x.y/' + 'a'.repeat(2048)]) t('rejects ' + JSON.stringify(u).slice(0, 40), mdLinkOk(u) === null);
for (const u of ['mailto:u@v.w?cc=x@y.z', 'mailto:u@v.w?', 'mailto:u@v.w#f', 'mailto:u@v.w?subject=hi#x']) t('rejects ' + u, mdLinkOk(u) === null);
for (const u of ['mailto:a@b.c%3Fbody%3Dx', 'mailto:a@b.c%0D%0ABcc:x@y.z', 'mailto:a@b.c&body=x', 'mailto:a@b.c%26body=x', 'mailto:a@b.c%23x', 'mailto:a@b.c%2525', 'mailto:a@b.c%20d@e.f', 'mailto:a@b.c%E0%A4%A', 'mailto:a@b.c%C2%85']) t('rejects ' + u, mdLinkOk(u) === null);
for (const u of ['mailto:a@b.c%C2%AD', 'mailto:a@b.c%E2%80%8B', 'mailto:a@b.c%E2%80%8F', 'mailto:a@%E2%80%AEc.b', 'mailto:a@b.c%E2%80%AA', 'mailto:a@b.c%E2%81%A0', 'mailto:a@b.c%E2%81%AF', 'mailto:a@b.c%EF%BB%BF', 'mailto:a@b.c%E2%81%A6', 'mailto:a@b.c%E2%81%A5', 'mailto:a@b.c%D8%9C', 'mailto:a@b.c%F3%A0%80%81']) t('rejects invisible/bidi ' + u, mdLinkOk(u) === null);
for (const u of ['mailto:a@b.c', 'mailto:a@b.c,d@e.f']) t('accepts ' + u, typeof mdLinkOk(u) === 'string');
for (const v of [null, undefined, 5, {}, ['https://a.b']]) t('rejects non-string ' + String(v), mdLinkOk(v) === null);
t('Punycode host', mdLinkOk('https://b\u00fccher.example/') === 'https://xn--bcher-kva.example/');
t('limit 2048 accepted', mdLinkOk('https://x.y/' + 'a'.repeat(2048 - 12)) !== null);
for (const n of ['a.md', 'notes.markdown', 'console.md', 'a b.md', 'nul2.md']) t('win name ok ' + n, mdWinNameBad(n) === false);
for (const n of ['a.md:stream', 'a:b.md', 'NUL.md', 'con', 'Aux.markdown', 'com1.md', 'LPT9.md', 'CON .md', 'nul .md', 'CONIN$.md', 'conout$', 'COM\u00b9.md', 'lpt\u00b3.txt', 'a.md.', 'a.md ', '', null]) t('win name bad ' + n, mdWinNameBad(n) === true);
for (const q of ['C:\\a\\b.md', 'c:/a/b.md', 'D:\\notes\\x y.markdown', 'C:\\a']) t('win path ok ' + q, mdWinPathBad(q) === false);
for (const q of ['\\\\server\\share\\a.md', '//server/share/a.md', '\\\\?\\C:\\a.md', '\\\\.\\C:\\a.md', '\\\\?\\UNC\\s\\h\\a.md', 'C:\\a.md:stream', 'C:\\a:b\\c.md', 'C::\\a.md', ':a.md', 'a:b:c.md', '', null]) t('win path bad ' + q, mdWinPathBad(q) === true);
const hostOf = u => new URL(u).hostname;
for (const u of ['http://localhost/', 'http://LOCALHOST./', 'http://a.localhost/', 'http://printer.local/', 'http://127.0.0.1/', 'http://127.1/', 'http://0x7f.1/', 'http://2130706433/', 'http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.1/', 'http://169.254.169.254/', 'http://100.64.0.1/', 'http://0.0.0.0/', 'http://[::1]/', 'http://[::]/', 'http://[fe80::1]/', 'http://[fd12:3456::1]/', 'http://[fc00::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:192.168.0.1]/']) t('local host ' + u, mdHostLocal(hostOf(u)) === true);
for (const u of ['https://example.org/', 'http://8.8.8.8/', 'http://172.15.0.1/', 'http://172.32.0.1/', 'http://192.169.0.1/', 'http://100.128.0.1/', 'http://[2001:db8::1]/', 'http://[::ffff:8.8.8.8]/', 'http://locale.example/', 'http://mylocal.com/', 'http://xn--bcher-kva.example/']) t('public host ' + u, mdHostLocal(hostOf(u)) === false);
t('local host non-string', mdHostLocal(null) === false);
if (process.platform !== 'win32') {   // the link is re-pointed between openSync and the check
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layr-fd-')), at = n => path.join(dir, n);
  for (const n of ['b.md', 'c.md', 'x.txt']) fs.writeFileSync(at(n), n);
  fs.symlinkSync(at('b.md'), at('a.md'));
  const fd = fs.openSync(at('a.md'), 'r'), st = fs.fstatSync(fd), ext = /\.md$/i;
  const point = n => { fs.rmSync(at('a.md')); fs.symlinkSync(at(n), at('a.md')); };
  t('descriptor matches its path', mdFdMatches(st, at('a.md'), ext, false) === true);
  point('c.md');
  t('link re-pointed to another file of the same kind is refused', mdFdMatches(st, at('a.md'), ext, false) === false);
  t('on Windows only the ending is checked', mdFdMatches(st, at('a.md'), ext, true) === true);
  point('x.txt');
  t('link re-pointed to another kind is refused, also on Windows', mdFdMatches(st, at('a.md'), ext, false) === false && mdFdMatches(st, at('a.md'), ext, true) === false);
  fs.closeSync(fd); fs.rmSync(dir, { recursive: true, force: true });
}
console.log(bad ? bad + ' failed' : 'All fine');
process.exit(bad ? 1 : 0);
