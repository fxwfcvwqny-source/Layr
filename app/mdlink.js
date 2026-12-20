'use strict';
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
    if (/[?#&%\u0000-\u0020\u007f-\u009f\u2028\u2029]/.test(d)) return null;
  }
  else if (u.hostname === '') return null;
  if (u.href.length > MD_LINK_MAX) return null;
  return u.href;
}
// Windows file names that are not plain files: ':' (alternate data stream "a.md:x"), reserved device names, trailing dot or space.
function mdWinNameBad(name) {
  return typeof name !== 'string' || name === '' || name.includes(':') || /[. ]$/.test(name) || /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9\u00b9\u00b2\u00b3])\s*(\..*)?$/i.test(name);
}
module.exports = { mdLinkOk, mdWinNameBad };
