// Heading rules that force a section to be treated as critical. Matched against
// accent-stripped, lower-cased headings (and their ancestors). The model can
// add critical sections but never remove one matched here.
const RULES = [
  /\brisks?\b/, /\briesgos?\b/,
  /\bdecisions?\b/, /\bdecisiones\b/, /\bdecidir\b/, /\bdecide\b/,
  /\bscope\b/, /\balcance\b/, /\bnon[- ]?goals?\b/, /\bno[- ]objetivos?\b/,
  /\bacceptance\b/, /\baceptacion\b/, /\bcriteri(a|on|os|o)\b/,
  /\bsecurity\b/, /\bseguridad\b/, /\bprivacy\b/, /\bprivacidad\b/,
  /\bmigrat\w*/, /\bmigraci\w*/, /\bmigrar\b/,
  /\brollback\b/, /\broll back\b/, /\breversion\b/, /\brevertir\b/, /\bmarcha atras\b/,
  /\bbreaking\b/, /\bincompatib\w*/, /\bruptura\b/,
  /\bopen (questions?|issues?|points?)\b/, /\b(preguntas?|cuestiones?|dudas?|puntos?) (abiert[ao]s?|pendientes?)\b/,
  /\bunresolved\b/, /\bunknowns?\b/, /\bdudas\b/, /\bpor decidir\b/,
  /\bwarnings?\b/, /\bcaveats?\b/, /\badvertencias?\b/, /\bdestructive\b/,
];

export const CRITICAL_TYPES = new Set(['decision', 'risk', 'scope']);

const plain = (heading) => heading.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function headingIsCritical(heading) {
  const text = plain(heading);
  return RULES.some((rule) => rule.test(text));
}

const FILLER = /\b(and|or|of|the|out|no|non|changes|y|e|o|u|de|del|el|la|los|las|fuera|cambios)\b/g;

/** True when a heading says nothing beyond critical terms: "Risks", not "Migration plan". */
function isJustCriticalTerms(heading) {
  const rest = RULES.reduce((text, rule) => text.replace(new RegExp(rule.source, 'g'), ' '), plain(heading));
  return headingIsCritical(heading) && !/\p{L}/u.test(rest.replace(FILLER, ' '));
}

/**
 * A section matches through its own heading or a parent's. A descriptive
 * document title (a lone level-1 heading) is not inherited: "# Migration plan"
 * would otherwise make every section critical. "# Risks" is.
 */
function matchesRules(sections) {
  const titles = sections.filter((s) => s.level === 1);
  const title = titles.length === 1 && !isJustCriticalTerms(titles[0].heading) ? titles[0] : null;
  return (s) => {
    const inherited = title && s !== title && s.path[0] === title.heading ? s.path.slice(1) : s.path;
    return inherited.some(headingIsCritical);
  };
}

/** Ids of the blocks in sections a heading rule matches. The model can't change these. */
export function ruleBlocks(sections) {
  return new Set(sections.filter(matchesRules(sections)).flatMap((s) => s.blocks.map((b) => b.id)));
}

/** Ids of the critical blocks: heading rules plus everything the digest flags. */
export function criticalBlocks(sections, digest) {
  const ids = ruleBlocks(sections);
  if (digest) {
    for (const card of digest.cards) {
      if (card.critical || CRITICAL_TYPES.has(card.type)) card.sourceIds.forEach((id) => ids.add(id));
    }
    for (const item of [...digest.decisions, ...digest.risks, ...digest.openQuestions]) {
      item.sourceIds.forEach((id) => ids.add(id));
    }
  }
  return ids;
}
