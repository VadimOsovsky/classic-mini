import asyncio
import struct
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

if sys.platform == "win32":
    sys.modules["fcntl"] = Mock()

from mister import classic_mini as mini
from mister import tablet

READY = b"ready nes 1\n"


def event(code, value, kind=mini.EV_KEY):
    return mini.SOURCE_EVENT.pack(0, 0, kind, code, value)


def in_game(device):
    device.route("game")
    return device


class PowerFeedTests(unittest.TestCase):
    def test_kiosk_only_during_a_live_identified_session(self):
        with patch.object(mini, "running_pid", return_value=42), patch.object(mini, "STATE") as state:
            for value in ("42 nes", "42 famicom", "42 stopping"):
                state.read_text.return_value = value
                self.assertTrue(mini.session_active())
            for value in ("42 unknown", "42 off", "42 connecting", "43 nes", "bad", ""):
                state.read_text.return_value = value
                self.assertFalse(mini.session_active())
            state.read_text.return_value = "42 connecting"
            self.assertEqual(mini.session_active("42"), "42")
            self.assertIsNone(mini.session_active("43"))

    def test_core_and_launch_guard(self):
        with TemporaryDirectory() as root, patch.object(mini, "CORE", Path(root) / "core"), \
                patch.object(mini, "LAUNCHING", Path(root) / "launching"), \
                patch.object(mini, "PAUSED", Path(root) / "paused"), \
                patch.object(mini.time, "monotonic", return_value=30):
            self.assertIsNone(mini.input_target("nes"))
            mini.CORE.write_text("MENU\n")
            for state in ("unknown", "connecting", "off", "stopping"):
                self.assertIsNone(mini.input_target(state))
            self.assertEqual(mini.input_target("nes"), "menu")
            mini.LAUNCHING.write_text("40")
            self.assertIsNone(mini.input_target("famicom"))
            mini.CORE.write_text("NES")
            self.assertIsNone(mini.input_target("nes"))
            mini.LAUNCHING.write_text("29")
            self.assertEqual(mini.input_target("nes"), "game")
            mini.CORE.write_text("")
            self.assertIsNone(mini.input_target("nes"))

    def test_snapshot_handles_usb_loss_and_pid_reuse(self):
        with TemporaryDirectory() as root:
            proc = Path(root)
            state = proc / "console"
            self.assertEqual(tablet.current(state, proc), "off")
            (proc / "123").mkdir()
            cmd = proc / "123/cmdline"
            cmd.write_bytes(b"python3\0" + tablet.WORKER + b"\0--start\0")
            for value in ("nes", "famicom", "off", "unknown", "connecting", "stopping"):
                state.write_text("123 " + value)
                self.assertEqual(tablet.current(state, proc), value)
            state.write_text("123 nes")
            cmd.write_bytes(b"another-process\0")
            self.assertEqual(tablet.current(state, proc), "off")
            cmd.unlink()
            self.assertEqual(tablet.current(state, proc), "off")


class PausedInputTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        for name in ("CORE", "LAUNCHING", "PAUSED", "CAPABILITIES", "PROC"):
            change = patch.object(mini, name, Path(temp.name) / name)
            change.start()
            self.addCleanup(change.stop)
        mini.CORE.write_text("NES\n")
        mini.PAUSED.write_text("17 42\n")
        mini.CAPABILITIES.write_text("1 17 kiosk input\n")
        self.comm = mini.PROC / "17/comm"
        self.cmd = mini.PROC / "42/cmdline"
        self.comm.parent.mkdir(parents=True)
        self.cmd.parent.mkdir()
        self.comm.write_text("MiSTer_Zaparoo\n")
        self.cmd.write_bytes(b"python3\0-B\0-u\0" + mini.TABLET + b"\0")

    def test_only_live_nes_pause_routes_to_tablet(self):
        self.assertTrue(mini.valid_paused())
        for model in ("nes", "famicom"):
            self.assertEqual(mini.input_target(model), "menu")
        self.assertIsNone(mini.input_target("stopping"))
        mini.CORE.write_text("SNES")
        self.assertFalse(mini.valid_paused())
        self.assertEqual(mini.input_target("famicom"), "game")
        mini.CORE.write_text("MENU")
        self.assertFalse(mini.valid_paused())
        self.assertEqual(mini.input_target("famicom"), "menu")
        mini.CORE.write_text("NES")
        mini.PAUSED.unlink()
        self.assertEqual(mini.input_target("famicom"), "game")

    def test_core_name_lags_main_restart_or_tablet_pid_is_reused(self):
        for path, invalid in ((mini.CAPABILITIES, b"1 18 kiosk input"),
                              (mini.CAPABILITIES, b"1 17 kiosk"),
                              (mini.CAPABILITIES, b"2 17 input"),
                              (mini.PAUSED, b"17"), (mini.PAUSED, b"17 ../42"),
                              (self.comm, b"MiSTer"), (self.cmd, b"cat\0" + mini.TABLET + b"\0"),
                              (self.cmd, b"python3\0" + mini.TABLET + b".old\0")):
            with self.subTest(path=path, invalid=invalid):
                original = path.read_bytes()
                path.write_bytes(invalid)
                self.assertFalse(mini.valid_paused())
                self.assertEqual(mini.input_target("nes"), "game")
                path.write_bytes(original)
        self.cmd.unlink()
        self.assertEqual(mini.input_target("famicom"), "game")

    @patch.object(mini, "exit_game")
    @patch.object(mini.time, "monotonic", return_value=30)
    def test_launch_guard_precedes_pause_but_power_exits_paused_game(self, clock, exit_game):
        mini.LAUNCHING.write_text("40")
        self.assertIsNone(mini.input_target("famicom"))
        mini.Power().forward(1, 116, 0)
        exit_game.assert_not_called()
        mini.LAUNCHING.write_text("29")
        self.assertEqual(mini.input_target("famicom"), "menu")
        stop = Mock()
        power = mini.Power(stop)
        power.forward(1, 116, 0)
        power.forward(1, 116, 1)
        stop.assert_called_once_with()
        exit_game.assert_called_once_with()


class FeedEvents(unittest.IsolatedAsyncioTestCase):
    async def test_only_region_aware_menus_receive_region_events(self):
        for model, default, alternate in [('nes', 'us', 'eu'), ('famicom', 'jp', 'dendy')]:
            await self.check_region_events(model, default, alternate)

    async def check_region_events(self, model, default, alternate):
        for suffix in ("", "?region=1"):
            with self.subTest(model=model, suffix=suffix), TemporaryDirectory() as folder:
                ws = Mock(path="/classic-mini/ws" + suffix, closed=False)
                messages = []
                points = Path(folder) / "points"
                points.mkdir()

                async def send(value):
                    messages.append(value)
                    if value.startswith("masks "):
                        if messages.count(value) == 1:
                            (points.parent / (model + "-region")).write_text(alternate)
                            tablet.broadcast(b"region")
                        else:
                            ws.closed = True

                ws.send = send
                with patch.object(tablet, "current", return_value=model), \
                        patch.object(tablet, "SETTINGS", None), \
                        patch.object(tablet.mini_usb, "session", return_value=('42', 123)), \
                        patch.object(tablet.mini_usb, "transfer", return_value=b''), \
                        patch.object(tablet.LAUNCH, "mode", return_value="menu"), \
                        patch.object(tablet.slots, "POINTS", points):
                    await asyncio.wait_for(tablet.send_state(ws), 1)
                expected = [model, "point -", "menu", "masks {}", "masks {}"]
                if suffix:
                    expected.insert(1, "region " + default)
                    expected.insert(2, "settings -")
                    expected.insert(-1, "region " + alternate)
                self.assertEqual(messages, expected)

    async def test_slow_client_resyncs_instead_of_losing_key_up(self):
        queue = asyncio.Queue(maxsize=2)
        tablet.enqueue(queue, b"key 1 705 0")
        tablet.enqueue(queue, b"state")
        tablet.enqueue(queue, b"key 1 305 1")
        self.assertEqual(queue.get_nowait(), b"resync")
        self.assertTrue(queue.empty())

    def test_power_is_recorded_even_if_tablet_disconnected(self):
        sock = Mock()
        sock.recv.return_value = b"42 state"
        with patch.object(tablet, "current", return_value="stopping"), \
                patch.object(tablet, "LAUNCH") as launch:
            tablet.distribute(sock)
            self.assertIs(launch.cancelled, True)

    async def test_only_live_menu_buttons_reach_socket(self):
        messages = []
        sock = Mock()
        ws = Mock(path="/classic-mini/ws", closed=False)

        async def send(value):
            messages.append(value)
            if value.startswith("key"):
                ws.closed = True
                return
            for packet, mode in [(b"33 key 1 304 1", "menu"),
                                 (b"42 key 1 304 0", "playing CLV-P-HAAAJ"),
                                 (b"42 key 2 704 1", "menu")]:
                sock.recv.return_value = packet
                current_mode.return_value = mode
                tablet.distribute(sock)

        ws.send = send
        with patch.object(tablet, "current", return_value="famicom"), \
                patch.object(tablet.LAUNCH, "mode", return_value="menu") as current_mode, \
                patch.object(tablet.slots, "POINTS", Path("/nonexistent-classic-mini-points")), \
                patch.object(tablet, "STATE") as state:
            state.read_bytes.return_value = b"42 famicom\n"
            await asyncio.wait_for(tablet.send_state(ws), 1)
        self.assertEqual(messages, ["famicom", "point -", "menu", "key 2 704 1"])
        self.assertFalse(tablet.CLIENTS)


class ReceiverTests(unittest.TestCase):
    def test_only_gamepad_interface_of_matching_receiver(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for name, vendor, product, label, axes, bus in [
                ("event0", "2dc8", "3106", "8BitDo Receiver", "3003f", "0003"),
                ("event1", "2dc8", "3106", "8BitDo Receiver", "1 0", "0003"),
                ("event2", "2dc8", "3106", "Other controller", "3003f", "0003"),
                ("event3", "2dc8", "ffff", "8BitDo Receiver", "3003f", "0003"),
                ("event4", "ffff", "3106", "8BitDo Receiver", "3003f", "0003"),
                ("event5", "057e", "2009", "Pro Controller", "3001b", "0003"),
                ("event6", "057e", "2009", "Pro Controller", "3f", "0003"),  # IMU
                ("event7", "057e", "2009", "Pro Controller", "3001b", "0005"),
                ("event8", "057e", "2009", "Pro Controller", "invalid", "0003"),
            ]:
                device = root / name / "device"
                (device / "id").mkdir(parents=True)
                (device / "id/vendor").write_text(vendor)
                (device / "id/product").write_text(product)
                (device / "id/bustype").write_text(bus)
                (device / "capabilities").mkdir()
                (device / "capabilities/abs").write_text(axes)
                (device / "device").mkdir()
                (device / "product").write_text(label)
            (root / "event9").mkdir()  # Disconnected while scanning.
            self.assertEqual(list(mini.receiver_paths(root)),
                             [Path("/dev/input/event0"), Path("/dev/input/event5")])

    @patch.object(mini.fcntl, "ioctl")
    def test_nso_famicom_snapshots_in_clovercon_order(self, ioctl):
        for key, x, y, expected in [
            (305, 0, 0, {304}), (304, 0, 0, {305}), (314, 0, 0, {314}),
            (315, 0, 0, {315}), (310, -1, 0, {704}), (310, 1, 0, {705}),
            (310, 0, -1, {706}), (310, 0, 1, {707}), (305, 1, -1, {304, 705, 706}),
            (310, 0, 0, set()),
        ]:
            ioctl.side_effect = [(1 << key).to_bytes(96, "little"),
                                 struct.pack("i20x", x), struct.pack("i20x", y)]
            self.assertEqual(mini.receiver_buttons(9), expected)
        self.assertEqual([call.args[1] for call in ioctl.call_args_list[-3:]],
                         [0x80604518, 0x80184550, 0x80184551])

    @patch.object(mini, "notify_tablet")
    @patch.object(mini, "receiver_buttons")
    @patch.object(mini, "receiver_paths")
    def test_two_receivers_held_keys_unplug_and_reconnect(self, paths, buttons, notify):
        first, second = Mock(), Mock()
        paths.return_value = [first, second]
        menus = [mini.MenuButtons(1), mini.MenuButtons(2)]
        receivers = mini.Receivers(menus)

        def poll(*snapshots):
            buttons.side_effect = snapshots
            for menu, keys in receivers.changes():
                menu.update(keys, wireless=True)

        buttons.side_effect = [{304}, set()]
        receivers.scan(0)
        poll({304}, set())
        notify.assert_not_called()
        poll(set(), {705})
        poll({304}, {705})
        menus[0].update({304})
        poll(OSError(), {705})
        first.open.return_value.close.assert_called_once()
        menus[0].update(set())
        buttons.side_effect = [set()]
        receivers.scan(1)
        poll({705}, {707})
        receivers.close()
        self.assertEqual([call.args[0] for call in notify.call_args_list], [
            "key 2 705 1", "key 1 304 1", "key 1 304 0",
            "key 1 707 1", "key 2 705 0", "key 1 707 0"])
        self.assertFalse(receivers.devices)


class InputTests(unittest.TestCase):
    def setUp(self):
        core = patch.object(mini, "CORE")
        core.start().read_text.return_value = "OTHER"
        self.addCleanup(core.stop)
        for marker in ('launch_pending', 'valid_paused'):
            guard = patch.object(mini, marker, return_value=False)
            guard.start()
            self.addCleanup(guard.stop)
        for target in ("os.open", "os.close", "os.write", "fcntl.ioctl"):
            mock = patch("mister.classic_mini." + target)
            mock.start()
            self.addCleanup(mock.stop)
        mini.os.open.side_effect = [10, 11, 12, 13]
        mini.os.write.side_effect = lambda fd, data: len(data)

    @patch.object(mini, "notify_tablet")
    def test_nes_reset_tap_suspends_even_without_a_browser(self, notify):
        mini.CORE.read_text.return_value = "NES"
        reset = in_game(mini.Reset())
        for value in (1, 2, 1, 0):
            reset.forward(1, 102, value)
        notify.assert_called_once_with("reset")
        self.assertFalse(self.reports(10))

    @patch.object(mini, "notify_tablet")
    @patch.object(mini, "valid_paused", return_value=True)
    @patch.object(mini, "launch_pending", return_value=False)
    def test_reset_ignored_when_pause_starts_during_input_poll(self, loading, paused, notify):
        mini.CORE.read_text.return_value = "NES"
        reset = in_game(mini.Reset())
        reset.forward(1, 102, 1)
        reset.route("menu")
        reset.forward(1, 102, 0)
        reset.forward(1, 102, 1)
        reset.forward(1, 102, 0)
        paused.return_value = False
        reset.route("game")
        loading.return_value = True
        reset.forward(1, 102, 1)
        reset.forward(1, 102, 0)
        notify.assert_not_called()
        loading.return_value = False
        reset.forward(1, 102, 1)
        notify.assert_called_once_with("reset")
        self.assertFalse(self.reports(10))

    def reports(self, fd):
        return [r[2:] for (out, data), _ in mini.os.write.call_args_list
                if out == fd and len(data) < 1024
                for r in mini.HOST_EVENT.iter_unpack(data)]

    @patch.object(mini, "notify_tablet")
    @patch.object(mini, "valid_paused", return_value=False)
    @patch.object(mini, "launch_pending", return_value=False)
    def test_pause_resume_releases_held_buttons_on_old_destination(self, loading, paused, notify):
        mini.CORE.read_text.return_value = "NES"
        pad = mini.Pad(1)
        pad.route(mini.input_target("famicom"))
        pad.forward(1, 304, 1)
        paused.return_value = True
        pad.route(mini.input_target("famicom"))
        pad.forward(1, 304, 0)
        notify.assert_not_called()
        pad.forward(1, 315, 1)
        loading.return_value = True
        pad.route(mini.input_target("famicom"))
        loading.return_value = paused.return_value = False
        pad.route(mini.input_target("famicom"))
        pad.forward(1, 315, 0)
        self.assertEqual(self.reports(10), [(1, 305, 1), (1, 305, 0), (0, 0, 0)])
        self.assertEqual([c.args[0] for c in notify.call_args_list], ["key 1 315 1", "key 1 315 0"])

    @patch.object(mini, "notify_tablet")
    def test_both_pads_and_reset_change_destinations_cleanly(self, notify):
        first, second, reset = mini.Pad(1), mini.Pad(2), mini.Reset()
        def route(target):
            for device in first, second, reset:
                device.route(target)
        route("menu")
        first.forward(1, 305, 1)
        second.forward(1, 704, 1)
        first.forward(0, 0, 0)
        reset.forward(1, 102, 1)
        second.close()
        first.route(None)
        self.assertEqual([c.args[0] for c in notify.call_args_list], [
            "key 1 305 1", "key 2 704 1", "key 2 704 0", "key 1 305 0"])
        for fd in (10, 11, 12):
            self.assertFalse(self.reports(fd))
        notify.reset_mock()
        second = mini.Pad(2)
        first.forward(1, 315, 1)
        route("game")
        first.forward(1, 305, 0)
        first.forward(1, 315, 0)
        self.assertFalse(self.reports(10))
        first.forward(1, 304, 1)
        second.forward(1, 706, 1)
        reset.forward(1, 102, 1)
        reset.forward(1, 102, 0)
        route("menu")
        self.assertEqual(self.reports(10), [(1, 305, 1), (1, 305, 0), (0, 0, 0)])
        self.assertEqual(self.reports(13)[-3:], [(3, 16, 0), (3, 17, 0), (0, 0, 0)])
        self.assertIsNone(reset.release_at)
        self.assertEqual(len(self.reports(12)), 8)
        second.forward(1, 706, 0)
        first.forward(1, 304, 0)
        notify.assert_not_called()

    def test_independent_pads_fragmented_input_and_disconnect(self):
        first = mini.Channel("controller1", lambda: in_game(mini.Pad(1)))
        second = mini.Channel("controller2", lambda: in_game(mini.Pad(2)))
        stream = READY + event(704, 1) + event(706, 1) + event(304, 1) + event(0, 0, 0)
        for byte in stream:
            first.feed(bytes([byte]))
        second.feed(READY + event(705, 1) + event(305, 1) + event(305, 2))
        first.close()
        second.feed(event(707, 1) + event(305, 0) + event(0, 0, 0))
        self.assertEqual(self.reports(10), [(3, 16, -1), (3, 17, 0), (3, 16, -1),
                                            (3, 17, -1), (1, 305, 1), (0, 0, 0),
                                            (1, 305, 0), (3, 16, 0), (3, 17, -1),
                                            (3, 16, 0), (3, 17, 0), (0, 0, 0)])
        self.assertEqual(self.reports(11), [(3, 16, 1), (3, 17, 0), (1, 304, 1),
                                            (3, 16, 1), (3, 17, 1), (1, 304, 0), (0, 0, 0)])
        mini.os.close.assert_called_once_with(10)

    def test_reconnect_discards_incomplete_events(self):
        channel = mini.Channel("pad", lambda: in_game(mini.Pad(1)))
        channel.feed(READY + event(314, 1)[:5])
        channel.close()
        channel.feed(READY + event(315, 1) + event(314, 0))
        self.assertEqual(self.reports(11), [(1, 315, 1)])

    def test_detect_famicom_from_split_header(self):
        channel = mini.Channel("reset", lambda: in_game(mini.Reset()))
        channel.feed(b"ready fam")
        self.assertIsNone(channel.model)
        channel.feed(b"icom 3\n" + event(102, 1))
        self.assertEqual(channel.model, "famicom")
        self.assertEqual(self.reports(10)[0], (1, 29, 1))

    @patch.object(mini, "opened_by_mister", return_value=True)
    def test_require_all_connected_pads(self, opened):
        pads = [mini.Pad(1), mini.Pad(2)]
        self.assertFalse(mini.pads_ready("nes", 0, []))
        self.assertFalse(mini.pads_ready("famicom", 1, pads[:1]))
        self.assertFalse(mini.pads_ready("nes", 3, pads[1:]))
        self.assertTrue(mini.pads_ready("nes", 1, pads[:1]))
        self.assertTrue(mini.pads_ready("nes", 2, pads[1:]))
        self.assertTrue(mini.pads_ready("famicom", 3, pads))
        opened.return_value = False
        self.assertFalse(mini.pads_ready("famicom", 3, pads))

    @patch.object(mini, "notify_tablet")
    @patch.object(mini, "opened_by_mister", return_value=True)
    @patch.object(mini, "receiver_buttons")
    @patch.object(mini, "receiver_paths")
    @patch.object(mini, "publish")
    @patch.object(mini, "stop_process")
    @patch.object(mini.subprocess, "Popen")
    @patch.object(mini.select, "select")
    @patch.object(mini.os, "read")
    def test_wireless_menu_pause_and_no_duplicate_game_input(
            self, read, select, popen, stop, publish, paths, buttons, opened, notify):
        readers = [Mock() for _ in range(4)]
        popen.side_effect = readers
        read.side_effect = [READY, b"", READY, READY]
        path = Mock()
        paths.return_value = [path]
        buttons.side_effect = [set(), {305}, {305, 315}, {315}, set(), {704}]
        bridge = Mock(pid=100)
        bridge.is_alive.side_effect = [True] * 7 + [False]
        mini.CORE.read_text.return_value = "MENU"

        def wait(streams, write, error, timeout):
            step = select.call_count
            if step == 1:
                return streams, [], []
            if step == 3:
                mini.CORE.read_text.return_value = "NES"
                mini.launch_pending.return_value = True
            if step == 4:
                mini.launch_pending.return_value = False
            if step == 5:
                mini.valid_paused.return_value = True
            return [], [], []

        select.side_effect = wait
        with patch.object(mini, "attached", return_value=("1-1.1", "5")):
            mini.forward_inputs(bridge, False, mini.Power())
        self.assertEqual([call.args[0] for call in notify.call_args_list], [
            "key 1 305 1", "key 1 305 0", "key 1 704 1", "key 1 704 0"])
        self.assertEqual(path.open.return_value.close.call_count, 2)
        self.assertFalse(self.reports(10))

    @patch.object(mini, "notify_tablet")
    @patch.object(mini, "opened_by_mister", return_value=True)
    @patch.object(mini, "publish")
    @patch.object(mini, "stop_process")
    @patch.object(mini.subprocess, "Popen")
    @patch.object(mini.select, "select")
    @patch.object(mini.os, "read")
    def test_event_loop_with_no_second_controller(self, read, select, popen, stop, publish, opened, notify):
        readers = [Mock() for _ in range(4)]
        popen.side_effect = readers
        bridge = Mock(pid=100)
        bridge.is_alive.side_effect = [True, True, True, False]
        select.side_effect = [
            ([reader.stdout for reader in readers[:2]], [], []),
            ([reader.stdout for reader in readers[2:]], [], []),
            ([readers[0].stdout], [], []),
        ]
        read.side_effect = [READY + event(304, 1), b"", READY, READY,
                            event(304, 0) + event(705, 1) + event(705, 0) + event(0, 0, 0)]
        with patch.object(mini, "attached", return_value=("1-1.1", "5")), \
                patch.object(mini, "CORE") as core:
            core.read_text.return_value = "MENU"
            power = mini.Power()
            mini.forward_inputs(bridge, debug=False, power=power)
            self.assertEqual(power.ready_usb, ("1-1.1", "5"))
        opened.assert_called_once()
        self.assertEqual(self.reports(10), [])
        self.assertEqual(stop.call_count, 4)
        self.assertEqual([c.args[0] for c in notify.call_args_list], ["key 1 705 1", "key 1 705 0"])
        self.assertEqual([c.args[0] for c in publish.call_args_list], ["nes"])
        self.assertEqual(mini.os.close.call_count, 2)

    @patch.object(mini.time, "sleep")
    @patch.object(mini, "attached")
    @patch.object(mini, "exit_game")
    def test_physical_detach_only_after_ready_and_never_twice(self, exit_game, attached, sleep):
        mini.CORE.read_text.return_value = "NES"
        usb = ("1-1.1", "5")
        stopping = Mock()
        power = mini.Power(stopping)
        power.check_detach()
        attached.assert_not_called()
        power.ready_usb = attached.return_value = usb
        power.check_detach()  # manual stop or network failure
        stopping.assert_not_called()
        exit_game.assert_not_called()
        attached.side_effect = [usb, usb, ("1-1.1", "6")]
        power.check_detach()
        power.check_detach()
        stopping.assert_called_once()
        exit_game.assert_called_once()

    @patch.object(mini, "publish")
    @patch.object(mini, "exit_game")
    def test_unplug_while_paused_exits_before_off_even_on_watcher_signal(self, exit_game, publish):
        mini.CORE.read_text.return_value = "NES"
        mini.valid_paused.return_value = True
        events = []
        publish.side_effect = events.append
        exit_game.side_effect = lambda: events.append("exit")

        def interrupted(bridge, debug, power):
            power.ready_usb = ("1-1.1", "5")
            power.notify = lambda: mini.publish("stopping")
            raise KeyboardInterrupt

        with patch.object(mini, "attached", return_value=None), \
                patch.object(mini, "forward_inputs", interrupted), \
                patch.object(mini, "stop_child"), patch.object(mini, "STATE"), \
                patch.object(mini.signal, "signal"), patch.object(mini.multiprocessing, "get_context") as ctx:
            ctx.return_value.Pipe.return_value = (Mock(), Mock())
            with self.assertRaises(KeyboardInterrupt):
                mini.run_session()
        self.assertEqual(events, ["connecting", "stopping", "exit", "off"])

    @patch.object(mini, "stop_process")
    def test_silent_channel_retries_only_before_first_header(self, stop):
        channel = mini.Channel("controller1", lambda: mini.Pad(1))
        channel.reader = Mock()
        channel.open_until = 5
        channel.feed(b"rea")
        channel.check_open(4.99)
        stop.assert_not_called()
        channel.check_open(5)
        self.assertIsNone(channel.reader)
        self.assertFalse(channel.buffer)
        channel.reader = Mock()
        channel.feed(READY)
        channel.check_open(60)
        stop.assert_called_once()
        self.assertIsNotNone(channel.device)

    @patch.object(mini.time, "sleep")
    @patch.object(mini, "attached")
    @patch.object(mini.time, "monotonic", return_value=30)
    def test_power_waits_for_usb_removal_or_new_device(self, clock, attached, sleep):
        usb = ("1-1.1", "5")
        for replacement in (None, ("1-1.1", "6")):
            power = mini.Power()
            power.triggered_at = 26
            attached.side_effect = [usb, usb, replacement]
            sleep.reset_mock()
            self.assertTrue(power.wait_for_detach(usb))
            self.assertEqual(sleep.call_count, 2)
        power.triggered_at = 22
        attached.side_effect = [usb]
        self.assertFalse(power.wait_for_detach(usb))

    @patch.object(mini, "CORE")
    @patch.object(mini, "attached", return_value=("1-1.1", "7"))
    @patch.object(mini, "opened_by_mister", return_value=True)
    @patch.object(mini, "publish")
    @patch.object(mini, "stop_process")
    @patch.object(mini.subprocess, "Popen")
    @patch.object(mini.select, "select")
    @patch.object(mini.os, "read")
    def test_power_without_disconnect_reopens_all_inputs(self, read, select, popen,
                                                          stop, publish, opened, attached, core):
        core.read_text.return_value = "MENU"
        readers = [Mock() for _ in range(8)]
        popen.side_effect = readers
        bridge = Mock(pid=100)
        bridge.is_alive.side_effect = [True, True, True, False, False, False]
        select.side_effect = [
            ([reader.stdout for reader in readers[:4]], [], []),
            ([readers[3].stdout], [], []),
            ([reader.stdout for reader in readers[4:]], [], []),
        ]
        read.side_effect = [READY, b"", READY, READY, event(116, 0), READY, b"", READY, READY]
        with patch.object(mini.Power, "wait_for_detach", return_value=False), \
                patch.object(mini.signal, "signal"), patch.object(mini, "STATE"), \
                patch.object(mini.multiprocessing, "get_context") as ctx:
            ctx.return_value.Process.return_value = bridge
            ctx.return_value.Pipe.return_value = (Mock(), Mock())
            mini.run_session()
        self.assertEqual([c.args[0] for c in publish.call_args_list],
                         ["connecting", "nes", "stopping", "connecting", "nes", "off"])
        self.assertEqual(opened.call_count, 2)
        self.assertEqual(stop.call_count, 8)

    @patch.object(mini.time, "monotonic", return_value=1)
    def test_reset_tap_does_not_block_pad(self, clock):
        reset = mini.Channel("reset", lambda: in_game(mini.Reset()))
        reset.feed(READY + event(102, 1) + event(102, 2) + event(102, 0))
        reset.device.tick(1.039)
        self.assertEqual(self.reports(10), [(1, 29, 1), (1, 56, 1), (1, 100, 1), (0, 0, 0)])
        in_game(mini.Pad(2)).forward(1, 304, 1)
        self.assertEqual(self.reports(11), [(1, 305, 1)])
        reset.device.tick(1.04)
        self.assertEqual(self.reports(10)[4:], [(1, 100, 0), (1, 56, 0), (1, 29, 0), (0, 0, 0)])

    def test_reset_release_on_disconnect(self):
        channel = mini.Channel("reset", lambda: in_game(mini.Reset()))
        channel.feed(READY + event(102, 1) + event(102, 1))
        channel.close()
        self.assertEqual(len(self.reports(10)), 8)
        self.assertEqual(self.reports(10)[-2], (1, 29, 0))

    @patch.object(mini, "urlopen")
    @patch.object(mini, "CORE")
    def test_power_exits_only_nes_once(self, core, request):
        for name in ("NES", "NES_PAL", "NES_Dendy", "MENU", "SNES"):
            core.read_text.return_value = name + "\n"
            request.reset_mock()
            notify = Mock()
            power = mini.Power(notify)
            power.ready_usb = ("1-1.1", "5")
            channel = mini.Channel("power", lambda: power)
            channel.feed(READY + event(116, 2) + event(102, 1))
            request.assert_not_called()
            notify.assert_not_called()
            channel.feed(event(116, 0) + event(116, 1))
            power.check_detach()
            notify.assert_called_once_with()
            if name in ("MENU", "SNES"):
                request.assert_not_called()
            else:
                request.assert_called_once()
                req = request.call_args.args[0]
                self.assertEqual(req.full_url, "http://127.0.0.1:8182/api/launch/menu")
                self.assertEqual(req.get_method(), "POST")

    @patch.object(mini, "launch_pending", return_value=True)
    @patch.object(mini, "exit_game")
    def test_loader_handles_power_once_until_rom_confirmed(self, exit_game, pending):
        notify = Mock()
        mini.Power(notify).forward(1, 116, 0)
        notify.assert_called_once_with()
        exit_game.assert_not_called()


if __name__ == "__main__":
    unittest.main()
