'use strict';

// AnkiConnect (Anki add-on 2055492159) API version 6 over local HTTP.
const NOTE_TYPE = 'LearnHarness';
const FIELDS = ['Question', 'Answer', 'Fact', 'Source'];
const TAG = 'learnharness';
const UNAVAILABLE = 'Anki is not reachable. Open Anki and make sure the AnkiConnect add-on (code 2055492159) is installed, then try again.';

const FRONT = '<div class="lh-question">{{Question}}</div>';
const BACK = `{{FrontSide}}
<hr id="answer">
<div class="lh-answer">{{Answer}}</div>
{{#Fact}}<div class="lh-fact">{{Fact}}</div>{{/Fact}}
{{#Source}}<div class="lh-source">{{Source}}</div>{{/Source}}`;
const CSS = `.card { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; font-size: 20px; line-height: 1.5; text-align: left; color: #1f1f1f; background-color: #fff; }
.card.nightMode { color: #e8e8e8; background-color: #2c2c2e; }
.lh-question, .lh-answer, .lh-fact, .lh-source { max-width: 40em; margin-left: auto; margin-right: auto; }
.lh-fact { margin-top: 1.4em; padding-top: .6em; border-top: 1px solid rgba(128,128,128,.35); font-size: .8em; color: #666; }
.card.nightMode .lh-fact { color: #aaa; }
.lh-source { margin-top: .4em; font-size: .7em; color: #888; }
.lh-math { overflow-x: auto; }
pre { background: rgba(128,128,128,.12); padding: .6em .8em; border-radius: 6px; overflow-x: auto; font-size: .85em; }
code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: .9em; }
table { border-collapse: collapse; } th, td { border: 1px solid rgba(128,128,128,.45); padding: 4px 8px; }`;

function validateUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter the AnkiConnect address as a URL, for example http://127.0.0.1:8765.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('The AnkiConnect address must start with http:// or https://.');
  return url.toString();
}

function createClient({ url, apiKey, fetchImpl = fetch, timeoutMs = 15000 }) {
  async function request(action, params = {}) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, version: 6, params, ...(apiKey ? { key: apiKey } : {}) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch { throw new Error(UNAVAILABLE); }
    if (!response.ok) throw new Error(`AnkiConnect answered with HTTP ${response.status}.`);
    let body;
    try { body = await response.json(); } catch { throw new Error('AnkiConnect sent a reply that is not JSON. Check the AnkiConnect address.'); }
    if (!body || typeof body !== 'object' || !('result' in body) || !('error' in body)) throw new Error('AnkiConnect sent an unexpected reply. Update the AnkiConnect add-on.');
    if (body.error) throw new Error(`Anki: ${body.error}`);
    return body.result;
  }

  // Create the note type once; never modify a same-named note type the user owns.
  async function ensureNoteType() {
    const names = await request('modelNames');
    if (names.includes(NOTE_TYPE)) {
      const fields = await request('modelFieldNames', { modelName: NOTE_TYPE });
      const missing = FIELDS.filter(field => !fields.includes(field));
      if (missing.length) throw new Error(`Anki already has a note type named "${NOTE_TYPE}" without the field(s) ${missing.join(', ')}. Rename that note type in Anki (Tools → Manage Note Types) and send again.`);
      return false;
    }
    await request('createModel', { modelName: NOTE_TYPE, inOrderFields: FIELDS, css: CSS, isCloze: false, cardTemplates: [{ Name: 'Recall', Front: FRONT, Back: BACK }] });
    return true;
  }

  // One result per note: a note ID, or an error message (duplicates included).
  async function addNotes(deckName, notes) {
    if (!notes.length) return [];
    const actions = notes.map(fields => ({ action: 'addNote', params: { note: {
      deckName, modelName: NOTE_TYPE, fields, tags: [TAG],
      options: { allowDuplicate: false, duplicateScope: 'deck' },
    } } }));
    const results = await request('multi', { actions });
    if (!Array.isArray(results) || results.length !== notes.length) throw new Error('AnkiConnect returned an unexpected number of results.');
    return results.map(entry => {
      const value = entry && typeof entry === 'object' && 'result' in entry ? entry : { result: entry, error: null };
      if (value.error) return { error: /duplicate/i.test(value.error) ? 'Anki already has a card with this question in that deck.' : `Anki: ${value.error}` };
      if (!Number.isSafeInteger(value.result)) return { error: 'Anki did not return a note ID.' };
      return { noteId: value.result };
    });
  }

  // Note IDs that still exist in Anki (deleted ones come back as empty objects).
  async function existingNotes(noteIds) {
    if (!noteIds.length) return new Set();
    const info = await request('notesInfo', { notes: noteIds });
    return new Set((info ?? []).filter(note => note && Number.isSafeInteger(note.noteId)).map(note => note.noteId));
  }

  return {
    request, ensureNoteType, addNotes, existingNotes,
    version: () => request('version'),
    deckNames: () => request('deckNames'),
    createDeck: deck => request('createDeck', { deck }),
  };
}

module.exports = { createClient, validateUrl, NOTE_TYPE, FIELDS, TAG, UNAVAILABLE, FRONT, BACK, CSS };
