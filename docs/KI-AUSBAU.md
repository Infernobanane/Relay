# Relay · Ausbauplan für KI und Integrationen

**Stand der Umsetzung.** [Profile, lokale Vorschau, Warteschlange und Antworten im Chat](../README.md#atlas-lokal-testen) aus R01 bis R03 sowie die [Kostenverwaltung](../README.md#kosten-und-budgets) und [OpenAI-Anbindung](../README.md#openai-freigeben) aus R04 und R05 sind implementiert. Die Automatiktests verwenden simulierte Antworten. Der Owner entscheidet über den ersten kostenpflichtigen Test. R06 ergänzt [Arbeitspläne, belegte Abnahmen und manuelle Übergaben](../README.md#arbeitsplan-und-übergaben). R07 ergänzt [Anthropic und Google Gemini](../README.md#anthropic-und-google-gemini) sowie den [Vergleich von Einzelantworten](../README.md#antworten-vergleichen). R08 ergänzt [lesenden GitHub-Zugriff auf ausgewählte Dateien](../README.md#github-quellen). Ein Test mit einer echten Installation steht aus. In R09 kann Relay als [MCP-Client eine Spielregel abrufen](../README.md#relay-und-mcp). Der lokale Testdienst benötigt keine Zugangsdaten. R10 ermöglicht [private Anfragen externer MCP-Clients](../README.md#relay-als-mcp-server) mit Freigabe, Tageslimit und eigenem Budget. Für die [Teilnahme am Chat](../README.md#gemeinsam-im-kanal-schreiben) erhalten aktive MCP-Clients eine eigene Kanalfreigabe. R11 ergänzt [automatische Übergaben](../README.md#automatische-übergaben) für lokale Simulationsschritte nach Freigabe der Planversion. Jeder externe Versand erfordert weiterhin eine Bestätigung. R12 ist offen. Die [technischen Arbeitspakete](KI-ARBEITSPAKETE.md) enthalten Abhängigkeiten, Datenmodell, API und Abnahmetests.

## Was das Team zuerst nutzen kann

Eine Entwicklerin öffnet einen bestehenden Auftrag, wählt **Atlas fragen** und sieht vor dem Start, welche Inhalte an welchen Anbieter gehen und wie viel der Aufruf höchstens vom Budget beansprucht. Sie bestätigt einmal. Die Antwort steht anschließend im selben Kanal mit Profil, Modell, Revision, Quellen und Verbrauch. Das Team entscheidet, ob es das Ergebnis übernimmt.

Für den ersten Einsatz reicht ein Modellzugang. Weitere Profile können dieselbe Verbindung nutzen. Ein Auftrag, eine Nachricht oder ein `@Atlas` im Chat löst für sich genommen keine Kosten aus.

## Lieferfolge

| Stufe                       | Ergebnis für das Team                                                                                                           | Voraussetzung für die Freigabe                                                                                    | Pakete  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------- |
| 1 · Testbetrieb             | Atlas beantwortet einen Auftrag mit einer erkennbar simulierten Antwort. Start, Stopp und Verlauf funktionieren ohne Schlüssel. | Bei Doppelklick, Rechteentzug und Neustart entsteht kein unzulässiger Aufruf.                                     | R01–R03 |
| 2 · Erster echter Aufruf    | Ein Mensch startet einen begrenzten Textaufruf. Relay zeigt Vorschau, Reservierung, Ergebnis und Abrechnung.                    | Kostenprüfung unter Parallelzugriff besteht. Der Owner hat Anbieter, Modell, Datenfreigabe und Limits festgelegt. | R04–R05 |
| 3 · Zusammenarbeit          | Atlas schlägt Schritte vor. Das Team verteilt sie auf Atlas, Nova und Iris und startet sie einzeln.                             | Manuelle Zuweisungen bleiben erhalten. Alte Ergebnisse verändern keine neue Revision.                             | R06–R07 |
| 4 · Externe Quellen         | Freigegebener GitHub-Code und ausgewählte MCP-Werkzeuge liefern nachvollziehbare Quellen.                                       | Nur der erlaubte Ausschnitt verlässt das Quellsystem. Ein Widerruf wirkt vor dem nächsten Abruf.                  | R08–R09 |
| 5 · Optionale Erweiterungen | Externe MCP-Clients, begrenzte automatische Übergaben und ein einzeln freigegebener Pull Request sind separat einschaltbar.     | Jede Option besteht ihre eigenen Sicherheits- und Abbruchtests.                                                   | R10–R12 |

Die Instanz und alle Projekte starten mit **0 USD**. Der Owner legt spätere Limits in Relay fest. Danach folgt die manuelle Zusammenarbeit. Falls das Team vor allem Code-Reviews braucht, kann es den lesenden GitHub-Zugang schon direkt nach Stufe 2 vorziehen. Die drei Optionen aus Stufe 5 sind voneinander unabhängig.

### Aufwand und Aufteilung im Zweierteam

Die folgenden Spannen sind grobe Planungsannahmen für ein mit dem Stack vertrautes Team, einschließlich Tests und Review. Ein Personentag entspricht einem vollen Arbeitstag einer Person. Die Schätzung umfasst die Entwicklung bis zur Abnahme in einer Testinstanz. Sie enthält keine Wartezeiten auf externe Zugänge, keine Betriebsfreigabe und keinen Import alter Daten.

| Umfang                                              | Zusätzlicher Aufwand | Größte Unsicherheit                                  |
| --------------------------------------------------- | -------------------: | ---------------------------------------------------- |
| Testbetrieb mit simuliertem Anbieter                |    7–12 Personentage | Sichere Wiederaufnahme nach Prozessabbruch           |
| Kostenverwaltung und erster Anbieter                |    6–10 Personentage | Vollständige Preise und verlässliche Verbrauchsdaten |
| Planvorschläge, Übergaben und zwei weitere Anbieter |    8–14 Personentage | Vergleichbare Ausgaben und Kontextgrenzen            |
| GitHub lesen und ein MCP-Werkzeug anbinden          |    7–12 Personentage | Freigaben für Code und Werkzeugergebnisse            |
| Externe MCP-Clients                                 |     5–9 Personentage | Autorisierung und Kompatibilität der Zielclients     |
| Begrenzte Automatik                                 |     4–8 Personentage | Gleichzeitige Starts, Korrekturen und Stopp          |
| Pull Requests nach Freigabe                         |     5–9 Personentage | Geänderter Basis-Commit und unklare Schreibvorgänge  |

Für die erste nutzbare Stufe mit echtem Modell ergibt das **13–22 Personentage**. Nach dem Testbetrieb die Spannen anhand der gemessenen Arbeit und des gewählten Anbieters neu bewerten.

**Erste Arbeitsaufteilung.** Beide legen gemeinsam die Vorschau und ihre Fehlerfälle fest. Eine Person baut Migration, Rechteprüfung und Testanbieter. Die andere setzt Profilansicht, Vorschau und Browserfälle gegen dieselben Verträge um. Vor dem ersten externen Versand prüfen beide zusammen im Testprotokoll, welche Daten den Server verlassen und welche Kosten entstehen können.

## Beispiel für das Roblox-Projekt

> /auftrag Entwickelt ein Inventar mit 30 Plätzen. Gleichartige Gegenstände sollen stapelbar sein. Nach erneutem Beitritt muss der Spielstand erhalten bleiben.

1. **Auftrag erstellen.** Relay legt wie bisher Revision 1 an. Die Erstellung bleibt kostenlos. Ein Mensch öffnet die Vorschau und startet die Planung.
2. **Plan prüfen.** Atlas schlägt Stapellogik, Speicherung und Tests vor. Die Projektleitung weist Atlas die Stapellogik zu und bestätigt die Abhängigkeiten. Nova und Atlas können getrennt arbeiten. Iris wartet auf beide Ergebnisse.
3. **Gezielt übergeben.** Ein Mensch startet jeden Schritt. Iris erhält die aktuelle Anforderung und die freigegebenen Ergebnisse der Vorgänger. Im Verlauf ist sichtbar, welches Ergebnis sie als Quelle verwendet hat.
4. **Anforderung ändern.** Die Zahl steigt auf 40. Revision 2 stoppt wartende Schritte der alten Fassung. Eine verspätete Antwort von Nova bleibt bei Revision 1 als veraltet sichtbar. Ihr Verbrauch wird genau einmal verbucht. Die neue Planung übernimmt weiterhin erlaubte manuelle Zuordnungen und verlangt eine erneute Freigabe.
5. **Ergebnis prüfen.** Iris schlägt Prüfungen für 39, 40 und 41 verschiedene Gegenstände sowie Speichern und Wiederbeitritt vor. Ein protokollierter Testlauf oder eine menschliche Bestätigung mit Quelle ist Voraussetzung für den Status „bestanden“. Ein Teammitglied schließt den Auftrag ab. Die Projektleitung bestätigt neues Wissen.

### Profile und Modelle

| Beispielprofil | Aufgabe                                    | Mögliche Verbindung | Startrechte                                                   |
| -------------- | ------------------------------------------ | ------------------- | ------------------------------------------------------------- |
| Atlas          | Planung, Koordination und Luau-Entwicklung | OpenAI              | Plan vorschlagen und zugewiesene Schritte bearbeiten          |
| Nova           | Speicherung und Code-Review                | Anthropic           | Freigegebene Codeausschnitte lesen und Änderungen vorschlagen |
| Iris           | Grenzfälle, Tests und UI-Prüfung           | Google Gemini       | Tests entwerfen und belegte Ergebnisse auswerten              |

Diese Zuordnung ist austauschbar. Bei [OpenAI](../README.md#openai-freigeben) kann die Projektleitung je Profil ein Modell mit aktivem Tarif wählen. Für die anderen Anbieter gelten die Vorgaben im [Modellkatalog](../libs/contracts/providers.ts). Für persönliche ChatGPT-Gespräche im Kanal gibt es [Relay Desktop](RELAY-DESKTOP.md) mit eigener Modellwahl und einzeln bestätigten MCP-Aufrufen. Ein automatischer Wechsel vom ChatGPT-Plan zu einem API-Schlüssel ist ausgeschlossen.

Jedes Profil hat Name, Avatar, versionierte Anweisungen, Verbindung, Modell, Fähigkeiten, erlaubte Werkzeuge und Ausgabegrenze. Ein aktiviertes Projekt wählt genau ein Leitungsprofil. Die Koordination ist eine zusätzliche Aufgabe. Ein Agent erhält dadurch keine Benutzerrolle und kann sich selbst keine Rechte geben.

## Bedienung und Zuständigkeit

| Wer                 | Was darf die Person tun?                                                                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner               | Serverzugänge hinterlegen, rotieren und sperren, verfügbare Modelle und Ziele festlegen, Projekte freischalten, globale und projektbezogene Kostenobergrenzen setzen. Private Inhalte bleiben durch Kanalrechte geschützt. |
| Projektleitung      | Freigegebene Verbindungen zuordnen, Profile und Leitungsprofil verwalten, Projektlimits innerhalb der Obergrenze senken, Werkzeuge und Quellpfade einschränken, Pläne und später einzelne GitHub-Aktionen freigeben.       |
| Entwickler          | In zugänglichen Kanälen Vorschauen öffnen, freigegebene Schritte zuweisen und starten, eigene Läufe stoppen und Wissen vorschlagen.                                                                                        |
| Gast                | Bereits veröffentlichte Ergebnisse im erlaubten Kanal lesen. Kein externer Aufruf und keine Freigabe.                                                                                                                      |
| Externer MCP-Client | Im freigegebenen Kanal ab Verbindung lesen und schreiben oder separat freigegebene Agentenprofile privat anfragen.                                                                                                         |

Für jeden Zugriff gelten alle einschlägigen Grenzen gleichzeitig. Die Projektleitung kann jeden Lauf im zugänglichen Kanal stoppen. Der Owner kann externe Aufrufe instanzweit abschalten, ohne dafür Chattexte zu sehen.

- **Links im Projektraum** stehen die aktiven Profile. Die Krone markiert die Koordination. Die Projektleitung kann über das Plus ein Profil anlegen.
- **Am Auftrag** stehen „Agent fragen“, „Plan vorschlagen“, „Schritt starten“ und „Stopp“ passend zu Berechtigung und Zustand. Vor dem Versand nennt die Vorschau Zielanbieter, genaue Modell-ID, Textauswahl, Quellen und Kostenobergrenze. Ein geänderter Stand verlangt eine neue Vorschau.
- **In den Details** stehen aktive Revision, Fortschritt, Verantwortliche, wartende Abhängigkeiten, Restbudget und verwendeter Git-Stand. Bei fehlenden Angaben steht „unbekannt“. Veraltete Ergebnisse sind direkt am Beitrag gekennzeichnet.
- **Unter Einstellungen** kommen Agenten, Verbindungen und Kosten hinzu. Einladungen und Sitzungen bleiben unverändert. Mobil öffnet sich die Detailansicht bei Bedarf. Alle Aktionen sind per Tastatur erreichbar. Zustände sind auch ohne Farbe verständlich.

## Kosten vor dem Versand begrenzen

Der Startwert für kostenpflichtige Aufrufe ist **gesperrt**. Der Owner legt eine Abrechnungswährung, einen Monatsetat der Instanz und ein Limit je Projekt fest. Projektleitung und Owner können zusätzlich Grenzen pro Auftrag und Aufruf setzen. Für den ersten Betrieb empfiehlt sich eine gemeinsame Währung ohne automatische Umrechnung. Ein fehlender Preis oder eine nicht begrenzbare Kostenposition blockiert den Versand.

**Rechenbeispiel mit fiktiven Tarifen.** 8.000 Eingabetokens zu 2 USD je Million und maximal 2.000 Ausgabetokens zu 8 USD je Million ergeben 0,032 USD. Der tatsächliche Verbrauch von 6.000 Eingabe- und 1.000 Ausgabetokens kostet 0,020 USD. Relay gibt die Differenz von 0,012 USD wieder frei.

| Stand bei 1,000 USD Projektlimit                      | Verbraucht | Reserviert | Verfügbar |
| ----------------------------------------------------- | ---------: | ---------: | --------: |
| Vor dem Start                                         |      0,950 |      0,000 |     0,050 |
| Nach Reservierung A                                   |      0,950 |      0,032 |     0,018 |
| Gleichzeitiger Antrag B über 0,032 USD wird abgelehnt |      0,950 |      0,032 |     0,018 |
| Nach Abrechnung A                                     |      0,970 |      0,000 |     0,030 |

Die Anzeige unterscheidet gemeldeten Verbrauch, offene Reservierungen und ungeklärte Aufrufe. Bei einem Timeout nach dem Versand bleibt der Betrag reserviert, bis der Anbieterstatus oder ein dokumentierter manueller Abgleich Klarheit schafft. Auch ein gestoppter Auftrag kann bereits Kosten verursacht haben. Relay begrenzt die eigenen Freigaben. Die Anbieterrechnung bleibt für den tatsächlichen Rechnungsbetrag maßgeblich.

## Welche Daten dürfen Relay verlassen?

| Ziel                | Im ersten Ausbau erlaubt                                                                                                        | Gesperrt oder gesondert freizugeben                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Modell-API          | Aktuelle Revision, Anweisungen, bestätigte Plandetails, ausgewählte Texte und freigegebene Vorgängerergebnisse desselben Kanals | Gesamter Verlauf, andere Kanäle, Zugangsdaten, Fotos und Videos                                         |
| GitHub              | Lesen ausgewählter Textdateien eines freigegebenen Repositorys an einem bestimmten Commit                                       | Fremde Repositorys, gesperrte Pfade, direkte Änderungen an geschützten Branches                         |
| Externer MCP-Server | Ein geprüftes Werkzeug mit den in der Vorschau sichtbaren Argumenten                                                            | Freie Zieladressen, beliebige Befehle und selbstständig entdeckte Werkzeuge                             |
| Externer MCP-Client | Neue Chattexte im freigegebenen Kanal oder private Anfragen mit eigenem Profilzugriff                                           | Frühere Nachrichten, beliebige Kanäle, Zugriff über Benutzer-Cookies oder automatische Antwortschleifen |

Eine Lesefreigabe für Code oder Werkzeugausgaben erlaubt die Weitergabe an einen Modellanbieter erst nach eigener Freigabe. Die Projektleitung muss auch den Empfängerkreis eines Kanals berücksichtigen. Ist die Quelle für diesen Kreis zu vertraulich, bleibt sie aus Anfrage und Kanalantwort ausgeschlossen. Quellenangaben dürfen keine gesperrten Namen, Pfade oder Ausschnitte preisgeben.

## Entscheidungen vor dem ersten echten Einsatz

| Zeitpunkt                   | Festzulegen                                                                       | Bis dahin                                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Vor dem ersten Modellaufruf | Anbieter, Modell, erlaubte Daten, Währung und Betragsgrenzen                      | Simulierter Anbieter, keine externen Kosten                                                                                         |
| Vor dem ersten Codeabruf    | GitHub-App, konkretes Ziel-Repository, Branch, genaue Dateipfade und Kanäle       | Test-Repository mit Beispieldateien. Das Relay-Repository ist kein automatisch freigegebenes Ziel.                                  |
| Vor dem ersten MCP-Aufruf   | Richtung, vertrauenswürdiger Dienst oder Client, freigegebene Werkzeuge und Daten | Lokaler Testdienst ohne produktive Berechtigungen                                                                                   |
| Vor automatischen Abläufen  | Wer darf welchen Plan bis zu welchem Betrag starten und stoppen?                  | Die Projektleitung startet und stoppt die Automatik. Reale Modellaufrufe und GitHub-Schreibaktionen benötigen eine eigene Freigabe. |

Für den Start der Entwicklung sind weder Live-Schlüssel noch eine GitHub-App erforderlich. Zugangsdaten gehören ausschließlich in die Serverkonfiguration. [Preise, Budgetgrenzen und Abrechnung](KI-ARBEITSPAKETE.md#r04) sind umgesetzt.
