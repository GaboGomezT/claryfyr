/**
 * Notes in the right margin, level with the text they mark; under the text on a
 * narrow window. The editor is one of them.
 */
import { h } from './dom.js';
import { kindOf } from './changes.js';

export const WIDE = '(min-width: 1100px)';
const GAP = 10;

/** Tops for notes that want to be at `wanted`, in order, without overlapping. */
export function stack(wanted, heights, gap = GAP) {
  let free = 0;
  return wanted.map((top, i) => {
    const placed = Math.max(top, free);
    free = placed + heights[i] + gap;
    return placed;
  });
}

const rectOf = (mark) => {
  const rect = mark?.range?.getClientRects()[0];
  return rect ?? mark?.element?.getBoundingClientRect();
};

/** `actions` are { edit(note), remove(note) }. */
export function createMargin({ root, editor, actions }) {
  const wide = matchMedia(WIDE);
  let entries = []; // { element, mark }
  let column = null;
  let connector = null;

  function unlink() {
    connector?.remove();
    connector = null;
    window.CSS?.highlights?.delete('note-active');
  }

  /** Show which text a note belongs to, on hover and focus. */
  function link(entry) {
    unlink();
    const { mark, element } = entry;
    if (mark?.range && window.Highlight) CSS.highlights.set('note-active', new Highlight(mark.range));
    const from = rectOf(mark);
    if (!from || !wide.matches) return;
    const base = root.getBoundingClientRect();
    const to = element.getBoundingClientRect();
    const right = mark.range ? Math.max(...[...mark.range.getClientRects()].map((r) => r.right)) : from.right;
    const y = from.bottom - base.top - 2;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'connector');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    const end = to.left - base.left;
    path.setAttribute('d', `M${right - base.left} ${y}H${end - 24}L${end} ${to.top - base.top + 20}`);
    svg.append(path);
    root.append(svg);
    connector = svg;
  }

  function watch(entry) {
    entry.element.onpointerenter = () => link(entry);
    entry.element.onpointerleave = unlink;
    entry.element.onfocusin = () => link(entry);
    entry.element.onfocusout = unlink;
  }

  const card = (note) =>
    h('article', { class: `margin-note no-read ${note.type}`, tabindex: '0', 'data-note': note.id, 'aria-label': `Your ${kindOf(note)}` },
      h('p', { class: 'note-kind' }, kindOf(note), note.sent || note.resend ? ' · sent before' : ''),
      note.comment ? h('p', { class: 'note-text' }, note.comment) : null,
      h('p', { class: 'actions' },
        h('button', { type: 'button', onclick: () => actions.edit(note) }, 'Edit'),
        h('button', { type: 'button', 'aria-label': 'Delete this note', onclick: () => actions.remove(note) }, 'Delete'),
      ),
    );

  function place() {
    if (!wide.matches || !column) return;
    const base = root.getBoundingClientRect();
    const shown = entries.filter((e) => e.element.isConnected && !e.element.hidden);
    const wanted = shown.map((e) => {
      const rect = rectOf(e.mark);
      return rect ? Math.max(0, rect.top - base.top) : 0;
    });
    const order = shown.map((_, i) => i).sort((a, b) => wanted[a] - wanted[b]);
    const tops = stack(order.map((i) => wanted[i]), order.map((i) => shown[i].element.offsetHeight));
    order.forEach((i, n) => (shown[i].element.style.top = `${tops[n]}px`));
    // The page must be long enough to scroll to the last note.
    const last = order.at(-1);
    column.style.height = last === undefined ? '0' : `${tops.at(-1) + shown[last].element.offsetHeight}px`;
  }

  /** Put a note where it belongs: in the column, or after its block. */
  function attach(element, mark) {
    if (wide.matches) {
      element.style.top = '0';
      column.append(element);
      return;
    }
    element.style.top = '';
    // A mark inside a diagram is in SVG, which can't hold a note: go below it all.
    const marked = mark?.element;
    const target = marked?.closest('svg') ? (marked.closest('.diagram') ?? marked.closest('figure')) : marked;
    if (!target?.isConnected) root.prepend(element);
    else if (['LI', 'DD', 'TD'].includes(target.tagName)) target.append(element);
    else target.after(element);
  }

  /**
   * Show the notes that have a mark on this screen, plus the editor when open:
   * `editing` is { mark, id } or null.
   */
  function render(annotations, marks, editing, showGeneral) {
    unlink();
    // Moving the editor must not take the keyboard from it.
    const focused = editor.contains(document.activeElement) ? document.activeElement : null;
    for (const { element } of entries) if (element !== editor) element.remove();
    column?.remove();
    column = h('div', { id: 'margin', class: 'no-read' });
    if (wide.matches) root.append(column);
    entries = annotations
      .filter((n) => n.id !== editing?.id && (marks.has(n.id) || (showGeneral && n.type === 'general')))
      .map((note) => ({ element: card(note), mark: marks.get(note.id) }));
    if (editing) {
      entries.push({ element: editor, mark: editing.mark });
      attach(editor, editing.mark);
    }
    for (const entry of entries) {
      if (entry.element !== editor) attach(entry.element, entry.mark);
      watch(entry);
    }
    place();
    focused?.focus({ preventScroll: true });
  }

  new ResizeObserver(place).observe(root);
  addEventListener('resize', place);

  return { render, place, wide };
}
