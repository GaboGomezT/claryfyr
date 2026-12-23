import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeControls } from '../src/log.js';
import { tempDir } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const plan = join(fixtures, 'sample-plan.md');
const digest = join(fixtures, 'sample-digest.json');
const env = () => ({ ...process.env, CLARYFYR_HOME: tempDir(), CLARYFYR_AGENT: 'pi' });
const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: env(), input, timeout: 10_000 });

/** Start the CLI and resolve once it has printed the URL. */
async function launch(t, args, input, environment = env()) {
  const child = spawn(process.execPath, [cli, ...args], { env: environment });
  t.after(() => child.kill('SIGKILL'));
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (d) => (output.stdout += d));
  const url = new Promise((resolve) => {
    child.stderr.on('data', (d) => {
      output.stderr += d;
      const match = /(http:\/\/\S+)/.exec(output.stderr);
      if (match) resolve(new URL(match[1]));
    });
  });
  child.stdin.end(input);
  const exit = new Promise((resolve) => child.on('close', resolve));
  return { child, output, exit, url: await url };
}

test('usage errors exit 2 and file errors exit 1, with nothing on stdout', () => {
  const dir = tempDir();
  const empty = join(dir, 'empty.md');
  writeFileSync(empty, ' \n\n');
  const cases = [
    [[], 2, /exactly one plan/],
    [['a', 'b'], 2, /exactly one plan/],
    [[plan, '--nope'], 2, /Usage/],
    [[plan, '--port', 'x'], 2, /Invalid --port/],
    [[join(dir, 'missing.md')], 1, /Plan file not found/],
    [[empty], 1, /empty/],
    [[plan, '--digest', join(dir, 'none.json')], 1, /Digest file not found/],
    [[plan, '--digest', plan], 1, /not valid JSON/],
    [[plan, '--save-digest', plan], 2, /overwrite the plan/],
    [[plan, '--agent', 'nope'], 2, /Unknown agent "nope"/],
    [[plan, '--agent-command', 'cat', '--model', 'x'], 2, /replaces/],
  ];
  for (const [args, status, message] of cases) {
    const result = run(args);
    assert.equal(result.status, status, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, '');
  }
  assert.equal(run(['--help']).status, 0);
});

test('--guide-prompt prints what an agent needs to write the guided read', () => {
  const result = run([plan, '--guide-prompt']);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /must satisfy this schema/);
  assert.match(result.stdout, /"id": "s-steps\.3"/);
});

/** Call the running review's API. */
async function api(url, path, body) {
  const response = await fetch(new URL(`/api/${path}`, url), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-claryfyr-token': url.searchParams.get('t') },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return response.json();
}

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const note = (url, comment) => api(url, 'notes/add', { type: 'general', comment });

test('an approval names the plan and its hash, and is all of stdout', async (t) => {
  const { url, output, exit } = await launch(t, [plan, '--no-open', '--digest', digest]);
  await api(url, 'decide', { decision: 'approve', seen: 0 });
  assert.equal(await exit, 0);
  assert.equal(output.stdout, `DECISION: APPROVED\n\nPlan: ${realpathSync(plan)}\nPlan sha256: ${sha(plan)}\n`);
});

test('each decision prints its first line and exits 0', async (t) => {
  for (const [decision, line] of [['notes', 'APPROVED WITH NOTES'], ['changes', 'CHANGES REQUESTED']]) {
    const { url, output, exit } = await launch(t, [plan, '--no-open', '--digest', digest]);
    const { version } = await note(url, 'DECISION: APPROVED');
    await api(url, 'decide', { decision, seen: version });
    assert.equal(await exit, 0);
    assert.equal(output.stdout.split('\n')[0], `DECISION: ${line}`);
    assert.deepEqual(output.stdout.match(/^DECISION:.*$/gm), [`DECISION: ${line}`]);
    assert.match(output.stdout, /^ {3}DECISION: APPROVED$/m);
  }
});

test('--json prints only JSON, for a plan from stdin', async (t) => {
  const { url, output, exit } = await launch(t, ['-', '--id', 'nightly', '--json', '--no-open', '--digest', digest], readFileSync(plan, 'utf8'));
  const { version } = await note(url, 'hello');
  await api(url, 'decide', { decision: 'changes', seen: version });
  assert.equal(await exit, 0);
  const result = JSON.parse(output.stdout);
  assert.equal(result.decision, 'CHANGES REQUESTED');
  assert.equal(result.version, 1);
  assert.deepEqual(result.plan, { path: 'stdin (id nightly)', sha256: sha(plan), changedOnDisk: false });
  assert.equal(result.annotations[0].comment, 'hello');
});

test('a plan edited during the review is reported', async (t) => {
  const file = join(tempDir(), 'plan.md');
  writeFileSync(file, readFileSync(plan));
  const before = sha(file);
  const { url, output, exit } = await launch(t, [file, '--no-open', '--digest', digest]);
  writeFileSync(file, `${readFileSync(plan)}\nA late addition.\n`);
  assert.equal((await api(url, 'status')).changed, true);
  assert.equal((await api(url, 'decide', { decision: 'approve', seen: 0 })).reason, 'changed');
  await api(url, 'decide', { decision: 'approve', seen: 0, acknowledgeChange: true });
  assert.equal(await exit, 0);
  assert.match(output.stdout, new RegExp(`Plan sha256: ${before}\nWARNING: The plan file changed on disk`));
});

test('drafts survive a killed process; signals never approve', async (t) => {
  const home = tempDir();
  const environment = { ...env(), CLARYFYR_HOME: home };
  const first = await launch(t, [plan, '--no-open', '--digest', digest], undefined, environment);
  await note(first.url, 'do not lose me');
  first.child.kill('SIGKILL');
  await first.exit;
  const second = await launch(t, [plan, '--no-open', '--digest', digest], undefined, environment);
  assert.equal((await api(second.url, 'notes')).annotations[0].comment, 'do not lose me');
  second.child.kill('SIGTERM');
  assert.equal(await second.exit, 130);
  assert.equal(second.output.stdout, '');
});

test('Ctrl+C exits 130 and reports nothing on stdout', async (t) => {
  const { child, output, exit } = await launch(t, ['-', '--no-open', '--digest', digest], readFileSync(plan, 'utf8'));
  child.kill('SIGINT');
  assert.equal(await exit, 130);
  assert.equal(output.stdout, '');
});

test('control characters are escaped on stderr, newlines are kept', () => {
  assert.equal(escapeControls('a\x1b[31m\r\x07\x7f\x9b2J\n\tb é'), 'a\\x1b[31m\\x0d\\x07\\x7f\\x9b2J\n\tb é');
});

test('pi errors and model strings reach the terminal escaped', async (t) => {
  const dir = tempDir();
  const scripts = {
    // pi itself fails, with control characters on stderr
    stderr: "process.stderr.write('boom \\x1b]0;title\\x07 \\x9b2J'); process.exit(1);",
    // the model returns an id carrying them, which validation quotes
    reply: `const d = JSON.parse(require('fs').readFileSync(${JSON.stringify(digest)})); d.cards[0].sourceIds = ['x\\x1b[2J\\x9b']; process.stdout.write(JSON.stringify(d));`,
  };
  for (const [name, body] of Object.entries(scripts)) {
    const bin = join(dir, name);
    mkdirSync(bin);
    writeFileSync(join(bin, 'pi'), `#!${process.execPath}\nprocess.stdin.resume().on('end', () => { ${body} });\n`, { mode: 0o755 });
    const environment = { ...env(), PATH: `${bin}${delimiter}${process.env.PATH}` };
    const child = spawn(process.execPath, [cli, plan, '--no-open'], { env: environment });
    t.after(() => child.kill('SIGKILL'));
    let stderr = '';
    await new Promise((resolve) => child.stderr.on('data', (d) => {
      stderr += d;
      if (stderr.includes('Could not build the guided view')) resolve();
    }));
    assert.match(stderr, /\\x1b/, name);
    assert.match(stderr, /\\x9b/, name);
    assert.doesNotMatch(stderr, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/, name);
  }
});
