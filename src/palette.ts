/** Twelve hues with six shades each, and one colour per ocean. Built in OKLCH so every hue reads equally strong. */
function oklch(l: number, c: number, h: number) {
  const a = c * Math.cos((h * Math.PI) / 180), b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3, M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const g = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
  const r = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
  return '#' + r.map((v) => g(v).toString(16).padStart(2, '0')).join('');
}
// Ordered so the first (largest) systems get the most distinct hues.
const HUES = [88, 28, 145, 300, 55, 195, 350, 118, 260, 10, 170, 325];
const SHADES: [number, number, number][] = [[0.87, 0.085, 0], [0.79, 0.105, 7], [0.83, 0.098, -5], [0.75, 0.1, -8], [0.91, 0.062, 5], [0.71, 0.108, 3]];
export const PALETTE = HUES.flatMap((h) => SHADES.map(([l, c, dh]) => oklch(l, c, h + dh)));
export const OCEANS = [oklch(0.82, 0.1, 145), oklch(0.85, 0.1, 85), oklch(0.77, 0.105, 28), oklch(0.8, 0.09, 300), oklch(0.86, 0.07, 195), oklch(0.8, 0.055, 60)];
export const colorOf = (L: number, c: number) => (L === 1 ? OCEANS[c] : PALETTE[c]);
