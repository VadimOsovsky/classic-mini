"""Check the TMNT fit on other games. No ROM, video, device or build required.

All numbers are in decoder units. The second data set never trains the TMNT
prediction. Separate inverse estimates and physical bounds follow the test.
"""
import csv
from collections import defaultdict
from itertools import product
from pathlib import Path

import numpy as np

from compare_1818p import fit, load_frames, plane
from junior_rgb import _TAPS, palette

WATER = '1C+2C'
FRACTION = 45 / 256  # $2C pixels in one 16x16 tile of Super Spy Hunter


def observations():
    groups = defaultdict(list)
    with Path(__file__).with_name('1818p-check.csv').open(encoding='ascii') as f:
        for row in csv.DictReader(f):
            code = row['code']
            if row['method'] != ('mean' if code == WATER else 'median'):
                raise ValueError(f'Wrong statistic for {code}')
            groups[code].append([float(row[k]) for k in 'rgb'])
    if any(len(v) != (6 if k == WATER else 3) for k, v in groups.items()):
        raise ValueError('Incomplete control sample')
    return {k: np.median(v, axis=0) for k, v in groups.items()}


def transfer(training, base):
    # Only observations from TMNT. No grey levels from the test set.
    params, _, valid = fit(training, base)
    if not valid:
        raise ValueError('Inconsistent clipping of the training fields')
    y1, c1, angle, y2, c2 = params
    phase = np.deg2rad(angle)
    axis = np.array([np.cos(phase), np.sin(phase)])
    out = {}
    for c in (0x13, 0x1C, 0x2C):
        y, gain = (y1, c1) if c < 0x20 else (y2, c2)
        out[c] = plane(base[c])[1] @ np.r_[y, gain*axis]
    return out


def water(rgb):
    # Area average of two flat outputs, ignoring edges and line filtering.
    return (1 - FRACTION)*np.array(rgb[0x1C]) + FRACTION*np.array(rgb[0x2C])


def compare_fields():
    train = {k: np.median(v, axis=0) for k, v in load_frames().items()}
    test = observations()
    plain = palette()
    raw = transfer(train, palette(clip=False))
    predicted = {c: np.clip(v, 0, 255) for c, v in raw.items()}
    for key in ('00', '10', '13', '2C', WATER, '31', '38', '3B'):
        if key == WATER:
            yield key, water(plain), water(predicted), test[key]
        else:
            c = int(key, 16)
            # Greys are direct repeats, row 3 is outside training coverage.
            yield key, np.array(plain[c]), predicted.get(c, train.get(c)), test[key]


def grey_test(g0, g1, y1):
    """Common affine AV gain and offset with H0=$00, H1=$10, L1=$1D.

    A 50% square wave settling no faster towards high than towards low
    has mean at most (H1+L1)/2. No assumption about clipped black is needed.
    """
    low, high0, high1 = (_TAPS[i][0] for i in (6, 5, 7))
    ratio = (high0-low)/(high1-low)
    projected_low = g1 - (g1-g0)/(1-ratio)
    ceiling = (g1+projected_low)/2
    max_ratio = 1 - (g1-g0)/(2*(g1-y1))
    return np.array([ratio, projected_low, ceiling, max_ratio])


def estimate(base, fields):
    # Independent estimate per row. Only specified, unclipped channels.
    a = np.array([plane(base[c])[1][i] for c, i, _ in fields])
    b = np.array([x for _, _, x in fields])
    theta, _, rank, _ = np.linalg.lstsq(a, b, rcond=None)
    if rank != 3:
        raise ValueError('Insufficient independent colour observations')
    y, u, v = theta
    params = np.array([y, np.hypot(u, v), np.degrees(np.arctan2(v, u))])
    return params, {c: plane(base[c])[1] @ theta for c, _, _ in fields}

def report():
    base = palette(clip=False)
    frames = load_frames()
    train = {k: np.median(v, axis=0) for k, v in frames.items()}
    test = observations()
    print('PPU, preview, TMNT transfer (grey repeats), observed')
    for key, core, pred, obs in compare_fields():
        print(key, core.round(2), '-' if pred is None else pred.round(2), obs.round(2))
    print('Water if averaged before RGB clipping:', water(transfer(train, base)).round(2))

    # Grey values are medians across RGB, not Y reconstructed after clipping.
    g0, g1 = (np.median(test[k]) for k in ('00', '10'))
    y1 = fit(train, base)[0][0]
    print('H0/L1 span ratio, L1 projected, Y1 ceiling, max compatible ratio')
    print(grey_test(g0, g1, y1).round(4), 'vs Y1', round(y1, 2))
    # Central 80% endpoints for the two grey fields (all channels) and
    # the original R/G bounds for $18 and $1A. No statistical coverage claim.
    corners = []
    for r, g, rr, gg in product((127, 136), (130, 137), (11, 24), (172, 182)):
        fields = {**train, 0x18: (r, g, 0), 0x1A: (rr, gg, 0)}
        y = fit(fields, base)[0][0]
        for lo, hi in product((106, 110), (227, 237)):
            _, _, limit, ratio = grey_test(lo, hi, y)
            corners.append((y, limit, ratio))
    print('Corner ranges: Y1, ceiling, max compatible ratio')
    print(np.min(corners, axis=0).round(4), np.max(corners, axis=0).round(4))

    # Additional fit after the cross-check. Keep the two-line $28 out.
    # Row 3 is poorly conditioned: the available four channels are close
    # to clipping and the code $3B occupies a narrow region on the floor.
    selected = {1: {0x18: 'rg', 0x1A: 'rg', 0x13: 'rg'},
                2: {0x27: 'gb', 0x2C: 'r'},
                3: {0x38: 'b', 0x3B: 'rb', 0x31: 'r'}}
    combined = {**train, **{int(k, 16): v for k, v in test.items() if k != WATER}}
    for row, spec in selected.items():
        fields = [(c, i, combined[c][i]) for c, channels in spec.items()
                  for i, name in enumerate('rgb') if name in channels]
        params, pred = estimate(base, fields)
        print(f'Row {row}: Y, C rel., angle', params.round(3), 'components', len(fields))
        for c, v in pred.items():
            print(f'  ${c:02X} before clipping', v.round(1), 'observed', combined[c].astype(int))
        if row == 2:
            y, gain, angle = params
            phi = np.deg2rad(angle)
            p = plane(base[0x28])[1] @ [y, gain*np.cos(phi), gain*np.sin(phi)]
            print('  $28 held out', np.clip(p, 0, 255).round(1), 'observed', train[0x28])


if __name__ == '__main__':
    report()
