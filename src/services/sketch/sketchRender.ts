/** Drawing a page of the sketch pad: on the screen, and on a canvas of its own for the picture file. */
import getStroke from 'perfect-freehand';
import type { StoredStroke } from './strokeManager';

interface Size { width: number; height: number }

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

/** The size a picture has on the page: its own, or smaller when it is larger than the page. */
export function onPage(picture: Size): Size {
    const by = Math.min(1, PAGE_WIDTH / picture.width, PAGE_HEIGHT / picture.height);
    return { width: Math.round(picture.width * by), height: Math.round(picture.height * by) };
}

export function drawPage(ctx: CanvasRenderingContext2D, strokes: readonly StoredStroke[], background: ImageBitmap | null): void {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
    if (background) { const { width, height } = onPage(background); ctx.drawImage(background, 0, 0, width, height); }
    for (const s of strokes) drawStroke(ctx, s);
}

export interface Box { left: number; top: number; width: number; height: number }

/** The part of the page that is written on, with a margin, and the whole of a picture under it. An empty page is a small white one. */
export function writtenPart(strokes: readonly StoredStroke[], background: Size | null): Box {
    if (strokes.length === 0 && !background) return { left: 0, top: 0, width: 400, height: 300 };
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const s of strokes) for (const p of s.points) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
    const under = background ? onPage(background) : null;
    const left = under ? 0 : Math.max(0, Math.floor(minX - PADDING));
    const top = under ? 0 : Math.max(0, Math.floor(minY - PADDING));
    const right = Math.max(under?.width ?? 0, Math.min(PAGE_WIDTH, Math.ceil(maxX + PADDING)));
    const bottom = Math.max(under?.height ?? 0, Math.min(PAGE_HEIGHT, Math.ceil(maxY + PADDING)));
    // Writing that stays on the picture leaves its size alone
    const inside = under !== null && maxX <= under.width && maxY <= under.height;
    return inside ? { left, top, ...under } : { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}
