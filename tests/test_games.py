import asyncio
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from mister import import_games, launcher


def disk_side():
    # A single tiny synthetic file. CRC bytes must never leak into the FDS data.
    tag = b'\x01*NINTENDO-HVC*'.ljust(56, b'\0')
    header = b'\x03' + bytes(12) + b'\x03\0\0'
    return tag, b'\x02\x01', header, b'\x04abc'


def cart():
    return b'NES\x1a\x02\x01\x03' + bytes(9) + b'a' * 40960


class Conversion(unittest.TestCase):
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
        wrapper[32:40] = b'WUP-FAGJ'
        wrapper[8:12] = (48).to_bytes(4, 'little')
        wrapper[12:16] = (41024).to_bytes(4, 'little')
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
            files = {'CLV-P-' + key + '.nes': cart() for key in import_games.NAMES}
            import_games.install(files, root, lib)
            import_games.install(files, root, lib)
            self.assertEqual(len(list(root.rglob('*.nes'))), 30)
            a = next(root.rglob('*.nes'))
            a.write_bytes(b'changed')
            with self.assertRaises(FileExistsError):
                import_games.install(files, root, lib)
            self.assertEqual(a.read_bytes(), b'changed')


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

