// Layr – Desktop-App (Electron) für Linux und Windows, früher PDF-Werkbank
const { app, BrowserWindow, ipcMain, dialog, Menu, screen, shell, net, session, utilityProcess, protocol } = require('electron');
const { pathToFileURL, fileURLToPath } = require('url');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');
const REPO = 'fxwfcvwqny-source/Layr';   // öffentliche Seite für Downloads und Updates
// Microsoft-Store-Version (MSIX): eigene Updates aus, kein Netz für Updates. Nur schaltet Funktionen ab, daher nicht an isPackaged gebunden.
const STORE = process.windowsStore === true || process.env.LAYR_STORE_TEST === '1' || (process.platform === 'linux' && require('fs').existsSync('/.flatpak-info')); // Flatpak: Updates kommen über Flathub
const path = require('path');
const fs = require('fs');
const { barRect, barHit, nativeWayland, placeWindow, moveNoReplace, replaceFile, OPEN_MAX, openQueue, restorePrevious, replaceDir } = require('./mainutil.js');
// Linux: Einstellungen und Zwischenspeicher immer im selben Ordner wie bisher (.deb und AppImage teilen sie sich)
if (process.platform === 'linux') { try { app.setPath('userData', path.join(app.getPath('appData'), 'PDF-Werkbank')); } catch (e) {} }
// Windows taskbar: the installer writes build.appId into the shortcuts. Without the same ID on the running program the pinned icon
// and the open window show as two icons. The Store package has its own ID from its manifest.
if (process.platform === 'win32' && app.isPackaged && !process.windowsStore) app.setAppUserModelId('io.github.fxwfcvwqny-source.layr');

// Everything that belongs to one window, keyed by its webContents (created in createWindow)
const CTX = new Map();
let frontCtx = null;                // the window that had the focus last: files of a second start go there
const earlyOpens = [];              // files of a second start that arrive before the first window exists
let focusCount = 0;                 // order of focus: where windows overlap, a dragged tab goes to the one focused last
function newContext(win, file) {
  const ctx = { win,
    id: crypto.randomBytes(9).toString('hex'),   // names this window to the other pages (tab-windows)
    currentFile: null,              // Pfad der geöffneten Originaldatei
    savedPath: null,                // Zieldatei für Speichern/Autospeichern
    curSig: null,                   // signature of that file when Layr last read or wrote it (see changedOutside)
    initialFile: file, initialSaved: false,
    // Tabs: Speicherort je Tab (Schlüssel = zufällige Tab-Kennung aus der Oberfläche). Die Oberfläche bekommt nie Pfade.
    activeTab: null, DOCS: new Map(), TICKETS: new Map(),
    MDS: new Map(),                 // Markdown tabs: tab id -> { p: path, bom, eol } or, for a Word document, { p, ro: true }; separate from DOCS/currentFile/savedPath (see the md handlers below)
    mdGen: 0,                       // bumped by initial-file (page reload) and tab-close: an md-open that waited for its dialog across one of them must not register a tab
    draftsSeen: new Set(),          // drafts this page has already asked for
    draftsClosed: false,            // "Don't save" at close: a late write must not bring a draft back
    lastDir: frontCtx ? frontCtx.lastDir : app.getPath('documents'),   // start folder of the dialogs; a new window takes over the one of the front window
    micArmed: false,                // the page of this window is dictating
    docxBusy: false, mdLinkBusy: false,   // one Word document / one link question at a time per window
    allowClose: false, closing: false,
    closeAsk: false,                // the "save changes?" question is open: autosave must not decide for the user
    move: null,                     // a tab on its way into its own window: { t: ticket, p: path, data: bytes, sig: signature of these bytes, saved }, or for Markdown and Word { t, p, id: tab }; at: where it was dropped; into: id of an existing window to go to
    dropAt: null,                   // mouse pointer when a tab was dropped outside the window
    moveIn: null,                   // the other side, in the window the tab goes to: { p, id, from: context of the window it leaves, fresh: the window was opened for it, t: its open ticket, end(ok) } until the file is open here
    moveFailed: false,              // the move into this window failed while "close all" was asking: closed once that is cancelled
    leaveUntil: 0,                  // the last tab just moved away: until then the page may ask for its window to close
    givenUp: null,                  // tab of a given-up PDF handover that the page may still show (password prompt)
    expired: null,                  // ticket of a handover into this window that was given up: the page drops it without a message
    initialData: null, initialSig: null,   // bytes of initialFile when they were already read (moved tab), and the signature they were read with
    dead: false,                    // crashed twice: no automatic reload, never the target of a second start
    held: false,                    // second-start files wait while the close question is open
    bar: null,                      // tab bar rectangle as the page reports it (barRect)
    over: null,                     // window that shows the drop hint for a tab dragged out of this one
    focused: ++focusCount,
    lastCrash: 0 };
  // a second start hands its file over here; the ticket is made at delivery, after a page load has cleared the old ones
  // The queue holds only the path: the file may be saved while it waits (close question), so its bytes are read at delivery
  ctx.opens = openQueue(x => {   // a path, or the handover of a moved tab (moveInto)
    const move = typeof x === 'string' ? null : x, file = move ? move.p : x;
    if (win.isDestroyed() || (move && !move.fresh && ctx.moveIn !== move)) return;   // given up while it waited here
    // Markdown and Word files are announced by name only; md-open-ticket reads them with the checks and limits of md-open
    const doc = !/\.pdf$/i.test(file);
    let data = null, sig = null; if (!doc) try { if (fs.statSync(file).size > 2e9) return; sig = mdStatSig(file); data = fs.readFileSync(file); } catch (e) { return; }
    const t = crypto.randomBytes(9).toString('hex');
    ctx.TICKETS.set(t, { p: file, g: sig, doc }); if (move) move.t = t; if (ctx.TICKETS.size > OPEN_MAX) { ctx.TICKETS.delete(ctx.TICKETS.keys().next().value); tooManyFiles(win); } win.webContents.send('open-file', path.basename(file), data, t);
  }, () => tooManyFiles(win));
  return ctx;
}
// more files passed than can wait: say so, one message however many are left out
let tooManyShown = false;
function tooManyFiles(win) {
  if (tooManyShown || win.isDestroyed()) return;
  tooManyShown = true;
  dialog.showMessageBox(win, { type: 'warning', buttons: ['OK'], message: T('Zu viele Dateien auf einmal (höchstens 100). Nicht alle wurden geöffnet.') }).finally(() => { tooManyShown = false; });
}
// Files of a second start that a window had not opened yet when it closed: waiting in its queue, or announced to the page (ticket not claimed)
function handOver(ctx) {
  // a tab on its way into a window that was there before stays with the window it comes from: not handed on
  const target = targetFor(null), v = ctx.moveIn, waiting = ctx.opens.take().filter(x => typeof x === 'string' || x.fresh).map(x => x.p || x);
  if (!target) return;
  for (const file of [...[...ctx.TICKETS].filter(([t]) => !(v && !v.fresh && v.t === t)).map(([, k]) => k.p), ...waiting]) target.opens.push(file);
}
// for work that is global (updater, dictation) and reports to the page
const sendAll = (ch, ...a) => { for (const { win } of CTX.values()) if (!win.isDestroyed()) win.webContents.send(ch, ...a); };
// the tab bar of every page shows as soon as there is a second window to move a tab into
const countWindows = () => sendAll('windows', CTX.size);
const disarmMic = () => { for (const x of CTX.values()) x.micArmed = false; };
const focusWin = ctx => { const { win } = ctx; frontCtx = ctx; ctx.focused = ++focusCount; if (win.isMinimized()) win.restore(); win.focus(); };

// ---------- Sicherheit ----------
// Alle Renderer laufen in der Sandbox (außer jemand startet Layr ausdrücklich mit --no-sandbox, z. B. als root in Tests).
// Linux bleibt bei X11/XWayland (getestete Texteingabe, siehe IME-Hinweis unten). Chromium wählt die Plattform vor main.js,
// darum erzwingt das Paket sie per Startparameter (package.json executableArgs) und main.js startet sonst einmal neu (needX11).
if (!app.commandLine.hasSwitch('no-sandbox')) app.enableSandbox();
// Nur die eigene Seite (Programmfenster, oberster Rahmen) darf Programmfunktionen aufrufen.
const APP_PAGE = () => pathToFileURL(path.join(__dirname, 'web', 'index.html')).href;
const samePage = u => typeof u === 'string' && u.split(/[?#]/)[0] === APP_PAGE();
// 3.6.1: Die Seite darf über file:// nur die eigenen Programmdateien (Ordner web) laden – keine anderen Dateien auf dem Rechner.
// Geöffnete PDFs kommen nie über file://, sondern als Daten vom Hauptprozess oder über die Dateiauswahl.
const WEB_DIR = path.join(__dirname, 'web');
// 3.12: plus the runtime files of the Word editor (npm package docxodus), nothing else from node_modules
const DOCXODUS_DIR = path.join(__dirname, '..', 'node_modules', 'docxodus', 'dist');
const DOCXODUS_FILE = /^(embed\.iife\.js|wasm[\\/]_framework[\\/][\w.-]+\.(js|wasm))$/i;
function webFileOk(u) {
  try { const p = path.resolve(fileURLToPath(u)); const low = x => process.platform === 'win32' ? x.toLowerCase() : x, a = low(p), b = low(WEB_DIR), d = low(DOCXODUS_DIR) + path.sep;
    if (a.startsWith(d)) return DOCXODUS_FILE.test(p.slice(d.length));
    return a.startsWith(b + path.sep) && !/[\\/]\.\.?([\\/]|$)/.test(p); } catch (e) { return false; }
}
// Returns the context of the calling window, or null; handlers get it as first argument
function okSender(e) {
  try { const ctx = CTX.get(e.sender); if (!ctx) return null; const { win } = ctx;
    return !win.isDestroyed() && e.sender === win.webContents && e.senderFrame && e.senderFrame === win.webContents.mainFrame && samePage(e.senderFrame.url) ? ctx : null; }
  catch (x) { return null; }
}
const handle = (ch, fn) => ipcMain.handle(ch, (e, ...a) => { const ctx = okSender(e); return ctx ? fn(ctx, ...a) : null; });
const listen = (ch, fn) => ipcMain.on(ch, (e, ...a) => { const ctx = okSender(e); if (ctx) fn(ctx, ...a); });
// Externe Links: nur https auf die eigene GitHub-Seite
const okExternal = u => { try { const x = new URL(u); return x.protocol === 'https:' && x.hostname === 'github.com' && !x.username && !x.password && (x.pathname === '/' + REPO || x.pathname.startsWith('/' + REPO + '/')); } catch (e) { return false; } };
// Namen aus der Oberfläche sind nur Namen, nie Pfade
const safeBase = n => { let b = path.basename(String(n || '').replace(/\\/g, '/')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/\.pdf$/i, '').replace(/^[.\s]+/, '').trim().slice(0, 200); if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)\s*(\.|$)/i.test(b)) b = ''; if (!b) b = 'Dokument'; return b + '.pdf'; };
// Gespeichert werden nur echte PDF-Daten
const isPdfBytes = d => d instanceof Uint8Array && d.length >= 8 && d.length <= 2e9 && d[0] === 0x25 && d[1] === 0x50 && d[2] === 0x44 && d[3] === 0x46 && d[4] === 0x2d;
const isPdfPath = p => { try { return typeof p === 'string' && path.isAbsolute(p) && /\.pdf$/i.test(p) && fs.statSync(p).isFile(); } catch (e) { return false; } };
// Antworten aus dem Netz nur bis zu einer festen Größe lesen
async function readCapped(r, max, onData) {
  const len = +r.headers.get('content-length'); if (len > max) throw new Error('size');
  if (!r.body) return Buffer.alloc(0);
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; if (onData) onData(); if (n > max) { try { rd.cancel(); } catch (e) {} throw new Error('size'); } parts.push(Buffer.from(value)); }
  return Buffer.concat(parts);
}
// Downloads without data flow for this long are aborted (error 'timeout'); the test hook shortens it (unpackaged runs only)
const DL_IDLE_MS = !app.isPackaged && /^\d{3,6}$/.test(process.env.LAYR_DL_IDLE_MS || '') ? +process.env.LAYR_DL_IDLE_MS : 30000;
function idleGuard(ac) { let t = null, hit = false;
  const kick = () => { clearTimeout(t); t = setTimeout(() => { hit = true; ac.abort(); }, DL_IDLE_MS); };
  return { kick, stop: () => clearTimeout(t), hit: () => hit }; }

// Sprache der Programm-Dialoge (Deutsch/English). Kommt aus der Oberfläche; beim allerersten Start aus dem Windows-Installer.
const DLG_EN = { 'Ohne Speichern schließen': 'Close without saving', 'Abbrechen': 'Cancel', 'Es gibt ungespeicherte Beschriftungen.': 'There are unsaved annotations.',
  'Sie bleiben im Zwischenspeicher und kommen beim nächsten Öffnen derselben Datei wieder.': 'They stay in the cache and come back the next time you open the same file.',
  'Word-Dateien werden nie überschrieben.': 'Word files are never overwritten.', 'Kopie speichern': 'Save a copy', ' - Kopie': ' - copy',
  'Speichern unter': 'Save as', 'Speichern': 'Save', 'Nicht speichern': "Don't save", 'Änderungen speichern?': 'Save changes?',
  'Es gibt ungespeicherte Änderungen.': 'There are unsaved changes.',
  'Schließen': 'Close', 'Dieses Fenster antwortet nicht.': 'This window is not responding.',
  'Beim Schließen können die letzten Änderungen verloren gehen. Bereits gesicherte Entwürfe bleiben erhalten.': 'Closing may lose the latest changes. Drafts that are already stored are kept.',
  'Ein Word-Entwurf ließ sich zweimal nicht wiederherstellen.': 'A Word draft could not be restored twice.', 'Neues Dokument': 'New document', 'Behalten': 'Keep', 'Behalten: Der Entwurf bleibt in diesem Ordner liegen:': 'Keep: the draft stays in this folder:', 'Löschen': 'Delete', 'Ein Markdown-Entwurf ließ sich zweimal nicht wiederherstellen.': 'A Markdown draft could not be restored twice.', 'Behalten: Er wird beim Öffnen der Datei wiederhergestellt.': 'Keep: it is restored when you open the file.',
  'Die Originaldatei gibt es nicht mehr. Behalten: Der Entwurf bleibt in diesem Ordner liegen:': 'The original file no longer exists. Keep: the draft stays in this folder:',
  'Diese Datei ist in einem anderen Tab geöffnet. Bitte einen anderen Namen wählen.': 'This file is open in another tab. Please choose a different name.', 'Überschreiben': 'Overwrite', 'Die Datei existiert bereits. Überschreiben?': 'The file already exists. Overwrite it?',
  'Exportieren': 'Export', 'Modell aus Datei laden': 'Load model from file', 'Modellpaket': 'Model package', 'PNG-Bild': 'PNG image', 'JPEG-Bild': 'JPEG image', 'ZIP-Archiv': 'ZIP archive', 'CSV-Tabelle': 'CSV table', 'Markdown-Text': 'Markdown text', 'Word-Dokument': 'Word document',
  'Öffnen': 'Open', 'Diesen Link im Systembrowser öffnen?': 'Open this link in your system browser?', 'Die Datei ist in einem anderen Programm geöffnet.': 'The file is open in another program.', 'Die Datei ist gesperrt oder es fehlt der Zugriff.': 'The file is locked or access is missing.', 'Im E-Mail-Programm öffnen?': 'Open in your email program?', 'Zu viele Dateien auf einmal (höchstens 100). Nicht alle wurden geöffnet.': 'Too many files at once (at most 100). Not all of them were opened.', 'Adresse': 'Address', 'Host (ASCII/Punycode)': 'Host (ASCII/Punycode)',
  'Datei wurde extern geändert – überschreiben?': 'The file was changed externally – overwrite?', 'Link zu': 'Link to', 'E-Mail an': 'Email to', 'Achtung: Adresse im lokalen Netz oder auf diesem Rechner (Loopback)': 'Warning: address on the local network or on this computer (loopback)' };
const installLang = () => { try { const v = fs.readFileSync(path.join(process.resourcesPath, 'install-language.txt'), 'utf8').replace(/\0/g, '').trim(); return v === '1031' ? 'de' : v === '1033' ? 'en' : null; } catch (e) { return null; } };
let uiLang = null;
const langFile = () => path.join(app.getPath('userData'), 'lang.txt');
const getLang = () => { if (uiLang) return uiLang; try { const v = fs.readFileSync(langFile(), 'utf8').trim(); if (v === 'en' || v === 'de') return (uiLang = v); } catch (e) {} return (uiLang = installLang() || 'de'); };
const T = s => (getLang() === 'en' && DLG_EN[s]) || s;
// relative paths belong to the folder the (second) start was made in
// Linux file managers may pass file:// addresses (desktop entry: %U)
const argPath = (a, cwd) => { if (process.platform === 'linux' && /^file:\/\//i.test(a)) { try { return fileURLToPath(a); } catch (e) { return ''; } } return path.resolve(cwd, a); };
// Markdown and Word files; the other Word formats are taken too, so that md-open refuses them with its message instead of nothing happening.
// Windows network paths are not touched here: md-open refuses them.
const DOC_ARG = /\.(md|markdown|docx|docm|dotx|dotm|doc|odt|rtf)$/i;
const isDocPath = p => { try { return DOC_ARG.test(p) && ((process.platform === 'win32' && mdWinPathBad(p)) || fs.statSync(p).isFile()); } catch (e) { return false; } };
const fileArgs = (argv, cwd = process.cwd()) => argv.slice(1).filter(a => !a.startsWith('-')).map(a => argPath(a, cwd)).filter(p => isPdfPath(p) || isDocPath(p));   // all of them: multi-select, %U
const TAB_RX = /^[a-z0-9]{1,24}$/;
const realOf = p => { try { return fs.realpathSync(p); } catch (e) { try { return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); } catch (e2) { return null; } } };
const samePath = (a, b) => { if (!a || !b) return false; const win32 = process.platform === 'win32', eq = (x, y) => win32 ? x.toLowerCase() === y.toLowerCase() : x === y;
  const x = path.resolve(a), y = path.resolve(b); if (eq(x, y)) return true; const rx = realOf(x), ry = realOf(y); return !!rx && !!ry && eq(rx, ry); };
// one file under two paths (hard link, second mount) that samePath cannot see; some file systems report no inode (0)
const sameFile = (a, b) => { try { const x = fs.statSync(a, { bigint: true }), y = fs.statSync(b, { bigint: true }); return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev; } catch (e) { return false; } };
// the window (other than ctx) that has this file open; asking for a file that is open elsewhere brings that window to the front
const holderOf = (ctx, p) => [...CTX.values()].find(x => x !== ctx && ([...x.MDS.values()].some(m => samePath(m.p || m.out, p)) ||
  [...x.DOCS.values(), { c: x.currentFile, s: x.savedPath }, { c: x.initialFile }].some(d => samePath(d.s, p) || (!d.s && samePath(d.c, p))))) || null;
// for a second start: the window that has the file open, else the one used last; a crashed one only if there is nothing else
// Without a holder, a window that is closing or asking about it is left alone if there is another one
// A window still taking over a moved tab is left alone too: it closes if the move fails
const targetFor = f => { const h = f && holderOf(null, f), list = [frontCtx, ...CTX.values()].filter(x => x && !x.dead);
  return (h && !h.dead && !h.moveIn && h) || list.find(x => !x.moveIn && !x.closing && !x.closeAsk) || list.find(x => !x.moveIn) || list[0] || frontCtx; };
const showHolder = (ctx, p) => { const x = holderOf(ctx, p); if (x) focusWin(x); };
// every window counts; the active tab of another window too (the caller's own active tab does not)
// move: a tab on its way here; that one tab of its source window is not counted
function dupOf(ctx, p, move) {
  const holds = (s, c) => samePath(s, p) || (!s && samePath(c, p));
  for (const x of CTX.values()) {
    for (const [id, m] of x.MDS) if (samePath(m.p, p)) return id;
    const moved = id => !!move && x === move.from && id === move.id;
    for (const [id, d] of x.DOCS) if (id !== x.activeTab && !moved(id) && holds(d.s, d.c)) return id;
    if (x !== ctx && !moved(x.activeTab) && (holds(x.savedPath, x.currentFile) || (x.initialFile && samePath(x.initialFile, p)))) return x.activeTab || 'pdf';   // initialFile: the page has not asked for it yet
  }
  return null;
}
// bytes and sig: already read earlier (moved tab); the signature always belongs to the bytes, so it is taken before reading
const readPdf = (ctx, f, bytes, sig) => { if (!bytes && fs.statSync(f).size > 2e9) throw new Error('size'); ctx.savedPath = null; ctx.currentFile = path.resolve(f); ctx.lastDir = path.dirname(ctx.currentFile); ctx.curSig = bytes ? sig : mdStatSig(f); const data = bytes || fs.readFileSync(f); addRecent(ctx.currentFile); return { name: path.basename(f), data }; };

// Zuletzt geöffnet: nur Dateipfade, nur auf diesem Rechner (recent.json im privaten Programmordner).
// Abschaltbar unter Personalisieren; dann wird die Liste geleert und nichts mehr gemerkt.
const RECENT_MAX = 12;
const recentFile = () => path.join(app.getPath('userData'), 'recent.json');
let recent = null;
function recentLoad() {
  if (recent) return recent;
  try { const j = JSON.parse(fs.readFileSync(recentFile(), 'utf8'));
    recent = { on: j.on !== false, items: Array.isArray(j.items) ? j.items.filter(x => x && typeof x.p === 'string' && path.isAbsolute(x.p) && /\.pdf$/i.test(x.p)).slice(0, RECENT_MAX) : [] };
  } catch (e) { recent = { on: true, items: [] }; }
  return recent;
}
function recentSave() { try { fs.writeFileSync(recentFile(), JSON.stringify(recent)); } catch (e) {} }
function addRecent(p) {
  const r = recentLoad(); if (!r.on || !p || !/\.pdf$/i.test(p)) return; p = path.resolve(p);
  if (r.items[0] && samePath(r.items[0].p, p) && Date.now() - r.items[0].t < 60000) return;
  r.items = [{ p, t: Date.now() }, ...r.items.filter(x => !samePath(x.p, p))].slice(0, RECENT_MAX); recentSave();
  try { app.addRecentDocument(p); } catch (e) {}
}

// Linux: Das Eingabesystem (IBus o. ä.) für diese App umgehen und die einfache GTK-Eingabe nehmen.
// Sonst kommen Buchstaben im Textfeld nicht oder nur einzeln an. Umlaute und Tottasten (^, ´) gehen weiterhin.
// Abschalten: PDF-Werkbank mit WERKBANK_IME=1 starten.
// Ebenso: Start ohne --ozone-platform unter Wayland (z. B. Terminal) -> einmal mit --ozone-platform=x11 neu starten. Abschalten: LAYR_WAYLAND=1.
const needX11 = process.platform === 'linux' && !!process.env.WAYLAND_DISPLAY && !process.env.LAYR_WAYLAND &&
  !process.argv.some(a => /^--(ozone-platform(-hint)?(=|$)|layr-x11-forced$)/.test(a));
const needImFix = needX11 || (process.platform === 'linux' && !process.env.WERKBANK_IME &&
  process.env.GTK_IM_MODULE !== 'gtk-im-context-simple');
if (needImFix) {
  process.env.GTK_IM_MODULE = 'gtk-im-context-simple';
  process.env.XMODIFIERS = '@im=none';
  app.relaunch(needX11 ? { args: [...process.argv.slice(1), '--ozone-platform=x11', '--layr-x11-forced'] } : undefined);
  app.exit(0);
}
// Absturz-Schutz: Stürzt die Grafik (GPU) einmal ab, startet Layr ab dann ohne Grafikbeschleunigung.
// Das ist für eine PDF-App kaum langsamer, vermeidet aber weiße Fenster bei wackeligen Grafiktreibern.
// Zurücksetzen: Datei „no-gpu“ im Ordner ~/.config/PDF-Werkbank löschen.
const noGpuFlag = () => path.join(app.getPath('userData'), 'no-gpu');
const crashLog = msg => {
  const line = `${new Date().toISOString()} ${app.getVersion()} ${msg}\n`;
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'absturz.txt'), line); } catch (e) {}
};
if (!needImFix) { try { if (fs.existsSync(noGpuFlag())) app.disableHardwareAcceleration(); } catch (e) {} }
// Absturzberichte nur lokal sammeln (nichts wird hochgeladen), damit sich die Ursache genau finden lässt
if (!needImFix) { try { require('electron').crashReporter.start({ uploadToServer: false, compress: false }); } catch (e) {} }
// Neuesten Absturzbericht in den privaten Programmordner kopieren (nie neben die PDF, er kann Dokumentinhalt enthalten)
function copyLatestDump() {
  try {
    const base = app.getPath('crashDumps'), found = [];
    const walk = d => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); const st = fs.statSync(p); if (st.isDirectory()) walk(p); else if (/\.dmp$/i.test(n)) found.push([st.mtimeMs, p]); } };
    walk(base); if (!found.length) { crashLog('kein Absturzbericht gefunden in ' + base); return; }
    found.sort((a, b) => b[0] - a[0]); const src = found[0][1];
    const dst = path.join(app.getPath('userData'), `absturz-${new Date().toISOString().replace(/[:.]/g, '-')}.dmp`);
    fs.copyFileSync(src, dst); crashLog('Absturzbericht gespeichert: ' + path.basename(dst));
    // Nur die 3 neuesten Kopien behalten
    try { const ud = app.getPath('userData'); const old = fs.readdirSync(ud).filter(n => /^absturz-.*\.dmp$/.test(n)).sort().reverse();
      for (const n of old.slice(3)) fs.unlinkSync(path.join(ud, n)); } catch (e) { crashLog('Alte Absturzberichte nicht entfernt: ' + e.message); }
  } catch (e) { crashLog('Absturzbericht nicht kopiert: ' + e.message); }
}

if (needImFix) {}
else if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  app.on('child-process-gone', (_e, d) => {
    crashLog(`Prozess beendet: ${d.type} (${d.reason}, Code ${d.exitCode})`);
    if (d.type === 'GPU' && d.reason !== 'clean-exit') { try { fs.writeFileSync(noGpuFlag(), 'GPU abgestürzt\n'); } catch (e) {} }
  });
  app.on('second-instance', (_e, argv, cwd) => {
    const files = fileArgs(argv, cwd || undefined);
    let target = files.length ? null : targetFor(null);
    for (const f of files) {
      // a Windows path md-open refuses is not compared with the open files: realpath would go to the network
      target = targetFor(process.platform === 'win32' && !isPdfPath(f) && mdWinPathBad(f) ? null : f);
      if (target) target.opens.push(f); else earlyOpens.push(f);
    }
    if (target) focusWin(target);
  });

  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', e => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    try { fs.rmSync(path.join(app.getPath('userData'), 'recovery-paths.json'), { force: true }); } catch (e) {}   // file paths kept by an earlier test build, no longer used
    protocol.handle('file', req => webFileOk(req.url) ? net.fetch(req.url, { bypassCustomProtocolHandlers: true }) : new Response(null, { status: 403 }));
    // Berechtigungen: nur Text in die Zwischenablage schreiben (Kopieren-Knöpfe); keine Downloads aus der Seite
    // Mikrofon: nur für die eigene Seite, nur Ton (keine Kamera, kein Bildschirm) und nur während eines Diktats
    session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
      if (perm === 'clipboard-sanitized-write') return cb(true);
      const d = details || {};
      const ctx = CTX.get(wc);
      cb(perm === 'media' && !!ctx && ctx.micArmed && !ctx.win.isDestroyed() && samePage(d.requestingUrl) &&
        Array.isArray(d.mediaTypes) && d.mediaTypes.length > 0 && d.mediaTypes.every(t => t === 'audio'));
    });
    session.defaultSession.setPermissionCheckHandler((wc, perm, _origin, details) => perm === 'clipboard-sanitized-write' ||
      (perm === 'media' && CTX.has(wc) && CTX.get(wc).micArmed && !CTX.get(wc).win.isDestroyed() && !!details && samePage(details.requestingUrl) && details.mediaType === 'audio'));
    session.defaultSession.on('will-download', e => e.preventDefault());
    // Die Rechtschreibprüfung macht Layr selbst (Hunspell, lokal). Chromiums eigene Prüfung bleibt aus und lädt nichts von Google.
    try { session.defaultSession.setSpellCheckerEnabled(false); session.defaultSession.setSpellCheckerLanguages([]); session.defaultSession.setSpellCheckerDictionaryDownloadURL('https://127.0.0.1:9/'); } catch (e) {}
    const files = fileArgs(process.argv), pdf = isPdfPath(files[0]);
    earlyOpens.push(...files.slice(pdf ? 1 : 0));   // all but a leading PDF: opened like files of a second start, once the page is ready
    createWindow(pdf ? files[0] : null);
  });
}

// every window gets the same security options and navigation locks
function createWindow(file, saved = false, data = null, sig = null, place = null) {
  const win = new BrowserWindow({
    width: 1400, height: 900, ...place, minWidth: 420, minHeight: 400,
    title: 'Layr', backgroundColor: '#e6eaee',
    icon: process.platform === 'win32' ? path.join(__dirname, 'icon-transparent.ico').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep) : path.join(__dirname, 'icon-transparent.png'), // .ico lets Windows pick the hand-tuned 16/20/24 px entries; the native window icon loader cannot read inside app.asar, so only the (asarUnpack'd) .ico is redirected; the Linux PNG stays in app.asar
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: false, contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, navigateOnDragDrop: false, safeDialogs: true, devTools: process.env.LAYR_DEBUG === '1',
      additionalArguments: [...(MD_LINK_TEST ? ['--layr-md-link-test'] : []), ...(WIN_TEST ? ['--layr-windows-test'] : [])] },   // lets the preload expose the test hooks only in test runs
  });
  const ctx = newContext(win, file);
  ctx.initialSaved = saved; ctx.initialData = data; ctx.initialSig = sig;
  const wc = win.webContents;
  CTX.set(wc, ctx); frontCtx = ctx;
  // a closed window holds no file any more; a model import ends with it; files it had not opened yet go to another window
  win.on('closed', () => { dropHint(ctx, null); CTX.delete(wc); countWindows(); if (frontCtx === ctx) frontCtx = [...CTX.values()].pop() || null; if (asrJob && asrJob.owner === ctx) asrCancel(); handOver(ctx); });
  for (const f of earlyOpens.splice(0)) ctx.opens.push(f);
  win.on('focus', () => { frontCtx = ctx; ctx.focused = ++focusCount; });
  win.loadFile(path.join(__dirname, 'web', 'index.html'));
  win.on('close', e => { if (ctx.allowClose) return; e.preventDefault(); handleClose(ctx); });
  if (CLOSE_HANG_TEST) win.webContents.once('did-finish-load', () => setTimeout(() => win.close(), 1500)); // test hook: request a close
  // Ungespeicherte Änderungen: nachfragen statt das Schließen still zu blockieren
  win.webContents.on('will-prevent-unload', e => {
    const c = dialog.showMessageBoxSync(win, { type: 'question', buttons: [T('Ohne Speichern schließen'), T('Abbrechen')], defaultId: 1, cancelId: 1,
      message: T('Es gibt ungespeicherte Beschriftungen.'), detail: T('Sie bleiben im Zwischenspeicher und kommen beim nächsten Öffnen derselben Datei wieder.') });
    if (c === 0) e.preventDefault();
  });
  // Seite abgestürzt (weißes Fenster): Grund festhalten und dieselbe Datei neu laden.
  // Die Beschriftungen kommen aus dem Zwischenspeicher zurück.
  win.webContents.on('render-process-gone', (_e, d) => {
    crashLog(`Seite abgestürzt: ${d.reason} (Code ${d.exitCode})`); ctx.opens.setReady(false); ctx.micArmed = false; ctx.bar = null; dropHint(ctx, null);
    setTimeout(copyLatestDump, 2500);
    const move = ctx.moveIn;
    // a claimed PDF is the active tab by now: the reload shows the window's own document again, not an empty sheet
    // the same after the wait has ended: the tab of the given-up handover has no file, the page may still ask for its password
    const lost = move && move.pdf && move.claimed ? move.tab : !ctx.currentFile && !ctx.savedPath ? ctx.givenUp : null;
    const own = lost && ctx.activeTab === lost ? ctx.DOCS.get(ctx.prevTab) : null;
    if (move && move.fresh) { ctx.allowClose = true; move.end(false); if (!win.isDestroyed()) win.destroy(); return; }   // the new window of a move: the tab stays where it was
    if (move) move.end(false);   // a window that was there before: only the handover is given up, then it reloads as usual
    if (own) { ctx.DOCS.delete(ctx.prevTab); ctx.activeTab = ctx.prevTab; ctx.currentFile = own.c; ctx.savedPath = own.s; ctx.curSig = own.g; }
    if (Date.now() - ctx.lastCrash < 15000) { ctx.opens.close(); crashLog('zweiter Absturz kurz hintereinander, kein automatisches Neuladen'); ctx.dead = true; return; }
    ctx.lastCrash = Date.now();
    // a file the page has not asked for yet stays as it is; after "save as" the copy is the document, not the original
    if (!ctx.initialFile) { ctx.initialData = null; ctx.initialFile = ctx.savedPath || ctx.currentFile || null; ctx.initialSaved = !!ctx.savedPath; }
    setTimeout(() => { try { win.webContents.reload(); } catch (e) {} }, 300);
  });
  win.webContents.on('unresponsive', () => crashLog('Seite reagiert nicht mehr'));
  win.webContents.on('responsive', () => crashLog('Seite reagiert wieder'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (okExternal(url)) shell.openExternal(url); return { action: 'deny' }; });
  const stayHome = (e, u) => { if (!samePage(u)) e.preventDefault(); };
  win.webContents.on('will-navigate', stayHome);
  win.webContents.on('will-redirect', stayHome);
  win.webContents.on('will-frame-navigate', e => { if (!e.isMainFrame || !samePage(e.url)) e.preventDefault(); });
  win.webContents.on('before-input-event', (_e, i) => {
    if (i.type !== 'keyDown') return;
    if (i.key === 'F11') win.setFullScreen(!win.isFullScreen());
    if (i.key === 'F12') win.webContents.toggleDevTools();
  });
  return ctx;
}

// test hook (unpackaged only, LAYR_TEST_WINDOWS=1): opens another window (optionally with a PDF), closes the calling one, counts them
const WIN_TEST = !app.isPackaged && process.env.LAYR_TEST_WINDOWS === '1';
if (WIN_TEST) handle('win-test', (ctx, cmd, file) => {
  if (cmd === 'open') { createWindow(isPdfPath(file) ? path.resolve(file) : null); return true; }
  if (cmd === 'close') { setImmediate(() => ctx.win.close()); return true; }
  if (cmd === 'closeAll') { setImmediate(closeAll); return true; }
  if (cmd === 'front') return ctx === frontCtx;
  if (cmd === 'bounds') { if (file) ctx.win.setContentBounds(JSON.parse(file)); return ctx.win.getContentBounds(); }
  if (cmd === 'focus') { focusWin(ctx); return true; }
  if (cmd === 'show' || cmd === 'hide') { ctx.win[cmd](); return true; }
  if (cmd === 'place') { const at = screen.getCursorScreenPoint(); return { win: ctx.win.getNormalBounds(), at, area: screen.getDisplayNearestPoint(at).workArea }; }
  if (cmd === 'installing') { installStarted = file === '1'; return true; }
  if (cmd === 'moveInto') { const m = ctx.move, n = [...CTX.values()].find(x => x !== ctx); ctx.move = null; return m && m.id && m.t === file && n ? moveInto(ctx, m, n, false) : null; }   // into the other window, which no menu offers yet
  return CTX.size;
});

handle('initial-file', ctx => {
  const { opens } = ctx;
  if (ctx.moveIn && ctx.moveIn.t) ctx.moveIn.end(false);   // reloaded: the page that was told about the moved tab is gone
  dropHint(ctx, null); ctx.mdGen++; ctx.move = null; ctx.dead = false; ctx.micArmed = false; ctx.draftsSeen.clear(); ctx.DOCS.clear(); ctx.MDS.clear(); ctx.activeTab = null; ctx.TICKETS.clear();   // Seite neu geladen (Start oder nach Absturz): Tabs beginnen von vorn
  opens.setReady(false); setImmediate(() => opens.setReady(true));   // the page listens before it asks; deliver waiting files after this answer
  countWindows();
  if (!ctx.initialFile) return null;
  const file = ctx.initialFile, saved = ctx.initialSaved, bytes = ctx.initialData, sig = ctx.initialSig;
  if (dupOf(ctx, file)) { ctx.initialFile = null; ctx.initialSaved = false; ctx.initialData = null; return null; }   // already open in another window
  ctx.initialFile = null; ctx.initialSaved = false; ctx.initialData = null;
  const r = readPdf(ctx, file, bytes, sig); if (saved) ctx.savedPath = ctx.currentFile; return r;
});
handle('set-file', (ctx, p) => { if (!isPdfPath(p)) return null; const dup = dupOf(ctx, p); if (dup) { showHolder(ctx, p); addRecent(path.resolve(p)); return { dup }; }
  ctx.savedPath = null; ctx.currentFile = path.resolve(p); ctx.curSig = mdStatSig(ctx.currentFile); ctx.lastDir = path.dirname(ctx.currentFile); addRecent(ctx.currentFile); return { ok: true }; });
handle('tab-activate', (ctx, id) => {
  const { DOCS, MDS } = ctx;
  if (typeof id !== 'string' || !TAB_RX.test(id) || MDS.has(id)) return false;   // Markdown tabs never become the PDF tab of the main process
  if (ctx.activeTab === null) { ctx.activeTab = id; return true; }          // erster Tab übernimmt den bisherigen Zustand
  if (id === ctx.activeTab) return true;
  DOCS.set(ctx.activeTab, { c: ctx.currentFile, s: ctx.savedPath, g: ctx.curSig });
  const d = DOCS.get(id) || { c: null, s: null, g: null }; DOCS.delete(id);
  ctx.currentFile = d.c; ctx.savedPath = d.s; ctx.curSig = d.g; ctx.prevTab = ctx.activeTab; ctx.activeTab = id;
  while (DOCS.size > 200) DOCS.delete(DOCS.keys().next().value);
  return true;
});
listen('tab-close', (ctx, id) => { if (ctx.moveIn && ctx.moveIn.tab === id) return ctx.moveIn.end(false); if (typeof id === 'string' && id !== ctx.activeTab) { if (ctx.MDS.has(id)) ctx.mdGen++; ctx.DOCS.delete(id); ctx.MDS.delete(id); } });
handle('tab-claim', (ctx, t) => {
  const k = typeof t === 'string' ? ctx.TICKETS.get(t) : null; if (!k || k.doc) return !k && t && t === ctx.expired ? { gone: true } : null; ctx.TICKETS.delete(t); const p = k.p;
  const v = ctx.moveIn && ctx.moveIn.pdf && ctx.moveIn.t === t ? ctx.moveIn : null;
  let src = null;
  if (v) {   // a moved tab: the source must still hold the file, and the bytes sent here must be the ones it knows
    src = v.id === v.from.activeTab ? { c: v.from.currentFile, s: v.from.savedPath, g: v.from.curSig } : v.from.DOCS.get(v.id);
    if (!src || !samePath(src.s || src.c, p) || !mdSigSame(src.g, k.g)) { v.end(false); return null; }
  }
  const dup = dupOf(ctx, p, v); if (dup) { if (v) v.end(false); showHolder(ctx, p); addRecent(p); return { dup }; }
  ctx.savedPath = src ? src.s : null; ctx.currentFile = p; ctx.curSig = src ? src.g : k.g; ctx.lastDir = path.dirname(p); addRecent(p);
  if (v) v.claim(ctx.activeTab);
  return { ok: true, move: !!v };
});
// A moved PDF tab is here but not confirmed: the source still has it, so nothing writes or renames it from this window
const unconfirmed = ctx => !!(ctx.moveIn && ctx.moveIn.pdf && ctx.moveIn.claimed && ctx.moveIn.tab === ctx.activeTab);
// ok: the page shows the document. The source gives its entry up here, before it removes its tab. false: not (or no longer) this window's file, the page drops it
handle('tab-moved', (ctx, t, ok) => {
  const v = ctx.moveIn; if (!v || !v.claimed || v.t !== t) return false;
  if (ok !== true || v.tab !== ctx.activeTab) { v.end(false); return false; }
  const { from, id } = v;
  if (from.activeTab === id) from.currentFile = from.savedPath = from.curSig = null; else from.DOCS.delete(id);
  v.end(true); return true;
});
// Opaque id of the active document's folder and name for the recovery keys of the page (equal files in two folders stay apart); the path itself stays here
const pathKey = p => { const r = realOf(p) || path.resolve(p); return crypto.createHash('sha256').update(process.platform === 'win32' ? r.toLowerCase() : r).digest('hex').slice(0, 20); };
handle('doc-key', ctx => { const p = ctx.savedPath || ctx.currentFile; return p ? pathKey(p) : ''; });
// Move a saved tab into its own window: the page asks for a ticket, closes the tab, then trades the ticket for the window. No path ever reaches the page.
// The file is read here, while the tab is still there: if that fails, nothing is closed. No new window while an update is being installed.
// Target of a move: another window that is there to take a tab. None while either side is already part of a handover (A->B and B->A would wait for each other).
const inHandover = x => !!x.moveIn || [...CTX.values()].some(y => y.moveIn && y.moveIn.from === x);
const moveTarget = (ctx, id) => {
  const n = typeof id === 'string' ? [...CTX.values()].find(x => x.id === id) : null;
  if (!n || n === ctx || n.win.isDestroyed() || n.dead || n.closing || n.closeAsk || n.allowClose) return null;
  const wc = n.win.webContents;
  return wc.isCrashed() || wc.isLoading() || !n.opens.ready() || inHandover(ctx) || inHandover(n) ? null : n;
};
// A tab dragged over the tab bar of another window moves there. The page only says that it drags outside itself; where the pointer is, main asks
const WAYLAND = nativeWayland(process.platform, process.env, app.commandLine.getSwitchValue('ozone-platform'));
// test hook (unpackaged only): <LAYR_MD_TEST_DIR>/cursor.txt stands in for the pointer position "x y"
function cursorPoint() {
  if (WIN_TEST && MD_TEST_DIR) try { const [x, y] = fs.readFileSync(path.join(MD_TEST_DIR, 'cursor.txt'), 'utf8').split(' ').map(Number); return { x, y }; } catch (e) {}
  return screen.getCursorScreenPoint();
}
function dropTarget(ctx, at) {
  if (WAYLAND) return null;
  const wins = [...CTX.values()].filter(x => !x.win.isDestroyed() && x.win.isVisible() && !x.win.isMinimized())
    .map(x => ({ id: x.id, bounds: x.win.getContentBounds(), bar: x.bar, order: x.focused }));
  return moveTarget(ctx, barHit(at, wins, ctx.id));
}
// the hint in the target of the drag that comes from ctx (n null: none)
function dropHint(ctx, n) {
  const o = ctx.over; if (o === n) return; ctx.over = n;
  for (const [x, on] of [[o, false], [n, true]]) if (x && !x.win.isDestroyed()) x.win.webContents.send('drop-hint', on);
}
listen('tab-bar', (ctx, r) => { ctx.bar = barRect(r); });
handle('tab-over', (ctx, on) => { const n = on === true ? dropTarget(ctx, cursorPoint()) : null; dropHint(ctx, n); return !!n; });
// at once: the pointer moves on while the ticket is made. The answer: id of the window the tab was dropped on, '' for none
handle('tab-drop', ctx => { ctx.dropAt = cursorPoint(); dropHint(ctx, null); const n = dropTarget(ctx, ctx.dropAt); return n ? n.id : ''; });
// the other windows by id and file name only: the front tab as the page reports it; a page that cannot answer in time is named after one of its files
handle('tab-windows', ctx => Promise.all([...CTX.values()].filter(x => x !== ctx).map(async x => {
  const front = await askRenderer(x, 'window.__wbTitle ? window.__wbTitle() : ""', 500);
  const p = x.savedPath || x.currentFile, m = [...x.MDS.values()][0];
  const name = typeof front === 'string' && front ? front.slice(0, 200) : p ? path.basename(p) : m ? m.p ? path.basename(m.p) : m.name || '' : '';
  return { id: x.id, name };
})));
// a page that is working on something (or does not answer) would only take a tab later: the source is told at once
const pageBusy = async ctx => await askRenderer(ctx, 'window.__wbBusy ? window.__wbBusy() : false', 1500) !== false;
handle('tab-ticket', async (ctx, id, dropped, into) => {
  const at = dropped === true ? ctx.dropAt : null;
  ctx.move = null; ctx.dropAt = null;
  if (typeof id !== 'string' || !TAB_RX.test(id)) return null;
  // test hook (unpackaged only): waits while <dir>/hold-move exists
  if (WIN_TEST && MD_TEST_DIR) while (fs.existsSync(path.join(MD_TEST_DIR, 'hold-move'))) await new Promise(r => setTimeout(r, 50));
  const md = ctx.MDS.get(id), d = id === ctx.activeTab ? { c: ctx.currentFile, s: ctx.savedPath } : ctx.DOCS.get(id), p = md ? md.p : d && (d.s || d.c);
  if (!p) return null;
  if (installing()) return { error: 'install' };
  if (into !== undefined) {
    const n = moveTarget(ctx, into); if (!n) return { error: 'target' };
    if (await pageBusy(n)) return { error: 'busy' };
  }
  if (md) {   // only the path goes on; the new window reads the file itself (md-open-ticket)
    let now = null; try { const st = fs.statSync(p); if (!st.isFile()) throw new Error('type'); fs.accessSync(p, fs.constants.R_OK); now = mdSig(st); } catch (e) { return { error: 'read' }; }
    if (!mdSigSame(md.sig, now)) return { error: 'changed' };
    ctx.move = { t: crypto.randomBytes(9).toString('hex'), p, id, at, into };
    return ctx.move.t;
  }
  let data, sig;
  try { const st = fs.statSync(p); if (!st.isFile() || st.size > 2e9) throw new Error('size'); sig = mdSig(st); data = fs.readFileSync(p); if (!isPdfBytes(data)) throw new Error('type'); }
  catch (e) { return { error: 'read' }; }
  if (into !== undefined) {   // into an existing window: that one reads the file itself and takes over the entry of this tab (tab-claim)
    if (!mdSigSame(id === ctx.activeTab ? ctx.curSig : d.g, sig)) return { error: 'changed' };
    ctx.move = { t: crypto.randomBytes(9).toString('hex'), p, id, at, into, pdf: true };
    return ctx.move.t;
  }
  ctx.move = { t: crypto.randomBytes(9).toString('hex'), p, data, sig, saved: !!d.s, at };
  return ctx.move.t;
});
// After the last tab moved into another window: the page, which now shows an empty sheet, asks for its window to close.
// Only right after such a handover, only when nothing is left here, and through the normal close path.
const canLeave = ctx => CTX.size > 1 && !ctx.win.isDestroyed() && !ctx.closing && !(asrJob && asrJob.owner === ctx) && !inHandover(ctx) &&
  !ctx.currentFile && !ctx.savedPath && !ctx.MDS.size && !ctx.TICKETS.size && ![...ctx.DOCS.values()].some(d => d.c || d.s);   // TICKETS: a file announced to the page, not taken yet
listen('tab-leave', async ctx => {
  const until = ctx.leaveUntil; ctx.leaveUntil = 0;
  if (!(Date.now() < until) || !canLeave(ctx)) return;
  const st = await pageState(ctx);
  if (st && !st.dirty && !await pageBusy(ctx) && canLeave(ctx)) handleClose(ctx);
});
// a dropped tab opens at the pointer, as large as the window it comes from (not maximised); null: the usual place
const dropPlace = (ctx, m) => m.at ? placeWindow(m.at, ctx.win.getNormalBounds(), screen.getDisplayNearestPoint(m.at).workArea) : null;
// one ticket, one try: any call drops the bytes kept for it
handle('tab-window', async (ctx, t) => {
  const m = ctx.move; ctx.move = null;
  if (m && m.id && t === m.t && !installing()) {
    if (m.into === undefined) return docWindow(ctx, m);
    let n = moveTarget(ctx, m.into);   // asked again: the target may have changed since the ticket was made
    if (n && await pageBusy(n)) return 'busy';
    n = moveTarget(ctx, m.into);
    return n && !installing() ? moveInto(ctx, m, n, false) : false;
  }
  if (!m || m.id || t !== m.t || installing() || dupOf(null, m.p)) return false;   // dupOf: the tab still holds the file, or another window took it meanwhile
  try { createWindow(m.p, m.saved, m.data, m.sig, dropPlace(ctx, m)); return true; } catch (e) { crashLog('Neues Fenster: ' + e.message); return false; }
});
// Markdown and Word: the tab stays until the new window has the file open (true). Anything else, a page that never asks included, leaves the tab as it was.
const MOVE_WAIT_MS = 30000;
// after tab-claim a PDF may sit at the password prompt; the test hook shortens the wait (unpackaged runs only)
const MOVE_CLAIM_MS = !app.isPackaged && /^\d{3,6}$/.test(process.env.LAYR_MOVE_CLAIM_MS || '') ? +process.env.LAYR_MOVE_CLAIM_MS : 120000;
function docWindow(ctx, m) {
  let n; try { n = createWindow(null, false, null, null, dropPlace(ctx, m)); } catch (e) { crashLog('Neues Fenster: ' + e.message); return false; }
  return moveInto(ctx, m, n, true);
}
// fresh: n was opened for this move and is closed when it fails. A window that was there before stays and only gives the handover up.
function moveInto(ctx, m, n, fresh) {
  if (n.moveIn) return Promise.resolve(false);   // one handover at a time: a second one would leave the first without an end
  return new Promise(res => {
    const v = { p: m.p, id: m.id, pdf: !!m.pdf, from: ctx, fresh, t: null };
    const gone = () => v.end(false);
    v.end = ok => {
      if (n.moveIn !== v) return; n.moveIn = null; clearTimeout(timer); n.win.removeListener('closed', gone); if (!ok && v.undo) v.undo(); res(ok);
      if (ok && !fresh) ctx.leaveUntil = Date.now() + 30000;
      if (ok) return;
      if (!fresh) { n.TICKETS.delete(v.t); n.expired = v.t; }
      else if (!n.win.isDestroyed()) { n.moveFailed = true; n.win.close(); }
    };
    let timer = setTimeout(gone, MOVE_WAIT_MS);
    // PDF only: the target's active tab (tab) now holds the file, until tab-moved; a failed move takes it away again
    v.claim = tab => {
      v.claimed = true; v.tab = tab; clearTimeout(timer);
      timer = setTimeout(() => { if (!n.win.isDestroyed() && !n.win.webContents.isCrashed()) n.win.webContents.send('move-expired', v.t); gone(); }, MOVE_CLAIM_MS);
      v.undo = () => { n.givenUp = tab; if (n.activeTab === tab) n.savedPath = n.currentFile = n.curSig = null; else n.DOCS.delete(tab); };
    };
    n.moveIn = v;
    if (!fresh) focusWin(n);   // a password prompt of the target must be visible
    n.win.once('closed', gone);
    n.opens.push(v);
  });
}
// The file changes hands in one step: no other request runs in between, so it never belongs to two windows or to none
async function docMoveIn(ctx, id, kind) {
  const move = ctx.moveIn, { p, id: old, from, end } = move, m = from.MDS.get(old), gen = from.mdGen;
  const back = () => { if (from.mdGen === gen) from.MDS.set(old, m); };   // not after a reload of the old window: its tabs are gone
  let r = null;
  if (m && m.p === p && mdSigSame(m.sig, mdStatSig(p))) {
    from.MDS.delete(old);
    try { r = await docOpen(ctx, id, p, kind); } catch (e) {}
    if (ctx.moveIn !== move) { if (r && r.ok) ctx.MDS.delete(id); back(); r = { gone: true }; }   // given up while the file was read
    else if (!r || !r.ok) back();
    else {   // the move counts only once the page shows the tab (md-moved); until then end(false) gives the entry back
      move.tab = id; move.undo = () => { ctx.MDS.delete(id); back(); };
    }
  }
  if (WIN_TEST && MD_TEST_DIR) r = await moveFault(ctx, r);
  if (!r || !r.ok) end(false);
  return r;
}
// test hook (unpackaged only): <dir>/move-fault holds the answer to the new window back ('hold'), spoils it ('fail') or crashes the page ('crash')
async function moveFault(ctx, r) {
  const how = () => { try { return fs.readFileSync(path.join(MD_TEST_DIR, 'move-fault'), 'utf8'); } catch (e) { return ''; } };
  while (how() === 'hold') await new Promise(res => setTimeout(res, 50));
  if (how() === 'crash') ctx.win.webContents.forcefullyCrashRenderer();
  return how() === 'fail' ? { ...r, text: null, parts: null, images: [] } : r;
}
// false: too late, the old window has the tab back; the page must drop it
handle('md-moved', (ctx, id) => { if (ctx.moveIn && ctx.moveIn.tab === id) ctx.moveIn.end(true); return ctx.MDS.has(id); });
// the page says which tab the bytes belong to; a write for any other tab than the active one is refused
const otherTab = (ctx, tab) => typeof tab === 'string' && tab !== '' && ctx.activeTab !== null && tab !== ctx.activeTab;
handle('save', async (ctx, name, data, saveAs, tab) => {
  if (!isPdfBytes(data) || otherTab(ctx, tab) || unconfirmed(ctx)) return null;
  const { win } = ctx, known = ctx.savedPath || ctx.currentFile, base = safeBase(name);
  if (!saveAs && known) {
    if (isReadOnly(known)) return { ro: path.basename(known) };   // the page shows a hint; "Speichern unter" still overwrites on purpose
    if (DOCX_EXT.test(realOf(known) || known)) throw new Error(T('Word-Dateien werden nie überschrieben.'));   // a link that now leads to a Word document: do not ask first
    let sig = ctx.curSig;   // what the file must still look like when it is replaced; after a question: what it looked like when asked
    for (;;) {
      let c = 0;   // 0 write in place, 1 "save as" instead, 2 cancel
      if (changedOutside(known, sig)) {
        sig = mdStatSig(known);
        c = (await mdLinkAsk(win, { type: 'warning', buttons: [T('Überschreiben'), T('Speichern unter'), T('Abbrechen')], defaultId: 2, cancelId: 2, noLink: true, message: T('Datei wurde extern geändert – überschreiben?'), detail: path.basename(known) })).response;
        if (c === 2 || otherTab(ctx, tab) || (ctx.savedPath || ctx.currentFile) !== known) return null;
      }
      if (c !== 0) break;
      try { writeSafe(known, data, false, () => !changedOutside(known, sig)); } catch (e) { if (e.code === 'CHANGED') continue; throw e; }   // changed meanwhile: ask again
      ctx.curSig = mdStatSig(known); ctx.savedPath = known; addRecent(known); return path.basename(known);
    }
  }
  // neues Dokument oder „Speichern unter“: der Ort kommt immer aus dem Dialog des Systems
  // test hook (unpackaged only, see MD_TEST_DIR): the answer of the dialog comes from pick.txt
  const r = MD_TEST_DIR ? { filePath: mdTestPick() } : await dialog.showSaveDialog(win, { title: T('Speichern unter'), defaultPath: path.join(known ? path.dirname(known) : ctx.lastDir, base), filters: [{ name: 'PDF', extensions: ['pdf'] }], properties: ['showOverwriteConfirmation', 'createDirectory'] });
  if (r.canceled || !r.filePath) return null;
  let target = path.resolve(r.filePath);
  const appended = !/\.pdf$/i.test(target); if (appended) target += '.pdf';
  // never overwrite the file of another open tab (it would later be saved over by that tab; same rule as the export)
  if (dupOf(ctx, target)) { await dialog.showMessageBox(win, { type: 'warning', buttons: ['OK'], message: T('Diese Datei ist in einem anderen Tab geöffnet. Bitte einen anderen Namen wählen.') }); return null; }
  if (appended) {
    // the system dialog only asks for the name as typed, so confirm an overwrite of the appended .pdf here
    if (fs.existsSync(target) && (await dialog.showMessageBox(win, { type: 'warning', buttons: [T('Überschreiben'), T('Abbrechen')], defaultId: 1, cancelId: 1, message: T('Die Datei existiert bereits. Überschreiben?') })).response !== 0) return null;
  }
  if (otherTab(ctx, tab) || unconfirmed(ctx) || dupOf(ctx, target)) return null;   // the tab changed, or another window opened the target, while a dialog was open
  writeSafe(target, data); ctx.curSig = mdStatSig(target); ctx.lastDir = path.dirname(target); ctx.savedPath = target; addRecent(target);
  return path.basename(target);
});

// ---------- Markdown tabs (3.11) ----------
// The page only ever sees names and text, never paths. Open: a File from the page (path via webUtils in the preload) or the system dialog.
// Text files only: .md/.markdown, regular file, <= 10 MB, strict UTF-8 without NUL. BOM and line ending style are remembered per tab and restored on save.
const { mdWinNameBad, mdLinkOk, mdHostLocal, mdWinPathBad, mdFdMatches } = require('./mdlink.js');
const { blankDocx, readDocx, checkDocxForEdit, DOCX_MAX_FILE, DOCX_MAX_VIEW_COST } = require('./docx.js');
const MD_MAX = 10 * 1024 * 1024, MD_SLACK = 1024 * 1024, MD_EXT = /\.(md|markdown)$/i, DOCX_EXT = /\.docx$/i;
const DOCX_MAX_TABS = 20;
const DOCX_DRAFT_MAX = 10 * 1024 * 1024;   // larger Word documents get no recovery draft (the page says so)
// test hook (unpackaged only): the "dialog" answer is the file name in <dir>/pick.txt (a name inside <dir>), no native dialog; it waits while <dir>/hold exists
const MD_TEST_DIR = !app.isPackaged && path.isAbsolute(process.env.LAYR_MD_TEST_DIR || '') ? path.resolve(process.env.LAYR_MD_TEST_DIR) : null;
const mdTestPick = () => { try { const n = fs.readFileSync(path.join(MD_TEST_DIR, 'pick.txt'), 'utf8').trim(); return n ? path.join(MD_TEST_DIR, path.basename(n)) : null; } catch (e) { return null; } };
// a path that a PDF tab or another Markdown tab already uses (never open it twice, never write over it)
function mdClash(ctx, p, id) {
  for (const x of CTX.values()) {
    for (const [k, m] of x.MDS) if ((x !== ctx || k !== id) && samePath(m.p || m.out, p)) return k;   // out: where a new document was saved
    if (samePath(x.savedPath, p) || samePath(x.currentFile, p)) return x.activeTab || 'pdf';
    for (const [k, d] of x.DOCS) if (samePath(d.s, p) || samePath(d.c, p)) return k;
  }
  return null;
}
handle('md-state', () => ({ testHook: !!MD_TEST_DIR }));
// Markdown links: the page only asks; the main process validates again, shows the full address in a native dialog and opens it only after "Open".
// test hook (unpackaged only, LAYR_MD_TEST_LINKS=1): no native dialog and no real openExternal; answers/records go through 'md-link-test'
const MD_LINK_TEST = !app.isPackaged && process.env.LAYR_MD_TEST_LINKS === '1';
const mdLinkRec = { answer: 0, hold: false, release: null, dialogs: [], opened: [] };
const mdLinkAsk = (win, o) => {
  if (!MD_LINK_TEST) return dialog.showMessageBox(win, o);
  mdLinkRec.dialogs.push({ message: o.message, detail: o.detail, buttons: o.buttons, defaultId: o.defaultId, cancelId: o.cancelId, modal: !!win });
  if (!mdLinkRec.hold) return Promise.resolve({ response: mdLinkRec.answer });
  return new Promise(res => { mdLinkRec.release = () => { mdLinkRec.release = null; res({ response: mdLinkRec.answer }); }; });
};
handle('md-open-link', async (ctx, raw) => {
  const { win } = ctx;
  const url = mdLinkOk(raw);   // never trust the page: check again here
  if (!url || ctx.mdLinkBusy || win.isDestroyed()) return false;
  ctx.mdLinkBusy = true;
  try {
    const u = new URL(url);
    const mail = u.protocol === 'mailto:';
    // the host always comes first (the long address below can hide it); a Punycode host and a local/loopback target get their own line
    let detail = T(mail ? 'Im E-Mail-Programm öffnen?' : 'Diesen Link im Systembrowser öffnen?') + '\n\n' + T('Adresse') + ': ' + url;
    if (!mail && /xn--/.test(u.hostname)) detail += '\n' + T('Host (ASCII/Punycode)') + ': ' + u.hostname;
    if (!mail && mdHostLocal(u.hostname)) detail += '\n' + T('Achtung: Adresse im lokalen Netz oder auf diesem Rechner (Loopback)');
    const r = await mdLinkAsk(win, { type: 'question', buttons: [T('Öffnen'), T('Abbrechen')], defaultId: 1, cancelId: 1, noLink: true, message: mail ? T('E-Mail an') + ' ' + decodeURIComponent(u.pathname) : T('Link zu') + ' ' + u.hostname, detail });
    if (r.response !== 0) return false;
    if (MD_LINK_TEST) { mdLinkRec.opened.push(url); return true; }
    await shell.openExternal(url);
    return true;
  } catch (e) { return false; }
  finally { ctx.mdLinkBusy = false; }
});
if (MD_LINK_TEST) handle('md-link-test', (ctx, cmd, v) => {
  if (cmd === 'set') { mdLinkRec.answer = v === 1 || v === 2 ? v : 0; mdLinkRec.hold = false; return true; }
  if (cmd === 'hold') { mdLinkRec.hold = true; return true; }
  if (cmd === 'release') { mdLinkRec.hold = false; if (mdLinkRec.release) mdLinkRec.release(); return true; }
  if (cmd === 'reset') { mdLinkRec.dialogs = []; mdLinkRec.opened = []; return true; }
  return { dialogs: mdLinkRec.dialogs, opened: mdLinkRec.opened, busy: ctx.mdLinkBusy };
});
// Drafts: text of a Markdown tab that autosave could not (or may not) write, kept in userData/md-drafts/<sha256 of the path>.json.
// Folder 0700, files 0600, written atomically. The page only names a tab, never a path.
const DRAFT_DIR = () => path.join(app.getPath('userData'), 'md-drafts');
const draftFile = p => path.join(DRAFT_DIR(), crypto.createHash('sha256').update(process.platform === 'win32' ? p.toLowerCase() : p).digest('hex') + '.json');
function draftWrite(d) {
  fs.mkdirSync(DRAFT_DIR(), { recursive: true, mode: 0o700 }); try { fs.chmodSync(DRAFT_DIR(), 0o700); } catch (e) {}
  const f = draftFile(d.p), tmp = f + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(d), { flag: 'wx', mode: 0o600, flush: true }); replaceFile(tmp, f); }
  catch (e) { try { fs.unlinkSync(tmp); } catch (x) {} throw e; }
}
const draftDrop = p => { try { fs.unlinkSync(draftFile(p)); } catch (e) {} };
// a draft file, only if it is one of ours: the name must match the path inside
function draftLoad(f) {
  try {
    if (fs.statSync(f).size > 6 * (MD_MAX + MD_SLACK) + 65536) return null;   // also enough for a Word draft as base64
    const d = JSON.parse(fs.readFileSync(f, 'utf8'));
    // the path is checked before anything touches it: only a normalised local Markdown path
    const p = d && d.p;
    const word = typeof d?.docx === 'string';   // a Word draft: the bytes of the edited document
    const untitled = word && /^untitled:[a-f0-9]{18}$/.test(p);   // a new document that has no file yet
    if (!untitled && (typeof p !== 'string' || !path.isAbsolute(p) || path.resolve(p) !== p || !(word ? DOCX_EXT : MD_EXT).test(p) || (process.platform === 'win32' && (mdWinPathBad(p) || mdWinNameBad(path.basename(p)))))) return null;
    return draftFile(p) === f && (word || !mdTextError(d.text)) ? d : null;
  } catch (e) { return null; }
}
// Recovery: after a start or reload the page asks for one draft after the other. A draft whose restore failed twice
// (tries is counted up before and reset once the page shows the tab) is left alone; opening the file still restores it.
const DRAFT_TRIES = 2;
let draftsSwept = false;   // temp files of a write cut off by a crash go at the first restore
// told once (tries goes past the limit): keep the draft (opening the file restores it) or delete it
async function draftAsk({ win }, d) {
  try { draftWrite({ ...d, tries: DRAFT_TRIES + 1 }); } catch (e) { return; }
  let gone = false; try { fs.statSync(d.p); } catch (e) { gone = e.code === 'ENOENT'; }
  // without the original there is nothing to open: say where the kept draft lies
  const detail = d.p.startsWith('untitled:') ? String(d.name) + '\n\n' + T('Behalten: Der Entwurf bleibt in diesem Ordner liegen:') + '\n' + DRAFT_DIR() : d.p + '\n\n' + (gone ? T('Die Originaldatei gibt es nicht mehr. Behalten: Der Entwurf bleibt in diesem Ordner liegen:') + '\n' + DRAFT_DIR() : T('Behalten: Er wird beim Öffnen der Datei wiederhergestellt.'));
  let r = { response: 0 };
  if (win.isDestroyed()) return;
  if (MD_TEST_DIR) { try { fs.writeFileSync(path.join(MD_TEST_DIR, 'asked.txt'), detail); r.response = +fs.readFileSync(path.join(MD_TEST_DIR, 'ask.txt'), 'utf8'); } catch (e) {} }   // test hook instead of the dialog
  else r = await dialog.showMessageBox(win, { type: 'warning', buttons: [T('Behalten'), T('Löschen')], defaultId: 0, cancelId: 0,
    message: T(d.docx ? 'Ein Word-Entwurf ließ sich zweimal nicht wiederherstellen.' : 'Ein Markdown-Entwurf ließ sich zweimal nicht wiederherstellen.'), detail });
  if (r.response === 1 && draftLoad(draftFile(d.p))?.tries === DRAFT_TRIES + 1) draftDrop(d.p);   // not if it was opened or rewritten meanwhile
}
handle('md-restore', async (ctx, id) => {
  const { DOCS, MDS, draftsSeen } = ctx;
  let names = []; try { names = fs.readdirSync(DRAFT_DIR()).sort(); } catch (e) {}
  if (!draftsSwept) { draftsSwept = true; for (const n of names) if (n.endsWith('.tmp')) try { fs.unlinkSync(path.join(DRAFT_DIR(), n)); } catch (e) {} }
  names = names.filter(n => n.endsWith('.json'));
  for (const n of names) {
    if (draftsSeen.has(n)) continue; draftsSeen.add(n);
    const d = draftLoad(path.join(DRAFT_DIR(), n)); if (!d) continue;
    if ([...CTX.values()].some(x => x !== ctx && [...x.MDS.values()].some(m => draftKey(m) === d.p || samePath(m.p, d.p)))) continue;   // open in another window: its draft, no try counted
    if (d.tries >= DRAFT_TRIES) { if (d.tries === DRAFT_TRIES) draftAsk(ctx, d); continue; }
    try { draftWrite({ ...d, tries: (d.tries | 0) + 1 }); } catch (e) { continue; }
    if (d.p.startsWith('untitled:')) {
      const w = typeof id === 'string' && TAB_RX.test(id) && id !== ctx.activeTab && !DOCS.has(id) && !MDS.has(id) && docxDraft(d); if (!w) return { skip: true };
      const name = path.basename(String(d.name || T('Neues Dokument') + '.docx'));
      const nk = /^[a-f0-9]{20}$/.test(d.nk) ? d.nk : undefined;   // saved before: the notes went to that file's key
      MDS.set(id, { p: null, ro: true, name, key: d.p, nk });
      return { ok: true, key: nk || d.p, name, fmt: 'docx', untitled: true, ...w };
    }
    let gone = false; try { fs.statSync(d.p); } catch (e) { gone = e.code === 'ENOENT'; }
    let unreadable = false;
    const word = !!d.docx;
    if (!gone) { const r = await mdOpen(ctx, id, d.p, word ? 'docx' : undefined); if (r && r.ok) return r; if (!r || !['nul', 'utf8', 'size', 'read', 'docx-old', 'docx-bad', 'docx-macro', 'docx-limit'].includes(r.error)) return { skip: true }; unreadable = true; }
    // the original is gone or cannot be read: show the draft anyway (unreadable: no signature, so a manual save always asks)
    if (typeof id !== 'string' || !TAB_RX.test(id) || id === ctx.activeTab || DOCS.has(id) || MDS.has(id) || mdClash(ctx, d.p, id) || !(word ? DOCX_EXT : MD_EXT).test(d.p)) return { skip: true };
    if (word) {
      const w = docxDraft(d); if (!w) return { skip: true };
      MDS.set(id, { p: d.p, ro: true, sig: null, draftSig: d.sig });
      return { ok: true, key: pathKey(d.p), name: path.basename(d.p), fmt: 'docx', ...w, ...(unreadable ? { unreadable: true } : { missing: true }) };
    }
    const bom = d.bom === true, eol = d.eol === 'crlf' ? 'crlf' : 'lf', mixed = d.mixed === true;
    MDS.set(id, { p: d.p, bom, eol, mixed, sig: unreadable ? null : d.sig });
    return { ok: true, key: pathKey(d.p), name: path.basename(d.p), text: '', bom, eol, mixed, readOnly: false, draft: d.text, ...(unreadable ? { unreadable: true } : { missing: true }) };
  }
  return null;
});
listen('md-draft-shown', (ctx, id) => { const m = ctx.MDS.get(id); const d = m && draftLoad(draftFile(draftKey(m))); if (d) try { draftWrite({ ...d, tries: 0 }); } catch (e) {} });
// the same limits as md-save
const mdTextError = text => typeof text !== 'string' ? 'arg' : text.length > MD_MAX + MD_SLACK || Buffer.byteLength(text) > MD_MAX + MD_SLACK ? 'size'
  : text.includes('\0') ? 'nul' : typeof text.isWellFormed === 'function' && !text.isWellFormed() ? 'utf8' : null;
handle('md-draft', (ctx, id, text) => {
  const m = typeof id === 'string' && TAB_RX.test(id) ? ctx.MDS.get(id) : null;
  if (!m) return { error: 'tab' };
  if (m.ro) return { error: 'ro' };
  const bad = mdTextError(text); if (bad) return { error: bad };
  if (ctx.draftsClosed) return { error: 'closed' };
  try { draftWrite({ p: m.p, sig: m.sig, bom: m.bom, eol: m.eol, mixed: m.mixed, t: Date.now(), text, tries: 0 }); } catch (e) { return { error: 'write' }; }
  return { ok: true };
});
// Recovery of an edited Word document: the page sends the bytes after a pause in typing; the .docx itself is never written.
// Only what passes the checks for editing is kept, so that it can be given back to the editor.
handle('docx-draft', (ctx, id, data) => {
  const m = docxTab(ctx, id); if (!m) return { error: 'tab' };
  if (!(data instanceof Uint8Array)) return { error: 'arg' };
  if (ctx.draftsClosed) return { error: 'closed' };
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buf.length > DOCX_DRAFT_MAX || !checkDocxForEdit(buf).ok) return { error: 'size' };   // the older draft stays: the page says that newer changes are not kept
  try { draftWrite({ p: draftKey(m), ...(m.p ? { sig: m.draftSig || m.sig } : { name: m.name, nk: m.nk }), t: Date.now(), docx: buf.toString('base64'), tries: 0 }); } catch (e) { return { error: 'write' }; }
  return { ok: true };
});
// where the draft of a tab lives: its file, or the key of a new document
const draftKey = m => m.p || m.key;
// New empty Word document: an untitled tab without a file, saved through docx-copy ("save as")
handle('docx-new', (ctx, id) => {
  const { DOCS, MDS } = ctx;
  if (typeof id !== 'string' || !TAB_RX.test(id) || id === ctx.activeTab || DOCS.has(id) || MDS.has(id)) return { error: 'tab' };
  if (MDS.size >= 200) return { error: 'tabs' };
  if ([...MDS.values()].filter(m => m.ro).length >= DOCX_MAX_TABS) return { error: 'docx-tabs' };
  const buf = blankDocx(), r = readDocx(buf); if (!r.ok) return { error: 'docx-' + r.error };
  const name = T('Neues Dokument') + '.docx';
  const key = 'untitled:' + crypto.randomBytes(9).toString('hex');
  MDS.set(id, { p: null, ro: true, name, key });
  return { ok: true, key, name, fmt: 'docx', untitled: true, parts: r.parts, images: r.images, seed: new Uint8Array(buf) };
});
// a Word draft for the page: checked again, with the parts of the draft for the simple reader; null = no usable draft
function docxDraft(d) {
  if (!d || typeof d.docx !== 'string') return null;
  const buf = Buffer.from(d.docx, 'base64'), r = checkDocxForEdit(buf);
  return r.ok ? { parts: r.parts, images: r.images, draft: new Uint8Array(buf), big: r.cost > DOCX_MAX_VIEW_COST } : null;
}
// recovered text discarded: the tab now shows the file as it was read, so that is what a save compares with; undo: the state the draft was based on
listen('md-draft-base', (ctx, id, discarded) => { const m = ctx.MDS.get(id); if (m && m.sigs) m.sig = discarded === true ? m.sigs.file : m.sigs.draft; });
listen('md-draft-drop', (ctx, id) => { const m = ctx.MDS.get(id); if (m && !m.keepDraft) draftDrop(draftKey(m)); });
// the editor of this tab crashed: its draft is all that is left of the changes, closing without saving does not remove it
listen('md-draft-keep', (ctx, id) => { const m = ctx.MDS.get(id); if (m) m.keepDraft = true; });
// state of the file when it was read or last written by us: a save over a file that changed meanwhile (other program, sync client) asks first
const mdSig = st => ({ mt: st.mtimeMs, sz: st.size, ino: st.ino });
const mdSigSame = (a, b) => !!a && !!b && a.mt === b.mt && a.sz === b.sz && a.ino === b.ino;
const mdStatSig = f => { try { return mdSig(fs.statSync(f)); } catch (e) { return null; } };
// The check before a save: any stat error but "not there" throws, the save failed and nothing is known about the file.
const sigOrGone = f => { try { return mdSig(fs.statSync(f)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
// PDF: the signature when Layr last read or wrote the file belongs to the tab (curSig of its window, parked in DOCS). A different file on disk was changed
// by another program and is never overwritten without asking. A deleted file is simply written again, as a manual md-save does.
const changedOutside = (f, sig) => { const now = sigOrGone(f); return !!now && !mdSigSame(sig, now); };
// Word documents (.docx) open as read-only tabs: same path checks, the parts come from docx.js. A .docx is accepted only with kind 'docx', and that kind only takes .docx.
handle('md-open', docOpen);
// a file handed over by the start of the program (file manager, second start): the page has only its ticket, never the path
handle('md-open-ticket', (ctx, id, t) => {
  const k = typeof t === 'string' ? ctx.TICKETS.get(t) : null; if (!k || !k.doc) return !k && t && t === ctx.expired ? { gone: true } : null; ctx.TICKETS.delete(t);
  const kind = MD_EXT.test(k.p) ? undefined : 'docx';
  return ctx.moveIn && ctx.moveIn.t === t ? docMoveIn(ctx, id, kind) : docOpen(ctx, id, k.p, kind);
});
async function docOpen(ctx, id, p, kind) {
  if (kind !== 'docx') return mdOpen(ctx, id, p, kind);
  if (ctx.docxBusy) return { error: 'busy' };   // per window: an open dialog of one window does not block another
  ctx.docxBusy = true;
  try { return await mdOpen(ctx, id, p, kind); } finally { ctx.docxBusy = false; }
}
// Reads a regular file of at most max bytes: { buf, sig } or { error }
function readPlain(p, ext, max) {
  let fd = -1;   // one descriptor for check and read (no gap between stat and read); O_NONBLOCK so a FIFO cannot hang the open
  try { fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd); if (!st.isFile()) return { error: 'read' }; if (st.size > max) return { error: 'size' };
    if (!mdFdMatches(st, p, ext, process.platform === 'win32')) return { error: 'path' };   // a link was re-pointed since the checks above
    const tmp = Buffer.allocUnsafe(max + 1); let got = 0;   // the file may have grown since fstat: read at most max + 1 bytes, more means too big
    while (got < tmp.length) { const n = fs.readSync(fd, tmp, got, tmp.length - got, null); if (n === 0) break; got += n; }
    return got > max ? { error: 'size' } : { buf: tmp.subarray(0, got), sig: mdSig(st) }; } catch (e) { return { error: 'read' }; }
  finally { if (fd >= 0) { try { fs.closeSync(fd); } catch (e) {} } }
}
async function mdOpen(ctx, id, p, kind) {
  const { win, DOCS, MDS } = ctx, gen = ctx.mdGen;
  if (typeof id !== 'string' || !TAB_RX.test(id) || id === ctx.activeTab || DOCS.has(id)) return { error: 'tab' };
  if (p !== null && p !== undefined && (typeof p !== 'string' || !path.isAbsolute(p))) return { error: 'path' };
  if (kind !== undefined && kind !== 'docx') return { error: 'arg' };
  if (!MDS.has(id) && MDS.size >= 200) return { error: 'tabs' };
  if (p === null || p === undefined) {
    if (MD_TEST_DIR) { while (fs.existsSync(path.join(MD_TEST_DIR, 'hold'))) await new Promise(r => setTimeout(r, 50)); p = mdTestPick(); }
    else { const r = await dialog.showOpenDialog(win, { defaultPath: ctx.lastDir, filters: [kind === 'docx' ? { name: T('Word-Dokument'), extensions: ['docx'] } : { name: T('Markdown-Text'), extensions: ['md', 'markdown'] }], properties: ['openFile'] }); p = r.canceled || !r.filePaths[0] ? null : r.filePaths[0]; }
    if (!p) return null;
  }
  if (process.platform === 'win32' && mdWinPathBad(p)) return { error: /^[\\/]{2}/.test(p) ? 'unc' : 'name' };   // UNC, \\?\ and alternate data streams: only plain local paths
  p = path.resolve(p);
  const docx = kind === 'docx', ext = docx ? DOCX_EXT : MD_EXT, max = docx ? DOCX_MAX_FILE : MD_MAX, tooBig = docx ? 'docx-limit' : 'size';
  if (!ext.test(p)) return { error: 'ext' };
  if (process.platform === 'win32' && (mdWinPathBad(p) || mdWinNameBad(path.basename(p)))) return { error: 'name' };
  try { if (fs.lstatSync(p).isSymbolicLink() && !ext.test(fs.realpathSync(p))) return { error: 'ext' }; } catch (e) { return { error: 'read' }; }   // a link must not lead to some other kind of file
  let buf;
  const dup = mdClash(ctx, p, id); if (dup) { showHolder(ctx, p); return { dup }; }
  if (docx && !MDS.get(id)?.ro && [...MDS.values()].filter(m => m.ro).length >= DOCX_MAX_TABS) return { error: 'docx-tabs' };
  const got = readPlain(p, ext, max); if (got.error) return { error: got.error === 'size' ? tooBig : got.error };
  buf = got.buf; let sig = got.sig;
  const stale = () => gen !== ctx.mdGen || id === ctx.activeTab || DOCS.has(id) || mdClash(ctx, p, id);   // the page was reloaded / a tab closed while the dialog was open
  if (docx) {
    const r = readDocx(buf); if (!r.ok) return { error: 'docx-' + r.error };
    if (stale()) return { error: 'tab' };
    const d = draftLoad(draftFile(p)), w = docxDraft(d);
    MDS.set(id, { p, ro: true, sig, draftSig: w ? d.sig : undefined });   // draftSig: the state of the file the recovered changes are based on
    return { ok: true, key: pathKey(p), name: path.basename(p), fmt: 'docx', parts: r.parts, images: r.images, ...w, ...(w && d.sig && !mdSigSame(d.sig, sig) ? { changed: true } : {}) };   // unsaved changes from an earlier run win
  }
  if (buf.includes(0)) return { error: 'nul' };
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  let text; try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? buf.subarray(3) : buf); } catch (e) { return { error: 'utf8' }; }
  let crlf = 0, lf = 0, cr = 0;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); if (c === 13) { if (text.charCodeAt(i + 1) === 10) { crlf++; i++; } else cr++; } else if (c === 10) lf++; }
  if (crlf || cr) text = text.replace(/\r\n?/g, '\n');
  const eol = crlf > lf + cr ? 'crlf' : 'lf';
  const mixed = (crlf > 0 && lf > 0) || cr > 0;   // a lone CR (old Mac) is always rewritten on save, so it counts as mixed even when it is the only style
  if (stale()) return { error: 'tab' };
  // unsaved text from an earlier run: it comes with the signature it was based on, so a later save notices a changed file
  // sigs: signature of the file as read now and of the draft, for "discard" and "undo" (md-draft-base)
  let draft, sigs; const d = draftLoad(draftFile(p));
  if (d) { if (d.text === text) draftDrop(p); else { draft = d.text; sigs = { file: sig, draft: d.sig }; sig = d.sig; } }
  MDS.set(id, { p, bom, eol, mixed, sig, sigs });
  return { ok: true, key: pathKey(p), name: path.basename(p), text, bom, eol, mixed, readOnly: isReadOnly(p), ...(draft === undefined ? {} : { draft }) };
}
// Editing a Word document (3.12): the page gets the bytes of the file its tab was opened from, after the checks for the whole package.
const docxTab = (ctx, id) => { const m = typeof id === 'string' && TAB_RX.test(id) ? ctx.MDS.get(id) : null; return m && m.ro ? m : null; };
// view: for the pages of the reading view, which have a lower limit than editing
handle('docx-edit', (ctx, id, view) => {
  const m = docxTab(ctx, id); if (!m) return { error: 'tab' };
  const got = readPlain(m.p, DOCX_EXT, DOCX_MAX_FILE);
  if (got.error) return { error: got.error === 'size' ? 'docx-limit' : got.error };
  if (!mdSigSame(got.sig, m.sig)) return { error: 'docx-changed' };   // the reading view shows an older state
  const r = checkDocxForEdit(got.buf);
  if (!r.ok) return { error: 'docx-edit-' + r.error };
  return view === true && r.cost > DOCX_MAX_VIEW_COST ? { error: 'docx-view-limit' } : { ok: true, data: new Uint8Array(got.buf) };
});
// The edited document for the reading view: same reader and limits as for a file
handle('docx-parts', (ctx, id, data) => {
  if (!docxTab(ctx, id)) return { error: 'tab' };
  if (!(data instanceof Uint8Array)) return { error: 'arg' };
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength), r = readDocx(buf);
  if (!r.ok) return { error: 'docx-' + r.error };
  const c = checkDocxForEdit(buf), big = c.ok ? c.cost > DOCX_MAX_VIEW_COST : c.error === 'limit';   // too large for pages in the reading view
  return { ok: true, parts: r.parts, images: r.images, big };
});
// "Save a copy": the only way a .docx is ever written. The place always comes from the system dialog; the original and every open file are refused.
handle('docx-copy', async (ctx, id, data) => {
  const { win, MDS } = ctx, m = docxTab(ctx, id);
  if (!m) return { error: 'tab' };
  if (!(data instanceof Uint8Array)) return { error: 'arg' };
  const buf = Buffer.from(data);
  if (buf.length > DOCX_MAX_FILE) return { error: 'docx-copy-size' };
  const back = readDocx(buf); if (!back.ok) return { error: back.error === 'limit' ? 'docx-copy-size' : 'write' };   // never write what Layr could not open again
  if (ctx.docxBusy) return { error: 'busy' };
  ctx.docxBusy = true;
  try {
    const name = m.p ? path.basename(m.p).replace(DOCX_EXT, '') + T(' - Kopie') + '.docx' : m.name;
    let target;
    if (MD_TEST_DIR) { while (fs.existsSync(path.join(MD_TEST_DIR, 'hold'))) await new Promise(r => setTimeout(r, 50)); target = mdTestPick(); }
    else { const r = await dialog.showSaveDialog(win, { title: T(m.p ? 'Kopie speichern' : 'Speichern unter'), defaultPath: m.p ? path.join(path.dirname(m.p), name) : m.out || path.join(ctx.lastDir, name), filters: [{ name: T('Word-Dokument'), extensions: ['docx'] }], properties: ['showOverwriteConfirmation', 'createDirectory'] }); target = r.canceled || !r.filePath ? null : r.filePath; }
    if (!target) return null;
    target = path.resolve(target);
    const appended = !DOCX_EXT.test(target); if (appended) target += '.docx';
    if (process.platform === 'win32' && mdWinNameBad(path.basename(target))) return { error: 'name' };
    const refuse = () => MDS.get(id) !== m ? { error: 'tab' } : samePath(target, m.p) || sameFile(target, m.p) ? { error: 'docx-original' } : mdClash(ctx, target, id) || dupOf(ctx, target) ? { error: 'dup' }
      : !DOCX_EXT.test(realOf(target) || target) || isReadOnly(target) ? { error: 'write' } : null;
    let no = refuse(); if (no) return no;
    // the system dialog only asks for the name as typed
    if (appended && !MD_TEST_DIR && fs.existsSync(target) && (await dialog.showMessageBox(win, { type: 'warning', buttons: [T('Überschreiben'), T('Abbrechen')], defaultId: 1, cancelId: 1, message: T('Die Datei existiert bereits. Überschreiben?') })).response !== 0) return null;
    no = refuse(); if (no) return no;
    try { writeSafe(target, buf, false, () => !refuse(), true); } catch (e) { return { error: 'write' }; }
    m.keepDraft = false;   // the changes are in a file now
    if (!m.p) { m.out = target; m.name = path.basename(target); ctx.lastDir = path.dirname(target); m.nk = pathKey(target); }
    return { ok: true, name: path.basename(target), ...(m.p ? {} : { key: m.nk }) };
  } finally { ctx.docxBusy = false; }
});
// Line endings on save: the page only gets LF text, the per-line original endings of a file with mixed endings cannot be rebuilt.
// So the whole file is written in the majority style recorded at open (eol) and the answer carries normalized:true when the file was mixed
// (the page should not write back an unchanged document; that is the UI's job). After a successful save the file is uniform, so the tab is no longer mixed.
// auto = autosave: never a dialog; anything that would need one (or a question to the user) is answered instead and nothing is written.
handle('md-save', async (ctx, id, text, saveAs, auto) => {
  const { win, MDS } = ctx;
  if (typeof id !== 'string' || !TAB_RX.test(id) || !MDS.has(id)) return { error: 'tab' };
  if (ctx.moveIn && ctx.moveIn.tab === id) return { error: 'tab' };   // moved tab: the old window still owns it until md-moved
  if (MDS.get(id).ro) return { error: 'ro' };   // Word documents are read only: no dialog, no write
  if (typeof text !== 'string' || typeof saveAs !== 'boolean' || (auto !== undefined && typeof auto !== 'boolean') || (auto && saveAs)) return { error: 'arg' };
  if (text.length > MD_MAX + MD_SLACK) return { error: 'size' };
  if (text.includes('\0')) return { error: 'nul' };
  if (typeof text.isWellFormed === 'function' && !text.isWellFormed()) return { error: 'utf8' };
  const m = MDS.get(id);
  let body = text.replace(/\r\n?/g, '\n'); if (m.eol === 'crlf') body = body.replace(/\n/g, '\r\n');
  const buf = Buffer.concat([m.bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(body, 'utf8')]);
  if (buf.length > MD_MAX + MD_SLACK) return { error: 'size' };
  let target = m.p, appended = false;
  if (saveAs) {
    if (MD_TEST_DIR) target = mdTestPick();
    else { const r = await dialog.showSaveDialog(win, { title: T('Speichern unter'), defaultPath: m.p, filters: [{ name: T('Markdown-Text'), extensions: ['md', 'markdown'] }], properties: ['showOverwriteConfirmation', 'createDirectory'] }); target = r.canceled || !r.filePath ? null : r.filePath; }
    if (!target) return null;
    target = path.resolve(target);
    if (/\.pdf$/i.test(target) || DOCX_EXT.test(target)) return { error: 'ext' };
    appended = !MD_EXT.test(target); if (appended) target += '.md';
    if (process.platform === 'win32' && mdWinNameBad(path.basename(target))) return { error: 'name' };
    if (MDS.get(id) !== m) return { error: 'tab' };   // the tab was closed while the dialog was open
  }
  if (!MD_EXT.test(realOf(target) || target)) return { error: 'ext' };   // writeSafe follows a link: only ever write into a Markdown file
  if (mdClash(ctx, target, id)) return { error: 'dup' };
  if (isReadOnly(target)) return { ro: path.basename(target) };
  if (auto) {
    if (m.mixed) return { mixed: true };
    try { if (!mdSigSame(m.sig, sigOrGone(target))) return { changed: true }; } catch (e) { return { error: 'write' }; }   // changed by another program, or gone
  }
  if (appended && !MD_TEST_DIR && fs.existsSync(target) && (await dialog.showMessageBox(win, { type: 'warning', buttons: [T('Überschreiben'), T('Abbrechen')], defaultId: 1, cancelId: 1, message: T('Die Datei existiert bereits. Überschreiben?') })).response !== 0) return null;
  const inPlace = samePath(target, m.p);
  let sig = m.sig;   // what the file must still look like when it is replaced; after a question: what it looked like when asked
  // right before every replace attempt: the temp file is written by then (that takes a while for a large text), and Windows may retry a locked file
  const check = () => { const race = MD_TEST_DIR && path.join(MD_TEST_DIR, 'race'); if (race && fs.existsSync(race)) { fs.rmSync(race); fs.writeFileSync(target, 'raced\n'); }   // test hook: another program writes now
    return auto ? mdSigSame(sig, sigOrGone(target)) : !inPlace || !changedOutside(target, sig); };
  for (;;) {
    let changed; try { changed = !auto && inPlace && changedOutside(target, sig); } catch (e) { return { error: 'write' }; }
    if (changed) {
      sig = mdStatSig(target);
      if ((await mdLinkAsk(win, { type: 'warning', buttons: [T('Überschreiben'), T('Abbrechen')], defaultId: 1, cancelId: 1, noLink: true, message: T('Datei wurde extern geändert – überschreiben?'), detail: path.basename(target) })).response !== 0) return null;
    }
    if (MDS.get(id) !== m) return { error: 'tab' };   // re-check right before writing: the overwrite dialog above was awaited (tab closed, or the path taken meanwhile)
    if (mdClash(ctx, target, id)) return { error: 'dup' };
    if (auto && ctx.closeAsk) return { later: true };
    try { writeSafe(target, buf, false, check); break; } catch (e) { if (e.code !== 'CHANGED') return { error: 'write' }; if (auto) return { changed: true }; }   // changed meanwhile: ask again
  }
  draftDrop(m.p); draftDrop(target);
  if (MDS.get(id) === m) MDS.set(id, { ...m, p: target, mixed: false, sig: mdStatSig(target), sigs: undefined });
  const done = { ok: true, key: pathKey(target), name: path.basename(target) };
  return m.mixed ? { ...done, normalized: true } : done;
});

// 3.5: Exportieren (Bilder, ZIP, kleinere PDF-Kopie). Ändert nie die geöffnete Datei; der Ort kommt immer aus dem Dialog des Systems.
// Nur bekannte Dateiarten anhand der ersten Bytes, die Endung passt immer dazu.
const EXPORT_KINDS = { pdf: ['PDF', 'pdf'], png: ['PNG-Bild', 'png'], jpg: ['JPEG-Bild', 'jpg'], zip: ['ZIP-Archiv', 'zip'], csv: ['CSV-Tabelle', 'csv'], md: ['Markdown-Text', 'md'] };
const exportKind = (d, name) => {
  if (!(d instanceof Uint8Array) || d.length < 8 || d.length > 2e9) return null;
  // Text (Lernkarten als CSV, Notizen als Markdown): nur mit passender Endung, ohne Nullbytes, gültiges UTF-8
  const tx = /\.(csv|md)$/i.exec(String(name || ''));
  if (tx) { if (d.length > 5e7 || d.includes(0)) return null; try { new TextDecoder('utf-8', { fatal: true }).decode(d); } catch (e) { return null; } return tx[1].toLowerCase(); }
  if (isPdfBytes(d)) return 'pdf';
  if (d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47 && d[4] === 0x0d && d[5] === 0x0a && d[6] === 0x1a && d[7] === 0x0a) return 'png';
  if (d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff) return 'jpg';
  if (d[0] === 0x50 && d[1] === 0x4b && d[2] === 0x03 && d[3] === 0x04) return 'zip';
  return null;
};
// null: nothing written (not an export kind, dialog cancelled); false: the target is an open file
async function exportSave(ctx, name, data, testPick) {
  const { win } = ctx;
  const kind = exportKind(data, name); if (!kind) return null;
  const [label, ext] = EXPORT_KINDS[kind];
  let b = path.basename(String(name || '').replace(/\\/g, '/')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^[.\s]+/, '').trim().slice(0, 200);
  b = b.replace(/\.(pdf|png|jpe?g|zip|csv|md)$/i, ''); if (!b) b = 'Export';
  const r = testPick ? { filePath: mdTestPick() } : await dialog.showSaveDialog(win, { title: T('Exportieren'), defaultPath: path.join(ctx.lastDir, b + '.' + ext), filters: [{ name: T(label), extensions: [ext] }], properties: ['showOverwriteConfirmation', 'createDirectory'] });
  if (r.canceled || !r.filePath) return null;
  let target = path.resolve(r.filePath); if (path.extname(target).toLowerCase() !== '.' + ext && !(ext === 'jpg' && /\.jpe?g$/i.test(target))) target += '.' + ext;
  // nie eine geöffnete Datei überschreiben (auch nicht die eines anderen Tabs)
  const open = [...CTX.values()].flatMap(x => [x.savedPath, x.currentFile, x.initialFile, ...[...x.DOCS.values()].flatMap(d => [d.c, d.s]), ...[...x.MDS.values()].map(m => m.p)]).filter(Boolean);
  if (open.some(p => samePath(p, target))) return false;
  writeSafe(target, data); ctx.lastDir = path.dirname(target);
  return target;
}
handle('export', async (ctx, name, data) => { const t = await exportSave(ctx, name, data, WIN_TEST && MD_TEST_DIR); return t ? path.basename(t) : null; });
// Word tab as PDF: the page has put copies of its sheets into the print view, Chromium prints that view (nothing is loaded),
// the place comes from the save dialog. The new file is then opened like one handed over by a second start.
handle('docx-pdf', async (ctx, id) => {
  const m = docxTab(ctx, id); if (!m) return { error: 'tab' };
  if (ctx.pdfBusy) return { error: 'busy' };
  ctx.pdfBusy = true;
  try {
    const data = await ctx.win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
    const t = await exportSave(ctx, path.basename(m.p || m.name).replace(DOCX_EXT, '') + '.pdf', data, MD_TEST_DIR);
    if (t === false) return { error: 'dup' };
    if (!t) return null;
    ctx.opens.push(t);
    return { ok: true, name: path.basename(t) };
  } catch (e) { return { error: 'write' }; }
  finally { ctx.pdfBusy = false; }
});
// Speichern aktualisiert die geöffnete Datei selbst (wie bei Word). Die unbeschriftete Fassung steckt als
// Anhang in der PDF, Layr kann beim nächsten Öffnen also alles weiter bearbeiten oder wieder entfernen.
// Erst in eine zufällig benannte, exklusiv angelegte Hilfsdatei schreiben (folgt keinem Symlink), dann ersetzen.
// Existing file without write permission (mode bits also catch root and the Windows read-only flag)
function isReadOnly(p) {
  try { if (!(fs.statSync(p).mode & 0o200)) return true; fs.accessSync(p, fs.constants.W_OK); return false; }
  catch (e) { return e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS'; }
}
function writeSafe(t, data, noReplace, check, docxCopy) {   // check(): runs right before every replace attempt, false = leave the file (CHANGED); docxCopy: only docx-copy may write a Word file
  if (!noReplace) { try { t = fs.realpathSync(t); } catch (e) {} }   // save through a symlink: replace the target, keep the link
  if (DOCX_EXT.test(t) !== !!docxCopy) throw new Error(T('Word-Dateien werden nie überschrieben.'));   // every save and export goes through here
  const dir = path.dirname(t), tmp = path.join(dir, `.${path.basename(t).slice(0, 40)}.${crypto.randomBytes(8).toString('hex')}.layr-tmp`);   // a long name plus the suffix would pass the 255 limit
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try { let off = 0; while (off < data.length) off += fs.writeSync(fd, data, off, data.length - off); fs.fsyncSync(fd); }
  catch (e) { try { fs.closeSync(fd); } catch (x) {} try { fs.unlinkSync(tmp); } catch (x) {} throw e; }
  fs.closeSync(fd);
  try {
    let mode = 0o666 & ~process.umask(); try { mode = fs.statSync(t).mode & 0o777; } catch (e) {}
    try { fs.chmodSync(tmp, mode); } catch (e) {}
    if (noReplace) {
      let linked = false;
      try { fs.linkSync(tmp, t); linked = true; } catch (e) { if (e.code === 'EEXIST') throw e; }
      if (linked) { try { fs.unlinkSync(tmp); } catch (e) {} return; }   // the file is in place; a left-over temp file is no failure
      if (fs.existsSync(t)) { const er = new Error('exists'); er.code = 'EEXIST'; throw er; }
    }
    replaceFile(tmp, t, { check });
  } catch (e) { try { fs.unlinkSync(tmp); } catch (x) {} if (e.code === 'LOCKED') throw new Error(T('Die Datei ist in einem anderen Programm geöffnet.')); if (e.code === 'DENIED') throw new Error(T('Die Datei ist gesperrt oder es fehlt der Zugriff.')); throw e; }
}
// Fehlersuche-Protokoll nur mit LAYR_DEBUG=1 und nur im privaten Programmordner (es enthält gedrückte Tasten)
listen('log', (_e, t) => { if (process.env.LAYR_DEBUG !== '1') return; try { fs.writeFileSync(path.join(app.getPath('userData'), 'debug-log.txt'), `${app.getVersion()}\n${t}`); } catch (e) {} });
listen('new-doc', ctx => { ctx.savedPath = null; ctx.currentFile = null; ctx.curSig = null; });
handle('autosave', (ctx, name, data, fresh, tab) => {
  if (!isPdfBytes(data) || otherTab(ctx, tab)) return null;
  if (ctx.closeAsk || unconfirmed(ctx)) return { later: true };
  const known = ctx.savedPath || (fresh ? null : ctx.currentFile);   // a new document never takes over the file that was last opened
  if (known) {
    if (dupOf(ctx, known)) return null;
    if (isReadOnly(known)) return { ro: path.basename(known) };
    const ext = () => { const first = !(ctx.curSig && ctx.curSig.told); ctx.curSig = { ...ctx.curSig, told: true }; return { ext: path.basename(known), first }; };   // the page shows one notice
    if (changedOutside(known, ctx.curSig)) return ext();
    try { writeSafe(known, data, false, () => !changedOutside(known, ctx.curSig)); } catch (e) { if (e.code === 'CHANGED') return ext(); throw e; }
    ctx.curSig = mdStatSig(known); ctx.savedPath = known; addRecent(known); return path.basename(known);
  }
  // neues Blatt: im zuletzt benutzten Ordner unter einem freien Namen anlegen, nie eine vorhandene Datei ersetzen
  const dir = path.resolve(ctx.lastDir), b = safeBase(name).replace(/\.pdf$/i, '');
  for (let n = 1; n < 1000; n++) {
    const t = path.join(dir, n === 1 ? b + '.pdf' : `${b} (${n}).pdf`); if (path.dirname(t) !== dir || fs.existsSync(t) || dupOf(ctx, t)) continue;
    try { writeSafe(t, data, true); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    ctx.curSig = mdStatSig(t); ctx.savedPath = t; addRecent(t); return path.basename(t);
  }
  return null;
});
handle('recent-list', () => {
  const r = recentLoad();
  return { on: r.on, items: r.items.map(x => ({ path: x.p, name: path.basename(x.p), dir: path.dirname(x.p), t: x.t, exists: fs.existsSync(x.p) })) };
});
// Öffnet nur Dateien, die wirklich in der Liste stehen
handle('recent-open', (ctx, p) => {
  const r = recentLoad(); if (typeof p !== 'string' || !r.items.some(x => x.p === p)) return null;
  try { if (!fs.statSync(p).isFile()) return null; const dup = dupOf(ctx, p); if (dup) { showHolder(ctx, p); addRecent(path.resolve(p)); return { dup }; } return readPdf(ctx, p); } catch (e) { return null; }
});
listen('recent-remove', (_e, p) => { const r = recentLoad(); r.items = r.items.filter(x => x.p !== p); recentSave(); });
listen('recent-clear', () => { const r = recentLoad(); r.items = []; recentSave(); try { app.clearRecentDocuments(); } catch (e) {} });
listen('recent-enable', (_e, on) => { const r = recentLoad(); r.on = !!on; if (!r.on) { r.items = []; try { app.clearRecentDocuments(); } catch (e) {} } recentSave(); });

function askRenderer({ win }, code, ms) {
  return Promise.race([win.webContents.executeJavaScript(code).catch(() => null), new Promise(r => setTimeout(() => r(null), ms))]);
}
const CLOSE_HANG_TEST = !app.isPackaged && process.env.LAYR_CLOSE_HANG_TEST === '1';
function holdOpens(ctx, on) { const { win, opens } = ctx; ctx.held = on; opens.hold(on); if (!win.isDestroyed()) win.webContents.send('close-ask', on); }
// the window stays open after all: autosave and waiting files go on
function releaseClose(ctx) { if (!ctx.closeAsk && !ctx.held) return; ctx.closeAsk = false; holdOpens(ctx, false); }
// null: the page hangs or is gone (crashed twice)
const pageState = (ctx, ms = 1500) => ctx.dead ? null : askRenderer(ctx, CLOSE_HANG_TEST ? 'new Promise(() => {})' : '(window.__wbState ? window.__wbState() : { dirty: false })', CLOSE_HANG_TEST ? 300 : ms);
// test hook (unpackaged only): <LAYR_MD_TEST_DIR>/close.txt holds the answer of this dialog, optionally followed by a delay in ms; close-asked.txt gets its buttons
async function closeDialog(win, o) {
  if (MD_TEST_DIR) { try { const [r, ms] = fs.readFileSync(path.join(MD_TEST_DIR, 'close.txt'), 'utf8').trim().split(' '); fs.writeFileSync(path.join(MD_TEST_DIR, 'close-asked.txt'), o.buttons.join('|')); await new Promise(res => setTimeout(res, +ms || 0)); return +r; } catch (e) {} }
  return (await dialog.showMessageBox(win, o)).response;
}
// asks the user if needed; null = keep the window open. Nothing is thrown away here, that happens in finishClose.
async function confirmClose(ctx) {
  const { win } = ctx;
  // No answer (timeout/failure) must never count as "clean": ask the user instead of closing silently (S2-06).
  // CLOSE_HANG_TEST (unpackaged only) simulates a renderer that does not answer.
  let st = await pageState(ctx) || await pageState(ctx, 5000);   // busy with a large file is not dead: ask once more and wait longer
  if (st && !st.dirty) return { discard: false };
  ctx.closeAsk = true; holdOpens(ctx, true);   // a second start must not add a tab under the question
  // A page that hangs or crashed can neither save nor say what is unsaved: only close or cancel, and closing throws no draft away
  if (!st) {
    if ((await closeDialog(win, { type: 'warning', buttons: [T('Schließen'), T('Abbrechen')], defaultId: 1, cancelId: 1, noLink: true,
    message: T('Dieses Fenster antwortet nicht.'), detail: T('Beim Schließen können die letzten Änderungen verloren gehen. Bereits gesicherte Entwürfe bleiben erhalten.') })) !== 0) return null;
    st = await pageState(ctx);   // it may have come back while the question was open
    if (!st) return { discard: false, noAnswer: true };
    if (!st.dirty) return { discard: false };
  }
  const c = await closeDialog(win, { type: 'question', buttons: [T('Speichern'), T('Nicht speichern'), T('Abbrechen')], defaultId: 0, cancelId: 2,
    message: T('Änderungen speichern?'), detail: T('Es gibt ungespeicherte Änderungen.') });
  if (c === 2) return null;
  if (c === 1) return { discard: true, rev: st.rev };   // rev: what the user agreed to throw away
  ctx.closeAsk = false;
  return (await askRenderer(ctx, 'window.__wbSaveForClose()', 120000)) ? { discard: false } : null;
}
// false = the page changed since the answer, or did not confirm the discard in time: nothing was thrown away, ask again
async function finishClose(ctx, answer) {
  if (answer.discard) {
    // the page checks the revision itself and then drops its snapshots (it must not offer the discarded changes again); run too late, it does nothing
    if (!await askRenderer(ctx, `window.__wbDiscard ? window.__wbDiscard(${Number(answer.rev)}, ${Date.now() + 5000}) : true`, 6500)) return false;
    ctx.draftsClosed = true; for (const m of ctx.MDS.values()) if (!m.keepDraft) draftDrop(draftKey(m));
  } else if (!answer.noAnswer) {
    const st = await pageState(ctx);
    if (!st || st.dirty) return false;   // no answer does not mean clean
  }
  ctx.allowClose = true; ctx.win.close();
  return true;
}
async function handleClose(ctx) {
  if (ctx.closing) return; ctx.closing = true;
  try { let a = await confirmClose(ctx); while (a && !await finishClose(ctx, a)) a = await confirmClose(ctx); }
  finally { ctx.closing = false; if (!ctx.allowClose) releaseClose(ctx); }
}
// after an update install: ask every window first and close only if none of them cancels
async function closeAll() {
  const all = [...CTX.values()];
  if (all.length < 2) { try { all[0].win.close(); } catch (e) {} return; }
  if (all.some(x => x.closing)) return;
  for (const x of all) { x.closing = true; x.moveFailed = false; }
  try {
    const answers = [];
    for (const x of all) { focusWin(x); const a = await confirmClose(x); if (!a) return; answers.push(a); }
    // while a later window was asked, an earlier one may have been changed: ask again until every answer still holds
    let open = all.map((x, i) => ({ x, a: answers[i] })), slow = 0;
    const ask = async o => { focusWin(o.x); return (o.a = await confirmClose(o.x)); };
    while (open.length) {
      // a page whose changes are to be thrown away must confirm that nothing was added: ask it once more and wait longer
      let late = null;
      const st = await Promise.all(open.map(async o => await pageState(o.x) || (o.a.discard ? (late = o, await pageState(o.x, 5000)) : null)));
      // a page that did not answer before and does now can be asked properly
      const i = open.findIndex(({ a }, k) => a.noAnswer ? st[k] : a.discard ? !st[k] || st[k].rev !== a.rev : !st[k] || st[k].dirty);
      if (i >= 0) { if (!await ask(open[i])) return; continue; }
      // waiting for a slow page gave the others time to change: poll all of them again, the third time ask the slow one
      if (late && ++slow <= 3) { if (slow === 3 && !await ask(late)) return; continue; }
      const done = await Promise.all(open.map(o => finishClose(o.x, o.a)));
      open = open.filter((_, k) => !done[k]);
      for (const o of open) if (!await ask(o)) return;
    }
  } finally { for (const x of all) { x.closing = false; if (!x.allowClose) releaseClose(x); if (x.moveFailed && !x.allowClose && !x.win.isDestroyed()) x.win.close(); } }
}

// Updates: fragt nur die öffentliche Release-Seite auf GitHub nach der neuesten Version. Es werden keine Daten gesendet.
const cmpVer = (a, b) => { const x = String(a).split('.').map(n => parseInt(n, 10) || 0), y = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1; } return 0; };
const pickAsset = assets => { const L = (assets || []).map(a => ({ n: String(a.name || ''), u: String(a.browser_download_url || '') }));
  const f = process.platform === 'win32' ? L.find(a => /setup.*\.exe$/i.test(a.n)) : (L.find(a => /\.deb$/i.test(a.n)) || L.find(a => /\.appimage$/i.test(a.n)));
  return f && f.u.startsWith(DL_PREFIX) ? f.u : null; };
handle('app-info', () => ({ version: app.getVersion(), platform: process.platform, repo: REPO, installLang: installLang(), store: STORE }));
listen('set-lang', (_e, l) => { uiLang = l === 'en' ? 'en' : 'de'; try { fs.writeFileSync(langFile(), uiLang); } catch (e) {} });
handle('check-update', async () => {
  if (STORE) return { error: 'store' };
  try {
    const r = await net.fetch(API_LATEST, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Layr-Update-Check' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) return { error: r.status };
    const j = JSON.parse((await readCapped(r, 2e6)).toString('utf8')), v = String(j.tag_name || '').replace(/^v/i, '');
    if (!/^\d+\.\d+\.\d+$/.test(v)) return { error: 'keine Version' };
    lastRel = { version: v, notes: String(j.body || '').slice(0, 600), assets: (Array.isArray(j.assets) ? j.assets : []).map(a => ({ name: String(a.name || ''), url: String(a.browser_download_url || '') })) };
    return { version: v, newer: cmpVer(v, app.getVersion()) > 0, url: String(j.html_url || ''), asset: pickAsset(j.assets), name: String(j.name || ('Layr ' + v)).slice(0, 80), notes: String(j.body || '').slice(0, 600), canInstall: !!pkgType() };
  } catch (e) { return { error: String(e && e.message || e) }; }
});
// Nur Links auf die eigene GitHub-Seite öffnen
listen('open-release', (_e, u) => {
  shell.openExternal(okExternal(u) && /^\/[^/]+\/[^/]+(\/releases(\/.*)?)?$/.test(new URL(u).pathname) ? u : `https://github.com/${REPO}/releases/latest`);
});

// ---------- Datei umbenennen (Klick auf den Namen oben links) ----------
handle('rename-file', (ctx, base) => {
  base = safeBase(base).replace(/\.pdf$/i, '');
  if (!base) return { error: 'name' };
  if (unconfirmed(ctx)) return { error: 'moving' };
  const src = ctx.savedPath || ctx.currentFile;
  if (!src) return { ok: true, disk: false, name: base + '.pdf' };
  const target = path.join(path.dirname(src), base + '.pdf');
  if (path.resolve(target) === path.resolve(src)) return { ok: true, disk: true, name: path.basename(target), key: pathKey(target) };
  let ss; try { ss = fs.statSync(src, { bigint: true }); } catch (e) { return { ok: true, disk: false, name: base + '.pdf' }; }
  let ts = null; try { ts = fs.statSync(target, { bigint: true }); } catch (e) {}
  const same = !!ts && ts.ino === ss.ino && ts.dev === ss.dev;   // dieselbe Datei, nur andere Schreibweise (Windows)
  if (!same && (ts || dupOf(ctx, target))) return { error: 'exists' };   // also a file another tab or window holds but that is gone from the disk
  const unchanged = !changedOutside(src, ctx.curSig);
  try {
    if (same) fs.renameSync(src, target);
    else { const m = moveNoReplace(src, target); if (m.error) return m; }   // legt nur an, wenn das Ziel nicht existiert
  } catch (e) { return { error: 'fs', msg: String(e && e.code || e) }; }
  if (ctx.savedPath && path.resolve(ctx.savedPath) === path.resolve(src)) ctx.savedPath = target;
  if (ctx.currentFile && path.resolve(ctx.currentFile) === path.resolve(src)) ctx.currentFile = target;
  if (unchanged) ctx.curSig = mdStatSig(target);
  const r = recentLoad(), from = path.resolve(src); r.items = r.items.filter(x => x.p === from || !samePath(x.p, target)).map(x => x.p === from ? { p: target, t: Date.now() } : x); recentSave();
  return { ok: true, disk: true, name: path.basename(target), key: pathKey(target) };
});

// ---------- Rechtschreibprüfung: Wörterbücher ----------
// Deutsch: zuerst ein selbst geladenes, dann das des Systems (Linux) oder von LibreOffice (Windows). Es wird nichts mitgeliefert.
const DICT_DIR = () => path.join(app.getPath('userData'), 'dictionaries');
const DE_PKG = { url: (!app.isPackaged && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/[\w./-]+$/.test(process.env.LAYR_DICT_URL || '') && process.env.LAYR_DICT_URL) || 'https://registry.npmjs.org/dictionary-de/-/dictionary-de-3.0.0.tgz',
  sha512: '0Xbq+YpWTscAL1e18aPPaqfG4goC2o9T595L/54v2OvOPC0/TJFFlclYanxuUoK73wutM5f9EgSuWGkvQXlOXw==',
  aff: '8y+QWjEPnsmuegOacg5fi272rq+Fj9jy6JE2Db63JXYBJnquJwQf5jtKRNF/JmTz8LQegtB5BM2y2YJCxdVrJQ==',
  dic: 'UuHSlZeJkWngbVpXmwZiT0a8Ai1PyQkhL0sI2Cnsto9LYwQPb9xhQLbOVEb6CnOI7jXDugSYhRsVYJdLGZgfsA==' };
const sha512 = b => crypto.createHash('sha512').update(b).digest('base64');
function readDict(aff, dic) {
  try {
    if (!fs.statSync(aff).isFile() || !fs.statSync(dic).isFile() || fs.statSync(dic).size > 40e6 || fs.statSync(aff).size > 5e6) return null;
    let a = fs.readFileSync(aff), d = fs.readFileSync(dic);
    const set = (/^SET\s+(\S+)/m.exec(a.toString('latin1')) || [])[1] || 'ISO8859-1';
    if (/^utf-?8$/i.test(set)) return { aff: a.toString('utf8'), dic: d.toString('utf8') };
    if (/^(iso-?8859-(1|15)|latin-?1|cp1252|windows-1252)$/i.test(set)) return { aff: a.toString('latin1').replace(/^SET\s+\S+/m, 'SET UTF-8'), dic: d.toString('latin1') };
    return null;
  } catch (e) { return null; }
}
function deCandidates() {
  const L = [[path.join(DICT_DIR(), 'de_DE.aff'), path.join(DICT_DIR(), 'de_DE.dic'), 'download']];
  if (process.platform === 'linux') {
    for (const d of ['/usr/share/hunspell', '/usr/share/myspell', '/usr/share/myspell/dicts'])
      for (const n of ['de_DE', 'de_AT', 'de_CH', 'de_DE_frami']) L.push([`${d}/${n}.aff`, `${d}/${n}.dic`, 'system']);
  } else if (process.platform === 'win32') {
    for (const pf of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean))
      for (const n of ['de_DE_frami', 'de_DE']) L.push([path.join(pf, 'LibreOffice', 'share', 'extensions', 'dict-de', n + '.aff'), path.join(pf, 'LibreOffice', 'share', 'extensions', 'dict-de', n + '.dic'), 'libreoffice']);
  }
  return L;
}
handle('spell-dict', (_e, lang) => {
  if (lang !== 'de') return null;
  for (const [a, d, src] of deCandidates()) { const r = readDict(a, d); if (r) return { ...r, src }; }
  return null;
});
// Nur auf ausdrücklichen Klick: das deutsche Wörterbuch (igerman98, GPL) einmal aus dem öffentlichen npm-Verzeichnis laden.
// Die Datei wird gegen feste Prüfsummen geprüft, bevor sie gespeichert wird.
function untar(buf) { const out = {}; let o = 0;
  while (o + 512 <= buf.length) { const name = buf.toString('utf8', o, o + 100).replace(/\0.*$/s, ''); if (!name) break;
    const size = parseInt(buf.toString('utf8', o + 124, o + 136).replace(/\0.*$/s, '').trim() || '0', 8); const type = buf[o + 156];
    if (type === 0 || type === 48) out[name] = buf.subarray(o + 512, o + 512 + size);
    o += 512 + Math.ceil(size / 512) * 512; }
  return out; }
handle('spell-download', async (_e, lang) => {
  if (lang !== 'de') return { error: 'lang' };
  const ac = new AbortController(), g = idleGuard(ac);
  try {
    g.kick();
    const r = await net.fetch(DE_PKG.url, { headers: { 'User-Agent': 'Layr' }, signal: ac.signal });
    if (!r.ok) return { error: r.status };
    const tgz = await readCapped(r, 5e6, g.kick);
    if (tgz.length > 5e6 || sha512(tgz) !== DE_PKG.sha512) return { error: 'hash' };
    const files = untar(zlib.gunzipSync(tgz)), aff = files['package/index.aff'], dic = files['package/index.dic'], lic = files['package/license'];
    if (!aff || !dic || sha512(aff) !== DE_PKG.aff || sha512(dic) !== DE_PKG.dic) return { error: 'hash' };
    fs.mkdirSync(DICT_DIR(), { recursive: true });
    fs.writeFileSync(path.join(DICT_DIR(), 'de_DE.aff'), aff); fs.writeFileSync(path.join(DICT_DIR(), 'de_DE.dic'), dic);
    if (lic) fs.writeFileSync(path.join(DICT_DIR(), 'de_DE-LICENSE.txt'), lic);
    return { ok: true };
  } catch (e) { return { error: g.hit() ? 'timeout' : String(e && e.message || e) }; } finally { g.stop(); }
});

// ---------- Updates selbst installieren ----------
// Lädt den passenden Installer der neuesten Version von der eigenen GitHub-Seite, prüft ihn gegen die sha512-Summe aus
// latest.yml / latest-linux.yml (gleiche Veröffentlichung) und installiert ihn: Windows still über den Installer,
// AppImage durch Austausch der Datei, .deb über pkexec (Ubuntu fragt nach dem Passwort).
// Zum Testen kann LAYR_UPDATE_FEED auf einen Server auf diesem Rechner (127.0.0.1) zeigen; andere Adressen werden ignoriert.
const FEED = !app.isPackaged && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(process.env.LAYR_UPDATE_FEED || '') ? process.env.LAYR_UPDATE_FEED : null;
const API_LATEST = FEED ? `${FEED}/repos/${REPO}/releases/latest` : `https://api.github.com/repos/${REPO}/releases/latest`;
const DL_PREFIX = FEED ? `${FEED}/${REPO}/releases/download/` : `https://github.com/${REPO}/releases/download/`;
const UPD_DIR = () => path.join(app.getPath('userData'), 'updates');
// Öffentlicher Schlüssel für Updates. Der passende geheime Schlüssel liegt nur bei GitHub (Actions-Secret) und beim Herausgeber.
// latest.yml / latest-linux.yml werden beim Bauen damit signiert; ohne gültige Signatur installiert Layr nichts selbst.
const UPDATE_PUBKEY = (FEED && process.env.LAYR_UPDATE_TESTKEY) || '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA6qXXoD0D2lT32gq/3Z/1KEG3R5/ovdySRej+zM2LQrg=\n-----END PUBLIC KEY-----\n';
function sigOk(text, sigText) {
  try { const sig = Buffer.from(String(sigText).trim(), 'base64'); if (sig.length !== 64) return false;
    return crypto.verify(null, Buffer.from(text, 'utf8'), crypto.createPublicKey(UPDATE_PUBKEY), sig); } catch (e) { return false; }
}
let lastRel = null, pending = null, dlBusy = false, installOnQuit = false, relaunchAfter = false;
let installStarted = false;   // an install runs outside this handler (on quit, or in a terminal): stays set until Layr ends
const installing = () => installStarted || !!pkChild;
function pkgType() {
  if (STORE) return null;
  if (process.platform === 'win32') return 'nsis';
  if (process.platform === 'linux') {
    if (process.env.APPIMAGE) return 'appimage';
    try { if (fs.readFileSync(path.join(process.resourcesPath, 'package-type'), 'utf8').trim() === 'deb') return 'deb'; } catch (e) {}
  }
  return null;
}
const ASSET_RX = { nsis: /^Layr-Setup-\d+\.\d+\.\d+\.exe$/, appimage: /^Layr-\d+\.\d+\.\d+-x86_64\.AppImage$/, deb: /^Layr-\d+\.\d+\.\d+-amd64\.deb$/ };
function ymlEntry(yml, name) {
  const re = new RegExp(`-\\s+url:\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\n\\s+sha512:\\s*([A-Za-z0-9+/=]+)\\s*\\n\\s+size:\\s*(\\d+)`);
  const m = re.exec(yml); return m ? { sha512: m[1], size: +m[2] } : null;
}
function loadPending() {
  if (STORE) return null;
  if (dlBusy) return null;
  try { const p = JSON.parse(fs.readFileSync(path.join(UPD_DIR(), 'pending.json'), 'utf8'));
    if (p && cmpVer(p.version, app.getVersion()) > 0 && p.type === pkgType() && fs.existsSync(p.file) && path.dirname(p.file) === UPD_DIR()) return p;
  } catch (e) {}
  try { fs.rmSync(UPD_DIR(), { recursive: true, force: true }); } catch (e) {}
  return null;
}
handle('upd-state', () => { if (!pending) pending = loadPending(); const t = pkgType();
  return { type: t, canInstall: !!t, pending: pending ? { version: pending.version, notes: pending.notes || '' } : null, busy: dlBusy }; });
async function fetchText(u, max) { if (!u.startsWith(DL_PREFIX)) throw new Error('url'); const r = await net.fetch(u, { headers: { 'User-Agent': 'Layr-Update' }, signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error('http ' + r.status);
  return (await readCapped(r, max)).toString('utf8'); }
handle('upd-download', async () => {
  const type = pkgType(); if (!type) return { error: 'unsupported' };
  if (dlBusy) return { error: 'busy' };
  if (!lastRel) return { error: 'norelease' };
  const rel = lastRel; if (cmpVer(rel.version, app.getVersion()) <= 0) return { error: 'notnewer' };
  if (pending && pending.version === rel.version) return { ok: true, version: rel.version };
  const asset = rel.assets.find(a => ASSET_RX[type].test(a.name) && a.name.includes(rel.version));
  const ymlA = rel.assets.find(a => a.name === (type === 'nsis' ? 'latest.yml' : 'latest-linux.yml'));
  const sigA = ymlA && rel.assets.find(a => a.name === ymlA.name + '.sig');
  if (!asset || !ymlA || !asset.url.startsWith(DL_PREFIX) || !ymlA.url.startsWith(DL_PREFIX)) return { error: 'asset' };
  if (!sigA || !sigA.url.startsWith(DL_PREFIX)) return { error: 'unsigned' };
  dlBusy = true;
  const dir = UPD_DIR(), part = path.join(dir, asset.name + '.part'), file = path.join(dir, asset.name);
  let idle = null;
  try {
    const yml = await fetchText(ymlA.url, 65536), sig = await fetchText(sigA.url, 4096);
    if (!sigOk(yml, sig)) throw new Error('signature');
    if (!new RegExp(`^version:\\s*${rel.version.replace(/\./g, '\\.')}\\s*$`, 'm').test(yml)) throw new Error('yml');
    const want = ymlEntry(yml, asset.name); if (!want || want.size > 400e6) throw new Error('yml');
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); try { fs.chmodSync(dir, 0o700); } catch (e) {}
    fs.writeFileSync(path.join(dir, 'release.yml'), yml, { mode: 0o600 }); fs.writeFileSync(path.join(dir, 'release.yml.sig'), sig, { mode: 0o600 });
    const ctl = new AbortController(), kick = () => { clearTimeout(idle); idle = setTimeout(() => ctl.abort(), 60000); };
    kick();
    const r = await net.fetch(asset.url, { headers: { 'User-Agent': 'Layr-Update' }, signal: ctl.signal });
    if (!r.ok || !r.body) throw new Error('http ' + r.status);
    const h = crypto.createHash('sha512'), fd = fs.openSync(part, 'wx', 0o600); let got = 0, last = 0;
    try { const rd = r.body.getReader();
      for (;;) { const { done, value } = await rd.read(); if (done) break; got += value.length; if (got > want.size) throw new Error('size');
        h.update(value); fs.writeSync(fd, value); kick();
        if (Date.now() - last > 150) { last = Date.now(); sendAll('upd-progress', got, want.size); } }
    } finally { fs.closeSync(fd); }
    if (got !== want.size || h.digest('base64') !== want.sha512) throw new Error('hash');
    fs.renameSync(part, file);
    pending = { version: rel.version, file, type, sha512: want.sha512, notes: rel.notes };
    fs.writeFileSync(path.join(dir, 'pending.json'), JSON.stringify(pending), { mode: 0o600 });
    sendAll('upd-progress', want.size, want.size);
    return { ok: true, version: rel.version };
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (x) {}
    updLog('download: ' + String(e && e.message || e));
    return { error: String(e && e.message || e) };
  } finally { clearTimeout(idle); dlBusy = false; }
});
// Liefert die geprüften Bytes und die Prüfsumme aus derselben, gerade geprüften Beschreibung (nichts wird danach neu gelesen)
function pendingChecked() {
  try {
    if (!pending || path.dirname(pending.file) !== UPD_DIR()) return null;
    const yml = fs.readFileSync(path.join(UPD_DIR(), 'release.yml'), 'utf8'), sig = fs.readFileSync(path.join(UPD_DIR(), 'release.yml.sig'), 'utf8');
    if (!sigOk(yml, sig)) return null;
    const ver = (/^version:\s*(\d+\.\d+\.\d+)\s*$/m.exec(yml) || [])[1]; if (!ver || ver !== pending.version || cmpVer(ver, app.getVersion()) <= 0) return null;
    const want = ymlEntry(yml, path.basename(pending.file)); if (!want || !ASSET_RX[pending.type].test(path.basename(pending.file))) return null;
    const data = fs.readFileSync(pending.file); if (data.length !== want.size || sha512(data) !== want.sha512) return null;
    const hex = Buffer.from(want.sha512, 'base64').toString('hex'); if (hex.length !== 128) return null;
    return { data, hex };
  } catch (e) { return null; }
}
const pendingBytes = () => { const c = pendingChecked(); return c ? c.data : null; };
function verifyPending() { return !!pendingChecked(); }
const ROOT_SCRIPT = 'set -eu; d=$(mktemp -d); trap \'rm -rf "$d"\' EXIT; cp -- "$1" "$d/layr.deb"; echo "$2  $d/layr.deb" | sha512sum -c --status || exit 3; dpkg -i "$d/layr.deb"';
let pkChild = null, termTakeover = false;
const updLog = t => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'update-log.txt'), `${new Date().toISOString()} ${app.getVersion()} ${t}\n`, { mode: 0o600 }); } catch (e) {} };
const debCmd = () => `sudo apt install "${pending.file}"`;
// Terminal öffnen, das als Benutzer läuft und nur die Installation mit sudo macht (Ubuntu fragt dort nach dem Passwort)
function openTerminal(argv) {
  const cands = [['ptyxis', ['--']], ['gnome-terminal', ['--']], ['kgx', ['--']], ['konsole', ['-e']], ['xfce4-terminal', ['-x']], ['mate-terminal', ['-x']], ['tilix', ['-e']], ['x-terminal-emulator', ['-e']], ['xterm', ['-e']]];
  for (const [bin, pre] of cands) {
    const full = ['/usr/bin/', '/bin/', '/usr/local/bin/'].map(d => d + bin).find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
    if (!full) continue;
    try { const p = spawn(full, [...pre, ...argv], { detached: true, stdio: 'ignore' }); p.on('error', () => {}); p.unref(); updLog('Terminal: ' + bin); return true; } catch (e) {}
  }
  return false;
}
function keepLang() { try { fs.writeFileSync(langFile(), getLang()); } catch (e) {} }
// Windows und AppImage: Installation passiert beim Beenden (auch automatisch, falls eingeschaltet)
function installNow(relaunch) {
  if (!pending || !verifyPending()) return false;
  keepLang();
  if (pending.type === 'nsis') {
    const args = ['/S', '--updated']; if (relaunch) args.push('--force-run');
    updLog('nsis start ' + pending.version);
    try { const p = spawn(pending.file, args, { detached: true, stdio: 'ignore' }); p.on('error', e => updLog('nsis spawn: ' + (e && e.code))); p.unref(); }
    catch (e) { updLog('nsis spawn: ' + (e && e.code)); return false; }
    pending = null; return true;
  }
  if (pending.type === 'appimage') {
    const target = process.env.APPIMAGE; if (!target) return false;
    try {
      const real = fs.realpathSync(target); if (!fs.statSync(real).isFile()) return false;
      const data = pendingBytes(); if (!data) return false;   // genau die geprüften Bytes schreiben
      const tmp = path.join(path.dirname(real), `.${path.basename(real)}.${crypto.randomBytes(8).toString('hex')}.layr-new`);
      const fd = fs.openSync(tmp, 'wx', 0o700);
      try { let off = 0; while (off < data.length) off += fs.writeSync(fd, data, off, data.length - off); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      try { fs.chmodSync(tmp, 0o755); fs.renameSync(tmp, real); } catch (e) { try { fs.unlinkSync(tmp); } catch (x) {} throw e; }
    } catch (e) { updLog('appimage: ' + (e && e.code)); return false; }
    try { fs.rmSync(UPD_DIR(), { recursive: true, force: true }); } catch (e) {}
    pending = null; return true;
  }
  return false;
}
handle('upd-install', async (_e, auto) => {
  if (dlBusy) return { error: 'busy' };
  if (!auto && CTX.size > 1) return { error: 'windows' };   // installing restarts Layr: only with one window left
  if (!pending) pending = loadPending();
  if (!pending) return { error: 'nopending' };
  const chk = pendingChecked();
  if (!chk) { updLog('install: hash'); pending = null; try { fs.rmSync(UPD_DIR(), { recursive: true, force: true }); } catch (e) {} return { error: 'hash' }; }
  if (auto) { installOnQuit = true; relaunchAfter = false; return { ok: true, later: true }; }
  if (pending.type === 'deb') {
    // .deb braucht Administratorrechte: pkexec zeigt die Passwortabfrage von Ubuntu.
    // Das Skript als root kopiert die Datei in einen eigenen Ordner und prüft dort genau diese (signierte) Prüfsumme.
    const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const hex = chk.hex;
    const script = ROOT_SCRIPT;
    const sh = ['/bin/sh', '-c', script, 'layr-update', pending.file, hex];
    const cmd = asRoot ? sh[0] : '/usr/bin/pkexec', args = asRoot ? sh.slice(1) : sh;
    if (!fs.existsSync(cmd)) return { error: 'pkexec', cmd: debCmd() };
    termTakeover = false; let errText = '';
    const code = await new Promise(res => { try { const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] }); pkChild = p;
      p.stderr.on('data', d => { if (errText.length < 4000) errText += d.toString('utf8'); }); p.on('exit', c => res(c)); p.on('error', () => res(-1)); } catch (e) { res(-1); } });
    pkChild = null;
    if (termTakeover) return { error: 'takeover' };
    if (code !== 0) {
      updLog(`pkexec Ende ${code}: ${errText.replace(/\s+/g, ' ').slice(0, 600)}`);
      if (code === 126) return { error: 'cancel', code };
      if (code === 127 || code === -1) return { error: 'noauth', code, msg: errText.slice(0, 300), cmd: debCmd() };
      return { error: 'dpkg', code, msg: errText.slice(0, 300) };
    }
    keepLang(); try { fs.rmSync(UPD_DIR(), { recursive: true, force: true }); } catch (e) {} pending = null;
    installStarted = true; app.relaunch(); relaunchAfter = false; installOnQuit = false;
    setImmediate(closeAll);
    return { ok: true };
  }
  installStarted = true; installOnQuit = true; relaunchAfter = pending.type === 'nsis';
  // AppImage: Electron startet die (dann ausgetauschte) Datei erst neu, wenn diese Instanz ganz beendet ist
  if (pending.type === 'appimage') app.relaunch({ execPath: process.env.APPIMAGE });
  setImmediate(closeAll);
  return { ok: true };
});
handle('upd-terminal', async () => {
  if (dlBusy) return { error: 'busy' };
  if (CTX.size > 1) return { error: 'windows' };
  if (!pending) pending = loadPending();
  if (!pending || pending.type !== 'deb') return { error: 'nopending' };
  const chk = pendingChecked(); if (!chk) return { error: 'hash' };
  const hex = chk.hex;
  if (pkChild) { termTakeover = true; try { pkChild.kill(); } catch (e) {} }
  const en = getLang() === 'en';
  const user = 'printf "%s\\n\\n" "$5"; if sudo /bin/sh -c "$3" layr-update "$1" "$2"; then printf "\\n%s\\n" "$6"; (setsid "$4" >/dev/null 2>&1 &); sleep 2; else printf "\\n%s\\n%s" "$7" "$8"; read -r _; fi';
  const ok = openTerminal(['/bin/sh', '-c', user, 'layr-update', pending.file, hex, ROOT_SCRIPT, process.execPath,
    en ? 'Layr update: Ubuntu now asks for your password.' : 'Layr-Update: Ubuntu fragt jetzt nach deinem Passwort.',
    en ? 'Done. Layr is starting again …' : 'Fertig. Layr startet neu …',
    en ? 'The installation did not work.' : 'Die Installation hat nicht geklappt.',
    en ? 'Press Enter to close …' : 'Enter drücken zum Schließen …']);
  if (!ok) return { error: 'noterm', cmd: debCmd() };
  installStarted = true;
  keepLang(); installOnQuit = false; relaunchAfter = false;
  setTimeout(closeAll, 400);
  return { ok: true };
});
listen('upd-auto-install', (_e, on) => { if (pending && (pending.type === 'nsis' || pending.type === 'appimage')) installOnQuit = !!on; });
app.on('will-quit', () => { if (installOnQuit && pending) { asrKill(); installNow(relaunchAfter); } });


// ---------- Diktieren (3.3) ----------
// Spracherkennung mit Parakeet Ultra (Standard) oder OpenAI Whisper turbo über sherpa-onnx (Apache-2.0). Ein schon installiertes NVIDIA Parakeet v3 läuft weiter.
// Läuft komplett auf diesem Rechner. Ein Modellpaket kommt nur nach ausdrücklicher Zustimmung von der GitHub-Seite von Layr und wird gegen
// feste Prüfsummen geprüft (Paket und jede einzelne Datei), bevor Layr es benutzt. Alle Adressen und Prüfsummen stehen in asr-models.js.
const { MODELS: ASR_MODELS, DEFAULT: ASR_DEFAULT, isModel: asrIsModel, installedState: asrInstalledState, pickModel: asrPickModel, LANGS: ASR_LANGS, cleanLangs: asrCleanLangs } = require('./asr-models.js');
const ASR_TEST = !app.isPackaged && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/[\w./-]+$/.test(process.env.LAYR_ASR_URL || '') ? process.env.LAYR_ASR_URL : null;
const ASR_ROOT = () => path.join(app.getPath('userData'), 'models');
const asrDir = id => path.join(ASR_ROOT(), ASR_MODELS[id].folder);
// 'current', 'old' (earlier package, keeps working) or null. An interrupted update leaves only the backup: it is put back first.
function asrInstalled(id) {
  if (!asrSwap) { try { restorePrevious(asrDir(id)); } catch (e) {} }
  return asrInstalledState(id, f => fs.statSync(path.join(asrDir(id), f)).size);
}
let asrJob = null, asrW = null, asrReady = null, asrIdle = 0, asrSeq = 0;
let asrSwap = false;   // the files of a model are being replaced or removed: no dictation may start
const asrPend = new Map();
const asrSend = (...a) => { try { sendAll('asr-progress', ...a); } catch (e) {} };
// the chosen model, for all windows
const asrFile = () => path.join(app.getPath('userData'), 'asr-model.txt');
let asrSel = null;   // looked up again as long as that model is not installed
function asrActive() { if (!asrSel || !asrInstalled(asrSel)) { let id = ''; try { id = fs.readFileSync(asrFile(), 'utf8').trim(); } catch (e) {} asrSel = asrPickModel(id, asrInstalled); } return asrSel; }
function asrSetActive(id) { if (id === asrActive()) return; fs.writeFileSync(asrFile(), id); asrSel = id; asrKill(); }   // the helper holds the previous model
// preferred languages for Whisper in the order they were ticked, for all windows (none: detected automatically). Sent along with every part.
const asrLangFile = () => path.join(app.getPath('userData'), 'asr-langs.txt');
let asrLangSel = null;
function asrLangs() { if (!asrLangSel) { let s = ''; try { s = fs.readFileSync(asrLangFile(), 'utf8'); } catch (e) {} asrLangSel = asrCleanLangs(s.trim().split(',')); } return asrLangSel; }
// some window is dictating, loading the model or waiting for text
const asrInUse = () => [...CTX.values()].some(x => x.micArmed) || [...asrPend.keys()].some(k => k !== '_probe');
const sha256File = f => new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', d => h.update(d)).on('error', rej).on('end', () => res(h.digest('hex'))); });
function tarPath() {
  const c = process.platform === 'win32' ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')] : ['/usr/bin/tar', '/bin/tar'];
  return c.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }) || null;
}
function freeBytes(dir) { try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch (e) { return Infinity; } }
const ASR_IMPORT_TEST = !app.isPackaged && process.env.LAYR_ASR_IMPORT_FILE ? process.env.LAYR_ASR_IMPORT_FILE : null; // test hook (unpackaged only): skips the native dialog
handle('asr-state', () => {
  const models = Object.entries(ASR_MODELS).map(([id, m]) => { const st = asrInstalled(id); return { id, installed: !!st, old: st === 'old' && m.offered, offered: m.offered, download: m.size || 0, unpacked: m.unpacked }; }), cur = models.find(m => m.id === asrActive());
  return { active: cur.id, installed: cur.installed, busy: !!asrJob, job: asrJob ? asrJob.id : null, loaded: !!(asrW && asrReady), testImport: !!ASR_IMPORT_TEST, models, langs: asrLangs(), allLangs: ASR_LANGS };
});
// tick or untick one preferred language; counts from the next part on
handle('asr-lang', (_ctx, lang, on) => {
  if (!ASR_LANGS.includes(lang)) return { error: 'missing' };
  const next = asrLangs().filter(l => l !== lang); if (on) next.push(lang);
  try { fs.writeFileSync(asrLangFile(), next.join(',')); } catch (e) { return { error: 'write' }; }
  asrLangSel = next; asrSend('state'); return { ok: true };
});
// Switch to another installed model. Refused while a window dictates or a model is being installed; the helper with the previous model ends.
handle('asr-select', (_ctx, id) => {
  if (!asrIsModel(id) || !asrInstalled(id)) return { error: 'missing' };
  if (id === asrActive()) return { ok: true };
  if (asrJob || asrSwap) return { error: 'busy' };
  if (asrInUse()) return { error: 'inuse' };
  try { asrSetActive(id); } catch (e) { return { error: 'write' }; }
  asrSend('state'); return { ok: true };
});
// Common frame of "download" and "import from file": checks, job bookkeeping, error mapping and cleanup. `fill(job, part)` puts the package at `part` and returns { got, hex }.
async function asrRunJob(id, fill, imp, owner) {
  if (!asrIsModel(id) || !ASR_MODELS[id].offered) return { error: 'missing' };
  if (asrJob || asrSwap) return { error: 'busy' };
  const before = asrInstalled(id), m = ASR_MODELS[id], need = m.size + m.unpacked;
  if (before === 'current') return { ok: true };
  if (before && id === asrActive() && asrInUse()) return { error: 'inuse' };   // an update replaces the model in use
  const job = asrJob = { id, m, ac: new AbortController(), child: null, canceled: false, owner };
  asrSend('state');   // every window shows that an installation runs
  const root = ASR_ROOT(), part = path.join(root, '.parakeet.download');
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 }); try { fs.chmodSync(root, 0o700); } catch (e) {}
    if (freeBytes(root) < need + 100e6) return { error: 'space', need };
    const tar = tarPath(); if (!tar) return { error: 'tar' };
    try { fs.rmSync(part, { force: true }); } catch (e) {}
    try { for (const d of fs.readdirSync(root)) if (d.startsWith('.unpack-')) fs.rmSync(path.join(root, d), { recursive: true, force: true }); } catch (e) {}   // left over after a crash
    const pkg = await fill(job, part);
    await asrVerifyInstall(job, tar, root, part, pkg);
    if (!before && !asrInUse()) { try { asrSetActive(id); } catch (e) {} }   // a newly installed model is used right away, unless a window dictates with another one
    return { ok: true };
  } catch (e) {
    if (job.canceled || (e && e.canceled)) return { error: 'canceled' };
    const msg = String((e && e.message) || e);
    if (msg === 'space' || (e && e.code === 'ENOSPC')) return { error: 'space', need };   // the disk filled up while working
    if (imp) { // import: map by error code/name, never by matching text (messages can contain file paths)
      if (e && e.name === 'AbortError') return { error: 'canceled' };
      if (e && e.importRead || (e && typeof e.code === 'string' && /^(ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ELOOP|EIO|ENXIO|EMFILE|ENFILE|ENAMETOOLONG)$/.test(e.code))) return { error: 'import-read' };
      if (msg === 'hash' || msg === 'size') return { error: 'import-bad' };
      return { error: /^(space|tar|bzip2|unpack|busy)$/.test(msg) ? msg : 'unpack' };
    }
    return { error: /abort/i.test(msg) ? 'canceled' : msg };
  } finally {
    try { fs.rmSync(part, { force: true }); } catch (e) {}
    if (asrJob === job) asrJob = null;
    asrSend('state');
  }
}
// Everything after the package is on disk (same for download and import): package size + sha256, unpack the whitelisted members, per-file size + sha256, atomic rename.
async function asrVerifyInstall(job, tar, root, part, { got, hex }) {
  let tmp = null; const { id, m } = job;
  try {
    if (got !== m.size || hex !== m.sha256) throw new Error('hash');
    // 2) Entpacken (nur die benötigten Dateien) in einen privaten Hilfsordner
    asrSend('unpack', 0, m.unpacked);
    tmp = fs.mkdtempSync(path.join(root, '.unpack-')); try { fs.chmodSync(tmp, 0o700); } catch (e) {}
    const members = Object.keys(m.files).map(f => m.dir + '/' + f);
    const tick = setInterval(() => { let n = 0; for (const f of Object.keys(m.files)) { try { n += fs.statSync(path.join(tmp, m.dir, f)).size; } catch (e) {} } asrSend('unpack', n, m.unpacked); }, 400);
    let errText = '';
    const code = await new Promise(res => { try {
      const c = job.child = spawn(tar, ['-xjf', part, '-C', tmp, ...members], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      c.stderr.on('data', d => { if (errText.length < 2000) errText += d; }); c.on('exit', x => res(x)); c.on('error', () => res(-1)); } catch (e) { res(-1); } });
    clearInterval(tick); job.child = null;
    if (job.canceled) throw new Error('canceled');
    if (code !== 0) throw new Error(/no space left|not enough space/i.test(errText) ? 'space' : /bzip2/i.test(errText) ? 'bzip2' : 'unpack');
    // 3) Jede Datei prüfen, dann an ihren Platz
    asrSend('check', 0, 1);
    for (const [f, [size, sum]] of Object.entries(m.files)) {
      const p = path.join(tmp, m.dir, f), st = fs.lstatSync(p);
      if (!st.isFile() || st.size !== size || (await sha256File(p)) !== sum) throw new Error('hash');
      if (job.canceled) throw new Error('canceled');   // hashing takes a while: a cancel during it must still stop the installation
    }
    if (job.canceled) throw new Error('canceled');
    const dst = asrDir(id);
    if (fs.existsSync(dst)) {   // update: only between dictations, and the previous files come back if the new ones cannot be put in place
      while (id === asrActive() && asrInUse()) { if (job.canceled) throw new Error('canceled'); await new Promise(r => setTimeout(r, 300)); }
      asrSwap = true;
      if (id === asrActive()) await asrKillWait();
    }
    replaceDir(path.join(tmp, m.dir), dst);
    asrSend('done', 1, 1);
  } finally {
    asrSwap = false;
    if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {} }
  }
}
handle('asr-install', (_ctx, id) => asrRunJob(id, async (job, part) => {
  const { size, url } = job.m;
  // 1) Laden und dabei die Prüfsumme bilden (ohne Datenfluss für DL_IDLE_MS: Abbruch mit 'timeout')
  const g = idleGuard(job.ac);
  try {
    g.kick();
    const r = await net.fetch(ASR_TEST || url, { headers: { 'User-Agent': 'Layr' }, signal: job.ac.signal });
    if (!r.ok || !r.body) throw new Error('http ' + r.status);
    const h = crypto.createHash('sha256'), fd = fs.openSync(part, 'wx', 0o600); let got = 0, last = 0;
    try { const rd = r.body.getReader();
      for (;;) { const { done, value } = await rd.read(); if (done) break; got += value.length; if (got > size) throw new Error('size');
        h.update(value); fs.writeSync(fd, value); g.kick();
        if (Date.now() - last > 200) { last = Date.now(); asrSend('dl', got, size); } }
    } finally { fs.closeSync(fd); }
    return { got, hex: h.digest('hex') };
  } catch (e) { if (g.hit() && !job.canceled) throw new Error('timeout'); throw e; } finally { g.stop(); }
}));
// Offline import: the user picks a local .tar.bz2; it is copied (and hashed while copying) into the private part file, so nothing can change between check and unpacking.
handle('asr-import', (ctx, id) => asrRunJob(id, async (job, part) => {
  const { win } = ctx, { size, file } = job.m;
  const bad = code => Object.assign(new Error(code), { importRead: code === 'read' });
  // test hook (unpackaged only): while <dir>/hold-import exists the import just runs, until it is canceled
  if (WIN_TEST && MD_TEST_DIR) { const hold = path.join(MD_TEST_DIR, 'hold-import'); if (fs.existsSync(hold)) { while (fs.existsSync(hold) && !job.canceled) await new Promise(r => setTimeout(r, 50)); throw Object.assign(new Error('canceled'), { canceled: true }); } }
  let src = ASR_IMPORT_TEST;
  if (!src) {
    const r = await dialog.showOpenDialog(!win.isDestroyed() ? win : undefined, { title: T('Modell aus Datei laden'), properties: ['openFile'], filters: [{ name: T('Modellpaket') + ' (' + file + ')', extensions: ['bz2'] }] });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) throw Object.assign(new Error('canceled'), { canceled: true });
    src = r.filePaths[0];
  }
  // a FIFO or device must never be opened blocking: check the type first, then open non-blocking (fstat below re-checks the opened file)
  if (!fs.statSync(src).isFile()) throw bad('read');
  const sfh = await fs.promises.open(src, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const st = await sfh.stat();
    if (!st.isFile()) throw bad('read');
    if (st.size !== size) throw new Error(st.size > size ? 'size' : 'hash');
    const h = crypto.createHash('sha256'), dfh = await fs.promises.open(part, 'wx', 0o600), buf = Buffer.allocUnsafe(1 << 20); let got = 0, last = 0;
    try {
      for (;;) { if (job.canceled) throw Object.assign(new Error('canceled'), { canceled: true });
        const { bytesRead: n } = await sfh.read(buf, 0, buf.length, null); if (n <= 0) break; got += n; if (got > size) throw new Error('size');
        const c = buf.subarray(0, n); h.update(c);
        for (let o = 0; o < n;) o += (await dfh.write(c, o, n - o)).bytesWritten;
        if (Date.now() - last > 200) { last = Date.now(); asrSend('imp', got, size); } }
    } finally { await dfh.close(); }
    return { got, hex: h.digest('hex') };
  } finally { await sfh.close(); }
}, true, ctx));
const asrCancel = () => { const j = asrJob; if (!j) return; j.canceled = true; try { j.ac.abort(); } catch (e) {} try { if (j.child) j.child.kill(); } catch (e) {} };
listen('asr-cancel', asrCancel);
handle('asr-remove', async (ctx, id) => {
  if (!asrIsModel(id)) return { error: 'missing' };
  if (asrJob || asrSwap) return { error: 'busy' };
  const cur = id === asrActive();
  if (cur && ([...CTX.values()].some(x => x !== ctx && x.micArmed) || [...asrPend.keys()].some(k => k !== '_probe'))) return { error: 'inuse' };
  asrSwap = true;
  try {
    if (cur) await asrKillWait();
    for (const d of [asrDir(id) + '.previous', asrDir(id)]) fs.rmSync(d, { recursive: true, force: true });   // the backup first, or it would bring the model back
    if (cur) { const next = Object.keys(ASR_MODELS).find(k => asrInstalled(k)); try { asrSetActive(next || ASR_DEFAULT); } catch (e) {} }   // go on with another installed model
    return { ok: true };
  } catch (e) { return { error: 'rm' }; } finally { asrSwap = false; asrSend('state'); }
});
// Hilfsprozess: wird erst beim Diktieren gestartet und nach 5 Minuten ohne Diktat wieder beendet (gibt ca. 1 GB Speicher frei)
function asrKill() { disarmMic(); const w = asrW; asrW = null; asrReady = null; clearTimeout(asrIdle);
  for (const [, p] of asrPend) p.rej(new Error('stopped')); asrPend.clear(); if (w) { try { w.kill(); } catch (e) {} } }
// like asrKill, and waits until the process is gone (Windows cannot move or delete files it still has open)
async function asrKillWait() { const w = asrW, gone = w && new Promise(r => { w.once('exit', r); setTimeout(r, 5000); }); asrKill(); await gone; }
function asrTouch() { clearTimeout(asrIdle); asrIdle = setTimeout(() => { if (![...CTX.values()].some(x => x.micArmed)) asrKill(); }, 5 * 60e3); }
function asrWorker() {
  if (asrW) return asrW;
  const w = asrW = utilityProcess.fork(path.join(__dirname, 'asr-worker.js'), [], { serviceName: 'Layr Diktat', stdio: 'ignore' });
  w.on('message', m => { if (!m || typeof m !== 'object' || typeof m.key !== 'string') return;
    const p = asrPend.get(m.key); if (!p) return; asrPend.delete(m.key); m.t === 'err' ? p.rej(new Error(m.msg || 'asr')) : p.res(m); });
  w.on('exit', () => { if (asrW === w) { asrW = null; asrReady = null; disarmMic(); for (const [, p] of asrPend) p.rej(new Error('exit')); asrPend.clear(); } });
  return w;
}
function asrCall(key, msg, ms) { const w = asrWorker(); return new Promise((res, rej) => {
  const t = setTimeout(() => { if (asrPend.get(key)) { asrPend.delete(key); rej(new Error('timeout')); } }, ms);
  asrPend.set(key, { res: v => { clearTimeout(t); res(v); }, rej: e => { clearTimeout(t); rej(e); } }); w.postMessage({ ...msg, key }); }); }
handle('asr-probe', async () => { try { const r = await asrCall('_probe', { t: 'probe' }, 30000); asrTouch(); return { ok: true, version: r.version, ort: r.ort }; } catch (e) { return { error: String(e.message || e) }; } });
handle('asr-start', async ctx => {
  const id = asrActive();
  if (!asrInstalled(id)) return { error: 'missing' };
  if (asrSwap) return { error: 'busy' };
  try {
    if (!asrReady) { const threads = Math.max(1, Math.min(8, (require('os').availableParallelism ? require('os').availableParallelism() : require('os').cpus().length) - 1));
      asrReady = asrCall('_load', { t: 'load', kind: ASR_MODELS[id].kind, dir: asrDir(id), threads }, 120000); }
    await asrReady; ctx.micArmed = true; asrTouch(); return { ok: true };
  } catch (e) { asrKill(); return { error: String(e.message || e) }; }
});
listen('asr-stop', ctx => { ctx.micArmed = false; asrTouch(); });
handle('asr-decode', async (_e, samples) => {
  if (!(samples instanceof Float32Array) || samples.length < 1600 || samples.length > 16000 * 40) return { error: 'samples' };
  if (!asrW || !asrReady) return { error: 'notready' };
  try { await asrReady; const id = 'd' + (++asrSeq); const r = await asrCall(id, { t: 'dec', id, samples, langs: asrLangs() }, 120000); asrTouch(); return { text: String(r.text || '').slice(0, 20000) }; }
  catch (e) { return { error: String(e.message || e) }; }
});
app.on('will-quit', () => asrKill());
app.on('window-all-closed', () => app.quit());
