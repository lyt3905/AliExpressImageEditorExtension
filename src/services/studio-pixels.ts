export interface PostProcessing {
  randomNoise: boolean;
  randomNoisePercent?: [number, number];
}

/** Read a previously saved document without enabling an invalid effect. */
export function readPostProcessing(raw: unknown): PostProcessing | undefined {
  if (!raw || typeof raw !== 'object' || !('randomNoise' in raw) || raw.randomNoise !== true) return;
  if (!('randomNoisePercent' in raw)) return { randomNoise: true };
  const range = raw.randomNoisePercent;
  if (!Array.isArray(range) || range.length !== 2) return;
  const [low, high] = range;
  if (!Number.isFinite(low) || !Number.isFinite(high) || low < 0 || high < low || high > 100) return;
  return { randomNoise: true, randomNoisePercent: [low, high] };
}

export function perturbRgb(data: Uint8ClampedArray, config: PostProcessing, random = Math.random): void {
  if (!config.randomNoise) return;
  const [low, high] = config.randomNoisePercent ?? [100, 100];
  const probability = (low === high ? low : low + random() * (high - low)) / 100;
  if (probability <= 0) return;
  for (let index = 0; index < data.length; index += 4) {
    if (probability < 1 && random() >= probability) continue;
    for (let channel = 0; channel < 3; channel++) {
      data[index + channel] += Math.floor(random() * 5) - 2;
    }
  }
}
