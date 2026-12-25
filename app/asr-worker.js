// Layr-Diktat: eigener Hilfsprozess für die Spracherkennung (NVIDIA Parakeet oder OpenAI Whisper über sherpa-onnx).
// Läuft getrennt vom Hauptprogramm, damit das Fenster beim Erkennen nicht hängt und ein Absturz hier Layr nicht mitreißt.
// Er bekommt nur Audiodaten (16 kHz, mono) und gibt Text zurück. Kein Netzwerk, keine Dateien außer dem Modell.
'use strict';
const { cleanLangs, decodeInLangs } = require('./asr-models.js');
let rec = null, sherpa = null, cfg = null, last = '', turn = Promise.resolve();
const port = process.parentPort;
// recognizes one part; a language change only sets an option of the loaded model, nothing is loaded again
async function decode(samples, lang) {
  const w = cfg.modelConfig.whisper;
  if (w && w.language !== lang) { w.language = lang; rec.setConfig(cfg); }
  const st = rec.createStream(); st.acceptWaveform({ samples, sampleRate: 16000 });
  const r = await rec.decodeAsync(st);
  return { text: String((r && r.text) || '').trim(), lang: String((r && r.lang) || '') };
}
const send = m => { try { port.postMessage(m); } catch (e) {} };
port.on('message', async ev => {
  const m = ev && ev.data; if (!m || typeof m !== 'object') return;
  try {
    if (m.t === 'probe') {
      sherpa = sherpa || require('sherpa-onnx-node');
      send({ key: m.key, t: 'probe', ok: true, version: String(sherpa.version || ''), ort: String(sherpa.onnxruntimeVersion || '') });
    } else if (m.t === 'load') {
      sherpa = sherpa || require('sherpa-onnx-node');
      const d = String(m.dir) + require('path').sep;
      const ort = d + 'ort.config';   // options the model package asks for (newer Parakeet packages); sherpa-onnx only reads them when named here
      const common = { numThreads: Math.max(1, Math.min(8, m.threads | 0 || 2)), provider: require('fs').existsSync(ort) ? 'cpu:' + ort : 'cpu', debug: 0 };
      cfg = {
        featConfig: { sampleRate: 16000, featureDim: 80 },
        modelConfig: m.kind === 'whisper'
          ? { whisper: { encoder: d + 'turbo-encoder.int8.onnx', decoder: d + 'turbo-decoder.int8.onnx', language: '', task: 'transcribe' }, tokens: d + 'turbo-tokens.txt', ...common }   // empty language: detected for every part; decode() sets a preferred one
          : { transducer: { encoder: d + 'encoder.int8.onnx', decoder: d + 'decoder.int8.onnx', joiner: d + 'joiner.int8.onnx' }, tokens: d + 'tokens.txt', modelType: 'nemo_transducer', ...common },
      };
      rec = await sherpa.OfflineRecognizer.createAsync(cfg);
      send({ key: m.key, t: 'ready' });
    } else if (m.t === 'dec') {
      if (!rec) throw new Error('not loaded');
      const s = m.samples instanceof Float32Array ? m.samples : null;
      if (!s || s.length < 1600 || s.length > 16000 * 40) throw new Error('samples');
      const langs = cfg.modelConfig.whisper ? cleanLangs(m.langs) : [];
      const job = turn.then(async () => {   // one after the other: the language belongs to the whole model
        const r = await decodeInLangs(l => decode(s, l), langs, last);
        if (langs.includes(r.lang)) last = r.lang;
        return r;
      });
      turn = job.catch(() => {});
      const r = await job;
      send({ key: m.key, t: 'res', text: r.text });
    }
  } catch (e) { send({ key: m.key, t: 'err', msg: String((e && e.message) || e).slice(0, 300) }); }
});
