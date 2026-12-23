/**
 * A word-by-word comparison, and drawing it into rendered text: added words are
 * marked where they are, removed ones are put back, crossed out.
 */
const BLOCK = 'p,li,td,th,pre,h1,h2,h3,h4,h5,h6,blockquote';
const MAX_CELLS = 4_000_000;

/** Words and numbers (with inner dots, commas, dashes and slashes), runs of space, and single signs. */
export const words = (text) => text.match(/\s+|[\p{L}\p{M}\p{N}_]+(?:[.,'’/:-][\p{L}\p{M}\p{N}_]+)*|[^\s]/gu) ?? [];

const key = (word) => (/^\s/.test(word) ? ' ' : word);

/** Runs of [kind, text], kind being 'same', 'del' or 'ins'; a 'del' comes before its 'ins'. */
export function wordDiff(before, after) {
  const a = words(before);
  const b = words(after);
  let start = 0;
  while (start < a.length && start < b.length && key(a[start]) === key(b[start])) start++;
  let tail = 0;
  while (tail < a.length - start && tail < b.length - start && key(a[a.length - 1 - tail]) === key(b[b.length - 1 - tail])) tail++;
  const x = a.slice(start, a.length - tail);
  const y = b.slice(start, b.length - tail);

  const ops = b.slice(0, start).map((w) => ['same', w]);
  if (x.length * y.length > MAX_CELLS) ops.push(...x.map((w) => ['del', w]), ...y.map((w) => ['ins', w]));
  else {
    // Longest common subsequence, from the end so it can be read forwards.
    const width = y.length + 1;
    const length = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        length[i * width + j] = key(x[i]) === key(y[j]) ? length[(i + 1) * width + j + 1] + 1 : Math.max(length[(i + 1) * width + j], length[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && key(x[i]) === key(y[j])) {
        ops.push(['same', y[j++]]);
        i++;
      } else if (j === y.length || (i < x.length && length[(i + 1) * width + j] >= length[i * width + j + 1])) ops.push(['del', x[i++]]);
      else ops.push(['ins', y[j++]]);
    }
  }
  ops.push(...b.slice(b.length - tail).map((w) => ['same', w]));
  return tidy(ops);
}

/** Join runs, and let a change swallow the odd space, sign or tiny word inside it. */
function tidy(ops) {
  const runs = [];
  for (const [kind, text] of ops) {
    if (runs.at(-1)?.[0] === kind) runs.at(-1)[1] += text;
    else runs.push([kind, text]);
  }
  const result = [];
  let del = '';
  let ins = '';
  const flush = () => {
    if (del) result.push(['del', del]);
    if (ins) result.push(['ins', ins]);
    del = ins = '';
  };
  runs.forEach(([kind, text], i) => {
    if (kind === 'del') del += text;
    else if (kind === 'ins') ins += text;
    else if ((del || ins) && i < runs.length - 1 && text.trim().length <= 2 && !text.includes('\n')) {
      del += text;
      ins += text;
    } else {
      flush();
      result.push([kind, text]);
    }
  });
  flush();
  return result;
}

/** The text under an element, a line per block, and where each text node starts in it. */
function read(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let text = '';
  let block;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const own = node.parentElement.closest(BLOCK);
    if (!node.data.trim() && !own) continue; // layout space between blocks
    if (block !== undefined && own !== block) text += '\n';
    block = own;
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  return { text, nodes };
}

export const textOf = (root) => read(root).text;

const removed = (text) => {
  const element = document.createElement('del');
  element.className = 'diff no-read';
  element.textContent = text.replace(/\n/g, ' ');
  return element;
};

/** Mark, in `element`, how its text differs from `before`. False if it doesn't. */
export function markDiff(element, before) {
  const { text, nodes } = read(element);
  let at = 0;
  const edits = [];
  for (const [kind, value] of wordDiff(before, text)) {
    if (kind === 'del') {
      if (value.trim()) edits.push({ at, del: value });
    } else {
      if (kind === 'ins' && value.trim()) edits.push({ at, end: at + value.length });
      at += value.length;
    }
  }
  // Last first, so that the positions before stay true.
  for (const edit of edits.reverse()) {
    if (edit.del) {
      const place = nodes.findLast(({ start }) => start <= edit.at);
      // A node cut by a later edit still holds everything up to this position.
      if (place) place.node.splitText(Math.min(edit.at - place.start, place.node.data.length)).before(removed(edit.del));
      else element.append(removed(edit.del));
      continue;
    }
    for (const { node, start } of [...nodes].reverse()) {
      const from = Math.max(edit.at, start) - start;
      const to = Math.min(edit.end, start + node.data.length) - start;
      if (from >= to) continue;
      node.splitText(to);
      const part = node.splitText(from);
      const mark = document.createElement('ins');
      mark.className = 'diff';
      part.replaceWith(mark);
      mark.append(part);
    }
  }
  return edits.length > 0;
}
