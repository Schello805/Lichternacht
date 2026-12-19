import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import test_local_database as db_tests
import test_local_api as api_tests


class ImpressionsTest(unittest.TestCase):
    def setUp(self):
        db_tests.LocalDatabaseTest.setUp(self)
        for name, value in [('LOCAL_DATABASE_ENABLED', True), ('LOCAL_DATABASE_PATH', str(self.path))]:
            setting = patch.object(api_tests.server, name, value)
            setting.start()
            self.addCleanup(setting.stop)
        self.album = {'text': '<b>Ein schöner Abend</b>', 'published': False, 'photos': [{'src': '/downloads/impressions/full.webp', 'thumb': '/downloads/impressions/small.webp', 'caption': 'Kerzen'}]}

    def handler(self, *args, **kwargs):
        return api_tests.LocalApiTest.handler(self, *args, **kwargs)

    def test_drafts_private_and_gallery_never_enters_core_snapshot(self):
        self.database.write('set', 'impressions', '2026', self.album)
        handler = self.handler('/api/impressions?year=2026')
        handler.do_GET()
        self.assertEqual(handler.responses, [(200, {'years': [], 'album': None})])
        self.assertNotIn('impressions', self.database.read())
        handler = self.handler('/api/local-data?collection=impressions')
        handler.do_GET()
        self.assertEqual(handler.responses[0][0], 403)
        self.database.write('set', 'impressions', '2026', {**self.album, 'published': True})
        handler = self.handler('/api/impressions?year=2026')
        handler.do_GET()
        self.assertEqual(handler.responses[0][1]['years'], ['2026'])
        self.assertEqual(handler.responses[0][1]['album']['text'], self.album['text'])
        self.database.write('delete', 'impressions', '2026')
        self.assertEqual(self.database.records('impressions'), [])

    def test_validation_and_visitor_cannot_write(self):
        for year, album in [('2026', {**self.album, 'published': 'true'}), ('bad', self.album), ('2026', {**self.album, 'text': 'a' * 12001}), ('2026', {**self.album, 'photos': self.album['photos'] * 61}), ('2026', {**self.album, 'photos': [{'src': 'javascript:alert(1)', 'thumb': '/downloads/impressions/a.webp'}]})]:
            with self.assertRaises(ValueError):
                self.database.write('set', 'impressions', year, album)
        handler = self.handler('/api/local-data', {'action': 'set', 'collection': 'impressions', 'id': '2026', 'data': self.album}, user='visitor')
        handler.do_POST()
        self.assertEqual(handler.responses[0][0], 403)
        self.assertEqual(self.database.records('impressions'), [])

    def test_upload_requires_admin_and_valid_webp(self):
        handler = self.handler('/api/impression-image')
        handler.do_POST()
        self.assertEqual(handler.responses[0][0], 403)
        folder = Path(self.directory.name) / 'uploads'
        folder.mkdir()
        with patch.object(api_tests.server, 'IMPRESSION_IMAGE_DIR', str(folder)):
            handler = self.handler('/api/impression-image', user='admin', admin=True)
            handler.headers = {'Content-Type': 'image/webp', 'Content-Length': '12'}
            handler.rfile = io.BytesIO(b'RIFF0000WEBP')
            handler.do_POST()
            self.assertEqual(handler.responses[0][0], 200)
            self.assertTrue(handler.responses[0][1]['url'].startswith('/downloads/impressions/'))
            self.assertEqual(len(list(folder.iterdir())), 1)

    def test_full_backup_restore_includes_album_and_impression_assets(self):
        self.database.write('set', 'impressions', '2026', self.album)
        backup = self.database.backup()
        source = Path(self.directory.name) / 'new.json'
        source.write_text(json.dumps(backup))
        target = Path(self.directory.name) / 'restored.sqlite3'
        db_tests.importer.import_backup(source, target)
        self.assertEqual(db_tests.LocalDatabase(target).records('impressions'), self.database.records('impressions'))
        root = Path(self.directory.name) / 'assets'
        db_tests.importer.restore_assets({'assets': [{'sourceUrl': '/downloads/impressions/full.webp', 'base64': 'UklGRjAwMDBXRUJQ'}]}, root)
        self.assertEqual((root / 'downloads/impressions/full.webp').read_bytes(), b'RIFF0000WEBP')
