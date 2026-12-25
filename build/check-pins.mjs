// Checks that the pinned speech model packages (app/asr-models.js) are still what the download address serves.
// They are copies in a pre-release of Layr's own repository; an asset there can still be replaced by hand.
// Default: HEAD request per model, compares Content-Length with the pinned size. --full: also streams the packages and compares sha256.
// All models are checked before the exit code is decided: 0 = pins current, 1 = a pin is stale, 2 = network/parse error (and no stale pin).
// Remote data is only printed as sanitized text.
import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';

const full = process.argv.includes('--full');
const table = process.argv.find(a => a.startsWith('--table='))?.slice(8) || fileURLToPath(new URL('../app/asr-models.js', import.meta.url));
const clean = v => String(v ?? '(none)').replace(/[^\x20-\x7e]/g, '?').slice(0, 200);
class Result extends Error { constructor(code, m) { super(m); this.code = code; } }
const stop = (code, m) => { throw new Result(code, m); };
const mismatch = (what, pinned, got) => stop(1, `PIN STALE: ${what} differs.\n  pinned:   ${pinned}\n  upstream: ${clean(got)}\n` +
  'Model package changed, re-pin needed, see docs/RELEASE-CHECKLIST.md\n' +
  'Modellpaket hat sich geaendert, neu pinnen, siehe docs/RELEASE-CHECKLIST.md');

async function check({ url, size, sha256 }) {
  if (!/^https:\/\//.test(url) || !Number.isSafeInteger(size) || !/^[0-9a-f]{64}$/.test(sha256)) stop(2, 'ERROR: bad entry (url, size, sha256).');
  const head = await fetch(url, { method: 'HEAD', redirect: 'follow' });
  if (!head.ok) stop(2, `ERROR: HEAD ${head.status} for ${url}`);
  const len = head.headers.get('content-length');
  console.log(`url:           ${url}\nlast-modified: ${clean(head.headers.get('last-modified'))}\netag:          ${clean(head.headers.get('etag'))}\nsize:          pinned ${size}, upstream ${clean(len)}`);
  if (len === null) stop(2, 'ERROR: upstream sent no Content-Length.');
  if (Number(len) !== size) mismatch('size', size, len);
  if (full) {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok || !res.body) stop(2, `ERROR: GET ${res.status} for ${url}`);
    const h = crypto.createHash('sha256'); let n = 0;
    for await (const c of Readable.fromWeb(res.body)) { h.update(c); n += c.length; }
    const hex = h.digest('hex');
    console.log(`sha256:        pinned ${sha256}, upstream ${hex} (${n} bytes)`);
    if (n !== size) mismatch('streamed size', size, n);
    if (hex !== sha256) mismatch('sha256', sha256, hex);
  }
  console.log('OK: pin matches upstream' + (full ? ' (size + sha256)' : ' (size only; use --full for sha256)'));
}

let models = {};
try { models = createRequire(import.meta.url)(path.resolve(table)).MODELS; } catch (e) { console.error('ERROR: ' + clean(e && e.message)); process.exit(2); }
if (!models || !Object.keys(models).length) { console.error('ERROR: no models in ' + table); process.exit(2); }
const codes = [];
for (const [id, m] of Object.entries(models)) {
  if (m.offered === false) { console.log(`\n== ${id}\nskipped: no longer offered for download`); continue; }
  console.log(`\n== ${id}`);
  try { await check(m); codes.push(0); } catch (e) { codes.push(e instanceof Result ? e.code : 2); console.error(e instanceof Result ? e.message : 'ERROR: ' + clean(e && e.message)); }
}
process.exit(codes.includes(1) ? 1 : codes.includes(2) ? 2 : 0);
