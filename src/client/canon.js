// Offsets inside a block count the rendered characters other than white space,
// which differs freely between a page and its Markdown source.
export const IGNORED = /\s/u;

export const canonical = (text) => [...text].filter((c) => !IGNORED.test(c)).join('');
