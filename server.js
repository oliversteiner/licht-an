'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createStore } = require('./lib/store');
const { normalizePins, getCurrentSlotIndex } = require('./lib/schedule');
const {
  setShellySwitch,
  getShellySwitchStatus,
  syncShellySchedule,
} = require('./lib/shelly');
const {
  getLocalSubnets,
  probeShellyIp,
  discoverShellyDevices,
} = require('./lib/discovery');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  let raw = '';
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const err = new Error('Anfrage ist zu groß.');
      err.statusCode = 413;
      throw err;
    }
    raw += chunk.toString('utf8');
  }
  if (!raw.trim()) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Ungültiges JSON im Request-Body.');
    err.statusCode = 400;
    throw err;
  }
}

function serveStaticFile(res, publicDir, requestPathname) {
  let relPath = requestPathname.replace(/^\/+/, '');
  if (requestPathname === '/') {
    relPath = 'index.html';
  } else if (requestPathname === '/admin' || requestPathname === '/admin/') {
    relPath = 'admin.html';
  }
  const resolvedPublic = path.resolve(publicDir);
  const targetPath = path.resolve(resolvedPublic, relPath);

  // Path-Traversal-Schutz
  if (targetPath !== resolvedPublic && !targetPath.startsWith(resolvedPublic + path.sep)) {
    sendJson(res, 403, { error: 'Zugriff verweigert' });
    return;
  }

  if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
    sendJson(res, 404, { error: 'Nicht gefunden' });
    return;
  }

  const ext = path.extname(targetPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
  fs.createReadStream(targetPath).pipe(res);
}

/**
 * Erzeugt Server-Instanz + Hintergrund-Timer (testbar und wiederverwendbar).
 */
function createAppServer(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const configPath = options.configPath || path.join(rootDir, 'config.json');
  const dataPath = options.dataPath || path.join(rootDir, 'schedules.json');
  const publicDir = options.publicDir || path.join(rootDir, 'public');
  const enableTimers = options.enableTimers !== false;
  const logger = options.logger || console;

  const store = createStore({ configPath, dataPath });
  const config = store.config;

  // Initiale schedules.json sicherstellen
  store.load();

  let lastFallbackKey = null;

  /**
   * 30-Minuten-Fallback-Scheduler:
   * Prüft zur vollen und halben Stunde, ob der Shelly-Zustand zum aktuellen Pin passt.
   */
  async function runFallbackTick(now = new Date()) {
    if (now.getMinutes() % 30 !== 0) return { ran: false };
    const slotKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
    if (slotKey === lastFallbackKey) return { ran: false };
    lastFallbackKey = slotKey;

    const slot = getCurrentSlotIndex(now);
    const state = store.load();
    let changed = false;

    await Promise.all(
      state.devices.map(async (dev) => {
        if (!dev.ip) return;
        const targetOn = Boolean(dev.pins[slot]);
        try {
          await setShellySwitch(dev, targetOn, config.shellyTimeoutMs);
          if (dev.isOnNow !== targetOn || dev.reachable !== true) {
            dev.isOnNow = targetOn;
            dev.reachable = true;
            changed = true;
          }
        } catch {
          if (dev.reachable !== false) {
            dev.reachable = false;
            changed = true;
          }
        }
      })
    );

    if (changed) {
      store.save(state);
    }
    return { ran: true, slot };
  }

  /**
   * Hintergrund-Statusabfrage: aktualisiert echten Relais-Status (isOnNow) von erreichbaren Shellys.
   */
  async function pollDeviceStatuses() {
    const state = store.load();
    let changed = false;

    await Promise.all(
      state.devices.map(async (dev) => {
        if (!dev.ip) return;
        const status = await getShellySwitchStatus(dev, Math.min(config.shellyTimeoutMs, 2000));
        if (status.reachable) {
          if (dev.reachable !== true) {
            dev.reachable = true;
            changed = true;
          }
          if (typeof status.isOn === 'boolean' && dev.isOnNow !== status.isOn) {
            dev.isOnNow = status.isOn;
            changed = true;
          }
        } else if (dev.reachable !== false) {
          dev.reachable = false;
          changed = true;
        }
      })
    );

    if (changed) {
      store.save(state);
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const hostHeader = req.headers.host || 'localhost';
      const url = new URL(req.url, `http://${hostHeader}`);

      // Healthcheck
      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(res, 200, { status: 'ok', time: new Date().toISOString() });
        return;
      }

      // Aktuelle Geräteliste, Theme & Zeitpläne liefern
      if (req.method === 'GET' && url.pathname === '/api/schedules') {
        const state = store.load();
        sendJson(res, 200, {
          ...state,
          theme: store.config.theme,
        });
        return;
      }

      // Admin: Aktuelle Konfiguration, Theme & erkannte lokale Subnetze liefern
      if (req.method === 'GET' && url.pathname === '/api/admin/config') {
        const state = store.load();
        sendJson(res, 200, {
          theme: store.config.theme,
          devices: state.devices,
          detectedSubnets: getLocalSubnets(),
        });
        return;
      }

      // Admin: Vollständige Sicherung (Geräte + Zeitpläne) als JSON exportieren
      if (req.method === 'GET' && url.pathname === '/api/admin/export') {
        const backup = store.exportBackup();
        const dateStamp = new Date().toISOString().slice(0, 10);
        const body = JSON.stringify(backup, null, 2) + '\n';
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="licht-an-backup-${dateStamp}.json"`,
          'Cache-Control': 'no-store',
        });
        res.end(body);
        return;
      }

      // Admin: JSON-Datei (Backup, config.json oder schedules.json) importieren
      if (req.method === 'POST' && url.pathname === '/api/admin/import') {
        const body = await readJsonBody(req);
        try {
          const nextState = store.importBackup(body);
          sendJson(res, 200, {
            status: 'ok',
            importedCount: nextState.devices.length,
            devices: nextState.devices,
          });
        } catch (validationErr) {
          sendJson(res, 400, { error: validationErr.message });
        }
        return;
      }

      // Admin: Geräteliste (Namen, IPs, Generation, Standardzeiten, Reihenfolge) & Theme speichern
      if (
        (req.method === 'POST' || req.method === 'PUT') &&
        url.pathname === '/api/admin/devices'
      ) {
        const body = await readJsonBody(req);
        try {
          const nextState = store.updateDevices(body.devices, {
            theme: body.theme,
          });
          sendJson(res, 200, {
            status: 'ok',
            theme: store.config.theme,
            devices: nextState.devices,
          });
        } catch (validationErr) {
          sendJson(res, 400, { error: validationErr.message });
        }
        return;
      }

      // Admin: Shelly-Geräte im lokalen WLAN suchen (mDNS + /24 Subnetz-Scan)
      if (req.method === 'POST' && url.pathname === '/api/admin/discover') {
        const body = await readJsonBody(req);
        const state = store.load();
        const extraIps = state.devices.map((d) => d.ip).filter(Boolean);

        const discovery = await discoverShellyDevices({
          subnet: typeof body.subnet === 'string' ? body.subnet : undefined,
          timeoutMs: Number(body.timeoutMs) || 450,
          targets: Array.isArray(body.targets) ? body.targets : undefined,
          enableMdns: body.enableMdns !== false,
          extraIps,
        });

        const byIp = new Map(state.devices.map((d) => [d.ip, d]));
        const annotated = discovery.devices.map((found) => {
          const configured = byIp.get(found.ip) || null;
          return {
            ...found,
            alreadyConfigured: Boolean(configured),
            configuredDeviceId: configured ? configured.id : null,
            configuredName: configured ? configured.name : null,
          };
        });

        sendJson(res, 200, {
          status: 'ok',
          devices: annotated,
          scannedSubnet: discovery.scannedSubnet,
          detectedSubnets: discovery.detectedSubnets || getLocalSubnets(),
          durationMs: discovery.durationMs,
        });
        return;
      }

      // Admin: Einzelne IP-Adresse gezielt abfragen (Modell & Generation erkennen)
      if (req.method === 'POST' && url.pathname === '/api/admin/probe') {
        const body = await readJsonBody(req);
        const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
        if (!ip) {
          sendJson(res, 400, { error: 'Bitte eine IP-Adresse angeben.' });
          return;
        }
        const info = await probeShellyIp(ip, Math.min(store.config.shellyTimeoutMs, 2500));
        if (!info) {
          sendJson(res, 200, {
            reachable: false,
            error: `Unter ${ip} wurde kein Shelly-Gerät gefunden.`,
          });
          return;
        }
        sendJson(res, 200, {
          reachable: true,
          device: info,
        });
        return;
      }

      // Admin: Verbindungstest & Blink-Identifikation eines Geräts
      if (req.method === 'POST' && url.pathname === '/api/admin/test-device') {
        const body = await readJsonBody(req);
        const ip = typeof body.ip === 'string' ? body.ip.trim() : '';
        if (!ip) {
          sendJson(res, 400, { error: 'Bitte eine IP-Adresse angeben.' });
          return;
        }
        const testDevice = {
          ip,
          generation: Number(body.generation) === 1 ? 1 : 2,
          switchId:
            Number.isInteger(Number(body.switchId)) && Number(body.switchId) >= 0
              ? Number(body.switchId)
              : 0,
        };
        const action = typeof body.action === 'string' ? body.action : 'status';
        const timeoutMs = Math.min(store.config.shellyTimeoutMs, 2500);

        if (action === 'blink') {
          const before = await getShellySwitchStatus(testDevice, timeoutMs);
          if (!before.reachable) {
            sendJson(res, 502, {
              reachable: false,
              error: `Gerät (${ip}) ist nicht erreichbar.`,
            });
            return;
          }
          const originalOn = Boolean(before.isOn);
          const blinkDurationMs = Math.min(Math.max(Number(body.blinkMs) || 1500, 150), 3000);
          try {
            await setShellySwitch(testDevice, !originalOn, timeoutMs);
            await new Promise((resolve) => setTimeout(resolve, blinkDurationMs));
            await setShellySwitch(testDevice, originalOn, timeoutMs);
            sendJson(res, 200, {
              reachable: true,
              action: 'blink',
              isOn: originalOn,
            });
          } catch (err) {
            sendJson(res, 502, {
              reachable: false,
              error: `Blink-Test fehlgeschlagen: ${err.message}`,
            });
          }
          return;
        }

        const [info, status] = await Promise.all([
          probeShellyIp(ip, timeoutMs),
          getShellySwitchStatus(testDevice, timeoutMs),
        ]);

        if (!status.reachable && !info) {
          sendJson(res, 502, {
            reachable: false,
            error: `Gerät (${ip}) antwortet nicht.`,
          });
          return;
        }

        sendJson(res, 200, {
          reachable: true,
          action: 'status',
          isOn: status.isOn,
          info,
        });
        return;
      }

      // Zeitplan speichern & per RPC an Shelly übertragen
      if (req.method === 'POST' && url.pathname === '/api/sync') {
        const body = await readJsonBody(req);
        const deviceId = Number(body.deviceId);
        const normalizedPins = normalizePins(body.pins);

        const state = store.load();
        const dev = state.devices.find((d) => d.id === deviceId);
        if (!dev || !normalizedPins) {
          sendJson(res, 400, {
            error: 'Ungültige Gerätedaten oder Pin-Array (48 Werte erwartet).',
          });
          return;
        }

        dev.pins = normalizedPins;
        dev.lastSyncAt = new Date().toISOString();

        const syncResult = await syncShellySchedule(dev, dev.pins, config.shellyTimeoutMs);
        if (syncResult.mode === 'rpc') {
          dev.reachable = true;
        } else if (syncResult.mode === 'offline') {
          dev.reachable = false;
        }

        store.save(state);

        const status = syncResult.synced
          ? 'ok'
          : syncResult.mode === 'limit_exceeded'
            ? 'limit_exceeded'
            : 'saved_offline';

        sendJson(res, 200, {
          status,
          synced: syncResult.synced,
          mode: syncResult.mode,
          jobCount: syncResult.jobCount,
          device: dev,
          results: syncResult.results,
          warning: syncResult.warning || null,
          error: syncResult.error || null,
        });
        return;
      }

      // Sofort-Schaltung (Manueller Kippschalter)
      if (req.method === 'POST' && url.pathname === '/api/toggle') {
        const body = await readJsonBody(req);
        const deviceId = Number(body.deviceId);
        const state = store.load();
        const dev = state.devices.find((d) => d.id === deviceId);

        if (!dev) {
          sendJson(res, 404, { error: 'Gerät nicht gefunden.' });
          return;
        }

        const targetOn = typeof body.on === 'boolean' ? body.on : !dev.isOnNow;

        try {
          const rpcRes = await setShellySwitch(dev, targetOn, config.shellyTimeoutMs);
          dev.isOnNow = targetOn;
          dev.reachable = true;
          store.save(state);
          sendJson(res, 200, {
            status: 'ok',
            synced: true,
            isOnNow: dev.isOnNow,
            device: dev,
            rpcRes,
          });
        } catch (err) {
          dev.reachable = false;
          store.save(state);
          sendJson(res, 502, {
            status: 'saved_offline',
            synced: false,
            isOnNow: dev.isOnNow,
            device: dev,
            error: err.message,
          });
        }
        return;
      }

      // Statische Frontend-Dateien
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        serveStaticFile(res, publicDir, url.pathname);
        return;
      }

      sendJson(res, 404, { error: 'Endpunkt nicht gefunden.' });
    } catch (err) {
      const code = err.statusCode || 500;
      if (code >= 500 && logger && typeof logger.error === 'function') {
        logger.error('[Server-Fehler]', err);
      }
      sendJson(res, code, { error: err.message || 'Interner Serverfehler' });
    }
  });

  const timers = [];

  if (enableTimers) {
    if (config.fallbackScheduler) {
      const fallbackTimer = setInterval(() => {
        runFallbackTick(new Date()).catch((err) => {
          if (logger && typeof logger.error === 'function') {
            logger.error('[Fallback-Scheduler]', err.message);
          }
        });
      }, 30 * 1000);
      fallbackTimer.unref();
      timers.push(fallbackTimer);
    }

    if (config.statusPollIntervalSec > 0) {
      // Einmal kurz nach Start und dann zyklisch den echten Shelly-Zustand prüfen
      const initialPoll = setTimeout(() => {
        pollDeviceStatuses().catch(() => {});
      }, 1500);
      initialPoll.unref();
      timers.push(initialPoll);

      const pollTimer = setInterval(() => {
        pollDeviceStatuses().catch(() => {});
      }, config.statusPollIntervalSec * 1000);
      pollTimer.unref();
      timers.push(pollTimer);
    }
  }

  function stopTimers() {
    for (const t of timers) {
      clearInterval(t);
      clearTimeout(t);
    }
    timers.length = 0;
  }

  return {
    server,
    store,
    config,
    runFallbackTick,
    pollDeviceStatuses,
    stopTimers,
  };
}

if (require.main === module) {
  const app = createAppServer();
  const port = Number(process.env.PORT) || app.config.port || 3000;
  const host = process.env.HOST || app.config.host || '0.0.0.0';

  app.server.listen(port, host, () => {
    console.log(`Shelly 24h-Zeitschaltuhr läuft auf http://localhost:${port}`);
    console.log(`Netzwerk-Zugriff: http://${host}:${port} (${app.config.devices.length} Geräte konfiguriert)`);
  });

  const shutdown = () => {
    app.stopTimers();
    app.server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createAppServer,
};
