# Relay · Technische Arbeitspakete für den KI-Ausbau

Diese Liste konkretisiert den [Ausbauplan](KI-AUSBAU.md). **R01 bis R11 sind implementiert. Offen sind der Test mit einer echten GitHub App, die Anbindung eines produktiven OAuth-Ausstellers samt Zielclient, die kostenpflichtigen Abnahmetests mit den Modellanbietern und R12.** Die Bezeichnungen R01 bis R12 dienen der Planung im Repository. Die Reihenfolge folgt den Abhängigkeiten. Echte Aufrufe sind ohne Schlüssel, Tarif, Projektfreigabe, Budget und Bestätigung gesperrt.

| Paket       | Liefergegenstand                                     | Benötigt                                     |
| ----------- | ---------------------------------------------------- | -------------------------------------------- |
| [R01](#r01) | Profil, Quellenprüfung und Vorschau mit Testanbieter | Bestehende Teaminstanz                       |
| [R02](#r02) | Warteschlange, Stopp und Neustart                    | R01                                          |
| [R03](#r03) | Agentenantwort im Chat und Revisionsschutz           | R02                                          |
| [R04](#r04) | Preise, Reservierungen und Abrechnung                | R02, R03                                     |
| [R05](#r05) | Erster echter Textanbieter                           | R04                                          |
| [R06](#r06) | Manuelle Planung und Übergaben                       | R03, R04                                     |
| [R07](#r07) | Weitere Modellanbieter und Vergleichstests           | R05                                          |
| [R08](#r08) | GitHub lesen und Quellen verlinken                   | R05                                          |
| [R09](#r09) | Relay als MCP-Client                                 | R05                                          |
| [R10](#r10) | Relay als MCP-Server                                 | R05, gemeinsames Berechtigungsmodell aus R09 |
| [R11](#r11) | Begrenzte automatische Übergaben                     | R05, R06                                     |
| [R12](#r12) | Freigegebener GitHub-Pull-Request                    | R08                                          |

R06 lässt sich vollständig mit simulierten Profilen erproben. R08 und R09 können getrennt aktiviert werden. Die GitHub-App funktioniert unabhängig von MCP. Automatische Übergaben erfordern weder externe MCP-Clients noch Schreibzugriff auf GitHub.

## Anschlüsse im aktuellen Code

| Vorhandene Stelle                                                                                            | Geplante Änderung                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Drizzle-Schema](../libs/db/schema.ts)                                                                       | Ein bestehender Eintrag vom Typ `task` bleibt der Auftrag. Ein Lauf referenziert dessen konkrete Zeile in `entry_revisions`. `entries.assigneeId` bleibt für Menschen reserviert.  |
| [Chat](../apps/api/src/chat/chat-controller.ts) und [Aufgaben](../apps/api/src/tasks/entries-controller.ts)  | Menschen und Agenten nutzen dieselbe [Vergabe der Kanalposition](../apps/api/src/chat/append-message.ts). Beim Revisionswechsel im selben Datenbankvorgang alte Freigaben sperren. |
| [Kanalrechte](../apps/api/src/access/permissions.ts)                                                         | Die Prüfung um die aktive Identität, Profil- und Werkzeugfreigaben, Empfängerkreis und erlaubte Datenweitergabe ergänzen. Dieselbe Prüfung gilt für Warteschlange und direkte API. |
| [Live-Verbindung](../apps/api/src/chat/live.ts) und [Angular-Feed](../apps/web/src/app/chat/channel-feed.ts) | Die Hinweise `refresh`, `agents` und `runs` lösen getrennte, berechtigungsgeprüfte Abrufe aus. Statusänderungen brauchen keine neue Nachricht.                                     |
| [Verträge](../libs/contracts/relay.ts) und [App-Start](../apps/api/src/main.ts)                              | Zod-Verträge für Eingaben, Ergebnisse und Fehler ergänzen. Neue Module registrieren. Die bestehende Origin-Prüfung für Browseranfragen beibehalten.                                |

Für den Pilotbetrieb reichen die beiden bestehenden Container. Bis zu zwei Worker im NestJS-Prozess holen Jobs aus PostgreSQL. Ein zweiter App-Prozess setzt später eine instanzübergreifende Verteilung der Live-Hinweise voraus.

## R01

### Einen Auftrag mit Atlas vorbereiten

**Umgesetzt.** Die [Anleitung für den lokalen Test](../README.md#atlas-lokal-testen) zeigt die Einrichtung und die Vorschau. Die Simulation ist auf das lokale Textmodell `relay-test-v1` beschränkt.

Die Projektleitung legt Profile unter `POST /api/v1/projects/{projectId}/agents` an. Änderungen per `PATCH /api/v1/projects/{projectId}/agents/{id}` benötigen die aktuelle Version. Über `GET /api/v1/projects/{projectId}/agents` sieht die Projektleitung alle Profile, Entwickler sehen nur aktive Profile. Ein Live-Hinweis `agents` veranlasst die berechtigten Browser, die Liste neu zu laden.

`POST /api/v1/channels/{channelId}/entries/{entryId}/preview` nimmt `profileId`, Profilversion `version`, Auftragsrevision `revision` und bis zu fünf Nachrichten-IDs in `sourceIds` entgegen. Der Server liest die Texte und speichert für die Vorschau Referenzen, Kostenobergrenze, Tarif und Ablaufzeit. Nach fünf Minuten verfällt sie. Die stündliche Bereinigung entfernt abgelaufene Einträge. `POST` an denselben Pfad mit `/{previewId}/simulate` prüft Sitzung, Person, Kanalrechte, Versionen und Quellen erneut. Die Antwort des Schnelltests bleibt im Dialog. Der Schnelltest legt keinen Job an.

- [x] In `libs/db` eine neue Migration für `provider_connections`, `project_connections`, `agent_profiles`, `agent_profile_versions` und die Zuordnung des Leitungsprofils erstellen. Bestehende Projekte starten mit deaktivierter KI. Alte Migrationen bleiben unverändert.
- [x] In `libs/contracts` Profil, Modellfähigkeiten, Quellenauswahl und Vorschau validieren. Die öffentliche Verbindungsansicht enthält ausschließlich freigegebene Metadaten.
- [x] In `apps/api/src/providers` einen deterministischen Testanbieter ohne Netzwerk einrichten. Er liefert nachvollziehbare Testwerte für Erfolg, Fehler, Verzögerung und fehlende Verbrauchsdaten.
- [x] In `apps/api/src/orchestration` aus Auftrag, erwarteter Revision und Profilversion serverseitig eine Vorschau bilden. Quellen einzeln prüfen. Das Resultat an Person, Kanal, Revision, Profilversion und kurze Gültigkeit binden.
- [x] In `apps/web/src/app/agents` die Profilverwaltung für die Projektleitung und am Auftrag eine Vorschau mit „Simulation“ und „Abbrechen“ einbauen.

**Abnahme.** Die Projektleitung richtet Atlas im Projekt Roblox ein. Der Entwickler sieht Revision 1, Modell, ausgewählte Texte und 0,00 Kosten. Abbrechen hinterlässt keinen Job. Ein Gast darf keine Vorschau anfordern. Eine fremde Quell-ID ergibt dieselbe Antwort wie eine unbekannte ID. Ein Netzwerktest bestätigt null externe Anfragen.

## R02

### Ausführungen eindeutig starten und stoppen

**Umgesetzt.** Pro Lauf gibt es aktuell einen Schritt. Die Warteschlange bedient lokale Simulationen und freigegebene OpenAI-Aufrufe. Der Schnelltest aus R01 bleibt unabhängig von der Warteschlange verfügbar.

1. `POST /api/v1/channels/{channelId}/runs` prüft die `previewId` und liefert `runId`, `stepId`, `planVersion` und den letzten Versuch. Die Vorschau gehört zu einer Person und Sitzung. Für dieselbe Person, Auftragsrevision, Profilversion und geordnete Quellenauswahl entsteht ein gemeinsamer Plan. Die Vorbereitung führt ihn noch nicht aus.
2. `POST /api/v1/runs/{runId}/steps/{stepId}/start` verlangt den Header `Idempotency-Key` als UUID und im Body `previewId`, `planVersion` und `attempt` ab 1. Die Freigabe für den Kanal erfolgt über `publishToChannel` wie in [R03](#r03) beschrieben. Der Server prüft die aktuelle Freigabe und antwortet mit `202`, `jobId`, `state` und `attempt`. Derselbe Schlüssel und Inhalt liefern dieselbe Aufruf-ID. Bei verändertem Inhalt unter demselben Schlüssel folgt `409`. Ein neuer Versuch benötigt die nächste Nummer und einen beendeten Vorgänger.
3. `GET /api/v1/channels/{channelId}/runs` liefert die Versuche mit Status und Ergebnis. Die Projektleitung sieht alle im zugänglichen Kanal, Entwickler nur eigene, Gäste keine. Die Oberfläche ordnet jeden Versuch seiner ursprünglichen Revision zu.
4. `POST /api/v1/runs/{runId}/stop` erwartet die konkrete `jobId`. Ein wiederholter Stopp trifft dadurch keinen späteren Versuch.

**Datenmodell.** Die [Migration](../libs/db/migrations/0002_run_queue.sql) verknüpft `runs` mit Auftragsrevisionen und `run_steps` mit Profilversionen. Beide Enden einer Abhängigkeit in `step_dependencies` gehören zum selben Lauf. Jeder Versuch erhält genau eine Zeile in `jobs`. Mehrere Browseranfragen können über `job_requests` auf dieselbe Zeile zeigen. `audit_events` speichert Aktion, Akteur, Zeitpunkt, Aufruf-ID, Status und Grund ohne Auftragstext oder Zugangsdaten.

**Ausführung.** Die [Worker](../apps/api/src/orchestration/worker.ts) übernehmen wartende Jobs mit `FOR UPDATE SKIP LOCKED`. Die Zuordnung gilt 30 Sekunden. Vor dem Aufruf prüfen sie Kontosperre, Sitzung, Projekt- und Kanalzugriff, Schreibrecht, Quellen, Profil, Anbieter und Revision erneut. Die Markierung `dispatching` wird vor dem Aufruf festgeschrieben. Die Simulation läuft außerhalb der Transaktion. Nur der zuständige Worker darf das Ergebnis speichern.

| Ausgangslage                          | Verhalten                                                                                                                                                                                 |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wartend oder übernommen               | Stopp führt zu `cancelled`. Nach einem Absturz kann ein anderer Worker nach Ablauf der Zuordnung übernehmen.                                                                              |
| Rechte entzogen oder Inhalte veraltet | Der Job endet vor dem Aufruf mit `blocked`. Eine neue Freigabe erfordert eine aktuelle Vorschau.                                                                                          |
| Aufruf begonnen                       | Stopp setzt `stopping` und fordert den lokalen Abbruch an. Nach dem Abbruch folgt `cancelled`. Bleibt der Ausgang nach Ablauf der Zuordnung offen, folgt `uncertain` mit „Klärung nötig“. |
| Ergebnis gespeichert                  | Testantwort und Eingabelänge bleiben unter der Aufruf-ID abrufbar. Ein Neustart wiederholt den Aufruf nicht.                                                                              |

Die [Integrationstests](../tests/e2e/runs.spec.ts) prüfen parallele Starts, konkurrierende Worker, Sitzungswiderruf, Rollenwechsel, neue Revisionen, geändertes Wissen, gezielten Stopp und einen Prozessabbruch während der Simulation.

## R03

### Antworten als eigene Beiträge anzeigen

**Umgesetzt.** Die Vorschau nennt den Zielkanal und erklärt, dass Gäste mit Kanalzugriff das Ergebnis lesen können. Beim bestätigten Start sendet der Browser `publishToChannel: true`. Ohne dieses Feld bleibt das Ergebnis am Auftrag. Die Freigabe ist an den Versuch und seinen Anfrageschlüssel gebunden. Ein zweiter Start desselben Versuchs mit anderer Sichtbarkeit ergibt `409`.

**Speicherung.** Die [Migration](../libs/db/migrations/0003_agent_messages.sql) setzt die Herkunft bestehender Nachrichten auf `human` und lässt vorhandene Jobs ohne Veröffentlichungsfreigabe. Ein Datenbank-Check verlangt für Menschen die Benutzer- und Client-Nachrichten-ID, für Agenten ausschließlich eine Aufruf-ID. Diese ID ist eindeutig und über einen Fremdschlüssel an denselben Kanal gebunden. Die [Schreibroutine](../apps/api/src/chat/append-message.ts) sperrt den Kanal für die Positionsvergabe. Ergebnis, Status, Beitrag und Prüfprotokoll werden gemeinsam gespeichert. Erst danach sendet Relay die Live-Hinweise. Der normale Nachrichten-Endpunkt akzeptiert keine Angaben zur Herkunft.

**Rechte und Revisionen.** Vor der Veröffentlichung prüft der Worker erneut Konto, Sitzung, Schreibrecht, Kanal, Profilversion und Quellen. Nur menschliche Beiträge und aktuell bestätigtes Wissen aus diesem Kanal sind als zusätzliche Quellen zugelassen. Bei Widerruf endet der Job mit `blocked` und `withheld: true`. Der Text wird verworfen. Der Verlauf blendet die Quellen aus und zeigt die Eingabelänge nur der Projektleitung. Eine neuere Auftragsrevision allein sperrt die Veröffentlichung einer bereits begonnenen Antwort nicht. Die Antwort bleibt mit der ursprünglichen Nachrichten-ID verknüpft und trägt die Kennzeichnung **Veraltet**. Sie ändert weder den Auftrag noch eine Freigabe.

**Anzeige.** `GET /api/v1/channels/{channelId}/messages` liefert die Herkunft und bei Agenten den Namen der gespeicherten Profilversion. Das Feld `agent` enthält Aufruf-ID, Profil-ID und Version, Modell, Auftrag, Revision, ursprüngliche Nachrichten-ID, Quellen-IDs und Eingabelänge. Zeitpunkt und Kanalposition stehen am Beitrag. Über `messageId` verlinkt der Lauf die veröffentlichte Antwort. Die Laufhistorie bleibt separat geschützt. Der Browser stellt Antworten als Text dar. Erwähnungen, Befehle und HTML lösen keine Aktionen aus.

**Abnahme.** Die [Browser- und API-Tests](../tests/e2e/runs.spec.ts) prüfen zwei Sitzungen, Wiederverbindung, private Kanäle, Rollen, einen Widerruf während des Aufrufs, veraltete Antworten und unveränderte Profilnamen in historischen Beiträgen. Die [Teamtests](../tests/e2e/team.spec.ts) prüfen den Chat ohne Agenten und den Medienzugriff.

## R04

### Geld vor dem Versand reservieren

**Umgesetzt.** Die [Kostenverwaltung](../README.md#kosten-und-budgets) hat getrennte Abrechnungen für lokale und echte Aufrufe. Die [Migration](../libs/db/migrations/0004_billing.sql) führt Beträge mit zwölf Nachkommastellen ein. Die [Abrechnung](../apps/api/src/billing/ledger.ts) sperrt je Abrechnung zuerst die Steuerung und dann Instanz, Projekt und Auftrag. Die Vorschau bindet den Tarif und die Obergrenzen. Alte Vorschauen und noch nicht versandte Jobs ohne Reservierung brauchen eine neue Freigabe. Eine unbekannte Nutzung bleibt reserviert. Die Aufruf-ID und ein eindeutiger Buchungsschlüssel schützen vor doppelten Buchungen.

Über `GET /api/v1/projects/{projectId}/usage?channelId=…&book=simulation&month=YYYY-MM` erhält die Oberfläche die zulässigen Summen. Der Monat ist optional. `PATCH /projects/{projectId}/budgets` ändert die Grenzen im laufenden UTC-Monat. Nur der Owner verwaltet Testtarife, Abgleich und Freigabe nach einer Sperre. Die [Integrationstests](../tests/e2e/runs.spec.ts) prüfen das Rechenbeispiel, Ablauf, Stopp, doppelte Nachbelastung und die Zuordnung zum ursprünglichen Monat.

`price_versions` speichert je Anbieter und Modell die Gültigkeit, Währung, Preisquelle und Abrechnungseinheiten. `budget_periods`, `budget_reservations` und `usage_events` bilden Limits, offene Beträge und tatsächliche Buchungen ab. Geldbeträge als präzise PostgreSQL-Dezimalwerte und im API-Vertrag als Dezimalstrings übertragen. Rundung für die Anzeige getrennt von der Buchung behandeln.

1. Alle Eingabebestandteile einschließlich Anweisungen, Werkzeugbeschreibungen und Quellen begrenzen. Maximale Ausgabetokens beim Anbieter setzen. Kosten für Cache, zusätzliche Rechentokens und Werkzeuge nach dem konkreten Tarif berücksichtigen. Bei unklarer Obergrenze blockieren.
2. Pro Aufruf die maximalen Kosten mit einer bestimmten Preisversion ermitteln. Eine veränderte Kalkulation erfordert eine neue Freigabe. Die Vorschau reserviert noch kein Geld.
3. In einer Transaktion die Budgetzeilen in fester Reihenfolge sperren, von der Instanz über das Projekt bis zum Auftrag. Je Grenze gilt `frei = Limit − abgerechnet − offen reserviert`. Nur bei ausreichendem Rest alle Reservierungen und den Job zusammen anlegen. Externe Werkzeuge mit eigenen Gebühren brauchen denselben Schutz.
4. Vor Versand Preisgültigkeit und Limits erneut prüfen. Abrechnung je Aufruf-ID genau einmal mit der bei Start festgehaltenen Preisversion durchführen. Differenz freigeben. Abweichungen über dem reservierten Betrag vollständig erfassen, neue Starts pausieren und den Owner benachrichtigen.
5. Periodenwechsel nach UTC. Offene Vorgänge bleiben ihrer ursprünglichen Periode zugeordnet. Ein protokollierter Abgleich erfasst auch Nachbelastungen. Fehlende Nutzungsdaten haben den Status „ungeklärt“. Ein Timeout ist kein Nachweis über Nullverbrauch.

**Ansicht.** Owner sehen Summen je Instanz, Projekt und Anbieter. Die Projektleitung sieht Projektkosten. Im Kanal sind nur zugängliche Aufträge mit eigenem Verbrauch und freigegebenem Restbudget sichtbar. Keine privaten Kanalnamen in übergreifenden Berichten. Warnungen bei 80 Prozent und bei Sperre sind vorgeschlagene Startwerte.

**Abnahme.** Das [Rechenbeispiel](KI-AUSBAU.md#kosten-vor-dem-versand-begrenzen) als Datenbanktest mit zwei echten parallelen Transaktionen ausführen. Doppelte Rückmeldungen, fehlender Tarif, Stopp, abgelaufene Preisversion, verspätete Antwort nach Monatswechsel und unbekannter Versandstatus separat testen.

## R05

### Erste Modellverbindung freigeben

**Implementiert, Live-Abnahme offen.** Die [Anleitung](../README.md#openai-freigeben) erläutert die Einrichtung. Der [Adapter](../apps/api/src/providers/openai.ts) verwendet das offizielle SDK für die Responses API mit `gpt-4.1-mini-2025-04-14`. Relay sendet ausschließlich Profilanweisungen sowie den Auftrag und die ausgewählten Texte. Die Aufrufe gehen an einen festen Endpunkt ohne Weiterleitungen, Werkzeuge, Streaming oder automatische Wiederholungen.

1. `PATCH /api/v1/billing/openai` setzt für die Instanz den Tarif pro Million Tokens mit `inputRate`, `cachedRate`, `outputRate` und `validUntil`. Der Owner verwaltet über `PATCH /api/v1/projects/{projectId}/openai` die Projektfreigabe mit `enabled`. Der entsprechende GET-Endpunkt meldet der Projektleitung nur den Status von Schlüssel, Tarif und Freigabe.
2. Die Profilversion enthält Anbieter und Modell. Eine Vorschau für OpenAI bindet die Freigabe an die konkrete Tarif- und Projektversion. Nur der bestätigte Start mit `confirmOpenAI: true` darf die Reservierung anlegen. Der Schnelltest bleibt der Simulation vorbehalten.
3. Der Server reserviert für die UTF-8-Länge der Eingabe zuzüglich 512 Tokens und maximal 1.024 Ausgabetokens. Über 64.000 Eingabetokens in der Schätzung wird die Vorschau gesperrt. Der Worker prüft die Tokenzahl über `/responses/input_tokens`, prüft nochmals Rechte, Revision, Tarif und Limits und setzt das Ausgabelimit bei `/responses`. Der Standardtarif berücksichtigt Cache-Treffer erst bei der Abrechnung. Die [Migration](../libs/db/migrations/0005_openai.sql) ergänzt Cache und Projektfreigabe.
4. Eine abgelehnte Anfrage gibt die Reservierung frei. Fehlen verlässliche Verbrauchsdaten, bleibt der Betrag für den manuellen Abgleich reserviert. Providerfehler erscheinen im Audit als feste Kategorien. Keine externen Fehlertexte oder Inhalte in Logs.

Der Betreiber hinterlegt Schlüssel als Server-Secrets. Der Tarif bindet den Schlüssel über einen serverinternen HMAC an die Instanz. Der Browser erhält weder den Schlüssel noch den HMAC. Ein Wechsel der Schlüsselversion entwertet wartende Freigaben. Diagnosen, Protokolle und Tests geben keine Schlüssel, Tokens, vollständigen Anweisungen oder privaten Inhalte aus. Ein kostenpflichtiger Verbindungstest läuft durch dieselbe Budgetprüfung.

**Abnahme.** Ohne Zugangsdaten bleibt der Teamchat funktionsfähig. Der Testadapter deckt ungültige Zugangsdaten, Anbieterdrosselung, Verbindungsabbruch und leere Antworten ab. Erst der Owner aktiviert einen begrenzten realen Test mit synthetischen Daten. Dessen gemeldete Nutzung wird mit dem Anbieter abgeglichen. In CI werden keine echten Anbieter kontaktiert.

## R06

### Pläne, Übergaben und bestätigtes Wissen

**Umgesetzt.** Die [Anleitung](../README.md#arbeitsplan-und-übergaben) zeigt den Ablauf im Chat. Der [Planvertrag](../libs/contracts/plans.ts) begrenzt Vorschläge auf ein bis acht eindeutige Schritte ohne Zyklen. Die [Migration](../libs/db/migrations/0006_plans.sql) trennt gemeinsame, versionierte Pläne von individuellen Ausführungen. Jede Ausführung bleibt an die startende Person, ihre Sitzung und eine bestätigte Vorschau gebunden.

- `GET /api/v1/channels/{channelId}/entries/{entryId}/plan` liefert die aktuelle Version, die lokale Vorlage oder den letzten zulässigen Vorschlag, Profile und Fortschritt. Der Aufruf eines Koordinationsprofils nutzt die normale Vorschau mit `propose: true`. Ein ungültiges Modellergebnis beendet den Lauf ohne Plan oder Chatbeitrag. Gemeldeter Verbrauch wird trotzdem gebucht.
- `POST` an den Planpfad speichert einen Entwurf mit Auftragsrevision und ID der bisherigen Version. Manuelle Zuordnungen haben bei gleichem Schrittschlüssel Vorrang. Nur die Projektleitung darf Ziele, Schritte und Abhängigkeiten ändern und über `/approve` eine konkrete Fassung freigeben. Änderungen an Profil, Tarif oder Projektfreigabe erfordern eine aktuelle Prüfung.
- Der normale Start mit `planId` und `planKey` in der Vorschau prüft die Vorgänger erneut. Der Server bindet jeden Schritt an Profilversion und Tarif. Alle Texte teilen sich pro Planung oder Schritt ein Limit von 48.000 UTF-8-Bytes einschließlich der internen JSON-Darstellung. Die Planobergrenze deckt einen Versuch je Schritt mit maximaler Eingabe ab. Die konkrete Vorschau und die Reservierung verwenden die tatsächliche Textauswahl.
- `/release` bindet ein geprüftes, im Kanal veröffentlichtes Ergebnis an einen Schritt. Prüfungen brauchen zusätzlich einen menschlichen Beleg aus demselben Kanal. `/knowledge` übernimmt ein geprüftes Ergebnis nach einer Nutzeraktion als Vorschlag. Die Bestätigung erfolgt getrennt durch die Projektleitung.
- `GET /api/v1/channels/{channelId}/knowledge?q=…` sucht in aktuellen, bestätigten Wissensrevisionen des Kanals mit deutscher PostgreSQL-Volltextsuche und [GIN-Index](../libs/db/migrations/0007_channel_search.sql). Die Suche liefert höchstens 20 Treffer. Die Vorschau darf bis zu fünf zusätzliche Quellen auswählen. Der Server prüft auch die Quellen indirekter Vorgänger erneut.

Atlas schlägt Ziel, Ergebnis pro Schritt, Rolle, Abhängigkeiten und Abnahmekriterien vor. Der Server ordnet den Rollen zulässige Projektprofile zu und prüft Profilrechte, Auftragsrevision und Kosten. Entfällt eine manuelle Zuordnung, muss ein Mensch ein neues Profil wählen. Zusammenfassungen bleiben an die Zugriffsrechte ihrer Quellen gebunden.

**Abnahme.** Die [Ende-zu-Ende-Tests](../tests/e2e/runs.spec.ts) spielen den [Inventarauftrag](KI-AUSBAU.md#beispiel-für-das-roblox-projekt) mit 30 und anschließend 40 Plätzen durch. Atlas übernimmt Planung und Stapellogik, Nova die Speicherung. Iris erhält erst nach der Freigabe beider Ergebnisse die Übergabe für die aktuelle Revision. Ein ungültiger Plan löst keine Schritte aus. Die Simulation prüft diesen Ablauf. Für ein bestandenes Testergebnis sind derzeit ein Beleg und die Bestätigung der Projektleitung erforderlich. Eine automatische Übernahme verifizierter Testläufe ist noch offen.

## R07

### Modellanbieter und Vergleichstests

**Umgesetzt.** Die [Anleitung](../README.md#anthropic-und-google-gemini) beschreibt die Einrichtung der drei Verbindungen. Der [Katalog](../libs/contracts/providers.ts) ordnet jedem Anbieter genau ein Textmodell zu. Die SDK-Versionen sind in [package-lock.json](../package-lock.json) festgeschrieben. Alle Adapter erlauben nur die in der Vorschau sichtbaren Texte, keine Werkzeuge, Anhänge oder automatischen Wiederholungen.

| Adapter                                              | Schnittstelle und Daten                                                                                                                                             | Verbrauch                                                                                                                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [OpenAI](../apps/api/src/providers/openai.ts)        | [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create), `store: false`, keine automatische Kürzung                         | Eingabe einschließlich Cache-Treffern und Ausgabe                                                                                                                                                           |
| [Anthropic](../apps/api/src/providers/anthropic.ts)  | [Messages API](https://platform.claude.com/docs/en/api/messages/create), separate Systemanweisung, Standardtarif, nur abgeschlossene Textblöcke                     | Eingabe und separat gemeldete Cache-Lesezugriffe werden summiert. Relay beauftragt keine Cache-Erstellung. Unerwartete Schreibkosten erfordern einen manuellen Abgleich.                                    |
| [Google Gemini](../apps/api/src/providers/gemini.ts) | [Gemini Developer API](https://ai.google.dev/api/generate-content), REST-Tokenzählung der vollständigen Anfrage einschließlich Systemanweisung, SDK für die Antwort | Cache-Treffer sind Teil der Eingabe. Ausgabe umfasst auch `thoughtsTokenCount`. Interne Gedanken und sicherheitsgesperrte Antworten werden nicht veröffentlicht. Widersprüchliche Summen bleiben ungeklärt. |

Die Relay-Grenzen gelten unabhängig vom größeren Kontextfenster eines Anbieters. Externe Aufrufe sind auf 64.000 Eingabetokens und 1.024 Ausgabetokens begrenzt. Die lokale Vorschau kalkuliert die UTF-8-Länge der serialisierten Texte plus 512 Tokens Reserve. Pläne und Schritte erlauben höchstens 48.000 Textbytes. Nach der ausdrücklichen Bestätigung wird der Höchstbetrag reserviert. Der [gemeinsame Ablauf](../apps/api/src/providers/generation.ts) bricht bei Überschreitung der bestätigten Eingabegrenze nach der Tokenzählung ab. Der Worker prüft vor der Generierung erneut alle Rechte und Grenzen. Eine Zeitüberschreitung nach möglichem Versand lässt die Buchung offen.

- `GET` und `PATCH /api/v1/projects/{projectId}/providers/{provider}` lesen und ändern die Freigabe. `PATCH /api/v1/billing/providers/{provider}` ersetzt ausschließlich den Tarif dieses Anbieters. Gültige Anbieter sind `openai`, `anthropic` und `gemini`. Die bisherigen OpenAI-Pfade und `confirmOpenAI` bleiben für bestehende Clients gültig. Neue Aufrufe binden die Bestätigung über `confirmProvider` an die gewählte Verbindung.
- Der Parameter `provider` am Kostenbericht wählt den angezeigten Tarif. Die Budgetgrenzen und Summen gelten für alle echten Aufrufe zusammen. Preise und Projektfreigaben sind pro Verbindung versioniert. Der Owner prüft Preis, Modellverfügbarkeit und Aufbewahrung für den eigenen Zugang.
- Der Verlauf gruppiert nur erfolgreiche, im Kanal veröffentlichte Einzelantworten auf dieselbe Revision mit identischen Profilanweisungen und exakt denselben Quellen in gleicher Reihenfolge. Die Abfrage berücksichtigt die Rechte des Anfragenden vor der Gruppierung. `PATCH /api/v1/channels/{channelId}/runs/{jobId}/review` speichert die persönliche Qualitäts- und Quellenbewertung. Die [Migration](../libs/db/migrations/0008_answer_reviews.sql) trennt Bewertungen je Person und Lauf. Beim Vergleich entstehen keine weiteren Modellanfragen.

**Abnahme.** Die [gemeinsamen Adaptertests](../tests/unit/providers.spec.ts) verwenden synthetische Antworten für alle drei Anbieter. Die [Browser-Tests](../tests/e2e/runs.spec.ts) prüfen getrennte Tarife und Freigaben, die gemeinsame Kostengrenze, den Widerruf in einem freigegebenen Plan und den [Modellvergleich](../README.md#antworten-vergleichen) auf Desktop und Mobilgeräten. Vor einem produktiven Einsatz ist je gewähltem Anbieter ein vom Owner begrenzter Test mit Abgleich der tatsächlichen Rechnung offen.

## R08

### GitHub lesend anbinden · implementiert

[Einrichtung und Testablauf](../README.md#github-quellen) · [Server](../apps/api/src/github) · [Verträge](../libs/contracts/github.ts)

1. Der Owner installiert eine GitHub App für explizit ausgewählte Repositorys. Für den Einstieg genügen die erforderlichen Metadaten und lesender Inhaltszugriff. Der Server erzeugt kurzlebige, auf die benötigte Installation und das Ziel beschränkte [Installationstokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app).
2. In `repository_bindings` Installation, stabile Repository-ID, Projekt, erlaubte Kanäle, Branches und Pfade festlegen. Die Projektleitung darf die erteilte Freigabe weiter einschränken. Als erste Testquelle eignet sich eine einzelne Luau-Datei in einem Test-Repository.
3. Den Branch einmal zu einer vollständigen Commit-ID auflösen. Der Client prüft jeden Pfad im [Git-Baum](https://docs.github.com/en/rest/git/trees) dieses Commits und lädt [Blobs](https://docs.github.com/en/rest/git/blobs) über ihre Objekt-ID. Nur freigegebene Textdateien zulassen. Pfade normalisieren, Größengrenzen setzen und Geheimnisdateien, Symlinks, Submodule und Binärdaten ausschließen.
4. Vor der Weitergabe an ein Modell die ausgewählten Ausschnitte mit Pfad, Zeilen und Commit anzeigen. Eine neue Dateiauswahl verlangt eine neue Vorschau. Die Antwort verlinkt auf den verwendeten Stand und zeigt den letzten erfolgreichen Abgleich. Bei Ausfall bleibt die Aktualität als unbekannt markiert.

**Abnahme.** Die [Unit-Tests](../tests/unit/github.spec.ts) und [Ende-zu-Ende-Tests](../tests/e2e/runs.spec.ts) verwenden eine simulierte GitHub App. Ein Branch-Wechsel während eines Aufrufs mischt keine Stände. Bei unzulässigen Pfaden, fremden Projekten oder entzogener Installation liefert Relay auch aus einem Cache keine Datei oder Metadaten. Bereits geleistete Weitergaben an externe Dienste lassen sich nicht rückwirkend zurückholen.

## R09

### Relay ruft freigegebene MCP-Werkzeuge auf

**Umgesetzt und lokal geprüft.** [Demo in der README](../README.md#relay-und-mcp) · [Dienst und Grenzen](../infra/BETRIEB.md#mcp-werkzeugdienst) · [Verträge](../libs/contracts/mcp.ts) · [Protokolltests](../tests/unit/mcp.spec.ts) · [Ende-zu-Ende-Tests](../tests/e2e/runs.spec.ts)

Der Pilot erlaubt ausschließlich `lookup_rule` mit einem der Themen `inventory`, `storage` oder `testing`. Der Owner mit Projektleitung bestätigt den kostenlosen Dienst für einen Kanal und eine Profilversion. Die Projektleitung darf widerrufen. Mitglieder mit Schreibzugriff bestätigen jeden Abruf. Relay übernimmt nur auf Auswahl eine Quelle per `mcpCallId` in die Vorschau. Die Zuordnung bleibt über `run_steps` prüfbar. Die Freigabe für externe Modelle gilt auch als Voraussetzung für die Weitergabe über abhängige Arbeitsschritte.

MCP steht für Model Context Protocol. Der Relay-Server verbindet sich über das [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) mit einem vom Owner zugelassenen Dienst. Der Pilot verwendet [Streamable HTTP](https://modelcontextprotocol.io/specification/latest/basic/transports) und ein einziges lesendes Testwerkzeug. Modellantworten und Browser dürfen weder Zieladressen noch lokale Prozesse festlegen.

- `mcp_servers` und `tool_grants` binden Dienst, Werkzeugname, geprüfte Schemaversion, Projekt, Kanal, Profil und Zeitlimit. Neue oder geänderte Werkzeuge bleiben gesperrt, bis sie geprüft sind.
- Bei jedem Aufruf die freigegebene Zieladresse und das tatsächliche Ziel prüfen. Weiterleitungen auf fremde Ziele ablehnen. Interne Dienste brauchen eine explizite Betriebsfreigabe. Zugangsdaten gelten nur für den jeweiligen Dienst.
- Argumente und Ergebnisse gegen das Schema prüfen. Datenmenge, Laufzeit, Aufrufzahl und Kosten begrenzen. Ausgaben und Repository-Inhalte als potenziell fehlerhafte Daten behandeln. Enthaltene Handlungsanweisungen dürfen keine weiteren Fähigkeiten freischalten.
- `tool_calls` speichert Werkzeug, Aufruf-ID, Status, Dauer und freigegebene Quellenreferenz. Ein nachfolgender Modellaufruf mit dem Werkzeugergebnis ist ein eigener, zu budgetierender Aufruf.

**Abnahme.** Ein Werkzeug liefert eine zulässige Quelle. Geänderte Argumenttypen, übergroße Antworten, nicht genehmigte Ziele und enthaltene Aufforderungen zum Versand privater Daten bewirken keine unzulässige Folgeaktion. GitHub-Schreibrechte sind auch über MCP gesperrt.

## R10

### Externe MCP-Clients dürfen Relay gezielt anfragen

**Umgesetzt und lokal geprüft.** [Testclient](../README.md#relay-als-mcp-server) · [OAuth und HTTP](../infra/BETRIEB.md#eingehende-mcp-clients) · [Verträge](../libs/contracts/clients.ts) · [Migration](../libs/db/migrations/0011_mcp_clients.sql) · [Tokentests](../tests/unit/clients.spec.ts) · [Ende-zu-Ende-Tests](../tests/e2e/clients.spec.ts)

Der MCP-Endpunkt verwendet Streamable HTTP mit dem offiziellen TypeScript-SDK. `mcp_client_grants` bindet eine externe Identität an eine Profilversion, Kanal, Projekt und den freigebenden Owner. `mcp_requests` trennt Clienttexte und Freigabeentscheidungen von Chat-Aufträgen. Der Datenbank-Check `job_origin` erlaubt genau eine Herkunft. Externe Aufträge haben keine Browsersitzung, keine Chatvorschau und kein Veröffentlichungsrecht. Der Worker prüft die Freigabe vor dem Versand und vor der Speicherung erneut.

**Aktive Teilnahme am Chat.** Die [Chat-Freigaben](../libs/db/migrations/0015_mcp_channel_participants.sql) speichern pro Kanal die erste Leseschranke, den vom Owner vergebenen Namen und das tägliche Schreiblimit. Der [MCP-Server](../apps/api/src/mcp/server/chat.ts) prüft laufend die Identität und den Kanalzugriff des Owners. Nachrichten erhalten die Herkunft `mcp` und die ID der Freigabe. Drei getrennte Testsitzungen können gegenseitig ihre Antworten lesen. Der Client startet jeden Abruf. Relay erzeugt dafür keinen Modellauftrag.

**Spätere Option.** Für eine [Bearbeitung mit dem Modell eines externen Clients](../README.md#relay-als-mcp-server) wäre neben den unten genannten Werkzeugen eine weitere Freigabe nötig. Ein Client könnte einen einzelnen freigegebenen Planschritt mit seiner Revision lesen und einen Ergebnisvorschlag zurückgeben. Relay müsste Zuordnung, Revision und Berechtigung erneut prüfen. Kanalveröffentlichung, Abnahme und Wissensbestätigung blieben menschliche Entscheidungen. Ein Aufruf von `ask_agent` verwendet weiterhin den in Relay konfigurierten Anbieter.

Die [MCP-Autorisierung für HTTP](https://modelcontextprotocol.io/specification/latest/basic/authorization) ist von der Browser-API getrennt. Standardmäßig übernimmt [Relay die OAuth-Anmeldung](../apps/api/src/mcp/server/oauth.ts) und prüft die Freigabe bei jedem Zugriff. Bei einem externen Aussteller prüft Relay signierte Zugriffstokens auf Zielressource, Aussteller, Gültigkeit und Berechtigungen. Vor dem produktiven Einsatz ist der tatsächliche Zielclient mit seinem OAuth-Aussteller zu prüfen. Der Server akzeptiert weder Sitzungscookies noch Schlüssel anderer Dienste als MCP-Zugang.

| Werkzeug            | Erforderliche Rechte | Verhalten                                                                                             |
| ------------------- | -------------------- | ----------------------------------------------------------------------------------------------------- |
| `list_chats`        | `chat:read`          | Aktive Kanalfreigaben auflisten                                                                       |
| `read_chat`         | `chat:read`          | Chattexte ab der jeweiligen Freigabe in Seiten abrufen                                                |
| `send_chat_message` | `chat:write`         | Eigene Nachricht mit eindeutiger Anfrage-ID im freigegebenen Kanal senden                             |
| `list_agents`       | `agents:read`        | Nur erlaubte, aktive Profile mit sicheren Metadaten auflisten                                         |
| `ask_agent`         | `agents:invoke`      | Anfrage mit eigener Aufruf-ID, Umfangsgrenze und Clientbudget über dieselbe Warteschlange verarbeiten |
| `get_result`        | `results:read`       | Nur dem berechtigten Auftraggeber den Status und sein eigenes Ergebnis liefern                        |

`ask_agent` verarbeitet ausschließlich den übergebenen Text mit einem für externe Nutzung freigegebenen Profil. Der private Modus erlaubt weder die Abfrage der Kanalhistorie noch die Veröffentlichung von Chatbeiträgen. Eine Clientfreigabe kann nie weiter reichen als die zugrunde liegende Berechtigung. Der Widerruf sperrt neue Starts, Warteschlange und Ergebnisabruf.

**Abnahme.** Zwei Clients mit verschiedenen Projektfreigaben sehen jeweils nur ihre Profile und eigenen Ergebnisse. Wiederholte Anfragen mit demselben Schlüssel erzeugen keine weitere Rechnung. Ein Client mit ausschließlich lesendem Zugriff kann kein Modell starten.

## R11

### Automatik auf einen genehmigten Plan begrenzen

**Umgesetzt.** Die [Anleitung](../README.md#automatische-übergaben) beschreibt die lokalen automatischen Schritte und die getrennte Bestätigung jedes externen Versands. [Migration 0012](../libs/db/migrations/0012_plan_automation.sql) ergänzt den Projektschalter, die Bindung an eine freigegebene Fassung und Sitzung sowie die Kennzeichnung von Korrekturen und automatischen Aufträgen.

- `POST /api/v1/channels/{channelId}/entries/{entryId}/plan/automation` akzeptiert von der Projektleitung `enable` oder `disable` für das Projekt sowie `start` oder `stop` mit `planId`, der zuletzt sichtbaren Automatik-ID als `expected` (anfangs `null`) und jeweils `confirm: true`. Der bestehende Planabruf liefert Zustand, Zähler und offene Kosten.
- Nur ein bestätigter Start oder eine menschliche Freigabe über `/release` kann lokale Schritte einreihen. Relay übernimmt genau die freigegebenen Vorgänger. Bei einem fehlgeschlagenen Reservierungsversuch bleibt die menschliche Abnahme bestehen und die gesamte neue Gruppe wird zurückgerollt. Für externe Schritte gilt weiterhin die Text- und Kostenvorschau von R05.
- Die Zähler werden aus den gemeinsam gespeicherten Aufträgen und Kostenreservierungen abgeleitet. Die Kanalsperre schützt das gemeinsame Limit über alle Revisionen. Die Worker belegen maximal zwei Plätze innerhalb einer kurzen Datenbanktransaktion. Nach einem Neustart pausieren laufende Automatiken vor dem ersten Worker-Start. Die automatische Werkzeuggrenze liegt bei null. Für bewusste manuelle Abrufe gilt das separate Tageslimit aus R09.

Die Projektleitung schaltet die Automatik je Projekt und anschließend für eine konkrete Planversion frei. Für den ersten Versuch gelten höchstens **zwei parallele Modellaufrufe je Instanz, sechs Modellaufrufe je Auftrag einschließlich Planung und Korrekturen und eine Korrekturrunde**. Die Zähler werden gemeinsam mit dem Job in PostgreSQL aktualisiert. Eine Revision setzt sie nicht zurück. Für Werkzeugaufrufe gilt eine separate, endliche Obergrenze.

Der Worker startet nur freigegebene Schritte mit erfüllten Abhängigkeiten. Bei Limit, geändertem Plan, unbekannten Kosten oder verlorenem Zugriff pausiert der Lauf. „Stopp“ sperrt neue Übergaben sofort. Ein Mensch prüft offene Kosten und entscheidet über einen neuen Lauf. GitHub-Schreibaktionen bleiben vom automatischen Ablauf ausgeschlossen.

**Abnahme.** Zwei Worker überschreiten zusammen weder Geld- noch Aufruflimits. Eine KI-Antwort mit einem Agentennamen startet keine Kette. Nach Stopp, Wechsel der Revision oder einer Wiederherstellung aus dem Backup erfolgt kein unbestätigter Folgeaufruf.

## R12

### Optional einen Pull Request vorbereiten

Die Lesefreigabe bleibt bestehen. Eine separate, standardmäßig deaktivierte Schreibverbindung erhält erst nach der Entscheidung des Owners die für Branch und Pull Request nötigen Rechte. Der Server erzeugt zunächst ausschließlich einen Vorschlag. Die Projektleitung sieht Repository, Zielbranch, Basis-Commit, betroffene Dateien, vollständigen Diff und belegte Testergebnisse.

Die Freigabe gilt einmalig für die angezeigte Aktion, Quellrevision, exakten Inhalt, Basis-Commit, Ziel und Zeitfenster. Eine Änderung macht sie ungültig. Branch und Commit sowie das Öffnen des Pull Requests werden getrennt bestätigt. Vor jedem Schreibvorgang Zielstand, Rolle und Freigabe erneut prüfen. Bei unklarem Ausgang zunächst den tatsächlichen GitHub-Stand abfragen. Keine direkten Änderungen am Hauptbranch, keine Workflow- oder Geheimnisdateien und kein automatisches Zusammenführen.

**Abnahme.** Nur ein ausdrücklich ausgewähltes Test-Repository verwenden. Ein neuer Basis-Commit blockiert die alte Freigabe. Zwei Bestätigungen derselben Aktion erzeugen höchstens einen Pull Request. Falls Webhooks hinzukommen, [Signaturen am unveränderten Request-Body prüfen](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries), Zustellungs-IDs deduplizieren und die Route getrennt vom Browser-Parser registrieren.

## Technische Zuständigkeiten

| Geplanter Bereich            | Aufgabe und dauerhafte Daten                                                                                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/api/src/providers`     | Anbieterverbindungen, Modellfähigkeiten, Abbruch, Verbrauch und einheitliche Fehler. SDK-Objekte bleiben im Adapter.                                                                             |
| `apps/api/src/orchestration` | Planprüfung, Schritte, Worker, Versionen, Kontextaufbau und Quellen. Für R03 halten `jobs` und `run_steps` Ergebnis und Quellen. Die GitHub-Verweise stehen in `agent_previews` und `run_steps`. |
| `apps/api/src/billing`       | Preise, Kontingente, Reservierungen, Verbrauch und Abgleich. Nur dieser Dienst ändert Buchungen.                                                                                                 |
| `apps/api/src/github`        | Installation, Repository-Bindungen und Commit-Referenzen. Tabellen für Schreibfreigaben und deren Ergebnisse sind für R12 vorgesehen.                                                            |
| `apps/api/src/mcp`           | Ausgehender Client mit `mcp_servers`, `tool_grants` und `tool_calls`. Eingehende Zugriffe stehen in `mcp_client_grants` und `mcp_requests`.                                                      |
| `apps/web/src/app`           | Die Funktionen `agents`, `tasks` und `admin` nutzen die bestehenden Angular-Komponenten für Chat, Navigation und Einstellungen. Keine Anbieter-SDKs im Browser.                                  |

## Gemeinsamer API-Entwurf

Die Übersicht enthält vorhandene und geplante Routen unter `/api/v1`. Die aktuellen Verträge für die Warteschlange und die Veröffentlichung stehen in [R02](#r02) und [R03](#r03). Das Erstellen von Aufträgen bleibt beim bestehenden Nachrichten-Endpunkt. Ein Lauf bezieht sich auf einen solchen Auftrag.

| Methode und Pfad                                       | Vertrag                                                                                                                     |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `POST /projects/{projectId}/agents`                    | Projektleitung legt ein Profil aus einer freigegebenen Verbindung an.                                                       |
| `GET /channels/{channelId}/mcp-clients`                | Leitung sieht Freigaben und Limits. Der freigebende Owner kann anstehende Texte prüfen.                                     |
| `POST /channels/{channelId}/mcp-clients`               | Owner mit Projektleitung erlaubt Lesen oder zusätzlich Aufträge und eigene Ergebnisse.                                      |
| `PATCH /channels/{channelId}/mcp-clients/{id}`         | Leitung widerruft den Clientzugriff samt offenen Anfragen.                                                                  |
| `POST /channels/{channelId}/mcp-clients/requests/{id}` | Owner lehnt ab oder bestätigt Anbieter, unveränderlichen Text, Preisversion und Höchstbetrag.                               |
| `GET /channels/{channelId}/mcp`                        | Freigaben und Tagesverbrauch zeigen. Nur die Projektleitung sieht die letzten Aufrufe.                                      |
| `POST /channels/{channelId}/mcp/grants`                | Owner mit Projektleitung bestätigt Dienst, Profilversion, Zeitlimit, Tageslimit und Umfang der Weitergabe.                  |
| `PATCH /channels/{channelId}/mcp/grants/{id}`          | Projektleitung widerruft mit `revoke: true` und entfernt gespeicherte Werkzeugtexte.                                        |
| `POST /channels/{channelId}/mcp/calls`                 | Thema, Auftragsrevision und eindeutige `requestId` prüfen. Erfolgreiche Wiederholungen verwenden den gültigen Abruf erneut. |
| `GET /channels/{channelId}/mcp/references/{jobId}`     | Quellenverweis einer veröffentlichten Antwort bei gültiger Freigabe ohne Regeltext liefern.                                 |
| `GET /channels/{channelId}/github`                     | Freigaben nach aktueller Prüfung der Installation anzeigen.                                                                 |
| `POST /channels/{channelId}/github`                    | Owner mit Projektleitung legt die Freigabe an und entscheidet über den Modellversand.                                       |
| `PATCH /channels/{channelId}/github/{id}`              | Projektleitung schränkt die Freigabe mit Versionsprüfung ein. Eine leere Pfadliste widerruft sie.                           |
| `GET /channels/{channelId}/github/references/{jobId}`  | Geprüfte Quellen einer veröffentlichten Antwort samt Aktualität und letztem Abgleich liefern.                               |
| `POST /channels/{channelId}/entries/{entryId}/preview` | Erwartete Revision, Profil und ausgewählte Quellen prüfen. Vorschau-ID mit Ablauf, Empfänger und Kostengrenze zurückgeben.  |
| `POST /channels/{channelId}/runs`                      | Aus bestätigter Vorschau eine Ausführung mit vorgesehenen Schritten anlegen. Noch kein Versand.                             |
| `PATCH /runs/{runId}/steps/{stepId}`                   | Profil oder Abhängigkeiten mit erwarteter Planversion ändern. Betroffene Freigaben verwerfen.                               |
| `POST /runs/{runId}/steps/{stepId}/start`              | Aktuelle Vorschau, Revision, Planversion und `Idempotency-Key` prüfen. Bei Annahme `202` und Aufruf-ID zurückgeben.         |
| `GET /channels/{channelId}/runs`                       | Aktuellen Stand samt Schritten, Quellen und zulässigen Kosten laden.                                                        |
| `POST /runs/{runId}/stop`                              | Lauf und Folgejobs sperren. Wiederholung liefert denselben Stoppstatus.                                                     |
| `GET /projects/{projectId}/usage`                      | Berechtigte Summen nach Zeitraum und Anbieter liefern.                                                                      |
| `POST /runs/{runId}/approvals`                         | Eine konkret bezeichnete Plan- oder GitHub-Aktion mit Versionsbindung freigeben.                                            |

Fehlende Anmeldung ergibt `401`, fehlende Aktionsrechte im sichtbaren Kanal `403`, fremde und unbekannte Objekte einheitlich `404`. Geänderte Revisionen oder Freigaben ergeben `409`. Bei fehlendem Tarif oder ausgeschöpftem Budget liefert die API vor dem Versand `422`. Für korrigierbare Zustände zusätzlich stabile Fehlercodes wie `BUDGET_EXCEEDED`, `PRICE_UNKNOWN` und `REVISION_STALE` im zentralen Fehlerfilter ergänzen. Angular zeigt den nächsten zulässigen Schritt an.

## Freigabe und Rückweg

- **Automatisierte Prüfung.** Bestehende CI beibehalten. Vertrags- und Komponententests, echte parallele PostgreSQL-Transaktionen, kontrollierbare Testanbieter, ein MCP-Testdienst und eine GitHub-Testinstallation mit synthetischen Daten ergänzen. CI verwendet für externe Systeme lokale Simulationen. Zwei Browser prüfen beide Farbschemata, Tastaturbedienung und 320, 390, 768 und 1440 Pixel.
- **Testbetrieb.** Einen abgetrennten Kanal verwenden. Zuerst eine manuelle Textanfrage mit kleinem Limit, dann Kostenabgleich und Widerruf. Erst danach weitere Profile oder Werkzeuge aktivieren. Anbieter- und GitHub-Schlüssel rotieren und den Ausfall eines Diensts testen.
- **Lastprobe.** 30 Minuten mit zwei Browsern, zwei simulierten Modellaufrufen und einem großen Upload messen. Ziel für einfache Chat-Schreibanfragen ist ein 95. Perzentil unter 500 ms. Fehlende Beiträge, doppelte Buchungen und unzulässige Zugriffe sind Freigabestopper.
- **Betriebsdaten.** Wartezeit, aktive Jobs, ungeklärte Aufrufe, Ablehnungsgründe und gebundene Beträge beobachten. Aufbewahrung von Ergebnissen, Referenzen und Prüfprotokollen vor dem Echtbetrieb festlegen. Keine Rohdaten aus privaten Anfragen in allgemeinen Logs.
- **Rückweg.** Neue Starts und externen Versand abschalten, laufende Aufrufe soweit möglich abbrechen, offene Buchungen abgleichen. Chat und manuelle Aufgaben müssen weiter funktionieren. Beim [Restore](../infra/BETRIEB.md) alle externen Verbindungen zunächst sperren und wiederhergestellte Jobs vor erneuter Aktivierung manuell prüfen.
