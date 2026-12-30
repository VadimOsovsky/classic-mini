"""Falsification tests for the Dendy AV path. No palette export or synthesis.

Simulate the exact periodic solution of a 12-sample PAL cycle, retaining
the seed-14 carrier filter and two-line demodulation but not truncation.
Fit one receiver to TMNT, then freeze it for the other four games.
"""
from itertools import product

import numpy as np

from check_1818p import WATER, observations, water
from compare_1818p import M, fit, load_frames
from junior_rgb import _TAPS, palette

# Including the burst as row zero lets its waveform follow the same laws.
MV, K = np.array(_TAPS, dtype=float).T
LEVELS = MV[2:].reshape(5, 2)
RETAIN = 1 - K[2:].reshape(5, 2) / 4096
SAMPLES = np.arange(12)
TRAIN = (0x0F, 0x00, 0x10, 0x20, 0x06, 0x18, 0x1A, 0x27)
COLOUR = (0x13, 0x2C, 0x31, 0x38, 0x3B)
CHECK = (0x00, 0x10) + COLOUR
CODES = TRAIN + COLOUR + (0x1C, 0x28, 0x0D, 0x1D, 0x2D, 0x3D)
INDEX = {code: i for i, code in enumerate(CODES)}


def unit_cycles(rise=1., fall=1.):
    """Shape [experiments, 5, 12]. Scale time constants, not k."""
    rise, fall = np.broadcast_arrays(np.atleast_1d(rise), np.atleast_1d(fall))
    if (rise < 0).any() or (fall < 0).any():
        raise ValueError('Time scales cannot be negative')
    times = np.arange(1, 7)
    # The zero-time limit is included exactly.
    with np.errstate(divide='ignore'):
        up = RETAIN[:, 1, None] ** (times / rise[:, None, None])
        down = RETAIN[:, 0, None] ** (times / fall[:, None, None])
    a, b = up[:, :, -1:], down[:, :, -1:]
    # Start of high half = end of low half, no arbitrary starting voltage.
    start = b * (1-a) / (1-a*b)
    high = 1 - (1-start)*up
    return np.concatenate([high, high[:, :, -1:] * down], axis=-1)


def carrier(signal):
    return sum(w*(np.roll(signal, j, -1) - np.roll(signal, j+6, -1))
               for j, w in enumerate((4, 7, 8, 7, 4), 1)) / 32


def design(rise=1., fall=1., curve=1., after=False, codes=CODES, low=None):
    """RGB coefficients for offset, luma gain, in-phase and quadrature gain.

    f(v) = v / (v + q*(1-v)), v in [0,1]. One monotone fractional-linear
    transfer applied to all levels. q=1 is identity. Applied before settling,
    it changes the ladder. Applied afterwards it tests a nonlinear AV stage.
    """
    rise, fall, curve = np.broadcast_arrays(*map(np.atleast_1d, (rise, fall, curve)))
    if (curve <= 0).any():
        raise ValueError('Transfer must be monotone')
    q = curve[:, None, None]

    def transform(v):
        return v/(v + q*(1-v))

    taps = LEVELS / MV.max()
    dc = transform(taps)
    if low is not None:
        # One physical node for all twelve hues of row 1 and $1D. Let
        # this node depart from blank but keep L0 <= L1 <= L2.
        if after or np.any((np.asarray(low) < 0) | (np.asarray(low) > 1)):
            raise ValueError('A separate tap requires a pre-settling ladder')
        dc[:, 2, 0] = dc[:, 1, 0] + low*(dc[:, 3, 0] - dc[:, 1, 0])
    wave = unit_cycles(rise, fall)
    levels = taps if after else dc
    signal = levels[..., :1] + (levels[..., 1:] - levels[..., :1])*wave
    if after:
        signal = transform(signal)
    black = transform(MV[1]/MV.max())[:, 0]
    # Remove the arbitrary voltage scale from the design. This cancels
    # only a common gain. Ratios between rows remain physical constraints.
    span = dc[:, 2, 1:2] - black
    signal = (signal - black[:, :, None])/span[:, :, None]
    dc = (dc - black[:, :, None])/span[:, :, None]
    filt = carrier(signal)
    ref = filt[:, 0]
    quadrature = np.roll(ref, 3, -1)
    a, b = -ref-quadrature, -ref+quadrature
    # Common normalisation has no effect on a fit with free chroma gain.
    norm = np.sum(ref**2, axis=-1)
    out = np.zeros((len(curve), len(codes), 3, 4))
    out[:, :, :, 0] = 1
    for i, code in enumerate(codes):
        row, h = divmod(code, 16)
        if h >= 14:
            continue
        if h in (0, 13):
            out[:, i, :, 1] = dc[:, row+1, int(h == 0), None]
            continue
        out[:, i, :, 1] = signal[:, row+1].mean(axis=-1, keepdims=True)
        data = filt[:, row+1]
        even = data[:, (SAMPLES+h-10) % 12]
        odd = data[:, (SAMPLES-h-2) % 12]
        u = np.sum(even*a + odd*b, axis=-1) / norm
        v = np.sum(even*b + odd*a, axis=-1) / norm
        out[:, i, :, 2] = u[:, None]*M[:, 1] + v[:, None]*M[:, 2]
        out[:, i, :, 3] = u[:, None]*M[:, 2] - v[:, None]*M[:, 1]
    return out


def receiver(x, target):
    """Least squares with one-sided residuals for clipped channels.

    Count 0/1 and 254/255 as censored at 1 and 254 respectively. Exact
    clipping or compression within one code must not penalise overshoot.
    """
    target = np.asarray(target, float).ravel()
    low, high = target <= 1, target >= 254
    y = np.clip(target, 1, 254)
    active = np.broadcast_to(~(low | high), x.shape[:2]).copy()
    for _ in range(32):
        xt = (x*active[..., None]).transpose(0, 2, 1)
        p = np.linalg.solve(xt @ x, (xt @ y)[..., None])[..., 0]
        pred = (x @ p[..., None])[..., 0]
        mask = ~((low & (pred <= 1)) | (high & (pred >= 254)))
        if np.array_equal(mask, active):
            break
        active = mask
    else:
        raise ArithmeticError('Censored regression failed to converge')
    loss = np.sum(((pred-y)*mask)**2, axis=1)
    loss[p[:, 1] <= 0] = np.inf
    return loss, p


def recordings():
    tmnt = {c: np.median(v, axis=0) for c, v in load_frames().items()}
    test = {int(k, 16) if k != WATER else k: v for k, v in observations().items()}
    test[0x28] = tmnt[0x28]
    return tmnt, test


def search(target, edges, curve, after=False, split=False, *, extent=4, steps=17, codes=TRAIN):
    if edges not in ('fixed', 'vary', 'instant') or steps < 3 or steps % 2 == 0:
        raise ValueError('Specify an edge model and an odd grid size >= 3')
    # Deterministic log2 grid. Refine the best cell without reading test data.
    enabled = np.array([edges == 'vary', edges == 'vary', curve])
    selected = [INDEX[k] for k in codes]
    fixed = 0. if edges == 'instant' else 1.
    center = np.array([fixed, fixed, 1.])
    radius = extent
    low, half_width = 0.5, 0.5
    for _ in range(4 if enabled.any() or split else 1):
        grid = []
        for i, (vary, value) in enumerate(zip(enabled, center)):
            if not vary:
                grid.append([value])
                continue
            mid = np.log2(value) if value > 0 else -extent
            choices = np.exp2(np.clip(np.linspace(mid-radius, mid+radius, steps), -extent, extent))
            if i < 2:
                choices = np.r_[0., choices]
            grid.append(np.unique(choices))
        if split:
            grid.append(np.unique(np.clip(np.linspace(low-half_width, low+half_width, steps), 0, 1)))
        points = np.array(list(product(*grid)))
        xx = design(*points[:, :3].T, after=after, low=points[:, 3] if split else None)
        loss, coef = receiver(xx[:, selected].reshape(len(xx), -1, 4), target)
        idx = loss.argmin()
        center = points[idx, :3]
        if split:
            low = points[idx, 3]
            half_width *= 2 / (steps-1)
        radius *= 2 / (steps-1)
    if not np.isfinite(loss[idx]):
        raise ArithmeticError('No positive luma gain')
    raw = xx[idx] @ coef[idx]
    return points[idx], coef[idx], np.sqrt(loss[idx]/target.size), dict(zip(CODES, raw))


MODELS = {'fixed': ('fixed', False), 'ladder': ('fixed', True),
          'split': ('fixed', True, False, True),
          'stage': ('fixed', True, True), 'edges': ('vary', False),
          'both': ('vary', True), 'post': ('vary', True, True),
          'instant': ('instant', False), 'limit': ('instant', True)}


def evaluate(raw, test):
    rgb = {k: np.clip(v, 0, 255) for k, v in raw.items()}
    rgb[WATER] = water(rgb)
    error = {k: rgb[k] - test[k] for k in (*CHECK, WATER, 0x28)}
    def mae(codes):
        return np.mean(np.abs([error[c] for c in codes]))
    return rgb, np.array([mae(CHECK), mae(COLOUR), mae(CHECK[:2]), mae([WATER]), mae([0x28])])


def run(extent=4, steps=17, codes=TRAIN):
    tmnt, test = recordings()
    target = np.array([tmnt[c] for c in codes])
    print('model  rise/fall/q[/L1 fraction]  receiver  train_RMSE  test_MAE (7 fields, colour, grey, water, $28)')
    print('preview', evaluate(palette(), test)[1].round(2))
    for name, options in MODELS.items():
        scales, p, err, raw = search(target, *options, extent=extent, steps=steps, codes=codes)
        rgb, stats = evaluate(raw, test)
        print(name, scales.round(4), p.round(2), round(err, 2), stats.round(2))
        print(' '.join(f'{c:02X}=' + ','.join(map(str, np.rint(rgb[c]).astype(int))) for c in CHECK))
        print('  Grey $2D, $1D, $0D vs $0F:', np.round(
            [rgb[c][0] - rgb[0x0F][0] for c in (0x2D, 0x1D, 0x0D)], 1))


def independent_check():
    """Cancel the first harmonic using phase geometry, no receiver fit."""
    train, test = recordings()
    g0, g1 = (np.median(test[k]) for k in (0x00, 0x10))
    # Relative to hue 3, hues 8 and A are 150 and 210 degrees away.
    # Their chroma vectors therefore sum to -sqrt(3) times that of hue 3.
    y = (np.sqrt(3)*test[0x13] + train[0x18] + train[0x1A])[:2]/(2+np.sqrt(3))
    ratio = (MV[5]-MV[6])/(MV[7]-MV[6])
    low = g1 - (g1-g0)/(1-ratio)
    mean = unit_cycles()[0, 2].mean()
    required = (y-low)/(g1-low)
    print('Y1 from R/G', y.round(2), 'required high fraction at PAL levels',
          required.round(4), 'vs RTL', round(mean, 4))
    print('Y1 ceiling with $1D at or below 0, fixed edges:', round(mean*g1, 2))
    print('Required $1D before clipping, fixed edges:', ((y-mean*g1)/(1-mean)).round(2))
    # Independent estimate with the earlier PAL matrix, using no $13.
    y_fit = fit(train, palette(clip=False))[0][0]
    print('Required $1D using earlier Y1 fit and wide/narrow $10:',
          ((y_fit-mean*np.array([g1, np.median(train[0x10])]))/(1-mean)).round(2))


if __name__ == '__main__':
    independent_check()
    run()
    print('Sensitivity without the thin $10 training strip: MAE on the same seven fields')
    tmnt, test = recordings()
    codes = tuple(k for k in TRAIN if k != 0x10)
    for name, options in MODELS.items():
        scales, _, _, raw = search(np.array([tmnt[c] for c in codes]), *options, codes=codes)
        print(name, scales.round(3), round(evaluate(raw, test)[1][0], 2))
