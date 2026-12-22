/**
 * A picture's own document file, read back (pure): the text that was read from the picture, so it can be the meeting's agenda or a
 * document read with it without the picture, which is never saved. Only a file the app wrote for a picture is one.
 */
import { readDocumentFile } from './agendaCheck';
import type { ReadDocument } from './documentTypes';

/** The line a picture's file starts with (`coverageLine`). */
export const FROM_PICTURE_LINE = 'Read by AI from the picture.';

export interface PictureFile {
    id: string;
    /** The meeting it belongs to */
    of: string;
    /** Still what the app wrote */
    whole: boolean;
    title: string;
    text: string;
}

export function pictureFile(file: string): PictureFile | null {
    const head = readDocumentFile(file);
    if (!head) return null;
    const lines = file.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '').split('\n');
    const from = lines.findIndex((l) => l.startsWith(FROM_PICTURE_LINE));
    if (from < 0) return null;
    const title = lines.find((l) => l.startsWith('# '))?.slice(2).trim() ?? '';
    const text = lines.slice(from + 1).filter((l) => l.startsWith('- ')).map((l) => l.slice(2).replace(/\\(.)/g, '$1').replace(/\u200b/g, ''));
    return { id: head.id, of: head.of, whole: head.whole, title, text: text.join('\n') };
}

/** The text as a document of one place, as the meeting reads it. */
export function pictureDocument(text: string): ReadDocument {
    return {
        kind: 'image',
        places: [{ n: 1, title: '', parts: [{ kind: 'text', text }] }],
        pictures: [],
        counts: { total: 1, empty: 0, hidden: 0, shortened: 0, charts: 0, diagrams: 0, unread: 0 },
        hasNotes: false,
    };
}
