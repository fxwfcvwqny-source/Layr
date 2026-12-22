// ZIP builder for the .docx tests (test-docx-zip.mjs and smoke-test.mjs).
import zlib from 'node:zlib';

// Builds a ZIP. Per entry: name, data, method, flags (bit 3 adds a data descriptor; z64desc: 8 byte sizes), extra, comment and overrides (crc, csize, usize, disk, offset; l* = local header only).
export function zip(entries, o = {}) {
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
