// Unit test for app/docx.js (ZIP reader for .docx in the main process). No Electron needed.  Usage: node build/test-docx-zip.mjs
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import v8 from 'node:v8';
import { zip } from './docx-zip.mjs';
const require = createRequire(import.meta.url);
const { readDocx, checkDocxForEdit } = require('../app/docx.js');
let bad = 0;
const t = (name, ok) => { console.log((ok ? 'OK   ' : 'FAIL ') + name); if (!ok) bad++; };
const is = (name, buf, error) => { const r = readDocx(buf); t(`${name} -> ${error}`, r.ok === false && r.error === error); };
const good = (name, buf) => t(name, readDocx(buf).ok === true);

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
for (const lead of [' ', '\r\n\t ']) is('declared encoding behind leading white space ' + JSON.stringify(lead), std({ data: lead + '<?xml version="1.0" encoding="UTF-7"?><a/>' }), 'bad');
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
  const MB = 1024 * 1024, half = make(8 * MB);
  good('one part of exactly 8 MB', std({ data: make(8 * MB) }));
  is('part over 8 MB', std({ data: make(8 * MB + 1) }), 'limit');
  good('parts together exactly 16 MB', zip([doc({ data: half }), { name: 'word/styles.xml', data: half }]));
  is('parts together over 16 MB', zip([doc({ data: half }), { name: 'word/styles.xml', data: half }, { name: 'word/numbering.xml' }]), 'limit');
  is('_rels/.rels counts towards the total', zip([officeRels('word/document.xml'), doc({ data: half }), { name: 'word/styles.xml', data: half }]), 'limit');
}
is('2001 entries', zip([doc(), ...Array.from({ length: 2000 }, (_, i) => ({ name: 'x/' + i, method: 0 }))]), 'limit');

{ // pictures: only internal image relationships into word/media/ or media/, PNG/JPEG/GIF by signature, within the limits
  const png = (w, h, size = 40) => { const b = Buffer.alloc(size); b.write('89504e470d0a1a0a0000000d49484452', 'hex'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
  const jpeg = (w, h, head = []) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, ...head, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]);
  const gif = (w, h, frames = [[w, h]]) => Buffer.concat([Buffer.from('GIF89a'), Buffer.from([w & 255, w >> 8, h & 255, h >> 8, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]),
    ...frames.map(([fw, fh]) => Buffer.from([0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, fw & 255, fw >> 8, fh & 255, fh >> 8, 0, 2, 1, 0x44, 0])), Buffer.from([0x3b])]);
  const img = (id, target, more = '', type = 'image') => `<Relationship Id="${id}" Type="${OFFICE + type}" Target="${target}"${more}/>`;
  const read = (list, media) => readDocx(zip([doc(), { name: 'word/_rels/document.xml.rels', data: rels(...list) }, ...media]));
  const got = (list, media) => { const r = read(list, media); return r.ok === true ? r.images.map(i => i.ids.join('+') + ':' + i.type).join() : r.error; };
  const one = (data, o = {}) => got([img('a', 'media/x')], [{ name: 'word/media/x', data, ...o }]);
  t('pictures: none without relationships', readDocx(std()).images.length === 0);
  t('pictures: PNG, JPEG, GIF by signature, not by name', got([img('a', 'media/1.bin'), img('b', '/word/media/2.png'), img('c', 'media/3')],
    [{ name: 'word/media/1.bin', data: png(2, 3) }, { name: 'word/media/2.png', data: jpeg(4, 5) }, { name: 'word/media/3', data: gif(6, 7), method: 0 }]) === 'a:image/png,b:image/jpeg,c:image/gif');
  { const data = png(1, 1), r = read([img('a', 'media/x'), img('b', 'media/x'), img('a', 'media/y')], [{ name: 'word/media/x', data, method: 0 }, { name: 'word/media/y', data }]);
    t('pictures: one copy per entry with all ids, the first of a double id counts, own buffer', r.images.length === 1 && r.images[0].ids.join() === 'a,b' && data.equals(r.images[0].data) && r.images[0].data.buffer.byteLength === data.length); }
  t('pictures: external, other type, outside word/media/, missing entry', got([img('a', 'media/x', ' TargetMode="External"'), img('b', 'media/x', '', 'oleObject'), img('c', '../../word/media/x'), img('d', 'x.png'),
    img('e', 'http://example.org/x.png'), img('f', 'media/no'), img('g', 'media/sub/x'), img('h', '/media/x')], [{ name: 'word/media/x', data: png(1, 1) }, { name: 'word/x.png', data: png(1, 1) }, { name: 'word/media/sub/x', data: png(1, 1) }]) === '');
  t('pictures: media folder next to word/, targets with ".." and "/"', got([img('a', '/media/x'), img('b', '../media/y'), img('c', '../word/media/z'), img('d', '../../media/x'), img('e', '/../media/x'), img('f', '..%2F..%2Fmedia/x'), img('g', '../media/sub/x'), img('h', '../other/x')],
    [{ name: 'media/x', data: png(1, 1) }, { name: 'media/y', data: png(1, 1) }, { name: 'word/media/z', data: png(1, 1) }, { name: 'media/sub/x', data: png(1, 1) }, { name: 'other/x', data: png(1, 1) }]) === 'a:image/png,b:image/png,c:image/png');
  t('pictures: SVG, BMP, EMF, text, empty, cut header are left out', ['<svg xmlns="http://www.w3.org/2000/svg"/>', 'BM123456789012345678901234', Buffer.from([1, 0, 0, 0, 108, 0, 0, 0]), 'hello', '', png(1, 1).subarray(0, 20), Buffer.from([0xff, 0xd8, 0xff])].every(d => one(d) === ''));
  t('pictures: wrong CRC leaves out the picture, not the document', one(png(1, 1), { crc: 1 }) === '');
  t('pictures: 5 MB per picture', one(png(1, 1, 5 * 1024 * 1024), { method: 0 }) === 'a:image/png' && one(png(1, 1, 5 * 1024 * 1024 + 1), { method: 0 }) === '');
  t('pictures: compression ratio', one(png(1, 1, 2 * 1024 * 1024)) === '');
  t('pictures: 20 MB together', (() => { const data = Buffer.concat([png(1, 1), crypto.randomBytes(64 * 1024), Buffer.alloc(5 * 1024 * 1024 - 40 - 64 * 1024)]), n = [0, 1, 2, 3, 4];
    return read(n.map(i => img('i' + i, 'media/' + i)), n.map(i => ({ name: 'word/media/' + i, data }))).images.length === 4; })());
  t('pictures: at most 100', (() => { const n = Array.from({ length: 105 }, (_, i) => i);
    return read(n.map(i => img('i' + i, 'media/' + i)), n.map(i => ({ name: 'word/media/' + i, data: png(1, 1) }))).images.length === 100; })());
  t('pictures: 25 megapixels per picture', one(png(5000, 5000)) === 'a:image/png' && [png(5001, 5000), png(0xffffffff, 0xffffffff), png(0, 5), jpeg(65535, 65535), gif(6000, 6000)].every(d => one(d) === ''));
  t('pictures: 100 megapixels together', (() => { const n = [0, 1, 2, 3, 4];
    return read(n.map(i => img('i' + i, 'media/' + i)), n.map(i => ({ name: 'word/media/' + i, data: png(5000, 5000) }))).images.length === 4; })());
  t('pictures: GIF frames inside the screen, at most 500, complete', one(gif(10, 10, Array(500).fill([10, 10]))) === 'a:image/gif'
    && [gif(10, 10, [[10, 10], [11, 10]]), gif(1, 1, [[60000, 60000]]), gif(1, 1, Array(501).fill([1, 1])), gif(1, 1, []), gif(1, 1).subarray(0, 25)].every(d => one(d) === ''));
  { const sos = [0xff, 0xda, 0, 2, 1, 0xff, 0, 2, 0xff, 0xd0, 3, 0xff], eoi = Buffer.from([0xff, 0xd9]);
    const scans = (n, ...more) => Buffer.concat([jpeg(2, 2), Buffer.from(Array(n).fill(sos).flat()), ...more, eoi]);
    t('pictures: JPEG with at most 100 scans and one frame header', one(scans(100)) === 'a:image/jpeg' && one(scans(101)) === '' && one(scans(101).subarray(0, -2)) === ''
      && one(scans(1, Buffer.from([0xff, 0xc2, 0, 2]))) === '' && one(scans(1, Buffer.from([0, 7, 0xff, 0xff, 0xc0, 0, 2]))) === ''
      && one(scans(1, Buffer.from([0xff, 0xfe, 0, 4, 0xff, 0xc0]))) === 'a:image/jpeg'); }
  { const chunk = (type, len, value = 0) => { const b = Buffer.alloc(12 + len); b.writeUInt32BE(len, 0); b.write(type, 4, 'latin1'); if (len) b.writeUInt32BE(value, 8); return b; };
    const apng = (frames, fctl = 0) => Buffer.concat([png(1000, 1000, 33), chunk('acTL', 8, frames), ...Array(fctl).fill(chunk('fcTL', 26)), chunk('IEND', 0)]);
    t('pictures: GIF and APNG at most 200 megapixels over all frames', one(gif(1000, 1000, Array(200).fill([1, 1]))) === 'a:image/gif' && one(gif(1000, 1000, Array(201).fill([1, 1]))) === ''
      && one(apng(200, 200)) === 'a:image/png' && one(apng(201)) === '' && one(apng(1, 201)) === '' && one(apng(0xffffffff)) === ''); }
  t('pictures: no side over 16384 pixels', one(png(16384, 1)) === 'a:image/png' && [png(16385, 1), png(1, 16385), jpeg(16385, 1), gif(1, 16385)].every(d => one(d) === ''));
  t('pictures: target percent-encoded, with ./ and in other case', got([img('a', './media/My%20Pic.png'), img('b', 'MEDIA/y.PNG'), img('c', '/Word/Media/z'), img('d', 'media/100%'), img('e', 'media/sub%2Fx'), img('f', '%2E%2E/word/media/z')],
    [{ name: 'word/media/My Pic.png', data: png(1, 1) }, { name: 'word/media/y.png', data: png(1, 1) }, { name: 'word/media/Z', data: png(1, 1) }, { name: 'word/media/100%', data: png(1, 1) }, { name: 'word/media/sub/x', data: png(1, 1) }]) === 'a:image/png,b:image/png,c+f:image/png,d:image/png');
  t('pictures: GIF without trailer byte is fine, with a cut frame not', one(gif(2, 2).subarray(0, -1)) === 'a:image/gif' && one(gif(2, 2).subarray(0, -2)) === '' && one(gif(2, 2).subarray(0, -4)) === '');
  t('pictures: JPEG fill bytes are fine, junk or a restart marker before the frame header is not', one(jpeg(2, 2, [0xff])) === 'a:image/jpeg' && one(jpeg(2, 2, [0])) === '' && one(jpeg(2, 2, [0xff, 0xd0])) === '' && one(jpeg(2, 2, [0xff, 0xda, 0, 2])) === '');
}

{ // a Node without zlib.crc32 must not break the require of the app, readDocx refuses instead
  const real = zlib.crc32, path = require.resolve('../app/docx.js'), buf = std();
  let result = null;
  zlib.crc32 = undefined; delete require.cache[path];
  try { result = require(path).readDocx(buf); } catch (e) {}
  zlib.crc32 = real; delete require.cache[path];
  t('missing zlib.crc32: module loads, readDocx answers bad', !!result && result.ok === false && result.error === 'bad');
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
// checkDocxForEdit: the whole package goes to the editor, so every part counts
{ const whole = (name, extra, want) => { const buf = zip([types, doc(), ...extra]), t0 = performance.now(), r = checkDocxForEdit(buf), ms = performance.now() - t0; t(`edit: ${name} -> ${want} (${ms.toFixed(0)} ms)`, readDocx(buf).ok === true && (r.ok ? 'ok' : r.error) === want && ms < 2000); };
  const xml = (data, o = {}) => ({ name: 'word/header1.xml', data, ...o });
  whole('header, picture folder, other bytes', [xml('<a b=">"><!-- <x> --><![CDATA[<y>]]><c/></a>'), { name: 'word/x.bin', data: 'abc' }], 'ok');
  whole('200 levels', [xml('<a>'.repeat(200) + '</a>'.repeat(200))], 'ok');
  whole('201 levels', [xml('<a>'.repeat(201) + '</a>'.repeat(201))], 'limit');
  whole('bomb in a part the reader never unpacks', [xml('<a>' + ' '.repeat(7e6) + '</a>')], 'limit');
  whole('declared size too small', [{ name: 'word/x.bin', data: 'x'.repeat(5000), usize: 10 }], 'bad');
  whole('DTD in a side part', [xml('<!DOCTYPE a><a/>')], 'bad');
  whole('many unclosed tags', [xml('<a '.repeat(2.6e6), { method: 0 })], 'ok');
  whole('many unclosed comments', [xml('<!--'.repeat(2e6), { method: 0 })], 'ok');
  whole('many unclosed end tags', [xml('</'.repeat(4e6), { method: 0 })], 'ok');
  whole('long name in a colour tag', [xml('<color ' + 'a'.repeat(8e6) + '>', { method: 0 })], 'ok');
  for (const [what, data] of [['quotes', '<Default "<Default " "'.repeat(3e5)], ['a long name', '<Default ' + 'a'.repeat(7e6) + '>']]) { const t0 = performance.now(); checkDocxForEdit(zip([{ name: types.name, data, method: 0 }, doc()])); t('edit: hostile content types are fast: ' + what, performance.now() - t0 < 2000); }
  whole('XML parts above 16 MB together', ['a', 'b', 'c'].map(n => ({ name: `word/${n}.xml`, data: Buffer.alloc(6e6, 'x'), method: 0 })), 'limit');
  const huge = Buffer.alloc(33); Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(huge); huge.writeUInt32BE(15000, 16); huge.writeUInt32BE(15000, 20);
  whole('picture with too many pixels', [{ name: 'word/media/a.png', data: huge }], 'limit');
  const wp = '<w:p><w:r><w:t>x</w:t></w:r></w:p>', tag = x => [{ name: 'word/header1.xml', data: `<w:hdr>${x}</w:hdr>` }];
  for (const x of ['<w:color w:val="auto"/>', '<w:color w:val="1F4e79" w:themeColor="accent1"/>', "<w:shd w:val='clear' w:color='auto' w:fill='FFFF00'/>", '<w:highlight w:val="yellow"/>', '<w:top w:val="single" w:color="auto"/>', '<a:srgbClr val="00FF00"/>', '<a:path fill="none"/>', '<v:rect fillcolor="white [3201]"/>', '<w:t>w:color="red"</w:t>']) whole('colour allowed: ' + x, tag(x), 'ok');
  for (const x of ['<w:color w:val="red;position:fixed"/>', '<w:color w:val="red"/>', "<x:color\n x:val = 'FFF'/>", '<w:shd w:val="clear" w:fill="FFFF00;x:y"/>', '<w:top w:val="single" w:color="url(x)"/>', '<w:u w:val="single" w:color="&#x3b;"/>', '<w:highlight w:val="yellow;position:fixed"/>', '<a:srgbClr val="00FF0"/>', '<w:color w:val=""/>']) whole('colour refused: ' + x, tag(x), 'bad');
  const typed = (data, type, more = '') => { const b = zip([{ name: types.name, data: `<Types>${more}<Override PartName="/Word/teil%31.BIN" ContentType="${type}"/></Types>` }, doc(), { name: 'word/teil1.bin', data }]); return checkDocxForEdit(b); };
  const evil = '<!DOCTYPE a><a/>', xmlType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
  t('edit: a part declared as XML is checked as XML whatever it is called', typed(evil, xmlType).error === 'bad' && typed('<a/>', xmlType).ok === true && typed(evil, 'application/vnd.openxmlformats-officedocument.oleObject').ok === true);
  t('edit: the same for a declared extension', typed(evil, 'x/y', '<Default Extension="bin" ContentType="application/xml"/>').error === 'bad');
  for (const [what, data] of [['broken UTF-8', Buffer.from([0x3c, 0x61, 0x3e, 0xc3, 0x28])], ['NUL', '<a>\0</a>'], ['UTF-16', Buffer.from('\ufeff<a/>', 'utf16le')], ['another encoding', '<?xml version="1.0" encoding="utf-7"?><a/>']]) whole(what + ' in any XML part', [{ name: 'customXml/item1.xml', data }], 'bad');
  const words = n => Array.from({ length: n }, (_, i) => `<w:r><w:t>${crypto.randomBytes(4).toString('hex')}</w:t></w:r>`).join('');
  whole('5000 paragraphs', tag(Array.from({ length: 5000 }, () => `<w:p>${words(1)}</w:p>`).join('')), 'ok');
  whole('too many paragraphs', tag(Array.from({ length: 6001 }, () => `<w:p>${words(1)}</w:p>`).join('')), 'limit');
  whole('too many cells', tag(Array.from({ length: 3400 }, () => `<w:tc><w:p>${words(1)}</w:p></w:tc>`).join('')), 'limit');
  whole('too many runs over several paragraphs', tag(Array.from({ length: 10 }, () => `<w:p>${words(3000)}</w:p>`).join('')), 'limit');
  whole('5000 runs in one paragraph', tag(`<w:p>${words(5000)}</w:p>`), 'ok');
  whole('too many runs in one paragraph, text box in between', tag(`<w:p>${words(3000)}<w:txbxContent><w:p/>${wp}</w:txbxContent>${words(3000)}</w:p>`), 'limit');
  t('edit: the cost of a document is returned for the lower limit of the reading view', checkDocxForEdit(zip([types, doc()])).cost >= 0 && checkDocxForEdit(zip([types, { name: 'word/document.xml', data: '<w:document><w:body>' + '<w:p><w:r/></w:p>'.repeat(1500) + '</w:body></w:document>' }])).cost === 7500);
  t('edit: what the reader refuses stays refused', checkDocxForEdit(zip([types, doc(), { name: 'word/vbaProject.bin' }])).error === 'macro' && checkDocxForEdit(Buffer.from('x')).error === 'bad'); }
console.log(bad ? bad + ' failed' : 'All fine');
process.exit(bad ? 1 : 0);
