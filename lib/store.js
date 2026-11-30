'use strict';

const fs = require('fs');
const path = require('path');
const { createScheduleArray, normalizePins } = require('./schedule');

const VALID_THEMES = ['classic', 'modern-light', 'modern-dark'];

function normalizeTheme(theme) {
  return VALID_THEMES.includes(theme) ? theme : 'modern-dark';
}

const DEFAULT_CONFIG = {
  port: 3000,
  host: '0.0.0.0',
  theme: 'modern-dark',
  fallbackScheduler: true,
  statusPollIntervalSec: 60,
  shellyTimeoutMs: 3000,
  devices: [
    {
      id: 0,
      name: 'Wohnzimmerfenster',
      ip: '192.168.1.101',
      generation: 2,
      switchId: 0,
      defaultRanges: [
        [6, 30, 8, 30],
        [16, 30, 23, 0],
      ],
    },
    {
      id: 1,
      name: 'Tannenbaum',
      ip: '192.168.1.102',
      generation: 2,
      switchId: 0,
      defaultRanges: [[16, 0, 23, 30]],
    },
    {
      id: 2,
      name: 'Balkon',
      ip: '192.168.1.103',
      generation: 2,
      switchId: 0,
      defaultRanges: [[17, 0, 22, 30]],
    },
  ],
};

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Lädt config.json (mit sicheren Standardwerten).
 */
function loadConfig(configPath) {
  const parsed = readJsonSafe(configPath);
  if (!parsed) {
    return structuredClone(DEFAULT_CONFIG);
  }
  return {
    port: Number(parsed.port) || DEFAULT_CONFIG.port,
    host: typeof parsed.host === 'string' ? parsed.host : DEFAULT_CONFIG.host,
    theme: typeof parsed.theme === 'string' ? normalizeTheme(parsed.theme) : DEFAULT_CONFIG.theme,
    fallbackScheduler:
      typeof parsed.fallbackScheduler === 'boolean'
        ? parsed.fallbackScheduler
        : DEFAULT_CONFIG.fallbackScheduler,
    statusPollIntervalSec:
      Number.isFinite(Number(parsed.statusPollIntervalSec))
        ? Number(parsed.statusPollIntervalSec)
        : DEFAULT_CONFIG.statusPollIntervalSec,
    shellyTimeoutMs:
      Number.isFinite(Number(parsed.shellyTimeoutMs)) && Number(parsed.shellyTimeoutMs) > 0
        ? Number(parsed.shellyTimeoutMs)
        : DEFAULT_CONFIG.shellyTimeoutMs,
    devices: Array.isArray(parsed.devices) && parsed.devices.length > 0
      ? parsed.devices
      : structuredClone(DEFAULT_CONFIG.devices),
  };
}

/**
 * Validiert und bereinigt eine Geräteliste aus der Admin-Oberfläche.
 */
function sanitizeAdminDevices(rawDevices) {
  if (!Array.isArray(rawDevices) || rawDevices.length === 0) {
    throw new Error('Es muss mindestens ein Gerät konfiguriert sein.');
  }

  const seenIds = new Set();
  let nextFallbackId = 0;

  return rawDevices.map((raw, idx) => {
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) {
      throw new Error(`Bitte einen Namen für Gerät #${idx + 1} angeben.`);
    }

    const ip = typeof raw.ip === 'string' ? raw.ip.trim() : '';
    if (!ip) {
      throw new Error(`Bitte eine IP-Adresse für „${name}“ angeben.`);
    }

    let id = Number.isInteger(Number(raw.id)) && raw.id !== '' && raw.id !== null
      ? Number(raw.id)
      : null;
    if (id === null || id < 0 || seenIds.has(id)) {
      while (seenIds.has(nextFallbackId)) nextFallbackId++;
      id = nextFallbackId++;
    }
    seenIds.add(id);

    const generation = Number(raw.generation) === 1 ? 1 : 2;
    const switchId =
      Number.isInteger(Number(raw.switchId)) && Number(raw.switchId) >= 0
        ? Number(raw.switchId)
        : 0;

    const defaultRanges = [];
    if (Array.isArray(raw.defaultRanges)) {
      for (const range of raw.defaultRanges) {
        if (!Array.isArray(range) || range.length < 4) continue;
        const [sh, sm, eh, em] = range.map(Number);
        const validStart =
          Number.isInteger(sh) && sh >= 0 && sh <= 23 && (sm === 0 || sm === 30);
        const validEnd =
          Number.isInteger(eh) &&
          ((eh >= 0 && eh <= 23 && (em === 0 || em === 30)) || (eh === 24 && em === 0));
        if (validStart && validEnd && (sh !== eh || sm !== em)) {
          defaultRanges.push([sh, sm, eh, em]);
        }
      }
    }

    return {
      id,
      name,
      ip,
      generation,
      switchId,
      defaultRanges,
    };
  });
}

/**
 * Erstellt einen persistenten Store für schedules.json, der Änderungen aus config.json
 * sauber mit gespeicherten Pin-Arrays und Schaltzuständen abgleicht.
 */
function createStore({ configPath, dataPath }) {
  let config = loadConfig(configPath);

  function load() {
    const existing = readJsonSafe(dataPath);
    const existingById = new Map();
    if (existing && Array.isArray(existing.devices)) {
      for (const dev of existing.devices) {
        existingById.set(dev.id, dev);
      }
    }

    let needsWrite = !existing;
    const devices = config.devices.map((cfgDev, idx) => {
      const id = cfgDev.id !== undefined ? cfgDev.id : idx;
      const saved = existingById.get(id);
      const defaultRanges = Array.isArray(cfgDev.defaultRanges) ? cfgDev.defaultRanges : [];
      const savedPins = saved ? normalizePins(saved.pins) : null;

      if (!saved || !savedPins) {
        needsWrite = true;
      }

      const merged = {
        id,
        name: String(cfgDev.name || `Steckdose ${idx + 1}`),
        ip: String(cfgDev.ip || ''),
        generation: cfgDev.generation === 1 ? 1 : 2,
        switchId: Number.isInteger(cfgDev.switchId) ? cfgDev.switchId : 0,
        defaultRanges,
        isOnNow: saved ? Boolean(saved.isOnNow) : false,
        reachable: saved && typeof saved.reachable === 'boolean' ? saved.reachable : null,
        lastSyncAt: saved && typeof saved.lastSyncAt === 'string' ? saved.lastSyncAt : null,
        pins: savedPins || createScheduleArray(defaultRanges),
      };

      if (
        saved &&
        (saved.name !== merged.name ||
          saved.ip !== merged.ip ||
          saved.generation !== merged.generation ||
          saved.switchId !== merged.switchId ||
          JSON.stringify(saved.defaultRanges) !== JSON.stringify(merged.defaultRanges))
      ) {
        needsWrite = true;
      }

      return merged;
    });

    if (existing && Array.isArray(existing.devices) && existing.devices.length !== devices.length) {
      needsWrite = true;
    }

    const state = { devices };
    if (needsWrite) {
      writeJsonAtomic(dataPath, state);
    }
    return state;
  }

  function save(state) {
    writeJsonAtomic(dataPath, state);
  }

  /**
   * Aktualisiert die Gerätekonfiguration (und optional das Theme) dauerhaft in config.json UND schedules.json.
   * Bestehende Zeitpläne (pins) und Schaltzustände bleiben für vorhandene IDs erhalten.
   */
  function updateDevices(rawDevices, extraOptions = {}) {
    const cleanDevices = sanitizeAdminDevices(rawDevices);
    const prevState = load();
    const prevById = new Map(prevState.devices.map((d) => [d.id, d]));

    const nextTheme =
      typeof extraOptions.theme === 'string' ? normalizeTheme(extraOptions.theme) : config.theme;

    config = {
      ...config,
      theme: nextTheme,
      devices: cleanDevices,
    };
    writeJsonAtomic(configPath, config);

    const nextDevices = cleanDevices.map((cfgDev) => {
      const prev = prevById.get(cfgDev.id);
      const ipChanged = prev && prev.ip !== cfgDev.ip;
      return {
        ...cfgDev,
        isOnNow: prev && !ipChanged ? Boolean(prev.isOnNow) : false,
        reachable: prev && !ipChanged ? prev.reachable : null,
        lastSyncAt: prev && !ipChanged ? prev.lastSyncAt : null,
        pins: prev && normalizePins(prev.pins)
          ? prev.pins.map(Boolean)
          : createScheduleArray(cfgDev.defaultRanges),
      };
    });

    const nextState = { devices: nextDevices };
    writeJsonAtomic(dataPath, nextState);
    return nextState;
  }

  /**
   * Erzeugt ein vollständiges Export-Objekt (Konfiguration + aktuelle 48-Pin-Zeitpläne).
   */
  function exportBackup() {
    const state = load();
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: {
        port: config.port,
        host: config.host,
        theme: config.theme,
        fallbackScheduler: config.fallbackScheduler,
        statusPollIntervalSec: config.statusPollIntervalSec,
        shellyTimeoutMs: config.shellyTimeoutMs,
      },
      devices: state.devices.map((d) => ({
        id: d.id,
        name: d.name,
        ip: d.ip,
        generation: d.generation,
        switchId: d.switchId,
        defaultRanges: d.defaultRanges,
        isOnNow: Boolean(d.isOnNow),
        pins: Array.isArray(d.pins) ? d.pins.map(Boolean) : createScheduleArray(d.defaultRanges),
      })),
    };
  }

  /**
   * Importiert ein Backup, eine schedules.json, eine config.json oder ein reines Geräte-Array
   * und schreibt die Daten atomar in config.json UND schedules.json.
   */
  function importBackup(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Ungültige JSON-Datei: Objekt oder Geräte-Liste erwartet.');
    }

    const rawDevices = Array.isArray(payload) ? payload : payload.devices;
    const cleanDevices = sanitizeAdminDevices(rawDevices);

    // Optional Einstellungen aus Backup oder config.json übernehmen (mit sicheren Fallbacks)
    const srcSettings =
      payload.settings && typeof payload.settings === 'object' ? payload.settings : payload;
    const nextConfig = {
      ...config,
      theme:
        typeof srcSettings.theme === 'string'
          ? normalizeTheme(srcSettings.theme)
          : config.theme,
      fallbackScheduler:
        typeof srcSettings.fallbackScheduler === 'boolean'
          ? srcSettings.fallbackScheduler
          : config.fallbackScheduler,
      statusPollIntervalSec:
        Number.isFinite(Number(srcSettings.statusPollIntervalSec)) &&
        srcSettings.statusPollIntervalSec !== undefined
          ? Number(srcSettings.statusPollIntervalSec)
          : config.statusPollIntervalSec,
      shellyTimeoutMs:
        Number.isFinite(Number(srcSettings.shellyTimeoutMs)) &&
        Number(srcSettings.shellyTimeoutMs) > 0
          ? Number(srcSettings.shellyTimeoutMs)
          : config.shellyTimeoutMs,
      devices: cleanDevices,
    };

    config = nextConfig;
    writeJsonAtomic(configPath, config);

    const nextDevices = cleanDevices.map((cfgDev, idx) => {
      const rawDev = rawDevices[idx] || {};
      const importedPins = normalizePins(rawDev.pins);
      return {
        ...cfgDev,
        isOnNow: Boolean(rawDev.isOnNow),
        reachable: null,
        lastSyncAt: null,
        pins: importedPins || createScheduleArray(cfgDev.defaultRanges),
      };
    });

    const nextState = { devices: nextDevices };
    writeJsonAtomic(dataPath, nextState);
    return nextState;
  }

  return {
    get config() {
      return config;
    },
    load,
    save,
    updateDevices,
    exportBackup,
    importBackup,
  };
}

module.exports = {
  DEFAULT_CONFIG,
  loadConfig,
  sanitizeAdminDevices,
  createStore,
  writeJsonAtomic,
};
