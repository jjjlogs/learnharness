'use strict';

// Card-writing theory and input safety come from the Core Flashcards plugin so
// both plugins write cards the same way. esbuild bundles them into dist/.
const core = require('../../flashcards/src/generation-prompts.cjs');

// Anki renders the converted HTML with MathJax; Mermaid is not available there.
const outputProtocol = [
  'The cards are exported to Anki. Questions and answers are written as Markdown and converted to HTML: headings, lists, tables, inline code and fenced code are available. Mermaid diagrams, images and raw HTML are not.',
  'Math: use LaTeX for mathematical formulas, symbols and variables; $...$ inline, or $$ delimiters on their own lines for display math.',
  'Literal dollars: escape prose/currency as \\$20; use inline code for literal tokens such as `$` or `$HOME`. Dollars inside code stay literal without extra escaping.',
  'JSON strings: double backslashes (four for a TeX row break); "\\\\$20" preserves Markdown \\$20 and "\\\\frac{a}{b}" preserves LaTeX \\frac{a}{b}. Encode line breaks as \\n so fences and display math occupy real lines after decoding.',
  'Use concise Markdown; do not use raw HTML.',
  'Submit the complete result using submit_result; correct validation errors in the same conversation. Prose alone is not completion.',
].join('\n');

const graphSourceInstructions = `${core.graphSourceInstructions}
The "cards" input lists cards the learner already has for each target (already sent to Anki or waiting for review); never repeat them.`;

const compose = sourceInstructions => [
  '## Source-specific task', sourceInstructions,
  '## Card writing', core.cardWriting,
  '## Input safety', core.inputSafety,
  '## Formatting and completion', outputProtocol,
].join('\n\n');

module.exports = {
  outputProtocol,
  graphInstructions: compose(graphSourceInstructions),
  fileInstructions: compose(core.fileSourceInstructions),
  graphPromptFor: core.graphPromptFor,
  filePromptFor: core.filePromptFor,
};
