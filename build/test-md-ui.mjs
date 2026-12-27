// Word reader limits and numbering, and the surface of Markdown and Word tabs (zoom, notes, state, find).
// Usage: node build/test-md-ui.mjs <path to layr wrapper/exe>   (needs a display; unpackaged runs only, uses the md test hook)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zip } from './docx-zip.mjs';

const exe = process.argv[2] && path.resolve(process.argv[2]); const PORT = 9344;
if (!exe || !fs.existsSync(exe)) { console.error('Programmdatei fehlt: ' + exe); process.exit(2); }
const profile = fs.mkdtempSync(os.tmpdir() + '/layr-mdui-'), dir = fs.mkdtempSync(os.tmpdir() + '/layr-mdui-md-');
const env = { ...process.env, GTK_IM_MODULE: 'gtk-im-context-simple', XMODIFIERS: '@im=none', XDG_CONFIG_HOME: profile, APPDATA: profile, LAYR_MD_TEST_DIR: dir, LAYR_MD_TEST_LINKS: '1' };
const D = n => path.join(dir, n), rd = n => fs.readFileSync(D(n), 'utf8'), pick = n => fs.writeFileSync(D('pick.txt'), n);
const sleep = ms => new Promise(r => setTimeout(r, ms)), J = JSON.stringify;
let failed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra !== undefined ? ' ' + J(extra) : ''}`); if (!cond) failed++; };

const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter(t => t.type === 'page'); } catch (e) { return null; } };
// only processes of this run: they carry the debug port or the temporary profile in their command line
const mine = () => process.platform !== 'linux' ? [] : fs.readdirSync('/proc').filter(n => /^\d+$/.test(n) && +n !== process.pid).filter(n => {
  try { const c = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8'); return c.includes(`--remote-debugging-port=${PORT}`) || c.includes(profile); } catch (e) { return false; } }).map(Number);
let proc = null, ws = null, seq = 0; const waiting = new Map();
const kill = async () => {
  try { ws && ws.close(); } catch (e) {}
  for (const p of [proc && proc.pid, ...mine()]) { if (p) try { process.kill(p, 'SIGKILL'); } catch (e) {} }
  for (let i = 0; i < 50 && ((await pages()) || mine().length); i++) await sleep(200);
};
const cdp = (method, params) => new Promise((res, rej) => { const id = ++seq; const t = setTimeout(() => { waiting.delete(id); rej(new Error('timeout ' + method)); }, 30000);
  waiting.set(id, v => { clearTimeout(t); res(v); }); ws.send(J({ id, method, params })); });
const ev = async code => { const r = await cdp('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(J(r.result.exceptionDetails).slice(0, 500)); return r.result?.result?.value; };
const HELP = `const w=n=>new Promise(r=>setTimeout(r,n)),$i=i=>document.getElementById(i),shown=i=>$i(i).getClientRects().length>0,toastText=()=>(document.querySelector('.toast')||{}).textContent||'';
  const type=(t,v)=>{t.md.ta.value=v;t.md.ta.dispatchEvent(new Event('input'))},flip=v=>{const c=$i('autoSave');c.checked=v;c.onchange({target:c})};
  const key=(k,o)=>{const e=new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...(o||{})});(document.activeElement||document.body).dispatchEvent(e);return e.defaultPrevented};`;
const run = code => ev(`(async()=>{${HELP}${code}})()`);
const start = async (...files) => {
  if (await pages()) throw new Error(`port ${PORT} is already in use`);
  proc = spawn(exe, [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1', '--no-sandbox', ...files], { env, stdio: 'ignore' });
  let t = null; for (let i = 0; i < 60 && !t; i++) { await sleep(500); t = ((await pages()) || []).find(x => /index\.html/.test(x.url)); }
  if (!t) throw new Error('app did not start');
  ws = new WebSocket(t.webSocketDebuggerUrl); waiting.clear();
  ws.onmessage = e => { const m = JSON.parse(e.data); const f = waiting.get(m.id); if (f) { waiting.delete(m.id); f(m); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  for (let i = 0; i < 60; i++) { if (await ev('typeof S==="object"&&!!S.bytes&&!tabBusy&&typeof mdAuto==="function"').catch(() => false)) break; await sleep(500); }
  await sleep(1500);
};
const open = async (n, kind) => { pick(n); return await run(`return await mdOpenFile(null${kind ? ',' + J(kind) : ''})`); };

// ---- Word documents from XML
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="urn:a" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const T = t => `<w:r><w:t>${t}</w:t></w:r>`, P = (t, ppr = '') => `<w:p><w:pPr>${ppr}</w:pPr>${T(t)}</w:p>`;
const docXml = body => `<w:document ${NS}><w:body>${body}</w:body></w:document>`;
// renders in the page; expr builds the body there, so large documents need no large message
const render = (body, parts = {}, ask = `[...box.children].map(e=>e.innerHTML).join('|')`) => run(`const t=performance.now(),d=docxRender({'word/document.xml':${J(docXml('@'))}.replace('@',()=>${body}),...${typeof parts === 'string' ? parts : J(parts)}},[]);
  const box=document.createElement('div');box.appendChild(d.frag);return{ms:Math.round(performance.now()-t),cut:d.notes.some(n=>/gekürzt/.test(n)),got:${ask}}`);

try {
  await start();
  // a packaged app has no test hooks: native dialogs would block the run
  if ((await ev('werkbank.mdState()'))?.testHook !== true) { console.log('SKIP Markdown and Word surface: needs the main-process test hooks (unpackaged only)'); await kill(); fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); process.exit(77); }
  await run(`$i('langDlg').hidden=true;flip(false)`);

  // ---- Word reader: limits
  const blips = await render(`'<w:p><w:r><w:drawing><a:x>'+'<a:blip/>'.repeat(70000)+'</a:x></w:drawing></w:r></w:p>'`);
  ok('Word: 70000 pictures in one drawing do not freeze the window, note "shortened"', blips.ms < 3000 && blips.cut && /Bild nicht angezeigt/.test(blips.got), blips);
  const wide = await render(`'<w:tbl><w:tr>'+'<w:tc><w:tcPr><w:gridSpan w:val="63"/></w:tcPr></w:tc>'.repeat(8000)+'</w:tr>'+${J(`<w:tr><w:trPr><w:gridBefore w:val="63"/></w:trPr><w:tc>${P('x')}</w:tc><w:tc><w:tcPr><w:gridSpan w:val="63"/></w:tcPr>${P('y')}</w:tc><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${P('z')}</w:tc></w:tr>`)}+'</w:tbl>'`, {}, `[...box.querySelectorAll('tr')].map(r=>[...r.children].reduce((n,c)=>n+c.colSpan,0))`);
  ok('Word: a table row has at most 128 columns (with gridBefore), note "shortened"', wide.cut && J(wide.got) === '[126,127]', wide);
  const bloat = await render(`${J(P('x', '<w:pStyle w:val="a"/>'))}.repeat(2000)`, `{'word/styles.xml':${J(`<w:styles ${NS}><w:style w:styleId="a"><w:basedOn w:val="a"/><w:rPr>@<w:b/></w:rPr></w:style></w:styles>`)}.replace('@','<w:x/>'.repeat(140000))}`, `[box.querySelectorAll('p').length,box.querySelectorAll('strong').length]`);
  ok('Word: a huge style based on itself is read once', bloat.ms < 4000 && J(bloat.got) === '[2000,2000]', bloat);
  const st = (id, name, base, ppr, rpr = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ''}<w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
  const inh = await render(J(P('a', '<w:pStyle w:val="C"/>') + P('b', '<w:pStyle w:val="D"/>') + P('c', '<w:pStyle w:val="E"/>') + P('d', '<w:pStyle w:val="A"/>')), { 'word/styles.xml': `<w:styles ${NS}>${st('A', 'A', 'B', '', '<w:b/>') + st('B', 'B', 'A', '', '<w:i/>') + st('C', 'C', 'A', '', '<w:b w:val="0"/>') + st('D', 'D', 'H', '') + st('H', 'heading 2', '', '') + st('E', 'E', 'H', '<w:outlineLvl w:val="9"/>')}</w:styles>` });
  ok('Word: inherited styles: the nearest value wins, headings over basedOn, a cycle ends', inh.got === '<p><em>a</em></p><h2>b</h2><p>c</p><p><strong><em>d</em></strong></p>', inh.got);

  // ---- Word reader: numbering
  const num = (n, l = 0) => `<w:numPr><w:ilvl w:val="${l}"/><w:numId w:val="${n}"/></w:numPr>`;
  const lvl = (i, f, text = '', more = '', start = 1) => `<w:lvl w:ilvl="${i}"><w:start w:val="${start}"/><w:numFmt w:val="${f}"/>${more}<w:lvlText w:val="${text}"/></w:lvl>`;
  const numbering = { 'word/numbering.xml': `<w:numbering ${NS}><w:abstractNum w:abstractNumId="1"><w:numStyleLink w:val="L"/></w:abstractNum><w:abstractNum w:abstractNumId="2">${lvl(0, 'decimal', '%1.')}<w:styleLink w:val="L"/></w:abstractNum>`
    + `<w:abstractNum w:abstractNumId="3">${lvl(0, 'upperRoman', '%1.') + lvl(1, 'lowerLetter', '%1.%2)') + lvl(2, 'decimal', '%1.%2.%3', '<w:isLgl/>') + lvl(3, 'bullet', 'o')}</w:abstractNum>`
    + `<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0">${lvl(0, 'upperRoman', '', '', 4)}</w:lvlOverride></w:num><w:num w:numId="4"><w:abstractNumId w:val="3"/></w:num></w:numbering>` };
  const link = await render(J(P('a', num(1)) + P('b', num(1))), numbering);
  ok('Word: a list whose levels come from a list style (numStyleLink) is numbered', link.got === '<ol><li data-dx-mark="1.">a</li><li data-dx-mark="2.">b</li></ol>', link.got);
  const over = await render(J(P('a', num(3)) + P('b', num(3))), numbering);
  ok('Word: w:lvlOverride with its own level wins (format and start)', over.got === '<ol type="I" start="4"><li data-dx-mark="">a</li><li data-dx-mark="">b</li></ol>', over.got);
  const H = (n, t, p = '') => P(t, `<w:pStyle w:val="H${n}"/>${p}`);
  const heads = await render(J(H(2, 'früh') + H(1, 'Eins') + H(2, 'A') + H(2, 'B') + H(3, 'tief') + H(1, 'Zwei') + H(2, 'C') + H(1, 'ohne', '<w:numPr><w:numId w:val="0"/></w:numPr>') + H(4, 'Punkt')),
    { ...numbering, 'word/styles.xml': `<w:styles ${NS}>${[1, 2, 3, 4].map(n => st('H' + n, 'heading ' + n, '', num(4, n - 1))).join('')}</w:styles>` }, `[...box.firstChild.children].map(e=>e.tagName+' '+e.textContent)`);
  ok('Word: numbered headings show their number as text', J(heads.got) === J(['H2 I.a) früh', 'H1 I. Eins', 'H2 I.a) A', 'H2 I.b) B', 'H3 1.2.1 tief', 'H1 II. Zwei', 'H2 II.a) C', 'H1 ohne', 'H4 Punkt']), heads.got);

  // ---- Word reader: layout taken over from the document
  const lay = (body, parts, ask) => render(J(body), parts, ask);
  const sect = (w, h, more = '', mar = '') => `<w:sectPr>${more}<w:pgSz w:w="${w}" w:h="${h}"/>${mar}</w:sectPr>`, BR = '<w:r><w:br w:type="page"/></w:r>';
  const sheets = `[...box.children].map(e=>[e.className,...['w','h','t','r','b','l'].map(k=>e.style.getPropertyValue('--dx'+k)),e.innerText||e.textContent].join())`;
  const sh = [await lay(P('x'), {}, sheets), await lay(P('x') + sect(8391, 11906, '', '<w:pgMar w:top="-720" w:right="30000" w:bottom="1in" w:left="2cm"/>'), {}, sheets), await lay(P('x') + sect('1;color:red', 'calc(1px)', '', '<w:pgMar w:top="99999999" w:left="url(x)"/>'), {}, sheets),
    await lay(P('eins', sect(11906, 16838)) + P('zwei', sect(16838, 11906)) + P('drei') + sect(11906, 16838, '<w:type w:val="continuous"/>'), {}, sheets)];
  ok('Word layout: size and margins of the sheet from w:sectPr, else A4; bad values are dropped, large ones clamped; a section starts a sheet unless continuous', J(sh.map(r => r.got)) === J([['dx-page,793.73,1122.53,94.47,94.47,94.47,94.47,x'], ['dx-page,559.4,793.73,48,223.76,96,75.6,x'], ['dx-page,793.73,1122.53,449.01,94.47,94.47,94.47,x'],
    ['dx-page,793.73,1122.53,94.47,94.47,94.47,94.47,eins', 'dx-page,1122.53,793.73,94.47,94.47,94.47,94.47,zweidrei']]), sh.map(r => r.got));
  const brk = await lay(`<w:p>${T('vor')}<w:r><w:rPr><w:b/></w:rPr><w:t>fett</w:t><w:br w:type="page"/><w:t>nach</w:t></w:r></w:p><w:p>${BR}</w:p>${P('drei')}<w:p><w:pPr><w:pStyle w:val="H"/></w:pPr>${BR}${T('Titel')}</w:p>${P('fünf', '<w:pageBreakBefore/>')}`
    + `<w:tbl><w:tr><w:tc><w:p>${T('z')}${BR}</w:p></w:tc></w:tr></w:tbl>`, { 'word/styles.xml': `<w:styles ${NS}>${st('H', 'heading 1', '', '')}</w:styles>` }, `[...box.children].map(e=>e.innerHTML)`);
  ok('Word layout: a manual page break starts a new sheet, also inside a paragraph, a bold run and before a heading; not in a table', J(brk.got.slice(0, 4)) === J(['<p>vor<strong>fett</strong></p>', '<p><strong>nach</strong></p>', '<p>drei</p>', '<h1>Titel</h1>']) && brk.got.length === 5 && brk.got[4].startsWith('<p>fünf</p>') && brk.got[4].includes('<p>z<hr class="dx-pb"></p>'), brk.got);
  const HR = [['column break', '<w:r><w:br w:type="column"/></w:r>'], ['VML line', '<w:r><w:pict xmlns:v="urn:v" xmlns:o="urn:o"><v:rect o:hr="t"/></w:pict></w:r>']], hrs = [];
  for (const [, hr] of HR) hrs.push((await lay(`<w:p>${hr}${BR}${T('nach')}</w:p>`, {}, `[...box.children].map(e=>e.innerHTML)`)).got);
  ok('Word layout: text behind a page break stays when only a line stands before it (column break, VML line)', J(hrs) === J(HR.map(() => ['<p><hr></p>', '<p>nach</p>'])), hrs);
  const css = `[...box.querySelectorAll('p,li')].map(e=>[e.textContent,e.className,e.getAttribute('style')||''].join('/'))`;
  const DEF = `<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:after="150" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`;
  const al = await lay(['left', 'center', 'right', 'end', 'both', 'constructor'].map(v => P(v, `<w:jc w:val="${v}"/>`)).join('') + P('ind', '<w:ind w:left="907" w:right="9in" w:hanging="99999"/>') + P('bad', '<w:ind w:left="1px;x" w:firstLine="red"/><w:spacing w:before="1e9" w:after="-5" w:line="x"/>'), {}, css);
  ok('Word layout: alignment and indents are classes and clamped numbers, nothing else', J(al.got) === J(['left//', 'center/dx-al-center/', 'right/dx-al-right/', 'end/dx-al-right/', 'both/dx-al-just/', 'constructor//', 'ind//margin-left: 9.998cqw; margin-right: 70.002cqw; text-indent: -25.617cqw;', 'bad//']), al.got);
  const sp = await lay(P('a') + '<w:p/>' + P('b', '<w:spacing w:before="300" w:after="0" w:line="240"/>') + P('c', '<w:pStyle w:val="C"/>') + P('d', '<w:pStyle w:val="C"/>'), { 'word/styles.xml': `<w:styles ${NS}>${DEF}${st('C', 'C', '', '<w:contextualSpacing/>')}</w:styles>` }, css);
  const s10 = 'margin-bottom: calc(10px*var(--mdz,1));';
  ok('Word layout: empty paragraphs stay, spacing from the document defaults, own values win, none between paragraphs with contextual spacing', J(sp.got) === J([`a//${s10} line-height: 1.83;`, `//${s10} line-height: 1.83;`, 'b//margin-top: calc(20px*var(--mdz,1));', 'c//line-height: 1.83;', `d//${s10} line-height: 1.83;`]), sp.got);
  const mk = [['bullet', ''], ['bullet', ' '], ['bullet', '-'], ['bullet', '\uf0b7', 'Symbol'], ['bullet', '\uf0fc', 'Wingdings'], ['bullet', '§', 'Wingdings'], ['bullet', '\uf020', 'Symbol'], ['bullet', 'o', 'Courier New'], ['none', ''], ['none', '%1.'], ['decimal', ''], ['decimal', '(%1)'], ['bullet', '•', '', '<w:vanish/>']];
  const marks = await lay(mk.map((m, i) => P('x', num(i + 1))).join(''), { 'word/numbering.xml': `<w:numbering ${NS}>${mk.map(([f, t, font, r = ''], i) => `<w:abstractNum w:abstractNumId="${i}"><w:lvl w:ilvl="0"><w:numFmt w:val="${f}"/><w:lvlText w:val="${t}"/><w:rPr>${font ? `<w:rFonts w:ascii="${font}"/>` : ''}${r}</w:rPr></w:lvl></w:abstractNum>`).join('')}${mk.map((m, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i}"/></w:num>`).join('')}</w:numbering>` }, `[...box.querySelectorAll('li')].map(e=>e.dataset.dxMark)`);
  ok('Word layout: list markers as in the document: blank, hidden and "none" show nothing, a dash stays a dash, symbol fonts get a common character', J(marks.got) === J(['', '', '-', '•', '✓', '▪', '', '◦', '', '', '', '(1)', '']), marks.got);
  const TB = (tblPr, tc = '') => `<w:tbl><w:tblPr>${tblPr}</w:tblPr>${[0, 1].map(r => `<w:tr>${[0, 1].map(c => `<w:tc><w:tcPr>${r + c ? '' : tc}</w:tcPr>${P('' + r + c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`, B = (...e) => e.map(k => `<w:${k} w:val="single"/>`).join('');
  const tb = await lay(TB('') + TB('<w:tblStyle w:val="G"/>') + TB(`<w:tblStyle w:val="G"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(k => `<w:${k} w:val="none"/>`).join('')}</w:tblBorders>`) + TB('', `<w:tcBorders>${B('bottom')}</w:tcBorders>`),
    { 'word/styles.xml': `<w:styles ${NS}><w:style w:type="table" w:styleId="G"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${B('top', 'start', 'bottom', 'end', 'insideH', 'insideV')}</w:tblBorders></w:tblPr></w:style></w:styles>` }, `[...box.querySelectorAll('table')].map(t=>[t,...t.querySelectorAll('td')].map(e=>e.className).join())`);
  ok('Word layout: a table has the lines of the document: none without borders, a grid from its style, single lines of a cell', J(tb.got) === J([',,,,', 'dx-br dx-bb,dx-bt dx-bl,dx-bt dx-bl,dx-bt dx-bl,dx-bt dx-bl', ',,,,', ',dx-bb,,,']), tb.got);
  const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:v="urn:v"', TXB = b => `<w:txbxContent>${b}</w:txbxContent>`;
  const box = b => `<w:r><mc:AlternateContent ${MC}><mc:Choice Requires="wps"><w:drawing>${TXB(b)}</w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape>${TXB(b)}</v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  const nested = await lay(`<w:p>${box(P('&lt;b&gt;eins') + P('zwei'))}${T('Text')}${box(`<w:p>${box(P('innen'))}</w:p>`)}</w:p><w:p>${box('<w:p/>')}</w:p>`, {});
  ok('Word layout: text boxes are shown once as text in front of their paragraph, nested ones too; an empty shape stays a placeholder', nested.got === '<div class="dx-tx"><p>&lt;b&gt;eins</p><p>zwei</p></div><div class="dx-tx"><div class="dx-tx"><p>innen</p></div><p></p></div><p>Text</p><p><span class="md-img" data-dx="[Objekt nicht angezeigt]">[Objekt nicht angezeigt]</span></p>', nested.got);
  const flood = await render(`'<w:p>'+${J(`<w:r><w:br w:type="page"/><w:t>x</w:t></w:r>`)}.repeat(20000)+'</w:p>'`, {}, `box.children.length`);
  ok('Word layout: thousands of page breaks do not freeze the window', flood.ms < 6000 && flood.got <= 1000 && flood.got > 1, flood);

  const deep = await render(`'<w:p><w:r><w:drawing><w:txbxContent><w:p/>'+'<a:x>'.repeat(4000)+'<a:blip/>'.repeat(200000)+'</a:x>'.repeat(4000)+'</w:txbxContent></w:drawing></w:r></w:p>'`);
  ok('Word: many deeply nested pictures in a text box do not freeze the window, note "shortened"', deep.ms < 4000 && deep.cut, { ms: deep.ms, cut: deep.cut });
  // ---- surface of a Markdown tab
  const size = (width, height = 800) => cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const media = (...f) => cdp('Emulation.setEmulatedMedia', { features: f.map(([name, value]) => ({ name, value })) });
  await size(1300);
  const text = '# Titel\n\nEin **fet**ter Wort und noch ein wort.\n\n' + Array.from({ length: 80 }, (_, i) => `Absatz ${i} mit etwas Text\n`).join('\n') + '\nletztes Wort\n';
  fs.writeFileSync(D('a.md'), text); await open('a.md');
  const z = await run(`const m=TAB.md,fs=e=>parseFloat(getComputedStyle(e).fontSize),r={};m.rd.focus();r.p=[key('+',{ctrlKey:true}),key('=',{ctrlKey:true})];r.up=[fs(m.doc),fs(m.ta)];
    key('0',{ctrlKey:true});r.zero=[fs(m.doc),fs(m.ta)];for(let i=0;i<9;i++)key('-',{ctrlKey:true});r.min=fs(m.doc);r.toast=toastText();key('0',{ctrlKey:true});return r`);
  ok('Zoom: Ctrl +/-/0 sizes the text of both views, 50 % is the smallest', J(z) === J({ p: [true, true], up: [18, 16.8], zero: [15, 14], min: 7.5, toast: 'Zoom 50 %' }), z);
  const seg = await run(`const m=TAB.md,r=[];m.rd.focus();const s=()=>r.push([m.view,$i('mdBtnRead').getAttribute('aria-pressed'),$i('mdBtnEdit').getAttribute('aria-pressed'),(document.activeElement===m.ta)+'']);
    key('e',{ctrlKey:true});s();key('у',{ctrlKey:true,code:'KeyE'});s();await w(400);const i=document.querySelector('#mdSeg .seg-ind').getBoundingClientRect(),b=$i('mdBtnRead').getBoundingClientRect();return{r,glide:Math.abs(i.left-b.left)<2&&Math.abs(i.width-b.width)<2}`);
  ok('Read/edit: one segmented control, Ctrl+E switches (also on a Cyrillic layout), the highlight follows', J(seg.r) === J([['edit', 'false', 'true', 'true'], ['read', 'true', 'false', 'false']]) && seg.glide, seg);
  const state = await run(`const t=TAB,r=[],h=$i('hdrSave'),s=()=>r.push([h.textContent,h.dataset.st,shown('hdrSave')]);s();type(t,t.md.base+'x');s();await mdSaveTab(t,false,true);s();setLang('en');await w(50);s();setLang('de');await w(50);s();const f=$i('fname').getBoundingClientRect(),b=h.getBoundingClientRect();const pos=[h.parentNode===$i('fname').parentNode,b.left>=f.right&&b.left-f.right<20,b.top<f.bottom&&b.bottom>f.top,/espeichert/.test($i('mdArea').innerText)];return{r,auto:shown('autoHdr'),role:h.getAttribute('role'),pos}`);
  ok('Save state in the header next to the file name, as for a PDF (de/en), autosave switch visible', J(state) === J({ r: [['Gespeichert', 'saved', true], ['Nicht gespeichert', 'dirty', true], ['Gespeichert', 'saved', true], ['Saved', 'saved', true], ['Gespeichert', 'saved', true]], auto: true, role: 'status', pos: [true, true, true, false] }), state);
  const narrow = [];
  for (const w of [860, 420]) { await size(w); narrow.push(await run(`type(TAB,TAB.md.base+'y');await w(200);const y=[...$i('mdBar').querySelectorAll('button')].map(b=>b.getBoundingClientRect()),hd=['bSave','mdSaveAs'].map(i=>$i(i).getBoundingClientRect());const r={row:y.every(b=>Math.abs(b.top+b.height/2-y[0].top-y[0].height/2)<2),fits:[...y,...hd].every(b=>b.left>=0&&b.right<=innerWidth&&b.width>=24),label:$i('mdBtnRead').getAttribute('aria-label'),text:shown('mdBtnRead')&&$i('mdBtnRead').querySelector('span').getClientRects().length,pill:document.querySelector('#mdSeg .seg-ind').getClientRects().length};type(TAB,TAB.md.base);return r`)); }
  ok('Narrow window (860 and 420 px): one row, read/edit as icons with a name', narrow.every(r => r.row && r.fits && r.label === 'Lesen' && r.text === 0 && r.pill === 1), narrow);
  await size(1300);
  await media(['forced-colors', 'active']);
  const fc = await run(`const m=TAB.md;type(TAB,m.base+'z');key('e',{ctrlKey:true});toast('Hallo');await w(400);const cs=e=>getComputedStyle(e),td=cs(document.querySelector('.tab.on .td')),t=cs(document.querySelector('.toast'));
    const r={dot:td.backgroundColor!==cs(document.querySelector('.tab.on')).backgroundColor,toast:t.borderTopWidth+t.borderTopStyle,ta:cs(m.ta).outlineStyle};mdView(TAB,'read');const probe=document.createElement('i');probe.style.cssText='forced-color-adjust:none;color:CanvasText;background:Canvas';document.body.append(probe);r.doc=cs(m.doc).backgroundColor===cs(probe).backgroundColor&&cs(m.doc).color===cs(probe).color;probe.remove();type(TAB,m.base);mdView(TAB,'read');return r`);
  ok('Forced colors: unsaved dot in the tab, toast border and text field focus are visible', J(fc) === J({ dot: true, toast: '1pxsolid', ta: 'solid', doc: true }), fc);
  await media();

  // ---- find
  const find = (q, more = '') => run(`$i('mdFindIn').value=${J(q)};mfRun();${more};return{n:MF.hits.length,cur:MF.cur,count:$i('mdFindCnt').textContent,marks:(CSS.highlights.get('md-find')||{size:0}).size}`);
  const f1 = await run(`const m=TAB.md;m.rd.scrollTop=0;m.rd.focus();const r={p:key('f',{ctrlKey:true})};await w(50);r.focus=document.activeElement.id;r.open=shown('mdFind');r.pdf=FD.open;return r`);
  ok('Find: Ctrl+F opens the bar with the focus in the field, not the PDF search', J(f1) === J({ p: true, focus: 'mdFindIn', open: true, pdf: false }), f1);
  const f2 = [await find('WORT'), await find('fetter  wort'), await find('Titel Ein'), await find('.*'), await find('gibt es nicht')];
  ok('Find: case and spaces do not matter, across bold text, not across paragraphs, no pattern characters', J(f2.map(r => [r.n, r.count, r.marks])) === J([[3, '1 von 3', 3], [1, '1 von 1', 1], [0, 'Keine Treffer', 0], [0, 'Keine Treffer', 0], [0, 'Keine Treffer', 0]]), f2);
  const f3 = await run(`const m=TAB.md,c=()=>$i('mdFindCnt').textContent,r=[],seen=()=>{const a=mfRange(MF.hits[MF.cur],true).getBoundingClientRect(),b=mfScroller().getBoundingClientRect();return a.top>=b.top&&a.bottom<=b.bottom};
    document.documentElement.dataset.motion='off';$i('mdFindIn').value='wort';$i('mdFindIn').focus();key('Enter');r.push(c());key('Enter');r.push(c());key('F3');await w(100);r.push(c(),seen(),m.rd.scrollTop>500);key('Enter');r.push(c());key('Enter',{shiftKey:true});r.push(c());return r`);
  ok('Find: Enter, Shift+Enter and F3 step around the hits, the hit is scrolled into view', J(f3) === J(['1 von 3', '2 von 3', '3 von 3', true, true, '1 von 3', '3 von 3']), f3);
  const f4 = await run(`const m=TAB.md,r={};m.ta.scrollTop=0;m.sEdit=0;key('e',{ctrlKey:true});await w(100);const mir=m.pane.querySelector('.md-mir');r.count=MF.hits.length;r.same=[mir.scrollHeight===m.ta.scrollHeight,mir.clientWidth===m.ta.clientWidth];
    $i('mdFindIn').focus();MF.cur=1;key('Enter');await w(150);r.scroll=m.ta.scrollTop>500&&mir.scrollTop===m.ta.scrollTop;
    type(TAB,m.ta.value+'noch ein Wort');await w(300);r.live=[MF.hits.length,MF.cur];key('Escape');await w(50);r.sel=m.ta.value.slice(m.ta.selectionStart,m.ta.selectionEnd);r.focus=document.activeElement===m.ta;r.closed=!MF.open&&!CSS.highlights.size&&!m.pane.querySelector('.md-mir');
    type(TAB,m.base);mdView(TAB,'read');return r`);
  ok('Find: edit view marks through a copy that lines up with the text field, follows typing, Esc selects the hit', J(f4) === J({ count: 3, same: [true, true], scroll: true, live: [4, 2], sel: 'Wort', focus: true, closed: true }), f4);
  const caret = await run(`const m=TAB.md,r=[],at=()=>[m.ta.selectionStart,m.ta.selectionEnd];mdView(TAB,'edit');mdFindOpen();$i('mdFindIn').value='wort';mfRun();m.ta.focus();m.ta.setSelectionRange(3,3);key('Escape');r.push(at(),!MF.open);
    mdFindOpen();$i('mdFindIn').value='wort';mfRun();m.ta.setSelectionRange(0,0);type(TAB,'neu '+m.ta.value);m.ta.setSelectionRange(4,4);$i('mdFindX').focus();$i('mdFindX').click();r.push(at(),document.activeElement===m.ta);type(TAB,m.base);mdView(TAB,'read');return r`);
  ok('Find: closing leaves the caret alone while typing in the text, and when the text changed since the search', J(caret) === '[[3,3],true,[4,4],true]', caret);
  const big = await run(`const m=TAB.md;type(TAB,'ab '.repeat(300000));mdView(TAB,'read');m.rd.scrollTop=0;mdFindOpen();$i('mdFindIn').value='ab';const t=performance.now();mfRun();const ms=performance.now()-t,r=[$i('mdFindCnt').textContent,ms<3000];mdFindClose();type(TAB,m.base);mdView(TAB,'edit');mdView(TAB,'read');return r`);
  ok('Find: at most 5000 hits are marked in a large text', J(big) === J(['1 von 5000+', true]), big);

  // ---- Word tab
  fs.writeFileSync(D('w.docx'), zip([{ name: 'word/document.xml', data: docXml(P('Do\u00adku eins') + `<w:p>${T('Zeile')}<w:r><w:br/></w:r>${T('zwei')}</w:p>`) },
    { name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: '_rels/.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' }]));
  await run('mdFindOpen()'); await open('w.docx', 'docx');
  const wd = await run(`for(let i=0;i<300&&!(TAB.md.pg&&!TAB.md.vp)&&!TAB.md.noView;i++)await w(100);const r={pages:!!TAB.md.pg&&TAB.md.rd.hidden,closed:!MF.open&&!shown('mdFind'),auto:shown('autoHdr'),seg:shown('mdSeg'),state:shown('hdrSave'),ro:shown('dxRo'),copy:shown('dxSave')||shown('bSave')||shown('mdSaveAs')};key('f',{ctrlKey:true});const n=q=>{$i('mdFindIn').value=q;mfRun();return MF.hits.length};
    r.n=[n('doku'),n('zeilezwei'),n('zeile zwei')];key('Escape');r.focus=document.activeElement===dxRead(TAB.md);key('+',{ctrlKey:true});r.fs=parseFloat(getComputedStyle(TAB.md.doc).fontSize);key('0',{ctrlKey:true});return r`);
  ok('Word tab: find (soft hyphen skipped, line break is a space) and zoom work on the pages, nothing to save in the header, no autosave switch; the search of the other tab was closed', J(wd) === J({ pages: true, closed: true, auto: false, seg: true, state: false, ro: false, copy: false, n: [1, 0, 1], focus: true, fs: 16.5 }), wd);

  // ---- read-only file
  fs.writeFileSync(D('ro.md'), 'fest\n'); fs.chmodSync(D('ro.md'), 0o444); await open('ro.md');
  const lock = await run(`const r=[TAB.md.locked,shown('mdLocked'),/Speichern unter/.test($i('mdLocked').textContent)];await tabClose(TAB);r.push(shown('mdLocked'));return r`);
  ok('Read-only .md: visible note with "save as", gone with the tab', J(lock) === '[true,true,true,false]', lock);

  // ---- recovered text: discard and undo
  fs.writeFileSync(D('r.md'), 'alt\n'); await open('r.md');
  await run(`type(TAB,'neu\\n');await w(3300)`); await kill(); await start(); await run(`$i('langDlg').hidden=true;await w(1000)`);
  const bar = `[shown('mdRestored'),shown('mdDiscard'),shown('mdUndisc'),TAB.md.ta.value,TAB.md.dirty,TAB.md.paused,document.activeElement.id]`;
  const rec = await run(`const t=TABS.find(t=>t.md&&t.md.name==='r.md');if(!t)return null;if(t!==TAB)await tabSwitch(t);flip(true);const r=[$i('mdRestored').getAttribute('role'),${bar}];$i('mdDiscard').click();r.push(${bar},TAB.md.doc.textContent);$i('mdUndisc').click();r.push(${bar});await w(3300);return r`);
  ok('Recovered text: "discard" shows the saved text, "undo" brings it back unsaved and still paused', J(rec) === J(['status', [true, true, false, 'neu\n', true, true, rec?.[1]?.[6]], [true, false, true, 'alt\n', false, false, 'mdUndisc'], 'alt', [true, true, false, 'neu\n', true, true, 'mdDiscard']]) && rd('r.md') === 'alt\n', rec);
  const rec2 = await run(`$i('mdDiscard').click();type(TAB,'getippt\\n');const r=[shown('mdRestored')];await w(3300);r.push(TAB.md.dirty);return r`);
  ok('Recovered text: after "discard" typing goes on as usual, autosave included', J(rec2) === '[false,false]' && rd('r.md') === 'getippt\n', rec2);

  // ---- recovered text whose file was changed by another program
  fs.writeFileSync(D('s.md'), 'alt\n'); await run('flip(false)'); await open('s.md');
  await run(`type(TAB,'neu\\n');await w(3300)`); await kill(); fs.writeFileSync(D('s.md'), 'fremder Text\n'); await start(); await run(`$i('langDlg').hidden=true;await w(1000)`);
  const sg = await run(`const t=TABS.find(t=>t.md&&t.md.name==='s.md');if(!t)return null;if(t!==TAB)await tabSwitch(t);const r=[],auto=()=>werkbank.mdSave(t.id,t.md.ta.value,false,true);r.push(!!(await auto()).changed);
    $i('mdDiscard').click();r.push(t.md.ta.value);$i('mdUndisc').click();r.push(t.md.ta.value,!!(await auto()).changed);await w(300);r.push(t.md.hasDraft);return r`);
  const kept = fs.readdirSync(profile, { recursive: true }).filter(f => /md-drafts.*\.json$/.test(f)).map(f => JSON.parse(fs.readFileSync(path.join(profile, f), 'utf8'))).find(d => d.p === D('s.md'));
  ok('Recovered text: "undo" writes the draft again at once', kept?.text === 'neu\n', kept);
  const sg2 = await run(`const t=TAB,r=[];$i('mdDiscard').click();r.push(/bis du weiterschreibst/.test($i('mdRestored').innerText));flip(true);type(t,'getippt\\n');await w(3300);r.push(t.md.dirty);return r`);
  ok('Recovered text, file changed outside: "discard" goes on from the new file (autosave works), "undo" keeps it protected', J(sg) === J([true, 'fremder Text\n', 'neu\n', true, true]) && J(sg2) === '[true,false]' && rd('s.md') === 'getippt\n', [sg, sg2, rd('s.md')]);

  // ---- split view: tabs dragged with the mouse, for every kind of tab
  await kill(); await start(); await run(`$i('langDlg').hidden=true;flip(false);await w(500)`);
  fs.writeFileSync(D('one.docx'), zip([{ name: 'word/document.xml', data: docXml(P('Erstes Word')) }])); fs.writeFileSync(D('two.docx'), zip([{ name: 'word/document.xml', data: docXml(P('Zweites Word')) }]));
  fs.writeFileSync(D('m1.md'), '# Erste Notiz\n'); fs.writeFileSync(D('m2.md'), '# Zweite Notiz\n');
  await run(`for(const n of['pa.pdf','pb.pdf']){const d=await PDFLib.PDFDocument.create();d.addPage([300,400]);const b=await d.save();await tabOpenWith(()=>tabLoad(b,n))}await w(300)`);
  await open('one.docx', 'docx'); await open('two.docx', 'docx'); await open('m1.md'); await open('m2.md');
  const NAME = `const nameOf=t=>!t?'':t.md?t.md.name:t===TAB?S.name:t.snap?t.snap.name:'?',byName=n=>TABS.find(t=>nameOf(t)===n);`;
  const split = () => run(`${NAME}for(let i=0;i<60&&(tabBusy||(SPV.on&&!SPV.md&&!document.querySelector('#spvBody canvas')));i++)await w(50);return[nameOf(TAB),SPV.on?nameOf(TABS.find(t=>'tab:'+t.id===SPV.src))||SPV.src:'',shown('spvPane')?$i('spvBody').innerText.trim().split('\\n')[0]+($i('spvBody').querySelector('canvas')?' pdf':''):'']`);
  const mouse = (type, x, y, buttons) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
  const drag = async (front, name, side) => {
    const g = await run(`${NAME}if(SPV.on)spvOpen(false);if(nameOf(TAB)!==${J(front)})await tabSwitch(byName(${J(front)}));await w(100);const r=document.querySelector('.tab[data-id="'+byName(${J(name)}).id+'"]').getBoundingClientRect(),b=$i('wrap').getBoundingClientRect();return[r.x+30,r.y+r.height/2,b.x+b.width*${side === 'right' ? .8 : .2},b.y+b.height/2]`);
    await mouse('mousePressed', g[0], g[1], 1); for (let i = 1; i <= 6; i++) await mouse('mouseMoved', g[0] + (g[2] - g[0]) * i / 6, g[1] + (g[3] - g[1]) * i / 6, 1);
    await mouse('mouseReleased', g[2], g[3], 0); await sleep(300); return split();
  };
  const sv = []; for (const [front, name, side] of [['pa.pdf', 'pb.pdf', 'right'], ['pa.pdf', 'one.docx', 'right'], ['pa.pdf', 'm1.md', 'right'], ['one.docx', 'two.docx', 'right'], ['one.docx', 'pb.pdf', 'right'], ['m1.md', 'm2.md', 'right'], ['m2.md', 'm2.md', 'right'], ['pa.pdf', 'pb.pdf', 'left'], ['two.docx', 'm1.md', 'left'], ['pa.pdf', 'pa.pdf', 'left']]) sv.push(await drag(front, name, side));
  ok('Split view: a tab dragged to the right or left half stands next to the other one (PDF, Word, Markdown)', J(sv) === J([['pa.pdf', 'pb.pdf', '1 pdf'], ['pa.pdf', 'one.docx', 'Erstes Word'], ['pa.pdf', 'm1.md', 'Erste Notiz'], ['one.docx', 'two.docx', 'Zweites Word'], ['one.docx', 'pb.pdf', '1 pdf'], ['m1.md', 'm2.md', 'Zweite Notiz'], ['m1.md', 'm2.md', 'Zweite Notiz'],
    ['pb.pdf', 'pa.pdf', '1 pdf'], ['m1.md', 'two.docx', 'Zweites Word'], ['pa.pdf', 'pb.pdf', '1 pdf']]), sv);
  await drag('m1.md', 'm2.md', 'right');
  const sd = await run(`${NAME}const r=[],st=()=>r.push([nameOf(TAB),nameOf(TABS.find(t=>'tab:'+t.id===SPV.src)),TABS.filter(tabDirty).map(nameOf).join(),$i('spvBody').innerText.trim()]);type(TAB,'# Neu eins\\n');st();await spvSwap();await w(100);st();type(TAB,'# Neu zwei\\n');await tabSwitch(byName('pa.pdf'));await w(100);st();
    pushHist();S.pages[0].objs.push({type:'rect',x:20,y:20,w:50,h:30,color:'#000000',lw:1,fill:'none'});markDirty();await spvSwap();await w(300);r.push([nameOf(TAB),TABS.filter(tabDirty).map(nameOf).join(),TAB.md.ta.value,byName('pa.pdf').snap.objs[0].length,byName('m1.md').md.ta.value]);
    const hs=$i('hdrSave'),sh=[];for(const n of['pa.pdf','one.docx','pb.pdf','m2.md']){await tabSwitch(byName(n));await w(50);applyDesign(true);sh.push([hs.dataset.st,shown('hdrSave'),shown('dxRo')].join())}r.push(sh);await tabSwitch(byName('m1.md'));spvOpenSrc('tab:'+byName('pa.pdf').id);await w(300);
    await tabClose(TABS.find(t=>'tab:'+t.id===SPV.src));await tabClose(TABS.find(t=>'tab:'+t.id===SPV.src));await w(100);r.push([SPV.on,TABS.length]);return r`);
  ok('Split view: swapping and switching keep text, objects and unsaved state with their own document; closing the right tab ends it', J(sd) === J([['m1.md', 'm2.md', 'm1.md', 'Zweite Notiz'], ['m2.md', 'm1.md', 'm1.md', 'Neu eins'], ['pa.pdf', 'm1.md', 'm1.md,m2.md', 'Neu eins'],
    ['m1.md', 'pa.pdf,m1.md,m2.md', '# Neu eins\n', 1, '# Neu eins\n'], ['dirty,true,false', 'saved,false,false', 'saved,true,false', 'dirty,true,false'], [false, 5]]) && rd('m1.md') === '# Erste Notiz\n' && rd('m2.md') === '# Zweite Notiz\n', sd);
  const live = await run(`${NAME}await tabSwitch(byName('m2.md'));spvOpenSrc('self');type(TAB,'# Vorschau\\n');await w(500);const r=[$i('spvBody').innerText.trim(),SPV.src,!!$i('spvBody').querySelector('input:not(:disabled),textarea')];spvOpen(false);return r`);
  ok('Split view: the text on the left and its own preview on the right, which follows the typing', J(live) === J(['Vorschau', 'self', false]), live);

  // ---- task boxes in the right column: they change the document shown there, never the one on the left
  fs.writeFileSync(D('t1.md'), '- [ ] links a\n- [ ] links b\n'); fs.writeFileSync(D('t2.md'), 'Text\n\n- [ ] rechts a\n- [x] rechts b\n');
  await open('t1.md'); await open('t2.md');
  const TX = `${NAME}const t1=byName('t1.md'),t2=byName('t2.md'),st=()=>[t1.md.ta.value,t1.md.dirty,t2.md.ta.value,t2.md.dirty],box=i=>$i('spvBody').querySelectorAll('input[type=checkbox]')[i];`;
  const tick = async i => { const p = await run(`${TX}const r=box(${i}).getBoundingClientRect();return[r.x+r.width/2,r.y+r.height/2]`); await mouse('mousePressed', p[0], p[1], 1); await mouse('mouseReleased', p[0], p[1], 0); await sleep(400); };
  const T1 = '- [ ] links a\n- [ ] links b\n', T2 = 'Text\n\n- [ ] rechts a\n- [x] rechts b\n', T2x = T2.replace('[ ]', '[x]');
  for (const left of ['t1.md', 'pb.pdf']) {
    await run(`${TX}await tabSwitch(byName(${J(left)}));spvOpenSrc('tab:'+t2.id);${left === 't1.md' ? "mdView(t1,'edit',true);" : 'window.__pd=[S.dirty,H.u.length];'}await w(200)`); await tick(0);
    const a = await run(`${TX}if(nameOf(TAB)!==${J(left)})return'wrong tab '+nameOf(TAB);return[...st(),box(0).checked,document.activeElement===box(0)]`);
    const u = await run(`${TX}const k=key('z',{ctrlKey:true});return[k,...st(),box(0).checked,$i('spvBody').contains(document.activeElement)]`);
    const y = await run(`${TX}const k=key('y',{ctrlKey:true});return[k,...st(),box(0).checked]`);
    const s = await run(`${TX}const k=key('s',{ctrlKey:true});await w(500);return[k,...st()${left === 't1.md' ? '' : ',J2(__pd)===J2([S.dirty,H.u.length])'}]`.replaceAll('J2', 'JSON.stringify'));
    ok(`Task boxes on the right (left: ${left}): a click, undo, redo and save change only the right document`, J(a) === J([T1, false, T2x, true, true, true]) && J(u) === J([true, T1, false, T2, false, false, true]) && J(y) === J([true, T1, false, T2x, true, true]) && J(s) === J([true, T1, false, T2x, false, ...(left === 't1.md' ? [] : [true])]) && rd('t2.md') === T2x && rd('t1.md') === T1, [a, u, y, s]);
    await tick(0); await run(`${TX}await mdSaveTab(t2,false,true);spvOpen(false)`);
  }
  // tick on the right, then draw on the left: the keys belong to the PDF again. An unsaved PDF would open a dialog, so save() is only recorded
  await run(`${TX}await tabSwitch(byName('pb.pdf'));spvOpenSrc('tab:'+t2.id);await w(300);setTool('rect');window.__sv=[];window.__save=save;save=async a=>{__sv.push(!!a);return true}`); await tick(0);
  const dl = [await run(`${TX}window.__m2=t2.md.ta.value;const r=$('#pages').querySelector('.page').getBoundingClientRect();window.__n=S.pages[0].objs.length;window.__xy=[Math.max(r.left,0)+60,Math.max(r.top,$i('viewer').getBoundingClientRect().top)+60];return[$i('spvBody').contains(document.activeElement),t2.md.dirty]`)];
  const xy = await ev('__xy'); await mouse('mousePressed', xy[0], xy[1], 1); for (let i = 1; i <= 5; i++) await mouse('mouseMoved', xy[0] + 16 * i, xy[1] + 10 * i, 1); await mouse('mouseReleased', xy[0] + 80, xy[1] + 50, 0); await sleep(300);
  const chordL = async (key, code, vk) => { for (const type of ['rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, modifiers: 2 }); await sleep(400); };
  const dlS = () => run(`${TX}return[S.pages[0].objs.length-__n,t2.md.ta.value===__m2,t2.md.dirty,__sv.length]`);
  dl.push(await dlS()); await chordL('z', 'KeyZ', 90); dl.push(await dlS()); await chordL('s', 'KeyS', 83); dl.push(await dlS());
  await run(`${TX}save=__save;setTool('select');await mdSaveTab(t2,false,true);spvOpen(false)`);
  ok('Task box ticked on the right, then drawn on the PDF on the left (mouse): Ctrl+Z and Ctrl+S belong to the PDF', J(dl) === J([[true, true], [1, true, true, 0], [0, true, true, 0], [0, true, true, 1]]), dl);
  // the focus on the right: no key or paste edits the PDF on the left, the column keeps scrolling
  await run(`${TX}await tabSwitch(byName('pb.pdf'));spvOpenSrc('tab:'+t2.id);await w(300);setTool('select');pushHist();S.pages[0].objs.push({type:'rect',x:40,y:40,w:50,h:30,color:'#000000',lw:1,fill:'none'});markDirty();selectItems(0,[S.pages[0].objs.at(-1)]);redraw(0)`);
  const fr = await run(`${TX}const P=S.pages[0],sn=()=>JSON.stringify([P.objs,S.tool]),a=sn(),r=[];copySel();$i('spvBody').firstChild.focus();
    r.push([key('Delete'),key('Backspace'),key('ArrowDown'),key('ArrowRight',{shiftKey:true}),key('d',{ctrlKey:true}),key('a',{ctrlKey:true}),key('r')].some(x=>x),sn()===a);
    const d=new DataTransfer();d.setData('application/x-layr',CLIP.stamp);document.activeElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));r.push(sn()===a);
    document.activeElement.blur();selectItems(0,[P.objs.at(-1)]);const n=P.objs.length;key('Delete');r.push(n-P.objs.length);spvOpen(false);return r`);
  ok('Split view, focus on the right: Delete, arrows, duplicate, tool keys and paste leave the PDF on the left alone', J(fr) === J([false, true, true, 1]), fr);
  await run(`${TX}await tabSwitch(t1);mdView(t1,'read');spvOpenSrc('self');await w(100)`); await tick(1);
  const own = await run(`${TX}const r=[...st().slice(0,2),t1.md.doc.querySelectorAll('input')[1].checked];t1.md.doc.querySelectorAll('input')[0].click();await w(400);r.push(box(0).checked,box(1).checked);flip(true);mdPlan(t1);await w(3300);flip(false);r.push(t1.md.dirty);spvOpen(false);return r`);
  ok('Task boxes on the right: the same document in both columns stays in step, autosave writes it', J(own) === J([T1.replace('[ ] links b', '[x] links b'), true, true, true, true, false]) && rd('t1.md') === T1.replaceAll('[ ]', '[x]'), [own, rd('t1.md')]);
  await run(`${TX}await tabClose(t1);await tabClose(t2)`);

  // ---- one "Open" for PDF, Markdown and Word
  const menu = tab => run(`${NAME}await tabSwitch(byName(${J(tab)}));if(nameOf(TAB)!==${J(tab)})return'wrong tab';$i('bFileMenu').click();await w(50);const r=[...document.querySelectorAll('#ctx .hm-l')].map(e=>e.textContent),b=[...document.querySelectorAll('#ctx button')].find(b=>b.querySelector('.hm-l').textContent==='Öffnen');let n=0;const o=fileIn.click;fileIn.click=()=>n++;b&&b.click();key('o',{ctrlKey:true});delete fileIn.click;await w(300);return[r.filter(t=>/öffnen/i.test(t)).join(),n]`);
  const pick3 = async n => { const o = await cdp('Runtime.evaluate', { expression: 'fileIn' }); await cdp('DOM.setFileInputFiles', { files: [D(n)], objectId: o.result.result.objectId }); await sleep(1200); return run(`${NAME}const r=[nameOf(TAB),TAB.md?!!TAB.md.ro:'pdf'];return r`); };
  fs.writeFileSync(D('all.md'), '# x\n'); fs.writeFileSync(D('no.doc'), 'x'); fs.copyFileSync(D('one.docx'), D('all.docx'));
  fs.writeFileSync(D('all.pdf'), Buffer.from(await run(`const d=await PDFLib.PDFDocument.create();d.addPage([300,400]);return[...await d.save()]`)));
  const mn = [await menu('pb.pdf'), await menu('m2.md'), await ev('fileIn.accept')], op = [];
  for (const n of ['all.pdf', 'all.md', 'all.docx', 'no.doc']) op.push(await pick3(n)); op.push(await run(`const r=/nur im Format .docx/.test(toastText());for(const n of['all.pdf','all.md','all.docx'])await tabClose(TABS.find(t=>(t.md?t.md.name:t===TAB?S.name:t.snap.name)===n));return r`));
  ok('Open: one menu entry and Ctrl+O lead to one dialog for .pdf, .md and .docx; each type opens in its own kind of tab, .doc is refused', J(mn.slice(0, 2)) === J([['Öffnen', 2], ['Öffnen', 2]]) && ['.pdf', '.md', '.markdown', '.docx'].every(x => mn[2].split(',').includes(x)) && J(op) === J([['all.pdf', 'pdf'], ['all.md', false], ['all.docx', true], ['all.docx', true], true]), [mn, op]);

  // ---- new sheet from the "+", from the File menu and with Ctrl+Alt+N, also while a Markdown or Word tab is in front
  const ns = []; for (const [tab, how] of [['pb.pdf', '+'], ['m2.md', '+'], ['one.docx', 'menu'], ['m2.md', 'key']]) ns.push(await run(`${NAME}await tabSwitch(byName(${J(tab)}));if(nameOf(TAB)!==${J(tab)})return'wrong tab';const had=TABS.map(nameOf),text=byName('m2.md').md.ta.value;NS.mode='add';
    ${how === 'key' ? `TAB.md.rd.focus();key('n',{ctrlKey:true,altKey:true})` : `${how === '+' ? `document.querySelector('.tplus')` : `$i('bFileMenu')`}.click();await w(50);[...document.querySelectorAll('#ctx button')].find(b=>b.querySelector('.hm-l').textContent==='Neues Blatt').click()`};
    await w(200);const open=!$i('newDlg').hidden&&NS.mode==='doc';$i('nName').value='Leer';$i('nOk').click();for(let i=0;i<80&&(TABS.length===had.length||tabBusy);i++)await w(50);await w(200);
    const r=[open,nameOf(TAB),!MDON(),S.isNew,S.pages.length,S.dirty,had.every(n=>byName(n)),byName('m2.md').md.ta.value===text];await tabClose(TAB);await w(400);r.push(TABS.length===had.length);return r`));
  ok('New sheet: "+", File menu and Ctrl+Alt+N open a blank PDF in a new tab, also from a Markdown or Word tab', ns.every(r => J(r) === J([true, 'Leer.pdf', true, true, 1, false, true, true, true])), ns);

  const nr = await run(`const real=toast,seen=[],n=TABS.length;toast=(t,e)=>{seen.push(t);return real(t,e)};try{openNewDlg('doc');$i('nName').value='Nie';tabBusy=true;$i('nOk').click();await w(1200)}finally{tabBusy=false;toast=real}return[seen.some(t=>/Bitte kurz warten/.test(t)),seen.some(t=>/ist angelegt/.test(t)),TABS.length===n]`);
  ok('New sheet: refused while another tab action runs, no message that it was created', J(nr) === '[true,false,true]', nr);

  // ---- messages: nothing is said about annotations being editable again; "Show hints" off hides tips only
  const say = await run(`${NAME}await tabSwitch(byName('pb.pdf'));const real=toast,seen=[];toast=(t,e)=>{seen.push(t);return real(t,e)};const r={};
    try{pushHist();S.pages[0].objs.push({type:'rect',x:20,y:20,w:50,h:30,color:'#000000',lw:1,fill:'none'});markDirty();const out=await buildOutput();await tabOpenWith(()=>tabLoad(out,'again.pdf'));await w(300);r.open=[S.pages[0].objs.length,seen.slice()];await tabClose(TAB);await w(200);
      await tabSwitch(byName('m2.md'));$i('studio').hidden=true;const all=async()=>{seen.length=0;mdZoom(1.1);mdZoom(1);await loadFile(new File(['x'],'x.txt'));await mdSaveCur(false);type(TAB,TAB.md.base+'z');await mdSaveCur(false);return seen.map(t=>/^Zoom/.test(t)?'hint':/Bitte eine PDF-/.test(t)?'warning':/Keine Änd/.test(t)?'nochange':/^Gespeichert in/.test(t)?'saved':t).join()};
      r.on=[design.info,await all()];$i('dInfo').querySelector('[data-v=off]').click();r.off=[JSON.parse(localStorage.getItem('pdfwerkbank:design')).info,await all()];seen.length=0;$i('dToastTest').click();r.test=seen.length;$i('dInfo').querySelector('[data-v=on]').click();
    }finally{toast=real}r.en=[I18N_EN['Hinweise anzeigen'],!!I18N_EN[$i('dInfo').nextElementSibling.textContent]];return r`);
  ok('Messages: a Layr PDF opens without one; "Show hints" off hides tips, warnings and save messages stay', J(say) === J({ open: [1, []], on: ['on', 'hint,hint,warning,nochange,saved'], off: ['off', 'warning,nochange,saved'], test: 1, en: ['Show hints', true] }), say);

  // ---- paper colours: Word white, Markdown in the colour of the sheet, whatever the design of Layr or of the system
  const paper = [], SH = { white: 'rgb(255, 255, 255)', paper: 'rgb(251, 244, 226)', gray: 'rgb(236, 238, 241)', mint: 'rgb(232, 245, 238)', night: 'rgb(32, 38, 45)' };
  for (const sys of ['light', 'dark']) { await media(['prefers-color-scheme', sys]); paper.push(...await run(`${NAME}const lum=c=>{const e=document.createElement('canvas').getContext('2d');e.fillStyle=c;e.fillRect(0,0,1,1);const d=e.getImageData(0,0,1,1).data.slice(0,3).map(v=>v);const f=v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4};return .2126*f(d[0])+.7152*f(d[1])+.0722*f(d[2])};
    const con=(a,b)=>{const x=lum(a),y=lum(b);return(Math.max(x,y)+.05)/(Math.min(x,y)+.05)},SH=${J(SH)},bad=[],keep={...design},m=byName('m2.md').md;await tabSwitch(byName('one.docx'));spvOpenSrc('tab:'+byName('m2.md').id);
    const chk=(name,want,word)=>{for(const e of[m.doc,m.ta,$i('spvBody').querySelector('.md-doc')]){const c=getComputedStyle(e);if(c.backgroundColor!==want||con(c.color,c.backgroundColor)<7)bad.push(name+' '+e.className+' '+c.backgroundColor+' '+c.color)}
      const w=getComputedStyle(byName('one.docx').md.doc.firstChild);if(w.backgroundColor!==SH.white||con(w.color,w.backgroundColor)<7)bad.push(name+' word '+w.backgroundColor)};
    for(const t of['system','light','dark'])for(const s in SH)for(const p of['sheet','dark']){Object.assign(design,{theme:t,sheet:s,mdpage:p});applyDesign(false);chk(['${sys}',t,s,p].join(' '),p==='dark'?SH.night:SH[s])}
    Object.assign(design,{sheet:'white',mdpage:'sheet'});nightSet(true);chk('${sys} night mode',SH.night);nightSet(false);design=keep;applyDesign(true);spvOpen(false);return bad`)); }
  await media();
  ok('Paper: Markdown has the colour of the sheet in every design, "always dark" and the page night mode make it dark, Word stays white, text readable', paper.length === 0, paper);
  const pg = await run(`const r=[];for(const v of['dark','sheet']){$i('dMdPage').querySelector('[data-v='+v+']').click();r.push(document.documentElement.dataset.mdpage,JSON.parse(localStorage.getItem('pdfwerkbank:design')).mdpage)}for(const v of['app','light'])r.push(dSan({...design,mdpage:v}).mdpage);return r`);
  ok('Paper: the choice for Markdown pages is applied and stored; the values of earlier versions become "like the sheet"', J(pg) === '["dark","dark","sheet","sheet","sheet","sheet"]', pg);

  // ---- Word sheets on the screen: window, right column, zoom, night, forced colours, find
  const LV = `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="-"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val=""/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:lvlOverride></w:num>`;
  fs.writeFileSync(D('lay.docx'), zip([{ name: 'word/document.xml', data: docXml(P('Datum', '<w:jc w:val="right"/>') + '<w:p/>' + P('Punkt', num(1)) + P('ohne', num(2)) + P('Weit', '<w:ind w:left="5670"/>') + `<w:tbl><w:tr><w:tc>${P('Zelle')}</w:tc></w:tr></w:tbl><w:p>${BR}</w:p>` + P('Suchwort')) }, { name: 'word/numbering.xml', data: `<w:numbering ${NS}>${LV}</w:numbering>` }]));
  await size(1300); await run(`${NAME}await tabSwitch(byName('one.docx'))`); await open('lay.docx', 'docx');
  const geo = where => run(`const d=${where === 'right' ? `$i('spvBody').querySelector('.dx-doc')` : 'TAB.md.doc'},q=s=>[...d.querySelectorAll(s)],B=e=>e.getBoundingClientRect(),s=q('.dx-page'),a=B(s[0]),c=getComputedStyle(s[0]),z=parseFloat(getComputedStyle(d).fontSize)/15,ps=q('p'),sc=d.parentNode,
    rg=e=>{const r=document.createRange();r.selectNodeContents(e);return r.getBoundingClientRect()},inner=a.right-parseFloat(c.paddingRight)-1;
    return{w:Math.round(a.width/z),h:Math.round(a.height/z),n:s.length,round:c.borderTopLeftRadius,pad:Math.round(parseFloat(c.paddingLeft)/z),gap:B(s[1]).top>a.bottom,right:Math.abs(rg(ps[0]).right-inner)<2,empty:B(ps[1]).height>10,mark:getComputedStyle(q('li')[0],'::before').content,hang:rg(q('li')[0].firstChild).left-a.left>parseFloat(c.paddingLeft)+8,line:Math.abs(rg(q('li')[0].firstChild).left-rg(q('li')[1].firstChild).left)<.6,cell:getComputedStyle(q('td')[0]).borderTopStyle,over:sc.scrollWidth<=sc.clientWidth,bg:c.backgroundColor}`);
  const A4 = { w: 794, h: 1123, n: 2, round: '0px', pad: 94, gap: true, right: true, empty: true, mark: '"-"', hang: true, line: true, cell: 'none', over: true, bg: SH.white };
  const g1 = await geo(); await run('mdZoom(1.2)'); const g2 = await geo(); await run('mdZoom(1)'); await size(420); const g3 = await geo(); await size(1300);
  await run(`${NAME}const l=byName('lay.docx');await tabSwitch(byName('one.docx'));spvOpenSrc('tab:'+l.id);await w(300)`); const g4 = await geo('right');
  await run(`${NAME}spvOpen(false);await tabSwitch(byName('lay.docx'));nightSet(true);await w(100)`); const nt = await run(`const c=getComputedStyle(TAB.md.doc);return[/invert/.test(c.filter),c.backgroundColor]`); await run('nightSet(false)');
  await media(['forced-colors', 'active']); const fcw = await run(`const s=getComputedStyle(TAB.md.doc.firstChild),p=document.createElement('i');p.style.cssText='forced-color-adjust:none;color:CanvasText;background:Canvas';document.body.append(p);const c=getComputedStyle(p),r=[s.backgroundColor===c.backgroundColor,s.borderTopColor===c.color,s.color===c.color];p.remove();return r`); await media();
  const fw = await run(`mdFindOpen();$i('mdFindIn').value='suchwort';mfRun();await w(700);const r=[MF.hits.length,mfRange(MF.hits[0],true).getBoundingClientRect().top<innerHeight];mdFindClose();await tabClose(TAB);return r`);
  ok('Word sheets: A4 with margins, square corners, right-aligned date, empty line, dash, table without grid; larger with the zoom', J(g1) === J(A4) && J(g2) === J({ ...A4, w: g2.w }) && Math.abs(g2.w - 794) <= 1, [g1, g2]);
  ok('Word sheets: 420 px window and right column: the sheet and its margins shrink, nothing sticks out', [g3, g4].every(g => g.w < 640 && g.pad < 80 && J({ ...g, w: 794, h: 1123, pad: 94 }) === J(A4)), [g3, g4]);
  ok('Word sheets: page night mode, forced colours and find on the second sheet', J([nt, fcw, fw]) === J([[true, 'rgba(0, 0, 0, 0)'], [true, true, true], [1, true]]), [nt, fcw, fw]);

  // ---- header buttons of Markdown and Word tabs, undo per tab
  const HDR = `const see=()=>['bUndo','bRedo','bZoomOut','bFit','bZoomIn','bSplit'].filter(shown).join(),dis=()=>[$i('bUndo').disabled,$i('bRedo').disabled];`;
  const hb = await run(`${NAME}${HDR}const r={};await tabSwitch(byName('one.docx'));r.word=see();$i('bZoomIn').click();r.zoom=[$i('bFit').textContent,parseFloat(getComputedStyle(TAB.md.doc).fontSize)];$i('bFit').click();r.fit=$i('bFit').textContent;
    await tabSwitch(byName('m2.md'));r.md=see();r.title=$i('bFit').title;$i('bSplit').click();await w(200);r.menu=[...document.querySelectorAll('.ctx.hm [role^=menuitem]')].filter(e=>/one\.docx|^pb/.test(e.innerText.trim())).length;closeMenu();
    await tabSwitch(byName('pb.pdf'));r.pdf=[see(),$i('bFit').textContent===Math.round(S.zoom*100)+' %',$i('bFit').title,$i('bUndo').disabled===!H.u.length];return r`);
  ok('Header: Markdown shows undo, zoom and side by side, Word zoom and side by side; back in the PDF they belong to the PDF', J(hb) === J({ word: 'bZoomOut,bFit,bZoomIn,bSplit', zoom: ['110 %', 16.5], fit: '100 %', md: 'bUndo,bRedo,bZoomOut,bFit,bZoomIn,bSplit', title: 'Zoom auf 100 % setzen', menu: 2, pdf: ['bUndo,bRedo,bZoomOut,bFit,bZoomIn,bSplit', true, 'An Breite anpassen', true] }), hb);
  await size(1000); const sb = await run(`${NAME}await tabSwitch(byName('m2.md'));spvOpenSrc('tab:'+byName('one.docx').id);await w(300);const e=$i('mdArea').getBoundingClientRect().right,r=[...$i('mdBar').querySelectorAll('button')].filter(b=>b.getClientRects().length).map(b=>b.getBoundingClientRect().right<=e);spvOpen(false);return r`); await size(1300);
  ok('Split view, 1000 px window: every button of the Markdown bar fits into the left column', J(sb) === '[true,true]', sb);
  fs.writeFileSync(D('sv.md'), 'alt\n'); await open('sv.md');
  const svb = await run(`${NAME}const r={},at=()=>{const b=$i('bSave').getBoundingClientRect(),h=document.querySelector('header').getBoundingClientRect(),c=getComputedStyle($i('bSave'));return[Math.round(b.top-h.top),b.width,b.height,c.backgroundColor,c.color]},vis=()=>[shown('bSave'),shown('mdSaveAs')];
    await tabSwitch(byName('pb.pdf'));r.pdf=vis();const p=at(),pd=[S.dirty,S.name];await tabSwitch(byName('sv.md'));r.md=vis();r.look=JSON.stringify(at())===JSON.stringify(p);r.bar=$i('mdBar').querySelectorAll('button').length;r.next=$i('mdSaveAs').getBoundingClientRect().left-$i('bSave').getBoundingClientRect().right<20;
    const t=TAB;type(t,'neu\\n');$i('bSave').click();await w(500);r.saved=[t.md.dirty,$i('hdrSave').dataset.st];await tabSwitch(byName('one.docx'));r.word=vis();await tabSwitch(byName('pb.pdf'));r.same=JSON.stringify([S.dirty,S.name])===JSON.stringify(pd);await tabClose(t);return r`);
  ok('Save buttons of a Markdown tab stand in the header like those of a PDF and save the .md; none for Word', J(svb) === J({ pdf: [true, false], md: [true, true], look: true, bar: 2, next: true, saved: [false, 'saved'], word: [false, false], same: true }) && rd('sv.md') === 'neu\n', [svb, rd('sv.md')]);
  fs.writeFileSync(D('u1.md'), '- [ ] eins\n'); fs.writeFileSync(D('u2.md'), 'zwei\n'); await open('u1.md'); await open('u2.md');
  const press = async (key, code, vk, modifiers) => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, modifiers }); };
  const typeIn = async (n, text) => { await run(`${NAME}await tabSwitch(byName(${J(n)}));mdView(TAB,'edit',true);TAB.md.ta.setSelectionRange(0,0)`); for (const c of text) await cdp('Input.insertText', { text: c }); };
  const both = () => run(`${NAME}${HDR}return[byName('u1.md').md.ta.value,byName('u2.md').md.ta.value,TABS.filter(t=>t.md&&/^u/.test(t.md.name)&&tabDirty(t)).map(nameOf).join(),dis().join()]`);
  await typeIn('u1.md', 'abc'); await typeIn('u2.md', 'xyz'); const un = [await both()];
  await run(`$i('bUndo').click()`); un.push(await both()); await press('z', 'KeyZ', 90, 2); un.push(await both());
  await run(`$i('bRedo').click()`); un.push(await both()); await press('z', 'KeyZ', 90, 2); await press('y', 'KeyY', 89, 2); un.push(await both());
  ok('Undo and redo (buttons and Ctrl+Z/Y): typed text is one step, the unsaved state follows, never into the text of another tab', J(un) === J([['abc- [ ] eins\n', 'xyzzwei\n', 'u1.md,u2.md', 'false,true'], ['abc- [ ] eins\n', 'zwei\n', 'u1.md', 'true,false'], ['abc- [ ] eins\n', 'zwei\n', 'u1.md', 'true,false'],
    ['abc- [ ] eins\n', 'xyzzwei\n', 'u1.md,u2.md', 'false,true'], ['abc- [ ] eins\n', 'xyzzwei\n', 'u1.md,u2.md', 'false,true']]), un);
  const tk = await run(`${NAME}const t=byName('u1.md'),m=t.md,r=[],s=()=>r.push([m.ta.value,(m.doc.querySelector('input')||{}).checked,tabDirty(t)]);await tabSwitch(t);$i('bUndo').click();mdView(t,'read');s();m.doc.querySelector('input').click();s();$i('bUndo').click();s();$i('bRedo').click();s();$i('bUndo').click();return r`);
  ok('Undo in the reading view takes back a ticked task and shows it', J(tk) === J([['- [ ] eins\n', false, false], ['- [x] eins\n', true, true], ['- [ ] eins\n', false, false], ['- [x] eins\n', true, true]]), tk);
  // real keys with the editing command the browser binds to them: with nothing of its own left, a field hands undo on to the page
  const chord = async (key, code, vk, modifiers, command) => { await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, commands: command ? [command] : [] }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers }); };
  const u2 = () => run(`${NAME}const m=byName('u2.md').md;return[m.ta.value,m.hu.length,(document.activeElement||{}).id||(document.activeElement===m.ta?'ta':'')]`);
  await typeIn('u2.md', 'abc'); const before = (await u2())[0];
  await run(`$i('bFind').click()`); await sleep(300); await cdp('Input.insertText', { text: 'q' });
  const sf = []; for (let i = 0; i < 3; i++) { await chord('z', 'KeyZ', 90, 2, 'undo'); sf.push((await u2())[0] === before); }
  for (let i = 0; i < 2; i++) { await chord('y', 'KeyY', 89, 2, 'redo'); sf.push((await u2())[0] === before); }
  ok('Ctrl+Z/Y in the search field never changes the document', J(sf) === '[true,true,true,true,true]', sf);
  await run(`$i('mdFindX').click()`); await sleep(300);
  await typeIn('u2.md', 'k'); const k0 = await u2(); await chord('z', 'KeyZ', 90, 2, 'undo'); const k1 = await u2();
  ok('Ctrl+Z in the text field itself still undoes', k1[0] !== k0[0] && k1[1] === k0[1] - 1, [k0, k1]);
  await run(`KB_USER.undo='Ctrl+Alt+U';KB_USER.redo='Ctrl+Alt+R'`); await typeIn('u2.md', 'm'); const c0 = (await u2())[0];
  await chord('u', 'KeyU', 85, 3); const c1 = (await u2())[0]; await chord('r', 'KeyR', 82, 3); const c2 = (await u2())[0];
  await run(`delete KB_USER.undo;delete KB_USER.redo`);
  ok('Own key bindings for undo and redo work in the Markdown text field', c1 === c0.slice(1) && c2 === c0, [c0, c1, c2]);
  await typeIn('u2.md', ''); await sleep(1100); const i0 = await u2();
  for (const text of ['n', '\u306b', '\u306b\u307b', '\u306b\u307b\u3093']) await cdp('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await cdp('Input.insertText', { text: '\u65e5\u672c' }); const i1 = await u2(); await chord('z', 'KeyZ', 90, 2); const i2 = await u2();
  ok('IME composition is one undo step', i1[1] === i0[1] + 1 && i2[0] === i0[0], [i0, i1, i2]);
  // ---- side by side and compare: what is left behind
  const stray = await run(`const box=document.createElement('div'),go=[],page={getViewport:()=>({width:100,height:100})},pc=pcMake(box,{numPages:2,getPage:()=>new Promise(r=>go.push(r))});pcDestroy(pc);go[0](page);await w(50);if(go[1])go[1](page);await pc.ready;return box.children.length`);
  ok('Split view: a column that was closed while its pages load adds no page any more', stray === 0, stray);
  const sf2 = await run(`${NAME}for(const n of['qa.pdf','qb.pdf']){const d=await PDFLib.PDFDocument.create();d.addPage([300,400]);const b=await d.save();await tabOpenWith(()=>tabLoad(b,n))}await w(300);spvOpenSrc('self');await w(300);const r=[],good=S.bytes.slice(),choose=async(b,n)=>{const d=new DataTransfer();d.items.add(new File([b],n,{type:'application/pdf'}));$i('spvIn').files=d.files;$i('spvIn').dispatchEvent(new Event('change'));await w(1000);r.push([SPV.src,SPV.file&&SPV.file.name,$i('spvSwap').hidden])};
    await choose(good,'good.pdf');await choose(new Uint8Array([1,2,3]),'bad.pdf');spvOpen(false);return r`);
  ok('Split view: a file that cannot be read does not replace the one that "swap" opens', J(sf2) === J([['file:good.pdf', 'good.pdf', false], ['file:good.pdf', 'good.pdf', false]]), sf2);
  const cp = await run(`${NAME}const r=[],cv=()=>!!$i('cmpView')&&!$i('cmpView').hidden,step=async n=>{await tabSwitch(byName(n));await w(500);r.push(nameOf(TAB))};
    await step('qa.pdf');cmpStart(byName('qb.pdf').snap.bytes,'qb.pdf');await w(800);r.push(cv());await step('qb.pdf');r.push(cv());cmpClose();
    cmpOpen();await w(400);r.push(!$i('cmpDlg').hidden);await step('qa.pdf');r.push(!$i('cmpDlg').hidden);animHide($i('cmpDlg'));return r`);
  ok('Compare: the view and the dialog close when another PDF tab comes to the front', J(cp) === J(['qa.pdf', true, 'qb.pdf', false, true, 'qa.pdf', false]), cp);
  const cn = await run(`${NAME}const r=[],cv=()=>!!$i('cmpView')&&!$i('cmpView').hidden,b=S.bytes.slice();
    cmpStart(byName('qb.pdf').snap.bytes,'qb.pdf');await w(800);r.push(cv());await openSecond('qc.pdf',b.slice());await w(500);r.push(nameOf(TAB),cv());cmpClose();
    cmpOpen();await w(400);r.push(!$i('cmpDlg').hidden);await openSecond('qd.pdf',b.slice());await w(500);r.push(nameOf(TAB),!$i('cmpDlg').hidden);animHide($i('cmpDlg'));return r`);
  ok('Compare: the view and the dialog close when a file from a second start opens in a new tab', J(cn) === J([true, 'qc.pdf', false, true, 'qd.pdf', false]), cn);
  // ---- edge tabs and notes of Markdown and Word tabs
  fs.writeFileSync(D('n1.md'), '# eins\n'); fs.writeFileSync(D('n2.md'), '# zwei\n'); fs.writeFileSync(D('n.docx'), zip([{ name: 'word/document.xml', data: docXml(P('wort')) }]));
  const ET = `const et=()=>['etThumbs','etPanel','etNotes'].map(i=>$i(i).hidden?'-':$i(i).getAttribute('aria-expanded'));`;
  const e1 = await run(`${ET}const r=[];if(!$i('bThumbs').matches('[aria-pressed=true]'))toggleThumbs(true);setBars(true,true,true);await w(100);r.push(et().join());
    $i('etThumbs').click();$i('etPanel').click();await w(900);r.push(et().join(),localStorage.getItem('pdfwerkbank:thumbs'),JSON.parse(localStorage.getItem('pdfwerkbank:bars')).side,$i('etThumbs').getAttribute('aria-label'));
    $i('etThumbs').click();$i('etPanel').click();await w(900);r.push(et().join(),shown('panel'));return r`);
  ok('Edge tabs: collapse and expand thumbnails and side panel through their saved view state', J(e1) === J(['true,true,-', 'false,false,-', '0', false, 'Seitenvorschau ausklappen', 'true,true,-', true]), e1);
  // the handle looks slim; what a pointer hits is at least 24px wide, on the side away from the bar
  const hit = await run(`return['etThumbs','etPanel'].map(i=>{const e=$i(i),b=e.getBoundingClientRect(),y=b.top+b.height/2,x=i==='etThumbs'?b.left+23:b.right-23;return[parseFloat(getComputedStyle(e,'::before').width)<=16&&b.width>=24,document.elementFromPoint(x,y)===e]})`);
  ok('Edge tabs: slim, with a hit area of at least 24px', J(hit) === J([[true, true], [true, true]]), hit);
  await open('n1.md'); await sleep(500);
  const e2 = await run(`${ET}const r=[et().join(),shown('bNotes')];$i('etNotes').click();await w(600);r.push(et().join(),shown('notes'),shown('ntMd'),$i('ntSub').textContent.includes('nicht geändert'));
    $i('ntText').value='nur in Layr';$i('ntText').dispatchEvent(new Event('input'));addTask('Punkt eins');await w(700);r.push($i('ntState').textContent,S.dirty,TAB.md.dirty);$i('etNotes').click();await w(600);r.push(et().join(),shown('notes'));
    document.activeElement.blur();key('n');await w(600);r.push(shown('notes'));return r`);
  ok('Markdown tab: notes through the right edge tab and the N key, nothing else is offered', J(e2) === J(['-,-,false', true, '-,-,true', true, false, true, 'In Layr gespeichert', false, false, '-,-,false', false, true]), e2);
  await open('n2.md'); await sleep(500);
  const e3 = await run(`const r=[$i('ntText').value,S.tasks.length];await tabSwitch(TABS.find(t=>t.md&&t.md.name==='n1.md'));await w(300);r.push($i('ntText').value,S.tasks.map(t=>t.t).join());return r`);
  ok('Markdown notes belong to their file', J(e3) === J(['', 0, 'nur in Layr', 'Punkt eins']) && rd('n1.md') === '# eins\n' && rd('n2.md') === '# zwei\n', e3);
  pick('n1-copy.md'); const e4 = await run(`await mdSaveCur(true);await w(300);return [TAB.md.name,$i('ntText').value,S.tasks.length]`);
  ok('Markdown Save As: the notes go along', J(e4) === J(['n1-copy.md', 'nur in Layr', 1]), e4);
  await open('n.docx', 'docx'); await sleep(500);
  const e5 = await run(`${ET}const r=[TAB.md.ro,et().join(),$i('ntText').value];if(!shown('notes'))$i('etNotes').click();await w(500);$i('ntText').value='zum Word-Dokument';$i('ntText').dispatchEvent(new Event('input'));await w(100);
    await tabSwitch(TABS.find(t=>!t.md));await w(700);r.push(shown('notes'),$i('ntText').value,et().join(),shown('ntMd'));return r`);
  ok('Word tab has its own notes; back on the PDF they are gone and the PDF panels are back', e5[0] === true && e5[2] === '' && J(e5.slice(3)) === J([false, '', 'true,true,-', false]) && (await run(`notesOpen(true);await w(300);const v=[shown('ntMd'),$i('ntText').value,$i('etNotes').hidden,$i('etPanel').hidden];notesOpen(false);return JSON.stringify(v)`)) === J([true, '', false, true]), e5);
  await sleep(8000); await kill();   // local storage reaches the disk a few seconds after the write
  await start(); await run(`$i('langDlg').hidden=true;await w(500)`); await open('n.docx', 'docx'); await sleep(500);
  const e6 = await run(`return $i('ntText').value`);
  ok('Word notes are still there after a restart', e6 === 'zum Word-Dokument', e6);
  // a restored draft without its original never takes over the notes of the PDF behind it
  fs.writeFileSync(D('gone.md'), '# weg\n'); await open('gone.md'); await run(`flip(false);type(TAB,'ungespeichert\\n');await w(3300)`);
  const gf = fs.readdirSync(profile, { recursive: true }).map(f => path.join(profile, f)).find(f => /md-drafts.*\.json$/.test(f) && JSON.parse(fs.readFileSync(f, 'utf8')).p === D('gone.md'));
  const gd = fs.readFileSync(gf, 'utf8');
  await run(`const t=TAB;await tabClose(t);await tabClose(t);await tabSwitch(TABS.find(x=>!x.md));$i('ntText').value='nur beim PDF';$i('ntText').dispatchEvent(new Event('input'));await w(700)`);
  fs.rmSync(D('gone.md')); fs.writeFileSync(gf, gd);
  const g = await run(`await mdRestoreDrafts();await w(500);const r=[TAB.md&&TAB.md.name,/^[0-9a-f]{20}$/.test(TAB.md&&TAB.md.key),$i('ntText').value];
    $i('ntText').value='zum Entwurf';$i('ntText').dispatchEvent(new Event('input'));await w(700);await tabSwitch(TABS.find(x=>!x.md));await w(300);r.push($i('ntText').value);return r`);
  ok('Restored draft of a deleted file has its own notes, not those of the PDF behind it', J(g) === J(['gone.md', true, '', 'nur beim PDF']), g);
  // notes that local storage refuses stay on the tab and count as unsaved until a later flush writes them
  fs.writeFileSync(D('full.md'), '# voll\n'); await run(`for(const t of TABS.slice())if(tabDirty(t)){await tabClose(t);await tabClose(t)}`); await open('full.md'); await sleep(500);
  const ST = `const st=()=>[$i('ntText').value,S.tasks.map(t=>t.t).join(),$i('ntState').textContent,tabDirty(TAB)],kept=()=>Object.keys(localStorage).filter(k=>k.startsWith('pdfwerkbank:md:'+TAB.md.key)).sort().map(k=>localStorage.getItem(k));`;
  const nf1 = await run(`${ST}window.realSet=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(String(k).startsWith('pdfwerkbank:md:'))throw new DOMException('full','QuotaExceededError');return realSet.call(this,k,v)};
    $i('ntText').value='noch nicht gespeichert';$i('ntText').dispatchEvent(new Event('input'));addTask('offen');await w(700);const t=TAB,r=[st(),tabSaved(t),(await __wbState()).dirty,$i('hdrSave').dataset.st];
    await tabClose(t);r.push(TABS.includes(t));await tabSwitch(TABS.find(x=>!x.md));await tabSwitch(t);await w(300);r.push(st());return r`);
  const unk = ['noch nicht gespeichert', 'offen', 'Nicht gespeichert', true];
  ok('Notes that cannot be stored stay on the tab, which counts as unsaved (close, move, quit)', J(nf1) === J([unk, false, true, 'dirty', true, unk]), nf1);
  pick('full-copy.md'); const nf2 = await run(`${ST}await mdSaveCur(true);await w(300);return[TAB.md.name,st()]`);
  ok('Unsaved notes go along with Save As', J(nf2) === J(['full-copy.md', unk]), nf2);
  const nf3 = await run(`${ST}Storage.prototype.setItem=realSet;ntFlush();await w(300);return[st(),kept(),tabSaved(TAB),(await __wbState()).dirty]`);
  ok('The next flush writes them', J(nf3) === J([['noch nicht gespeichert', 'offen', 'In Layr gespeichert', false], ['noch nicht gespeichert', '[{"t":"offen","d":false}]'], true, false]), nf3);
  // Save As over a file with notes of its own: the saved document has exactly the notes and tasks of the source
  const NT = `const nt=()=>[$i('ntText').value,S.tasks.map(t=>t.t).join()],add=async(n,a)=>{$i('ntText').value=n;$i('ntText').dispatchEvent(new Event('input'));if(a)addTask(a);await w(700)};`;
  const over2 = async (src, note) => {
    fs.writeFileSync(D('old.md'), '# alt\n'); await open('old.md'); await run(`${NT}await add('alte Notiz','alte Aufgabe');await tabClose(TAB)`);
    fs.writeFileSync(D(src), '# neu\n'); await open(src); if (note) await run(`${NT}await add(${J(note)})`);
    pick('old.md'); return await run(`${NT}await mdSaveCur(true);await w(300);const a=nt(),k='pdfwerkbank:md:'+TAB.md.key,r=[a,localStorage.getItem(k+':notes'),localStorage.getItem(k+':tasks')];await tabClose(TAB);return r`); };
  const o1 = await over2('leer.md', '');
  ok('Save As over old notes from a file without any: none are left', J(o1) === J([['', ''], null, null]) && rd('old.md') === '# neu\n', o1);
  const o2 = await over2('halb.md', 'nur Notiz');
  ok('Save As over old notes: the target gets notes and tasks of the source as one unit', J(o2) === J([['nur Notiz', ''], 'nur Notiz', null]), o2);
  // Save on an unchanged document retries the notes that local storage refused
  fs.writeFileSync(D('retry.md'), '# nochmal\n'); await open('retry.md'); await sleep(500);
  const rt = await run(`${ST}const real=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(String(k).startsWith('pdfwerkbank:md:'))throw new DOMException('full','QuotaExceededError');return real.call(this,k,v)};
    $i('ntText').value='erst abgelehnt';$i('ntText').dispatchEvent(new Event('input'));addTask('später');await w(700);const r=[st()[2]];Storage.prototype.setItem=real;await mdSaveCur(false);r.push(st(),kept(),toastText().includes('Keine Änderungen'));await tabClose(TAB);return r`);
  ok('Save writes held-back notes and tasks', J(rt) === J(['Nicht gespeichert', ['erst abgelehnt', 'später', 'In Layr gespeichert', false], ['erst abgelehnt', '[{"t":"später","d":false}]'], true]), rt);
  // only Save As replaces what is stored for another path: a new key from a plain save never removes its notes
  fs.writeFileSync(D('key.md'), '# key\n'); await open('key.md'); await sleep(500);
  const mv = await run(`const k='pdfwerkbank:md:0123456789abcdef0123';localStorage.setItem(k+':notes','schon da');localStorage.setItem(k+':tasks','[{"t":"alt","d":false}]');
    ntMoved(TAB,'0123456789abcdef0123');await w(300);const r=[localStorage.getItem(k+':notes'),localStorage.getItem(k+':tasks'),$i('ntText').value,S.tasks.map(t=>t.t).join()];await tabClose(TAB);return r`);
  ok('A new path key without Save As keeps the notes already stored there', J(mv) === J(['schon da', '[{"t":"alt","d":false}]', 'schon da', 'alt']), mv);
} catch (e) { ok('Lauf ohne Ausnahme', false, String(e && e.stack || e)); }
await kill();
for (const d of [profile, dir]) try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {}
console.log(failed ? `${failed} failed` : 'All checks passed.');
process.exit(failed ? 1 : 0);
