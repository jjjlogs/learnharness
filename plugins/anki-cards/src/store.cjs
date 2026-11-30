'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function atomicWrite(file, content) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, content); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

const defaults = () => ({ ankiUrl: 'http://127.0.0.1:8765', apiKey: '', chunkBudget: 4000, modelOverride: null, lastDeck: '' });
const empty = () => ({ version: 1, revision: 0, settings: defaults(), drafts: [], sent: {}, batches: [] });

// drafts: generated cards waiting for review, in Markdown.
// sent:   propositionId → cards already added to Anki, so later runs skip them.
function openStore(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'anki-cards.json');
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Could not read Anki Cards data: ${error.message}`);
    state = empty();
  }
  if (state.version !== 1 || !Number.isSafeInteger(state.revision) || !Array.isArray(state.drafts) || !Array.isArray(state.batches) || !state.sent || typeof state.sent !== 'object' || !state.settings) {
    throw new Error('Unsupported or invalid Anki Cards data. No data was changed.');
  }
  state.settings = { ...defaults(), ...state.settings };
  return {
    get: () => state,
    change(update) {
      const next = structuredClone(state);
      const result = update(next);
      next.revision++;
      atomicWrite(file, JSON.stringify(next));
      state = next;
      return result;
    },
  };
}

module.exports = { openStore, defaults };
