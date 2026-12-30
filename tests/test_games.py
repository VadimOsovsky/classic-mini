import asyncio
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
import zipfile

from mister import import_games, launcher, nes_pal


def disk_side():
    # A single tiny synthetic file. CRC bytes must never leak into the FDS data.
    tag = b'\x01*NINTENDO-HVC*'.ljust(56, b'\0')
    header = b'\x03' + bytes(12) + b'\x03\0\0'
    return tag, b'\x02\x01', header, b'\x04abc'


def cart():
    return b'NES\x1a\x02\x01\x03' + bytes(9) + b'a' * 40960


class Conversion(unittest.TestCase):
    def test_nes_without_pad_still_requires_nes_board(self):
        mini = Mock(SSH=['ssh'])
        mini.STATE.read_text.return_value = '42 connecting\n'
        mini.STATE.with_name.return_value.read_text.return_value = '43'
        with patch.dict(sys.modules, classic_mini=mini), \
                patch.object(import_games.subprocess, 'check_output', side_effect=OSError) as run:
            with self.assertRaises(OSError):
                import_games.read_console('nes')
            command = run.call_args.args[0][-1]
            self.assertIn('test "$(cat /etc/clover/boardtype)" = dp-nes;', command)
            self.assertEqual(command.count('.nes'), 30)
            mini.STATE.read_text.return_value = '42 famicom\n'
            with self.assertRaises(RuntimeError):
                import_games.read_console('nes')
            run.assert_called_once()

    def test_strip_only_disk_block_checksums(self):
        blocks = disk_side()
        side = b''.join(block + b'XX' for block in blocks).ljust(65536, b'\0')
        expected = b''.join(blocks).ljust(65500, b'\0')
        self.assertEqual(import_games.qd_to_fds(side * 2), expected * 2)
        for bad in (side, side * 2 + b'!', side + side[:-1] + b'!', b'\0' + side[1:] + side):
            with self.assertRaises(ValueError):
                import_games.qd_to_fds(bad)

    def test_excitebike_container_preserves_entire_payload(self):
        data = cart()
        wrapper = bytearray(48)
        wrapper[8:12] = (48).to_bytes(4, 'little')
        wrapper[12:16] = (41024).to_bytes(4, 'little')
        for region in (b'WUP-FAGJ', b'WUP-FAGE'):
            wrapper[32:40] = region
            wrapped = wrapper + b'NES\0' + data[4:] + bytes(48)
            self.assertEqual(import_games.cartridge(wrapped), data)
        self.assertEqual(import_games.cartridge(data), data)
        with self.assertRaises(ValueError):
            import_games.cartridge(wrapped[:-1])
        with self.assertRaises(ValueError):
            import_games.cartridge(data[:-1])

    def test_complete_install_no_overwrite(self):
        with TemporaryDirectory() as temp:
            lib, root = Path(temp) / 'lib', Path(temp) / 'games'
            side = b''.join(block + b'XX' for block in disk_side()).ljust(65536, b'\0')
            files = {name: side * 2 if name.endswith('.qd') else cart()
                     for name in import_games.sources('famicom')}
            import_games.install(files, root, lib)
            import_games.install(files, root, lib)
            self.assertEqual(len(list(root.rglob('*.nes'))), 26)
            self.assertEqual(len(list(root.rglob('*.fds'))), 4)
            a = next(root.rglob('*.nes'))
            a.write_bytes(b'changed')
            with self.assertRaises(FileExistsError):
                import_games.install(files, root, lib)
            self.assertEqual(a.read_bytes(), b'changed')

    def test_nes_catalogue_launch_paths_and_isolation(self):
        with TemporaryDirectory() as temp:
            lib, games = Path(temp) / 'lib', Path(temp) / 'games'
            root = games / 'Classic Mini'
            files = {name: cart() for name in import_games.sources('nes')}
            with self.assertRaises(ValueError):
                import_games.install(files, root, lib)
            with self.assertRaises(ValueError):
                import_games.install({**files, 'CLV-P-HAANJ.qd': b''}, root, lib, model='nes')
            self.assertFalse(root.exists())
            import_games.install(files, root, lib, model='nes')
            import_games.install(files, root, lib, model='nes')
            self.assertEqual(len(list((root / 'NES').glob('*.nes'))), 30)
            self.assertFalse((lib / 'famicom.json').exists())
            entries = json.loads((lib / 'nes.json').read_text())
            self.assertEqual({e['source'] for e in entries.values()}, set(files))
            for code, entry in entries.items():
                path = root / 'NES' / entry['file']
                self.assertEqual(path.read_bytes(), files[entry['source']])
                if code != 'CLV-P-NAAAE':
                    self.assertEqual(launcher.resolve('nes', code, games, lib), path)


class PalCatalogue(unittest.TestCase):
    def test_prepare_and_launch(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            games = root / 'games'
            dest = games / 'Classic Mini'
            files = {name: cart() for name in import_games.sources('nes')}
            import_games.install(files, dest, dest, model='nes')
            data = bytearray(cart())
            data[7], data[12] = 8, 1
            for title in nes_pal.EUROPE.values():
                with zipfile.ZipFile(root / (title + '.zip'), 'w') as archive:
                    archive.writestr(title + '.nes', data)
            nes_pal.prepare(root, dest)
            nes_pal.prepare(root, dest)
            self.assertEqual(nes_pal.region(dest), 'us')
            self.assertFalse(nes_pal.enabled('CLV-P-NAAAE', dest))
            nes_pal.select('eu', dest)
            self.assertEqual(len(list((dest / nes_pal.FOLDER).glob('*.nes'))), 24)
            self.assertEqual(set(import_games.NES_NAMES) - nes_pal.EUROPE.keys() - nes_pal.SHARED.keys(),
                             {'NABJE', 'NACDE'})
            with self.assertRaisesRegex(ValueError, 'multi-region'):
                launcher.resolve('nes', 'CLV-P-NAAEE', games, dest)
            with patch.dict(nes_pal.SHARED, dict.fromkeys(nes_pal.SHARED, import_games.sha(cart()[16:]))):
                for key in import_games.NES_NAMES:
                    path = launcher.resolve('nes', 'CLV-P-' + key, games, dest)
                    self.assertEqual(path.parent.name, 'NES PAL' if key in nes_pal.EUROPE else 'NES')
                    system = 'NTSC' if key in ('NABJE', 'NACDE') else 'PAL'
                    for mode in ('av', 'rgb'):
                        xml = launcher.mgl_for(path, mode, dest)
                        self.assertIn(f'"System Type" value="{system}"', xml)
                        preset = 'Budget TV' if mode == 'av' else 'Off'
                        name = 'PAL Video Filter' if system == 'PAL' else 'Composite Filter'
                        self.assertIn(f'"{name}" value="{preset}"', xml)
                        self.assertEqual(xml.count(' Filter"'), 1)
                    if system == 'PAL':
                        self.assertIn('"PAL Video Filter" value="Off"', launcher.mgl_for(path, 'rf', dest))
            world = games / launcher.WORLD
            world.write_bytes(cart())
            famicom = dest / 'Famicom' / 'CLV-P-HAAAJ - Super Mario Bros..nes'
            famicom.parent.mkdir()
            famicom.write_bytes(cart())
            (dest / 'famicom.json').write_text(json.dumps({
                'CLV-P-HAAAJ': dict(file=famicom.name, sha256=import_games.sha(cart()))}))
            self.assertEqual(launcher.resolve('famicom', 'CLV-P-HAAAJ', games, dest), world)
            self.assertIn('"System Type" value="NTSC"', launcher.mgl_for(world, 'rf', dest))
            launcher.resolve('nes', 'CLV-P-NAAAE', games, dest).write_bytes(cart())
            with self.assertRaisesRegex(ValueError, 'File changed'):
                launcher.resolve('nes', 'CLV-P-NAAAE', games, dest)
            nes_pal.select('us', dest)
            self.assertEqual(launcher.resolve('nes', 'CLV-P-NAAAE', games, dest), world)
            for key in import_games.NES_NAMES:
                path = launcher.resolve('nes', 'CLV-P-' + key, games, dest)
                self.assertIn('"System Type" value="NTSC"', launcher.mgl_for(path, 'av', dest))

    def test_reject_renamed_ntsc(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            title = nes_pal.EUROPE['NAAAE']
            with zipfile.ZipFile(root / (title + '.zip'), 'w') as archive:
                archive.writestr(title + '.nes', cart())
            with self.assertRaisesRegex(ValueError, 'PAL'):
                nes_pal.prepare(root, root)
            self.assertFalse((root / nes_pal.MANIFEST).exists())


class Launch(unittest.IsolatedAsyncioTestCase):
    async def test_only_confirm_the_requested_game(self):
        rom = Path('test.nes')
        with patch.object(launcher, 'watch_rom', return_value=None), \
                patch.object(launcher.pause, 'session_pid', side_effect=[None, '42', '42']), \
                patch.object(launcher, 'read', return_value='NES'), \
                patch.object(launcher, 'rpc_call', side_effect=[
                    {}, {'mediaPath': 'wrong.nes'}, {'mediaPath': str(rom)}
                ]) as rpc:
            await asyncio.wait_for(launcher.zaparoo(rom), 2)
            self.assertEqual([call.args[0] for call in rpc.await_args_list],
                             ['launch', 'media.active', 'media.active'])
            self.assertIn('delay=^"0^"', rpc.await_args_list[0].args[1]['text'])

    @unittest.skipUnless(launcher.sys.platform == 'linux', 'Needs Linux inotify')
    async def test_rom_must_close_before_release(self):
        with TemporaryDirectory() as root:
            path = Path(root) / 'game.fds'
            path.write_bytes(b'disk')
            with patch.object(launcher, 'launch_mgl') as send:
                task = asyncio.create_task(launcher.zaparoo(path))
                await asyncio.sleep(0)
                send.assert_awaited_once()
                with path.open('rb') as reader:
                    reader.read()
                    await asyncio.sleep(0)
                    self.assertFalse(task.done())
                await asyncio.wait_for(task, 1)

    def test_no_arbitrary_path_and_check_contents(self):
        with TemporaryDirectory() as temp:
            games = Path(temp)
            code = 'CLV-P-HAAAJ'
            name = code + ' - Super Mario Bros..nes'
            dest = games / 'Classic Mini' / 'Famicom' / name
            dest.parent.mkdir(parents=True)
            dest.write_bytes(cart())
            world = games / launcher.WORLD
            world.write_bytes(cart())
            manifest = games / 'famicom.json'
            record = {'file': name, 'sha256': hashlib.sha256(cart()).hexdigest()}
            manifest.write_text(json.dumps({code: record}))
            self.assertEqual(launcher.resolve('famicom', code, games, games), world)
            self.assertEqual(launcher.resolve('nes', 'CLV-P-NAAAE', games, games), world)
            dest.write_bytes(b'changed')
            with self.assertRaises(ValueError):
                launcher.resolve('famicom', code, games, games)
            record['file'] = '../other.nes'
            manifest.write_text(json.dumps({code: record}))
            with self.assertRaises(ValueError):
                launcher.resolve('famicom', code, games, games)

    async def test_duplicate_requests_rejected_until_exit(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        service = launcher.Launcher(Path(temp.name) / "launching", lambda: False, Mock())
        failed, notify = Mock(), Mock()
        code = 'CLV-P-HAAUJ'
        command = 'launch famicom ' + code
        request = lambda msg: service.request(msg, 'famicom', notify, failed)
        with patch.object(launcher, 'read', return_value='MENU') as read, \
                patch.object(launcher, 'resolve', return_value=Path('test.nes')), \
                patch.object(launcher, 'zaparoo') as send:
            self.assertEqual(request('launch famicom ../test.nes'), 'unavailable')
            self.assertEqual(request('launch nes CLV-P-NAAAE'), 'not-ready')
            self.assertIsNone(request(command))
            self.assertEqual(service.mode(), 'launching ' + code)
            self.assertTrue(service.guard.exists())
            self.assertEqual(request(command), 'busy')
            read.return_value = 'NES'
            await asyncio.wait_for(service.task, 1)
            self.assertFalse(service.guard.exists())
            self.assertEqual(service.mode(), 'playing ' + code)
            self.assertEqual(request(command), 'busy')
            read.return_value = 'MENU'
            self.assertEqual(service.mode(), 'menu')
            failed.assert_not_called()
            send.assert_awaited_once()

    async def test_failed_launch_unblocks_pads(self):
        with TemporaryDirectory() as root, patch.object(launcher, 'read', return_value='MENU'), \
                patch.object(launcher, 'resolve', return_value=Path('test.nes')), \
                patch.object(launcher, 'zaparoo', side_effect=TimeoutError):
            service = launcher.Launcher(Path(root) / "launching", lambda: False, Mock())
            failure = Mock()
            service.request("launch famicom CLV-P-HAAUJ", "famicom", Mock(), failure)
            self.assertTrue(service.guard.exists())
            await service.task
            failure.assert_called_once_with("failed")
            self.assertFalse(service.guard.exists())
            self.assertEqual(service.mode(), "menu")

    async def test_power_during_launch_only_exits_our_game(self):
        for before, rom in [(True, 'ours.nes'), (False, 'ours.nes'), (False, 'other.nes')]:
            with self.subTest(before=before, rom=rom), TemporaryDirectory() as root, \
                    patch.object(launcher, 'read', return_value='MENU') as core, \
                    patch.object(launcher, 'resolve', return_value=Path('ours.nes')), \
                    patch.object(launcher, 'rpc_call', return_value={'mediaPath': rom}):
                exit_game = Mock()
                service = launcher.Launcher(Path(root) / "launching", lambda: before, exit_game)
                async def load(path, display):
                    service.cancelled = True
                    core.return_value = 'NES'
                with patch.object(launcher, 'zaparoo', side_effect=load) as launch:
                    failed = Mock()
                    service.request("launch famicom CLV-P-HAAUJ", "famicom", Mock(), failed)
                    await service.task
                    self.assertEqual(launch.await_count, int(not before))
                    self.assertEqual(exit_game.call_count, int(not before and rom == 'ours.nes'))
                    self.assertFalse(service.guard.exists())
                    self.assertIsNone(service.code)
                    failed.assert_not_called()

