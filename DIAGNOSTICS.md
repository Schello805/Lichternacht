# Verbindungs- und Anmeldefehler

Die produktiven Dienste heißen in Fehlermeldungen **Lokaler Anmeldedienst**,
**Lokaler Datendienst**, **Lokale Admin-Prüfung** und **Push-Dienst**.
Bezeichnungen eines früheren Cloud-Backends werden für lokale Fehler nicht benutzt.

Die Konsole enthält dieselbe Erklärung wie der Anmeldedialog sowie strukturierte
Felder: `service`, `kind`, `endpoint` (nur API-Pfad), `status` und `cause`.
Passwörter, Tokens, Anfrageinhalte und URL-Abfrageparameter werden nicht in diese
Diagnosedaten übernommen. Fehlgeschlagene Anfragen werden nicht ausgeblendet.

- `network`: Der Browser konnte die API nicht erreichen. Ein allgemeines
  `TypeError: Load failed` unterscheidet nicht zuverlässig zwischen Netzweg,
  Proxy, TLS oder Browser-Zugriffsschutz; deshalb wird nicht pauschal CORS behauptet.
- `offline`: Der Browser meldet sich als offline.
- `timeout`: Das Zeitlimit wurde überschritten.
- `aborted`: Anfrage abgebrochen; das kann ein Zeitlimit oder Seitenwechsel sein.
- `invalid-response`: API-Antwort entspricht nicht dem erwarteten Datenformat.
- HTTP 401: fehlende/abgelaufene Sitzung; bei einer ausdrücklich abgelehnten
  Passwortanmeldung stattdessen der Hinweis auf falsche Zugangsdaten.
- HTTP 403: Zugriff abgelehnt; Berechtigung und Server-/Proxy-Freigabe prüfen.
- HTTP 404: API-Endpunkt nicht gefunden; Konfiguration prüfen.
- HTTP 429: zu viele Anfragen, vor einem neuen Versuch warten.
- HTTP 5xx: Serverfehler; bei Wiederholung Server und Proxy prüfen.

Beim fehlgeschlagenen Anmeldestart bleibt der Grund für den nächsten Login-Versuch
erhalten. Er wird nicht durch die unzutreffende Behauptung fehlender
Firebase-Funktionen ersetzt. Bekannte Initialisierungsfehler aktivieren auch auf
localhost keinen Entwicklungs-Admin. Vorhandene Veranstaltungsdaten bleiben bei
einem fehlgeschlagenen Abruf sichtbar, werden aber nicht als frisch bestätigt.

Browser können zusätzlich eigene Fetch-/Zugriffsfehler ausgeben. Diese Meldungen
verschwinden erst, wenn die zugrunde liegende Verbindungsstörung behoben ist.
