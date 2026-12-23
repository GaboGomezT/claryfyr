import { createMarkdown } from './markdown.js';
import { blockSpans } from './parse.js';

/**
 * Render each section, and each of its blocks, from a single parse of the whole
 * plan so that reference links work everywhere. Block elements carry their id
 * (data-block) and source line range (data-lines) for tracking and anchoring.
 */
export function renderSections(plan) {
  const md = createMarkdown();
  const env = {};
  const lines = plan.text.split('\n').map((line, i) => (i < plan.frontMatterLines ? '' : line));
  const tokens = md.parse(lines.join('\n'), env);
  const render = (slice) => md.renderer.render(slice, md.options, env);

  for (const token of tokens) {
    if (token.map && token.nesting >= 0) {
      token.attrSet('data-lines', `${token.map[0] + 1}-${token.map[1]}`);
    }
  }

  const ids = new Map(plan.sections.flatMap((s) => s.blocks.map((b) => [b.startLine, b.id])));
  const html = new Map();
  for (const span of blockSpans(tokens)) {
    const open = tokens[span.first];
    const id = ids.get(open.map[0] + 1);
    open.attrSet('data-block', id);
    open.attrSet('data-anchor', id);
    let slice = tokens.slice(span.first, span.last + 1);
    if (span.list) {
      // An item on its own keeps its list, and its number in an ordered one.
      const list = Object.assign(new span.list.constructor(span.list.type, span.list.tag, 1), {
        attrs: open.info ? [['start', open.info]] : null,
        block: true,
      });
      const end = Object.assign(new span.list.constructor(span.list.type.replace('open', 'close'), span.list.tag, -1), { block: true });
      slice = [list, ...slice, end];
    }
    html.set(id, render(slice));
  }

  // Headings aren't citable blocks, but the reader can annotate them.
  const headings = new Map();
  const starts = new Map(plan.sections.filter((s) => s.headingLines).map((s) => [s.startLine, s]));
  tokens.forEach((token, i) => {
    if (token.type !== 'heading_open' || token.level !== 0) return;
    const section = starts.get(token.map[0] + 1);
    const id = `${section.id}.h`;
    token.attrSet('data-anchor', id);
    const source = plan.text.split('\n').slice(token.map[0], token.map[1]).join('\n');
    headings.set(section.id, { id, type: 'heading', startLine: token.map[0] + 1, endLine: token.map[1], source, html: render(tokens.slice(i, i + 3)) });
  });

  return plan.sections.map((section) => {
    const slice = [];
    let inside = false;
    for (const token of tokens) {
      if (token.level === 0 && token.map) {
        inside = token.map[0] + 1 >= section.startLine && token.map[0] + 1 <= section.endLine;
      }
      if (inside) slice.push(token);
    }
    let page = render(slice);
    if (plan.frontMatterLines && section.startLine === 1) {
      const id = section.blocks[0].id;
      const front = plan.text.split('\n').slice(0, plan.frontMatterLines).join('\n');
      const pre = `<pre data-block="${id}" data-anchor="${id}"><code>${md.utils.escapeHtml(front)}</code></pre>\n`;
      html.set(id, pre);
      page = pre + page;
    }
    return { ...section, html: page, headingAnchor: headings.get(section.id), blocks: section.blocks.map((b) => ({ ...b, html: html.get(b.id) })) };
  });
}
