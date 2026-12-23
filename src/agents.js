/**
 * The guided read is written by whichever coding agent the reader has. Each one
 * is run once, without a conversation, and with no way to act on the plan's text:
 * no tools where it allows that, read-only where it doesn't.
 */
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const TIMEOUT_MS = 10 * 60 * 1000;
const NO_TOOLS = JSON.stringify({ permission: { '*': 'deny' }, tools: { '*': false } });
const model = (flag, id) => (id ? [flag, id] : []);
const together = (system, prompt) => `${system}\n\n${prompt}`;

/**
 * In order of preference when nothing says which to use. `inside` recognises that
 * Claryfyr was started by that agent; `run` gives the arguments and the stdin.
 */
export const AGENTS = {
  pi: {
    label: 'pi',
    command: 'pi',
    model: 'anthropic/claude-sonnet-5-6',
    inside: ['PI_CODING_AGENT'],
    run: (id, system, prompt) => ({
      args: ['-p', '--no-session', '--no-tools', '--no-context-files', '--no-skills', '--no-extensions', '--model', id, '--system-prompt', system],
      input: prompt,
    }),
  },
  claude: {
    label: 'Claude Code',
    command: 'claude',
    model: 'sonnet',
    inside: ['CLAUDECODE'],
    run: (id, system, prompt) => ({
      args: ['-p', '--model', id, '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', '', '--no-session-persistence', '--system-prompt', system],
      input: prompt,
    }),
  },
  codex: {
    label: 'Codex',
    command: 'codex',
    inside: ['CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_CI'],
    run: (id, system, prompt) => ({
      args: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', ...model('--model', id), '-'],
      input: together(system, prompt),
    }),
  },
  opencode: {
    label: 'OpenCode',
    command: 'opencode',
    inside: ['OPENCODE'],
    env: { OPENCODE_CONFIG_CONTENT: NO_TOOLS },
    run: (id, system, prompt) => ({ args: ['run', '--standalone', ...model('--model', id)], input: together(system, prompt) }),
  },
  gemini: {
    label: 'Gemini CLI',
    command: 'gemini',
    inside: ['GEMINI_CLI'],
    run: (id, system, prompt) => ({
      args: ['--approval-mode', 'plan', '--skip-trust', '--extensions', 'none', ...model('--model', id), '--prompt', ''],
      input: together(system, prompt),
    }),
  },
};

export function onPath(command, env = process.env) {
  const names = process.platform === 'win32' ? ['.cmd', '.exe', '.bat'].map((end) => command + end) : [command];
  return (env.PATH ?? '').split(delimiter).some((dir) => names.some((name) => {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return statSync(join(dir, name)).isFile();
    } catch {
      return false;
    }
  }));
}

/** The agent Claryfyr was started by, else the first one installed, else undefined. */
export function findAgent(env = process.env) {
  const installed = Object.keys(AGENTS).filter((name) => onPath(AGENTS[name].command, env));
  return installed.find((name) => AGENTS[name].inside.some((key) => env[key])) ?? installed[0];
}

const NONE = `No supported coding agent was found to write the guided read (looked for ${Object.values(AGENTS).map((a) => a.command).join(', ')}). Your agent can write it itself: see --guide-prompt and --digest in claryfyr --help.`;

/** Run a command with `input` on stdin; resolves to what it prints. */
function run({ command, args, input, env, shell, label, signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: tmpdir(), // no project-local configuration
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      shell,
      signal,
      timeout: TIMEOUT_MS,
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (err = (err + chunk).slice(-4000)));
    child.on('error', (error) => reject(error.code === 'ENOENT' ? new Error(`Could not run ${label}: "${command}" was not found on PATH.`) : error));
    child.on('close', (code, killedBy) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${label} failed (${killedBy || `exit ${code}`}): ${err.trim() || out.trim().slice(-500) || 'no error output'}`));
    });
    child.stdin.on('error', () => {}); // the exit status reports the failure
    child.stdin.end(input);
  });
}

/**
 * The model interface: { id, label, complete({ system, prompt, signal }) => text }.
 * `agent` is a key of AGENTS; `command` is any shell command that reads the
 * instructions on stdin and prints the reply.
 */
export function createModel({ agent, command, model: wanted, env = process.env } = {}) {
  if (command) {
    return {
      id: `command:${command}`,
      label: `the command "${command}"`,
      complete: ({ system, prompt, signal }) => run({ command, args: [], shell: true, env, label: 'The --agent-command', input: together(system, prompt), signal }),
    };
  }
  const name = agent ?? findAgent(env);
  if (!name) return { id: 'none', label: null, complete: async () => { throw new Error(NONE); } };
  const spec = AGENTS[name];
  const id = wanted ?? spec.model;
  // An agent may refuse to start inside itself; this run is a separate one.
  const clean = { ...env, ...spec.env };
  for (const key of spec.inside) delete clean[key];
  return {
    id: name === 'pi' ? id : `${name}:${id ?? 'default'}`,
    label: `${spec.label}${id ? ` (${id})` : ''}`,
    complete({ system, prompt, signal }) {
      const { args, input } = spec.run(id, system, prompt);
      return run({ command: spec.command, args, env: clean, shell: process.platform === 'win32', label: spec.label, input, signal });
    },
  };
}
