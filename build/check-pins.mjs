// Checks that the pinned Parakeet model package (ASR_PKG in app/main.js) is still what upstream serves.
// The upstream release asset is mutable (replaced silently on 2026-11-07, 2026-12-14 and 2026-12-24).
// Default: HEAD request, compares Content-Length with the pinned size. --full: also streams the package and compares sha256.
// Exit 0 = pin current, 1 = pin stale, 2 = network/parse error. Remote data is only printed as sanitized text.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';

const full = process.argv.includes('--full');
const mainJs = process.argv.find(a => a.startsWith('--main='))?.slice(7) || 'app/main.js';
const clean = v => String(v ?? '(none)').replace(/[^\x20-\x7e]/g, '?').slice(0, 200);
const die = (code, m) => { console.error(m); process.exit(code); };

const src = fs.readFileSync(mainJs, 'utf8');
const m = /const ASR_PKG = \{\s*url: ASR_TEST \|\| '(https:\/\/[^']+)',\s*size: (\d+), sha256: '([0-9a-f]{64})'/.exec(src);
if (!m) die(2, 'ERROR: cannot parse ASR_PKG (url, size, sha256) in ' + mainJs + ' - the format changed, update build/check-pins.mjs.');
const [, url, sizeStr, sha256] = m, size = Number(sizeStr);

const mismatch = (what, pinned, got) => die(1, `PIN STALE: ${what} differs.\n  pinned:   ${pinned}\n  upstream: ${clean(got)}\n` +
  'Upstream model changed, re-pin needed, see docs/RELEASE-CHECKLIST.md\n' +
  'Upstream-Modell hat sich geaendert, neu pinnen, siehe docs/RELEASE-CHECKLIST.md');

try {
  const head = await fetch(url, { method: 'HEAD', redirect: 'follow' });
  if (!head.ok) die(2, `ERROR: HEAD ${head.status} for ${url}`);
  const len = head.headers.get('content-length');
  console.log(`url:           ${url}\nlast-modified: ${clean(head.headers.get('last-modified'))}\netag:          ${clean(head.headers.get('etag'))}\nsize:          pinned ${size}, upstream ${clean(len)}`);
  if (len === null) die(2, 'ERROR: upstream sent no Content-Length.');
  if (Number(len) !== size) mismatch('size', size, len);
  if (full) {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok || !res.body) die(2, `ERROR: GET ${res.status} for ${url}`);
    const h = crypto.createHash('sha256'); let n = 0;
    for await (const c of Readable.fromWeb(res.body)) { h.update(c); n += c.length; }
    const hex = h.digest('hex');
    console.log(`sha256:        pinned ${sha256}, upstream ${hex} (${n} bytes)`);
    if (n !== size) mismatch('streamed size', size, n);
    if (hex !== sha256) mismatch('sha256', sha256, hex);
  }
  console.log('OK: pin matches upstream' + (full ? ' (size + sha256)' : ' (size only; use --full for sha256)'));
} catch (e) {
  die(2, 'ERROR: ' + clean(e && e.message));
}
