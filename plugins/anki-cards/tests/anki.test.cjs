'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createClient, validateUrl, NOTE_TYPE, FIELDS, UNAVAILABLE } = require('../src/anki.cjs');
const { startFakeAnki } = require('./fake-anki.cjs');

test('creates the note type once and adds notes, reporting duplicates per note', async t => {
  const anki = await startFakeAnki(); t.after(anki.close);
  const client = createClient({ url: anki.url });
  assert.equal(await client.version(), 6);
  assert.equal(await client.ensureNoteType(), true);
  assert.deepEqual(anki.state.models[NOTE_TYPE].fields, FIELDS);
  assert.equal(await client.ensureNoteType(), false);
  await client.createDeck('LA::Eigen');
  const fields = q => ({ Question: q, Answer: 'a', Fact: '', Source: '' });
  const results = await client.addNotes('LA::Eigen', [fields('q1'), fields('q2'), fields('q1')]);
  assert.ok(results[0].noteId && results[1].noteId);
  assert.match(results[2].error, /already has a card with this question/);
  assert.deepEqual([...anki.state.notes.values()][0].tags, ['learnharness']);
  const existing = await client.existingNotes([results[0].noteId, 99999]);
  assert.deepEqual([...existing], [results[0].noteId]);
});

test('refuses to reuse a same-named note type with other fields', async t => {
  const anki = await startFakeAnki({ models: { [NOTE_TYPE]: { fields: ['Front', 'Back'] } } }); t.after(anki.close);
  await assert.rejects(createClient({ url: anki.url }).ensureNoteType(), /without the field\(s\) Question, Answer, Fact, Source/);
});

test('sends the API key and surfaces AnkiConnect errors', async t => {
  const anki = await startFakeAnki({ apiKey: 'secret' }); t.after(anki.close);
  await assert.rejects(createClient({ url: anki.url }).version(), /Anki: valid api key must be provided/);
  assert.equal(await createClient({ url: anki.url, apiKey: 'secret' }).version(), 6);
});

test('explains when Anki is not running', async () => {
  await assert.rejects(createClient({ url: 'http://127.0.0.1:9', timeoutMs: 2000 }).version(), { message: UNAVAILABLE });
});

test('validates the address', () => {
  assert.equal(validateUrl('http://127.0.0.1:8765'), 'http://127.0.0.1:8765/');
  assert.throws(() => validateUrl('file:///etc/passwd'), /http/);
  assert.throws(() => validateUrl('not a url'), /URL/);
});
