/**
 * The one place that says an inbox note is handled: `capture-status: processed` in its properties, the mark of the capture inbox. A handled note
 * waits nowhere: not in "to file", not in the count, not as a new capture. The sweep is no reader of it, on purpose: a short text can be a
 * commitment, so the sweep reads the note once like any other and no task is lost.
 */
import { Result, ok, err } from '../../core/result';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { readCaptureId, readCaptureStatus, setCaptureKeys, setCaptureStatus } from '../captureInbox/frontmatterKey';
import { CAPTURE_STATUS_KEY, CAPTURE_STATUS_PROCESSED } from '../captureInbox/captureTypes';
import { isSwept, type SweepLedger } from '../inboxSweep/sweepLedger';
import { LATER_KEY, isSetAside, removeLaterChecked } from './laterDate';

export const isHandled = (properties: Record<string, unknown> | undefined): boolean => properties?.[CAPTURE_STATUS_KEY] === CAPTURE_STATUS_PROCESSED;

/** Mark a note handled; nothing else in it changes. As in filing, a return date goes, or with `keepFuture` only one that has come. */
export function markHandled(text: string, o: { id: string; now: number; keepFuture: boolean }): Result<string> {
    let next: string;
    if (readCaptureStatus(text) === null && readCaptureId(text) === null) {
        const set = setCaptureKeys(text, { id: o.id, status: CAPTURE_STATUS_PROCESSED });
        if (!set.ok) return err('add-properties');
        next = set.value.text;
    } else {
        const set = setCaptureStatus(text, CAPTURE_STATUS_PROCESSED);
        if (!set.ok) return err('add-properties');
        next = set.value;
    }
    const later = readFrontmatterRecord(next)?.[LATER_KEY];
    if (later === undefined || (o.keepFuture && isSetAside(later, o.now))) return ok(next);
    const off = removeLaterChecked(next);
    return off.ok ? off : err('add-properties');
}

/** The plugin's own change of a note does not make it unread: a note that was swept with exactly the old text counts as swept with the new one. */
export function carrySwept(ledger: SweepLedger, path: string, from: string, to: string): SweepLedger {
    return from !== to && isSwept(ledger, path, from) ? { ...ledger, [path]: { ...ledger[path], sha256: to } } : ledger;
}
