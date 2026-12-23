/**
 * Supertonic inference, off the main thread. Adapted from the Node example in
 * github.com/supertone-inc/supertonic (MIT, see THIRD_PARTY.md).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import ort from 'onnxruntime-node';

const { dir, steps } = workerData;
const json = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
let loaded;
const styles = new Map();

async function load() {
  const session = (name) => ort.InferenceSession.create(join(dir, 'onnx', name), { logSeverityLevel: 3 });
  const [duration, encoder, estimator, vocoder] = await Promise.all(
    ['duration_predictor.onnx', 'text_encoder.onnx', 'vector_estimator.onnx', 'vocoder.onnx'].map(session),
  );
  return { duration, encoder, estimator, vocoder, config: json('onnx/tts.json'), indexer: json('onnx/unicode_indexer.json') };
}

function style(voice) {
  if (!styles.has(voice)) {
    const data = json(`voice_styles/${voice}.json`);
    const tensor = (s) => new ort.Tensor('float32', Float32Array.from(s.data.flat(Infinity)), [1, s.dims[1], s.dims[2]]);
    styles.set(voice, { ttl: tensor(data.style_ttl), dp: tensor(data.style_dp) });
  }
  return styles.get(voice);
}

const floats = (data, dims) => new ort.Tensor('float32', data, dims);

async function synthesize({ text, lang, voice }) {
  const { duration, encoder, estimator, vocoder, config, indexer } = await (loaded ??= load());
  const tagged = `<${lang}>${text.normalize('NFKD')}</${lang}>`;
  // Characters the model doesn't know are read as a space.
  const ids = [...tagged].map((c) => {
    const id = indexer[c.charCodeAt(0)];
    return BigInt(id >= 0 ? id : indexer[32]);
  });
  const textIds = new ort.Tensor('int64', BigInt64Array.from(ids), [1, ids.length]);
  const textMask = floats(new Float32Array(ids.length).fill(1), [1, 1, ids.length]);
  const { ttl, dp } = style(voice);

  const predicted = await duration.run({ text_ids: textIds, style_dp: dp, text_mask: textMask });
  const seconds = predicted.duration.data[0] / 1.05;
  const { text_emb: embedding } = await encoder.run({ text_ids: textIds, style_ttl: ttl, text_mask: textMask });

  const rate = config.ae.sample_rate;
  const chunk = config.ae.base_chunk_size * config.ttl.chunk_compress_factor;
  const channels = config.ttl.latent_dim * config.ttl.chunk_compress_factor;
  const length = Math.ceil((seconds * rate) / chunk);
  // Gaussian noise (Box-Muller) to start from.
  let latent = Float32Array.from({ length: channels * length }, () => Math.sqrt(-2 * Math.log(Math.random() || 1e-10)) * Math.cos(2 * Math.PI * Math.random()));
  const mask = floats(new Float32Array(length).fill(1), [1, 1, length]);
  for (let step = 0; step < steps; step++) {
    const out = await estimator.run({
      noisy_latent: floats(latent, [1, channels, length]),
      text_emb: embedding,
      style_ttl: ttl,
      text_mask: textMask,
      latent_mask: mask,
      total_step: floats(Float32Array.of(steps), [1]),
      current_step: floats(Float32Array.of(step), [1]),
    });
    latent = out.denoised_latent.data;
  }
  const { wav_tts: audio } = await vocoder.run({ latent: floats(latent, [1, channels, length]) });
  return { samples: Float32Array.from(audio.data.subarray(0, Math.floor(seconds * rate))), rate };
}

async function answer({ id, request }) {
  try {
    if (!request) {
      await (loaded ??= load()); // warm up
      return parentPort.postMessage({ id });
    }
    const audio = await synthesize(request);
    parentPort.postMessage({ id, ...audio }, [audio.samples.buffer]);
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
}

/** Free the model and let the thread end by itself. */
async function close() {
  const model = await loaded?.catch(() => null);
  for (const session of model ? [model.duration, model.encoder, model.estimator, model.vocoder] : []) await session.release();
  parentPort.close();
}

// One thing at a time, so that closing never interrupts a run.
let turn = Promise.resolve();
parentPort.on('message', (message) => {
  turn = turn.then(() => (message.close ? close() : answer(message)));
});
