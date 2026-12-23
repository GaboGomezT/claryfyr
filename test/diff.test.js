import test from 'node:test';
import assert from 'node:assert/strict';
import { wordDiff } from '../src/client/diff.js';

const side = (runs, skip) => runs.filter(([kind]) => kind !== skip).map(([, text]) => text).join('');

test('only the words that changed are marked', () => {
  assert.deepEqual(wordDiff('Keep failed jobs 90 days.', 'Keep failed jobs 30 days.'), [
    ['same', 'Keep failed jobs '], ['del', '90'], ['ins', '30'], ['same', ' days.'],
  ]);
  assert.deepEqual(wordDiff('Use v1.2.3 now', 'Use v1.2.4 now').filter(([k]) => k !== 'same'), [['del', 'v1.2.3'], ['ins', 'v1.2.4']]);
  assert.deepEqual(wordDiff('4,200 jobs', '4,350 jobs').slice(0, 2), [['del', '4,200'], ['ins', '4,350']]);
  assert.deepEqual(wordDiff('same text', 'same text'), [['same', 'same text']]);
});

test('neighbouring changes read as one phrase', () => {
  assert.deepEqual(wordDiff('ask the billing team first', 'ask our own support group first'), [
    ['same', 'ask '], ['del', 'the billing team'], ['ins', 'our own support group'], ['same', ' first'],
  ]);
});

test('both versions can be read back from a diff', () => {
  const a = 'One two, three; four (five) six\nseven\n\neight nine ten';
  const b = 'One 2, three four [five] six\nseven new\n\nnine ten eleven';
  const runs = wordDiff(a, b);
  const flat = (text) => text.replace(/\s+/g, ' '); // where only space differs, the new space is shown
  assert.equal(flat(side(runs, 'ins')), flat(a));
  assert.equal(side(runs, 'del'), b);
  assert.deepEqual(wordDiff('', 'x'), [['ins', 'x']]);
  assert.deepEqual(wordDiff('x', ''), [['del', 'x']]);
});
