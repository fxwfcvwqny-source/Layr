// Node-level test for ensure-draft.mjs with a mocked fetch. Run: node build/test-ensure-draft.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-'));
const preload = path.join(dir, 'mock.mjs');
fs.writeFileSync(preload, `
const calls = [];
globalThis.fetch = async (url, o = {}) => {
  const m = o.method || 'GET'; calls.push(m + ' ' + url.replace('https://api.github.com', '') + (o.body ? ' ' + o.body : ''));
  const json = async () => m === 'GET' ? [{ id: 7, tag_name: 'v' + JSON.parse((await import('node:fs')).readFileSync('package.json','utf8')).version, draft: true, target_commitish: 'oldsha', assets: [{ id: 3, name: 'latest.yml.sig' }, { id: 4, name: 'latest.yml' }] }] : { id: 7 };
  return { ok: true, status: 200, json };
};
process.on('exit', () => console.log('CALLS ' + JSON.stringify(calls)));
`);
const r = spawnSync(process.execPath, ['--import', preload, 'build/ensure-draft.mjs'], { encoding: 'utf8',
  env: { ...process.env, GH_TOKEN: 'x', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'newsha123' } });
const out = r.stdout + r.stderr;
const calls = JSON.parse((out.match(/CALLS (.*)/) || [, '[]'])[1]);
const ok = r.status === 0 && calls.some(c => c.startsWith('PATCH /repos/o/r/releases/7 ') && c.includes('"target_commitish":"newsha123"') && c.includes('"tag_name":"v'))
  && calls.includes('DELETE /repos/o/r/releases/assets/3') && !calls.includes('DELETE /repos/o/r/releases/assets/4');
console.log(out.trim());
console.log(ok ? 'PASS: reused draft retargeted to GITHUB_SHA, old signature deleted' : 'FAIL: reused draft not retargeted or old signature kept');
process.exit(ok ? 0 : 1);
