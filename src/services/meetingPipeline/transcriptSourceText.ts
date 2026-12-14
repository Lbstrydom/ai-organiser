/**
 * An exported transcript's bytes as text. Kept apart from the runtime so it is tested on real files (a `.docx` read by officeparser).
 */
import { Result, err, ok } from '../../core/result';
import { logger } from '../../utils/logger';
import type { TranscriptFormat } from './meetingTranscriptParse';

const bytesOf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** An export's bytes as text: UTF-8 (UTF-16 when the file says so with its byte-order mark), or a Word document's paragraphs. */
export async function transcriptText(bytes: Uint8Array, format: TranscriptFormat): Promise<Result<string>> {
    if (format !== 'docx') {
        const utf16 = bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
        const label = utf16 ? (bytes[0] === 0xff ? 'utf-16le' : 'utf-16be') : 'utf-8';
        return ok(new TextDecoder(label).decode(bytes));
    }
    try {
        const parser = (await import('officeparser')) as { parseOffice?: (input: ArrayBuffer) => Promise<{ toText: () => string } | string> };
        if (typeof parser.parseOffice !== 'function') return err('meeting-transcript-unreadable');
        const parsed = await parser.parseOffice(bytesOf(bytes));
        return ok(typeof parsed === 'string' ? parsed : parsed.toText());
    } catch (e) {
        logger.warn('MeetingPipeline', 'The Word transcript could not be read', e);
        return err('meeting-transcript-unreadable');
    }
}
