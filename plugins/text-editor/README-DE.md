# Texteditor

Öffnet eine Datei aus dem Ordner eines Agenten in einem eigenen Tab.

## Code-Editor

Jede Textdatei wird im Code-Editor geöffnet – **80 Sprachen mit Hervorhebung** (JavaScript,
TypeScript, Python, PHP, Go, Rust, Java, Kotlin, Swift, C/C++, C#, Ruby, SQL, YAML, JSON,
HTML/XML, CSS/SCSS, Shell, PowerShell, Dockerfile, Makefile, Nginx, LaTeX…), durch highlight.js.

- **Sprache**: am Namen der Datei erkannt (Endung, `Dockerfile`, `Makefile`, `.env`…) oder,
  wenn das nicht geht, am Inhalt erraten. Mit der Auswahl in der Kopfzeile lässt sie sich **von
  Hand wählen**; die Wahl wird für diese Datei auf diesem Gerät behalten. „Nur Text“ schaltet
  die Hervorhebung aus.
- **Zeilennummern**, automatischer Zeilenumbruch (Schaltfläche; bei reinem Text von vornherein
  aktiv), einstellbare Schriftgröße, Vollbild.
- **Suchen und ersetzen** (Strg+F, Strg+H): nächster/vorheriger Treffer, Groß-/Kleinschreibung
  beachten, einen oder alle ersetzen; **gehe zu Zeile** (Strg+G).
- **Code schreiben**: Tab / Umschalt+Tab rücken die Auswahl ein (erkannte Einheit: Tabulator oder
  Leerzeichen), die Eingabetaste behält die Einrückung bei und öffnet einen Block nach `{`, `[`,
  `(` oder `:`, Strg+/ kommentiert oder entfernt den Kommentar (Syntax der Sprache), Strg+D
  dupliziert die Zeile, Strg+S speichert sofort. Rückgängig (Strg+Z) bleibt das des Browsers.
- **Statusleiste**: Zeile und Spalte, Anzahl der Zeilen, Einrückung, Sprache.
- **Speichern beim Tippen** – keine Schaltfläche „Speichern“.

## Markdown, HTML-Seiten, Bilder, PDF

- **Markdown** wird formatiert geöffnet; „Bearbeiten“ wechselt in den Markdown-Editor, wenn die
  Integration *Markdown-Editor* installiert ist, sonst in den Code-Editor. Bilder und Dateien, die
  man dort hinzufügt, werden neben dem Dokument abgelegt, in `images/` und `fichiers/`.
- **HTML-Seiten** öffnen sich wie in einem Browser – mit ihren Skripten, ihren Stilen, den Bildern
  und Dateien daneben; „Bearbeiten“ zeigt den Quelltext im Code-Editor, „Vorschau“ kehrt zur
  Seite zurück. Die Seite läuft abseits von Allkin: Sie erreicht nichts von deiner Sitzung und
  keine Datei außerhalb ihres Ordners. Ein Knopf lädt sie nach einer Änderung neu; sie lässt
  sich auch im Vollbild ansehen.
- **Bilder und PDF**: ein einfacher Betrachter.
- **Audiodateien** (mp3, wav, ogg, opus, flac, m4a, aac): Sie werden dort abgespielt, wo sie
  liegen, ohne Herunterladen — die Wellenform zum Springen, 10 Sekunden zurück und vor, die
  Geschwindigkeit, die Lautstärke und die anderen Audiodateien des Ordners. Der Ton läuft weiter,
  wenn Sie den Tab verlassen: Ein Symbol oben rechts in Allkin öffnet die Wiedergabe von jeder
  Seite aus.
- Inhalt oder Pfad kopieren, Datei herunterladen.
- **Vollbild**: die letzte Schaltfläche der Leiste, ganz rechts, für jeden Text — Code, reinen
  Text, Markdown beim Schreiben wie beim Lesen, HTML-Seite. Die Datei nimmt dann das ganze
  Fenster von Allkin ein, Tab-Leiste und Seitenleiste eingeschlossen; Esc oder dieselbe
  Schaltfläche verlässt es.

Bis zu sechs geöffnete Dateien pro Agent: darüber hinaus wird die älteste geschlossen (nach dem
Speichern).

## Dateien des Rechners

Aus dem Explorer des Rechners geöffnet, öffnet sich eine Datei, die von hier aus nicht geändert
werden darf — der Explorer schreibgeschützt, das Ereignisprotokoll, eine Datei, die der Benutzer
von Allkin nicht schreiben darf — **schreibgeschützt**: Man liest sie, durchsucht sie, kopiert sie,
nichts ändert sich. Das Abzeichen „Nur lesen“ in der Kopfzeile nennt den Grund (auf dem Telefon ein
Schloss: tippen Sie darauf). Eine solche Datei wird bei jeder Anzeige neu gelesen, und eine
HTML-Seite des Rechners öffnet sich im Quelltext, nie als Seite.

Mit „Als root bearbeiten“ geöffnet (Rechtsklick im Explorer), wird eine Datei mit den Rechten von
root gelesen und gespeichert: Ein oranges Abzeichen **ROOT** zeigt es neben dem Speicherstand an
(tippen Sie auf dem Telefon darauf, um seine Bedeutung zu lesen), und jedes Speichern wird im
Ereignisprotokoll vermerkt. Diese Rechte gelten nur für dieses Fenster: Ein Neuladen der Seite
vergisst sie.

## Für die anderen Integrationen

Die Fähigkeit `code-highlight`: `highlight(text, sprache)`, `languageForFilename(name)`,
`languages()`. Der Explorer nutzt sie, um ein Skript zu zeigen, bevor er es ausführt.

`hljs.js` wird aus `node_modules/highlight.js` des Repositorys allkin mit
`scripts/hljs-entry.mjs` gebaut (der Befehl steht am Anfang der Datei).

## Ohne diese Integration

Kein Datei-Tab mehr: Ein Klick auf eine Datei im Explorer lädt sie herunter.

## Angefordertes Recht

- **Allkin-Oberfläche** – die Integration läuft in der Allkin-Seite, mit deiner Sitzung.
