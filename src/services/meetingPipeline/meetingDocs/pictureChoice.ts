/** Which pictures of a document are worth reading (pure): big enough, not a logo, the places with the least text first. */

export const MAX_PICTURES_PER_RUN = 20;
/** A picture on a slide must cover at least this part of it. */
export const MIN_SLIDE_SHARE = 0.08;
export const MIN_DOC_WIDTH_PX = 400;
export const MIN_DOC_HEIGHT_PX = 200;
/** The same picture on this many places is a logo. */
export const LOGO_PLACES = 3;

export const DRAWABLE = new Set(['png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff', 'webp', 'avif', 'svg']);

export interface PictureCandidate {
    /** Where the bytes are: an entry name. */
    source: string;
    place: number;
    ext: string;
    /** Slide: part of the slide covered (0..1). Word: 1 when large enough, else 0. */
    share: number;
    /** Characters of text in the same place. */
    textChars: number;
}

export interface PictureChoice {
    chosen: PictureCandidate[];
    /** Worth reading but not drawable, or over the limit: counted as not read. */
    unread: number;
}

export function choosePictures(candidates: readonly PictureCandidate[], max = MAX_PICTURES_PER_RUN): PictureChoice {
    const places = new Map<string, Set<number>>();
    for (const c of candidates) places.set(c.source, (places.get(c.source) ?? new Set()).add(c.place));
    const seen = new Set<string>();
    let unread = 0;
    const worth = candidates.filter((c) => {
        if (c.ext === 'gif' || c.share < MIN_SLIDE_SHARE || (places.get(c.source)?.size ?? 0) >= LOGO_PLACES) return false;
        const key = `${c.place} ${c.source}`;
        if (seen.has(key)) return false;
        seen.add(key);
        if (!DRAWABLE.has(c.ext)) { unread++; return false; }
        return true;
    });
    const ranked = [...worth].sort((a, b) => a.textChars - b.textChars || b.share - a.share || a.place - b.place || a.source.localeCompare(b.source));
    unread += Math.max(0, ranked.length - max);
    return { chosen: ranked.slice(0, max).sort((a, b) => a.place - b.place || a.source.localeCompare(b.source)), unread };
}
