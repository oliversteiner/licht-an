# Anleitung: `licht-an` auf dem Raspberry Pi installieren

Diese Anleitung beschreibt, wie du die **Shelly 24h-Zeitschaltuhr (`licht-an`)** auf einem Raspberry Pi (Raspberry Pi OS / Debian) installierst und dauerhaft im Hintergrund betreibst.

Da das Projekt **ohne externe npm-Pakete** auskommt, genügt **Node.js (ab Version 18)** – die Einrichtung dauert nur wenige Minuten.

---

## 1. Voraussetzungen prüfen

Verbinde dich per SSH mit deinem Raspberry Pi:

```bash
ssh <benutzer>@raspberrypi.local
# oder mit der IP-Adresse des Raspberry Pi, z. B.:
# ssh pi@192.168.1.50
```

### Zeitzone prüfen (wichtig für die Schaltzeiten!)

```bash
timedatectl
```

Falls die Zeitzone nicht auf `Europe/Berlin` (bzw. `Europe/Zurich`) steht:

```bash
sudo timedatectl set-timezone Europe/Berlin
```

### `git` und `Node.js` (Version 18+) prüfen bzw. installieren

```bash
git --version
node -v
```

Falls `git` oder `node` fehlt (oder `node -v` kleiner als `v18` ist):

```bash
sudo apt update
sudo apt install -y git curl

# Node.js 22 LTS installieren (empfohlen)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# Kontrolle
node -v
which node
```

*(Hinweis: Bei der Installation über `apt`/NodeSource liegt `node` unter `/usr/bin/node`, was direkt zur vorbereiteten systemd-Vorlage passt.)*

---

## 2. Projekt von GitHub klonen

Klone das Repository nach `/opt/licht-an`:

```bash
sudo git clone https://github.com/oliversteiner/licht-an.git /opt/licht-an
sudo chown -R $USER:$USER /opt/licht-an
cd /opt/licht-an
```

---

## 3. Kurzer Funktionstest

Starte den Server einmal manuell zum Testen:

```bash
cd /opt/licht-an
node server.js
```

Öffne auf deinem Computer, Tablet oder Smartphone (im selben Heimnetz) im Browser:

- **Zeitschaltuhr:** `http://<IP-DES-PI>:3000` (oder `http://raspberrypi.local:3000`)
- **Geräte-Verwaltung (Admin):** `http://<IP-DES-PI>:3000/admin`

Die IP-Adresse deines Raspberry Pi findest du auf dem Pi mit:

```bash
hostname -I
```

Wenn die Oberfläche im Browser erscheint, beende den Testlauf im Terminal wieder mit `Strg + C`.

---

## 4. Dauerbetrieb & Autostart einrichten (`systemd`)

Damit `licht-an` automatisch im Hintergrund läuft und auch nach einem Stromausfall oder Neustart des Raspberry Pi wieder startet, richte den mitgelieferten systemd-Service ein:

1. Prüfe kurz, ob `which node` tatsächlich `/usr/bin/node` ausgibt. Falls nicht (z. B. bei `nvm`), passe den Pfad in `/opt/licht-an/deploy/licht-an.service` bei `ExecStart=` entsprechend an.
2. Falls gewünscht, kannst du in `deploy/licht-an.service` auch `TZ=Europe/Zurich` oder einen anderen `PORT` setzen.
3. Service installieren und starten:

```bash
sudo cp /opt/licht-an/deploy/licht-an.service /etc/systemd/system/licht-an.service
sudo systemctl daemon-reload
sudo systemctl enable --now licht-an
```

4. Prüfen, ob der Service sauber läuft:

```bash
sudo systemctl status licht-an
```

Live-Logs ansehen (beenden mit `Strg + C`):

```bash
journalctl -u licht-an -f
```

---

## 5. Shelly-Steckdosen vorbereiten & verbinden

### Wichtige Einstellungen am Shelly
`licht-an` kommuniziert rein lokal per HTTP (`http://<SHELLY-IP>/rpc` bzw. `/relay/0`) – **keine Shelly Cloud** und **kein MQTT** erforderlich. Prüfe in der Shelly-App oder unter `http://<SHELLY-IP>`:

- **Authentifizierung / Passwort AUS:**
  - *Gen2/Gen3/Gen4:* **Settings → Authentication** → kein Passwort gesetzt (sonst `HTTP 401`).
  - *Gen1:* **Internet & Security → Restrict Login** → deaktiviert.
- **Uhrzeit & Zeitzone (SNTP):** Unter **Settings → Location & Time** richtige Zeitzone (`Europe/Berlin` / `Europe/Zurich`) und SNTP aktivieren, damit lokale Shelly-Zeitpläne pünktlich schalten.
- **Netzwerk / UniFi:** Shelly und Raspberry Pi im selben Subnetz betreiben (bzw. bei getrenntem IoT-VLAN TCP Port 80 erlauben) und im WLAN **Client Device Isolation** deaktivieren.
- **Feste lokale IP:** Im Router (z. B. UniFi / Fritz!Box) sowohl für den **Raspberry Pi** als auch für alle **Shelly-Steckdosen** eine feste IP-Adresse (statisches DHCP) vergeben.

### In `licht-an` einrichten
1. Öffne im Browser **`http://<IP-DES-PI>:3000/admin`** (oder tippe in der Hauptansicht unten rechts auf das Zahnrad-Symbol).
2. Nutze dort die **automatische Shelly-Suche** im Heimnetzwerk oder trage die Namen und IP-Adressen deiner Shelly-Steckdosen manuell ein.
3. Speichere die Geräte – Änderungen werden direkt in `/opt/licht-an/config.json` übernommen.

*(Verbindungstest direkt vom Pi: `curl http://<SHELLY-IP>/shelly` muss eine JSON-Antwort mit Modell und `gen` zurückgeben.)*

---

## 6. Optional: Eigene lokale Domain einrichten (z. B. `http://licht-an.localhome`)

Damit du die App ohne `:3000` einfach über **`http://licht-an.localhome`** öffnen kannst (und auf demselben Pi später auch weitere Apps mit eigenen Domains betreiben kannst), kombiniere einen lokalen DNS-Eintrag mit **Nginx** als Reverse Proxy:

### A) Lokalen DNS-Eintrag anlegen (z. B. Ubiquiti UniFi)
1. **Feste IP für den Raspberry Pi:** In UniFi unter **Client Devices → `<Raspberry Pi>` → Settings → Fixed IP Address** aktivieren (z. B. `10.0.1.50`).
2. **DNS-Eintrag erstellen:**
   - Direkt beim Gerät unter **Local DNS Record** `licht-an.localhome` eintragen, **oder**
   - unter **Settings → Routing → DNS** (bzw. *Policy Engine → DNS*) → **Create DNS Record**:
     - **Type:** `A` (Host)
     - **Domain Name:** `licht-an.localhome`
     - **IP Address:** feste IP deines Raspberry Pi

*(Hinweis: `.localhome` oder `.home.arpa` sind gut geeignet; vermeide `.local` für manuelle DNS-Einträge, da `.local` für mDNS/Bonjour reserviert ist. Bei Einsatz von Pi-hole oder AdGuard Home den Eintrag stattdessen dort unter „Local DNS Records“ / „DNS Rewrites“ setzen.)*

### B) Nginx als Reverse Proxy auf dem Raspberry Pi installieren

```bash
sudo apt update
sudo apt install -y nginx
```

Konfiguration für `licht-an.localhome` anlegen (leitet Port `80` an `127.0.0.1:3000` weiter):

```bash
sudo tee /etc/nginx/sites-available/licht-an > /dev/null <<'EOF'
server {
    listen 80;
    listen [::]:80;
    server_name licht-an.localhome;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
EOF
```

Aktivieren, testen und starten:

```bash
sudo ln -sf /etc/nginx/sites-available/licht-an /etc/nginx/sites-enabled/licht-an
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx
```

### C) Testen
Von einem Gerät im selben Heimnetz:

```bash
nslookup licht-an.localhome
curl http://licht-an.localhome/api/health
```

Anschließend im Browser komplett mit `http://` aufrufen:
- **Zeitschaltuhr:** `http://licht-an.localhome`
- **Geräte-Verwaltung (Admin):** `http://licht-an.localhome/admin`

> **Tipp für Tablets / Smartphones:** Öffne `http://licht-an.localhome` (bzw. `http://<IP-DES-PI>:3000`) auf dem Tablet oder Smartphone und füge die Seite über das Browser-Menü zum **Home-Bildschirm** hinzu – so lässt sich die Zeitschaltuhr wie eine App mit einem Tipp öffnen.

---

## 7. Spätere Updates einspielen

Wenn du später Änderungen auf GitHub pushst, aktualisierst du den Raspberry Pi so:

```bash
cd /opt/licht-an
git stash push -m "lokale-config" config.json
git pull
git stash pop || true
sudo systemctl restart licht-an
```

*(Falls `config.json` lokal über `/admin` geändert wurde, schützt `git stash` deine Gerätekonfiguration beim Update. `schedules.json` wird von Git ignoriert und bleibt automatisch erhalten.)*

---

## Nützliche Befehle im Alltag

| Aktion | Befehl |
|---|---|
| Status prüfen | `sudo systemctl status licht-an` |
| Neu starten | `sudo systemctl restart licht-an` |
| Stoppen | `sudo systemctl stop licht-an` |
| Logs der letzten 50 Zeilen | `journalctl -u licht-an -n 50 --no-pager` |
| Healthcheck lokal testen | `curl http://localhost:3000/api/health` |
| Nginx-Konfiguration prüfen & neu laden | `sudo nginx -t && sudo systemctl reload nginx` |
