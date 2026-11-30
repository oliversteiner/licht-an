# Shelly 24h-Zeitschaltuhr (`licht-an`)

Selbstgehostete Web-App für das lokale Heimnetzwerk zur besonders einfachen Steuerung von Weihnachtsbeleuchtung über **Shelly Gen2/Gen3** (sowie Gen1 im Fallback-Modus) Zwischenstecker.

Die Oberfläche bildet eine **klassische mechanische 24-Stunden-Zeitschaltuhr** mit 48 reindrückbaren 30-Minuten-Pins, hohem Kontrast und großer Typografie ab – ohne Login, ohne Menüs und komplett offline-fähig im lokalen WLAN.

---

## Schnellstart

Voraussetzung: **Node.js 18+** (keine externen `npm`-Pakete erforderlich).

```bash
node server.js
```

Danach ist die Oberfläche im Browser erreichbar unter:
- Lokal (Zeitschaltuhr): `http://localhost:3000`
- Geräte-Verwaltung (Admin): `http://localhost:3000/admin` (auch über das unauffällige Zahnrad-Symbol unten rechts erreichbar)
- Im Heimnetz (z. B. Tablet / Smartphone): `http://<IP-DES-SERVERS>:3000`
- Optionale Diagnose-Ansicht (zeigt Shelly-IPs & erzeugte RPC-Befehle): `http://localhost:3000/?dev=1`

Port oder Bind-Adresse lassen sich über Umgebungsvariablen überschreiben:

```bash
PORT=8080 HOST=0.0.0.0 node server.js
```

---

## Geräte konfigurieren (`config.json`)

Die Shelly-Steckdosen werden zentral in `config.json` gepflegt (statische DHCP-Leases im Router empfohlen):

```json
{
  "port": 3000,
  "host": "0.0.0.0",
  "fallbackScheduler": true,
  "statusPollIntervalSec": 60,
  "shellyTimeoutMs": 3000,
  "devices": [
    {
      "id": 0,
      "name": "Wohnzimmerfenster",
      "ip": "192.168.1.101",
      "generation": 2,
      "switchId": 0,
      "defaultRanges": [
        [6, 30, 8, 30],
        [16, 30, 23, 0]
      ]
    }
  ]
}
```

- **`generation`**: `2` (Standard für Shelly Gen2/Gen3 mit lokalem JSON-RPC) oder `1` (Shelly Gen1 über `/relay/0?turn=on|off` und Server-Fallback).
- **`defaultRanges`**: Standard-Schaltzeiten `[StartStd, StartMin, EndStd, EndMin]` für den Button **„Standardzeit“**.
- **`schedules.json`**: Wird beim ersten Start automatisch erzeugt und speichert alle 48 Pins sowie den letzten Schaltzustand persistent (atomare Schreibvorgänge). Änderungen an Namen, IPs oder `defaultRanges` in `config.json` werden beim Neustart übernommen, ohne gespeicherte Pins zu verlieren.

---

## Funktionsweise der Shelly-Synchronisation

1. Beim Klick auf **„Zeitplan speichern“** fasst der Server zusammenhängende 30-Minuten-Pins zyklisch (auch über Mitternacht hinweg, z. B. `22:00–02:00 Uhr`) zu minimalen Schaltübergängen zusammen.
2. Für Shelly Gen2/Gen3 sendet der Server per `POST http://<SHELLY-IP>/rpc` zuerst `Schedule.DeleteAll` und legt danach für jeden Schaltübergang einen `Schedule.Create`-Job (`Switch.Set`) direkt auf dem Shelly an.
   - Der Shelly schaltet anschließend **autark** – auch bei einem Neustart des lokalen Servers.
3. Der **Sofort-Schalter** in der Ringmitte sendet direkt `Switch.Set` (`POST /api/toggle`).
4. Der **30-Minuten-Fallback-Scheduler** prüft optional zu jeder vollen und halben Stunde (`minutes % 30 === 0`) den Soll-Zustand und schaltet bei Bedarf nach (auch für Shelly Gen1).

---

## REST-API

| Endpunkt | Methode | Beschreibung |
|---|---|---|
| `/` | `GET` | Liefert die Web-App aus |
| `/api/schedules` | `GET` | Gibt die aktuelle `schedules.json` (Geräte, IPs, `isOnNow`, `pins[48]`) zurück |
| `/api/sync` | `POST` | Body `{ deviceId, pins }`: Speichert 48 Pins und synchronisiert Cron-Jobs auf den Shelly |
| `/api/toggle` | `POST` | Body `{ deviceId, on }`: Schaltet das Relais sofort um und speichert `isOnNow` |
| `/api/admin/export` | `GET` | Exportiert alle Geräte, Einstellungen und 48-Pin-Zeitpläne als JSON-Download |
| `/api/admin/import` | `POST` | Importiert eine Sicherung, `config.json` oder `schedules.json` |
| `/api/health` | `GET` | Healthcheck (`{ status: "ok" }`) |

---

## Betrieb als systemd-Service oder Docker-Container

### systemd (z. B. Raspberry Pi)

Eine ausführliche Schritt-für-Schritt-Anleitung für den Raspberry Pi findest du unter [docs/raspberry-pi.md](docs/raspberry-pi.md).

1. Projekt nach `/opt/licht-an` kopieren und `config.json` anpassen.
2. Vorlage [deploy/licht-an.service](deploy/licht-an.service) installieren:
   ```bash
   sudo cp deploy/licht-an.service /etc/systemd/system/licht-an.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now licht-an
   ```

### Docker

```bash
docker build -t licht-an .
docker run -d --name licht-an \
  --restart unless-stopped \
  -p 3000:3000 \
  -e TZ=Europe/Berlin \
  -v $(pwd)/config.json:/app/config.json:ro \
  -v $(pwd)/schedules.json:/app/schedules.json \
  licht-an
```

*(Hinweis: Auf Linux-Heimservern bei Bedarf `--network host` verwenden, falls Docker-Bridge den lokalen Zugriff auf die Shelly-IPs einschränkt.)*

---

## Tests ausführen

```bash
npm test
```
