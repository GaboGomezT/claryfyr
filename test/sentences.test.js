import test from 'node:test';
import assert from 'node:assert/strict';
import { sentenceRanges } from '../src/client/sentences.js';
import { parsePlan } from '../src/parse.js';
import { renderSections } from '../src/render.js';
import { renderedText } from '../src/source-map.js';
import { fixture } from './helpers.js';

/** Hard-wrap the prose of a plan at some width; code, tables and headings stay. */
function wrap(text, width) {
  let fenced = false;
  return text.split('\n').flatMap((line) => {
    if (line.startsWith('```')) fenced = !fenced;
    if (fenced || /^(```|#|\|| {4})/.test(line) || line.length <= width) return [line];
    const indent = ' '.repeat(/^\s*(?:(?:[-*+]|\d+\.)\s+)?/.exec(line)[0].length);
    const out = [''];
    for (const word of line.split(' ')) {
      // Don't let a wrapped word turn into a list marker.
      if (out.at(-1) && `${out.at(-1)} ${word}`.length > width && !/^(\d+[.)]|[-*+])$/.test(word)) out.push(indent + word);
      else out[out.length - 1] += out.at(-1) ? ` ${word}` : word;
    }
    return out;
  }).join('\n');
}

/** Unwrap prose first, so both versions start from single-line paragraphs. */
const unwrapped = (text) => text.replace(/([^\n])\n(?![\n#|`\-*\d])[ \t]*/g, '$1 ');

function sentences(markdown, language) {
  return renderSections(parsePlan(markdown)).flatMap((section) =>
    section.blocks.filter((b) => b.type !== 'code' && b.type !== 'table').flatMap((block) => {
      const text = renderedText(block.html).trim();
      return sentenceRanges(text, language).map(([a, b]) => text.slice(a, b).replace(/\s+/g, ' '));
    }),
  );
}

for (const [name, language] of [['sample-plan.md', 'en'], ['plan-es.md', 'es']]) {
  test(`${name} hard-wrapped at 80 columns has the same whole sentences`, () => {
    const whole = sentences(unwrapped(fixture(name)), language);
    for (const width of [80, 40]) assert.deepEqual(sentences(wrap(unwrapped(fixture(name)), width), language), whole);
    for (const sentence of whole) assert.match(sentence, /^[¿¡"“(`A-ZÁÉÍÓÚÑ0-9a-z_]/, sentence);
  });
}

const split = (text, language = 'en') => sentenceRanges(text, language).map(([a, b]) => text.slice(a, b));

test('abbreviations, versions and file names don’t end a sentence', () => {
  for (const text of [
    'Use a queue, e.g. Redis or SQS.',
    'One job per account, i.e. Each is separate.',
    'Upgrade to v1.2 of Node.js before PLAN.md is read.',
    'Compare Postgres vs. Redis here.',
    'Wrapped\nover\nthree lines.',
  ]) assert.deepEqual(split(text), [text]);
  assert.deepEqual(split('El Sr. Pérez lo revisa, p. ej. Cada día.', 'es'), ['El Sr. Pérez lo revisa, p. ej. Cada día.']);
  assert.deepEqual(split('First one.\nSecond one.'), ['First one.', 'Second one.']);
  assert.deepEqual(split('Phase 2\n7. Annotation model.\n8. The panel.'), ['Phase 2', '7. Annotation model.', '8. The panel.']);
});
