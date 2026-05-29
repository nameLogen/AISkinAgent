/**
 * 颜色分析工具
 * 用于分析 UI 颜色分布，提供换皮时的颜色替换建议
 */

export interface HSL { h: number; s: number; l: number }

/**
 * RGB → HSL 转换
 */
export function rgbToHsl(r: number, g: number, b: number): HSL {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
    }
  }

  return { h: h * 360, s: s * 100, l: l * 100 };
}

/**
 * HSL → RGB 转换
 */
export function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  h /= 360; s /= 100; l /= 100;
  let r: number, g: number, b: number;

  if (s === 0) {
    r = g = b = l;
  } else {
    const hue2rgb = (p: number, q: number, t: number) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }

  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255),
  };
}

/**
 * 将颜色向目标 HSL 色调偏移，保持亮度关系
 * @param amount 0-1，偏移强度
 */
export function shiftHueToward(
  color: { r: number; g: number; b: number },
  targetHsl: HSL,
  amount: number
): { r: number; g: number; b: number } {
  const hsl = rgbToHsl(color.r, color.g, color.b);
  // 保持饱和度在一定范围内，但向目标色调偏移
  const newH = hsl.h + (targetHsl.h - hsl.h) * amount;
  const newS = Math.min(100, hsl.s + (targetHsl.s - hsl.s) * amount * 0.5);
  // 保持亮度基本不变（只微调）
  const newL = hsl.l + (targetHsl.l - hsl.l) * amount * 0.2;
  return hslToRgb(newH, newS, newL);
}

/**
 * 从 prompt 推测目标色调
 * 返回 HSL 或 undefined（无法推测时）
 */
export function inferTargetHue(prompt: string): HSL | undefined {
  const p = prompt.toLowerCase();
  // 暖色调
  if (p.includes('金') || p.includes('gold') || p.includes('暖') || p.includes('warm')) {
    return { h: 45, s: 85, l: 50 };
  }
  if (p.includes('红') || p.includes('red') || p.includes('赤') || p.includes('火焰')) {
    return { h: 10, s: 90, l: 50 };
  }
  if (p.includes('橙') || p.includes('orange')) {
    return { h: 30, s: 90, l: 55 };
  }
  // 冷色调
  if (p.includes('蓝') || p.includes('blue') || p.includes('冷') || p.includes('cold') || p.includes('冰')) {
    return { h: 210, s: 75, l: 50 };
  }
  if (p.includes('紫') || p.includes('purple') || p.includes('紫')) {
    return { h: 270, s: 70, l: 50 };
  }
  if (p.includes('青') || p.includes('cyan') || p.includes('teal')) {
    return { h: 175, s: 75, l: 45 };
  }
  // 绿色调
  if (p.includes('绿') || p.includes('green') || p.includes('翠') || p.includes('自然')) {
    return { h: 120, s: 65, l: 45 };
  }
  // 暗/黑/灰
  if (p.includes('暗') || p.includes('黑') || p.includes('dark') || p.includes('暗影')) {
    return { h: 220, s: 20, l: 25 };
  }
  // 粉
  if (p.includes('粉') || p.includes('pink') || p.includes('樱花')) {
    return { h: 330, s: 75, l: 70 };
  }
  return undefined;
}

export interface ColorCluster {
  /** 主颜色 */
  dominant: { r: number; g: number; b: number };
  /** 颜色出现次数 */
  count: number;
  /** 颜色占比（0-1） */
  ratio: number;
}

/**
 * 分析颜色列表，提取主色调集群
 * 使用简单的欧几里得距离聚类
 */
export function analyzeColors(
  colors: Array<{ r: number; g: number; b: number; a?: number }>,
  threshold = 30
): ColorCluster[] {
  const clusters: Array<{ color: { r: number; g: number; b: number }; count: number }> = [];

  for (const c of colors) {
    // 忽略透明或近透明颜色
    if ((c.a ?? 255) < 10) continue;

    let matched = false;
    for (const cluster of clusters) {
      if (colorDistance(c, cluster.color) < threshold) {
        cluster.color = blendColors(cluster.color, c, cluster.count);
        cluster.count++;
        matched = true;
        break;
      }
    }

    if (!matched) {
      clusters.push({ color: { r: c.r, g: c.g, b: c.b }, count: 1 });
    }
  }

  const total = clusters.reduce((sum, c) => sum + c.count, 0);

  return clusters
    .sort((a, b) => b.count - a.count)
    .map((c) => ({
      dominant: c.color,
      count: c.count,
      ratio: total > 0 ? c.count / total : 0,
    }));
}

/**
 * 计算两种颜色之间的欧几里得距离
 */
function colorDistance(
  a: { r: number; g: number; b: number },
  b: { r: number; g: number; b: number }
): number {
  return Math.sqrt(
    Math.pow(a.r - b.r, 2) + Math.pow(a.g - b.g, 2) + Math.pow(a.b - b.b, 2)
  );
}

/**
 * 混合两种颜色（加权平均）
 */
function blendColors(
  existing: { r: number; g: number; b: number },
  newColor: { r: number; g: number; b: number },
  existingWeight: number
): { r: number; g: number; b: number } {
  const total = existingWeight + 1;
  return {
    r: Math.round((existing.r * existingWeight + newColor.r) / total),
    g: Math.round((existing.g * existingWeight + newColor.g) / total),
    b: Math.round((existing.b * existingWeight + newColor.b) / total),
  };
}

/**
 * 生成颜色替换映射建议
 * 将原始主色调映射到目标风格的主色调
 */
export function suggestColorMapping(
  originalClusters: ColorCluster[],
  targetColors: Array<{ r: number; g: number; b: number }>
): Map<string, { r: number; g: number; b: number; a: number }> {
  const mapping = new Map<string, { r: number; g: number; b: number; a: number }>();

  // 简单的映射策略：按出现频率排序后一一对应
  const sortedOriginal = originalClusters.slice(0, targetColors.length);

  for (let i = 0; i < sortedOriginal.length && i < targetColors.length; i++) {
    const key = `${sortedOriginal[i].dominant.r},${sortedOriginal[i].dominant.g},${sortedOriginal[i].dominant.b}`;
    mapping.set(key, { ...targetColors[i], a: 255 });
  }

  return mapping;
}
