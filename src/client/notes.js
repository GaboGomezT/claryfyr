/**
 * Annotations in the page: the toolbar on a selection, the comment editor, the
 * notes panel and the three decisions. The server holds the drafts.
 */
import { paint, pickable, select, targetOf } from './annotate.js';
import { canonical } from './canon.js';
import { createMargin } from './margin.js';
import { kindOf } from './changes.js';
import { $, h } from './dom.js';
import { LABELS, lineLabel } from './labels.js';

const DECISIONS = [
  ['approve', 'Approve'],
  ['notes', 'Approve with notes'],
  ['changes', 'Request changes'],
];
const PAST = { approve: 'Approved', notes: 'Approved with notes', changes: 'Changes requested' };

/**
 * `app` supplies: api, root(), sentenceRange(), jump(note), showGeneral(),
 * changed() (notes were updated) and ended(message).
 */
export function createNotesUI(app) {
  let notes = { version: 0, annotations: [], drafts: {} };
  let restoring = []; // drafts left open when a page closed, still to be shown
  let pending = null; // target of the toolbar
  let draft = null; // what the editor is editing
  let picked = -1;
  let sending = false;
  let typing;
  let queue = Promise.resolve();
  // The editor moves around the page; keep hold of it while it is detached.
  const editor = $('editor');
  const field = (name) => editor.querySelector(`#editor-${name}`);
  let marks = new Map();

  /* ---------- server ---------- */

  // In order, so that a late autosave can't bring back a finished draft.
  function send(path, body) {
    const next = queue.then(() => app.api(path, body));
    queue = next.catch(() => {});
    return next;
  }

  function apply(next) {
    notes = next;
    const count = notes.annotations.length;
    $('notes-count').textContent = count || '';
    $('notes-count').hidden = !count;
    for (const button of document.querySelectorAll('[data-needs-notes]')) button.disabled = !count;
    for (const hint of document.querySelectorAll('.needs-notes')) hint.hidden = Boolean(count);
    const sent = alreadySent();
    $('sent-notice').hidden = !sent;
    $('sent-text').textContent = `You already sent ${sent === 1 ? 'this note' : `these ${sent} notes`} for this version.`;
    if ($('notes-dialog').open) renderList();
    app.changed();
  }

  const alreadySent = () => notes.annotations.filter((a) => a.sent).length;

  const change = async (op, body) => apply(await send(`notes/${op}`, body));
  const reload = async () => apply(await send('notes'));
  const report = (error) => app.error(`Could not save the note: ${error.message}`);

  /* ---------- toolbar ---------- */

  const selectionTarget = () => {
    const selection = getSelection();
    return selection.rangeCount ? targetOf(app.root(), selection.getRangeAt(0)) : null;
  };

  function showPicker(target) {
    pending = target;
    $('picker').hidden = !target;
    if (!target) $('picker-labels').hidden = true;
    else $('pick-delete').disabled = Boolean(target.gen);
    document.body.classList.toggle('picking', Boolean(target));
  }

  function clearPick() {
    getSelection().removeAllRanges();
    showPicker(null);
  }

  function selectionChanged() {
    const target = selectionTarget();
    // Moving focus to the toolbar must not throw its target away.
    if (!target && $('picker').contains(document.activeElement)) return;
    showPicker(target);
  }

  /** The selection, else the sentence being read or focused, else the toolbar's. */
  function currentTarget() {
    const selected = selectionTarget();
    if (selected) return selected;
    if (pending) return pending;
    const sentence = app.sentenceRange();
    return sentence ? targetOf(app.root(), sentence) : null;
  }

  /** Pick the next block from the keyboard, like selecting it with the mouse. */
  function pickBlock(step) {
    const list = pickable(app.root());
    if (!list.length) return;
    if (picked < 0 || !list[picked]) {
      picked = list.findIndex((e) => e.getBoundingClientRect().bottom > 0);
      picked = Math.max(0, picked);
    } else picked = Math.min(list.length - 1, Math.max(0, picked + step));
    select(list[picked]);
    showPicker(selectionTarget());
  }

  async function annotate(type, label) {
    const target = currentTarget();
    if (!target) return pickBlock(1); // show what would be annotated first
    if (type === 'delete' && target.gen) return;
    if (type === 'comment') return openEditor({ type, target, quote: target.quote });
    clearPick();
    try {
      await change('add', { type, label, target });
    } catch (error) {
      report(error);
    }
  }

  function toggleLabels() {
    if (!pending && !currentTarget()) return pickBlock(1);
    if (!pending) showPicker(currentTarget());
    const row = $('picker-labels');
    row.hidden = !row.hidden;
    if (!row.hidden) row.querySelector('button').focus();
  }

  /* ---------- editor ---------- */

  const draftBody = () => ({ ...draft, comment: field('text').value, seq: ++draft.seq });
  const autosave = () => send('notes/editing', { key: draft.key, editing: draftBody() }).catch(report);

  const marked = (elements, quote) =>
    elements.find((e) => canonical(e.textContent).includes(canonical(quote.split('\n')[0]))) ?? elements[0];

  /** Where the text being written about is on this screen. */
  function draftMark() {
    if (draft.id) return marks.get(draft.id);
    const target = draft.target ?? {};
    const root = app.root();
    const element = target.parts
      ? root.querySelector(`[data-anchor="${CSS.escape(target.parts[0].block)}"]`)
      : target.gen ? marked([...root.querySelectorAll(`[data-gen="${CSS.escape([target.gen].flat()[0])}"]`)], target.quote) : null;
    return element ? { element: element.closest('pre') ?? element, range: null } : undefined;
  }

  /** Highlights and margin notes for what is on screen now. */
  function refresh() {
    marks = paint(app.root(), notes.annotations);
    margin.render(notes.annotations, marks, draft ? { id: draft.id, mark: draftMark() } : null, app.showGeneral());
  }

  async function openEditor(next, error = '') {
    if (draft) await finishEditor(false);
    draft = { ...next, key: next.key ?? crypto.randomUUID(), seq: next.seq ?? 0 };
    clearPick();
    field('title').textContent = draft.id ? 'Edit note' : draft.type === 'general' ? 'General comment' : 'Comment';
    field('quote').textContent = draft.quote ?? '';
    field('quote').hidden = !draft.quote;
    field('text').value = draft.comment ?? '';
    field('error').textContent = error;
    editor.hidden = false;
    refresh();
    field('text').focus();
    editor.scrollIntoView({ block: 'nearest' });
    autosave();
  }

  /** Every way of closing the editor keeps the text, except Discard. */
  async function finishEditor(discard) {
    if (!draft) return;
    clearTimeout(typing);
    const body = { ...draftBody(), draftKey: draft.key };
    const original = draft;
    draft = null;
    const focused = editor.contains(document.activeElement);
    editor.hidden = true;
    refresh();
    if (focused) app.root().focus({ preventScroll: true });
    try {
      if (discard || !body.comment.trim()) await change('editing', { key: original.key, editing: null });
      else if (original.id) await change('update', body);
      else await change('add', body);
    } catch (error) {
      return openEditor({ ...original, comment: body.comment }, `Could not save: ${error.message}`);
    }
    if (restoring.length && !draft) openEditor(restoring.shift());
  }

  /** The page is closing: send what is typed without waiting for the queue. */
  function flush() {
    if (!draft) return;
    clearTimeout(typing);
    let editing = draftBody();
    // A closing page may only send a small request; the target is already saved.
    if (JSON.stringify(editing).length > 50_000) editing = { seq: editing.seq, comment: editing.comment };
    app.api('notes/editing', { key: draft.key, editing }, { keepalive: true }).catch(() => {});
  }

  const unfinished = () =>
    Object.values(notes.drafts).filter(
      (d) => d.comment.trim() && d.comment !== notes.annotations.find((a) => a.id === d.id)?.comment,
    );

  const general = () => openEditor({ type: 'general', target: { general: true } });

  /* ---------- panel ---------- */

  function renderList() {
    const sorted = [...notes.annotations].sort((a, b) => (a.ranges[0]?.[0] ?? Infinity) - (b.ranges[0]?.[0] ?? Infinity));
    $('notes-list').replaceChildren(
      ...sorted.map((note) => {
        const where = note.ranges.length ? ` · ${note.heading}, ${lineLabel(note.ranges)}` : '';
        const quote = note.generated ? note.generated.selected : note.quote;
        return h('li', { 'data-note': note.id },
          h('p', { class: 'meta' }, h('strong', {}, kindOf(note)), note.sent || note.resend ? ' (sent before)' : '', where, note.generated ? ` · on ${note.generated.label}` : ''),
          quote ? h('blockquote', {}, quote.length > 200 ? `${quote.slice(0, 200)}…` : quote) : null,
          note.comment ? h('p', {}, note.comment) : null,
          h('p', { class: 'actions' },
            note.type === 'general' ? null : h('button', { type: 'button', onclick: () => { $('notes-dialog').close(); app.jump(note); } }, 'Jump to text'),
            h('button', { type: 'button', onclick: () => { $('notes-dialog').close(); if (note.type !== 'general') app.jump(note); edit(note); } }, 'Edit'),
            h('button', { type: 'button', onclick: () => remove(note.id) }, 'Delete note'),
          ),
        );
      }),
    );
    $('notes-empty').hidden = Boolean(sorted.length);
  }

  /** Write in place: the editor takes the note's spot. */
  const edit = (note) =>
    openEditor({ id: note.id, type: note.type, comment: note.comment, quote: note.generated?.selected ?? note.quote });
  const margin = createMargin({
    root: app.root(),
    editor,
    actions: { edit, remove: (note) => change('remove', { id: note.id }).catch(report) },
  });
  margin.wide.addEventListener('change', () => refresh());

  async function remove(id) {
    const at = [...$('notes-list').children].findIndex((li) => li.dataset.note === id);
    try {
      await change('remove', { id });
    } catch (error) {
      return report(error);
    }
    const next = $('notes-list').children[Math.min(at, $('notes-list').children.length - 1)];
    (next?.querySelector('button') ?? $('notes-general')).focus();
  }

  function openNotes() {
    renderList();
    $('notes-dialog').showModal();
  }

  /* ---------- decisions ---------- */

  /** The three decisions, with why two of them may be unavailable. */
  function decisionControls() {
    const none = !notes.annotations.length;
    return [
      h('p', { class: 'actions' },
        DECISIONS.map(([kind, label]) =>
          h('button', {
            type: 'button',
            class: kind === 'approve' ? 'primary' : undefined,
            'data-needs-notes': kind !== 'approve',
            disabled: kind !== 'approve' && none,
            onclick: () => decide(kind),
          }, label),
        ),
      ),
      h('p', { class: 'meta needs-notes', hidden: !none }, 'To send notes or request changes, add a note or a general comment first.'),
      h('p', {}, h('button', { type: 'button', onclick: () => { $('decide-dialog').close(); general(); } }, 'Add a general comment')),
    ];
  }

  function openDecide(message, buttons) {
    const dialog = $('decide-dialog');
    $('decide-body').replaceChildren(
      ...[
        message ? h('p', { role: 'alert' }, message) : null,
        buttons
          ? h('p', { class: 'actions' }, buttons.map(([label, action]) => h('button', { type: 'button', onclick: action }, label)))
          : decisionControls(),
      ].flat(Infinity).filter(Boolean),
    );
    if (!dialog.open) dialog.showModal();
    // Never leave a confirming button focused by default.
    $('decide-cancel').focus();
  }

  async function decide(decision, flags = {}) {
    if (sending) return;
    sending = true;
    let again = null;
    try {
      await queue;
      app.quiet(); // no audio still on its way when the server closes
      // A confirmation carries the version it was shown for, not the latest one.
      await app.api('decide', { decision, seen: notes.version, ...flags });
      app.ended(`Decision sent: ${PAST[decision]}.`);
    } catch (error) {
      const { reason, count, version, token } = error.body ?? {};
      const close = () => $('decide-dialog').close();
      const choose = (kind, extra) => () => {
        close();
        decide(kind, { ...flags, ...extra });
      };
      const resolve = (keep, then) => async () => {
        close();
        try {
          await change('sent', { keep });
          then();
        } catch (failure) {
          report(failure);
        }
      };
      if (reason === 'sent') {
        await reload().catch(() => {});
        again = () => openDecide(`You already sent ${count === 1 ? 'a note' : `${count} notes`} for this version. Keep or clear?`, [
          ['Keep them', resolve(true, () => decide(decision))],
          ['Clear them', resolve(false, () => openDecide())],
        ]);
      } else if (reason === 'decided') app.ended(`A decision was already sent: ${PAST[error.body.decision]}.`);
      else if (reason === 'stale') {
        await reload().catch(() => {});
        again = () => openDecide('Your notes changed in another tab. Check them and choose again.');
      } else if (reason === 'unsent') {
        await reload().catch(() => {});
        const open = unfinished();
        const choices = decision === 'approve' && notes.annotations.length
          ? [
              ['Approve with notes (send them)', choose('notes', { seen: version, confirm: undefined })],
              ['Approve without sending them', choose('approve', { seen: version, confirm: token })],
            ]
          : [['Send without the unfinished note', choose(decision, { seen: version, confirm: token })]];
        if (open.length) choices.push(['Open the unfinished note', () => { close(); openEditor(open[0]); }]);
        again = () => openDecide(`${count} ${count === 1 ? 'note' : 'notes'} would not be sent.`, choices);
      } else if (reason === 'changed') {
        again = () => openDecide('The plan file changed on disk during this review. The result will refer to the version you reviewed.', [
          ['Send anyway', choose(decision, { seen: version, acknowledgeChange: true })],
        ]);
      } else {
        again = () => openDecide(`The decision was not sent: ${error.message}`);
      }
    } finally {
      sending = false;
    }
    again?.();
  }

  /* ---------- wiring ---------- */

  for (const [id, keep] of [['sent-keep', true], ['sent-clear', false]]) {
    $(id).addEventListener('click', () => change('sent', { keep }).catch(report));
  }
  $('pick-comment').addEventListener('click', () => annotate('comment'));
  $('pick-delete').addEventListener('click', () => annotate('delete'));
  $('pick-label').addEventListener('click', toggleLabels);
  $('pick-close').addEventListener('click', clearPick);
  $('picker-labels').replaceChildren(
    ...LABELS.map((label, i) =>
      h('button', { type: 'button', onclick: () => annotate('label', label.id) }, h('kbd', {}, `${i + 1}`), ` ${label.name}`),
    ),
  );
  // Clicking the toolbar must not clear the selection it acts on.
  $('picker').addEventListener('mousedown', (event) => event.preventDefault());
  let settling;
  document.addEventListener('selectionchange', () => {
    clearTimeout(settling);
    settling = setTimeout(selectionChanged, 120);
  });

  field('save').addEventListener('click', () => {
    if (field('text').value.trim() || draft.type === 'delete' || draft.type === 'label') finishEditor(false);
    else field('error').textContent = 'Write something first, or choose Discard.';
  });
  field('discard').addEventListener('click', () => finishEditor(true));
  field('text').addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => draft && autosave(), 150);
    margin.place();
  });
  window.addEventListener('pagehide', flush);
  editor.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') finishEditor(false); // keeps the text
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) field('save').click();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  $('notes-open').addEventListener('click', openNotes);
  $('notes-close').addEventListener('click', () => $('notes-dialog').close());
  $('notes-general').addEventListener('click', () => { $('notes-dialog').close(); general(); });
  $('notes-decide').addEventListener('click', () => { $('notes-dialog').close(); openDecide(); });
  $('decide-cancel').addEventListener('click', () => $('decide-dialog').close());

  return {
    get version() {
      return notes.version;
    },
    get list() {
      return notes.annotations;
    },
    apply,
    reload,
    /** Comment on a part of a diagram, named rather than selected. */
    noteOn: (ref, quote) => openEditor({ type: 'comment', target: { gen: [ref], quote }, quote }),
    refresh,
    decisionControls,
    openDecide,
    /** Reopen the editor for text that was being typed when the page closed. */
    resume() {
      restoring = unfinished();
      if (restoring.length && !draft) openEditor(restoring.shift());
    },
    /** A new screen: nothing is picked. */
    reset() {
      picked = -1;
      showPicker(null);
    },
    clearPick,
    /** Keyboard shortcuts; returns true when the key was used. */
    key(key) {
      const label = !$('picker').hidden && LABELS[Number(key) - 1];
      if (label) annotate('label', label.id);
      else if (key === 'c') annotate('comment');
      else if (key === 'x') annotate('delete');
      else if (key === 'q') toggleLabels();
      else if (key === 'j') pickBlock(1);
      else if (key === 'k') pickBlock(-1);
      else if (key === 'g') general();
      else if (key === 'm') openNotes();
      else if (key === 'Escape' && pending) clearPick();
      else return false;
      return true;
    },
  };
}
