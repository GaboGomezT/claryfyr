import { Ajv } from 'ajv';

// Bump when the digest shape or the prompt changes: it is part of the cache key.
export const SCHEMA_VERSION = 6;
export const CARD_TYPES = ['context', 'step', 'decision', 'risk', 'scope', 'test'];

const text = (maxLength) => ({ type: 'string', minLength: 1, maxLength });
const object = (properties, optional = []) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
  properties,
});
const list = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems });

const id = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$' };
const sourceIds = list(text(100), 60, 1); // block ids
const item = object({ text: text(400), sourceIds });

export const DIGEST_SCHEMA = object({
  language: { type: 'string', pattern: '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' },
  warmup: object({
    about: text(260),
    why: text(260),
    decisionNeeded: text(260),
    terms: list(object({ term: text(60), definition: text(160), sourceIds }), 5),
    // The blocks each passage rests on.
    sources: object({ about: sourceIds, why: sourceIds, decisionNeeded: sourceIds }),
  }),
  cards: list(
    object(
      {
        id,
        type: { enum: CARD_TYPES },
        title: text(90),
        sentences: list(text(300), 3, 1),
        explanation: text(300),
        critical: { type: 'boolean' },
        sourceIds,
        diagram: {}, // checked on its own (diagrams.js): a bad one is only dropped
      },
      ['critical', 'diagram'],
    ),
    80,
    1,
  ),
  diagram: {},
  decisions: list(item, 10),
  risks: list(item, 30),
  openQuestions: list(item, 30),
}, ['diagram']);

const validateShape = new Ajv({ allErrors: true }).compile(DIGEST_SCHEMA);

/** Returns a list of human-readable errors; empty when the digest is valid. */
export function validateDigest(digest, sections) {
  if (!validateShape(digest)) {
    return validateShape.errors
      .slice(0, 20)
      .map((e) => `${e.instancePath || '(root)'} ${e.message}${e.params.additionalProperty ? `: ${e.params.additionalProperty}` : ''}`);
  }
  const errors = [];
  try {
    Intl.getCanonicalLocales(digest.language); // the pattern alone lets "en-US-US" through
  } catch {
    errors.push(`language "${digest.language}" is not a valid BCP 47 code`);
  }
  const known = new Set(sections.flatMap((s) => s.blocks.map((b) => b.id)));
  const unique = (values, what) => {
    const seen = new Set();
    for (const value of values) {
      if (seen.has(value)) errors.push(`duplicate ${what} id "${value}"`);
      seen.add(value);
    }
    return seen;
  };
  unique(digest.cards.map((c) => c.id), 'card');

  const { sources, terms } = digest.warmup;
  const passages = [...Object.values(sources).map((ids) => ({ sourceIds: ids })), ...terms];
  for (const entry of [...passages, ...digest.cards, ...digest.decisions, ...digest.risks, ...digest.openQuestions]) {
    for (const sourceId of entry.sourceIds) {
      if (!known.has(sourceId)) errors.push(`unknown sourceId "${sourceId}"`);
    }
  }
  return errors.slice(0, 20);
}
