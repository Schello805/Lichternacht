# Jahresrückblicke

Nach dem Update: Admin-Konsole → **Impressionen verwalten**. Die bestehende
Admin-Anmeldung wird verwendet, kein zusätzliches Konto oder externer Dienst.
Eine aktive lokale Datenbank und lokale Anmeldung sind erforderlich.

Die Verwaltung zeigt ausschließlich den bearbeitbaren Rückblick, nicht zusätzlich
denselben öffentlichen Beitrag darüber. Bei einem veröffentlichten Jahr öffnet
**Öffentliche Ansicht öffnen** den zuletzt gespeicherten Stand separat in einem
neuen Tab. Ungespeicherte Änderungen bleiben im Editor. Entwürfe haben keinen
öffentlichen Ansichtslink. Das geladene Jahr bleibt beim Neuladen erhalten.

1. Jahr wählen und **Jahr öffnen / neu anlegen** anklicken (2000–2099).
2. Rückblicktext und Fotos ergänzen. JPEG, PNG oder WebP bis 20 MB je Original;
   höchstens 60 Fotos und Videos zusammen je Jahr. Der Browser erzeugt WebP-Vorschaubilder (max. 480 px)
   und große Ansichten (max. 1600 px), jeweils höchstens 2 MB. Wenn der Browser
   kein WebP erstellen kann, wird JPEG mit weißem Transparenz-Hintergrund erzeugt.
   Bei Bedarf werden Qualität und Abmessungen weiter reduziert. Originale werden
   nicht hochgeladen; Canvas-Neucodierung entfernt die ursprünglichen Metadaten.
   Videos: MP4 oder WebM bis 50 MB, mit automatisch erzeugtem Vorschaubild.
   Empfehlung: MP4 mit H.264/AAC für breite Geräteunterstützung. Videos werden
   nicht konvertiert; bitte vorher komprimieren und Metadaten bei Bedarf entfernen.
   Mehrere Dateien können gemeinsam ausgewählt werden. Der Fortschritt nennt
   Dateiname und Anzahl; jedes fertige Medium erscheint sofort in der Vorschau.
   Erst **Speichern** übernimmt die Zuordnungen dauerhaft in den Jahresrückblick.
3. Bildbeschreibungen eintragen, Reihenfolge ändern oder Fotos entfernen.
4. **Speichern** hält den Rückblick als Entwurf. Mit **Öffentlich anzeigen** und
   erneutem Speichern wird er veröffentlicht. Diese Markierung ausschalten und
   speichern, um den Rückblick wieder aus der öffentlichen Jahresliste zu nehmen.
5. **Jahresrückblick löschen** entfernt Text und Fotozuordnungen nach Bestätigung.
   Noch ungespeicherte Änderungen sind nur im aktuellen Tab vorhanden.

Öffentlicher Einstieg: Hilfe/Infobereich → **Impressionen aus der Lichternacht**.
Einzelne Jahre sind über `impressionen.html?year=2026` direkt verlinkbar.
Ohne veröffentlichte Inhalte erscheint eine neutrale Leermeldung. Es werden
keine Beispielbilder oder erfundenen Veranstaltungsberichte veröffentlicht.

## Text gestalten

Text markieren und **Fett**, **Kursiv**, **Durchgestrichen**, **Überschrift** oder
**Liste** wählen. Die Formatierung erscheint direkt im einzigen Schreibfeld;
es gibt kein separates Vorschaufenster und keine sichtbaren Text-Markierungen.
**Normaler Text** setzt eine Überschrift zurück. Bestehende Klartext- und
Markdown-Rückblicke werden weiter gelesen. Beim Speichern wird eine strukturierte
Textdarstellung mit erlaubten Formatierungen gespeichert, kein beliebiges HTML.
Beim Einfügen aus anderen Anwendungen wird nur Klartext übernommen. Der Server
prüft erlaubte Elemente, Tiefe, Umfang und die Grenze von 12.000 Zeichen.

Für Verweise Text markieren, **Link** wählen, die Adresse eingeben und **Link
übernehmen** anklicken. Ohne markierten Text wird die Adresse selbst als Link
eingefügt. Bestehende Links lassen sich bearbeiten oder mit **Link entfernen**
wieder in normalen Text umwandeln. Erlaubt sind HTTP, HTTPS und einfache
`mailto:adresse@example.com`-Links; ausführbare Protokolle und URLs mit
Zugangsdaten sind ausgeschlossen. Website-Links öffnen öffentlich in einem neuen
Tab mit `noopener noreferrer`. Im Editor führt ein einfacher Link-Klick nicht
von der Bearbeitung weg.

Der Editor bleibt ohne erfolgreiche Admin-Prüfung verborgen, auch bei
`?admin=1`. Die privaten Entwurfsabfragen, Uploads und Schreibaktionen benötigen
unabhängig von der sichtbaren Oberfläche serverseitige Admin-Berechtigung.
Das Editor-Modul wird erst nach erfolgreicher Admin-Prüfung geladen.

## Trennung von der Kern-App

`impressionen.html` lädt nur eigenes CSS und `js/impressions.js`, lokale Fonts
und die Galerie-API. Kein Kartenmodul, kein Firebase-Modul und kein Haupt-App-Code.
Umgekehrt enthält die Kern-App keinen Galerie-Import und keine Galerie-Abfrage:
nur normale Links im Infobereich und der Admin-Konsole. Die Daten liegen separat
in SQLite-`documents`, Sammlung `impressions`, nicht im Start-Snapshot.
Vorschaubilder verwenden Lazy Loading; große Fotos erst nach bewusstem Öffnen.
Videos haben kein Autoplay und `preload="none"`. Erst ein Klick auf **Video
abspielen** lädt die Datei und startet den Player direkt in der Karte, ohne Modal.
Der native Player nutzt die Videoausrichtung und erhält Hoch-/Querformat ohne
Zuschneiden oder Strecken. Höhe und Breite sind auf den sichtbaren Bereich begrenzt.
Beim Start eines anderen Videos und beim Wechsel aus der Seite wird pausiert.
Beim Neuaufbau der Galerie werden alte Player und ihre Quellen freigegeben.
Diese Trennung wird durch einen Browser-Netzwerktest überprüft. Es gibt keine
zusätzliche wiederkehrende Hintergrundabfrage für Impressionen.

## Rechte, Sicherung und Dateien

Nur Admins dürfen lesen/bearbeiten, was als Entwurf gespeichert wurde, und Fotos
hochladen. Die öffentliche API liefert nur veröffentlichte Rückblicke.
Beschriftungen sind Klartext; Rückblicktexte erlauben nur die geprüfte,
strukturierte Formatierung, kein beliebiges HTML. Bildpfade sind serverseitig beschränkt.
Nur Fotos hochladen, deren Veröffentlichung und Personenabbildung geklärt sind.
Dasselbe gilt für Videos und deren Tonspur.
Hochgeladene Bilddateien sind mit ihrer URL öffentlich abrufbar, auch wenn ein
Entwurf nicht in der Jahresliste steht. Entwürfe sind kein vertraulicher Dateisafe.

Die lokale Komplettsicherung enthält die Galerie-Dokumente sowie alle darin
referenzierten Vorschaubilder und großen Ansichten. Der Server-Importer stellt
auch referenzierte MP4-/WebM-Dateien wieder her. Videos vergrößern die
JSON-Komplettsicherung durch Base64 um ungefähr ein Drittel ihrer Dateigröße;
bei umfangreichen Galerien die geschützte Serversicherung bevorzugen. Der Importer stellt
beides wieder her. Bestehende reine Stations-/Programmtabellen bleiben unverändert.
Die geschützte Serversicherung des gesamten Downloads-Verzeichnisses umfasst auch
`downloads/impressions`. Entfernen eines Fotos oder Jahres löscht bewusst keine
Dateien von der Festplatte: vorhandene Backups und ältere Links bleiben erhalten.
Auch abgebrochene Uploads können nicht referenzierte Dateien hinterlassen. Eine
spätere manuelle Bereinigung muss Referenzen und Sicherungen berücksichtigen.

## Google und Jahreslinks

Die Startseite steht in `sitemap.xml`. `robots.txt` verweist zusätzlich auf
`/api/impressions-sitemap.xml`, die ausschließlich veröffentlichte Jahreslinks
enthält. Veröffentlichte Jahresansichten setzen beim Rendern einen eigenen Titel,
eine Beschreibung und eine kanonische Jahres-URL. Leere Ansichten und der
Admin-Modus erhalten `noindex`. Entwürfe werden nicht öffentlich ausgeliefert.
Google muss das JavaScript rendern können; eine Aufnahme oder ein Zeitpunkt im
Index ist nicht garantiert. Die Galerie ist keine gesonderte Video-Watchpage;
Video-Suchergebnisse oder Rich Results werden damit nicht zugesichert.
