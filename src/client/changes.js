/** The "What changed since your last review" screen. */
import { markDiff, textOf } from './diff.js';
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
function rendered(html) {
  const element = h('div');
  element.innerHTML = html;
  return element;
}

const gap = (inList) => h(inList ? 'li' : 'p', { class: 'gap no-read', 'aria-label': 'Unchanged text left out' }, '⋯');

/** Items keep the numbers they have in the plan, whatever is put between them. */
function keepNumbers(root) {
  for (const list of root.querySelectorAll('ol')) {
    [...list.children].forEach((item, i) => item.setAttribute('value', (Number(list.getAttribute('start')) || 1) + i));
  }
}

/** A section as it reads now, with what was added and removed marked in place. */
function edits(body, blocks) {
  keepNumbers(body);
  const elementOf = (id) => {
    const element = body.querySelector(`[data-block="${CSS.escape(id)}"]`);
    return element?.closest('pre') ?? element;
  };
  const changed = blocks.map((b) => Boolean(b.was || b.added));
  let previous = null; // the element after which a removed block belongs
  let skipping = false;

  blocks.forEach((block, i) => {
    if (block.id) {
      const element = elementOf(block.id);
      if (!element) return;
      if (block.added) element.classList.add('added');
      else if (block.was) {
        if (!markDiff(element, textOf(rendered(block.was)))) element.after(h(element.tagName === 'LI' ? 'li' : 'p', { class: 'meta no-read' }, 'Only the formatting of this changed.'));
      } else if (!changed[i - 1] && !changed[i + 1]) {
        // Far from any change: leave it out, with one mark for the whole run.
        if (!skipping) element.before(gap(element.tagName === 'LI'));
        element.hidden = true;
        skipping = true;
        previous = element;
        return;
      }
      skipping = false;
      previous = element;
      return;
    }
    skipping = false;
    const old = rendered(block.was);
    const item = old.querySelector('li');
    const gone = h(previous?.tagName === 'LI' && item ? 'li' : 'div', { class: 'removed no-read' });
    gone.append(...(gone.tagName === 'LI' ? item : old).childNodes);
    const first = body.querySelector('[data-block]');
    if (previous) (gone.tagName === 'LI' ? previous : (previous.closest('ul,ol') ?? previous)).after(gone);
    else if (first) ((first.closest('pre') ?? first).closest('ul,ol') ?? first.closest('pre') ?? first).before(gone);
    else body.append(gone);
    previous = gone;
  });
  for (const list of body.querySelectorAll('ul,ol')) if (![...list.children].some((e) => !e.hidden)) list.hidden = true;
}

export function renderChanges({ revisions, sections, originalOf }) {
  const remaining = new Set(revisions.feedback);
  const take = (test) => {
    const found = [...remaining].filter(test);
    for (const note of found) remaining.delete(note);
    return feedbackList(found);
  };
  const general = take((n) => n.type === 'general');
  /** The section's own heading says what it is; a small label says what happened. */
  const part = (what, content, notes, id) => h('section', { class: `change ${what.toLowerCase()}-section`, 'data-changed': id }, h('p', { class: 'what no-read' }, what), content, notes);

  const edited = revisions.edited.map(({ id, blocks, oldHeading }) => {
    const body = originalOf(sections.get(id));
    const title = body.querySelector('h1,h2,h3,h4,h5,h6');
    if (oldHeading && title) markDiff(title, oldHeading);
    edits(body, blocks);
    return [id, part('Edited', body, take((n) => n.currentSection === id), id)];
  });
  const added = revisions.added.map((id) => [id, part('Added', originalOf(sections.get(id)), null, id)]);
  // In the order of the plan, then what is gone.
  const order = [...sections.keys()];
  const current = [...edited, ...added].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([, element]) => element);
  const removed = revisions.removed.map((s) =>
    part('Removed', h('div', { class: 'removed no-read' }, ...rendered(s.html).childNodes), take((n) => n.currentSection === null && n.removedSection === s.id)));
  const unmatched = take((n) => n.currentSection === null);
  const others = feedbackList([...remaining]);

  return [
    h('h2', { class: 'screen-title' }, 'What changed since your last review'),
    current.length + removed.length
      ? h('p', { class: 'meta legend no-read' }, h('ins', { class: 'diff' }, 'added'), ' ', h('del', { class: 'diff' }, 'removed'))
      : h('p', {}, 'Only the order or spacing changed.'),
    current, removed,
    others ? [h('h3', {}, 'Notes on unchanged sections'), others] : null,
    unmatched ? [h('h3', {}, 'Notes that match no single section now'), unmatched] : null,
    general ? [h('h3', {}, 'General comments'), general] : null,
  ];
}
