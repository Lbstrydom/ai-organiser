/**
 * The parts of a meeting in "Update this meeting note": which parts there are, which are told in full and which in brief, and the remake
 * that applies the choices. The choices live in the note's own `aio-parts` property, so every computer that has the note has them; the
 * parts come from the note, else from the meeting's last reading on this computer. Nothing here calls a model.
 */
import { err, ok, type Result } from '../../../core/result';
import { logger } from '../../../utils/logger';
import { withProperty } from '../agendaLink';
import { PARTS_KEY, partsOf, reconcile, storedOf, withParts, type MeetingPart, type PartChoice, type ReconciledPart, type StoredPart } from '../meetingParts';

export const PARTS_INVALID = 'meeting-parts-invalid';
export const PARTS_UNREADABLE = 'meeting-parts-unreadable';
export const PARTS_SAVE_FAILED = 'meeting-parts-save-failed';

/**
 * What the window shows. `note`: the choices the note keeps (with the last reading here, when there is one); `record`: the last reading's
 * parts, all full; `none`: no parts known yet; `invalid`: the note's value cannot be read, only Start over is offered.
 */
export interface PartsView { source: 'note' | 'record' | 'none' | 'invalid'; parts: ReconciledPart[] }

export interface PartChoicesPorts {
    readNote(path: string): Promise<Result<string | null>>;
    meetingOf(path: string): string | null;
    /** The parts the meeting's last reading on this computer gave; null without one */
    readingParts(meetingId: string): Promise<MeetingPart[] | null>;
    /** One write of the note through the write seam; `recompute` runs on the note as it is at the write (`baseline`: as read before) */
    editNote(path: string, baseline: string, recompute: (current: string) => Result<string>): Promise<Result<unknown>>;
}

/** The kept parts as the window shows them without a reading here: what they were, as chosen. */
const asKept = (parts: readonly StoredPart[]): ReconciledPart[] =>
    parts.map((p) => ({ id: p.id, readId: p.id, title: p.title, spans: p.spans, brief: null, briefable: true, choice: p.choice, level: p.choice }));

export class PartChoices {
    constructor(private readonly p: PartChoicesPorts) {}

    async load(notePath: string): Promise<Result<PartsView>> {
        try {
            const text = await this.p.readNote(notePath);
            if (!text.ok || text.value === null) return err(PARTS_UNREADABLE);
            const kept = partsOf(text.value);
            if (kept.kind === 'invalid') return ok({ source: 'invalid', parts: [] });
            const meetingId = this.p.meetingOf(notePath);
            const reading = meetingId === null ? null : await this.p.readingParts(meetingId);
            if (kept.kind === 'valid') return ok({ source: 'note', parts: reading ? reconcile(kept.parts, reading) : asKept(kept.parts) });
            return ok(reading ? { source: 'record', parts: reconcile(null, reading) } : { source: 'none', parts: [] });
        } catch (e) {
            logger.warn('MeetingPipeline', 'Could not list the parts of the meeting', e);
            return err(PARTS_UNREADABLE);
        }
    }

    /**
     * Keep the person's choices in the note. `choices`: by part id; a part not named keeps what the view shows. A part without a short
     * version is kept as chosen: it is told in full while its reading has none. Refused when the note's value became unreadable meanwhile.
     */
    save(notePath: string, view: PartsView, choices: ReadonlyMap<string, PartChoice>): Promise<Result<void>> {
        if (view.source === 'invalid' || view.parts.length === 0) return Promise.resolve(err(PARTS_INVALID));
        const parts = storedOf(view.parts.map((p) => ({ ...p, choice: choices.get(p.id) ?? p.choice })));
        return this.write(notePath, parts, false);
    }

    /** Replace a value that cannot be read: the parts of the last reading here, all full; without a reading, an empty list. */
    async startOver(notePath: string): Promise<Result<void>> {
        const meetingId = this.p.meetingOf(notePath);
        const reading = meetingId === null ? null : await this.p.readingParts(meetingId).catch(() => null);
        return this.write(notePath, reading ? storedOf(reconcile(null, reading)) : [], true);
    }

    private async write(notePath: string, parts: readonly StoredPart[], over: boolean): Promise<Result<void>> {
        try {
            const before = await this.p.readNote(notePath);
            if (!before.ok || before.value === null) return err(PARTS_SAVE_FAILED);
            const done = await this.p.editNote(notePath, before.value, (current) => {
                // A value made unreadable meanwhile is replaced only by Start over
                if (!over && partsOf(current).kind === 'invalid') return err(PARTS_INVALID);
                return ok(parts.length > 0 ? withParts(current, parts) : withProperty(current, PARTS_KEY, `${PARTS_KEY}: []\n`));
            });
            if (done.ok) return ok(undefined);
            logger.warn('MeetingPipeline', `The choices for the parts were not saved (${done.error})`);
            return err(done.error === PARTS_INVALID ? PARTS_INVALID : PARTS_SAVE_FAILED);
        } catch (e) {
            logger.warn('MeetingPipeline', 'The choices for the parts were not saved', e);
            return err(PARTS_SAVE_FAILED);
        }
    }
}
