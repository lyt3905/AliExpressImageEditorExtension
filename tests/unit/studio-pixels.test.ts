import { expect, it } from 'vitest';
import { perturbRgb, readPostProcessing } from '../../src/services/studio-pixels';

it('perturbs RGB only, within the configured fraction and channel bounds', () => {
  const data = Uint8ClampedArray.from([254, 100, 0, 123, 40, 50, 60, 21]);
  const rolls = [0.1, 0.99, 0.01, 0.01, 0.9];
  perturbRgb(data, { randomNoise: true, randomNoisePercent: [50, 50] }, () => rolls.shift()!);
  expect(Array.from(data)).toEqual([255, 98, 0, 123, 40, 50, 60, 21]);
  expect(readPostProcessing({ randomNoise: true, randomNoisePercent: [110, 1] })).toBeUndefined();
});
