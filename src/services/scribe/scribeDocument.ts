/**
 * What the Scribe import needs from a PDF, as plain data. Only `scribePdf.ts` knows pdf.js; the parser, the identity rules
 * and the note writer see these types, so they are tested without a PDF library.
 */

export interface DocText {
    text: string;
    x: number;
    /** Baseline, in PDF coordinates: larger is higher on the page. */
    y: number;
    h: number;
}

export interface DocInk {
    rect: [number, number, number, number];
    /** Each stroke as x0,y0,x1,y1,... */
    strokes: number[][];
}

export interface DocImage {
    /** SHA-256 of the decoded pixels and size: the same picture in two exports has the same hash. */
    hash: string;
    width: number;
    height: number;
    /** 32x42 one-bit ink grid, base64 (168 bytes), for telling an added-to page from another page. */
    thumb: string;
    /** Share of pixels that are not paper. */
    inkShare: number;
}

export interface DocPage {
    width: number;
    height: number;
    texts: DocText[];
    inks: DocInk[];
    images: DocImage[];
}

export interface ScribeDocument {
    pages: DocPage[];
}

/** Pictures of one open document. Boxes are in PDF coordinates [x1, y1, x2, y2]. */
export interface ScribePictures {
    render(page: number, box: [number, number, number, number] | null, maxWidth: number): Promise<Uint8Array>;
    close(): void;
}

export interface OpenedScribePdf {
    doc: ScribeDocument;
    pictures: ScribePictures;
}

/** Limits on a file the import will read. */
export const MAX_SCRIBE_BYTES = 60 * 1024 * 1024;
export const MAX_SCRIBE_PAGES = 500;
/** A page with less ink than this share is blank: it says nothing about which notebook it is from, and is never sent. */
export const BLANK_INK_SHARE = 0.0002;
export const THUMB_W = 32;
export const THUMB_H = 42;
