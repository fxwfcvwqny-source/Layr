'use strict';
// The three speech models for dictation: the only table with download pins (used by app/main.js and build/check-pins.mjs).
// The packages are kept as downloaded from the sherpa-onnx project (k2-fsa) on 2026-12-25 (upstream replaces its files under the same name),
// as assets of a pre-release in Layr's own repository. After a new upload only this table changes.
// The Parakeet hashes come from that download and differ from the upstream checksum.txt seen then.
//
// RE-VERIFY: size and sha256 below come from the local archives of 2026-12-25, before the upload.
// Check them against the uploaded copies with `node build/check-pins.mjs --full` (must exit 0) before a release.
const BASE = 'https://github.com/fxwfcvwqny-source/Layr/releases/download/models-2026-12-25/';
const DEFAULT = 'parakeet-v3';
// file: package name in the release · dir: folder inside the package · folder: folder below <userData>/models
// files: the only members that are unpacked, [size, sha256] · old: file sizes of earlier packages that keep working (hashes were checked when they were installed)
const MODELS = {
  'parakeet-v3': {
    kind: 'parakeet', file: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2', dir: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', folder: 'parakeet-tdt-0.6b-v3',
    size: 488140271, sha256: '46d1344b2f1ec4caf879625f21cba990e52b45832405c4ac4cac3172e5fbf3f9',
    files: {
      'encoder.int8.onnx': [42455691, '2de63f78f515d786f39617f5afff7986d49074cfe7c782c7ac5ec91d8dbb546d'],
      'encoder.int8.weights': [610897920, 'cdae5f8cc2731084131bc7082b581bbebd7126ba7b03155bad4836c4c6e6a139'],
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
  'parakeet-ultra': {
    kind: 'parakeet', file: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8.tar.bz2', dir: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8', folder: 'parakeet-tdt-0.6b-ultra',
    size: 487805089, sha256: '6dcd52ec6163fbbd7315521f3b7b619ab59192518f9e56af495234dd59b0e533',
    files: {
      'encoder.int8.onnx': [42455741, '4a82f9c0025578504b7fc65f9bcc1946a7107a53606d80229bb9fd010c704e8a'],
      'encoder.int8.weights': [610897920, '1538e6cb15012adfff8f2f3cebfd810cc4c7d78800d1112cbfb01be6d27c76ea'],
      'decoder.int8.onnx': [11845274, '1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922'],
      'joiner.int8.onnx': [6355277, '8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2'],
      'tokens.txt': [93939, 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d'],
      'ort.config': [43, '50e7833bd35c72db4196a611dfa432ad0446a7c2fa06dbaa93b6d4ae2c864b14'],
    },
    old: [],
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
for (const m of Object.values(MODELS)) { m.url = BASE + m.file; m.unpacked = Object.values(m.files).reduce((a, f) => a + f[0], 0); }
const isModel = id => typeof id === 'string' && Object.prototype.hasOwnProperty.call(MODELS, id);
// 'current', 'old' (an earlier package, keeps working) or null (not installed). sizeOf(file) gives the size or throws.
// All files of one package together: never a mix.
function installedState(id, sizeOf) {
  const m = MODELS[id], match = o => Object.entries(o).every(([f, size]) => { try { return sizeOf(f) === size; } catch (e) { return false; } });
  return match(Object.fromEntries(Object.entries(m.files).map(([f, [size]]) => [f, size]))) ? 'current' : m.old.some(match) ? 'old' : null;
}
module.exports = { MODELS, DEFAULT, isModel, installedState };
