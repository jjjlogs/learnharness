'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const DEFAULTS = { pinch: 3, scroll: 1 };
const MIN = 0.25, MAX = 10;

function validMultiplier(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= MIN && value <= MAX;
}

/** Keeps only known, in-range fields; anything else falls back to the default. */
function parseSettings(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    pinch: validMultiplier(source.pinch) ? source.pinch : DEFAULTS.pinch,
    scroll: validMultiplier(source.scroll) ? source.scroll : DEFAULTS.scroll,
  };
}

function activate(ctx) {
  const file = path.join(ctx.dataDirectory, 'settings.json');
  let settings;
  try { settings = parseSettings(JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    settings = { ...DEFAULTS };
  }

  const persist = (next) => {
    fs.mkdirSync(ctx.dataDirectory, { recursive: true });
    const temporary = path.join(ctx.dataDirectory, `.settings-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify(next) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
    settings = next;
  };

  const get = ctx.handle('get-settings', () => ({ ...settings }));
  const set = ctx.handle('set-settings', (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a settings object.');
    const next = { ...settings };
    for (const key of Object.keys(input)) {
      if (key !== 'pinch' && key !== 'scroll') throw new Error(`Unknown setting: ${key}`);
      if (!validMultiplier(input[key])) throw new Error(`${key} must be a number from ${MIN} to ${MAX}.`);
      next[key] = input[key];
    }
    persist(next);
    return { ...settings };
  });

  return () => { get(); set(); };
}

module.exports = { activate, parseSettings, DEFAULTS };
