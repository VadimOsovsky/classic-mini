import base64
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

from mister import nes_pal, slots, suspend


class PointSlots(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        patcher = patch.object(slots, 'POINTS', Path(temp.name) / 'points')
        patcher.start()
        self.addCleanup(patcher.stop)
        self.model, self.code = 'famicom', 'CLV-P-HAAAJ'
        self.state = struct.pack('<III', 1, 1, 42)
        self.png = b'\x89PNG\r\n\x1a\nframeIEND\xaeB\x60\x82'
        self.point = suspend.Point(self.model, self.code, 34, self.state, self.png)

    def packet(self):
        prefix, code, entries = slots.packet(self.model, self.code).split(' ', 2)
        self.assertEqual((prefix, code), ('slots', self.code))
        return json.loads(entries)

    def test_empty_slots_make_no_files(self):
        self.assertEqual(self.packet(), [None] * 4)
        with self.assertRaises(ValueError):
            slots.load(self.model, self.code, 0, '-')
        self.assertFalse(slots.POINTS.exists())

    def test_pal_points_do_not_replace_stock_points(self):
        point = replace(self.point, model='nes', code='CLV-P-NAAAE')
        stock = slots.save(point, 0, '-')
        manifest = slots.POINTS.parent / 'nes-pal.json'
        manifest.write_text(json.dumps({'CLV-P-' + key: {} for key in nes_pal.EUROPE}))
        nes_pal.select('eu', manifest.parent)
        self.assertEqual(slots.masks('nes'), 'masks {}')
        with self.assertRaises(ValueError):
            slots.load('nes', point.code, 0, stock)
        slots.save(point, 1, '-')
        self.assertEqual(slots.masks('nes'), 'masks {"CLV-P-NAAAE":2}')
        nes_pal.select('us', manifest.parent)
        self.assertEqual(slots.masks('nes'), 'masks {"CLV-P-NAAAE":1}')
        self.assertEqual(slots.load('nes', point.code, 0, stock), point)

    def test_dendy_points_are_separate_from_existing_japanese_points(self):
        jp = slots.save(self.point, 0, '-')
        self.assertTrue((slots.POINTS / f'famicom-{self.code}-0.point').is_file())
        nes_pal.select('dendy', slots.POINTS.parent, self.model)
        self.assertEqual(slots.masks(self.model), 'masks {}')
        self.assertEqual(self.packet(), [None] * 4)
        with self.assertRaises(ValueError):
            slots.load(self.model, self.code, 0, jp)
        other = replace(self.point, seconds=100)
        revision = slots.save(other, 0, '-')
        locked = slots.edit('lock', self.model, self.code, 0, revision)[revision][1]
        self.assertEqual(slots.masks(self.model), 'masks {"CLV-P-HAAAJ":16}')
        nes_pal.select('jp', slots.POINTS.parent, self.model)
        self.assertEqual(slots.masks(self.model), 'masks {"CLV-P-HAAAJ":1}')
        self.assertEqual(slots.load(self.model, self.code, 0, jp), self.point)
        nes_pal.select('dendy', slots.POINTS.parent, self.model)
        self.assertEqual(slots.load(self.model, self.code, 0, locked), other)

    def test_four_independent_slots_per_game_and_model(self):
        revisions = []
        for index in range(4):
            point = replace(self.point, seconds=index + 34, png=self.png if index else b'')
            revision = slots.save(point, index, '-')
            self.assertRegex(revision, '^[0-9a-f]{16}$')
            revisions.append(revision)
            self.assertEqual(slots.load(self.model, self.code, index, revision), point)
        self.assertEqual(len(set(revisions)), 4)
        self.assertEqual(len(list(slots.POINTS.iterdir())), 4)
        self.assertEqual(self.packet(), [
            dict(id=rev, image=base64.b64encode(self.png).decode() if i else '-', seconds=i + 34)
            for i, rev in enumerate(revisions)])
        for model, code in [('nes', self.code), (self.model, 'CLV-P-HAACJ')]:
            self.assertEqual(slots.packet(model, code), f'slots {code} [null,null,null,null]')
            with self.assertRaises(ValueError):
                slots.load(model, code, 0, revisions[0])

    def test_duplicate_or_stale_confirmations_do_not_overwrite(self):
        with self.assertRaises(ValueError):
            slots.save(self.point, 0, '0123456789abcdef')
        first = slots.save(self.point, 0, '-')
        new_point = replace(self.point, seconds=100)
        second = slots.save(new_point, 0, first)
        self.assertNotEqual(first, second)
        for expected in [first, '-', 'bogus', '', None]:
            with self.assertRaises(ValueError):
                slots.save(self.point, 0, expected)
            with self.assertRaises(ValueError):
                slots.load(self.model, self.code, 0, expected)
        self.assertEqual(slots.load(self.model, self.code, 0, second), new_point)

    def test_locked_slot_can_move_and_resume_but_not_be_replaced_or_deleted(self):
        first = slots.save(self.point, 0, '-')
        locked = slots.edit('lock', self.model, self.code, 0, first)[first][1]
        self.assertTrue(self.packet()[0]['locked'])
        self.assertEqual(slots.masks(self.model), 'masks {"CLV-P-HAAAJ":16}')
        for revision in (first, locked):
            with self.assertRaises(ValueError):
                slots.save(self.point, 0, revision)
            with self.assertRaises(ValueError):
                slots.edit('delete', self.model, self.code, 0, revision)
        change = slots.edit('move', self.model, self.code, 0, locked, 2, '-')
        self.assertIsNone(self.packet()[0])
        self.assertTrue(self.packet()[2]['locked'])
        moved = change[locked][1]
        self.assertEqual(slots.load(self.model, self.code, 2, moved), self.point)
        unlocked = slots.edit('lock', self.model, self.code, 2, moved)[moved][1]
        self.assertFalse(self.packet()[2].get('locked'))
        self.assertEqual(slots.masks(self.model), 'masks {"CLV-P-HAAAJ":4}')
        slots.edit('delete', self.model, self.code, 2, unlocked)
        self.assertEqual(self.packet(), [None]*4)
        archive, = (slots.POINTS / '.trash' / unlocked).glob('*.point')
        self.assertEqual(slots._read(archive, full=True)[3], self.state)

    def test_swap_is_guarded_on_both_sides_and_recoverable_after_a_power_cut(self):
        second = replace(self.point, seconds=100)
        a = slots.save(self.point, 0, '-')
        b = slots.save(second, 1, '-')
        for left, right in [(a, '-'), (b, a), ('-', b)]:
            with self.assertRaises(ValueError):
                slots.edit('move', self.model, self.code, 0, left, 1, right)
        real_replace = slots.os.replace
        def partial(source, dest):
            if dest.name.endswith('-0.point'):
                raise OSError('power cut')
            real_replace(source, dest)
        with patch.object(slots.os, 'replace', side_effect=partial), self.assertRaises(OSError):
            slots.edit('move', self.model, self.code, 0, a, 1, b)
        slots.recover()
        slots.recover()
        left, right, _, _ = self.packet()
        self.assertEqual(slots.load(self.model, self.code, 0, left['id']), second)
        self.assertEqual(slots.load(self.model, self.code, 1, right['id']), self.point)
        self.assertEqual(len(list(slots.POINTS.iterdir())), 2)

    def test_two_clients_confirming_the_same_revision(self):
        first = slots.save(self.point, 1, '-')

        def write(seconds):
            try:
                return slots.save(replace(self.point, seconds=seconds), 1, first)
            except ValueError:
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(write, [18, 19]))
        self.assertEqual(results.count(None), 1)
        self.assertIn(self.packet()[1]['id'], results)

    def test_failed_flush_or_rename_preserves_previous_point(self):
        revision = slots.save(self.point, 0, '-')
        for operation in ['fsync', 'replace']:
            with patch.object(slots.os, operation, side_effect=OSError('full')):
                with self.assertRaises(OSError):
                    slots.save(replace(self.point, seconds=99), 0, revision)
            self.assertEqual(slots.load(self.model, self.code, 0, revision), self.point)
            self.assertEqual(len(list(slots.POINTS.iterdir())), 1)

    def test_metadata_or_length_corruption_never_looks_empty(self):
        revision = slots.save(self.point, 0, '-')
        path, = slots.POINTS.iterdir()
        original = path.read_bytes()
        for bad in [b'', original[:-1], original + b'!', original.replace(b'frame', b'other')]:
            path.write_bytes(bad)
            with self.assertRaises(ValueError):
                self.packet()
            with self.assertRaises(ValueError):
                slots.load(self.model, self.code, 0, revision)
            with self.assertRaises(ValueError):
                slots.save(self.point, 0, '-')
            self.assertEqual(path.read_bytes(), bad)

    def test_packet_skips_state_but_load_detects_body_damage(self):
        state = struct.pack('<II', 1, 65536) + bytes(65536 * 4)
        revision = slots.save(replace(self.point, state=state), 1, '-')
        path, = slots.POINTS.iterdir()
        with path.open('r+b') as file:
            file.seek(-1, 2)
            file.write(b'!')
        with path.open('rb', buffering=0) as file:
            with patch.object(Path, 'open', return_value=MagicMock(wraps=file)):
                self.assertEqual(slots._read(path)[0], revision)
                self.assertEqual(file.tell(), path.stat().st_size - len(state))
        self.assertEqual(self.packet()[1]['id'], revision)
        with self.assertRaises(ValueError):
            slots.load(self.model, self.code, 1, revision)
        with self.assertRaises(ValueError):
            slots.save(self.point, 1, revision)

    def test_invalid_point_or_path_never_written(self):
        for changes in (dict(model='../nes'), dict(code='../../save'), dict(seconds=-1),
                        dict(seconds=1.5), dict(seconds=2**32), dict(png=b'broken'),
                        dict(state=b''), dict(state=self.state[:-1]),
                        dict(state=struct.pack('<III', 0xffffffff, 1, 42))):
            with self.assertRaises(ValueError):
                slots.save(replace(self.point, **changes), 0, '-')
        for index in (-1, 4, '0', True):
            with self.assertRaises(ValueError):
                slots.save(self.point, index, '-')
        self.assertFalse(slots.POINTS.exists())
