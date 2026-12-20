// Unit test for app/mdlink.js (Markdown link check of the main process). No Electron needed.  Usage: node build/test-md-link.mjs
import { createRequire } from 'node:module';
const { mdLinkOk, mdWinNameBad } = createRequire(import.meta.url)('../app/mdlink.js');
let bad = 0;
const t = (name, ok) => { console.log((ok ? 'OK   ' : 'FAIL ') + name); if (!ok) bad++; };
for (const u of ['https://a.b', 'http://c.d/e?f=g#h', 'mailto:u@v.w', 'HTTPS://X.Y/Z', 'https://[::1]/x', 'http://127.0.0.1:8080/']) t('accepts ' + u, typeof mdLinkOk(u) === 'string');
for (const u of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://x.y/z', 'about:blank', 'blob:https://x/y', '//evil.example', 'https://', 'https:///x', 'mailto:', 'https:x',
  'https://user@x.y/', 'https://user:pw@x.y/', 'https://:pw@x.y/', 'https://x y', 'https://x\ty', 'https://x.y/\n', ' https://x.y', 'https://x.y\\z', 'https://\u200bx.y', 'https://x.y/<', '', 'x', 'https://x.y/' + 'a'.repeat(2048)]) t('rejects ' + JSON.stringify(u).slice(0, 40), mdLinkOk(u) === null);
for (const u of ['mailto:u@v.w?cc=x@y.z', 'mailto:u@v.w?', 'mailto:u@v.w#f', 'mailto:u@v.w?subject=hi#x']) t('rejects ' + u, mdLinkOk(u) === null);
for (const u of ['mailto:a@b.c%3Fbody%3Dx', 'mailto:a@b.c%0D%0ABcc:x@y.z', 'mailto:a@b.c&body=x', 'mailto:a@b.c%26body=x', 'mailto:a@b.c%23x', 'mailto:a@b.c%2525', 'mailto:a@b.c%20d@e.f', 'mailto:a@b.c%E0%A4%A', 'mailto:a@b.c%C2%85']) t('rejects ' + u, mdLinkOk(u) === null);
for (const u of ['mailto:a@b.c', 'mailto:a@b.c,d@e.f']) t('accepts ' + u, typeof mdLinkOk(u) === 'string');
for (const v of [null, undefined, 5, {}, ['https://a.b']]) t('rejects non-string ' + String(v), mdLinkOk(v) === null);
t('Punycode host', mdLinkOk('https://b\u00fccher.example/') === 'https://xn--bcher-kva.example/');
t('limit 2048 accepted', mdLinkOk('https://x.y/' + 'a'.repeat(2048 - 12)) !== null);
for (const n of ['a.md', 'notes.markdown', 'console.md', 'a b.md', 'nul2.md']) t('win name ok ' + n, mdWinNameBad(n) === false);
for (const n of ['a.md:stream', 'a:b.md', 'NUL.md', 'con', 'Aux.markdown', 'com1.md', 'LPT9.md', 'CON .md', 'nul .md', 'CONIN$.md', 'conout$', 'COM\u00b9.md', 'lpt\u00b3.txt', 'a.md.', 'a.md ', '', null]) t('win name bad ' + n, mdWinNameBad(n) === true);
console.log(bad ? bad + ' failed' : 'All fine');
process.exit(bad ? 1 : 0);
