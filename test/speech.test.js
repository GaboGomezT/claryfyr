import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayer, localVoices, pickVoice } from '../src/client/speech.js';
import { cutRuns, sentenceRanges } from '../src/client/sentences.js';
import { codePieces, plainText } from '../src/client/inline.js';
import { addRange, coversAll, overlap } from '../src/client/viewed.js';
import { bionicPieces } from '../src/client/bionic.js';

function setup() {
  const spoken = [];
  const events = [];
  const synth = { speak: (u) => spoken.push(u), cancel: () => events.push('cancel') };
  class Utterance {
    constructor(text) {
      this.text = text;
    }
  }
  const player = createPlayer({
    synth,
    Utterance,
    options: () => ({ rate: 1.5 }),
    onSentence: (i) => events.push(i),
    onFinished: () => events.push('finished'),
  });
  return { player, spoken, events };
}

test('speaks sentences in order and highlights the matching one', () => {
  const { player, spoken, events } = setup();
  player.load(['One.', 'Two.']);
  events.length = 0;
  player.play();
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].rate, 1.5);
  spoken[0].onend();
  spoken[1].onend();
  assert.deepEqual(spoken.map((u) => u.text), ['One.', 'Two.']);
  assert.deepEqual(events, [0, 1, -1, 'finished']);
  assert.equal(player.state, 'idle');
});

test('pause, resume and stop ignore events from cancelled utterances', () => {
  const { player, spoken } = setup();
  player.load(['One.', 'Two.', 'Three.']);
  player.play();
  spoken[0].onend();
  player.pause();
  assert.equal(player.state, 'paused');
  spoken[1].onend(); // late event from the cancelled utterance
  assert.equal(spoken.length, 2);
  player.toggle();
  assert.equal(spoken[2].text, 'Two.');
  player.stop();
  spoken[2].onend();
  assert.equal(spoken.length, 3);
  assert.equal(player.state, 'idle');
  assert.equal(player.index, 0);
});

test('loading a new card stops the old one', () => {
  const { player, spoken, events } = setup();
  player.load(['Old.', 'Old too.']);
  player.play();
  player.load(['New.']);
  assert.ok(events.includes('cancel'));
  spoken[0].onend();
  assert.equal(spoken.length, 1);
  assert.equal(player.state, 'idle');
});

test('only local voices are used; an explicit choice wins over the language', () => {
  const voices = localVoices([
    { name: 'Cloud', lang: 'es-ES', localService: false, default: true },
    { name: 'Alex', lang: 'en-US', localService: true, default: true },
    { name: 'Monica', lang: 'es-ES', localService: true },
  ]);
  assert.equal(voices.length, 2);
  assert.equal(pickVoice(voices, 'es').name, 'Monica');
  assert.equal(pickVoice(voices, 'es', 'Alex').name, 'Alex');
  assert.equal(pickVoice(voices, 'es', 'Gone').name, 'Monica');
  assert.equal(pickVoice(voices, 'fr').name, 'Alex');
  assert.equal(pickVoice(voices, 'fr', 'Monica').name, 'Monica');
});

test('sentences are found and cut across inline elements', () => {
  const runs = ['Run ', 'npm ci', '. Then test. '];
  const text = runs.join('');
  const ranges = sentenceRanges(text);
  assert.deepEqual(ranges.map(([a, b]) => text.slice(a, b).trim()), ['Run npm ci.', 'Then test.']);
  const cut = cutRuns(runs, ranges);
  assert.deepEqual(cut.map((pieces) => pieces.map((p) => p[0]).join('')), runs);
  assert.deepEqual(cut.map((pieces) => pieces.map((p) => p[1])), [[0], [0], [0, -1, 1, -1]]);
});

test('bionic text keeps the words intact', () => {
  const text = 'Revisión of 6,000 accounts.';
  const pieces = bionicPieces(text);
  assert.equal(pieces.map((p) => p[0]).join(''), text);
  assert.deepEqual(pieces.filter((p) => p[1]).map((p) => p[0]), ['Re', 'ac']); // about a quarter; short words stay plain
});

test('code spans in model text are separated from their backticks', () => {
  assert.deepEqual(codePieces('Run `npm ci`, then ``a ` b``.'), [['Run ', false], ['npm ci', true], [', then ', false], ['a ` b', true], ['.', false]]);
  assert.equal(plainText('A `b` and a lone ` mark'), 'A b and a lone ` mark');
});

test('parts of a block add up until all of it has been on screen', () => {
  assert.equal(overlap([[0, 100], [200, 300]]), null); // a jump: nothing stayed put
  assert.deepEqual(overlap([[0, 100], [40, 140]]), [40, 100]);
  let covered = addRange([], [900, 1200]); // jumped to the end of a tall block
  assert.equal(coversAll(covered, 1200), false);
  covered = addRange(covered, [0, 500]);
  assert.equal(coversAll(covered, 1200), false);
  covered = addRange(covered, [450, 901]);
  assert.equal(coversAll(covered, 1200), true);
});
