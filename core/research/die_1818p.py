"""Inspect the published 1818P optical mosaic. No fitting or FPGA tools.

The manual observations (pads and scan window) are separate from segmentation.
The photograph does not establish net connectivity or transistor weights.
"""
import argparse
import hashlib
from pathlib import Path

import numpy as np
from PIL import Image

SHA256 = 'cd3d0d0dea0e9195fa35291f0377ded212bf7027fbda552c7bc3c5e04f6fa986'
SIZE = (16224, 12368)
# Large perimeter squares in the original orientation, SiS at top left.
# Numbers along each edge start at 1, left to right or top to bottom.
EDGES = {'T': 23, 'L': 20, 'B': 22, 'R': 20}
ANCHORS = [(1, ('R1',)), (13, ('T12', 'T11')), (30, ('L8', 'L9')),
           (52, ('B11', 'B12')), (71, ('R12', 'R11'))]


def pad_candidates():
    """Order-preserving alignments, treating each anchor as a location only.

    This does not short paired pads together. NC pins count as package slots.
    Enumerate every position of the unmatched site within each segment.
    """
    t, l, b, r = ([f'{side}{i+1}' for i in range(count)]
                  for side, count in EDGES.items())
    ring = r[:1] + t[::-1] + l + b + r[:0:-1] + r[:1]
    result = {}
    print('Observed large pads:', len(ring)-1, EDGES)
    for (p, start), (q, stop) in zip(ANCHORS, ANCHORS[1:] + [(81, ('R1',))]):
        i = ring.index(start[-1]) + 1
        segment = ring[i:ring.index(stop[0], i)]
        excess = len(segment) - (q-p-1)
        if excess < 0:
            raise ValueError(f'Too few sites in segment starting at {p}')
        print(f'{p} -> {(q-1)%80+1}: {len(segment)} sites, {q-p-1} package slots')
        for k, pin in enumerate(range(p+1, q)):
            result[pin] = segment[k:k+1+excess]
    return result


def bright_columns(block):
    """Split column means by Otsu's between-class variance. No peak count prior."""
    profile = block.mean(axis=0)
    values = np.sort(profile)
    if values[0] == values[-1]:
        raise ValueError('No contrast in scan')
    n = np.arange(1, len(values))
    m = len(values) - n
    left = values.cumsum()[:-1]
    scores = n*m * (left/n - (values.sum()-left)/m)**2
    i = np.argmax(scores)
    return profile > (values[i]+values[i+1])/2


def intervals(mask):
    edges = np.diff(mask.astype(np.int8), prepend=0, append=0)
    return np.flatnonzero(edges).reshape(-1, 2)


def scan(path):
    with path.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != SHA256:
            raise ValueError('Expected the original 1818P_Fused_10x.jpg, including orientation')
        f.seek(0)
        # Allow only this verified large mosaic. Decode the JPEG luma plane.
        limit = Image.MAX_IMAGE_PIXELS
        try:
            Image.MAX_IMAGE_PIXELS = SIZE[0]*SIZE[1]
            with Image.open(f) as image:
                image.draft('L', SIZE)
                if image.size != SIZE or image.mode != 'L':
                    raise ValueError('Unexpected JPEG dimensions or mode')
                band = np.asarray(image.crop((8650, 2310, 9590, 2410)))
        finally:
            Image.MAX_IMAGE_PIXELS = limit

    masks = [bright_columns(part) for part in np.split(band, 4)]
    print('Runs per non-overlapping 25 px strip:', [len(intervals(m)) for m in masks])
    for name, mask in [('full', bright_columns(band)), ('all strips', np.all(masks, axis=0))]:
        runs = intervals(mask)
        centers = 8650 + runs.sum(axis=1)//2
        print(name, len(runs), 'x:', centers.tolist())
        if len(centers) >= 2:
            print('Adjacent spacings (px):', np.diff(centers).tolist())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mosaic', type=Path)
    args = parser.parse_args()
    candidates = pad_candidates()
    for pin in (10, 11, 12, 17, 22, 29):
        print(f'Conditional pin {pin}:', ', '.join(candidates[pin]))
    scan(args.mosaic)
