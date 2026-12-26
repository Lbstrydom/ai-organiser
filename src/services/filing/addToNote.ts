/**
 * "Add to a note": what waits in the inbox goes to a note the person chose. A short text is written there and the captured note is marked handled;
 * anything longer stays its own note, which the other one links to. The captured note's words are never changed and it is never deleted.
 *
 * Two notes, so an order: record, other note, mark. Whatever stops in between, the text is in the other note or the captured note still waits, and
 * `recoverAdds` finishes it on the next start. It never adds: it only finishes. An Undo goes the other way round, with a record of its own.
 * One at a time with filing and the sweep (`runExclusive`). Nothing here rejects.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { inAnyFolder } from '../../core/protectedPaths';
import { isPeopleFile } from '../../core/peopleFiles';
import { logger } from '../../utils/logger';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { takeOut } from '../../utils/keptSection';
import type { PendingSource } from '../../utils/noteStructure';
import { looksLikeHandback } from '../aiWorkspaces/handoffParser';
import { getCaptureController } from '../captureInbox/captureController';
import { finish, upsertEntry } from '../captureInbox/captureJournal';
import type { CaptureJournal } from '../captureInbox/captureTypes';
import { heldMirrorPaths, isCaptureActive } from '../captureInbox/heldMirror';
import { pathExclusion } from '../captureInbox/capturePolicy';
import { isFeatureEnabled } from '../featureService';
import { buildSnapshot } from '../inboxSweep/noteSnapshot';
import { runExclusive } from '../inboxSweep/sweepCommit';
import { exclusionReason } from '../inboxSweep/sweepGuard';
import { heldForMeeting } from '../meetingPipeline/join/meetingHold';
import { hasMeetingClaim } from '../meetingPipeline/meetingClaim';
import { meetingGuardPolicy } from '../meetingPipeline/meetingPolicy';
import { isUnderWay } from '../meetingPipeline/processingJournal';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { addPendingText } from '../noteEdit/noteMutation';
import { deviceId } from '../operations/operationIndex';
import { weeklyRhythmOn } from '../rhythm/rhythmGate';
import { dropRecord, readRecords, saveRecord, type AddRecord, type JournalPlace } from './addRecord';
import { findEntry, headingOf, isAsAdded, planEntry } from './captureEntry';
import { noteFilingOn } from './filingGate';
import { carrySwept, markHandled } from './handledNote';
import { COMPANION_KEYS, hasHandoffHeading } from './inboxScan';
import { mayKeepIn } from './keepTargets';
import { readLive } from './liveText';

/** What an Undo needs. It lives as long as the notice that offers it. */
interface Receipt {
    capture: TFile; target: TFile; source: PendingSource; raw: string;
    captureBefore: string; captureAfter: string; targetBefore: string; targetAfter: string;
    place: JournalPlace; undone: boolean;
}
export interface Added {
    kind: 'text' | 'link'; target: TFile;
    /** It stood there already; nothing was written to that note */
    had: boolean;
    /** The captured note does not wait any more. A link never marks it: it waits until it is filed. */
    marked: boolean;
    receipt: Receipt;
}
/** Whether anything was changed that could be taken back. */
export const canUndo = (a: Added): boolean => !a.had || a.receipt.captureBefore !== a.receipt.captureAfter;

const hashOf = async (text: string): Promise<string> => (await buildSnapshot('x.md', text, '')).contentHash;
const featureOn = (plugin: AIOrganiserPlugin): boolean => noteFilingOn(plugin.settings) || isFeatureEnabled(plugin.settings, 'capture-inbox');

/** Why this note is not one to add to another, or null. Without its text: what Obsidian and the lists know of it, for showing the button. */
export function addRefusal(plugin: AIOrganiserPlugin, file: TFile, text?: string): 'add-not-here' | 'add-left-out' | null {
    const { settings } = plugin;
    if (!featureOn(plugin) || file.extension !== 'md' || !inAnyFolder(file.path, settings.sweepInboxFolders ?? []) || isPeopleFile(file.path) || file.path === settings.sweepReportPath || heldForMeeting(plugin).has(file.path)) return 'add-not-here';
    const policy = meetingGuardPolicy(plugin);
    if (text === undefined ? pathExclusion(file.path, policy) : exclusionReason(file.path, text, policy)) return 'add-left-out';
    const cache = plugin.app.metadataCache.getFileCache(file);
    const properties = text === undefined ? cache?.frontmatter as Record<string, unknown> | undefined : readFrontmatterRecord(text);
    if (COMPANION_KEYS.some((k) => properties?.[k] !== undefined)) return 'add-not-here';
    const taken = text === undefined ? hasHandoffHeading(cache?.headings) : looksLikeHandback(text) || hasMeetingClaim(text);
    return taken ? 'add-not-here' : null;
}

/** The notes it can go to: not itself, and none that another part of the plugin is reading or writing right now. */
export function mayTake(plugin: AIOrganiserPlugin, capture: TFile): (file: TFile) => boolean {
    const keeps = mayKeepIn(plugin);
    const held = new Set([capture.path, plugin.settings.sweepReportPath, ...heldForMeeting(plugin), ...(isCaptureActive() ? heldMirrorPaths() : []),
        ...(plugin.plaudImport?.processing.entries() ?? []).filter(isUnderWay).map((e) => e.notePath)]);
    return (f) => keeps(f) && !held.has(f.path);
}

/** One write, on the text of that moment. Returns the text it left. */
async function edit(plugin: AIOrganiserPlugin, file: TFile, change: (current: string) => Result<string>): Promise<Result<string>> {
    let left = '';
    const done = await applyNoteEdit(plugin, {
        kind: 'composite', filePath: file.path, baseline: await readLive(plugin, file),
        recompute: (current) => { const next = change(current); if (!next.ok) return next; left = next.value; return ok({ content: next.value }); },
    }, { review: false });
    return done.ok ? ok(left) : err(done.error);
}
/** Put `next` where exactly `shown` stands; anything else there is somebody's change and stays. */
const swap = (plugin: AIOrganiserPlugin, file: TFile, shown: string, next: string): Promise<Result<string>> =>
    shown === next ? Promise.resolve(ok(next)) : edit(plugin, file, (cur) => (cur === shown ? ok(next) : err('changed')));

const fileAt = (plugin: AIOrganiserPlugin, path: string): TFile | null => { const f = plugin.app.vault.getAbstractFileByPath(path); return f instanceof TFile ? f : null; };
const leadsTo = (plugin: AIOrganiserPlugin, capture: TFile, from: TFile) => (link: string): boolean => plugin.app.metadataCache.getFirstLinkpathDest(link.split('|')[0].split('#')[0], from.path) === capture;

const placeOf = (j: CaptureJournal, id: string): JournalPlace => ({ ...(j.entries[id] ? { entry: j.entries[id] } : {}), ...(j.tombstones[id] ? { tombstone: j.tombstones[id] } : {}) });
/** Back to what the journal held, unless something else happened to the capture there meanwhile. */
function restore(j: CaptureJournal, id: string, place: JournalPlace): CaptureJournal {
    if (j.entries[id] || j.tombstones[id]?.state !== 'organised') return j;
    const { [id]: _ours, ...tombstones } = j.tombstones;
    void _ours;
    if (place.entry) return upsertEntry({ ...j, tombstones }, place.entry);
    return { ...j, tombstones: place.tombstone ? { ...tombstones, [id]: place.tombstone } : tombstones };
}

/** The records about the captured note follow its new text. Both stand in memory at once; false when one could not be saved. */
async function follow(plugin: AIOrganiserPlugin, path: string, from: string, to: string, change: (j: CaptureJournal) => CaptureJournal): Promise<boolean> {
    let saved = true;
    const store = getCaptureController(plugin)?.store;
    if (store?.isLoaded()) saved = (await store.mutate(change, { durable: true })).ok;
    else if (isCaptureActive()) saved = false;
    const ledger = carrySwept(plugin.settings.sweepLedger ?? {}, path, from, to);
    if (ledger !== plugin.settings.sweepLedger && ledger[path]) {
        plugin.settings.sweepLedger = ledger;
        try { await plugin.saveSettings(); } catch (e) { logger.warn('Filing', 'The sweep record of an added note could not be saved', e); saved = false; }
    }
    return saved;
}
const finished = (path: string) => (j: CaptureJournal): CaptureJournal => finish(j, path, 'organised', Date.now());

const marker = (plugin: AIOrganiserPlugin, path: string) => ({ id: path, now: Date.now(), keepFuture: weeklyRhythmOn(plugin.settings) });

export function addToNote(plugin: AIOrganiserPlugin, capture: TFile, target: TFile): Promise<Result<Added>> {
    return runExclusive(async () => {
        try {
            // What an earlier one left undone comes first, or the same note could have two records
            await finishOpen(plugin);
            if (fileAt(plugin, capture.path) !== capture) return err('filing-gone');
            if (fileAt(plugin, target.path) !== target || !mayTake(plugin, capture)(target)) return err('add-target');
            const captureBefore = await readLive(plugin, capture);
            const refused = addRefusal(plugin, capture, captureBefore);
            if (refused) return err(refused);
            const journal = getCaptureController(plugin)?.store.get();
            const place = journal ? placeOf(journal, capture.path) : {};
            if (place.entry?.state === 'processing' || place.entry?.state === 'accept_pending_write') return err('add-busy');
            // What was read from a recording or a picture is checked by the person first, or it would never be seen
            if (place.entry?.text?.trim() && place.entry.state !== 'accepted' && place.entry.state !== 'organised') return err('add-check-first');
            const plan = planEntry(captureBefore, capture.basename, plugin.app.metadataCache.fileToLinktext(capture, target.path, true),
                (link) => plugin.app.metadataCache.getFirstLinkpathDest(link, capture.path) === plugin.app.metadataCache.getFirstLinkpathDest(link, target.path));
            if (!plan) return err('add-empty');
            const { kind, source } = plan;
            const find = (text: string) => findEntry(text, source, leadsTo(plugin, capture, target));
            const had = find(await readLive(plugin, target)) !== null;
            const marked = kind === 'text' ? markHandled(captureBefore, marker(plugin, capture.path)) : ok(captureBefore);
            if (!marked.ok) return marked;

            const record: AddRecord = {
                v: 1, kind: 'add', id: crypto.randomUUID(), device: deviceId(plugin), startedAt: Date.now(), capture: capture.path, target: target.path, source, had,
                before: await hashOf(captureBefore), after: await hashOf(marked.value),
            };
            if (kind === 'text' && !(await saveRecord(plugin, record))) return err('add-failed');

            let targetBefore = '', targetAfter = '';
            if (!had) {
                const put = await edit(plugin, target, (cur) => { targetBefore = cur; return ok(find(cur) ? cur : addPendingText(cur, source)); });
                if (!put.ok) {
                    logger.warn('Filing', `Nothing was added to ${target.path} (${put.error})`);
                    await dropRecord(plugin, record.id);
                    return err('add-failed');
                }
                targetAfter = put.value;
            }
            const receipt: Receipt = { capture, target, source, raw: find(targetAfter)?.raw ?? '', captureBefore, captureAfter: captureBefore, targetBefore, targetAfter, place, undone: false };
            const added: Added = { kind, target, had: targetBefore === targetAfter, marked: false, receipt };
            if (kind === 'link') return ok(added);

            const mark = await swap(plugin, capture, captureBefore, marked.value);
            if (!mark.ok) {
                logger.warn('Filing', `${capture.path} was added but still waits (${mark.error})`);
                await dropRecord(plugin, record.id);
                return ok(added);
            }
            receipt.captureAfter = marked.value;
            if (await follow(plugin, capture.path, record.before, record.after, finished(capture.path))) await dropRecord(plugin, record.id);
            return ok({ ...added, marked: true });
        } catch (e) {
            logger.error('Filing', 'The note could not be added to another one', e);
            return err('add-failed');
        }
    });
}

/** The other note's text without what was added, or null when it was changed since. A link that Obsidian rewrote with a move of the note is no change. */
function withoutAdded(plugin: AIOrganiserPlugin, r: Receipt, live: string): string | null {
    if (live === r.targetAfter) return r.targetBefore;
    if (r.source.type !== 'note') return null;
    const now = findEntry(live, r.source, leadsTo(plugin, r.capture, r.target));
    if (!now || !isAsAdded(now, r.source)) return null;
    const rest = takeOut(live, [now.raw]).text;
    return rest === takeOut(r.targetAfter, [r.raw]).text ? rest : null;
}

/** Take it back: refused, with the reason, when a note it would write was changed since. After a refusal at the first note nothing was undone. */
export function undoAdd(plugin: AIOrganiserPlugin, added: Added): Promise<Result<void>> {
    return runExclusive(async () => {
        const r = added.receipt;
        try {
            if (r.undone) return ok(undefined);
            const { had, marked } = added;
            if (!had && (fileAt(plugin, r.target.path) !== r.target || withoutAdded(plugin, r, await readLive(plugin, r.target)) === null)) return err('add-undo-target-changed');
            if (marked && (fileAt(plugin, r.capture.path) !== r.capture || await readLive(plugin, r.capture) !== r.captureAfter)) return err('add-undo-inbox-changed');
            const [before, after] = [await hashOf(r.captureBefore), await hashOf(r.captureAfter)];
            const id = crypto.randomUUID();
            let kept = true;
            if (marked) {
                await finishOpen(plugin);
                const saved = await saveRecord(plugin, {
                    v: 1, kind: 'undo', id, device: deviceId(plugin), startedAt: Date.now(), capture: r.capture.path, target: r.target.path, source: r.source, had, before, after,
                    captureBefore: r.captureBefore, journalBefore: r.place,
                });
                if (!saved) return err('add-failed');
                const back = await swap(plugin, r.capture, r.captureAfter, r.captureBefore);
                if (!back.ok) { await dropRecord(plugin, id); return err('add-undo-inbox-changed'); }
                kept = await follow(plugin, r.capture.path, after, before, (j) => restore(j, r.capture.path, r.place));
            }
            if (!had) {
                const out = await edit(plugin, r.target, (cur) => { const next = withoutAdded(plugin, r, cur); return next === null ? err('changed') : ok(next); });
                if (!out.ok) { await dropRecord(plugin, id); return err(marked ? 'add-undo-half' : 'add-undo-target-changed'); }
            }
            r.undone = true;
            if (marked && kept) await dropRecord(plugin, id);
            return ok(undefined);
        } catch (e) {
            logger.error('Filing', 'The added note could not be taken back', e);
            return err('add-failed');
        }
    });
}

/** How many notes are opened to find one that was renamed while Obsidian was closed. */
const MAX_LOOKED_AT = 20;

/** The note that holds the entry: where it was, else the one note with its heading that has it. `later`: an earlier record used up the reads. */
async function holder(plugin: AIOrganiserPlugin, rec: AddRecord, reads: { left: number }): Promise<TFile | null | 'later'> {
    const all = reads.left === MAX_LOOKED_AT;
    const has = async (f: TFile): Promise<boolean> => findEntry(await readLive(plugin, f), rec.source, () => false) !== null;
    const there = fileAt(plugin, rec.target);
    if (there) return await has(there) ? there : null;
    const heading = headingOf(rec.source);
    const found: TFile[] = [];
    for (const f of plugin.app.vault.getMarkdownFiles()) {
        if (isPeopleFile(f.path) || f.path === rec.capture || !plugin.app.metadataCache.getFileCache(f)?.headings?.some((h) => h.heading.trim() === heading)) continue;
        if (reads.left-- <= 0) return all ? null : 'later';
        if (await has(f)) found.push(f);
    }
    return found.length === 1 ? found[0] : null;
}

/** Finish one record. True: nothing is left to do for it. */
async function finishOne(plugin: AIOrganiserPlugin, rec: AddRecord, reads: { left: number }): Promise<boolean> {
    const capture = fileAt(plugin, rec.capture);
    if (!capture) return true;
    const text = await readLive(plugin, capture);
    const now = await hashOf(text);
    if (rec.kind === 'add') {
        if (now === rec.after && rec.after !== rec.before) return follow(plugin, rec.capture, rec.before, rec.after, finished(rec.capture));
        // Changed since, or the text never arrived: the note waits, as it did
        if (now !== rec.before) return true;
        const target = await holder(plugin, rec, reads);
        if (target === null || target === 'later') return target === null;
        const marked = markHandled(text, marker(plugin, rec.capture));
        if (!marked.ok || !(await swap(plugin, capture, text, marked.value)).ok) return true;
        return follow(plugin, rec.capture, now, await hashOf(marked.value), finished(rec.capture));
    }
    if (now === rec.after) { if (!(await swap(plugin, capture, text, rec.captureBefore)).ok) return true; } else if (now !== rec.before) return true;
    // Only once the captured note waits again does the text leave the other note, and never with words that were typed into it since
    const kept = await follow(plugin, rec.capture, rec.after, rec.before, (j) => restore(j, rec.capture, rec.journalBefore));
    const target = rec.had ? null : await holder(plugin, rec, reads);
    if (target === 'later') return false;
    const out = target && await edit(plugin, target, (cur) => { const e = findEntry(cur, rec.source, () => false); return ok(e && isAsAdded(e, rec.source) ? takeOut(cur, [e.raw]).text : cur); });
    return kept && (out === null || out.ok);
}

async function finishOpen(plugin: AIOrganiserPlugin): Promise<void> {
    // With both features off nothing that was left open is touched
    if (!featureOn(plugin)) return;
    const reads = { left: MAX_LOOKED_AT };
    for (const rec of await readRecords(plugin)) if (await finishOne(plugin, rec, reads)) await dropRecord(plugin, rec.id);
}

/** At the start: finish what a crash or a failed save left open on this computer. */
export function recoverAdds(plugin: AIOrganiserPlugin): Promise<void> {
    return runExclusive(async () => {
        try { await finishOpen(plugin); } catch (e) { logger.warn('Filing', 'An added note could not be finished yet', e); }
    });
}
