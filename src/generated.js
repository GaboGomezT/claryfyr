/**
 * What a note on generated content refers to: a name for the reader and agent,
 * and the source blocks that content was made from.
 */
import { plainText } from './client/inline.js';

const GROUPS = { decisions: 'decisions', risks: 'risks', openQuestions: 'open questions' };
const WARMUP = { title: 'the warm-up', about: 'the warm-up, "What this is about"', why: 'the warm-up, "Why it exists"', decide: 'the warm-up, "What you need to decide"' };
const unique = (ids) => [...new Set(ids)];

/** `ref` as the page names it (data-gen); null when the view has no such thing. */
export function describe(ref, view, sections) {
  if (!view || typeof ref !== 'string') return null;
  const [kind, ...rest] = ref.split('.');
  const rest1 = rest.join('.');
  const card = (id) => view.cards.find((c) => c.id === id);
  const sourcesOf = (items) => unique(items.flatMap((item) => item.sourceIds));

  if (['figure', 'part', 'step', 'link', 'side'].includes(kind)) {
    const found = card(rest[0]);
    const diagram = found?.diagram;
    if (!diagram) return null;
    const on = `of the diagram on the card "${plainText(found.title)}"`;
    if (kind === 'figure') return { label: `the title ${on}`, blockIds: found.sourceIds };
    if (kind === 'step') {
      const step = diagram.steps[Number(rest[1])];
      return step ? { label: `step ${Number(rest[1]) + 1} ${on}`, blockIds: step.sourceIds } : null;
    }
    const behind = (test) => {
      const ids = unique(diagram.steps.filter(test).flatMap((s) => s.sourceIds));
      return ids.length ? ids : found.sourceIds;
    };
    const name = (id) => plainText(diagram.parts.find((p) => p.id === id).label);
    if (kind === 'link') {
      const link = diagram.links[Number(rest[1])];
      if (!link?.label) return null;
      return {
        label: `the link "${plainText(link.label)}" from "${name(link.from)}" to "${name(link.to)}" ${on}`,
        blockIds: behind((s) => s.links.includes(Number(rest[1]))),
      };
    }
    if (kind === 'side') {
      if (!['before', 'after'].includes(rest[1])) return null;
      const ids = new Set(diagram.parts.filter((p) => p.side === rest[1]).map((p) => p.id));
      return { label: `the "${rest[1]}" side ${on}`, blockIds: behind((s) => s.parts.some((p) => ids.has(p))) };
    }
    const part = diagram.parts.find((p) => p.id === rest[1]);
    if (!part) return null;
    return { label: `the part "${plainText(part.label)}" ${on}`, blockIds: behind((s) => s.parts.includes(part.id)) };
  }
  if (kind === 'card') {
    const found = card(rest1);
    return found ? { label: `the summary of the card "${plainText(found.title)}"`, blockIds: found.sourceIds } : null;
  }
  const nodes = view.diagram?.nodes ?? [];
  if (kind === 'node') {
    const node = nodes.find((n) => n.id === rest1);
    return node ? { label: `the diagram part "${plainText(node.label)}"`, blockIds: card(node.cardId)?.sourceIds ?? [] } : null;
  }
  if (kind === 'edge') {
    const edge = view.diagram?.edges[Number(rest1)];
    if (!edge?.label) return null;
    const ends = [edge.from, edge.to].map((id) => nodes.find((n) => n.id === id));
    return {
      label: `the diagram link "${plainText(edge.label)}" from "${plainText(ends[0].label)}" to "${plainText(ends[1].label)}"`,
      blockIds: unique(ends.flatMap((n) => card(n.cardId)?.sourceIds ?? [])),
    };
  }
  if (kind === 'diagram') {
    return { label: 'the diagram', blockIds: unique(nodes.flatMap((n) => card(n.cardId)?.sourceIds ?? [])) };
  }
  if (kind === 'warmup') {
    const { sources, terms } = view.warmup ?? {};
    if (rest[0] === 'term') {
      const term = terms?.[Number(rest[1])];
      if (!term) return null;
      return { label: `the warm-up's definition of "${plainText(term.term)}"`, blockIds: term.sourceIds };
    }
    if (!Object.hasOwn(WARMUP, rest1)) return null;
    const own = { about: sources.about, why: sources.why, decide: sources.decisionNeeded }[rest1];
    return { label: WARMUP[rest1], blockIds: own ?? unique(Object.values(sources).flat()) };
  }
  if (kind === 'decide') {
    const [group, index] = rest;
    if (!group) return { label: 'the decide screen', blockIds: sourcesOf(Object.keys(GROUPS).flatMap((g) => view[g] ?? [])) };
    if (!Object.hasOwn(GROUPS, group)) return null;
    const items = index === undefined ? view[group] : [view[group]?.[Number(index)]];
    if (!items || items.includes(undefined)) return null;
    return { label: `the decide screen, ${GROUPS[group]}`, blockIds: sourcesOf(items) };
  }
  return null;
}
