import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from mister import pause


class MiniPause(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.main = root / 'proc/42'
        self.main.mkdir(parents=True)
        self.capabilities = root / 'zaparoo_main'
        self.mgl = root / 'game.mgl'
        for change in (patch.object(pause, 'PROC', root / 'proc'),
                       patch.object(pause, 'CORE', root / 'CORENAME'),
                       patch.object(pause, 'STATE', root / 'zaparoo_input_state'),
                       patch.object(pause, 'TIMEOUT', .035),
                       patch.object(pause, '_lock', None),
                       patch.object(pause.kiosk, 'CAPABILITIES', self.capabilities),
                       patch.object(pause.kiosk, 'send_command', side_effect=self.send)):
            change.start()
            self.addCleanup(change.stop)
        pause.CORE.write_text('NES')
        self.capabilities.write_text('1 42 input kiosk\n')
        (self.main / 'comm').write_text('MiSTer_Zaparoo\n')
        self.core = '/media/fat/linux/classic-mini/core/NES.rbf'
        self.cmdline(self.core)
        self.commands = []
        self.buttons = []
        self.nonces = []
        self.reply = self.ack

    def cmdline(self, *args):
        command = '\0'.join(['/media/fat/zaparoo/MiSTer_Zaparoo', *args, ''])
        (self.main / 'cmdline').write_bytes(command.encode())

    def ack(self, nonce, status='ok', pid=42):
        pause.STATE.write_bytes(f'1 {pid} {status} {nonce}\n'.encode())

    def send(self, command):
        verb, nonce, player, action, button = command.decode().split(' ')
        self.assertEqual((verb, player), ('zaparoo_input', '1'))
        self.assertIn(button, ('core:MiniPause\n', 'core:MiniBlack\n', 'core:FDS\n'))
        self.buttons.append(button.strip())
        self.assertRegex(nonce, '^[a-zA-Z0-9-]{1,64}$')
        self.assertNotIn(nonce, self.nonces)
        self.nonces.append(nonce)
        self.commands.append(action)
        self.reply(nonce)

    async def test_fds_is_one_tap_even_if_confirmation_is_lost(self):
        await pause.flip_disk('42')
        self.reply = lambda nonce: None
        with self.assertRaises(TimeoutError):
            await pause.flip_disk('42')
        with self.assertRaises(ValueError):
            await pause.flip_disk('43')
        self.assertEqual(self.commands, ['tap', 'tap'])
        self.assertEqual(self.buttons, ['core:FDS', 'core:FDS'])

    async def test_real_hold_and_release(self):
        self.assertTrue(pause.supported())
        self.assertFalse(self.commands)
        await pause.set_paused(True)
        await pause.set_paused(False)
        self.assertEqual(self.commands, ['down', 'up'])
        self.assertEqual(self.buttons, ['core:MiniPause'] * 2)

    async def test_black_is_independent_of_pause(self):
        await pause.set_paused(True)
        await pause.set_black(True)
        await pause.set_paused(False)
        await pause.set_black(False)
        self.assertEqual(self.buttons, ['core:MiniPause', 'core:MiniBlack'] * 2)
        self.assertEqual(self.commands, ['down', 'down', 'up', 'up'])

    async def test_black_refusal_only_releases_black(self):
        self.reply = lambda nonce: self.ack(nonce, 'unknown' if self.commands[-1] == 'down' else 'ok')
        with self.assertRaisesRegex(ValueError, 'unknown'):
            await pause.set_black(True)
        self.assertEqual(self.buttons, ['core:MiniBlack'] * 2)
        self.assertEqual(self.commands, ['down', 'up'])

    async def test_black_invalid_state_or_wrong_core(self):
        with self.assertRaises(ValueError):
            await pause.set_black(1)
        self.cmdline('/media/fat/_Console/NES.rbf')
        with self.assertRaises(ValueError):
            await pause.set_black(True)
        self.assertEqual(self.commands, [])

    async def test_mgl_only_if_no_conflicting_rbf(self):
        self.mgl.write_text('<mistergamedescription><rbf>linux/classic-mini/core/NES</rbf>'
                            '</mistergamedescription>')
        self.cmdline('', str(self.mgl))
        self.assertTrue(pause.supported())
        self.cmdline('/media/fat/_Console/NES.rbf', str(self.mgl))
        self.assertFalse(pause.supported())
        self.cmdline(str(self.mgl))
        for data in ('broken', '<mistergamedescription><rbf>_Console/NES</rbf></mistergamedescription>',
                     '<mistergamedescription><rbf>linux/classic-mini/core/NES</rbf>'
                     '<rbf>_Console/NES</rbf></mistergamedescription>'):
            self.mgl.write_text(data)
            self.assertFalse(pause.supported())
        self.assertFalse(self.commands)

    async def test_no_input_on_other_core_or_invalid_process(self):
        for path, invalid in ((pause.CORE, b'MENU'), (self.capabilities, b'1 42 kiosk'),
                              (self.capabilities, b'1 999 input'), (self.capabilities, b'2 42 input'),
                              (self.main / 'comm', b'MiSTer'),
                              (self.main / 'cmdline', b'MiSTer_Zaparoo\0_Console/NES.rbf\0')):
            with self.subTest(path=path, invalid=invalid):
                original = path.read_bytes()
                path.write_bytes(invalid)
                self.assertFalse(pause.supported())
                for on in [True, False]:
                    with self.assertRaises((ValueError, OSError)):
                        await pause.set_paused(on)
                path.write_bytes(original)
        self.assertFalse(self.commands)

    async def test_stale_nonce_or_wrong_pid_cannot_confirm_press(self):
        for wrong in (lambda nonce: self.ack('old'), lambda nonce: self.ack(nonce, pid=999)):
            self.reply = lambda nonce: wrong(nonce) if self.commands[-1] == 'down' else self.ack(nonce)
            with self.assertRaises(TimeoutError):
                await pause.set_paused(True)
            self.assertEqual(self.commands[-2:], ['down', 'up'])

    async def test_refusal_propagates_even_when_release_succeeds(self):
        for status in ('unknown', 'osd', 'unavailable', 'bad'):
            self.reply = lambda nonce: self.ack(nonce, status if self.commands[-1] == 'down' else 'ok')
            with self.assertRaisesRegex(ValueError, status):
                await pause.set_paused(True)
            self.assertEqual(self.commands[-2:], ['down', 'up'])

    async def test_release_retry_and_permanent_failure(self):
        self.reply = lambda nonce: self.ack(nonce) if len(self.commands) == 2 else None
        await pause.set_paused(False)
        self.assertEqual(self.commands, ['up', 'up'])
        with self.assertRaises(TimeoutError):
            await pause.set_paused(False)
        self.assertEqual(self.commands, ['up'] * 4)

    async def test_cancelled_press_releases_before_returning(self):
        self.reply = lambda nonce: self.ack(nonce) if self.commands[-1] == 'up' else None
        task = asyncio.create_task(pause.set_paused(True))
        await asyncio.sleep(0)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(self.commands, ['down', 'up'])

    async def test_do_not_retry_after_core_change(self):
        def switched(nonce):
            self.ack(nonce)
            self.capabilities.write_text('1 43 input kiosk')
            self.main.rename(pause.PROC / '43')

        self.reply = switched
        with self.assertRaises(ValueError):
            await pause.set_paused(True)
        self.assertEqual(self.commands, ['down'])

    async def test_commands_are_serialized_until_ack(self):
        self.reply = lambda nonce: asyncio.get_running_loop().call_soon(self.ack, nonce)
        await asyncio.gather(pause.set_paused(True), pause.set_paused(False))
        self.assertEqual(self.commands, ['down', 'up'])
