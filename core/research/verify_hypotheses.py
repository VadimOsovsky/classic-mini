"""Numerical checks for the two AV hypothesis studies. No ROM or device needed."""
import argparse
import re
from itertools import product
from pathlib import Path

import numpy as np

import mixer_hypotheses as audio
import video_hypotheses as video
from junior_av import mixer_tables
from junior_rgb import _TAPS, palette


def verify_video(rtl):
    text = (rtl / 'pal_encoder.sv').read_text(encoding='utf-8')
    taps = [tuple(map(int, re.findall(r'tap\(\s*(\d+),\s*(\d+)\)', s)[-1]))
            for s in text.splitlines() if re.match(r"\s*4'd(\d+):\s+\{drive", s)]
    np.testing.assert_array_equal(taps, _TAPS)
    print('PAL selectors / unique ordinary target voltages:',
          len(taps), len({mv for mv, _ in taps}))
    # Independent update starting from the previous period's last sample.
    for rise, fall in ((1, 1), (2, 0.5), (0.25, 4)):
        wave = video.unit_cycles(rise, fall)[0]
        for j in range(12):
            high = j < 6
            r = video.RETAIN[:, int(high)] ** (1 / (rise if high else fall))
            np.testing.assert_allclose(wave[:, j], int(high) + (wave[:, j-1]-int(high))*r,
                                       rtol=0, atol=1e-13)
    # A memoryless transfer commutes with an instantaneous DAC.
    for q in (0.25, 1, 4):
        np.testing.assert_allclose(video.design(0, 0, q), video.design(0, 0, q, True),
                                   rtol=0, atol=1e-12)
        # A lifted low tap reduces the swinging voltage by the same amount.
        # Check both Y and chroma with the burst transformed at this q.
        base = video.design(curve=q)[0]
        split = video.design(curve=q, low=0.5)[0]
        low = split[video.INDEX[0x1D], 0, 1]
        for i, code in enumerate(video.CODES):
            if 0x11 <= code <= 0x1D:
                np.testing.assert_allclose(split[i, :, 1], low+(1-low)*base[i, :, 1], atol=1e-12)
                np.testing.assert_allclose(split[i, :, 2:], (1-low)*base[i, :, 2:], atol=1e-12)
            else:
                np.testing.assert_allclose(split[i], base[i], atol=1e-12)

    # Convert from the normalised basis to the receiver units of junior_rgb.
    # No observations or fitted coefficients used in this reference check.
    cv = (1731/4096) * (5/4) * 2048
    gain = (2857 - (2857 >> 4) - (2857 >> 7) - (2857 >> 9)) / 16384
    burst = (video.MV[3]-video.MV[2])/1000 * video.unit_cycles()[0, 0]
    energy = np.sum(video.carrier(burst)**2)
    chroma = cv**2 * (1+1/4+1/16)/512 * (1/2+1/8+1/32+1/128)/16 * energy * gain
    raw = video.design(codes=range(64))[0] @ [0, cv*gain, chroma, 0]
    reference = np.array(list(palette(clip=False).values()))
    np.testing.assert_allclose(raw, reference, rtol=0, atol=3)
    print('64 codes before clipping. Max deviation from fixed point:',
          round(np.abs(raw-reference).max(), 3))

    # Train with synthetic data from the known reference, including clipping.
    x = video.design()[0, :len(video.TRAIN)].reshape(1, -1, 4)
    predicted = x[0] @ [0, cv*gain, chroma, 0]
    loss, recovered = video.receiver(x, np.clip(predicted, 0, 255))
    np.testing.assert_allclose(x[0] @ recovered[0], predicted, atol=1e-9)
    np.testing.assert_allclose(loss, 0., atol=1e-12)
    train, test = video.recordings()
    target = np.array([train[c] for c in video.TRAIN])
    for name in ('fixed', 'split', 'both', 'post'):
        errors = []
        for extent in (4, 6):
            _, _, _, raw = video.search(target, *video.MODELS[name], extent=extent)
            errors.append(video.evaluate(raw, test)[1][0])
        print(name, 'test MAE with grid 1/16..16 and 1/64..64:', np.round(errors, 3))


def verify_audio(rtl):
    tables = mixer_tables(rtl)
    _, tri, noise, dmc, mix = tables
    # Independent equations for the finite differences, for all input codes.
    for t, n, d in product(range(16), range(16), range(128)):
        a, b, c = tri[t], noise[n], dmc[d]
        expected = {
            'TND': (mix[a+b+c]-mix[a+c], mix[a+b+c]-mix[b+c]),
            'TN+D': (mix[a+b]-mix[a], mix[a+b]-mix[b]),
            'TD+N': (mix[b]-mix[0], mix[a+c]-mix[c]),
            'ND+T': (mix[b+c]-mix[c], mix[a]-mix[0]),
            'linear': (b, a),
        }
        for name in audio.MODELS:
            actual = tuple(audio.span(tables, name, ch, t, n, d) for ch in 'NT')
            if actual != expected[name]:
                raise ValueError((name, t, n, d, actual, expected[name]))
    if audio.ratio_db(0, 0) is not None or audio.ratio_db(1, 1) != 0:
        raise ValueError('Zero span and zero contrast must remain distinct')
    print('32768 T/N/D states verified per model:', ', '.join(audio.MODELS))

    # Equal input steps into a common DAC must stay equal for ANY static
    # transfer F. Compare changes from the same baseline, never music RMS.
    pairs = [(t, n, tri[t]) for t, n in product(range(1, 16), repeat=2)
             if tri[t] == noise[n]]
    if not pairs:
        raise ValueError('No matched nonzero T and N steps')
    for t, n, step in pairs:
        for d in range(128):
            delta_t = audio.span(tables, 'TND', 'T', t, 0, d)
            delta_n = audio.span(tables, 'TND', 'N', 0, n, d)
            if delta_t != delta_n or delta_t != mix[dmc[d]+step] - mix[dmc[d]]:
                raise ValueError(('Unequal spans for matched inputs', t, n, d))
    print('Equal (T, N, input step) at all 128 DMC codes:', pairs)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fork', type=Path)
    rtl = parser.parse_args().fork / 'rtl'
    verify_video(rtl)
    verify_audio(rtl)
