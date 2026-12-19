import http.server
import socketserver
import os
import json
import time
import smtplib
import ssl
import re
import secrets
import urllib.parse
import urllib.request
import urllib.error
import shutil
import resource
import html
import hashlib
import base64
import threading
import math
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr
from http.cookies import SimpleCookie, CookieError
from local_database import LocalDatabase
from local_auth import LocalAuth
from metrics_history import MetricsHistory, MetricsRecorder, WINDOW
from program_push import configure_push, event_schedule, PushStore

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
HOST = os.environ.get('BIND_HOST', '127.0.0.1')
PORT = int(os.environ.get('PORT', '8000'))
UPLOAD_DIR = os.path.join(BASE_DIR, 'downloads')
STATION_IMAGE_DIR = os.path.join(UPLOAD_DIR, 'stations')
EVENT_IMAGE_DIR = os.path.join(UPLOAD_DIR, 'events')
IMPRESSION_IMAGE_DIR = os.path.join(UPLOAD_DIR, 'impressions')
os.makedirs(IMPRESSION_IMAGE_DIR, exist_ok=True)
FLYER_DIR = os.path.join(UPLOAD_DIR, 'flyers')
LOG_DIR = 'logs'
PRIVATE_DIR = os.path.join(BASE_DIR, '.private')
EMAIL_SETTINGS_PATH = os.path.join(PRIVATE_DIR, 'email-settings.json')

if not os.path.exists(UPLOAD_DIR):
    os.makedirs(UPLOAD_DIR)
if not os.path.exists(STATION_IMAGE_DIR):
    os.makedirs(STATION_IMAGE_DIR)
if not os.path.exists(EVENT_IMAGE_DIR):
    os.makedirs(EVENT_IMAGE_DIR)
if not os.path.exists(FLYER_DIR):
    os.makedirs(FLYER_DIR)
if not os.path.exists(LOG_DIR):
    os.makedirs(LOG_DIR)
if not os.path.exists(PRIVATE_DIR):
    os.makedirs(PRIVATE_DIR, mode=0o700)

def load_dotenv(path='.env'):
    """
    Minimal .env loader (no external deps).
    - Supports KEY=VALUE (optional quotes)
    - Ignores empty lines and comments starting with '#'
    - Does not override existing environment variables
    """
    try:
        if not os.path.isfile(path):
            return
        with open(path, 'r', encoding='utf-8') as f:
            for line in f:
                s = line.strip()
                if not s or s.startswith('#'):
                    continue
                if '=' not in s:
                    continue
                key, value = s.split('=', 1)
                key = key.strip()
                value = value.strip()
                if not key or key in os.environ:
                    continue
                if (len(value) >= 2) and ((value[0] == value[-1] == '"') or (value[0] == value[-1] == "'")):
                    value = value[1:-1]
                os.environ[key] = value
    except Exception:
        # Silent by design; server should still start without .env
        return


load_dotenv()

LOCAL_DATABASE_ENABLED = os.environ.get('LOCAL_DATABASE_ENABLED', '').lower() == 'true'
LOCAL_DATABASE_PATH = os.environ.get('LOCAL_DATABASE_PATH', os.path.join(PRIVATE_DIR, 'local.sqlite3'))
LOCAL_AUTH_ENABLED = os.environ.get('LOCAL_AUTH_ENABLED', '').lower() == 'true'
METRICS_HISTORY_PATH = os.environ.get('METRICS_HISTORY_PATH', os.path.join(PRIVATE_DIR, 'system-metrics.sqlite3'))
LOCAL_AUTH_PATH = os.environ.get('LOCAL_AUTH_PATH', os.path.join(PRIVATE_DIR, 'local-auth.sqlite3'))
LOCAL_AUTH_ORIGIN = os.environ.get('LOCAL_AUTH_ORIGIN', 'https://lichternacht-bechhofen.de').rstrip('/')
AUTH_COOKIE = '__Host-lichternacht_session'
VISITOR_COOKIE = '__Host-lichternacht_visitor'
TOKEN_CACHE = {}
TOKEN_CACHE_LOCK = threading.Lock()
RATE_LIMIT_LOCK = threading.Lock()


class CustomHandler(http.server.SimpleHTTPRequestHandler):
    def _program_push(self, action):
        service = getattr(self.server, 'program_push', None)
        if action == 'config':
            available = bool(service and LOCAL_AUTH_ENABLED and LOCAL_DATABASE_ENABLED)
            return self._send_json(200, {'available': available, 'publicKey': service.public_key if available else None})
        if self.headers.get('Origin') != LOCAL_AUTH_ORIGIN:
            return self._send_json(403, {'ok': False, 'error': 'Anfrage-Ursprung nicht erlaubt'})
        user = self._local_user() if LOCAL_AUTH_ENABLED else None
        if not user:
            return self._send_json(401, {'ok': False, 'error': 'Anmeldung erforderlich'})
        owner_bucket = hashlib.sha256(user['uid'].encode()).hexdigest()
        if not self._rate_limit('program-push-' + owner_bucket, 60, 60) or not self._rate_limit('program-push-emergency', 6000, 60):
            return self._send_json(429, {'ok': False, 'error': 'Bitte später erneut versuchen'})
        payload = self._read_json()
        if not isinstance(payload, dict):
            return self._send_json(400, {'ok': False, 'error': 'Ungültige Anfrage'})
        try:
            if action == 'unsubscribe':
                endpoint = payload.get('endpoint')
                if not isinstance(endpoint, str) or len(endpoint) > 2048:
                    raise ValueError('Ungültiges Abonnement')
                path = os.path.realpath(os.environ.get('PROGRAM_PUSH_DATABASE', os.path.join(PRIVATE_DIR, 'program-push.sqlite3')))
                if os.path.commonpath([BASE_DIR, path]) == BASE_DIR and os.path.commonpath([PRIVATE_DIR, path]) != PRIVATE_DIR:
                    raise ValueError('Unsicherer Datenbankpfad')
                store = service.store if service else PushStore(path) if os.path.isfile(path) else None
                if store:
                    store.unsubscribe(user['uid'], endpoint)
                return self._send_json(200, {'ok': True, 'active': False})
            if not service:
                return self._send_json(503, {'ok': False, 'error': 'Web Push ist nicht konfiguriert'})
            if action == 'subscribe':
                if payload.get('consent') is not True or payload.get('scope') != 'all-program-events':
                    raise ValueError('Ausdrückliche Einwilligung für alle Programmpunkte erforderlich')
                _, end = event_schedule(service.snapshot())
                if time.time() >= end:
                    raise ValueError('Veranstaltung ist beendet')
                service.store.subscribe(user['uid'], payload.get('subscription'), end + 86400, time.time())
                return self._send_json(200, {'ok': True, 'active': True})
            if action == 'status':
                endpoint = payload.get('endpoint')
                if not isinstance(endpoint, str) or len(endpoint) > 2048:
                    raise ValueError('Ungültiges Abonnement')
                return self._send_json(200, {'ok': True, 'active': service.store.active(user['uid'], endpoint, time.time())})
            return self._send_json(404, {'ok': False})
        except PermissionError:
            return self._send_json(403, {'ok': False, 'error': 'Abonnement gehört einer anderen Sitzung'})
        except (ValueError, TypeError, KeyError):
            return self._send_json(400, {'ok': False, 'error': 'Abonnement oder Veranstaltungsdatum ungültig'})
        except Exception:
            return self._send_json(503, {'ok': False, 'error': 'Web Push vorübergehend nicht verfügbar'})

    def end_headers(self):
        self.send_header('Permissions-Policy', 'geolocation=(self), accelerometer=(self), gyroscope=(self), magnetometer=(self)')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'SAMEORIGIN')
        self.send_header('Referrer-Policy', 'strict-origin-when-cross-origin')
        self.send_header('Content-Security-Policy', "frame-ancestors 'self'; base-uri 'self'; object-src 'none'")
        super().end_headers()

    def _send_json(self, status, payload):
        self.send_response(status)
        self.send_header('Content-type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(json.dumps(payload).encode('utf-8'))

    def _read_json(self):
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except Exception:
            length = 0
        if length <= 0 or length > 200_000:
            return None
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode('utf-8'))
        except Exception:
            return None

    def _rate_limit(self, bucket, limit, window_seconds):
        """Bound unauthenticated endpoints; a reverse proxy may opt in to trusted client IPs."""
        now = time.time()
        ip = self.client_address[0] if self.client_address else 'unknown'
        if os.environ.get('TRUST_PROXY_HEADERS', '').strip().lower() in ('1', 'true', 'yes', 'on'):
            forwarded = self.headers.get('X-Forwarded-For', '').split(',', 1)[0].strip()
            if forwarded:
                ip = forwarded[:64]
        try:
            with RATE_LIMIT_LOCK:
                store = getattr(self.server, "_rate_store", {})
                key = f'{bucket}:{ip}'
                recent = [stamp for stamp in store.get(key, []) if now - stamp < window_seconds]
                if len(recent) >= limit:
                    return False
                if key not in store and len(store) >= 10000:
                    store = {name: stamps for name, stamps in store.items() if stamps and now - stamps[-1] < 3600}
                    if len(store) >= 10000:
                        return False
                recent.append(now)
                store[key] = recent
                setattr(self.server, "_rate_store", store)
        except Exception:
            return False
        return True

    @staticmethod
    def _feedback_html(message):
        escaped = html.escape(message).replace('\n', '<br>')
        return f'''<!doctype html>
<html lang="de"><body style="font-family:Arial,Helvetica,sans-serif;color:#111827;">
<h1 style="font-size:20px;">Neues Feedback zur Lichternacht-App</h1>
<div style="padding:14px 16px;background:#fefce8;border:1px solid #fde68a;border-radius:12px;line-height:1.6;">{escaped}</div>
</body></html>'''

    @staticmethod
    def _feedback_location(value):
        if not isinstance(value, dict) or set(value) - {'lat', 'lng', 'accuracy', 'capturedAt'}:
            raise ValueError('Ungültiger Standort')
        latitude, longitude = value.get('lat'), value.get('lng')
        for coordinate, limit in ((latitude, 90), (longitude, 180)):
            if isinstance(coordinate, bool) or not isinstance(coordinate, (int, float)) or not math.isfinite(coordinate) or abs(coordinate) > limit:
                raise ValueError('Ungültiger Standort')
        accuracy = value.get('accuracy')
        if accuracy is not None and (isinstance(accuracy, bool) or not isinstance(accuracy, (int, float)) or not math.isfinite(accuracy) or accuracy < 0):
            raise ValueError('Ungültige Genauigkeit')
        captured = value.get('capturedAt')
        if not isinstance(captured, str) or len(captured) > 40:
            raise ValueError('Ungültiger Zeitpunkt')
        captured = datetime.fromisoformat(captured.replace('Z', '+00:00'))
        if captured.tzinfo is None:
            raise ValueError('Zeitzone fehlt')
        link = f'https://www.openstreetmap.org/?mlat={latitude:.6f}&mlon={longitude:.6f}#map=18/{latitude:.6f}/{longitude:.6f}'
        summary = f'\n\nFreiwillig mitgesendeter Gerätestandort (nicht unabhängig geprüft):\n{latitude:.6f}, {longitude:.6f}\n'
        if accuracy is not None:
            summary += f'Gemeldete Genauigkeit: ca. {accuracy:.0f} m\n'
        summary += f'Erfasst: {captured.astimezone(timezone.utc).isoformat(timespec="seconds")}\nKarte: {link}'
        return summary, link

    def _email_settings(self):
        settings = {
            'recipient': os.environ.get('BUGREPORT_TO', 'admin@schellenberger.biz').strip(),
            'adminCc': os.environ.get('EMAIL_ADMIN_CC', '').strip(),
            'senderName': '',
            'fromEmail': os.environ.get('BUGREPORT_FROM', '').strip(),
            'smtpHost': os.environ.get('SMTP_HOST', '').strip(),
            'smtpUser': os.environ.get('SMTP_USER', '').strip(),
            'smtpPassword': os.environ.get('SMTP_PASS', '').strip(),
            'smtpPort': int(os.environ.get('SMTP_PORT', '587')),
            'smtpSsl': os.environ.get('SMTP_SSL', '').strip().lower() in ('1', 'true', 'yes', 'on')
        }
        try:
            with open(EMAIL_SETTINGS_PATH, 'r', encoding='utf-8') as settings_file:
                stored = json.load(settings_file)
            if isinstance(stored, dict):
                for key in ('recipient', 'adminCc', 'senderName', 'fromEmail', 'smtpHost', 'smtpUser', 'smtpPassword'):
                    value = str(stored.get(key) or '').strip()
                    if value:
                        settings[key] = value
                if isinstance(stored.get('smtpPort'), int) and 1 <= stored['smtpPort'] <= 65535:
                    settings['smtpPort'] = stored['smtpPort']
                if isinstance(stored.get('smtpSsl'), bool):
                    settings['smtpSsl'] = stored['smtpSsl']
        except (OSError, ValueError, TypeError):
            pass
        return settings

    def _save_email_settings(self, payload):
        try:
            with open(EMAIL_SETTINGS_PATH, 'r', encoding='utf-8') as settings_file:
                stored = json.load(settings_file)
            if not isinstance(stored, dict):
                stored = {}
        except (OSError, ValueError, TypeError):
            stored = {}
        stored.update(payload)
        temp_path = f'{EMAIL_SETTINGS_PATH}.{secrets.token_hex(6)}.tmp'
        with open(temp_path, 'w', encoding='utf-8') as settings_file:
            json.dump(stored, settings_file, ensure_ascii=False)
        os.chmod(temp_path, 0o600)
        os.replace(temp_path, EMAIL_SETTINGS_PATH)

    def _smtp_configured(self):
        settings = self._email_settings()
        return bool(settings['smtpHost'] and settings['smtpUser'] and settings['smtpPassword'])

    def _email_settings_payload(self):
        settings = self._email_settings()
        return {
            'ok': True,
            'recipient': settings['recipient'],
            'adminCc': settings['adminCc'],
            'senderName': settings['senderName'],
            'fromEmail': settings['fromEmail'],
            'smtpHost': settings['smtpHost'],
            'smtpPort': settings['smtpPort'],
            'smtpUser': settings['smtpUser'],
            'smtpSsl': settings['smtpSsl'],
            'smtpConfigured': self._smtp_configured(),
            'smtpPasswordConfigured': bool(settings['smtpPassword'])
        }

    def _send_bug_report_email(self, subject, text, html_content=None, recipient=None, include_admin_cc=True):
        settings = self._email_settings()
        to_addr = recipient or settings['recipient']
        from_addr = settings['fromEmail'] or to_addr

        host = settings['smtpHost']
        user = settings['smtpUser']
        password = settings['smtpPassword']
        port = settings['smtpPort']
        use_ssl = settings['smtpSsl']

        if not host or not user or not password:
            raise RuntimeError("SMTP not configured (set SMTP_HOST/SMTP_USER/SMTP_PASS)")

        msg = EmailMessage()
        msg['Subject'] = subject
        msg['From'] = formataddr((settings['senderName'], from_addr)) if settings['senderName'] else from_addr
        msg['To'] = to_addr
        admin_cc = settings['adminCc']
        if include_admin_cc and admin_cc and admin_cc.lower() != to_addr.lower():
            msg['Cc'] = admin_cc
        msg.set_content(text)
        if html_content:
            msg.add_alternative(html_content, subtype='html')

        if use_ssl:
            context = ssl.create_default_context()
            with smtplib.SMTP_SSL(host, port, context=context, timeout=15) as smtp:
                smtp.login(user, password)
                smtp.send_message(msg)
        else:
            context = ssl.create_default_context()
            with smtplib.SMTP(host, port, timeout=15) as smtp:
                smtp.ehlo()
                smtp.starttls(context=context)
                smtp.ehlo()
                smtp.login(user, password)
                smtp.send_message(msg)

    def _cookie_token(self, name=AUTH_COOKIE):
        try:
            cookies = SimpleCookie()
            cookies.load(self.headers.get('Cookie', ''))
            return cookies[name].value if name in cookies else ''
        except CookieError:
            return ''

    def _local_user(self, name=AUTH_COOKIE):
        try:
            return LocalAuth(LOCAL_AUTH_PATH).get_user(self._cookie_token(name))
        except ValueError:
            return None

    def _auth_response(self, user, token=None, age=None, visitor=False, clear=False):
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        if clear:
            self.send_header('Set-Cookie', f'{AUTH_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0')
        if token:
            lifetime = f'; Max-Age={max(0, int(age))}' if age is not None else ''
            self.send_header('Set-Cookie', f'{AUTH_COOKIE}={token}; Path=/; Secure; HttpOnly; SameSite=Strict{lifetime}')
            if visitor:
                self.send_header('Set-Cookie', f'{VISITOR_COOKIE}={token}; Path=/; Secure; HttpOnly; SameSite=Strict{lifetime}')
        self.end_headers()
        self.wfile.write(json.dumps({'ok': True, 'enabled': True, 'user': user}).encode())

    def _local_auth_post(self, action):
        if not LOCAL_AUTH_ENABLED:
            return self._send_json(404, {'ok': False})
        if not LOCAL_DATABASE_ENABLED:
            return self._send_json(503, {'ok': False, 'error': 'Lokale Datenbank erforderlich'})
        data = self._read_json()
        if not isinstance(data, dict):
            return self._send_json(400, {'ok': False, 'error': 'Ungültige Anfrage'})
        database = LocalAuth(LOCAL_AUTH_PATH)
        try:
            if action == 'login':
                email = str(data.get('email', '')).strip().casefold()
                bucket = hashlib.sha256(email.encode()).hexdigest()
                if not self._rate_limit('auth-login-total', 60, 600) or not self._rate_limit('auth-login-' + bucket, 10, 600):
                    return self._send_json(429, {'ok': False, 'error': 'Bitte später erneut anmelden'})
                session = database.login(email, data.get('password'))
                if not session:
                    return self._send_json(401, {'ok': False, 'error': 'E-Mail oder Passwort ist nicht korrekt'})
                previous = self._local_user()
                if previous and not previous['isAnonymous']:
                    database.logout(self._cookie_token())
                return self._auth_response(session['user'], session['token'], session['expiresAt'] - time.time())
            if action == 'anonymous':
                previous = self._local_user()
                if previous:
                    return self._auth_response(previous)
                visitor = self._local_user(VISITOR_COOKIE)
                if visitor and visitor['isAnonymous']:
                    return self._auth_response(visitor, self._cookie_token(VISITOR_COOKIE))
                if not self._rate_limit('auth-anonymous', 500, 60):
                    return self._send_json(429, {'ok': False, 'error': 'Bitte später erneut versuchen'})
                session = database.anonymous()
                return self._auth_response(session['user'], session['token'], session['expiresAt'] - time.time(), visitor=True)
            if action == 'logout':
                user = self._local_user()
                if user and not user['isAnonymous']:
                    database.logout(self._cookie_token())
                return self._auth_response(None, clear=True)
            if action in ('create-admin', 'delete-admin'):
                if not self._verify_admin_token():
                    return self._send_json(403, {'ok': False, 'error': 'Admin-Anmeldung erforderlich'})
                if action == 'create-admin':
                    user = database.create_admin(data.get('email'), data.get('password'))
                    LocalDatabase(LOCAL_DATABASE_PATH).write('set', 'users', user['uid'], {'email': user['email'], 'uid': user['uid']}, True)
                    return self._send_json(200, {'ok': True, 'user': user})
                database.delete_admin(str(data.get('uid', '')), self._verified_firebase_user['localId'])
                for collection in ('users', 'globalAdmins'):
                    LocalDatabase(LOCAL_DATABASE_PATH).write('delete', collection, str(data.get('uid', '')))
                return self._send_json(200, {'ok': True})
            if action == 'request-reset':
                email = str(data.get('email', '')).strip().casefold()
                bucket = hashlib.sha256(email.encode()).hexdigest()
                if not self._rate_limit('auth-reset-total', 30, 900) or not self._rate_limit('auth-reset-' + bucket, 3, 900):
                    return self._send_json(429, {'ok': False, 'error': 'Bitte später erneut versuchen'})
                reset = database.issue_reset(email)
                if reset:
                    link = LOCAL_AUTH_ORIGIN + '/#reset-password=' + reset['token']
                    def deliver_reset():
                        try:
                            self._send_bug_report_email('Lichternacht – Passwort zurücksetzen', 'Dieser Link ist 30 Minuten gültig und nur einmal nutzbar:\n' + link, recipient=email, include_admin_cc=False)
                        except Exception:
                            print('Passwort-Wiederherstellung: E-Mail-Versand fehlgeschlagen.', flush=True)
                    threading.Thread(target=deliver_reset, daemon=True).start()
                return self._send_json(200, {'ok': True})
            if action == 'reset':
                if not self._rate_limit('auth-reset-consume', 20, 600):
                    return self._send_json(429, {'ok': False, 'error': 'Bitte später erneut versuchen'})
                user = database.reset_password(data.get('token'), data.get('password'))
                if not user:
                    return self._send_json(400, {'ok': False, 'error': 'Link ungültig oder abgelaufen'})
                return self._auth_response(None, clear=True)
            return self._send_json(404, {'ok': False})
        except ValueError:
            if action == 'login':
                return self._send_json(401, {'ok': False, 'error': 'E-Mail oder Passwort ist nicht korrekt'})
            if action == 'delete-admin':
                return self._send_json(400, {'ok': False, 'error': 'Das eigene oder letzte Admin-Konto kann nicht gelöscht werden.'})
            return self._send_json(400, {'ok': False, 'error': 'Angaben oder Link ungültig. Neue Passwörter benötigen mindestens 12 Zeichen.'})

    def _verify_admin_token(self):
        self._verified_firebase_user = None
        if LOCAL_AUTH_ENABLED:
            user = self._local_user()
            if user:
                self._verified_firebase_user = {'localId': user['uid'], 'email': user['email'] or ''}
            return bool(user and user['isAdmin'] and not user['isAnonymous'])
        authorization = self.headers.get('Authorization', '')
        api_key = os.environ.get('FIREBASE_API_KEY', '').strip()
        if not api_key:
            try:
                with open('config.js', 'r', encoding='utf-8') as config_file:
                    match = re.search(r'apiKey\s*:\s*["\']([^"\']+)["\']', config_file.read())
                    api_key = match.group(1).strip() if match else ''
            except OSError:
                api_key = ''
        if not authorization.startswith('Bearer ') or not api_key:
            return False
        token = authorization[7:].strip()
        if not token or len(token) > 5000:
            return False

        endpoint = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + urllib.parse.quote(api_key)
        request = urllib.request.Request(
            endpoint,
            data=json.dumps({'idToken': token}).encode('utf-8'),
            headers={
                'Content-Type': 'application/json',
                'Referer': os.environ.get('FIREBASE_AUTH_REFERER', 'https://lichternacht-bechhofen.de/')
            },
            method='POST'
        )
        cache_key = hashlib.sha256(token.encode('utf-8')).hexdigest()
        with TOKEN_CACHE_LOCK:
            cached = TOKEN_CACHE.get(cache_key)
        if cached and cached[0] > time.time():
            payload = cached[1]
        else:
            try:
                with urllib.request.urlopen(request, timeout=10) as response:
                    payload = json.loads(response.read().decode('utf-8'))
                part = token.split('.')[1]
                claims = json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))
                expires = min(time.time() + 300, float(claims['exp']))
                with TOKEN_CACHE_LOCK:
                    if len(TOKEN_CACHE) >= 2048:
                        TOKEN_CACHE.clear()
                    TOKEN_CACHE[cache_key] = (expires, payload)
            except (urllib.error.URLError, urllib.error.HTTPError, ValueError, KeyError, IndexError, TypeError):
                return False

        users = payload.get('users') or []
        self._verified_firebase_user = users[0] if users else None
        email = str(users[0].get('email') or '').strip().lower() if users else ''
        allowed = {
            item.strip().lower()
            for item in os.environ.get('ADMIN_EMAILS', '').split(',')
            if item.strip()
        }
        if email and email in allowed:
            return True
        if LOCAL_DATABASE_ENABLED and users:
            try:
                return LocalDatabase(LOCAL_DATABASE_PATH).is_admin(str(users[0]['localId']))
            except Exception:
                return False
        return False

    def _write_client_error_log(self, data):
        def sanitize(value, limit):
            text = str(value or '')
            text = re.sub(r'[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}', '[E-Mail entfernt]', text, flags=re.I)
            text = re.sub(r'([?&](?:lat|lng|latitude|longitude|email|name|station|checkin)=[^\s&#]*)', '[Parameter entfernt]', text, flags=re.I)
            text = re.sub(r'\b-?\d{1,3}\.\d{4,}\s*[,;/ ]\s*-?\d{1,3}\.\d{4,}\b', '[Koordinaten entfernt]', text)
            return text[:limit]

        entry = {
            "ts": time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            "type": sanitize(data.get("type") or "error", 60),
            "message": sanitize(data.get("message"), 1000),
            "source": sanitize(data.get("source"), 500).split('?', 1)[0],
            "line": data.get("line") or 0,
            "column": data.get("column") or 0,
            "page": sanitize(data.get("page"), 300).split('?', 1)[0],
            "appVersion": sanitize(data.get("appVersion"), 40),
            "stack": sanitize(data.get("stack"), 4000)
        }
        with open(os.path.join(LOG_DIR, 'client-errors.log'), 'a', encoding='utf-8') as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")

    def _collect_system_metrics(self):
        cpu_count = os.cpu_count() or 1
        load_1, load_5, load_15 = os.getloadavg() if hasattr(os, 'getloadavg') else (0.0, 0.0, 0.0)
        cpu_load_percent = min(100.0, max(0.0, load_1 / cpu_count * 100))
        try:
            def read_cpu_times():
                with open('/proc/stat', 'r', encoding='utf-8') as cpu_file:
                    values = [int(value) for value in cpu_file.readline().split()[1:]]
                idle = values[3] + (values[4] if len(values) > 4 else 0)
                return sum(values), idle

            total_before, idle_before = read_cpu_times()
            time.sleep(0.1)
            total_after, idle_after = read_cpu_times()
            total_delta = total_after - total_before
            if total_delta > 0:
                cpu_load_percent = max(0.0, min(100.0, (1 - (idle_after - idle_before) / total_delta) * 100))
        except (OSError, ValueError, IndexError):
            pass

        memory_total = 0
        memory_available = 0
        try:
            with open('/proc/meminfo', 'r', encoding='utf-8') as meminfo:
                values = {}
                for line in meminfo:
                    key, raw = line.split(':', 1)
                    values[key] = int(raw.strip().split()[0]) * 1024
                memory_total = values.get('MemTotal', 0)
                memory_available = values.get('MemAvailable', values.get('MemFree', 0))
        except (OSError, ValueError):
            pass

        disk = shutil.disk_usage(os.getcwd())
        image_bytes = 0
        image_count = 0
        for root, _, files in os.walk(UPLOAD_DIR):
            for filename in files:
                try:
                    image_bytes += os.path.getsize(os.path.join(root, filename))
                    image_count += 1
                except OSError:
                    pass

        uptime_seconds = 0
        try:
            with open('/proc/uptime', 'r', encoding='utf-8') as uptime_file:
                uptime_seconds = int(float(uptime_file.read().split()[0]))
        except (OSError, ValueError, IndexError):
            pass

        process_rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        if os.uname().sysname == 'Darwin':
            process_rss_bytes = int(process_rss)
        else:
            process_rss_bytes = int(process_rss * 1024)

        return {
            "ok": True,
            "generatedAt": time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            "cpu": {"count": cpu_count, "loadPercent": round(cpu_load_percent, 1), "load1": round(load_1, 2), "load5": round(load_5, 2), "load15": round(load_15, 2)},
            "memory": {"total": memory_total, "available": memory_available, "usedPercent": round((1 - memory_available / memory_total) * 100, 1) if memory_total else None},
            "disk": {"total": disk.total, "free": disk.free, "usedPercent": round(disk.used / disk.total * 100, 1) if disk.total else None},
            "service": {"uptimeSeconds": uptime_seconds, "processRss": process_rss_bytes},
            "images": {"count": image_count, "bytes": image_bytes}
        }

    def do_POST(self):
        image_endpoint = self.path.split('?', 1)[0]
        if image_endpoint.startswith('/api/program-push/'):
            return self._program_push(image_endpoint.rsplit('/', 1)[-1])
        if LOCAL_AUTH_ENABLED and image_endpoint.startswith('/api/'):
            if self.headers.get('Origin') != LOCAL_AUTH_ORIGIN:
                return self._send_json(403, {'ok': False, 'error': 'Anfrage-Ursprung nicht erlaubt'})
        if image_endpoint.startswith('/api/local-auth/'):
            return self._local_auth_post(image_endpoint.rsplit('/', 1)[-1])
        if image_endpoint == '/api/local-data':
            if not LOCAL_DATABASE_ENABLED:
                return self._send_json(404, {'ok': False})
            is_admin = self._verify_admin_token()
            payload = self._read_json()
            if not isinstance(payload, dict):
                return self._send_json(400, {'ok': False, 'error': 'Ungültige Daten'})
            if not is_admin or payload.get('action') in ('like', 'stationActivity', 'checkinDiagnostic') or payload.get('collection') == 'checkins':
                user = self._verified_firebase_user
                if not user:
                    return self._send_json(403, {'ok': False, 'error': 'Admin-Anmeldung ungültig'})
                if not self._rate_limit('local-visitor-' + str(user['localId']), 120, 60):
                    return self._send_json(429, {'ok': False, 'error': 'Zu viele Anfragen'})
                try:
                    database = LocalDatabase(LOCAL_DATABASE_PATH)
                    if payload.get('action') == 'stationActivity':
                        checked = database.station_activity(str(user['localId']), payload)
                        return self._send_json(200, {'ok': True, 'checkedIn': bool(checked)})
                    elif payload.get('action') == 'checkinDiagnostic':
                        database.checkin_diagnostic(payload)
                    elif payload.get('action') == 'like' and payload.get('collection') == 'stations':
                        database.like(str(user['localId']), str(payload.get('id', '')))
                    else:
                        database.visitor_write(str(user['localId']), payload)
                    return self._send_json(200, {'ok': True})
                except ValueError as error:
                    return self._send_json(403, {'ok': False, 'error': str(error), 'permanent': True})
                except Exception:
                    return self._send_json(503, {'ok': False, 'error': 'Daten konnten nicht gespeichert werden'})
            try:
                operations = payload.get('operations', [payload])
                if LOCAL_AUTH_ENABLED and any(operation.get('collection') in ('users', 'globalAdmins') for operation in operations):
                    return self._send_json(403, {'ok': False, 'error': 'Berechtigungen nur über die Benutzerverwaltung ändern'})
                LocalDatabase(LOCAL_DATABASE_PATH).write_many(operations)
                return self._send_json(200, {'ok': True})
            except ValueError as error:
                return self._send_json(400, {'ok': False, 'error': str(error)})
            except Exception:
                return self._send_json(503, {'ok': False, 'error': 'Lokale Datenbank nicht verfügbar'})
        if image_endpoint == '/api/flyer-pdf':
            if not self._verify_admin_token():
                self._send_json(403, {"ok": False, "error": "Admin-Anmeldung ungültig"})
                return
            if self.headers.get('Content-Type', '').split(';')[0].strip().lower() != 'application/pdf':
                self._send_json(400, {"ok": False, "error": "Nur PDF-Dateien sind erlaubt"})
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
            except ValueError:
                length = 0
            if length <= 0 or length > 20 * 1024 * 1024:
                self._send_json(413, {"ok": False, "error": "PDF ist leer oder größer als 20 MB"})
                return
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            slot = str((query.get('slot') or [''])[0]).strip()
            if slot not in ('flyer1', 'flyer2'):
                self._send_json(400, {"ok": False, "error": "Flyer-Platz ungültig"})
                return
            pdf_data = self.rfile.read(length)
            if not pdf_data.startswith(b'%PDF-'):
                self._send_json(400, {"ok": False, "error": "Ungültige PDF-Datei"})
                return
            filename = f"{slot}-{int(time.time())}-{secrets.token_hex(6)}.pdf"
            with open(os.path.join(FLYER_DIR, filename), 'wb') as flyer_file:
                flyer_file.write(pdf_data)
            self._send_json(200, {"ok": True, "url": f"/downloads/flyers/{filename}"})
            return
        if image_endpoint == '/api/impression-video':
            if not self._verify_admin_token():
                return self._send_json(403, {'ok': False, 'error': 'Admin-Anmeldung ungültig'})
            content_type = self.headers.get('Content-Type', '').split(';')[0].strip().lower()
            extension = {'video/mp4': 'mp4', 'video/webm': 'webm'}.get(content_type)
            try:
                length = int(self.headers.get('Content-Length', '0'))
            except ValueError:
                length = 0
            if not extension or not 0 < length <= 50 * 1024 * 1024:
                return self._send_json(400, {'ok': False, 'error': 'Bitte MP4 oder WebM mit höchstens 50 MB verwenden.'})
            content = self.rfile.read(length)
            valid = (extension == 'mp4' and content[4:8] == b'ftyp') or (extension == 'webm' and content.startswith(b'\x1aE\xdf\xa3'))
            if len(content) != length or not valid:
                return self._send_json(400, {'ok': False, 'error': 'Ungültige Videodatei.'})
            filename = f'video-{int(time.time())}-{secrets.token_hex(6)}.{extension}'
            with open(os.path.join(IMPRESSION_IMAGE_DIR, filename), 'wb') as output:
                output.write(content)
            return self._send_json(200, {'ok': True, 'url': '/downloads/impressions/' + filename})
        if image_endpoint in ('/api/station-image', '/api/event-image', '/api/impression-image'):
            if not self._verify_admin_token():
                self._send_json(403, {"ok": False, "error": "Admin-Anmeldung ungültig"})
                return
            content_type = self.headers.get('Content-Type', '').split(';')[0].strip().lower()
            jpeg = image_endpoint == '/api/impression-image' and content_type == 'image/jpeg'
            if content_type != 'image/webp' and not jpeg:
                self._send_json(400, {"ok": False, "error": "Nur optimierte WebP-Bilder sind erlaubt"})
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
            except ValueError:
                length = 0
            if length <= 0 or length > 2 * 1024 * 1024:
                self._send_json(413, {"ok": False, "error": "Bild ist leer oder größer als 2 MB"})
                return

            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            is_event = image_endpoint == '/api/event-image'
            query_key = 'event' if is_event else 'station'
            fallback_id = 'event' if is_event else 'station'
            content_id = re.sub(r'[^a-zA-Z0-9_-]', '-', str((query.get(query_key) or [fallback_id])[0]))[:40] or fallback_id
            extension = 'jpg' if jpeg else 'webp'
            filename = f"{content_id}-{int(time.time())}-{secrets.token_hex(6)}.{extension}"
            image_data = self.rfile.read(length)
            valid = image_data.startswith(b'\xff\xd8\xff') and image_data.endswith(b'\xff\xd9') if jpeg else image_data.startswith(b'RIFF') and image_data[8:12] == b'WEBP'
            if len(image_data) != length or not valid:
                self._send_json(400, {"ok": False, "error": "Ungültige Bilddatei"})
                return
            target_dir = EVENT_IMAGE_DIR if is_event else STATION_IMAGE_DIR
            target_url_dir = 'events' if is_event else 'stations'
            if image_endpoint == '/api/impression-image':
                target_dir, target_url_dir = IMPRESSION_IMAGE_DIR, 'impressions'
            with open(os.path.join(target_dir, filename), 'wb') as image_file:
                image_file.write(image_data)
            self._send_json(200, {"ok": True, "url": f"/downloads/{target_url_dir}/{filename}"})
            return

        if image_endpoint == '/api/email-settings':
            if not self._verify_admin_token():
                return self._send_json(403, {'ok': False, 'error': 'Admin-Anmeldung ungültig'})
            data = self._read_json()
            if not isinstance(data, dict):
                return self._send_json(400, {'ok': False, 'error': 'Ungültige E-Mail-Einstellungen'})
            action = str(data.get('action') or 'save').strip()
            if action == 'save':
                recipient = str(data.get('recipient') or '').strip().lower()
                admin_cc = str(data.get('adminCc') or '').strip().lower()
                sender_name = str(data.get('senderName') or '').strip()
                from_email = str(data.get('fromEmail') or '').strip().lower()
                smtp_host = str(data.get('smtpHost') or '').strip()
                smtp_user = str(data.get('smtpUser') or '').strip()
                smtp_password = str(data.get('smtpPassword') or '')
                try:
                    smtp_port = int(data.get('smtpPort') or 587)
                except (TypeError, ValueError):
                    smtp_port = 0
                smtp_ssl = bool(data.get('smtpSsl'))
                if not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', recipient):
                    return self._send_json(400, {'ok': False, 'error': 'Bitte eine gültige Empfängeradresse eingeben'})
                if admin_cc and not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', admin_cc):
                    return self._send_json(400, {'ok': False, 'error': 'Bitte eine gültige CC-Adresse eingeben'})
                if from_email and not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', from_email):
                    return self._send_json(400, {'ok': False, 'error': 'Bitte eine gültige Absenderadresse eingeben'})
                if len(sender_name) > 80 or '\n' in sender_name or '\r' in sender_name:
                    return self._send_json(400, {'ok': False, 'error': 'Absendername ist ungültig'})
                if smtp_host and not re.fullmatch(r'[A-Za-z0-9.-]{1,255}', smtp_host):
                    return self._send_json(400, {'ok': False, 'error': 'SMTP-Host ist ungültig'})
                if smtp_port < 1 or smtp_port > 65535:
                    return self._send_json(400, {'ok': False, 'error': 'SMTP-Port ist ungültig'})
                if len(smtp_user) > 320 or len(smtp_password) > 1000:
                    return self._send_json(400, {'ok': False, 'error': 'SMTP-Zugangsdaten sind ungültig'})
                existing = self._email_settings()
                has_smtp_update = bool(smtp_host or smtp_user or smtp_password)
                if has_smtp_update and not (smtp_host and smtp_user and (smtp_password or existing['smtpPassword'])):
                    return self._send_json(400, {'ok': False, 'error': 'Für SMTP bitte Host, Benutzername und Passwort eingeben'})
                payload = {
                    'recipient': recipient,
                    'adminCc': admin_cc,
                    'senderName': sender_name,
                    'fromEmail': from_email,
                    'smtpPort': smtp_port,
                    'smtpSsl': smtp_ssl
                }
                if smtp_host:
                    payload['smtpHost'] = smtp_host
                if smtp_user:
                    payload['smtpUser'] = smtp_user
                if smtp_password:
                    payload['smtpPassword'] = smtp_password
                try:
                    self._save_email_settings(payload)
                    return self._send_json(200, self._email_settings_payload())
                except OSError:
                    return self._send_json(500, {'ok': False, 'error': 'E-Mail-Einstellungen konnten nicht gespeichert werden'})
            if action == 'test':
                if not self._smtp_configured():
                    return self._send_json(400, {'ok': False, 'error': 'SMTP ist auf dem Server noch nicht eingerichtet'})
                try:
                    self._send_bug_report_email(
                        'Lichternacht App – SMTP-Test',
                        'Diese Testmail bestätigt, dass der E-Mail-Versand der Lichternacht App funktioniert.'
                    )
                    return self._send_json(200, {'ok': True})
                except Exception:
                    return self._send_json(500, {'ok': False, 'error': 'Testmail konnte nicht gesendet werden'})
            return self._send_json(400, {'ok': False, 'error': 'Unbekannte Aktion'})

        if self.path == '/api/client-error':
            if not self._rate_limit('client-error', 10, 600):
                self._send_json(429, {"ok": False, "error": "rate_limited"})
                return
            if self.headers.get('Content-Type', '').split(';')[0].strip().lower() != 'application/json':
                self._send_json(400, {"ok": False, "error": "invalid_content_type"})
                return

            data = self._read_json()
            if not data or not isinstance(data, dict):
                self._send_json(400, {"ok": False, "error": "invalid_json"})
                return

            try:
                self._write_client_error_log(data)
                self._send_json(200, {"ok": True})
            except Exception as e:
                self._send_json(500, {"ok": False, "error": str(e)})
            return

        if self.path == '/api/bug-report':
            if self.headers.get('Content-Type', '').split(';')[0].strip().lower() != 'application/json':
                self._send_json(400, {"ok": False, "error": "invalid_content_type"})
                return

            data = self._read_json()
            if not data or not isinstance(data, dict):
                self._send_json(400, {"ok": False, "error": "invalid_json"})
                return

            text = str(data.get('text') or '').strip()
            if not text:
                self._send_json(400, {"ok": False, "error": "empty_text"})
                return
            if len(text) > 10_000:
                text = text[:10_000] + "\n\n[gekürzt]"

            location_link = None
            if data.get('location') is not None:
                try:
                    summary, location_link = self._feedback_location(data['location'])
                    text += summary
                except (ValueError, TypeError, OverflowError):
                    return self._send_json(400, {'ok': False, 'error': 'Ungültige Standortangaben'})

            bucket = 'bug-report'
            if self.headers.get('Authorization'):
                self._verify_admin_token()
                user = self._verified_firebase_user
                if not user:
                    return self._send_json(403, {"ok": False, "error": "invalid_auth"})
                bucket += '-user-' + str(user['localId'])
            if not self._rate_limit(bucket, 3, 600) or not self._rate_limit('bug-report-total', 60, 600):
                return self._send_json(429, {"ok": False, "error": "rate_limited"})

            try:
                content = self._feedback_html(text)
                if location_link:
                    content = content.replace('</body>', f'<p><a href="{html.escape(location_link, quote=True)}">Standort auf der Karte öffnen</a></p></body>')
                self._send_bug_report_email('Feedback Lichternacht App', text, content)
                self._send_json(200, {"ok": True})
            except Exception:
                self._send_json(500, {"ok": False, "error": "Feedback konnte nicht versendet werden"})
            return

        self.send_response(404)
        self.end_headers()

    def do_GET(self):
        parsed_path = urllib.parse.urlparse(self.path)
        if parsed_path.path == '/api/program-push/config':
            return self._program_push('config')
        if parsed_path.path == '/api/local-auth/session':
            if not LOCAL_AUTH_ENABLED:
                return self._send_json(404, {'ok': False})
            if not LOCAL_DATABASE_ENABLED:
                return self._send_json(503, {'ok': False, 'error': 'Lokale Datenbank erforderlich'})
            user = self._local_user()
            if not user:
                visitor = self._local_user(VISITOR_COOKIE)
                if visitor and visitor['isAnonymous']:
                    return self._auth_response(visitor, self._cookie_token(VISITOR_COOKIE))
            return self._auth_response(user)
        if parsed_path.path == '/api/local-backup':
            if not LOCAL_DATABASE_ENABLED:
                return self._send_json(404, {'ok': False})
            if not self._verify_admin_token():
                return self._send_json(403, {'ok': False, 'error': 'Zugriff verweigert'})
            try:
                return self._send_json(200, LocalDatabase(LOCAL_DATABASE_PATH).backup())
            except Exception:
                return self._send_json(503, {'ok': False, 'error': 'Sicherung fehlgeschlagen'})
        if parsed_path.path == '/api/local-admin':
            if not LOCAL_DATABASE_ENABLED:
                return self._send_json(404, {'ok': False})
            is_admin = self._verify_admin_token()
            if is_admin and self._verified_firebase_user:
                user = self._verified_firebase_user
                LocalDatabase(LOCAL_DATABASE_PATH).write('set', 'users', str(user['localId']), {'email': user.get('email', ''), 'uid': user['localId']}, True)
            return self._send_json(200, {'ok': True, 'isAdmin': is_admin})
        if parsed_path.path == '/api/impressions-sitemap.xml':
            rows = LocalDatabase(LOCAL_DATABASE_PATH).records('impressions') if LOCAL_DATABASE_ENABLED else []
            urls = ''.join('<url><loc>https://lichternacht-bechhofen.de/impressionen.html?year=' + row['id'] + '</loc></url>' for row in rows if re.fullmatch(r'20[0-9]{2}', row['id']) and row['data'].get('published') is True)
            content = ('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls + '</urlset>').encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/xml; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(content)))
            self.end_headers()
            self.wfile.write(content)
            return
        if parsed_path.path == '/api/impressions':
            if not LOCAL_DATABASE_ENABLED:
                return self._send_json(200, {'years': [], 'album': None})
            rows = LocalDatabase(LOCAL_DATABASE_PATH).records('impressions')
            visible = {row['id']: row['data'] for row in rows if row['data'].get('published') is True}
            year = (urllib.parse.parse_qs(parsed_path.query).get('year') or [''])[0]
            return self._send_json(200, {'years': sorted(visible, reverse=True), 'album': visible.get(year)})
        if parsed_path.path == '/api/local-data':
            if not LOCAL_DATABASE_ENABLED:
                return self._send_json(404, {'ok': False})
            try:
                params = urllib.parse.parse_qs(parsed_path.query)
                collection = (params.get('collection') or [''])[0]
                identifier = (params.get('id') or [None])[0]
                if collection == 'stationActivity':
                    report = (params.get('report') or [''])[0] == 'true'
                    if report and not self._verify_admin_token():
                        return self._send_json(403, {'ok': False, 'error': 'Zugriff verweigert'})
                    return self._send_json(200, {'ok': True, 'stations': LocalDatabase(LOCAL_DATABASE_PATH).activity_summary(report)})
                if collection:
                    public = {'stations', 'events', 'config', 'broadcast', 'globalConfig', 'stats'}
                    private = {'impressions', 'checkins', 'checkinDiagnostics', 'auditLogs', 'users', 'reports', 'globalAdmins', 'presence'}
                    if collection not in public | private:
                        return self._send_json(400, {'ok': False, 'error': 'Unbekannte Datensammlung'})
                    if collection == 'presence' and (params.get('count') or [''])[0] == 'true':
                        since = (params.get('since') or [''])[0]
                        count = LocalDatabase(LOCAL_DATABASE_PATH).active_presence_count(since)
                        return self._send_json(200, {'ok': True, 'count': count})
                    if collection in private:
                        is_admin = self._verify_admin_token()
                        user = self._verified_firebase_user
                        own_checkin = False
                        if collection == 'checkins' and user and identifier:
                            existing = LocalDatabase(LOCAL_DATABASE_PATH).records('checkins', identifier)
                            own_checkin = bool(existing and existing[0]['data'].get('ownerUid') == str(user['localId']))
                        if not is_admin and not own_checkin:
                            return self._send_json(403, {'ok': False, 'error': 'Zugriff verweigert'})
                    if collection == 'globalAdmins':
                        rows = [{'id': identifier, 'data': {'uid': identifier}}] if user and identifier == user['localId'] else []
                    else:
                        rows = LocalDatabase(LOCAL_DATABASE_PATH).records(collection, identifier)
                    return self._send_json(200, {'ok': True, 'records': rows})
                snapshot = LocalDatabase(LOCAL_DATABASE_PATH).read()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(json.dumps({'ok': True, 'appId': snapshot.get('appId'), 'stations': snapshot['stations'], 'events': snapshot['events'], 'config': snapshot['config']}).encode('utf-8'))
                return
            except Exception:
                return self._send_json(503, {'ok': False, 'error': 'Lokale Datenbank nicht verfügbar'})
        requested_path = urllib.parse.unquote(parsed_path.path)
        path_segments = [segment for segment in requested_path.split('/') if segment]
        protected_paths = {'logs', 'node_modules', 'scripts', 'server', 'tests'}
        protected_files = {
            '/server.py', '/deploy.sh', '/firebase.json', '/firestore.rules',
            '/package.json', '/package-lock.json', '/playwright.config.js', '/metrics_history.py',
            '/tailwind.config.js', '/server-htaccess', '/local_database.py', '/local_auth.py', '/program_push.py'
        }

        if (
            any(segment.startswith('.') for segment in path_segments)
            or (path_segments and path_segments[0] in protected_paths)
            or requested_path in protected_files
        ):
            self.send_error(404)
            return

        if parsed_path.path == '/api/email-settings':
            if not self._verify_admin_token():
                return self._send_json(403, {'ok': False, 'error': 'Admin-Anmeldung ungültig'})
            return self._send_json(200, self._email_settings_payload())
        if parsed_path.path == '/api/google-sheet':
            if not self._verify_admin_token():
                return self._send_json(401, {'error': 'Admin-Anmeldung ungültig'})
            params = urllib.parse.parse_qs(parsed_path.query)
            sheet_id = str((params.get('id') or [''])[0]).strip()
            sheet_name = str((params.get('sheet') or [''])[0]).strip()
            if not re.fullmatch(r'[A-Za-z0-9_-]{20,100}', sheet_id) or not sheet_name or len(sheet_name) > 80:
                return self._send_json(400, {'error': 'Google-Sheets-Link oder Tabellenblatt ungültig'})
            source_url = (
                'https://docs.google.com/spreadsheets/d/' + urllib.parse.quote(sheet_id, safe='') +
                '/gviz/tq?tqx=out:csv&sheet=' + urllib.parse.quote(sheet_name, safe='')
            )
            request = urllib.request.Request(source_url, headers={'User-Agent': 'Lichternacht-Sync/1.0'})
            try:
                with urllib.request.urlopen(request, timeout=15) as response:
                    csv_data = response.read(2_000_000)
            except (urllib.error.URLError, urllib.error.HTTPError):
                return self._send_json(502, {'error': 'Google Sheet nicht erreichbar. Bitte im Web veröffentlichen.'})
            if csv_data.lstrip().lower().startswith((b'<!doctype', b'<html')):
                return self._send_json(502, {'error': 'Google liefert keine Tabelle. Bitte das Sheet im Web veröffentlichen.'})
            self.send_response(200)
            self.send_header('Content-Type', 'text/csv; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(csv_data)
            return
        if parsed_path.path == '/api/system-metrics/history':
            if not self._verify_admin_token():
                return self._send_json(403, {'ok': False, 'error': 'Admin-Anmeldung erforderlich'})
            try:
                parameters = urllib.parse.parse_qs(parsed_path.query)
                start = float(parameters.get('start', [str((time.time() - WINDOW) * 1000)])[0]) / 1000
                samples = MetricsHistory(METRICS_HISTORY_PATH).read(start)
                return self._send_json(200, {'ok': True, 'start': start * 1000, 'end': (start + WINDOW) * 1000, 'intervalSeconds': 30, 'retentionDays': 30, 'samples': samples})
            except (ValueError, OverflowError):
                return self._send_json(400, {'ok': False, 'error': 'Ungültiger Zeitraum'})
            except Exception:
                return self._send_json(503, {'ok': False, 'error': 'Systemverlauf konnte nicht gelesen werden'})
        if self.path.split('?', 1)[0] == '/api/system-metrics':
            if not self._verify_admin_token():
                self._send_json(403, {"ok": False, "error": "Admin-Anmeldung ungültig"})
                return
            try:
                self._send_json(200, self._collect_system_metrics())
            except Exception:
                self._send_json(500, {"ok": False, "error": "Systemdaten konnten nicht gelesen werden"})
            return
        if self.path == '/api/health':
            self._send_json(200, {"ok": True})
            return
        return super().do_GET()

class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 128

if __name__ == '__main__':
    print(f"Server läuft auf http://{HOST}:{PORT}")
    print(f"Uploads werden in '{UPLOAD_DIR}/' gespeichert.")
    with ReusableTCPServer((HOST, PORT), CustomHandler) as httpd:
        recorder = None
        httpd.program_push = None
        if LOCAL_AUTH_ENABLED and LOCAL_DATABASE_ENABLED:
            try:
                httpd.program_push = configure_push(BASE_DIR, lambda: LocalDatabase(LOCAL_DATABASE_PATH).read())
                if httpd.program_push:
                    httpd.program_push.start()
            except Exception:
                print('Program Push: nicht verfügbar; Konfiguration und optionale Abhängigkeiten prüfen.', flush=True)
        import signal
        signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=httpd.shutdown, daemon=True).start())
        try:
            candidate = MetricsRecorder(MetricsHistory(METRICS_HISTORY_PATH))
            candidate.start()
            recorder = candidate
        except Exception:
            print('Systemverlauf: Aufzeichnung konnte nicht gestartet werden.', flush=True)
        try:
            httpd.serve_forever()
        finally:
            if httpd.program_push:
                httpd.program_push.stop()
            if recorder:
                recorder.stop()
