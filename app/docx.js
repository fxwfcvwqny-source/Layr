'use strict';
// Minimal ZIP reader for .docx in the main process (3.12, prepared: nothing uses it yet). No Electron, nothing is written to disk.
// readDocx(buffer) returns {ok:true, parts:{name: xmlText}} or {ok:false, error:'old'|'macro'|'bad'|'limit'} and never throws.
// Only the XML parts in DOCX_PARTS are ever unpacked.
const zlib = require('zlib');

const DOCX_PARTS = ['[Content_Types].xml', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', 'word/footnotes.xml', 'word/endnotes.xml'];
const DOCX_REQUIRED = 'word/document.xml';
const MB = 1024 * 1024;
const DOCX_MAX_FILE = 25 * MB, DOCX_MAX_ENTRIES = 2000, DOCX_MAX_PART = 30 * MB, DOCX_MAX_TOTAL = 60 * MB;
const DOCX_RATIO_FROM = MB, DOCX_MAX_RATIO = 200;   // unpacked/packed, checked from 1 MB unpacked on

const fail = error => ({ ok: false, error });

// Extra field id 1 = Zip64
function hasZip64Extra(x) {
  for (let i = 0; i + 4 <= x.length; i += 4 + x.readUInt16LE(i + 2)) if (x.readUInt16LE(i) === 1) return true;
  return false;
}
const badName = n => n === '' || n.includes('..') || n.includes('\\') || n.includes('\0') || n.startsWith('/') || /^[a-z]:/i.test(n);

// End of central directory: the last record whose comment reaches exactly to the end of the file.
function findEnd(b) {
  for (let i = b.length - 22; i >= 0 && i >= b.length - 22 - 0xffff; i--)
    if (b.readUInt32LE(i) === 0x06054b50 && i + 22 + b.readUInt16LE(i + 20) === b.length) return i;
  return -1;
}

// Reads central directory and local headers of all entries. Returns {entries: Map(name -> entry)} or {error}.
function readIndex(b) {
  const end = findEnd(b);
  if (end < 0) return { error: 'bad' };
  if (end >= 20 && b.readUInt32LE(end - 20) === 0x07064b50) return { error: 'bad' };   // Zip64 locator
  const count = b.readUInt16LE(end + 10), size = b.readUInt32LE(end + 12), start = b.readUInt32LE(end + 16);
  if (b.readUInt16LE(end + 4) !== 0 || b.readUInt16LE(end + 6) !== 0 || b.readUInt16LE(end + 8) !== count) return { error: 'bad' };   // multi-part
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) return { error: 'bad' };   // Zip64
  if (count > DOCX_MAX_ENTRIES) return { error: 'limit' };
  if (start + size !== end) return { error: 'bad' };

  const entries = new Map(), seen = new Set(), ranges = [];
  let p = start, macro = false;
  for (let i = 0; i < count; i++) {
    if (p + 46 > end || b.readUInt32LE(p) !== 0x02014b50) return { error: 'bad' };
    const flags = b.readUInt16LE(p + 8), method = b.readUInt16LE(p + 10), crc = b.readUInt32LE(p + 16);
    const csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24);
    const nameLen = b.readUInt16LE(p + 28), extraLen = b.readUInt16LE(p + 30), commentLen = b.readUInt16LE(p + 32);
    const disk = b.readUInt16LE(p + 34), local = b.readUInt32LE(p + 42);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > end) return { error: 'bad' };
    if (flags & 0x2041) return { error: 'bad' };   // encrypted, strong encryption, masked headers
    if ((method !== 0 && method !== 8) || disk !== 0) return { error: 'bad' };
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) return { error: 'bad' };
    if (hasZip64Extra(b.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen))) return { error: 'bad' };
    const rawName = b.subarray(p + 46, p + 46 + nameLen), name = rawName.toString('utf8');
    if (badName(name)) return { error: 'bad' };
    const lower = name.toLowerCase();
    if (seen.has(lower)) return { error: 'bad' };
    seen.add(lower);
    if (lower === 'vbaproject.bin' || lower.endsWith('/vbaproject.bin')) macro = true;

    // The local header must agree with the central directory.
    if (local + 30 > start || b.readUInt32LE(local) !== 0x04034b50) return { error: 'bad' };
    const lNameLen = b.readUInt16LE(local + 26), lExtraLen = b.readUInt16LE(local + 28);
    const data = local + 30 + lNameLen + lExtraLen;
    if (data + csize > start) return { error: 'bad' };
    if (b.readUInt16LE(local + 6) !== flags || b.readUInt16LE(local + 8) !== method) return { error: 'bad' };
    if (!b.subarray(local + 30, local + 30 + lNameLen).equals(rawName)) return { error: 'bad' };
    if (hasZip64Extra(b.subarray(local + 30 + lNameLen, data))) return { error: 'bad' };
    const same = (at, v) => { const l = b.readUInt32LE(local + at); return l === v || ((flags & 8) !== 0 && l === 0); };   // bit 3: values follow in a data descriptor
    if (!same(14, crc) || !same(18, csize) || !same(22, usize)) return { error: 'bad' };

    ranges.push([local, data + csize]);
    entries.set(name, { method, crc, csize, usize, data });
    p = next;
  }
  if (p !== end) return { error: 'bad' };
  ranges.sort((a, c) => a[0] - c[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) return { error: 'bad' };   // overlapping entries
  return macro ? { error: 'macro' } : { entries };
}

function readDocx(buffer) {
  try {
    if (!Buffer.isBuffer(buffer)) return fail('bad');
    if (buffer.length >= 4 && buffer.readUInt32BE(0) === 0xd0cf11e0) return fail('old');   // OLE: .doc or password protected
    if (buffer.length > DOCX_MAX_FILE) return fail('limit');
    const index = readIndex(buffer);
    if (index.error) return fail(index.error);
    const wanted = DOCX_PARTS.filter(n => index.entries.has(n));
    if (!wanted.includes(DOCX_REQUIRED)) return fail('bad');

    // Declared sizes first, so nothing is unpacked from a file over the limits.
    let total = 0;
    for (const name of wanted) {
      const { csize, usize } = index.entries.get(name);
      total += usize;
      if (usize > DOCX_MAX_PART || total > DOCX_MAX_TOTAL || (usize >= DOCX_RATIO_FROM && usize > csize * DOCX_MAX_RATIO)) return fail('limit');
    }

    const parts = {}, utf8 = new TextDecoder('utf-8', { fatal: true });
    for (const name of wanted) {
      const e = index.entries.get(name);
      let data = buffer.subarray(e.data, e.data + e.csize);
      if (e.method === 8) data = zlib.inflateRawSync(data, { maxOutputLength: Math.max(e.usize, 1) });   // throws when the declared size was too small
      if (data.length !== e.usize || zlib.crc32(data) !== e.crc) return fail('bad');
      const text = utf8.decode(data);   // strips a BOM
      if (/<!DOCTYPE|<!ENTITY/i.test(text)) return fail('bad');
      parts[name] = text;
    }
    // Character references are resolved first, so "macro&#69;nabled" does not slip through.
    const types = (parts['[Content_Types].xml'] || '').replace(/&#(x[0-9a-f]+|\d+);/gi, (m, n) => { const c = Number(n[0] === 'x' || n[0] === 'X' ? '0' + n : n); return c < 128 ? String.fromCharCode(c) : m; });
    if (/macroEnabled/i.test(types)) return fail('macro');
    return { ok: true, parts };
  } catch (e) { return fail('bad'); }
}
module.exports = { readDocx };
