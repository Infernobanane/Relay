export const hex = /^#[a-f0-9]{6}$/i;

// Mix toward black or white until the text has WCAG AA contrast on both
// the tinted selection and the hover background.
function luminance(rgb: number[]) {
  return rgb.reduce((sum, channel, index) => {
    const value = channel / 255;
    const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][index]!;
  }, 0);
}
export function palette(value: string, light: boolean) {
  const rgb = [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16));
  const mix = (target: number, amount: number) => rgb.map((c) => Math.round(c + (target - c) * amount));
  const tint = mix(light ? 255 : 26, light ? 0.9 : 0.87);
  const hover = light ? [233, 238, 241] : [39, 45, 51];
  const background = (light ? Math.min : Math.max)(luminance(tint), luminance(hover)) + 0.05;
  let accent = rgb;
  for (let i = 1; i <= 100; i++) {
    const ratio = (luminance(accent) + 0.05) / background;
    if ((light ? 1 / ratio : ratio) >= 4.6) break;
    accent = mix(light ? 0 : 255, i / 100);
  }
  const color = 'rgb(' + accent.join(' ') + ')';
  return {
    accent: color,
    focus: color,
    cta: color,
    tint: 'rgb(' + tint.join(' ') + ')',
    ink: light ? '#ffffff' : '#101317',
  };
}
