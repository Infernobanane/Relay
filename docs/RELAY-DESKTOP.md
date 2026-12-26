# ChatGPT im Relay-Kanal

Schreib im Relay-Chat etwa „Welche Farben hat die Palette Meer?“ und frag anschließend „Welche davon ist am dunkelsten?“. ChatGPT kann dafür ein Werkzeug auf deinem Rechner verwenden. Du siehst zuerst den Namen des MCP-Servers, das Werkzeug und die Argumente. Erst mit **Einmal ausführen** erlaubst du diesen Aufruf.

**Relay Desktop** ist ein lokales Terminalprogramm. Es verbindet sich ausgehend mit deiner Relay-Instanz und OpenAI. Die ChatGPT-Anmeldung und die Verbindung zu deinen MCP-Programmen laufen auf diesem Rechner. Deine Programme brauchen keinen öffentlich erreichbaren Port. Der Browser mit dem Relay-Chat kann auf einem anderen Gerät laufen.

## Voraussetzungen

- Eigene, vertrauenswürdige Relay-Instanz, ein Kanal und ein Owner-Konto mit Projektleitung. Informiere alle im Kanal über die Weitergabe neuer Chattexte. Teste zuerst in einem eigenen, privaten Kanal.
- Lokaler Rechner mit Node.js 24 ab 24.15, npm, Git und einem Browser. Die bestehende Docker-Installation auf dem Server kann unverändert mit ihrer bisherigen Port- und Tunnelkonfiguration betrieben werden. Aktualisiere sie auf denselben Repository-Stand und baue das App-Image neu. Sichere vor dem Update die Datenbank wie im [Betriebshandbuch](../infra/BETRIEB.md) beschrieben. Beim Start wendet Relay die neue Migration an.
- Ein für [Sign in with ChatGPT mit Plannutzung](https://developers.openai.com/siwc/token-sharing-open-source) zugelassenes Konto. OpenAI bietet die Funktion in der Vorschau an. Konto, Workspace und Betriebsform bestimmen die Verfügbarkeit. Diese Anleitung beschreibt den persönlichen, lokal betriebenen Client. Für ein gehostetes oder kostenpflichtiges Angebot die [Freigabe bei OpenAI](https://openai.com/form/sign-in-with-chatgpt-interest/) klären.
- Prüfe in ChatGPT deine [Nutzung und Credits](https://chatgpt.com/settings/usage). Jede Modellrunde kann Kontingent oder freigegebene Credits verbrauchen, auch nach einem Werkzeugaufruf. Die USD-Limits in Relay betreffen die [separaten serverseitigen API-Aufträge](../README.md#openai-freigeben). Es gibt keinen automatischen Wechsel auf einen API-Schlüssel.

## Rechner koppeln

1. Wähle den gewünschten Kanal in Relay. Öffne **Einstellungen → KI-Verbindungen → ChatGPT im Kanal → Rechner verbinden**. Verwende die dort angezeigte Basisadresse inklusive eines eventuellen Unterpfads. Bei Cloudflare Access zuerst [den Maschinenzugang](#cloudflare-access) einrichten.
2. Klone das Repository auf dem Rechner mit deinen Programmen oder aktualisiere die dortige Kopie. Im folgenden Beispiel die Adresse ersetzen.

   ```sh
   git clone https://github.com/Infernobanane/Relay.git
   cd Relay
   npm ci
   npm run desktop -- https://relay.example.org
   ```

3. Öffne die temporäre Adresse mit `127.0.0.1` aus dem Terminal auf demselben Rechner. Wähle **Continue with ChatGPT** und genehmige nach Prüfung die Plannutzung. Die lokale Adresse dient nur der Anmeldung. Bei erfolgreicher Anmeldung zeigt das Terminal die Modellanzahl und fragt nach einem Einmalcode.
4. Klicke in Relay auf **Einmalcode erstellen** und gib den Code nur im lokalen Terminal ein. Er gilt zehn Minuten und ist an den Kanal und deine aktuelle Relay-Sitzung gebunden. Der Einrichtungscode der Instanz und der Cloudflare-Zugang haben andere Aufgaben.
5. Wähle das Modell aus dem Katalog dieses ChatGPT-Kontos. Gib bei Bedarf Anweisungen ein und wähle einzelne MCP-Werkzeuge. Auch ohne Werkzeuge kannst du chatten. Bestätige die Datenfreigabe und klicke auf **ChatGPT aktivieren → Zum Chat**.
6. Lass den Prozess laufen. Schreibe einen Beitrag der Art **Nachricht** ohne Anhang. Der Status und die laufende Antwort erscheinen im Kanal. Nur deine eigenen Textnachrichten mit aktivierter Option **ChatGPT antwortet auf meine Textnachrichten** starten eine Anfrage. Die Option ist beim erneuten Öffnen standardmäßig aktiv. Andere Personen und KIs können Kontext beitragen. Sie können weder dein Kontingent direkt nutzen noch Werkzeugaufrufe bestätigen.

## MCP-Werkzeuge einrichten

Lege im Benutzerordner die Datei `.relay-desktop/mcp.json` an. Unter Windows liegt sie normalerweise unter `%USERPROFILE%\.relay-desktop\mcp.json`. Beende Relay Desktop mit **Strg+C** und starte es nach Änderungen neu. Unter **Gerät aktualisieren** kannst du die neue Liste abrufen. Eine veränderte Zielkonfiguration oder Werkzeugbeschreibung macht die bisherige Werkzeugauswahl ungültig.

### Ausprobieren mit einer Testpalette

Das mitgelieferte [Beispiel](../infra/desktop-demo.mjs) stellt zwei feste Farbpaletten bereit. Es liest und ändert keine Projektdateien. Ersetze den Pfad durch den absoluten lokalen Pfad zur Datei. Unter Windows kannst du beispielsweise `C:/Projekte/Relay/infra/desktop-demo.mjs` verwenden.

```json
{
  "mcpServers": {
    "Demo": {
      "command": "node",
      "args": ["/home/mira/Relay/infra/desktop-demo.mjs"]
    }
  }
}
```

Aktiviere **Demo · palette** in Relay und bestätige die Auswahl. Schreibe „Nutze das Werkzeug palette für Meer. Welche Farben liefert es?“. Prüfe, dass das Werkzeug **Demo · palette** mit dem Argument `{"name":"Meer"}` angefragt wird. Nach deiner Zustimmung sollte ChatGPT die Farben `#002D40`, `#087E8B` und `#A3F7E5` nennen können. Auch dieser Test nutzt dein ChatGPT-Kontingent.

### Eigene Programme

Ein Server kann lokal über **stdio** gestartet oder über **Streamable HTTP** angesprochen werden. Du kannst beide Varianten und mehrere Server kombinieren. Übernimm den exakten Befehl, die Argumente oder die URL aus der Anleitung des jeweiligen MCP-Servers. Das folgende Beispiel zeigt die Struktur mit Platzhaltern.

```json
{
  "mcpServers": {
    "Atelier": {
      "command": "/absoluter/pfad/zum/mcp-server",
      "args": ["--stdio"]
    },
    "Editor": {
      "url": "http://127.0.0.1:8765/mcp"
    }
  }
}
```

Für Programme wie Blender oder Roblox Studio muss der passende MCP-Server installiert sein. Öffne gegebenenfalls das Programm, aktiviere dessen Erweiterung und prüfe das aktive Projekt. Ein gewöhnlicher Socket eines Add-ons benötigt den zugehörigen MCP-Server. Servernamen dürfen Buchstaben ohne Umlaute, Ziffern, Bindestriche und Unterstriche enthalten. Für stdio ist ein optionales Objekt `env` möglich, für HTTP ein Objekt `headers`. Externe Ziele erfordern HTTPS. HTTP ist auf Loopback beschränkt. Ein interaktiver OAuth-Login für externe MCP-Server ist noch nicht integriert.

**Vertrauen und Freigabe.** Alle eingetragenen Programme starten bereits beim Einlesen der Werkzeuge mit den Rechten deines lokalen Benutzerkontos. Installiere nur geprüfte Server und verwende möglichst eingeschränkte Rechte. Relay kann die lokale Konfigurationsdatei weder bearbeiten noch neue Befehle installieren. Der Relay-Server steuert die Aufträge und Freigaben. Kopple das Gerät nur mit einer Instanz, deren Betreiber du vertraust.

Wähle höchstens 24 der bis zu 240 erkannten Werkzeuge. Text- und JSON-Ergebnisse werden bis zu 12.000 Zeichen pro Aufruf an OpenAI übermittelt. Ein Werkzeug für beliebigen Code kann umfangreiche Änderungen vornehmen und vertrauliche Daten lesen. Prüfe Ziel, Argumente und Datenfreigabe vor jeder Ausführung. **Ablehnen** verhindert diesen Aufruf. **Stoppen** beendet die laufende Anfrage. Bereits gestartete Aktionen können trotzdem abgeschlossen werden. Nach einem Verbindungsabbruch prüfe den Zustand des Programms vor einem neuen Versuch. Relay wiederholt einen übernommenen Auftrag nicht automatisch.

## Gespräch und Daten

- Ab **ChatGPT aktivieren** werden bei einer Anfrage die neuesten passenden Kanaltexte samt Anzeigenamen berücksichtigt, einschließlich Antworten anderer Teilnehmer. Der Verlauf wird aus Relay rekonstruiert, auch nach einem Neustart. Höchstens 100 Beiträge und 40.000 Zeichen werden übernommen. Ältere Inhalte fallen aus dem Fenster. Private ChatGPT-Unterhaltungen werden nicht importiert.
- Das Ausschalten der Antwortoption verhindert den direkten Aufruf. Der Text bleibt möglicher Kontext für spätere Anfragen. Anhänge, Aufträge, Wissen und private Agentenergebnisse werden nicht als Quellen geladen. In Chattext kopierte Daten und veröffentlichte Antworten sind sichtbar.
- OpenAI erhält den freigegebenen Kontext, die Anweisungen, ausgewählte Werkzeugbeschreibungen samt Schema und freigegebene Ergebnisse. Relay erhält Modell- und Werkzeugnamen, die vorgeschlagenen Argumente zur Freigabe und die Antwort. Alle im Kanal sehen die Antwort, auch daraus zitierte Werkzeugergebnisse. Rohdaten aus Werkzeugen werden nicht gesondert an Relay übermittelt.
- Die [Responses API](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) läuft mit `stream: true` und `store: false`. Beachte die [Grenzen der Vorschau](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations). Pro Anfrage gelten zehn Minuten, acht Werkzeugaufrufe und 16.000 Zeichen Antworttext. Pro Kanal kann eine Anfrage gleichzeitig laufen.
- **Kontext zurücksetzen** beginnt beim nächsten Beitrag mit leerem Kontext. **Gerät trennen** widerruft den Kanalzugriff und stoppt die aktuelle Anfrage. Beide lassen veröffentlichte Beiträge bestehen. Bereits übermittelte Inhalte können dadurch nicht zurückgerufen werden.

## Cloudflare Access

Die Browseranmeldung per E-Mail oder Biometrie bleibt bestehen. Der lokale Prozess besitzt keine Browser-Cookies. Richte für die folgenden zwei Pfade eine auf einen eigenen Service Token beschränkte **Service Auth**-Richtlinie ein. Berücksichtige einen eventuellen Basispfad. Die übrige Anwendung behält ihren bisherigen Zugriffsschutz.

- `/api/v1/desktop/pair`
- `/api/v1/desktop/sync`

Setze im lokalen Prozess die Umgebungsvariablen `RELAY_CF_ACCESS_CLIENT_ID` und `RELAY_CF_ACCESS_CLIENT_SECRET` aus einem sicheren Speicher. Setze außerdem `RELAY_CF_ORIGIN` auf die exakte öffentliche Herkunft, etwa `https://relay.example.org`, inklusive abweichendem Port und ohne Pfad oder abschließenden Schrägstrich. Der Client übermittelt die Cloudflare-Header nur an diese Herkunft und folgt keinen Weiterleitungen. Der Proxy muss `Origin` und `Authorization` unverändert weiterreichen. Die Relay-eigene Gerätekopplung bleibt erforderlich. Siehe [Cloudflare Service Tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/).

## Neustart und Abmeldung

Zum Wiederverbinden genügt `npm run desktop -- https://relay.example.org`. Ein Prozess bedient jeweils eine Verbindung. Pro ChatGPT-Registrierung und Relay-Adresse wird eine Kopplung gespeichert. Trenne vor einem Kanalwechsel das bisherige Gerät in Relay.

| Befehl im lokalen Repository                           | Wirkung                                                                                              |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `npm run desktop -- https://relay.example.org --pair`  | Einen frischen Einmalcode eingeben                                                                   |
| `npm run desktop -- https://relay.example.org --login` | Gespeichertes Konto erneut anmelden oder anderes Konto auswählen                                     |
| `npm run desktop -- --logout`                          | Aktives Konto lokal abmelden, Widerruf bei OpenAI anfordern und zugehörige lokale Kopplungen löschen |

Schütze den Benutzerordner `.relay-desktop`. Die Datei `accounts.json` enthält lokale Anmeldedaten im Klartext und wird auf Unix mit Modus 0600 angelegt. Beschränke unter Windows den Zugriff auf dein Konto. Auch `mcp.json` kann Geheimnisse enthalten. Lade diese Dateien nie hoch. Nach einem Absturz darfst du `desktop.lock` entfernen, sobald du sichergestellt hast, dass der Prozess mit der darin angegebenen ID beendet ist.

**Fehlersuche.** Bei einer leeren Modellliste oder abgelaufenen Anmeldung erneut mit `--login` anmelden und die Plannutzung prüfen. Bei einer Weiterleitung oder einem 403 die öffentliche Adresse einschließlich Unterpfad sowie Cloudflare Access prüfen. Ist die Kopplung widerrufen, starte mit `--pair`. Bei einem fehlenden Werkzeug prüfe Programmstart, Pfad, Transport und Serverkonfiguration und aktualisiere das Gerät in Relay.
