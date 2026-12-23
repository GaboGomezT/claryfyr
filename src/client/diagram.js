/** Draws a diagram as SVG and plays its steps. */
import { select } from './annotate.js';
import { h } from './dom.js';
import { inline, plainText } from './inline.js';
import { layout, LINE } from './layout.js';

const STEP_MS = 2400;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let count = 0;

function s(tag, attributes = {}, ...children) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null && value !== false) element.setAttribute(key, value);
  }
  element.append(...children.flat(Infinity).filter(Boolean));
  return element;
}

const lines = (list, x, y, height, attributes = {}) =>
  s('text', { x, y, ...attributes }, list.map((line, i) => s('tspan', { x, dy: i ? height : 0 }, line)));

/**
 * `diagram` is { kind, parts, links, steps }. `refs` name its parts for notes;
 * `actions(part)` lists what a click on a part offers, as [label, run].
 */
export function createFigure({ diagram, refs, actions, current }) {
  const steps = diagram.steps ?? [];
  const marker = `arrow-${++count}`;
  const canvas = h('div', { class: 'canvas' });
  const menu = h('div', { class: 'part-menu', hidden: true });
  const captions = steps.map((step, i) => h('p', { 'data-step': i, 'data-gen': refs.step?.(i) }, inline(step.caption)));
  const where = h('span', { class: 'step-count' });
  let at = steps.length ? 0 : -1;
  let frame;
  let timer;
  let drawn;
  let width = 0;

  const quiet = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  /** Light up one step: its parts, its links and where they lead. */
  function paintStep() {
    cancelAnimationFrame(frame);
    const step = steps[at];
    captions.forEach((c, i) => c.classList.toggle('on', i === at));
    where.textContent = step ? `${at + 1} of ${steps.length}` : '';
    const svg = drawn?.svg;
    if (!svg) return;
    svg.querySelector('.dots').replaceChildren();
    if (!step) return;
    const links = new Set(step.links);
    const parts = new Set(step.parts);
    for (const n of links) {
      parts.add(diagram.links[n].from);
      parts.add(diagram.links[n].to);
    }
    for (const g of svg.querySelectorAll('.part')) g.classList.toggle('on', parts.has(g.dataset.part));
    for (const e of svg.querySelectorAll('[data-link]')) {
      e.classList.toggle('on', e.dataset.link === '' ? parts.has(e.dataset.into) : links.has(Number(e.dataset.link)));
    }
    if (reduced()) return;
    // Dots travel the way the link points.
    const moving = [...svg.querySelectorAll('path.wire.on')].flatMap((path) =>
      [0, 0.5].map((offset) => ({ path, offset, length: path.getTotalLength(), dot: s('circle', { r: 5, class: 'dot' }) })),
    );
    svg.querySelector('.dots').append(...moving.map((m) => m.dot));
    const move = (now) => {
      if (!svg.isConnected) return;
      for (const m of moving) {
        const point = m.path.getPointAtLength((((now / 1600 + m.offset) % 1) * m.length));
        m.dot.setAttribute('cx', point.x);
        m.dot.setAttribute('cy', point.y);
      }
      frame = requestAnimationFrame(move);
    };
    frame = requestAnimationFrame(move);
  }

  function go(index) {
    if (!steps.length) return;
    at = Math.min(steps.length - 1, Math.max(0, index));
    paintStep();
  }

  /** Run through the steps once, gently, then rest on the last. */
  function play() {
    quiet();
    go(0);
    const next = () => {
      if (at >= steps.length - 1 || !canvas.isConnected) return;
      go(at + 1);
      timer = setTimeout(next, STEP_MS);
    };
    timer = setTimeout(next, STEP_MS);
  }

  function closeMenu() {
    menu.hidden = true;
  }

  function openMenu(part, group) {
    const choices = actions(part);
    if (!choices.length) return;
    menu.replaceChildren(
      h('span', {}, plainText(part.label)),
      ...choices.map(([label, run]) => h('button', { type: 'button', onclick: () => { closeMenu(); run(); } }, label)),
    );
    menu.hidden = false;
    const box = group.getBoundingClientRect();
    const base = figure.getBoundingClientRect();
    menu.style.top = `${box.bottom - base.top + 6}px`;
    menu.style.left = `${Math.max(0, Math.min(box.left - base.left, base.width - menu.offsetWidth))}px`;
    menu.querySelector('button').focus();
  }

  /** A click picks a label, as dragging over it would. */
  const selectable = (text) => {
    text.addEventListener('click', (event) => {
      event.stopPropagation();
      select(text);
    });
    return text;
  };

  function draw() {
    const next = Math.round(canvas.clientWidth);
    if (!next || next === width) return;
    width = next;
    closeMenu();
    try {
      const plan = layout({ ...diagram, parts: diagram.parts.map((p) => ({ ...p, label: plainText(p.label) })), links: diagram.links.map((l) => ({ ...l, label: l.label && plainText(l.label) })) }, width);
      const seen = new Set();
      const svg = s('svg', {
        viewBox: `0 0 ${plan.width} ${plan.height}`,
        width: plan.width,
        height: plan.height,
        role: 'group',
        'aria-label': diagram.title ? plainText(diagram.title) : 'Diagram',
      },
        s('defs', {}, s('marker', { id: marker, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 11, markerHeight: 11, markerUnits: 'userSpaceOnUse', orient: 'auto' }, s('path', { d: 'M0 0L8 4L0 8z', class: 'arrow' }))),
        (plan.lifelines ?? []).map((d) => s('path', { d, class: 'lifeline' })),
        plan.paths.map((p) => s('path', { d: p.d, class: 'wire', 'data-link': p.link ?? '', 'data-into': p.into, 'marker-end': p.link === null ? undefined : `url(#${marker})` })),
        plan.labels.map((l) => [
          l.leader && s('path', { d: l.leader, class: 'leader' }),
          selectable(lines(l.lines, l.x, l.y + 12, 16, { class: 'link-label', 'text-anchor': l.anchor, 'data-link': l.link, 'data-gen': refs.link(l.link) })),
        ]),
        (plan.headings ?? []).map((t, i) => selectable(s('text', { x: t.x, y: t.y, class: 'side', 'data-gen': refs.side?.(i ? 'after' : 'before') }, t.text))),
        (plan.dots ?? []).map((d) => s('circle', { cx: d.x, cy: d.y, r: 7, class: 'mark' })),
        plan.boxes.map((b) => {
          const part = diagram.parts.find((p) => p.id === b.id);
          const first = !seen.has(b.id);
          seen.add(b.id);
          const group = s('g', {
            class: `part${b.id === current ? ' current' : ''}`,
            'data-part': b.id,
            'data-gen': first ? refs.part(b.id) : undefined,
            tabindex: 0,
            role: 'button',
            'aria-label': plainText(part.label),
            'aria-haspopup': 'true',
          },
            s('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 12 }),
            lines(b.lines, b.x + b.w / 2, b.y + (b.h - (b.lines.length - 1) * LINE) / 2 + 5, LINE, { 'text-anchor': 'middle' }),
          );
          group.addEventListener('click', (event) => {
            event.stopPropagation();
            openMenu(part, group);
          });
          group.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            openMenu(part, group);
          });
          return group;
        }),
        s('g', { class: 'dots' }),
      );
      drawn = { svg };
      canvas.replaceChildren(svg);
      paintStep();
      // Notes on parts can only be shown once the parts exist.
      figure.dispatchEvent(new CustomEvent('drawn', { bubbles: true }));
    } catch {
      // Never leave a gap: the parts as a list.
      drawn = null;
      canvas.replaceChildren(
        h('ol', { class: 'map-list' }, diagram.parts.map((part) =>
          h('li', {}, h('button', { type: 'button', 'data-gen': refs.part(part.id), onclick: () => actions(part)[0]?.[1]() }, inline(part.label))))),
      );
    }
  }

  const control = (label, run) => h('button', { type: 'button', onclick: () => { quiet(); run(); } }, label);
  const figure = h('figure', { class: 'figure' },
    diagram.title ? h('figcaption', { 'data-gen': refs.whole }, inline(diagram.title)) : null,
    steps.length ? h('div', { class: 'captions readable' }, captions) : null,
    canvas,
    steps.length
      ? h('div', { class: 'step-controls' }, control('‹ Step back', () => go(at - 1)), control('Next step ›', () => go(at + 1)), control('↻ Replay', play), where)
      : null,
    menu,
  );
  figure.addEventListener('click', closeMenu);
  figure.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) closeMenu();
  });
  figure.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || menu.hidden) return;
    event.preventDefault();
    closeMenu();
  });

  const resize = new ResizeObserver(draw);
  resize.observe(canvas);
  // Play once when it first comes into view, unless motion is unwelcome or it is being read aloud.
  const seen = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    seen.disconnect();
    if (!reduced() && !figure.dataset.read) play();
  }, { threshold: 0.3 });
  if (steps.length) seen.observe(canvas);
  paintStep();

  /** Audio has reached a caption. */
  figure.showStep = (index) => {
    figure.dataset.read = 'true';
    quiet();
    go(index);
  };
  return figure;
}
