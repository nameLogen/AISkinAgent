import { describe, it, expect } from 'vitest';
import { analyzeColors, suggestColorMapping } from '../src/cli/color-utils.js';

describe('Color Utils', () => {
  it('should cluster similar colors', () => {
    const colors = [
      { r: 255, g: 0, b: 0 },
      { r: 250, g: 5, b: 5 },
      { r: 0, g: 255, b: 0 },
      { r: 5, g: 250, b: 5 },
    ];

    const clusters = analyzeColors(colors, 30);
    expect(clusters.length).toBe(2);
    expect(clusters[0].count).toBe(2);
    expect(clusters[1].count).toBe(2);
  });

  it('should ignore transparent colors', () => {
    const colors = [
      { r: 255, g: 0, b: 0, a: 255 },
      { r: 255, g: 0, b: 0, a: 5 },
    ];

    const clusters = analyzeColors(colors);
    expect(clusters.length).toBe(1);
    expect(clusters[0].count).toBe(1);
  });

  it('should suggest color mapping', () => {
    const original = [
      { dominant: { r: 255, g: 0, b: 0 }, count: 10, ratio: 0.5 },
      { dominant: { r: 0, g: 255, b: 0 }, count: 5, ratio: 0.25 },
    ];
    const targets = [
      { r: 100, g: 50, b: 50 },
      { r: 50, g: 100, b: 50 },
    ];

    const mapping = suggestColorMapping(original, targets);
    expect(mapping.size).toBe(2);
    expect(mapping.get('255,0,0')).toEqual({ r: 100, g: 50, b: 50, a: 255 });
  });
});
