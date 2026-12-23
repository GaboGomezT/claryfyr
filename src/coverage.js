// A lead-in this short ("Steps:") is a label; a longer one may hold a requirement.
const LABEL_WORDS = 12;

/**
 * Blocks that no card or decision item refers to. A short lead-in counts as
 * covered when something it introduces is referenced. No AI involved.
 */
export function uncoveredBlocks(sections, digest) {
  const referenced = new Set(
    [...digest.cards, ...digest.decisions, ...digest.risks, ...digest.openQuestions].flatMap((e) => e.sourceIds),
  );
  const blocks = sections.flatMap((s) => s.blocks);
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const isLabel = (id) => byId.get(id).source.trim().split(/\s+/).length <= LABEL_WORDS;
  for (const block of blocks) {
    if (block.lead && referenced.has(block.id) && isLabel(block.lead)) referenced.add(block.lead);
  }
  return blocks.filter((b) => !referenced.has(b.id)).map((b) => b.id);
}
