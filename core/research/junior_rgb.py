"""Neutral Dendy Junior preview RGB from steady-state flat PPU fields.

Model of the seed-14 RTL, not a measured palette. No emphasis, shifter
activity, edges, border, scaler or display gamma. Both PAL lines carry
the same colour. Cycle sums remove common pipeline delays. The chroma
smoother is taken at its mean target, omitting its last rounding residue
(which depends on the preceding edge). This can cost ~2 RGB codes.
"""

# pal_encoder.sv, normal taps in mV and Q12 settling fractions.
_TAPS = (
    (0, 2465), (566, 1556), (300, 1830), (900, 1315),
    (391, 1737), (1175, 1190), (566, 1556), (1566, 1061),
    (1041, 1248), (2033, 987), (1633, 1048), (2033, 987),
)


def _receiver(pin):
    # dendy_board.sv, Q15 -> loaded RCA -> TV front end -> decoder Q11.
    jack = ((pin * 1731 + 2048) >> 12) + 11042
    return (jack + (jack >> 2) - 11042 - (11042 >> 2) + 2261) >> 4


def _cycle(taps, low, high):
    # One period of the DAC in Q15, driven high for the first half.
    pin = 0
    out = []
    for i in range(120):
        target, k = taps[high if i % 12 < 6 else low]
        pin += ((target - pin) * k + 2048) >> 12
        if i >= 108:
            out.append(_receiver(pin))
    return out


def _pedestal(taps):
    # h=0 is nine samples past the first sync sample below threshold.
    pin = taps[1][0]
    start = None
    samples = []
    for i in range(290):
        target, k = taps[0 if i < 250 else 1]
        pin += ((target - pin) * k + 2048) >> 12
        cv = _receiver(pin)
        samples.append(cv)
        if cv < 350 and start is None:
            start = i + 9
    if start is None or start + 271 > len(samples):
        raise ValueError('No valid back porch before the burst')
    return sum(samples[start + 255:start + 271]) >> 4


def _carrier(samples):
    # pal_decoder.sv, the matched sine projection applies to both inputs.
    weights = (4, 7, 8, 7, 4)
    return [sum(w * (samples[i-j] - samples[i-j-6])
                for j, w in enumerate(weights, 1)) >> 5 for i in range(12)]


def _axis(data, offset, reference):
    # Signed truncation after mixing, then the 12-sample pal_chroma sum.
    total = sum((data[(i + offset) % 12] * v) >> 9 for i, v in enumerate(reference))
    target = sum(total >> n for n in (1, 3, 5, 7))
    return (target + 4) >> 3


def _rgb(y, u, v, clip):
    # pal_matrix, default hue and brightness zero, saturation 128/128.
    gain = 2857 - (2857 >> 4) - (2857 >> 7) - (2857 >> 9)
    y, u, v = ((x * gain + 8192) >> 14 for x in (y, u, v))
    rgb = tuple(y + (x >> 8) for x in (292*v, -101*u - 149*v, 520*u))
    return tuple(min(255, max(0, x)) for x in rgb) if clip else rgb


def palette(tau_scale=1.0, *, clip=True):
    """Return {PPU code: (R, G, B)} for the preview's default PAL 1H mode.

    tau_scale=1 uses the RTL coefficients. Other values are sensitivity
    experiments scaling all settling times together, including burst.
    Zero is the instantaneous mathematical limit. Assumes stable PAL lock
    and settled burst. clip=False returns the matrix before RGB limiting.
    """
    if not tau_scale >= 0:
        raise ValueError('DAC time constants cannot be negative')
    taps = [((mv * 32768 + 500) // 1000,
             round(4096 * (1 - (1 - k/4096)**(1/tau_scale))) if tau_scale else 4096)
            for mv, k in _TAPS]
    black = _pedestal(taps)
    ref = [x + (x >> 2) + (x >> 4) for x in _carrier(_cycle(taps, 2, 3))]
    a = [-x - ref[i-3] for i, x in enumerate(ref)]
    b = [-x + ref[i-3] for i, x in enumerate(ref)]
    result = {}
    for code in range(64):
        row, h = divmod(code, 16)
        lo = 4 + 2 * row
        if h >= 14:
            lo = hi = 1
        elif h == 0:
            lo = hi = lo + 1
        else:
            hi = lo + int(h <= 12)
        signal = _cycle(taps, lo, hi)
        y = ((sum(signal) * 341) >> 12) - black
        data = _carrier(signal)
        # Even h vs burst tap 10. Odd 5-h vs tap 7, reversed axes.
        # Average U and V over one line, keeping the current luma.
        even, odd = h - 10, 5 - h - 7
        u = (_axis(data, even, a) + _axis(data, odd, b)) >> 1
        v = (_axis(data, even, b) + _axis(data, odd, a)) >> 1
        result[code] = _rgb(y, u, v, clip)
    return result


if __name__ == '__main__':
    for code, rgb in palette().items():
        print(f'${code:02X}', *rgb)
