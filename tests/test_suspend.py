import asyncio
import errno
import json
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import AsyncMock, Mock, call, patch

if sys.platform == 'win32':
    sys.modules.setdefault('fcntl', Mock())

from mister import launcher, slots, suspend, tablet


class Suspension(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.model = 'famicom'
        self.code = 'CLV-P-HAACJ'
        self.rom = self.root / (self.code + ' - Example.nes')
        self.rom.write_bytes(b'rom')
        self.core = self.root / 'core'
        self.core.write_text('NES')
        black = patch.object(launcher.pause, 'set_black')
        self.black = black.start()
        self.addCleanup(black.stop)
        for change in (patch.object(launcher, 'cartridge'),
                       patch.object(launcher, 'CORE', self.core),
                       patch.object(launcher.pause, 'supported', return_value=True),
                       patch.object(launcher.pause, 'session_pid', return_value='123'),
                       patch.object(slots, 'POINTS', self.root / 'points'),
                       patch.object(suspend, 'SAVES', self.root),
                       patch.object(suspend, 'SHOTS', self.root)):
            change.start()
            self.addCleanup(change.stop)
        self.service = launcher.Launcher(self.root / 'guard', lambda: False, self.exit_game)
        self.state = struct.pack('<III', 1, 1, 42)
        self.point = suspend.Point(self.model, self.code, 42, self.state, b'')
        self.slot = self.root / (self.rom.stem + '_4.ss')
        self.changed, self.failed = Mock(), Mock()

    def exit_game(self):
        self.core.write_text('MENU')

    def test_free_slot_respects_legacy_and_full(self):
        for i in [4, 3, 2]:
            slot, path = suspend.free_slot(self.rom)
            self.assertEqual(slot, i)
            path.write_bytes(b'manual')
        self.assertEqual(suspend.free_slot(self.rom)[0], 1)
        self.rom.with_suffix('.ss').touch()
        with self.assertRaises(suspend.NoSlot):
            suspend.free_slot(self.rom)

    def test_incomplete_files_not_accepted(self):
        for data in (b'', b'short', bytes(8), self.state[:-1], self.state + b'!', b'\xff' * 8):
            self.slot.write_bytes(data)
            self.assertIsNone(suspend.complete_state(self.slot))
        self.slot.write_bytes(self.state)
        self.assertEqual(suspend.complete_state(self.slot), self.state)

    def test_restore_keeps_existing_and_changed_files(self):
        self.slot.write_bytes(b'manual')
        with self.point.stage(self.rom) as (number, staged):
            self.assertEqual(staged.read_bytes(), self.state)
            self.assertEqual(number, 3)
            staged.write_bytes(b'changed manually')
        self.assertEqual(staged.read_bytes(), b'changed manually')
        self.assertEqual(self.slot.read_bytes(), b'manual')

    async def test_power_waits_for_exit_but_abrupt_unplug_releases_pause(self):
        self.service.pause_pid = '123'
        self.service.paused = self.service.point = self.point
        self.service.marker.write_text('123 23')
        with patch.object(tablet, 'LAUNCH', self.service), \
                patch.object(launcher.pause, 'set_paused') as freeze:
            tablet.disconnect('stopping')
            self.assertTrue(self.service.held())
            freeze.assert_not_called()
            self.black.assert_not_called()
            tablet.disconnect('off')
            await asyncio.gather(*tablet._releases)
            self.black.assert_awaited_once_with(False)
            freeze.assert_awaited_once_with(False)
            self.assertIsNone(self.service.point)
            self.assertFalse(self.service.marker.exists())

    async def test_stale_pause_recovery_never_breaks_feed_or_touches_new_core(self):
        with patch.object(launcher.pause, 'set_paused', side_effect=TimeoutError()) as freeze:
            await self.service.release_pause('777')
            freeze.assert_not_called()
            self.black.assert_not_called()
            self.black.side_effect = TimeoutError()
            await self.service.release_pause('123')
            self.black.assert_awaited_once_with(False)
            freeze.assert_awaited_once_with(False)

    async def test_recovery_checks_main_again_after_restoring_picture(self):
        with patch.object(launcher.pause, 'session_pid', side_effect=['123', '456']), \
                patch.object(launcher.pause, 'set_paused') as freeze:
            await self.service.release_pause('123')
            self.black.assert_awaited_once_with(False)
            freeze.assert_not_awaited()

    async def test_only_real_worker_resets_without_a_tablet(self):
        sock = Mock()
        with patch.object(tablet, 'LAUNCH') as launch, patch.object(tablet, 'STATE') as state, \
                patch.object(tablet, 'current', return_value=self.model):
            state.read_bytes.return_value = b'21 famicom\n'
            sock.recv.return_value = b'33 reset'
            tablet.distribute(sock)
            launch.reset.assert_not_called()
            sock.recv.return_value = b'21 reset'
            tablet.distribute(sock)
            launch.reset.assert_called_once()

    async def test_region_discards_point_only_after_switching_to_a_valid_catalogue(self):
        async def message(text):
            yield text

        queue = asyncio.Queue()
        pal = tablet.nes_pal
        with patch.object(tablet, 'LAUNCH', self.service), patch.object(tablet, 'broadcast') as notify, \
                patch.object(tablet, 'SETTINGS', None), \
                patch.object(tablet.mini_usb, 'session', return_value=('42', 123)), \
                patch.object(tablet.mini_usb, 'transfer', return_value=b''), \
                patch.object(tablet, 'current', return_value='nes') as current:
            await tablet.load_settings('nes')
            await tablet.receive(message('region nes eu'), queue)
            self.assertEqual(queue.get_nowait(), b'error busy')
            self.exit_game()
            point = suspend.Point('nes', 'CLV-P-NAAAE', 42, self.state, b'')
            self.service.point = point
            await tablet.receive(message('region nes eu'), queue)
            self.assertEqual(queue.get_nowait(), b'error region')
            self.assertIs(self.service.point, point)
            (self.root / pal.MANIFEST).write_text(json.dumps({'CLV-P-' + key: {} for key in pal.EUROPE}))
            self.assertEqual(pal.region(self.root), 'us')
            await tablet.receive(message('region nes eu'), queue)
            self.assertIsNone(self.service.point)
            notify.assert_called_once_with(b'region')
            self.assertEqual(pal.region(self.root), 'eu')
            current.return_value = 'famicom'
            await tablet.receive(message('region nes us'), queue)
            self.assertEqual(queue.get_nowait(), b'error busy')
            self.assertEqual(pal.region(self.root), 'eu')
            current.return_value = 'nes'
            await tablet.receive(message('region nes us'), queue)
            self.assertEqual(pal.region(self.root), 'us')

    async def test_famicom_region_discards_only_the_temporary_point_and_keeps_the_core_paused(self):
        async def message(text):
            yield text

        queue = asyncio.Queue()
        pal = tablet.nes_pal
        (self.root / pal.REGION).write_text('eu')
        with patch.object(tablet, 'LAUNCH', self.service), patch.object(tablet, 'broadcast') as notify, \
                patch.object(tablet, 'SETTINGS', None), \
                patch.object(tablet.mini_usb, 'session', return_value=('42', 123)), \
                patch.object(tablet.mini_usb, 'transfer', return_value=b''), \
                patch.object(tablet, 'current', return_value=self.model):
            await tablet.load_settings(self.model)
            await tablet.receive(message('region famicom dendy'), queue)
            self.assertEqual(queue.get_nowait(), b'error busy')
            self.service.pause_pid = '123'
            self.service.paused = self.service.point = self.point
            revision = slots.save(self.point, 0, '-')
            await tablet.receive(message('region famicom eu'), queue)
            self.assertEqual(queue.get_nowait(), b'error region')
            await tablet.receive(message('region famicom jp'), queue)
            self.assertIs(self.service.point, self.point)
            with patch.object(tablet.mini_settings, 'write', side_effect=OSError('read only')):
                await tablet.receive(message('region famicom dendy'), queue)
            self.assertEqual(queue.get_nowait(), b'error settings')
            self.assertIs(self.service.point, self.point)
            self.assertEqual(pal.region(self.root, self.model), 'jp')
            notify.reset_mock()
            await tablet.receive(message('region famicom dendy'), queue)
            notify.assert_called_once_with(b'region')
            self.assertIsNone(self.service.point)
            self.assertTrue(self.service.held())
            self.assertEqual(self.service.mode(), 'menu')
            self.assertEqual(pal.region(self.root, self.model), 'dendy')
            await tablet.receive(message('region famicom jp'), queue)
            self.assertTrue(queue.empty())
            self.assertIsNone(self.service.point)
            self.assertEqual(slots.load(self.model, self.code, 0, revision).state, self.state)
            self.assertEqual(pal.region(self.root, self.model), 'jp')
            self.assertEqual(pal.region(self.root), 'eu')
            self.service.registered = (0, revision)
            await tablet.receive(message('region famicom dendy'), queue)
            self.assertIsNone(self.service.registered)

    def test_restart_after_region_change_keeps_loaded_game_in_its_own_slots(self):
        for original, other in [('jp', 'dendy'), ('dendy', 'jp')]:
            self.service.paused = self.point
            self.service.pause_pid = '123'
            tablet.nes_pal.select(original, self.root, self.model)
            self.service.select_region(self.model, other)
            self.service.select_region(self.model, original)
            self.service.select_region(self.model, other)
            restart = launcher.Launcher(self.service.guard, lambda: False, self.exit_game)
            with patch.object(launcher.pause, 'session_pid', return_value='456'):
                restart.recover_region()
            self.assertEqual(tablet.nes_pal.region(self.root, self.model), other)
            restart.recover_region()
            self.assertEqual(tablet.nes_pal.region(self.root, self.model), original)
            (self.root / 'famicom-session').unlink()

    async def test_screen_reset_matches_current_game_and_uses_hardware_pause(self):
        async def message(text):
            yield text

        self.service.code = self.code
        command = f'reset {self.model} {self.code}'
        queue = asyncio.Queue()
        with patch.object(tablet, 'LAUNCH', self.service), \
                patch.object(tablet, 'current', return_value=self.model), \
                patch.object(launcher, 'identify', return_value=(self.code, self.rom)), \
                patch.object(suspend, 'grab_frame', return_value=b'png'), \
                patch.object(suspend, 'save_state') as save, \
                patch.object(launcher.pause, 'set_paused') as freeze:
            for other in (f'reset nes {self.code}', 'reset famicom -', 'reset famicom CLV-P-HABVJ'):
                await tablet.receive(message(other), queue)
                self.assertEqual(queue.get_nowait(), b'error suspend')
                self.assertIsNone(self.service.task)
            for _ in range(2):
                await tablet.receive(message(command), queue)
            await self.service.task
            freeze.assert_awaited_once_with(True)
            self.black.assert_awaited_once_with(True)
            save.assert_not_awaited()
            self.assertEqual(self.service.mode(), 'menu')
            self.assertEqual(self.service.point.png, b'png')
            self.assertTrue(queue.empty())
            await tablet.receive(message(command), queue)
            self.assertEqual(queue.get_nowait(), b'error suspend')
            self.assertIsNone(self.service.task)

    async def test_capture_commands_and_alt_release(self):
        png = b'\x89PNG\r\n\x1a\n...IEND\xaeB\x60\x82'
        def shot(command):
            self.assertTrue(command.startswith(b'screenshot classicmini_'))
            (self.root / command.decode().split()[1]).write_bytes(png)
        with patch.object(suspend, 'keyboard') as keyboard, \
                patch.object(suspend.kiosk, 'send_command', side_effect=shot):
            ws = keyboard.return_value.__aenter__.return_value
            ws.send = AsyncMock(side_effect=[None, RuntimeError(), None])
            with self.assertRaises(RuntimeError):
                await suspend.save_state(self.rom)
            self.assertEqual([c.args[0] for c in ws.send.await_args_list],
                             ['kbdRawDown:56', 'kbdRaw:62', 'kbdRawUp:56'])
            ws.send = AsyncMock(side_effect=lambda cmd: self.slot.write_bytes(self.state)
                                if cmd == 'kbdRaw:62' else None)
            image = await suspend.grab_frame()
            state, slot = await suspend.save_state(self.rom)
            point = suspend.Point(self.model, self.code, 0, state, image)
            self.assertEqual((point.state, point.png, slot), (self.state, png, self.slot))
            self.assertEqual(point.packet(), 'point CLV-P-HAACJ 0 iVBORw0KGgouLi5JRU5ErkJggg==')

    async def test_hardware_reset_hides_picture_after_thumbnail(self):
        with patch.object(launcher, 'identify', return_value=(self.code, self.rom)), \
                patch.object(suspend, 'grab_frame', return_value=b'png') as capture, \
                patch.object(suspend, 'save_state') as save, \
                patch.object(launcher.pause, 'set_paused') as freeze:
            events = Mock()
            events.attach_mock(freeze, 'pause')
            events.attach_mock(capture, 'capture')
            events.attach_mock(self.black, 'black')
            for _ in range(2):
                self.service.reset(self.model, self.changed, self.failed)
            self.assertTrue(self.service.guard.exists())
            self.assertTrue(self.service.mode().startswith('playing'))
            await self.service.task
            self.assertFalse(self.service.guard.exists())
            self.assertEqual(events.mock_calls, [call.pause(True), call.capture(), call.black(True)])
            save.assert_not_awaited()
            self.assertEqual(self.service.mode(), 'menu')
            self.assertEqual(self.core.read_text(), 'NES')
            self.assertEqual(self.service.point.state, b'')
            self.assertEqual(self.service.point.png, b'png')
            self.assertTrue(self.service.marker.is_file())
            self.failed.assert_not_called()
            self.assertFalse(self.slot.exists())
            self.assertFalse(slots.POINTS.exists())
            with patch.object(launcher.pause, 'session_pid', return_value='777'):
                self.assertEqual(self.service.mode(), 'playing -')
                self.assertFalse(self.service.marker.exists())

    async def test_resume_automatically_on_frame_failure(self):
        with patch.object(launcher, 'identify', return_value=(self.code, self.rom)), \
                patch.object(suspend, 'grab_frame', side_effect=TimeoutError), \
                patch.object(launcher.pause, 'set_paused') as freeze:
            self.service.reset(self.model, self.changed, self.failed)
            await self.service.task
            self.assertEqual([x.args[0] for x in freeze.await_args_list], [True, False])
            self.failed.assert_called_once_with('suspend')
            self.assertEqual(self.service.mode(), 'playing ' + self.code)
            self.assertFalse(self.service.guard.exists())

    async def test_unconfirmed_black_rolls_back_both_controls(self):
        self.black.side_effect = [TimeoutError(), None]
        with patch.object(launcher, 'identify', return_value=(self.code, self.rom)), \
                patch.object(suspend, 'grab_frame', return_value=b'png'), \
                patch.object(launcher.pause, 'set_paused') as freeze:
            self.service.reset(self.model, self.changed, self.failed)
            await self.service.task
            self.assertEqual(self.black.await_args_list, [call(True), call(False)])
            self.assertEqual(freeze.await_args_list, [call(True), call(False)])
            self.failed.assert_called_once_with('suspend')
            self.assertFalse(self.service.marker.exists())
            self.assertFalse(self.service.guard.exists())

    def paused(self):
        self.service.paused = self.service.point = self.point
        self.service.code = self.code
        self.service.pause_pid = '123'
        self.service.marker.write_text('123 456')

    async def test_play_time_follows_the_selected_point_without_a_tablet(self):
        async def run(command):
            self.assertIsNone(self.service.request(command, self.model, self.changed, self.failed))
            await self.service.task
            self.failed.assert_not_called()

        async def reset(seconds):
            self.service.reset(self.model, self.changed, self.failed)
            await self.service.task
            self.assertEqual(self.service.point.seconds, seconds)

        with patch.object(launcher.time, 'monotonic_ns', return_value=0) as now, \
                patch.object(launcher, 'resolve', return_value=self.rom), \
                patch.object(launcher, 'identify', return_value=(self.code, self.rom)), \
                patch.object(launcher, 'active_rom', return_value=True), \
                patch.object(launcher, 'zaparoo'), patch.object(launcher, 'resume'), \
                patch.object(launcher.pause, 'set_paused'), \
                patch.object(suspend, 'grab_frame', return_value=b''), \
                patch.object(suspend, 'save_state', return_value=(self.state, self.slot)):
            self.exit_game()
            await run(f'launch famicom {self.code}')
            self.core.write_text('NES')
            now.return_value = 19_800_000_000
            await reset(19)
            now.return_value = 200_000_000_000
            await run(f'resume famicom {self.code}')
            now.return_value += 300_000_000
            await reset(20)  # Keep the fraction, exclude time in the menu.
            self.slot.write_bytes(self.state)
            await self.service.save(self.model, self.code, 0, '-', self.changed)
            entry = json.loads(self.changed.call_args.args[0].split(b' ', 2)[2])[0]
            self.assertEqual(entry['seconds'], 20)
            cmd = f"resume famicom {self.code} 0 {entry['id']}"
            now.return_value += 60_000_000_000
            await run(cmd)
            now.return_value += 900_000_000
            await reset(21)
            # Loading from disk branches from the saved 20 s, not 21 s.
            await run(cmd)
            now.return_value += 5_000_000_000
            await reset(25)
            await run(f'launch famicom {self.code}')
            now.return_value += 2_000_000_000
            await reset(2)

    def test_play_time_recovery_is_bound_to_main_and_game(self):
        path = self.root / 'playtime'
        with patch.object(launcher.time, 'monotonic_ns', return_value=0) as now:
            self.service.clock.start('123', self.code, 42)
            now.return_value = 15_000_000_000
            running = launcher.PlayClock(path)
            running.recover()
            now.return_value += 3_000_000_000
            self.assertEqual(running.freeze('123', self.code), 60)
            now.return_value += 80_000_000_000
            paused = launcher.PlayClock(path)
            paused.recover()
            now.return_value += 2_000_000_000
            self.assertEqual(paused.freeze('123', self.code), 62)
            with patch.object(launcher.pause, 'session_pid', return_value='456'):
                other = launcher.PlayClock(path)
                other.recover()
                self.assertIsNone(other.session)
            paused.unfreeze('123')
            self.assertEqual(paused.freeze('123', 'CLV-P-HAAAJ'), 0)

    def test_bad_play_time_checkpoint_does_not_block_play(self):
        clock = self.service.clock
        clock.path.write_text('broken')
        clock.recover()
        with patch.object(launcher, 'publish', side_effect=OSError()), \
                patch.object(launcher.time, 'monotonic_ns', side_effect=[0, 3_000_000_000]):
            clock.start('123', self.code)
            self.assertEqual(clock.freeze('123', self.code), 3)

    async def test_only_confirm_persists_then_resume_from_selected_slot(self):
        self.paused()
        self.slot.write_bytes(self.state)
        with patch.object(launcher, 'resolve', return_value=self.rom), \
                patch.object(launcher, 'active_rom', return_value=True), \
                patch.object(suspend, 'save_state', return_value=(self.state, self.slot)) as save, \
                patch.object(launcher, 'resume') as resume, \
                patch.object(launcher.pause, 'set_paused') as freeze:
            self.assertIsNone(await self.service.save(self.model, self.code, 2, '-', self.changed))
            save.assert_awaited_once_with(self.rom)
            packet = self.changed.call_args.args[0]
            entries = json.loads(packet.split(b' ', 2)[2])
            self.assertEqual([bool(x) for x in entries], [False, False, True, False])
            self.assertIsNone(self.service.point)
            self.assertIs(self.service.paused, self.point)
            self.black.assert_not_awaited()
            self.assertFalse(self.slot.exists())
            cmd = f"resume famicom {self.code} 2 {entries[2]['id']} rgb"
            self.assertIsNone(self.service.request(cmd, self.model, self.changed, self.failed))
            await self.service.task
            resume.assert_not_awaited()
            self.black.assert_awaited_once_with(False)
            freeze.assert_awaited_once_with(False)
            self.assertIsNone(self.service.paused)
            self.assertFalse(self.service.marker.exists())
            self.assertEqual(self.core.read_text(), 'NES')

    async def test_start_from_floating_point_releases_without_writing_a_slot(self):
        self.paused()
        with patch.object(launcher, 'resolve', return_value=self.rom), \
                patch.object(launcher, 'active_rom', return_value=True), \
                patch.object(launcher.pause, 'set_paused') as freeze, \
                patch.object(suspend, 'save_state') as save:
            events = Mock()
            events.attach_mock(self.black, 'black')
            events.attach_mock(freeze, 'pause')
            cmd = f'resume famicom {self.code} rf'
            self.assertIsNone(self.service.request(cmd, self.model, self.changed, self.failed))
            await self.service.task
            self.assertEqual(events.mock_calls, [call.black(False), call.pause(False)])
            save.assert_not_called()
            self.assertFalse(slots.POINTS.exists())
            self.assertIsNone(self.service.paused)
            self.assertEqual(self.service.display, 'rgb')

    async def test_failed_continue_keeps_point_hidden_for_retry(self):
        self.paused()
        with patch.object(launcher, 'resolve', return_value=self.rom), \
                patch.object(launcher, 'active_rom', return_value=True), \
                patch.object(launcher.pause, 'set_paused', side_effect=TimeoutError()) as freeze:
            cmd = f'resume famicom {self.code}'
            self.black.side_effect = [TimeoutError(), None, None]
            for attempt in range(2):
                self.assertIsNone(self.service.request(cmd, self.model, self.changed, self.failed))
                await self.service.task
                self.assertEqual(freeze.await_count, attempt)
                self.assertEqual(self.service.mode(), 'menu')
                self.assertIs(self.service.point, self.point)
                self.assertTrue(self.service.marker.exists())
            self.assertEqual(self.black.await_args_list, [call(False), call(False), call(True)])

    async def test_move_preserves_direct_continue_for_registered_slot(self):
        self.paused()
        rev = slots.save(self.point, 0, '-')
        self.service.registered = (0, rev)
        with patch.object(launcher, 'resolve', return_value=self.rom):
            err = await self.service.edit('move', self.model, self.code, 0, rev, 1, '-', self.changed)
        self.assertIsNone(err)
        items = json.loads(self.changed.call_args.args[0].split(b' ', 2)[2])
        self.assertEqual(self.service.registered, (1, items[1]['id']))

    async def test_slot_commands_broadcast_snapshots_but_ack_only_the_editor(self):
        self.paused()
        revision = slots.save(self.point, 0, '-')
        editor, viewer = asyncio.Queue(), asyncio.Queue()

        async def message(text):
            yield text

        async def edit(action, index, expected, suffix=''):
            command = f'{action} {self.model} {self.code} {index} {expected}{suffix}'
            await tablet.receive(message(command), editor)
            packet = editor.get_nowait()
            self.assertEqual(packet, viewer.get_nowait())
            self.assertEqual(editor.get_nowait(), f'edited {self.code} {action} {expected}'.encode())
            self.assertTrue(viewer.empty() and editor.empty())
            return json.loads(packet.split(b' ', 2)[2])

        with patch.object(tablet, 'LAUNCH', self.service), \
                patch.object(tablet, 'current', return_value=self.model), \
                patch.object(tablet, 'CLIENTS', {editor, viewer}), \
                patch.object(launcher, 'resolve', return_value=self.rom):
            locked = (await edit('lock', 0, revision))[0]
            self.assertTrue(locked['locked'])
            for attempt in (f'delete famicom {self.code} 0 {locked["id"]}',
                            f'move famicom {self.code} 0 {revision} 1 -',
                            f'lock nes {self.code} 0 {locked["id"]}'):
                await tablet.receive(message(attempt), editor)
                self.assertEqual(editor.get_nowait(), b'error edit')
                self.assertTrue(viewer.empty())
            moved = await edit('move', 0, locked['id'], ' 2 -')
            self.assertIsNone(moved[0])
            self.assertTrue(moved[2]['locked'])
            restored = (await edit('lock', 2, moved[2]['id']))[2]
            self.assertFalse(restored.get('locked'))
            self.assertEqual(await edit('delete', 2, restored['id']), [None] * 4)
            self.assertIs(self.service.point, self.point)

    async def test_change_filter_when_resuming_reloads_saved_state(self):
        self.paused()
        key = slots.save(self.point, 0, '-')
        self.service.registered = (0, key)
        with patch.object(launcher, 'resolve', return_value=self.rom), \
                patch.object(launcher, 'resume') as resume:
            cmd = f'resume famicom {self.code} 0 {key} rf'
            self.assertIsNone(self.service.request(cmd, self.model, self.changed, self.failed))
            await self.service.task
            resume.assert_awaited_once_with(self.rom, self.point, 'rf')
            self.assertEqual(self.service.display, 'rf')

    async def test_power_discards_only_unregistered_point(self):
        self.paused()
        self.service.discard()
        self.assertIsNone(self.service.point)
        self.assertIsNone(self.service.paused)
        self.assertFalse(self.service.marker.exists())
        self.assertFalse(slots.POINTS.exists())

    async def test_no_slot_keeps_temporary_point(self):
        self.paused()
        with patch.object(launcher, 'resolve', return_value=self.rom), \
                patch.object(launcher, 'active_rom', return_value=True), \
                patch.object(suspend, 'save_state', side_effect=suspend.NoSlot):
            result = await self.service.save(self.model, self.code, 2, '-', self.changed)
            self.assertEqual(self.service.mode(), 'menu')
            self.assertEqual(result, 'full')
            self.assertIs(self.service.point, self.point)

    def test_modes_are_specific_to_the_machine(self):
        self.exit_game()
        for model, suffix in [('nes', 'rf'), ('famicom', 'av')]:
            self.assertEqual(self.service.request(
                f'launch {model} {self.code} {suffix}', model, self.changed, self.failed), 'unavailable')
        for mode, option, position in [('rf', 'RF', '+6'), ('av', 'Budget TV', '+6'), ('rgb', 'Off', '+8')]:
            xml = launcher.mgl_for(self.rom, mode, self.root)
            self.assertIn('"Savestates to SDCard" value="On"', xml)
            self.assertIn('linux/classic-mini/core/NES</rbf>', xml)
            self.assertIn(f'"Composite Filter" value="{option}"', xml)
            self.assertIn(f'<option name="Analog H-Position" value="{position}"/>', xml)
            self.assertEqual(xml.count('Analog H-Position'), 1)
            self.assertIn('<option name="Scale" value="Normal"/>', xml)
            self.assertIn('<option name="Vertical Crop" value="Disabled"/>', xml)
            self.assertIn('"Palette" value="NES Classic"', xml)
            self.assertEqual('Vertical Overscan' in xml, mode == 'rgb')
            self.assertNotIn('index="3"', xml)

    async def test_dendy_launch_and_resume_use_av_only(self):
        self.exit_game()
        tablet.nes_pal.select('dendy', self.root, self.model)
        revision = slots.save(self.point, 0, '-')
        with patch.object(launcher, 'resolve', return_value=self.rom), \
                patch.object(self.service, 'load') as load:
            for command, point in [(f'launch famicom {self.code}', None),
                                   (f'resume famicom {self.code} 0 {revision}', self.point)]:
                for mode in (' av', '', ' rf', ' rgb'):
                    self.assertIsNone(self.service.request(command + mode, self.model, self.changed, self.failed))
                    await self.service.task
                    load.assert_awaited_with(self.rom, point, 'av')
                    self.assertEqual(self.service.display, 'av')
        self.failed.assert_not_called()

    def test_disk_swap_only_for_fds(self):
        for mode in ('rgb', 'rf'):
            with self.subTest(mode=mode):
                xml = launcher.mgl_for(self.rom.with_suffix('.fds'), mode)
                self.assertIn('<option name="Disk Swap" value="FDS button"/>', xml)
                self.assertEqual(xml.count('Disk Swap'), 1)
                self.assertNotIn('Disk Swap', launcher.mgl_for(self.rom, mode))

    async def test_disk_flip_is_bound_to_game_session_and_side(self):
        async def message(text):
            yield text

        rom = self.rom.with_suffix('.fds')
        self.service.pending = self.code
        with patch.object(launcher, 'zaparoo'):
            await self.service.start(rom, self.changed, self.failed, None, 'rf', False)
        self.assertEqual(self.service.disk_status(), f'disk {self.code} 123 A')
        queue = asyncio.Queue()
        command = f'flip famicom {self.code} 123 A'
        with patch.object(tablet, 'LAUNCH', self.service), \
                patch.object(tablet, 'current', return_value=self.model), \
                patch.object(launcher, 'identify', return_value=(self.code, rom)) as active, \
                patch.object(launcher.pause, 'flip_disk') as tap:
            for other in (command.replace('123', '124'), command[:-1] + 'B',
                          command.replace(self.code, 'CLV-P-HAAAJ')):
                await tablet.receive(message(other), queue)
                self.assertEqual(queue.get_nowait(), b'error disk')
            active.return_value = (self.code, self.rom)
            self.assertFalse(await self.service.flip(self.code, '123', 'A'))
            tap.assert_not_awaited()
            active.return_value = self.code, rom
            await tablet.receive(message(command), queue)
            self.assertTrue(queue.empty())
            self.assertEqual(self.service.disk_status(), f'disk {self.code} 123 B')
            self.assertFalse(await self.service.flip(self.code, '123', 'B'))
            self.service.flip_after = 0
            self.assertFalse(await self.service.flip(self.code, '123', 'A'))
            self.paused()
            self.assertFalse(await self.service.flip(self.code, '123', 'B'))
            tap.assert_awaited_once_with('123')
            with patch.object(launcher.pause, 'session_pid', return_value='124'):
                self.assertIsNone(self.service.disk_status())

    async def test_fds_restore_reads_mapper_and_failed_tap_keeps_side(self):
        rom = self.rom.with_suffix('.fds')
        self.point.state = bytes(8 + 33 * 8) + struct.pack('<Q', 1 << 23)
        self.service.pending = self.code
        with patch.object(launcher, 'resume'):
            await self.service.start(rom, self.changed, self.failed, self.point, 'rgb', False)
        with patch.object(launcher, 'identify', return_value=(self.code, rom)), \
                patch.object(launcher.pause, 'flip_disk', side_effect=TimeoutError) as tap:
            self.assertFalse(await self.service.flip(self.code, '123', 'B'))
            tap.assert_awaited_once()
            self.assertEqual(self.service.disk_side, 'B')
        with patch.object(launcher, 'zaparoo'):
            await self.service.start(self.rom, self.changed, self.failed, None, 'rgb', False)
        self.assertIsNone(self.service.disk_status())

    async def test_resume_rejects_mismatched_game(self):
        self.exit_game()
        self.service.point = self.point
        error = self.service.request('resume famicom CLV-P-HAAAJ', self.model, self.changed, self.failed)
        self.assertEqual(error, 'resume')
        self.assertFalse(self.service.guard.exists())

    async def test_full_launch_masks_only_the_new_session_through_boot_or_restore(self):
        for point in (None, self.point):
            events = []
            hidden = asyncio.Event()

            async def black(on):
                if on and not events:
                    events.append('no reader')
                    raise OSError(errno.ENXIO, 'Main is opening the FIFO')
                events.append('black' if on else 'visible')
                if on:
                    hidden.set()

            async def load(*args):
                await hidden.wait()
                events.append('restored' if point else 'loaded')

            self.black.side_effect = black
            with patch.object(launcher.pause, 'session_pid', side_effect=['123', '123', None] + ['456'] * 6), \
                    patch.object(launcher, 'resume' if point else 'zaparoo', side_effect=load):
                await asyncio.wait_for(launcher.load_game(self.rom, point, 'rgb'), 2)
            self.assertEqual(events, ['no reader', 'black', 'restored' if point else 'loaded', 'visible'])

    async def test_launch_cancellation_releases_only_the_same_main(self):
        for current in ('456', '789'):
            hidden = asyncio.Event()
            stopped = asyncio.Event()

            async def load(*args):
                try:
                    await asyncio.Event().wait()
                finally:
                    stopped.set()

            self.black.reset_mock()
            self.black.side_effect = lambda on: hidden.set()
            with patch.object(launcher.pause, 'session_pid', side_effect=['123', '456', current]), \
                    patch.object(launcher, 'zaparoo', side_effect=load):
                task = asyncio.create_task(launcher.load_game(self.rom, None, 'rgb'))
                await asyncio.wait_for(hidden.wait(), 1)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                self.assertTrue(stopped.is_set())
                self.assertEqual(self.black.await_args_list, [call(True), call(False)] if current == '456'
                                 else [call(True)])

    @unittest.skipUnless(launcher.sys.platform == 'linux', 'Needs Linux inotify')
    async def test_resume_only_after_main_closed_the_state(self):
        async def game(path, display):
            self.assertEqual(self.slot.read_bytes(), self.state)
        with patch.object(launcher, 'zaparoo', side_effect=game), \
                patch.object(launcher, 'active_rom', return_value=True), \
                patch.object(suspend, 'restore') as restore:
            await asyncio.wait_for(launcher.resume(self.rom, self.point), 2)
            restore.assert_awaited_once_with(4)
            self.assertFalse(self.slot.exists())
