'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { activate } = require('../src/backend.cjs');
const { startFakeAnki } = require('./fake-anki.cjs');
const flush = () => new Promise(resolve => setImmediate(resolve));
const node = (id, source = 'chat-1') => ({ id, name: `Fact ${id}`, statement: `Statement $x_${id}$`, provenance: [{ chatId: source }] });
const graph = (...ids) => ({ propositions: ids.map(id => node(id)), chains: [], sessions: { 'chat-1': 'Eigenvectors lesson' }, fileSources: {} });

function workerService() {
  const tasks = new Map(), waiters = new Map(), definitions = new Map();
  const terminal = task => ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(task.status);
  return {
    tasks, definitions,
    service: {
      register(value) { definitions.set(value.id, value); return () => definitions.delete(value.id); },
      start(workerId, options) {
        assert.ok(definitions.has(workerId)); assert.equal(options.purpose, 'user');
        const prior = [...tasks.values()].find(t => t.requestId === options.requestId);
        if (prior) return structuredClone(prior);
        const task = { id: randomUUID(), workerId, requestId: options.requestId, input: structuredClone(options.input), prompt: options.prompt, status: 'running', turns: 0, activity: '' };
        tasks.set(task.id, task); return structuredClone(task);
      },
      list: () => structuredClone([...tasks.values()]),
      get: id => structuredClone(tasks.get(id)),
      subscribe: () => () => {},
      wait(id, signal) {
        if (terminal(tasks.get(id))) return Promise.resolve();
        return new Promise((resolve, reject) => {
          const set = waiters.get(id) ?? new Set(); waiters.set(id, set);
          const done = () => { set.delete(done); resolve(); }; set.add(done);
          signal.addEventListener('abort', () => { set.delete(done); reject(new Error('disposed')); }, { once: true });
        });
      },
      cancel(id) { tasks.get(id).cancelRequested = true; },
    },
    complete(id, result, status = 'succeeded') {
      const task = tasks.get(id);
      if (status === 'succeeded') definitions.get(task.workerId)?.validateResult(result, { input: task.input });
      task.status = status; if (status === 'succeeded') task.result = structuredClone(result);
      for (const done of [...(waiters.get(id) ?? [])]) done();
    },
  };
}

async function harness(t) {
  const anki = await startFakeAnki(); t.after(anki.close);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anki-cards-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const workers = workerService();
  const h = { anki, workers, graph: graph('p1', 'p2'), directory };
  let handlers, controller, cleanups = [];
  h.dispose = () => { for (const fn of cleanups.splice(0).reverse()) fn(); controller?.abort(); };
  h.activate = () => {
    h.dispose(); handlers = new Map(); controller = new AbortController();
    activate({ dataDirectory: directory, signal: controller.signal, workers: workers.service,
      learning: { graph: () => structuredClone(h.graph) },
      inference: { catalog: async () => ({ slots: { cheap: { model: { provider: 'mock', id: 'cheap' } } }, models: [{ provider: 'mock', id: 'cheap', name: 'Mock cheap', supportedLevels: ['off'], contextWindow: 100000, maxTokens: 8192 }] }) },
      events: { emit: topic => h.onEmit?.(topic) }, handle: (name, fn) => handlers.set(name, fn), cleanup: fn => cleanups.push(fn) });
  };
  t.after(() => h.dispose());
  h.call = async (name, input = {}) => handlers.get(name)(input);
  h.handlers = () => handlers;
  h.onEmit = null;
  h.state = () => handlers.get('get-state')({});
  h.activate();
  await h.call('save-settings', { ankiUrl: anki.url });
  h.startGraph = async ids => {
    const plan = await h.call('preflight', { propositionIds: ids });
    await h.call('start-generation', { preflightId: plan.id, requestId: randomUUID() }); await flush();
    return { plan, tasks: h.state().batch.chunks.map(c => workers.service.list().find(x => x.requestId === c.requestId)) };
  };
  h.complete = async (task, result, status) => { workers.complete(task.id, result, status); await flush(); };
  return h;
}
module.exports = { flush, graph, workerService, harness };
