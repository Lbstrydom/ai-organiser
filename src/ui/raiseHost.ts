/**
 * What both review windows share about "Raise with…": the window's id (its raises become final when it closes), the picker inside a row, the
 * raised row with Undo and Next meeting, and the answers to a failure. The window decides what a raise is (a meeting decision or sweep keys) and
 * hands in the two calls; this draws the rest and keeps nothing but what is on screen.
 */
import { Notice } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { Result } from '../core/result';
import { laterChoices, dayString } from '../services/filing/laterDate';
import { setLater } from '../services/filing/laterNote';
import { readLaterDay } from '../services/rhythm/bringBackOn';
import { personIndex } from '../services/rhythm/personNotes';
import { presentOthers, raiseAvailable } from '../services/rhythm/raiseChoices';
import { closeRaiseWindow, newRaiseWindowId } from '../services/rhythm/raiseTopic';
import type { Raised, RaiseTarget } from '../services/rhythm/raiseFlow';
import { renderPersonPicker } from './components/PersonPicker';
import { renderRaisedRow } from './components/RaisedRow';
import { refreshProcessViews } from './views/processRefresh';
import { logger } from '../utils/logger';

export interface RaiseEntry { raised: Raised; person: string; personPath: string; offerNext: boolean; note: string }

/**
 * "Next meeting…" is shown once for a person in a window. While a raised row of that person offers it, the person's agenda block below does not;
 * with no raised row (or after its Undo) the agenda block offers it as before.
 */
export function agendaOffersNext(agendaOffers: boolean, entries: ReadonlyMap<string, Pick<RaiseEntry, 'personPath' | 'offerNext'>>, personPath: string): boolean {
    if (!agendaOffers) return false;
    for (const e of entries.values()) if (e.personPath === personPath && e.offerNext) return false;
    return true;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');

export class RaiseHost {
    readonly windowId = newRaiseWindowId();
    readonly entries = new Map<string, RaiseEntry>();
    readonly picking = new Set<string>();
    private busy = false;
    /** The listeners and elements of what each row drew, so one row can be drawn again without touching the others */
    private slots = new Map<string, Array<() => void>>();
    private keep(key: string, c: () => void): void { const list = this.slots.get(key) ?? []; list.push(c); this.slots.set(key, list); }

    /** `afterNext`: a person's note got its return date from a raised row, so what the window shows about the person is read again */
    constructor(private readonly plugin: AIOrganiserPlugin, private readonly redraw: (key: string) => void, private readonly afterNext?: () => void) {}

    /** The switch, an inbox feature and a people folder: without all three no button exists. */
    available(): boolean { return raiseAvailable(this.plugin.settings); }

    /** Called before the window draws again: the listeners of the old drawing go. */
    reset(): void { for (const list of this.slots.values()) for (const c of list.splice(0)) c(); this.slots.clear(); }

    /** One row is drawn again: only its own listeners go. */
    clearSlot(key: string): void { for (const c of (this.slots.get(key) ?? []).splice(0)) c(); }

    private say(code: string): void { new Notice(formatGuidance(describeError(this.plugin.t, code)), 9000); }

    /** The picker inside a row. `raise` does the window's two steps and answers with what Undo needs. */
    drawPicker(host: HTMLElement, key: string, present: readonly string[], raise: (target: RaiseTarget) => Promise<Result<Raised>>): void {
        const index = personIndex(this.plugin);
        if (!index.ok) { this.picking.delete(key); this.say(index.error); return; }
        const t = this.plugin.t.rhythm;
        this.keep(key, renderPersonPicker(host, {
            text: { label: t.raisePickerLabel, present: t.raisePresent, searchLabel: t.raiseSearchLabel, whichNote: t.raiseWhichNote, several: t.raiseSeveral, makeNote: t.raiseMakeNote, useNote: t.raiseUseNote, cancel: t.raiseCancel, noPeople: t.raiseNoPeople, nameLabel: t.raiseNameLabel },
            index: index.value,
            present: presentOthers(present, this.plugin.settings.meetingMyNames),
            onChoose: (target, name) => { void this.run(key, target, name, raise); },
            onCancel: () => { this.picking.delete(key); this.redraw(key); },
        }));
    }

    private async run(key: string, target: RaiseTarget, name: string, raise: (target: RaiseTarget) => Promise<Result<Raised>>): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        try {
            const r = await raise(target);
            // The picker stays, so the person can choose again; the reason is said.
            if (!r.ok) { this.say(r.error); return; }
            const day = await readLaterDay(this.plugin, r.value.path);
            const future = day.ok && day.value !== null && day.value > dayString(new Date());
            this.picking.delete(key);
            this.entries.set(key, { raised: r.value, person: 'path' in target ? nameOf(target.path) : name, personPath: r.value.path, offerNext: day.ok && !future, note: '' });
            refreshProcessViews(this.plugin.app);
            this.redraw(key);
        } catch (e) {
            logger.error('Rhythm', 'Could not raise the topic', e);
            this.say('unknown');
        } finally {
            this.busy = false;
        }
    }

    /** The raised row: where the matter is, Next meeting… and Undo. `undo` takes the raise back in the window's own order. */
    drawRaised(host: HTMLElement, key: string, undo: (raised: Raised) => Promise<Result<unknown>>, afterUndo: () => void): void {
        const e = this.entries.get(key);
        if (!e) return;
        const t = this.plugin.t.rhythm;
        const f = this.plugin.t.filing;
        const now = Date.now();
        const handle = renderRaisedRow(host, {
            status: (e.raised.added ? t.raiseOnAgenda : t.raiseWasThere).replace('{name}', () => e.person),
            undoLabel: t.raiseUndo, nextLabel: t.raiseNextMeeting,
            laterText: { later: f.later, tomorrow: f.laterTomorrow, nextWeek: f.laterNextWeek, pick: f.laterPick, pickLabel: f.laterPickLabel, pickConfirm: f.laterPickConfirm },
            choices: laterChoices(now), min: laterChoices(now).tomorrow, offerNext: e.offerNext,
            onUndo: () => {
                if (this.busy) return;
                this.busy = true;
                handle.setBusy(true);
                void undo(e.raised).then((r) => {
                    if (r.ok) { this.entries.delete(key); new Notice(t.raiseUndone, 3000); afterUndo(); return; }
                    e.note = formatGuidance(describeError(this.plugin.t, r.error));
                    handle.say(e.note);
                }).catch((err: unknown) => { logger.error('Rhythm', 'Undo failed', err); handle.say(formatGuidance(describeError(this.plugin.t, 'unknown'))); })
                    .finally(() => { this.busy = false; handle.setBusy(false); });
            },
            onNext: (day) => {
                if (this.busy) return;
                this.busy = true;
                handle.setBusy(true);
                void setLater(this.plugin, e.personPath, day).then((r) => {
                    if (!r.ok) { handle.say(formatGuidance(describeError(this.plugin.t, r.error))); return; }
                    e.offerNext = false;
                    handle.hideNext();
                    refreshProcessViews(this.plugin.app);
                    this.afterNext?.();
                }).catch((err: unknown) => { logger.error('Rhythm', 'Next meeting failed', err); handle.say(formatGuidance(describeError(this.plugin.t, 'unknown'))); })
                    .finally(() => { this.busy = false; handle.setBusy(false); });
            },
        });
        if (e.note) handle.say(e.note);
        this.keep(key, () => handle.destroy());
    }

    /** The window closed: its raises are final. Resolves after any write under way. */
    close(): Promise<void> { this.reset(); return closeRaiseWindow(this.plugin, this.windowId); }
}
