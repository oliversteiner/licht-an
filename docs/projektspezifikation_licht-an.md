# Projektspezifikation: Shelly 24h-Zeitschaltuhr (Web-App für Weihnachtsbeleuchtung)

**Auftragnehmer / Umsetzung:** Anigraphity  
**Zielgruppe:** Endanwender (Senior, nicht-technisch) – Fokus auf maximale Einfachheit, hohe Kontraste und sofortige visuelle Verständlichkeit.  
**Architektur:** Selbstgehostete Web-App (Single-Page Frontend + leichtgewichtiger Node.js-Server im lokalen Heimnetzwerk).

---

## 1. Projektziel & Metapher
Es soll eine lokale Web-Anwendung entwickelt werden, mit der die Weihnachtsbeleuchtung (gesteuert über **Shelly Gen2/Gen3** Zwischenstecker/Aktoren) extrem einfach zeitgesteuert werden kann.  
Das User Interface orientiert sich 1:1 an einer **klassischen mechanischen 24-Stunden-Zeitschaltuhr** mit einem runden Zifferblatt und reindrückbaren Schalt-Pins/Reitern.

---

## 2. Funktionale Anforderungen (Frontend / UI)

### 2.1 Gehäuse- & Design-Konzept (Taktile Senioren-Ergonomie)
* **Optik:** Physisches Schaltuhr-Gehäuse (cremeweiß/warmgrau, leichte Schatten, klare Abgrenzung der Elemente, hohe Kontraste, große Typografie – z. B. Font *Inter*).
* **Geräte-Navigation (Tabs):** Oben befinden sich große Auswahl-Buttons für die einzelnen Shelly-Steckdosen (z. B. *Wohnzimmerfenster*, *Tannenbaum*, *Balkon*) inklusive Live-Statusanzeige (`EIN` in Warmgold / `AUS` in Grau).
* **Kein Einstellungs-Overhead:** Keine verschachtelten Menüs, keine komplexen Formulare, kein Login. Alles ist auf einer einzigen Ansicht erreichbar.

### 2.2 Das 24h-Zifferblatt (30-Minuten-Raster)
* **48 Segmente (30-Minuten-Schritte):** Ein interaktiver SVG-Ring repräsentiert 24 Stunden ($48 \times 30\text{ Minuten} = 7,5^\circ$ pro Segment).
* **Skala & Orientierung:**
  * `0` Uhr steht exakt oben (12-Uhr-Position), `12` Uhr unten.
  * Stundenzahlen in 2er-Schritten (`0, 2, 4, ..., 22`) sowie kleine Teilstriche für jede volle Stunde.
  * Visuelle Tag/Nacht-Anker: Mond-Symbol bei `0` Uhr, Sonnen-Symbol bei `12` Uhr.
* **Drag-to-Paint Interaktion (Maus & Touch):**
  * Durch Antippen oder **Wischen/Streichen** (`pointerdown`, `pointermove` mit `elementFromPoint`, `touch-action: none`) über die Segmente werden Pins „reingedrückt“ (Warmgold `#F59E0B` = **EIN**) oder „rausgezogen“ (Hellgrau `#EAE5DA` = **AUS**).
  * Der erste berührte Pin bestimmt den Modus für die gesamte Wischgeste (war er *AUS*, werden alle überstrichenen Pins auf *EIN* gesetzt und umgekehrt).
* **Live-Anzeige & Echtzeit-Zeiger:**
  * Ein roter Uhrzeitzeiger auf dem Zifferblatt zeigt kontinuierlich die aktuelle Uhrzeit an.
  * Beim Berühren/Überfahren eines Segments wird das exakte 30-Minuten-Intervall (z. B. `16:30 – 17:00 Uhr → EIN`) über der Uhr eingeblendet.

### 2.3 Zentrale Sofort-Steuerung & Klartext-Zusammenfassung
* **Zentraler Kippschalter (Mitte des Rings):** Zeigt die digitale Uhrzeit und bietet einen großen Taster (**„LICHT IST AN / AUS – Tippen für EIN/AUS“**), mit dem das aktuell gewählte Gerät unabhängig vom Zeitplan sofort geschaltet werden kann.
* **Klartext-Zusammenfassung unter der Uhr:** Übersetzt den eingestellten Ring in einen leicht lesbaren Satz (z. B. *„Eingeschaltet von 06:30 bis 08:30 Uhr und 16:30 bis 23:00 Uhr“*).
* **Aktionsbuttons:**
  * `Alles AUS` (setzt alle 48 Pins auf `false`)
  * `Standardzeit` (lädt hinterlegte Standard-Schaltzeiten für das Gerät)
  * `Zeitplan speichern` (überträgt den Zeitplan an das Backend / den Shelly und zeigt ein deutliches Bestätigungs-Banner).

---

## 3. Technische Architektur & Backend (Node.js)

### 3.1 Technologie-Stack
* **Frontend:** HTML5, Tailwind CSS (oder kompiliertes CSS), Vanilla JavaScript + inline SVG (keine schweren Build-Pipelines nötig, responsive für Tablet, Smartphone und Desktop).
* **Backend:** Eigenständiger **Node.js-Server** (Node 18+, idealerweise ohne externe Dependencies nur mit nativem `http`, `fs`, `path` und `fetch`).
* **Datenhaltung:** Lokale JSON-Datei (`schedules.json`) zur Persistenz der Gerätekonfiguration, Pin-Arrays (48 Booleans pro Gerät) und Schaltzustände.

### 3.2 Shelly-Ansteuerung (Direktes RPC im lokalen WLAN, kein MQTT)
Um maximale Ausfallsicherheit zu gewährleisten, werden die Zeitpläne **direkt auf den internen Speicher der Shelly Gen2/Gen3 Geräte geschrieben**:
1. **Zeitplan-Komprimierung:** Zusammenhängende `true`-Blöcke im 48er-Array werden zu Start- und Endzeiten zusammengefasst (z. B. Pins 33 bis 45 $\rightarrow$ Start `16:30`, Ende `23:00`).
2. **Shelly RPC-Batch (`POST http://<SHELLY-IP>/rpc`):**
   * Zunächst bestehende Jobs löschen: `{"id": 1, "method": "Schedule.DeleteAll", "params": {}}`
   * Für jeden Zeitblock zwei Cron-Jobs anlegen (`Schedule.Create` mit `timespec: "0 <Min> <Std> * * SUN,MON,TUE,WED,THU,FRI,SAT"` und Call `Switch.Set` auf `id: 0`, `on: true` bzw. `false`).
   * *Vorteil:* Der Shelly schaltet auch dann zuverlässig weiter, wenn der lokale Server neu startet oder kurzzeitig nicht erreichbar ist.
3. **Sofort-Schaltung:** `POST http://<SHELLY-IP>/rpc` mit `{"id": 1, "method": "Switch.Set", "params": {"id": 0, "on": true|false}}`.
4. **Optionaler Fallback-Loop im Node-Server:** Ein 1-Minuten-Timer prüft zu jeder vollen und halben Stunde (`minutes % 30 === 0`), ob der aktuelle Zustand zum Soll-Pin passt, und sendet bei Bedarf `Switch.Set` nach (macht das System auch kompatibel zu Gen1-Shellys via `/relay/0?turn=on|off`).

### 3.3 REST-API Endpunkte des Node.js-Servers
* `GET /` – Liefert die Web-App (`index.html`) aus.
* `GET /api/schedules` – Gibt die aktuelle `schedules.json` (Geräteliste, IPs, `isOnNow`, `pins[48]`) zurück.
* `POST /api/sync` – Body: `{ deviceId, pins }`. Speichert die 48 Pins in `schedules.json` und pusht die kompilierten `Schedule.Create`-Befehle per HTTP-POST an den jeweiligen Shelly.
* `POST /api/toggle` – Body: `{ deviceId, on }`. Schaltet das Relais per `Switch.Set` sofort um und aktualisiert `isOnNow` in `schedules.json`.

---

## 4. Konfiguration & Deployment
* **Geräte-Konfiguration:** Über eine Konfigurationsdatei (`config.json` oder `schedules.json`) sollen Namen, IP-Adressen (statische DHCP-Leases im Router vorausgesetzt) und Standard-Zeitpläne der Shellys einfach anpassbar sein.
* **Betrieb:** Start über `node server.js` (bzw. als systemd-Service oder Docker-Container auf dem lokalen Heimserver).
* **Referenz-Prototyp:** Ein funktionierender HTML/JS-Prototyp inklusive SVG-Zifferblatt, Drag-to-Paint-Logik, RPC-Compiler und Node.js-Server-Vorlage liegt bereits als Vorlage bei.