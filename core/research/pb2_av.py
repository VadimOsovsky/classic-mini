"""Power Blade 2 aggregate counts, no audio output or estimates of measured hardware."""
import argparse
import math
from collections import Counter
from pathlib import Path

from junior_av import mixer_tables, pulse_variances


def report(rows, pulse, tri, noise, dmc, mix):
    power = [0., 0.]
    for key, count in rows['pulse'].items():
        for i, variance in enumerate(pulse_variances(pulse, key)):
            power[i] += count * variance
    ant = [sum(n for code, n in rows['mask'].items() if code & (1 << bit)) for bit in range(5)]
    print('Active P1/P2/T/N/D', ant, 'noise alone', rows['mask'][8])
    if min(power) > 0:
        print('Pulse AC change with duties swapped (dB)', round(10*math.log10(power[1]/power[0]), 4))
    if not rows['noise']:
        return
    levels = Counter()
    held, all_codes = [], []
    for t in tri:
        ac, ref = 0., 0.
        for key, count in rows['noise'].items():
            stopped, code = divmod(key, 2048)
            d, n = divmod(code, 16)
            base = t+dmc[d]
            diff = mix[base+noise[n]] - mix[base]
            zero = mix[t+noise[n]] - mix[t]
            ac += count*diff*diff
            ref += count*zero*zero
            if stopped:
                if t == tri[0]:
                    levels[d] += count
                held.append(20*math.log10(diff/zero))
        all_codes.append(10*math.log10(ac/ref))
    print('DMC held with noise', levels)
    for title, values in [('Held DMC, individual noise spans', held),
                          ('All noise spans, RMS at each fixed triangle code', all_codes)]:
        if values:
            print(title, 'vs DMC=0 (dB)', round(min(values), 3), round(max(values), 3))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fork', type=Path)
    args = parser.parse_args()
    tables = mixer_tables(args.fork / 'rtl')
    lines = Path(__file__).with_suffix('.txt').read_text(encoding='utf-8').splitlines()
    if lines[0] != 'PB region Dendy':
        raise ValueError('Expected Power Blade 2 in Dendy mode')
    for scene, length in [('title', 250), ('select', 200), ('stage', 900)]:
        rows = {k:Counter() for k in ('pulse','mask','noise')}
        for row in lines[1:]:
            tag, name, kind, key, count = row.split()
            if tag == 'PB' and name == scene:
                rows[kind][int(key)] += int(count)
        noise_frames = sum(n for mask, n in rows['mask'].items() if mask & 8)
        if (sum(rows['mask'].values()) != length or sum(rows['pulse'].values()) != length
                or sum(rows['noise'].values()) != noise_frames):
            raise ValueError('Incomplete aggregate')
        print(scene, length)
        report(rows, *tables)
