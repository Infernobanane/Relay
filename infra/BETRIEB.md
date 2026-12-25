# Betrieb von Relay

Diese Anleitung gilt für eine einzelne App-Instanz hinter einem [Cloudflare Tunnel](#cloudflare-tunnel-und-access) oder Nginx Proxy Manager. Verwende für den ersten Test eine leere Datenbank und synthetische Daten. Prüfe vor dem Einsatz mit echten Projektdaten die HTTPS-Konfiguration, den Zugriff mit zwei Konten, eine Wiederherstellung sowie die Last auf deinem Server.

## Erstinstallation auf dem VPS

Vorausgesetzt sind Docker mit Compose v2 und BuildKit, Git, Node.js 22 oder 24 mit npm zur Konfiguration, eine eigene Domain und ein bereits vom Proxy verwendetes externes Docker-Netz namens `proxy-net`. Wenn dein Netz anders heißt, trage seinen Namen als `RELAY_PROXY_NETWORK` in `.env` ein. Die App vertraut bei HTTPS genau einem vorgeschalteten Proxy. Nur vertrauenswürdige Dienste dürfen Zugriff auf dieses Netz haben.

```sh
git clone https://github.com/Infernobanane/Relay.git
cd Relay
docker network inspect proxy-net --format '{{.Name}}'
npm run config:init -- https://relay.example.org
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps
```

Ersetze die Beispieldomain vor dem Aufruf durch deine öffentliche Adresse ohne abschließenden Schrägstrich. Bewahre den Einrichtungscode nur bis zum erfolgreichen Setup auf. Das Skript schreibt Datenbankpasswort, Sitzungsgeheimnis, Einrichtungscode (`SETUP_TOKEN`) und dessen Hash (`SETUP_HASH`) in eine neue `.env` mit eingeschränkten Dateirechten. Die Datei enthält vertrauliche Daten. Bewahre sie außerhalb von Git sicher auf. In Compose verwendet die App den Dienstnamen von PostgreSQL. Die Adresse mit Port 5437 dient nur der lokalen Node-Entwicklung.

Im Nginx Proxy Manager einen Proxy Host für die Domain anlegen.

| Einstellung        | Wert                              |
| ------------------ | --------------------------------- |
| Scheme             | http                              |
| Forward Hostname   | relay-app                         |
| Forward Port       | `PORT` aus `.env` (Standard 4316) |
| Websockets Support | aktiv                             |
| SSL                | gültiges Zertifikat und Force SSL |
| Advanced           | `client_max_body_size 66m;`       |

Der Proxy muss Host, Origin und Cookies korrekt weitergeben und die Client-IP für den letzten Hop setzen. API-Antworten dürfen nicht zwischengespeichert werden. Die produktive Compose-Datei veröffentlicht keine Hostports. PostgreSQL ist nur über das interne Netz erreichbar. Verwende die lokale Override-Datei ausschließlich auf deinem Entwicklungsrechner.

Prüfe `https://relay.example.org/api/health` auf HTTP 200 und öffne `/setup`. Nach erfolgreicher Einrichtung ist der Code verbraucht. Im Browser gibt es keine öffentliche Registrierung. Weder SMTP noch Modellschlüssel sind erforderlich. Einladungslinks sind vertraulich und sollten ausschließlich an die vorgesehene Person gehen.

## Cloudflare Tunnel und Access

Am Beispiel `https://relay.example.org/setup` ist **`PUBLIC_URL=https://relay.example.org`** die öffentliche Herkunft. Der Browser spricht HTTPS mit Cloudflare. Der Tunnel kann intern über HTTP mit Relay auf **`PORT=4316`** sprechen. Der interne Port gehört nur dann zur öffentlichen Adresse, wenn er tatsächlich in der Browser-URL steht. Die Subdomain gehört zur Herkunft. Eine Freigabe für `https://example.org` deckt `https://relay.example.org` nicht ab.

Cloudflare Access kann vor dem Laden der Seite eine Anmeldung per E-Mail oder Biometrie verlangen und danach zu Relay zurückleiten. Relay prüft die Herkunft der anschließenden API-Anfragen und verwaltet seine eigene Sitzung. Eine Access-Anmeldung ersetzt das Relay-Konto nicht. Füge die Anmeldedomain von Access nicht als erlaubte Herkunft hinzu. Falls die Access-Sitzung abläuft, lade die Seite neu und durchlaufe die Anmeldung erneut, bevor du den Auftrag noch einmal abschickst.

Bei einer **leeren Datenbank und leerer `PUBLIC_URL`** kann die erste HTTPS-Einrichtung die Adresse dauerhaft festlegen. Dazu müssen der verschlüsselt übermittelte Adresswert und der Browser-Header `Origin` exakt übereinstimmen, `Sec-Fetch-Site` muss `same-origin` sein und der Einrichtungscode muss stimmen. Die Adresse wird erst zusammen mit dem Owner-Konto gespeichert. `Host`, `X-Forwarded-Host` und Besuche der Loginseite ändern die erlaubte Adresse nicht. Für ein bestehendes System, einen Unterpfad, einen eingehenden MCP-Server oder einen Proxy ohne Fetch-Metadaten gib die Adresse ausdrücklich vor.

Für eine vorhandene `.env` im Projektordner die Beispieldomain ersetzen und ausführen:

```sh
git pull --ff-only
npm run config:repair -- https://relay.example.org 4316
```

Für eine neue Installation verwende stattdessen `npm run config:init -- https://relay.example.org 4316`. Wähle anschließend **eine** der folgenden Varianten.

| Wo läuft cloudflared?                   | HTTP-Ziel der Tunnelroute | Startbefehl                                                                |
| --------------------------------------- | ------------------------- | -------------------------------------------------------------------------- |
| Eigener Container im selben Docker-Netz | `http://relay-app:4316`   | `docker compose up -d --build --wait`                                      |
| Host-Dienst oder Host-Netzwerk          | `http://127.0.0.1:4316`   | `docker compose -f compose.yaml -f infra/tunnel.yaml up -d --build --wait` |

In einem gewöhnlichen eigenen Container zeigt `127.0.0.1` auf diesen Container selbst. Bei Nutzung des Host-Netzwerks gilt die zweite Zeile. Wenn dein bisheriges Ziel bereits JSON von Relay liefert, ist der Dienst erreichbar. Behalte das funktionierende Ziel und die zugehörige Portfreigabe bei.

Im ersten Fall muss das bestehende Netz des Tunnel-Containers auch Relay zur Verfügung stehen. Setze bei Bedarf `RELAY_PROXY_NETWORK` auf dessen Namen. Standard ist `proxy-net`. Im zweiten Fall veröffentlicht [infra/tunnel.yaml](tunnel.yaml) ausschließlich die App an der Loopback-Adresse. PostgreSQL bleibt intern. Wenn ein zusätzlicher Reverse Proxy zwischen Tunnel und Relay sitzt, bleibt das Tunnelziel der Proxy. Leite dort an den Relay-Dienst weiter und erhalte die ursprüngliche Herkunft.

- Verwende denselben öffentlichen Hostnamen in der Cloudflare-Access-Anwendung und der Tunnelroute. Behalte den Zugriffsschutz auch für die API bei. Leite `Origin` und Cookies unverändert weiter. Erlaube WebSocket-Upgrades. Deaktiviere Cache-Regeln für `/api/*`.
- Melde dich über Access an, prüfe `/api/health` und öffne `/setup`. Der benötigte Wert ist `SETUP_TOKEN` aus der lokalen `.env`. Ein vorhandener reiner Hash wird bei der Reparatur durch einen neuen Code mit passendem Hash ersetzt. Ein Cloudflare-Tunnel-Token oder Access-Cookie gehört nicht in das Relay-Formular.
- Bei 403 mit **„Nicht zugelassene Herkunft“** vergleiche den `Origin` der fehlgeschlagenen Anfrage mit der effektiven Konfiguration. Gib nur die benötigten beiden Werte aus, beispielsweise mit `docker compose exec relay-app node -p "JSON.stringify([process.env.PUBLIC_URL,process.env.PORT])"`. Nach einer Änderung erstelle den Container mit dem passenden Startbefehl neu. Bei einer Access-Anmeldeseite oder einem von Cloudflare erzeugten Fehler prüfe die Access-Sitzung und die Richtlinie für diesen Host.

### Feste Zuordnung in Compose und Unterpfade

Alternativ zur `.env` kannst du die Adresse in einer eigenen `compose.override.yaml` festlegen. So bleibt die Änderung unabhängig von Updates an `compose.yaml`.

```yaml
services:
  relay-app:
    environment:
      PUBLIC_URL: 'https://example.org/apps/relay'
```

Für den Betrieb direkt unter einer Subdomain verwende z. B. `https://relay.example.org`. Bei einem Unterpfad wie `/apps/relay` leite das Präfix **unverändert** an Relay weiter, auch für statische Dateien, API und WebSockets. Die Einrichtung liegt dann unter `/apps/relay/setup`. Die Pfadsegmente dürfen Buchstaben, Ziffern, Bindestriche und Unterstriche enthalten. Die ersten Segmente `api`, `setup`, `login`, `invite`, `settings` und `mcp` sind reserviert. Der interne Healthcheck bleibt unter `/api/health` erreichbar. Der MCP-Server verwendet `/apps/relay/mcp` sowie `/.well-known/oauth-protected-resource/apps/relay/mcp`. Das integrierte OAuth verwendet `/apps/relay/oauth/…` und `/.well-known/oauth-authorization-server/apps/relay`.

Verwendest du `-f`, nenne die zusätzliche Override-Datei ausdrücklich. Beispiel für den Tunnel auf dem Host:

```sh
docker compose -f compose.yaml -f infra/tunnel.yaml -f compose.override.yaml up -d --build --force-recreate --wait relay-app
```

**Falls weiterhin localhost erscheint**, prüfe den tatsächlich laufenden Container. Bei leerer `PUBLIC_URL` zeigt der Startlog die gespeicherte Adresse oder den Hinweis auf die Ersteinrichtung. Ein alter Container behält seine Umgebung bei einem bloßen Neustart. Prüfe auch exportierte Shell-Variablen, die dem Wert der `.env` vorgehen können, sowie zusätzliche Compose-Dateien. Die eigene `compose.override.yaml` hat bei obigem Aufruf das letzte Wort. Gib keine ungekürzte Ausgabe von `docker compose config` weiter, da sie Zugangsdaten enthält.

## Port oder Domain ändern

Bei bestehender Installation und bei HTTP 403 „Nicht zugelassene Herkunft“ aktualisiere die Konfiguration. Ersetze die Beispieldomain durch die **exakte öffentliche Basisadresse** aus dem Browser, ggf. einschließlich eines festen Unterpfads. Lass `/setup` und `/login` weg. Auch ein abweichender externer HTTPS-Port gehört zur Adresse. 4316 ist der interne Port des Containers. Trage denselben Wert in Nginx Proxy Manager als Forward Port ein.

```sh
git pull --ff-only
npm run config:repair -- https://relay.example.org 4316
docker compose up -d --build --wait
```

Der Befehl erhält die übrigen Zugangsdaten und schreibt die Datei mit Modus 0600. Wenn bisher nur der Hash vorhanden war, gilt für die Ersteinrichtung jetzt der neue Wert aus `SETUP_TOKEN`. Lösche nach erfolgreichem Setup nur die Zeile `SETUP_TOKEN` aus der Datei. Für spätere Portänderungen reicht es, `PORT` zu ändern, den Proxy anzupassen und Compose erneut wie oben zu starten. Prüfe bei anhaltendem Fehler, ob der Proxy den ursprünglichen `Origin` unverändert weitergibt. Ersetze ihn nie durch einen festen Wert.

## Owner-Zugang lokal wiederherstellen

Auf dem Server im Projektverzeichnis in einem interaktiven Terminal ausführen. Ersetze die E-Mail-Adresse durch die des eingerichteten Owners.

```sh
docker compose exec relay-app npm run manage -- reset-owner owner@example.org
```

Der Befehl erzeugt ein neues zufälliges Passwort, gibt es einmalig auf dem Terminal aus und löscht die Sitzungen des Owners. Speichere das Passwort im Passwortmanager. Ohne interaktives Terminal verweigert das Werkzeug die Ausgabe. Die Anmeldung und alle folgenden Datenabrufe prüfen die Sitzung erneut. Bestehende Live-Verbindungen werden spätestens mit der nächsten Sitzungsprüfung geschlossen.

## Sicherung

Sichere täglich und vor jedem Update Datenbank und Medien gemeinsam. Wähle ein geschütztes Verzeichnis außerhalb des Checkouts. Das folgende Beispiel setzt eine laufende App voraus und unterbricht die Nutzung kurz. Bei Fehlern startet die Shell die App über den EXIT-Trap wieder. Kontrolliere das Ergebnis, verschlüssele das Verzeichnis und übertrage es auf einen getrennten Speicher. Sichere die Konfiguration separat in deinem Geheimnisspeicher.

```sh
(
  set -eu
  umask 077
  backup="$HOME/relay-backups/$(date -u +%Y%m%dT%H%M%SZ)"
  mkdir -p "$backup/media"
  docker compose stop relay-app
  trap 'docker compose start relay-app' EXIT
  docker compose exec -T relay-postgres pg_dump -U relay -d relay -Fc > "$backup/relay.dump"
  docker compose cp relay-app:/app/media/. "$backup/media/"
  git rev-parse HEAD > "$backup/commit"
  (cd "$backup" && find media -type f -exec sha256sum {} + > media.sha256 && sha256sum relay.dump > db.sha256)
)
```

## Probeweise Wiederherstellung

Verwende einen **separaten, leeren Checkout** auf einer isolierten Testmaschine mit dem in `commit` vermerkten Stand. Die beiden lokalen Ports müssen frei sein. Die folgenden Befehle setzen eine neue, leere Datenbank und neue Volumes voraus. Ein eigener Compose-Projektname verhindert das versehentliche Teilen von Volumes mit der Hauptinstanz.

```sh
export COMPOSE_PROJECT_NAME=relay-restore-test
export RELAY_OPENAI_API_KEY=
export RELAY_ANTHROPIC_API_KEY=
export RELAY_GEMINI_API_KEY=
export RELAY_GITHUB_APP_ID=
export RELAY_GITHUB_PRIVATE_KEY_BASE64=
export RELAY_MCP_ISSUER=
export RELAY_MCP_JWKS_BASE64=
export RELAY_MCP_DEMO=false
export RELAY_MCP_URL=
export RELAY_MCP_TOKEN=
export RUN_WORKERS=0
export COMPOSE_FILE=compose.yaml:infra/local.yaml
backup="$HOME/relay-backups/ZEITSTEMPEL"
(cd "$backup" && sha256sum -c db.sha256 && { test ! -s media.sha256 || sha256sum -c media.sha256; })
npm run config:init -- http://localhost:4316 --no-print-token
docker compose build relay-app
docker compose up -d --wait relay-postgres
docker compose exec -T relay-postgres pg_restore -U relay -d relay --no-owner --exit-on-error < "$backup/relay.dump"
docker compose exec -T relay-postgres psql -U relay -d relay -c 'DELETE FROM integration_secrets; DELETE FROM session; UPDATE invitations SET "revokedAt" = now() WHERE "acceptedAt" IS NULL;'
docker compose run --rm --no-deps -T --user root -v "$backup/media:/restore:ro" relay-app sh -ec 'cp -a /restore/. /app/media/ && chown -R node:node /app/media'
docker compose up -d --wait
```

Dieser Test löscht die verschlüsselten Verbindungen und OAuth-Tokens ausschließlich in der isolierten Testkopie, verwendet neue Sitzungsgeheimnisse und widerruft offene Einladungen. Bei einer produktiven Wiederherstellung benötigst du das gesichert aufbewahrte ursprüngliche `BETTER_AUTH_SECRET` zum Entschlüsseln. Der neue Einrichtungscode hat bei einer eingerichteten Datenbank keine Wirkung. Prüfe Anmeldungen, Nachrichtenanzahl, mindestens ein Bild und ein Video, die Rollen beider Konten und einen abgewiesenen Direktzugriff auf einen fremden Anhang. Halte Datum und Ergebnis fest. Schütze auch diese Testkopie wie die produktiven Daten.

## Agentenläufe und Modellanbieter

Die App startet standardmäßig zwei Worker für lokale Simulationen und freigegebene Modellaufrufe. Über `RUN_WORKERS` in der Datei `.env` kannst du die Anzahl auf 0, 1 oder 2 setzen. Übernimm eine Änderung mit `docker compose up -d --wait relay-app`. Mit 0 pausiert die Verarbeitung. Die App nimmt weiter Aufträge entgegen, die sich in der Warteschlange stoppen lassen. Lass aktive Aufrufe vor geplanter Wartung möglichst abschließen. Für einen Restore der Testkopie bleiben die Worker pausiert und alle Anbieterschlüssel leer.

Der Owner kann [KI-Verbindungen](../README.md#ki-verbindungen) direkt im Projekt einrichten. Relay schützt eingegebene API-Schlüssel und MCP-Tokens bei der Übertragung zusätzlich zu HTTPS mit einem einmaligen JWE. `integration_secrets` speichert sie mit AES-256-GCM und einem aus `BETTER_AUTH_SECRET` abgeleiteten Schlüssel. Sichere dieses Geheimnis getrennt von der Datenbank. Die Verbindungen gelten instanzweit. Speichern aktiviert die Verbindung im gewählten Projekt. Beim Ersetzen oder Trennen enden die bisherigen Tarife und Freigaben. Der Dienst selbst behält seinen Schlüssel bis zum Widerruf beim Anbieter.

Alternativ kannst du die Anbieterschlüssel für `relay-app` in der geschützten Serverumgebung oder einer lokalen `.env` mit Dateimodus 600 hinterlegen. Diese Werte haben Vorrang. Beim Entfernen eines Serverwerts kann ein früher gespeicherter Wert wieder sichtbar werden. Prüfe deshalb Zugang und Projektfreigaben. Die Konfiguration erzeugt leere Felder. Bei bestehenden Installationen kannst du die benötigten Variablen ergänzen. Erlaube ausgehenden HTTPS-Zugriff nur für die gewählten Dienste.

| Variable                  | HTTPS-Ziel für Zählung und Generierung |
| ------------------------- | -------------------------------------- |
| `RELAY_OPENAI_API_KEY`    | `api.openai.com`                       |
| `RELAY_ANTHROPIC_API_KEY` | `api.anthropic.com`                    |
| `RELAY_GEMINI_API_KEY`    | `generativelanguage.googleapis.com`    |

Nach einem Wechsel in der `.env` den App-Container mit den gleichen Compose-Dateien neu erstellen, als Owner den Tarif des Anbieters erneuern und ausstehende Aufträge mit neuer Vorschau prüfen. Falls ein Schlüssel offengelegt wurde, widerrufe ihn umgehend beim Anbieter und prüfe die Verbrauchsdaten. Niemals Schlüssel, vollständige Umgebungsvariablen oder ungeschwärzte Compose-Ausgaben weitergeben.

Gleiche unter **Kosten & Budgets → Echte Kosten** ungeklärte Aufrufe und Nachbelastungen mit den Anbieterbelegen ab. Der UTC-Monat der Reservierung bleibt bei der Korrektur erhalten. Prüfe bei einer Sperre die Preise, den Verbrauch, die Aufruf-IDs und alle offenen Reservierungen, bevor du den Betrieb über **Sperre prüfen** wieder freigibst.

Nach einem Neustart übernimmt ein Worker offene Jobs, sobald die bisherige Zuordnung abgelaufen ist. Das dauert höchstens 30 Sekunden zuzüglich der Wartezeit in der Schlange. Ein bereits begonnener Aufruf ohne gespeichertes Ergebnis erscheint als **Klärung nötig**. Prüfe den Verlauf am Auftrag, bevor du bewusst einen neuen Versuch startest. Eine abgemeldete oder gesperrte Sitzung verhindert die Ausführung wartender Jobs. Das gilt auch für die beim Restore gelöschten Sitzungen.

## GitHub App

Für die [optionalen GitHub-Quellen](../README.md#github-quellen) benötigt nur `relay-app` ausgehenden HTTPS-Zugriff auf `api.github.com`. Lege den privaten PEM-Schlüssel außerhalb des Checkouts mit Dateimodus 600 ab. Die App-ID ist die numerische ID der GitHub App. Die Installations-ID trägst du später pro Freigabe in Relay ein.

Setze die Werte über deine geschützte Serverkonfiguration. Ein Beispiel für eine Shell ohne Befehlsprotokollierung der expandierten Werte ist unten angegeben. Ersetze die Beispiel-ID und den Pfad. Verwende beim lokalen Betrieb zusätzlich die ursprünglichen Compose-Dateien.

```sh
export RELAY_GITHUB_APP_ID=123456
export RELAY_GITHUB_PRIVATE_KEY_BASE64="$(base64 < "$HOME/relay-secrets/github-app.pem" | tr -d '\n')"
docker compose up -d --build --wait relay-app
unset RELAY_GITHUB_PRIVATE_KEY_BASE64 RELAY_GITHUB_APP_ID
```

Der Export gilt für diesen Aufruf. Stelle bei einer späteren Neuerstellung des Containers beide Werte erneut bereit oder verwende die geschützte lokale `.env`. Base64 ist keine Verschlüsselung. Halte die Systemzeit synchron, da die App kurzlebige signierte Anmeldungen nutzt. Installationstokens sind auf ein Repository und lesenden Zugriff beschränkt. Relay speichert weder Tokens noch einen Dateicache in der Datenbank. Datenbanksicherungen können Pfade, Objekt-IDs, Zeilenbereiche und veröffentlichte Antworten enthalten.

Bei Verdacht auf einen Schlüsselverlust sperre die Installation auf GitHub, widerrufe den betroffenen Schlüssel, ersetze ihn auf dem Server und prüfe die Kanalrechte. Die Projektleitung kann eine lokale Freigabe auch während eines GitHub-Ausfalls vollständig widerrufen. Für Testwiederherstellungen bleiben beide GitHub-Variablen leer.

## MCP-Werkzeugdienst

Die optionale [MCP-Quelle für Spielregeln](../README.md#spielregeln-als-quellen) ist standardmäßig aus. Die [Modellverbindung über MCP](../README.md#ein-eigenes-mcp-modell-verbinden) wird separat in Relay eingerichtet. Nur `relay-app` braucht die Einstellungen. Ändere sie in der geschützten Serverkonfiguration (für eine lokale `.env` Dateimodus 600) und erstelle den Container mit den ursprünglichen Compose-Dateien neu. Der Pilot bietet drei Betriebsarten.

| Betrieb                  | `RELAY_MCP_DEMO` | `RELAY_MCP_URL`                       | `RELAY_MCP_TOKEN`                             |
| ------------------------ | ---------------- | ------------------------------------- | --------------------------------------------- |
| Aus                      | `false`          | leer                                  | leer                                          |
| Lokaler Test             | `true`           | leer                                  | leer                                          |
| Eigener geprüfter Dienst | `false`          | z. B. `https://rules.example.org/mcp` | optionales Bearer-Token nur für diesen Dienst |

**Lokaler Test.** Der [Testdienst](../apps/api/src/mcp/demo.ts) bindet im App-Container ausschließlich an `127.0.0.1` auf einem dynamischen Port. Er hat drei feste Texte. Öffne keinen Port am Host. Die Demo lässt sich nicht mit externer URL oder Token kombinieren.

**Externer Dienst.** Prüfe zuerst Betreiber, Protokollierung, Verfügbarkeit und Kosten. Verwende nur ein kostenloses, lesendes Werkzeug ohne weitere Berechtigungen. Relay kann die Abrechnung und die tatsächlichen Rechte des Dienstes nicht kontrollieren. Gib dem Dienst keine Zugänge zu Relay, GitHub oder Modellkonten. Verwende bei Bedarf ein eigenes, auf das Werkzeug beschränktes Token. Trage Geheimnisse ausschließlich in die Serverkonfiguration ein. Die URL ist für berechtigte Mitglieder sichtbar und darf keine vertraulichen Pfade enthalten.

- Erlaube im ausgehenden Netzwerk nur das geprüfte öffentliche HTTPS-Ziel auf Port 443. Verwende einen kleingeschriebenen DNS-Namen und einen Pfad wie `/mcp` oder `/rules/mcp`. IP-Literale, URL-Zugangsdaten, Query, Fragmente und Weiterleitungen sind gesperrt. Relay prüft alle aufgelösten Adressen und bindet die Verbindung an die ausgewählte Adresse und den TLS-Namen. Andere interne Dienste werden nicht unterstützt.
- Der Dienst muss zustandsloses Streamable HTTP mit einzelnen JSON-Antworten unterstützen. Sitzungs-IDs, komprimierte Antworten, SSE, automatische Anmeldung und nachgeladene Werkzeuglisten sind gesperrt. `tools/list` muss exakt das eine [geprüfte Werkzeug samt Schema und Hinweisen](../apps/api/src/mcp/client.ts) liefern. Änderungen blockieren den Aufruf und widerrufen die betroffene Freigabe. Für eine neue Schemaversion ist eine Codeprüfung nötig.
- Pro Anfrage gelten 4 KiB, pro Antwort 32 KiB und für den Regeltext 4 KiB UTF-8. Die gesamte Verbindung einschließlich Prüfung und Abruf hat ein Zeitlimit von 1 bis 8 Sekunden. Im Kanal sind je Profil täglich 1 bis 30 Abrufe möglich. Fehlversuche zählen mit. Eine erneute Freigabe setzt das Tageskontingent nicht zurück. Der Tageswechsel ist um 00:00 UTC.
- Beim Wechsel von URL, Token oder Authentifizierungsgeheimnis passen bestehende Freigaben nicht mehr zur Konfiguration. Widerrufe vor einem Wechsel oder vor dem Abschalten die betroffenen Freigaben unter **MCP-Werkzeuge**, damit sie auch bei Rückkehr zur alten Konfiguration gesperrt bleiben. Bei Verdacht auf Missbrauch sperre zusätzlich das Token beim Dienst.
- Die Datenbank enthält die Aufrufreferenz, Zuordnungen, Thema, Status, Laufzeit und Revision. Regeltexte sind höchstens 15 Minuten nutzbar. Relay entfernt abgelaufene Texte beim Start und anschließend minütlich. Der Widerruf entfernt die Texte der Freigabe sofort. Behandle Sicherungen und veröffentlichte Antworten als vertraulich, da sie Inhalte der Regeln enthalten können.

## Eingehende MCP-Clients

Der Endpunkt `/mcp` ist automatisch aktiv. Ohne `RELAY_MCP_ISSUER` und `RELAY_MCP_JWKS_BASE64` übernimmt Relay die Anmeldung und Tokenausgabe. Erst die Freigabe durch den Owner mit Projektleitung gewährt Chat- oder Agentenzugriff. Das integrierte OAuth nutzt dynamische Clientregistrierung (90 Tage), PKCE S256, eine Freigabe durch den angemeldeten Owner (10 Minuten Zeitfenster) und einmal einlösbare Codes (60 Sekunden). Zugriffstokens gelten höchstens eine Stunde. Das Erneuerungstoken wechselt bei jeder Verwendung. Die Freigabe endet spätestens zum nächsten UTC-Monat oder mit dem Widerruf.

### Reverse Proxy und Cloudflare Access

Leite Host, Pfad, Bearer-Header und `WWW-Authenticate` unverändert weiter. Der öffentliche Host muss zur eingerichteten Adresse passen. Unter einer Subdomain ohne Pfad benötigen die Clients folgende Routen ohne vorgeschaltete interaktive HTML-Anmeldung.

| Route                                                                                                                   | Erwartetes Verhalten                                                                           |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `/mcp`                                                                                                                  | Ohne Cookie und Token HTTP 401 mit `WWW-Authenticate`. Mit gültigem Bearer-Token MCP über POST |
| `/.well-known/oauth-protected-resource/mcp` und bei integrierter Anmeldung auch `/.well-known/oauth-protected-resource` | Öffentliche JSON-Metadaten der Ressource                                                       |
| `/.well-known/oauth-authorization-server`                                                                               | Bei integrierter Anmeldung öffentliche JSON-Metadaten des Ausstellers                          |
| `/oauth/register`, `/oauth/token`                                                                                       | Bei integrierter Anmeldung Registrierung bzw. Einlösung per POST                               |

Beschränke eventuelle Access-Ausnahmen genau auf diese Maschinenpfade. Schütze die übrigen Seiten, `/oauth/authorize`, `/settings/mcp-clients` und die Browser-API weiterhin. Halte Anmeldedaten, Codes, Anfrage- und Antworttexte aus Proxy-Logs und Caches heraus. Der Proxy darf keine Cookies hinzufügen. Kommt eine Anmeldeseite oder ein Redirect statt JSON zurück, prüfe die Access-Regeln. Die folgenden Aufrufe senden keine Geheimnisse.

```sh
curl -i https://relay.example.org/mcp
curl -i https://relay.example.org/.well-known/oauth-protected-resource/mcp
curl -i https://relay.example.org/.well-known/oauth-authorization-server
```

### Externen OAuth-Aussteller verwenden

Bestehende Konfigurationen behalten ihren externen Aussteller. Der [lokale Testclient](../README.md#lokal-mit-dem-testclient-ausprobieren) verwendet diesen Modus mit temporären Testschlüsseln.

1. Registriere beim Aussteller die vollständige Ressourcen-URL, z. B. `https://relay.example.org/mcp`, und erlaube die Scopes aus der Tabelle unten. Registriere den Zielclient mit seiner exakten Rücksprungadresse. Für interaktive Clients verwende den Authorization Code Flow mit PKCE S256 und dem Ressourcenparameter nach RFC 8707. Die Metadaten des Autorisierungsservers müssen für den Client erreichbar sein.
2. Prüfe den Aussteller und exportiere seine **öffentlichen Signaturschlüssel** im JWKS-Format aus einer vertrauenswürdigen Quelle. Verwende pro Schlüssel ein eigenes `kid`. Der Pilot unterstützt RS256 oder ES256 mit P-256. Bewahre private Schlüssel ausschließlich beim Aussteller auf. Konfiguriere in Relay weder das Clientgeheimnis noch ein Zugriffstoken.
3. Setze auf dem Server `RELAY_MCP_ISSUER` auf die exakte HTTPS-Kennung des Ausstellers und `RELAY_MCP_JWKS_BASE64` auf den einzeilig Base64-kodierten öffentlichen JWKS. Stelle beide Werte bei jeder Containererstellung bereit. Beispiel für eine Shell mit den Compose-Dateien der bestehenden Installation

   ```sh
   export RELAY_MCP_ISSUER=https://auth.example.org
   export RELAY_MCP_JWKS_BASE64="$(base64 < "$HOME/relay-config/public-jwks.json" | tr -d '\n')"
   docker compose up -d --build --wait relay-app
   ```

4. Leite den ursprünglichen Host, das Autorisierungsheaderfeld und die beiden Pfade `/mcp` und `/.well-known/oauth-protected-resource/mcp` per HTTPS durch den Proxy. Deaktiviere das Protokollieren von Autorisierungsheadern, Texten und Antworten. Der Host muss zu `PUBLIC_URL` passen. Relay weist Cookies, fremde Origin-Header und Query-Parameter am MCP-Endpunkt ab. Der Pilot unterstützt serverseitige Clients mit zustandslosem Streamable HTTP. Es gibt keine SSE-Verbindung und keinen Browserzugriff über fremde Origins.
5. Prüfe, dass die öffentlichen Ressourcenmetadaten nach RFC 9728 die korrekte `resource` und `authorization_servers` ausweisen. Ohne Token muss `/mcp` mit HTTP 401 und einem `WWW-Authenticate`-Verweis auf die Metadaten antworten. Bei nur einer der beiden externen Variablen bricht der Start ab.
6. Öffne als Owner mit Projektleitung **MCP-Clients**. Vergleiche Endpunkt und Aussteller, wähle Kanal und Zugriffsart aus und übernimm `client_id` und `sub` aus dem Identitätsmanagement. Die Werte müssen exakt stimmen. Wähle für den Kanal **Am Chat teilnehmen** und einen eindeutigen Anzeigenamen. Für den privaten Modus **Agenten privat anfragen** wählst du stattdessen eine Profilversion. Widerrufe eine alte oder abgelaufene Freigabe vor der Neuanlage.

### Token und Werkzeuge

Bei externem OAuth prüft [Relay](../apps/api/src/mcp/server/auth.ts) lokal signierte JWT-Zugriffstokens mit `typ=at+jwt`, bekanntem `kid`, passendem `iss`, genau einem `aud` als Zeichenkette mit der Ressourcen-URL, `client_id`, `sub`, `jti`, `iat`, `exp` und durch Leerzeichen getrennten `scope`-Werten. Die Gültigkeitsdauer beträgt maximal eine Stunde. Synchronisiere die Systemzeit. Der Client übergibt das Token bei jedem Aufruf im Authorization-Header als Bearer-Token. Relay akzeptiert keine ID-Tokens, Browser-Sitzungen oder API-Schlüssel anderer Dienste.

| Scope           | Werkzeug            | Argumente                                                                   |
| --------------- | ------------------- | --------------------------------------------------------------------------- |
| `chat:read`     | `list_chats`        | Leeres Objekt. Jede `chatId` bezeichnet eine Chat-Freigabe.                 |
| `chat:read`     | `read_chat`         | `chatId`, optional die zuletzt erhaltene Position `after`                   |
| `chat:write`    | `send_chat_message` | `chatId`, neue UUID als `requestId` und eigener `text` bis 4.000 Zeichen    |
| `agents:read`   | `list_agents`       | Leeres Objekt. Die zurückgegebene `agentId` bezeichnet genau eine Freigabe. |
| `agents:invoke` | `ask_agent`         | `agentId`, neue UUID als `requestId` und eigener `text` bis 4.000 Zeichen   |
| `results:read`  | `get_result`        | `requestId` aus der eigenen Anfrage                                         |

**Chat.** Die integrierte Anmeldung gibt dem Client nur die Rechte des gewählten Modus. Für Chatteilnehmer sind das `chat:read` und `chat:write`. Eine bestehende Agentenfreigabe berechtigt nicht zum Lesen oder Schreiben von Kanalnachrichten. Relay speichert die aktuelle Kanalposition bei der Freigabe und liefert nur neuere Chattexte und veröffentlichte Antworten. `read_chat` liefert höchstens 20 Beiträge in aufsteigender Reihenfolge. Relay beginnt bei etwa 16 KiB eine neue Seite und lässt einzelne längere Texte vollständig. Verwende bei `more: true` den zurückgegebenen Wert `after` für die nächste Seite. Speichere die Position getrennt je `chatId`. Ein wiederholter Versand mit identischer Anfrage-ID und identischem Text erzeugt keinen weiteren Beitrag. Bei Widerruf oder Ablauf endet der Zugriff, die veröffentlichten Nachrichten bleiben sichtbar. Ein neuer Zugang beginnt an der dann aktuellen Position.

**Private Anfragen.** Für einen vollständigen Ablauf braucht der Client die drei Scopes `agents:read`, `agents:invoke` und `results:read` und eine passende Relay-Freigabe mit Auftragsrecht. Ein identischer erneuter Aufruf mit derselben UUID liefert die ursprüngliche Annahmebestätigung. Eine geänderte Nutzlast erzeugt einen Konflikt. Neue UUIDs begründen neue Aufträge. Pro Freigabe gelten 1 bis 50 angenommene Anfragen je UTC-Tag. Pro IP-Adresse sind 180 HTTP-Anfragen pro Minute zulässig. Relay akzeptiert pro POST eine JSON-RPC-Nachricht von maximal 32 KiB. Bei fehlendem Scope liefert der Server HTTP 403 mit einem Bearer-Hinweis auf die benötigte Berechtigung. Verwende für die Ergebnisabfrage einen Abstand von mehreren Sekunden.

Bei einem externen Modell bedeutet `awaiting_approval`, dass der Owner den konkreten Versand prüfen muss. Erst mit dieser Entscheidung reserviert Relay die maximalen Kosten für Instanz, Projekt und Clientfreigabe. Eine Ablehnung hat den Status `denied`. Freigabe und Ausführung müssen binnen 15 Minuten und vor Ablauf des ursprünglichen Tokens und der Freigabe erfolgen. Nur `succeeded` liefert eine Antwort. Bei `uncertain` zuerst die Kosten prüfen. Behandle jede Antwort als ungeprüften Text.

### Widerruf und Aufbewahrung

- Die Freigabe endet zum UTC-Monatswechsel. Beim Widerruf einer privaten Agentenfreigabe sperrt Relay neue Aufträge und Ergebnisabrufe, löscht gespeicherte Texte dieser Freigabe und gibt Reservierungen für wartende Aufträge frei. Bereits versandte Modellanfragen können weiterhin Kosten verursachen.
- Relay entfernt angenommene Eingabetexte bei Abschluss, Ablehnung oder in der minütlichen Bereinigung nach Ablauf. Antworten sind höchstens 24 Stunden ab Anfrage mit einem gültigen Token derselben Identität abrufbar. Die Bereinigung entfernt danach den Antworttext. Identitäten, Anfrageprüfsummen, Status, Prüfprotokoll und Buchungen bleiben erhalten. Schütze Datenbank und Sicherungen entsprechend.
- Schlüssel werden lokal geprüft. Es gibt keine automatische Nachladung und keine Live-Abfrage zur Tokensperre. Bei einem Sicherheitsvorfall sofort die betroffenen Freigaben in Relay widerrufen und Tokens beim Aussteller sperren. Zum Schlüsselwechsel den geprüften JWKS aktualisieren und den Container neu erstellen. Verwende bei einem planmäßigen Wechsel übergangsweise beide öffentlichen Schlüssel.
- Zum Abschalten aller eingehenden Zugriffe die Freigaben widerrufen und `/mcp` am Proxy sperren. Leere Ausstellervariablen aktivieren die integrierte Anmeldung. Teste eine Wiederherstellung in einem isolierten Netz mit pausierten Workern.

## Laufender Betrieb

- Prüfe bei Problemen zuerst `docker compose ps` und `docker compose logs --tail 80 relay-app`. Teile keine Zugangsdaten, Anmeldelinks oder vollständigen Konfigurationsausgaben.
- Beobachte den freien Speicher für Medien, Datenbank, Logs und Backups. Angefangene Uploads ohne Nachricht werden aus der Upload-Tabelle nach 24 Stunden stündlich bereinigt. Es gibt noch keine projektbezogene Speicherquote.
- Der Client lädt fehlende Nachrichten über Kanalpositionen nach. Das Live-Signal enthält keine Inhalte. Die WebSocket-Verbindungen liegen im Speicher einer einzigen App-Instanz.
- Vor einem Update den alten Commit vermerken und einen Restore prüfen. Nach dem Wechsel auf den geprüften neuen Stand erneut `docker compose up -d --build --wait` ausführen. Für einen Rückweg den früheren Stand mit der passenden Datensicherung auf einer getrennten Instanz starten.
