// Keep the original horizontal grid and distribute extra height between
// rows. Use the same logical coordinates for drawing and pointer input.
export function menuLayout(width = 1280, height = 720) {
  const extra = Math.max(0, Math.min(240, 1280 * height / width - 720))
  // Reveal the cropped ends of the original 120 px bars in 3 px steps.
  const barInset = Math.min(9, 3 * Math.floor(extra / 48))
  // Add whole pixels on both sides of the card. Leave the 16 px gap intact.
  const growth = Math.min(30, 6 * Math.floor(Math.max(0, extra - 48) / 21))
  const cardY = 360 + extra / 2 - Math.min(24, extra / 3)
  const thumbBottom = 566 + extra * 0.6
  const pointOffset = Math.min(21, extra / 3)
  return {
    height: 720 + extra,
    extra,
    headerInset: barInset,
    footerY: 630 + extra - barInset,
    centerY: 360 + extra / 2,
    cardY,
    cardWidth: 240 + growth,
    cardHeight: 264 + growth,
    stride: 256 + growth,
    cardLift: 69 - growth / 2,
    titleY: 178 + extra * 0.18,
    pointOffset,
    // Reserve room below the strip for the temporary suspend point's wings.
    thumbBottom: (pointVisible: boolean) => pointVisible
      ? Math.max(cardY + 206 + growth / 2, Math.min(thumbBottom, 480 + extra + pointOffset))
      : thumbBottom,
    hintsY: 612 + extra - barInset - extra * 0.1,
  }
}
