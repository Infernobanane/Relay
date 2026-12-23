# Glasmodus für Graphit und Frost

**UI01 umgesetzt** · [Weitere Aufgaben](../README.md#weitere-aufgaben) · Unabhängig vom KI-Ausbau

Wie in der Vorlage `Relay-Graphit.html` schimmert der blaue Hintergrund durch die linke Navigation und die rechten Projektdetails. Die Mitte bleibt ruhig und deckend, damit Nachrichten, Code und Eingaben gut lesbar sind.

## Bedienung

Unter **Sitzungen & Ansicht → Darstellung** steuert die vorhandene Option **Transparenz reduzieren** beide Seitenleisten. Bei gesetztem Häkchen sind die Flächen deckend. Ohne Häkchen ist der Glaseffekt aktiv, sofern das Betriebssystem Transparenz erlaubt und der Browser den Effekt unterstützt. Ein Wechsel zwischen Graphit und Frost behält die Auswahl bei.

## Gestaltung nach der Vorlage

| Bereich       | Vorgabe                                                                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hintergrund   | Weiche blaue Verläufe und diagonale Lichtstreifen hinter dem Projektraum. Auf dem Desktop eine helle, 1 px feine Kontur, 23 px Eckenradius und ein weicher Schatten. Mobil entfällt der äußere Rahmen. |
| Seitenleisten | Den Hintergrund mit `backdrop-filter: blur(30px) saturate(115%)` weichzeichnen. Beschriftungen, Symbole und Bedienelemente bleiben scharf.                                                             |
| Graphit       | Dunkles Milchglas mit `rgba(33, 40, 52, 0.71)`, links unten und rechts oben leicht aufgehellt.                                                                                                         |
| Frost         | Helles Milchglas mit `rgba(245, 249, 255, 0.77)` und dunkler Schrift.                                                                                                                                  |
| Chat          | Feine senkrechte Trennlinien zu den Seitenleisten. Der Chatbereich einschließlich Eingabe bleibt in Graphit dunkel und in Frost weiß.                                                                  |

Die [Darstellungseinstellungen](../apps/web/src/app/shared/appearance.ts) speichern Farbschema und Transparenz bereits getrennt als `theme` und `solid`. Die gemeinsamen Farben und Regeln für reduzierte Transparenz gehören in die [globalen Stile](../apps/web/src/styles.css). [Navigation](../apps/web/src/app/shell/room.css) und [Projektdetails](../apps/web/src/app/chat/chat.css) verwenden dieselben Werte.

## Abnahme

Die [Browsertests](../tests/e2e/agents.spec.ts) prüfen beide Farbschemata in Chromium. Die deckende Grundfarbe gilt auch in älteren Browsern. Erst bei Unterstützung von `backdrop-filter` oder `-webkit-backdrop-filter` aktiviert CSS den Glaseffekt.

- [x] In beiden Farbschemata den Effekt ein- und ausschalten, das Farbschema wechseln und die Seite neu laden. Die gespeicherte Auswahl bleibt erhalten.
- [x] Bei aktivierter Option, bei `prefers-reduced-transparency: reduce` oder ohne Unterstützung für `backdrop-filter` erscheinen beide Seitenleisten jeweils deckend und ohne Weichzeichnung.
- [x] Bei 320, 390, 768 und 1440 px Breite die Navigation und die Projektdetails öffnen und schließen. Auf schmalen Bildschirmen bleiben die eingeblendeten Seitenleisten auch über Chattext lesbar.
- [x] In beiden Farbschemata mit und ohne Glas den Kontrast von Text, aktiver Kanalauswahl und Tastaturfokus über hellen und dunklen Hintergrundbereichen prüfen.
