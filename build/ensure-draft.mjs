// Legt den Release-Entwurf v<version> an (oder nimmt den vorhandenen), bevor der Job "sign" die Dateien der Bau-Jobs
// mit "gh release upload" hochlädt. Alte Signaturen eines vorhandenen Entwurfs werden vorher gelöscht, damit sie
// nie neben neuen Dateien liegen.
import fs from 'node:fs';
const { GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA } = process.env;
const fail = m => { console.error('::error::' + m); process.exit(1); };
if (!GH_TOKEN || !GITHUB_REPOSITORY) fail('GH_TOKEN/GITHUB_REPOSITORY fehlen');
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version, tag = 'v' + version;
const api = (p, o = {}) => fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}${p}`, { ...o,
  headers: { Authorization: `Bearer ${GH_TOKEN}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'layr-draft', Accept: 'application/vnd.github+json', ...(o.headers || {}) } });
const r = await api('/releases?per_page=50'); if (!r.ok) fail('Releases nicht lesbar: ' + r.status);
const list = await r.json(), same = list.filter(x => x.tag_name === tag);
if (same.some(x => !x.draft)) fail(`${tag} ist schon veröffentlicht`);
if (same.length) {
  console.log(`Entwurf ${tag} gibt es schon (${same.map(x => x.id).join(', ')})`);
  for (const d of same) for (const a of (d.assets || []).filter(a => ['latest.yml.sig', 'latest-linux.yml.sig'].includes(a.name))) {
    const del = await api('/releases/assets/' + a.id, { method: 'DELETE' });
    if (!del.ok) fail(`alte Signatur ${a.name} nicht löschbar: ` + del.status);
    console.log(`Entwurf ${d.id}: alte Signatur ${a.name} gelöscht`);
  }
  // A reused draft keeps its old target_commitish, so the published tag would land on a stale commit.
  if (GITHUB_SHA) for (const d of same) {
    const u = await api('/releases/' + d.id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag_name: tag, target_commitish: GITHUB_SHA }) }); // without tag_name GitHub turns the draft into "untagged-..." and electron-builder creates more drafts
    if (!u.ok) fail(`Entwurf ${d.id} nicht auf ${GITHUB_SHA} gesetzt: ` + u.status);
    console.log(`Entwurf ${d.id}: target_commitish ${d.target_commitish || '?'} -> ${GITHUB_SHA}`);
  }
  process.exit(0);
}
const c = await api('/releases', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ tag_name: tag, name: version, draft: true, target_commitish: GITHUB_SHA || 'main', body: '' }) });
if (!c.ok) fail('Entwurf nicht angelegt: ' + c.status);
console.log(`Entwurf ${tag} angelegt (${(await c.json()).id})`);
