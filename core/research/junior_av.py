"""Evaluate the Junior AV model without synthesis, playback or changes to the core."""

import argparse
import cmath
import math
import re
import sys
from pathlib import Path


def video(rtl):
    # Extract the ordinary (last) tap for each level, with emphasis off.
    taps = {}
    for line in (rtl / 'pal_encoder.sv').read_text(encoding='utf-8').splitlines():
        level = re.match(r"\s*4'd(\d+):\s+\{drive", line)
        if level:
            mv, k = re.findall(r'tap\(\s*(\d+),\s*(\d+)\)', line)[-1]
            taps[int(level[1])] = ((int(mv) * 32768 + 500) // 1000, int(k))
    board = (rtl / 'dendy_board.sv').read_text(encoding='utf-8')
    if not all(token in board for token in ('11042', '1731', 'wide <<< 9', 'wide <<< 6')):
        raise ValueError('Check the RCA fixed-point model against dendy_board.sv')

    def jack(v):
        # Quiet background shifters. Offset and gain in dendy_board.sv.
        return (1731 * v + 11042 * 4096 + 2048) // 4096

    def cycle(low, instant=False):
        v = 0
        samples = []
        for j in range(120):
            target, k = taps[low + int(j % 12 < 6)]
            if instant:
                k = 4096
            v += ((target - v) * k + 2048) // 4096
            if j >= 108:
                samples.append(jack(v))
        # Equalise hue phase across rows. The remaining phase is due to the edges.
        c = sum(x * cmath.exp(-1j * math.tau * j / 12) for j, x in enumerate(samples)) / 6
        black, white = (jack(taps[i][0]) for i in (1, 9))
        y = (sum(samples) / 12 - black) / (white - black)
        return y, c

    print('PPU row    Y       C1/B1   ideal C1/B1   phase vs ideal (deg)')
    burst = cycle(2)[1]
    ref = cycle(2, True)[1]
    for i in range(4):
        low = 4 + 2 * i
        y, c = cycle(low)
        ideal = cycle(low, True)[1] / ref
        phase = math.degrees(cmath.phase(c / burst / ideal))
        print(f'{i}x       {y:7.3%}   {abs(c / burst):.4f}    {abs(ideal):.4f}         {phase:6.2f}')
    spans = [taps[i+1][0] - taps[i][0] for i in (6, 8)]
    print('Normalised chroma 2x/1x:', round(abs(cycle(8)[1] / cycle(6)[1]) * spans[0] / spans[1], 4))


def mixer_tables(rtl):
    apu = (rtl / 'apu.sv').read_text(encoding='utf-8')

    def lut(name):
        data = apu.split("assign " + name + "_lut = '{", 1)[1].split('};', 1)[0]
        return [int(s, 16) for s in re.findall(r"'h([a-fA-F0-9]+)", data)]

    return tuple(map(lut, ('pulse', 'tri', 'noise', 'dmc', 'mix')))


def pulse_variances(pulse, key):
    """AC power at independent phases, before and after swapping duty bits."""
    d1, v1 = divmod(key // 64, 16)
    d2, v2 = divmod(key % 64, 16)
    a, b, both = pulse[v1], pulse[v2], pulse[v1 + v2]
    for width in ((1, 2, 4, 6), (1, 4, 2, 6)):
        x, y = width[d1] / 8, width[d2] / 8
        mean = x*(1-y)*a + (1-x)*y*b + x*y*both
        square = x*(1-y)*a*a + (1-x)*y*b*b + x*y*both*both
        yield square - mean*mean


def audio(rtl, trace):
    pulse, tri, noise, dmc, mix = mixer_tables(rtl)

    def delta(t, d, n):
        base = tri[t] + dmc[d]
        return mix[base + noise[n]] - mix[base]

    print('Noise=12, triangle, DMC 0, DMC 48, attenuation (dB)')
    for t in (0, 7, 8, 15):
        a, b = delta(t, 0, 12), delta(t, 48, 12)
        print(t, a, b, round(20 * math.log10(b / a), 3))
    if not trace:
        return

    # Aggregate the population variance for independent pulse phases at each
    # pair of envelope levels. This is a counterfactual, not a loudness meter.
    power = [0., 0.]
    frames = active = fixed12 = held = 0
    region_ok = False
    for line in sys.stdin:
        if line.startswith('AV region Dendy '):
            region_ok = True
        match = re.fullmatch(r'AV (pulse|noise) (\d+) (\d+)', line.strip())
        if not match:
            if line.startswith('AV '):
                print(line.strip())
            continue
        key, weight = int(match[2]), int(match[3])
        if match[1] == 'noise':
            dac, mode_volume = divmod(key, 32)
            active += weight
            fixed12 += weight * (mode_volume == 16 + 12)
            held += weight * (dac == 48)
            continue
        frames += weight
        for i, variance in enumerate(pulse_variances(pulse, key)):
            power[i] += weight * variance
    if not region_ok or frames != 900 or min(power) <= 0:
        raise ValueError('Expected one complete 900-frame Mesen Dendy report on stdin')
    print('Noise active / fixed volume 12 / DMC 48:', active, fixed12, held)
    print('Pulse AC change with duties swapped (dB):', round(10 * math.log10(power[1] / power[0]), 3))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fork', type=Path, help='NES_MiSTer source directory')
    parser.add_argument('--trace', action='store_true', help='read smb_av.lua stats from stdin')
    args = parser.parse_args()
    video(args.fork / 'rtl')
    audio(args.fork / 'rtl', args.trace)
