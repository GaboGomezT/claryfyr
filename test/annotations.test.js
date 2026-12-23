import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { createAnchorer, createNotes } from '../src/annotations.js';
import { parsePlan } from '../src/parse.js';
import { renderSections } from '../src/render.js';
import { createStore } from '../src/store.js';
import { validateDigest } from '../src/schema.js';
import { alignBlock } from '../src/source-map.js';
import { buildView } from '../src/view.js';
import { sampleDigest, samplePlan, selectionOf, tempDir } from './helpers.js';

const PLAN = `# Deploy **plan**

The worker retries.
The worker retries.
It stops with \`npm run *stop*\`.

- first item
- second [linked](https://example.com/a_(b)) item
  continued &amp; done

| step | owner |
|------|-------|
| drain | ops |
| flush | ops |

\`\`\`sh
# comment
echo "**not bold**"
\`\`\`

> quoted line
> and more
`;

function setup(text = PLAN, cards) {
  const plan = parsePlan(text);
  const sections = renderSections(plan);
  const anchor = createAnchorer(plan, sections, () => cards && { cards });
  const select = (...args) => anchor(selectionOf(sections, ...args));
  return { plan, sections, anchor, select };
}

test('every block of the fixture plan and the tricky plan lines up exactly', () => {
  for (const sections of [renderSections(samplePlan()), setup().sections]) {
    for (const block of sections.flatMap((s) => [s.headingAnchor, ...s.blocks]).filter(Boolean)) {
      assert.ok(alignBlock(block), block.source);
    }
  }
});

test('repeated text is anchored to the occurrence that was selected', () => {
  const { select } = setup();
  const first = select('s-deploy-plan.1', 'The worker retries.');
  const second = select('s-deploy-plan.1', 'The worker retries.', { occurrence: 1 });
  assert.deepEqual([first.ranges, second.ranges], [[[3, 3]], [[4, 4]]]);
  assert.equal(second.exact, true);
  assert.match(second.before, /The worker retries\.\n$/);
  assert.match(second.after, /^\nIt stops/);
});

test('formatting marks, lists, tables, code and quotes give the right lines', () => {
  const { select } = setup();
  const lines = (...args) => {
    const found = select(...args);
    assert.equal(found.exact, true, args.join(' '));
    return found.ranges[0];
  };
  assert.deepEqual(lines('s-deploy-plan.h', 'Deploy plan'), [1, 1]);
  assert.deepEqual(lines('s-deploy-plan.1', 'npm run *stop*'), [5, 5]);
  assert.deepEqual(lines('s-deploy-plan.3', 'second linked item'), [8, 8]);
  assert.deepEqual(lines('s-deploy-plan.3', 'continued & done'), [9, 9]);
  assert.deepEqual(lines('s-deploy-plan.4', 'flush'), [14, 14]);
  assert.deepEqual(lines('s-deploy-plan.4', 'ops', { occurrence: 1 }), [14, 14]);
  assert.deepEqual(lines('s-deploy-plan.5', '# comment'), [17, 17]);
  assert.deepEqual(lines('s-deploy-plan.5', 'echo "**not bold**"'), [18, 18]);
  assert.deepEqual(lines('s-deploy-plan.6', 'and more'), [22, 22]);
});

test('a selection across blocks runs from its first line to its last', () => {
  const { select } = setup();
  const found = select('s-deploy-plan.1', 'It stops', { endBlock: 's-deploy-plan.3', endQuote: 'second' });
  assert.deepEqual(found.ranges, [[5, 8]]);
  assert.deepEqual(found.blockIds, ['s-deploy-plan.1', 's-deploy-plan.2', 's-deploy-plan.3']);
  assert.equal(found.heading, 'Deploy plan');
});

test('front matter can be annotated', () => {
  const { select } = setup('---\nowner: ops\n---\n# A\n\ntext\n');
  assert.deepEqual(select('preamble.0', 'ops').ranges, [[2, 2]]);
});

test('when the page and the source disagree, the whole block is given', () => {
  const { anchor, sections, select } = setup('# A\n\nsee\n![pic](x.png)\nhere\n');
  const image = select('s-a.1', 'here');
  assert.deepEqual([image.exact, image.ranges], [false, [[3, 5]]]);
  const target = selectionOf(sections, 's-a.h', 'A');
  const wrong = anchor({ parts: [{ ...target.parts[0], text: 'something else' }] });
  assert.equal(wrong.exact, false);
  assert.deepEqual(wrong.ranges, [[1, 1]]);
});

test('a note on generated content anchors to the blocks behind it', () => {
  const { anchor } = setup(PLAN, [{ id: 'c', title: 'Steps', sourceIds: ['s-deploy-plan.1', 's-deploy-plan.3'] }]);
  const found = anchor({ gen: ['card.c'], quote: 'It retries' });
  assert.deepEqual(found.ranges, [[3, 5], [8, 9]]);
  assert.match(found.quote, /^The worker retries\.[\s\S]*\n…\n- second/);
  assert.deepEqual(found.generated, { refs: ['card.c'], label: 'the summary of the card "Steps"', selected: 'It retries' });
  assert.throws(() => anchor({ gen: ['card.nope'], quote: 'x' }), /unknown part/);
});

test('notes are validated, saved privately and read back', () => {
  const { anchor, sections } = setup();
  const store = createStore(tempDir());
  const open = () => createNotes({ store, hash: 'h', anchor });
  const notes = open();
  const target = selectionOf(sections, 's-deploy-plan.2', 'first item');

  for (const [request, error] of [
    [{ type: 'nope', target }, /unknown annotation/],
    [{ type: 'label', label: 'nope', target }, /unknown label/],
    [{ type: 'comment', comment: '  ', target }, /empty/],
    [{ type: 'comment', comment: 'x', target: { parts: [{ ...target.parts[0], block: 'zz' }] } }, /unknown block/],
    [{ type: 'comment', comment: 'x', target: { parts: [{ ...target.parts[0], to: 999 }] } }, /out of range/],
    [{ type: 'comment', comment: 'x', target: { parts: [target.parts[0], target.parts[0]] } }, /unknown block/],
    [{ type: 'delete', target: { gen: ['card.c'], quote: 'x' } }, /only original text/],
  ]) {
    assert.throws(() => notes.add(request), error);
  }

  notes.add({ type: 'comment', comment: 'why?', target });
  notes.add({ type: 'delete', target });
  notes.add({ type: 'label', label: 'tests', target });
  notes.add({ type: 'general', comment: 'overall' });
  notes.editing({ key: 'a', editing: { type: 'comment', comment: 'half typ', target, seq: 1 } });
  assert.equal(open().get().drafts.a.comment, 'half typ');
  assert.equal(open().get().version, 4);

  const [comment] = notes.get().annotations;
  notes.update({ id: comment.id, comment: 'why not?' });
  notes.remove({ id: notes.get().annotations[1].id });
  assert.deepEqual(open().get().annotations.map((a) => [a.type, a.comment]), [['comment', 'why not?'], ['label', ''], ['general', 'overall']]);
  assert.equal(statSync(join(store.root, 'drafts/h.json')).mode & 0o777, 0o600);
});

test('only the blocks named are covered, with their own line ranges', () => {
  const { anchor, sections } = setup();
  const part = (block, quote) => selectionOf(sections, block, quote).parts[0];
  const found = anchor({ parts: [part('s-deploy-plan.1', 'It stops'), part('s-deploy-plan.3', 'second'), part('s-deploy-plan.4', 'drain')] });
  assert.deepEqual(found.blockIds, ['s-deploy-plan.1', 's-deploy-plan.3', 's-deploy-plan.4']);
  assert.deepEqual(found.ranges, [[5, 5], [8, 13]]);
  assert.equal(found.quote, 'It stops\n…\nsecond\ndrain');
});

test('literal marks count, so lines in code are never guessed', () => {
  const code = setup('# A\n\n```\n*\nrest # | > here\n    indented\n```\n');
  const whole = code.select('s-a.1', '*\nrest # | > here');
  assert.deepEqual([whole.exact, whole.ranges], [true, [[4, 5]]]);
  assert.deepEqual(code.select('s-a.1', '#').ranges, [[5, 5]]);
  assert.equal(code.select('s-a.1', '    indented').quote, '    indented');

  // An escaped "*" next to emphasis could come from either line: give the block.
  const escaped = setup('# A\n\n*a*\n\\*b\n');
  assert.deepEqual(escaped.select('s-a.1', 'b').ranges, [[4, 4]]);
  const star = escaped.select('s-a.1', '*');
  assert.deepEqual([star.exact, star.ranges], [false, [[3, 4]]]);
});

test('each editor keeps its own draft, and closing one leaves the others', () => {
  const { anchor, sections } = setup();
  const store = createStore(tempDir());
  const notes = createNotes({ store, hash: 'h', anchor });
  const target = selectionOf(sections, 's-deploy-plan.2', 'first item');
  const type = (key, comment, seq) => notes.editing({ key, editing: { type: 'comment', comment, target, seq } });

  type('a', 'from tab A', 2);
  type('a', 'older, arriving late', 1);
  type('b', 'from tab B', 1);
  notes.add({ type: 'comment', comment: 'from tab B', target, draftKey: 'b' });
  notes.add({ type: 'general', comment: 'unrelated' });
  notes.remove({ id: notes.get().annotations[0].id });
  assert.deepEqual(Object.keys(notes.get().drafts), ['a']);
  assert.equal(notes.get().drafts.a.comment, 'from tab A');
  // A small flush from a closing page carries only the text.
  notes.editing({ key: 'a', editing: { seq: 3, comment: 'the last words' } });
  assert.deepEqual([notes.get().drafts.a.comment, notes.get().drafts.a.type], ['the last words', 'comment']);
  notes.editing({ key: 'a', editing: null });
  assert.deepEqual(notes.get().drafts, {});
});

test('a draft on a summary keeps the blocks cited when its editor opened', () => {
  const store = createStore(tempDir());
  const open = (sourceIds) => {
    const { anchor } = setup(PLAN, [{ id: 'c', title: `cites ${sourceIds}`, sourceIds }]);
    return createNotes({ store, hash: 'h', anchor });
  };
  const target = { gen: ['card.c'], quote: 'It retries' };
  open(['s-deploy-plan.1']).editing({ key: 'd', editing: { type: 'comment', comment: 'why', target, seq: 1 } });

  // A new digest reuses the card id for other text.
  const later = open(['s-deploy-plan.4']);
  later.add({ type: 'comment', comment: 'why', target, draftKey: 'd' });
  const [note] = later.get().annotations;
  assert.deepEqual([note.blockIds, note.ranges, note.generated.label], [['s-deploy-plan.1'], [[3, 5]], 'the summary of the card "cites s-deploy-plan.1"']);
});

test('warm-up, diagram and decide notes name what they are on', () => {
  const plan = samplePlan();
  const sections = renderSections(plan);
  const view = buildView(plan, sampleDigest());
  const anchor = createAnchorer(plan, sections, () => view);
  const on = (ref) => anchor({ gen: [ref], quote: 'x' });

  // The warm-up cites the blocks each passage and term rests on.
  assert.deepEqual(on('warmup.about').blockIds, ['s-goal.1']);
  assert.deepEqual(on('warmup.why').blockIds, ['s-context.1', 's-context.2']);
  assert.deepEqual(on('warmup.decide').blockIds, ['s-decisions-needed.1', 's-decisions-needed.2']);
  assert.deepEqual(on('warmup.term.2').blockIds, ['s-steps.5']);
  assert.match(on('warmup.why').quote, /nightly cron task/);
  assert.deepEqual(on('node.send').blockIds, ['s-split-rendering-from-sending.1']);
  assert.equal(on('diagram').generated.label, 'the diagram');
  assert.deepEqual(on('decide.risks.1').blockIds, ['s-risks.3']);
  assert.deepEqual(on('decide.openQuestions').blockIds, ['s-open-questions.1']);
  assert.throws(() => on('decide.risks.9'), /unknown part/);
});

test('warm-up sources must be real blocks', () => {
  const digest = sampleDigest();
  digest.warmup.sources.why = ['nope'];
  digest.warmup.terms[0].sourceIds = ['gone'];
  assert.deepEqual(validateDigest(digest, samplePlan().sections), ['unknown sourceId "nope"', 'unknown sourceId "gone"']);
  delete digest.warmup.sources;
  assert.match(validateDigest(digest, samplePlan().sections)[0], /sources/);
});

test('diagram link labels and sides can be noted', () => {
  const plan = samplePlan();
  const sections = renderSections(plan);
  const digest = sampleDigest();
  const card = digest.cards.find((c) => c.id === 'stages');
  card.diagram.kind = 'before_after';
  card.diagram.parts.forEach((p, i) => (p.side = i ? 'after' : 'before'));
  card.diagram.links = [{ from: 'render', to: 'send', label: 'then' }];
  card.diagram.steps = card.diagram.steps.map((s, i) => ({ ...s, parts: ['render'], links: i === 2 ? [0] : [] }));
  const view = buildView(plan, digest);
  const anchor = createAnchorer(plan, sections, () => view);
  const on = (ref) => anchor({ gen: [ref], quote: 'x' }).generated.label;
  assert.match(on('link.stages.0'), /the link "then" from "Render PDF" to "Send email" of the diagram on the card/);
  assert.match(on('side.stages.before'), /the "before" side of the diagram/);
  assert.match(on('edge.2'), /the diagram link "on failure" from "Send email" to "Retry or mark failed"/);
  assert.throws(() => on('link.stages.5'), /unknown part/);
});
