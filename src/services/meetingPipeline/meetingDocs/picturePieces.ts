/**
 * A screenshot in pieces that keep its small text readable. Providers make a large image smaller on their side, so a tall board
 * or a wide table sent whole arrives unreadable. It is made at most a quarter smaller here, and what still does not fit is cut
 * into overlapping pieces. A piece to the right of the first column starts with the left edge again, so rows keep their names.
 */
import type { PictureImage } from './documentPictures';

export const PIECE_WIDTH = 1920;
export const PIECE_HEIGHT = 1200;
export const PIECE_OVERLAP = 120;
/** The left strip repeated in every further column. */
export const KEY_WIDTH = 360;
export const MIN_PICTURE_SCALE = 0.75;
export const MAX_PIECES = 8;
const PIECE_QUALITY = 0.92;

/** In pixels of the scaled picture. `key` > 0: that much of the left edge stands before the piece. */
export interface Piece { x: number; y: number; width: number; height: number; key: number }
export interface PiecePlan { scale: number; width: number; height: number; pieces: Piece[] }

/** Where pieces of `size` start to cover `total`, each overlapping the one before; the last ends at the end. */
function starts(total: number, first: number, size: number): number[] {
    if (total <= first) return [0];
    const out = [0];
    let end = first;
    while (end < total) {
        const at = Math.min(end - PIECE_OVERLAP, total - size);
        out.push(at);
        end = at + size;
    }
    return out;
}

/** Null when the picture would need more than {@link MAX_PIECES} pieces. */
export function planPieces(width: number, height: number): PiecePlan | null {
    const scale = Math.min(1, Math.max(MIN_PICTURE_SCALE, Math.min(PIECE_WIDTH / width, PIECE_HEIGHT / height)));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const further = PIECE_WIDTH - KEY_WIDTH;
    const columns = starts(w, PIECE_WIDTH, further);
    const rows = starts(h, PIECE_HEIGHT, PIECE_HEIGHT);
    if (columns.length * rows.length > MAX_PIECES) return null;
    const pieces = rows.flatMap((y) => columns.map((x): Piece => ({
        x, y, key: x === 0 ? 0 : KEY_WIDTH,
        width: Math.min(x === 0 ? PIECE_WIDTH : further, w - x),
        height: Math.min(PIECE_HEIGHT, h - y),
    })));
    return { scale, width: w, height: h, pieces };
}

/** The pieces as JPEG, on white (a transparent screenshot would come out black). */
export async function drawPieces(bytes: ArrayBuffer, ext: string): Promise<PictureImage[]> {
    const image = await createImageBitmap(new Blob([bytes], { type: ext === 'jpg' ? 'image/jpeg' : `image/${ext}` }));
    try {
        const plan = planPieces(image.width, image.height);
        if (!plan) return [];
        return plan.pieces.map((p) => {
            const canvas = activeDocument.createElement('canvas');
            canvas.width = p.key + p.width;
            canvas.height = p.height;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('no canvas');
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            const draw = (x: number, width: number, at: number): void => {
                context.drawImage(image, x / plan.scale, p.y / plan.scale, width / plan.scale, p.height / plan.scale, at, 0, width, p.height);
            };
            if (p.key > 0) draw(0, p.key, 0);
            draw(p.x, p.width, p.key);
            const url = canvas.toDataURL('image/jpeg', PIECE_QUALITY);
            return { base64: url.slice(url.indexOf(',') + 1), mediaType: 'image/jpeg' };
        });
    } finally {
        image.close();
    }
}
