import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPrompt, digestPlan, generateDigest } from '../src/digest.js';
import { validateDigest } from '../src/schema.js';
import { createStore, dataHome } from '../src/store.js';
import { criticalBlocks, headingIsCritical, ruleBlocks } from '../src/critical.js';
import { splitOriginal } from '../src/client/repeats.js';
import { uncoveredBlocks } from '../src/coverage.js';
import { buildView } from '../src/view.js';
import { parsePlan } from '../src/parse.js';
import { createPiModel } from '../src/pi.js';
import { fakeModel, sampleDigest, samplePlan, tempDir } from './helpers.js';

test('the fixture digest is valid for the fixture plan', () => {
  assert.deepEqual(validateDigest(sampleDigest(), samplePlan().sections), []);
});

test('unknown ids and extra fields are rejected', () => {
  const digest = sampleDigest();
  digest.cards[0].sourceIds = ['nope'];
  digest.diagram.nodes[0].cardId = 'missing'; // drawn or not, never fatal
  assert.equal(validateDigest(digest, samplePlan().sections).length, 1);
  assert.match(validateDigest({ ...sampleDigest(), mermaid: 'x' }, samplePlan().sections)[0], /mermaid/);
});

test('invalid output is retried once with the errors', async () => {
  const model = fakeModel('not json', '```json\n' + JSON.stringify(sampleDigest()) + '\n```');
  assert.deepEqual(await generateDigest(samplePlan(), model), sampleDigest());
  assert.equal(model.calls.length, 2);
  assert.match(model.calls[1].prompt, /rejected[\s\S]*invalid JSON/);
});

test('invalid output twice fails with a clear message', async () => {
  const model = fakeModel('{}');
  await assert.rejects(generateDigest(samplePlan(), model), /invalid digest twice/);
  assert.equal(model.calls.length, 2);
});

test('digests are cached by plan, and the files are private', async () => {
  const store = createStore(join(tempDir(), 'home'));
  const model = fakeModel(sampleDigest());
  await digestPlan(samplePlan(), { model, store });
  await digestPlan(samplePlan(), { model, store });
  assert.equal(model.calls.length, 1);

  await digestPlan(samplePlan(), { model: { ...model, id: 'other/model' }, store });
  assert.equal(model.calls.length, 2);

  const file = join(store.root, 'cache', readdirSync(join(store.root, 'cache'))[0]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(store.root).mode & 0o777, 0o700);
});

test('critical heading rules cover English and Spanish', () => {
  for (const heading of ['Risks', 'Riesgos', 'Decisions needed', 'Decisión', 'Out of scope', 'Fuera de alcance', 'Acceptance criteria', 'Criterios de aceptación', 'Security', 'Seguridad', 'Migration', 'Migración de datos', 'Rollback', 'Breaking changes', 'Open questions', 'Preguntas abiertas']) {
    assert.ok(headingIsCritical(heading), heading);
  }
  for (const heading of ['Context', 'Goal', 'Schedule', 'Contexto', 'Steps']) {
    assert.ok(!headingIsCritical(heading), heading);
  }
});

test('the model cannot downgrade a rule match, and subsections inherit it', () => {
  const view = buildView(samplePlan(), sampleDigest());
  const card = (id) => view.cards.find((c) => c.id === id);
  assert.equal(card('risks').critical, true); // labelled "context" in the digest
  assert.equal(card('rollback').critical, true);
  assert.equal(card('goal').critical, false);
});

test('parent headings are inherited, but not the document title', () => {
  const plan = parsePlan('# Migration plan\n\n## Context\n\nx\n\n## Risks\n\n### Data\n\ny\n');
  assert.deepEqual([...ruleBlocks(plan.sections)], ['s-data.1']);
  const titled = parsePlan('# Migration plan\n\nintro\n\n## Context\n\nx\n');
  assert.deepEqual([...ruleBlocks(titled.sections)], ['s-migration-plan.1']);
});

const view = (change) => {
  const digest = sampleDigest();
  change?.(digest, (id) => digest.cards.find((c) => c.id === id));
  return buildView(samplePlan(), digest);
};

test('a model flag makes the cited blocks critical', () => {
  const critical = view((_, card) => (card('goal').critical = true)).critical;
  assert.ok(critical.includes('s-goal.1'));
});

test('a cited decision makes that block critical, not its section', () => {
  const critical = criticalBlocks(samplePlan().sections, {
    cards: [],
    decisions: [{ sourceIds: ['s-context.2'] }],
    risks: [],
    openQuestions: [],
  });
  assert.ok(critical.has('s-context.2'));
  assert.ok(!critical.has('s-context.1'));
});

test('a repeated critical block is collapsed only after it has been viewed', () => {
  const built = view((digest) => {
    digest.cards.push(
      { ...digest.cards[8], id: 'again', sourceIds: ['s-risks.1'] },
      { ...digest.cards[8], id: 'partly', sourceIds: ['s-risks.2', 's-schedule.1'] },
    );
  });
  const card = (id) => built.cards.find((c) => c.id === id);
  assert.deepEqual(card('risks').repeated, []);
  assert.deepEqual(card('again').repeated, ['s-risks.1']);

  assert.deepEqual([...splitOriginal(card('again'), new Set()).open], ['s-risks.1']);
  assert.deepEqual(splitOriginal(card('again'), new Set(['s-risks.1'])), { open: new Set(), collapsed: ['s-risks.1'] });
  assert.deepEqual([...splitOriginal(card('partly'), new Set(['s-risks.2'])).open], ['s-schedule.1']);
  // Viewing a block doesn't collapse it on the first card that carries it.
  assert.equal(splitOriginal(card('risks'), new Set(['s-risks.1'])).open.size, 3);
});

test('an invalid language tag is rejected', () => {
  for (const language of ['en-US-US', 'de-1901-1901']) {
    const errors = validateDigest({ ...sampleDigest(), language }, samplePlan().sections);
    assert.match(errors.join(), /not a valid BCP 47/, language);
  }
  assert.deepEqual(validateDigest({ ...sampleDigest(), language: 'zh-Hant-TW' }, samplePlan().sections), []);
});

test('a lead-in comes with the list it introduces', () => {
  const plan = parsePlan('# T\n\nDo these:\n\n- one\n- two\n');
  const digest = sampleDigest();
  const entry = { ...digest.cards[0], type: 'step', sourceIds: ['s-t.3'] };
  const built = buildView(plan, { ...digest, cards: [entry], decisions: [], risks: [], openQuestions: [] });
  assert.deepEqual(built.cards[0].blocks, ['s-t.1', 's-t.3']);
  assert.deepEqual(built.uncovered, ['s-t.2']);
});

test('a long uncited lead-in is reported as not covered', () => {
  const covered = (lead, sourceIds) => {
    const plan = parsePlan(`# T\n\n${lead}\n\n- one\n`);
    return uncoveredBlocks(plan.sections, { cards: [{ sourceIds }], decisions: [], risks: [], openQuestions: [] });
  };
  const twelve = 'one two three four five six seven eight nine ten eleven twelve:';
  const requirement = 'Before the flag is turned back on, every worker must be stopped, as follows:';
  assert.deepEqual(covered('Steps:', ['s-t.2']), []);
  assert.deepEqual(covered(twelve, ['s-t.2']), []);
  assert.deepEqual(covered(`extra ${twelve}`, ['s-t.2']), ['s-t.1']);
  assert.deepEqual(covered(requirement, ['s-t.2']), ['s-t.1']);
  assert.deepEqual(covered(`extra ${twelve}`, ['s-t.1', 's-t.2']), []);
});

test('a title that is only a critical term passes it down; a descriptive one does not', () => {
  const critical = (title) => ruleBlocks(parsePlan(`# ${title}\n\n## Data loss\n\nx\n`).sections).has('s-data-loss.1');
  for (const title of ['Risks', 'Open questions', 'Riesgos y decisiones', 'Out of scope', 'Criterios de aceptación', 'Migration']) {
    assert.equal(critical(title), true, title);
  }
  for (const title of ['Migration plan', 'Security review tool', 'Plan de migración', 'Queue design']) {
    assert.equal(critical(title), false, title);
  }
});

test('the store leaves existing directories alone and keeps files private', () => {
  const root = tempDir();
  chmodSync(root, 0o755);
  mkdirSync(join(root, 'state'));
  chmodSync(join(root, 'state'), 0o750);
  const store = createStore(root);
  store.write('settings.json', {});
  store.write('state/a.json', {});
  store.write('cache/b.json', {});
  const mode = (name) => statSync(join(root, name)).mode & 0o777;
  assert.deepEqual([mode('.'), mode('state'), mode('cache')], [0o755, 0o750, 0o700]);
  assert.deepEqual([mode('settings.json'), mode('state/a.json'), mode('cache/b.json')], [0o600, 0o600, 0o600]);
});

test('data under the former name moves once, and only into an empty place', () => {
  const home = tempDir();
  const old = join(home, '.plan-review');
  const kept = () => readFileSync(join(home, '.claryfyr', 'settings.json'), 'utf8');
  mkdirSync(old);
  writeFileSync(join(old, 'settings.json'), 'first');
  assert.equal(dataHome({ CLARYFYR_HOME: '/elsewhere' }, home), '/elsewhere');
  assert.ok(existsSync(old)); // an explicit directory leaves the old data alone
  assert.equal(dataHome({}, home), join(home, '.claryfyr'));
  assert.equal(kept(), 'first');
  assert.ok(!existsSync(old));
  mkdirSync(old);
  writeFileSync(join(old, 'settings.json'), 'second');
  dataHome({}, home);
  assert.equal(kept(), 'first'); // never overwritten
  assert.ok(existsSync(old));
});

test('coverage lists blocks nothing refers to', () => {
  assert.deepEqual(view().uncovered, []);
  const built = view((digest) => {
    digest.cards = digest.cards.filter((c) => c.id !== 'schedule');
    digest.cards.find((c) => c.id === 'problem').sourceIds = ['s-context.1'];
  });
  assert.deepEqual(built.uncovered, ['s-context.2', 's-schedule.1']);
});

test('a missing pi gives a clear error', async () => {
  const model = createPiModel('x/y', { command: 'definitely-not-installed-pi' });
  await assert.rejects(model.complete({ system: 's', prompt: 'p' }), /not found on PATH/);
});

test('the prompt lists blocks and marks rule-matched sections', () => {
  const prompt = buildPrompt(samplePlan());
  const sections = JSON.parse(prompt.slice(prompt.indexOf('[')));
  const find = (heading) => sections.find((s) => s.heading === heading);
  assert.equal(find('Steps').blocks[2].id, 's-steps.3');
  assert.equal(find('Risks').alwaysCritical, true);
  assert.equal(find('Steps').alwaysCritical, undefined);
});


test('pi runs without tools, extensions, skills, context files or a session', async () => {
  const command = join(tempDir(), 'pi');
  writeFileSync(command, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n`, { mode: 0o755 });
  const args = JSON.parse(await createPiModel('a/b', { command }).complete({ system: 'SYS', prompt: 'p' }));
  assert.deepEqual(args, ['-p', '--no-session', '--no-tools', '--no-context-files', '--no-skills', '--no-extensions', '--model', 'a/b', '--system-prompt', 'SYS']);
});
