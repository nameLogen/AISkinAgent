import { describe, it, expect } from 'vitest';
import { rgbToHsl, hslToRgb, shiftHueToward, inferTargetHue } from '../src/cli/color-utils.js';

describe('Color shift utilities', () => {
  describe('rgbToHsl / hslToRgb', () => {
    it('should roundtrip red', () => {
      const hsl = rgbToHsl(255, 0, 0);
      const rgb = hslToRgb(hsl.h, hsl.s, hsl.l);
      expect(rgb.r).toBe(255);
      expect(rgb.g).toBe(0);
      expect(rgb.b).toBe(0);
    });

    it('should roundtrip blue', () => {
      const hsl = rgbToHsl(0, 0, 255);
      const rgb = hslToRgb(hsl.h, hsl.s, hsl.l);
      expect(rgb.r).toBe(0);
      expect(rgb.g).toBe(0);
      expect(rgb.b).toBe(255);
    });

    it('should roundtrip gray', () => {
      const hsl = rgbToHsl(128, 128, 128);
      expect(hsl.s).toBe(0);
      const rgb = hslToRgb(hsl.h, hsl.s, hsl.l);
      expect(rgb.r).toBe(128);
      expect(rgb.g).toBe(128);
      expect(rgb.b).toBe(128);
    });
  });

  describe('shiftHueToward', () => {
    it('should shift red toward blue', () => {
      const result = shiftHueToward({ r: 255, g: 0, b: 0 }, { h: 240, s: 80, l: 50 }, 1);
      // Fully shifted should be blue-ish
      expect(result.b).toBeGreaterThan(result.r);
    });

    it('should partially shift', () => {
      const result = shiftHueToward({ r: 255, g: 0, b: 0 }, { h: 240, s: 80, l: 50 }, 0.5);
      // Partially shifted should be purple-ish
      expect(result.r).toBeGreaterThan(0);
      expect(result.b).toBeGreaterThan(0);
    });

    it('should preserve brightness roughly', () => {
      const dark = { r: 50, g: 50, b: 50 };
      const result = shiftHueToward(dark, { h: 120, s: 80, l: 80 }, 1);
      const avgBefore = (dark.r + dark.g + dark.b) / 3;
      const avgAfter = (result.r + result.g + result.b) / 3;
      expect(Math.abs(avgAfter - avgBefore)).toBeLessThan(40);
    });
  });

  describe('inferTargetHue', () => {
    it('should infer gold from Chinese prompt', () => {
      const hue = inferTargetHue('暗金色调');
      expect(hue).toBeDefined();
      expect(hue!.h).toBe(45);
    });

    it('should infer blue from English prompt', () => {
      const hue = inferTargetHue('cyberpunk blue style');
      expect(hue).toBeDefined();
      expect(hue!.h).toBe(210);
    });

    it('should return undefined for neutral prompt', () => {
      const hue = inferTargetHue('modern clean UI');
      expect(hue).toBeUndefined();
    });

    it('should infer red from Chinese prompt', () => {
      const hue = inferTargetHue('火焰红风格');
      expect(hue).toBeDefined();
      expect(hue!.h).toBe(10);
    });
  });
});
