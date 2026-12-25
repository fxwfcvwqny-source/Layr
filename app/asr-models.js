'use strict';
// The speech models for dictation: the only table with download pins (used by app/main.js and build/check-pins.mjs).
// Two are offered; Parakeet v3 is only still known so that existing installations keep working.
// The packages are kept as downloaded from the sherpa-onnx project (k2-fsa) on 2026-12-25 (upstream replaces its files under the same name),
// as assets of a pre-release in Layr's own repository. After a new upload only this table changes.
// The Parakeet hashes come from that download and differ from the upstream checksum.txt seen then.
// Size and sha256 were computed from the uploaded copies (upload of 2026-12-25). Check: `node build/check-pins.mjs --full` (must exit 0).
const BASE = 'https://github.com/fxwfcvwqny-source/Layr/releases/download/models-2026-12-25/';
const DEFAULT = 'parakeet-ultra';
// file: package name in the release · dir: folder inside the package · folder: folder below <userData>/models
// files: the only members that are unpacked, [size, sha256] · old: file sizes of earlier packages that keep working (hashes were checked when they were installed)
const MODELS = {
  'parakeet-ultra': {
    kind: 'parakeet', file: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8.tar.bz2', dir: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8', folder: 'parakeet-tdt-0.6b-ultra',
    size: 487805035, sha256: 'daf0c8a415d98707b4d0815387d9fce02449725710f7447062578a5dd823d50b',
    files: {
      'encoder.int8.onnx': [42455741, '8acac1919699fbb0e1d10bb60fd502e41929e3850c739534cbc5a6a451720c22'],
      'encoder.int8.weights': [610897920, 'db43529de7127784ec7caddc94e1fe59bedd9571ac27efbd249d6ffb14e9b53d'],
      'decoder.int8.onnx': [11845274, '1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922'],
      'joiner.int8.onnx': [6355277, '8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2'],
      'tokens.txt': [93939, 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d'],
      'ort.config': [43, '50e7833bd35c72db4196a611dfa432ad0446a7c2fa06dbaa93b6d4ae2c864b14'],
    },
    old: [],
  },
  'parakeet-v3': {
    kind: 'parakeet', folder: 'parakeet-tdt-0.6b-v3', offered: false,   // no download any more: an installed one keeps working until the user removes it
    files: {
      'encoder.int8.onnx': [42455691, 'd3b34b1c10a55f1346d8d7d9ab20e162ecda65dc128c3eb46cc80580d5e126ec'],
      'encoder.int8.weights': [610897920, '20ae5418d9d0a91e0ebe711d1c308dc01b63995aa7e46da42ab2b4e53106e98f'],
      'decoder.int8.onnx': [11845274, '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5'],
      'joiner.int8.onnx': [6355277, 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98'],
      'tokens.txt': [93939, 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d'],
      'ort.config': [43, '50e7833bd35c72db4196a611dfa432ad0446a7c2fa06dbaa93b6d4ae2c864b14'],
    },
    old: [   // packages up to 2026-12-24: four files, the weights inside the encoder
      { 'encoder.int8.onnx': 653312901, 'decoder.int8.onnx': 11845274, 'joiner.int8.onnx': 6355277, 'tokens.txt': 93939 },
      { 'encoder.int8.onnx': 652184281, 'decoder.int8.onnx': 11845275, 'joiner.int8.onnx': 6355277, 'tokens.txt': 93939 },
      { 'encoder.int8.onnx': 652282294, 'decoder.int8.onnx': 11845274, 'joiner.int8.onnx': 6355277, 'tokens.txt': 93939 },
    ],
  },
  'whisper-turbo': {
    kind: 'whisper', file: 'sherpa-onnx-whisper-turbo.tar.bz2', dir: 'sherpa-onnx-whisper-turbo', folder: 'whisper-turbo',
    size: 563790207, sha256: 'b11acbbcd660b44a8e0df33724feb5aaa709cf65668f2823d59f656312544f22',
    files: {
      'turbo-encoder.int8.onnx': [674716297, 'b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b'],
      'turbo-decoder.int8.onnx': [361080764, '20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547'],
      'turbo-tokens.txt': [816730, 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126'],
    },
    old: [],
  },
};
for (const m of Object.values(MODELS)) { m.offered = m.offered !== false; if (m.offered) m.url = BASE + m.file; m.unpacked = Object.values(m.files).reduce((a, f) => a + f[0], 0); }
const isModel = id => typeof id === 'string' && Object.prototype.hasOwnProperty.call(MODELS, id);
// 'current', 'old' (an earlier package, keeps working) or null (not installed). sizeOf(file) gives the size or throws.
// All files of one package together: never a mix.
function installedState(id, sizeOf) {
  const m = MODELS[id], match = o => Object.entries(o).every(([f, size]) => { try { return sizeOf(f) === size; } catch (e) { return false; } });
  return match(Object.fromEntries(Object.entries(m.files).map(([f, [size]]) => [f, size]))) ? 'current' : m.old.some(match) ? 'old' : null;
}
// The model to use: the saved choice, unless it is unknown or can neither be used nor installed any more. Without one the default,
// or as long as that is not installed any installed one (earlier versions did not save the choice of their default, Parakeet v3).
function pickModel(saved, installed) {
  if (isModel(saved) && (MODELS[saved].offered || installed(saved))) return saved;
  return installed(DEFAULT) ? DEFAULT : Object.keys(MODELS).find(installed) || DEFAULT;
}
// Languages that can be preferred for Whisper, by its own codes. Only these reach sherpa-onnx.
const LANGS = ['de', 'en', 'tr', 'es', 'it', 'fr', 'zh', 'ja', 'pt', 'nl', 'pl', 'ru', 'ar', 'ko', 'uk'];
const cleanLangs = v => [...new Set(Array.isArray(v) ? v : [])].filter(l => LANGS.includes(l));
// One part spoken for Whisper: run(lang) recognizes it ('' = detect) and gives { text, lang }. One preferred language is always used. With several,
// a part detected as another one is recognized again in the preferred language that was found last (`last`), else in the first one ticked.
async function decodeInLangs(run, langs, last) {
  if (langs.length === 1) return run(langs[0]);
  const r = await run('');
  if (!langs.length || !r.text || !r.lang || langs.includes(r.lang)) return r;
  // a second pass that fails or gives nothing must not lose what the first one heard
  try { const again = await run(langs.includes(last) ? last : langs[0]); return again.text ? again : r; } catch (e) { return r; }
}
module.exports = { MODELS, DEFAULT, isModel, installedState, pickModel, LANGS, cleanLangs, decodeInLangs };
