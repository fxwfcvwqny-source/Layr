'use strict';
const fs = require('fs');
// Markdown link check for the main process (3.11, prepared: no IPC channel uses it yet).
// Returns the normalized URL (host in Punycode as URL.hostname gives it) or null. Only https:, http: and mailto:, no user info, at most 2048 characters.
const MD_LINK_MAX = 2048;
function mdLinkOk(url) {
  if (typeof url !== 'string' || url.length === 0 || url.length > MD_LINK_MAX) return null;
  if (/[\u0000-\u0020\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\\<>"]/.test(url)) return null;   // URL() would silently strip or fix some of these
  if (!/^https?:\/\/[^\/?#]/i.test(url) && !/^mailto:[^\s]/i.test(url)) return null;   // same shape rule as the page (mdSafeUrl): no "https:x", no "https:///x"
  let u; try { u = new URL(url); } catch (e) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:' && u.protocol !== 'mailto:') return null;
  if (u.username !== '' || u.password !== '') return null;
  if (u.protocol === 'mailto:') {
    if (u.pathname === '' || u.search !== '' || u.hash !== '' || /[?#]/.test(url)) return null;   // no query/fragment (?cc=, ?body=) in a mail link
    let d; try { d = decodeURIComponent(u.pathname); } catch (e) { return null; }   // the mail client decodes the path: %3F, %0D%0A, %26 must not smuggle in what the raw check refuses
    if (/[?#&%\u0000-\u0020\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(d)) return null;
  }
  else if (u.hostname === '') return null;
  if (u.href.length > MD_LINK_MAX) return null;
  return u.href;
}
// Windows file names that are not plain files: ':' (alternate data stream "a.md:x"), reserved device names, trailing dot or space.
function mdWinNameBad(name) {
  return typeof name !== 'string' || name === '' || name.includes(':') || /[. ]$/.test(name) || /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9\u00b9\u00b2\u00b3])\s*(\..*)?$/i.test(name);
}
// Host (as URL.hostname gives it: lower case, IPv4 in dotted form, IPv6 in brackets) that points into the local machine or network: loopback, private, link-local, localhost, .local.
function mdHostLocal(host) {
  if (typeof host !== 'string') return false;
  let h = host.toLowerCase().replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  const v4 = a => a[0] === 0 || a[0] === 10 || a[0] === 127 || (a[0] === 100 && a[1] >= 64 && a[1] <= 127) || (a[0] === 169 && a[1] === 254) || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168);
  let m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) return v4(m.slice(1).map(Number));
  m = /^\[(.*)\]$/.exec(h);
  if (!m) return false;
  h = m[1];
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);   // IPv4-mapped, URL() writes it in hex
  if (mapped) { const x = parseInt(mapped[1], 16), y = parseInt(mapped[2], 16); return v4([x >> 8, x & 255, y >> 8, y & 255]); }
  if (h === '::' || h === '::1') return true;
  const first = /^([0-9a-f]{1,4}):/.exec(h); if (!first) return false;
  const w = parseInt(first[1], 16);
  return (w & 0xffc0) === 0xfe80 || (w & 0xfe00) === 0xfc00;   // fe80::/10 link-local, fc00::/7 unique local
}
// Windows paths that are not a plain "C:\\dir\\file": UNC (\\\\server\\share, also //), device/extended prefixes (\\\\?\\, \\\\.\\) and ':' anywhere but right after the drive letter.
function mdWinPathBad(p) {
  if (typeof p !== 'string' || p === '' || /^[\\/]{2}/.test(p)) return true;
  const rest = /^[a-z]:/i.test(p) ? p.slice(2) : p;
  return rest.includes(':');
}
// After openSync: the path must still lead to a file of the expected kind and to the very file behind the descriptor (a link may have been re-pointed).
function mdFdMatches(fdStat, p, ext, win) {
  const real = fs.realpathSync(p);
  if (!ext.test(real)) return false;
  if (win) return true;   // on Windows ino can be 0 or inexact: only the ending is checked there
  const st = fs.statSync(real);
  return st.ino === fdStat.ino && st.dev === fdStat.dev;
}
module.exports = { mdLinkOk, mdWinNameBad, mdHostLocal, mdWinPathBad, mdFdMatches };
