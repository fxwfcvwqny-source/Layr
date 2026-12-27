'use strict';
// Minimal ZIP reader for .docx in the main process (3.12, used by md-open). No Electron, nothing is written to disk.
// readDocx(buffer) returns {ok:true, parts:{name: xmlText}, images:[{ids, type, data}]} or {ok:false, error:'old'|'macro'|'bad'|'limit'} and never throws.
// Only _rels/.rels and the XML parts in DOCX_PARTS are ever unpacked. The main document is the one _rels/.rels names; it is
// always returned as word/document.xml (its relationships as word/_rels/document.xml.rels). parts has no prototype.
// Besides these parts only pictures are unpacked: internal image relationships of the main document that lead to word/media/ or media/ and
// are PNG, JPEG or GIF by signature, within the limits below. A picture that fails a check is left out, the document still opens.
const zlib = require('zlib');

const DOCX_PARTS = ['[Content_Types].xml', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', 'word/footnotes.xml', 'word/endnotes.xml'];
const DOCX_MAIN = 'word/document.xml', DOCX_MAIN_RELS = 'word/_rels/document.xml.rels', DOCX_ROOT_RELS = '_rels/.rels';
const MB = 1024 * 1024;
// Part limits are low on purpose: everything is unpacked synchronously in the main process and blocks the whole app.
const DOCX_MAX_FILE = 25 * MB, DOCX_MAX_ENTRIES = 2000, DOCX_MAX_PART = 8 * MB, DOCX_MAX_TOTAL = 16 * MB;
const DOCX_RATIO_FROM = MB, DOCX_MAX_RATIO = 200;   // unpacked/packed, checked from 1 MB unpacked on
const DOCX_MAX_IMAGE = 5 * MB, DOCX_MAX_IMAGE_TOTAL = 20 * MB, DOCX_MAX_IMAGES = 100;
// The page decodes to 4 bytes per pixel: a few bytes of file must not ask for gigabytes of memory.
const DOCX_MAX_JPEG_SCANS = 100;   // a progressive JPEG with thousands of scans keeps the decoder busy for a minute
const DOCX_MAX_PIXELS = 25e6, DOCX_MAX_PIXELS_TOTAL = 100e6, DOCX_MAX_SIDE = 16384, DOCX_MAX_GIF_FRAMES = 500;
const DOCX_MAX_ANIMATION_PIXELS = 200e6;   // width x height x frames of an animated GIF or PNG

const fail = error => ({ ok: false, error });

// Extra field id 1 = Zip64
function hasZip64Extra(x) {
  for (let i = 0; i + 4 <= x.length; i += 4 + x.readUInt16LE(i + 2)) if (x.readUInt16LE(i) === 1) return true;
  return false;
}
const badName = n => n === '' || n.split('/').includes('..') || n.includes('\\') || n.includes('\0') || n.startsWith('/') || /^[a-z]:/i.test(n);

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
    // Only the flag bits that change how the data is read must agree: encryption, data descriptor, masked headers.
    if (((b.readUInt16LE(local + 6) ^ flags) & 0x2049) !== 0 || b.readUInt16LE(local + 8) !== method) return { error: 'bad' };
    if (!b.subarray(local + 30, local + 30 + lNameLen).equals(rawName)) return { error: 'bad' };
    // bit 3: values follow in a data descriptor. A writer that streams (Info-ZIP) puts 0xFFFFFFFF sizes and a Zip64 extra field
    // here although the entry is small; the central directory, which must hold the real sizes, is what counts.
    const zip64 = hasZip64Extra(b.subarray(local + 30 + lNameLen, data));
    const same = (at, v) => { const l = b.readUInt32LE(local + at); return l === v || ((flags & 8) !== 0 && (l === 0 || (zip64 && at !== 14 && l === 0xffffffff))); };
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

// Character references are resolved first, so "macro&#69;nabled" does not slip through.
const unref = s => s.replace(/&#(x[0-9a-f]+|\d+);/gi, (m, n) => { const c = Number(n[0] === 'x' || n[0] === 'X' ? '0' + n : n); return c < 128 ? String.fromCharCode(c) : m; });

// The Relationship elements of a .rels part as attribute objects. Comments are skipped.
function relationships(xml) {
  const plain = xml.split('<!--').map((s, i) => { if (i === 0) return s; const end = s.indexOf('-->'); return end < 0 ? '' : s.slice(end + 3); }).join('');
  return Array.from(plain.matchAll(/<(?:[\w.-]+:)?Relationship\s([^<>"']*(?:(?:"[^<"]*"|'[^<']*')[^<>"']*)*)>/g), m => {
    const rel = Object.create(null);
    for (const a of m[1].matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) rel[a[1]] = unref(a[2] ?? a[3] ?? '');
    return rel;
  });
}

// Name of the main document as _rels/.rels gives it, or null unless there is exactly one, internal and directly below word/.
function mainPart(xml) {
  const found = relationships(xml).filter(r => (r.Type || '').endsWith('/officeDocument'));
  if (found.length !== 1 || found[0].TargetMode === 'External') return null;
  const target = (found[0].Target || '').replace(/^\//, '');
  return /^word\/[A-Za-z0-9_-]+\.xml$/.test(target) ? target : null;
}

// Unpacks one entry to bytes, or returns null. May throw.
function inflate(buffer, e) {
  let data = buffer.subarray(e.data, e.data + e.csize);
  if (e.method === 8) {
    const out = zlib.inflateRawSync(data, { maxOutputLength: Math.max(e.usize, 1), info: true });   // throws when the declared size was too small
    if (out.engine.bytesWritten !== e.csize) return null;   // bytes behind the end of the deflate stream
    data = out.buffer;
  }
  return data.length !== e.usize || zlib.crc32(data) !== e.crc ? null : data;
}

// Unpacks one entry to text, or returns null. May throw.
function unpack(buffer, e) {
  const data = inflate(buffer, e);
  if (data === null) return null;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(data);   // strips a BOM
  if (text.includes('\0') || /<!DOCTYPE|<!ENTITY/i.test(text)) return null;   // NUL: UTF-16 without BOM
  const declaration = /^\s*<\?xml\s[^>]*>/.exec(text), encoding = declaration && /\bencoding\s*=\s*(["'])(.*?)\1/.exec(declaration[0]);
  if (encoding && encoding[2].toLowerCase() !== 'utf-8') return null;
  return text;
}

// GIF: every frame must lie inside the logical screen. Returns false for a broken block structure too.
function gifFramesOk(b, width, height) {
  const table = flags => flags & 0x80 ? 3 << ((flags & 7) + 1) : 0;
  let p = 13 + table(b[10]), frames = 0;
  const skipBlocks = () => { while (p < b.length && b[p] !== 0) p += b[p] + 1; return p++ < b.length; };   // false: cut off
  while (p < b.length) {
    const kind = b[p];
    if (kind === 0x3b) return frames > 0;
    if (kind === 0x21) { p += 2; if (!skipBlocks()) return false; continue; }
    if (kind !== 0x2c || p + 10 > b.length || ++frames > DOCX_MAX_GIF_FRAMES || width * height * frames > DOCX_MAX_ANIMATION_PIXELS) return false;
    if (b.readUInt16LE(p + 1) + b.readUInt16LE(p + 5) > width || b.readUInt16LE(p + 3) + b.readUInt16LE(p + 7) > height) return false;
    p += 11 + table(b[p + 9]);   // descriptor, local colour table, LZW code size
    if (!skipBlocks()) return false;
  }
  return frames > 0;   // no trailer byte, but the last frame is complete
}

// JPEG behind the frame header, up to the end marker: at most DOCX_MAX_JPEG_SCANS scans and no second frame header.
// Like libjpeg, anything up to the next marker is skipped (scan data, stuffed FF00, fill bytes).
function jpegScansOk(b, p) {
  let scans = 0;
  while ((p = b.indexOf(0xff, p)) >= 0 && p + 1 < b.length) {
    const marker = b[p + 1];
    if (marker === 0xff) { p++; continue; }
    p += 2;
    if (marker === 0 || marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9) return true;
    if (marker < 0xc0) return false;   // reserved, no decoder accepts it
    if (marker === 0xd8 || (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)) return false;
    if (marker === 0xda && ++scans > DOCX_MAX_JPEG_SCANS) return false;
    if (p + 2 > b.length) break;
    p += Math.max(2, b.readUInt16BE(p));
  }
  return true;   // cut off: every scan there is has been counted
}

// Frames of an animated PNG: what acTL announces or the number of fcTL chunks, whichever is more. 0 for a still picture.
function pngFrames(b) {
  let announced = 0, found = 0;
  for (let p = 8; p + 8 <= b.length; p += 12 + b.readUInt32BE(p)) {
    const type = b.toString('latin1', p + 4, p + 8);
    if (type === 'IEND') break;
    if (type === 'acTL' && p + 12 <= b.length) announced = Math.max(announced, b.readUInt32BE(p + 8));
    if (type === 'fcTL') found++;
  }
  return Math.max(announced, found);
}

// Type and pixel size from the signature and header of a picture, or null. The file name plays no part.
function imageInfo(b) {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) {
    if (b.readUInt32BE(8) !== 13 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
    const width = b.readUInt32BE(16), height = b.readUInt32BE(20);
    return width * height * pngFrames(b) > DOCX_MAX_ANIMATION_PIXELS ? null : { type: 'image/png', width, height };
  }
  if (b.length >= 14 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) {
    const width = b.readUInt16LE(6), height = b.readUInt16LE(8);
    return gifFramesOk(b, width, height) ? { type: 'image/gif', width, height } : null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    // Segment by segment up to the frame header; anything unexpected on the way is refused, so the decoder cannot find another one.
    for (let p = 2; p + 4 <= b.length;) {
      if (b[p] !== 0xff) return null;
      const marker = b[p + 1];
      if (marker === 0xff) { p++; continue; }   // fill byte
      if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xda)) return null;
      if (marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return p + 9 <= b.length && jpegScansOk(b, p + 2 + Math.max(2, b.readUInt16BE(p + 2))) ? { type: 'image/jpeg', width: b.readUInt16BE(p + 7), height: b.readUInt16BE(p + 5) } : null;
      p += 2 + Math.max(2, b.readUInt16BE(p + 2));
    }
  }
  return null;
}

// Part name a relationship target of the main document (in word/) leads to, or null when it climbs out of the package.
function resolvePart(target) {
  const out = target.startsWith('/') ? [] : ['word'];
  for (const s of target.split('/')) {
    if (s === '..') { if (!out.length) return null; out.pop(); }
    else if (s && s !== '.') out.push(s);
  }
  return out.join('/');
}

// Pictures of the main document as [{ids: relationship ids, type, data}]. External targets are never looked at.
function pictures(buffer, entries, rels) {
  const wanted = new Map();   // entry name -> relationship ids
  const used = new Set(), names = new Map(Array.from(entries.keys(), n => [n.toLowerCase(), n]));   // part names ignore case
  for (const r of rels) {
    if (!r.Id || used.has(r.Id) || r.TargetMode === 'External' || !(r.Type || '').endsWith('/image')) continue;
    let target = r.Target || '';
    try { target = decodeURIComponent(target); } catch (e) {}
    const path = resolvePart(target), name = path && names.get(path.toLowerCase());
    if (!name || !/^(word\/)?media\/[^/]+$/i.test(name)) continue;   // some writers put the folder next to word/
    used.add(r.Id);
    if (wanted.has(name)) wanted.get(name).push(r.Id); else wanted.set(name, [r.Id]);
  }
  const images = [];
  let tried = 0, bytes = 0, pixels = 0;
  for (const [name, ids] of wanted) {
    const e = entries.get(name);
    if (e.usize > DOCX_MAX_IMAGE || (e.usize >= DOCX_RATIO_FROM && e.usize > e.csize * DOCX_MAX_RATIO) || bytes + e.usize > DOCX_MAX_IMAGE_TOTAL) continue;
    if (++tried > DOCX_MAX_IMAGES) break;
    bytes += e.usize;   // counted before unpacking: a broken picture costs time as well
    try {
      const data = inflate(buffer, e), info = data && imageInfo(data);
      if (!info) continue;
      const size = info.width * info.height;
      if (!size || info.width > DOCX_MAX_SIDE || info.height > DOCX_MAX_SIDE || size > DOCX_MAX_PIXELS || pixels + size > DOCX_MAX_PIXELS_TOTAL) continue;
      pixels += size;
      images.push({ ids, type: info.type, data: new Uint8Array(data) });   // a copy: never a view into the whole file
    } catch (x) {}
  }
  return images;
}

function readDocx(buffer) {
  try {
    if (!Buffer.isBuffer(buffer) || typeof zlib.crc32 !== 'function') return fail('bad');   // no zlib.crc32: nothing can be verified
    if (buffer.length >= 4 && buffer.readUInt32BE(0) === 0xd0cf11e0) return fail('old');   // OLE: .doc or password protected
    if (buffer.length > DOCX_MAX_FILE) return fail('limit');
    const index = readIndex(buffer);
    if (index.error) return fail(index.error);
    const { entries } = index;

    // Declared sizes are checked before anything is unpacked.
    let total = 0;
    const over = ({ csize, usize }) => {
      total += usize;
      return usize > DOCX_MAX_PART || total > DOCX_MAX_TOTAL || (usize >= DOCX_RATIO_FROM && usize > csize * DOCX_MAX_RATIO);
    };

    let main = DOCX_MAIN;
    const root = entries.get(DOCX_ROOT_RELS);
    if (root) {
      if (over(root)) return fail('limit');
      const text = unpack(buffer, root);
      if (text === null) return fail('bad');
      main = mainPart(text);
    }
    if (!main || !entries.has(main)) return fail('bad');

    // [key in parts, entry name]
    const source = { [DOCX_MAIN]: main, [DOCX_MAIN_RELS]: main.replace(/^word\/(.*)$/, 'word/_rels/$1.rels') };
    const wanted = DOCX_PARTS.map(key => [key, entries.get(source[key] ?? key)]).filter(([, e]) => e);
    if (wanted.some(([, e]) => over(e))) return fail('limit');

    const parts = Object.create(null);
    for (const [key, e] of wanted) {
      const text = unpack(buffer, e);
      if (text === null) return fail('bad');
      parts[key] = text;
    }
    if (/macroEnabled|vbaProject/i.test(unref(parts['[Content_Types].xml'] || ''))) return fail('macro');
    const rels = relationships(parts[DOCX_MAIN_RELS] || '');
    if (rels.some(r => /vbaProject/i.test(r.Type || ''))) return fail('macro');
    return { ok: true, parts, images: pictures(buffer, entries, rels) };
  } catch (e) { return fail('bad'); }
}

// For editing the whole package goes to Docxodus, which unpacks every part and shows every picture. So all entries must keep the limits
// here (XML parts as above, anything else DOCX_MAX_FILE each and DOCX_MAX_OTHER together) and really have the declared size, and a
// picture that readDocx would leave out refuses the file. Same answer as readDocx, never throws.
const DOCX_MAX_OTHER = 50 * MB, DOCX_MAX_DEPTH = 200;
// Opening blocks the window. Measured: 1.4 ms per paragraph, 0.35 ms per run, and more than in proportion for many cells or for many runs in one
// paragraph. A paragraph and a cell count as 4 runs: 30000 is about 10 s, e.g. 5000 paragraphs with 2 runs each.
const DOCX_MAX_EDIT_COST = 30000, DOCX_MAX_PARA_RUNS = 5000;
// The reading view builds its pages without being asked: only up to about 2 s, above that the simple reader stays.
const DOCX_MAX_VIEW_COST = 6000;
const XML_NAME = /\.(xml|rels|vml)$/i;
// Deepest element nesting; the parser behind Docxodus works recursively. Comments, CDATA and instructions do not count.
// visit(tag, depth) gets every start tag without its brackets and the beginning of every end tag; depth is the one of the element.
function xmlDepth(text, visit) {
  let depth = 0, deepest = 0;
  const past = (end, from) => { const i = text.indexOf(end, from); return i < 0 ? text.length : i + end.length; };
  for (let p = text.indexOf('<'); p >= 0; p = text.indexOf('<', p)) {   // one pass, every character is looked at once
    const c = text[p + 1];
    if (c === '?') { p = past('?>', p); continue; }
    if (c === '!') { p = text.startsWith('<!--', p) ? past('-->', p + 4) : text.startsWith('<![CDATA[', p) ? past(']]>', p) : p + 2; continue; }
    if (c === '/') { visit(text.slice(p + 1, p + 100), depth--); p += 2; continue; }
    let e = p + 1;
    for (; e < text.length && text[e] !== '>'; e++) if (text[e] === '"' || text[e] === "'") { e = text.indexOf(text[e], e + 1); if (e < 0) return deepest; }
    visit(text.slice(p + 1, e), depth + 1);
    if (text[e - 1] !== '/') deepest = Math.max(deepest, ++depth);
    p = e;
  }
  return deepest;
}
// The regular expressions below start a name only at its beginning and exclude "<", so that hostile text cannot make them slow.
// Docxodus writes colours into style attributes as they are, so only "auto", six hex digits and the names of w:highlight may pass.
function colorsOk(tag) {
  if (!/color|fill|Clr|highlight/.test(tag)) return true;
  const el = /^(?:[^\s\/:]+:)?([^\s\/:]+)/.exec(tag)[1];
  for (const a of tag.matchAll(/(?<![^\s="'])([^\s="']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const value = a[2] ?? a[3], name = a[1].slice(a[1].lastIndexOf(':') + 1), val = name === 'val';
    if (val && el === 'highlight') { if (!/^[a-z]+$/i.test(value)) return false; }
    else if ((val && (el === 'color' || el === 'srgbClr')) || (name !== a[1] && (name === 'color' || name === 'fill'))) { if (!/^(auto|[0-9a-f]{6})$/i.test(value)) return false; }
  }
  return true;
}
// Entry names (lower case) and extensions that [Content_Types].xml declares as XML, whatever the parts are called
function xmlTypes(types) {
  const names = new Set(), extensions = new Set();
  for (const m of types.matchAll(/<(?:[^\s<>\/:]+:)?(Default|Override)\s((?:"[^<"]*"|'[^<']*'|[^<>"'])*)>/g)) {
    const at = Object.create(null);
    for (const a of m[2].matchAll(/(?<![^\s="'])([^\s="']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) at[a[1]] = unref(a[2] ?? a[3]).trim().toLowerCase();
    if (!/[+/]xml\s*(;|$)|vmldrawing/.test(at.ContentType || '')) continue;
    if (m[1] === 'Default') extensions.add(at.Extension); else { const n = (at.PartName || '').replace(/^\//, ''); names.add(n); try { names.add(decodeURIComponent(n)); } catch (e) {} }
  }
  return name => names.has(name.toLowerCase()) || extensions.has(name.slice(name.lastIndexOf('.') + 1).toLowerCase());
}
function checkDocxForEdit(buffer) {
  const r = readDocx(buffer);
  if (!r.ok) return r;
  try {
    let xml = 0, other = 0, pixels = 0, cost = 0, runs = 0, para = 0, color = true, long = false;   // para: depth of the paragraph the runs are counted in
    const declared = xmlTypes(r.parts['[Content_Types].xml'] || '');
    const visit = (tag, depth) => {
      const name = /^\/?(?:[^\s\/:>]+:)?([^\s\/:>]+)/.exec(tag)?.[1];
      if (tag[0] === '/') { if (name === 'p' && depth === para) para = 0; return; }
      if (name === 'p') { cost += 4; if (!para && !tag.endsWith('/')) { para = depth; runs = 0; } } else if (name === 'tc') cost += 4; else if (name === 'r') { cost++; if (++runs > DOCX_MAX_PARA_RUNS && para) long = true; }
      color = color && colorsOk(tag);
    };
    for (const [name, e] of readIndex(buffer).entries) {
      const isXml = XML_NAME.test(name) || declared(name);
      if (isXml) xml += e.usize; else other += e.usize;
      if (e.usize > (isXml ? DOCX_MAX_PART : DOCX_MAX_FILE) || xml > DOCX_MAX_TOTAL || other > DOCX_MAX_OTHER || (e.usize >= DOCX_RATIO_FROM && e.usize > e.csize * DOCX_MAX_RATIO)) return fail('limit');
      const data = isXml ? unpack(buffer, e) : inflate(buffer, e);   // unpack: strict UTF-8, no NUL, no DOCTYPE
      if (data === null) return fail('bad');
      if (isXml) {
        para = 0;
        if (xmlDepth(data, visit) > DOCX_MAX_DEPTH || cost > DOCX_MAX_EDIT_COST || long) return fail('limit');
        if (!color) return fail('bad');
      } else if (data.length >= 4 && (data.readUInt32BE(0) === 0x89504e47 || data.toString('latin1', 0, 4) === 'GIF8' || data.readUIntBE(0, 3) === 0xffd8ff)) {
        const info = imageInfo(data);
        if (!info) return fail('bad');
        pixels += info.width * info.height;
        if (info.width > DOCX_MAX_SIDE || info.height > DOCX_MAX_SIDE || info.width * info.height > DOCX_MAX_PIXELS || pixels > DOCX_MAX_PIXELS_TOTAL) return fail('limit');
      }
    }
    return { ...r, cost };
  } catch (e) { return fail('bad'); }
}
// A new, empty document (A4, margins 2.5 and 2 cm): the few parts a Word file needs, as a ZIP with stored entries
function blankDocx() {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"', REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml', RELS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
  const parts = [
    ['[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/></Types>`],
    ['_rels/.rels', `<Relationships ${RELS}><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/_rels/document.xml.rels', `<Relationships ${RELS}><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ['word/document.xml', `<w:document ${W}><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1134" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`],
    ['word/styles.xml', `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`],
  ];
  const local = [], central = []; let at = 0;
  for (const [name, xml] of parts) {
    const n = Buffer.from(name), data = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + xml), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x21, 12); h.writeUInt32LE(zlib.crc32(data), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42);
    local.push(h, n, data); central.push(c, n); at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(parts.length, 8); end.writeUInt16LE(parts.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, dir, end]);
}
module.exports = { blankDocx, readDocx, checkDocxForEdit, DOCX_MAX_FILE, DOCX_MAX_VIEW_COST, readIndex, inflate };   // the last two: tests
