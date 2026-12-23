import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical } from '../src/client/canon.js';
import { parsePlan } from '../src/parse.js';
import { renderedText } from '../src/source-map.js';

export const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
export const samplePlan = () => parsePlan(fixture('sample-plan.md'));
export const sampleDigest = () => JSON.parse(fixture('sample-digest.json'));
export const tempDir = () => mkdtempSync(join(tmpdir(), 'claryfyr-test-'));

/** A model that returns the given replies in order and records its prompts. */
export function fakeModel(...replies) {
  const calls = [];
  return {
    id: 'fake/model',
    calls,
    async complete(request) {
      calls.push(request);
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      if (reply instanceof Error) throw reply;
      return typeof reply === 'string' ? reply : JSON.stringify(reply);
    },
  };
}

/**
 * The target the page would send for selecting `quote` inside one block, or
 * from the start of `quote` to the end of `endQuote` across blocks.
 */
export function selectionOf(sections, startBlock, quote, { endBlock = startBlock, endQuote = quote, occurrence = 0 } = {}) {
  const all = new Map(sections.flatMap((s) => [s.headingAnchor, ...s.blocks]).filter(Boolean).map((b) => [b.id, b]));
  const textOf = (id) => canonical(renderedText(all.get(id).html));
  let from = -1;
  for (let i = 0; i <= occurrence; i++) from = textOf(startBlock).indexOf(canonical(quote), from + 1);
  const to = textOf(endBlock).indexOf(canonical(endQuote), endBlock === startBlock ? from : 0) + canonical(endQuote).length;
  const ids = [...all.keys()];
  const between = ids.slice(ids.indexOf(startBlock), ids.indexOf(endBlock) + 1);
  const parts = between.map((id, i) => {
    const whole = textOf(id);
    const start = i === 0 ? from : 0;
    const end = i === between.length - 1 ? to : whole.length;
    return { block: id, from: start, to: end, text: endBlock === startBlock ? quote : whole.slice(start, end) };
  });
  return { parts, quote: parts.map((p) => p.text).join('\n') };
}
