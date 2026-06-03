# Cocos Creator 2.x Prefab 解析与精确坐标渲染实现细节

> 本文档整理自 AISkinAgent 项目源码，描述如何从 Cocos 2.x Prefab JSON 中提取节点几何信息，并精确计算世界坐标、锚点边界框以及跨坐标系的渲染拼接逻辑。
> 可直接作为技术规范提供给其他 AI 复刻类似功能。

---

## 1. Prefab 格式解析（Cocos Creator 2.x）

### 1.1 文件格式特征

- Prefab 是一个 **JSON 数组**，数组中每个元素是一个对象。
- 对象之间通过 **`__id__`**（数组索引）互相引用，不是 UUID 字符串键。
- 节点类型标记为 `"__type__": "cc.Node"`。
- **根节点**特征是 `"_parent": null` 或 `"_parent": undefined`。

### 1.2 关键数据结构示例

```json
{
  "__type__": "cc.Node",
  "_id": "a1b2c3",
  "_name": "btn_ok",
  "_active": true,
  "_parent": null,
  "_children": [
    { "__id__": 5 },
    { "__id__": 8 }
  ],
  "_components": [
    { "__id__": 12 }
  ],
  "_position": { "__type__": "cc.Vec2", "x": 100, "y": 200 },
  "_contentSize": { "__type__": "cc.Size", "width": 120, "height": 60 },
  "_anchorPoint": { "__type__": "cc.Vec2", "x": 0.5, "y": 0.5 },
  "_scale": { "__type__": "cc.Vec2", "x": 1, "y": 1 },
  "_rotationX": 0,
  "_trs": {
    "array": [x, y, z, rx, ry, rz, sx, sy, sz]
  }
}
```

### 1.3 嵌套 Prefab 跳过策略

防止重复提取嵌套 prefab 的节点，判断逻辑如下：

```ts
const prefabInfoId = node['_prefab'];           // 指向 PrefabInfo 对象
const pid = prefabInfoId['__id__'];
const prefabInfo = data[pid];
const rootId = prefabInfo['root']['__id__'];    // PrefabInfo.root 指向的节点索引

// 如果 PrefabInfo.root 等于当前节点自身索引，且当前节点不是当前 prefab 的根 → 是嵌套实例
if (rootId === nodeIndex && nodeIndex !== prefabRootIndex) {
  return; // 跳过
}
```

---

## 2. 节点几何信息提取

### 2.1 提取字段映射

| 概念   | JSON Key（优先）         | Fallback（兼容旧版 Cocos）           |
| ------ | ------------------------ | ------------------------------------ |
| 本地坐标 | `_position.x` / `.y`     | `_trs.array[0]` / `[1]`              |
| 尺寸   | `_contentSize.width` / `.height` | 无，默认 `{0,0}`               |
| 锚点   | `_anchorPoint.x` / `.y`  | 无，默认 `{0,0}`                     |
| 缩放   | `_scale.x` / `.y`        | `_trs.array[6]` / `[7]`              |
| 旋转   | `_rotationX` 或 `_eulerAngles.x` | `_trs.array[5]`              |

### 2.2 核心提取代码

```ts
function extractVec2(node: Record<string, unknown>, key: string): { x: number; y: number } {
  // 1. 先读直接属性
  const val = node[key];
  if (val && typeof val === 'object') {
    const x = val['x'];
    const y = val['y'];
    if (typeof x === 'number' && typeof y === 'number') {
      return { x, y };
    }
  }

  // 2. Fallback：Cocos 2.x 在 _trs.array 中存储 transform
  // _trs.array: [x, y, z, rx, ry, rz, sx, sy, sz, ...]
  if (key === '_position' || key === '_scale') {
    const trs = node['_trs'];
    if (trs && typeof trs === 'object') {
      const arr = (trs as Record<string, unknown>)['array'];
      if (Array.isArray(arr)) {
        const idx = key === '_position' ? 0 : 6;
        const x = arr[idx];
        const y = arr[idx + 1];
        if (typeof x === 'number' && typeof y === 'number') {
          return { x, y };
        }
      }
    }
  }

  return { x: 0, y: 0 };
}
```

### 2.3 NodeLayout 内部结构

```ts
interface NodeLayout {
  nodeId: string;        // _id
  nodeName: string;      // _name
  parentId?: string;     // 父节点 _id
  siblingIndex: number;  // 在父节点 children 中的索引
  position: { x: number; y: number };      // 本地坐标（相对于父节点锚点）
  size: { width: number; height: number }; // 内容尺寸
  anchor: { x: number; y: number };        // 锚点 (0~1)
  scale: { x: number; y: number };
  rotation: number;
  active: boolean;
  componentTypes: string[];
  childrenIds: string[];
}
```

---

## 3. 世界坐标计算（精确坐标的核心）

Cocos 2.x 坐标系规则：**本地坐标是相对于父节点锚点的偏移**。因此世界坐标需要递归累加。

### 3.1 递归累加公式

```ts
function getWorldPos(nodeId: string): { x: number; y: number } {
  const node = layoutMap.get(nodeId);
  if (!node) return { x: 0, y: 0 };

  if (!node.parentId) {
    // 根节点：世界坐标 = 本地坐标
    return { x: node.position.x, y: node.position.y };
  } else {
    // 子节点：世界坐标 = 父世界坐标 + 本地坐标
    const parent = getWorldPos(node.parentId);
    return { x: parent.x + node.position.x, y: parent.y + node.position.y };
  }
}
```

> **注意**：当前实现中不乘以 scale、不处理 rotation。因为项目处理的主要是 UI Prefab，scale 通常接近 1，rotation 接近 0。若需完全精确，应在此累加 `parent.scale * local` 和旋转矩阵。

---

## 4. 锚点系统与边界框（Bounding Box）

Cocos 中 `position` 指的是**锚点**在父坐标系中的位置，不是节点的左上角或中心。节点视觉边界通过锚点计算。

### 4.1 边界框公式（世界空间）

```ts
const world = getWorldPos(nodeId);

// 左下角（Cocos 坐标系，Y 向上）
const blX = world.x - width  * layout.anchor.x;
const blY = world.y - height * layout.anchor.y;

// 右上角
const trX = blX + width;
const trY = blY + height;
```

### 4.2 整体内容包围盒

遍历所有节点，取最小/最大边界：

```ts
let minX = Infinity, minY = Infinity;
let maxX = -Infinity, maxY = -Infinity;

minX = Math.min(minX, blX);
minY = Math.min(minY, blY);
maxX = Math.max(maxX, trX);
maxY = Math.max(maxY, trY);

const contentWidth  = maxX - minX;
const contentHeight = maxY - minY;
```

---

## 5. 坐标系转换（Cocos → 图像库 / 浏览器）

这是精确渲染最关键的一步。

### 5.1 两个坐标系的差异

| 特性   | Cocos          | Sharp (Node.js 图像库) | CSS / Canvas   |
| ------ | -------------- | ---------------------- | -------------- |
| 原点   | 左下角          | 左上角                  | 左上角          |
| Y 方向 | 向上           | 向下                    | 向下            |

### 5.2 转换公式（Sharp 图像拼接）

```ts
// 1. 先转到以内容包围盒左下角为原点的局部坐标
const contentBlX = world.x - width * anchor.x - minX;
const contentBlY = world.y - height * anchor.y - minY;

// 2. Cocos (origin bottom-left, Y up) → Sharp (origin top-left, Y down)
const left = Math.round(contentBlX + padding);
const top  = Math.round(canvasHeight - contentBlY - height - padding);
```

**公式推导**：
- `contentBlY` 是从内容底边向上的距离。
- Sharp 中 `top` 是从画布顶边向下的距离。
- 因此 `top = canvasHeight - contentBlY - height - padding`。

### 5.3 转换公式（浏览器 CSS / Canvas 预览）

```ts
function toCanvas(leftWorld, bottomWorld, w, h) {
  // 先缩放，再翻转 Y
  const left = (leftWorld - minWX) * SCALE + PADDING_X;
  const top  = (maxWY - (bottomWorld + h)) * SCALE + PADDING_Y;
  return { left, top, width: w * SCALE, height: h * SCALE };
}
```

---

## 6. Resize 时的锚点补偿（保持边界不变）

当 AI 调整节点尺寸时，如果直接改 `_contentSize`，节点的视觉位置会偏移（因为锚点位置固定，边界会跟着变）。项目通过**自动补偿 position** 来保持节点的某条边不动。

### 6.1 补偿公式

```ts
// 读取当前锚点
const anchorX = anchorObj?.['x'] ?? 0.5;
const anchorY = anchorObj?.['y'] ?? 0.5;

// 尺寸变化量
const deltaX = (newWidth  - oldWidth)  * anchorX;
const deltaY = (newHeight - oldHeight) * anchorY;

// 新位置 = 旧位置 + delta
newPosX = oldPosX + deltaX;
newPosY = oldPosY + deltaY;
```

**原理**：锚点为 `(0.5, 0.5)` 时，增大宽度，左右各扩一半，所以需要向右移动 `0.5 * deltaWidth`，让左边界保持在原处。

---

## 7. 渲染拼接完整流程

### 7.1 决策策略

```ts
// 1. 组件数 > 50，或有复杂变换（旋转>1°、缩放偏差>0.1），用网格平铺
const useBoundingBox = refs.length > 50 || hasComplexTransforms(refs, layouts);

// 2. 否则用精确坐标拼接
if (layouts && layouts.length > 0) {
  await renderPreciseWithLayouts(refs, assetResolver, layouts, outputPath);
}
```

### 7.2 `renderPreciseWithLayouts` 完整步骤

```ts
async function renderPreciseWithLayouts(refs, assetResolver, layouts, outputPath) {
  const layoutMap = new Map(layouts.map(n => [n.nodeId, n]));
  const worldPosCache = new Map();

  // Step 1: 递归计算世界坐标（带缓存）
  function getWorldPos(nodeId) {
    if (worldPosCache.has(nodeId)) return worldPosCache.get(nodeId);
    const node = layoutMap.get(nodeId);
    if (!node) return { x: 0, y: 0 };
    let result;
    if (!node.parentId) {
      result = { x: node.position.x, y: node.position.y };
    } else {
      const parent = getWorldPos(node.parentId);
      result = { x: parent.x + node.position.x, y: parent.y + node.position.y };
    }
    worldPosCache.set(nodeId, result);
    return result;
  }

  // Step 2: 加载每张图片，计算其在世界空间的 bounding box
  const items = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  for (const ref of refs) {
    const layout = layoutMap.get(ref.nodeId);
    if (!layout) continue;

    const imgPath = assetResolver.resolve(ref.spriteFrameUuid);
    if (!imgPath) continue;

    const buffer = await readFile(imgPath);
    const metadata = await sharp(buffer).metadata();
    const width  = metadata.width  ?? ref.size?.width  ?? 100;
    const height = metadata.height ?? ref.size?.height ?? 100;

    const world = getWorldPos(ref.nodeId);

    // Bottom-left corner in world space (Cocos: origin at anchor point)
    const blX = world.x - width  * layout.anchor.x;
    const blY = world.y - height * layout.anchor.y;
    const trX = blX + width;
    const trY = blY + height;

    minX = Math.min(minX, blX);
    minY = Math.min(minY, blY);
    maxX = Math.max(maxX, trX);
    maxY = Math.max(maxY, trY);

    items.push({ buffer, width, height, ref, worldX: world.x, worldY: world.y });
  }

  // Step 3: 计算画布尺寸（内容包围盒 + padding）
  const contentWidth  = maxX - minX;
  const contentHeight = maxY - minY;
  const padding = 20;
  const canvasWidth  = Math.ceil(contentWidth  + padding * 2);
  const canvasHeight = Math.ceil(contentHeight + padding * 2);

  // 防御：超过 4096 抛异常防 OOM
  const MAX_CANVAS = 4096;
  if (canvasWidth > MAX_CANVAS || canvasHeight > MAX_CANVAS) {
    throw new Error(`Component map too large: ${canvasWidth}x${canvasHeight}`);
  }

  // Step 4: 创建画布
  const canvas = sharp({
    create: {
      width: canvasWidth,
      height: canvasHeight,
      channels: 4,
      background: { r: 245, g: 245, b: 245, alpha: 255 },
    },
  });

  // Step 5: 逐个计算 sharp 坐标并 composite
  const composites = [];
  for (const item of items) {
    const layout = layoutMap.get(item.ref.nodeId);

    // 转到内容空间左下角
    const contentBlX = item.worldX - item.width * layout.anchor.x - minX;
    const contentBlY = item.worldY - item.height * layout.anchor.y - minY;

    // Cocos → Sharp 坐标翻转
    const left = Math.round(contentBlX + padding);
    const top  = Math.round(canvasHeight - contentBlY - item.height - padding);

    composites.push({ input: item.buffer, left, top });
  }

  // Step 6: 输出
  await canvas.composite(composites).png().toFile(outputPath);
}
```

---

## 8. 浏览器端交互编辑器坐标逻辑

编辑器在浏览器中复刻了完全一致的坐标数学。

### 8.1 世界坐标（与后端完全一致）

```js
function getWorldPos(node) {
  if (!node.parentId) return { x: node.position.x, y: node.position.y };
  const parent = byId.get(node.parentId);
  const pw = parent ? getWorldPos(parent) : { x: 0, y: 0 };
  return { x: pw.x + node.position.x, y: pw.y + node.position.y };
}
```

### 8.2 自动缩放适配

```js
const contentW = Math.max(maxWX - minWX, 1);
const contentH = Math.max(maxWY - minWY, 1);
const SCALE = Math.min(CANVAS_W / contentW, CANVAS_H / contentH) * 0.9;
const PADDING_X = (CANVAS_W - contentW * SCALE) / 2;
const PADDING_Y = (CANVAS_H - contentH * SCALE) / 2;
```

### 8.3 鼠标拖拽时的坐标反向转换

```js
// 鼠标 delta（CSS 像素）→ Cocos 世界坐标 delta
dx = (e.clientX - dragStartX) / SCALE;
dy = -(e.clientY - dragStartY) / SCALE;  // 注意负号：CSS Y 向下，Cocos Y 向上
```

### 8.4 Hit Test（点击检测）

遍历所有节点，计算每个节点在 Canvas 上的 CSS 矩形，选择面积最小的命中节点（面积小意味着在更上层或更精确）：

```js
const hits = [];
for (const n of LAYOUT_NODES) {
  const world = getWorldPos(n);
  const off = manualOffsets.get(n.nodeId) || { x: 0, y: 0 };
  const disp = displayOffsets.get(n.nodeId) || { x: 0, y: 0 };
  const rs = manualResizes.get(n.nodeId);
  const nw = rs ? rs.width : n.size.width;
  const nh = rs ? rs.height : n.size.height;

  const leftWorld = world.x + off.x + disp.x - nw * n.anchor.x;
  const bottomWorld = world.y + off.y + disp.y - nh * n.anchor.y;
  const c = toCanvas(leftWorld, bottomWorld, nw, nh);

  if (clickX >= c.left && clickX <= c.left + c.width &&
      clickY >= c.top  && clickY <= c.top  + c.height) {
    hits.push({ node: n, rect: c, area: c.width * c.height });
  }
}
// 选 area 最小的
hits.sort((a, b) => a.area - b.area);
```

---

## 9. SpriteFrame 提取映射

组件类型 → 属性路径的硬编码映射：

```ts
const SPRITE_FRAME_COMPONENTS = {
  'cc.Sprite':     ['_spriteFrame'],
  'cc.Button':     ['_N$normalSprite', '_N$pressedSprite', '_N$hoverSprite', '_N$disabledSprite'],
  'cc.Slider':     ['_N$barSprite', '_N$progressBar'],
  'cc.ScrollView': ['_N$barSprite'],
  'cc.ProgressBar': ['_N$barSprite', '_N$progressBar'],
  'cc.Toggle':     ['_N$checkMark'],
  'cc.EditBox':    ['_N$backgroundImage'],
  'cc.Mask':       ['_spriteFrame'],
};
```

判断 9-slice：`cc.Sprite` 的 `_type === 1`。

---

## 10. 复刻关键要点清单

| 编号 | 要点 | 说明 |
| ---- | ---- | ---- |
| 1 | **JSON 是数组** | 通过 `__id__` 做索引引用，不是 UUID 字符串键 |
| 2 | **本地坐标是相对于父锚点的** | 必须用递归累加才能得到世界坐标 |
| 3 | **锚点是 position 的语义中心** | bounding box = `position ± size * anchor` |
| 4 | **Y 轴必须翻转一次** | Cocos (Y↑) → 图像库/浏览器 (Y↓) |
| 5 | **Resize 必须补偿 position** | 否则节点的边会漂移，公式是 `delta = (new - old) * anchor` |
| 6 | **`_trs.array` Fallback** | 旧版 Cocos 可能把 transform 存在 `_trs.array = [x,y,z,rx,ry,rz,sx,sy,sz]` 里 |
| 7 | **跳过嵌套 prefab** | 通过 `PrefabInfo.root.__id__ === 当前节点索引` 判断 |

---

## 附录：关键文件路径

| 文件 | 职责 |
| ---- | ---- |
| `src/parser/prefab.ts` | Prefab 解析器，提取 spriteFrame、color、嵌套 prefab 过滤 |
| `src/parser/layout.ts` | 布局提取器，从 prefab 数组中构建 `NodeLayout[]` |
| `src/renderer/map.ts` | 组件地图渲染器，基于精确坐标拼接 PNG |
| `src/transformer/layout.ts` | 布局变换引擎，resize 锚点补偿、patch 应用 |
| `src/report/diff.ts` | 浏览器端 Diff 报告，内嵌交互式布局编辑器 |
