'use strict';

const os = require('os');
const dgram = require('dgram');

/**
 * Ermittelt alle lokalen IPv4-/24-Subnetze (z. B. ["192.168.1"]).
 */
function getLocalSubnets() {
  const ifaces = os.networkInterfaces();
  const subnets = new Set();

  for (const entries of Object.values(ifaces)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      const parts = entry.address.split('.');
      if (parts.length === 4) {
        subnets.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
      }
    }
  }

  return Array.from(subnets);
}

/**
 * Prüft eine einzelne IP/Host:Port über GET /shelly.
 * Funktioniert sowohl für Shelly Gen1 als auch für Shelly Gen2/Gen3/Gen4.
 */
async function probeShellyIp(ip, timeoutMs = 600) {
  const cleanIp = String(ip || '').trim();
  if (!cleanIp) return null;

  const baseUrl =
    cleanIp.startsWith('http://') || cleanIp.startsWith('https://')
      ? cleanIp
      : `http://${cleanIp}`;

  try {
    const res = await fetch(`${baseUrl}/shelly`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;

    const data = await res.json();
    if (!data || typeof data !== 'object') return null;

    // Gen2/Gen3/Gen4 liefern i. d. R. gen >= 2, id, mac, model, app, name
    const isGen2Plus =
      (typeof data.gen === 'number' && data.gen >= 2) ||
      (typeof data.id === 'string' && data.id.toLowerCase().includes('shelly'));

    // Gen1 liefert type (z. B. "SHPLG-S"), mac, fw
    const isGen1 =
      !isGen2Plus &&
      typeof data.type === 'string' &&
      typeof data.mac === 'string' &&
      (data.type.toUpperCase().startsWith('SH') || typeof data.fw === 'string');

    if (!isGen2Plus && !isGen1) return null;

    const generation = isGen2Plus ? (Number(data.gen) >= 2 ? 2 : 2) : 1;
    const rawGen = isGen2Plus ? Number(data.gen) || 2 : 1;
    const model = String(data.model || data.app || data.type || 'Shelly');
    const shellyId = String(data.id || `${model}-${data.mac || cleanIp}`);
    const shellyName =
      (typeof data.name === 'string' && data.name.trim()) ||
      (typeof data.app === 'string' && data.app.trim()) ||
      model;

    return {
      ip: cleanIp,
      id: shellyId,
      mac: typeof data.mac === 'string' ? data.mac : null,
      model,
      app: typeof data.app === 'string' ? data.app : null,
      shellyName,
      generation,
      rawGen,
      fw: String(data.fw_id || data.ver || data.fw || ''),
    };
  } catch {
    return null;
  }
}

/**
 * Kodiert eine DNS-Domain (z. B. "_shelly._tcp.local") für ein mDNS-Query-Paket.
 */
function encodeDnsName(name) {
  const parts = name.split('.').filter(Boolean);
  const buffers = [];
  for (const part of parts) {
    const b = Buffer.from(part, 'utf8');
    buffers.push(Buffer.from([b.length]), b);
  }
  buffers.push(Buffer.from([0]));
  return Buffer.concat(buffers);
}

/**
 * Baut ein minimales mDNS-PTR-Query-Paket für _shelly._tcp.local & _http._tcp.local.
 */
function buildMdnsQuery() {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // Transaction ID
  header.writeUInt16BE(0, 2); // Standard Query
  header.writeUInt16BE(2, 4); // QDCOUNT = 2
  header.writeUInt16BE(0, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);

  const qTypePtr = Buffer.from([0x00, 0x0c, 0x00, 0x01]); // TYPE=PTR, CLASS=IN
  const q1 = Buffer.concat([encodeDnsName('_shelly._tcp.local'), qTypePtr]);
  const q2 = Buffer.concat([encodeDnsName('_http._tcp.local'), qTypePtr]);
  return Buffer.concat([header, q1, q2]);
}

/**
 * Passiver + aktiver mDNS-Lauscher (224.0.0.251:5353), der IPv4-Absenderadressen
 * von Geräten sammelt, deren mDNS-Antwort "shelly" enthält.
 */
function discoverMdnsCandidateIps(durationMs = 1500) {
  return new Promise((resolve) => {
    const ips = new Set();
    let socket;
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      try {
        if (socket) socket.close();
      } catch {
        // Ignorieren
      }
      resolve(Array.from(ips));
    };

    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve([]);
      return;
    }

    const timer = setTimeout(finish, durationMs);
    timer.unref();

    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });

    socket.on('message', (msg, rinfo) => {
      try {
        const text = msg.toString('latin1').toLowerCase();
        if (text.includes('shelly') && rinfo && rinfo.address) {
          ips.add(rinfo.address);
        }
      } catch {
        // Ignorieren
      }
    });

    socket.bind(0, () => {
      try {
        socket.setMulticastTTL(255);
        const query = buildMdnsQuery();
        socket.send(query, 5353, '224.0.0.251', () => {});
        // Zweiter Impuls nach 400 ms erhöht Erkennungsrate im WLAN
        const retry = setTimeout(() => {
          if (!finished) {
            try {
              socket.send(query, 5353, '224.0.0.251', () => {});
            } catch {
              // Ignorieren
            }
          }
        }, 400);
        retry.unref();
      } catch {
        clearTimeout(timer);
        finish();
      }
    });
  });
}

/**
 * Führt eine begrenzte Anzahl paralleler Worker über eine Liste von Aufgaben aus.
 */
async function mapWithConcurrency(items, concurrency, worker) {
  const results = [];
  let idx = 0;

  async function next() {
    while (idx < items.length) {
      const current = idx++;
      const res = await worker(items[current]);
      if (res !== null && res !== undefined) {
        results.push(res);
      }
    }
  }

  const workers = [];
  const count = Math.min(concurrency, items.length);
  for (let i = 0; i < count; i++) {
    workers.push(next());
  }
  await Promise.all(workers);
  return results;
}

/**
 * Validiert ein Subnetz-Präfix im Format "A.B.C" (z. B. "192.168.1").
 */
function normalizeSubnetPrefix(subnet) {
  if (typeof subnet !== 'string') return null;
  const trimmed = subnet.trim().replace(/\.$/, '');
  const parts = trimmed.split('.');
  if (parts.length === 4) parts.pop();
  if (parts.length !== 3) return null;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
  }
  return parts.join('.');
}

/**
 * Sucht Shelly-Geräte im lokalen Netzwerk über:
 * 1) mDNS-Broadcast (_shelly._tcp.local / _http._tcp.local)
 * 2) Parallelen HTTP-Scan (/shelly) über das erkannte oder angegebene /24-Subnetz
 *
 * Optional: `options.targets` erlaubt gezieltes Testen bestimmter Host:Port-Ziele.
 */
async function discoverShellyDevices(options = {}) {
  const startedAt = Date.now();
  const timeoutMs = Number(options.timeoutMs) || 450;
  const concurrency = Number(options.concurrency) || 32;

  // Gezielter Modus (z. B. für automatisierte Tests oder benutzerdefinierte Zielliste)
  if (Array.isArray(options.targets)) {
    const found = await mapWithConcurrency(options.targets, concurrency, (target) =>
      probeShellyIp(target, timeoutMs)
    );
    return {
      devices: found,
      scannedSubnet: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const detectedSubnets = getLocalSubnets();
  const requestedSubnet = normalizeSubnetPrefix(options.subnet);
  const targetSubnet = requestedSubnet || detectedSubnets[0] || null;

  // 1. mDNS parallel anstoßen
  const mdnsPromise = options.enableMdns === false
    ? Promise.resolve([])
    : discoverMdnsCandidateIps(1400);

  // 2. Kandidatenliste aus Subnetz (1..254) + bereits bekannten IPs aufbauen
  const candidateSet = new Set();
  if (Array.isArray(options.extraIps)) {
    for (const ip of options.extraIps) {
      if (ip && typeof ip === 'string' && ip.trim()) {
        candidateSet.add(ip.trim());
      }
    }
  }
  if (targetSubnet) {
    for (let host = 1; host <= 254; host++) {
      candidateSet.add(`${targetSubnet}.${host}`);
    }
  }

  const [subnetFound, mdnsIps] = await Promise.all([
    mapWithConcurrency(Array.from(candidateSet), concurrency, (ip) =>
      probeShellyIp(ip, timeoutMs)
    ),
    mdnsPromise,
  ]);

  // Eventuelle zusätzliche mDNS-IPs prüfen, die nicht im Subnetz-Scan waren
  const alreadyChecked = new Set(candidateSet);
  const extraMdnsIps = mdnsIps.filter((ip) => !alreadyChecked.has(ip));
  const mdnsFound =
    extraMdnsIps.length > 0
      ? await mapWithConcurrency(extraMdnsIps, 16, (ip) => probeShellyIp(ip, timeoutMs + 300))
      : [];

  // Deduplizieren nach IP
  const byIp = new Map();
  for (const dev of [...subnetFound, ...mdnsFound]) {
    if (dev && dev.ip) {
      byIp.set(dev.ip, dev);
    }
  }

  const devices = Array.from(byIp.values()).sort((a, b) =>
    a.ip.localeCompare(b.ip, undefined, { numeric: true })
  );

  return {
    devices,
    scannedSubnet: targetSubnet,
    detectedSubnets,
    durationMs: Date.now() - startedAt,
  };
}

module.exports = {
  getLocalSubnets,
  normalizeSubnetPrefix,
  probeShellyIp,
  discoverShellyDevices,
};
