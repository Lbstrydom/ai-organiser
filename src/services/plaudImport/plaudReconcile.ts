/**
 * Heals the record from the vault: a note whose properties name a Plaud recording that the record does not know (a lost record, a
 * note synced from another computer, the note that was pasted by hand before this feature) counts as that recording being handled.
 *
 * A transcript file under the transcript roots is never counted on its own: without a linking note it is not evidence of anything.
 * The note counts as LINKED only when it holds a well-formed `aio:plaud` block whose link resolves to a file carrying the same id.
 */
import type { Result } from '../../core/result';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { isAudioTarget, linkTargetPath, readPlaudBlock } from './plaudBlock';
import { cloneLedger, type LedgerEntry, type PlaudLedger } from './plaudLedger';
import { isPlaudId } from './plaudTypes';
import type { PlaudNoteRef } from './plaudWriter';

export interface ReconcileIo {
    readText(path: string): Promise<Result<string | null>>;
    /**
     * Whether a file is there (audio links only), as evidence: `ok(true)` verified present, `ok(false)` verified absent, `err` the lookup
     * failed. An unknown is never evidence, so a failed lookup advances nothing and the next run asks again.
     */
    checkExists?(path: string): Promise<Result<boolean>>;
    /** YYYY-MM-DD, used only when a note has no usable `recorded` */
    today(): string;
    nowIso(): string;
}

export interface ReconcileResult {
    ledger: PlaudLedger;
    changed: boolean;
    /** Ids that more than one note carries (shown as "Imported twice") */
    duplicates: string[];
    /** Notes that could not be read: the scan is not authoritative for their ids */
    unreadable: string[];
}

const dateOf = (v: unknown): string | null => {
    if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
    return null;
};

const headingOf = (text: string): string => {
    const m = /^#\s+(.+)$/m.exec(text.replace(/^---[\s\S]*?\r?\n---[ \t]*\r?\n/, ''));
    return m ? m[1].trim() : '';
};

export async function reconcileLedger(input: ReconcileInput, io: ReconcileIo): Promise<ReconcileResult> {
    const ledger = cloneLedger(input.ledger);
    const roots = input.transcriptRoots.map(normalisePath).filter((r) => r !== '');
    const owners = new Map<string, string[]>();
    let changed = false;
    for (const note of input.notes) {
        if (!isPlaudId(note.plaudId)) continue;
        if (roots.some((r) => isInsideOrEqual(normalisePath(note.path), r))) continue;
        const list = owners.get(note.plaudId) ?? [];
        list.push(note.path);
        owners.set(note.plaudId, list);
    }
    const unreadable: string[] = [];
    for (const [id, paths] of owners) {
        if (ledger.entries[id] || ledger.pending[id]) continue;
        // The scan only finds candidates. Each one is read again and judged on what it says now; the first with valid evidence wins
        // (sorted by path, so the choice is the same on every computer), and a candidate that cannot be judged never stops the others.
        // Only a verified `ok(true)` is evidence; a failed lookup also marks the scan as not authoritative, like an unreadable note.
        const audioPresent = async (audio: string): Promise<boolean> => {
            if (io.checkExists === undefined) return false;
            const found = await io.checkExists(audio);
            if (!found.ok) {
                unreadable.push(audio);
                return false;
            }
            return found.value;
        };
        for (const path of [...paths].sort()) {
            const read = await io.readText(path);
            if (!read.ok) {
                unreadable.push(path);
                continue;
            }
            const text = read.value;
            if (text === null) continue;
            const fm = readFrontmatterRecord(text);
            if (fm?.['plaud-id'] !== id) continue;
            const seen = ledger.seen[id];
            const meta = {
                title: seen?.title ?? (headingOf(text) || 'Plaud meeting'),
                recorded: seen?.recorded ?? dateOf(fm?.recorded) ?? io.today(),
                duration: seen?.duration ?? '',
            };
            const block = readPlaudBlock(text);
            let entry: LedgerEntry | null = null;
            if (!block.ok) continue;
            if (block.value === null) {
                // An audio-import note counts only while the audio it embeds is there; the audio path is restored on the entry.
                // Only the generated shape: the embed alone on its line, and no transcript lines (a transcript note that gained an embed is still a transcript import).
                const embed = /\[\d{1,2}:\d{2}/.test(text) ? undefined : /^!\[\[([^\]|#]+\.(?:ogg|mp3|m4a|wav))\]\][ \t]*$/im.exec(text)?.[1];
                if (embed !== undefined && !(await audioPresent(embed))) continue;
                entry = { state: 'imported', at: io.nowIso(), ...meta, path, ...(embed !== undefined ? { audio: embed } : {}) };
            } else {
                const link = block.value.link;
                // An audio link: the audio file's presence is the evidence (a binary file has no properties to check).
                if (isAudioTarget(link)) {
                    // Audio and transcript evidence are different contracts: a missing audio (or no way to check) leaves it unresolved.
                    if (await audioPresent(link)) entry = { state: 'linked', at: io.nowIso(), ...meta, path, sidecar: link };
                    else continue;
                } else {
                    const sidecar = linkTargetPath(link);
                    const sidecarRead = await io.readText(sidecar);
                    if (!sidecarRead.ok) {
                        unreadable.push(sidecar);
                        continue;
                    }
                    if (sidecarRead.value !== null && readFrontmatterRecord(sidecarRead.value)?.['plaud-id'] === id) entry = { state: 'linked', at: io.nowIso(), ...meta, path, sidecar };
                }
            }
            if (!entry) continue;
            ledger.entries[id] = entry;
            delete ledger.seen[id];
            changed = true;
            break;
        }
    }
    const duplicates = [...owners].filter(([, paths]) => paths.length > 1).map(([id]) => id).sort();
    return { ledger, changed, duplicates, unreadable };
}

export interface ReconcileInput {
    ledger: PlaudLedger;
    notes: PlaudNoteRef[];
    transcriptRoots: readonly string[];
}
