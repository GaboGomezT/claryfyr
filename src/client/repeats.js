/**
 * Which of a card's blocks to show by default. A critical block is collapsed
 * only when an earlier card also carries it and the reader has actually viewed
 * it: card order alone says nothing about what was read.
 */
export function splitOriginal(card, viewed) {
  if (!card.critical) return { open: new Set(), collapsed: [] };
  const collapsed = card.repeated.filter((id) => viewed.has(id));
  return { open: new Set(card.blocks.filter((id) => !collapsed.includes(id))), collapsed };
}
