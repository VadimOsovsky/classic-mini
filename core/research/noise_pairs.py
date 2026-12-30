"""Predict the incremental noise span of the preview at two held DMC levels."""
import argparse
import csv
import hashlib
import math
import subprocess
import tempfile
from pathlib import Path

from junior_av import mixer_tables

HERE = Path(__file__).resolve().parent
HEADER = 'game,timer,mode,noise,constant,triangle,running,mask,d0,d1,n0,n1,matched_pulses'
ROMS = {
    'bucky': '320290f0deb3fb7a92ef063e252339486aa083d1f4b4a165d5992b47a8f53fc5',
    'tmnt': 'b70ba5149d731333c86521f519eac23c9e904ebf475ed436995e3d91a910698f',
    'pb2': '17ff0f30e6e6023995cae1f8a2c67d22fe680f65d37f2724dbb55116d8516bca',
}


def collect(mesen, files):
    lua = (HERE / 'noise_pairs.lua').read_text(encoding='ascii')
    with tempfile.TemporaryDirectory() as work:
        script = Path(work) / 'pairs.lua'
        yield HEADER
        for game, rom in zip(ROMS, files):
            if hashlib.sha256(Path(rom).read_bytes()).hexdigest() != ROMS[game]:
                raise ValueError(f'Unexpected ROM for {game}')
            script.write_text(lua.replace('local game = "bucky"', f'local game = "{game}"'),
                              encoding='ascii')
            result = subprocess.run([mesen, '--testRunner', '--enableStdout', '--nes.region=Dendy',
                                     '--testRunnerTimeout=45', str(script), rom],
                                    capture_output=True, timeout=60, check=True)
            lines = result.stdout.decode(errors='replace').splitlines()
            if f'END Dendy {game}' not in lines:
                raise ValueError(f'Incomplete Mesen run for {game}')
            yield from sorted(s[5:] for s in lines if s.startswith('PAIR '))


def report(path, tables):
    _, tri, noise, dmc, mix = tables
    with path.open(encoding='ascii') as f:
        rows = list(csv.DictReader(f))
    for game in ROMS:
        items = [{k: int(v) for k, v in r.items() if k != 'game'} for r in rows if r['game'] == game]
        if not items:
            raise ValueError(f'No paired DMC codes for {game}')
        # Prefer stopped triangle, then greatest support on the rarer side.
        # Tie-break on code range, independently of the mixer's predictions.
        row = max(items, key=lambda x: (-x['running'], min(x['n0'], x['n1']), x['d1']-x['d0']))
        def delta(code):
            offset = tri[row['triangle']] + dmc[code]
            return mix[offset + noise[row['noise']]] - mix[offset]
        a, b = delta(row['d0']), delta(row['d1'])
        isolated = sum(x['mask'] == 0 and not x['running'] for x in items)
        print(game, len(items), 'paired groups,', isolated, 'without pulse or triangle activity')
        print(row)
        print('Noise spans', a, b, 'dB', round(20*math.log10(b/a), 3))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fork', type=Path)
    parser.add_argument('--verify', nargs=4, metavar=('MESEN', 'BUCKY', 'TMNT', 'PB2'),
                        help='Repeat local Mesen counts and check the bundled CSV')
    args = parser.parse_args()
    path = HERE / 'noise_pairs.csv'
    if args.verify:
        exe, *roms = args.verify
        if list(collect(exe, roms)) != path.read_text(encoding='ascii').splitlines():
            raise ValueError('Mesen counts differ from the saved data')
        print('Mesen counts verified')
    report(path, mixer_tables(args.fork / 'rtl'))
