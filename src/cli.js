#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { AGENTS, createModel } from './agents.js';
import { digestPlan, guidePrompt } from './digest.js';
import { formatFeedback } from './feedback.js';
import { log } from './log.js';
import { parsePlan } from './parse.js';
import { validateDigest } from './schema.js';
import { startServer } from './server.js';
import { createStore, writeFileAtomic } from './store.js';
import { createVoice } from './voice/index.js';

const USAGE = `Usage: claryfyr FILE [options]
       claryfyr - [options]           read the plan from stdin

Opens a local web page for reading and annotating a Markdown plan, waits for the
reviewer to decide, and prints the decision and notes on stdout. An AI model
first makes the guided read, usually in about a minute; the page says when it's ready.
It can run for a long time: give it no timeout, and only exit code 0 is a decision.

Options:
  --no-open            do not open a browser; use the URL printed on stderr
  --port N             listen on this port (default: a random free one)
  --agent NAME         which coding agent writes the guided read: ${Object.keys(AGENTS).join(', ')}
                       (default: the one that started Claryfyr, else the first installed)
  --model ID           model for that agent, named the way it names them
  --agent-command CMD  use any other command: instructions on stdin, reply on stdout
  --guide-prompt       print the instructions for writing the guided read, and exit;
                       for an agent that writes it itself
  --digest FILE.json   use this guided read; no AI call
  --save-digest PATH   write the guided read to PATH once it is ready
  --json               print the result as JSON
  --id NAME            name the review, to compare versions of a plan from stdin
  --help               show this help

Exit codes: 0 any decision, 1 error, 2 bad usage, 130 cancelled.
`;

class Failure extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

function parseCommand(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        'no-open': { type: 'boolean' },
        port: { type: 'string' },
        model: { type: 'string' },
        agent: { type: 'string' },
        'agent-command': { type: 'string' },
        'guide-prompt': { type: 'boolean' },
        digest: { type: 'string' },
        'save-digest': { type: 'string' },
        json: { type: 'boolean' },
        id: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw new Failure(`${error.message}\n\n${USAGE}`, 2);
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (positionals.length !== 1) throw new Failure(`Give exactly one plan file (or -).\n\n${USAGE}`, 2);
  const port = values.port === undefined ? 0 : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Failure(`Invalid --port "${values.port}".`, 2);
  if (values.id !== undefined && !values.id.trim()) throw new Failure('--id needs a name.', 2);
  const agent = values.agent ?? (values['agent-command'] ? undefined : process.env.CLARYFYR_AGENT || undefined);
  if (agent !== undefined && !Object.hasOwn(AGENTS, agent)) {
    throw new Failure(`Unknown agent "${agent}". Use one of ${Object.keys(AGENTS).join(', ')}, or --agent-command, or --guide-prompt.`, 2);
  }
  if (values['agent-command'] && (values.agent || values.model)) throw new Failure('--agent-command replaces --agent and --model.', 2);
  return { ...values, agent, file: positionals[0], port };
}

async function readStdin() {
  if (process.stdin.isTTY) throw new Failure('"-" reads the plan from stdin, but nothing is piped in.', 2);
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function readBytes(path, what) {
  try {
    return readFileSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Failure(`${what} not found: ${path}`);
    throw new Failure(`Could not read ${what.toLowerCase()} ${path}: ${error.message}`);
  }
}

function readDigestFile(path, plan) {
  let digest;
  try {
    digest = JSON.parse(readBytes(path, 'Digest file').toString('utf8'));
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure(`Digest file ${path} is not valid JSON: ${error.message}`);
  }
  const errors = validateDigest(digest, plan.sections);
  if (errors.length) throw new Failure(`Digest file ${path} does not fit this plan:\n- ${errors.join('\n- ')}`);
  return digest;
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** What the result says was reviewed, and how to tell whether it since changed. */
function reviewed(options, bytes) {
  const hash = sha256(bytes);
  const id = options.id?.trim();
  if (options.file === '-') {
    return { path: id ? `stdin (id ${id})` : 'stdin', sha256: hash, key: id ? `id:${id}` : null, isChanged: () => false };
  }
  const path = realpathSync(options.file);
  const isChanged = () => {
    try {
      return sha256(readFileSync(path)) !== hash;
    } catch {
      return true; // deleted or unreadable
    }
  };
  return { path, sha256: hash, key: id ? `id:${id}` : `file:${path}`, isChanged };
}

/** True when both paths name the same existing file. */
function sameFile(a, b) {
  try {
    const x = statSync(a);
    const y = statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return resolve(a) === resolve(b);
  }
}

function openBrowser(url) {
  const [command, ...args] =
    process.platform === 'darwin'
      ? ['open', url]
      : process.platform === 'win32'
        ? ['rundll32', 'url.dll,FileProtocolHandler', url]
        : ['xdg-open', url];
  const failed = () => log('Could not open a browser; open the URL above yourself.');
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', failed);
  child.on('exit', (code) => code && failed());
  child.unref();
}

async function main(argv) {
  const options = parseCommand(argv);
  if (options.help) {
    process.stderr.write(USAGE);
    return 0;
  }

  const bytes = options.file === '-' ? await readStdin() : readBytes(options.file, 'Plan file');
  const plan = parsePlan(bytes.toString('utf8'));
  if (!plan.text.trim()) throw new Failure('The plan is empty.');
  if (options['guide-prompt']) {
    process.stdout.write(`${guidePrompt(plan)}\n`);
    return 0;
  }
  const save = options['save-digest'];
  if (save && options.file !== '-' && sameFile(save, options.file)) {
    throw new Failure('--save-digest would overwrite the plan.', 2);
  }

  const target = reviewed(options, bytes);
  const store = createStore();
  const fixed = options.digest ? readDigestFile(options.digest, plan) : null;
  const model = createModel({ agent: options.agent, command: options['agent-command'], model: options.model });

  const loadDigest = async (signal) => {
    const digest = fixed ?? (await digestPlan(plan, { model, store, signal, log }));
    if (save) {
      try {
        writeFileAtomic(save, `${JSON.stringify(digest, null, 2)}\n`);
        log(`Saved the summary to ${save}`);
      } catch (error) {
        log(`Could not save the summary to ${save}: ${error.message}`);
      }
    }
    return digest;
  };

  // CLARYFYR_VOICE=system keeps to the voices of the browser.
  const voice = process.env.CLARYFYR_VOICE === 'system' ? null : createVoice({ home: store.root, log });
  let finish;
  const outcome = new Promise((resolveOutcome) => (finish = resolveOutcome));
  const server = await startServer({
    plan,
    name: options.file === '-' ? 'Plan from stdin' : basename(options.file),
    loadDigest,
    store,
    voice,
    port: options.port,
    reviewKey: target.key,
    isChanged: target.isChanged,
    onDecision: (result) => finish(result),
    log,
  }).catch((error) => {
    throw new Failure(`Could not start the server: ${error.message}`);
  });

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => finish('cancelled'));

  log(`Review the plan at ${server.url}`);
  if (!fixed && model.label) log('The guided read usually takes about a minute to make. The page says when it is ready.');
  log('Waiting for your decision. Ctrl+C cancels.');
  if (!options['no-open']) openBrowser(server.url);

  const result = await outcome;
  await server.close();
  if (result === 'cancelled') {
    log('Cancelled. No decision was made.');
    await voice?.close();
    return 130;
  }
  const changed = result.changed || target.isChanged();
  if (changed) log('Warning: the plan file changed on disk during the review.');
  const planInfo = { path: target.path, sha256: target.sha256, changed };
  const feedback = formatFeedback({ ...result, plan: planInfo, json: options.json });
  // The result is out before the voice is shut down, whatever that does.
  await new Promise((written) => process.stdout.write(feedback, written));
  await voice?.close();
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    log(error instanceof Failure ? error.message : error.stack);
    process.exitCode = error.code === 2 ? 2 : 1;
  },
);
