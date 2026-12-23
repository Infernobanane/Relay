# Relay

Relay ist ein selbst gehosteter Teamraum für private Projekte. Diese erste Version unterstützt die gemeinsame Arbeit ohne Modellschlüssel. Sie ist für den Testbetrieb mit einem kleinen Team gedacht.

## Lokal mit Docker starten

Du brauchst Git, Node.js 24 ab 24.15 und Docker mit Compose v2 und BuildKit. Auf dem Host bleiben die Ports 4317 und 5437 für diesen Test frei.

```sh
git clone https://github.com/Infernobanane/Relay.git
cd Relay
npm run config:init
docker compose -f compose.yaml -f infra/local.yaml up -d --build --wait
```

1. Kopiere den einmalig im Terminal ausgegebenen Code und öffne [die Einrichtung](http://localhost:4317/setup). Das Skript erzeugt die lokale Datei `.env` und überschreibt keine bestehende Konfiguration.
2. Lege die Instanz und das erste Owner-Konto mit einem Passwort ab zwölf Zeichen an. Erstelle das Projekt **Roblox** und ein zweites privates Projekt.
3. Wähle **Roblox → Mitglieder**, gib die E-Mail-Adresse ein, wähle **Entwickler** und erstelle den Link. Gib ihn persönlich weiter. Für den lokalen Test öffnest du ihn in einem zweiten Browserprofil auf demselben Rechner. Die Vorschau verbraucht die Einladung nicht.
4. Prüfe mit dem zweiten Konto, dass nur Roblox erscheint. Schreibe eine Nachricht, teile ein Foto und erstelle einen Auftrag. Entferne das Konto unter **Mitglieder** und prüfe, dass der Zugriff im offenen Browser endet.

Einladungen gelten 24 Stunden. Ein neuer Link für dieselbe Adresse und dasselbe Projekt ersetzt den vorherigen. Bestehende Konten müssen sich mit ihrem eigenen Passwort anmelden. Für den Zugriff von einem anderen Rechner brauchst du eine erreichbare HTTPS-Adresse. Siehe [Betrieb und Wiederherstellung](infra/BETRIEB.md).

Zum Stoppen und erneuten Starten der lokalen Container bleiben die Volumes erhalten.

```sh
docker compose -f compose.yaml -f infra/local.yaml stop
docker compose -f compose.yaml -f infra/local.yaml up -d --wait
```

## Funktionen und Grenzen

- Der Owner erstellt private Projekte und kann Konten im Team sperren. Die Projektleitung verwaltet Rollen, Einladungen und Kanäle. Private Kanäle sind nur für die bei der Erstellung ausgewählten Personen sichtbar. Gäste haben Lesezugriff.
- Der Chat unterstützt Live-Aktualisierung, Nachladen über die letzte Kanalposition, kanalbezogene Suche sowie Bilder und Videos. Je Nachricht sind sechs Dateien mit je 64 MiB in JPEG, PNG, WebP, MP4 oder WebM möglich. Videos erfordern einen vom Browser unterstützten Codec.
- Über **Auftrag** oder `/auftrag` lassen sich Aufgaben für Teammitglieder erstellen, zuweisen und abschließen. Änderungen erzeugen neue Revisionen. Im Bereich **Wissen** bestätigt die Projektleitung eine konkrete Fassung. Frühere Fassungen bleiben im Chat sichtbar.
- Die Oberfläche bietet Graphit und Frost sowie eine getrennte Einstellung für reduzierte Transparenz. Unter **Sitzungen & Ansicht** lassen sich eigene Sitzungen beenden.
- Die aktuelle Suche filtert den geladenen Kanal im Browser. Der Verlauf wird seitenweise vollständig geladen. Eine einzelne App-Instanz verteilt Live-Hinweise. Bei vielen Nachrichten sind serverseitige Suche und ein begrenzter sichtbarer Verlauf der nächste Schritt.
- Noch offen sind eine separate Instanz-Adminrolle, Rücksetzlinks für Mitglieder, das nachträgliche Ändern privater Kanalgruppen, Agentenprofile und Modellaufrufe, Jobsteuerung und Budgets, GitHub und MCP, Pilotimport und Lasttests. Die Oberfläche zeigt ausschließlich verfügbare Funktionen.

Der [Ausbauplan für KI-Agenten, Modellanbindungen, Kosten, MCP und GitHub](docs/KI-AUSBAU.md) beschreibt die nächste Version. Die [technischen Arbeitspakete](docs/KI-ARBEITSPAKETE.md) enthalten die Abhängigkeiten und Abnahmetests.

## Entwicklung

Nx steuert die Builds für Angular 22 und NestJS 12. Beide verwenden TypeScript 6.0 und gemeinsame Zod-Verträge. NestJS liefert das Browserpaket, die API und WebSockets über dieselbe Adresse aus. PostgreSQL 17 speichert Konten, Sitzungen und Projektdaten. Drizzle führt versionierte Migrationen beim Start unter einer Datenbanksperre aus.

| Verzeichnis      | Inhalt                                                                         |
| ---------------- | ------------------------------------------------------------------------------ |
| `apps/web`       | Angular, Tailwind, Spartan und Lucide, lokal eingebundene Schriftarten         |
| `apps/api`       | Better Auth, REST, Berechtigungen, Live-Verbindungen und privater Dateizugriff |
| `libs/contracts` | Validierung und gemeinsame Datentypen                                          |
| `libs/db`        | Serverseitiges Schema und SQL-Migrationen                                      |
| `infra`          | Container, lokaler Betrieb, Sicherung und Wiederherstellung                    |
| `tests/e2e`      | Playwright und eine isolierte PostgreSQL-Testinstanz                           |

Für die Arbeit direkt mit Node zuerst einmalig `npm run config:init` ausführen, sofern noch keine lokale Konfiguration vorliegt. Wenn die App schon in Docker läuft, zuerst den Dienst `relay-app` stoppen.

```sh
npm ci
docker compose -f compose.yaml -f infra/local.yaml up -d --wait relay-postgres
npm run build
npm start
```

Nach Schemaänderungen mit `npm run db:generate` eine neue Migration erzeugen und das generierte SQL prüfen. Bereits angewendete Migrationen unverändert lassen.

## Prüfungen

Für die Browserprüfung müssen Docker, FFmpeg mit libvpx und Chromium verfügbar sein. Der Test startet eine eigene Datenbank, nutzt Port 4399 und verwirft seine Testdaten anschließend. Mit `CHROMIUM_PATH` kann ein installiertes Chromium gewählt werden. Dann entfällt der Installationsschritt für den Browser.

```sh
npm ci
npx prettier --check .
npm run lint
npm run typecheck
npm test
npm audit --audit-level=high
npm run build
npx playwright install chromium
npm run test:e2e
```

Die Tests prüfen parallele Einrichtung und Einladungsannahme, Projektgrenzen, Medienzugriff, Rollenwechsel, Sperren, Revisionen, Neustarts und die Darstellung bei 320, 390, 768 und 1440 Pixeln. Automatisierte axe-Prüfungen decken einen Teil der Barrierefreiheit ab.
