import { setBionic } from './bionic.js';
import { select } from './annotate.js';
import { renderChanges } from './changes.js';
import { createFigure } from './diagram.js';
import { createFollower, followButton } from './follow.js';
import { $, h } from './dom.js';
import { createNotesUI } from './notes.js';
import { inline, plainText } from './inline.js';
import { lineLabel } from './labels.js';
import { splitOriginal } from './repeats.js';
import { addRange, coversAll, overlap } from './viewed.js';
import { createNatural } from './natural.js';
import { createPlayer, localVoices, pickVoice } from './speech.js';
import { wrapSentences } from './sentences.js';

const token = new URLSearchParams(location.search).get('t') || '';
const BADGES = { context: '◎ Context', step: '→ Step', decision: '◆ Decision', risk: '▲ Risk', scope: '▣ Scope', test: '✓ Test' };

let sections = new Map();
let blocks = new Map(); // block id -> block, with its sectionId and position
let digest = { status: 'pending' };
let view = null;
let saved = null;
let settings = { bionic: false, focus: false, autoAdvance: false, rate: 1 };
let screen = 'original';
let cardIndex = 0;
let lastCardId;
let returnTo = null; // guided screen to go back to from the full original
let viewed = new Set();
const seenOnCard = new Map(); // block id -> number of the card it was read on, this session
let sentences = [];
let cursor = 0;
let ended = false;
let revisions = null;
let changedOnly = false; // going through just the changed cards
let sentencePick = -1;
const startedAt = Date.now();

async function api(path, body, options) {
  const response = await fetch(`/api/${path}`, {
    ...options,
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Claryfyr-Token': token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw Object.assign(new Error(data.error || response.statusText), { body: data });
  return data;
}

// Saves run one at a time so an older state can't overwrite a newer one.
let queue = Promise.resolve();
const post = (path, body) => {
  queue = queue.then(() => api(path, body)).catch(() => {});
  return queue;
};
// Also before there is a guided view; lastCardId keeps the earlier position then.
const saveState = () => !ended && post('state', { screen, cardId: lastCardId, viewed: [...viewed] });
const saveSettings = () => post('settings', settings);

/* ---------- notes ---------- */

const currentCard = () => (view && screen === 'card' ? view.cards[cardIndex] : null);

const notes = createNotesUI({
  api,
  root: () => $('screen'),
  showGeneral: () => screen === 'decide',
  sentenceRange: () => {
    if (!settings.focus && (!player || player.state === 'idle')) return null;
    const spans = sentences[cursor]?.spans.filter((s) => s.isConnected);
    if (!spans?.length) return null;
    const range = document.createRange();
    range.setStartBefore(spans[0]);
    range.setEndAfter(spans.at(-1));
    return range;
  },
  jump: (note) => {
    const ref = note.generated?.refs[0] ?? '';
    const [kind, id] = ref.split('.');
    if (view && ['card', 'figure', 'part', 'step', 'link', 'side'].includes(kind) && view.cards.some((c) => c.id === id)) openCard(id);
    else if (view && (kind === 'warmup' || kind === 'decide')) show(kind);
    else if (view?.diagram.nodes.length && ['node', 'edge', 'diagram'].includes(kind)) show('map');
    else return openFull(note.blockIds[0]);
    reveal(ref);
  },
  changed: () => paintNotes(),
  error: (message) => banner(message, [], 'error'),
  ended: (message) => end(message),
  quiet: () => {
    player.stop();
    local.prepare([]);
  },
});

/** Bring generated content into view; a diagram's is there only once drawn. */
function reveal(ref, tries = 20) {
  if (!ref) return;
  const element = $('screen').querySelector(`[data-gen="${CSS.escape(ref)}"]`);
  if (!element) {
    if (tries) setTimeout(() => reveal(ref, tries - 1), 50);
    return;
  }
  if (element.dataset.step !== undefined) element.closest('figure').showStep(Number(element.dataset.step));
  element.scrollIntoView({ block: 'center' });
  if (element.hasAttribute('tabindex')) element.focus({ preventScroll: true });
}

/** Highlights and margin notes. */
function paintNotes() {
  if (!ended) notes.refresh();
}

/* ---------- audio ---------- */

document.body.append(followButton());
const follower = createFollower({ root: $('screen'), button: $('follow') });

const synth = window.speechSynthesis;
const systemSpeech = Boolean(synth && window.SpeechSynthesisUtterance);
let voices = []; // the system's local voices
let natural = { supported: false, installed: false }; // the local model

async function fetchAudio(request, signal) {
  const response = await fetch('/api/tts', {
    method: 'POST',
    signal,
    headers: { 'X-Claryfyr-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: request.text, lang: request.lang, voice: request.voice }),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || response.statusText);
  return response.blob();
}
const local = createNatural({ fetchAudio, onFail: (error) => banner(`The natural voice failed: ${error.message}`, [], 'error') });

/** The local voice to use, or null for a system one. */
function naturalName() {
  if (!natural.installed) return null;
  if (!settings.voice) return 'F1';
  return settings.voice.startsWith('natural:') ? settings.voice.slice(8) : null;
}

const language = () => view?.language || 'en';
const request = (text) => ({ text, lang: language(), voice: naturalName() });

// One player for both kinds of voice.
let spokenByLocal = false;
const speaker = {
  speak(utterance) {
    spokenByLocal = utterance.natural;
    if (utterance.natural) return local.speak(utterance);
    const spoken = new window.SpeechSynthesisUtterance(utterance.text);
    Object.assign(spoken, { rate: utterance.rate, voice: utterance.voice, lang: utterance.lang });
    spoken.onend = () => utterance.onend();
    spoken.onerror = () => utterance.onerror();
    speaker.current = spoken; // Chrome drops the events of unreferenced ones
    synth.speak(spoken);
  },
  cancel() {
    local.cancel();
    if (!spokenByLocal) synth?.cancel();
  },
  canPause: () => spokenByLocal,
  pause: () => local.pause(),
  resume: () => local.resume(),
};

const player = createPlayer({
  synth: speaker,
  Utterance: class {
    constructor(text) {
      this.text = text;
    }
  },
  options: () => {
    const name = naturalName();
    if (name) return { natural: true, voice: name, lang: language(), rate: settings.rate };
    const voice = pickVoice(voices, language(), settings.voice);
    return { natural: false, voice, lang: voice.lang, rate: settings.rate };
  },
  onSentence: (index) => {
    if (index >= 0) cursor = index;
    mark(index >= 0 || settings.focus ? cursor : -1, index >= 0);
    // From the sentence about to play, so that its pending request is kept.
    if (index >= 0) prepareAudio(index);
  },
  onState: (state) => {
    $('play').textContent = state === 'playing' ? '❚❚ Pause' : state === 'paused' ? '▶ Resume' : '▶ Listen';
  },
  onFinished: () => {
    cursor = 0; // the next Listen starts from the beginning
    if (settings.focus) mark(0, false);
    if (!settings.autoAdvance || !['warmup', 'map', 'card'].includes(screen)) return;
    move(1);
    if (screen !== 'decide') player.play(0);
  },
});

/** Have the next sentences ready, so there are no gaps and no wait on Listen. */
function prepareAudio(from = 0) {
  if (naturalName()) local.prepare(sentences.slice(from, from + 4).map((s) => request(s.text)));
}

const canListen = () => Boolean(naturalName()) || voices.length > 0;
const canOffer = () => natural.supported && !natural.installed;

function loadVoices() {
  voices = systemSpeech ? localVoices(synth.getVoices()) : [];
  const own = naturalName();
  const chosen = !own && voices.length ? pickVoice(voices, language(), settings.voice) : null;
  const option = (value, label, selected) => h('option', { value, selected }, label);
  $('voice').replaceChildren(
    ...[
      natural.installed
        ? h('optgroup', { label: 'Natural (on this computer)' }, natural.voices.map((v) => option(`natural:${v}`, `Supertonic ${v}`, v === own)))
        : null,
      voices.length ? h('optgroup', { label: 'System' }, voices.map((v) => option(v.name, `${v.name} (${v.lang})`, v === chosen))) : null,
    ].filter(Boolean),
  );
  const listen = canListen();
  $('play').hidden = !listen && !canOffer();
  for (const id of ['audio', 'auto-row', 'voice-row']) $(id).hidden = !listen && !canOffer();
  $('voice-get').hidden = !canOffer();
}

/* ---------- getting the natural voice ---------- */

const megabytes = (bytes) => Math.round(bytes / 1e6);

function ask(...parts) {
  const children = parts.filter(Boolean); // replaceChildren would print "null"
  $('voice-ask').hidden = !children.length;
  $('voice-ask').replaceChildren(...children);
}

function offerVoice() {
  if (natural.downloading) return showDownload();
  ask(
    h('p', {}, h('strong', {}, 'Use the natural voice? '), `It is downloaded once, ${megabytes(natural.total)} MB from huggingface.co, and runs on this computer. The text of your plan is not sent anywhere to be read aloud.`),
    natural.error ? h('p', { role: 'alert' }, `The download failed: ${natural.error}`) : null,
    h('button', { type: 'button', class: 'primary', onclick: getVoice }, natural.error ? 'Try again' : `Download (${megabytes(natural.total)} MB)`),
    h('button', { type: 'button', onclick: declineVoice }, voices.length ? 'Use the system voice' : 'Not now'),
  );
}

function declineVoice() {
  settings.noNatural = true;
  saveSettings();
  ask();
  if (voices.length) toggleAudio();
}

function showDownload() {
  ask(
    h('p', {}, `Downloading the natural voice: ${megabytes(natural.done)} of ${megabytes(natural.total)} MB. You can keep reading.`),
    h('progress', { max: natural.total, value: natural.done, 'aria-label': 'Voice download' }),
    h('button', { type: 'button', onclick: () => ask() }, 'Hide'),
  );
}

async function watchDownload(shown = true) {
  if (ended) return;
  try {
    natural = await api('voice');
  } catch {
    return; // the server is gone
  }
  const hidden = shown && $('voice-ask').hidden;
  if (natural.downloading) {
    if (!hidden) showDownload();
    setTimeout(() => watchDownload(!$('voice-ask').hidden), 700);
  } else if (natural.installed) {
    settings.voice = 'natural:F1';
    saveSettings();
    player.stop();
    loadVoices();
    prepareAudio();
    ask(h('p', {}, 'The natural voice is ready. Press Listen.'), h('button', { type: 'button', onclick: () => ask() }, 'OK'));
  } else offerVoice();
}

async function getVoice() {
  settings.noNatural = false;
  natural = await api('voice/download', {});
  showDownload();
  watchDownload(false);
}

function mark(index, scroll) {
  for (const span of $('screen').querySelectorAll('.s.current')) span.classList.remove('current');
  const spans = sentences[index]?.spans;
  for (const span of spans ?? []) span.classList.add('current');
  // A caption being read plays its step.
  const caption = spans?.[0]?.closest('[data-step]');
  if (caption) caption.closest('figure').showStep(Number(caption.dataset.step));
  follower.show(spans, scroll);
}

/* ---------- what has been read ---------- */

// A block is viewed once all of it has been on screen, each part for long
// enough to read some of it; a tall one adds up as the reader scrolls.
const SAMPLE_MS = 200;
const SAMPLES = 4; // a part counts after staying on screen for 600ms
let progressOf = new WeakMap(); // block element -> { height, recent, covered }

function sampleViewed() {
  if (ended || document.hidden || document.querySelector('dialog[open]')) { // nothing is being read
    progressOf = new WeakMap();
    return;
  }
  const bottom = innerHeight - $('dock').offsetHeight;
  let added = false;
  for (const element of $('screen').querySelectorAll('[data-seen]')) {
    const id = element.dataset.seen;
    if (viewed.has(id)) continue;
    const box = element.getBoundingClientRect();
    let entry = progressOf.get(element);
    // Start over if the block is hidden or its layout changed.
    if (!entry || !box.height || Math.abs(entry.height - box.height) > 2) {
      entry = { height: box.height, recent: [], covered: [] };
      progressOf.set(element, entry);
      if (!box.height) continue;
    }
    entry.recent = [...entry.recent, [Math.max(0, -box.top), Math.min(box.height, bottom - box.top)]].slice(-SAMPLES);
    const steady = entry.recent.length === SAMPLES && overlap(entry.recent);
    if (!steady) continue;
    entry.covered = addRange(entry.covered, steady);
    if (!coversAll(entry.covered, box.height)) continue;
    viewed.add(id);
    if (screen === 'card') seenOnCard.set(id, cardIndex + 1);
    added = true;
  }
  if (added) saveState();
}
setInterval(sampleViewed, SAMPLE_MS);

/** A whole section's original text, with each block marked for view tracking. */
function originalOf(section) {
  const body = h('div', { class: 'readable' });
  body.innerHTML = section.html; // rendered by the server with raw HTML disabled
  for (const element of body.querySelectorAll('[data-block]')) {
    (element.closest('pre') ?? element).dataset.seen = element.dataset.block;
  }
  return body;
}

/** The cited blocks under their section headings; those not in `open` are hidden. */
function citedOriginal(ids, open) {
  const groups = bySection(ids);
  return groups.map(([section, list]) => {
    const hidden = !list.some((id) => open.has(id));
    // One section is already named in the header above; more need their names.
    const named = groups.length > 1;
    return h('div', { class: 'cited', hidden },
      named ? h('h3', { class: 'readable', 'data-anchor': section.headingId }, section.heading || 'Introduction') : null,
      list.map((id) => {
        const body = h('div', { class: 'readable' });
        body.innerHTML = blocks.get(id).html; // rendered by the server with raw HTML disabled
        return h('div', { class: 'block', 'data-seen': id, hidden: !open.has(id) }, body);
      }),
      named ? h('p', {}, h('button', { type: 'button', class: 'quiet', onclick: () => openFull(list[0]) }, 'Full section')) : null,
    );
  });
}

/** Block ids grouped by section: [[section, ids]], in the order given. */
function bySection(ids) {
  const groups = new Map();
  for (const id of ids) {
    const { sectionId } = blocks.get(id);
    if (!groups.has(sectionId)) groups.set(sectionId, []);
    groups.get(sectionId).push(id);
  }
  return [...groups].map(([sectionId, list]) => [sections.get(sectionId), list]);
}

/** "Heading · lines 3–5, 9", joining neighbouring blocks. */
function label(section, ids) {
  const ranges = [];
  let previous;
  for (const block of ids.map((id) => blocks.get(id)).sort((a, b) => a.position - b.position)) {
    if (previous && block.position === previous.position + 1) ranges.at(-1)[1] = block.endLine;
    else ranges.push([block.startLine, block.endLine]);
    previous = block;
  }
  return `${section.heading || 'Introduction'} · ${lineLabel(ranges)}`;
}

/** One link per cited section, opening the full original at its first block. */
const sourceLinks = (ids) =>
  bySection(ids).map(([section, list], i) => [
    i ? '; ' : '',
    h('button', { type: 'button', class: 'quiet', onclick: () => openFull(list[0]) }, label(section, list)),
  ]);

/* ---------- screens ---------- */

/** Indexes of the cards that cite something new since the last review. */
function changedCards() {
  if (!revisions || !view) return [];
  const changed = new Set(revisions.changedBlocks);
  return view.cards.flatMap((card, i) => (card.blocks.some((id) => changed.has(id)) ? [i] : []));
}

/** The screens that Back and Next go through, as [name, card index]. */
function deck() {
  if (changedOnly) return [...changedCards().map((i) => ['card', i]), ['decide', 0]];
  return [['warmup', 0], ...(view.diagram.nodes.length ? [['map', 0]] : []), ...view.cards.map((_, i) => ['card', i]), ['decide', 0]];
}

const position = () => deck().findIndex(([name, index]) => name === screen && (name !== 'card' || index === cardIndex));

function goTo(at) {
  const screens = deck();
  show(...screens[Math.min(screens.length - 1, Math.max(0, at))]);
}

const move = (step) => view && screen !== 'original' && screen !== 'changes' && goTo(position() + step);
const openCard = (id) => {
  const index = view.cards.findIndex((c) => c.id === id);
  if (index >= 0) show('card', index);
};

function openFull(blockId) {
  if (screen !== 'original') returnTo = { screen, cardIndex };
  show('original', 0, blockId);
}

function closeFull() {
  if (!view && returnTo?.screen !== 'changes') return;
  if (returnTo) show(returnTo.screen, returnTo.cardIndex);
  else show('warmup');
}

const renderers = {
  original: () =>
    [...sections.values()].map((s) => h('section', { class: 'source', id: `source-${s.id}`, tabindex: '-1' }, originalOf(s))),

  changes: () =>
    h('div', { class: 'readable' },
      renderChanges({
        revisions,
        sections,
        originalOf,
        actions: [
          changedCards().length
            ? h('button', { type: 'button', class: 'primary', onclick: () => { changedOnly = true; goTo(0); } }, `Go through the changed cards (${changedCards().length})`)
            : null,
          view ? h('button', { type: 'button', onclick: () => show('warmup') }, 'Guided read from the start') : null,
          h('button', { type: 'button', onclick: () => openFull() }, 'Full original'),
        ],
      }),
    ),

  warmup: () => {
    const { about, why, decisionNeeded, terms } = view.warmup;
    const part = (tag, name, props, ...children) => h(tag, { 'data-gen': `warmup.${name}`, ...props }, ...children);
    return [
      h('div', { class: 'readable opening' },
        h('h2', { class: 'screen-title eyebrow', 'data-gen': 'warmup.title' }, 'Before you read'),
        part('p', 'about', { class: 'lead' }, inline(about)),
        h('div', { class: 'why' }, part('h3', 'why', {}, 'Why it exists'), part('p', 'why', {}, inline(why))),
        h('div', { class: 'ask' }, part('h3', 'decide', {}, 'What you need to decide'), part('p', 'decide', {}, inline(decisionNeeded))),
        terms.length
          ? h('div', { class: 'terms' },
              part('h3', 'title', {}, 'Key terms'),
              h('dl', {}, terms.map((t, i) => h('div', {}, part('dt', `term.${i}`, {}, inline(t.term)), part('dd', `term.${i}`, {}, inline(t.definition))))))
          : null,
        h('p', { class: 'meta', 'data-gen': 'warmup.title' }, `About ${view.minutes} min for the guided read.`),
      ),
    ];
  },

  map: () => {
    const { nodes, edges } = view.diagram;
    const cardOf = (node) => view.cards.find((c) => c.id === node.cardId);
    const figure = createFigure({
      diagram: { kind: 'flow', parts: nodes.map((n) => ({ ...n, type: cardOf(n).type })), links: edges },
      refs: { part: (id) => `node.${id}`, link: (n) => `edge.${n}` },
      current: nodes.find((n) => n.cardId === lastCardId)?.id,
      actions: (part) => [
        ['Open card', () => openCard(part.cardId)],
        ['Add a note', () => notes.noteOn(`node.${part.id}`, plainText(part.label))],
      ],
    });
    return [
      h('h2', { class: 'screen-title readable', 'data-gen': 'diagram' }, 'The big picture'),
      h('div', { class: 'diagram' }, figure),
      h('p', { class: 'meta' }, 'Select a part to open its card or note something about it.'),
    ];
  },

  card: () => {
    const card = view.cards[cardIndex];
    const { open, collapsed } = splitOriginal(card, viewed);
    const original = h('div', { class: 'original', id: 'original', hidden: !open.size }, citedOriginal(card.blocks, open));
    const toggle = h('button', { type: 'button', id: 'toggle-original', class: 'quiet', 'aria-controls': 'original', onclick: toggleOriginal });
    toggle.append('', ' ', h('kbd', {}, 'o'));
    labelToggle(toggle, original);
    const gist = h('div', { class: 'readable' }, card.sentences.map((s) => h('p', { 'data-gen': `card.${card.id}` }, inline(s))));
    const sources = bySection(card.sourceIds);
    const figure = card.diagram
      ? createFigure({
          diagram: { ...card.diagram, language: view.language },
          refs: {
            part: (id) => `part.${card.id}.${id}`,
            step: (i) => `step.${card.id}.${i}`,
            link: (n) => `link.${card.id}.${n}`,
            side: (side) => `side.${card.id}.${side}`,
            whole: `figure.${card.id}`,
          },
          actions: (part) => [['Add a note', () => notes.noteOn(`part.${card.id}.${part.id}`, plainText(part.label))]],
        })
      : null;
    if (figure) figure.dataset.type = card.type; // the card's accent
    return [
      h('p', { class: 'badge', 'data-type': card.type }, BADGES[card.type], card.critical && open.size ? ' · read the original' : ''),
      h('h2', { class: 'screen-title readable', 'data-gen': `card.${card.id}` }, inline(card.title)),
      card.critical ? h('p', { class: 'explanation readable', 'data-gen': `card.${card.id}` }, inline(card.explanation)) : gist,
      // A critical card whose text was all shown earlier gives the summary instead.
      card.critical && !open.size ? gist : null,
      collapsed.length ? h('p', { class: 'meta shown-on' }, shownWhere(collapsed)) : null,
      figure,
      h('div', { class: 'source-header' },
        h('p', { class: 'source-line' }, 'Original · ',
          sources.map(([section, list], i) => `${i ? '; ' : ''}${label(section, list).replace(' · ', ', ')}`)),
        toggle,
        h('button', { type: 'button', class: 'quiet', onclick: () => openFull(sources[0][1][0]) }, 'Full section'),
      ),
      original,
      strip(card),
    ];
  },

  decide: () => {
    const group = (key, title, items, empty) => [
      h('h3', { 'data-gen': `decide.${key}` }, title),
      items.length
        ? h('ul', {}, items.map((item, i) =>
            h('li', {}, h('span', { class: 'readable', 'data-gen': `decide.${key}.${i}` }, inline(item.text)), h('br'), sourceLinks(item.sourceIds))))
        : h('p', { class: 'meta', 'data-gen': `decide.${key}` }, empty),
    ];
    const links = (title, ids, empty) => [
      h('h3', { 'data-gen': 'decide' }, title),
      ids.length
        ? h('ul', {}, bySection(ids).map(([, list]) => h('li', {}, sourceLinks(list))))
        : h('p', { class: 'meta', 'data-gen': 'decide' }, empty),
    ];
    return [
      h('h2', { class: 'screen-title readable', 'data-gen': 'decide' }, 'Decide'),
      group('decisions', 'Decisions', view.decisions, 'The summary lists no decisions.'),
      group('risks', 'Risks', view.risks, 'The summary lists no risks.'),
      group('openQuestions', 'Open questions', view.openQuestions, 'The summary lists no open questions.'),
      h('div', { id: 'unread' }, links('Critical text you have not viewed', view.critical.filter((id) => !viewed.has(id)), 'You have viewed all the critical text.')),
      view.uncovered.length ? h('div', { id: 'uncovered' }, links('Not covered in the summary', view.uncovered, '')) : [],
      h('h3', {}, 'Your decision'),
      notes.decisionControls(),
    ];
  },
};

function shownWhere(ids) {
  const cards = [...new Set(ids.map((id) => seenOnCard.get(id)).filter(Boolean))].sort((a, b) => a - b);
  // Without a card number it was read in the full original or in an earlier session.
  return cards.length ? `Original shown on card ${cards.join(', ')}` : 'You have already viewed this original';
}

/** Where a card sits in the diagram: the part before, this one and the next. */
function strip(card) {
  const { nodes } = view.diagram;
  const here = nodes.map((n, i) => (n.cardId === card.id ? i : -1)).filter((i) => i >= 0);
  if (!here.length) return null;
  const part = (node, current) =>
    node &&
    h('li', {}, h('button', { type: 'button', class: 'link', 'aria-current': current && 'step', onclick: () => openCard(node.cardId) }, inline(node.label)));
  return h('nav', { class: 'strip', 'aria-label': 'Where this fits' },
    h('p', { class: 'meta' }, 'Where this fits'),
    h('ol', {},
      part(nodes[here[0] - 1]),
      here.map((i) => part(nodes[i], true)),
      part(nodes[here.at(-1) + 1]),
    ),
  );
}

function show(name, index = 0, blockId) {
  if (ended) return;
  player?.stop();
  screen = name;
  cardIndex = index;
  sentencePick = -1;
  if (name === 'warmup' || name === 'map' || (name === 'card' && !changedCards().includes(index))) changedOnly = false;
  notes.reset();
  if (name === 'card') lastCardId = view.cards[index].id;

  $('display').open = false;
  const main = $('screen');
  try {
    main.replaceChildren(h('div', { class: 'enter' }, renderers[name]()));
    prepare();
    chrome();
  } catch (error) {
    if (name !== 'original') return guidedFailed(error);
    // The original is on screen; only the reading aids are missing.
  }
  saveState();

  const block = blockId && blocks.get(blockId);
  const sectionId = block?.sectionId ?? [...sections.values()].find((s) => blockId && s.headingId === blockId)?.id;
  if (sectionId) {
    const section = $(`source-${sectionId}`);
    // A heading or a section's first block keeps the heading in view.
    const first = !block || sections.get(sectionId).blocks[0].id === blockId;
    (first ? section : main.querySelector(`[data-block="${CSS.escape(blockId)}"]`)).scrollIntoView({ block: 'start' });
    section.focus({ preventScroll: true });
  } else {
    scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
}

/** Sentences and bionic text for whatever is now visible. */
function prepare() {
  const main = $('screen');
  setBionic(main, false);
  for (const span of main.querySelectorAll('.s')) span.replaceWith(...span.childNodes);
  main.normalize();
  follower.reset();
  sentences = wrapSentences(main, view?.language || 'en');
  setBionic(main, settings.bionic);
  player.load(sentences.map((s) => s.text));
  prepareAudio();
  cursor = 0;
  if (settings.focus) mark(0, false);
  paintNotes();
}

/** "This plan changed since you reviewed it today at 17:55." */
function changedSince({ decision, at }) {
  if (!decision) return 'This plan changed since you last opened it.';
  if (!at) return 'This plan changed since your last review.';
  const when = new Date(at);
  const today = when.toDateString() === new Date().toDateString();
  const time = when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `This plan changed since you reviewed it ${today ? 'today' : `on ${when.toLocaleDateString([], { day: 'numeric', month: 'long' })}`} at ${time}.`;
}

/** Header, progress and footer for the current screen. */
function chrome() {
  const full = screen === 'original';
  $('full-link').textContent = full && view ? 'Guided read' : 'Full original';
  $('full-link').disabled = full && !view;
  // Only where a read begins: further on it would be a distraction.
  $('changes-note').hidden = !revisions || !['original', 'warmup'].includes(screen);
  $('focus').setAttribute('aria-pressed', String(settings.focus));
  $('bionic').setAttribute('aria-pressed', String(settings.bionic));
  document.body.classList.toggle('focusing', settings.focus);
  const reading = !full && screen !== 'changes' && Boolean(view);
  $('meter').hidden = !reading;
  if (!reading) {
    $('back').disabled = true;
    $('next').disabled = true;
    $('progress').textContent = '';
    return;
  }
  const screens = deck();
  $('meter').setAttribute('aria-valuemax', screens.length);
  $('meter').setAttribute('aria-valuenow', position() + 1);
  $('meter').replaceChildren(...screens.map(([name, index], i) =>
    h('i', { 'data-type': name === 'card' ? view.cards[index].type : name, class: i < position() ? 'done' : i === position() ? 'now' : undefined })));
  $('back').disabled = position() === 0;
  $('next').disabled = position() === screens.length - 1;
  const cards = screens.filter(([name]) => name === 'card').map(([, index]) => index);
  const at = screen === 'card' ? cards.indexOf(cardIndex) : screen === 'decide' ? cards.length : 0;
  const minutes = Math.ceil(cards.slice(at).reduce((sum, i) => sum + view.cards[i].words, 0) / view.wordsPerMinute);
  const what = changedOnly ? 'changed' : 'cards';
  $('progress').textContent =
    screen === 'card' ? `${at + 1} of ${cards.length}${changedOnly ? ' changed' : ''} · ${Math.max(1, minutes)} min left`
    : screen === 'decide' ? 'Decide'
    : `${cards.length} ${what} · ${view.minutes} min`;
}

const anyHidden = (original) => original.hidden || Boolean(original.querySelector('[hidden]'));

function labelToggle(button, original) {
  const partly = !original.hidden && anyHidden(original);
  button.setAttribute('aria-expanded', String(!original.hidden));
  const text = partly ? 'Show all' : original.hidden ? 'Show' : 'Hide';
  button.setAttribute('aria-label', `${text} original`);
  button.firstChild.textContent = text;
}

/** Reveal everything that is hidden; if nothing is, hide the original. */
function toggleOriginal() {
  const original = $('original');
  if (!original) return;
  if (anyHidden(original)) {
    original.hidden = false;
    for (const element of original.querySelectorAll('[hidden]')) element.hidden = false;
  } else original.hidden = true;
  labelToggle($('toggle-original'), original);
  player?.stop();
  prepare();
}

/** The review is over: the decision has been sent. */
function end(message) {
  if (ended) return;
  player?.stop();
  notes.reset();
  ended = true;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  for (const id of ['banner', 'warning', 'sent-notice', 'dock', 'meter', 'picker', 'full-link', 'changes-note']) $(id).hidden = true;
  $('follow').hidden = true;
  $('screen').replaceChildren(h('h2', {}, message), h('p', {}, 'The review has ended. You can close this tab and go back to the terminal.'));
}

/** Notice other tabs' notes, a decision made elsewhere, and edits to the file. */
async function watch() {
  if (ended) return;
  let status;
  try {
    status = await api('status');
  } catch {
    return; // the server is gone; the next action will say so
  }
  $('warning').hidden = !status.changed;
  if (status.version !== notes.version) await notes.reload().catch(() => {});
  setTimeout(watch, 2000);
}

/* ---------- banner: digest progress and resume ---------- */

function banner(message, buttons = [], kind = '') {
  const element = $('banner');
  element.hidden = false;
  element.className = kind;
  element.replaceChildren(h('span', {}, ...[message].flat()), ...buttons.map(([label, action]) => h('button', { type: 'button', onclick: action }, label)));
}

// Decisions live on the Decide screen; until there is one, the banner offers them.
const DECIDE = ['Decide…', () => notes.openDecide()];

function showPending() {
  const message = `Summarising the plan (${Math.round((Date.now() - startedAt) / 1000)}s). You can read the original now.`;
  const element = $('banner');
  // Only the text changes while waiting, so a focused Done button stays focused.
  if (!element.hidden && element.className === 'pending') element.firstChild.textContent = message;
  else banner(message, [DECIDE], 'pending');
}

/** Whatever goes wrong in the guided view, the original stays readable. */
function guidedFailed(error) {
  view = null;
  returnTo = null;
  show('original');
  banner(`The guided view failed: ${error.message}. The original is still readable.`, [DECIDE], 'error');
}

function guidedReady(arrivedLater) {
  try {
    enterGuided(arrivedLater);
  } catch (error) {
    guidedFailed(error);
  }
}

function enterGuided(arrivedLater) {
  view = digest.view;
  document.documentElement.lang = view.language;
  loadVoices();
  const card = view.cards.find((c) => c.id === saved?.cardId);
  if (card) lastCardId = card.id;
  if (screen === 'changes') show('changes'); // now it can offer the changed cards

  const resume = () => {
    $('banner').hidden = true;
    openCard(card.id);
  };
  const start = () => {
    $('banner').hidden = true;
    show('warmup');
  };
  if (card) {
    if (!arrivedLater) show('warmup');
    else chrome();
    banner(['Last read: “', ...inline(card.title), '”'], [['Resume', resume], ['Start over', start]]);
    $('banner').querySelector('button').focus();
  } else if (arrivedLater) {
    // Don't pull the page away from someone who is reading it.
    chrome();
    banner('The guided read is ready.', [['Start guided read', start]]);
  } else {
    start();
  }
}

async function poll() {
  if (ended || digest.status !== 'pending') return;
  showPending();
  try {
    digest = await api('digest');
  } catch {
    banner('Lost contact with Claryfyr. Has it been stopped?', [DECIDE], 'error');
    return;
  }
  if (digest.status === 'pending') setTimeout(poll, 1000);
  else settle(true);
}

function settle(arrivedLater) {
  if (digest.status === 'ready') return guidedReady(arrivedLater);
  banner(`The summary failed: ${digest.error} The original is still readable.`, [['Retry', retry], DECIDE], 'error');
}

async function retry() {
  digest = await api('retry', {});
  setTimeout(poll, 300);
  showPending();
}

/* ---------- look ---------- */

function applyTheme() {
  if (settings.theme === 'light' || settings.theme === 'dark') document.documentElement.dataset.theme = settings.theme;
  else delete document.documentElement.dataset.theme;
  follower.redraw();
}

// The page keeps clear of the dock, whatever height it wraps to.
new ResizeObserver(() => document.documentElement.style.setProperty('--dock-h', `${$('dock').offsetHeight}px`)).observe($('dock'));

/* ---------- controls ---------- */

const toggleFull = () => (screen === 'original' ? closeFull() : openFull(screen === 'card' ? view.cards[cardIndex].sourceIds[0] : undefined));

function toggleSetting(key) {
  settings[key] = !settings[key];
  if (key === 'bionic') {
    notes.clearPick();
    setBionic($('screen'), settings.bionic);
    follower.redraw();
    paintNotes();
  }
  if (key === 'focus') mark(settings.focus || player?.state === 'playing' ? cursor : -1, settings.focus);
  chrome();
  saveSettings();
}

function toggleAudio() {
  // The natural voice is offered before the first reading.
  if (canOffer() && (!voices.length || (!natural.downloading && !settings.noNatural && player.state === 'idle'))) {
    return offerVoice();
  }
  if (!canListen()) return;
  if (player.state !== 'playing') follower.resume();
  player.toggle(cursor);
}

$('screen').addEventListener('drawn', () => paintNotes());
$('full-link').addEventListener('click', toggleFull);
$('focus').addEventListener('click', () => toggleSetting('focus'));
$('bionic').addEventListener('click', () => toggleSetting('bionic'));
function openHelp() {
  // Closing the menu first lets the dialog give focus back to something visible.
  if ($('display').contains(document.activeElement)) $('display').querySelector('summary').focus();
  $('display').open = false;
  $('help').showModal();
}

$('help-open').addEventListener('click', openHelp);
$('changes-open').addEventListener('click', () => show('changes'));
$('theme').addEventListener('change', (e) => {
  settings.theme = e.target.value;
  saveSettings();
  applyTheme();
});
document.addEventListener('click', (e) => {
  if (!$('display').contains(e.target)) $('display').open = false;
});
$('display').addEventListener('focusout', (e) => {
  if (e.relatedTarget && !$('display').contains(e.relatedTarget)) $('display').open = false;
});
$('help-close').addEventListener('click', () => $('help').close());
$('back').addEventListener('click', () => move(-1));
$('next').addEventListener('click', () => move(1));
$('play').addEventListener('click', toggleAudio);
$('rate').addEventListener('change', (e) => {
  settings.rate = Number(e.target.value);
  saveSettings();
  if (spokenByLocal) local.setRate(settings.rate); // no need to make the audio again
  else player.refresh();
});
$('voice').addEventListener('change', (e) => {
  settings.voice = e.target.value;
  saveSettings();
  const state = player.state;
  player.stop();
  prepareAudio(cursor);
  if (state === 'playing') player.play(cursor);
});
$('voice-get').addEventListener('click', () => {
  $('display').open = false;
  offerVoice();
});
$('auto').addEventListener('change', (e) => {
  settings.autoAdvance = e.target.checked;
  saveSettings();
});
window.addEventListener('pagehide', () => speaker.cancel());

document.addEventListener('keydown', (event) => {
  if (ended || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  const help = $('help');
  if (help.open) {
    if (event.key === '?') help.close();
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  const inField = event.target.closest('select, textarea, input:not([type="checkbox"])');
  const key = event.key;
  if (key === 'Escape' && $('display').open) {
    $('display').open = false;
    $('display').querySelector('summary').focus();
  } else if (key.startsWith('Arrow') && $('display').open && $('display').contains(event.target)) return;
  else if (key === ' ') {
    // Space keeps its usual meaning on a control.
    if (inField || event.target.closest('button, a, summary, input') || !canListen()) return;
    toggleAudio();
  } else if (inField) return;
  else if (key === '?') openHelp();
  else if (key === 'ArrowRight' || key === 'ArrowLeft') {
    if (event.target.closest('pre, table') || !view) return;
    if (screen === 'original' || screen === 'changes') return;
    $('banner').hidden = true;
    move(key === 'ArrowRight' ? 1 : -1);
  } else if ((key === 'ArrowUp' || key === 'ArrowDown') && settings.focus && sentences.length) {
    notes.clearPick(); // c and x now apply to the focused sentence
    cursor = Math.min(sentences.length - 1, Math.max(0, cursor + (key === 'ArrowDown' ? 1 : -1)));
    if (player?.state === 'playing') player.play(cursor);
    else {
      player?.stop();
      cursor = Math.min(sentences.length - 1, cursor);
      mark(cursor, true);
    }
  } else if (key === 'o') screen === 'card' ? toggleOriginal() : view && toggleFull();
  else if (key === 'a') view && toggleFull();
  else if (key === 'd') toggleSetting('focus');
  else if (key === 'b') toggleSetting('bionic');
  else if (key === 'w' && revisions) show('changes');
  else if (key === '.' || key === ',') pickSentence(key === '.' ? 1 : -1);
  else if (!notes.key(key)) return;
  event.preventDefault();
});

/** Pick the next sentence that can be annotated, without a mouse. */
function pickSentence(step) {
  const list = sentences.filter((s) => s.spans[0]?.closest('[data-anchor], [data-gen]'));
  if (!list.length) return;
  sentencePick = Math.min(list.length - 1, Math.max(0, sentencePick + step));
  const { spans } = list[sentencePick];
  select(spans[0], spans.at(-1));
}

/* ---------- start ---------- */

async function start() {
  const session = await api('session');
  sections = new Map(session.sections.map((s) => [s.id, s]));
  const ordered = session.sections.flatMap((s) => s.blocks.map((b) => ({ ...b, sectionId: s.id })));
  blocks = new Map(ordered.map((b, position) => [b.id, { ...b, position }]));
  saved = session.state;
  viewed = new Set(saved?.viewed);
  lastCardId = saved?.cardId;
  settings = { ...settings, ...session.settings };
  digest = session.digest;
  revisions = session.revisions;
  if (revisions) $('changes-note').firstChild.textContent = changedSince(revisions);
  $('warning').hidden = !session.changed;
  notes.apply(session.notes);
  document.title = `${session.name} · Claryfyr`;
  $('rate').value = String(settings.rate);
  $('theme').value = settings.theme ?? 'auto';
  applyTheme();
  $('auto').checked = settings.autoAdvance;
  natural = await api('voice');
  synth?.cancel(); // speech survives a reload
  loadVoices();
  if (systemSpeech) synth.addEventListener?.('voiceschanged', loadVoices);
  if (natural.downloading) watchDownload(false);
  show('original');
  notes.resume();
  watch();
  if (digest.status === 'ready') return guidedReady(false);
  if (digest.status === 'pending') poll();
  else settle(true);
}

start().catch((error) => {
  $('screen').replaceChildren(h('p', {}, `Could not load the plan: ${error.message}. Open the URL printed by claryfyr.`));
});
