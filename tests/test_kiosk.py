import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch, call

from mister import kiosk


class KioskTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        for name in ("ENABLED", "RESTORE", "SETTINGS", "CAPABILITIES", "COMMAND"):
            setting = patch.object(kiosk, name, Path(temp.name) / name)
            setting.start()
            self.addCleanup(setting.stop)
        self.set_state(False)
        self.k = kiosk.Kiosk()

    def set_state(self, enabled):
        kiosk.SETTINGS.write_bytes(bytes([1, int(enabled)]) + bytes(14))

    @patch.object(kiosk, "request_kiosk")
    def test_only_change_when_requested(self, request):
        self.k.update(True)
        self.k.update(False)
        kiosk.ENABLED.touch()
        self.set_state(True)
        self.k.update(True)
        self.k.update(False)
        self.k.close()
        request.assert_not_called()
        self.assertFalse(kiosk.RESTORE.exists())

    @patch.object(kiosk, "request_kiosk")
    def test_restore_when_disabled_or_after_crash(self, request):
        kiosk.ENABLED.touch()
        for crash in (False, True):
            with self.subTest(crash=crash):
                request.reset_mock()
                self.k.update(True)
                self.assertTrue(kiosk.RESTORE.exists())
                request.assert_called_once_with(True)
                self.set_state(True)
                self.k.retry_at = 0
                self.k.update(True)
                self.k.update(True)
                if crash:
                    self.k = kiosk.Kiosk()
                self.k.update(False)
                self.assertEqual(request.call_args_list, [call(True), call(False)])
                self.assertTrue(kiosk.RESTORE.exists())
                self.set_state(False)
                self.k.retry_at = 0
                self.k.update(False)
                self.assertFalse(kiosk.RESTORE.exists())

    @patch.object(kiosk, "request_kiosk")
    def test_stop_before_on_acknowledgement(self, request):
        kiosk.ENABLED.touch()
        self.k.update(True)
        self.k.retry_at = 0
        self.k.update(False)
        self.assertEqual(request.call_args_list, [call(True), call(False)])
        self.k.retry_at = 0
        self.k.update(False)
        self.assertFalse(kiosk.RESTORE.exists())

    @patch.object(kiosk, "request_kiosk")
    def test_unsupported_layout_and_missing_fifo(self, request):
        kiosk.ENABLED.touch()
        kiosk.SETTINGS.write_bytes(b"bad")
        self.k.update(True)
        request.assert_not_called()
        self.assertFalse(kiosk.RESTORE.exists())
        self.set_state(False)
        request.side_effect = OSError("no reader")
        self.k.retry_at = 0
        self.k.update(True)
        request.assert_called_once_with(True)
        self.k.retry_at = 0
        self.k.update(False)
        self.assertFalse(kiosk.RESTORE.exists())

    def test_refuse_unknown_commands_or_stale_pid(self):
        for line in ("1 1234 osd", "2 123 kiosk", "1 notpid kiosk", "1 999999999 kiosk"):
            kiosk.CAPABILITIES.write_text(line)
            with self.assertRaises((ValueError, OSError)):
                kiosk.request_kiosk(True)
        self.assertFalse(kiosk.COMMAND.exists())

    @unittest.skipUnless(hasattr(os, "mkfifo"), "Needs a Linux FIFO")
    def test_real_fifo_with_temporary_config(self):
        os.mkfifo(kiosk.COMMAND)
        kiosk.CAPABILITIES.write_text(f"1 {os.getpid()} kiosk")
        real_read_text = Path.read_text
        def read_text(path):
            if path == Path(f"/proc/{os.getpid()}/comm"):
                return "MiSTer_Zaparoo\n"
            return real_read_text(path)
        with patch.object(Path, "read_text", read_text):
            fd = os.open(kiosk.COMMAND, os.O_RDONLY | os.O_NONBLOCK)
            try:
                kiosk.request_kiosk(True)
                kiosk.request_kiosk(False)
                self.assertEqual(os.read(fd, 100), b"zaparoo_kiosk on\nzaparoo_kiosk off\n")
            finally:
                os.close(fd)
            with self.assertRaises(OSError):
                kiosk.request_kiosk(True)

