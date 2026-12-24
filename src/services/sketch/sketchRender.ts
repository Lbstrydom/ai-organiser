/** Drawing a page of the sketch pad: on the screen, and on a canvas of its own for the picture file. */
import getStroke from 'perfect-freehand';
import type { StoredStroke } from './strokeManager';

export const PAGE_WIDTH = 4096;
export const PAGE_HEIGHT = 3072;
const PADDING = 60;

/** The outline of a finished stroke never changes, so it is worked out once. */
const outlines = new WeakMap<StoredStroke, Path2D | null>();

function outlineOf(stroke: StoredStroke): Path2D | null {
    const points = getStroke(stroke.points.map((p) => [p.x, p.y, p.pressure] as [number, number, number]), {
        size: stroke.width * 3, thinning: 0.5, smoothing: 0.5, streamline: 0.5, simulatePressure: false,
    });
    if (points.length < 2) return null;
    const path = new Path2D();
    path.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) path.lineTo(points[i][0], points[i][1]);
    path.closePath();
    return path;
}

/** `growing`: the stroke under the pen, whose outline is worked out each time. */
export function drawStroke(ctx: CanvasRenderingContext2D, stroke: StoredStroke, growing = false): void {
    let path = growing ? undefined : outlines.get(stroke);
    if (path === undefined) { path = outlineOf(stroke); if (!growing) outlines.set(stroke, path); }
    if (!path) return;
    ctx.fillStyle = stroke.color;
    ctx.fill(path);
}

export function drawPage(ctx: CanvasRenderingContext2D, strokes: readonly StoredStroke[], background: CanvasImageSource | null): void {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
    if (background) ctx.drawImage(background, 0, 0);
    for (const s of strokes) drawStroke(ctx, s);
}

export interface Box { left: number; top: number; width: number; height: number }

/** The part of the page that is written on, with a margin. An empty page is a small white one. */
export function writtenPart(strokes: readonly StoredStroke[], background: { width: number; height: number } | null): Box {
    let [minX, minY, maxX, maxY] = background ? [0, 0, background.width, background.height] : [Infinity, Infinity, -Infinity, -Infinity];
    for (const s of strokes) for (const p of s.points) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
    if (maxX < minX) return { left: 0, top: 0, width: 400, height: 300 };
    const left = Math.max(0, Math.floor(minX - PADDING));
    const top = Math.max(0, Math.floor(minY - PADDING));
    return { left, top, width: Math.max(1, Math.min(PAGE_WIDTH, Math.ceil(maxX + PADDING)) - left), height: Math.max(1, Math.min(PAGE_HEIGHT, Math.ceil(maxY + PADDING)) - top) };
}
