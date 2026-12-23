/**
 * Where everything in a diagram goes. Pure, so it can be tested without a page.
 * Boxes never overlap: parts stand in one column (or row), links between
 * neighbours run in the gap and all others in their own lanes beside them.
 */

const CHAR = 8.6; // a generous width per character at 15px
const SMALL = 7.4; // and at 13px
export const LINE = 19;
const SMALL_LINE = 16;

/** Wrap a label to a width in pixels; words longer than a line are cut. */
export function wrapLabel(label, width, char = CHAR) {
  const max = Math.max(4, Math.floor(width / char));
  const lines = [''];
  for (let word of label.replace(/\s+/g, ' ').trim().split(' ')) {
    while (word) {
      const line = lines.at(-1);
      if (line && line.length + 1 + word.length <= max) {
        lines[lines.length - 1] = `${line} ${word}`;
        word = '';
      } else if (line) lines.push('');
      else {
        lines[lines.length - 1] = word.slice(0, max);
        word = word.slice(max);
        if (word) lines.push('');
      }
    }
  }
  return lines;
}

const box = (id, label, x, y, w) => {
  const lines = wrapLabel(label, w - 20);
  return { id, x, y, w, h: Math.max(48, lines.length * LINE + 22), lines };
};
const text = (lines, x, y, anchor = 'start') => ({ lines, x, y, anchor, w: Math.max(0, ...lines.map((l) => l.length * SMALL)), h: lines.length * SMALL_LINE });

/** Parts in order down one column. */
function column(parts, links, width) {
  const index = new Map(parts.map((p, i) => [p.id, i]));
  const straight = new Map(); // i -> link index, from part i to part i+1
  const side = [];
  links.forEach((link, n) => {
    const i = index.get(link.from);
    if (index.get(link.to) === i + 1 && !straight.has(i)) straight.set(i, n);
    else side.push(n);
  });

  const labelled = side.some((n) => links[n].label);
  const labelWidth = labelled ? Math.min(130, Math.max(80, width * 0.3)) : 0;
  const boxWidth = Math.max(130, Math.min(220, width - labelWidth - (side.length ? 24 + Math.min(side.length, 5) * 14 : 0)));

  // Every link end on the right side of a box gets its own point.
  const ends = parts.map(() => []);
  for (const n of side) {
    ends[index.get(links[n].from)].push({ n, end: 'from' });
    ends[index.get(links[n].to)].push({ n, end: 'to' });
  }

  const paths = [];
  const labels = [];
  const boxes = [];
  let y = 4;
  parts.forEach((part, i) => {
    const b = box(part.id, part.label, 4, y, boxWidth);
    b.h = Math.max(b.h, (ends[i].length + 1) * 14);
    boxes.push(b);
    y += b.h;
    if (i === parts.length - 1) return;
    const n = straight.get(i);
    const label = n !== undefined && links[n].label ? wrapLabel(links[n].label, boxWidth / 2 - 12, SMALL) : null;
    const gap = Math.max(40, label ? label.length * SMALL_LINE + 20 : 0);
    if (n !== undefined) {
      const x = 4 + boxWidth / 2;
      paths.push({ link: n, d: `M${x} ${y}V${y + gap}` });
      if (label) labels.push({ link: n, ...text(label, x + 10, y + (gap - label.length * SMALL_LINE) / 2) });
    }
    y += gap;
  });

  const at = {};
  ends.forEach((list, i) => {
    const b = boxes[i];
    list.forEach((end, k) => ((at[`${end.n}.${end.end}`] = b.y + (b.h * (k + 1)) / (list.length + 1))));
  });
  // Links whose spans don't meet can share a lane.
  const lanes = [];
  const span = (n) => [at[`${n}.from`], at[`${n}.to`]].sort((a, b) => a - b);
  const laneOf = new Map();
  for (const n of [...side].sort((a, b) => span(a)[1] - span(a)[0] - (span(b)[1] - span(b)[0]))) {
    const [top, bottom] = span(n);
    let lane = lanes.findIndex((used) => used.every(([a, b]) => bottom + 6 < a || top > b + 6));
    if (lane < 0) lane = lanes.push([]) - 1;
    lanes[lane].push([top, bottom]);
    laneOf.set(n, lane);
  }
  const right = 4 + boxWidth;
  const outer = right + (lanes.length ? 10 + lanes.length * 14 : 0);
  let free = 0;
  for (const n of [...side].sort((a, b) => span(a)[0] - span(b)[0])) {
    const x = right + 14 + laneOf.get(n) * 14;
    const [from, to] = [at[`${n}.from`], at[`${n}.to`]];
    paths.push({ link: n, d: `M${right} ${from}H${x}V${to}H${right}` });
    if (!links[n].label) continue;
    const lines = wrapLabel(links[n].label, labelWidth - 8, SMALL);
    const top = Math.max(free, span(n)[0] + 2);
    free = top + lines.length * SMALL_LINE + 8;
    const meet = Math.min(Math.max(top + 8, span(n)[0]), span(n)[1]);
    labels.push({ link: n, leader: `M${x} ${meet}L${outer + 6} ${top + 8}`, ...text(lines, outer + 10, top) });
  }

  return {
    width: Math.ceil(Math.max(outer + 8, ...labels.map((l) => l.x + l.w + 4))),
    height: Math.ceil(Math.max(y, free) + 4),
    boxes,
    paths,
    labels,
  };
}

/** A plain chain of a few parts, left to right. */
function row(parts, links, width) {
  const gap = 56;
  const w = Math.min(160, (width - 8 - gap * (parts.length - 1)) / parts.length);
  const boxes = parts.map((p, i) => box(p.id, p.label, 4 + i * (w + gap), 4, w));
  const h = Math.max(...boxes.map((b) => b.h));
  boxes.forEach((b) => (b.h = h));
  const paths = links.map((l, n) => {
    const from = boxes.find((b) => b.id === l.from);
    return { link: n, d: `M${from.x + w} ${4 + h / 2}h${gap}` };
  });
  return { width: Math.ceil(parts.length * w + (parts.length - 1) * gap + 8), height: h + 8, boxes, paths, labels: [] };
}

const isChain = (parts, links) =>
  links.length === parts.length - 1 && links.every((l, i) => l.from === parts[i].id && l.to === parts[i + 1].id && !l.label);

const flow = (parts, links, width) =>
  parts.length * 110 + (parts.length - 1) * 56 <= width && isChain(parts, links) ? row(parts, links, width) : column(parts, links, width);

/** Lifelines with a message on each row, when the parts fit side by side. */
function lanes(parts, links, width) {
  const w = (width - 8) / parts.length;
  const boxes = parts.map((p, i) => box(p.id, p.label, 4 + i * w + 6, 4, w - 12));
  const head = Math.max(...boxes.map((b) => b.h));
  boxes.forEach((b) => (b.h = head));
  const centre = (id) => boxes.find((b) => b.id === id).x + (w - 12) / 2;
  const paths = [];
  const labels = [];
  let y = 4 + head + 14;
  links.forEach((link, n) => {
    const a = centre(link.from);
    const b = centre(link.to);
    const self = a === b;
    const room = self ? w / 2 - 8 : Math.abs(b - a) - 16;
    const lines = link.label ? wrapLabel(link.label, room, SMALL) : [];
    const top = y;
    y += lines.length * SMALL_LINE + 12;
    if (self) {
      // Loop towards the inside, so the last lane stays on the canvas.
      const out = a + (a + w / 2 > width - 8 ? -30 : 30);
      paths.push({ link: n, d: `M${a} ${y - 8}H${out}v14H${a}` });
      if (lines.length) labels.push({ link: n, ...text(lines, a + (out > a ? 8 : -8), top, out > a ? 'start' : 'end') });
      y += 14;
    } else {
      paths.push({ link: n, d: `M${a} ${y}H${b}` });
      if (lines.length) labels.push({ link: n, ...text(lines, (a + b) / 2, top, 'middle') });
    }
    y += 14;
  });
  const lifelines = boxes.map((b) => `M${b.x + b.w / 2} ${4 + head}V${y}`);
  return { width, height: Math.ceil(y + 4), boxes, paths, labels, lifelines };
}

/** The same messages as rows "from → to", for narrow windows or many parts. */
function exchanges(parts, links, width) {
  const label = (id) => parts.find((p) => p.id === id).label;
  const w = Math.min(170, (width - 8) * 0.34);
  const room = width - 8 - 2 * w;
  const boxes = [];
  const paths = [];
  const labels = [];
  let y = 4;
  links.forEach((link, n) => {
    const from = box(link.from, label(link.from), 4, y, w);
    const to = box(link.to, label(link.to), width - 4 - w, y, w);
    const lines = link.label ? wrapLabel(link.label, room - 12, SMALL) : [];
    const h = Math.max(from.h, to.h, lines.length * SMALL_LINE * 2 + 16);
    from.h = to.h = h;
    boxes.push(from, to);
    const middle = y + h / 2;
    paths.push({ link: n, d: `M${4 + w} ${middle + 4}H${width - 4 - w}` });
    if (lines.length) labels.push({ link: n, ...text(lines, width / 2, middle - 2 - lines.length * SMALL_LINE, 'middle') });
    y += h + 14;
  });
  return { width, height: y - 10, boxes, paths, labels };
}

/** Events in order down a single line. */
function timeline(parts, width) {
  const w = Math.min(420, width - 44);
  const boxes = [];
  const paths = [];
  let y = 4;
  for (const part of parts) {
    const b = box(part.id, part.label, 36, y, w);
    boxes.push(b);
    y += b.h + 16;
  }
  const dots = boxes.map((b) => ({ id: b.id, x: 14, y: b.y + b.h / 2 }));
  dots.slice(1).forEach((dot, i) => paths.push({ link: null, into: dot.id, d: `M14 ${dots[i].y}V${dot.y}` }));
  return { width: w + 40, height: y - 12, boxes, paths, labels: [], dots };
}

/** The old way and the new, side by side or one above the other. */
function beforeAfter(parts, links, width, headings) {
  const stacked = width < 600;
  const each = stacked ? width : (width - 32) / 2;
  const sides = ['before', 'after'].map((side) => {
    const own = parts.filter((p) => p.side === side);
    const ids = new Set(own.map((p) => p.id));
    const kept = links.map((l, n) => ({ ...l, n })).filter((l) => ids.has(l.from) && ids.has(l.to));
    return { layout: column(own, kept, each), kept };
  });
  const out = { width: 0, height: 0, boxes: [], paths: [], labels: [], headings: [] };
  const top = 30;
  let dx = 0;
  let dy = 0;
  sides.forEach(({ layout, kept }, i) => {
    const shift = (d) => d.replace(/([MLHV])(-?[\d.]+)(?: (-?[\d.]+))?/g, (m, c, a, b) =>
      c === 'H' ? `H${+a + dx}` : c === 'V' ? `V${+a + dy + top}` : `${c}${+a + dx} ${+b + dy + top}`);
    out.headings.push({ text: i ? headings.after : headings.before, x: dx + 4, y: dy + 18 });
    out.boxes.push(...layout.boxes.map((b) => ({ ...b, x: b.x + dx, y: b.y + dy + top })));
    out.paths.push(...layout.paths.map((p) => ({ link: kept[p.link].n, d: shift(p.d) })));
    out.labels.push(...layout.labels.map((l) => ({ ...l, link: kept[l.link].n, x: l.x + dx, y: l.y + dy + top, leader: l.leader && shift(l.leader) })));
    out.width = Math.max(out.width, dx + layout.width);
    out.height = Math.max(out.height, dy + top + layout.height);
    if (stacked) dy += layout.height + top + 14;
    else dx += Math.max(layout.width, each) + 32;
  });
  return out;
}

const HEADINGS = {
  en: { before: 'Before', after: 'After' },
  es: { before: 'Antes', after: 'Después' },
  fr: { before: 'Avant', after: 'Après' },
  de: { before: 'Vorher', after: 'Nachher' },
  pt: { before: 'Antes', after: 'Depois' },
  it: { before: 'Prima', after: 'Dopo' },
};

/** The two headings in the digest's words, else by the plan's language. */
export function sideHeadings(language = 'en', given) {
  return given ?? HEADINGS[language.toLowerCase().split('-')[0]] ?? HEADINGS.en;
}

export function layout({ kind, parts, links, sides, language }, width) {
  if (kind === 'timeline') return timeline(parts, width);
  if (kind === 'before_after') return beforeAfter(parts, links, width, sideHeadings(language, sides));
  if (kind === 'sequence') {
    return parts.length <= 5 && width / parts.length >= 115 ? lanes(parts, links, width) : exchanges(parts, links, width);
  }
  return flow(parts, links, width);
}
