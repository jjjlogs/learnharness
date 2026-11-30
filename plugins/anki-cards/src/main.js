const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const message = error => error instanceof Error ? error.message : String(error);
const uuid = () => crypto.randomUUID();
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const ankiIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="12" height="15" rx="2"/><path d="M7 3h10a2 2 0 0 1 2 2v7"/><path d="M6 11h6M6 15h4"/><path d="M17 15v6M14.5 18.5 17 21l2.5-2.5"/></svg>';
const activeBatch = batch => batch && ['running', 'cancelling'].includes(batch.status);
function lifetime(...parents) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const parent of parents) { if (parent.aborted) abort(); else parent.addEventListener('abort', abort, { once: true }); }
  controller.signal.addEventListener('abort', () => { for (const parent of parents) parent.removeEventListener('abort', abort); }, { once: true });
  return controller;
}

export function activate(ctx) {
  for (const capability of ['mountMarkdown', 'mountKnowledgePicker', 'mountButton', 'openDialog', 'mountSettingsRows']) {
    if (typeof ctx.ui?.[capability] !== 'function') throw new Error(`Anki Cards requires a newer LearnHarness with ctx.ui.${capability}.`);
  }
  let snapshot = null, refreshing = null, refreshAgain = false;
  const observers = new Set(), registrations = [];
  const publish = value => {
    if (!value || ctx.signal.aborted || (snapshot && value.revision < snapshot.revision)) return;
    snapshot = value; for (const observer of observers) observer(value);
  };
  const report = error => { for (const observer of observers) observer(null, message(error)); };
  const refresh = () => {
    if (!observers.size || ctx.signal.aborted) return Promise.resolve();
    if (refreshing) { refreshAgain = true; return refreshing; }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        try { const state = await ctx.call('get-state'); if (observers.size) publish(state); }
        catch (error) { if (observers.size) report(error); }
      } while (refreshAgain && observers.size && !ctx.signal.aborted);
    })().finally(() => { refreshing = null; });
    return refreshing;
  };
  const observe = (fn, signal) => {
    observers.add(fn); signal.addEventListener('abort', () => observers.delete(fn), { once: true });
    if (snapshot) fn(snapshot); void refresh();
  };
  function widget(handle, signal) {
    if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
    return handle;
  }
  function button(parent, label, action, signal, options = {}) {
    const slot = el('span', 'ac-button'); parent.append(slot);
    let pending = false, disabled = !!options.disabled;
    const handle = widget(ctx.ui.mountButton(slot, { label, size: 'sm', variant: 'outline', ...options, onClick: async () => {
      if (pending || signal.aborted || disabled) return;
      pending = true; handle.update({ disabled: true });
      try { await action(); } finally { pending = false; if (!signal.aborted) handle.update({ disabled }); }
    } }, { signal }), signal);
    return { update(props) { if (Object.hasOwn(props, 'disabled')) disabled = props.disabled; handle.update({ ...props, disabled: pending || disabled }); } };
  }
  function markdown(parent, text, signal, className = '') {
    const slot = el('div', `ac-markdown ${className}`.trim()); parent.append(slot);
    return widget(ctx.ui.mountMarkdown(slot, { text: text || '' }, { signal }), signal);
  }
  async function mutate(operation, input, signal) {
    const value = await ctx.call(operation, input);
    if (signal.aborted) return false;
    publish(value); return true;
  }
  function field(parent, label, value, type = 'text') {
    const wrapper = el('label', 'ac-field'), input = el(type === 'textarea' ? 'textarea' : 'input', 'ac-input');
    if (type !== 'textarea') input.type = type;
    input.value = String(value ?? ''); wrapper.append(el('span', 'ac-label', label), input); parent.append(wrapper); return input;
  }
  function dialog(title, parentSignal, build, closeLabel = 'Cancel') {
    let handle;
    handle = ctx.ui.openDialog({ title, content: (container, hostSignal) => {
      const scope = lifetime(parentSignal, hostSignal, ctx.signal), root = el('div', 'ac-root ac-dialog');
      const error = el('p', 'ac-error'); error.setAttribute('role', 'alert');
      root.append(el('h2', 'ac-dialog-heading', title)); container.append(root);
      const actions = el('div', 'ac-actions');
      const run = action => async () => { try { await action(); } catch (cause) { if (!scope.signal.aborted) error.textContent = message(cause); } };
      build({ root, actions, signal: scope.signal, run, close: () => handle?.dispose() });
      root.append(error, actions); button(actions, closeLabel, () => handle?.dispose(), scope.signal, { variant: 'ghost' });
      return () => { scope.abort(); root.remove(); };
    } }, { signal: parentSignal });
    return widget(handle, parentSignal);
  }
  function confirmGeneration(preflight, notices, signal) {
    const requestId = uuid();
    dialog('Generate cards', signal, ({ root, actions, signal: ds, run, close }) => {
      const source = preflight.kind === 'file' ? preflight.name : plural(preflight.propositionCount, 'fact');
      root.append(el('p', 'ac-muted ac-wrap', `${source} (approximately ${preflight.estimatedTokens.toLocaleString()} input tokens, ${preflight.modelLabel})`));
      if (preflight.existingCards) root.append(el('p', 'ac-muted', `${plural(preflight.existingCards, 'existing card')} for these facts will be skipped.`));
      for (const notice of notices) root.append(el('p', 'ac-muted', notice));
      button(actions, 'Start', run(async () => { if (await mutate('start-generation', { preflightId: preflight.id, requestId }, ds)) close(); }), ds, { variant: 'default' });
    });
  }
  function editDraft(draft, signal) {
    dialog('Edit card', signal, ({ root, actions, signal: ds, run, close }) => {
      const question = field(root, 'Question (Markdown)', draft.question, 'textarea');
      const answer = field(root, 'Answer (Markdown)', draft.answer, 'textarea');
      button(actions, 'Save', run(async () => { if (await mutate('update-draft', { id: draft.id, question: question.value, answer: answer.value }, ds)) close(); }), ds, { variant: 'default' });
    });
  }

  function mountMain(container, hostSignal) {
    const scope = lifetime(hostSignal, ctx.signal), signal = scope.signal;
    const root = el('div', 'ac-root ac-main');
    const error = el('p', 'ac-error'); error.setAttribute('role', 'alert');
    const status = el('p', 'ac-status ac-muted'); status.setAttribute('role', 'status');
    const showError = text => { if (!signal.aborted) error.textContent = text; };
    const guarded = action => async () => { try { error.textContent = ''; await action(); } catch (cause) { showError(message(cause)); } };

    // Anki connection line
    const connection = el('div', 'ac-connection'), connectionText = el('span', 'ac-muted');
    connection.append(connectionText);
    const deckList = el('datalist'); deckList.id = `ac-decks-${uuid()}`;
    let checking = false;
    async function checkAnki() {
      if (checking) return; checking = true; connectionText.textContent = 'Checking Anki…'; connection.dataset.state = 'checking';
      try {
        const result = await ctx.call('anki-status');
        if (signal.aborted) return;
        connection.dataset.state = result.ok ? 'ok' : 'error';
        connectionText.textContent = result.ok ? `Connected to Anki (AnkiConnect v${result.version}) · ${plural(result.decks.length, 'deck')}` : result.error;
        deckList.replaceChildren(...(result.ok ? result.decks : []).map(name => { const option = el('option'); option.value = name; return option; }));
      } catch (cause) { if (!signal.aborted) { connection.dataset.state = 'error'; connectionText.textContent = message(cause); } }
      finally { checking = false; }
    }
    button(connection, 'Check again', checkAnki, signal, { variant: 'ghost' });

    // Sources
    const toolbar = el('div', 'ac-toolbar'), pickerSlot = el('div', 'ac-picker'), fileInput = el('input');
    const canConvertFiles = typeof ctx.documents?.toMarkdown === 'function';
    fileInput.type = 'file'; fileInput.hidden = true; fileInput.setAttribute('aria-label', 'Choose a file for cards');
    let pickedIds = [], filePreparing = false;
    const picker = widget(ctx.ui.mountKnowledgePicker(pickerSlot, { value: pickedIds, onChange: ids => { pickedIds = [...ids]; picker.update({ value: pickedIds }); updateButtons(); } }, { signal }), signal);
    toolbar.append(pickerSlot);
    const generateButton = button(toolbar, 'Generate', guarded(async () => {
      const preflight = await ctx.call('preflight', { propositionIds: [...pickedIds] });
      if (!signal.aborted) confirmGeneration(preflight, [], signal);
    }), signal, { disabled: true, variant: 'default' });
    const fileButton = button(toolbar, 'Generate from file…', () => fileInput.click(), signal, { disabled: !canConvertFiles, title: canConvertFiles ? undefined : 'Update LearnHarness to generate cards from files.' });
    toolbar.append(fileInput);
    function updateButtons() {
      const busy = filePreparing || !!activeBatch(snapshot?.batch);
      generateButton.update({ disabled: !pickedIds.length || busy });
      fileButton.update({ disabled: !canConvertFiles || busy });
    }
    fileInput.addEventListener('change', async () => {
      const files = [...(fileInput.files || [])]; fileInput.value = '';
      if (signal.aborted || !files.length || filePreparing) return;
      filePreparing = true; error.textContent = ''; status.textContent = 'Converting file…'; updateButtons();
      try {
        const converted = await ctx.documents.toMarkdown(files[0], { signal });
        if (signal.aborted) return;
        status.textContent = 'Preparing generation…';
        const preflight = await ctx.call('preflight-file', { name: converted.name, markdown: converted.markdown });
        if (!signal.aborted) confirmGeneration(preflight, converted.notices ?? [], signal);
      } catch (cause) { showError(message(cause)); }
      finally { if (!signal.aborted) { filePreparing = false; status.textContent = ''; updateButtons(); } }
    }, { signal });

    // Generation progress
    const batchArea = el('div');
    let batchScope = lifetime(signal), batchKey = '';
    function renderBatch(batch) {
      const key = JSON.stringify(batch && [batch.id, batch.status, batch.completed, batch.added, batch.error, batch.chunks.map(c => [c.status, c.error])]);
      if (key === batchKey) return; batchKey = key;
      batchScope.abort(); batchScope = lifetime(signal); batchArea.replaceChildren();
      if (!batch || (batch.status === 'completed' && !batch.error && batch.added > 0)) return;
      const bs = batchScope.signal, panel = el('section', 'ac-panel ac-batch'); batchArea.append(panel);
      const label = batch.kind === 'file' ? batch.name : 'Knowledge graph';
      panel.append(el('p', 'ac-wrap', `${label}: ${batch.status} · ${batch.completed}/${batch.total} parts · ${plural(batch.added, 'card')} generated`));
      if (batch.status === 'completed' && batch.added === 0) panel.append(el('p', 'ac-muted', 'No new cards were generated. The facts may already be covered.'));
      for (const chunk of batch.chunks.filter(c => c.error)) panel.append(el('p', 'ac-error', chunk.error));
      if (batch.error) panel.append(el('p', 'ac-error', batch.error));
      const controls = el('div', 'ac-actions'); panel.append(controls);
      if (activeBatch(batch)) button(controls, 'Cancel generation', guarded(() => mutate('cancel-generation', { batchId: batch.id }, signal)), bs);
      if (!activeBatch(batch) && batch.kind === 'graph' && batch.failedTargetIds?.length) button(controls, 'Retry failed…', guarded(async () => {
        const preflight = await ctx.call('preflight', { propositionIds: batch.failedTargetIds });
        if (!signal.aborted) confirmGeneration(preflight, [], signal);
      }), bs);
      if (batch.error) button(controls, 'Retry saving', guarded(() => mutate('resume-results', {}, signal)), bs);
    }

    // Drafts
    const draftsPanel = el('section', 'ac-panel ac-drafts'), draftsHeader = el('div', 'ac-drafts-header');
    const draftsSummary = el('span', 'ac-drafts-summary'), bulk = el('div', 'ac-actions');
    draftsHeader.append(draftsSummary, bulk);
    const list = el('div', 'ac-list');
    draftsPanel.append(draftsHeader, list);
    const ids = filter => (snapshot?.drafts ?? []).filter(filter).map(d => d.id);
    const selectAll = button(bulk, 'Select all', guarded(() => mutate('set-checked', { ids: ids(() => true), checked: true }, signal)), signal, { variant: 'ghost' });
    const selectNone = button(bulk, 'Select none', guarded(() => mutate('set-checked', { ids: ids(() => true), checked: false }, signal)), signal, { variant: 'ghost' });
    const discardUnchecked = button(bulk, 'Discard unchecked', guarded(() => mutate('discard-drafts', { ids: ids(d => !d.checked) }, signal)), signal, { variant: 'ghost' });

    let listScope = lifetime(signal), listKey = '';
    function renderDrafts(drafts) {
      const checked = drafts.filter(d => d.checked).length;
      draftsSummary.textContent = drafts.length ? `${plural(drafts.length, 'card')} to review · ${checked.toLocaleString()} selected` : 'Cards to review';
      selectAll.update({ disabled: !drafts.length || checked === drafts.length });
      selectNone.update({ disabled: !checked });
      discardUnchecked.update({ disabled: checked === drafts.length });
      updateSend(checked);
      const key = JSON.stringify(drafts);
      if (key === listKey) return; listKey = key;
      listScope.abort(); listScope = lifetime(signal); list.replaceChildren();
      const ls = listScope.signal;
      if (!drafts.length) {
        list.append(el('p', 'ac-muted ac-empty', 'No cards waiting. Pick facts from your knowledge graph or choose a file, then Generate. Generated cards appear here for review before anything is sent to Anki.'));
        return;
      }
      const groups = new Map();
      for (const d of drafts) { if (!groups.has(d.factId)) groups.set(d.factId, []); groups.get(d.factId).push(d); }
      for (const cards of groups.values()) {
        const first = cards[0], group = el('article', 'ac-fact');
        const head = el('header', 'ac-fact-head');
        head.append(el('span', 'ac-fact-name', first.factName), el('span', 'ac-muted ac-fact-source', first.source || ''));
        group.append(head);
        if (first.statement) markdown(group, first.statement, ls, 'ac-fact-statement ac-muted');
        for (const d of cards) {
          const row = el('div', 'ac-card'), box = el('input'), body = el('div', 'ac-card-body'), actions = el('div', 'ac-card-actions');
          box.type = 'checkbox'; box.checked = d.checked; box.setAttribute('aria-label', 'Send this card');
          box.addEventListener('change', guarded(() => mutate('update-draft', { id: d.id, checked: box.checked }, ls)), { signal: ls });
          row.dataset.checked = String(d.checked);
          markdown(body, d.question, ls, 'ac-question');
          markdown(body, d.answer, ls, 'ac-answer');
          if (d.error) body.append(el('p', 'ac-error', d.error));
          button(actions, 'Edit', () => editDraft(d, signal), ls, { variant: 'ghost' });
          button(actions, 'Discard', guarded(() => mutate('discard-drafts', { ids: [d.id] }, ls)), ls, { variant: 'ghost' });
          row.append(box, body, actions); group.append(row);
        }
        list.append(group);
      }
    }

    // Send bar
    const sendBar = el('div', 'ac-send'), deckLabel = el('label', 'ac-deck'), deckInput = el('input', 'ac-input');
    deckInput.setAttribute('list', deckList.id); deckInput.placeholder = 'Anki deck, e.g. Linear Algebra::Eigenvectors';
    deckLabel.append(el('span', 'ac-label', 'Deck'), deckInput, deckList);
    const sendResult = el('p', 'ac-muted ac-send-result'); sendResult.setAttribute('role', 'status');
    sendBar.append(deckLabel);
    let checkedCount = 0, deckInitialized = false;
    const sendButton = button(sendBar, 'Send to Anki', guarded(async () => {
      sendResult.textContent = 'Sending…';
      try {
        const result = await ctx.call('send', { deck: deckInput.value, ids: ids(d => d.checked) });
        if (signal.aborted) return;
        publish(result.state);
        sendResult.textContent = `Added ${plural(result.added, 'card')} to “${result.deck}”.${result.failed ? ` ${plural(result.failed, 'card')} could not be added; see the messages below.` : ''}`;
        void checkAnki();
      } catch (cause) { sendResult.textContent = ''; throw cause; }
    }), signal, { disabled: true, variant: 'default' });
    function updateSend(count) {
      checkedCount = count;
      sendButton.update({ label: count ? `Send ${plural(count, 'card')} to Anki` : 'Send to Anki', disabled: !count || !deckInput.value.trim() });
    }
    deckInput.addEventListener('input', () => updateSend(checkedCount), { signal });

    root.append(connection, toolbar, status, error, batchArea, draftsPanel, sendBar, sendResult);
    container.append(root);
    void checkAnki();
    observe((state, loadError) => {
      if (signal.aborted) return;
      if (loadError) { showError(loadError); return; }
      if (!deckInitialized) { deckInitialized = true; if (!deckInput.value) deckInput.value = state.settings.lastDeck || ''; }
      updateButtons(); renderBatch(state.batch); renderDrafts(state.drafts);
    }, signal);
    return () => { scope.abort(); root.remove(); };
  }

  function mountSettings(container, hostSignal) {
    const scope = lifetime(hostSignal, ctx.signal), signal = scope.signal;
    const root = el('div', 'ac-root ac-settings'), error = el('p', 'ac-error'), fields = el('div'), modelArea = el('div', 'ac-model-settings');
    error.setAttribute('role', 'alert'); root.append(fields, modelArea, error); container.append(root);
    let initialized = false, rows, followRows, modelPicker, thinkingPicker, modelPickers, catalog = null, overrideDraft = false, modelBusy = false;
    const followingCheap = settings => !overrideDraft && !settings.modelOverride && settings.thinkingOverride == null;
    const showError = cause => { if (!signal.aborted) error.textContent = message(cause); };
    const save = async patch => {
      try { const state = await ctx.call('save-settings', patch); if (signal.aborted) return; error.textContent = ''; publish(state); rows?.update({ rows: settingsRows(snapshot.settings) }); updateModels(snapshot.settings); }
      catch (cause) { showError(cause); throw cause; }
    };
    const settingsRows = settings => {
      const row = (key, label, value, type, parse = v => v, extras = {}) => ({ key, label, value, type, ...extras, onChange: async v => { try { await save({ [key]: parse(v) }); } catch (cause) { showError(cause); throw cause; } } });
      return [
        row('ankiUrl', 'AnkiConnect address', settings.ankiUrl, 'text', String, { description: 'Where the AnkiConnect add-on listens. The default is http://127.0.0.1:8765.' }),
        row('apiKey', 'AnkiConnect API key', settings.apiKey, 'text', String, { description: 'Only needed if you set apiKey in the AnkiConnect add-on config.' }),
        row('chunkBudget', 'Generation chunk budget (estimated tokens)', settings.chunkBudget, 'number', Number, { min: 1, step: 1 }),
      ];
    };
    const changeModels = async patch => {
      if (modelBusy || signal.aborted) return;
      modelBusy = true; updateModels(snapshot.settings);
      try { await save(patch); if (!signal.aborted) overrideDraft = false; }
      finally { modelBusy = false; if (!signal.aborted) updateModels(snapshot.settings); }
    };
    const followCheapRow = settings => ({ key: 'followCheapSlot', label: 'Model', description: 'Follow cheap slot', type: 'toggle', value: followingCheap(settings), disabled: modelBusy,
      onChange: async follow => {
        if (modelBusy || signal.aborted) return;
        if (follow) await changeModels({ modelOverride: null, thinkingOverride: null });
        else if (catalog?.slots?.cheap?.model) await changeModels({ modelOverride: catalog.slots.cheap.model, thinkingOverride: catalog.slots.cheap.thinkingLevel ?? null });
        else { overrideDraft = true; updateModels(snapshot.settings); }
      } });
    const updateModels = settings => {
      const following = followingCheap(settings), model = settings.modelOverride || catalog?.slots?.cheap?.model || undefined;
      followRows?.update({ rows: [followCheapRow(settings)] });
      if (modelPickers) modelPickers.hidden = following;
      modelPicker?.update({ value: model, disabled: following || modelBusy });
      thinkingPicker?.update({ model, value: settings.thinkingOverride ?? (settings.modelOverride ? undefined : catalog?.slots?.cheap?.thinkingLevel), disabled: following || modelBusy || !model });
    };
    observe((state, loadError) => {
      if (signal.aborted) return;
      if (loadError) { showError(loadError); return; }
      if (initialized) { rows.update({ rows: settingsRows(state.settings) }); updateModels(state.settings); return; }
      initialized = true;
      rows = widget(ctx.ui.mountSettingsRows(fields, { rows: settingsRows(state.settings) }, { signal }), signal);
      const followSlot = el('div'), modelSlot = el('div'), thinkingSlot = el('div');
      modelPickers = el('div', 'ac-model-overrides'); modelPickers.append(modelSlot, thinkingSlot);
      modelArea.append(followSlot, modelPickers);
      followRows = widget(ctx.ui.mountSettingsRows(followSlot, { rows: [followCheapRow(state.settings)] }, { signal }), signal);
      if (typeof ctx.ui.mountModelPicker === 'function') modelPicker = widget(ctx.ui.mountModelPicker(modelSlot, { value: state.settings.modelOverride || undefined, onChange: async value => { try { await changeModels({ modelOverride: value, thinkingOverride: null }); } catch { /* error shown */ } } }, { signal }), signal);
      if (typeof ctx.ui.mountThinkingPicker === 'function') thinkingPicker = widget(ctx.ui.mountThinkingPicker(thinkingSlot, { model: state.settings.modelOverride || undefined, value: state.settings.thinkingOverride ?? undefined, onChange: async value => { try { await changeModels({ thinkingOverride: value }); } catch { /* error shown */ } } }, { signal }), signal);
      updateModels(state.settings);
      void ctx.call('get-catalog').then(value => { if (!signal.aborted) { catalog = value; updateModels(snapshot.settings); } }).catch(showError);
    }, signal);
    return () => { scope.abort(); root.remove(); };
  }

  registrations.push(ctx.registerView({ id: 'main', name: 'Anki Cards', mount: mountMain }));
  registrations.push(ctx.registerAction({ id: 'open', name: 'Anki Cards', icon: ankiIcon, run: () => ctx.app.openView('main') }));
  registrations.push(ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' }));
  registrations.push(ctx.registerSettings(mountSettings));
  registrations.push(ctx.onNotification(event => { if ((!event.pluginId || event.pluginId === ctx.manifest.id) && ['changed', 'batch-changed'].includes(event.topic)) void refresh(); }));
  registrations.push(ctx.onResync(() => { void refresh(); }));
  const dispose = () => { for (const unregister of registrations.splice(0).reverse()) unregister(); observers.clear(); };
  ctx.cleanup(dispose); return dispose;
}
