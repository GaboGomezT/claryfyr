/** Split model text at Markdown code spans into [value, isCode] pieces. */
export function codePieces(text) {
  const pieces = [];
  let last = 0;
  for (const match of text.matchAll(/(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g)) {
    if (match.index > last) pieces.push([text.slice(last, match.index), false]);
    pieces.push([match[2].replace(/^ ([\s\S]*) $/, '$1'), true]);
    last = match.index + match[0].length;
  }
  if (last < text.length) pieces.push([text.slice(last), false]);
  return pieces;
}

/** The same text without the backticks, for places that can't hold elements. */
export const plainText = (text) => codePieces(text).map(([value]) => value).join('');

/** DOM nodes for model text: strings stay text, code spans become <code>. */
export function inline(text) {
  return codePieces(text).map(([value, isCode]) => {
    if (!isCode) return document.createTextNode(value);
    const code = document.createElement('code');
    code.textContent = value;
    return code;
  });
}
