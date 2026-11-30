'use strict';

(() => {
  const TOTAL_PINS = 48;
  const MINUTES_PER_PIN = 30;
  const MAX_SHELLY_JOBS = 20;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const isDevMode = new URLSearchParams(window.location.search).get('dev') === '1';
  const queryTheme = new URLSearchParams(window.location.search).get('theme');

  // Anwendungszustand
  let devices = [];
  let activeDeviceId = null;
  let serverTheme = 'modern-dark';
  const dirtyDeviceIds = new Set();

  // Interaktions-State für Drag-to-Paint
  let isDragging = false;
  let paintMode = true;
  let lastPaintedIdx = null;
  let isSaving = false;
  let isToggling = false;

  // DOM-Referenzen
  const htmlEl = document.documentElement;
  const metaThemeColor = document.getElementById('meta-theme-color');
  const metaAppleStatusBar = document.getElementById('meta-apple-status-bar');
  const themeLightBtn = document.getElementById('theme-light-btn');
  const themeDarkBtn = document.getElementById('theme-dark-btn');
  const centerCapEl = document.getElementById('center-cap');
  const deviceTabsEl = document.getElementById('device-tabs');
  const dialSvg = document.getElementById('dial-svg');
  const pinsLayer = document.getElementById('pins-layer');
  const markingsLayer = document.getElementById('markings-layer');
  const currentTimeHand = document.getElementById('current-time-hand');
  const digitalClockEl = document.getElementById('digital-clock');
  const manualToggleBtn = document.getElementById('manual-toggle-btn');
  const manualBtnState = document.getElementById('manual-btn-state');
  const manualBtnSub = document.getElementById('manual-btn-sub');
  const summaryDeviceName = document.getElementById('summary-device-name');
  const scheduleSummaryText = document.getElementById('schedule-summary-text');
  const unsavedBadge = document.getElementById('unsaved-badge');
  const liveSlotReadout = document.getElementById('live-slot-readout');
  const clearAllBtn = document.getElementById('clear-all-btn');
  const resetDefaultBtn = document.getElementById('reset-default-btn');
  const saveScheduleBtn = document.getElementById('save-schedule-btn');
  const saveScheduleLabel = document.getElementById('save-schedule-label');
  const feedbackBanner = document.getElementById('feedback-banner');
  const feedbackIcon = document.getElementById('feedback-icon');
  const feedbackTitle = document.getElementById('feedback-title');
  const feedbackDetail = document.getElementById('feedback-detail');
  const devPanel = document.getElementById('dev-panel');
  const devTargetIp = document.getElementById('dev-target-ip');
  const devJobInfo = document.getElementById('dev-job-info');
  const rpcPreviewCode = document.getElementById('rpc-preview-code');
  const copyRpcBtn = document.getElementById('copy-rpc-btn');

  // =========================================================================
  // Theme-Steuerung (Klassik / Modern Hell / Modern Dunkel)
  // =========================================================================

  function applyTheme(theme) {
    const valid =
      theme === 'classic' || theme === 'modern-light' || theme === 'modern-dark'
        ? theme
        : 'modern-dark';

    htmlEl.setAttribute('data-theme', valid);

    if (metaThemeColor) {
      const color =
        valid === 'modern-dark' ? '#090D16' : valid === 'modern-light' ? '#F1F5F9' : '#ECE8DF';
      metaThemeColor.setAttribute('content', color);
    }
    if (metaAppleStatusBar) {
      metaAppleStatusBar.setAttribute(
        'content',
        valid === 'modern-dark' ? 'black-translucent' : 'default'
      );
    }

    if (themeLightBtn && themeDarkBtn) {
      const isLight = valid === 'modern-light';
      themeLightBtn.classList.toggle('is-active', isLight);
      themeLightBtn.setAttribute('aria-pressed', String(isLight));
      themeDarkBtn.classList.toggle('is-active', !isLight);
      themeDarkBtn.setAttribute('aria-pressed', String(!isLight));
    }
  }

  function resolveInitialTheme(configuredTheme) {
    if (
      queryTheme === 'classic' ||
      queryTheme === 'modern-light' ||
      queryTheme === 'modern-dark'
    ) {
      return queryTheme;
    }
    if (configuredTheme === 'classic') {
      return 'classic';
    }
    try {
      const localVariant = localStorage.getItem('licht-an-modern-variant');
      if (localVariant === 'modern-light' || localVariant === 'modern-dark') {
        return localVariant;
      }
    } catch {
      // Ignorieren
    }
    return configuredTheme === 'modern-light' ? 'modern-light' : 'modern-dark';
  }

  // =========================================================================
  // Zeit- und Zeitplan-Hilfsfunktionen
  // =========================================================================

  function getActiveDevice() {
    return devices.find((d) => d.id === activeDeviceId) || devices[0] || null;
  }

  function formatMinutes(totalMinutes) {
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  function formatPinInterval(index) {
    const start = index * MINUTES_PER_PIN;
    const end = (index + 1) * MINUTES_PER_PIN;
    return `${formatMinutes(start)} – ${formatMinutes(end)} Uhr`;
  }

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

  function extractTimeBlocks(pins) {
    if (!Array.isArray(pins) || pins.length !== TOTAL_PINS) return [];
    if (pins.every(Boolean)) return [{ startMin: 0, endMin: 1440, wrapsMidnight: false }];
    if (pins.every((p) => !p)) return [];

    const blocks = [];
    let currentStart = null;

    for (let i = 0; i < TOTAL_PINS; i++) {
      if (pins[i] && currentStart === null) {
        currentStart = i * MINUTES_PER_PIN;
      } else if (!pins[i] && currentStart !== null) {
        blocks.push({ startMin: currentStart, endMin: i * MINUTES_PER_PIN, wrapsMidnight: false });
        currentStart = null;
      }
    }
    if (currentStart !== null) {
      blocks.push({ startMin: currentStart, endMin: 1440, wrapsMidnight: false });
    }

    // Über Mitternacht verbundene Blöcke sauber zusammenführen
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

  function buildPreviewRpcBatch(pins, switchId = 0) {
    const commands = [{ id: 1, method: 'Schedule.DeleteAll', params: {} }];
    const allDays = 'SUN,MON,TUE,WED,THU,FRI,SAT';

    if (pins.every(Boolean)) {
      commands.push({
        id: 2,
        method: 'Schedule.Create',
        params: {
          enable: true,
          timespec: `0 0 0 * * ${allDays}`,
          calls: [{ method: 'Switch.Set', params: { id: switchId, on: true } }],
        },
      });
      return commands;
    }

    if (pins.every((v) => !v)) {
      return commands;
    }

    let rpcId = 2;
    for (let i = 0; i < TOTAL_PINS; i++) {
      const prev = pins[(i + TOTAL_PINS - 1) % TOTAL_PINS];
      const curr = pins[i];
      if (curr !== prev) {
        const totalMin = i * MINUTES_PER_PIN;
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        commands.push({
          id: rpcId++,
          method: 'Schedule.Create',
          params: {
            enable: true,
            timespec: `0 ${m} ${h} * * ${allDays}`,
            calls: [{ method: 'Switch.Set', params: { id: switchId, on: curr } }],
          },
        });
      }
    }
    return commands;
  }

  // =========================================================================
  // SVG-Zifferblatt Geometrie & Aufbau
  // =========================================================================

  function polarToCartesian(cx, cy, r, angleInDegrees) {
    const rad = ((angleInDegrees - 90) * Math.PI) / 180.0;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad),
    };
  }

  function createSegmentPath(cx, cy, rInner, rOuter, startAngle, endAngle) {
    const gap = 0.55;
    const sAngle = startAngle + gap;
    const eAngle = endAngle - gap;

    const p1 = polarToCartesian(cx, cy, rOuter, sAngle);
    const p2 = polarToCartesian(cx, cy, rOuter, eAngle);
    const p3 = polarToCartesian(cx, cy, rInner, eAngle);
    const p4 = polarToCartesian(cx, cy, rInner, sAngle);

    return [
      `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
      `A ${rOuter} ${rOuter} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
      `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
      `A ${rInner} ${rInner} 0 0 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
      'Z',
    ].join(' ');
  }

  function buildDialSVG() {
    const cx = 250;
    const cy = 250;
    const rPinInner = 172;
    const rPinOuter = 236;
    const stepAngle = 360 / TOTAL_PINS; // 7,5° pro 30 Minuten

    // 1. 48 interaktive Pin-Segmente
    for (let i = 0; i < TOTAL_PINS; i++) {
      const startAngle = i * stepAngle;
      const endAngle = (i + 1) * stepAngle;

      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', createSegmentPath(cx, cy, rPinInner, rPinOuter, startAngle, endAngle));
      path.setAttribute('data-pin-index', String(i));
      path.classList.add('pin-segment', 'is-off');

      const title = document.createElementNS(SVG_NS, 'title');
      title.textContent = formatPinInterval(i);
      path.appendChild(title);

      pinsLayer.appendChild(path);
    }

    // 2. Stundenmarkierungen (0..23) und Stundenzahlen in 2er-Schritten (0, 2, ..., 22)
    for (let hour = 0; hour < 24; hour++) {
      const angle = hour * 15;
      const isMajor = hour % 2 === 0;

      const tickOuter = 168;
      const tickInner = isMajor ? 156 : 161;
      const pStart = polarToCartesian(cx, cy, tickOuter, angle);
      const pEnd = polarToCartesian(cx, cy, tickInner, angle);

      const tick = document.createElementNS(SVG_NS, 'line');
      tick.setAttribute('x1', pStart.x.toFixed(2));
      tick.setAttribute('y1', pStart.y.toFixed(2));
      tick.setAttribute('x2', pEnd.x.toFixed(2));
      tick.setAttribute('y2', pEnd.y.toFixed(2));
      tick.setAttribute('stroke', isMajor ? 'var(--dial-tick-major)' : 'var(--dial-tick-minor)');
      tick.setAttribute('stroke-width', isMajor ? '2.2' : '1.2');
      tick.setAttribute('stroke-linecap', 'round');
      markingsLayer.appendChild(tick);

      if (isMajor) {
        const textPos = polarToCartesian(cx, cy, 139.5, angle);
        const text = document.createElementNS(SVG_NS, 'text');
        text.setAttribute('x', textPos.x.toFixed(2));
        text.setAttribute('y', textPos.y.toFixed(2));
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('dominant-baseline', 'central');
        text.setAttribute('font-size', hour === 0 || hour === 12 ? '17.5' : '15');
        text.setAttribute('font-weight', hour === 0 || hour === 12 ? '800' : '700');
        text.setAttribute('fill', 'var(--dial-numeral)');
        text.textContent = String(hour);
        markingsLayer.appendChild(text);
      }
    }

    // 3. Tag-Symbol (Sonne bei 12 Uhr, unten)
    const sunPos = polarToCartesian(cx, cy, 117.5, 180);
    const sunGroup = document.createElementNS(SVG_NS, 'g');
    sunGroup.setAttribute('transform', `translate(${(sunPos.x - 10).toFixed(2)}, ${(sunPos.y - 10).toFixed(2)})`);
    sunGroup.setAttribute('aria-hidden', 'true');
    sunGroup.innerHTML = `
      <circle cx="10" cy="10" r="4.5" fill="var(--sun-fill)" stroke="var(--sun-stroke)" stroke-width="1.2"/>
      <g stroke="var(--sun-stroke)" stroke-width="1.5" stroke-linecap="round">
        <line x1="10" y1="1.5" x2="10" y2="3.5"/>
        <line x1="10" y1="16.5" x2="10" y2="18.5"/>
        <line x1="1.5" y1="10" x2="3.5" y2="10"/>
        <line x1="16.5" y1="10" x2="18.5" y2="10"/>
        <line x1="4" y1="4" x2="5.4" y2="5.4"/>
        <line x1="14.6" y1="14.6" x2="16" y2="16"/>
        <line x1="16" y1="4" x2="14.6" y2="5.4"/>
        <line x1="5.4" y1="14.6" x2="4" y2="16"/>
      </g>
    `;
    markingsLayer.appendChild(sunGroup);

    // 4. Nacht-Symbol (Mond bei 0 Uhr, oben)
    const moonPos = polarToCartesian(cx, cy, 119.5, 0);
    const moonGroup = document.createElementNS(SVG_NS, 'g');
    moonGroup.setAttribute('transform', `translate(${(moonPos.x - 10).toFixed(2)}, ${(moonPos.y - 9).toFixed(2)})`);
    moonGroup.setAttribute('aria-hidden', 'true');
    moonGroup.innerHTML = `
      <path d="M12.5 3.2A6.5 6.5 0 1 0 15.8 14.5 5.2 5.2 0 0 1 12.5 3.2Z" fill="var(--moon-fill)" stroke="var(--moon-stroke)" stroke-width="1.2" stroke-linejoin="round"/>
    `;
    markingsLayer.appendChild(moonGroup);
  }

  // =========================================================================
  // Drag-to-Paint Interaktion (Maus & Touch)
  // =========================================================================

  function getPinIndexFromEvent(e) {
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (target && target.classList && target.classList.contains('pin-segment')) {
      return parseInt(target.getAttribute('data-pin-index'), 10);
    }
    return null;
  }

  function applyPinChange(index, state) {
    const dev = getActiveDevice();
    if (!dev) return;

    liveSlotReadout.textContent = `${formatPinInterval(index)} → ${state ? 'EIN' : 'AUS'}`;

    if (dev.pins[index] !== state) {
      dev.pins[index] = state;
      dirtyDeviceIds.add(dev.id);
      const pathEl = pinsLayer.querySelector(`[data-pin-index="${index}"]`);
      if (pathEl) {
        pathEl.classList.toggle('is-on', state);
        pathEl.classList.toggle('is-off', !state);
      }
      updateSummaryAndDev();
      updateUnsavedIndicators();
    }
  }

  /**
   * Füllt bei schnellen Wischbewegungen ggf. übersprungene Nachbar-Pins lückenlos mit auf.
   */
  function paintRangeSmoothly(fromIdx, toIdx, state) {
    if (fromIdx === null || fromIdx === toIdx) {
      applyPinChange(toIdx, state);
      return;
    }

    const cwDist = (toIdx - fromIdx + TOTAL_PINS) % TOTAL_PINS;
    const ccwDist = (fromIdx - toIdx + TOTAL_PINS) % TOTAL_PINS;

    if (cwDist <= 6) {
      for (let step = 1; step <= cwDist; step++) {
        applyPinChange((fromIdx + step) % TOTAL_PINS, state);
      }
    } else if (ccwDist <= 6) {
      for (let step = 1; step <= ccwDist; step++) {
        applyPinChange((fromIdx - step + TOTAL_PINS) % TOTAL_PINS, state);
      }
    } else {
      applyPinChange(toIdx, state);
    }
  }

  function setupDialInteractions() {
    dialSvg.addEventListener('pointerdown', (e) => {
      const idx = getPinIndexFromEvent(e);
      if (idx === null) return;
      const dev = getActiveDevice();
      if (!dev) return;

      e.preventDefault();
      isDragging = true;
      paintMode = !dev.pins[idx];
      lastPaintedIdx = idx;
      hideFeedback();
      applyPinChange(idx, paintMode);
    });

    window.addEventListener('pointermove', (e) => {
      const idx = getPinIndexFromEvent(e);
      const dev = getActiveDevice();
      if (!dev) return;

      if (idx !== null && !isDragging) {
        const currentOn = dev.pins[idx];
        liveSlotReadout.textContent = `${formatPinInterval(idx)} (${currentOn ? 'EIN' : 'AUS'})`;
      }

      if (!isDragging || idx === null) return;
      paintRangeSmoothly(lastPaintedIdx, idx, paintMode);
      lastPaintedIdx = idx;
    });

    const stopDrag = () => {
      isDragging = false;
      lastPaintedIdx = null;
    };

    window.addEventListener('pointerup', stopDrag);
    window.addEventListener('pointercancel', stopDrag);
  }

  // =========================================================================
  // UI-Rendering
  // =========================================================================

  function renderTabs() {
    deviceTabsEl.innerHTML = '';

    for (const dev of devices) {
      const isSelected = dev.id === activeDeviceId;
      const isDirty = dirtyDeviceIds.has(dev.id);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `device-tab${isSelected ? ' is-selected' : ''}`;
      btn.setAttribute('data-device-id', String(dev.id));
      btn.setAttribute('aria-pressed', String(isSelected));

      const top = document.createElement('div');
      top.className = 'device-tab-top';

      const dot = document.createElement('span');
      dot.className = `status-dot${dev.isOnNow ? ' is-on' : ''}`;
      dot.setAttribute('aria-hidden', 'true');

      const nameEl = document.createElement('span');
      nameEl.className = 'device-name';
      nameEl.textContent = dev.name;

      top.appendChild(dot);
      top.appendChild(nameEl);

      const meta = document.createElement('div');
      meta.className = 'device-tab-meta';

      const label = document.createElement('span');
      label.className = `status-label${dev.isOnNow ? ' is-on' : ''}`;
      label.textContent = dev.isOnNow ? 'EIN' : 'AUS';
      meta.appendChild(label);

      if (isDirty) {
        const dirtyDot = document.createElement('span');
        dirtyDot.className = 'tab-dirty-dot';
        dirtyDot.title = 'Änderungen noch nicht gespeichert';
        meta.appendChild(dirtyDot);
      }

      btn.appendChild(top);
      btn.appendChild(meta);

      btn.addEventListener('click', () => {
        activeDeviceId = dev.id;
        hideFeedback();
        renderAll();
      });

      deviceTabsEl.appendChild(btn);
    }
  }

  function updateUnsavedIndicators() {
    const dev = getActiveDevice();
    if (!dev) return;
    const isDirty = dirtyDeviceIds.has(dev.id);
    unsavedBadge.classList.toggle('hidden', !isDirty);
    saveScheduleBtn.classList.toggle('has-unsaved', isDirty);
    renderTabs();
  }

  function updateSummaryAndDev() {
    const dev = getActiveDevice();
    if (!dev) return;

    summaryDeviceName.textContent = dev.name;
    const blocks = extractTimeBlocks(dev.pins);

    if (blocks.length === 0) {
      scheduleSummaryText.textContent =
        'Keine automatische Schaltzeit eingestellt (dauerhaft AUS).';
    } else if (blocks.length === 1 && blocks[0].startMin === 0 && blocks[0].endMin === 1440) {
      scheduleSummaryText.textContent = 'Dauerhaft eingeschaltet (00:00 bis 24:00 Uhr).';
    } else {
      const parts = blocks.map(
        (b) => `${formatMinutes(b.startMin)} bis ${formatMinutes(b.endMin)} Uhr`
      );
      if (parts.length === 1) {
        scheduleSummaryText.textContent = `Eingeschaltet von ${parts[0]}`;
      } else {
        const last = parts.pop();
        scheduleSummaryText.textContent = `Eingeschaltet von ${parts.join(', ')} und ${last}`;
      }
    }

    if (isDevMode) {
      devPanel.classList.remove('hidden');
      devTargetIp.textContent = `${dev.ip} (Gen${dev.generation || 2})`;
      const batch = buildPreviewRpcBatch(dev.pins, dev.switchId || 0);
      const jobCount = batch.length - 1;
      devJobInfo.textContent =
        jobCount > MAX_SHELLY_JOBS
          ? `${jobCount} Schaltpunkte (Achtung: Shelly-Limit ist ${MAX_SHELLY_JOBS}!)`
          : `${jobCount} Schaltpunkte (max. ${MAX_SHELLY_JOBS} pro Shelly)`;
      rpcPreviewCode.textContent = JSON.stringify(batch, null, 2);
    }
  }

  function renderAll() {
    const dev = getActiveDevice();
    if (!dev) return;

    renderTabs();

    // Pins aktualisieren
    const pinPaths = pinsLayer.querySelectorAll('.pin-segment');
    pinPaths.forEach((path, idx) => {
      const isOn = Boolean(dev.pins[idx]);
      path.classList.toggle('is-on', isOn);
      path.classList.toggle('is-off', !isOn);
    });

    // Zentralen Kippschalter aktualisieren
    if (centerCapEl) {
      centerCapEl.classList.toggle('is-lit', Boolean(dev.isOnNow));
    }
    manualToggleBtn.classList.toggle('is-on', Boolean(dev.isOnNow));
    manualToggleBtn.classList.toggle('is-off', !dev.isOnNow);
    manualToggleBtn.setAttribute('aria-pressed', String(Boolean(dev.isOnNow)));

    const isModern = htmlEl.getAttribute('data-theme') !== 'classic';
    if (dev.isOnNow) {
      manualBtnState.textContent = isModern ? 'LICHT AN' : 'LICHT IST AN';
      manualBtnSub.textContent = 'Tippen für AUS';
    } else {
      manualBtnState.textContent = isModern ? 'LICHT AUS' : 'LICHT IST AUS';
      manualBtnSub.textContent = 'Tippen für EIN';
    }

    const isDirty = dirtyDeviceIds.has(dev.id);
    unsavedBadge.classList.toggle('hidden', !isDirty);
    saveScheduleBtn.classList.toggle('has-unsaved', isDirty);

    updateSummaryAndDev();
  }

  // =========================================================================
  // Echtzeit-Uhrzeitzeiger
  // =========================================================================

  function updateClockHand() {
    const now = new Date();
    const hours = now.getHours();
    const minutes = now.getMinutes();
    const seconds = now.getSeconds();

    digitalClockEl.textContent = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

    const totalMinutesToday = hours * 60 + minutes + seconds / 60;
    const angle = (totalMinutesToday / (24 * 60)) * 360;
    currentTimeHand.setAttribute('transform', `rotate(${angle.toFixed(2)}, 250, 250)`);

    // Aktuellen 30-Minuten-Slot dezent hervorheben
    const currentSlot = Math.floor((hours * 60 + minutes) / MINUTES_PER_PIN) % TOTAL_PINS;
    pinsLayer.querySelectorAll('.pin-segment').forEach((el, idx) => {
      el.classList.toggle('is-current-slot', idx === currentSlot);
    });
  }

  // =========================================================================
  // Feedback-Banner
  // =========================================================================

  function showFeedback(variant, title, detail) {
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
  }

  function hideFeedback() {
    feedbackBanner.classList.add('hidden');
  }

  // =========================================================================
  // Backend-Kommunikation
  // =========================================================================

  async function loadSchedulesFromServer() {
    try {
      const res = await fetch('/api/schedules', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (!data || !Array.isArray(data.devices) || data.devices.length === 0) {
        throw new Error('Keine Geräte in der Konfiguration gefunden.');
      }

      devices = data.devices.map((d) => ({
        ...d,
        pins: Array.isArray(d.pins) && d.pins.length === TOTAL_PINS
          ? d.pins.map(Boolean)
          : new Array(TOTAL_PINS).fill(false),
      }));

      if (typeof data.theme === 'string') {
        serverTheme = data.theme;
        applyTheme(resolveInitialTheme(serverTheme));
      }

      if (activeDeviceId === null || !devices.some((d) => d.id === activeDeviceId)) {
        activeDeviceId = devices[0].id;
      }

      renderAll();
    } catch (err) {
      scheduleSummaryText.textContent = 'Verbindung zum Server fehlgeschlagen.';
      showFeedback(
        'error',
        'Server nicht erreichbar',
        `Die Zeitpläne konnten nicht geladen werden (${err.message}). Bitte Seite neu laden.`
      );
    }
  }

  async function handleManualToggle() {
    const dev = getActiveDevice();
    if (!dev || isToggling) return;

    const targetOn = !dev.isOnNow;
    isToggling = true;
    manualToggleBtn.disabled = true;

    try {
      const res = await fetch('/api/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: dev.id, on: targetOn }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.ok && data.status === 'ok') {
        dev.isOnNow = Boolean(data.isOnNow);
        dev.reachable = true;
        renderAll();
        showFeedback(
          'success',
          `${dev.name}: Sofort ${dev.isOnNow ? 'EINGESCHALTET' : 'AUSGESCHALTET'}`,
          'Der Schaltbefehl wurde direkt an den Stecker gesendet.'
        );
      } else if (data.status === 'saved_offline') {
        dev.isOnNow = Boolean(data.isOnNow);
        dev.reachable = false;
        renderAll();
        showFeedback(
          'warning',
          `${dev.name}: Stecker gerade nicht erreichbar`,
          `Der Stecker (${dev.ip}) hat nicht geantwortet. Bitte prüfen, ob er eingesteckt und im WLAN ist.`
        );
      } else {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
    } catch (err) {
      showFeedback(
        'error',
        'Schalten fehlgeschlagen',
        `Der Server konnte nicht erreicht werden (${err.message}).`
      );
    } finally {
      isToggling = false;
      manualToggleBtn.disabled = false;
    }
  }

  async function handleSaveSchedule() {
    const dev = getActiveDevice();
    if (!dev || isSaving) return;

    isSaving = true;
    saveScheduleBtn.disabled = true;
    saveScheduleLabel.textContent = 'Wird gespeichert…';

    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: dev.id,
          pins: dev.pins,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      if (data.device && Array.isArray(data.device.pins)) {
        dev.pins = data.device.pins.map(Boolean);
        dev.reachable = data.device.reachable;
        dev.lastSyncAt = data.device.lastSyncAt;
      }
      dirtyDeviceIds.delete(dev.id);
      renderAll();

      if (data.status === 'ok') {
        if (data.mode === 'gen1_fallback') {
          showFeedback(
            'success',
            `Zeitplan für „${dev.name}“ gespeichert!`,
            data.warning || 'Der Server schaltet den Stecker automatisch nach diesem Zeitplan.'
          );
        } else {
          const count = Number(data.jobCount) || 0;
          const detailText =
            count === 0
              ? 'Alle automatischen Schaltzeiten auf dem Stecker wurden gelöscht.'
              : `${count} Schaltpunkte wurden direkt auf den Stecker übertragen. Der Zeitplan läuft jetzt selbstständig.`;
          showFeedback('success', `Zeitplan für „${dev.name}“ gespeichert!`, detailText);
        }
      } else if (data.status === 'limit_exceeded') {
        showFeedback(
          'warning',
          'Lokal gespeichert – zu viele einzelne Blöcke für den Stecker',
          data.error ||
            'Ein Shelly unterstützt maximal 10 einzelne Zeitblöcke pro Tag. Bitte weniger Pausen wählen.'
        );
      } else {
        showFeedback(
          'warning',
          `Zeitplan für „${dev.name}“ lokal gespeichert`,
          `Der Stecker (${dev.ip}) war gerade nicht im WLAN erreichbar. Sobald er erreichbar ist, bitte erneut auf „Zeitplan speichern“ tippen.`
        );
      }
    } catch (err) {
      showFeedback(
        'error',
        'Speichern fehlgeschlagen',
        `Zeitplan konnte nicht gespeichert werden (${err.message}).`
      );
    } finally {
      isSaving = false;
      saveScheduleBtn.disabled = false;
      saveScheduleLabel.textContent = 'Zeitplan speichern';
    }
  }

  // =========================================================================
  // UI-Buttons & Start
  // =========================================================================

  function bindUIEvents() {
    if (themeLightBtn) {
      themeLightBtn.addEventListener('click', () => {
        applyTheme('modern-light');
        try {
          localStorage.setItem('licht-an-modern-variant', 'modern-light');
        } catch {
          // Ignorieren
        }
        renderAll();
      });
    }

    if (themeDarkBtn) {
      themeDarkBtn.addEventListener('click', () => {
        applyTheme('modern-dark');
        try {
          localStorage.setItem('licht-an-modern-variant', 'modern-dark');
        } catch {
          // Ignorieren
        }
        renderAll();
      });
    }

    manualToggleBtn.addEventListener('click', handleManualToggle);

    clearAllBtn.addEventListener('click', () => {
      const dev = getActiveDevice();
      if (!dev) return;
      dev.pins = new Array(TOTAL_PINS).fill(false);
      dirtyDeviceIds.add(dev.id);
      hideFeedback();
      renderAll();
    });

    resetDefaultBtn.addEventListener('click', () => {
      const dev = getActiveDevice();
      if (!dev) return;
      dev.pins = createScheduleArray(dev.defaultRanges);
      dirtyDeviceIds.add(dev.id);
      hideFeedback();
      renderAll();
    });

    saveScheduleBtn.addEventListener('click', handleSaveSchedule);

    if (copyRpcBtn) {
      copyRpcBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(rpcPreviewCode.textContent);
          const orig = copyRpcBtn.textContent;
          copyRpcBtn.textContent = 'Kopiert!';
          setTimeout(() => {
            copyRpcBtn.textContent = orig;
          }, 1500);
        } catch {
          copyRpcBtn.textContent = 'Fehler';
        }
      });
    }
  }

  // Sanfte Hintergrund-Aktualisierung (Status & ggf. in /admin geänderte Gerätenamen)
  async function refreshLiveSwitchStates() {
    try {
      const res = await fetch('/api/schedules', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !Array.isArray(data.devices) || data.devices.length === 0) return;

      let statusChanged = false;
      const localById = new Map(devices.map((d) => [d.id, d]));

      const remoteOrderIds = data.devices.map((d) => d.id).join(',');
      const localOrderIds = devices.map((d) => d.id).join(',');
      if (remoteOrderIds !== localOrderIds) {
        statusChanged = true;
      }

      const nextDevices = data.devices.map((remoteDev) => {
        const localDev = localById.get(remoteDev.id);
        const remotePins =
          Array.isArray(remoteDev.pins) && remoteDev.pins.length === TOTAL_PINS
            ? remoteDev.pins.map(Boolean)
            : new Array(TOTAL_PINS).fill(false);

        if (!localDev) {
          statusChanged = true;
          return { ...remoteDev, pins: remotePins };
        }

        if (
          localDev.name !== remoteDev.name ||
          localDev.ip !== remoteDev.ip ||
          localDev.isOnNow !== Boolean(remoteDev.isOnNow) ||
          JSON.stringify(localDev.defaultRanges) !== JSON.stringify(remoteDev.defaultRanges)
        ) {
          statusChanged = true;
        }

        const pins = dirtyDeviceIds.has(localDev.id) ? localDev.pins : remotePins;
        if (!dirtyDeviceIds.has(localDev.id) && JSON.stringify(localDev.pins) !== JSON.stringify(remotePins)) {
          statusChanged = true;
        }

        return {
          ...remoteDev,
          pins,
        };
      });

      if (typeof data.theme === 'string' && data.theme !== serverTheme) {
        serverTheme = data.theme;
        applyTheme(resolveInitialTheme(serverTheme));
        statusChanged = true;
      }

      if (statusChanged && !isDragging) {
        devices = nextDevices;
        if (!devices.some((d) => d.id === activeDeviceId)) {
          activeDeviceId = devices[0].id;
        }
        renderAll();
      }
    } catch {
      // Stiller Fehler beim Hintergrund-Polling
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    applyTheme(resolveInitialTheme('modern-dark'));
    buildDialSVG();
    setupDialInteractions();
    bindUIEvents();
    updateClockHand();
    loadSchedulesFromServer();

    setInterval(updateClockHand, 10000);
    setInterval(refreshLiveSwitchStates, 30000);
  });
})();
