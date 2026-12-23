import test from 'node:test';
import assert from 'node:assert/strict';
import { layout, sideHeadings, wrapLabel } from '../src/client/layout.js';
import { readDiagrams } from '../src/diagrams.js';
import { sampleDigest, samplePlan } from './helpers.js';

const parts = (n, extra = () => ({})) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, label: i % 3 ? `Part ${i}` : `A rather long part name number ${i} with an_unbroken_identifier_in_it`, ...extra(i) }));
const link = (from, to, label) => ({ from: `p${from}`, to: `p${to}`, ...(label && { label }) });

const overlap = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
const labelBox = (l) => ({ x: l.anchor === 'middle' ? l.x - l.w / 2 : l.anchor === 'end' ? l.x - l.w : l.x, y: l.y, w: l.w, h: l.h });

function check(diagram, width) {
  const out = layout(diagram, width);
  const what = `${diagram.kind} ${diagram.parts.length} parts at ${width}`;
  const all = [...out.boxes, ...out.labels.map(labelBox)];
  all.forEach((a, i) => {
    assert.ok(a.x >= -1 && a.y >= -1 && a.x + a.w <= out.width + 1 && a.y + a.h <= out.height + 1, `${what}: outside the canvas ${JSON.stringify(a)}`);
    for (const b of all.slice(i + 1)) assert.ok(!overlap(a, b), `${what}: overlap ${JSON.stringify([a, b])}`);
  });
  assert.equal(new Set(out.paths.map((p) => p.d)).size, out.paths.length, `${what}: two links on top of each other`);
  return out;
}

test('boxes and labels never overlap, for any kind, size or width', () => {
  for (const width of [326, 358, 680]) {
    for (const n of [2, 3, 6, 10]) {
      const chain = Array.from({ length: n - 1 }, (_, i) => link(i, i + 1, i % 2 ? 'sends the whole batch' : undefined));
      // Branches, a loop back, a self loop and a doubled link.
      const tangled = [...chain, link(n - 1, 0, 'try again later'), link(0, n - 1, 'skip'), link(1, 1, 'retry'), link(0, 1, 'also')].slice(0, 14);
      const some = parts(n);
      for (const kind of ['flow', 'states', 'sequence']) {
        check({ kind, parts: some, links: chain }, width);
        check({ kind, parts: some, links: tangled }, width);
      }
      check({ kind: 'timeline', parts: some, links: [] }, width);
      if (n > 2) check({ kind: 'before_after', parts: parts(n, (i) => ({ side: i < n / 2 ? 'before' : 'after' })), links: [] }, width);
    }
  }
});

test('a short plain chain is a row on a wide window and a column on a narrow one', () => {
  const diagram = { kind: 'flow', parts: parts(3), links: [link(0, 1), link(1, 2)] };
  assert.equal(new Set(layout(diagram, 680).boxes.map((b) => b.y)).size, 1);
  assert.equal(new Set(layout(diagram, 358).boxes.map((b) => b.x)).size, 1);
});

test('long words are wrapped, never dropped', () => {
  const lines = wrapLabel('averyveryveryveryveryverylongidentifier and more', 80);
  assert.ok(lines.every((l) => l.length <= 9));
  assert.equal(lines.join('').replace(/ /g, ''), 'averyveryveryveryveryverylongidentifierandmore');
});

test('a bad diagram is dropped with a reason, and only that one', () => {
  const digest = sampleDigest();
  const good = digest.cards.find((c) => c.diagram);
  digest.cards[0].diagram = { ...good.diagram, links: [{ from: 'x', to: 'y' }] };
  digest.cards[1].diagram = 'flowchart TD';
  digest.diagram.nodes[0].cardId = 'nope';
  const logged = [];
  const found = readDiagrams(digest, samplePlan().sections, (m) => logged.push(m));
  assert.ok(found.cards.has(good.id));
  assert.ok(!found.cards.has(digest.cards[0].id));
  assert.deepEqual(found.map.nodes, []);
  assert.equal(logged.length, 3);
  assert.match(logged[0], /Left out the diagram on card "intro": a link names an unknown part/);
});

test('no more than five cards get a diagram', () => {
  const digest = sampleDigest();
  const { diagram } = digest.cards.find((c) => c.diagram);
  for (const card of digest.cards.slice(0, 8)) card.diagram = diagram;
  assert.equal(readDiagrams(digest, samplePlan().sections).cards.size, 5);
});

test('before and after are headed in the plan’s language', () => {
  const diagram = { kind: 'before_after', parts: parts(2, (i) => ({ side: i ? 'after' : 'before' })), links: [] };
  const headed = (extra) => layout({ ...diagram, ...extra }, 680).headings.map((h) => h.text);
  assert.deepEqual(headed({ language: 'es-MX' }), ['Antes', 'Después']);
  assert.deepEqual(headed({ language: 'en' }), ['Before', 'After']);
  assert.deepEqual(headed({ language: 'sv', sides: { before: 'Före', after: 'Efter' } }), ['Före', 'Efter']);
  assert.deepEqual(sideHeadings('zz'), { before: 'Before', after: 'After' });
});
