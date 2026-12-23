/**
 * How many leading letters of a word to embolden: about a quarter, and none in
 * short words. More than that makes the page heavy and nothing stands out.
 */
export function boldLength(word) {
  const length = [...word].length;
  return length <= 3 ? 0 : Math.max(1, Math.floor(length * 0.25 + 0.25));
}

/** Split text into [value, bold] pieces. */
export function bionicPieces(text) {
  const pieces = [];
  let last = 0;
  for (const match of text.matchAll(/\p{L}[\p{L}\p{M}'’]*/gu)) {
    const head = [...match[0]].slice(0, boldLength(match[0])).join('');
    if (!head) continue;
    if (match.index > last) pieces.push([text.slice(last, match.index), false]);
    pieces.push([head, true]);
    last = match.index + head.length;
  }
  if (last < text.length) pieces.push([text.slice(last), false]);
  return pieces;
}

export function setBionic(root, on) {
  for (const bold of root.querySelectorAll('b.bi')) bold.replaceWith(...bold.childNodes);
  root.normalize();
  if (!on) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent.closest('.readable') && !parent.closest('pre,code,.no-read')) nodes.push(node);
  }
  for (const node of nodes) {
    node.replaceWith(
      ...bionicPieces(node.data).map(([value, bold]) => {
        if (!bold) return document.createTextNode(value);
        const element = document.createElement('b');
        element.className = 'bi';
        element.textContent = value;
        return element;
      }),
    );
  }
}
