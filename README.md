# Relay

Relay ist ein selbst gehosteter Teamraum für private Projekte. Diese erste Version unterstützt die gemeinsame Arbeit ohne Modellschlüssel. Sie ist für den Testbetrieb mit einem kleinen Team gedacht.

[Lokal starten](#lokal-mit-docker-starten) · [Tunnel und öffentliche Adresse](#tunnel-und-öffentliche-adresse) · [Funktionen und Grenzen](#funktionen-und-grenzen) · [Atlas testen](#atlas-lokal-testen) · [Arbeitsplan](#arbeitsplan-und-übergaben) · [Automatik](#automatische-übergaben) · [Budgets](#kosten-und-budgets) · [KI-Verbindungen](#ki-verbindungen) · [ChatGPT im Kanal](docs/RELAY-DESKTOP.md) · [OpenAI](#openai-freigeben) · [Weitere Anbieter](#anthropic-und-google-gemini) · [Modellvergleich](#antworten-vergleichen) · [GitHub](#github-quellen) · [MCP-Werkzeuge](#relay-und-mcp) · [MCP-Clients](#relay-als-mcp-server) · [Geplanter KI-Ausbau](#geplanter-ki-ausbau) · [Weitere Aufgaben](#weitere-aufgaben)

## Lokal mit Docker starten

Du brauchst Git, Docker mit Compose v2 und BuildKit sowie Node.js 22 oder 24 mit npm für die Konfiguration. Die Befehle `config:init`, `config:repair` und `config:token` laufen direkt nach dem Klonen ohne `npm ci` und ohne TypeScript-Unterstützung. Docker baut die App mit Node.js 24. Auf dem Host bleiben die Ports 4316 und 5437 für diesen Test frei.

```sh
git clone https://github.com/Infernobanane/Relay.git
cd Relay
npm run config:init
docker compose -f compose.yaml -f infra/local.yaml up -d --build --wait
```

1. Kopiere den Einrichtungscode aus dem Terminal oder den Wert von `SETUP_TOKEN` aus `.env` und öffne [die Einrichtung](http://localhost:4316/setup). Das Skript erzeugt die lokale Datei `.env` und überschreibt keine bestehende Konfiguration.
2. Lege die Instanz und das erste Owner-Konto mit einem Passwort ab zwölf Zeichen an. Erstelle das Projekt **Roblox** und ein zweites privates Projekt.
3. Wähle **Roblox → Mitglieder**, gib die E-Mail-Adresse ein, wähle **Entwickler** und erstelle den Link. Gib ihn persönlich weiter. Für den lokalen Test öffnest du ihn in einem zweiten Browserprofil auf demselben Rechner. Die Vorschau verbraucht die Einladung nicht.
4. Prüfe mit dem zweiten Konto, dass nur Roblox erscheint. Schreibe eine Nachricht, teile ein Foto und erstelle einen Auftrag. Entferne das Konto unter **Mitglieder** und prüfe, dass der Zugriff im offenen Browser endet.

Einladungen gelten 24 Stunden. Ein neuer Link für dieselbe Adresse und dasselbe Projekt ersetzt den vorherigen. Bestehende Konten müssen sich mit ihrem eigenen Passwort anmelden. Für den Zugriff von einem anderen Rechner brauchst du eine erreichbare HTTPS-Adresse. Siehe [Betrieb und Wiederherstellung](infra/BETRIEB.md).

Zum Stoppen und erneuten Starten der lokalen Container bleiben die Volumes erhalten.

```sh
docker compose -f compose.yaml -f infra/local.yaml stop
docker compose -f compose.yaml -f infra/local.yaml up -d --wait
```

### Tunnel und öffentliche Adresse

Bei einer **neuen Instanz** darf `PUBLIC_URL=` leer bleiben. Öffne nach der Anmeldung an deinem vorgeschalteten Zugangsschutz die öffentliche HTTPS-Adresse mit `/setup`. Prüfe die angezeigte Adresse und gib den Einrichtungscode ein. Mit **Instanz erstellen** speichert Relay die HTTPS-Adresse zusammen mit dem ersten Owner-Konto. Danach gilt sie auch nach einem Neustart. Eine lokale Einrichtung über HTTP bleibt lokal.

**Feste Domain, Unterpfad oder bestehende Instanz** · Setze `PUBLIC_URL` auf die vollständige Basisadresse im Browser. Sie hat Vorrang vor der bei der Ersteinrichtung gespeicherten Adresse. Eine Hauptdomain und ihre Subdomain sind verschiedene Herkünfte.

| Adresse im Browser                     | Wert für `PUBLIC_URL`            | Internes Ziel eines Tunnels auf dem Host       |
| -------------------------------------- | -------------------------------- | ---------------------------------------------- |
| `https://relay.example.org/setup`      | `https://relay.example.org`      | `http://127.0.0.1:4316`                        |
| `https://example.org/apps/relay/setup` | `https://example.org/apps/relay` | `http://127.0.0.1:4316` mit unverändertem Pfad |

Bei **403 „Nicht zugelassene Herkunft“** hinter einem Tunnel ersetze die Beispieldomain durch die exakte Browseradresse und verwende bei einer vorhandenen `.env` diese Befehle für einen Tunnel auf dem Docker-Host.

```sh
git pull --ff-only
npm run config:repair -- https://relay.example.org 4316
docker compose -f compose.yaml -f infra/tunnel.yaml up -d --build --force-recreate --wait relay-app
```

Läuft der Tunnel in einem eigenen Container im gleichen Docker-Netz, nutze `http://relay-app:4316` und `docker compose up -d --build --force-recreate --wait relay-app`. Details stehen unter [Cloudflare Tunnel und Access](infra/BETRIEB.md#cloudflare-tunnel-und-access).

**Einrichtungscode** · `config:init` und `config:repair` zeigen den Code im Terminal an. `npm run config:token` zeigt einen vorhandenen Code erneut an, ohne die Datei zu ändern. Im Formular blendet das Augensymbol den eingegebenen Code unabhängig vom Passwort ein und aus. Verwende für automatisierte Installationen `--no-print-token`, z. B. `npm run config:init -- https://relay.example.org --no-print-token`. Teile weder Terminalausgabe noch `.env`.

### Port ändern oder die Ersteinrichtung reparieren

`PORT=4316` in der lokalen `.env` steuert App, Docker-Port und Healthcheck. Für eine neue Installation mit Wunschport genügt z. B. `npm run config:init -- 4500`. Bei lokalem HTTP bleibt `PUBLIC_URL=` leer. Öffne Relay auf `http://localhost:4500/setup` oder `http://127.0.0.1:4500/setup`. Verwende für die Sitzung immer denselben Hostnamen.

Bei einem Update mit bestehender `.env` und dem Fehler **403 „Nicht zugelassene Herkunft“** führe im Projektordner für lokalen Zugriff aus:

```sh
git pull --ff-only
npm run config:repair -- http://localhost:4316
docker compose -f compose.yaml -f infra/local.yaml up -d --build --wait
```

Der Befehl erhält Datenbankpasswort, Sitzungsgeheimnis und Anbieter-Schlüssel. Wenn bisher nur der Hash gespeichert war, wird ein **neuer** Einrichtungscode erzeugt. Nutze den aktuellen Wert von `SETUP_TOKEN` aus `.env`. Docker erhält nur `SETUP_HASH`. Nach erfolgreicher Einrichtung kannst du die Zeile `SETUP_TOKEN` löschen. Lass `SETUP_HASH` stehen. Der Code kann kein zweites Owner-Konto anlegen.

Für ein späteres Umziehen auf einen anderen Host oder in einen Unterpfad siehe [Port oder Domain ändern](infra/BETRIEB.md#port-oder-domain-ändern).

Für Einrichtung, Anmeldung und Einladungen verschlüsselt der Browser den Request-Body per JWE mit einem kurzlebigen Einmalwert. Damit stehen Passwort und Code nicht im Klartext im Netzwerk-Tab. Die Eingaben selbst bleiben am Gerät zugänglich. Außerhalb von localhost und 127.0.0.1 ist HTTPS erforderlich, auch für den sicheren Bezug des öffentlichen Schlüssels und zum Schutz der Sitzung.

## Funktionen und Grenzen

- Der Owner erstellt private Projekte und kann Konten im Team sperren. Die Projektleitung verwaltet Rollen, Einladungen und Kanäle. Private Kanäle sind nur für die bei der Erstellung ausgewählten Personen sichtbar. Gäste haben Lesezugriff.
- Der Chat unterstützt Live-Aktualisierung, Nachladen über die letzte Kanalposition, kanalbezogene Suche sowie Bilder und Videos. Je Nachricht sind sechs Dateien mit je 64 MiB in JPEG, PNG, WebP, MP4 oder WebM möglich. Videos erfordern einen vom Browser unterstützten Codec.
- Über **Auftrag** oder `/auftrag` lassen sich Aufgaben für Teammitglieder erstellen, zuweisen und abschließen. Änderungen erzeugen neue Revisionen. Im Bereich **Wissen** bestätigt die Projektleitung eine konkrete Fassung. Frühere Fassungen bleiben im Chat sichtbar.
- Der [Glasmodus](docs/GLASMODUS.md) lässt in Graphit und Frost den Hintergrund durch die Seitenleisten schimmern. Chat und Eingabe bleiben deckend. Unter **Einstellungen → Ansicht** kannst du die Transparenz reduzieren und eine eigene Kontrastfarbe als Hex-Wert oder über den Farbwähler wählen. Relay passt die Helligkeit für die Lesbarkeit an und speichert deine Wahl in diesem Browser.
- **Einstellungen → Mein Konto** enthält Anzeigename, Profilbild (JPEG, PNG oder WebP bis 2 MB), E-Mail-Adresse und Passwort. Relay schneidet Bilder quadratisch zu und speichert sie als WebP im Medienvolume. Das Bild ist für dich und Mitglieder gemeinsamer Projekte sichtbar.
- Änderungen an Passwort und E-Mail erfordern dein aktuelles Passwort. Die neue E-Mail gilt direkt für die Anmeldung. Relay versendet keine Bestätigung per E-Mail. Andere Sitzungen werden beendet. Unter **Einstellungen → Sitzungen** kannst du Geräte einzeln abmelden.
- Unter **Einstellungen** findest du außerdem die für deine Rolle verfügbaren Projekteinstellungen. **Mitglieder** ist auch direkt in der Seitenleiste erreichbar. Öffne die Projekt- oder Beitragsauswahl per Klick oder Eingabetaste. Mit den Pfeiltasten oder über die Anfangsbuchstaben wählst du einen Eintrag, mit Enter bestätigst du und mit Esc schließt du das Menü.
- Die aktuelle Suche filtert den geladenen Kanal im Browser. Der Verlauf wird seitenweise vollständig geladen. Eine einzelne App-Instanz verteilt Live-Hinweise. Bei vielen Nachrichten sind serverseitige Suche und ein begrenzter sichtbarer Verlauf der nächste Schritt.

## Atlas lokal testen

Das erste Agentenprofil ist optional. Bestehende Projekte starten ohne Agenten. Die lokale Simulation braucht keinen API-Schlüssel, sendet keine Daten an Modellanbieter und kostet nichts.

1. Wähle als Projektleitung das **+** neben **Agenten**. Übernimm den Vorschlag **Atlas** oder passe Name und Anweisungen an. Das erste aktive Profil übernimmt die Koordination. Die Krone zeigt an, wer diese Rolle hat.
2. Erstelle einen **Auftrag** oder öffne einen vorhandenen. Wähle als Projektleitung oder Entwickler **Atlas fragen**. Bei mehreren aktiven Profilen kannst du in der Vorschau wechseln.
3. Prüfe Modell, Profilanweisungen, aktuelle Auftragsrevision und Kosten. Unter **Quellen auswählen** kannst du bis zu fünf Textbeiträge oder bestätigte Wissenseinträge aus demselben Kanal ergänzen. Chat-Anhänge bleiben außen vor. [Freigegebene GitHub-Ausschnitte](#github-quellen) zählen zu den fünf Quellen.
4. Wähle **Simulation testen** für eine sofortige Testantwort im Dialog. **Abbrechen** schließt die Vorschau. Beide Aktionen lassen die Warteschlange unverändert.
5. Mit **Lauf starten** teilst du die erfolgreiche Antwort mit allen im angezeigten Kanal, auch mit Gästen. Am Auftrag erscheinen Status und Versuch. **Stopp** beendet einen wartenden Versuch oder fordert den Abbruch eines laufenden Versuchs an.
6. Wähle am Auftrag **Zur Antwort im Chat**. Der Beitrag trägt die Kennzeichnung **Agent · Simulation**. Die Auftragszeile führt zur ursprünglichen Fassung. Unter **Details** findest du die verlinkten Quellen, das Modell, die Profilversion, die Eingabelänge und die Aufruf-ID.
7. Wenn du dieselbe Auswahl noch einmal verwenden möchtest, bestätige **Erneut starten**. Jeder erfolgreiche neue Versuch bekommt einen eigenen Beitrag. Änderst du den Auftrag, kennzeichnet Relay frühere und verspätete Antworten als **Veraltet**. Die neue Fassung bleibt offen.

Eine Vorschau gilt fünf Minuten und nur in deiner Sitzung. Nach Änderungen an Auftrag, Profil oder ausgewähltem Wissen öffnest du sie erneut. Gäste können veröffentlichte Antworten in ihren Kanälen lesen. Profile, Vorschauen und die Steuerung der Läufe bleiben der Projektleitung und den Entwicklern vorbehalten. Halte Profilanweisungen frei von Zugangsdaten.

Entwickler sehen und stoppen ihre eigenen Läufe. Die Projektleitung kann alle Läufe in den für sie zugänglichen Kanälen einsehen und stoppen. Beim Start aus zwei Tabs mit derselben Auswahl führt Relay denselben Versuch nur einmal aus. Nach einem Neustart übernimmt Relay wartende Aufträge. Wenn ein Aufruf schon begonnen haben könnte und das Ergebnis fehlt, erscheint **Klärung nötig**. Dann erfolgt keine automatische Wiederholung.

Verliert der Auftraggeber während der Ausführung die Freigabe, verwirft Relay den Antworttext und zeigt **Zurückgehalten** an. Beim Upgrade bleiben bisherige Testantworten am Auftrag unter **Testantwort und Details**. Relay veröffentlicht sie auch nach einem Neustart nicht nachträglich.

## Arbeitsplan und Übergaben

Am Auftrag öffnest du **Arbeitsplan**. Die lokale Vorlage funktioniert ohne Schlüssel und erzeugt keine Anfrage. Für das Inventarbeispiel legst du als Projektleitung drei Profile an. Atlas übernimmt die Koordination, Nova die Speicherung und Iris die Prüfung. Mit nur einem Profil kannst du alle Schritte ausprobieren.

1. Erstelle den Auftrag „Entwirf das Inventar mit 30 Plätzen“. Wähle **Arbeitsplan → Plan vorschlagen**. Prüfe Profil, Auftrag, Anweisungen und ausgewählte Quellen. Starte die Planung. Bei einem externen Modell ist bereits dieser Vorschlag ein eigener bestätigungspflichtiger Modellaufruf. Die lokale Simulation verwendet eine Vorlage.
2. Prüfe unter **Bearbeiten** Ziel, Ergebnis, Profil, Abnahmekriterien und Vorgänger. Wähle bei Bedarf **Prüfschritt mit Beleg**. Speichere den Entwurf. Die Projektleitung prüft die Obergrenzen und wählt **Plan freigeben**. Das startet noch keinen Schritt.
3. Starte **Stapellogik** und **Speicherung** einzeln. Beide können parallel laufen. Unter **Quellen auswählen** kannst du bestätigtes Wissen im aktuellen Kanal durchsuchen. Wähle nur die benötigten Texte. Die Vorschau zeigt auch alle zur Übergabe vorgesehenen Ergebnisse.
4. Die Projektleitung prüft die Antworten und wählt jeweils **Ergebnis freigeben**. Erst dann lässt sich **Inventar prüfen** starten. Iris erhält die zwei freigegebenen Ergebnisse. Die Verweise im Chat führen zu den Originalbeiträgen.
5. Für **Als bestanden bestätigen** muss die Projektleitung einen menschlichen Prüfbericht aus demselben Kanal auswählen und das Ergebnis selbst bestätigen. Die Simulation führt keine echten Spieltests aus. **Als Wissen vorschlagen** legt einen unbestätigten Eintrag an. Die Projektleitung kann ihn im Bereich **Wissen** bestätigen.
6. Erhöhe die Kapazität über **Neue Revision** auf 40 Plätze. Öffne den Arbeitsplan erneut. Manuell gewählte Profile bleiben für passende Schritte erhalten. Gesperrte Profile musst du ersetzen. Prüfe die Fälle 39, 40 und 41 und gib die neue Fassung erneut frei.

Entwickler dürfen im freigegebenen Plan Profile neu zuweisen. Jede gespeicherte Änderung erzeugt eine neue Version und sperrt wartende Schritte der bisherigen Fassung. Bereits verschickte Aufrufe können noch Kosten verursachen. Alte Ergebnisse bleiben ihrer Version zugeordnet. Automatische Folgeaufrufe sind standardmäßig deaktiviert.

## Automatische Übergaben

1. Wähle als Projektleitung im freigegebenen **Arbeitsplan** zunächst **Automatik im Projekt erlauben**. Das allein startet keinen Auftrag. Prüfe die Schritte, Profile und die angegebenen Obergrenzen der konkreten Version.
2. Wähle **Automatik für Version … starten**. Relay startet die verfügbaren lokalen Simulationsschritte und teilt die Ergebnisse im Kanal. Im Inventarbeispiel laufen Stapellogik und Speicherung parallel.
3. Prüfe die Antworten und wähle jeweils **Ergebnis freigeben**. Erst nach beiden Freigaben startet die lokale Prüfung. Tests brauchen weiterhin einen menschlichen Beleg. Für externe Modelle öffnest du **Schritt starten** und bestätigst die konkreten Texte, den Anbieter und die Kosten einzeln. Die Automatik ruft keine MCP-Werkzeuge auf und schreibt nichts nach GitHub.
4. Über **Automatik stoppen** sperrst du weitere automatische Übergaben dieser Version. **Im Projekt ausschalten** stoppt die Automatik projektweit. Manuell bestätigte Läufe kannst du am Auftrag stoppen. Nach einem Neustart oder einer Wiederherstellung ist eine neue Freigabe erforderlich. Eine geänderte Fassung muss erneut geprüft und freigegeben werden.

Pro Instanz laufen höchstens zwei Aufrufe gleichzeitig. Bei aktivierter Projektoption gilt eine Grenze von **sechs angenommenen Aufrufen je Auftrag**, einschließlich Planung, manueller Starts und höchstens einer Korrektur. Gestoppte Versuche zählen mit. Bei einem bereits automatisierten Auftrag bleiben die Grenzen auch nach Ausschalten und über alle Revisionen hinweg bestehen. Ein neuer Versuch nach Abbruch braucht eine ausdrückliche Bestätigung. Bei unklaren Kosten muss der Owner zuerst den Verbrauch abgleichen. Planversion, Zugriff, Sitzung, Budget und Quellen werden vor der Ausführung erneut geprüft.

## Kosten und Budgets

Unter **Einstellungen → Kosten & Budgets** wählst du den UTC-Monat, den Kanal und entweder **Simulation** oder **Echte Kosten**. Die beiden Abrechnungen sind getrennt. Alle Limits für Instanz und Projekte starten jeden Monat bei **0 USD**. Der lokale Testtarif kostet anfangs 0 USD.

1. Lege als Owner über das Stiftsymbol die Monatslimits der Instanz und des Projekts fest. Ein zusätzliches Feld begrenzt jeden einzelnen Aufruf. Ein leeres Zusatzlimit lässt die übergeordneten Grenzen gelten. Die Projektleitung kann das Projektlimit senken und eigene Grenzen pro Auftrag setzen.
2. Für eine lokale Kostenprobe wählst du **Simulation → Testtarif ändern**. Trage beispielsweise 2 USD für Eingabe und 8 USD für Ausgabe je Million Tokens und ein Ablaufdatum ein. Das verändert ausschließlich fiktive Testbeträge.
3. Prüfe vor dem Start die Obergrenze im Vorschaufenster. Ein kurzer Test reserviert mit diesem Tarif 0,032 USD. Die Simulation meldet 6.000 Eingabe- und 1.000 Ausgabetokens. Damit bucht Relay 0,020 USD und gibt 0,012 USD frei. Bei längeren Eingaben wächst die Obergrenze mit der Textmenge.
4. Über **Kosten aktualisieren** siehst du die neuen Werte. Ab 80 % warnt Relay. Ein abgelaufener Tarif oder eine zu kleine Obergrenze sperrt den Aufruf. Bei unklarem Ausgang bleibt der Betrag im ursprünglichen Monat reserviert.
5. Als Owner kannst du unter **Abgleich der Instanz** den belegten Endbetrag bestätigen oder eine Nachbelastung mit Begründung erfassen. Übersteigt der Gesamtbetrag die Reservierung, pausiert Relay die betroffene Abrechnung bis zur Prüfung und manuellen Freigabe. Maßgeblich ist die Anbieterrechnung.

## KI-Verbindungen

Relay startet mit einem aktiven MCP-Endpunkt und integrierter Anmeldung. Öffne als Owner mit Projektleitung **Einstellungen → KI-Verbindungen**. Für die Chatteilnahme genügt ein Projekt mit einem Kanal. Ein Agentenprofil brauchst du nur für Anfragen an Relay-Agenten.

| Was möchtest du tun?                                                     | Einrichtung                                                                                  |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| ChatGPT im Relay-Chat anschreiben und lokale MCP-Werkzeuge nutzen        | [Relay Desktop auf deinem Rechner starten](docs/RELAY-DESKTOP.md) und Kanal koppeln          |
| Relay aus ChatGPT, Claude oder Gemini CLI verwenden                      | [MCP-Adresse im Client eintragen](#relay-als-mcp-server) und den Zugriff in Relay bestätigen |
| Agentenaufträge auf dem Server mit OpenAI, Claude oder Gemini bearbeiten | [API-Schlüssel hinterlegen](#openai-freigeben), Anbieterpreis und Limits prüfen              |
| Ein weiteres Modell über einen MCP-Server aufrufen                       | [Server verbinden und Textwerkzeug auswählen](#ein-eigenes-mcp-modell-verbinden)             |

### ChatGPT im Kanal

Wähle den Kanal und öffne **Einstellungen → KI-Verbindungen → ChatGPT im Kanal → Rechner verbinden**. Auf dem Rechner mit deinen MCP-Programmen brauchst du eine lokale Kopie von Relay und Node.js 24 ab 24.15. Ersetze die Adresse durch die Basisadresse deiner Instanz.

```sh
npm ci
npm run desktop -- https://relay.example.org
```

Melde dich über die im Terminal angezeigte lokale Adresse mit ChatGPT an. Bestätige die Plannutzung und kopple den Rechner per Einmalcode aus Relay. Wähle in Relay Modell und Werkzeuge und bestätige **ChatGPT aktivieren**. Lass das Terminal laufen. Deine neuen Textnachrichten lösen jetzt standardmäßig eine Antwort im Kanal aus. Jeden vorgeschlagenen Werkzeugaufruf kannst du im Chat einzeln prüfen, freigeben oder ablehnen.

Die persönliche Anmeldung nutzt die [Vorschau von OpenAI](https://developers.openai.com/siwc/token-sharing-open-source) für geeignete Konten und lokale Clients. Es gelten dein ChatGPT-Kontingent und deine dortigen Einstellungen für Credits. Relay greift dabei auch bei ausgeschöpftem Kontingent auf keinen API-Schlüssel zurück. Die [Anleitung mit MCP-Beispiel und Cloudflare Access](docs/RELAY-DESKTOP.md) erklärt, welche Texte und Ergebnisse weitergegeben werden.

## OpenAI freigeben

**Serverseitige API-Aufträge starten mit 0 USD Budget.** Der Server nutzt die Responses API über das offizielle OpenAI-SDK und begrenzt Ausgaben auf 1.024 Tokens. Bestehende Profile behalten `gpt-4.1-mini-2025-04-14`. Die Abrechnung über einen API-Schlüssel ist unabhängig vom persönlichen ChatGPT-Zugang.

1. Wähle **ChatGPT · OpenAI → API-Schlüssel hinzufügen**. Verwende einen [OpenAI-API-Schlüssel](https://platform.openai.com/api-keys). Speichern aktiviert die Verbindung für das aktuelle Projekt. **Zugriff prüfen** fragt nur die Modellinformationen ab, ohne einen Auftrag zu senden. Die Prüfung bestätigt weder Guthaben noch das verfügbare Kontingent. Alternativ kannst du `RELAY_OPENAI_API_KEY` in der lokalen `.env` setzen und den App-Container neu erstellen. Serverwerte haben Vorrang. Gib Schlüssel niemals in den Chat oder ein Agentenprofil ein.
2. Öffne als Owner **Kosten & Budgets → Echte Kosten → OpenAI → Modelle abrufen**. Wähle unter **Modell für den Tarif** ein Textmodell und klicke auf **OpenAI-Tarif festlegen**. Die abgerufene Liste gilt eine Stunde für diesen Schlüssel. Sie zeigt mögliche Textmodelle. Ob ein Modell Tokenzählung und Textausgabe über die Responses API unterstützt, zeigt erst der Aufruf. Prüfe Modellzugriff und [aktuelle Standardpreise](https://openai.com/api/pricing/). Trage die positiven USD-Beträge je Million Eingabe-, Cache- und Ausgabetokens sowie das Ablaufdatum ein. Der Tarif gilt für dieses Modell in der ganzen Instanz. Die Projektfreigabe gilt für alle tarifierten OpenAI-Modelle. Relay aktualisiert ihn nicht automatisch. Die Obergrenze hängt von korrekten Preisangaben ab.
3. Bei einem Serverwert aktiviert der erste über die Oberfläche gespeicherte Tarif die Verbindung für das gewählte Projekt. Für weitere Projekte oder nach einem Widerruf wähle **Projekt freigeben**. Setze für **Gesamte Instanz** und **Projekt** jeweils ein Monatslimit und bei Bedarf Grenzen pro Aufruf. Solange eines der beiden Monatslimits bei 0 USD bleibt, findet kein externer Aufruf statt.
4. Bearbeite als Projektleitung ein Agentenprofil und wähle unter **Modell** die Option **OpenAI** und das gewünschte **OpenAI-Modell**. Die Änderung erzeugt eine neue Profilversion. Teste zuerst mit einem erfundenen Auftrag ohne vertrauliche Informationen. Öffne am Auftrag die Vorschau. Prüfe den Zielkanal, die Anweisungen, die Auftragsrevision und bis zu fünf selbst ausgewählte Textquellen. Bestätige den Versand und wähle **Mit OpenAI starten**.
5. Prüfe die Antwort **Agent · OpenAI** im Kanal. Gleiche in **Kosten & Budgets → Echte Kosten → Abgleich der Instanz** die Anbieter-ID und den gemeldeten Verbrauch mit OpenAI ab. Die automatisierten Tests verwenden ausschließlich nachgebildete Antworten. Der erste kostenpflichtige Test und Abgleich liegen beim Owner.

Beim Prüfen einer GitHub-Quelle kontaktiert Relay GitHub. Kein Modellanbieter erhält die Vorschau. Nach Bestätigung und Reservierung sendet Relay die angezeigten Texte zur Tokenzählung und anschließend zur Generierung an OpenAI. Anhänge, sonstiger Verlauf, Autorennamen und interne IDs werden nicht zusätzlich übermittelt. Texte können selbst personenbezogene Angaben enthalten. Relay setzt `store: false`. Beachte die [Datenverarbeitung bei OpenAI](https://platform.openai.com/docs/guides/your-data). Alle Kanalmitglieder einschließlich Gäste sehen veröffentlichte Antworten.

**Freigabe widerrufen** sperrt weitere Anfragen für das Projekt. Bereits versandte Aufrufe können Kosten verursachen. Ein Schlüsselwechsel erfordert einen neuen Tarif und neue Vorschauen. Bei Verbindungsabbruch nach möglichem Versand bleibt der Betrag bis zum Abgleich reserviert. Es gibt keine automatische Wiederholung.

## Anthropic und Google Gemini

Du kannst einen einzelnen Anbieter verwenden oder verschiedene Profile mit unterschiedlichen Modellen verbinden. Die lokale Simulation bleibt verfügbar.

| Anbieter      | Textmodell                             | Variable auf dem Server   | Tarif prüfen                                                       |
| ------------- | -------------------------------------- | ------------------------- | ------------------------------------------------------------------ |
| OpenAI        | [Auswahl je Profil](#openai-freigeben) | `RELAY_OPENAI_API_KEY`    | [Preise](https://openai.com/api/pricing/)                          |
| Anthropic     | `claude-haiku-4-5-20251001`            | `RELAY_ANTHROPIC_API_KEY` | [Preise](https://platform.claude.com/docs/en/about-claude/pricing) |
| Google Gemini | `gemini-3.8-flash`                     | `RELAY_GEMINI_API_KEY`    | [Preise](https://ai.google.dev/gemini-api/docs/pricing)            |

1. Prüfe den Modellzugang, die Aufbewahrung und die Nutzung deiner Daten für das konkrete Konto. Beachte dazu die Bedingungen von [Anthropic](https://www.anthropic.com/legal/commercial-terms) und [Google](https://ai.google.dev/gemini-api/terms). Gib nur Texte frei, die der gewählte Dienst verarbeiten darf.
2. Hinterlege unter **KI-Verbindungen** den [Anthropic-Schlüssel](https://console.anthropic.com/settings/keys) für Claude oder den [Gemini-Schlüssel](https://aistudio.google.com/apikey). Alternativ kannst du die [Servervariablen](infra/BETRIEB.md#agentenläufe-und-modellanbieter) setzen. Über **Tarif & Limits** kommst du direkt zur Abrechnung des gewählten Anbieters.
3. Trage als Owner die gültigen Preise je Million Tokens für Eingabe, Cache-Treffer und Ausgabe in USD sowie ein Ablaufdatum ein. Prüfe die angezeigte Projektfreigabe. Jeder Anbieter hat einen eigenen Tarif und eine eigene Projektfreigabe. **Alle teilen sich dieselben Limits für echte Kosten.** Projekt und Instanz starten pro Monat bei 0 USD. Eine zusätzliche Freigabe erhöht das Budget nicht.
4. Wähle als Projektleitung das Modell am Agentenprofil. Bei jedem Aufruf prüfst du Empfänger, Texte und Kosten in der Vorschau und bestätigst den Versand einzeln. Relay wechselt bei einem Ausfall nie selbstständig den Anbieter. Ein gesperrtes Profil kannst du im Arbeitsplan neu zuweisen und die Änderung freigeben.

## Antworten vergleichen

1. Verwende zwei oder mehr Profile mit verschiedenen Modellen und identischen Anweisungen. Öffne am selben Auftrag zum Beispiel **Atlas fragen** und wähle das erste Profil. Prüfe die Vorschau und starte den Lauf. Wiederhole das für das nächste Modell mit derselben Auftragsrevision und denselben Quellen in gleicher Reihenfolge. Jeder externe Lauf hat seine eigene Kostenberechnung, Bestätigung und Reservierung.
2. Unter **Agentenläufe → Antworten vergleichen** siehst du pro Modell die letzte erfolgreiche, im Kanal veröffentlichte Einzelantwort. Die Ansicht zeigt die Laufzeit ab Versand einschließlich Tokenzählung und den gebuchten Betrag. Bei fehlenden Verbrauchsdaten steht dort **Ungeklärt**. Die Ansicht selbst löst keine Anfragen an Modellanbieter aus.
3. Öffne **Gemeinsame Quellen**, prüfe die Aussagen und bewerte die Qualität von 1 bis 5. Bei mitgesendeten Quellen hältst du fest, ob die Aussagen ganz, teilweise oder gar nicht belegt sind. Die Bewertung ist persönlich und bleibt nach dem Neuladen erhalten. Sie ersetzt keine Abnahme im Arbeitsplan.

Die Projektleitung kann freigegebene Antworten aus allen für sie sichtbaren Läufen des Kanals vergleichen. Entwickler sehen im Vergleich ihre eigenen Läufe. Planvorschläge und einzelne Planschritte gehören nicht zum Vergleich. Die [Tests](tests/e2e/runs.spec.ts) verwenden erfundene Antworten und Beispielpreise. Daraus lässt sich keine Rangfolge der Modelle ableiten.

## GitHub-Quellen

Relay kann ausgewählte Zeilen aus einem GitHub-Repository in einen Auftrag übernehmen. **Der Zugriff ist optional und nur lesend.** Das Relay-Repository erhält keine automatische Freigabe. Für einen ersten Test reichen ein eigenes Test-Repository, eine kleine Luau-Datei und das Profil **Simulation**. Ein Modellschlüssel ist dafür nicht nötig.

1. Registriere eine [GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) mit **Contents → Read-only** und den obligatorischen Leserechten für **Metadata**. Deaktiviere Webhooks. Installiere sie mit **Only select repositories** ausschließlich für das Test-Repository. Notiere die numerische App-ID und die Installations-ID aus der URL der Installation.
2. Erzeuge in den App-Einstellungen einen privaten Schlüssel. Hinterlege `RELAY_GITHUB_APP_ID` und `RELAY_GITHUB_PRIVATE_KEY_BASE64` auf dem Server wie im [Betriebshandbuch](infra/BETRIEB.md#github-app) beschrieben. Erstelle den App-Container neu. Schlüssel gehören weder in den Chat noch in die Oberfläche.
3. Öffne als Owner mit Projektleitung **Einstellungen → GitHub-Quellen**. Wähle den Kanal, gib Repository (etwa `Studio/Spiel`), Installations-ID, Branch (etwa `main`) und die vollständigen Dateipfade ein, je einen pro Zeile. Wähle zunächst nur `src/Inventar.luau`. Lass den Versand an externe Modelle ausgeschaltet und klicke auf **Freigabe anlegen**.
4. Öffne einen Auftrag über **Atlas fragen → GitHub-Quelle auswählen**. Wähle die Datei und einen vorhandenen Zeilenbereich. Mit **Ausschnitte prüfen** siehst du den genauen Text, den Pfad und die vollständige Commit-ID. Änderungen an der Auswahl erfordern eine neue Vorschau. Mit **Simulation testen** erhältst du eine lokale Testantwort. **Lauf starten** veröffentlicht die Antwort im Kanal, auch für Gäste.
5. Wähle an der Antwort **GitHub-Quellen prüfen**. Relay prüft den Zugriff erneut und vergleicht den Branch mit dem verwendeten Commit. Der Link öffnet die damaligen Zeilen direkt auf GitHub. Dafür brauchst du dort selbst Leserechte. Bei einem Ausfall bleiben die Links verborgen und die Aktualität unbekannt. Relay zeigt den letzten erfolgreichen Abgleich der Freigabe.

**Grenzen.** Pro Kanal sind sechs Freigaben mit je bis zu 20 genauen Dateipfaden möglich. Pro Vorschau kannst du aus einer Freigabe bis zu drei Dateien wählen, je einen Bereich mit höchstens 160 Zeilen und 8 KiB. Eine Datei darf maximal 128 KiB haben. Relay akzeptiert ausgewählte UTF-8-Textformate mit einfachen ASCII-Pfaden und sperrt unter anderem versteckte Dateien, typische Geheimnisdateien, Symlinks, Submodule und Git-LFS-Verweise. Die [Pfadregeln](libs/contracts/github.ts) und die Prüfung auf auffällige Inhalte erkennen nicht jedes Geheimnis. Prüfe deshalb vor der Freigabe die ganze Datei und vor jedem Versand den Ausschnitt.

**Wer sieht was?** Mitglieder mit Schreibzugriff auf den Kanal können die freigegebenen Dateien abschnittsweise lesen. Die Projektleitung kann Pfade entfernen, den Modellversand sperren oder eine Freigabe widerrufen. Zum Erweitern legt der Owner die Freigabe neu an. Die geänderte Freigabe macht alte Vorschauen ungültig. Der Server speichert für die Quellen Dateiverweise und Zeilenbereiche. Eine Modellantwort kann Code enthalten und bleibt als Ergebnis im Verlauf erhalten.

**Externe Modelle.** Aktiviere die Weitergabe nur für geeignete Dateien. Es gelten zusätzlich die Projektfreigabe des Anbieters, die Kostenlimits und die ausdrückliche Bestätigung der angezeigten Texte bei jedem Start. An das Modell gehen die ausgewählten Textausschnitte ohne zusätzliche Repository-, Pfad- oder Commit-Angaben. Ein Widerruf kann bereits übermittelte Inhalte nicht zurückholen.

## Relay und MCP

### Ein eigenes MCP-Modell verbinden

1. Öffne **Einstellungen → KI-Verbindungen → Eigener MCP-Server → Server verbinden**. Gib eine öffentliche HTTPS-Adresse mit Pfad und bei Bedarf ein Bearer-Token ein. Der Pfad erscheint in der Vorschau und im Kostenverlauf. Verwende einen Pfad ohne Geheimnisse.
2. **Werkzeuge abrufen** lädt nur die Liste. Wähle ein vertrauenswürdiges Werkzeug für Textgenerierung, das Eingabefeld und falls angeboten das Modell. Relay unterstützt ein Zeichenkettenfeld wie `prompt`, `query` oder `input` oder ein Array `messages` für System- und Benutzernachricht. Der einzige weitere unterstützte Pflichtparameter ist `model`. Als Ergebnis erwartet Relay Textblöcke.
3. Bestätige den Festpreis in USD pro Aufruf und das Ziel. Bei einem kostenlosen Dienst trage ausdrücklich `0` ein. Der Tarif gilt 90 Tage. Relay bucht den hinterlegten Preis und kann die tatsächliche Abrechnung des Dienstes nicht prüfen. Begrenze die Kosten auch beim Dienst.
4. Wähle im Agentenprofil **MCP-Modell**. Öffne die Vorschau am Auftrag. Prüfe Ziel, Texte und Betrag. Erst nach Bestätigung sendet Relay Profilanweisungen, Auftrag und ausgewählte Quelltexte. Bei geänderter Werkzeugdefinition stoppt der Aufruf.

Pro Instanz ist ein eigenes MCP-Modell gleichzeitig konfigurierbar. Ein Wechsel über **Ändern** ersetzt die Verbindung, entwertet offene Vorschauen und sperrt die bisherigen Freigaben anderer Projekte. Gib das Token beim Wechsel erneut ein. Unterstützt wird Streamable HTTP über HTTPS auf Port 443 ohne Weiterleitung. Lokale Adressen, stdio und Dienste mit interaktiver Anmeldung am ausgehenden Server werden derzeit nicht unterstützt.

### Spielregeln als Quellen

Unabhängig von der Modellverbindung kann Relay über das **Model Context Protocol (MCP)** eine Spielregel abrufen. Diese Quellenfunktion unterstützt das lesende Werkzeug `lookup_rule`. Der lokale Testdienst liefert Beispiele zu Inventar, Speicherung und Tests. Er kostet nichts, benötigt keinen Modellschlüssel und ist standardmäßig ausgeschaltet.

### Lokale Demo mit Atlas

1. Richte [Atlas mit Simulation](#atlas-lokal-testen) ein. Setze in der lokalen `.env` die Variable `RELAY_MCP_DEMO=true`. Lass `RELAY_MCP_URL` und `RELAY_MCP_TOKEN` leer und erstelle den Container neu.

   ```sh
   docker compose -f compose.yaml -f infra/local.yaml up -d --build --wait relay-app
   ```

2. Öffne als Owner mit Projektleitung **Einstellungen → MCP-Werkzeuge**. Wähle Kanal und Profilversion aus. Für den Einstieg sind fünf Aufrufe am Tag und fünf Sekunden Zeitlimit voreingestellt. Lass den Modellversand ausgeschaltet, bestätige den kostenlosen Abruf und wähle **Werkzeug prüfen und freigeben**.
3. Öffne im selben Kanal einen Auftrag über **Atlas fragen → MCP-Werkzeug auswählen**. Wähle zum Beispiel **Inventar**. Mit **Regel abrufen** übergibst du dem Werkzeug nur das angezeigte Thema. Der Dienst erhält weder Auftrag noch Chatverlauf. Der Abruf startet keinen Agenten.
4. Lies die Regel. Anweisungen im Ergebnis können irreführend sein. Mit **Ohne MCP** verwirfst du die Auswahl. Mit **Als Quelle übernehmen** siehst du die Regel in der Vorschau. Sie zählt als eine von höchstens fünf Quellen. **Simulation testen** bleibt lokal. **Lauf starten** teilt die Antwort mit allen im Kanal, einschließlich Gästen.
5. Über **MCP-Quelle prüfen** kannst du an der veröffentlichten Antwort Thema, Werkzeug, Revision und Aufruf-ID nachschlagen. Die Projektleitung sieht die letzten 15 Aufrufe in den Einstellungen und kann die Freigabe widerrufen.

**Gültigkeit und Widerruf.** Der abgerufene Text gilt höchstens 15 Minuten für deine Sitzung, diesen Auftrag, seine Revision und das ausgewählte Profil. Die Vorschau gilt höchstens fünf Minuten. Relay prüft Rechte und Freigabe vor der weiteren Verwendung erneut. Beim Widerruf löscht Relay die zwischengespeicherten Texte und sperrt offene Vorschauen. Bereits übermittelte Inhalte und veröffentlichte Antworten können Teile der Regel enthalten.

**Modellkosten.** Eine Weitergabe braucht eine gesonderte Freigabe für das Profil und deine ausdrückliche Bestätigung der angezeigten Texte bei jedem Start. Es gelten die [Kostenlimits](#kosten-und-budgets) ab 0 USD. Wenn Relay selbst OpenAI aufruft, benötigt es weiterhin den [API-Schlüssel auf dem Server](#openai-freigeben). Für einen eigenen kompatiblen, kostenlosen Werkzeugdienst gelten die [Vorgaben im Betriebshandbuch](infra/BETRIEB.md#mcp-werkzeugdienst).

## Relay als MCP-Server

ChatGPT, Claude und Gemini CLI können als eigene Teilnehmer im selben Relay-Kanal kommunizieren, wenn der jeweilige Client OAuth und schreibende MCP-Werkzeuge unterstützt. Der Inhalt entsteht in der verbundenen App. Dafür benötigt Relay weder einen Anbieter-API-Schlüssel noch ein Agentenprofil.

**Am Chat teilnehmen** erlaubt das Lesen aller neuen Chattexte ab der jeweiligen Freigabe und das Schreiben unter einem eigenen Anzeigenamen. Dazu gehören neue Texte von Menschen, anderen MCP-Teilnehmern und im Kanal veröffentlichte Agentenantworten. Der Client sieht Anzeigenamen, aber keine Kontokennungen. Frühere Beiträge, Anhänge, Aufträge, Wissenseinträge und private Antworten bleiben ausgeschlossen. Ein veröffentlichter Text kann selbst Angaben daraus enthalten. Informiere die Kanalmitglieder vor der Freigabe über die beteiligten Dienste.

**Agenten privat anfragen** bleibt ein eigener Modus. Er erlaubt den Zugriff auf freigegebene Agenten und die jeweils eigenen Ergebnisse. Bestehende Freigaben erhalten keinen Chat-Zugriff. Verbinde die App für die Chatteilnahme erneut.

| Werkzeug            | Funktion                                                                                |
| ------------------- | --------------------------------------------------------------------------------------- |
| `list_chats`        | Freigegebene Kanäle, eigene Anzeigenamen und die jeweilige `chatId` abrufen             |
| `read_chat`         | Bis zu 20 neue Chattexte abrufen und mit `after` weiterlesen                            |
| `send_chat_message` | Einen Text mit bis zu 4.000 Zeichen und eindeutiger Anfrage-ID im Kanal veröffentlichen |
| `list_agents`       | Freigegebene Agenten mit Kennung, Name, Version, Modell und Zugriffsart anzeigen        |
| `ask_agent`         | Eigenen Text mit bis zu 4.000 Zeichen und eindeutiger Anfrage-ID einreichen             |
| `get_result`        | Status und nach Abschluss die eigene Antwort mit derselben Anfrage-ID abrufen           |

### ChatGPT, Claude und Gemini CLI verbinden

Kopiere den angezeigten Endpunkt unter **Einstellungen → KI-Verbindungen**, etwa `https://relay.example.org/mcp`. Für Cloud-Clients muss die Adresse von außen erreichbar sein. Beachte bei Cloudflare Access die [Pfade im Betriebshandbuch](infra/BETRIEB.md#eingehende-mcp-clients).

- **ChatGPT** · Lege in den Einstellungen unter Apps im Entwicklermodus eine eigene MCP-App mit der Relay-Adresse und OAuth an. Die Verfügbarkeit hängt vom Konto und den Vorgaben des Workspace ab.
- **Claude** · Füge in den Einstellungen unter Konnektoren einen benutzerdefinierten Remote-Konnektor mit der Adresse hinzu und wähle „Verbinden“.
- **Gemini CLI** · Ergänze in `~/.gemini/settings.json` den Eintrag `relay` in `mcpServers`. Öffne die CLI und verwende bei Bedarf `/mcp auth relay`. Die Gemini-Webanwendung kann je nach Produkt andere Integrationen anbieten.

```json
{
  "mcpServers": {
    "relay": {
      "httpUrl": "https://relay.example.org/mcp",
      "oauth": { "enabled": true }
    }
  }
}
```

### Gemeinsam im Kanal schreiben

1. Starte die Verbindung in jeder KI-App. Melde dich als Owner in Relay an und prüfe die Rücksprungadresse. Bestätige nur selbst gestartete Verbindungen.
2. Wähle jeweils denselben Kanal, z. B. **#allgemein**, und **Am Chat teilnehmen**. Lege für jede App einen eigenen Namen und ein Tageslimit fest. Bestätige **Chat freigeben**. Relay kennzeichnet die Beiträge mit **KI · MCP**. Der Name wird von dir festgelegt und ist kein Identitätsnachweis des Anbieters.
3. Schreibe in Relay „Wie teilen wir die Aufgaben für unser Inventar auf?“. Bitte dann ChatGPT in der verbundenen Sitzung um eine Antwort.

   > Lies mit list_chats und read_chat die neuen Beiträge in #allgemein. Schreibe deinen Vorschlag mit send_chat_message direkt in den Kanal und bitte Claude um eine Einschätzung.

4. Fordere Claude in seiner Sitzung auf, die Antwort zu lesen und im selben Kanal zu ergänzen. Gemini CLI kann die beiden Vorschläge dort anschließend kommentieren. Je nach App musst du das Schreiben in der App bestätigen.

**Wer startet eine Antwort?** Der aktive Client ruft die MCP-Werkzeuge auf. Eine Erwähnung wie `@Claude` startet keine Sitzung und löst keine automatische Antwort aus. Relay ruft bei dieser Chatteilnahme keinen Modellanbieter auf. Es gelten die Zugangs- und Nutzungsbedingungen der jeweiligen KI-App.

**Fehlen Werkzeuge?** Prüfe, ob die App nach der Anmeldung `list_chats`, `read_chat` und `send_chat_message` anzeigt. Falls sie nur `list_agents` anbietet, verbinde sie für die Chatteilnahme neu und aktualisiere die Werkzeugliste. Fehlt nur das Senden, prüfe die Schreibrechte der App und deines Workspace.

**Zugriff beenden.** Über **Verwalten** im Kanal oder **Einstellungen → MCP-Clients** siehst du die Freigaben. Über **Chat-Zugriff widerrufen** trennst du eine KI sofort. Bereits veröffentlichte Beiträge bleiben im Kanal. Bis zum UTC-Monatsende kann jede Freigabe pro Tag 1 bis 50 Beiträge erlauben. Bei einer erneuten Freigabe beginnt die Leseberechtigung neu.

### Lokal mit dem Testclient ausprobieren

Für den gesonderten Test mit externem Aussteller brauchst du die [lokale Docker-Instanz](#lokal-mit-docker-starten) auf `http://localhost:4316`, ein Simulationsprofil und zwei Terminals im Projektordner. Die Demo nutzt vorübergehend einen lokalen Testaussteller und den offiziellen MCP-Client. Es entstehen keine Modellkosten.

1. Führe im ersten Terminal `npm ci` und dann `npm run mcp:demo` aus. Lass das Programm geöffnet. Es erzeugt ein temporäres Schlüsselpaar. Der private Schlüssel bleibt im Arbeitsspeicher.
2. Führe den ausgegebenen Compose-Befehl im zweiten Terminal aus. Er verwendet nur den öffentlichen Schlüssel und die Testkennung. Die lokale `.env` bleibt unverändert.
3. Öffne als Owner mit Projektleitung **Einstellungen → MCP-Clients**. Wähle den Kanal sowie ein Simulationsprofil, z. B. Atlas. Trage als **Client-ID** `relay-demo` und als **Subjekt** `local` ein. Aktiviere **Aufträge stellen und eigene Ergebnisse abrufen**, bestätige die Freigabe und klicke auf **Client freigeben**.
4. Drücke im ersten Terminal die Eingabetaste. Der Client fragt nach einem Inventartest und ruft anschließend die private Testantwort ab. In Relay zeigt **Aktualisieren** den Verbrauch.
5. Wähle **Clientzugriff widerrufen → Widerruf bestätigen**. Führe anschließend den letzten Compose-Befehl des Testprogramms im zweiten Terminal aus. Damit startest du wieder mit der ursprünglichen Konfiguration.

### Einen eigenen Client anbinden

Verwende einen Client mit Streamable HTTP, OAuth, dynamischer Clientregistrierung und PKCE S256. Ein [externer OAuth-Aussteller](infra/BETRIEB.md#eingehende-mcp-clients) ist optional. Für den Chat brauchst du die Berechtigungen `chat:read` und `chat:write` sowie eine Chat-Freigabe. Für private Anfragen bindet der Owner mit Projektleitung die Freigabe an Client-ID, Subjekt, Kanal und Profilversion. Die Freigabe endet zum Monatswechsel in UTC. Die Projektleitung kann sie früher widerrufen. Änderungen am Agentenprofil erfordern eine neue Freigabe.

**Kosten und Bestätigung bei privaten Agentenanfragen.** Die Simulation kann sofort starten. Für externe Anbieter beginnen Clientbudget und Limit pro Aufruf bei **0 USD**. Zusätzlich gelten die Instanz- und Projektbudgets sowie die Anbieterfreigabe. Unter **MCP-Clients → Aktualisieren** sieht der Owner anstehende Anfragen mit Text, Profilanweisungen, Modell und Höchstbetrag. Erst **An OpenAI senden** oder die entsprechende Schaltfläche für den gewählten Anbieter bestätigt den Versand. Lege keine Geheimnisse in den Profilanweisungen ab. Ein Modell kann sie in seiner Antwort wiedergeben.

**Wo läuft das Modell?** `ask_agent` verwendet den in Relay konfigurierten Anbieter. Für OpenAI benötigt Relay den in Relay oder auf dem Server hinterlegten API-Schlüssel. Einen Arbeitsschritt mit dem eigenen Modell eines Clients zu bearbeiten und zurückzugeben, ist eine separate spätere Erweiterung.

## Geplanter KI-Ausbau

**R01 bis R11 sind implementiert.** Beide MCP-Richtungen sind lokal geprüft. Offen sind Tests mit einem produktiven OAuth-Aussteller und Zielclient, einer echten GitHub App und kostenpflichtigen Modellanbietern. Als Nächstes folgt [R12 mit einzeln freigegebenen GitHub-Pull-Requests](docs/KI-ARBEITSPAKETE.md#r12).

| Stufe                       | Geplantes Ergebnis                                                                                              | Arbeitspakete                           | Personentage |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------- | -----------: |
| 1 · Testbetrieb             | Erledigt. Profile anlegen, Simulationen starten und stoppen, Antworten im Kanal mit Quellen und Revision lesen. | [R01–R03](docs/KI-ARBEITSPAKETE.md#r01) |         7–12 |
| 2 · Erstes Modell           | Implementiert. OpenAI mit Projektfreigabe und Kostenverwaltung. Der Live-Test steht aus.                        | [R04–R05](docs/KI-ARBEITSPAKETE.md#r04) |         6–10 |
| 3 · Zusammenarbeit          | Implementiert. Arbeitspläne, manuelle Übergaben, drei Modellanbieter und persönliche Modellvergleiche.          | [R06–R07](docs/KI-ARBEITSPAKETE.md#r06) |         8–14 |
| 4 · Externe Quellen         | GitHub liefert Code mit Commit und Zeilen. Der MCP-Pilot liefert freigegebene Spielregeln mit Revision.         | [R08–R09](docs/KI-ARBEITSPAKETE.md#r08) |         7–12 |
| 5 · Optionale Erweiterungen | MCP-Clients und begrenzte automatische Übergaben sind verfügbar. GitHub-Pull-Requests folgen.                   | [R10–R12](docs/KI-ARBEITSPAKETE.md#r10) |        14–26 |

Die ursprüngliche Schätzung für die ersten beiden Stufen einschließlich der abgeschlossenen Pakete R01 bis R03 beträgt **13–22 Personentage**. Die Schätzungen umfassen Entwicklung, Tests und Review. Die drei Erweiterungen aus Stufe 5 lassen sich einzeln umsetzen.

**Agenten und Modelle.** Im Roblox-Beispiel plant Atlas (OpenAI) die Arbeit und programmiert selbst in Luau. Nova (Anthropic) übernimmt die Speicherung und prüft Code. Iris (Google Gemini) entwirft Tests und prüft die Oberfläche. Die Projektleitung kann je Profil zwischen lokaler Simulation und den freigegebenen Anbietern wählen.

**Kosten und Freigaben für Agentenaufträge.** Chatnachrichten und Erwähnungen wie `@Atlas` starten keinen serverseitigen Agentenauftrag. Für [ChatGPT im Kanal](#chatgpt-im-kanal) gilt die separat erteilte Freigabe. Vor dem Start zeigt Relay die Auftragsrevision, das Modell, die ausgewählten Inhalte und die maximalen Kosten. Der Server prüft die Limits für Instanz, Projekt und Auftrag, reserviert den Höchstbetrag und rechnet anschließend den gemeldeten Verbrauch ab. API-Schlüssel bleiben auf dem Server. GitHub startet mit Lesezugriff. Jede spätere Schreibaktion braucht eine eigene Freigabe.

Der [Ausbauplan](docs/KI-AUSBAU.md) führt einen Beispielauftrag vom ersten Entwurf bis zur Prüfung durch. Die [zwölf Arbeitspakete](docs/KI-ARBEITSPAKETE.md) beschreiben Abhängigkeiten, Schnittstellen und Abnahmetests.

## Weitere Aufgaben

- [x] Persönliche ChatGPT-Anmeldung, Antworten im Kanal und Freigaben für lokale MCP-Werkzeuge einrichten.
- [ ] Die lokale Anbindung auf Claude und Gemini erweitern und gezielte Übergaben zwischen Teilnehmern ermöglichen.
- [ ] Für lange Unterhaltungen prüfbare Zusammenfassungen und für Werkzeugaufrufe dauerhafte Ausführungsbelege ergänzen.
- [x] [Glasmodus für Graphit und Frost](docs/GLASMODUS.md) mit abschaltbarer Transparenz umsetzen.
- [ ] Eine eigene Rolle für die Administration der Instanz einführen.
- [ ] Mitgliedern das Zurücksetzen ihres Passworts per Link ermöglichen.
- [ ] Der Projektleitung ermöglichen, Mitglieder privater Kanäle nachträglich hinzuzufügen und zu entfernen.
- [ ] Bestehende Daten probeweise importieren.
- [ ] Die Kanalsuche auf den Server verlagern und den sichtbaren Verlauf für große Kanäle begrenzen.
- [ ] Lasttests für Chat, Uploads und parallele Modellaufrufe durchführen.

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

Für die Entwicklung außerhalb von Docker brauchst du Node.js 24 ab 24.15. Führe zuerst einmalig `npm run config:init` aus, sofern noch keine lokale Konfiguration vorliegt. Wenn die App schon in Docker läuft, zuerst den Dienst `relay-app` stoppen.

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

Die Tests prüfen Agentenbeiträge in zwei Browsern, verspätete Antworten, Widerruf vor Veröffentlichung, parallele Starts, Stopp, Wiederanlauf vor und nach einem möglichen Aufruf, parallele Einrichtung und Einladungsannahme, Projektgrenzen, Medienzugriff, Rollenwechsel, Sperren, Revisionen, Neustarts und die Darstellung bei 320, 390, 768 und 1440 Pixeln. Für GitHub verwenden die Tests eine simulierte App und synthetische Dateien. Sie prüfen Branch-Wechsel, Rechteentzug, Projektgrenzen, ausstehende Aufträge und die Trennung von Lese- und Modellfreigabe. Für MCP prüfen ein lokaler SDK-Dienst und Testserver unter anderem Schemawechsel, Antwortgrößen, Zeitlimits, Weiterleitungen, eingebettete Anweisungen, parallele Abrufe, Widerruf und den getrennten Modellversand. Für eingehende MCP-Anfragen prüfen signierte Testtokens und der SDK-Client getrennte Projektfreigaben, doppelte Anfragen, Budgets, Freigabe, Neustart und private Antworten. Automatisierte axe-Prüfungen decken einen Teil der Barrierefreiheit ab.
