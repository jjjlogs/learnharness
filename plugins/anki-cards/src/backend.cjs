'use strict';
const { randomUUID, createHash } = require('node:crypto');
// Graph packing, result validation and file chunking are shared with Core Flashcards.
const coreGraph = require('../../flashcards/src/backend.cjs');
const coreFile = require('../../flashcards/src/file-generation.cjs');
const prompts = require('./prompts.cjs');
const { openStore } = require('./store.cjs');
const anki = require('./anki.cjs');
const { toAnkiHtml, escapeHtml } = require('./convert.cjs');

const GRAPH_WORKER = 'anki-graph-cards-v1';
const FILE_WORKER = 'anki-file-cards-v1';
const TERMINAL = ['applied', 'failed', 'cancelled', 'interrupted'];
const KEEP_BATCHES = 20;
const fail = message => { throw new Error(message); };
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const activeBatch = s => s.batches.findLast(b => ['running', 'cancelling'].includes(b.status));
const text = (value, label) => (typeof value === 'string' && value.trim() ? value : fail(`${label} must not be blank.`));

function validateSettings(patch, old) {
  const allowed = new Set(['ankiUrl', 'apiKey', 'chunkBudget', 'modelOverride', 'thinkingOverride']);
  for (const key of Object.keys(patch)) if (!allowed.has(key)) fail(`Unsupported setting: ${key}`);
  const s = { ...old, ...patch };
  if (s.thinkingOverride === null) delete s.thinkingOverride;
  s.ankiUrl = anki.validateUrl(typeof s.ankiUrl === 'string' ? s.ankiUrl.trim() : '');
  if (typeof s.apiKey !== 'string') fail('The API key must be text.');
  s.apiKey = s.apiKey.trim();
  if (!Number.isSafeInteger(s.chunkBudget) || s.chunkBudget < 1) fail('Input budget must be a positive whole number.');
  if (s.modelOverride !== null && (!s.modelOverride || typeof s.modelOverride.provider !== 'string' || typeof s.modelOverride.id !== 'string')) fail('Invalid model override.');
  if (s.thinkingOverride !== undefined && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(s.thinkingOverride)) fail('Invalid thinking level.');
  return s;
}

// Cards the learner already has for a graph proposition: sent to Anki or still in review.
const existingCards = (s, id) => [...(s.sent[id] ?? []), ...s.drafts.filter(d => d.propositionId === id)]
  .map(({ question, answer }) => ({ question, answer }));

function noteFields(draft) {
  return {
    Question: toAnkiHtml(draft.question),
    Answer: toAnkiHtml(draft.answer),
    Fact: draft.statement ? toAnkiHtml(draft.statement) : '',
    Source: draft.source ? escapeHtml(draft.source) : '',
  };
}

function activate(ctx, options = {}) {
  if (!ctx.workers?.register || !ctx.learning?.graph) fail('This app build does not provide the plugin capabilities required by Anki Cards.');
  const store = openStore(ctx.dataDirectory);
  const client = () => anki.createClient({ url: store.get().settings.ankiUrl, apiKey: store.get().settings.apiKey, ...(options.fetch ? { fetchImpl: options.fetch } : {}) });
  const preflights = new Map(), observers = new Map(), applicationErrors = new Map();
  let disposed = false, sending = false;
  const alive = () => { if (disposed || ctx.signal.aborted) fail('Anki Cards is disabled.'); };
  const notify = (topic = 'changed') => { if (!disposed && !ctx.signal.aborted) ctx.events.emit(topic); };
  function change(update, topic) { alive(); const result = store.change(update); notify(topic); return result; }
  function graphNow() { const g = ctx.learning.graph(); if (!Array.isArray(g.propositions) || !Array.isArray(g.chains)) fail('Could not read the knowledge graph.'); return g; }

  function view() {
    alive(); const s = store.get(), b = s.batches.at(-1);
    const batch = b ? { ...b, chunks: b.chunks.map(c => {
      if (applicationErrors.has(c.id)) return { ...c, error: applicationErrors.get(c.id) };
      if (['queued', 'running'].includes(c.status) && c.taskId) { try { const t = ctx.workers.get(c.taskId); return { ...c, status: t.status === 'succeeded' ? 'saving' : t.status }; } catch { /* keep durable status */ } }
      return c;
    }), added: b.chunks.reduce((n, c) => n + (c.added || 0), 0), completed: b.chunks.filter(c => TERMINAL.includes(c.status)).length, total: b.chunks.length,
    failedTargetIds: b.chunks.filter(c => ['failed', 'cancelled', 'interrupted'].includes(c.status)).flatMap(c => c.targetIds ?? []),
    error: b.chunks.map(c => applicationErrors.get(c.id)).find(Boolean) } : null;
    const sentCount = Object.values(s.sent).reduce((n, list) => n + list.length, 0);
    return { revision: s.revision, settings: s.settings, drafts: s.drafts, sentCount, batch };
  }

  function finishBatch(b) {
    if (b.chunks.some(c => !TERMINAL.includes(c.status))) return;
    b.status = b.cancelRequested ? 'cancelled' : b.chunks.every(c => c.status === 'applied') ? 'completed' : b.chunks.every(c => c.status === 'interrupted') ? 'interrupted' : 'partial';
  }
  function applyOutcome(batchId, chunkId, task) {
    if (disposed || ctx.signal.aborted) return;
    try {
      change(s => {
        const b = s.batches.find(x => x.id === batchId), c = b?.chunks.find(x => x.id === chunkId);
        if (!c || TERMINAL.includes(c.status)) return;
        if (b.cancelRequested) { c.status = 'cancelled'; finishBatch(b); return; }
        if (task.status !== 'succeeded') {
          c.status = ['cancelled', 'interrupted'].includes(task.status) ? task.status : 'failed';
          c.error = `Worker did not return a result (${task.error?.code || task.status}). Check Background agents for details.`;
          finishBatch(b); return;
        }
        let added = 0;
        const push = (draft, seen) => {
          const q = draft.question.trim(); if (seen.has(q)) return; seen.add(q);
          s.drafts.push({ id: randomUUID(), batchId, checked: true, ...draft }); added++;
        };
        if (b.kind === 'file') {
          const seen = new Set(s.drafts.filter(d => d.batchId === batchId).map(d => d.question.trim()));
          for (const fact of task.result.facts) {
            const factId = `file:${randomUUID()}`;
            for (const card of fact.cards) push({ factId, propositionId: null, factName: fact.name, statement: fact.statement, source: b.name, question: card.question, answer: card.answer }, seen);
          }
        } else for (const row of task.result.propositions) {
          const source = task.input.sources.find(x => x.propositionId === row.propositionId);
          const seen = new Set(existingCards(s, row.propositionId).map(card => card.question.trim()));
          for (const card of row.cards) push({ factId: row.propositionId, propositionId: row.propositionId, factName: source.node.name, statement: source.node.statement, source: source.label, question: card.question, answer: card.answer }, seen);
        }
        c.status = 'applied'; c.added = added; finishBatch(b);
      }, 'batch-changed');
      applicationErrors.delete(chunkId);
    } catch (error) { applicationErrors.set(chunkId, `Result could not be saved: ${error.message}`); notify('batch-changed'); }
  }
  function watch(batchId, chunkId, taskId) {
    if (observers.has(taskId)) return;
    let last = '';
    observers.set(taskId, ctx.workers.subscribe(taskId, task => {
      const current = `${task.status}:${task.turns}:${task.activity}`;
      if (current !== last) { last = current; notify('batch-changed'); }
    }));
    ctx.workers.wait(taskId, ctx.signal).then(() => {
      if (disposed || ctx.signal.aborted) return;
      applyOutcome(batchId, chunkId, ctx.workers.get(taskId));
      observers.get(taskId)?.(); observers.delete(taskId);
    }).catch(error => { if (!disposed && !ctx.signal.aborted) { applicationErrors.set(chunkId, error.message); notify('batch-changed'); } });
  }
  function reconcile() {
    alive(); const tasks = ctx.workers.list();
    for (const b of store.get().batches) for (const c of b.chunks) {
      if (TERMINAL.includes(c.status)) continue;
      const t = tasks.find(x => x.requestId === c.requestId);
      if (!t) {
        if (c.taskId && !b.cancelRequested) { applicationErrors.set(c.id, 'The worker record could not be read. No result has been assumed.'); continue; }
        change(s => { const batch = s.batches.find(x => x.id === b.id), chunk = batch.chunks.find(x => x.id === c.id); chunk.status = batch.cancelRequested ? 'cancelled' : 'interrupted'; finishBatch(batch); }, 'batch-changed');
        continue;
      }
      if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status)) applyOutcome(b.id, c.id, t);
      else {
        if (!c.taskId) change(s => { const chunk = s.batches.find(x => x.id === b.id).chunks.find(x => x.id === c.id); chunk.taskId = t.id; chunk.status = t.status; }, 'batch-changed');
        watch(b.id, c.id, t.id);
      }
    }
  }
  ctx.cleanup(ctx.workers.register({ id: GRAPH_WORKER, instructions: prompts.graphInstructions, resultSchema: coreGraph.resultSchema, validateResult: coreGraph.validateResult }));
  ctx.cleanup(ctx.workers.register({ id: FILE_WORKER, instructions: prompts.fileInstructions, resultSchema: coreFile.resultSchema, validateResult: coreFile.validateResult }));
  reconcile();

  async function resolveModel(settings) {
    const catalog = await ctx.inference.catalog(); alive();
    const pin = settings.modelOverride ? { model: settings.modelOverride } : catalog.slots?.cheap;
    if (!pin?.model) fail('Configure the cheap model slot (Settings → Agent → Models) or choose a model in Anki Cards settings.');
    const entry = catalog.models.find(m => m.provider === pin.model.provider && m.id === pin.model.id);
    if (!entry) fail('The selected model is unavailable. Choose a configured model.');
    const thinkingLevel = settings.thinkingOverride ?? pin.thinkingLevel;
    if (thinkingLevel && !entry.supportedLevels.includes(thinkingLevel)) fail('The selected thinking level is not supported by this model.');
    return { spec: { ...pin.model, ...(thinkingLevel ? { thinkingLevel } : {}) }, entry };
  }
  // Forget sent cards whose notes were deleted in Anki, so their facts can get new cards.
  async function pruneSent(propositionIds) {
    const s = store.get(), records = propositionIds.flatMap(id => s.sent[id] ?? []);
    if (!records.length) return;
    let existing;
    try { existing = await client().existingNotes(records.map(r => r.noteId)); } catch { return; /* Anki closed: keep records */ }
    if (records.every(r => existing.has(r.noteId))) return;
    change(next => {
      for (const id of propositionIds) if (next.sent[id]) {
        next.sent[id] = next.sent[id].filter(r => existing.has(r.noteId));
        if (!next.sent[id].length) delete next.sent[id];
      }
    });
  }
  function remember(plan) {
    const id = randomUUID();
    preflights.set(id, { ...plan, createdAt: Date.now() });
    for (const [key, value] of preflights) if (Date.now() - value.createdAt > 600000) preflights.delete(key);
    return id;
  }
  function register(name, handler) { ctx.handle(name, (input = {}) => { alive(); if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid operation input.'); return handler(input); }); }

  register('get-state', view);
  register('get-catalog', () => ctx.inference.catalog());
  register('save-settings', patch => { change(s => { s.settings = validateSettings(patch, s.settings); }); return view(); });
  register('anki-status', async () => {
    try {
      const c = client(), version = await c.version(), decks = await c.deckNames();
      return { ok: true, version, decks: [...decks].sort((a, b) => a.localeCompare(b)) };
    } catch (error) { return { ok: false, error: error.message }; }
  });

  register('preflight', async ({ propositionIds }) => {
    if (!Array.isArray(propositionIds) || propositionIds.some(id => typeof id !== 'string')) fail('Select proposition IDs.');
    const ids = [...new Set(propositionIds)];
    if (activeBatch(store.get())) fail('A generation is already running.');
    const resolved = await resolveModel(store.get().settings);
    await pruneSent(ids);
    const state = store.get();
    const shim = { settings: state.settings, propositions: Object.fromEntries(ids.map(id => [id, { cues: existingCards(state, id) }])) };
    const plans = coreGraph.pack(graphNow(), ids, shim).map(input => {
      const tokens = coreGraph.estimate(input);
      const maxTokens = Math.min(8192, resolved.entry.maxTokens ?? 8192, (resolved.entry.contextWindow ?? Infinity) - tokens - 256);
      if (maxTokens < 1024) fail('The selected model cannot fit this context and an output allowance. Reduce the chunk budget or choose another model.');
      return { input, prompt: prompts.graphPromptFor(input), maxTokens, tokens };
    });
    const existing = ids.reduce((n, id) => n + existingCards(state, id).length, 0);
    const id = remember({ kind: 'graph', model: resolved.spec, plans });
    return { id, kind: 'graph', propositionCount: ids.length, existingCards: existing, chunkCount: plans.length, estimatedTokens: plans.reduce((n, p) => n + p.tokens, 0), modelLabel: resolved.entry.name };
  });
  register('preflight-file', async input => {
    const file = coreFile.validateFileInput({ name: input.name, markdown: input.markdown });
    if (activeBatch(store.get())) fail('A generation is already running.');
    const resolved = await resolveModel(store.get().settings);
    const plans = coreFile.prepareFileChunks({ name: file.name, markdown: file.markdown, chunkBudget: store.get().settings.chunkBudget, entry: resolved.entry })
      .map(p => ({ ...p, prompt: prompts.filePromptFor(p.input) }));
    const id = remember({ kind: 'file', name: file.name, model: resolved.spec, plans });
    return { id, kind: 'file', name: file.name, chunkCount: plans.length, estimatedTokens: plans.reduce((n, p) => n + p.tokens, 0), modelLabel: resolved.entry.name };
  });

  register('start-generation', async ({ preflightId, requestId }) => {
    text(requestId, 'Request ID');
    const previous = store.get().batches.find(b => b.requestId === requestId);
    if (previous) { if (previous.preflightId !== preflightId) fail('This request ID was already used for different work.'); return view(); }
    const plan = preflights.get(preflightId) ?? fail('The generation plan expired. Start again.');
    const resolved = await resolveModel(store.get().settings);
    if (fingerprint(plan.model) !== fingerprint(resolved.spec)) fail('The model changed. Start again.');
    if (plan.kind === 'graph') {
      const live = new Set(graphNow().propositions.map(n => n.id));
      if (plan.plans.some(p => p.input.targets.some(id => !live.has(id)))) fail('The selected knowledge changed. Start again.');
    }
    const batchId = randomUUID();
    change(s => {
      if (activeBatch(s)) fail('A generation is already running.');
      const keep = s.batches.filter(b => !['running', 'cancelling'].includes(b.status)).slice(-(KEEP_BATCHES - 1));
      s.batches = s.batches.filter(b => keep.includes(b) || ['running', 'cancelling'].includes(b.status));
      s.batches.push({ id: batchId, kind: plan.kind, requestId, preflightId, status: 'running', cancelRequested: false, createdAt: Date.now(),
        ...(plan.kind === 'file' ? { name: plan.name } : {}),
        chunks: plan.plans.map(p => ({ id: randomUUID(), requestId: randomUUID(), ...(plan.kind === 'graph' ? { targetIds: p.input.targets } : {}), status: 'pending', taskId: null, added: 0 })) });
    }, 'batch-changed');
    preflights.delete(preflightId);
    // Dispatch is backend-owned; navigating away does not stop accepted work.
    queueMicrotask(() => {
      const chunks = store.get().batches.find(b => b.id === batchId).chunks;
      chunks.forEach((chunk, index) => {
        if (disposed || ctx.signal.aborted) return;
        try {
          if (store.get().batches.find(b => b.id === batchId).cancelRequested) return;
          const p = plan.plans[index];
          const task = ctx.workers.start(plan.kind === 'file' ? FILE_WORKER : GRAPH_WORKER, { requestId: chunk.requestId, input: p.input, prompt: p.prompt, model: plan.model, purpose: 'user', maxTurns: 4, options: { maxTokens: p.maxTokens, timeoutMs: 120000, maxRetries: 0 } });
          change(s => { const c = s.batches.find(b => b.id === batchId).chunks.find(x => x.id === chunk.id); c.taskId = task.id; c.status = 'queued'; }, 'batch-changed');
          watch(batchId, chunk.id, task.id);
        } catch (error) {
          const accepted = ctx.workers.list().find(t => t.requestId === chunk.requestId);
          if (accepted) { watch(batchId, chunk.id, accepted.id); applicationErrors.set(chunk.id, error.message); }
          else { try { change(s => { const b = s.batches.find(x => x.id === batchId), c = b.chunks.find(x => x.id === chunk.id); c.status = 'failed'; c.error = error.message; finishBatch(b); }, 'batch-changed'); } catch (failure) { applicationErrors.set(chunk.id, failure.message); } }
        }
      });
    });
    return view();
  });
  register('cancel-generation', ({ batchId }) => {
    const b = store.get().batches.find(x => x.id === batchId) ?? fail('Generation not found.');
    change(s => { const current = s.batches.find(x => x.id === b.id); current.cancelRequested = true; current.status = 'cancelling'; for (const c of current.chunks) if (c.status === 'pending') c.status = 'cancelled'; finishBatch(current); }, 'batch-changed');
    for (const c of b.chunks) { const t = ctx.workers.list().find(x => x.requestId === c.requestId); if (t && !['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status)) ctx.workers.cancel(t.id); }
    reconcile(); return view();
  });
  register('resume-results', () => { reconcile(); return view(); });

  const draftIds = value => {
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string')) fail('Select cards.');
    return new Set(value);
  };
  register('update-draft', ({ id, question, answer, checked }) => {
    change(s => {
      const d = s.drafts.find(x => x.id === id) ?? fail('Card not found. It may have been sent or discarded.');
      if (question !== undefined) d.question = text(question, 'Question');
      if (answer !== undefined) d.answer = text(answer, 'Answer');
      if (checked !== undefined) { if (typeof checked !== 'boolean') fail('Invalid selection.'); d.checked = checked; }
      if (question !== undefined || answer !== undefined) delete d.error;
    });
    return view();
  });
  register('set-checked', ({ ids, checked }) => {
    const selected = draftIds(ids);
    if (typeof checked !== 'boolean') fail('Invalid selection.');
    change(s => { for (const d of s.drafts) if (selected.has(d.id)) d.checked = checked; });
    return view();
  });
  register('discard-drafts', ({ ids }) => {
    const selected = draftIds(ids);
    change(s => { s.drafts = s.drafts.filter(d => !selected.has(d.id)); });
    return view();
  });

  register('send', async ({ deck, ids }) => {
    const deckName = text(deck, 'Deck name').trim();
    if (/["\u0000-\u001f]/.test(deckName)) fail('Deck names cannot contain quotes or control characters.');
    const selected = draftIds(ids);
    if (sending) fail('Cards are already being sent.');
    sending = true;
    try {
      const drafts = store.get().drafts.filter(d => selected.has(d.id));
      if (!drafts.length) fail('Select at least one card to send.');
      const fields = drafts.map(noteFields);
      const c = client();
      await c.version();
      await c.ensureNoteType();
      await c.createDeck(deckName);
      const results = await c.addNotes(deckName, fields);
      const at = Date.now();
      let added = 0, failed = 0;
      change(s => {
        s.settings.lastDeck = deckName;
        const sentIds = new Set();
        drafts.forEach((draft, index) => {
          const result = results[index], current = s.drafts.find(d => d.id === draft.id);
          if (result.noteId) {
            added++; sentIds.add(draft.id);
            if (draft.propositionId) (s.sent[draft.propositionId] ??= []).push({ noteId: result.noteId, question: draft.question, answer: draft.answer, deck: deckName, at });
          } else { failed++; if (current) current.error = result.error; }
        });
        s.drafts = s.drafts.filter(d => !sentIds.has(d.id));
      });
      return { state: view(), added, failed, deck: deckName };
    } finally { sending = false; }
  });

  ctx.cleanup(() => { disposed = true; for (const stop of observers.values()) stop(); observers.clear(); preflights.clear(); });
}

module.exports = { activate, validateSettings, noteFields, GRAPH_WORKER, FILE_WORKER };
