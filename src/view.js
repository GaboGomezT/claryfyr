import { CRITICAL_TYPES, criticalBlocks } from './critical.js';
import { uncoveredBlocks } from './coverage.js';
import { readDiagrams } from './diagrams.js';

const WORDS_PER_MINUTE = 180;
const words = (...texts) => texts.join(' ').split(/\s+/).filter(Boolean).length;

/** Everything the guided view needs, derived from the plan and a valid digest. */
export function buildView(plan, digest, log = () => {}) {
  const diagrams = readDiagrams(digest, plan.sections, log);
  const critical = criticalBlocks(plan.sections, digest);
  const blocks = plan.sections.flatMap((s) => s.blocks);
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const inPlanOrder = (ids) => blocks.filter((b) => ids.has(b.id)).map((b) => b.id);
  const carried = new Set(); // blocks on an earlier critical card

  const cards = digest.cards.map((card) => {
    const cited = new Set(card.sourceIds);
    const leads = card.sourceIds.map((id) => byId.get(id).lead).filter(Boolean);
    const all = inPlanOrder(new Set([...cited, ...leads]));
    const isCritical = Boolean(card.critical) || CRITICAL_TYPES.has(card.type) || card.sourceIds.some((id) => critical.has(id));

    // The page collapses a repeat once it has been viewed (client/repeats.js).
    // The reading-time estimate assumes the cards are read in order.
    const repeated = isCritical ? all.filter((id) => carried.has(id)) : [];
    const fresh = isCritical ? all.filter((id) => !carried.has(id)) : [];
    fresh.forEach((id) => carried.add(id));

    const shown = !isCritical
      ? card.sentences
      : [card.explanation, ...(fresh.length ? fresh.map((id) => byId.get(id).source) : card.sentences)];
    const diagram = diagrams.cards.get(card.id);
    const captions = diagram?.steps.map((step) => step.caption) ?? [];
    return { ...card, diagram, sourceIds: inPlanOrder(cited), blocks: all, repeated, critical: isCritical, words: words(card.title, ...shown, ...captions) };
  });

  const { about, why, decisionNeeded, terms } = digest.warmup;
  const total =
    words(about, why, decisionNeeded, ...terms.map((t) => `${t.term} ${t.definition}`)) +
    cards.reduce((sum, card) => sum + card.words, 0);

  return {
    language: digest.language,
    warmup: digest.warmup,
    cards,
    diagram: diagrams.map,
    decisions: digest.decisions,
    risks: digest.risks,
    openQuestions: digest.openQuestions,
    critical: inPlanOrder(critical),
    uncovered: uncoveredBlocks(plan.sections, digest),
    minutes: Math.max(1, Math.ceil(total / WORDS_PER_MINUTE)),
    wordsPerMinute: WORDS_PER_MINUTE,
  };
}
