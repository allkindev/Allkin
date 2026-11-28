# Allkin

[English](README.md) · [Français](README-FR.md) · [Español](README-ES.md) · **Deutsch**

Eine Oberfläche in Ihrem Browser, um Ihre KI-Agenten zu verwalten und zu orchestrieren.

- Rund um das Anthropic SDK entwickelt
- Mehrere KI-Anbieter
- Agenten, die miteinander kommunizieren, unabhängig von ihrem Anbieter
- Eine ganze Arbeitsumgebung, direkt in die Oberfläche integriert

**Warnung**

Allkin befindet sich in einem sehr frühen Stadium seiner Entwicklung. Deshalb bitten wir die
Benutzer, ihre Rückmeldungen im [Forum](https://forum.allk.in) zu veröffentlichen. Jede Idee oder
Anmerkung hilft uns, Allkin zu verbessern.

Wir achten darauf, eine sichere Lösung anzubieten, dennoch ist es besser, Ihre Allkin-Maschine
nicht öffentlich im Internet zugänglich zu machen. Bevorzugen Sie stattdessen ein privates
Netzwerk wie ZeroTier oder Tailscale (Client integriert). Es wird empfohlen, die KI über einen
Administrator-Agenten zu nutzen, um das Sicherheitsniveau Ihrer Allkin-Maschine zu bewerten. Sie
können Ihrem Administrator-Agenten direkt sagen, welche Punkte geprüft werden sollen und wie oft.
Er kann sogar eine wiederkehrende Aufgabe anlegen, um Prüfungen zu planen.

Vollständige Dokumentation: [docs.allk.in](https://docs.allk.in).

<table>
  <tr>
    <th>Start</th>
    <th>Eine Unterhaltung</th>
    <th>Das Profil eines Agenten</th>
  </tr>
  <tr>
    <td>
      <a href=".github/screenshots/home-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/home-dark.webp">
          <img src=".github/screenshots/home-light.webp" width="270" alt="Die Startseite: was die Agenten tun, der Verbrauch, die Maschine, die Sicherungen, die Verknüpfungen">
        </picture>
      </a>
    </td>
    <td>
      <a href=".github/screenshots/conversation-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/conversation-dark.webp">
          <img src=".github/screenshots/conversation-light.webp" width="270" alt="Eine Unterhaltung mit einem Agenten, der herausfindet, warum eine Sicherung fehlgeschlagen ist, und sie repariert">
        </picture>
      </a>
    </td>
    <td>
      <a href=".github/screenshots/profile-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/profile-dark.webp">
          <img src=".github/screenshots/profile-light.webp" width="270" alt="Das Profil eines Agenten: sein Verbrauch, seine Engine, seine Rolle, sein Gedächtnis, seine Beziehungen und seine Dateien">
        </picture>
      </a>
    </td>
  </tr>
</table>

## Voraussetzungen

- Linux auf x86_64 oder arm64, mit glibc 2.28 oder neuer, oder musl (Alpine 3.21 oder neuer).
- 1 GB Arbeitsspeicher (2 GB oder mehr empfohlen) und 2 GB freier Speicherplatz (5 GB empfohlen).
- `systemd`, um Allkin als Dienst zu betreiben (optional: Allkin lässt sich auch von Hand
  starten).
- Root-Zugriff (`sudo`): Die Installation legt einen Benutzer an und installiert Pakete. Allkin
  übernimmt die volle Kontrolle über die Maschine: Installieren Sie es auf einer Maschine, die
  Sie ihm anvertrauen.
- Node.js 22 oder neuer und npm. Das Installationsskript installiert beides, wenn es fehlt: aus
  der Distribution, sofern sie eine aktuelle Version mitbringt (Fedora, Arch, Alpine), sonst mit
  den offiziellen Binärdateien von nodejs.org.
- Ein Anthropic-API-Schlüssel oder ein kompatibler Anbieter (OpenRouter, Ollama, ein eigener
  Endpunkt). Er wird im Browser eingegeben, nie auf der Kommandozeile.

## Installation

Ein einziger Befehl, auf einer frischen Maschine:

```bash
curl -fsSL https://allk.in/install.sh | sudo sh
```

Allkin läuft unter einem eigenen Benutzer, `allkin`, Mitglied der sudo-Gruppe und berechtigt,
sudo ohne Passwort zu verwenden: nie als root, nie unter dem Konto einer Person. Das Skript prüft
zuerst die Maschine (System, Prozessor, Arbeitsspeicher, Festplatte, Netzwerk, Quelle des Codes,
Port 9191) und bricht ab, ohne etwas verändert zu haben, wenn Allkin dort nicht laufen kann.
Danach legt es diesen Benutzer an, installiert die fehlenden Voraussetzungen, lädt die neueste
Version nach `/home/allkin/allkin` herunter, baut sie, stellt den Befehl `allkin` dieses
Benutzers bereit, erzeugt das Passwort für die erste Anmeldung an der Weboberfläche und startet
Allkin als Systemdienst unter `allkin`. Es fragt einmal nach, bevor es die Maschine anfasst
(`--yes`: keine Nachfrage); jede Aktion erscheint in einer eigenen Zeile, die Details gehen in
eine Protokolldatei.

Das Skript lässt sich vor dem Ausführen lesen:
`curl -fsSL https://allk.in/install.sh -o install.sh`, dann `sudo sh install.sh`.
`--from <Ordner oder .tar.gz-Archiv>` installiert eine lokale Kopie des Codes, statt ihn
herunterzuladen. Ein erneuter Lauf des Skripts repariert eine Installation (Benutzer, sudo,
Build, Befehl, Dienst) und lässt den Code, wie er ist. Ohne `systemd` ist Allkin installiert und
nutzbar; nur der Dienst muss noch mit dem Init-System der Maschine eingerichtet werden. Auf einer
Maschine ohne `sudo` führen Sie das Skript als root aus.

### Erster Start

Öffnen Sie `http://<host>:9191`, melden Sie sich mit dem Passwort für die erste Anmeldung an,
das am Ende der Installation angezeigt wird, und geben Sie die verlangten Angaben ein.

Der Befehl `allkin` gehört dem Benutzer `allkin`: `sudo -iu allkin` öffnet dessen Shell.

```
allkin serve                  startet Allkin (Agenten und Weboberfläche auf Port 9191)
allkin serve --install        installiert den systemd-Dienst (erledigt das Installationsskript)
allkin serve --set-password   setzt das Passwort der Weboberfläche zurück
allkin update                 installiert die neueste Version (--check: prüft nur)
allkin <Agent> "<Nachricht>"  öffnet ein Gespräch mit einem Agenten (die Nachricht ist optional)
allkin --help                 alles Weitere
```

## Aktualisierung

Allkin folgt den veröffentlichten Versionen. In der Weboberfläche zeigt
**Einstellungen > System** die installierte Version, sucht auf Wunsch oder nach Zeitplan nach
einer neuen, zeigt deren Versionshinweise und installiert sie: Download, Build neben der
laufenden Version, Umschalten, Neustart des Dienstes.

Dasselbe aus einem Terminal oder einer geplanten Aufgabe:

```bash
sudo -iu allkin allkin update
```

Die vorherige Version bleibt bis zur nächsten Aktualisierung in `/home/allkin/allkin.previous`.
Um zu ihr zurückzukehren, halten Sie den Dienst an, tauschen Sie die beiden Ordner und starten
Sie ihn wieder, als `allkin` (`sudo -iu allkin`):

```bash
sudo systemctl stop allkin && mv ~/allkin ~/allkin.broken && mv ~/allkin.previous ~/allkin && sudo systemctl start allkin
```

## Lizenz

Allkin wird unter der [PolyForm Shield License 1.0.0](LICENSE) veröffentlicht: Sie dürfen es
herunterladen, installieren, verändern und weitergeben, zu jedem Zweck, privat oder kommerziell,
außer um ein Produkt oder einen Dienst anzubieten, der mit Allkin konkurriert. Eine kommerzielle
Lizenz ohne diese Einschränkung ist bei [allk.in](https://allk.in) erhältlich.
