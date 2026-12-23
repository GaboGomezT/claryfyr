import MarkdownIt from 'markdown-it';

/** One shared configuration for parsing and rendering. Raw HTML is disabled. */
export function createMarkdown() {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false });

  // Images would request other hosts (or files we don't serve): show them as text.
  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx];
    const src = token.attrGet('src') || '';
    return `<span class="image-ref">[image: ${md.utils.escapeHtml(token.content)} — ${md.utils.escapeHtml(src)}]</span>`;
  };
  // Column alignment as a class: the page allows no style attributes.
  for (const cell of ['th_open', 'td_open']) {
    md.renderer.rules[cell] = (tokens, idx, options, env, self) => {
      const token = tokens[idx];
      const align = /text-align:(\w+)/.exec(token.attrGet('style') ?? '')?.[1];
      if (align) {
        token.attrs = token.attrs.filter(([name]) => name !== 'style');
        token.attrJoin('class', `align-${align}`);
      }
      return self.renderToken(tokens, idx, options);
    };
  }
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    tokens[idx].attrSet('target', '_blank');
    tokens[idx].attrSet('rel', 'noopener noreferrer');
    return self.renderToken(tokens, idx, options);
  };
  return md;
}
