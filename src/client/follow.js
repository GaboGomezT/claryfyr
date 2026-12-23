/**
 * The current sentence: one continuous shape drawn behind it, and the page
 * scrolled to hold it at the middle of the window until the reader scrolls.
 */
import { h } from './dom.js';

/** One box per line of text, from the fragments of some spans. */
function lineBoxes(spans) {
  const rects = spans.flatMap((s) => [...s.getClientRects()]).filter((r) => r.width);
  const lines = [];
  for (const r of rects.sort((a, b) => a.top - b.top || a.left - b.left)) {
    const line = lines.at(-1);
    const middle = (r.top + r.bottom) / 2;
    if (line && middle > line.top && middle < line.bottom) {
      line.left = Math.min(line.left, r.left);
      line.right = Math.max(line.right, r.right);
      line.top = Math.min(line.top, r.top);
      line.bottom = Math.max(line.bottom, r.bottom);
    } else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  }
  return lines;
}

/** Join the line boxes as a text selection does: no gaps between lines. */
export function joinLines(lines, left, right) {
  return lines.map((line, i) => {
    const above = lines[i - 1];
    const below = lines[i + 1];
    return {
      left: above ? left : line.left,
      right: below ? right : line.right,
      top: above ? (above.bottom + line.top) / 2 : line.top - 3,
      bottom: below ? (line.bottom + below.top) / 2 : line.bottom + 3,
    };
  });
}

/**
 * The nearest element around the text that paints its own background, such as a
 * panel: drawn any further out, the shape would be hidden behind it.
 */
function surfaceOf(element, root) {
  for (let e = element.parentElement; e && e !== root; e = e.parentElement) {
    const style = getComputedStyle(e);
    if (style.display !== 'inline' && !/^(transparent|rgba\(.*, 0\))$/.test(style.backgroundColor)) return e;
  }
  return root;
}

export function createFollower({ root, button }) {
  let spans = [];
  let following = true;
  const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');

  function draw() {
    root.querySelector('.sentence-shape')?.remove();
    if (!spans.length || !spans[0].isConnected) return;
    const lines = lineBoxes(spans);
    if (!lines.length) return;
    const host = surfaceOf(spans[0], root);
    host.classList.add('shape-host');
    const box = host.getBoundingClientRect();
    const base = { left: box.left + host.clientLeft, top: box.top + host.clientTop };
    // The column is that of the block holding the sentence.
    const block = spans[0].closest('p,li,h1,h2,h3,h4,td,th,dt,dd,blockquote') ?? root;
    const column = block.getBoundingClientRect();
    const path = joinLines(lines, column.left, column.right)
      .map((r) => `M${r.left - 5 - base.left} ${r.top - base.top}H${r.right + 5 - base.left}V${r.bottom - base.top}H${r.left - 5 - base.left}Z`)
      .join('');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'sentence-shape');
    svg.setAttribute('aria-hidden', 'true');
    const shape = document.createElementNS(svg.namespaceURI, 'path');
    shape.setAttribute('d', path);
    svg.append(shape);
    host.append(svg);
  }

  // Drawn while a screen slides in, the shape would stay off to the side.
  root.addEventListener('animationend', draw);

  function centre() {
    const lines = spans[0]?.isConnected ? lineBoxes(spans) : [];
    if (!lines.length) return;
    const middle = (lines[0].top + lines.at(-1).bottom) / 2;
    scrollBy({ top: middle - innerHeight / 2, behavior: smooth() });
  }

  function leave() {
    if (!spans.length || !following) return;
    following = false;
    button.hidden = false;
  }

  function resume() {
    following = true;
    button.hidden = true;
    centre();
  }

  button.addEventListener('click', resume);
  for (const type of ['wheel', 'touchmove']) addEventListener(type, leave, { passive: true });
  addEventListener('keydown', (e) => ['PageUp', 'PageDown', 'Home', 'End'].includes(e.key) && leave());
  addEventListener('mousedown', (e) => e.clientX >= document.documentElement.clientWidth && leave()); // scrollbar
  new ResizeObserver(draw).observe(root);

  return {
    /** Mark a sentence; `scroll` brings it to the middle unless the reader moved away. */
    show(next, scroll) {
      spans = next ?? [];
      if (!spans.length) button.hidden = true;
      draw();
      if (scroll && following) centre();
    },
    redraw: draw,
    /** A new screen or a fresh start follows again. */
    reset() {
      following = true;
      button.hidden = true;
      spans = [];
    },
    resume,
  };
}

export const followButton = () => h('button', { type: 'button', id: 'follow', hidden: true }, '⌖ Back to where I am');
