'use strict';
const { Marked } = require('marked');

const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Anki's MathJax reads \( \) and \[ \]; it ignores $ delimiters, so a literal
// dollar left in the HTML stays literal.
const blockMath = {
  name: 'blockMath', level: 'block',
  start(src) { const index = src.search(/^ {0,3}\$\$/m); return index < 0 ? undefined : index; },
  tokenizer(src) {
    const match = /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src);
    if (match) return { type: 'blockMath', raw: match[0], text: match[1].trim() };
  },
  renderer(token) { return `<div class="lh-math">\\[${escapeHtml(token.text)}\\]</div>\n`; },
};
const inlineMath = {
  name: 'inlineMath', level: 'inline',
  start(src) { const index = src.indexOf('$'); return index < 0 ? undefined : index; },
  tokenizer(src) {
    let match = /^\$\$([\s\S]+?)\$\$/.exec(src);
    if (match) return { type: 'inlineMath', raw: match[0], text: match[1].trim(), display: true };
    match = /^\$(?![\s$])((?:\\[\s\S]|[^\\$])+?)(?<!\s)\$(?!\d)/.exec(src);
    if (match) return { type: 'inlineMath', raw: match[0], text: match[1], display: false };
  },
  renderer(token) { return token.display ? `\\[${escapeHtml(token.text)}\\]` : `\\(${escapeHtml(token.text)}\\)`; },
};

const safeHref = href => /^(https?:|mailto:)/i.test(String(href).trim());
const marked = new Marked({ gfm: true, breaks: false });
marked.use({
  extensions: [blockMath, inlineMath],
  renderer: {
    // Source text is untrusted: never pass raw HTML or script-capable links into Anki.
    html(token) { return escapeHtml(token.text); },
    link(token) {
      const text = this.parser.parseInline(token.tokens);
      if (!safeHref(token.href)) return text;
      return `<a href="${escapeHtml(token.href)}"${token.title ? ` title="${escapeHtml(token.title)}"` : ''}>${text}</a>`;
    },
    // Media is not uploaded to Anki; keep the description instead of a broken image.
    image(token) { return escapeHtml(token.text || ''); },
  },
});

function toAnkiHtml(markdown) {
  if (typeof markdown !== 'string') throw new Error('Card text must be a string.');
  return marked.parse(markdown, { async: false }).trim();
}

module.exports = { toAnkiHtml, escapeHtml };
