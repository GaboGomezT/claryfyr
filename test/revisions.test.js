import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlan } from '../src/parse.js';
import { compareWithHistory, createHistory } from '../src/revisions.js';
import { createStore } from '../src/store.js';
import { tempDir } from './helpers.js';

const OLD = '# T\n\n## Keep\n\nsame\n\n## Edit\n\nfirst\n\nsecond\n\n## Drop\n\ngone <b>\n\n## Trim\n\nstay\n\nremove me\n';
const NEW = '# T\n\n## New\n\nfresh\n\n## Keep\n\nsame\n\n## Edit\n\nfirst\n\nchanged\n\n## Trim\n\nstay\n';

const note = (sectionId, comment) => ({ type: 'comment', sectionId, comment, ranges: [[1, 1]] });

test('exactly the added, removed and edited sections are reported, with earlier notes', () => {
  const history = { last: { hash: 'old', text: OLD, decision: 'CHANGES REQUESTED', annotations: [note('s-edit', 'a'), note('s-drop', 'b'), note('s-keep', 'c')] } };
  const found = compareWithHistory(parsePlan(NEW), history);
  assert.deepEqual(found.added, ['s-new']);
  assert.deepEqual(found.edited.map((e) => e.id), ['s-edit', 's-trim']);
  assert.deepEqual(found.removed.map((s) => s.heading), ['Drop']);
  assert.match(found.removed[0].html, /gone &lt;b&gt;/);
  assert.doesNotMatch(JSON.stringify(found.edited), /data-/);
  // Too different to be an edit of the same block: one removed, one added.
  assert.deepEqual(found.edited[0].blocks, [{ id: 's-edit.1' }, { was: '<p>second</p>\n' }, { id: 's-edit.2', added: true }]);
  assert.deepEqual(found.edited[1].blocks, [{ id: 's-trim.1' }, { was: '<p>remove me</p>\n' }]);
  assert.deepEqual(found.feedback.map((n) => [n.comment, n.currentSection, n.sent]), [['a', 's-edit', true], ['b', null, true], ['c', 's-keep', true]]);
});

test('unchanged plans, and first reviews, have nothing to compare', () => {
  assert.equal(compareWithHistory(parsePlan(OLD), {}), null);
  assert.equal(compareWithHistory(parsePlan(OLD), { last: { hash: parsePlan(OLD).hash, text: OLD, annotations: [] } }), null);
});

test('history compares with the last decision, else with unsent notes', () => {
  const store = createStore(tempDir());
  const at = (text) => createHistory({ store, key: 'file:/p', plan: parsePlan(text) });
  const compare = (text) => compareWithHistory(parsePlan(text), at(text).read());

  at(OLD).unsent([note('s-edit', 'draft')]);
  assert.equal(compare(OLD), null);
  assert.equal(compare(NEW).feedback[0].sent, false);
  // Noting something on the new version keeps the earlier one as the base.
  at(NEW).unsent([note('s-new', 'n')]);
  assert.equal(compare(NEW).feedback[0].comment, 'draft');

  at(NEW).decided('APPROVED', []);
  assert.equal(compare(NEW), null);
  assert.equal(compare(OLD).decision, 'APPROVED');
});

test('removing every unsent note leaves nothing to compare with', () => {
  const store = createStore(tempDir());
  const history = createHistory({ store, key: 'k', plan: parsePlan(OLD) });
  history.unsent([note('s-edit', 'x')]);
  history.unsent([]);
  assert.equal(compareWithHistory(parsePlan(NEW), history.read()), null);
});

test('without a path or id nothing is recorded', () => {
  const store = createStore(tempDir());
  const history = createHistory({ store, key: null, plan: parsePlan(OLD) });
  history.decided('APPROVED', []);
  assert.deepEqual(history.read(), {});
});

test('hard breaks and indentation are changes; trailing blank lines are not', () => {
  const compare = (before, after) =>
    compareWithHistory(parsePlan(after), { last: { hash: parsePlan(before).hash, text: before, annotations: [] } });
  assert.deepEqual(compare('# A\n\nline\nnext\n', '# A\n\nline  \nnext\n').edited.map((e) => e.id), ['s-a']);
  assert.deepEqual(compare('    rm -rf x\n', 'rm -rf x\n').edited.map((e) => e.id), ['preamble']);
  const spaced = compare('# A\n\nx\n# B\n', '# A\n\nx\n  \n\n# B\n');
  assert.deepEqual([spaced.edited, spaced.added, spaced.removed], [[], [], []]);
});

test('unsent notes are located from their own version, or left unmatched', () => {
  const a = '# T\n\n## Other\n\nx\n';
  const b = '# T\n\n## Step\n\nalpha\n\n## Step\n\nbeta\n\n## Only\n\none\n';
  const c = '# T\n\n## Step\n\nnew first\n\n## Step\n\nbeta\n\n## Step\n\nalpha changed\n\n## Only\n\none changed\n';
  const snapshot = (text, extra) => ({ hash: parsePlan(text).hash, text, ...extra });
  const found = compareWithHistory(parsePlan(c), {
    last: snapshot(a, { decision: 'APPROVED', annotations: [] }),
    unsent: snapshot(b, { annotations: [note('s-step', 'alpha'), note('s-step-2', 'beta'), note('s-only', 'one')] }),
  });
  assert.deepEqual(found.feedback.map((n) => [n.comment, n.currentSection]), [
    ['alpha', null], // edited, and one of several "Step" sections
    ['beta', 's-step-2'],
    ['one', 's-only'],
  ]);
});

test('blocks are lined up: the same, edited, added or removed', () => {
  const before = '# A\n\n- keep\n- send it to the billing team\n- drop this\n\nEnd.\n';
  const after = '# A\n\n- keep\n- a new one\n- send it to the payments team\n\nEnd.\n';
  const [{ blocks }] = compareWithHistory(parsePlan(after), { last: { hash: parsePlan(before).hash, text: before, annotations: [] } }).edited;
  assert.deepEqual(blocks.map((b) => (b.added ? 'added' : b.was ? (b.id ? 'edited' : 'removed') : 'same')), ['same', 'added', 'edited', 'removed', 'same']);
  assert.match(blocks[2].was, /billing/);
});

test('a second copy of an existing block counts as added', () => {
  const before = '# A\n\nsame\n\nold\n';
  const after = '# A\n\nsame\n\nedited\n\nsame\n';
  const found = compareWithHistory(parsePlan(after), { last: { hash: parsePlan(before).hash, text: before, annotations: [] } });
  assert.equal(found.edited[0].blocks.filter((b) => b.added).length, 2);
});
