/** A document as the meeting sees it: numbered places (slides, pages, sections) made of parts. */
export type DocumentKind = 'pptx' | 'docx' | 'pdf' | 'image' | 'xlsx' | 'text';
export type PartKind = 'text' | 'table' | 'chart' | 'diagram' | 'notes' | 'picture';

export interface Part {
    kind: PartKind;
    /** May hold line breaks. Empty for a picture that has not been read. */
    text: string;
    /** The id of the picture this part's text is read from. */
    picture?: string;
    /** A spreadsheet row: its number in the sheet and its values under their headings. */
    row?: number;
    cells?: RowCell[];
    /** The slide's or section's own title. */
    isTitle?: true;
}

export interface RowCell {
    heading: string;
    /** As the sheet shows it. */
    text: string;
    /** YYYY-MM-DD, when the cell holds a real date. */
    date?: string;
    unread?: true;
}

/** What of a sheet was read. */
export interface SheetFacts {
    /** Every column that was read, also one that is empty in a row. */
    headings: string[];
    /** Every visible row and column, with every value, was read. Hidden ones are left out on purpose and counted apart. */
    complete: boolean;
    rows: number;
    rowsNotRead: number;
    columnsNotRead: number;
    /** Lines above the heading row: a title, the plan's name. Not sent. */
    linesAbove: number;
    hiddenRows: number;
    hiddenColumns: number;
    unreadCells: number;
    shortenedCells: number;
    /** Merged values not carried to their rows. */
    mergesNotRead: number;
}

export interface Place {
    sheet?: SheetFacts;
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
    /** Spreadsheets: visible sheets over the limit. */
    sheetsNotRead?: number;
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
