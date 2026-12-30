import asyncio
import io
import json
from pathlib import Path
import sys
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

if sys.platform == 'win32':
    sys.modules.setdefault('fcntl', Mock())

from mister import import_games as stock, launcher, migrate_mini, mini_assets, mini_usb, nes_pal


class PhysicalMedia(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.code = 'CLV-P-NAAUE'
        self.path = self.root / 'nes' / (self.code + ' - Ice Climber.nes')
        self.data = b'NES\x1a\x01' + bytes(11 + 16384)
        self.item = dict(file=self.path.name, sha256=stock.sha(self.data))
        (self.root / 'nes.json').write_text(json.dumps({self.code: self.item}))

    def test_reads_only_the_requested_game_and_never_uses_local_copy(self):
        with patch.object(mini_usb, 'transfer', return_value=self.data) as read:
            self.assertEqual(mini_usb.read_game('nes', self.code, False, self.root), self.data)
            self.assertIn(f'/{self.code}/{self.code}.nes', read.call_args.args[1])
            with self.assertRaises(ValueError):
                mini_usb.read_game('famicom', self.code, False, self.root)
            read.assert_called_once()
            read.return_value = self.data[:-1] + b'x'
            with self.assertRaisesRegex(ValueError, 'Unexpected image'):
                mini_usb.read_game('nes', self.code, False, self.root)
            read.side_effect = OSError('unplugged')
            self.path.parent.mkdir()
            self.path.write_bytes(self.data)
            with self.assertRaises(OSError):
                mini_usb.read_game('nes', self.code, False, self.root)

    def test_write_never_starts_in_a_replacement_namespace(self):
        with patch.object(mini_usb, 'session', return_value=('42', 123)), \
                patch.object(mini_usb.subprocess, 'check_output') as start:
            with self.assertRaises(RuntimeError):
                mini_usb.transfer('nes', 'cat', b'new settings', owner=('12', 111))
            start.assert_not_called()

    def test_reconnect_invalidates_a_transfer(self):
        with patch.object(mini_usb, 'session', side_effect=[('1', 2), ('3', 4)]), \
                patch.object(mini_usb.subprocess, 'check_output', return_value=self.data) as read:
            with self.assertRaisesRegex(RuntimeError, 'reconnected'):
                mini_usb.transfer('nes', 'cat game')
            self.assertIn('= dp-nes;', read.call_args.args[0][-1])

    def test_collection_selects_usb_files_and_separate_pal_slots(self):
        code = 'CLV-P-NXCOE'
        usa = dict(label='Contra (USA)', sha256=stock.sha(self.data))
        pal = dict(label='Probotector (Europe)', sha256=stock.sha(self.data))
        games = {code: {'us': usa, 'eu': pal}, 'CLV-P-NXMFE': {'us': usa}}
        with self.assertRaises(ValueError):
            launcher.resolve('nes', code, lib=self.root)
        (self.root / nes_pal.COLLECTION).write_text(json.dumps(dict(games=games)))
        self.assertIn('Contra (USA)', launcher.resolve('nes', code, lib=self.root).name)
        (self.root / nes_pal.REGION).write_text('eu')
        self.assertTrue(nes_pal.enabled(code, self.root))
        self.assertFalse(nes_pal.enabled('CLV-P-NXMFE', self.root))
        self.assertIn('Probotector (Europe)', launcher.resolve('nes', code, lib=self.root).name)
        with patch.object(mini_usb, 'transfer', return_value=self.data) as read:
            mini_usb.read_game('nes', code, True, self.root)
            self.assertIn('/nes/' + code + '-eu.nes', read.call_args.args[1])
        for folder, suffix in [('covers', ''), ('covers-eu', '-eu')]:
            path = mini_assets.cover_source('nes', f'nes/{folder}/{code}.png')
            self.assertEqual(path, f'/var/lib/classic-mini/nes/{code}{suffix}.png')
        with self.assertRaises(ValueError):
            launcher.resolve('famicom', code, lib=self.root)
        with self.assertRaises(ValueError):
            mini_assets.cover_source('nes', 'nes/covers/../' + code + '.png')

    def test_dendy_uses_the_same_usb_games_and_preserves_japanese_filters(self):
        codes = ('CLV-P-HAAAJ', 'CLV-P-HAANJ')
        games = {code: dict(file=f'{code} - Test.{ext}', sha256='unused')
                 for code, ext in zip(codes, ('nes', 'fds'))}
        (self.root / 'famicom.json').write_text(json.dumps(games))
        (self.root / 'boot0.rom').write_bytes(bytes(8192))
        (self.root / nes_pal.REGION).write_text('eu')
        paths = [launcher.resolve('famicom', code, self.root, self.root) for code in codes]
        self.assertEqual(paths[0], mini_usb.RAM / 'famicom' / launcher.WORLD)
        self.assertEqual(paths[1], mini_usb.FDS_VIEW / games[codes[1]]['file'])
        jp = [launcher.mgl_for(paths[0], mode, self.root) for mode in ('rf', 'rgb')]
        nes_pal.select('dendy', self.root, 'famicom')
        for code, path in zip(codes, paths):
            self.assertEqual(launcher.resolve('famicom', code, self.root, self.root), path)
            xml = launcher.mgl_for(path, 'av', self.root)
            self.assertIn('"System Type" value="Dendy"', xml)
            self.assertIn('"Analog H-Position" value="+7"', xml)
            self.assertIn('"Palette" value="NES Classic"', xml)
            self.assertIn('"Overscan" value="Normal"', xml)
            self.assertIn('"Savestates to SDCard" value="On"', xml)
            self.assertEqual('Disk Swap' in xml, path.suffix == '.fds')
            self.assertNotIn(' Filter"', xml)
        nes = launcher.mgl_for(mini_usb.RAM / 'nes' / launcher.WORLD, 'rgb', self.root)
        self.assertIn('"System Type" value="NTSC"', nes)
        nes_pal.select('jp', self.root, 'famicom')
        self.assertEqual([launcher.mgl_for(paths[0], mode, self.root) for mode in ('rf', 'rgb')], jp)

    def test_famicom_disk_and_matching_copies_only(self):
        side = (b'\x01*NINTENDO-HVC*'.ljust(56, b'\0') + b'XX\x02\x00XX').ljust(65536, b'\0')
        files = {name: side * 2 if name.endswith('.qd') else self.data
                 for name in stock.sources('famicom')}
        stock.install(files, self.root, model='famicom')
        code = 'CLV-P-HAANJ'
        with patch.object(mini_usb, 'transfer', return_value=side * 2) as read:
            data = mini_usb.read_game('famicom', code, False, self.root)
            self.assertEqual(len(data), 131000)
            self.assertIn('/CLV-P-HAANJ.qd', read.call_args.args[1])
        games = self.root / 'games'
        name, _, _ = mini_usb.entry('famicom', code, False, self.root)
        path = games / 'Famicom' / name
        path.parent.mkdir(parents=True)
        path.write_bytes(data)
        (path.parent / 'unrelated.fds').write_bytes(data)
        (self.root / 'assets-famicom.json').write_text('{}')
        sums = (mini_usb.WORLD_SHA + '  world.nes\n').encode()
        with patch.object(stock, 'read_console', return_value=files), \
                patch.object(mini_usb, 'transfer', return_value=sums), \
                patch.object(mini_assets, 'read_covers'):
            copies = migrate_mini.verified_copies('famicom', self.root, games)
            self.assertEqual(copies, {path: stock.sha(data)})
            path.write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'Unexpected local copy'):
                migrate_mini.verified_copies('famicom', self.root, games)

    def test_fds_view_is_temporary_and_never_written_to(self):
        ram = self.root / 'ram'
        view = self.root / 'USB/famicom'
        path = view / 'CLV-P-HABQJ - Akumajou Dracula.fds'
        source = ram / 'famicom' / path.name
        with patch.object(mini_usb, 'RAM', ram), patch.object(mini_usb, 'FDS_VIEW', view), \
                patch.object(mini_usb.subprocess, 'run') as command, \
                patch.object(Path, 'samefile', side_effect=[True, True]):
            with self.assertRaises(asyncio.CancelledError):
                with mini_usb.staged(path, b'disk'):
                    self.assertEqual(source.read_bytes(), b'disk')
                    self.assertFalse(path.exists())
                    raise asyncio.CancelledError
            self.assertFalse(source.exists())
            self.assertEqual([c.args[0] for c in command.call_args_list], [
                ['mount', '--bind', str(source.parent), str(view)],
                ['umount', '-l', str(view)],
            ])
        with patch.object(mini_usb, 'RAM', ram), patch.object(mini_usb, 'FDS_VIEW', view), \
                patch.object(mini_usb.subprocess, 'run', side_effect=OSError) as command:
            with self.assertRaises(OSError), mini_usb.staged(path, b'disk'):
                self.fail('Should not launch if mounting failed')
            self.assertFalse(source.exists())
            self.assertFalse(path.exists())
            path.write_bytes(b'other')
            with self.assertRaises(OSError), mini_usb.staged(path, b'disk'):
                self.fail('Should not obscure files')
            self.assertEqual(path.read_bytes(), b'other')
            command.assert_called_once()

    async def test_rom_exists_only_while_loading_even_on_failure_or_cancel(self):
        with patch.object(mini_usb, 'read_game', return_value=self.data) as read, \
                patch.object(launcher, 'resolve', return_value=self.path):
            for failure in (None, OSError, asyncio.CancelledError):
                async def load(path, point, display):
                    self.assertEqual(path.read_bytes(), self.data)
                    if failure:
                        raise failure()
                service = launcher.Launcher(self.root / 'guard', lambda: False, Mock())
                service.pending = self.code
                with patch.object(launcher, 'load_game', load):
                    if failure:
                        with self.assertRaises(failure):
                            await service.load(self.path, None, 'rgb')
                    else:
                        await service.load(self.path, None, 'rgb')
                self.assertFalse(self.path.exists())
            self.assertEqual(read.call_count, 3)

    async def test_no_launch_after_disconnect(self):
        service = launcher.Launcher(self.root / 'guard', lambda: True, Mock())
        service.pending = self.code
        with patch.object(mini_usb, 'read_game', return_value=self.data), \
                patch.object(launcher, 'resolve', return_value=self.path), \
                patch.object(launcher, 'load_game') as run:
            with self.assertRaises(RuntimeError):
                await service.load(self.path, None, 'rgb')
            run.assert_not_called()
            self.assertFalse(self.path.exists())

    async def test_concurrent_covers_share_one_read_per_usb_session(self):
        current = Mock(return_value='nes')
        server = mini_assets.Assets(current, self.root)
        path = 'nes/covers/' + self.code + '.png'
        url = mini_assets.PREFIX + path
        (self.root / 'assets-nes.json').write_text(json.dumps({path: stock.sha(b'png')}))
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode='w') as bundle:
            item = tarfile.TarInfo(mini_assets.cover_source('nes', path).lstrip('/'))
            item.size = 3
            bundle.addfile(item, io.BytesIO(b'png'))
        with patch.object(mini_usb, 'session', return_value=('1', 2)) as session, \
                patch.object(mini_usb, 'transfer', return_value=archive.getvalue()) as read:
            self.assertIsNone(await server.request('/classic-mini/ws', {}))
            for bad in ('manuals/file.pdf', 'nes/covers/../x.png', 'famicom/covers/foo.png'):
                self.assertEqual((await server.request(mini_assets.PREFIX + bad, {}))[0], 404)
            read.assert_not_called()
            replies = await asyncio.gather(*(server.request(url, {}) for _ in range(10)))
            self.assertTrue(all(status == 200 and data == b'png' for status, _, data in replies))
            read.assert_called_once()
            current.return_value = 'off'
            self.assertEqual((await server.request(url, {}))[0], 404)
            current.return_value = 'nes'
            session.return_value = ('3', 4)
            read.return_value = archive.getvalue().replace(b'png' + bytes(509), b'bad' + bytes(509))
            self.assertEqual((await server.request(url, {}))[0], 503)
            self.assertEqual(read.call_count, 2)
