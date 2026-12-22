// Unit test for app/docx.js (ZIP reader for .docx in the main process). No Electron needed.  Usage: node build/test-docx-zip.mjs
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import v8 from 'node:v8';
const require = createRequire(import.meta.url);
const { readDocx } = require('../app/docx.js');
let bad = 0;
const t = (name, ok) => { console.log((ok ? 'OK   ' : 'FAIL ') + name); if (!ok) bad++; };
const is = (name, buf, error) => { const r = readDocx(buf); t(`${name} -> ${error}`, r.ok === false && r.error === error); };
const good = (name, buf) => t(name, readDocx(buf).ok === true);

// Builds a ZIP. Per entry: name, data, method, flags (bit 3 adds a data descriptor; z64desc: 8 byte sizes), extra, comment and overrides (crc, csize, usize, disk, offset; l* = local header only).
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
    const note = Buffer.from(e.comment ?? '');
    c.writeUInt16LE(name.length, 28); c.writeUInt16LE(extra.length, 30); c.writeUInt16LE(note.length, 32); c.writeUInt16LE(e.disk ?? 0, 34); c.writeUInt32LE(e.offset ?? offset, 42);
    const d = Buffer.alloc(!desc ? 0 : e.z64desc ? 24 : 16);
    if (desc) {
      d.writeUInt32LE(0x08074b50, 0); d.writeUInt32LE(crc, 4);
      if (e.z64desc) { d.writeBigUInt64LE(BigInt(csize), 8); d.writeBigUInt64LE(BigInt(usize), 16); } else { d.writeUInt32LE(csize >>> 0, 8); d.writeUInt32LE(usize >>> 0, 12); }
    }
    const local = Buffer.concat([l, lname, lextra, packed, d]);
    locals.push(local); centrals.push(c, name, extra, note); offset += local.length;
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
const zip64Locator = String.fromCharCode(0x50, 0x4b, 6, 7, ...Array(16).fill(0));
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const rels = (...list) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.join('')}</Relationships>`;
const rel = (type, target, more = '') => `<Relationship Id="rId1" Type="${type}" Target="${target}"${more}/>`;
const rootRels = (...list) => ({ name: '_rels/.rels', data: rels(...list) });
const officeRels = (target, more) => rootRels(rel(OFFICE + 'officeDocument', target, more));

// Good cases
for (const method of [0, 8]) {
  const r = readDocx(zip([{ ...types, method }, doc({ method }), { name: 'word/styles.xml', method }, { name: 'word/media/a.png', data: 'x', method }], { comment: 'a comment' }));
  t(`good, method ${method}, with ZIP comment`, r.ok === true && r.parts['word/document.xml'] === doc().data && r.parts['word/styles.xml'] === '<a/>' && r.parts['[Content_Types].xml'] === types.data);
  t(`only listed parts, method ${method}`, r.ok === true && Object.keys(r.parts).sort().join() === '[Content_Types].xml,word/document.xml,word/styles.xml');
}
const all = ['[Content_Types].xml', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', 'word/footnotes.xml', 'word/endnotes.xml'];
{ const r = readDocx(zip(all.map(name => ({ name })))); t('all seven listed parts', r.ok === true && Object.keys(r.parts).join() === all.join()); }
good('data descriptor (flag bit 3)', std({ flags: 8 }));
good('data descriptor, stored', std({ flags: 8, method: 0 }));
good('Zip64 extra field in local header of a small entry', std({ lextra: zip64Extra }));
good('Zip64 extra field in central header of a small entry', std({ extra: zip64Extra }));
good('streamed entry as Info-ZIP writes it (0xFFFFFFFF local sizes, Zip64 extra, descriptor)', std({ flags: 8, lextra: Buffer.from([1, 0, 16, 0, ...Array(16).fill(0)]), lcsize: 0xffffffff, lusize: 0xffffffff, z64desc: true }));
good('local flags differ in a harmless bit', std({ lflags: 0x800 }));
for (const n of ['a..b', 'word/..x', 'x../y', 'word/...']) good('name ' + JSON.stringify(n), withName(n));
good('UTF-8 BOM', std({ data: '\ufeff<a/>' }));
t('BOM stripped', readDocx(std({ data: '\ufeff<a/>' })).parts['word/document.xml'] === '<a/>');
good('XML declaration with utf-8', std({ data: "<?xml version='1.0' encoding='utf-8'?><a/>" }));
good('XML declaration without encoding', std({ data: '<?xml version="1.0"?><a encoding="latin1"/>' }));
{
  const r = readDocx(std());
  t('parts has no prototype', Object.getPrototypeOf(r.parts) === null);
  t('parts survives structured clone and IPC serialization', structuredClone(r).parts['word/document.xml'] === doc().data && v8.deserialize(v8.serialize(r)).parts['word/document.xml'] === doc().data);
}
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
// Main document from _rels/.rels
for (const target of ['word/document.xml', '/word/document.xml']) good('_rels/.rels target ' + target, zip([officeRels(target), doc()]));
{
  const r = readDocx(zip([types, officeRels('word/document2.xml'), { name: 'word/document2.xml', data: '<main/>' }, { name: 'word/_rels/document2.xml.rels', data: '<own/>' },
    doc({ data: '<decoy/>' }), { name: 'word/_rels/document.xml.rels', data: '<decoy/>' }]));
  t('other main document is returned as word/document.xml', r.ok === true && r.parts['word/document.xml'] === '<main/>');
  t('its relationships are returned as word/_rels/document.xml.rels', r.ok === true && r.parts['word/_rels/document.xml.rels'] === '<own/>');
  t('_rels/.rels itself is not returned', r.ok === true && Object.keys(r.parts).sort().join() === '[Content_Types].xml,word/_rels/document.xml.rels,word/document.xml');
  const s = readDocx(zip([officeRels('word/document2.xml'), { name: 'word/document2.xml' }, { name: 'word/_rels/document.xml.rels' }]));
  t('decoy relationships are not returned', s.ok === true && !('word/_rels/document.xml.rels' in s.parts));
}
good('strict officeDocument type, prefixed element, single quotes, commented decoy', zip([rootRels('<!-- ' + rel(OFFICE + 'officeDocument', 'evil.xml') + ' -->',
  "<r:Relationship Type='http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument' Target='word/document.xml'/>"), doc()]));
for (const target of ['word/sub/document.xml', 'document.xml', 'word/../document.xml', '//word/document.xml', 'word/document.bin', 'word/do.cument.xml', '']) {
  is('_rels/.rels target ' + JSON.stringify(target), zip([officeRels(target), doc(), { name: 'word/sub/document.xml' }, { name: 'document.xml' }, { name: 'word/document.bin' }, { name: 'word/do.cument.xml' }]), 'bad');
}
is('_rels/.rels target is missing', zip([officeRels('word/other.xml'), doc()]), 'bad');
is('external officeDocument', zip([officeRels('word/document.xml', ' TargetMode="External"'), doc()]), 'bad');
is('external officeDocument written with a character reference', zip([officeRels('word/document.xml', ' TargetMode="&#69;xternal"'), doc()]), 'bad');
is('_rels/.rels without officeDocument', zip([rootRels(rel(OFFICE + 'other', 'word/document.xml')), doc()]), 'bad');
is('two officeDocument relationships', zip([rootRels(rel(OFFICE + 'officeDocument', 'word/document.xml'), rel(OFFICE + 'officeDocument', 'word/document.xml')), doc()]), 'bad');
is('DOCTYPE in _rels/.rels', zip([{ name: '_rels/.rels', data: '<!DOCTYPE a>' + rels(rel(OFFICE + 'officeDocument', 'word/document.xml')) }, doc()]), 'bad');
for (const [what, data] of [['unclosed elements', '<Relationship a="'.repeat(60000)], ['long attribute text', '<Relationship ' + 'a'.repeat(900000) + '>'], ['unclosed comments', '<!--'.repeat(200000)]]) {
  const at = performance.now();
  readDocx(zip([{ name: '_rels/.rels', method: 0, data }, doc()]));
  t('hostile _rels/.rels is fast: ' + what, performance.now() - at < 1000);
}

is('file over 25 MB', Buffer.alloc(25 * 1024 * 1024 + 1), 'limit');

// Zip64, multi-part, encryption, compression
is('Zip64 entry count', zip([types, doc()], { count: 0xffff }), 'bad');
is('Zip64 central offset', zip([types, doc()], { cdOffset: 0xffffffff }), 'bad');
// The locator sits in the comment of the last central entry, so the archive is otherwise consistent and only this check rejects it.
is('Zip64 locator', zip([types, doc({ comment: zip64Locator })]), 'bad');
good('same comment without the locator signature', zip([types, doc({ comment: 'x'.repeat(20) })]));
is('0xFFFFFFFF local sizes without a data descriptor', std({ lextra: zip64Extra, lcsize: 0xffffffff, lusize: 0xffffffff }), 'bad');
is('0xFFFFFFFF local sizes without a Zip64 extra field', std({ flags: 8, lcsize: 0xffffffff, lusize: 0xffffffff }), 'bad');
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
is('vbaProject.bin in the root', withName('vbaProject.bin'), 'macro');
is('vbaProject content type', zip([{ name: types.name, data: '<Types><Override PartName="/word/x.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>' }, doc()]), 'macro');
is('vbaProject content type with a character reference', zip([{ name: types.name, data: '<T c="vba&#80;roject"/>' }, doc()]), 'macro');
const vbaRel = type => ({ name: 'word/_rels/document.xml.rels', data: rels(rel(type, 'x.bin')) });
is('vbaProject relationship type', zip([doc(), vbaRel('http://schemas.microsoft.com/office/2006/relationships/vbaProject')]), 'macro');
is('vbaProject relationship type with a character reference', zip([doc(), vbaRel('http://schemas.microsoft.com/office/2006/relationships/vba&#x50;roject')]), 'macro');
is('vbaProject relationship of another main document', zip([officeRels('word/document2.xml'), { name: 'word/document2.xml' }, { ...vbaRel('x/vbaProject'), name: 'word/_rels/document2.xml.rels' }]), 'macro');
good('vbaProject only as a link target', zip([doc(), { name: 'word/_rels/document.xml.rels', data: rels(rel(OFFICE + 'hyperlink', 'https://example.com/vbaProject')) }]));

// XML content
is('DOCTYPE', std({ data: '<!DOCTYPE a><a/>' }), 'bad');
is('ENTITY', std({ data: '<a><!ENTITY x "y"></a>' }), 'bad');
is('DOCTYPE in an optional part', zip([doc(), { name: 'word/footnotes.xml', data: '<!doctype a []><a/>' }]), 'bad');
is('not UTF-8', std({ data: Buffer.from([0x3c, 0x61, 0x3e, 0xc3, 0x28]) }), 'bad');
is('UTF-16', std({ data: Buffer.from('\ufeff<a/>', 'utf16le') }), 'bad');
is('UTF-16 LE without BOM', std({ data: Buffer.from('<a/>', 'utf16le') }), 'bad');
is('UTF-16 BE without BOM', std({ data: Buffer.from('<a/>', 'utf16le').swap16() }), 'bad');
is('NUL in the XML', std({ data: '<a>\0</a>' }), 'bad');
for (const enc of ['UTF-7', 'ISO-8859-1', 'utf-16', '']) is('declared encoding ' + JSON.stringify(enc), std({ data: `<?xml version="1.0" encoding="${enc}"?><a/>` }), 'bad');
is('declared encoding behind a BOM', std({ data: "\ufeff<?xml version='1.0' encoding = 'UTF-7'?><a/>" }), 'bad');

// Headers, offsets, overlap, CRC, sizes
is('wrong CRC (deflate)', std({ crc: 1 }), 'bad');
is('wrong CRC (stored)', std({ method: 0, crc: 1 }), 'bad');
is('local name differs', std({ lname: 'word/documenX.xml' }), 'bad');
is('local method differs', std({ lmethod: 0 }), 'bad');
for (const bit of [0x1, 0x8, 0x40, 0x2000]) is('local flags differ in bit ' + bit.toString(16), std({ lflags: bit }), 'bad');
is('local CRC differs', std({ lcrc: 1 }), 'bad');
is('local packed size differs', std({ lcsize: 1 }), 'bad');
is('local size differs', std({ lusize: 1 }), 'bad');
is('local offset outside the file', std({ offset: 0x7fffffff }), 'bad');
is('local offset not a header', std({ offset: 3 }), 'bad');
is('packed size outside the file', std({ csize: 0x7fffff }), 'bad');
is('central offset outside the file', zip([types, doc()], { cdOffset: 0x7fffff }), 'bad');
is('central size wrong', zip([types, doc()], { cdSize: 10 }), 'bad');
is('fewer entries declared than present', zip([doc(), types], { count: 1 }), 'bad');
is('more entries declared than present', zip([types, doc()], { count: 3 }), 'bad');
{ // entry "b" lies inside the data of entry "a"
  const inner = zip([{ name: 'b', method: 0 }]), innerLocal = inner.subarray(0, 30 + 1 + 4);
  is('overlapping entries', zip([{ name: 'a', method: 0, data: innerLocal }, { name: 'b', method: 0, packed: Buffer.alloc(0), data: '<a/>', csize: 4, offset: 31 }, doc()]), 'bad');
}
is('declared size too small (bomb behind a small size)', std({ data: Buffer.alloc(20e6, 'a'), usize: 100 }), 'bad');
{ // the same bomb: inflating must stop at the declared size, not only fail afterwards
  const z = require('zlib'), real = z.inflateRawSync;
  let most = 0;
  z.inflateRawSync = (...a) => { const out = real(...a); most = Math.max(most, out.buffer.length); return out; };
  readDocx(zip([doc({ data: Buffer.alloc(20e6, 'a'), usize: 100 })]));
  z.inflateRawSync = real;
  t('bomb is never unpacked past the declared size', most <= 100);
}
is('declared size too large',std({ usize: 5000 }), 'bad');
is('filler bytes behind the deflate stream', std({ packed: Buffer.concat([zlib.deflateRawSync(Buffer.from(doc().data)), Buffer.alloc(100)]) }), 'bad');
is('stored: sizes differ', std({ method: 0, usize: 3 }), 'bad');
is('broken deflate stream', std({ packed: Buffer.from([255, 255, 255, 255]) }), 'bad');
is('cut deflate stream', std({ packed: zlib.deflateRawSync(Buffer.from(doc().data)).subarray(0, 10) }), 'bad');

// Limits
is('ratio over 200', std({ data: Buffer.alloc(2e6, 'a') }), 'limit');
{ // about ratio 8: 100 random characters per 1000
  const block = () => crypto.randomBytes(50).toString('hex') + 'a'.repeat(900);
  const make = n => Buffer.from(Array.from({ length: Math.ceil(n / 1000) }, block).join('').slice(0, n));
  const MB = 1024 * 1024, half = make(16 * MB);
  good('one part of exactly 20 MB', std({ data: make(20 * MB) }));
  is('part over 20 MB', std({ data: make(20 * MB + 1) }), 'limit');
  good('parts together exactly 32 MB', zip([doc({ data: half }), { name: 'word/styles.xml', data: half }]));
  is('parts together over 32 MB', zip([doc({ data: half }), { name: 'word/styles.xml', data: half }, { name: 'word/numbering.xml' }]), 'limit');
  is('_rels/.rels counts towards the total', zip([officeRels('word/document.xml'), doc({ data: half }), { name: 'word/styles.xml', data: half }]), 'limit');
}
is('2001 entries', zip([doc(), ...Array.from({ length: 2000 }, (_, i) => ({ name: 'x/' + i, method: 0 }))]), 'limit');

{ // a Node without zlib.crc32 must fail loudly on load, not answer 'bad' for every file
  const real = zlib.crc32, path = require.resolve('../app/docx.js');
  let message = '';
  zlib.crc32 = undefined; delete require.cache[path];
  try { require(path); } catch (e) { message = e.message; }
  zlib.crc32 = real; delete require.cache[path];
  t('missing zlib.crc32 is reported on load', message.includes('crc32'));
}

// Fuzz: random byte mutations and cuts of good files must never throw or hang
{
  const bases = [zip([types, doc(), { name: 'word/styles.xml', method: 0 }], { comment: 'c' }), zip([types, doc({ flags: 8 })]),
    zip([officeRels('word/document.xml'), doc(), vbaRel(OFFICE + 'hyperlink')])];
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
