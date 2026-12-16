/**
 * A zip archive (PowerPoint, Word) read under fixed limits. Only entries that are asked for are unpacked, one after the other,
 * through a stream that counts the bytes that really come out: what the archive says about sizes is not trusted.
 */
import JSZip from 'jszip';
import { err, ok, type Result } from '../../../core/result';

export interface ZipLimits {
    maxFileBytes: number;
    maxEntries: number;
    maxXmlBytes: number;
    maxPictureBytes: number;
    maxTotalBytes: number;
}

/** JSZip's counting stream; its type declarations leave it out. */
interface Streamed {
    internalStream(type: 'uint8array'): {
        on(event: 'data', cb: (chunk: Uint8Array) => void): void;
        on(event: 'error' | 'end', cb: () => void): void;
        pause(): void;
        resume(): void;
    };
}

const MB = 1024 * 1024;
export const ZIP_LIMITS: ZipLimits = { maxFileBytes: 100 * MB, maxEntries: 20_000, maxXmlBytes: 4 * MB, maxPictureBytes: 10 * MB, maxTotalBytes: 60 * MB };

/** The first bytes of the old Office container, which is also what a password or sensitivity-label protected file is. */
const OLD_OFFICE = [0xd0, 0xcf, 0x11, 0xe0];
export const isOldOffice = (b: Uint8Array): boolean => OLD_OFFICE.every((v, i) => b[i] === v);

/** Central directory records, counted before the library turns each into an object; the file's own count is not trusted. */
function moreRecordsThan(bytes: Uint8Array, max: number): boolean {
    let found = 0;
    for (let at = bytes.indexOf(0x50); at >= 0 && at + 3 < bytes.length; at = bytes.indexOf(0x50, at + 1)) {
        if (bytes[at + 1] === 0x4b && bytes[at + 2] === 0x01 && bytes[at + 3] === 0x02 && ++found > max) return true;
    }
    return false;
}

export class BoundedZip {
    private used = 0;

    private constructor(private readonly zip: JSZip, private readonly limits: ZipLimits, private readonly signal?: AbortSignal) {}

    static async open(bytes: Uint8Array, limits: ZipLimits = ZIP_LIMITS, signal?: AbortSignal): Promise<Result<BoundedZip>> {
        if (bytes.length > limits.maxFileBytes) return err('meeting-docs-too-large');
        if (isOldOffice(bytes)) return err('meeting-docs-protected-file');
        if (moreRecordsThan(bytes, limits.maxEntries)) return err('meeting-docs-too-large');
        let zip: JSZip;
        try { zip = await JSZip.loadAsync(bytes); } catch { return err('meeting-docs-unreadable'); }
        return ok(new BoundedZip(zip, limits, signal));
    }

    has(name: string): boolean { return this.zip.files[name] !== undefined; }
    names(): string[] { return Object.keys(this.zip.files); }

    /** Null when the archive has no such entry. */
    async bytes(name: string, cap: number): Promise<Result<Uint8Array | null>> {
        const entry = this.zip.files[name];
        if (!entry || entry.dir) return ok(null);
        const chunks: Uint8Array[] = [];
        let size = 0;
        const failed = await new Promise<string | null>((resolve) => {
            const stream = (entry as unknown as Streamed).internalStream('uint8array');
            let done = false;
            const finish = (code: string | null): void => { if (!done) { done = true; stream.pause(); resolve(code); } };
            stream.on('data', (chunk: Uint8Array) => {
                if (done) return;
                size += chunk.length;
                // Counted as it comes, so entries that are read at the same time share one limit.
                this.used += chunk.length;
                if (this.signal?.aborted) finish('meeting-docs-cancelled');
                else if (size > cap || this.used > this.limits.maxTotalBytes) finish('meeting-docs-too-large');
                else chunks.push(chunk);
            });
            stream.on('error', () => finish('meeting-docs-unreadable'));
            stream.on('end', () => finish(null));
            stream.resume();
        });
        if (failed) return err(failed);
        const out = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) { out.set(c, at); at += c.length; }
        return ok(out);
    }

    /** An XML part as text; null when missing. A part with a document type declaration is refused (no entity tricks). */
    async xml(name: string): Promise<Result<string | null>> {
        const raw = await this.bytes(name, this.limits.maxXmlBytes);
        if (!raw.ok) return err(raw.error);
        if (raw.value === null) return ok(null);
        const wide = (raw.value[0] === 0xff && raw.value[1] === 0xfe) || (raw.value[0] === 0xfe && raw.value[1] === 0xff);
        const text = new TextDecoder(wide ? (raw.value[0] === 0xff ? 'utf-16le' : 'utf-16be') : 'utf-8').decode(raw.value);
        return /<!DOCTYPE/i.test(text) ? err('meeting-docs-unreadable') : ok(text);
    }

    picture(name: string): Promise<Result<Uint8Array | null>> { return this.bytes(name, this.limits.maxPictureBytes); }
}
