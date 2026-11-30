'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { GRAPH_WORKER, FILE_WORKER } = require('../src/backend.cjs');
const prompts = require('../src/prompts.cjs');
const { flush, harness } = require('./harness.cjs');
const card = (question, answer = `A: ${question}`) => ({ question, answer });

test('graph facts → drafts → Anki notes with HTML fields', async t => {
  const h = await harness(t);
  const { tasks } = await h.startGraph(['p1', 'p2']);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].workerId, GRAPH_WORKER);
  await h.complete(tasks[0], { propositions: [{ propositionId: 'p1', cards: [card('What is $x$?'), card('Why?')] }, { propositionId: 'p2', cards: [card('Q2')] }] });
  let state = h.state();
  assert.equal(state.batch.status, 'completed');
  assert.equal(state.drafts.length, 3);
  assert.deepEqual(state.drafts.map(d => [d.factName, d.source, d.checked]), [['Fact p1', 'Eigenvectors lesson', true], ['Fact p1', 'Eigenvectors lesson', true], ['Fact p2', 'Eigenvectors lesson', true]]);

  // Uncheck one, edit one, discard none; send only checked.
  await h.call('update-draft', { id: state.drafts[1].id, checked: false });
  await h.call('update-draft', { id: state.drafts[2].id, answer: '**Edited**' });
  const checked = h.state().drafts.filter(d => d.checked).map(d => d.id);
  const sent = await h.call('send', { deck: 'Linear Algebra::Eigen', ids: checked });
  assert.equal(sent.added, 2); assert.equal(sent.failed, 0);
  state = sent.state;
  assert.equal(state.drafts.length, 1);
  assert.equal(state.drafts[0].question, 'Why?');
  assert.equal(state.sentCount, 2);
  assert.equal(state.settings.lastDeck, 'Linear Algebra::Eigen');
  assert.ok(h.anki.state.decks.has('Linear Algebra::Eigen'));
  const notes = [...h.anki.state.notes.values()];
  assert.deepEqual(notes.map(n => n.modelName), ['LearnHarness', 'LearnHarness']);
  assert.equal(notes[0].fields.Question, '<p>What is \\(x\\)?</p>');
  assert.equal(notes[0].fields.Fact, '<p>Statement \\(x_p1\\)</p>');
  assert.equal(notes[0].fields.Source, 'Eigenvectors lesson');
  assert.equal(notes[1].fields.Answer, '<p><strong>Edited</strong></p>');
});

test('later generations see sent and pending cards, and forget notes deleted in Anki', async t => {
  const h = await harness(t);
  let { tasks } = await h.startGraph(['p1']);
  await h.complete(tasks[0], { propositions: [{ propositionId: 'p1', cards: [card('Q1'), card('Q2')] }] });
  const [first, second] = h.state().drafts;
  await h.call('send', { deck: 'D', ids: [first.id] });

  const again = await h.startGraph(['p1']);
  assert.equal(again.plan.existingCards, 2);
  const known = again.tasks[0].input.cards.find(c => c.propositionId === 'p1').active.map(c => c.question).sort();
  assert.deepEqual(known, ['Q1', 'Q2']);
  // Repeating a known question is rejected by the shared validator.
  assert.throws(() => h.workers.definitions.get(GRAPH_WORKER).validateResult({ propositions: [{ propositionId: 'p1', cards: [card('Q1')] }] }, { input: again.tasks[0].input }), /Duplicate question/);
  await h.complete(again.tasks[0], { propositions: [{ propositionId: 'p1', cards: [card('Q3')] }] });
  assert.deepEqual(h.state().drafts.map(d => d.question), ['Q2', 'Q3']);

  // The learner deletes the sent note in Anki; it no longer blocks new cards.
  h.anki.state.notes.clear();
  await h.call('discard-drafts', { ids: h.state().drafts.map(d => d.id) });
  const third = await h.startGraph(['p1']);
  assert.equal(third.plan.existingCards, 0);
  assert.equal(h.state().sentCount, 0);
  void second;
});

test('duplicates and an unreachable Anki keep drafts for another try', async t => {
  const h = await harness(t);
  const { tasks } = await h.startGraph(['p1']);
  await h.complete(tasks[0], { propositions: [{ propositionId: 'p1', cards: [card('Same')] }] });
  await h.call('send', { deck: 'D', ids: h.state().drafts.map(d => d.id) });
  // Same question generated again from a file into the same deck.
  const plan = await h.call('preflight-file', { name: 'notes.md', markdown: '# Notes\n\nSome fact.' });
  await h.call('start-generation', { preflightId: plan.id, requestId: randomUUID() }); await flush();
  const fileTask = h.workers.service.list().find(x => x.workerId === FILE_WORKER);
  await h.complete(fileTask, { facts: [{ name: 'F', statement: 'S', cards: [card('Same'), card('New')] }] });
  let drafts = h.state().drafts;
  assert.deepEqual(drafts.map(d => [d.question, d.source, d.propositionId]), [['Same', 'notes.md', null], ['New', 'notes.md', null]]);
  const result = await h.call('send', { deck: 'D', ids: drafts.map(d => d.id) });
  assert.equal(result.added, 1); assert.equal(result.failed, 1);
  drafts = result.state.drafts;
  assert.equal(drafts.length, 1);
  assert.match(drafts[0].error, /already has a card/);

  await h.call('save-settings', { ankiUrl: 'http://127.0.0.1:9' });
  await assert.rejects(h.call('send', { deck: 'D', ids: drafts.map(d => d.id) }), /Anki is not reachable/);
  assert.equal(h.state().drafts.length, 1);
});

test('results that finish while the plugin is unloaded are applied on the next start', async t => {
  const h = await harness(t);
  const { tasks } = await h.startGraph(['p2']);
  h.dispose();
  h.workers.complete(tasks[0].id, { propositions: [{ propositionId: 'p2', cards: [card('Late')] }] });
  h.activate(); await flush();
  assert.deepEqual(h.state().drafts.map(d => d.question), ['Late']);
});

test('cancel stops a running generation', async t => {
  const h = await harness(t);
  const { tasks } = await h.startGraph(['p1']);
  await h.call('cancel-generation', { batchId: h.state().batch.id });
  assert.ok(h.workers.tasks.get(tasks[0].id).cancelRequested);
  await h.complete(tasks[0], null, 'cancelled');
  assert.equal(h.state().batch.status, 'cancelled');
  assert.equal(h.state().drafts.length, 0);
});

test('settings are validated', async t => {
  const h = await harness(t);
  await assert.rejects(h.call('save-settings', { ankiUrl: 'ftp://x' }), /http/);
  await assert.rejects(h.call('save-settings', { lastDeck: 'x' }), /Unsupported setting/);
  await assert.rejects(h.call('send', { deck: '  ', ids: [] }), /Deck name/);
});

test('instructions reuse the core card rules with Anki formatting', () => {
  const core = require('../../flashcards/src/generation-prompts.cjs');
  for (const instructions of [prompts.graphInstructions, prompts.fileInstructions]) {
    assert.ok(instructions.includes(core.cardWriting));
    assert.ok(instructions.includes('exported to Anki'));
    assert.ok(!instructions.includes('```mermaid'));
  }
});
