"""Identify observable differences at the receiver output. No palette generation for the FPGA."""
import csv
from itertools import product
from pathlib import Path

import numpy as np

from junior_rgb import palette


# Linear part of pal_matrix before integer truncation and RGB clipping.
M = np.array([[1, 0, 292/256], [1, -101/256, -149/256], [1, 520/256, 0]])


def load_frames():
    with Path(__file__).with_name('1818p.csv').open(encoding='ascii') as f:
        rows = list(csv.DictReader(f))
    return {int(row['code'], 16): np.array([list(map(int, v.split()))
            for k, v in row.items() if k.startswith('t')]) for row in rows}


def plane(rgb):
    # Return RGB as a linear function of mean, in-phase and quadrature gains.
    y, u, v = np.linalg.solve(M, rgb)
    return y, M @ np.array([[1, 0, 0], [0, u, -v], [0, v, u]])


def fit(observed, base):
    # Both fields have blue clipped. Use R and G only, four equations for
    # three unknowns. Constrain the two fields to the same luma.
    design = np.vstack([plane(base[c])[1][:2] for c in (0x18, 0x1A)])
    data = np.concatenate([observed[c][:2] for c in (0x18, 0x1A)])
    params, _, rank, _ = np.linalg.lstsq(design, data, rcond=None)
    if rank != 3:
        raise ValueError('Two independent colour directions required')
    y1, a, b = params
    gain1 = np.hypot(a, b)
    phase = np.degrees(np.arctan2(b, a))
    # Transfer only the angle to row 2. $27 retains G and B, clipping R.
    # $28 is held out entirely and used to check the prediction.
    def chroma(code):
        return plane(base[code])[1][:, 1:] @ [a, b] / gain1
    green, blue = observed[0x27][1:]
    yg, yb = chroma(0x27)[1:]
    gain2 = (green - blue) / (yg - yb)
    y2 = blue - gain2 * yb
    predicted = {c: plane(base[c])[1] @ params for c in (0x18, 0x1A)}
    predicted.update({c: y2 + gain2 * chroma(c) for c in (0x27, 0x28)})
    clipped_valid = (predicted[0x18][2] <= 0 and predicted[0x1A][2] <= 0
                     and predicted[0x27][0] >= 255)
    return np.array([y1, gain1, phase, y2, gain2]), predicted, clipped_valid


def compare():
    frames = load_frames()
    obs = {k: np.median(rgb, axis=0) for k, rgb in frames.items()}
    plain, base = palette(), palette(clip=False)
    for code, rgb in obs.items():
        print(f'${code:02X}', plain[code], 'recorded', rgb.astype(int), 'delta', (rgb-plain[code]).astype(int))
    print('Y1, C1 relative, angle (degrees), Y2, C2 relative')
    for idx in range(3):
        part = {k: v[idx] for k, v in frames.items()}
        print(idx, np.round(fit(part, base)[0], 4))
    mid, pred, valid = fit(obs, base)
    print('Medians', np.round(mid, 4), 'clipped channels consistent:', valid)
    print('Unclipped predictions', {f'${k:02X}': np.round(v, 1).tolist() for k,v in pred.items()})
    print('Held-out $28 residual', np.round(obs[0x28] - np.clip(pred[0x28], 0, 255), 1))
    # Propagate the observed central 80% of the field at 1376.244 s.
    # These are within-field quantiles, not a statistical confidence interval.
    bounds = [(127, 136), (130, 137), (11, 24), (172, 182), (196, 201), (48, 56)]
    candidates = []
    for r, g, red, green, gg, bb in product(*bounds):
        sample = {0x18: (r, g, 0), 0x1A: (red, green, 0), 0x27: (255, gg, bb)}
        par, _, ok = fit(sample, base)
        if ok:
            candidates.append(par)
    print('Corner sensitivity', len(candidates), 'valid combinations of extrema')
    print(np.round(np.min(candidates, axis=0), 3), np.round(np.max(candidates, axis=0), 3))

    # Falsification only. Keep levels, board and decoder fixed. One common
    # scale factor multiplies ALL time constants, including the burst.
    def radius(rgb):
        return np.linalg.norm(np.linalg.solve(M, rgb)[1:])
    sweep = [(i / 100, palette(i / 100, clip=False)) for i in range(101)]
    for code, y, gain in [(0x18, mid[0], mid[1]), (0x27, mid[3], mid[4])]:
        test = [(t, plane(p[code])[0], radius(p[code])/radius(base[code])) for t,p in sweep]
        closest = min(test, key=lambda x: abs(x[2] - gain))
        print(f'${code:02X} desired Y {y:.2f} and C {gain:.3f}. '
              f'Y range {min(x[1] for x in test):.2f}..{max(x[1] for x in test):.2f}. '
              f'Nearest C at scale {closest[0]:.2f}, Y {closest[1]:.2f}, C {closest[2]:.3f}')
    return obs, plain


if __name__ == '__main__':
    compare()
