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
        self.album['photos'].append({'kind': 'video', 'src': '/downloads/impressions/clip.mp4', 'thumb': '/downloads/impressions/small.webp', 'caption': 'Ein Video'})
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
        db_tests.importer.restore_assets({'assets': [{'sourceUrl': '/downloads/impressions/clip.mp4', 'base64': 'AAAAAGZ0eXA='}]}, root)
        self.assertEqual((root / 'downloads/impressions/clip.mp4').read_bytes(), b'\x00\x00\x00\x00ftyp')
        db_tests.importer.restore_assets({'assets': [{'sourceUrl': '/downloads/impressions/fallback.jpg', 'base64': '/9j//9k='}]}, root)
        self.assertEqual((root / 'downloads/impressions/fallback.jpg').read_bytes(), b'\xff\xd8\xff\xff\xd9')

    def test_jpeg_fallback_is_accepted_only_for_impression_uploads(self):
        folder = Path(self.directory.name) / 'jpeg'
        folder.mkdir()
        with patch.object(api_tests.server, 'IMPRESSION_IMAGE_DIR', str(folder)):
            for endpoint, content, status in [('/api/impression-image', b'\xff\xd8\xff\xff\xd9', 200), ('/api/impression-image', b'not a jpeg', 400), ('/api/impression-image', b'\xff\xd8\xff', 400), ('/api/station-image', b'\xff\xd8\xff\xff\xd9', 400), ('/api/event-image', b'\xff\xd8\xff\xff\xd9', 400)]:
                handler = self.handler(endpoint, user='admin', admin=True)
                handler.headers = {'Content-Type': 'image/jpeg', 'Content-Length': str(len(content))}
                handler.rfile = io.BytesIO(content)
                handler.do_POST()
                self.assertEqual(handler.responses[0][0], status)
                if status == 200:
                    self.assertTrue(handler.responses[0][1]['url'].endswith('.jpg'))
            self.assertEqual(len(list(folder.iterdir())), 1)

    def test_jpeg_gallery_paths_and_video_thumbnails_are_preserved(self):
        photos = [{'src': '/downloads/impressions/full.jpg', 'thumb': '/downloads/impressions/thumb.jpg', 'caption': 'Fallback'}, {'kind': 'video', 'src': '/downloads/impressions/video.mp4', 'thumb': '/downloads/impressions/video.jpg', 'caption': ''}]
        self.database.write('set', 'impressions', '2026', {**self.album, 'photos': photos})
        self.assertEqual(self.database.records('impressions')[0]['data']['photos'], photos)

    def test_video_schema_restricts_paths_and_kind(self):
        video = {'kind': 'video', 'src': '/downloads/impressions/clip.webm', 'thumb': '/downloads/impressions/thumb.webp', 'caption': 'Film'}
        self.database.write('set', 'impressions', '2026', {**self.album, 'photos': [video]})
        self.assertEqual(self.database.records('impressions')[0]['data']['photos'], [video])
        for invalid in [{**video, 'src': '/downloads/stations/clip.webm'}, {**video, 'src': '/downloads/impressions/clip.html'}, {**video, 'kind': 'image'}, {**video, 'thumb': video['src']}, {**video, 'kind': 'unknown'}]:
            with self.assertRaises(ValueError):
                self.database.write('set', 'impressions', '2026', {**self.album, 'photos': [invalid]})

    def test_text_format_is_preserved_and_restricted(self):
        self.database.write('set', 'impressions', '2026', {**self.album, 'textFormat': 'markdown'})
        self.database.write('set', 'impressions', '2026', {'published': True}, merge=True)
        self.assertEqual(self.database.records('impressions')[0]['data']['textFormat'], 'markdown')
        with self.assertRaises(ValueError):
            self.database.write('set', 'impressions', '2026', {**self.album, 'textFormat': 'html'})

    def test_visual_editor_nodes_are_validated_and_plain_text_is_derived(self):
        nodes = [{'tag': 'h2', 'children': [{'text': 'Rückblick'}]}, {'tag': 'p', 'children': [{'tag': 'strong', 'children': [{'tag': 'em', 'children': [{'text': 'Danke'}]}]}, {'tag': 'br', 'children': []}, {'text': '<script>nur Text</script>'}]}]
        self.database.write('set', 'impressions', '2026', {**self.album, 'textFormat': 'richtext', 'richText': nodes})
        album = self.database.records('impressions')[0]['data']
        self.assertEqual(album['richText'], nodes)
        self.assertEqual(album['text'], 'Rückblick\nDanke\n<script>nur Text</script>')
        self.database.write('set', 'impressions', '2026', {'published': True}, merge=True)
        self.assertEqual(self.database.records('impressions')[0]['data']['richText'], nodes)
        self.assertEqual(self.database.backup()['localDocuments']['impressions'][0]['data']['richText'], nodes)

    def test_visual_editor_rejects_html_attributes_scripts_and_excessive_documents(self):
        nested = {'text': 'Text'}
        for _ in range(18):
            nested = {'tag': 'strong', 'children': [nested]}
        for nodes in [None, [{'tag': 'script', 'children': []}], [{'tag': 'p', 'children': [], 'onclick': 'alert(1)'}], [{'tag': 'img', 'children': []}], [{'text': 'x' * 12001}], [{'text': ''}] * 4001, [nested]]:
            with self.assertRaises(ValueError):
                self.database.write('set', 'impressions', '2026', {**self.album, 'textFormat': 'richtext', 'richText': nodes})

    def test_links_keep_formatted_text_and_survive_save_backup_and_restore(self):
        for href in ['https://example.com/archiv?jahr=2026#fotos', 'http://example.com/', 'mailto:info@example.com']:
            nodes = [{'tag': 'a', 'href': href, 'children': [{'tag': 'strong', 'children': [{'text': 'Mehr erfahren'}]}]}]
            self.database.write('set', 'impressions', '2026', {**self.album, 'textFormat': 'richtext', 'richText': nodes})
            self.assertEqual(self.database.records('impressions')[0]['data']['richText'], nodes)
            self.assertEqual(self.database.records('impressions')[0]['data']['text'], 'Mehr erfahren')
        backup = self.database.backup()
        source = Path(self.directory.name) / 'links.json'
        source.write_text(json.dumps(backup))
        target = Path(self.directory.name) / 'links.sqlite3'
        db_tests.importer.import_backup(source, target)
        self.assertEqual(db_tests.LocalDatabase(target).records('impressions'), self.database.records('impressions'))

    def test_links_reject_unsafe_urls_nested_anchors_and_extra_attributes(self):
        for href in ['javascript:alert(1)', 'data:text/html,test', 'file:///etc/passwd', '/relative', 'https://user:secret@example.com', 'https://example.com\\evil', 'https://example.com/\npath', 'https://example.com:99999', 'mailto:info@example.com?subject=Header', 'a' * 2049]:
            with self.assertRaises(ValueError):
                self.database.write('set', 'impressions', '2026', {**self.album, 'textFormat': 'richtext', 'richText': [{'tag': 'a', 'href': href, 'children': [{'text': 'Text'}]}]})
        anchor = {'tag': 'a', 'href': 'https://example.com/', 'children': [{'text': 'Text'}]}
        for nodes in [[{**anchor, 'onclick': 'alert(1)'}], [{**anchor, 'children': [anchor]}], [{'tag': 'a', 'children': []}]]:
            with self.assertRaises(ValueError):
                self.database.write('set', 'impressions', '2026', {**self.album, 'textFormat': 'richtext', 'richText': nodes})

    def test_visitors_cannot_read_drafts_modify_delete_or_batch_write_albums(self):
        self.database.write('set', 'impressions', '2026', self.album)
        for user in [None, 'visitor']:
            handler = self.handler('/api/local-data?collection=impressions&id=2026', user=user)
            handler.do_GET()
            self.assertEqual(handler.responses[0][0], 403)
            for payload in [{'action': 'set', 'collection': 'impressions', 'id': '2026', 'data': {**self.album, 'published': True}}, {'action': 'delete', 'collection': 'impressions', 'id': '2026'}, {'operations': [{'action': 'delete', 'collection': 'impressions', 'id': '2026'}]}]:
                handler = self.handler('/api/local-data', payload, user=user)
                handler.do_POST()
                self.assertEqual(handler.responses[0][0], 403)
        self.assertEqual(self.database.records('impressions')[0]['data'], self.album)

    def test_video_upload_checks_admin_size_type_and_container(self):
        handler = self.handler('/api/impression-video')
        handler.do_POST()
        self.assertEqual(handler.responses[0][0], 403)
        folder = Path(self.directory.name) / 'videos'
        folder.mkdir()
        with patch.object(api_tests.server, 'IMPRESSION_IMAGE_DIR', str(folder)):
            for content_type, content, length, expected in [('video/mp4', b'\x00\x00\x00\x10ftypisom', 12, 200), ('video/webm', b'\x1aE\xdf\xa3test', 8, 200), ('text/html', b'<html>', 6, 400), ('video/mp4', b'not video', 9, 400), ('video/mp4', b'', 50 * 1024 * 1024 + 1, 400), ('video/mp4', b'', 'bad', 400), ('video/webm', b'\x1aE\xdf\xa3', 8, 400)]:
                handler = self.handler('/api/impression-video', user='admin', admin=True)
                handler.headers = {'Content-Type': content_type, 'Content-Length': str(length)}
                handler.rfile = io.BytesIO(content)
                handler.do_POST()
                self.assertEqual(handler.responses[0][0], expected)
            self.assertEqual(len(list(folder.iterdir())), 2)

    def test_sitemap_only_lists_published_years(self):
        self.database.write('set', 'impressions', '2026', {**self.album, 'published': True})
        self.database.write('set', 'impressions', '2025', self.album)
        handler = self.handler('/api/impressions-sitemap.xml')
        handler.wfile = io.BytesIO()
        handler.send_response = lambda status: self.assertEqual(status, 200)
        handler.send_header = lambda *args: None
        handler.end_headers = lambda: None
        handler.do_GET()
        xml = handler.wfile.getvalue().decode()
        self.assertIn('impressionen.html?year=2026', xml)
        self.assertNotIn('2025', xml)
