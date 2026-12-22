// Unit test for app/docx.js (ZIP reader for .docx in the main process). No Electron needed.  Usage: node build/test-docx-zip.mjs
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
const { readDocx } = createRequire(import.meta.url)('../app/docx.js');
let bad = 0;
const t = (name, ok) => { console.log((ok ? 'OK   ' : 'FAIL ') + name); if (!ok) bad++; };
const is = (name, buf, error) => { const r = readDocx(buf); t(`${name} -> ${error}`, r.ok === false && r.error === error); };
const good = (name, buf) => t(name, readDocx(buf).ok === true);

// Builds a ZIP. Per entry: name, data, method, flags, extra and overrides (crc, csize, usize, disk, offset; l* = local header only).
function zip(entries, o = {}) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), data = Buffer.from(e.data ?? '<a/>'), method = e.method ?? 8, flags = e.flags ?? 0;
    const packed = e.packed ?? (method === 8 ? zlib.deflateRawSync(data) : data);
    const crc = e.crc ?? zlib.crc32(data), csize = e.csize ?? packed.length, usize = e.usize ?? data.length, extra = e.extra ?? Buffer.alloc(0);
    const lname = Buffer.from(e.lname ?? e.name), lextra = e.lextra ?? Buffer.alloc(0), desc = (flags & 8) !== 0;
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(e.lflags ?? flags, 6); l.writeUInt16LE(e.lmethod ?? method, 8);
    l.writeUInt32LE(e.lcrc ?? (desc ? 0 : crc), 14); l.writeUInt32LE(e.lcsize ?? (desc ? 0 : csize), 18); l.writeUInt32LE(e.lusize ?? (desc ? 0 : usize), 22);
    l.writeUInt16LE(lname.length, 26); l.writeUInt16LE(lextra.length, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(csize, 20); c.writeUInt32LE(usize, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt16LE(extra.length, 30); c.writeUInt16LE(e.disk ?? 0, 34); c.writeUInt32LE(e.offset ?? offset, 42);
    const local = Buffer.concat([l, lname, lextra, packed]);
    locals.push(local); centrals.push(c, name, extra); offset += local.length;
  }
  const cd = Buffer.concat(centrals), comment = Buffer.from(o.comment ?? ''), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(o.disk ?? 0, 4); end.writeUInt16LE(o.cdDisk ?? 0, 6);
  end.writeUInt16LE(o.diskCount ?? o.count ?? entries.length, 8); end.writeUInt16LE(o.count ?? entries.length, 10);
  end.writeUInt32LE(o.cdSize ?? cd.length, 12); end.writeUInt32LE(o.cdOffset ?? offset, 16); end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...locals, cd, o.beforeEnd ?? Buffer.alloc(0), end, comment]);
}
const types = { name: '[Content_Types].xml', data: '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' };
const doc = (o = {}) => ({ name: 'word/document.xml', data: '<w:document><w:body>Hello \u00e4\u20ac</w:body></w:document>', ...o });
const std = (o = {}) => zip([types, doc(o)]);
const withName = name => zip([types, doc(), { name }]);
const zip64Extra = Buffer.from([1, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const patch = (buf, at, fn) => { const b = Buffer.from(buf); fn(b, at); return b; };

// Good cases
for (const method of [0, 8]) {
  const r = readDocx(zip([{ ...types, method }, doc({ method }), { name: 'word/styles.xml', method }, { name: 'word/media/a.png', data: 'x', method }], { comment: 'a comment' }));
  t(`good, method ${method}, with ZIP comment`, r.ok === true && r.parts['word/document.xml'] === doc().data && r.parts['word/styles.xml'] === '<a/>' && r.parts['[Content_Types].xml'] === types.data);
  t(`only listed parts, method ${method}`, r.ok === true && Object.keys(r.parts).sort().join() === '[Content_Types].xml,word/document.xml,word/styles.xml');
}
const all = ['[Content_Types].xml', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', 'word/footnotes.xml', 'word/endnotes.xml'];
{ const r = readDocx(zip(all.map(name => ({ name })))); t('all seven listed parts', r.ok === true && Object.keys(r.parts).join() === all.join()); }
good('data descriptor (flag bit 3)', std({ flags: 8 }));
good('UTF-8 BOM', std({ data: '\ufeff<a/>' }));
t('BOM stripped', readDocx(std({ data: '\ufeff<a/>' })).parts['word/document.xml'] === '<a/>');
good('empty optional part', zip([doc(), { name: 'word/styles.xml', data: '' }]));
good('small part with a high ratio', std({ data: 'a'.repeat(1000000) }));
good('2000 entries', zip([doc(), ...Array.from({ length: 1999 }, (_, i) => ({ name: 'x/' + i, method: 0 }))]));
good('unlisted entry is never unpacked', zip([doc(), { name: 'word/media/x.bin', packed: Buffer.from([255, 255, 255]), usize: 4e9 }]));

// Wrong container
is('OLE header', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(600)]), 'old');
is('empty', Buffer.alloc(0), 'bad');
is('junk', crypto.randomBytes(5000), 'bad');
is('zeros', Buffer.alloc(100), 'bad');
for (const v of [null, undefined, 5, 'PK', {}, [1, 2]]) is('not a buffer: ' + String(v), v, 'bad');
is('truncated', std().subarray(0, std().length - 5), 'bad');
is('cut at the front', std().subarray(7), 'bad');
is('no word/document.xml', zip([types]), 'bad');
is('file over 25 MB', Buffer.alloc(25 * 1024 * 1024 + 1), 'limit');

// Zip64, multi-part, encryption, compression
is('Zip64 entry count', zip([types, doc()], { count: 0xffff }), 'bad');
is('Zip64 central offset', zip([types, doc()], { cdOffset: 0xffffffff }), 'bad');
is('Zip64 locator', zip([types, doc()], { beforeEnd: Buffer.from([0x50, 0x4b, 6, 7, ...Array(16).fill(0)]) }), 'bad');
is('Zip64 extra field', std({ extra: zip64Extra }), 'bad');
is('Zip64 extra field in local header', std({ lextra: zip64Extra }), 'bad');
is('Zip64 size marker', std({ usize: 0xffffffff }), 'bad');
is('multi-part: disk number', zip([types, doc()], { disk: 1 }), 'bad');
is('multi-part: central disk', zip([types, doc()], { cdDisk: 1 }), 'bad');
is('multi-part: entry count per disk', zip([types, doc()], { diskCount: 1 }), 'bad');
is('multi-part: entry on other disk', std({ disk: 1 }), 'bad');
is('encrypted', std({ flags: 1 }), 'bad');
is('encrypted unlisted entry', zip([doc(), { name: 'x', flags: 1 }]), 'bad');
is('strong encryption', std({ flags: 0x40 }), 'bad');
is('compression method 12', std({ method: 12 }), 'bad');
is('compression method 99 on unlisted entry', zip([doc(), { name: 'x', method: 99 }]), 'bad');

// Names
for (const n of ['../x', 'word/../../x', 'a/..', 'word\\x', '/etc/x', 'C:x', 'c:/x', 'a\0b', '']) is('name ' + JSON.stringify(n), withName(n), 'bad');
is('duplicate name', zip([types, doc(), doc()]), 'bad');
is('duplicate name, other case', zip([types, doc(), { name: 'Word/Document.XML' }]), 'bad');

// Macros
is('macroEnabled content type', zip([{ name: types.name, data: '<Types><Override ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>' }, doc()]), 'macro');
is('macroEnabled written with a character reference', zip([{ name: types.name, data: '<T c="macro&#x45;nabled"/>' }, doc()]), 'macro');
is('vbaProject.bin', withName('word/vbaProject.bin'), 'macro');
is('vbaProject.bin elsewhere, other case', withName('custom/deep/VBAPROJECT.BIN'), 'macro');

// XML content
is('DOCTYPE', std({ data: '<!DOCTYPE a><a/>' }), 'bad');
is('ENTITY', std({ data: '<a><!ENTITY x "y"></a>' }), 'bad');
is('DOCTYPE in an optional part', zip([doc(), { name: 'word/footnotes.xml', data: '<!doctype a []><a/>' }]), 'bad');
is('not UTF-8', std({ data: Buffer.from([0x3c, 0x61, 0x3e, 0xc3, 0x28]) }), 'bad');
is('UTF-16', std({ data: Buffer.from('\ufeff<a/>', 'utf16le') }), 'bad');

// Headers, offsets, overlap, CRC, sizes
is('wrong CRC (deflate)', std({ crc: 1 }), 'bad');
is('wrong CRC (stored)', std({ method: 0, crc: 1 }), 'bad');
is('local name differs', std({ lname: 'word/documenX.xml' }), 'bad');
is('local method differs', std({ lmethod: 0 }), 'bad');
is('local flags differ', std({ lflags: 0x800 }), 'bad');
is('local CRC differs', std({ lcrc: 1 }), 'bad');
is('local packed size differs', std({ lcsize: 1 }), 'bad');
is('local size differs', std({ lusize: 1 }), 'bad');
is('local offset outside the file', std({ offset: 0x7fffffff }), 'bad');
is('local offset not a header', std({ offset: 3 }), 'bad');
is('packed size outside the file', std({ csize: 0x7fffff }), 'bad');
is('central offset outside the file', zip([types, doc()], { cdOffset: 0x7fffff }), 'bad');
is('central size wrong', zip([types, doc()], { cdSize: 10 }), 'bad');
is('fewer entries declared than present', zip([types, doc()], { count: 1 }), 'bad');
is('more entries declared than present', zip([types, doc()], { count: 3 }), 'bad');
{ // entry "b" lies inside the data of entry "a"
  const inner = zip([{ name: 'b', method: 0 }]), innerLocal = inner.subarray(0, 30 + 1 + 4);
  is('overlapping entries', zip([{ name: 'a', method: 0, data: innerLocal }, { name: 'b', method: 0, packed: Buffer.alloc(0), data: '<a/>', csize: 4, offset: 31 }, doc()]), 'bad');
}
is('declared size too small (bomb behind a small size)', std({ data: Buffer.alloc(20e6, 'a'), usize: 100 }), 'bad');
{ // the same bomb: inflating must stop at the declared size, not only fail afterwards
  const z = createRequire(import.meta.url)('zlib'), real = z.inflateRawSync;
  let most = 0;
  z.inflateRawSync = (...a) => { const out = real(...a); most = Math.max(most, out.length); return out; };
  readDocx(zip([doc({ data: Buffer.alloc(20e6, 'a'), usize: 100 })]));
  z.inflateRawSync = real;
  t('bomb is never unpacked past the declared size', most <= 100);
}
is('declared size too large',std({ usize: 5000 }), 'bad');
is('stored: sizes differ', std({ method: 0, usize: 3 }), 'bad');
is('broken deflate stream', std({ packed: Buffer.from([255, 255, 255, 255]) }), 'bad');
is('cut deflate stream', std({ packed: zlib.deflateRawSync(Buffer.from(doc().data)).subarray(0, 10) }), 'bad');

// Limits
is('ratio over 200', std({ data: Buffer.alloc(2e6, 'a') }), 'limit');
is('part over 30 MB', std({ usize: 30 * 1024 * 1024 + 1 }), 'limit');
{ // about ratio 8: 100 random characters per 1000
  const block = () => crypto.randomBytes(50).toString('hex') + 'a'.repeat(900);
  const data = Buffer.from(Array.from({ length: 21000 }, block).join(''));
  good('two large parts (42 MB)', zip([doc({ data }), { name: 'word/styles.xml', data }]));
  is('parts together over 60 MB', zip([doc({ data }), { name: 'word/styles.xml', data }, { name: 'word/numbering.xml', data }]), 'limit');
}
is('2001 entries', zip([doc(), ...Array.from({ length: 2000 }, (_, i) => ({ name: 'x/' + i, method: 0 }))]), 'limit');

// Fuzz: random byte mutations and cuts of good files must never throw or hang
{
  const bases = [zip([types, doc(), { name: 'word/styles.xml', method: 0 }], { comment: 'c' }), zip([types, doc({ flags: 8 })])];
  const rnd = n => Math.floor(Math.random() * n);
  let threw = 0, odd = 0, slowest = 0;
  const run = b => {
    const at = performance.now();
    try { const r = readDocx(b); if (!(r.ok === true ? r.parts : ['old', 'macro', 'bad', 'limit'].includes(r.error))) odd++; } catch (e) { threw++; }
    slowest = Math.max(slowest, performance.now() - at);
  };
  for (const base of bases) {
    for (let n = 0; n < base.length; n++) run(base.subarray(0, n));
    for (let i = 0; i < 2000; i++) {
      let b = Buffer.from(base);
      for (let k = rnd(4) + 1; k > 0; k--) {
        const at = rnd(b.length - 4);
        if (rnd(3) === 0) b.writeUInt32LE([0, 1, 0xffff, 0x7fffffff, 0xfffffffe, 0xffffffff][rnd(6)], at); else b[at] = rnd(256);
      }
      if (rnd(10) === 0) b = b.subarray(rnd(b.length));
      run(b);
    }
  }
  t('fuzz: never throws', threw === 0);
  t('fuzz: always a known result', odd === 0);
  t(`fuzz: no hang (slowest ${slowest.toFixed(1)} ms)`, slowest < 1000);
}
console.log(bad ? bad + ' failed' : 'All fine');
process.exit(bad ? 1 : 0);
