import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

/** Write through a temporary file and rename, readable only by the user. */
export function writeFileAtomic(path, data) {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Data kept under the tool's former name is moved to the new place, once: only
 * when there is something to move and nothing at the destination.
 */
export function migrateData(from, to) {
  if (existsSync(to) || !existsSync(from)) return false;
  try {
    renameSync(from, to);
    return true;
  } catch {
    return false; // another run moved it first, or it can't be moved
  }
}

/** CLARYFYR_HOME as it is given, or ~/.claryfyr. */
export function dataHome(env = process.env, home = homedir()) {
  if (env.CLARYFYR_HOME) return env.CLARYFYR_HOME;
  const root = join(home, '.claryfyr');
  migrateData(join(home, '.plan-review'), root);
  return root;
}

/** JSON files under the data directory. */
export function createStore(root = dataHome()) {
  // Private permissions for what we create; existing directories are the user's.
  const ensureDir = (dir) => {
    const first = mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!first) return;
    for (let made = resolve(dir); ; made = dirname(made)) {
      chmodSync(made, 0o700);
      if (made === resolve(first)) break;
    }
  };
  return {
    root,
    read(name) {
      try {
        return JSON.parse(readFileSync(join(root, name), 'utf8'));
      } catch {
        return null; // Missing or damaged: start fresh.
      }
    },
    write(name, value) {
      const path = join(root, name);
      ensureDir(root);
      ensureDir(dirname(path));
      writeFileAtomic(path, JSON.stringify(value));
    },
  };
}
