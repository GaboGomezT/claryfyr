import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

export const DEFAULT_MODEL = 'anthropic/claude-sonnet-5-6';
const TIMEOUT_MS = 10 * 60 * 1000;

/** The model interface: { id, complete({ system, prompt, signal }) => text }. */
export function createPiModel(id = DEFAULT_MODEL, { command = 'pi' } = {}) {
  return {
    id,
    complete({ system, prompt, signal }) {
      const args = ['-p', '--no-session', '--no-tools', '--no-context-files', '--no-skills', '--no-extensions', '--model', id, '--system-prompt', system];
      return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
          cwd: tmpdir(), // no project-local configuration
          stdio: ['pipe', 'pipe', 'pipe'],
          signal,
          timeout: TIMEOUT_MS,
        });
        let out = '';
        let err = '';
        child.stdout.setEncoding('utf8').on('data', (chunk) => (out += chunk));
        child.stderr.setEncoding('utf8').on('data', (chunk) => (err = (err + chunk).slice(-4000)));
        child.on('error', (error) => {
          if (error.code === 'ENOENT') {
            reject(new Error(`Could not run "${command}": it was not found on PATH. Install pi, or pass --digest FILE.json.`));
          } else {
            reject(error);
          }
        });
        child.on('close', (code, killedBy) => {
          if (code === 0) resolve(out);
          else reject(new Error(`pi failed (${killedBy || `exit ${code}`}): ${err.trim() || 'no error output'}`));
        });
        child.stdin.on('error', () => {}); // the exit status reports the failure
        child.stdin.end(prompt);
      });
    },
  };
}
