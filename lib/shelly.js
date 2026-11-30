'use strict';

const { buildScheduleRpc, MAX_SHELLY_SCHEDULE_JOBS } = require('./schedule');

/**
 * Sendet einen JSON-RPC-Request an einen Shelly Gen2/Gen3.
 */
async function sendShellyRpc(ip, payload, timeoutMs = 3000) {
  const baseUrl = ip.startsWith('http://') || ip.startsWith('https://') ? ip : `http://${ip}`;
  const res = await fetch(`${baseUrl}/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} von Shelly (${ip})`);
  }

  const data = await res.json();
  if (data && data.error) {
    const msg = data.error.message || JSON.stringify(data.error);
    throw new Error(`Shelly RPC-Fehler: ${msg}`);
  }
  return data;
}

/**
 * Schaltet ein Shelly-Relais sofort um (unterstützt Gen2/Gen3 RPC und Gen1 REST).
 */
async function setShellySwitch(device, on, timeoutMs = 3000) {
  const switchId = Number.isInteger(device.switchId) ? device.switchId : 0;
  const targetOn = Boolean(on);

  if (device.generation === 1) {
    const baseUrl =
      device.ip.startsWith('http://') || device.ip.startsWith('https://')
        ? device.ip
        : `http://${device.ip}`;
    const turn = targetOn ? 'on' : 'off';
    const res = await fetch(`${baseUrl}/relay/${switchId}?turn=${turn}`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} von Shelly Gen1 (${device.ip})`);
    }
    return res.json();
  }

  return sendShellyRpc(
    device.ip,
    {
      id: 1,
      method: 'Switch.Set',
      params: { id: switchId, on: targetOn },
    },
    timeoutMs
  );
}

/**
 * Fragt den aktuellen Schaltzustand eines Shellys ab.
 * Gibt { reachable: true, isOn: boolean } oder { reachable: false } zurück.
 */
async function getShellySwitchStatus(device, timeoutMs = 2000) {
  const switchId = Number.isInteger(device.switchId) ? device.switchId : 0;
  try {
    if (device.generation === 1) {
      const baseUrl =
        device.ip.startsWith('http://') || device.ip.startsWith('https://')
          ? device.ip
          : `http://${device.ip}`;
      const res = await fetch(`${baseUrl}/relay/${switchId}`, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return { reachable: false };
      const data = await res.json();
      if (typeof data.ison === 'boolean') {
        return { reachable: true, isOn: data.ison };
      }
      return { reachable: false };
    }

    const data = await sendShellyRpc(
      device.ip,
      {
        id: 1,
        method: 'Switch.GetStatus',
        params: { id: switchId },
      },
      timeoutMs
    );
    const output = data && data.result ? data.result.output : data && data.output;
    if (typeof output === 'boolean') {
      return { reachable: true, isOn: output };
    }
    return { reachable: true, isOn: null };
  } catch {
    return { reachable: false };
  }
}

/**
 * Überträgt den 48-Pin-Zeitplan auf den internen Speicher eines Shelly Gen2/Gen3.
 * Bei Gen1 wird der Zeitplan nur lokal gespeichert und über den 30-Minuten-Fallback-Loop geschaltet.
 */
async function syncShellySchedule(device, pins, timeoutMs = 3000) {
  const switchId = Number.isInteger(device.switchId) ? device.switchId : 0;
  const compiled = buildScheduleRpc(pins, switchId);

  if (device.generation === 1) {
    return {
      synced: true,
      mode: 'gen1_fallback',
      jobCount: compiled.jobCount,
      commands: compiled.commands,
      results: [],
      warning:
        'Shelly Gen1 wird automatisch über den 30-Minuten-Zeitgeber des lokalen Servers geschaltet.',
    };
  }

  if (compiled.exceedsShellyLimit) {
    return {
      synced: false,
      mode: 'limit_exceeded',
      jobCount: compiled.jobCount,
      commands: compiled.commands,
      results: [],
      error: `Zu viele einzelne Schaltwechsel (${compiled.jobCount}). Ein Shelly unterstützt maximal ${MAX_SHELLY_SCHEDULE_JOBS} Schaltpunkte pro Tag (10 Zeitblöcke).`,
    };
  }

  const results = [];
  for (const cmd of compiled.commands) {
    try {
      const response = await sendShellyRpc(device.ip, cmd, timeoutMs);
      results.push({ id: cmd.id, method: cmd.method, ok: true, response });
    } catch (err) {
      results.push({ id: cmd.id, method: cmd.method, ok: false, error: err.message });
      return {
        synced: false,
        mode: 'offline',
        jobCount: compiled.jobCount,
        commands: compiled.commands,
        results,
        error: err.message,
      };
    }
  }

  return {
    synced: true,
    mode: 'rpc',
    jobCount: compiled.jobCount,
    commands: compiled.commands,
    results,
  };
}

module.exports = {
  sendShellyRpc,
  setShellySwitch,
  getShellySwitchStatus,
  syncShellySchedule,
};
