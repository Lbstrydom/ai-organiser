/**
 * Where a PDF that a person typed or chose is: in the vault, on this computer, or on the web. Pure.
 */

export type PdfSourceKind = 'vault' | 'file' | 'url';

/** "Copy as path" puts quotes around a path. */
export function cleanSourceText(value: string): string {
    const text = value.trim();
    const quoted = /^"(.*)"$/.exec(text) ?? /^'(.*)'$/.exec(text);
    return (quoted ? quoted[1] : text).trim();
}

export function isWebAddress(value: string): boolean {
    return /^https?:\/\//i.test(value);
}

/** A leading "/" can be a vault path too, so the caller says whether the vault has it. */
export function pdfSourceKind(value: string, inVault: (path: string) => boolean): PdfSourceKind {
    if (isWebAddress(value)) return 'url';
    if (/^file:\/\//i.test(value) || /^[a-z]:[\\/]/i.test(value) || /^\\\\/.test(value)) return 'file';
    if (value.startsWith('/') && !inVault(value)) return 'file';
    return 'vault';
}

/**
 * Whether a ticked PDF is looked up in the vault. Only a path the person typed or chose may be read from the computer: one written in
 * the note can come from somebody else, and on Windows opening `//server/x.pdf` signs in to that server.
 */
export function pdfIsInVault(value: string, chosen: boolean, inVault: (path: string) => boolean): boolean {
    return chosen ? pdfSourceKind(value, inVault) === 'vault' : !isWebAddress(value);
}

/** The id of a Google Drive file link (`/file/d/ID`, `open?id=`, `uc?id=`), else null. */
export function driveFileId(url: string): string | null {
    try {
        const parsed = new URL(url);
        if (parsed.hostname !== 'drive.google.com' && parsed.hostname !== 'drive.usercontent.google.com') return null;
        const inPath = /\/file\/(?:u\/\d+\/)?d\/([\w-]+)/.exec(parsed.pathname);
        if (inPath) return inPath[1];
        const id = parsed.searchParams.get('id');
        return id && /^[\w-]+$/.test(id) && /^\/(open|uc|download)$/.test(parsed.pathname) ? id : null;
    } catch {
        return null;
    }
}

/** The address that gives the file itself. `confirm=t` skips the page Drive shows before a large file. */
export function driveDownloadUrl(id: string): string {
    return `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
}

/** A PDF starts with `%PDF`, within the first 1 KB. */
export function looksLikePdf(bytes: ArrayBuffer | Uint8Array): boolean {
    const head = new Uint8Array(bytes instanceof Uint8Array ? bytes.subarray(0, 1024) : bytes.slice(0, 1024));
    return String.fromCharCode(...head).includes('%PDF');
}

/** `C:\a b\x.pdf` as a link that opens the file: `file:///C:/a%20b/x.pdf`. */
export function fileUrl(path: string): string {
    if (/^file:\/\//i.test(path)) return path;
    const slashed = path.replace(/\\/g, '/');
    const encoded = encodeURI(slashed).replace(/[()#?]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    if (slashed.startsWith('//')) return `file:${encoded}`;
    return `file://${slashed.startsWith('/') ? '' : '/'}${encoded}`;
}
