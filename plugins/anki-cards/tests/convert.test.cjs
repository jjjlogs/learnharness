'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { toAnkiHtml } = require('../src/convert.cjs');

test('inline and display math become MathJax delimiters', () => {
  assert.equal(toAnkiHtml('If $a_1 < b_1$ then'), '<p>If \\(a_1 &lt; b_1\\) then</p>');
  assert.equal(toAnkiHtml('Area:\n\n$$\n\\int_0^1 x\\,dx\n$$'), '<p>Area:</p>\n<div class="lh-math">\\[\\int_0^1 x\\,dx\\]</div>');
  assert.equal(toAnkiHtml('Inline display $$e^{i\\pi}$$ here'), '<p>Inline display \\[e^{i\\pi}\\] here</p>');
});
test('literal dollars stay literal', () => {
  assert.equal(toAnkiHtml('It costs \\$20 and \\$30'), '<p>It costs $20 and $30</p>');
  assert.equal(toAnkiHtml('Use `$HOME` here'), '<p>Use <code>$HOME</code> here</p>');
  assert.equal(toAnkiHtml('```sh\necho $PATH\n```'), '<pre><code class="language-sh">echo $PATH\n</code></pre>');
});
test('emphasis does not break math', () => {
  assert.equal(toAnkiHtml('$x_i * y_i$ and *bold*'), '<p>\\(x_i * y_i\\) and <em>bold</em></p>');
});
test('raw HTML, unsafe links and images are neutralized', () => {
  assert.equal(toAnkiHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(toAnkiHtml('a <b>b</b>'), '<p>a &lt;b&gt;b&lt;/b&gt;</p>');
  assert.equal(toAnkiHtml('[x](javascript:alert(1))'), '<p>x</p>');
  assert.equal(toAnkiHtml('[x](https://e.com)'), '<p><a href="https://e.com">x</a></p>');
  assert.equal(toAnkiHtml('![diagram](a.png)'), '<p>diagram</p>');
});
test('lists and tables render', () => {
  assert.match(toAnkiHtml('- a\n- b'), /<ul>\n<li>a<\/li>\n<li>b<\/li>\n<\/ul>/);
  assert.match(toAnkiHtml('| a | b |\n|---|---|\n| 1 | 2 |'), /<table>/);
});
