import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from mister import import_games as stock, launcher, mini_assets, mini_usb, nes_database as db, nes_library, nes_pal


class NesDatabase(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.lib = Path(temp.name)
        self.stock = 'CLV-P-NAAAE'
        self.extra = 'CLV-P-NXCOE'
        self.rom = b'NES\x1a\x01' + bytes(11 + 16384)
        self.pdf = self.extra + '-en-123456abcdef.pdf'
        self.menu = {'catalogue': [
            dict(code=self.stock, name='Super Mario Bros.'),
            dict(code=self.extra, name='Contra', europeanCover=True, palBooklets={'en': self.pdf}),
        ], 'sprites': {'test': 1}}
        folder = self.lib / 'web/mini/nes'
        folder.mkdir(parents=True)
        (folder / 'menu.json').write_text(json.dumps(self.menu))
        (self.lib / 'nes.json').write_text(json.dumps({self.stock: {
            'file': self.stock + ' - Super Mario Bros.nes', 'sha256': 'unused'}}))
        regions = {r: dict(label=r, sha256=stock.sha(self.rom)) for r in ['us', 'eu']}
        (self.lib / nes_pal.COLLECTION).write_text(json.dumps({'games': {self.extra: regions}}))
        self.raw = db.build(self.menu, self.lib)
        self.games = db.decode(self.raw)

    def test_paths_and_language(self):
        self.assertTrue(all(g['hidden'] is False for g in self.games.values()))
        self.assertTrue(self.games[self.stock]['rom'].endswith('/world.nes'))
        game = self.games[self.extra]
        self.assertTrue(game['rom'].endswith('-us.nes'))
        self.assertTrue(game['eu']['rom'].endswith('-eu.nes'))
        self.assertTrue(game['thumbnail'].endswith('_small.png'))
        self.assertTrue(game['eu']['cover'].endswith('-eu.png'))
        self.assertEqual(game['eu']['manuals']['en'], db.MANUAL + self.pdf)

    async def test_usb_menu_refresh_and_legacy_console(self):
        server = mini_assets.Assets(lambda: 'nes', self.lib)
        url = mini_assets.PREFIX + 'nes/menu.json'
        with patch.object(mini_usb, 'session', return_value=('1', 2)), \
                patch.object(mini_usb, 'transfer', return_value=self.raw) as usb:
            status, headers, body = await server.request(url, {})
            self.assertEqual(status, 200)
            self.assertEqual(dict(headers)['Content-Type'], 'application/json')
            self.assertNotIn(b'/var/', body)
            self.assertEqual(json.loads(body)['catalogue'][1]['palBooklets'], {'en': self.pdf})
            usb.return_value = self.raw.replace(b'"hidden": false', b'"hidden": true', 1)
            menu = json.loads((await server.request(url, {}))[2])
            self.assertEqual([g['code'] for g in menu['catalogue']], [self.extra])
            self.assertEqual(menu['sprites'], self.menu['sprites'])
            usb.return_value = b'missing'
            self.assertEqual(json.loads((await server.request(url, {}))[2]), self.menu)
            usb.return_value = b'{}'
            self.assertEqual((await server.request(url, {}))[0], 503)

    def test_launch_checks_hidden_and_untrusted_paths(self):
        with patch.object(mini_usb, 'session', return_value=('1', 2)), \
                patch.object(db, 'read', return_value=self.games), \
                patch.object(mini_usb, 'transfer', return_value=self.rom) as usb:
            def launch():
                return mini_usb.read_game('nes', self.extra, True, self.lib, use_database=True)
            self.assertEqual(launch(), self.rom)
            self.assertIn('-eu.nes', usb.call_args.args[1])
            game = self.games[self.extra]
            game['hidden'] = True
            with self.assertRaises(ValueError):
                launch()
            game['hidden'] = False
            game['eu']['rom'] = '/etc/passwd'
            with self.assertRaises(ValueError):
                launch()
            game['cover'] = '../../bad.png'
            with self.assertRaises(ValueError):
                mini_assets.read_covers('nes', {'nes/covers/' + self.extra + '.png': ''}, self.games)
            usb.assert_called_once()

    def test_invalid_flags_and_duplicates(self):
        for raw in (self.raw.replace(b'false', b'"false"'),
                    self.raw.replace(self.extra.encode(), self.stock.encode())):
            with self.assertRaises(ValueError):
                db.decode(raw)


class IndependentCatalogue(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.lib = Path(temp.name)
        self.addCleanup(nes_library.bind, self.lib, None)
        self.code = 'CLV-P-N0001'
        self.rom = b'NES\x1a\x01' + bytes(11 + 16384)
        self.game = dict(code=self.code, name='New Game', rom='test.nes', cover='box.png',
                         manual='https://example.org/new.pdf', hidden=False, players=2,
                         eu=dict(name='European Title', rom='pal.nes', cover='pal.png',
                                 manuals={'de': 'https://example.org/de.pdf'}))

    def raw(self):
        return json.dumps(dict(version=2, games=[self.game])).encode()

    def test_only_fully_verified_covers_can_be_reused_after_power_off(self):
        def pack_id():
            return mini_assets.cover_pack_id(db.decode(self.raw()))

        self.game['coverSha256'] = stock.sha(b'box')
        self.assertNotEqual(pack_id(), pack_id())
        self.game['eu']['coverSha256'] = stock.sha(b'pal')
        original = pack_id()
        self.game['name'] = 'Renamed'
        self.assertEqual(original, pack_id())
        self.game['eu']['coverSha256'] = stock.sha(b'replacement')
        self.assertNotEqual(original, pack_id())
        self.game['thumbnail'] = 'preview.png'
        self.assertNotEqual(pack_id(), pack_id())

    async def test_cover_pack_is_complete_and_bound_to_the_usb_catalogue(self):
        from email.parser import BytesParser
        layout = self.lib / 'web/mini/nes/layout.json'
        layout.parent.mkdir(parents=True)
        layout.write_text('{}')
        server = mini_assets.Assets(lambda: 'nes', self.lib)
        url = mini_assets.PREFIX + 'nes/'
        images = {key: b'PNG\r\n' + key.encode() for key in db.decode(self.raw()).covers}

        async def pack_url():
            status, _, data = await server.request(url + 'menu.json', {})
            self.assertEqual(status, 200)
            return url + 'covers/' + json.loads(data)['coverPack']

        with patch.object(mini_usb, 'session', return_value=('1', 2)) as session, \
                patch.object(mini_usb, 'transfer', return_value=self.raw()) as usb, \
                patch.object(mini_assets, 'library_covers', return_value=images) as read:
            target = await pack_url()
            status, headers, body = await server.request(target, {})
            self.assertEqual(status, 200)
            self.assertIn('no-store', dict(headers)['Cache-Control'])
            mime = dict(headers)['Content-Type']
            message = BytesParser().parsebytes(f'Content-Type: {mime}\r\n\r\n'.encode() + body)
            files = {part.get_param('name', header='Content-Disposition'): part.get_payload(decode=True)
                     for part in message.get_payload()}
            self.assertEqual(files, {path.removeprefix('nes/'): data for path, data in images.items()})
            self.assertEqual(target, await pack_url())
            self.assertEqual((await server.request(url + 'covers/' + self.code + '.png', {}))[0], 200)
            self.game['cover'] = 'updated.png'
            usb.return_value = self.raw()
            updated = await pack_url()
            self.assertNotEqual(updated, target)
            self.assertEqual((await server.request(target, {}))[0], 404)
            session.return_value = ('3', 4)
            self.assertEqual((await server.request(updated, {}))[0], 404)
            self.assertNotEqual(updated, await pack_url())
            read.assert_called_once()

    async def test_no_local_catalogue_or_manifests(self):
        import io
        import tarfile
        layout = self.lib / 'web/mini/nes/layout.json'
        layout.parent.mkdir(parents=True)
        layout.write_text('{"sprites":{}}')
        server = mini_assets.Assets(lambda: 'nes', self.lib)
        image = b'\x89PNG\r\n\x1a\n'
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode='w') as bundle:
            for name in ['box.png', 'pal.png']:
                item = tarfile.TarInfo('var/lib/classic-mini/nes/' + name)
                item.size = len(image)
                bundle.addfile(item, io.BytesIO(image))
        with patch.object(mini_usb, 'session', return_value=('1', 2)), \
                patch.object(mini_usb, 'transfer', return_value=self.raw()) as usb:
            url = mini_assets.PREFIX + 'nes/'
            status, _, data = await server.request(url + 'menu.json', {})
            self.assertEqual(status, 200)
            card, = json.loads(data)['catalogue']
            self.assertNotIn('rom', card)
            self.assertEqual(card['europeanName'], 'European Title')
            self.assertEqual(card['manual'], self.game['manual'])
            self.assertEqual(card['europeanManuals'], self.game['eu']['manuals'])
            usb.return_value = buf.getvalue()
            for key in ['covers/' + self.code, 'covers/' + self.code + '_small', 'covers-eu/' + self.code]:
                self.assertEqual((await server.request(url + key + '.png', {}))[2], image)
            for region, expected in [('us', 'test.nes'), ('eu', 'pal.nes')]:
                nes_pal.select(region, self.lib)
                pal = nes_pal.enabled(self.code, self.lib)
                self.assertEqual(pal, region == 'eu')
                path = launcher.resolve('nes', self.code, lib=self.lib)
                self.assertIn('PAL' if pal else 'NTSC', launcher.mgl_for(path, 'rgb', self.lib))
                usb.side_effect = [self.raw(), self.rom]
                self.assertEqual(mini_usb.read_game('nes', self.code, pal, self.lib, use_database=True), self.rom)
                self.assertIn('/nes/' + expected, usb.call_args.args[1])
            self.game['hidden'] = True
            usb.side_effect = [self.raw()]
            with self.assertRaises(ValueError):
                mini_usb.read_game('nes', self.code, True, self.lib, use_database=True)
        server.clear()
        self.assertIsNone(nes_library.current(self.lib))

    def test_bad_paths_do_not_reach_usb(self):
        for field, value in [('rom', 'z.nes;reboot'), ('cover', '../test.png'), ('file', 'other.nes'),
                             ('manual', 'file:///etc/passwd'), ('romSha256', 'not-a-digest')]:
            with self.subTest(field=field), patch.dict(self.game, {field: value}), self.assertRaises(ValueError):
                db.decode(self.raw())

    async def test_famicom_catalogue_separates_disks_and_cartridges(self):
        layout = self.lib / 'web/mini/famicom/layout.json'
        layout.parent.mkdir(parents=True)
        layout.write_text('{"sprites":{}}')
        disk = dict(code='CLV-P-HXCBJ', name='Disk', hidden=False, rom='disk.fds',
                    cover='disk.png', manual='/classic-mini/mini/manuals/disk.pdf')
        cart = dict(disk, code='CLV-P-HXCAJ', name='Cartridge', rom='cart.nes')
        raw = json.dumps(dict(version=2, games=[disk, cart])).encode()
        with self.assertRaises(ValueError):
            db.decode(raw, 'nes')
        server = mini_assets.Assets(lambda: 'famicom', self.lib)
        side = (b'\x01*NINTENDO-HVC*'.ljust(56, b'\x00') + b'\x02\x01\x03' + bytes(15) + b'\x04').ljust(65500, b'\0')
        with patch.object(mini_usb, 'session', return_value=('1', 2)), \
                patch.object(mini_usb, 'transfer', return_value=raw) as usb:
            status, _, data = await server.request(mini_assets.PREFIX + 'famicom/menu.json', {})
            self.assertEqual(status, 200)
            self.assertEqual([g['disk'] for g in json.loads(data)['catalogue']], [True, False])
            self.assertIsNone(nes_library.current(self.lib, 'nes'))
            for card, content in [(cart, self.rom), (disk, side * 2)]:
                usb.side_effect = [raw, content]
                self.assertEqual(mini_usb.read_game('famicom', card['code'], False, self.lib,
                                                    use_database=True), content)
                self.assertIn('/var/lib/classic-mini/famicom/' + card['rom'], usb.call_args.args[1])
            with self.assertRaises(ValueError):
                mini_usb.disk_image(side + bytes(65500))
            disk['rom'] = '/var/lib/classic-mini/nes/bad.nes'
            with self.assertRaises(ValueError):
                db.decode(json.dumps(dict(version=2, games=[disk])).encode(), 'famicom')
