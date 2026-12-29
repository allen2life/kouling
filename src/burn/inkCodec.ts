export interface RawInkPoint {
  x: number;
  y: number;
  pressure: number;
  time: number;
}

export interface RawInkStroke {
  points: RawInkPoint[];
  baseWidth: number;
}

export interface EncodedInkPayload {
  v: 1;
  ar: number;
  /** 每笔：[相对笔宽, [x0, y0, p0, t0, dx1, dy1, p1, dt1, ...]] */
  s: [number, number[]][];
}

export interface DecodedInkPoint {
  /** 归一化坐标 0..1000 */
  x: number;
  y: number;
  /** 0..1 */
  pressure: number;
  /** 相对上一点（或上一笔结尾）的毫秒间隔 */
  dt: number;
}

export interface DecodedInkStroke {
  baseWidthNorm: number;
  points: DecodedInkPoint[];
}

export interface DecodedInk {
  ar: number;
  strokes: DecodedInkStroke[];
  totalPoints: number;
}

const DEFAULT_MIN_BOX = 120;
const DEFAULT_MAX_BYTES = 1 * 1024 * 1024;
const DEFAULT_MAX_STROKES = 2000;
const DEFAULT_MAX_POINTS = 60000;
const NORM_MAX = 1000;

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function pointDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * 按运笔速度与压感计算动态线宽（慢粗快细，重粗轻细）
 */
export function calculateDynamicWidth(
  curr: { x: number; y: number; pressure: number; dt?: number },
  prev: { x: number; y: number } | null,
  baseWidth: number,
): number {
  if (!prev) return Math.max(1.2, baseWidth);
  const dist = pointDistance(prev, curr);
  const dt = Math.max(1, curr.dt ?? 16);
  const speed = dist / dt; // px / ms
  const pressureFactor = curr.pressure > 0 ? 0.55 + curr.pressure * 0.9 : 1.0;
  const speedFactor = clamp(1.22 - speed * 0.16, 0.42, 1.45);
  return Math.max(1.2, baseWidth * pressureFactor * speedFactor);
}

/**
 * 用中点二次贝塞尔曲线平滑绘制一笔（补齐了起点到首中点、末中点到终点的笔锋）
 */
export function renderSmoothStroke(
  ctx: CanvasRenderingContext2D,
  points: { x: number; y: number; pressure: number; dt?: number }[],
  baseWidth: number,
  color: string,
  opacity = 1,
): void {
  const len = points.length;
  if (len === 0) return;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = opacity;

  if (len === 1) {
    const p = points[0];
    const r = Math.max(1.1, ((p.pressure > 0 ? 0.55 + p.pressure * 0.9 : 1.0) * baseWidth) / 2);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (len === 2) {
    const p0 = points[0];
    const p1 = points[1];
    ctx.lineWidth = calculateDynamicWidth(p1, p0, baseWidth);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 首段：p0 -> mid(p0, p1)
  const firstMidX = (points[0].x + points[1].x) / 2;
  const firstMidY = (points[0].y + points[1].y) / 2;
  ctx.lineWidth = calculateDynamicWidth(points[1], points[0], baseWidth);
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  ctx.lineTo(firstMidX, firstMidY);
  ctx.stroke();

  // 中间段：mid1 -> ctrl(curr) -> mid2
  for (let i = 1; i < len - 1; i++) {
    const pPrev = points[i - 1];
    const pCurr = points[i];
    const pNext = points[i + 1];
    const mid1X = (pPrev.x + pCurr.x) / 2;
    const mid1Y = (pPrev.y + pCurr.y) / 2;
    const mid2X = (pCurr.x + pNext.x) / 2;
    const mid2Y = (pCurr.y + pNext.y) / 2;

    ctx.lineWidth = calculateDynamicWidth(pCurr, pPrev, baseWidth);
    ctx.beginPath();
    ctx.moveTo(mid1X, mid1Y);
    ctx.quadraticCurveTo(pCurr.x, pCurr.y, mid2X, mid2Y);
    ctx.stroke();
  }

  // 末段：mid(p_{n-2}, p_{n-1}) -> p_{n-1}
  const pPrevLast = points[len - 2];
  const pLast = points[len - 1];
  const lastMidX = (pPrevLast.x + pLast.x) / 2;
  const lastMidY = (pPrevLast.y + pLast.y) / 2;
  ctx.lineWidth = calculateDynamicWidth(pLast, pPrevLast, baseWidth);
  ctx.beginPath();
  ctx.moveTo(lastMidX, lastMidY);
  ctx.lineTo(pLast.x, pLast.y);
  ctx.stroke();

  ctx.restore();
}

function thinStrokePoints(points: RawInkPoint[], minDist: number): RawInkPoint[] {
  if (points.length <= 2 || minDist <= 0) return points;
  const kept: RawInkPoint[] = [points[0]];
  let last = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const pt = points[i];
    if (pointDistance(last, pt) >= minDist) {
      kept.push(pt);
      last = pt;
    }
  }
  kept.push(points[points.length - 1]);
  return kept;
}

function computeNormalizedBounds(strokes: RawInkStroke[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    for (const p of s.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return null;

  const pad = 16;
  let w = maxX - minX + pad * 2;
  let h = maxY - minY + pad * 2;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  // 防止单点或极短笔画被等比放大铺满全屏
  if (w < DEFAULT_MIN_BOX) w = DEFAULT_MIN_BOX;
  if (h < DEFAULT_MIN_BOX) h = DEFAULT_MIN_BOX;

  return {
    left: cx - w / 2,
    top: cy - h / 2,
    width: w,
    height: h,
    ar: Number(clamp(w / h, 0.05, 20).toFixed(3)),
  };
}

function buildPayload(strokes: RawInkStroke[], minDist: number): {
  payload: EncodedInkPayload;
  json: string;
  pointCount: number;
} | null {
  const bounds = computeNormalizedBounds(strokes);
  if (!bounds) return null;

  const scaleRef = Math.max(bounds.width, bounds.height);
  const encodedStrokes: [number, number[]][] = [];
  let prevStrokeEndTime = 0;
  let totalPoints = 0;

  for (let si = 0; si < strokes.length; si++) {
    const stroke = strokes[si];
    if (stroke.points.length === 0) continue;
    const pts = thinStrokePoints(stroke.points, minDist);
    const flat: number[] = [];

    let prevX = 0;
    let prevY = 0;
    let prevTime = pts[0].time;
    const strokeGap =
      si === 0 ? 0 : Math.round(clamp(pts[0].time - prevStrokeEndTime, 0, 1800));

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const nx = clamp(Math.round(((p.x - bounds.left) / bounds.width) * NORM_MAX), 0, NORM_MAX);
      const ny = clamp(Math.round(((p.y - bounds.top) / bounds.height) * NORM_MAX), 0, NORM_MAX);
      const np = clamp(Math.round((p.pressure > 0 ? p.pressure : 0.5) * 100), 1, 100);

      if (i === 0) {
        flat.push(nx, ny, np, strokeGap);
      } else {
        const dt = Math.round(clamp(p.time - prevTime, 0, 250));
        flat.push(nx - prevX, ny - prevY, np, dt);
      }
      prevX = nx;
      prevY = ny;
      prevTime = p.time;
    }

    prevStrokeEndTime = pts[pts.length - 1].time;
    totalPoints += pts.length;

    const baseWidthNorm = Number(
      clamp((stroke.baseWidth / scaleRef) * NORM_MAX, 1.0, 50).toFixed(2),
    );
    encodedStrokes.push([baseWidthNorm, flat]);
  }

  if (encodedStrokes.length === 0) return null;

  const payload: EncodedInkPayload = {
    v: 1,
    ar: bounds.ar,
    s: encodedStrokes,
  };
  const json = JSON.stringify(payload);
  return { payload, json, pointCount: totalPoints };
}

export interface EncodeInkResult {
  json: string;
  byteLength: number;
  strokeCount: number;
  pointCount: number;
}

export function encodeInkStrokes(
  rawStrokes: RawInkStroke[],
  limits?: { maxBytes?: number; maxStrokes?: number; maxPoints?: number },
): { ok: true; data: EncodeInkResult } | { ok: false; error: string } {
  const maxBytes = limits?.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxStrokes = limits?.maxStrokes ?? DEFAULT_MAX_STROKES;
  const maxPoints = limits?.maxPoints ?? DEFAULT_MAX_POINTS;

  const nonEmpty = rawStrokes.filter((s) => s.points.length > 0);
  if (nonEmpty.length === 0) {
    return { ok: false, error: '请先写下一笔再发送' };
  }
  if (nonEmpty.length > maxStrokes) {
    return { ok: false, error: `笔画数超过上限（最多 ${maxStrokes} 笔），请精简或清空重来` };
  }

  const encoder = new TextEncoder();
  const minDistSteps = [1.5, 3, 5, 8, 12];
  for (const minDist of minDistSteps) {
    const built = buildPayload(nonEmpty, minDist);
    if (!built) continue;
    const byteLength = encoder.encode(built.json).byteLength;
    if (built.pointCount <= maxPoints && byteLength <= maxBytes) {
      return {
        ok: true,
        data: {
          json: built.json,
          byteLength,
          strokeCount: built.payload.s.length,
          pointCount: built.pointCount,
        },
      };
    }
  }

  return {
    ok: false,
    error: `手写数据超过上限（${Math.round(maxBytes / 1024)}KB / ${maxPoints} 点），请精简后再发`,
  };
}

export function parseInkPayload(raw: string): DecodedInk | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as { v?: unknown; ar?: unknown; s?: unknown };
  if (obj.v !== 1) return null;
  if (typeof obj.ar !== 'number' || !Number.isFinite(obj.ar) || obj.ar < 0.05 || obj.ar > 20) {
    return null;
  }
  if (!Array.isArray(obj.s) || obj.s.length === 0) return null;

  const strokes: DecodedInkStroke[] = [];
  let totalPoints = 0;

  for (const item of obj.s) {
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [baseWidthNorm, flat] = item as [unknown, unknown];
    if (typeof baseWidthNorm !== 'number' || !Number.isFinite(baseWidthNorm) || baseWidthNorm <= 0) {
      return null;
    }
    if (!Array.isArray(flat) || flat.length < 4 || flat.length % 4 !== 0) return null;

    const points: DecodedInkPoint[] = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i < flat.length; i += 4) {
      const a = flat[i];
      const b = flat[i + 1];
      const p = flat[i + 2];
      const dt = flat[i + 3];
      if (
        typeof a !== 'number' || !Number.isFinite(a) ||
        typeof b !== 'number' || !Number.isFinite(b) ||
        typeof p !== 'number' || !Number.isFinite(p) ||
        typeof dt !== 'number' || !Number.isFinite(dt)
      ) {
        return null;
      }
      if (i === 0) {
        x = a;
        y = b;
      } else {
        x += a;
        y += b;
      }
      points.push({ x, y, pressure: clamp(p / 100, 0.05, 1), dt: Math.max(0, dt) });
    }
    totalPoints += points.length;
    strokes.push({ baseWidthNorm, points });
  }

  return { ar: obj.ar, strokes, totalPoints };
}

export function fitInkRect(
  ar: number,
  containerW: number,
  containerH: number,
  pad = 24,
): { x: number; y: number; w: number; h: number } {
  const availW = Math.max(40, containerW - pad * 2);
  const availH = Math.max(40, containerH - pad * 2);
  let w = availW;
  let h = w / ar;
  if (h > availH) {
    h = availH;
    w = h * ar;
  }
  return {
    x: (containerW - w) / 2,
    y: (containerH - h) / 2,
    w,
    h,
  };
}

/**
 * 将解码后的手写笔迹渲染到画布；传入 maxPoints 时仅绘制前 N 个点用于逐笔回放
 */
export function renderDecodedInk(
  ctx: CanvasRenderingContext2D,
  decoded: DecodedInk,
  width: number,
  height: number,
  color: string,
  pad = 24,
  maxPoints?: number,
): boolean {
  const rect = fitInkRect(decoded.ar, width, height, pad);
  const scaleRef = Math.max(rect.w, rect.h) / NORM_MAX;
  const limit = maxPoints ?? Infinity;
  let drawn = 0;

  for (const stroke of decoded.strokes) {
    if (drawn >= limit) return false;
    const take = Math.min(stroke.points.length, limit - drawn);
    const screenPts = new Array<{ x: number; y: number; pressure: number; dt: number }>(take);
    for (let i = 0; i < take; i++) {
      const p = stroke.points[i];
      screenPts[i] = {
        x: rect.x + (p.x / NORM_MAX) * rect.w,
        y: rect.y + (p.y / NORM_MAX) * rect.h,
        pressure: p.pressure,
        dt: p.dt,
      };
    }
    const baseW = clamp(stroke.baseWidthNorm * scaleRef, 1.5, 12);
    renderSmoothStroke(ctx, screenPts, baseW, color, 1);
    drawn += take;
  }

  return drawn >= decoded.totalPoints;
}
