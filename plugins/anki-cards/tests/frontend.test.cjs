'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { parseHTML } = require('linkedom');
const { harness } = require('./harness.cjs');

async function until(check, label, timeout = 3000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

// Public UI contract stand-ins, wired to the real backend and a fake AnkiConnect.
async function mountApp(t) {
  const backend = await harness(t);
  const { document } = parseHTML('<!doctype html><html><body></body></html>');
  global.document = document;
  t.after(() => { delete global.document; });
  const controller = new AbortController(); t.after(() => controller.abort());
  const app = { views: new Map(), settings: null, picker: null, settingsRows: [], notifications: new Set(), dialogs: [] };
  const handle = (node, props, render) => ({ update(next) { Object.assign(props, next); render(); }, dispose() { node.remove(); } });
  const ui = {
    mountButton(container, props) {
      const node = document.createElement('button'); container.append(node);
      const render = () => { node.textContent = props.label; node.disabled = !!props.disabled; };
      node.addEventListener('click', () => { if (!node.disabled) props.onClick(); }); render();
      return handle(node, props, render);
    },
    mountMarkdown(container, props) {
      const node = document.createElement('div'); container.append(node);
      const render = () => { node.textContent = props.text; }; render();
      return handle(node, props, render);
    },
    mountKnowledgePicker(container, props) { app.picker = props; const node = document.createElement('span'); container.append(node); return handle(node, props, () => {}); },
    mountSettingsRows(container, props) { app.settingsRows.push(props); const node = document.createElement('div'); container.append(node); return handle(node, props, () => {}); },
    openDialog({ title, content }) {
      const node = document.createElement('div'); node.dataset.dialog = title; document.body.append(node);
      const scope = new AbortController(), cleanup = content(node, scope.signal);
      const dialog = { node, dispose() { scope.abort(); cleanup?.(); node.remove(); app.dialogs = app.dialogs.filter(d => d !== dialog); } };
      app.dialogs.push(dialog); return dialog;
    },
  };
  backend.onEmit = topic => { for (const listener of app.notifications) listener({ topic }); };
  const ctx = {
    signal: controller.signal, manifest: { id: 'anki-cards' }, ui,
    documents: { toMarkdown: async file => ({ name: file.name, markdown: await file.text(), notices: [] }) },
    call: async (name, input = {}) => structuredClone(await backend.handlers().get(name)(structuredClone(input))),
    registerView: view => { app.views.set(view.id, view); return () => {}; },
    registerAction: () => () => {}, placeAction: () => () => {},
    registerSettings: mount => { app.settings = mount; return () => {}; },
    onNotification: fn => { app.notifications.add(fn); return () => app.notifications.delete(fn); },
    onResync: () => () => {}, cleanup: () => {},
    app: { openView() {} },
  };
  const { activate } = await import(pathToFileURL(path.join(__dirname, '../src/main.js')).href);
  activate(ctx);
  const root = document.createElement('main'); document.body.append(root);
  app.views.get('main').mount(root, controller.signal);
  const buttons = (scope = document) => [...scope.querySelectorAll('button')];
  const buttonNamed = (name, scope) => buttons(scope).find(b => b.textContent.startsWith(name));
  return { app, backend, document, root, buttonNamed };
}

test('pick facts, generate, review, and send to Anki from the screen', async t => {
  const { app, backend, document, root, buttonNamed } = await mountApp(t);
  await until(() => root.textContent.includes('Connected to Anki (AnkiConnect v6)'), 'connection line');
  assert.ok(root.textContent.includes('No cards waiting'));
  assert.equal(buttonNamed('Generate', root).disabled, true);

  app.picker.onChange(['p1', 'p2']);
  assert.equal(buttonNamed('Generate', root).disabled, false);
  buttonNamed('Generate', root).click();
  const confirm = await until(() => app.dialogs.find(d => d.node.dataset.dialog === 'Generate cards'), 'confirm dialog');
  assert.match(confirm.node.textContent, /2 facts \(approximately [\d,]+ input tokens, Mock cheap\)/);
  buttonNamed('Start', confirm.node).click();
  const task = await until(() => backend.workers.service.list()[0], 'worker start');
  await until(() => !app.dialogs.length, 'dialog closes');
  backend.workers.complete(task.id, { propositions: [
    { propositionId: 'p1', cards: [{ question: 'Q one', answer: 'A one' }, { question: 'Q two', answer: 'A two' }] },
    { propositionId: 'p2', cards: [{ question: 'Q three', answer: 'A three' }] },
  ] });
  await until(() => root.querySelectorAll('.ac-card').length === 3, 'three draft cards');
  assert.ok(root.textContent.includes('3 cards to review · 3 selected'));
  assert.equal(root.querySelectorAll('.ac-fact').length, 2);
  assert.ok(root.querySelector('.ac-fact-source').textContent.includes('Eigenvectors lesson'));

  // Uncheck the second card.
  const box = root.querySelectorAll('.ac-card input[type="checkbox"]')[1];
  box.checked = false; box.dispatchEvent(new document.defaultView.Event('change'));
  await until(() => root.textContent.includes('3 cards to review · 2 selected'), 'selection count');

  // No deck yet: sending is disabled until one is typed.
  const send = () => buttonNamed('Send', root);
  assert.equal(send().disabled, true);
  const deck = root.querySelector('.ac-deck input');
  deck.value = 'Linear Algebra'; deck.dispatchEvent(new document.defaultView.Event('input'));
  assert.equal(send().textContent, 'Send 2 cards to Anki');
  assert.equal(send().disabled, false);
  send().click();
  await until(() => root.textContent.includes('Added 2 cards to “Linear Algebra”.'), 'send result');
  assert.deepEqual([...backend.anki.state.notes.values()].map(n => n.fields.Question), ['<p>Q one</p>', '<p>Q three</p>']);
  await until(() => root.querySelectorAll('.ac-card').length === 1, 'unchecked card stays');

  // Discard the remaining card.
  buttonNamed('Discard', root.querySelector('.ac-card')).click();
  await until(() => root.textContent.includes('No cards waiting'), 'empty after discard');
});

test('editing a card and showing Anki errors', async t => {
  const { app, backend, root, buttonNamed } = await mountApp(t);
  app.picker.onChange(['p1']);
  buttonNamed('Generate', root).click();
  const confirm = await until(() => app.dialogs[0], 'confirm dialog');
  buttonNamed('Start', confirm.node).click();
  const task = await until(() => backend.workers.service.list()[0], 'worker start');
  backend.workers.complete(task.id, { propositions: [{ propositionId: 'p1', cards: [{ question: 'Old', answer: 'A' }] }] });
  await until(() => root.querySelectorAll('.ac-card').length === 1, 'draft');

  buttonNamed('Edit', root.querySelector('.ac-card')).click();
  const edit = await until(() => app.dialogs.find(d => d.node.dataset.dialog === 'Edit card'), 'edit dialog');
  edit.node.querySelector('textarea').value = 'New question';
  buttonNamed('Save', edit.node).click();
  await until(() => root.querySelector('.ac-question')?.textContent === 'New question', 'edited question');

  await backend.call('save-settings', { ankiUrl: 'http://127.0.0.1:9' });
  buttonNamed('Check again', root).click();
  await until(() => root.querySelector('.ac-connection').dataset.state === 'error', 'error state');
  assert.match(root.querySelector('.ac-connection').textContent, /Anki is not reachable/);
  const deck = root.querySelector('.ac-deck input');
  deck.value = 'D'; deck.dispatchEvent(new root.ownerDocument.defaultView.Event('input'));
  buttonNamed('Send', root).click();
  await until(() => /Anki is not reachable/.test(root.querySelector('.ac-error').textContent), 'send error');
  assert.equal(root.querySelectorAll('.ac-card').length, 1);
});

test('settings page shows the AnkiConnect rows', async t => {
  const { app, document } = await mountApp(t);
  const container = document.createElement('div'); document.body.append(container);
  app.settings(container, new AbortController().signal);
  const rows = await until(() => app.settingsRows.find(r => r.rows.some(row => row.key === 'ankiUrl')), 'settings rows');
  assert.deepEqual(rows.rows.map(r => r.key), ['ankiUrl', 'apiKey', 'chunkBudget']);
  await rows.rows[0].onChange('http://localhost:8765');
  assert.equal(rows.rows.length, 3);
});
