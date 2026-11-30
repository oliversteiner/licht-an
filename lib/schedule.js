'use strict';

const TOTAL_PINS = 48;
const MINUTES_PER_PIN = 30;
const MAX_SHELLY_SCHEDULE_JOBS = 20;
const ALL_DAYS = 'SUN,MON,TUE,WED,THU,FRI,SAT';

/**
 * Erzeugt ein 48er Boolean-Array aus Zeitbereichen [[startH, startM, endH, endM], ...].
 * Unterstützt auch Bereiche über Mitternacht (z. B. [22, 0, 2, 0]).
 */
function createScheduleArray(ranges) {
  const pins = new Array(TOTAL_PINS).fill(false);
  if (!Array.isArray(ranges)) return pins;

  for (const range of ranges) {
    if (!Array.isArray(range) || range.length < 4) continue;
    const [sh, sm, eh, em] = range.map(Number);
    const startIdx = Math.floor((sh * 60 + sm) / MINUTES_PER_PIN);
    const endIdx = Math.floor((eh * 60 + em) / MINUTES_PER_PIN);

    if (startIdx < endIdx) {
      for (let i = startIdx; i < endIdx; i++) {
        if (i >= 0 && i < TOTAL_PINS) pins[i] = true;
      }
    } else if (startIdx > endIdx) {
      // Bereich über Mitternacht
      for (let i = startIdx; i < TOTAL_PINS; i++) {
        if (i >= 0 && i < TOTAL_PINS) pins[i] = true;
      }
      for (let i = 0; i < endIdx; i++) {
        if (i >= 0 && i < TOTAL_PINS) pins[i] = true;
      }
    }
  }

  return pins;
}

/**
 * Normalisiert und validiert ein Pin-Array der Länge 48.
 */
function normalizePins(pins) {
  if (!Array.isArray(pins) || pins.length !== TOTAL_PINS) {
    return null;
  }
  return pins.map(Boolean);
}

/**
 * Extrahiert zusammenhängende aktive Zeitblöcke für die lesbare Anzeige.
 * Fasst Blöcke über Mitternacht (Ende 24:00 + Start 00:00) sinnvoll zusammen.
 */
function extractTimeBlocks(pins) {
  const normalized = normalizePins(pins);
  if (!normalized) return [];

  const allOn = normalized.every(Boolean);
  if (allOn) {
    return [{ startMin: 0, endMin: 1440, wrapsMidnight: false }];
  }

  const allOff = normalized.every((v) => !v);
  if (allOff) {
    return [];
  }

  const blocks = [];
  let start = null;
  for (let i = 0; i < TOTAL_PINS; i++) {
    if (normalized[i] && start === null) {
      start = i * MINUTES_PER_PIN;
    } else if (!normalized[i] && start !== null) {
      blocks.push({ startMin: start, endMin: i * MINUTES_PER_PIN, wrapsMidnight: false });
      start = null;
    }
  }
  if (start !== null) {
    blocks.push({ startMin: start, endMin: 1440, wrapsMidnight: false });
  }

  // Über Mitternacht verbundene Blöcke zusammenführen (z. B. 22:00–24:00 & 00:00–02:00 -> 22:00–02:00)
  if (
    blocks.length >= 2 &&
    blocks[0].startMin === 0 &&
    blocks[blocks.length - 1].endMin === 1440
  ) {
    const first = blocks.shift();
    const last = blocks.pop();
    blocks.push({
      startMin: last.startMin,
      endMin: first.endMin,
      wrapsMidnight: true,
    });
  }

  return blocks;
}

/**
 * Ermittelt alle Schaltübergänge im 24h-Kreis (zyklisch über Mitternacht).
 * Gibt [{ minutes, hour, minute, on }] zurück.
 */
function extractTransitions(pins) {
  const normalized = normalizePins(pins);
  if (!normalized) return [];

  const allOn = normalized.every(Boolean);
  if (allOn) {
    // Dauerhaft EIN: Sicherheits-Job um 00:00 Uhr -> EIN (keine Ausschalt-Transition)
    return [{ minutes: 0, hour: 0, minute: 0, on: true }];
  }

  const allOff = normalized.every((v) => !v);
  if (allOff) {
    return [];
  }

  const transitions = [];
  for (let i = 0; i < TOTAL_PINS; i++) {
    const prev = normalized[(i + TOTAL_PINS - 1) % TOTAL_PINS];
    const curr = normalized[i];
    if (curr !== prev) {
      const totalMin = i * MINUTES_PER_PIN;
      transitions.push({
        minutes: totalMin,
        hour: Math.floor(totalMin / 60),
        minute: totalMin % 60,
        on: curr,
      });
    }
  }
  return transitions;
}

/**
 * Erstellt die Shelly Gen2/Gen3 JSON-RPC-Befehlsliste:
 * 1. Schedule.DeleteAll
 * 2. Für jeden Schaltübergang ein Schedule.Create mit Switch.Set
 */
function buildScheduleRpc(pins, switchId = 0) {
  const transitions = extractTransitions(pins);
  const commands = [
    {
      id: 1,
      method: 'Schedule.DeleteAll',
      params: {},
    },
  ];

  let nextId = 2;
  for (const t of transitions) {
    commands.push({
      id: nextId++,
      method: 'Schedule.Create',
      params: {
        enable: true,
        timespec: `0 ${t.minute} ${t.hour} * * ${ALL_DAYS}`,
        calls: [
          {
            method: 'Switch.Set',
            params: {
              id: switchId,
              on: t.on,
            },
          },
        ],
      },
    });
  }

  return {
    commands,
    transitions,
    jobCount: transitions.length,
    exceedsShellyLimit: transitions.length > MAX_SHELLY_SCHEDULE_JOBS,
  };
}

/**
 * Gibt den aktuellen 30-Minuten-Slot-Index (0..47) für ein Date-Objekt zurück.
 */
function getCurrentSlotIndex(date = new Date()) {
  const minutes = date.getHours() * 60 + date.getMinutes();
  return Math.floor(minutes / MINUTES_PER_PIN) % TOTAL_PINS;
}

module.exports = {
  TOTAL_PINS,
  MINUTES_PER_PIN,
  MAX_SHELLY_SCHEDULE_JOBS,
  createScheduleArray,
  normalizePins,
  extractTimeBlocks,
  extractTransitions,
  buildScheduleRpc,
  getCurrentSlotIndex,
};
