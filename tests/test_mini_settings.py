import asyncio
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

if sys.platform == 'win32':
    sys.modules.setdefault('fcntl', Mock())

from mister import mini_usb, nes_pal, slots, tablet


OPTIONS = dict(language='ru', display='rf', toggles=[True, False, True], sort=3)


class MiniSettings(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.queue = asyncio.Queue()
        self.peer = asyncio.Queue()
        self.session = Mock(return_value=('42', 123))
        self.transfer = Mock(return_value=b'')
        for change in (
            patch.object(slots, 'POINTS', self.root / 'points'),
            patch.object(tablet, 'SETTINGS', None),
            patch.object(tablet, 'CLIENTS', {self.queue, self.peer}),
            patch.object(tablet, 'current', return_value='famicom'),
            patch.object(tablet.LAUNCH, 'mode', return_value='menu'),
            patch.object(mini_usb, 'session', self.session),
            patch.object(mini_usb, 'transfer', self.transfer),
        ):
            change.start()
            self.addCleanup(change.stop)

    async def command(self, command):
        async def message():
            yield command
        await tablet.receive(message(), self.queue)
        return self.queue.get_nowait()

    async def test_migration_then_partial_writes_preserve_region_and_other_tablets_changes(self):
        nes_pal.select('dendy', self.root, 'famicom')
        await asyncio.gather(tablet.load_settings('famicom'), tablet.load_settings('famicom'))
        self.transfer.assert_called_once()
        self.assertIn('/var/lib/classic-mini/famicom/settings.json', self.transfer.call_args.args[1])
        self.assertEqual(tablet.SETTINGS.payload(), '-')
        initial = 'settings-init famicom '
        self.assertEqual(await self.command(initial + json.dumps(OPTIONS)), b'settings-ok')
        self.assertEqual(self.peer.get_nowait(), b'settings')
        expected = dict(OPTIONS, version=1, region='dendy')
        self.assertEqual(json.loads(self.transfer.call_args.args[2]), expected)
        self.assertEqual(self.transfer.call_args.kwargs['owner'], ('42', 123))
        self.assertEqual(await self.command(initial + json.dumps(dict(OPTIONS, sort=1))), b'settings-ok')
        self.assertEqual(await self.command('settings famicom {"language":"ru"}'), b'settings-ok')
        self.assertEqual(self.transfer.call_count, 2)
        self.assertEqual(await self.command('settings famicom {"language":"en"}'), b'settings-ok')
        self.assertEqual(await self.command('region famicom jp'), b'region')
        self.assertEqual(json.loads(self.transfer.call_args.args[2]), dict(expected, language='en', region='jp'))
        self.assertEqual(nes_pal.region(self.root, 'famicom'), 'jp')

    async def test_restore_before_first_menu_and_reconnect_to_another_mini(self):
        self.transfer.return_value = b'+' + json.dumps(dict(OPTIONS, version=1, region='dendy')).encode()
        ws = Mock(path='/classic-mini/ws?region=1', closed=False)
        sent = []

        async def send(value):
            sent.append(value)
            ws.closed = value == 'menu'
        ws.send = send
        await tablet.send_state(ws)
        self.assertEqual(sent[:2], ['famicom', 'region dendy'])
        self.assertEqual(json.loads(sent[2].removeprefix('settings ')), OPTIONS)
        self.assertEqual(sent[3:], ['point -', 'menu'])
        self.session.return_value = ('55', 321)
        self.assertEqual(await self.command('settings famicom {"sort":4}'), b'settings-failed')
        self.transfer.assert_called_once()
        other = dict(OPTIONS, language='ja', display='rgb')
        self.transfer.return_value = b'+' + json.dumps(dict(other, version=1, region='jp')).encode()
        await tablet.load_settings('famicom')
        self.assertEqual(json.loads(tablet.SETTINGS.payload()), other)
        self.assertEqual(nes_pal.region(self.root, 'famicom'), 'jp')

    async def test_reject_invalid_updates_and_keep_last_confirmed_settings_on_write_failure(self):
        self.transfer.return_value = b'+' + json.dumps(dict(OPTIONS, version=1, region='jp')).encode()
        await tablet.load_settings('famicom')
        for invalid in [dict(display='av'), dict(sort=True), dict(sort=6), dict(toggles=[1, 0, 0]),
                        dict(language='fr'), dict(region='dendy'), dict(history={}), []]:
            self.assertEqual(await self.command('settings famicom ' + json.dumps(invalid)), b'settings-failed')
        self.transfer.assert_called_once()
        self.transfer.side_effect = OSError('read only')
        self.assertEqual(await self.command('settings famicom {"sort":5}'), b'settings-failed')
        self.assertEqual(await self.command('region famicom dendy'), b'error settings')
        self.assertEqual(json.loads(tablet.SETTINGS.payload()), OPTIONS)
        self.assertEqual(nes_pal.region(self.root, 'famicom'), 'jp')
        self.assertFalse(tablet.LAUNCH.saving)
        self.assertTrue(self.peer.empty())

    async def test_never_replace_broken_or_newer_file_with_browser_data(self):
        for raw in [b'+', b'+{', b'+' + b' ' * 4097, b'+{"version":2,"region":"jp"}',
                    b'+{"version":1,"region":"eu"}', b'+{"version":1,"region":"jp","display":"av"}']:
            self.transfer.return_value = raw
            with self.assertRaises(ValueError):
                await tablet.load_settings('famicom')
            self.assertEqual(tablet.SETTINGS.payload(), 'error')
            self.transfer.reset_mock()
            self.assertEqual(await self.command('settings-init famicom ' + json.dumps(OPTIONS)), b'settings-failed')
            self.transfer.assert_not_called()
