/**
 * The readers behind the waiting store: one pass over the metadata cache for meetings, the owners' own state for the rest. Nothing
 * here starts a provider call or a Google call or claims a role: opening the page only looks. The one place that reads vault files is Back today's agenda
 * (`withAgendas`: person notes and the sweep report, only with a people folder set).
 */
import { isMeetingInboxFile } from '../../core/inboxScope';
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { logger } from '../../utils/logger';
import { getCaptureController } from '../../commands/captureInboxCommands';
import { isInsideOrEqual, normalisePath, resolveProtectedFolders } from '../../core/protectedPaths';
import { err, ok } from '../../core/result';
import { isFeatureEnabled } from '../featureService';
import { heldForMeeting, recentMeetings } from '../meetingPipeline/join/meetingHold';
import { latePages } from '../meetingPipeline/join/latePages';
import { meetingFunctionsOn } from '../meetingPipeline/meetingFunctions';
import { plural } from '../../utils/plural';
import { shownPlaceholders } from '../meetingPipeline/join/placeholderAnswer';
import { handbackActive } from '../aiWorkspaces/handbackService';
import { meetingDocumentsOn, meetingJoinOn, plaudImportActive, meetingNamesActive } from '../plaudImport/plaudGate';
import { meetingIdentityOf } from '../meetingPipeline/meetingClaim';
import { isUnderWay } from '../meetingPipeline/processingJournal';
import { meetingGuardPolicy } from '../meetingPipeline/meetingPolicy';
import { queueCounts } from '../captureInbox/captureQueueModel';
import { captureItems, handbackItems, heldItems, newHandbackItems, projectProcess, type ProcessAdapter, type ProcessItem } from './processProjection';
import { scribeItems } from './scribeRows';
import { collectMeetingNotes, meetingItems, moveToFiling, recordingItems, withLatePages, withPlaceholders } from './waitingModel';
import type { WaitingRead } from './waitingStore';
import { noteFilingOn } from '../filing/filingGate';
import { weeklyRhythmOn } from '../rhythm/rhythmGate';
import { backTodayItems, withAgendas } from '../rhythm/backToday';
import { lastMeetingFor } from '../rhythm/lastTime';
import { dayString } from '../filing/laterDate';
import { hasHandoffHeading, isPlainInboxNote, scanInbox, type InboxScan, type ScanFile } from '../filing/inboxScan';
import type { InboxCounts } from './inboxStrip';
import { isInsideOrEqual as inside } from '../../core/protectedPaths';

/** The review's own folder guard, by path only (tags, properties and terms need the text, which the page never reads). */
export function pathExcluder(plugin: AIOrganiserPlugin): (path: string) => boolean {
    const policy = meetingGuardPolicy(plugin);
    const protectedFolders = resolveProtectedFolders(policy.protectedFolders);
    const excluded = policy.excludedFolders.map(normalisePath).filter(Boolean);
    return (path) => {
        const norm = normalisePath(path);
        return protectedFolders.some((f) => isInsideOrEqual(norm, f)) || excluded.some((f) => isInsideOrEqual(norm, f));
    };
}

/** Protected folders only, by path (a due note there is listed to open, never written). */
export function protectedTester(plugin: AIOrganiserPlugin): (path: string) => boolean {
    const folders = resolveProtectedFolders(meetingGuardPolicy(plugin).protectedFolders);
    return (path) => { const norm = normalisePath(path); return folders.some((f) => isInsideOrEqual(norm, f)); };
}

/** Notes in the inbox folders whose headings include a Handoff section (from the metadata cache: no file is read). */
function inboxHandbacks(plugin: AIOrganiserPlugin): Array<{ path: string }> {
    const folders = plugin.settings.sweepInboxFolders.map(normalisePath).filter(Boolean);
    if (folders.length === 0) return [];
    const { vault, metadataCache } = plugin.app;
    return vault.getMarkdownFiles()
        .filter((f) => folders.some((folder) => isInsideOrEqual(normalisePath(f.path), folder)))
        .filter((f) => hasHandoffHeading(metadataCache.getFileCache(f)?.headings))
        .map((f) => ({ path: f.path }));
}

/** Filing or the rhythm on: one pass over the metadata cache for notes to file, notes set aside and notes whose day has come. Nothing is read from disk. */
function scanFiling(plugin: AIOrganiserPlugin, excluded: (path: string) => boolean, claimed: Set<string>, filingOn: boolean, rhythmOn: boolean): InboxScan {
    const { vault, metadataCache } = plugin.app;
    const files = vault.getMarkdownFiles().map((f) => {
        const cache = metadataCache.getFileCache(f);
        return {
            path: f.path, basename: f.basename, ctime: f.stat.ctime, mtime: f.stat.mtime,
            frontmatter: cache?.frontmatter as Record<string, unknown> | undefined,
            hasHandoff: hasHandoffHeading(cache?.headings),
        };
    });
    return scanInbox(files, { inboxFolders: plugin.settings.sweepInboxFolders, now: Date.now(), filingOn, ...(rhythmOn ? { rhythmOn: true, isProtected: protectedTester(plugin) } : {}), claimed, excluded: (path: string) => excluded(path) || isMeetingInboxFile(plugin.settings, path) });
}

/** What is in the inbox folders, from the metadata cache alone: meeting notes, captures still to read, plain notes. Filing need not be on. */
function countInbox(plugin: AIOrganiserPlugin, excluded: (path: string) => boolean, claimed: ReadonlySet<string>, captures: number): InboxCounts | null {
    const s = plugin.settings;
    if (!isFeatureEnabled(s, 'capture-inbox') && !isFeatureEnabled(s, 'inbox-sweep')) return null;
    const folders = s.sweepInboxFolders.map(normalisePath).filter(Boolean);
    if (folders.length === 0) return null;
    const inInbox = (path: string): boolean => folders.some((f) => isInsideOrEqual(normalisePath(path), f)) && !isMeetingInboxFile(s, path);
    const { metadataCache } = plugin.app;
    let meetings = 0;
    let other = 0;
    for (const f of plugin.app.vault.getMarkdownFiles()) {
        if (!inInbox(f.path) || excluded(f.path)) continue;
        const cache = metadataCache.getFileCache(f);
        const frontmatter = cache?.frontmatter as Record<string, unknown> | undefined;
        // The same strict test the meeting rows use, so the strip never counts a note the page would not list.
        if (frontmatter && meetingIdentityOf(frontmatter)) { meetings++; continue; }
        const file: ScanFile = { path: f.path, basename: f.basename, ctime: f.stat.ctime, mtime: f.stat.mtime, frontmatter, hasHandoff: hasHandoffHeading(cache?.headings) };
        if (isPlainInboxNote(file, inInbox, { claimed, excluded })) other++;
    }
    return { meetings, captures, other };
}

export async function readWaiting(plugin: AIOrganiserPlugin): Promise<WaitingRead> {
    const s = plugin.settings;
    const t = plugin.t;
    const runtime = plugin.plaudImport;
    const plaud = plaudImportActive(s) && runtime !== null;
    const status = plaud ? runtime.checkStatus() : null;
    const signedOut = plaud && s.plaudAutoCheck && status?.code === 'plaud-signed-out';
    const newRecordings = plaud && s.plaudAutoCheck && !signedOut ? status?.newCount ?? 0 : 0;
    const processing = plaud ? runtime.processing.entries().filter((e) => isUnderWay(e)).length : 0;
    const ctl = isFeatureEnabled(s, 'capture-inbox') ? getCaptureController(plugin) : null;

    const filingOn = noteFilingOn(s);
    // First of all: a note the rules keep out by its words must not count as held in the lists below.
    // Failing to find them is said at the meetings, and hides nothing else that waits
    const joinFailed: { error?: true } = {};
    const joinNotes = meetingJoinOn(s) ? await shownPlaceholders(plugin).catch((e: unknown) => { logger.warn('Process', 'Notes made during a meeting could not be listed', e); joinFailed.error = true; return null; }) : null;
    const rhythmOn = weeklyRhythmOn(s);
    // Paths another owner already lists: captures still in the queue, the sweep's report, transcripts and recordings.
    const claimed = new Set<string>();
    if (filingOn) {
        if (ctl) for (const e of Object.values(ctl.store.get().entries)) if (!['accepted', 'organised', 'skipped_by_user'].includes(e.state)) claimed.add(e.id);
        if (s.sweepReportPath) claimed.add(s.sweepReportPath);
        for (const p of heldForMeeting(plugin)) claimed.add(p);
        if (plaud) for (const e of runtime.processing.entries()) for (const p of [e.transcriptPath, e.audioPath]) if (typeof p === 'string') claimed.add(p);
    }
    const scan = filingOn || rhythmOn ? scanFiling(plugin, pathExcluder(plugin), claimed, filingOn, rhythmOn) : null;
    // Paths another owner lists are kept out of "other notes" with filing off as well: captures in the queue and the sweep's report.
    const stripClaimed = new Set<string>(claimed);
    if (ctl) for (const e of Object.values(ctl.store.get().entries)) if (!['accepted', 'organised', 'skipped_by_user'].includes(e.state)) stripClaimed.add(e.id);
    if (s.sweepReportPath) stripClaimed.add(s.sweepReportPath);
    for (const p of heldForMeeting(plugin)) stripClaimed.add(p);
    const toRead = ctl ? queueCounts(ctl.store.get()).waiting : 0;
    const inbox = countInbox(plugin, pathExcluder(plugin), stripClaimed, toRead);
    const inboxFolders = s.sweepInboxFolders.map(normalisePath).filter(Boolean);

    const adapters: ProcessAdapter[] = [];
    if (plaud) adapters.push({ group: 'recordings', read: () => ok(recordingItems({ newCount: newRecordings, signedOut, text: { newRecordings: t.process.recordingsNew, signedOut: t.process.recordingsSignedOut } })) });
    if (plaud) {
        adapters.push({
            group: 'meetings',
            read: () => {
                if (joinFailed.error) return err('unknown');
                const names = runtime.names;
                const excluded = pathExcluder(plugin);
                // A meeting whose note sits where the review does not look is left out of both sources.
                const namesRows = (names && (meetingNamesActive(s) || names.isStarted()) ? names.list() : []).filter((r) => r.notePath === null || (!excluded(r.notePath) && !(scan?.setAsidePaths.has(r.notePath) ?? false)));
                const { vault, metadataCache } = plugin.app;
                const notes = collectMeetingNotes(
                    vault.getMarkdownFiles().map((file) => ({ path: file.path, basename: file.basename, ctime: file.stat.ctime, file })),
                    (f) => metadataCache.getFileCache(f.file)?.frontmatter as Record<string, unknown> | undefined,
                    (p) => excluded(p) || (scan?.setAsidePaths.has(p) ?? false),
                );
                const dismissed = new Set(s.dismissedNoNoteMeetings);
                const listed = (path: string): boolean => !excluded(path) && !(scan?.setAsidePaths.has(path) ?? false);
                const missing = (names?.missing() ?? []).filter((r) => (r.notePath === null ? !dismissed.has(r.meetingId) : listed(r.notePath)));
                // A meeting whose note is gone: listed because nobody is named there, or because it waits for names
                const gone = new Map([...namesRows.filter((r) => r.state === 'note-missing'), ...missing]
                    .filter((r) => r.notePath === null && !dismissed.has(r.meetingId))
                    .map((r) => {
                        const can = runtime.processing.canMakeNote(r.meetingId);
                        const make = !can.here ? 'elsewhere' as const : can.making ? 'making' as const : can.written ? 'deleted' as const : 'none' as const;
                        return [r.meetingId, { make, title: r.title, recorded: r.recorded, transcriptPath: names?.transcriptPathOf(r.meetingId) ?? null }];
                    }));
                const stale = (names?.stale() ?? []).filter((r) => listed(r.notePath));
                const rows = meetingItems({
                    notes, names: namesRows.filter((r) => !(r.notePath === null && dismissed.has(r.meetingId))), missing, gone, stale,
                    text: { states: t.meetingNames.states, actionsWaiting: t.process.meetingActionsWaiting, sharedId: t.process.meetingSharedId, unnamed: t.meetingNames.missingLine, noNote: t.process.meetingNoNote, noteDeleted: t.process.meetingNoteDeleted, noteElsewhere: t.process.meetingNoteElsewhere, noteMaking: t.process.meetingNoteMaking, noTranscript: t.process.meetingNoTranscript, labelsLeft: t.process.meetingLabelsLeft },
                    ...(filingOn ? { filing: { on: true, inInbox: (path: string) => !isMeetingInboxFile(s, path) && inboxFolders.some((f) => inside(normalisePath(path), f)) } } : {}),
                });
                if (!meetingDocumentsOn(s)) return ok(rows);
                const all = joinNotes ? withPlaceholders(rows, joinNotes, new Map(notes.map((n) => [n.meetingId, n.title])), t.meetingJoin) : rows;
                return ok(meetingFunctionsOn(s) ? withLatePages(all, latePages(plugin), new Map(notes.filter((n) => notes.every((o) => o === n || o.meetingId !== n.meetingId)).map((n) => [n.meetingId, { path: n.path, title: n.title }])), (n) => plural(t.meetingJoin.cameLaterRow, n)) : all);
            },
        });
    }
    // Where recordings are not handled (a phone), a held note is still listed, to open or to let go.
    else if (joinNotes) adapters.push({ group: 'meetings', read: () => ok(withPlaceholders([], joinNotes, new Map(recentMeetings(plugin).map((m) => [m.meetingId, m.title])), t.meetingJoin).map((i) => ({ ...i, actions: i.actions.filter((a) => a !== 'join') }))) });
    else if (joinFailed.error) adapters.push({ group: 'meetings', read: () => err('unknown') });
    if (ctl) adapters.push({ group: 'captures', read: () => ok(captureItems(ctl.store.get(), Date.now(), ctl.stabilityMs(), plugin.t.captureInbox.failedHelp)) });
    if (handbackActive(plugin)) adapters.push({ group: 'handbacks', read: () => ok([...handbackItems(s.aiHandbacks, (p) => plugin.app.vault.getAbstractFileByPath(p) instanceof TFile), ...newHandbackItems(inboxHandbacks(plugin), s.aiHandbacks)]) });
    // Held rows are about the Google export and their Retry is its command, so the group exists only while that export does.
    if (isFeatureEnabled(s, 'google-tasks-export')) adapters.push({ group: 'held', read: () => ok(heldItems(s.sweepApprovals)) });

    // Notes to file exist only while filing is on: a group that is never added is a page byte-identical to before.
    if (scan && filingOn) adapters.push({ group: 'filing', read: () => ok(scan.toFile) });

    const scribe = plugin.scribe;
    if (scribe) adapters.push({ group: 'kindle', read: () => ok(scribeItems(scribe.current(), t.scribe)) });

    const groups = moveToFiling(await projectProcess(adapters));
    // Back today: notes whose return date has come, each once: a note another group already lists stays there. Exists only while the rhythm is on.
    if (scan && rhythmOn) {
        const taken = new Set<string>();
        for (const g of groups) for (const i of g.items) {
            if (i.path) taken.add(i.path);
            if ('path' in i.route) taken.add(i.route.path);
            // A capture's id is its note's path: it is listed in Captures, so Back today leaves it there.
            if (i.group === 'captures') taken.add(i.sourceId);
        }
        const back = await withAgendas(plugin, backTodayItems(scan.due, taken, Date.now()));
        // On the day: what is open from the last time of that meeting, or of the meeting this person was last met at.
        const today = dayString(new Date());
        const lastTime = (item: ProcessItem, path: string | undefined): ProcessItem => (path !== undefined && lastMeetingFor(plugin, path, today) !== null ? { ...item, lastTime: path } : item);
        const dueNow = new Set(scan.due.map((d) => d.path));
        for (const g of groups) if (g.group === 'meetings') g.items = g.items.map((i) => (i.path !== undefined && dueNow.has(i.path) ? lastTime(i, i.path) : i));
        groups.push({ group: 'backToday', items: back.map((i) => lastTime(i, i.agenda ? i.agenda.lastMet?.path : i.path)) });
    }
    return { groups, ...(scan ? { setAside: scan.setAside, dueAt: scan.dueAt } : {}), newRecordings, processing, reading: toRead, signedOut, inbox };
}
