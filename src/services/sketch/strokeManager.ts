import { randomId } from '../../utils/smallHelpers';

export interface SketchPoint {
    x: number;
    y: number;
    pressure: number;
}

export interface SketchStroke {
    id: number;
    color: string;
    width: number;
    points: SketchPoint[];
    /** Its own name on every device, given when it is drawn; pages of an earlier version have none */
    key?: string;
    bounds: {
        minX: number;
        minY: number;
        maxX: number;
        maxY: number;
    };
}

/** A stroke as it is kept: what was drawn, without what is worked out from it. */
export type StoredStroke = Pick<SketchStroke, 'color' | 'width' | 'points' | 'key'>;
const MAX_UNDO = 500;

/** Squared distance from point (px,py) to line segment (ax,ay)→(bx,by) */
function distToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) {
        const ex = px - ax;
        const ey = py - ay;
        return ex * ex + ey * ey;
    }
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    const projX = ax + t * dx;
    const projY = ay + t * dy;
    const fx = px - projX;
    const fy = py - projY;
    return fx * fx + fy * fy;
}

function clampPressure(value: number): number {
    if (!Number.isFinite(value) || value <= 0) return 0.5;
    return Math.max(0.05, Math.min(1, value));
}

export class StrokeManager {
    private strokes: SketchStroke[] = [];
    /** The page before each change, and after each one taken back: Clear and the eraser are undone like a stroke. */
    private past: SketchStroke[][] = [];
    private future: SketchStroke[][] = [];
    private erasing = false;
    private currentStroke: SketchStroke | null = null;
    private nextId = 1;

    startStroke(x: number, y: number, pressure: number, color: string, width: number): void {
        const clampedPressure = clampPressure(pressure);
        const safeWidth = Math.max(1, Math.min(64, Math.round(width)));

        this.currentStroke = {
            id: this.nextId++,
            color,
            width: safeWidth,
            points: [{ x, y, pressure: clampedPressure }],
            key: randomId(),
            bounds: { minX: x, minY: y, maxX: x, maxY: y }
        };
    }

    addPoint(x: number, y: number, pressure: number): void {
        if (!this.currentStroke) return;
        const clampedPressure = clampPressure(pressure);
        this.currentStroke.points.push({ x, y, pressure: clampedPressure });
        this.currentStroke.bounds.minX = Math.min(this.currentStroke.bounds.minX, x);
        this.currentStroke.bounds.minY = Math.min(this.currentStroke.bounds.minY, y);
        this.currentStroke.bounds.maxX = Math.max(this.currentStroke.bounds.maxX, x);
        this.currentStroke.bounds.maxY = Math.max(this.currentStroke.bounds.maxY, y);
    }

    commitStroke(): SketchStroke | null {
        if (!this.currentStroke) return null;
        const stroke = this.currentStroke;
        this.currentStroke = null;
        this.change([...this.strokes, stroke]);
        return stroke;
    }

    cancelCurrentStroke(): void {
        this.currentStroke = null;
    }

    private change(next: SketchStroke[]): void {
        this.past.push(this.strokes);
        if (this.past.length > MAX_UNDO) this.past.shift();
        this.future = [];
        this.strokes = next;
    }

    /** What the eraser takes in one movement is one step to undo. */
    endErase(): void {
        this.erasing = false;
    }

    /** A page read from its file or kept on the device: nothing to undo yet. */
    load(strokes: readonly StoredStroke[]): void {
        this.clear();
        this.past = [];
        this.strokes = strokes.filter((s) => s.points.length > 0).map((s) => this.whole(s));
    }

    private whole(s: StoredStroke): SketchStroke {
        return {
            ...s, id: this.nextId++,
            bounds: s.points.reduce((b, p) => ({ minX: Math.min(b.minX, p.x), minY: Math.min(b.minY, p.y), maxX: Math.max(b.maxX, p.x), maxY: Math.max(b.maxY, p.y) }),
                { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }),
        };
    }

    /** Strokes that came from another device while the page is open. They are in every state Undo and Redo lead to: taking back one's own work never takes them. */
    addFromElsewhere(strokes: readonly StoredStroke[]): void {
        const added = strokes.filter((s) => s.points.length > 0).map((s) => this.whole(s));
        const all = (state: SketchStroke[]): SketchStroke[] => [...state, ...added];
        this.strokes = all(this.strokes);
        this.past = this.past.map(all);
        this.future = this.future.map(all);
    }

    eraseAt(x: number, y: number, padding = 12): boolean {
        for (let i = this.strokes.length - 1; i >= 0; i--) {
            const stroke = this.strokes[i];
            // Quick bounding-box rejection
            const inBounds =
                x >= stroke.bounds.minX - padding &&
                x <= stroke.bounds.maxX + padding &&
                y >= stroke.bounds.minY - padding &&
                y <= stroke.bounds.maxY + padding;
            if (!inBounds) continue;

            // Point-level hit test: check distance to each segment
            if (this.hitTestStroke(stroke, x, y, padding)) {
                const next = this.strokes.filter((_, at) => at !== i);
                if (this.erasing) this.strokes = next; else this.change(next);
                this.erasing = true;
                return true;
            }
        }
        return false;
    }

    private hitTestStroke(stroke: SketchStroke, x: number, y: number, padding: number): boolean {
        const pts = stroke.points;
        const padSq = padding * padding;

        // Single-point stroke: distance to point
        if (pts.length === 1) {
            const dx = x - pts[0].x;
            const dy = y - pts[0].y;
            return dx * dx + dy * dy <= padSq;
        }

        // Multi-point stroke: distance to each line segment
        for (let j = 1; j < pts.length; j++) {
            if (distToSegmentSq(x, y, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y) <= padSq) {
                return true;
            }
        }
        return false;
    }

    undo(): boolean {
        const before = this.past.pop();
        if (!before) return false;
        this.future.push(this.strokes);
        this.strokes = before;
        return true;
    }

    redo(): boolean {
        const after = this.future.pop();
        if (!after) return false;
        this.past.push(this.strokes);
        this.strokes = after;
        return true;
    }

    clear(): void {
        this.currentStroke = null;
        this.erasing = false;
        if (this.strokes.length > 0) this.change([]);
        this.future = [];
    }

    hasContent(): boolean {
        return this.strokes.length > 0 || !!this.currentStroke;
    }

    canUndo(): boolean {
        return this.past.length > 0;
    }

    canRedo(): boolean {
        return this.future.length > 0;
    }

    /** Strokes that were saved as erased and are back through Undo or Redo: new ones to every other device, which would take the old ones away again. */
    renew(erased: ReadonlySet<string>, keyOf: (s: StoredStroke) => string): void {
        const fresh = new Map<SketchStroke, SketchStroke>();
        for (const s of this.strokes) if (erased.has(keyOf(s))) fresh.set(s, { ...s, key: randomId() });
        if (fresh.size === 0) return;
        const all = (state: SketchStroke[]): SketchStroke[] => state.map((s) => fresh.get(s) ?? s);
        this.strokes = all(this.strokes);
        this.past = this.past.map(all);
        this.future = this.future.map(all);
    }

    getStrokes(): readonly SketchStroke[] {
        return this.strokes;
    }

    getCurrentStroke(): SketchStroke | null {
        return this.currentStroke;
    }

}

