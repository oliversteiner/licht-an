'use strict';

(() => {
  // Anwendungszustand
  let devices = [];
  let selectedTheme = 'modern-dark';
  let discoveredDevices = [];
  let isDirty = false;
  let isSaving = false;
  let isScanning = false;

  // DOM-Referenzen
  const subnetInput = document.getElementById('subnet-input');
  const discoverBtn = document.getElementById('discover-btn');
  const discoverBtnLabel = document.getElementById('discover-btn-label');
  const discoverStatus = document.getElementById('discover-status');
  const discoveredListEl = document.getElementById('discovered-list');
  const probeIpInput = document.getElementById('probe-ip-input');
  const probeIpBtn = document.getElementById('probe-ip-btn');
  const configuredListEl = document.getElementById('configured-devices-list');
  const addManualBtn = document.getElementById('add-manual-btn');
  const reloadConfigBtn = document.getElementById('reload-config-btn');
  const saveAdminBtn = document.getElementById('save-admin-btn');
  const saveAdminLabel = document.getElementById('save-admin-label');
  const unsavedPill = document.getElementById('admin-unsaved-pill');
  const feedbackBanner = document.getElementById('admin-feedback');
  const feedbackIcon = document.getElementById('admin-feedback-icon');
  const feedbackTitle = document.getElementById('admin-feedback-title');
  const feedbackDetail = document.getElementById('admin-feedback-detail');
  const exportJsonBtn = document.getElementById('export-json-btn');
  const importJsonBtn = document.getElementById('import-json-btn');
  const importJsonLabel = document.getElementById('import-json-label');
  const importJsonInput = document.getElementById('import-json-input');
  const themeRadios = document.querySelectorAll('input[name="app-theme"]');

  function syncThemeRadios() {
    themeRadios.forEach((radio) => {
      radio.checked = radio.value === selectedTheme;
    });
  }

  // =========================================================================
  // Hilfsfunktionen
  // =========================================================================

  function setDirty(flag) {
    isDirty = Boolean(flag);
    unsavedPill.classList.toggle('hidden', !isDirty);
    saveAdminBtn.classList.toggle('has-unsaved', isDirty);
  }

  function showFeedback(variant, title, detail, includeHomeLink = false) {
    feedbackBanner.classList.remove('hidden', 'is-warning', 'is-error');
    if (variant === 'warning') {
      feedbackBanner.classList.add('is-warning');
      feedbackIcon.textContent = '!';
    } else if (variant === 'error') {
      feedbackBanner.classList.add('is-error');
      feedbackIcon.textContent = '✕';
    } else {
      feedbackIcon.textContent = '✓';
    }
    feedbackTitle.textContent = title;
    feedbackDetail.textContent = detail;

    if (includeHomeLink) {
      const br = document.createElement('br');
      const link = document.createElement('a');
      link.href = '/';
      link.textContent = 'Jetzt auf der Zeitschaltuhr ansehen →';
      link.style.display = 'inline-block';
      link.style.marginTop = '4px';
      link.style.fontWeight = '800';
      link.style.color = 'inherit';
      link.style.textDecoration = 'underline';
      feedbackDetail.appendChild(br);
      feedbackDetail.appendChild(link);
    }
  }

  function hideFeedback() {
    feedbackBanner.classList.add('hidden');
  }

  function nextDeviceId() {
    const ids = new Set(devices.map((d) => Number(d.id)));
    let candidate = 0;
    while (ids.has(candidate)) candidate++;
    return candidate;
  }

  function buildTimeOptions(include24) {
    const opts = [];
    const maxSlot = include24 ? 48 : 47;
    for (let i = 0; i <= maxSlot; i++) {
      const totalMin = i * 30;
      const h = Math.floor(totalMin / 60);
      const m = totalMin % 60;
      opts.push({
        value: `${h}:${m}`,
        label: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} Uhr`,
        h,
        m,
      });
    }
    return opts;
  }

  const START_TIME_OPTIONS = buildTimeOptions(false);
  const END_TIME_OPTIONS = buildTimeOptions(true);

  function createTimeSelect(options, selectedH, selectedM, onChange) {
    const sel = document.createElement('select');
    sel.className = 'select-input time-select';
    const targetVal = `${selectedH}:${selectedM}`;
    for (const opt of options) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.value === targetVal) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => {
      const [h, m] = sel.value.split(':').map(Number);
      onChange(h, m);
    });
    return sel;
  }

  // =========================================================================
  // Laden & Speichern über Admin-API
  // =========================================================================

  async function loadAdminConfig() {
    try {
      const res = await fetch('/api/admin/config', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      devices = (data.devices || []).map((d) => ({
        id: d.id,
        name: d.name || '',
        ip: d.ip || '',
        generation: d.generation === 1 ? 1 : 2,
        switchId: Number.isInteger(d.switchId) ? d.switchId : 0,
        defaultRanges: Array.isArray(d.defaultRanges)
          ? d.defaultRanges.map((r) => [...r])
          : [],
        _testMsg: null,
        _testState: null,
      }));

      if (typeof data.theme === 'string') {
        selectedTheme = data.theme;
      }
      syncThemeRadios();

      if (!subnetInput.value && Array.isArray(data.detectedSubnets) && data.detectedSubnets.length > 0) {
        subnetInput.value = data.detectedSubnets[0];
      }

      setDirty(false);
      renderConfiguredDevices();
      renderDiscoveredDevices();
    } catch (err) {
      showFeedback(
        'error',
        'Konfiguration konnte nicht geladen werden',
        `Fehler beim Abruf vom Server (${err.message}).`
      );
    }
  }

  async function saveAdminDevices() {
    if (isSaving) return;

    // Lokale Vorprüfung
    for (let i = 0; i < devices.length; i++) {
      const d = devices[i];
      if (!d.name.trim()) {
        showFeedback('error', 'Name fehlt', `Bitte gib einen Namen für Gerät #${i + 1} ein.`);
        return;
      }
      if (!d.ip.trim()) {
        showFeedback('error', 'IP-Adresse fehlt', `Bitte gib die IP-Adresse für „${d.name}“ ein.`);
        return;
      }
    }

    isSaving = true;
    saveAdminBtn.disabled = true;
    saveAdminLabel.textContent = 'Wird gespeichert…';
    hideFeedback();

    try {
      const payload = devices.map((d) => ({
        id: d.id,
        name: d.name.trim(),
        ip: d.ip.trim(),
        generation: d.generation === 1 ? 1 : 2,
        switchId: Number.isInteger(d.switchId) ? d.switchId : 0,
        defaultRanges: d.defaultRanges,
      }));

      const res = await fetch('/api/admin/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: selectedTheme, devices: payload }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      if (typeof data.theme === 'string') {
        selectedTheme = data.theme;
        syncThemeRadios();
        // Lokalen Hell/Dunkel-Override zurücksetzen, damit die neue Admin-Auswahl sofort greift
        try {
          if (selectedTheme === 'classic') {
            localStorage.removeItem('licht-an-modern-variant');
          } else {
            localStorage.setItem('licht-an-modern-variant', selectedTheme);
          }
        } catch {
          // Ignorieren
        }
      }

      devices = (data.devices || []).map((d) => ({
        id: d.id,
        name: d.name,
        ip: d.ip,
        generation: d.generation === 1 ? 1 : 2,
        switchId: Number.isInteger(d.switchId) ? d.switchId : 0,
        defaultRanges: Array.isArray(d.defaultRanges)
          ? d.defaultRanges.map((r) => [...r])
          : [],
        _testMsg: null,
        _testState: null,
      }));

      setDirty(false);
      renderConfiguredDevices();
      renderDiscoveredDevices();

      showFeedback(
        'success',
        'Geräte und Namen dauerhaft gespeichert!',
        `${devices.length} Gerät(e) wurden in config.json und schedules.json übernommen.`,
        true
      );
    } catch (err) {
      showFeedback('error', 'Speichern fehlgeschlagen', err.message);
    } finally {
      isSaving = false;
      saveAdminBtn.disabled = false;
      saveAdminLabel.textContent = 'Änderungen speichern';
    }
  }

  // =========================================================================
  // WLAN-Suche & Einzel-IP-Prüfung
  // =========================================================================

  async function runNetworkDiscovery() {
    if (isScanning) return;
    isScanning = true;
    discoverBtn.disabled = true;
    discoverBtnLabel.textContent = 'Suche im WLAN läuft…';
    discoverStatus.classList.remove('hidden');
    discoverStatus.textContent = 'Durchsuche lokales Netzwerk per mDNS und HTTP (/shelly)… (ca. 3 Sekunden)';

    try {
      const res = await fetch('/api/admin/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subnet: subnetInput.value.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      discoveredDevices = Array.isArray(data.devices) ? data.devices : [];
      if (data.scannedSubnet && !subnetInput.value.trim()) {
        subnetInput.value = data.scannedSubnet;
      }

      const sec = ((data.durationMs || 0) / 1000).toFixed(1);
      if (discoveredDevices.length === 0) {
        discoverStatus.textContent = `Keine Shelly-Geräte im Subnetz ${data.scannedSubnet || '–'} gefunden (${sec} s). Prüfe, ob die Stecker im selben WLAN sind, oder gib eine IP direkt ein.`;
      } else {
        discoverStatus.textContent = `${discoveredDevices.length} Shelly-Gerät(e) im Subnetz ${data.scannedSubnet || '–'} gefunden (${sec} s).`;
      }
      renderDiscoveredDevices();
    } catch (err) {
      discoverStatus.textContent = `WLAN-Suche fehlgeschlagen: ${err.message}`;
    } finally {
      isScanning = false;
      discoverBtn.disabled = false;
      discoverBtnLabel.textContent = 'Im WLAN nach Shellys suchen';
    }
  }

  async function runDirectProbe() {
    const ip = probeIpInput.value.trim();
    if (!ip) {
      discoverStatus.classList.remove('hidden');
      discoverStatus.textContent = 'Bitte zuerst eine IP-Adresse eingeben (z. B. 192.168.1.105).';
      probeIpInput.focus();
      return;
    }

    probeIpBtn.disabled = true;
    probeIpBtn.textContent = 'Prüfe…';
    discoverStatus.classList.remove('hidden');
    discoverStatus.textContent = `Frage ${ip} ab…`;

    try {
      const res = await fetch('/api/admin/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      if (!data.reachable || !data.device) {
        discoverStatus.textContent = data.error || `Unter ${ip} wurde kein Shelly gefunden.`;
        return;
      }

      const existingIdx = discoveredDevices.findIndex((d) => d.ip === data.device.ip);
      if (existingIdx >= 0) {
        discoveredDevices[existingIdx] = data.device;
      } else {
        discoveredDevices.unshift(data.device);
      }

      discoverStatus.textContent = `Shelly gefunden: ${data.device.shellyName} (${data.device.model}, Gen${data.device.rawGen}) unter ${data.device.ip}.`;
      probeIpInput.value = '';
      renderDiscoveredDevices();
    } catch (err) {
      discoverStatus.textContent = `Abfrage fehlgeschlagen: ${err.message}`;
    } finally {
      probeIpBtn.disabled = false;
      probeIpBtn.textContent = 'IP prüfen';
    }
  }

  async function blinkByParams(ip, generation, switchId, statusCallback) {
    statusCallback('info', 'Schaltet kurz zum Erkennen um…');
    try {
      const res = await fetch('/api/admin/test-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip, generation, switchId, action: 'blink' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.reachable) {
        statusCallback('err', data.error || `Gerät (${ip}) nicht erreichbar.`);
        return;
      }
      statusCallback('ok', `Blink-Test erfolgreich! Aktueller Zustand: ${data.isOn ? 'EIN' : 'AUS'}.`);
    } catch (err) {
      statusCallback('err', `Blink-Test fehlgeschlagen: ${err.message}`);
    }
  }

  async function testConfiguredDevice(index, action) {
    const dev = devices[index];
    if (!dev || !dev.ip.trim()) {
      dev._testState = 'err';
      dev._testMsg = 'Bitte zuerst eine IP-Adresse eintragen.';
      renderConfiguredDevices();
      return;
    }

    if (action === 'blink') {
      await blinkByParams(dev.ip.trim(), dev.generation, dev.switchId, (state, msg) => {
        dev._testState = state === 'info' ? null : state;
        dev._testMsg = msg;
        renderConfiguredDevices();
      });
      return;
    }

    dev._testState = null;
    dev._testMsg = 'Verbindung wird geprüft…';
    renderConfiguredDevices();

    try {
      const res = await fetch('/api/admin/test-device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: dev.ip.trim(),
          generation: dev.generation,
          switchId: dev.switchId,
          action: 'status',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.reachable) {
        dev._testState = 'err';
        dev._testMsg = data.error || `Gerät (${dev.ip}) antwortet nicht.`;
      } else {
        const modelInfo = data.info ? `${data.info.model} (Gen${data.info.rawGen})` : `Gen${dev.generation}`;
        const relayTxt =
          typeof data.isOn === 'boolean' ? `, Relais aktuell ${data.isOn ? 'EIN' : 'AUS'}` : '';
        dev._testState = 'ok';
        dev._testMsg = `✓ Erreichbar – ${modelInfo}${relayTxt}`;
      }
    } catch (err) {
      dev._testState = 'err';
      dev._testMsg = `Fehler: ${err.message}`;
    }
    renderConfiguredDevices();
  }

  // =========================================================================
  // Gefundene Geräte rendern & zuordnen
  // =========================================================================

  function focusDeviceCard(deviceId) {
    renderConfiguredDevices();
    const card = configuredListEl.querySelector(`[data-card-id="${deviceId}"]`);
    if (!card) return;
    card.classList.add('is-highlighted');
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const nameInput = card.querySelector('.name-input');
    if (nameInput) {
      nameInput.focus();
      nameInput.select();
    }
    setTimeout(() => card.classList.remove('is-highlighted'), 2200);
  }

  function renderDiscoveredDevices() {
    discoveredListEl.innerHTML = '';
    if (discoveredDevices.length === 0) return;

    for (const found of discoveredDevices) {
      const assigned = devices.find((d) => d.ip.trim() === found.ip.trim());

      const card = document.createElement('div');
      card.className = 'discovered-card';

      const meta = document.createElement('div');
      meta.className = 'discovered-meta';

      const infoWrap = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'discovered-title';
      title.textContent = `${found.shellyName || found.model} · ${found.ip}`;

      const sub = document.createElement('div');
      sub.className = 'discovered-sub';
      const macPart = found.mac ? ` · MAC ${found.mac}` : '';
      sub.textContent = `${found.model} · Shelly Gen${found.rawGen || found.generation}${macPart}`;

      infoWrap.appendChild(title);
      infoWrap.appendChild(sub);

      const tag = document.createElement('span');
      tag.className = `pill-tag ${assigned ? 'is-assigned' : 'is-new'}`;
      tag.textContent = assigned ? `Zugeordnet: ${assigned.name}` : 'Neu gefunden';

      meta.appendChild(infoWrap);
      meta.appendChild(tag);

      const actions = document.createElement('div');
      actions.className = 'discovered-actions';

      // Blink-Button direkt am gefundenen Gerät
      const blinkBtn = document.createElement('button');
      blinkBtn.type = 'button';
      blinkBtn.className = 'btn-mini btn-mini-amber';
      blinkBtn.textContent = 'Kurz blinken';
      blinkBtn.addEventListener('click', async () => {
        blinkBtn.disabled = true;
        await blinkByParams(found.ip, found.generation, 0, (_state, msg) => {
          discoverStatus.classList.remove('hidden');
          discoverStatus.textContent = `${found.ip}: ${msg}`;
        });
        blinkBtn.disabled = false;
      });
      actions.appendChild(blinkBtn);

      // Bestehenden Platz auswählen & ersetzen
      if (devices.length > 0) {
        const assignSel = document.createElement('select');
        assignSel.className = 'select-input assign-select';
        assignSel.setAttribute('aria-label', `Gerät ${found.ip} einem bestehenden Platz zuordnen`);

        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'Einem Platz zuordnen…';
        assignSel.appendChild(placeholder);

        devices.forEach((dev, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = `#${idx + 1}: ${dev.name || '(ohne Namen)'}`;
          assignSel.appendChild(opt);
        });

        assignSel.addEventListener('change', () => {
          if (assignSel.value === '') return;
          const targetIdx = Number(assignSel.value);
          const target = devices[targetIdx];
          if (!target) return;
          target.ip = found.ip;
          target.generation = found.generation === 1 ? 1 : 2;
          target._testState = 'ok';
          target._testMsg = `✓ Zugeordnet: ${found.model} (Gen${found.rawGen || found.generation}) – jetzt eigenen Namen prüfen/anpassen.`;
          setDirty(true);
          hideFeedback();
          renderDiscoveredDevices();
          focusDeviceCard(target.id);
        });
        actions.appendChild(assignSel);
      }

      // Als neues Gerät hinzufügen
      const addNewBtn = document.createElement('button');
      addNewBtn.type = 'button';
      addNewBtn.className = 'btn-mini';
      addNewBtn.textContent = '+ Als neues Gerät';
      addNewBtn.addEventListener('click', () => {
        const newId = nextDeviceId();
        devices.push({
          id: newId,
          name: found.shellyName || found.model || 'Neues Licht',
          ip: found.ip,
          generation: found.generation === 1 ? 1 : 2,
          switchId: 0,
          defaultRanges: [[16, 30, 22, 30]],
          _testState: 'ok',
          _testMsg: `✓ Aus WLAN übernommen (${found.model}, Gen${found.rawGen || found.generation}). Gib jetzt deinen Wunschnamen ein.`,
        });
        setDirty(true);
        hideFeedback();
        renderDiscoveredDevices();
        focusDeviceCard(newId);
      });
      actions.appendChild(addNewBtn);

      card.appendChild(meta);
      card.appendChild(actions);
      discoveredListEl.appendChild(card);
    }
  }

  // =========================================================================
  // Konfigurierte Geräte-Karten rendern
  // =========================================================================

  function renderConfiguredDevices() {
    configuredListEl.innerHTML = '';

    devices.forEach((dev, idx) => {
      const card = document.createElement('article');
      card.className = 'device-card';
      card.setAttribute('data-card-id', String(dev.id));

      // Kopfzeile mit Nummer & Aktionen
      const head = document.createElement('div');
      head.className = 'device-card-head';

      const idxLabel = document.createElement('div');
      idxLabel.className = 'device-card-index';
      idxLabel.innerHTML = `<span class="slot-number">${idx + 1}</span><span>Steckdose #${idx + 1}</span>`;

      const toolbar = document.createElement('div');
      toolbar.className = 'device-card-toolbar';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'btn-mini';
      upBtn.textContent = '↑';
      upBtn.title = 'Nach oben verschieben';
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', () => {
        if (idx === 0) return;
        [devices[idx - 1], devices[idx]] = [devices[idx], devices[idx - 1]];
        setDirty(true);
        renderConfiguredDevices();
        renderDiscoveredDevices();
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'btn-mini';
      downBtn.textContent = '↓';
      downBtn.title = 'Nach unten verschieben';
      downBtn.disabled = idx === devices.length - 1;
      downBtn.addEventListener('click', () => {
        if (idx >= devices.length - 1) return;
        [devices[idx], devices[idx + 1]] = [devices[idx + 1], devices[idx]];
        setDirty(true);
        renderConfiguredDevices();
        renderDiscoveredDevices();
      });

      const testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'btn-mini';
      testBtn.textContent = 'Testen';
      testBtn.addEventListener('click', () => testConfiguredDevice(idx, 'status'));

      const blinkBtn = document.createElement('button');
      blinkBtn.type = 'button';
      blinkBtn.className = 'btn-mini btn-mini-amber';
      blinkBtn.textContent = 'Blinken';
      blinkBtn.addEventListener('click', () => testConfiguredDevice(idx, 'blink'));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-mini btn-mini-danger';
      delBtn.textContent = 'Entfernen';
      delBtn.disabled = devices.length <= 1;
      delBtn.title = devices.length <= 1 ? 'Mindestens ein Gerät muss vorhanden bleiben' : 'Gerät entfernen';
      delBtn.addEventListener('click', () => {
        if (devices.length <= 1) return;
        devices.splice(idx, 1);
        setDirty(true);
        hideFeedback();
        renderConfiguredDevices();
        renderDiscoveredDevices();
      });

      toolbar.append(upBtn, downBtn, testBtn, blinkBtn, delBtn);
      head.append(idxLabel, toolbar);
      card.appendChild(head);

      // Zeile 1: Anzeigename + IP-Adresse
      const grid1 = document.createElement('div');
      grid1.className = 'device-grid';

      const nameGroup = document.createElement('label');
      nameGroup.className = 'field-group';
      const nameLbl = document.createElement('span');
      nameLbl.className = 'field-label';
      nameLbl.textContent = 'Anzeigename auf der Zeitschaltuhr';
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'text-input name-input';
      nameInput.value = dev.name;
      nameInput.placeholder = 'z. B. Schwibbogen Küche';
      nameInput.addEventListener('input', () => {
        dev.name = nameInput.value;
        setDirty(true);
      });
      nameGroup.append(nameLbl, nameInput);

      const ipGroup = document.createElement('div');
      ipGroup.className = 'field-group';
      const ipLbl = document.createElement('span');
      ipLbl.className = 'field-label';
      ipLbl.textContent = 'Shelly IP-Adresse';
      const ipWrap = document.createElement('div');
      ipWrap.className = 'ip-with-btn';
      const ipInput = document.createElement('input');
      ipInput.type = 'text';
      ipInput.className = 'text-input';
      ipInput.value = dev.ip;
      ipInput.placeholder = '192.168.1.101';
      ipInput.addEventListener('input', () => {
        dev.ip = ipInput.value;
        setDirty(true);
      });
      const detectBtn = document.createElement('button');
      detectBtn.type = 'button';
      detectBtn.className = 'btn-mini';
      detectBtn.textContent = 'Erkennen';
      detectBtn.title = 'Shelly-Modell und Generation über IP abfragen';
      detectBtn.addEventListener('click', async () => {
        const ip = dev.ip.trim();
        if (!ip) return;
        detectBtn.disabled = true;
        detectBtn.textContent = '…';
        try {
          const res = await fetch('/api/admin/probe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ip }),
          });
          const data = await res.json().catch(() => ({}));
          if (data.reachable && data.device) {
            dev.generation = data.device.generation === 1 ? 1 : 2;
            dev._testState = 'ok';
            dev._testMsg = `✓ Erkannt: ${data.device.model} (Gen${data.device.rawGen})`;
            setDirty(true);
          } else {
            dev._testState = 'err';
            dev._testMsg = data.error || `Kein Shelly unter ${ip} gefunden.`;
          }
        } catch (err) {
          dev._testState = 'err';
          dev._testMsg = `Fehler: ${err.message}`;
        }
        renderConfiguredDevices();
      });
      ipWrap.append(ipInput, detectBtn);
      ipGroup.append(ipLbl, ipWrap);

      grid1.append(nameGroup, ipGroup);
      card.appendChild(grid1);

      // Zeile 2: Generation + Relais-Kanal
      const grid2 = document.createElement('div');
      grid2.className = 'device-grid device-grid-secondary';
      grid2.style.marginTop = '12px';

      const genGroup = document.createElement('label');
      genGroup.className = 'field-group';
      const genLbl = document.createElement('span');
      genLbl.className = 'field-label';
      genLbl.textContent = 'Shelly-Generation';
      const genSelect = document.createElement('select');
      genSelect.className = 'select-input';
      genSelect.innerHTML = `
        <option value="2">Gen2 / Gen3 (direktes RPC + interner Speicher)</option>
        <option value="1">Gen1 (klassisches HTTP-Relais + Server-Fallback)</option>
      `;
      genSelect.value = String(dev.generation === 1 ? 1 : 2);
      genSelect.addEventListener('change', () => {
        dev.generation = Number(genSelect.value) === 1 ? 1 : 2;
        setDirty(true);
      });
      genGroup.append(genLbl, genSelect);

      const chGroup = document.createElement('label');
      chGroup.className = 'field-group';
      const chLbl = document.createElement('span');
      chLbl.className = 'field-label';
      chLbl.textContent = 'Relais-Kanal';
      const chInput = document.createElement('input');
      chInput.type = 'number';
      chInput.min = '0';
      chInput.max = '3';
      chInput.className = 'text-input';
      chInput.value = String(dev.switchId || 0);
      chInput.addEventListener('input', () => {
        dev.switchId = Math.max(0, parseInt(chInput.value, 10) || 0);
        setDirty(true);
      });
      chGroup.append(chLbl, chInput);

      grid2.append(genGroup, chGroup);
      card.appendChild(grid2);

      // Standardzeiten-Blöcke
      const rangesBox = document.createElement('div');
      rangesBox.className = 'ranges-box';

      const rangesHeader = document.createElement('div');
      rangesHeader.className = 'ranges-header';
      const rLbl = document.createElement('span');
      rLbl.className = 'field-label';
      rLbl.textContent = 'Standardzeit (Button „Standardzeit“)';
      const addRangeBtn = document.createElement('button');
      addRangeBtn.type = 'button';
      addRangeBtn.className = 'btn-mini';
      addRangeBtn.textContent = '+ Zeitblock';
      addRangeBtn.addEventListener('click', () => {
        dev.defaultRanges.push([16, 30, 22, 30]);
        setDirty(true);
        renderConfiguredDevices();
      });
      rangesHeader.append(rLbl, addRangeBtn);
      rangesBox.appendChild(rangesHeader);

      const rangesList = document.createElement('div');
      rangesList.className = 'ranges-list';

      if (dev.defaultRanges.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'ranges-empty';
        empty.textContent = 'Keine Standardzeit hinterlegt (Standardzeit setzt alle Pins auf AUS).';
        rangesList.appendChild(empty);
      } else {
        dev.defaultRanges.forEach((range, rIdx) => {
          const row = document.createElement('div');
          row.className = 'range-row';

          const startSel = createTimeSelect(START_TIME_OPTIONS, range[0], range[1], (h, m) => {
            range[0] = h;
            range[1] = m;
            setDirty(true);
          });

          const sep = document.createElement('span');
          sep.className = 'range-sep';
          sep.textContent = 'bis';

          const endSel = createTimeSelect(END_TIME_OPTIONS, range[2], range[3], (h, m) => {
            range[2] = h;
            range[3] = m;
            setDirty(true);
          });

          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'btn-mini btn-mini-danger';
          removeBtn.textContent = '✕';
          removeBtn.title = 'Zeitblock entfernen';
          removeBtn.addEventListener('click', () => {
            dev.defaultRanges.splice(rIdx, 1);
            setDirty(true);
            renderConfiguredDevices();
          });

          row.append(startSel, sep, endSel, removeBtn);
          rangesList.appendChild(row);
        });
      }

      rangesBox.appendChild(rangesList);
      card.appendChild(rangesBox);

      // Test-Rückmeldung pro Gerät
      if (dev._testMsg) {
        const msg = document.createElement('div');
        msg.className = `device-test-msg${dev._testState === 'ok' ? ' is-ok' : dev._testState === 'err' ? ' is-err' : ''}`;
        msg.textContent = dev._testMsg;
        card.appendChild(msg);
      }

      configuredListEl.appendChild(card);
    });
  }

  async function handleJsonImportFile(file) {
    if (!file) return;

    importJsonBtn.disabled = true;
    importJsonLabel.textContent = 'Wird importiert…';
    hideFeedback();

    try {
      const text = await file.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('Die ausgewählte Datei enthält kein gültiges JSON.');
      }

      const res = await fetch('/api/admin/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      devices = (data.devices || []).map((d) => ({
        id: d.id,
        name: d.name,
        ip: d.ip,
        generation: d.generation === 1 ? 1 : 2,
        switchId: Number.isInteger(d.switchId) ? d.switchId : 0,
        defaultRanges: Array.isArray(d.defaultRanges)
          ? d.defaultRanges.map((r) => [...r])
          : [],
        _testMsg: null,
        _testState: null,
      }));

      setDirty(false);
      renderConfiguredDevices();
      renderDiscoveredDevices();

      showFeedback(
        'success',
        `JSON erfolgreich importiert (${devices.length} Gerät${devices.length === 1 ? '' : 'e'})!`,
        `„${file.name}“ wurde in config.json und schedules.json übernommen.`,
        true
      );
    } catch (err) {
      showFeedback('error', 'Import fehlgeschlagen', err.message);
    } finally {
      importJsonBtn.disabled = false;
      importJsonLabel.textContent = 'JSON importieren';
      importJsonInput.value = '';
    }
  }

  // =========================================================================
  // Event-Listener & Start
  // =========================================================================

  function bindEvents() {
    discoverBtn.addEventListener('click', runNetworkDiscovery);
    probeIpBtn.addEventListener('click', runDirectProbe);
    probeIpInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runDirectProbe();
      }
    });

    themeRadios.forEach((radio) => {
      radio.addEventListener('change', () => {
        if (radio.checked) {
          selectedTheme = radio.value;
          setDirty(true);
        }
      });
    });

    if (exportJsonBtn) {
      exportJsonBtn.addEventListener('click', () => {
        if (isDirty) {
          showFeedback(
            'warning',
            'Export gestartet (gespeicherter Stand)',
            'Hinweis: Noch nicht gespeicherte Änderungen oben sind im Export noch nicht enthalten – bei Bedarf zuerst auf „Änderungen speichern“ tippen.'
          );
        }
      });
    }

    if (importJsonBtn && importJsonInput) {
      importJsonBtn.addEventListener('click', () => {
        importJsonInput.click();
      });
      importJsonInput.addEventListener('change', () => {
        const file = importJsonInput.files && importJsonInput.files[0];
        if (file) {
          handleJsonImportFile(file);
        }
      });
    }

    addManualBtn.addEventListener('click', () => {
      const newId = nextDeviceId();
      devices.push({
        id: newId,
        name: `Steckdose ${devices.length + 1}`,
        ip: subnetInput.value.trim() ? `${subnetInput.value.trim()}.` : '192.168.1.',
        generation: 2,
        switchId: 0,
        defaultRanges: [[16, 30, 22, 30]],
        _testMsg: null,
        _testState: null,
      });
      setDirty(true);
      hideFeedback();
      focusDeviceCard(newId);
    });

    reloadConfigBtn.addEventListener('click', () => {
      hideFeedback();
      loadAdminConfig();
    });

    saveAdminBtn.addEventListener('click', saveAdminDevices);
  }

  window.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    loadAdminConfig();
  });
})();
