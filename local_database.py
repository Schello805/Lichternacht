import json
import re
import sqlite3
import time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit


def clean_impression_link(value):
    if not isinstance(value, str):
        raise ValueError('Ungültige Link-Adresse.')
    address = value.strip()
    if not address or len(address) > 2048 or re.search(r'[\x00-\x20\x7f\\]', address):
        raise ValueError('Ungültige Link-Adresse.')
    if address.lower().startswith('www.'):
        address = 'https://' + address
    if len(address) > 2048:
        raise ValueError('Link-Adresse ist zu lang.')
    if address.lower().startswith('mailto:'):
        if re.fullmatch(r'mailto:[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,63}', address, re.I | re.ASCII):
            return 'mailto:' + address[7:]
        raise ValueError('Ungültiger E-Mail-Link.')
    try:
        parsed = urlsplit(address)
        if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username is not None or parsed.password is not None:
            raise ValueError('Unzulässige Link-Adresse.')
        port = parsed.port
        if port is not None and not 0 <= port <= 65535:
            raise ValueError('Ungültiger Port.')
    except ValueError:
        raise ValueError('Bitte einen gültigen HTTP-, HTTPS- oder E-Mail-Link verwenden.') from None
    return address


def clean_impression_rich_text(nodes):
    count = 0
    characters = 0
    tags = {'p', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 's', 'br'}

    def clean(items, depth=0, inside_link=False):
        nonlocal count, characters
        if not isinstance(items, list) or depth > 16:
            raise ValueError('Ungültiger formatierter Rückblick.')
        output = []
        for node in items:
            count += 1
            if count > 4000 or not isinstance(node, dict):
                raise ValueError('Formatierter Rückblick ist zu umfangreich.')
            if set(node) == {'text'} and isinstance(node['text'], str):
                characters += len(node['text'])
                if characters > 12000:
                    raise ValueError('Rückblick darf höchstens 12.000 Zeichen enthalten.')
                output.append({'text': node['text']})
            elif set(node) == {'tag', 'href', 'children'} and node['tag'] == 'a' and not inside_link:
                href = clean_impression_link(node['href'])
                output.append({'tag': 'a', 'href': href, 'children': clean(node['children'], depth + 1, True)})
            elif set(node) == {'tag', 'children'} and isinstance(node['tag'], str) and node['tag'] in tags:
                children = clean(node['children'], depth + 1, inside_link)
                if node['tag'] == 'br' and children:
                    raise ValueError('Ungültiger Zeilenumbruch.')
                output.append({'tag': node['tag'], 'children': children})
            else:
                raise ValueError('Unzulässige Textformatierung.')
        return output

    result = clean(nodes)

    def plain(items):
        return ''.join(node['text'] if 'text' in node else plain(node['children']) + ('\n' if node['tag'] in ('p', 'h2', 'h3', 'li', 'br') else '') for node in items)

    text = plain(result).rstrip()
    if len(text) > 12000:
        raise ValueError('Rückblick darf höchstens 12.000 Zeichen enthalten.')
    return result, text


class LocalDatabase:
    def __init__(self, path):
        self.path = Path(path).resolve()

    @contextmanager
    def connect(self):
        database = sqlite3.connect(self.path.as_uri() + '?mode=rw', uri=True, timeout=10)
        database.execute('CREATE TABLE IF NOT EXISTS documents (collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(collection, id))')
        try:
            with database:
                yield database
        finally:
            database.close()

    def read(self):
        with self.connect() as database:
            row = database.execute('SELECT data FROM snapshot WHERE id = 1').fetchone()
            if not row:
                raise ValueError('Die Datenbank enthält keine Sicherung.')
            return json.loads(row[0])

    def backup(self):
        with self.connect() as database:
            database.execute('BEGIN')
            self.purge_diagnostics(database)
            snapshot = json.loads(database.execute('SELECT data FROM snapshot WHERE id = 1').fetchone()[0])
            documents = {}
            for collection, identifier, data in database.execute('SELECT collection, id, data FROM documents'):
                documents.setdefault(collection, []).append({'id': identifier, 'data': json.loads(data)})
            snapshot['localDocuments'] = documents
            snapshot['localLikes'] = list(database.execute('SELECT user_id, station_id FROM likes')) if database.execute("SELECT 1 FROM sqlite_master WHERE name = 'likes'").fetchone() else []
            snapshot['assets'] = []
            snapshot['createdAt'] = datetime.now(timezone.utc).isoformat()
            return snapshot

    def like(self, user_id, identifier):
        with self.connect() as database:
            database.execute('BEGIN IMMEDIATE')
            database.execute('CREATE TABLE IF NOT EXISTS likes (user_id TEXT, station_id TEXT, PRIMARY KEY(user_id, station_id))')
            snapshot = json.loads(database.execute('SELECT data FROM snapshot WHERE id = 1').fetchone()[0])
            station = next((item for item in snapshot['stations'] if str(item.get('__docId', item.get('id'))) == identifier), None)
            if station is None:
                raise ValueError('Station nicht gefunden')
            inserted = database.execute('INSERT OR IGNORE INTO likes VALUES (?, ?)', (user_id, identifier)).rowcount
            if inserted:
                station['likes'] = min(100000, int(station.get('likes', 0)) + 1)
                database.execute('UPDATE snapshot SET data = ? WHERE id = 1', (json.dumps(snapshot, ensure_ascii=False),))

    def write(self, action, collection, identifier, data=None, merge=False):
        self.write_many([{'action': action, 'collection': collection, 'id': identifier, 'data': data, 'merge': merge}])

    def write_many(self, operations):
        if not isinstance(operations, list) or not operations or len(operations) > 500:
            raise ValueError('Ungültige Anzahl an Änderungen.')
        with self.connect() as database:
            database.execute('BEGIN IMMEDIATE')
            snapshot = json.loads(database.execute('SELECT data FROM snapshot WHERE id = 1').fetchone()[0])
            for operation in operations:
                collection = operation.get('collection')
                identifier = str(operation.get('id', ''))
                if collection == 'stations' and operation.get('action') == 'rename':
                    self.rename_station(database, snapshot, identifier, operation.get('data'))
                    continue
                if collection in ('stations', 'events', 'config'):
                    self.apply(snapshot, operation.get('action'), collection, identifier, operation.get('data'), operation.get('merge') is True)
                    if collection == 'stations' and (operation.get('data') or {}).get('likes') == 0:
                        if database.execute("SELECT 1 FROM sqlite_master WHERE name = 'likes'").fetchone():
                            database.execute('DELETE FROM likes WHERE station_id = ?', (identifier,))
                else:
                    self.apply_document(database, operation)
            self.validate_station_numbers(snapshot)
            database.execute('UPDATE snapshot SET data = ? WHERE id = 1', (json.dumps(snapshot, ensure_ascii=False),))

    @staticmethod
    def validate_station_numbers(snapshot):
        if not any('number' in station for station in snapshot['stations']):
            return
        seen = set()
        for station in snapshot['stations']:
            number = station.get('number', station.get('id'))
            match = re.fullmatch(r'([1-9][0-9]*)([A-Za-z]?)', str(number).strip()) if type(number) in (int, str) else None
            if not match or int(match[1]) > 9007199254740991:
                raise ValueError('Die sichtbare Stationsnummer muss eine positive ganze Zahl mit optionalem Buchstaben sein, z. B. 1A.')
            normalized = str(int(match[1])) + match[2].upper()
            if normalized in seen:
                raise ValueError(f'Die Stationsnummer {number} ist bereits vergeben.')
            seen.add(normalized)
            if 'number' in station:
                station['number'] = normalized if match[2] else int(normalized)

    @staticmethod
    def rename_station(database, snapshot, old_id, data):
        new_id = str((data or {}).get('id', ''))
        if not new_id.isdigit() or int(new_id) < 1:
            raise ValueError('Ungültige Stationsnummer.')
        source = next((item for item in snapshot['stations'] if str(item.get('__docId', item.get('id'))) == old_id), None)
        if source is None:
            raise ValueError('Die ursprüngliche Station existiert nicht mehr.')
        old_number = str(source.get('id'))
        if any(item is not source and str(item.get('id')) == new_id for item in snapshot['stations']):
            raise ValueError('Die neue Stationsnummer ist bereits vergeben.')
        for event in snapshot['events']:
            if str(event.get('stationId', '')) == old_number:
                event['stationId'] = data['id']
        for identifier, encoded in database.execute("SELECT id, data FROM documents WHERE collection = 'checkins'").fetchall():
            checkin = json.loads(encoded)
            if str(checkin.get('stationId')) != old_number:
                continue
            owner = checkin.get('ownerUid')
            if not owner:
                raise ValueError('Check-in ohne Besitzer: Umnummerierung abgebrochen.')
            checkin['stationId'] = new_id
            database.execute("DELETE FROM documents WHERE collection = 'checkins' AND id = ?", (identifier,))
            database.execute("INSERT INTO documents VALUES ('checkins', ?, ?)", (owner + '_' + new_id, json.dumps(checkin, ensure_ascii=False)))
        if database.execute("SELECT 1 FROM sqlite_master WHERE name = 'likes'").fetchone():
            database.execute('UPDATE likes SET station_id = ? WHERE station_id = ?', (new_id, old_id))
        source.update(data)
        source['__docId'] = new_id

    @staticmethod
    def apply_document(database, operation):
        collection = operation.get('collection')
        identifier = str(operation.get('id', ''))
        if collection not in ('impressions', 'checkins', 'auditLogs', 'presence', 'users', 'globalAdmins', 'reports', 'broadcast', 'globalConfig', 'stats'):
            raise ValueError('Unbekannte Datensammlung.')
        if not identifier or len(identifier) > 200 or '/' in identifier:
            raise ValueError('Ungültige Datensatz-ID.')
        if operation.get('action') == 'delete':
            database.execute('DELETE FROM documents WHERE collection = ? AND id = ?', (collection, identifier))
            return
        if operation.get('action') != 'set' or not isinstance(operation.get('data'), dict):
            raise ValueError('Ungültige Änderung.')
        row = database.execute('SELECT data FROM documents WHERE collection = ? AND id = ?', (collection, identifier)).fetchone()
        previous = json.loads(row[0]) if row else {}
        changes = operation['data']
        changes = LocalDatabase.resolve_operations(changes, previous)
        data = LocalDatabase.merge(previous, changes) if operation.get('merge') else changes
        if collection == 'impressions':
            if not re.fullmatch(r'20[0-9]{2}', identifier) or not isinstance(data.get('text', ''), str) or len(data.get('text', '')) > 12000 or type(data.get('published')) is not bool:
                raise ValueError('Jahr, Text oder Veröffentlichungsstatus ungültig.')
            photos = data.get('photos', [])
            if not isinstance(photos, list) or len(photos) > 60:
                raise ValueError('Höchstens 60 Fotos je Jahr.')
            clean = []
            for photo in photos:
                if not isinstance(photo, dict):
                    raise ValueError('Medium ungültig.')
                kind = photo.get('kind', 'image')
                extension = r'(?:mp4|webm)' if kind == 'video' else r'(?:webp|jpg)'
                if kind not in ('image', 'video') or not isinstance(photo.get('src'), str) or not re.fullmatch(r'/downloads/impressions/[a-zA-Z0-9_-]+\.' + extension, photo['src']) or not isinstance(photo.get('thumb'), str) or not re.fullmatch(r'/downloads/impressions/[a-zA-Z0-9_-]+\.(?:webp|jpg)', photo['thumb']) or not isinstance(photo.get('caption', ''), str) or len(photo.get('caption', '')) > 300:
                    raise ValueError('Foto oder Bildbeschreibung ungültig.')
                item = {field: photo.get(field, '') for field in ('src', 'thumb', 'caption')}
                if kind == 'video':
                    item['kind'] = 'video'
                clean.append(item)
            data = {'text': data.get('text', ''), 'published': data['published'], 'photos': clean}
            text_format = changes.get('textFormat', previous.get('textFormat') if operation.get('merge') else None)
            if text_format is not None:
                if text_format not in ('plain', 'markdown', 'richtext'):
                    raise ValueError('Textformat ungültig.')
                data['textFormat'] = text_format
                if text_format == 'richtext':
                    nodes = changes.get('richText', previous.get('richText') if operation.get('merge') else None)
                    data['richText'], data['text'] = clean_impression_rich_text(nodes)
        database.execute('INSERT OR REPLACE INTO documents VALUES (?, ?, ?)', (collection, identifier, json.dumps(data, ensure_ascii=False)))

    def records(self, collection, identifier=None):
        if collection in ('stations', 'events', 'config'):
            snapshot = self.read()
            rows = [('config', snapshot['config'])] if collection == 'config' else [(str(item.get('__docId', item.get('id'))), item) for item in snapshot[collection]]
        else:
            with self.connect() as database:
                if collection == 'checkinDiagnostics':
                    self.purge_diagnostics(database)
                query = 'SELECT id, data FROM documents WHERE collection = ?'
                parameters = (collection,)
                if identifier is not None:
                    query += ' AND id = ?'
                    parameters = (collection, identifier)
                rows = [(row[0], json.loads(row[1])) for row in database.execute(query, parameters)]
        return [{'id': key, 'data': value} for key, value in rows if identifier is None or key == identifier]

    def is_admin(self, user_id):
        return bool(self.records('users', user_id) or self.records('globalAdmins', user_id))

    def active_presence_count(self, since):
        with self.connect() as database:
            return database.execute("SELECT count(*) FROM documents WHERE collection = 'presence' AND julianday(json_extract(data, '$.lastSeen')) > julianday(?)", (since,)).fetchone()[0]

    def visitor_write(self, user_id, operation):
        collection = operation.get('collection')
        identifier = str(operation.get('id', ''))
        data = operation.get('data')
        if collection == 'checkins' and operation.get('action') == 'undo-checkin':
            return self.undo_checkin(user_id, identifier, data.get('activityToken') if isinstance(data, dict) else None)
        if operation.get('action') != 'set' or not isinstance(data, dict):
            raise ValueError('Diese Änderung benötigt Adminrechte.')
        now = datetime.now(timezone.utc)
        if collection == 'presence':
            identifier = user_id
            data = {'lastSeen': now.isoformat()}
        elif collection == 'auditLogs':
            allowed = {'stationId', 'stationName', 'eventId', 'eventTitle', 'action', 'count', 'level', 'itemType'}
            details = data.get('details', {})
            if not isinstance(details, dict) or not set(details).issubset(allowed):
                raise ValueError('Ungültige Protokolldaten.')
            details = {key: value if isinstance(value, (int, float)) else str(value)[:120] for key, value in details.items()}
            data = {'eventType': str(data.get('eventType', ''))[:48], 'actorId': user_id, 'actorRole': 'visitor', 'createdAt': now.isoformat(), 'details': details}
            identifier = user_id + '_' + identifier
        elif collection == 'checkins':
            return self.checkin(user_id, data)
        elif collection == 'stats':
            return
        else:
            raise ValueError('Diese Änderung benötigt Adminrechte.')
        self.write('set', collection, identifier, data)
        if collection == 'presence':
            with self.connect() as database:
                database.execute("DELETE FROM documents WHERE collection = 'presence' AND json_extract(data, '$.lastSeen') < ?", (datetime.fromtimestamp(time.time() - 86400, timezone.utc).isoformat(),))

    def checkin(self, user_id, payload):
        station_id = str(payload.get('stationId', ''))
        identifier = user_id + '_' + station_id
        with self.connect() as database:
            database.execute('BEGIN IMMEDIATE')
            snapshot = json.loads(database.execute('SELECT data FROM snapshot WHERE id = 1').fetchone()[0])
            if database.execute("SELECT 1 FROM documents WHERE collection = 'checkins' AND id = ?", (identifier,)).fetchone():
                self.sync_activity_checkin(database, snapshot, station_id, payload.get('activityToken'), True)
                return
            window = snapshot['config'].get('checkinWindow', {})
            now = datetime.now(timezone.utc)
            if not float(window.get('startMs', 0)) <= now.timestamp() * 1000 <= float(window.get('endMs', 0)):
                raise ValueError('Einchecken ist außerhalb des Veranstaltungszeitraums nicht möglich.')
            station = next((item for item in snapshot['stations'] if str(item.get('id')) == station_id), None)
            if not station:
                raise ValueError('Station nicht gefunden.')
            if station.get('cancelled') is True:
                raise ValueError('Diese Station ist abgesagt. Einchecken ist nicht möglich.')
            available_ids = {str(item.get('id')) for item in snapshot['stations'] if item.get('cancelled') is not True}
            visited_ids = {str(row[0]) for row in database.execute("SELECT json_extract(data, '$.stationId') FROM documents WHERE collection = 'checkins' AND json_extract(data, '$.ownerUid') = ?", (user_id,))}
            count = len(visited_ids & available_ids) + 1
            local = now.astimezone(ZoneInfo('Europe/Berlin'))
            thresholds = snapshot['config'].get('rewards', {}).get('thresholds', {})
            total = len(available_ids)
            level = 'diamond' if total and count >= total else ''
            if not level:
                for candidate, fallback in [('gold', 95), ('silver', 90), ('bronze', 80)]:
                    if count >= max(1, int(total * float(thresholds.get(candidate, fallback)) / 100)):
                        level = candidate
                        break
            data = {'type': 'checkin', 'ownerUid': user_id, 'anonymousId': user_id, 'stationId': station_id, 'stationName': station.get('name', ''), 'checkedAt': now.isoformat(), 'receivedAt': now.isoformat(), 'dateKey': local.strftime('%Y-%m-%d'), 'hour': local.hour, 'passCountAfter': count, 'reachedLevel': level, 'source': 'lichterpass', 'appId': snapshot.get('appId')}
            self.apply_document(database, {'action': 'set', 'collection': 'checkins', 'id': identifier, 'data': data})
            self.sync_activity_checkin(database, snapshot, station_id, payload.get('activityToken'), True)
            stats_row = database.execute("SELECT data FROM documents WHERE collection = 'stats' AND id = 'stats'").fetchone()
            stats = json.loads(stats_row[0]) if stats_row else {}
            if level and not database.execute("SELECT 1 FROM documents WHERE collection = 'checkins' AND json_extract(data, '$.ownerUid') = ? AND json_extract(data, '$.reachedLevel') = ? AND id != ?", (user_id, level, identifier)).fetchone():
                stats['count_' + level] = int(stats.get('count_' + level, 0)) + 1
                self.apply_document(database, {'action': 'set', 'collection': 'stats', 'id': 'stats', 'data': stats})

    @staticmethod
    def purge_diagnostics(database):
        database.execute("DELETE FROM documents WHERE collection='checkinDiagnostics' AND CAST(json_extract(data, '$.expiresAt') AS REAL) <= ?", (time.time(),))

    def checkin_diagnostic(self, payload):
        allowed = {'action', 'token', 'stationId', 'eventKey', 'stage', 'stages', 'forget'}
        stages = {'attempt', 'gps_missing', 'gps_stale', 'gps_inaccurate', 'gps_ready', 'station_detected', 'outside_window', 'too_far', 'cancelled', 'local_saved', 'synced', 'sync_retry', 'sync_rejected'}
        token = payload.get('token', '')
        if not set(payload).issubset(allowed) or not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{64}', token):
            raise ValueError('Ungültige Diagnosekennung oder Datenfelder.')
        with self.connect() as database:
            database.execute('BEGIN IMMEDIATE')
            self.purge_diagnostics(database)
            if payload.get('forget') is True:
                database.execute("DELETE FROM documents WHERE collection='checkinDiagnostics' AND id=?", (token,))
                return
            stage, observed = payload.get('stage'), payload.get('stages')
            if not isinstance(stage, str) or stage not in stages or not isinstance(observed, list) or not 1 <= len(observed) <= len(stages) or any(not isinstance(item, str) or item not in stages for item in observed) or stage not in observed or 'attempt' not in observed:
                raise ValueError('Ungültige Diagnoseschritte.')
            snapshot = json.loads(database.execute('SELECT data FROM snapshot WHERE id=1').fetchone()[0])
            window = snapshot['config'].get('checkinWindow', {})
            start, end = float(window.get('startMs', 0)), float(window.get('endMs', 0))
            now = time.time()
            if not 0 < start < end < float('inf') or now >= end / 1000 + 30 * 86400:
                raise ValueError('Diagnosezeitraum ist abgelaufen.')
            station_id = str(payload.get('stationId', ''))
            if not any(str(station.get('id')) == station_id for station in snapshot['stations']):
                raise ValueError('Station nicht gefunden.')
            event_key = f'{start:.0f}:{end:.0f}'
            if payload.get('eventKey') != event_key:
                raise ValueError('Diagnose gehört zu einer anderen Veranstaltung.')
            previous = database.execute("SELECT data FROM documents WHERE collection='checkinDiagnostics' AND id=?", (token,)).fetchone()
            record = json.loads(previous[0]) if previous else None
            if record and (record['stationId'] != station_id or record['eventKey'] != event_key):
                raise ValueError('Diagnosekennung ist bereits vergeben.')
            record = record or {'stationId': station_id, 'eventKey': event_key, 'createdAt': datetime.now(timezone.utc).isoformat(), 'expiresAt': end / 1000 + 30 * 86400, 'stages': []}
            record['stages'] = sorted(set(record['stages']) | set(observed))
            if record.get('stage') != 'synced':
                record['stage'] = stage
            database.execute("INSERT OR REPLACE INTO documents VALUES ('checkinDiagnostics', ?, ?)", (token, json.dumps(record)))

    def station_activity(self, user_id, payload):
        token = payload.get('token', '')
        if not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{64}', token):
            raise ValueError('Ungültige Stationskennung.')
        with self.connect() as database:
            database.execute('BEGIN IMMEDIATE')
            if payload.get('forget') is True:
                database.execute("DELETE FROM documents WHERE collection='stationActivity' AND id=?", (token,))
                return
            snapshot = json.loads(database.execute('SELECT data FROM snapshot WHERE id=1').fetchone()[0])
            window = snapshot['config'].get('checkinWindow', {})
            now = time.time()
            start, end = float(window.get('startMs', 0)), float(window.get('endMs', 0))
            if not start <= now * 1000 <= end or start <= 0:
                raise ValueError('Besuchserfassung ist außerhalb des Veranstaltungszeitraums nicht aktiv.')
            station_id = str(payload.get('stationId', ''))
            if not any(str(station.get('id')) == station_id for station in snapshot['stations']):
                raise ValueError('Station nicht gefunden.')
            event_key = f'{start:.0f}:{end:.0f}'
            existing = database.execute("SELECT data FROM documents WHERE collection='stationActivity' AND id=?", (token,)).fetchone()
            record = json.loads(existing[0]) if existing else None
            if record and (record['stationId'] != station_id or record['eventKey'] != event_key):
                raise ValueError('Stationskennung ist bereits vergeben.')
            if not record and payload.get('present') is not True:
                return
            minute = int(now // 60) * 60
            record = record or {'stationId': station_id, 'eventKey': event_key, 'firstSeen': minute, 'lastSeen': minute, 'expiresAt': end / 1000 + 30 * 86400}
            if payload.get('present') is True:
                record['lastSeen'] = minute
            record['checkedIn'] = bool(database.execute("SELECT 1 FROM documents WHERE collection='checkins' AND id=?", (str(user_id) + '_' + station_id,)).fetchone())
            database.execute("INSERT OR REPLACE INTO documents VALUES ('stationActivity', ?, ?)", (token, json.dumps(record)))
            return record['checkedIn']

    def activity_summary(self, report=False):
        with self.connect() as database:
            database.execute("DELETE FROM documents WHERE collection='stationActivity' AND CAST(json_extract(data, '$.expiresAt') AS REAL) < ?", (time.time(),))
            snapshot = json.loads(database.execute('SELECT data FROM snapshot WHERE id=1').fetchone()[0])
            window = snapshot['config'].get('checkinWindow', {})
            start, end = float(window.get('startMs', 0)), float(window.get('endMs', 0))
            event_key = f'{start:.0f}:{end:.0f}'
            grouped = {}
            for row in database.execute("SELECT data FROM documents WHERE collection='stationActivity'"):
                record = json.loads(row[0])
                if record['eventKey'] == event_key:
                    grouped.setdefault(record['stationId'], []).append(record)
            result = []
            for station in snapshot['stations']:
                visits = grouped.get(str(station['id']), [])
                if report:
                    count = len(visits)
                    checked = sum(bool(row.get('checkedIn')) for row in visits)
                    result.append({'stationId': str(station['id']), 'visits': count, 'checkedIn': checked, 'checkinPercent': round(100 * checked / count, 1) if count else None})
                elif start <= time.time() * 1000 <= end:
                    active = sum(time.time() - 300 <= row['lastSeen'] <= time.time() for row in visits)
                    if active >= 3:
                        result.append({'stationId': str(station['id']), 'level': 'high' if active > 20 else 'medium' if active >= 10 else 'low'})
            return result

    @staticmethod
    def sync_activity_checkin(database, snapshot, station_id, token, checked_in):
        if not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{64}', token):
            return
        row = database.execute("SELECT data FROM documents WHERE collection='stationActivity' AND id=?", (token,)).fetchone()
        if not row:
            return
        record = json.loads(row[0])
        window = snapshot['config'].get('checkinWindow', {})
        event_key = f"{float(window.get('startMs', 0)):.0f}:{float(window.get('endMs', 0)):.0f}"
        if record['stationId'] != str(station_id) or record['eventKey'] != event_key or record['expiresAt'] < time.time():
            return
        record['checkedIn'] = checked_in
        database.execute("UPDATE documents SET data=? WHERE collection='stationActivity' AND id=?", (json.dumps(record), token))

    def undo_checkin(self, user_id, station_id, activity_token=None):
        with self.connect() as database:
            database.execute('BEGIN IMMEDIATE')
            rows = database.execute("SELECT id, data FROM documents WHERE collection = 'checkins' AND json_extract(data, '$.ownerUid') = ? ORDER BY json_extract(data, '$.checkedAt'), id", (user_id,)).fetchall()
            previous_levels = {json.loads(encoded).get('reachedLevel') for _, encoded in rows} - {None, ''}
            removed = database.execute("DELETE FROM documents WHERE collection = 'checkins' AND id = ? AND json_extract(data, '$.ownerUid') = ?", (user_id + '_' + station_id, user_id)).rowcount
            snapshot = json.loads(database.execute('SELECT data FROM snapshot WHERE id = 1').fetchone()[0])
            if removed:
                self.sync_activity_checkin(database, snapshot, station_id, activity_token, False)
            available_ids = {str(item.get('id')) for item in snapshot['stations'] if item.get('cancelled') is not True}
            total = len(available_ids)
            thresholds = snapshot['config'].get('rewards', {}).get('thresholds', {})
            count = 0
            counted_ids = set()
            levels = set()
            for identifier, encoded in rows:
                if identifier == user_id + '_' + station_id:
                    continue
                data = json.loads(encoded)
                active = str(data.get('stationId')) in available_ids
                if active:
                    counted_ids.add(str(data.get('stationId')))
                    count = len(counted_ids)
                level = 'diamond' if active and count >= total and total else ''
                if active and not level:
                    for candidate, fallback in [('gold', 95), ('silver', 90), ('bronze', 80)]:
                        if total and count >= max(1, int(total * float(thresholds.get(candidate, fallback)) / 100)):
                            level = candidate
                            break
                data.update(passCountAfter=count, reachedLevel=level)
                if level:
                    levels.add(level)
                database.execute("UPDATE documents SET data = ? WHERE collection = 'checkins' AND id = ?", (json.dumps(data, ensure_ascii=False), identifier))
            row = database.execute("SELECT data FROM documents WHERE collection = 'stats' AND id = 'stats'").fetchone()
            stats = json.loads(row[0]) if row else {}
            for level in previous_levels | levels:
                key = 'count_' + level
                stats[key] = max(0, int(stats.get(key, 0)) + int(level in levels) - int(level in previous_levels))
            self.apply_document(database, {'action': 'set', 'collection': 'stats', 'id': 'stats', 'data': stats})

    @staticmethod
    def apply(snapshot, action, collection, identifier, data=None, merge=False):
        if collection not in ('stations', 'events', 'config'):
            raise ValueError('Unbekannte Datensammlung.')
        if action not in ('set', 'delete'):
            raise ValueError('Unbekannte Aktion.')
        if collection == 'config' and action == 'delete':
            raise ValueError('Die Konfiguration darf nicht gelöscht werden.')
        if action == 'set' and not isinstance(data, dict):
            raise ValueError('Ungültiger Datensatz.')
        if not identifier or len(identifier) > 128 or '/' in identifier:
            raise ValueError('Ungültige Datensatz-ID.')
        if collection == 'config':
            snapshot['config'] = LocalDatabase.merge(snapshot.get('config', {}), data) if merge else data
            if 'downloads' in snapshot['config']:
                snapshot['downloads'] = snapshot['config']['downloads']
        else:
            records = snapshot[collection]
            key = lambda item: str(item.get('__docId', item.get('id', '')))
            previous = next((item for item in records if key(item) == identifier), None)
            records = [item for item in records if key(item) != identifier]
            if action == 'set':
                value = LocalDatabase.merge(previous or {}, data) if merge else dict(data)
                value['__docId'] = identifier
                records.append(value)
            snapshot[collection] = records

    @staticmethod
    def resolve_operations(changes, previous):
        result = {}
        for key, value in changes.items():
            if isinstance(value, dict) and value.get('__localOperation') == 'timestamp':
                result[key] = datetime.now(timezone.utc).isoformat()
            elif isinstance(value, dict) and value.get('__localOperation') == 'increment':
                result[key] = float(previous.get(key, 0)) + float(value['amount'])
            elif isinstance(value, dict):
                result[key] = LocalDatabase.resolve_operations(value, previous.get(key, {}) if isinstance(previous.get(key), dict) else {})
            else:
                result[key] = value
        return result

    @staticmethod
    def merge(previous, changes):
        result = dict(previous)
        for key, value in changes.items():
            result[key] = LocalDatabase.merge(result.get(key, {}), value) if isinstance(value, dict) and isinstance(result.get(key, {}), dict) else value
        return result
