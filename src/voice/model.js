/**
 * The voice model files: Supertonic 3 at a pinned revision, downloaded once,
 * checked against known hashes and resumed where an earlier attempt stopped.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const REPOSITORY = 'Supertone/supertonic-3';
export const REVISION = '3cadd1ee6394adea1bd021217a0e650ede09a323';
export const BASE_URL = `https://huggingface.co/${REPOSITORY}/resolve/${REVISION}`;
export const VOICES = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'];

// [path, size, hash]: sha256 for the large files, git's blob sha1 for the rest.
export const FILES = [
  ['LICENSE', 15007, 'git:1e2cbe6cef94c8cdf3ed1fcebc0f5317ca7ad5a1'],
  ['onnx/duration_predictor.onnx', 3700147, 'c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db'],
  ['onnx/text_encoder.onnx', 36416150, 'c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff'],
  ['onnx/tts.json', 8253, 'git:28575b0793c92607a0f0a292550df9bd17709a79'],
  ['onnx/unicode_indexer.json', 277676, 'git:3aaf4d33024aff0be455633c24b3636b3a810150'],
  ['onnx/vector_estimator.onnx', 256534781, '883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c'],
  ['onnx/vocoder.onnx', 101424195, '085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba'],
  ['voice_styles/F1.json', 292046, 'git:421365f307ed1535d8da16845031d0e9fa3e60c5'],
  ['voice_styles/F2.json', 292423, 'git:b09a3a433df8a4856d1d7d64736a56ddf37a4ea3'],
  ['voice_styles/F3.json', 290794, 'git:a366f94c77c4b440404071f1a52bed3ccf83a5ff'],
  ['voice_styles/F4.json', 291808, 'git:39c78a52795320c6101b7eaf984c0e2352fbdc18'],
  ['voice_styles/F5.json', 291479, 'git:06983f8816ad00a8eeb7efd37a33d457587e16f8'],
  ['voice_styles/M1.json', 291748, 'git:bddfff85a7c4c140c11620bd7005d86681dccdac'],
  ['voice_styles/M2.json', 292055, 'git:602ff6c4d6d48cdb71c37461f7c175d71fe8b34b'],
  ['voice_styles/M3.json', 290198, 'git:000b60436b77619b933fdc33628ad737595e6794'],
  ['voice_styles/M4.json', 291522, 'git:aae253ae81185fa06a6469c3f1cdff04ed121ddf'],
  ['voice_styles/M5.json', 291469, 'git:0536b252698830f8536c077edcb94e1ce4768ab6'],
];

export const modelDir = (home) => join(home, 'models', `supertonic-3-${REVISION.slice(0, 8)}`);

const statOf = (path) => {
  try {
    return statSync(path);
  } catch {
    return null;
  }
};
const sizeOf = (path) => statOf(path)?.size ?? -1;

/* Hashing 400 MB at every start would be slow, so what passed is remembered,
   with the size and time it had then. */
const recordOf = (dir) => join(dir, 'verified.json');
const readRecord = (dir) => {
  try {
    return JSON.parse(readFileSync(recordOf(dir), 'utf8'));
  } catch {
    return {};
  }
};
const passed = (record, dir, [name, size, hash]) => {
  const stat = statOf(join(dir, name));
  return Boolean(stat) && stat.size === size && record[name]?.hash === hash && record[name].mtime === stat.mtimeMs;
};
function remember(dir, [name, , hash]) {
  const record = { ...readRecord(dir), [name]: { hash, mtime: statSync(join(dir, name)).mtimeMs } };
  const temp = `${recordOf(dir)}.tmp`;
  writeFileSync(temp, JSON.stringify(record), { mode: 0o600 });
  renameSync(temp, recordOf(dir));
}

/** Every file is present and has passed its hash check since it last changed. */
export function installed(dir, files = FILES) {
  const record = readRecord(dir);
  return files.every((file) => passed(record, dir, file));
}

async function digest(path, size, expected) {
  const git = expected.startsWith('git:');
  const hash = createHash(git ? 'sha1' : 'sha256');
  if (git) hash.update(`blob ${size}\0`);
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return (git ? 'git:' : '') + hash.digest('hex');
}

/**
 * Check files that are there but not yet known to be good (copied in by hand,
 * or changed since). Bad ones are removed, so that a download repairs them.
 */
export async function verify(dir, files = FILES, log = () => {}) {
  for (const file of files) {
    const [name, size, hash] = file;
    const path = join(dir, name);
    if (sizeOf(path) < 0 || passed(readRecord(dir), dir, file)) continue;
    if (sizeOf(path) === size && (await digest(path, size, hash)) === hash) remember(dir, file);
    else {
      rmSync(path);
      log(`Removed ${name}: it did not match its expected hash.`);
    }
  }
}

/** Fetch whatever is missing. `onProgress(done, total)` counts bytes on disk. */
export async function download(dir, { files = FILES, baseUrl = BASE_URL, onProgress = () => {}, signal } = {}) {
  const total = files.reduce((sum, [, size]) => sum + size, 0);
  let done = 0;
  await verify(dir, files);
  for (const file of files) {
    const [name, size, hash] = file;
    const path = join(dir, name);
    if (passed(readRecord(dir), dir, file)) {
      done += size;
      onProgress(done, total);
      continue;
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const part = `${path}.part`;
    if (sizeOf(part) > size) rmSync(part);
    let have = Math.max(0, sizeOf(part));
    if (have < size) {
      const response = await fetch(`${baseUrl}/${name}`, { signal, headers: have ? { Range: `bytes=${have}-` } : {} });
      if (!response.ok) throw new Error(`Could not download ${name}: HTTP ${response.status}`);
      if (response.status !== 206) have = 0; // the server sent the whole file
      let received = have;
      await pipeline(
        Readable.fromWeb(response.body),
        async function* (source) {
          for await (const chunk of source) {
            received += chunk.length;
            onProgress(done + received, total);
            yield chunk;
          }
        },
        createWriteStream(part, { flags: have ? 'a' : 'w', mode: 0o600 }),
        { signal },
      );
    }
    if (sizeOf(part) !== size) throw new Error(`The download of ${name} stopped early. Try again to resume it.`);
    if ((await digest(part, size, hash)) !== hash) {
      rmSync(part);
      throw new Error(`${name} did not match its expected hash and was removed.`);
    }
    renameSync(part, path);
    remember(dir, file);
    done += size;
    onProgress(done, total);
  }
}
