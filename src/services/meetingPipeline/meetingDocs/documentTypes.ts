/** A document as the meeting sees it: numbered places (slides, pages, sections) made of parts. */
export type DocumentKind = 'pptx' | 'docx' | 'pdf' | 'image';
export type PartKind = 'text' | 'table' | 'chart' | 'diagram' | 'notes' | 'picture';

export interface Part {
    kind: PartKind;
    /** May hold line breaks. Empty for a picture that has not been read. */
    text: string;
    /** The id of the picture this part's text is read from. */
    picture?: string;
    /** The slide's or section's own title. */
    isTitle?: true;
}

export interface Place {
    /** A slide or page number as the program shows it, or the number of a section. */
    n: number;
    /** '' when the place has no title */
    title: string;
    hidden?: true;
    parts: Part[];
}

export interface PictureData {
    id: string;
    place: number;
    /** File extension without the dot; `page` pictures are JPEG. */
    ext: string;
    bytes: Uint8Array;
    /** The picture is the whole document (a screenshot): read in pieces, row by row. */
    screenshot?: true;
}

export interface ReadCounts {
    /** slides, pages or sections in the file */
    total: number;
    /** places with nothing readable */
    empty: number;
    /** hidden slides, included or not */
    hidden: number;
    /** places or parts cut short */
    shortened: number;
    charts: number;
    diagrams: number;
    /** pictures, charts or pages that could not be read or did not fit */
    unread: number;
}

export interface ReadDocument {
    kind: DocumentKind;
    places: Place[];
    /** The chosen pictures, not yet read. */
    pictures: PictureData[];
    counts: ReadCounts;
    hasNotes: boolean;
    /** Word without headings, where a place is "Part n". */
    unnamedSections?: true;
}

export interface ReadOptions {
    notes: boolean;
    hidden: boolean;
    signal?: AbortSignal;
}
