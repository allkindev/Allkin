# Datei-Explorer

Dateien in Allkin durchsuchen und verwalten, mit **einem einzigen Explorer**: Die Dateien eines
Agenten, der freigegebene Ordner und die Dateien des Rechners öffnen sich auf derselben Seite, mit
denselben Werkzeugen. Nur was der Ort erlaubt, unterscheidet sich (siehe unten).

**Mehrere Fenster**, überall: Jeder Tab trägt den Namen des Ordners, den er zeigt — an der Wurzel
der Dateien eines Agenten den Namen des Agenten —, und sein vollständiger Pfad erscheint beim
Darüberfahren. Ein Rechtsklick auf einen Ordner bietet **In neuem Tab öffnen** — ein weiteres
Fenster in diesem Ordner; ist er schon offen, kommt sein Fenster nach vorn — und **Zum Workspace
hinzufügen**, das diesen Ordner im Workspace behält, ohne ihn anzuzeigen. Die Schaltfläche
„Dateien“ eines Agenten öffnet wie die Schaltfläche Explorer der Startseite das zuletzt angesehene
Fenster.

## Tab „Dateien“ eines Agenten

Die Ordner-Schaltfläche in der Zeile eines Agenten öffnet seinen Bereich `data/`:

- Navigation durch Ordner (eine Zeile „Übergeordneter Ordner“, um nach oben zu gehen); Sortieren
  nach Name, Größe oder Datum (Spaltenköpfe; auf dem Telefon eine Schaltfläche „Sortieren“);
- **alles geschieht über den Kopf der Seite**, mit Symbol-Schaltflächen: suchen (der Namensfilter
  belegt nur eine Zeile, wenn du ihn öffnest), Dateien hochladen, neuer Ordner, neue Datei,
  Auswahl – das ⋮-Menü von Allkin hat hier nichts anzubieten;
- **ein Symbol pro Typ**: Ordner, Bild, PDF, Archiv, Skript, Code, Daten, Text… der Papierkorb und
  der Ordner `Upload` haben ihr eigenes;
- eine neu angelegte Datei öffnet sich sofort;
- **Hochladen** von Dateien und ganzen Ordnern per Drag and Drop, mit Fortschritt – oder über die
  Dateiauswahl des Systems (Schaltfläche „Hochladen“ im Kopf), der einzige Weg auf dem Telefon;
- **Kontextmenü** (Rechtsklick, langes Drücken oder die Schaltfläche ⋯ jeder Zeile): öffnen, in
  neuem Tab öffnen, zum Workspace hinzufügen, herunterladen, Pfad kopieren, auswählen, kopieren,
  ausschneiden, einfügen, umbenennen, archivieren, entpacken, neue Datei, neuer Ordner,
  hochladen, löschen;
- **„Zu Verknüpfungen hinzufügen“** in diesem Menü: Die Datei (in ihrem Editor geöffnet) oder
  der Ordner (in diesem Tab geöffnet) kommt zu den Verknüpfungen von Allkin – Seitenleiste,
  Startseite, Seite Verknüpfungen. Bei einem Skript (`.sh`, `.py`, `.js`…) macht „Verknüpfung
  hinzufügen, die es ausführt“ daraus eine Schaltfläche, die es startet;
- **Mehrfachauswahl**: Schaltfläche „Auswahl“ im Kopf oder „Auswählen“ auf einem Element. Dann
  erscheint eine Leiste mit Alle / Herunterladen / Verschieben / Löschen / Fertig – auf dem
  Telefon am unteren Bildschirmrand;
- **Papierkorb**: „Papierkorb leeren“ im Kontextmenü, wenn du darin bist;
- alle Bestätigungen und Eingaben laufen über die Fenster von Allkin, und jede Aktion antwortet
  mit einer Blase;
- **der angezeigte Ordner folgt dem Datenträger**: Was ein Agent, ein Befehl oder ein anderes Gerät
  hinzufügt, löscht oder ändert, erscheint von selbst, Ihre Position, Ihr Filter und Ihre Auswahl
  bleiben erhalten;
- zip/tar-**Archive** und Herunterladen eines Ordners als zip;
- **Ausführen von `.sh`-Skripten**, mit im Fenster eingegebenen Argumenten — die für ein Skript bereits verwendeten stehen dort, ein Klick übernimmt eines —, mit der Ausgabe live, wie in einem Terminal dargestellt (Farben, Fettschrift, neu gezeichnete Fortschrittszeile);
- **Papierkorb**: Gelöschtes wandert nach `Trash/`, das sich separat leeren lässt.

Mit der Integration *Bildeditor* bietet das Kontextmenü eines Bildes **Bild bearbeiten** an.

Ein Klick auf eine Datei öffnet sie in der Integration *Texteditor*, wenn sie installiert ist, und lädt sie
sonst herunter. Ein Archiv (zip, tar) öffnet sich im **Betrachter**, der seinen Inhalt auflistet,
ohne es zu entpacken. Ein Text über 8 MB öffnet sich nicht in der Seite: Er wird heruntergeladen.

## Freigegebener Ordner

In der Integrationsliste des Allkin-Menüs öffnet **Freigegebener Ordner** `~/.allkin/share`, gemeinsam
für alle Agenten und alle Integrationen: Alle lesen, schreiben, ergänzen und löschen dort. Dieselbe Seite
wie die Dateien eines Agenten, ohne Ausführen von Skripten. Ein Ordner mit dem Namen eines
installierten Integration gehört dieser: Sein Inhalt kann sich ändern, der Ordner selbst bleibt.
Kopieren oder Ausschneiden in den Dateien eines Agenten und Einfügen im freigegebenen Ordner (oder
umgekehrt) wechselt von einem zum anderen.

## Explorer des Rechners

Von der Startseite aus ein Gang durch die Dateien des Rechners: Er öffnet sich in `~/.allkin`, dem
Ordner von Allkin (Agenten, Sitzungen, Sicherungen), und die Pfadleiste führt bis `/` hinauf,
überallhin, wo der Benutzer, unter dem Allkin läuft, lesen darf. Es ist dieselbe Seite wie die
Dateien eines Agenten. **Standardmäßig schreibgeschützt**: Man blättert, öffnet, kopiert den Pfad,
lädt herunter, aber nichts wird erstellt oder geändert — die Schaltflächen zum Erstellen und die
ändernden Aktionen sind ausgegraut; eine Datei öffnet sich **schreibgeschützt** im Editor, ein
Archiv im Betrachter.

Die Doppelschaltfläche **Nur lesen | Normal** rechts in der Leiste schaltet den Explorer nach einer
Bestätigung im selben Fenster in den **normalen Modus**: erstellen, umbenennen, kopieren,
verschieben, hochladen, archivieren, in den Editoren bearbeiten, überall dort, wo der Benutzer von
Allkin schreiben darf. Was gelöscht wird, kommt in den
Papierkorb `~/.allkin/Trash/`, woher es auch kommt. Die Einstellung gilt für die ganze
Installation, auf allen Geräten, und der Server lehnt im schreibgeschützten Modus jede Änderung ab.
Die Schaltfläche **Nur lesen** schaltet zurück.

In beiden Modi bleiben unerreichbar — mit einem Schloss markiert, vom Server abgelehnt:

- die **Geheimnisse**: die von Allkin (`config.json`, `sessions.json`, `services/` in `~/.allkin`),
  der Schlüssel, der die Kataloge signiert (`~/.allkin-signing/`), die Sitzung von Claude Code
  (`~/.claude/.credentials.json`) und die Ordner der SSH- und GPG-Schlüssel (`.ssh`, `.gnupg`):
  Ihr Name wird angezeigt, ihr Inhalt weder gelesen, kopiert noch geändert;
- die **Systemdateien** (`/proc`, `/sys`, `/dev`) und was **weder Datei noch Ordner** ist, wie der
  Socket des Terminals (`allkin.sock`): weder geöffnet noch geändert;
- das **Ereignisprotokoll** (`~/.allkin/journal/`): Es öffnet sich im Betrachter, es wird nie
  geändert;
- ein **Ordner, der eines davon enthält**, als Ganzes: weder kopiert, archiviert, heruntergeladen,
  verschoben noch gelöscht.

Was das System dem Benutzer von Allkin nicht zu lesen erlaubt — eine Datei ohne Leserecht
(`/var/log/btmp`), ein Ordner, den er nicht öffnen darf (`/root`) —, trägt ebenfalls ein Schloss:
Ein Klick nennt den Grund, statt sie zu öffnen. Eine Datei, die er lesen, aber nicht ändern darf
(die meisten in `/etc` und `/var`), öffnet sich im Editor schreibgeschützt.

**Als root bearbeiten**: Wenn der Benutzer von Allkin sudo ohne Passwort verwenden darf (eine
Installation mit dem Skript von Allkin), öffnet ein Rechtsklick auf eine solche Datei im normalen
Modus sie im Editor mit den Rechten von root, für dieses Fenster. Sonst läuft nichts über root:
kein Erstellen, kein Löschen, kein Verschieben. Die Geheimnisse (Passwörter des Systems, private
Schlüssel von SSH, TLS, WireGuard, Tailscale…) bleiben außer Reichweite, auch für root; die Regeln
von sudo werden gelesen, nie geändert; jedes Speichern als root wird im Ereignisprotokoll
vermerkt.

Aus dem Explorer läuft kein Skript, und eine HTML-Seite wird dort als Quelltext gelesen. Jede
Änderung und jede Ablehnung wird im Ereignisprotokoll vermerkt.

## Ohne diese Integration

Kein Tab Dateien und kein Explorer mehr: Die Ordner-Schaltfläche der Agenten und die Schaltfläche
„Explorer“ der Startseite verschwinden. Die Agenten selbst behalten den Zugriff auf ihre Dateien
gemäß ihren Rechten.

## Angefordertes Recht

- **Oberfläche von Allkin** – die Integration läuft in der Seite von Allkin, mit deiner Sitzung.
