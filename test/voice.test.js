import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createNatural } from '../src/client/natural.js';
import { createPlayer } from '../src/client/speech.js';
import { createEngine, createVoice, modelLanguage } from '../src/voice/index.js';
import { download, FILES, installed, modelDir, REVISION, VOICES } from '../src/voice/model.js';
import { speakable } from '../src/voice/speakable.js';
import { toWav } from '../src/voice/wav.js';
import { tempDir } from './helpers.js';

// Small stand-ins for the model files: nothing here downloads the real one.
const contents = { 'onnx/a.onnx': Buffer.alloc(5000, 7), 'voice_styles/F1.json': Buffer.from('{"style":1}') };
const sha = (algorithm, ...parts) => parts.reduce((h, p) => h.update(p), createHash(algorithm)).digest('hex');
const files = [
  ['onnx/a.onnx', 5000, sha('sha256', contents['onnx/a.onnx'])],
  ['voice_styles/F1.json', 11, `git:${sha('sha1', 'blob 11\0', contents['voice_styles/F1.json'])}`],
];

async function host(t, serve = contents) {
  const requests = [];
  const server = createServer((req, res) => {
    const name = req.url.slice(1);
    requests.push([name, req.headers.range]);
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
    res.writeHead(from ? 206 : 200);
    res.end(serve[name].subarray(from));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test('the model is pinned to one revision, with a size and hash for every file', () => {
  assert.equal(REVISION, '3cadd1ee6394adea1bd021217a0e650ede09a323');
  for (const [name, size, hash] of FILES) assert.ok(size > 0 && /^(git:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash), name);
  for (const voice of VOICES) assert.ok(FILES.some(([name]) => name === `voice_styles/${voice}.json`));
});

test('downloads are checked, resumed and reported', async (t) => {
  const { baseUrl, requests } = await host(t);
  const dir = tempDir();
  mkdirSync(join(dir, 'onnx'));
  writeFileSync(join(dir, 'onnx/a.onnx.part'), contents['onnx/a.onnx'].subarray(0, 2000));
  const seen = [];
  await download(dir, { files, baseUrl, onProgress: (done, total) => seen.push([done, total]) });
  assert.deepEqual(requests[0], ['onnx/a.onnx', 'bytes=2000-']);
  assert.ok(installed(dir, files));
  assert.deepEqual(seen.at(-1), [5011, 5011]);
  await download(dir, { files, baseUrl });
  assert.equal(requests.length, 2); // nothing fetched twice
});

test('a file that does not match its hash is removed', async (t) => {
  const { baseUrl } = await host(t, { ...contents, 'onnx/a.onnx': Buffer.alloc(5000, 8) });
  const dir = tempDir();
  await assert.rejects(download(dir, { files, baseUrl }), /did not match its expected hash/);
  assert.ok(!existsSync(join(dir, 'onnx/a.onnx')) && !existsSync(join(dir, 'onnx/a.onnx.part')));
});

/** An engine that answers when told to. */
function fakeEngine() {
  const jobs = [];
  return {
    jobs,
    run: (request) => new Promise((resolve) => jobs.push({ request, done: () => resolve({ samples: Float32Array.from({ length: 2400 }, () => 0.5), rate: 24000 }) })),
    close: async () => {},
  };
}
const tick = () => new Promise(setImmediate);

test('sentences are made one at a time, cached, and dropped when nobody waits', async () => {
  const engine = fakeEngine();
  const voice = createVoice({ home: tempDir(), engine });
  const say = (text, signal) => voice.speak({ text, lang: 'en-US', voice: 'F1' }, signal);
  const first = say('One.');
  const unwanted = new AbortController();
  const second = say('Two.', unwanted.signal);
  const third = say('Three.');
  unwanted.abort();
  await assert.rejects(second, /no longer wanted/);
  assert.equal(engine.jobs.length, 1);
  engine.jobs[0].done();
  const wav = await first;
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  await tick();
  assert.deepEqual(engine.jobs.map((j) => j.request.text), ['One.', 'Three.']);
  engine.jobs[1].done();
  await third;
  assert.equal(await say('One.'), wav);
  assert.equal(engine.jobs.length, 2);
});

test('the model is installed only when asked, under the data directory', () => {
  const home = tempDir();
  const voice = createVoice({ home, engine: fakeEngine() });
  assert.equal(voice.state().installed, false);
  assert.equal(voice.state().downloading, false);
  assert.ok(!existsSync(join(home, 'models')));
  assert.equal(modelDir(home), join(home, 'models', 'supertonic-3-3cadd1ee'));
});

test('silence around the speech is trimmed', () => {
  const samples = new Float32Array(24000);
  samples.fill(0.5, 12000, 14400);
  const seconds = (toWav(samples, 24000).length - 44) / 2 / 24000;
  assert.ok(seconds > 0.1 && seconds < 0.25, `${seconds}`);
});

test('technical text is rewritten to be read', () => {
  const cases = [
    ['Edit `package.json` now.', 'Edit package dot jason now.'],
    ['Ship v1.2.3 at 02:00 UTC.', "Ship version 1 point 2 point 3 at 2 o'clock U T C."],
    ['Data lives in ~/.claryfyr.', 'Data lives in home folder, dot claryfyr.'],
    ['Use a queue, e.g. Redis.', 'Use a queue, for example, Redis.'],
    ['Since version v2.0 it works.', 'Since version 2 point 0 it works.'],
    ['It ends after 05:00, then at 09:30.', "It ends after 5 o'clock, then at 9:30."],
    ['See https://www.example.com/a/b?c=1.', 'See a link to example dot com.'],
    ['It grew 35% and/or more.', 'It grew 35 percent and slash or more.'],
    ['Set invoice_jobs and lastError -> done.', 'Set invoice jobs and last Error to done.'],
  ];
  for (const [written, said] of cases) assert.equal(speakable(written), said);
  assert.equal(speakable('Sube un 35% a config.json, p. ej. hoy.', 'es-ES'), 'Sube un 35 por ciento a config punto yeison, por ejemplo, hoy.');
  assert.equal(modelLanguage('es-MX'), 'es');
  assert.equal(modelLanguage('zz'), 'na');
});

test('the page pauses in mid-sentence, keeps pitch at any speed and drops unwanted work', async () => {
  const fetched = [];
  const audios = [];
  const natural = createNatural({
    fetchAudio: (request, signal) =>
      new Promise((resolve) => fetched.push({ text: request.text, signal, done: () => resolve('blob') })),
    createAudio: (url) => {
      const audio = { url, played: 0, paused: false, play: async () => (audio.played++, (audio.paused = false)), pause: () => (audio.paused = true) };
      audios.push(audio);
      return audio;
    },
    urls: { createObjectURL: () => 'u', revokeObjectURL: () => {} },
  });
  const player = createPlayer({
    synth: { speak: (u) => natural.speak(u), cancel: () => natural.cancel(), canPause: () => true, pause: () => natural.pause(), resume: () => natural.resume() },
    Utterance: class {
      constructor(text) {
        this.text = text;
      }
    },
    options: () => ({ voice: 'F1', lang: 'en', rate: 1.5 }),
  });
  player.load(['One.', 'Two.']);
  player.play();
  fetched[0].done();
  await tick();
  assert.deepEqual([audios[0].playbackRate, audios[0].preservesPitch], [1.5, true]);
  player.pause();
  assert.equal(audios[0].paused, true);
  player.toggle();
  assert.deepEqual([audios.length, audios[0].played, player.state], [1, 2, 'playing']);
  natural.setRate(2);
  assert.equal(audios[0].playbackRate, 2);
  audios[0].onended();
  natural.prepare([{ text: 'Three.', lang: 'en', voice: 'F1' }]);
  natural.prepare([{ text: 'Four.', lang: 'en', voice: 'F1' }]);
  assert.deepEqual(fetched.map((f) => [f.text, f.signal.aborted]), [['One.', false], ['Two.', false], ['Three.', true], ['Four.', false]]);
});

test('closing lets a running sentence finish instead of killing the thread', async () => {
  const script = join(tempDir(), 'worker.mjs');
  const log = join(tempDir(), 'log');
  writeFileSync(script, `
    import { appendFileSync } from 'node:fs';
    import { parentPort } from 'node:worker_threads';
    let turn = Promise.resolve();
    parentPort.on('message', (m) => {
      turn = turn.then(async () => {
        if (m.close) { appendFileSync(${JSON.stringify(log)}, 'closed'); return parentPort.close(); }
        await new Promise((r) => setTimeout(r, 200));
        appendFileSync(${JSON.stringify(log)}, 'ran,');
        parentPort.postMessage({ id: m.id });
      });
    });
  `);
  const engine = createEngine('unused', pathToFileURL(script));
  const running = engine.run({ text: 'x' });
  await engine.close();
  await running;
  assert.equal(readFileSync(log, 'utf8'), 'ran,closed');
});

test('a file of the right size but wrong content is not trusted, and is fetched again', async (t) => {
  const { baseUrl, requests } = await host(t);
  const home = tempDir();
  const dir = modelDir(home);
  mkdirSync(join(dir, 'onnx'), { recursive: true });
  mkdirSync(join(dir, 'voice_styles'), { recursive: true });
  writeFileSync(join(dir, 'onnx/a.onnx'), Buffer.alloc(5000, 9)); // same size, wrong bytes
  writeFileSync(join(dir, 'voice_styles/F1.json'), contents['voice_styles/F1.json']); // copied in, good
  assert.equal(installed(dir, files), false);

  const voice = createVoice({ home, files, baseUrl, engine: fakeEngine() });
  await voice.ready();
  assert.ok(!existsSync(join(dir, 'onnx/a.onnx')));
  assert.equal(voice.state().installed, false);
  await voice.download();
  assert.equal(voice.state().installed, true);
  assert.deepEqual(requests.map((r) => r[0]), ['onnx/a.onnx']); // the good file was kept

  // Verified once: remembered, until the file changes.
  assert.equal(installed(dir, files), true);
  writeFileSync(join(dir, 'onnx/a.onnx'), Buffer.alloc(5000, 9));
  utimesSync(join(dir, 'onnx/a.onnx'), new Date(), new Date(Date.now() + 5000));
  assert.equal(installed(dir, files), false);
});
