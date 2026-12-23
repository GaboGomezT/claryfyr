/**
 * The local voice: whether it is installed, getting it, and turning sentences
 * into audio. Work is queued one sentence at a time and dropped when nobody
 * waits for it any more; recent audio is kept in memory.
 */
import { Worker } from 'node:worker_threads';
import { download, FILES, installed, modelDir, verify, VOICES } from './model.js';
import { speakable } from './speakable.js';
import { toWav } from './wav.js';

export const STEPS = 5;
const LANGUAGES = new Set('en ko ja ar bg cs da de el es et fi fr hi hr hu id it lt lv nl pl pt ro ru sk sl sv tr uk vi'.split(' '));
const CACHE_BYTES = 60 * 1024 * 1024;
export const MAX_TEXT = 2000;

export const modelLanguage = (tag = 'en') => {
  const base = tag.toLowerCase().split('-')[0];
  return LANGUAGES.has(base) ? base : 'na';
};

const CLOSE_MS = 15_000;

/** The worker thread, restarted if it dies. */
export function createEngine(dir, script = new URL('./worker.js', import.meta.url)) {
  let worker;
  let next = 0;
  const waiting = new Map();
  const start = () => {
    worker = new Worker(script, { workerData: { dir, steps: STEPS } });
    const lost = (message) => {
      for (const { reject } of waiting.values()) reject(new Error(message));
      waiting.clear();
      worker = undefined;
    };
    worker.on('message', ({ id, error, ...result }) => {
      const job = waiting.get(id);
      waiting.delete(id);
      if (error) job?.reject(new Error(error));
      else job?.resolve(result);
    });
    worker.on('error', (error) => lost(`The voice stopped: ${error.message}`));
    worker.on('exit', () => lost('The voice stopped.'));
  };
  return {
    run(request) {
      if (!worker) start();
      return new Promise((resolve, reject) => {
        waiting.set(++next, { resolve, reject });
        worker.postMessage({ id: next, request });
      });
    },
    /**
     * Ask the thread to finish and leave. It is never terminated: stopping
     * onnxruntime from outside aborts the whole process.
     */
    async close() {
      const running = worker;
      if (!running) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          running.unref();
          resolve();
        }, CLOSE_MS);
        running.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        running.postMessage({ close: true });
      });
    },
  };
}

export function createVoice({ home, files = FILES, baseUrl, engine, log = () => {} }) {
  const dir = modelDir(home);
  const inference = engine ?? createEngine(dir);
  const total = files.reduce((sum, [, size]) => sum + size, 0);
  const cache = new Map(); // key -> wav, oldest first
  let cached = 0;
  const queue = [];
  let busy = false;
  let progress = { downloading: false, done: 0, error: null };
  let fetching;
  const checked = verify(dir, files, log).catch((error) => log(`Could not check the voice: ${error.message}`));

  async function pump() {
    if (busy) return;
    const job = queue.shift();
    if (!job) return;
    busy = true;
    try {
      const { samples, rate } = await inference.run(job.request);
      const wav = toWav(samples, rate);
      cache.set(job.key, wav);
      cached += wav.length;
      for (const [key, value] of cache) {
        if (cached <= CACHE_BYTES || key === job.key) break;
        cache.delete(key);
        cached -= value.length;
      }
      job.waiters.forEach((w) => w.resolve(wav));
    } catch (error) {
      job.waiters.forEach((w) => w.reject(error));
    }
    busy = false;
    pump();
  }

  return {
    /** Resolves once files already on disk have been checked. */
    ready: () => checked,
    state: () => ({ installed: installed(dir, files), total, voices: VOICES, ...progress }),
    /** Start or resume the download. The reader has said yes. */
    download() {
      if (progress.downloading || installed(dir, files)) return fetching;
      const abort = new AbortController();
      progress = { downloading: true, done: 0, error: null };
      fetching = download(dir, { files, baseUrl, signal: abort.signal, onProgress: (done) => (progress.done = done) })
        .then(() => {
          progress = { downloading: false, done: total, error: null };
          log('The voice is installed.');
          inference.run(null).catch(() => {});
        })
        .catch((error) => {
          progress = { downloading: false, done: progress.done, error: abort.signal.aborted ? null : error.message };
          if (!abort.signal.aborted) log(`The voice download failed: ${error.message}`);
        });
      this.stopDownload = () => abort.abort();
      return fetching;
    },
    stopDownload() {},
    /** Load the model ahead of the first sentence. */
    warm() {
      checked.then(() => {
        if (installed(dir, files)) inference.run(null).catch((error) => log(error.message));
      });
    },
    /** WAV bytes for one sentence. `signal` withdraws the request. */
    speak({ text, lang, voice }, signal) {
      const request = { text: speakable(String(text).slice(0, MAX_TEXT), lang), lang: modelLanguage(lang), voice: VOICES.includes(voice) ? voice : VOICES[0] };
      if (!request.text) return Promise.resolve(toWav(new Float32Array(2400), 24000));
      const key = JSON.stringify(request);
      if (cache.has(key)) return Promise.resolve(cache.get(key));
      return new Promise((resolve, reject) => {
        let job = queue.find((j) => j.key === key);
        if (!job) queue.push((job = { key, request, waiters: [] }));
        const waiter = { resolve, reject };
        job.waiters.push(waiter);
        signal?.addEventListener('abort', () => {
          job.waiters = job.waiters.filter((w) => w !== waiter);
          if (!job.waiters.length && queue.includes(job)) queue.splice(queue.indexOf(job), 1);
          reject(new Error('no longer wanted'));
        });
        pump();
      });
    },
    async close() {
      this.stopDownload();
      queue.length = 0;
      await inference.close();
    },
  };
}
