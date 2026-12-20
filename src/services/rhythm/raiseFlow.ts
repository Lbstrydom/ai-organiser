/**
 * "Raise with…" in both review windows: the order of the steps, and the reverse order of Undo. The window only draws and calls these.
 *
 * Raise: the topic is written first, then the action is decided (meeting) or its keys saved (sweep). If the second step fails the topic stays
 * and the row stays as it was; pressing again finds the topic (the same raise id) and only repeats the second step.
 * Undo: look (the line stands once, open, unchanged), reopen the action or remove the keys, remove the line last. If the last step fails the
 * second step is taken back; if even that fails the matter is in both places and the receipt says so. It is never in neither.
 * Nothing here sends anything to Google or writes a sweep record.
 */
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import type { DecisionReceipt, MeetingActionsService, Selection } from '../meetingPipeline/meetingActionsService';
import { addRaisedItemKeys, removeRaisedItemKeys } from '../inboxSweep/sweepCommit';
import { raiseTopic, removeTopic, lookTopic, type RaiseInput } from './raiseTopic';

export type RaiseTarget = RaiseInput['person'];

export interface RaiseRequest {
    person: RaiseTarget;
    text: string;
    sourcePath: string;
    /** One id per row: pressing again counts once */
    raiseId: string;
    windowId: string;
}

/** What Undo needs, kept by the row while its window is open */
export interface Raised {
    path: string;
    line: string;
    /** This raise put the line there (it was not on the agenda before) */
    added: boolean;
    raiseId: string;
    how: { kind: 'meeting'; sel: Selection; receipt: DecisionReceipt } | { kind: 'sweep'; notePath: string; /** Every key of the item, so an Undo that has to be taken back restores all of it; which of them Undo may remove is decided by the raise's claim */ keys: string[] };
}

const input = (r: RaiseRequest): RaiseInput => ({ person: r.person, text: r.text, source: { path: r.sourcePath }, raiseId: r.raiseId, windowId: r.windowId });

/** Meeting row: topic, then the existing decision "dismiss" */
export async function raiseMeetingAction(plugin: AIOrganiserPlugin, service: Pick<MeetingActionsService, 'reviewer' | 'dismissForRaise'>, sel: Selection, r: RaiseRequest): Promise<Result<Raised>> {
    // Another computer reviews: nothing is written, not even the topic.
    if (service.reviewer() !== 'this') return err('meeting-actions-other-device');
    const topic = await raiseTopic(plugin, input(r));
    if (!topic.ok) return err(topic.error);
    const decided = await service.dismissForRaise(sel);
    if (!decided.ok) return err(decided.error);
    return ok({ path: topic.value.path, line: topic.value.line, added: topic.value.added, raiseId: r.raiseId, how: { kind: 'meeting', sel, receipt: decided.value } });
}

/** Sweep row: topic, then the item's keys are remembered so the sweep does not offer it again */
export async function raiseSweepItem(plugin: AIOrganiserPlugin, notePath: string, keys: readonly string[], r: RaiseRequest): Promise<Result<Raised>> {
    const topic = await raiseTopic(plugin, input(r));
    if (!topic.ok) return err(topic.error);
    const saved = await addRaisedItemKeys(plugin, notePath, keys, r.raiseId);
    if (!saved.ok) return err(saved.error);
    return ok({ path: topic.value.path, line: topic.value.line, added: topic.value.added, raiseId: r.raiseId, how: { kind: 'sweep', notePath, keys: [...keys] } });
}

/**
 * Undo one raise. `raise-undo-failed` means the matter is in both places (reopened and still on the agenda); any other error means nothing
 * changed, or the second step was put back.
 */
export async function undoRaise(plugin: AIOrganiserPlugin, service: Pick<MeetingActionsService, 'undoRaise' | 'dismissForRaise'> | null, raised: Raised, sweepNotePath?: string): Promise<Result<Raised['how']>> {
    // 1. Look. A line that was already on the agenda is not this raise's to check.
    if (raised.added) {
        const look = await lookTopic(plugin, raised.path, raised.line);
        if (!look.ok) return err(look.error);
    }
    const how = raised.how;
    if (how.kind === 'meeting' && service === null) return err('unknown');
    // 2. Reopen the action, or remove the keys this raise added.
    if (how.kind === 'meeting') {
        const reopened = await service!.undoRaise(how.sel, how.receipt);
        if (!reopened.ok) return err(reopened.error);
    } else {
        const freed = await removeRaisedItemKeys(plugin, sweepNotePath ?? how.notePath, how.keys, raised.raiseId);
        if (!freed.ok) return err(freed.error);
    }
    // 3. Remove the line last. Several raises can rest on it: the line goes with the last one, and never when a closed window's raise is final.
    const removed = await removeTopic(plugin, { path: raised.path, line: raised.line, raiseId: raised.raiseId });
    if (removed.ok) return ok(how);
    // Taken back: the action is decided again, or the keys are saved again.
    if (how.kind === 'meeting') {
        const again = await service!.dismissForRaise(how.sel);
        if (!again.ok) return err('raise-undo-failed');
        how.receipt = again.value;
    } else {
        const again = await addRaisedItemKeys(plugin, sweepNotePath ?? how.notePath, how.keys, raised.raiseId);
        if (!again.ok) return err('raise-undo-failed');
    }
    return err(removed.error);
}
