/** The "What changed since your last review" screen. */
import { h } from './dom.js';
import { LABELS } from './labels.js';

const KINDS = { comment: 'Comment', delete: 'Delete', general: 'General comment' };
export const kindOf = (note) => (note.type === 'label' ? LABELS.find((l) => l.id === note.label)?.name : KINDS[note.type]);

function feedbackList(items) {
  if (!items.length) return null;
  return h('ul', { class: 'feedback' }, items.map((note) =>
    h('li', {},
      h('strong', {}, `Your note last time: ${kindOf(note)}`),
      note.sent ? null : ' (never sent)',
      note.quote || note.generated ? h('blockquote', {}, note.generated?.selected ?? note.quote) : null,
      note.comment ? h('p', {}, note.comment) : null,
    ),
  ));
}

/** Old text was rendered by the server with raw HTML disabled. */
function previous(html) {
  const element = h('div', { class: 'previous' });
  element.innerHTML = html;
  return element;
}

export function renderChanges({ revisions, sections, originalOf, actions }) {
  const heading = (id) => sections.get(id).heading || 'Introduction';
  const remaining = new Set(revisions.feedback);
  const take = (test) => {
    const found = [...remaining].filter(test);
    for (const note of found) remaining.delete(note);
    return feedbackList(found);
  };
  const current = (id) => h('div', { 'data-changed': id }, originalOf(sections.get(id)));
  const general = take((n) => n.type === 'general');

  const edited = revisions.edited.map(({ id, oldHtml }) => [
    h('h3', {}, `Edited: ${heading(id)}`),
    current(id),
    h('details', {}, h('summary', {}, 'Previous text'), previous(oldHtml)),
    take((n) => n.currentSection === id),
  ]);
  const added = revisions.added.map((id) => [h('h3', {}, `Added: ${heading(id)}`), current(id)]);
  const removed = revisions.removed.map((s) => [
    h('h3', {}, `Removed: ${s.heading}`),
    previous(s.html),
    take((n) => n.currentSection === null && n.removedSection === s.id),
  ]);
  const unmatched = take((n) => n.currentSection === null);
  const others = feedbackList([...remaining]);

  return [
    h('h2', { class: 'screen-title' }, 'What changed since your last review'),
    revisions.decision ? h('p', { class: 'meta' }, `Last time: ${revisions.decision.toLowerCase()}.`) : null,
    h('p', { class: 'actions' }, actions),
    edited, added, removed,
    edited.length + added.length + removed.length ? null : h('p', {}, 'Only the order or spacing changed.'),
    others ? [h('h3', {}, 'Notes on unchanged sections'), others] : null,
    unmatched ? [h('h3', {}, 'Notes that match no single section now'), unmatched] : null,
    general ? [h('h3', {}, 'General comments'), general] : null,
  ];
}
