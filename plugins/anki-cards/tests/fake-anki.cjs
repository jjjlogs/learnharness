'use strict';
const http = require('node:http');

// Minimal AnkiConnect v6 emulation over real HTTP.
async function startFakeAnki({ apiKey = '', models = {} } = {}) {
  const state = { decks: new Set(['Default']), models: { ...models }, notes: new Map(), nextId: 1000, requests: [] };
  const actions = {
    version: () => 6,
    deckNames: () => [...state.decks],
    createDeck: ({ deck }) => { state.decks.add(deck); return 1; },
    modelNames: () => Object.keys(state.models),
    modelFieldNames: ({ modelName }) => { if (!state.models[modelName]) throw new Error('model was not found'); return state.models[modelName].fields; },
    createModel: params => { state.models[params.modelName] = { fields: params.inOrderFields, params }; return {}; },
    addNote: ({ note }) => {
      if (!state.decks.has(note.deckName)) throw new Error(`deck was not found: ${note.deckName}`);
      const model = state.models[note.modelName]; if (!model) throw new Error(`model was not found: ${note.modelName}`);
      const first = note.fields[model.fields[0]];
      if (!note.options?.allowDuplicate && [...state.notes.values()].some(n => n.deckName === note.deckName && n.fields[model.fields[0]] === first)) throw new Error('cannot create note because it is a duplicate');
      const id = state.nextId++; state.notes.set(id, structuredClone(note)); return id;
    },
    notesInfo: ({ notes }) => notes.map(id => state.notes.has(id) ? { noteId: id, fields: state.notes.get(id).fields } : {}),
    multi: ({ actions: list }) => list.map(({ action, params }) => { try { return { result: actions[action](params ?? {}), error: null }; } catch (e) { return { result: null, error: e.message }; } }),
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const request = JSON.parse(body); state.requests.push(request);
      let reply;
      if (apiKey && request.key !== apiKey) reply = { result: null, error: 'valid api key must be provided' };
      else if (request.version !== 6) reply = { result: null, error: 'unsupported version' };
      else if (!actions[request.action]) reply = { result: null, error: 'unsupported action' };
      else { try { reply = { result: actions[request.action](request.params ?? {}), error: null }; } catch (e) { reply = { result: null, error: e.message }; } }
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(reply));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}
module.exports = { startFakeAnki };
