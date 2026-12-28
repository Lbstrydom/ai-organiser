/**
 * The only door to officeparser (`tests/officeParsing.test.ts` holds it shut).
 *
 * officeparser picks its parser from the file's content, not its name, and its browser build holds its own copy of pdf.js
 * (GHSA-hq66-cqwq-w95j) that loads its worker from a CDN. So it is only ever given a zip-based file (Word, PowerPoint,
 * Excel, OpenDocument) or RTF; a PDF under any name is refused here and PDFs are read with Obsidian's pdf.js instead. An allow-list,
 * not a `%PDF` test: the type detection also finds a PDF behind a byte-order mark or an ID3 tag.
 */
import { logger } from '../utils/logger';

export interface OfficeParser {
    parseOffice(input: ArrayBuffer): Promise<{ toText(): string }>;
}

export const NOT_AN_OFFICE_FILE =
    'This is not a Word, PowerPoint or OpenDocument file. If it is a PDF, rename it so that it ends in .pdf and try again.';

const starts = (input: ArrayBuffer, magic: string): boolean =>
    new TextDecoder('latin1').decode(input.slice(0, magic.length)) === magic;

/** A zip (Word, PowerPoint, Excel, OpenDocument) or an RTF file: neither can be detected as a PDF. */
function isOfficeFile(input: ArrayBuffer): boolean {
    return starts(input, 'PK\u0003\u0004') || starts(input, '{\\rtf');
}

/** officeparser behind the zip-only guard, or null when it cannot be loaded. */
export async function loadOfficeParser(): Promise<OfficeParser | null> {
    try {
        const officeParser = await import('officeparser');
        // A half-initialised module (esbuild's __commonJS caches exports after a thrown factory) has no parseOffice.
        const candidate = officeParser as { parseOffice?: unknown };
        if (typeof candidate.parseOffice !== 'function') {
            logger.warn('Core', 'officeparser loaded but parseOffice is not a function', {
                exportKeys: Object.keys(officeParser ?? {}),
            });
            return null;
        }
        return {
            parseOffice: async (input) => {
                if (!isOfficeFile(input)) throw new Error(NOT_AN_OFFICE_FILE);
                return officeParser.parseOffice(input);
            },
        };
    } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error ? err.stack : undefined;
        logger.warn('Core', `officeparser not available: ${errorMessage}`, { stack });
        return null;
    }
}
