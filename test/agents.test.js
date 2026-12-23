import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { AGENTS, createModel, findAgent } from '../src/agents.js';
import { tempDir } from './helpers.js';

/** A PATH holding only stand-ins that print how they were called. */
function bin(...names) {
  const dir = tempDir();
  for (const name of names) {
    writeFileSync(join(dir, name), `#!${process.execPath}
let input = '';
process.stdin.on('data', (d) => (input += d)).on('end', () => process.stdout.write(JSON.stringify({ args: process.argv.slice(2), input, env: process.env })));
`, { mode: 0o755 });
  }
  return { PATH: dir };
}
const call = async (options) => JSON.parse(await createModel(options).complete({ system: 'SYS', prompt: 'PLAN' }));

test('the agent that started Claryfyr is used, else the first one installed', () => {
  const env = bin('claude', 'codex', 'opencode');
  assert.equal(findAgent(env), 'claude');
  assert.equal(findAgent({ ...env, CODEX_THREAD_ID: 'x' }), 'codex');
  assert.equal(findAgent({ ...env, GEMINI_CLI: '1' }), 'claude'); // not on PATH
  assert.equal(findAgent(bin('gemini')), 'gemini');
  assert.equal(findAgent(bin()), undefined);
});

test('no agent can act on the text of a plan', async () => {
  const env = bin(...Object.values(AGENTS).map((a) => a.command));
  const pi = await call({ agent: 'pi', env });
  assert.deepEqual(pi.args, ['-p', '--no-session', '--no-tools', '--no-context-files', '--no-skills', '--no-extensions', '--model', AGENTS.pi.model, '--system-prompt', 'SYS']);
  const claude = await call({ agent: 'claude', env });
  assert.equal(claude.args[claude.args.indexOf('--tools') + 1], '');
  for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) assert.ok(claude.args.includes(flag));
  const codex = await call({ agent: 'codex', env });
  assert.equal(codex.args[codex.args.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(codex.args.includes('--ignore-user-config')); // and with it the MCP servers
  const opencode = await call({ agent: 'opencode', env });
  assert.equal(JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT).permission['*'], 'deny');
  const gemini = await call({ agent: 'gemini', env });
  assert.equal(gemini.args[gemini.args.indexOf('--approval-mode') + 1], 'plan');
  for (const { input } of [codex, opencode, gemini]) assert.equal(input, 'SYS\n\nPLAN');
  for (const { input } of [pi, claude]) assert.equal(input, 'PLAN');
});

test('a model is passed on, and an agent can be started from inside itself', async () => {
  const env = { ...bin('claude', 'codex'), CLAUDECODE: '1' };
  const claude = await call({ model: 'opus', env });
  assert.equal(claude.args[claude.args.indexOf('--model') + 1], 'opus');
  assert.equal(claude.env.CLAUDECODE, undefined);
  assert.ok(!(await call({ agent: 'codex', env })).args.includes('--model')); // its own default
  assert.notEqual(createModel({ agent: 'codex', env }).id, createModel({ agent: 'claude', env }).id);
});

test('any command can write the guided read', async () => {
  const env = { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}` };
  assert.equal(await createModel({ command: 'cat | tr a-z A-Z', env }).complete({ system: 's', prompt: 'p' }), 'S\n\nP');
  await assert.rejects(createModel({ command: 'exit 4', env }).complete({ system: 's', prompt: 'p' }), /--agent-command failed \(exit 4\)/);
});

test('without any agent, and with a missing one, the error says what to do', async () => {
  const env = bin();
  await assert.rejects(createModel({ env }).complete({}), /No supported coding agent.*--guide-prompt/);
  await assert.rejects(createModel({ agent: 'codex', env }).complete({ system: 's', prompt: 'p' }), /Codex.*not found on PATH/);
});

test('every supported agent is in the README', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const [name, { label }] of Object.entries(AGENTS)) assert.ok(readme.includes(label) && readme.includes(`\`${name}\``), name);
});
