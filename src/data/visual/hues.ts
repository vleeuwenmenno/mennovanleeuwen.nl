/** Categorical colours in a fixed order; a chart never cycles past them (spec.ts LIMITS.series). */
export const HUES = ['var(--blue)', 'var(--orange)', 'var(--green)', 'var(--magenta)', 'var(--cyan)', 'var(--yellow)', 'var(--red)', 'var(--fg)']

/** The colour of part `i` of a list of any length: past the last hue they repeat in lighter tints. */
export function hueAt(i: number): string {
  const hue = HUES[i % HUES.length]
  const round = Math.floor(i / HUES.length) % 3
  return round ? `color-mix(in srgb, ${hue} ${round === 1 ? 55 : 30}%, var(--bg))` : hue
}
