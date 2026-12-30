"""Conditional DAC spans, not sound levels. Run with the path to the NES fork.

TND is the RTL reference. TN+D, TD+N and ND+T remove one input from the shared
nonlinearity and give it its own branch. The shape and gain of that branch
cannot be identified here. Only compare ratios of spans on the SAME channel,
so nonzero constant gains cancel. 'linear' bypasses the common LUT, keeping
the RTL input quantizers. Independent nonlinear DACs give the same contrasts
as 'linear'. No pulse energy, filtering, RMS, or absolute output is inferred.
"""
import argparse
import csv
import math
from itertools import combinations
from pathlib import Path

if __package__:
    from .junior_av import mixer_tables
else:
    from junior_av import mixer_tables

HERE = Path(__file__).resolve().parent
MODELS = ('TND', 'TN+D', 'TD+N', 'ND+T', 'linear')


def span(tables, model, channel, t, n, d):
    """Finite change from channel code 0 to its specified code, others fixed.

    Units are branch-specific. Never sum branches. Noise toggles between
    zero and n. Triangle 0..t is a probe, not a claim about a waveform.
    A stopped triangle can still bias the DAC at a nonzero held code.
    """
    if model not in MODELS or channel not in ('T', 'N', 'D'):
        raise ValueError((model, channel))
    if not (0 <= t < 16 and 0 <= n < 16 and 0 <= d < 128):
        raise ValueError((t, n, d))
    _, tri, noise, dmc, mix = tables
    inputs = {'T': tri[t], 'N': noise[n], 'D': dmc[d]}
    if model == 'linear':
        return inputs[channel]
    branch = next(b for b in model.split('+') if channel in b)
    base = sum(inputs[c] for c in branch if c != channel)
    # Subtract both endpoints, including code zero. Never use LUT padding.
    return mix[base + inputs[channel]] - mix[base]


def ratio_db(lo, hi):
    """Return no result for zero span. Silence is not a 0 dB change."""
    return 20 * math.log10(hi / lo) if lo and hi else None


def contrasts(tables, model, t, n, d0, d1, t0=0):
    """X|Y = dB change of X span when only Y changes.

    N|D is evaluated at T=t, T|D at N=n. N|T changes T from t0 to t.
    T|N changes N from 0 to n. These last probes need separate observations.
    """
    def noise(code, d):
        return span(tables, model, 'N', code, n, d)

    def triangle(code, d):
        return span(tables, model, 'T', t, code, d)

    nd = ratio_db(noise(t, d0), noise(t, d1))
    td = ratio_db(triangle(n, d0), triangle(n, d1))
    return {
        'N|D': nd,
        'T|D': td,
        # A contrast of two virtual spans. T is not moving in every scene.
        'N/T|D': None if nd is None or td is None else nd - td,
        'N|T@d0': ratio_db(noise(t0, d0), noise(t, d0)),
        'N|T@d1': ratio_db(noise(t0, d1), noise(t, d1)),
        'T|N@d0': ratio_db(triangle(0, d0), triangle(n, d0)),
        'T|N@d1': ratio_db(triangle(0, d1), triangle(n, d1)),
    }


def rectangles(rows):
    """Match two stopped triangle codes at BOTH DMC codes, same noise & pulse mask."""
    fields = ('timer', 'mode', 'noise', 'constant', 'mask', 'd0', 'd1')
    stopped = sorted((r for r in rows if not r['running']), key=lambda r: r['triangle'])
    for a, b in combinations(stopped, 2):
        if a['triangle'] < b['triangle'] and all(a[k] == b[k] for k in fields):
            yield a, b


def ranges(values, key):
    probes = [v[key] for v in values if v[key] is not None]
    return (len(probes), round(min(probes), 3), round(max(probes), 3)) if probes else (0, None, None)


def report(tables):
    _, tri, noise, dmc, mix = tables
    # Removing a branch is equivalent to sending code 0 only for these
    # zero-anchored input LUTs. Exclude all padding beyond the reachable sum.
    end = max(tri) + max(noise) + max(dmc)
    if any((tri[0], noise[0], dmc[0])) or end >= len(mix):
        raise ValueError('Check the input LUT origins and reachable index range')
    if any(mix[i] >= mix[i+1] for i in range(end)):
        raise ValueError('Expected increasing DAC levels in the reachable range')
    rows = {}
    with (HERE / 'noise_pairs.csv').open(encoding='ascii') as f:
        for r in csv.DictReader(f):
            game = r.pop('game')
            rows.setdefault(game, []).append({k: int(v) for k, v in r.items()})

    print('Predicted conditional changes in dB. Only N|D uses the original pair.')
    print('N|T uses T=0 as reference unless two matched T codes are shown.')
    print('T|D holds N at its high code. T|N compares both noise gate states.')
    print('N/T|D compares changes of two probe spans, not the level of a recording.')
    print('Pulse mask agreement does not imply isolated noise or equal pulse output.')
    for game, items in rows.items():
        # Same selection as noise_pairs.py, independent of predicted changes.
        r = max(items, key=lambda x: (-x['running'], min(x['n0'], x['n1']), x['d1']-x['d0']))
        print(game, r)
        for model in MODELS:
            c = contrasts(tables, model, r['triangle'], r['noise'], r['d0'], r['d1'])
            print(model, {k: round(v, 3) if v is not None else None for k, v in c.items()})
            all_probes = [contrasts(tables, model, x['triangle'], x['noise'], x['d0'], x['d1'])
                          for x in items]
            print('  all pairs (count, min, max): N|D', ranges(all_probes, 'N|D'),
                  'N/T|D', ranges(all_probes, 'N/T|D'))
        # Select the widest held T range at the largest minimum cell count.
        def support(pair):
            a, b = pair
            return min(a['n0'], a['n1'], b['n0'], b['n1']), b['triangle'] - a['triangle']

        pair = max(rectangles(items), key=support, default=None)
        if pair:
            a, b = pair
            print('Matched T x D states', a, b)
            for model in MODELS:
                c = contrasts(tables, model, b['triangle'], b['noise'], b['d0'], b['d1'], a['triangle'])
                print(model, 'N|T at d0,d1', round(c['N|T@d0'], 3), round(c['N|T@d1'], 3))

    # SMB histogram lacks joint T codes. Sweep T, never assume T was zero.
    hist = {}
    for line in (HERE / 'smb_av.txt').read_text(encoding='ascii').splitlines():
        if line.startswith('AV noise '):
            _, _, key, count = line.split()
            hist[int(key)] = int(count)
    key = max(hist, key=hist.get)
    d, n = key // 32, key % 16
    print('SMB modal N,D', n, d, hist[key], '/', sum(hist.values()),
          'hypothetical N|D from 0 to modal D, T sweep 0..15')
    for model in MODELS:
        probes = [contrasts(tables, model, t, n, 0, d) for t in range(16)]
        print(model, {k: ranges(probes, k) for k in ('N|D', 'T|D', 'N/T|D')})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fork', type=Path)
    report(mixer_tables(parser.parse_args().fork / 'rtl'))
