/**
 * Diagrams are data from the model, never drawing code. Each is checked on its
 * own: a bad one is dropped with a log line and the rest of the digest stays.
 */
import { Ajv } from 'ajv';

export const KINDS = ['flow', 'sequence', 'states', 'before_after', 'timeline'];
export const MAX_CARD_DIAGRAMS = 5;

const id = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$' };
const text = (maxLength) => ({ type: 'string', minLength: 1, maxLength });
const object = (properties, optional = []) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
  properties,
});
const list = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems });
const link = object({ from: id, to: id, label: text(40) }, ['label']);

export const CARD_DIAGRAM_SCHEMA = object(
  {
    kind: { enum: KINDS },
    title: text(80),
    reason: text(200),
    sides: object({ before: text(24), after: text(24) }), // headings, in the plan's language
    parts: list(object({ id, label: text(60), side: { enum: ['before', 'after'] } }, ['side']), 10, 2),
    links: list(link, 14),
    steps: list(object({ caption: text(160), parts: list(id, 10), links: list({ type: 'integer', minimum: 0 }, 14), sourceIds: list(text(100), 20, 1) }), 10, 2),
  },
  ['sides'],
);
export const MAP_SCHEMA = object({
  nodes: list(object({ id, label: text(60), cardId: id }), 10, 1),
  edges: list(link, 14),
});

const ajv = new Ajv({ allErrors: true });
const cardShape = ajv.compile(CARD_DIAGRAM_SCHEMA);
const mapShape = ajv.compile(MAP_SCHEMA);
const shapeError = (check) => `${check.errors[0].instancePath || '(root)'} ${check.errors[0].message}`;

const duplicate = (ids) => ids.find((value, i) => ids.indexOf(value) !== i);

/** Why a card's diagram can't be drawn, or null. */
function cardError(diagram, blockIds) {
  if (!cardShape(diagram)) return shapeError(cardShape);
  const { kind, parts, links, steps } = diagram;
  if (duplicate(parts.map((p) => p.id))) return 'two parts share an id';
  const side = new Map(parts.map((p) => [p.id, p.side]));
  if (kind === 'before_after') {
    if (!['before', 'after'].every((s) => parts.some((p) => p.side === s)) || parts.some((p) => !p.side)) {
      return 'every part needs a side, with something both before and after';
    }
    if (links.some((l) => side.get(l.from) !== side.get(l.to))) return 'a link crosses from before to after';
  }
  if ((kind === 'sequence' || kind === 'states') && !links.length) return `a ${kind} diagram needs links`;
  if (links.some((l) => !side.has(l.from) || !side.has(l.to))) return 'a link names an unknown part';
  for (const step of steps) {
    if (!step.parts.length && !step.links.length) return 'a step lights up nothing';
    if (step.parts.some((p) => !side.has(p))) return 'a step names an unknown part';
    if (step.links.some((i) => i >= links.length)) return 'a step names an unknown link';
    if (step.sourceIds.some((s) => !blockIds.has(s))) return 'a step cites an unknown block';
  }
  return null;
}

/** The digest's diagrams that can be drawn: { map, cards: Map(cardId -> diagram) }. */
export function readDiagrams(digest, sections, log = () => {}) {
  const blockIds = new Set(sections.flatMap((s) => s.blocks.map((b) => b.id)));
  const cards = new Map();
  for (const card of digest.cards) {
    if (card.diagram === undefined || card.diagram === null) continue;
    const error = cards.size >= MAX_CARD_DIAGRAMS ? `more than ${MAX_CARD_DIAGRAMS} diagrams` : cardError(card.diagram, blockIds);
    if (error) log(`Left out the diagram on card "${card.id}": ${error}.`);
    else cards.set(card.id, card.diagram);
  }

  let map = { nodes: [], edges: [] };
  const given = digest.diagram;
  const known = new Set(digest.cards.map((c) => c.id));
  const nodes = new Set(given?.nodes?.map?.((n) => n?.id));
  let error = null;
  if (!mapShape(given)) error = shapeError(mapShape);
  else if (duplicate(given.nodes.map((n) => n.id))) error = 'two parts share an id';
  else if (given.nodes.some((n) => !known.has(n.cardId))) error = 'a part leads to an unknown card';
  else if (given.edges.some((e) => !nodes.has(e.from) || !nodes.has(e.to))) error = 'a link names an unknown part';
  if (error) log(`Left out the big picture diagram: ${error}.`);
  else map = given;
  return { map, cards };
}
