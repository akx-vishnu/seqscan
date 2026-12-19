export function ms(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`
  if (value >= 100) return `${value.toFixed(0)} ms`
  if (value >= 10) return `${value.toFixed(1)} ms`
  if (value > 0 && value < 0.1) return `${value.toFixed(3)} ms`
  return `${value.toFixed(2)} ms`
}

export function bytes(value: number): string {
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(value / 1024))} kB`
}

/** "12x faster", or "about the same" when the change is within noise. */
export function speedup(before: number, after: number): string {
  if (after <= 0 || before <= 0) return 'about the same'
  const ratio = before / after
  if (ratio < 1.1) return ratio > 0.9 ? 'about the same' : `${(1 / ratio).toFixed(1)}x slower`
  return `${ratio >= 10 ? ratio.toFixed(0) : ratio.toFixed(1)}x faster`
}

export const count = (n: number): string => n.toLocaleString('en-US')
