'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createScheduleArray,
  extractTimeBlocks,
  extractTransitions,
  buildScheduleRpc,
} = require('../lib/schedule');
const { createAppServer } = require('../server');

// ============================================================================
// 1. Unit-Tests: Zeitplan-Komprimierung & Shelly-RPC-Compiler
// ============================================================================

test('createScheduleArray und extractTimeBlocks für normale Blöcke', () => {
  const pins = createScheduleArray([
    [6, 30, 8, 30],
    [16, 30, 23, 0],
  ]);
  assert.equal(pins.length, 48);
  assert.equal(pins[12], false); // 06:00
  assert.equal(pins[13], true);  // 06:30
  assert.equal(pins[16], true);  // 08:00
  assert.equal(pins[17], false); // 08:30
  assert.equal(pins[33], true);  // 16:30
  assert.equal(pins[45], true);  // 22:30
  assert.equal(pins[46], false); // 23:00

  const blocks = extractTimeBlocks(pins);
  assert.deepEqual(blocks, [
    { startMin: 390, endMin: 510, wrapsMidnight: false },
    { startMin: 990, endMin: 1380, wrapsMidnight: false },
  ]);

  const compiled = buildScheduleRpc(pins);
  assert.equal(compiled.jobCount, 4);
  assert.equal(compiled.exceedsShellyLimit, false);
  assert.equal(compiled.commands[0].method, 'Schedule.DeleteAll');
  assert.equal(compiled.commands[1].params.timespec, '0 30 6 * * SUN,MON,TUE,WED,THU,FRI,SAT');
  assert.equal(compiled.commands[1].params.calls[0].params.on, true);
  assert.equal(compiled.commands[2].params.timespec, '0 30 8 * * SUN,MON,TUE,WED,THU,FRI,SAT');
  assert.equal(compiled.commands[2].params.calls[0].params.on, false);
  assert.equal(compiled.commands[3].params.timespec, '0 30 16 * * SUN,MON,TUE,WED,THU,FRI,SAT');
  assert.equal(compiled.commands[3].params.calls[0].params.on, true);
  assert.equal(compiled.commands[4].params.timespec, '0 0 23 * * SUN,MON,TUE,WED,THU,FRI,SAT');
  assert.equal(compiled.commands[4].params.calls[0].params.on, false);
});

test('Zyklische Blöcke über Mitternacht (22:00 – 02:00) erzeugen keinen Mitternachts-Konflikt', () => {
  const pins = createScheduleArray([[22, 0, 2, 0]]);
  assert.equal(pins[43], false); // 21:30
  assert.equal(pins[44], true);  // 22:00
  assert.equal(pins[47], true);  // 23:30
  assert.equal(pins[0], true);   // 00:00
  assert.equal(pins[3], true);   // 01:30
  assert.equal(pins[4], false);  // 02:00

  const blocks = extractTimeBlocks(pins);
  assert.deepEqual(blocks, [{ startMin: 1320, endMin: 120, wrapsMidnight: true }]);

  const transitions = extractTransitions(pins);
  assert.equal(transitions.length, 2);
  assert.deepEqual(transitions[0], { minutes: 120, hour: 2, minute: 0, on: false });
  assert.deepEqual(transitions[1], { minutes: 1320, hour: 22, minute: 0, on: true });
});

test('Dauerhaft AUS und Dauerhaft EIN (Sonderfälle)', () => {
  const allOff = new Array(48).fill(false);
  const offCompiled = buildScheduleRpc(allOff);
  assert.equal(offCompiled.jobCount, 0);
  assert.equal(offCompiled.commands.length, 1);
  assert.equal(offCompiled.commands[0].method, 'Schedule.DeleteAll');

  const allOn = new Array(48).fill(true);
  const onCompiled = buildScheduleRpc(allOn);
  assert.equal(onCompiled.jobCount, 1);
  assert.equal(onCompiled.commands.length, 2);
  assert.equal(onCompiled.commands[1].params.timespec, '0 0 0 * * SUN,MON,TUE,WED,THU,FRI,SAT');
  assert.equal(onCompiled.commands[1].params.calls[0].params.on, true);
});

test('Erkennt Überschreitung des Shelly-20-Job-Limits', () => {
  // 11 separate 30-Minuten-Blöcke = 22 Schaltübergänge (> 20)
  const pins = new Array(48).fill(false);
  for (let i = 0; i < 22; i += 2) {
    pins[i] = true;
  }
  const compiled = buildScheduleRpc(pins);
  assert.equal(compiled.jobCount, 22);
  assert.equal(compiled.exceedsShellyLimit, true);
});

// ============================================================================
// 2. Integrations-Tests: HTTP-Server, REST-API, Mock-Shelly Gen2 & Gen1
// ============================================================================

async function startMockServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    hostPort: `127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('End-to-End API mit Mock-Shelly Gen2, Gen1 und Offline-Gerät', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'licht-an-test-'));
  const gen2Log = [];
  const gen1Log = [];
  let gen2SwitchState = false;

  const mockGen2 = await startMockServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/shelly') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          name: 'Shelly Wohnzimmer',
          id: 'shellyplusplugs-aabbcc112233',
          mac: 'AABBCC112233',
          model: 'SNPL-00112EU',
          gen: 2,
          fw_id: '20250101-test',
          app: 'PlusPlugS',
        })
      );
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    gen2Log.push(body);

    if (body.method === 'Switch.Set') {
      gen2SwitchState = Boolean(body.params.on);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: body.id, result: { was_on: !gen2SwitchState } }));
      return;
    }
    if (body.method === 'Switch.GetStatus') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: body.id, result: { id: 0, output: gen2SwitchState } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: body.id, result: { id: body.id } }));
  });

  const mockGen1 = await startMockServer((req, res) => {
    if (req.method === 'GET' && req.url === '/shelly') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          type: 'SHPLG-S',
          mac: 'DDEEFF445566',
          auth: false,
          fw: '20230913-gen1',
        })
      );
      return;
    }
    gen1Log.push(req.url);
    const turnOn = req.url.includes('turn=on');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ison: turnOn }));
  });

  const configPath = path.join(tmpDir, 'config.json');
  const dataPath = path.join(tmpDir, 'schedules.json');

  fs.writeFileSync(
    configPath,
    JSON.stringify(
      {
        port: 0,
        host: '127.0.0.1',
        fallbackScheduler: true,
        statusPollIntervalSec: 0,
        shellyTimeoutMs: 500,
        devices: [
          {
            id: 0,
            name: 'Wohnzimmerfenster',
            ip: mockGen2.hostPort,
            generation: 2,
            switchId: 0,
            defaultRanges: [[16, 30, 23, 0]],
          },
          {
            id: 1,
            name: 'Balkon Gen1',
            ip: mockGen1.hostPort,
            generation: 1,
            switchId: 0,
            defaultRanges: [[17, 0, 22, 0]],
          },
          {
            id: 2,
            name: 'Offline Stecker',
            ip: '127.0.0.1:1',
            generation: 2,
            switchId: 0,
            defaultRanges: [],
          },
        ],
      },
      null,
      2
    )
  );

  const app = createAppServer({
    configPath,
    dataPath,
    publicDir: path.join(__dirname, '..', 'public'),
    enableTimers: false,
    logger: { error: () => {} },
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. GET / liefert HTML aus, Manifest & Apple-Icon erreichbar
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Zeitschaltuhr/);
    assert.match(html, /apple-touch-icon/);

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type') || '', /application\/manifest\+json/);
    const manifest = await manifestRes.json();
    assert.equal(manifest.short_name, 'Licht an');

    const iconRes = await fetch(`${baseUrl}/icons/apple-touch-icon.png`);
    assert.equal(iconRes.status, 200);
    assert.match(iconRes.headers.get('content-type') || '', /image\/png/);

    // 2. GET /api/schedules liefert initialisierte 3 Geräte
    const schedRes = await fetch(`${baseUrl}/api/schedules`);
    assert.equal(schedRes.status, 200);
    const schedData = await schedRes.json();
    assert.equal(schedData.devices.length, 3);
    assert.equal(schedData.devices[0].pins.length, 48);

    // 3. POST /api/sync auf Shelly Gen2 überträgt DeleteAll + Schedule.Create
    const newPins = createScheduleArray([
      [6, 30, 8, 0],
      [17, 0, 22, 30],
    ]);
    const syncRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 0, pins: newPins }),
    });
    assert.equal(syncRes.status, 200);
    const syncBody = await syncRes.json();
    assert.equal(syncBody.status, 'ok');
    assert.equal(syncBody.synced, true);
    assert.equal(syncBody.jobCount, 4);
    assert.equal(gen2Log[0].method, 'Schedule.DeleteAll');
    assert.equal(gen2Log.filter((c) => c.method === 'Schedule.Create').length, 4);

    // Persistenz in schedules.json prüfen
    const persisted = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
    assert.deepEqual(persisted.devices[0].pins, newPins);

    // 4. POST /api/toggle auf Gen2 schaltet Relais sofort
    const toggleRes = await fetch(`${baseUrl}/api/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 0, on: true }),
    });
    assert.equal(toggleRes.status, 200);
    const toggleBody = await toggleRes.json();
    assert.equal(toggleBody.status, 'ok');
    assert.equal(toggleBody.isOnNow, true);
    assert.equal(gen2SwitchState, true);

    // 5. POST /api/toggle auf Gen1 nutzt /relay/0?turn=on
    const toggleGen1Res = await fetch(`${baseUrl}/api/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 1, on: true }),
    });
    assert.equal(toggleGen1Res.status, 200);
    assert.ok(gen1Log.includes('/relay/0?turn=on'));

    // 6. POST /api/sync auf Offline-Gerät speichert lokal und meldet saved_offline
    const offlinePins = createScheduleArray([[18, 0, 21, 0]]);
    const offSyncRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 2, pins: offlinePins }),
    });
    assert.equal(offSyncRes.status, 200);
    const offSyncBody = await offSyncRes.json();
    assert.equal(offSyncBody.status, 'saved_offline');
    assert.equal(offSyncBody.synced, false);

    // 6b. POST /api/toggle auf Offline-Gerät meldet 502 und verfälscht isOnNow nicht
    const offToggleRes = await fetch(`${baseUrl}/api/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 2, on: true }),
    });
    assert.equal(offToggleRes.status, 502);
    const offToggleBody = await offToggleRes.json();
    assert.equal(offToggleBody.status, 'saved_offline');
    assert.equal(offToggleBody.isOnNow, false);

    // 7. Ungültiges Pin-Array liefert 400
    const badRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 0, pins: [true, false] }),
    });
    assert.equal(badRes.status, 400);

    // 8. 30-Minuten-Fallback-Scheduler schaltet zur halben Stunde korrekt
    const tickDate = new Date(2026, 10, 30, 17, 30, 0); // 17:30 -> Gen2 ON, Gen1 ON
    const tickResult = await app.runFallbackTick(tickDate);
    assert.equal(tickResult.ran, true);
    assert.equal(tickResult.slot, 35);
    assert.ok(gen1Log.includes('/relay/0?turn=on'));

    // Doppelaufruf in derselben Minute wird dedupliziert
    const dupTick = await app.runFallbackTick(tickDate);
    assert.equal(dupTick.ran, false);

    // 9. Admin-Seite & Admin-API: GET /admin, Discovery, Probe, Blink-Test & Umbenennen
    const adminHtmlRes = await fetch(`${baseUrl}/admin`);
    assert.equal(adminHtmlRes.status, 200);
    assert.match(await adminHtmlRes.text(), /Geräte &amp; Namen verwalten/);

    const adminCfgRes = await fetch(`${baseUrl}/api/admin/config`);
    assert.equal(adminCfgRes.status, 200);
    const adminCfg = await adminCfgRes.json();
    assert.equal(adminCfg.devices.length, 3);

    // Discovery über gezielte Targets erkennt Gen2 und Gen1 korrekt
    const discRes = await fetch(`${baseUrl}/api/admin/discover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targets: [mockGen2.hostPort, mockGen1.hostPort, '127.0.0.1:1'],
        enableMdns: false,
        timeoutMs: 400,
      }),
    });
    assert.equal(discRes.status, 200);
    const discData = await discRes.json();
    assert.equal(discData.devices.length, 2);
    const foundGen2 = discData.devices.find((d) => d.ip === mockGen2.hostPort);
    const foundGen1 = discData.devices.find((d) => d.ip === mockGen1.hostPort);
    assert.equal(foundGen2.generation, 2);
    assert.equal(foundGen2.alreadyConfigured, true);
    assert.equal(foundGen1.generation, 1);

    // Einzel-Probe erkennt Modell
    const probeRes = await fetch(`${baseUrl}/api/admin/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: mockGen2.hostPort }),
    });
    assert.equal(probeRes.status, 200);
    const probeData = await probeRes.json();
    assert.equal(probeData.reachable, true);
    assert.equal(probeData.device.model, 'SNPL-00112EU');

    // Blink-Test schaltet kurz um und stellt Originalzustand wieder her
    const beforeBlink = gen2SwitchState;
    const blinkRes = await fetch(`${baseUrl}/api/admin/test-device`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ip: mockGen2.hostPort,
        generation: 2,
        switchId: 0,
        action: 'blink',
        blinkMs: 150,
      }),
    });
    assert.equal(blinkRes.status, 200);
    const blinkData = await blinkRes.json();
    assert.equal(blinkData.reachable, true);
    assert.equal(gen2SwitchState, beforeBlink);

    // Geräte umbenennen & neues Gerät anlegen -> speichert in config.json & schedules.json und behält Pins
    const updatedList = [
      {
        id: 0,
        name: 'Schwibbogen Wohnzimmer',
        ip: mockGen2.hostPort,
        generation: 2,
        switchId: 0,
        defaultRanges: [[6, 30, 8, 30], [16, 30, 23, 0]],
      },
      {
        id: 1,
        name: 'Lichterkette Balkon',
        ip: mockGen1.hostPort,
        generation: 1,
        switchId: 0,
        defaultRanges: [[17, 0, 22, 0]],
      },
      {
        id: 5,
        name: 'Stern Küche',
        ip: '192.168.1.150',
        generation: 2,
        switchId: 0,
        defaultRanges: [[16, 0, 21, 0]],
      },
    ];
    const saveAdminRes = await fetch(`${baseUrl}/api/admin/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'modern-light', devices: updatedList }),
    });
    assert.equal(saveAdminRes.status, 200);

    // Überprüfen: config.json und schedules.json aktualisiert, bestehende Pins von ID 0 erhalten
    const savedConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(savedConfig.theme, 'modern-light');
    assert.equal(savedConfig.devices[0].name, 'Schwibbogen Wohnzimmer');
    assert.equal(savedConfig.devices[2].name, 'Stern Küche');

    const afterSchedRes = await fetch(`${baseUrl}/api/schedules`);
    const afterSched = await afterSchedRes.json();
    assert.equal(afterSched.theme, 'modern-light');
    assert.equal(afterSched.devices[0].name, 'Schwibbogen Wohnzimmer');
    assert.deepEqual(afterSched.devices[0].pins, newPins);
    assert.equal(afterSched.devices.length, 3);
    assert.equal(afterSched.devices[2].name, 'Stern Küche');

    // Validierung: leerer Name liefert 400
    const badAdminRes = await fetch(`${baseUrl}/api/admin/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devices: [{ id: 0, name: '   ', ip: '192.168.1.10' }] }),
    });
    assert.equal(badAdminRes.status, 400);

    // 10. JSON Export & Import (inkl. 48-Pin-Zeitpläne & config.json-Format)
    const expRes = await fetch(`${baseUrl}/api/admin/export`);
    assert.equal(expRes.status, 200);
    assert.match(expRes.headers.get('content-disposition') || '', /attachment; filename="licht-an-backup-/);
    const exportedBackup = await expRes.json();
    assert.equal(exportedBackup.version, 1);
    assert.equal(exportedBackup.devices.length, 3);
    assert.deepEqual(exportedBackup.devices[0].pins, newPins);

    // Backup leicht anpassen und wieder importieren
    const customPins = createScheduleArray([[19, 0, 22, 0]]);
    exportedBackup.devices[0].name = 'Importiertes Fenster';
    exportedBackup.devices[0].pins = customPins;

    const impRes = await fetch(`${baseUrl}/api/admin/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(exportedBackup),
    });
    assert.equal(impRes.status, 200);
    const impBody = await impRes.json();
    assert.equal(impBody.status, 'ok');
    assert.equal(impBody.importedCount, 3);

    // Prüfen, dass Name + benutzerdefinierte Pins in config.json & schedules.json angekommen sind
    const cfgAfterImport = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(cfgAfterImport.devices[0].name, 'Importiertes Fenster');
    const schedAfterImport = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
    assert.equal(schedAfterImport.devices[0].name, 'Importiertes Fenster');
    assert.deepEqual(schedAfterImport.devices[0].pins, customPins);

    // Auch reines Geräte-Array ohne pins (config.json-Stil) funktioniert
    const rawImportRes = await fetch(`${baseUrl}/api/admin/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { id: 0, name: 'Nur Config', ip: '192.168.1.200', defaultRanges: [[18, 0, 20, 0]] },
      ]),
    });
    assert.equal(rawImportRes.status, 200);
    const rawImportBody = await rawImportRes.json();
    assert.equal(rawImportBody.devices.length, 1);
    assert.equal(rawImportBody.devices[0].pins[36], true); // 18:00
    assert.equal(rawImportBody.devices[0].pins[40], false); // 20:00

    // Ungültiges Import-JSON liefert 400
    const badImportRes = await fetch(`${baseUrl}/api/admin/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devices: [] }),
    });
    assert.equal(badImportRes.status, 400);
  } finally {
    app.stopTimers();
    await new Promise((resolve) => app.server.close(resolve));
    await mockGen2.close();
    await mockGen1.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
