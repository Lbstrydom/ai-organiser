/**
 * "Ask who was there": which meetings wait for names, the answers, and what happens next. The journal on the importing computer decides what
 * is held; the people files tell the other computers and carry the answers back. Every computer may answer; only the importing one releases
 * a meeting, asks for suggestions and writes notes.
 *
 * Everything that can fail returns `Result` and does not throw. Reads come from memory. Logs carry counts and codes, never names.
 */
import { TFile, type TAbstractFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { Result, err, ok } from '../../../core/result';
import { normalisePath } from '../../../core/protectedPaths';
import { saveSettingsData } from '../../../core/pluginDataStore';
import { logger } from '../../../utils/logger';
import { sha256Hex } from '../../attachmentDuplicateService';
import { suggestSpeakerNames } from '../../speakerNames/speakerNameSuggester';
import { transcriptText, type AddedTranscript } from '../addedTranscript';
import { sendsHints, sendsWordList } from '../../azure/speechModel';
import { nearlySame } from '../addedEvidence';
import { namesText, planConfirm, restText, wholeFixes, type Applied, type ConfirmPlan } from '../confirmPlan';
import type { AddedTranscriptStore } from '../addedTranscriptStore';
import type { BottomKept } from '../execBriefFinish';
import { actionsForWrite, type ParsedActions } from '../meetingActions';
import { drawActionIds, writtenActions, type MeetingContent } from '../meetingNoteFormat';
import { isWaitingForNames, MAX_PHRASE_PEOPLE, type JournalEntry } from '../processingJournal';
import { ANSWER_CHANGED, type NamesDecision } from '../processingQueue';
import { cleanSpeakerName, isGenericSpeaker, labelledTranscript } from '../speakerLabels';
import { correctLines, parseCorrections, rememberedLines } from '../transcriptCorrections';
import type { SpellingFix } from '../transcriptDiff';
import { distinctSpeakers, parseTranscriptFile, transcriptOrigin, transcriptParts, type TranscriptMade, type TranscriptLine } from '../transcriptFile';
import {
    answerPatch, answerState, fullerName, keptPerson, matchSuggestion, meaning, mergePatch, missingAnswers, nameNow, orderPeople, presentNow, removePatch, removeNamePatch, renamePatch, sameNameKey,
    type CombinedPeople, type PeoplePatch, type Person,
} from './meetingPeople';
import { fileUnder, planActions, saidIn, type ActionChoices, type ActionPlan, type FiledNames, type KnownActions, type RelabelRequest, type SpeakerNames } from './relabelActions';
import { createMeetingPeopleStore, watchPeopleFiles, type MeetingPeopleStore, type PeopleHealth } from './meetingPeopleStore';
import { applyAnswer, labelsWith, needsNames, pickQuotes, speakersKey, speakersOfActions, speakersToName, type AppliedNames, type NamedLines, type Quote } from './namesForMeeting';
import { speakersStillMissing } from './namesMissing';
import { linkAttendees } from '../../rhythm/attendeeLinks';
import { LIMITS, type Answer, type AnswerKind, type AnswerLabel, type MeetingId, type OpenWaiting, type PersonId, type PersonRecord, type WaitingRecord } from './peopleFile';
import { isoDay, folderOf } from '../../../utils/smallHelpers';

export type NamesState =
    | 'waiting' | 'two-answers' | 'answer-missing' | 'other-computer' | 'processing-off' | 'no-transcript'
    /** The note was finished with other names than the answer gives */
    | 'rewrite'
    /** The note has a summary although nobody said who was there */
    | 'without-names'
    | 'note-missing';

export interface Basis { speakersSha256: string; answers: string[] }
export interface NamesRow { meetingId: MeetingId; state: NamesState; title: string; recorded: string; notePath: string | null; /** This computer makes its summary */ here: boolean; basis: Basis }
export interface NamesCounts { waiting: number; toCheck: number }

/** Someone already kept, or a name to add */
/** `full`: a fuller name than the kept one, used for this meeting; the kept person is not renamed */
export type PersonRef = { id: PersonId; full?: string } | { name: string };
export interface AnswerValue { present: PersonRef[]; labels: { label: string; person: PersonRef }[] }
export interface AnswerView { id: string; kind: AnswerKind; present: { id: PersonId; name: string }[]; labels: { label: string; name: string; personId?: PersonId }[] }
export interface SpeakerView { label: string; quotes: Quote[]; suggested?: { name: string; /** As the model gave it */ heard: string; quote: string; at: number; personId?: PersonId } }
export interface NamesView {
    meetingId: MeetingId;
    title: string;
    recorded: string;
    basis: Basis;
    speakers: SpeakerView[];
    /** The answer that counts now, or what can be kept of one given for an earlier transcript (then only who was there) */
    current: AnswerView | null;
    /** Two or more answers that differ */
    differing: AnswerView[];
    missing: boolean;
    folders: string[];
    folder: string | null;
    transcriptPath: string;
    audioPath: string | null;
    /** Where the words of the transcript come from, when its file says so */
    origin: 'plaud' | TranscriptMade | null;
    /** The recording was cut into this many parts, so a voice may have two labels; null when it went whole */
    cutInto: number | null;
    here: boolean;
    finished: boolean;
    canSuggest: boolean;
    readOnly: boolean;
    /** The actions of a finished note, where this computer writes it. `left`: why none of them can move */
    actions: { parsed: ParsedActions; known: KnownActions; decided: ReadonlySet<string> } | { left: string } | null;
}
/** What the window wants stored with the answer. `opened`: the file as the window found it, null when there was none */
export interface AddedChange { transcriptSha256: string; opened: string | null; next: AddedTranscript | null }
export type NextStep = 'queued' | 'other-computer' | 'processing-off' | 'rewrite-offered' | 'done';

export interface NamesDeps {
    journalReady(): boolean;
    entries(): JournalEntry[];
    /** This computer imports */
    owns(): boolean;
    /** Automatic processing is on and consented */
    processingOn(): boolean;
    release(plaudId: string): Promise<Result<void>>;
    /** Give up a held meeting whose note is gone */
    dropHeld(plaudId: string): Promise<Result<void>>;
    /** `request`: the actions to move with it; without one, those that are clear */
    regenerate(notePath: string, request?: RelabelRequest): Promise<Result<Rewritten>>;
    /**
     * New names for a finished note whose only change is its speakers' names, put right without reading the meeting again; null when that
     * cannot be done so (the summary is then made again, as before)
     */
    renameNote?(notePath: string, request?: RelabelRequest): Promise<Result<Rewritten> | null>;
    labelsLeft?(notePath: string): Promise<boolean>;
    /** Only the actions, with the answer that counts */
    moveActions(notePath: string, request: RelabelRequest): Promise<Result<{ bottomKept?: BottomKept } | void>>;
    /** What the note of a meeting needs now, with what is stored */
    plan(meetingId: MeetingId): Promise<Result<ConfirmPlan>>;
    /** Correct words in a finished note, without a model */
    correctNote(meetingId: MeetingId): Promise<Result<Corrected>>;
    /** The actions of a meeting that were decided on, or why that is not known here */
    decided(meetingId: MeetingId): Promise<Result<ReadonlySet<string>>>;
    /** What was added to meetings from the transcript of the call itself */
    added(): Pick<AddedTranscriptStore, 'change'>;
    /** Try a failed meeting again */
    retry(plaudId: string): Promise<Result<void>>;
    readText(path: string): Promise<Result<string | null>>;
    /** The keep-out rules for a note and, with a text, for its transcript */
    allowed(path: string, text?: string): boolean;
    egressAllowed(): Promise<Result<void>>;
    /** YYYY-MM-DD */
    recordedOf(entry: JournalEntry): string;
    importFolder(): string;
    emit(): void;
    /** Meetings began to wait, or were waiting at start */
    tellWaiting(count: number): void;
    hostname?: () => string;
}

/** `decidedLeft`: actions that were decided on and keep a wrong word. `left`: why every action stays as it is. */
export interface Corrected { words: number; decidedLeft: number; left?: string }
/** `left`: why no action moved */
/** `stayed`: actions that were not moved because whoever has them may be right */
/** `named`: kept actions that got a speaker's name. `unchanged`: nothing in the note body changed (its actions were kept as they are). */
/** The notice for a remake that changed nothing the person can see: 'kept' = their reviewed actions were kept, 'swapped' = the untouched list was renewed and is the same. */
export const upToDateText = (t: { upToDate: string; upToDateNow: string }, kind: 'kept' | 'swapped'): string => (kind === 'kept' ? t.upToDate : t.upToDateNow);

export interface Rewritten { newActions: number; left?: string; stayed?: number; bottomKept?: BottomKept; named?: number; unchanged?: 'kept' | 'swapped'; /** How many found actions and decisions the note does not have; absent when none */ leftOut?: number }

interface Receipt { v: 1; meetingId: MeetingId; writeId: string; answers: string[]; actionIds: string[]; speakersOf: Record<string, string[]>; filed?: FiledNames }
interface NoteInfo { path: string; folder: string; title: string; recorded: string; finished: boolean }
interface VaultIndex { notes: Map<MeetingId, NoteInfo>; transcripts: Map<MeetingId, string>; voices: Map<MeetingId, NoteInfo> }

/** A meeting with speakers still to be named. `notePath` null: its note no longer exists. */
export interface MissingRow { meetingId: MeetingId; title: string; recorded: string; notePath: string | null; count: number }
/** Said on the workspace when the list of meetings with missing names changed */
/** A finished note that still says "Speaker N" somewhere although its speakers have names. */
export interface StaleRow { meetingId: MeetingId; title: string; recorded: string; notePath: string }

export const NAMES_MISSING_EVENT = 'ai-organiser:names-missing';
const MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024;
const LOOK_SETTLE_MS = 1000;

const SKIP_GROUP = 25;
const NOTICE_MS = 10_000;
const MAX_FOLDERS = 6;
const MAX_DOUBLES = 3;
const KEPT_HINTS = 40;
const ALL_HINTS = 100;
/** Kept people sent as spelling help, beside those who were there */
const PHRASE_PEOPLE = 100;
const sha = (text: string): Promise<string> => sha256Hex(new TextEncoder().encode(text).buffer);
/** What was only planned is no answer: a meeting does not wait for it to be readable. */
const answersOf = (c: CombinedPeople, id: MeetingId): string[] => (c.live.get(id) ?? []).filter((a) => a.kind !== 'planned').map((a) => a.id);
const isOpen = (w: WaitingRecord | undefined): w is OpenWaiting => w !== undefined && !('closed' in w);
const withLearned = (speakersOf: Record<string, string[]>, learned: RelabelRequest['learned']): Record<string, string[]> => Object.fromEntries([...new Map([...Object.entries(speakersOf), ...learned.map(({ id, label }) => [id, [label]] as [string, string[]])])].slice(0, LIMITS.actions));
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));
const AUDIO_EMBED = /!\[\[([^\]|#]+\.(?:mp3|m4a|wav|ogg|opus|webm|aac|flac|mp4))(?:[|#][^\]]*)?\]\]/i;

export class MeetingNamesService {
    readonly store: MeetingPeopleStore;
    private started = false;
    private stopped = false;
    private readonly offs: Array<() => void> = [];
    private index: VaultIndex | null = null;
    private rowCache: NamesRow[] | null = null;
    private missingRows: MissingRow[] = [];
    private staleRows: StaleRow[] = [];
    /** Per note, what it was when last looked at, and whether it had a label left then */
    private readonly looked = new Map<string, { sig: string; left: boolean }>();
    /** Voice notes whose transcript has two speakers or more, found by the last look */
    private readonly severalSpeak = new Set<MeetingId>();
    private readonly transcriptLines = new Map<string, { sig: string; lines: TranscriptLine[] }>();
    private looking: Promise<void> | null = null;
    private lookAgain = false;
    private lookTimer: number | null = null;
    private orderCache: { c: CombinedPeople; index: VaultIndex; key: string; ids: PersonId[] } | null = null;
    private syncing: Promise<void> | null = null;
    private again = false;
    private readonly abort = new AbortController();
    /** Meetings to ask suggestions for, one at a time */
    private asking: Promise<void> = Promise.resolve();
    private readonly queued = new Set<MeetingId>();
    /** Write ids of receipts whose note is being written right now */
    private readonly writing = new Set<string>();
    /** Notes that are written while the people file does not say so yet */
    private readonly unpublished = new Map<MeetingId, string[]>();
    private fresh = 0;
    private noticeTimer: number | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly d: NamesDeps, store?: MeetingPeopleStore) {
        this.store = store ?? createMeetingPeopleStore(plugin, d.hostname);
    }

    // ---- life -------------------------------------------------------------------------------------------------------------------

    on(): boolean { return this.plugin.settings.meetingNamesFirst; }
    private held(): JournalEntry[] { return this.d.journalReady() && this.d.owns() ? this.d.entries().filter(isWaitingForNames) : []; }
    /** There is something to do: the setting is on, a meeting is held here, or some computer left people files. */
    wanted(): boolean { return !this.stopped && (this.on() || this.held().length > 0 || this.store.hasFiles()); }
    isStarted(): boolean { return this.started; }

    /** Read the files and watch them, when there is something to do. Safe to call often; resolves when all is settled. */
    async start(): Promise<void> {
        if (!this.wanted()) return;
        if (this.started) { await this.sync(); return; }
        this.started = true;
        this.offs.push(watchPeopleFiles(this.plugin.app, () => this.store.changed()), this.store.subscribe(() => { this.changed(); void this.sync(); }));
        this.watchNotes();
        await this.store.refresh();
        this.changed();
        await this.sync();
        const waiting = this.counts().waiting;
        if (waiting > 0 && this.fresh === 0) this.d.tellWaiting(waiting);
    }

    stop(): void {
        this.stopped = true;
        this.abort.abort();
        for (const off of this.offs.splice(0)) off();
        this.store.stop();
        if (this.noticeTimer !== null) window.clearTimeout(this.noticeTimer);
        this.noticeTimer = null;
        if (this.lookTimer !== null) window.clearTimeout(this.lookTimer);
        this.lookTimer = null;
    }

    private watchNotes(): void {
        const { vault, metadataCache } = this.plugin.app;
        const look = (f: TAbstractFile): void => {
            if (!(f instanceof TFile)) return;
            const fm = metadataCache.getFileCache(f)?.frontmatter;
            const known = this.index !== null && ([...this.index.notes.values(), ...this.index.voices.values()].some((n) => n.path === f.path) || [...this.index.transcripts.values()].includes(f.path));
            if (known || fm?.['aio-meeting-id'] !== undefined || fm?.['aio-transcript-of'] !== undefined) this.changed();
        };
        // A renamed or deleted file is no longer found under its path, so the index is simply made again.
        const moved = (f: TAbstractFile): void => { if (f instanceof TFile && f.extension === 'md') this.changed(); };
        const changed = metadataCache.on('changed', look);
        const refs = [vault.on('rename', moved), vault.on('delete', moved)];
        this.offs.push(() => { metadataCache.offref(changed); for (const r of refs) vault.offref(r); });
        // Nothing announces that an online-only file has been downloaded: look again when the person comes back.
        const focus = (): void => { void this.store.refresh(); };
        window.addEventListener('focus', focus);
        this.offs.push(() => window.removeEventListener('focus', focus));
    }

    private changed(): void {
        this.index = null;
        this.rowCache = null;
        this.d.emit();
        // One look after a burst of changes, not one for each
        if (this.lookTimer !== null) window.clearTimeout(this.lookTimer);
        this.lookTimer = window.setTimeout(() => { this.lookTimer = null; void this.lookForMissing(); }, LOOK_SETTLE_MS);
    }

    /** The journal changed: the rows are worked out again when somebody asks. */
    journalChanged(): void {
        this.rowCache = null;
        // Handed over elsewhere while it waited: the other computers stop showing it.
        if (this.started && !this.stopped && this.d.journalReady() && this.d.owns() && this.d.entries().some((e) => e.stage === 'released' && isOpen(this.store.get().waiting.get(e.meetingId)))) void this.sync();
    }

    /**
     * Bring everything in line with the journal and the files: publish held meetings, note answers that were seen, finish interrupted writes,
     * let answered meetings go on. One at a time; a change during a run gives one more run.
     */
    sync(): Promise<void> {
        if (this.stopped) return Promise.resolve();
        if (this.syncing) { this.again = true; return this.syncing; }
        this.syncing = (async () => {
            try {
                do { this.again = false; await this.syncOnce(); } while (this.again && !this.stopped);
            } catch (e) {
                logger.warn('MeetingPipeline', `The waiting meetings could not be brought up to date (${e instanceof Error ? e.message : 'unknown'})`);
            } finally {
                this.syncing = null;
                this.rowCache = null;
                this.d.emit();
            }
        })();
        return this.syncing;
    }

    private async syncOnce(): Promise<void> {
        await this.cleanHints();
        await this.lookForMissing();
        if (!this.d.journalReady() || !this.d.owns()) return;
        await this.settleReceipts();
        const held = this.held();
        for (const e of held) {
            const c = this.store.get();
            const w = c.waiting.get(e.meetingId);
            // Answered, but not for the speakers that were published: the transcript was changed while the meeting waited.
            if (!isOpen(w) || ((c.live.get(e.meetingId) ?? []).some((a) => a.kind !== 'planned') && answerState(c, e.meetingId, w.speakersSha256).state === 'none')) await this.publish(e);
        }
        await this.noteAnswers(held);
        if (this.on() && this.plugin.settings.meetingNameSpeakers) for (const e of held) { const w = this.store.get().waiting.get(e.meetingId); if (isOpen(w) && !w.asked) this.askLater(e.meetingId); }
        if (!this.d.processingOn()) return;
        for (const e of held) {
            const w = this.store.get().waiting.get(e.meetingId);
            if (!isOpen(w) || missingAnswers(this.store.get(), e.meetingId).length > 0 || answerState(this.store.get(), e.meetingId, w.speakersSha256).state !== 'one') continue;
            const r = await this.d.release(e.plaudId);
            if (!r.ok) logger.debug('MeetingPipeline', `A named meeting could not go on yet (${r.error})`);
        }
    }

    /** Answers seen are noted, so one that cannot be read later is missed; a meeting handed over elsewhere waits no longer. */
    private async noteAnswers(held: readonly JournalEntry[]): Promise<void> {
        const released = this.d.entries().filter((e) => e.stage === 'released');
        const make = (c: CombinedPeople): PeoplePatch | null => {
            const waiting: Record<MeetingId, WaitingRecord> = {};
            for (const e of held) {
                const w = c.waiting.get(e.meetingId);
                if (!isOpen(w)) continue;
                const known = [...new Set([...w.known, ...answersOf(c, e.meetingId)])].slice(-LIMITS.ids);
                if (!same(known, w.known)) waiting[e.meetingId] = { ...w, n: c.maxN + 1, known };
            }
            for (const e of released) if (isOpen(c.waiting.get(e.meetingId))) waiting[e.meetingId] = { n: c.maxN + 1, closed: true };
            return Object.keys(waiting).length > 0 ? { waiting } : null;
        };
        if (make(this.store.get()) === null) return;
        const done = await this.store.update(make);
        if (!done.ok) logger.debug('MeetingPipeline', `The waiting meetings could not be noted (${done.error})`);
    }

    /** Names of removed people leave the older hints, also when an old settings file brought them back. */
    private async cleanHints(): Promise<void> {
        const { removedNames, people } = this.store.get();
        const s = this.plugin.settings;
        if (removedNames.size === 0 || s.meetingKnownPeople.length === 0) return;
        const kept = new Set([...people.values()].map((p) => sameNameKey(p.name)));
        const next: string[] = [];
        for (const n of s.meetingKnownPeople) if (kept.has(sameNameKey(n)) || !removedNames.has(await sha(sameNameKey(n)))) next.push(n);
        if (next.length === s.meetingKnownPeople.length) return;
        s.meetingKnownPeople = next;
        await saveSettingsData(this.plugin, s);
    }

    // ---- the queue ----------------------------------------------------------------------------------------------------------------

    /** Before a summary. Reads files only when the setting is on or some are there, and never asks a provider. */
    async decide(entry: JournalEntry, raw: readonly TranscriptLine[]): Promise<NamesDecision> {
        if (entry.kind !== 'meeting' || (!this.on() && !this.store.hasFiles())) return { do: 'auto' };
        await this.store.refresh();
        await this.cleanHints();
        const c = this.store.get();
        const speakers = await sha(speakersKey(raw));
        const state = answerState(c, entry.meetingId, speakers);
        if (missingAnswers(c, entry.meetingId).length > 0 || state.state === 'two') return { do: 'wait' };
        if (state.state === 'one') return { do: 'go', named: this.apply(c, state.answer, state.ids, raw, speakers) };
        if (isOpen(c.waiting.get(entry.meetingId))) return { do: 'wait' };
        return this.on() && needsNames(entry.kind, raw) ? { do: 'wait' } : { do: 'auto' };
    }

    /** For Regenerate: the answer, or today's way when there is none. Two answers, or one for other speakers, are the person's to settle. */
    async decideAgain(entry: JournalEntry, raw: readonly TranscriptLine[]): Promise<Result<Exclude<NamesDecision, { do: 'wait' }>>> {
        if (!this.on() && !this.store.hasFiles()) return ok({ do: 'auto' });
        await this.store.refresh();
        await this.cleanHints();
        const c = this.store.get();
        const speakers = await sha(speakersKey(raw));
        if (missingAnswers(c, entry.meetingId).length > 0) return err('meeting-names-answer-missing');
        const state = answerState(c, entry.meetingId, speakers);
        if (state.state === 'two') return err(ANSWER_CHANGED);
        if (state.state === 'one') return ok({ do: 'go', named: this.apply(c, state.answer, state.ids, raw, speakers) });
        return answerState(c, entry.meetingId).state === 'none' ? ok({ do: 'auto' }) : err('meeting-names-transcript-changed');
    }

    private apply(c: CombinedPeople, answer: Answer, ids: string[], raw: readonly TranscriptLine[], speakersSha256: string): NamedLines {
        // The person's own corrections come first, as on the automatic path.
        const lines = correctLines([...raw], parseCorrections(this.plugin.settings.meetingTranscriptCorrections ?? []).rules);
        return { ...applyAnswer(c, answer, ids, lines), speakersSha256 };
    }

    /** The journal holds it now: tell the other computers, then ask for suggestions. */
    holdStarted(entry: JournalEntry): void {
        this.fresh++;
        this.rowCache = null;
        this.noticeTimer ??= window.setTimeout(() => { this.noticeTimer = null; const n = this.fresh; this.fresh = 0; if (n > 0 && !this.stopped) this.d.tellWaiting(this.counts().waiting); }, NOTICE_MS);
        // The speakers may be others than last time, so the entry is always made from the transcript.
        void this.publish(entry).then(() => (this.started ? this.sync() : this.start()));
    }

    private async publish(entry: JournalEntry): Promise<void> {
        const lines = await this.readLines(entry.meetingId);
        if (lines === null) return;
        const speakersSha256 = await sha(speakersKey(lines));
        const done = await this.store.update((c) => {
            const old = c.waiting.get(entry.meetingId);
            if (isOpen(old) && old.speakersSha256 === speakersSha256) return null;
            const known = [...new Set([...(isOpen(old) ? old.known : []), ...answersOf(c, entry.meetingId)])].slice(-LIMITS.ids);
            return { waiting: { [entry.meetingId]: { n: c.maxN + 1, ask: crypto.randomUUID(), recorded: this.d.recordedOf(entry), speakersSha256, known } } };
        });
        if (!done.ok) logger.debug('MeetingPipeline', `A waiting meeting could not be published yet (${done.error})`);
    }

    /** The answers are read again just before a note changes. */
    async refresh(): Promise<void> { await this.store.refresh(); }

    /** Null while the answers a summary was made with are still the ones that count. */
    answerCounts(meetingId: MeetingId, names: AppliedNames): string | null {
        const c = this.store.get();
        if (missingAnswers(c, meetingId).length > 0) return ANSWER_CHANGED;
        const state = answerState(c, meetingId, names.speakersSha256);
        return state.state === 'one' && state.ids.some((id) => names.answers.includes(id)) ? null : ANSWER_CHANGED;
    }

    // ---- receipts -----------------------------------------------------------------------------------------------------------------

    private dir(): string { return `${this.plugin.manifest.dir ?? ''}/plaud-processing`; }
    private receiptPath(meetingId: MeetingId): string { return `${this.dir()}/${meetingId}.receipt.json`; }

    /** Kept before the note changes, so that a stop at any point still leaves which speaker each action came from. Gives the action ids. */
    async keepReceipt(meetingId: MeetingId, writeId: string, content: MeetingContent, names: AppliedNames): Promise<Result<string[]>> {
        const read = await this.readReceipt(this.receiptPath(meetingId));
        if (!read.ok) return err(read.error);
        const before = read.value;
        const actions = writtenActions(content.actions);
        if (before?.writeId === writeId && before.actionIds.length === actions.length) { this.writing.add(writeId); return ok(before.actionIds); }
        const actionIds = drawActionIds(actions.length);
        const from = speakersOfActions(actions, names.labels);
        const speakersOf = Object.fromEntries(actionIds.map((id, i) => [`aio-${id}`, from[i]] as const).slice(0, LIMITS.actions));
        const kept = await this.saveReceipt({ v: 1, meetingId, writeId, answers: names.answers, actionIds, speakersOf, filed: fileUnder([], names.labels) });
        return kept.ok ? ok(actionIds) : err(kept.error);
    }

    /** Regenerate makes no new Actions, so what is known about them is carried on, with what the person said about them now. */
    async keepReceiptAgain(meetingId: MeetingId, writeId: string, names: AppliedNames, learned: RelabelRequest['learned'] = []): Promise<Result<void>> {
        const read = await this.readReceipt(this.receiptPath(meetingId));
        if (!read.ok) return err(read.error);
        const known = read.value ?? this.knownActions(meetingId);
        return this.saveReceipt({ v: 1, meetingId, writeId, answers: names.answers, actionIds: [], speakersOf: withLearned(known.speakersOf, learned), filed: fileUnder(known.filed ?? [], names.labels) });
    }

    /** What is known about whose action is whose in a finished note. */
    knownActions(meetingId: MeetingId, lines: readonly TranscriptLine[] = []): { speakersOf: Record<string, string[]>; filed: FiledNames; said: NonNullable<KnownActions['said']> } {
        const w = this.store.get().written.get(meetingId);
        return { speakersOf: w?.speakersOf ?? {}, filed: w?.filed ?? [], said: saidIn(lines) };
    }

    /** Every name each generic speaker label was confirmed under for this meeting (newest last), for the record's self-heal. */
    confirmedLabels(meetingId: MeetingId): { label: string; name: string }[] {
        return (this.store.get().written.get(meetingId)?.filed ?? []).flatMap((f) => f.names.map((name) => ({ label: f.label, name })));
    }

    /** Before only the actions move: whose they are, and the names they are filed under from now on. True whether or not the note changes. */
    async keepActionNames(meetingId: MeetingId, names: AppliedNames, learned: RelabelRequest['learned']): Promise<Result<void>> {
        await this.store.refresh();
        if (!this.store.get().written.has(meetingId)) return err('meeting-people-not-saved');
        return this.store.update((c) => {
            const w = c.written.get(meetingId);
            return w ? { written: { [meetingId]: { ...w, n: c.maxN + 1, speakersOf: withLearned(w.speakersOf, learned), filed: fileUnder(w.filed ?? [], names.labels) } } } : null;
        });
    }

    /** What these names mean for the actions of the note that is shown. */
    planActions(v: NamesView, speakers: SpeakerNames, choices: ActionChoices): ActionPlan | null {
        if (!v.actions || 'left' in v.actions) return null;
        const { parsed, known, decided } = v.actions;
        return planActions(parsed, known, v.speakers.map(({ label }) => speakers.find((s) => s.label === label) ?? { label, name: label }), this.plugin.settings.meetingMyNames, decided, choices);
    }

    private async saveReceipt(r: Receipt): Promise<Result<void>> {
        const { adapter } = this.plugin.app.vault;
        try {
            if (!(await adapter.exists(this.dir()))) await adapter.mkdir(this.dir());
            await adapter.write(this.receiptPath(r.meetingId), JSON.stringify(r));
            this.writing.add(r.writeId);
            return ok(undefined);
        } catch (e) {
            logger.warn('MeetingPipeline', `The note was not written: its receipt could not be saved (${e instanceof Error ? e.message : 'unknown'})`);
            return err('plaud-process-generate-failed');
        }
    }

    /** Null: there is none, or it is not one. An error: it could not be looked at now, which says nothing about the write. */
    private async readReceipt(path: string): Promise<Result<Receipt | null>> {
        const { adapter } = this.plugin.app.vault;
        try {
            if (!(await adapter.exists(path))) return ok(null);
            const text = await adapter.read(path);
            let r: Partial<Receipt> | null = null;
            try { r = JSON.parse(text) as Partial<Receipt> | null; } catch { return ok(null); }
            const good = r !== null && r.v === 1 && typeof r.meetingId === 'string' && typeof r.writeId === 'string' && Array.isArray(r.answers) && Array.isArray(r.actionIds) && typeof r.speakersOf === 'object' && r.speakersOf !== null;
            return ok(good ? (r as Receipt) : null);
        } catch (e) {
            logger.debug('MeetingPipeline', `A receipt could not be read (${e instanceof Error ? e.message : 'unknown'})`);
            return err('plaud-process-generate-failed');
        }
    }

    private async dropReceipt(meetingId: MeetingId): Promise<void> {
        const { adapter } = this.plugin.app.vault;
        try { if (await adapter.exists(this.receiptPath(meetingId))) await adapter.remove(this.receiptPath(meetingId)); } catch (e) { logger.debug('MeetingPipeline', `A receipt could not be removed (${e instanceof Error ? e.message : 'unknown'})`); }
    }

    /** The write ended. `rejected`: the person declined the change, so nothing is left to finish. */
    async writeEnded(meetingId: MeetingId, writeId: string, outcome: 'written' | 'failed' | 'rejected'): Promise<void> {
        this.writing.delete(writeId);
        if (outcome === 'rejected') { await this.dropReceipt(meetingId); return; }
        if (outcome === 'failed') return;
        const r = await this.readReceipt(this.receiptPath(meetingId));
        if (r.ok && r.value?.writeId === writeId) await this.publishWritten(r.value);
        // Event 1: a summary written with confirmed names. The link never decides whether the summary stands.
        if (outcome === 'written') void linkAttendees(this.plugin, this.notePath(meetingId), { add: this.presentNames(meetingId) }).catch((e: unknown) => logger.warn('MeetingPipeline', 'The attendee links could not be written', e));
    }

    /** What the note was written with goes into the people file; the receipt goes only then. */
    private async publishWritten(r: Receipt): Promise<void> {
        this.unpublished.set(r.meetingId, r.answers);
        const done = await this.store.update((c) => {
            if (c.written.get(r.meetingId)?.writeId === r.writeId && !isOpen(c.waiting.get(r.meetingId))) return null;
            const n = c.maxN + 1;
            return {
                // A Regenerate that could not find out who said what does not wipe what is known.
                written: { [r.meetingId]: { n, writeId: r.writeId, answers: r.answers.slice(-LIMITS.ids), speakersOf: Object.keys(r.speakersOf).length > 0 ? r.speakersOf : c.written.get(r.meetingId)?.speakersOf ?? {}, ...(r.filed && r.filed.length > 0 ? { filed: r.filed } : {}) } },
                ...(c.waiting.has(r.meetingId) ? { waiting: { [r.meetingId]: { n, closed: true } } } : {}),
            };
        });
        if (!done.ok) { logger.debug('MeetingPipeline', `A finished note could not be noted yet (${done.error})`); return; }
        this.unpublished.delete(r.meetingId);
        await this.dropReceipt(r.meetingId);
    }

    /** Writes a stop interrupted: the note says whether it happened. */
    private async settleReceipts(): Promise<void> {
        const { adapter } = this.plugin.app.vault;
        let files: string[] = [];
        try { if (await adapter.exists(this.dir())) files = (await adapter.list(this.dir())).files.filter((f) => f.endsWith('.receipt.json')); } catch { return; }
        for (const f of files) {
            const read = await this.readReceipt(f);
            const r = read.ok ? read.value : null;
            if (!r || this.writing.has(r.writeId)) continue;
            const entry = this.d.entries().find((e) => e.meetingId === r.meetingId);
            // The note may have been filed since. One that cannot be found or read now proves nothing: the next look decides.
            const path = this.notePath(r.meetingId, entry ?? null);
            const note = path === null ? null : await this.d.readText(path);
            if (!note?.ok || note.value === null) continue;
            if (note.value.includes(` write=${r.writeId} -->`)) await this.publishWritten(r);
            // A Regenerate that never reached the note; a first write is tried again with the same receipt.
            else if (!entry || entry.stage === 'written' || entry.stage === 'released' || isWaitingForNames(entry)) await this.dropReceipt(r.meetingId);
        }
    }

    // ---- the notes in the vault ------------------------------------------------------------------------------------------------------

    private vaultIndex(): VaultIndex {
        if (this.index) return this.index;
        const { vault, metadataCache } = this.plugin.app;
        const notes = new Map<MeetingId, NoteInfo>();
        const transcripts = new Map<MeetingId, string>();
        const voices = new Map<MeetingId, NoteInfo>();
        for (const f of vault.getMarkdownFiles()) {
            const fm = metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined;
            const id = fm?.['aio-meeting-id'];
            const of = fm?.['aio-transcript-of'];
            const into = fm?.['aio-note-type'] === 'voice' ? voices : notes;
            if (typeof id === 'string' && !into.has(id)) {
                const recorded = typeof fm?.recorded === 'string' && /^\d{4}-\d{2}-\d{2}/.test(fm.recorded) ? fm.recorded.slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.exec(f.basename)?.[0] ?? '';
                into.set(id, { path: f.path, folder: folderOf(f.path), title: f.basename, recorded, finished: fm?.['aio-actions'] !== undefined });
            }
            if (typeof of === 'string' && !transcripts.has(of)) transcripts.set(of, f.path);
        }
        this.index = { notes, transcripts, voices };
        return this.index;
    }

    /** This computer's journal, by meeting; empty on a computer that does not import. */
    private journal(): Map<MeetingId, JournalEntry> {
        return new Map(this.d.journalReady() && this.d.owns() ? this.d.entries().map((e) => [e.meetingId, e]) : []);
    }
    private entryOf(meetingId: MeetingId): JournalEntry | undefined { return this.journal().get(meetingId); }
    private notePath(meetingId: MeetingId, entry: JournalEntry | null | undefined = this.entryOf(meetingId)): string | null {
        const own = entry?.notePath;
        if (own !== undefined && this.plugin.app.vault.getAbstractFileByPath(own) instanceof TFile) return own;
        return this.noteOf(meetingId)?.path ?? null;
    }
    /** The meeting's note, or a voice note in which more than one person speaks: that one is named like a meeting */
    private noteOf(meetingId: MeetingId): NoteInfo | undefined {
        const index = this.vaultIndex();
        return index.notes.get(meetingId) ?? (this.severalSpeak.has(meetingId) ? index.voices.get(meetingId) : undefined);
    }
    private transcriptPath(meetingId: MeetingId, entry: JournalEntry | null | undefined = this.entryOf(meetingId)): string | null {
        const own = entry?.transcriptPath;
        if (own !== undefined && this.plugin.app.vault.getAbstractFileByPath(own) instanceof TFile) return own;
        return this.vaultIndex().transcripts.get(meetingId) ?? null;
    }
    private async readLines(meetingId: MeetingId): Promise<TranscriptLine[] | null> {
        const path = this.transcriptPath(meetingId);
        const text = path === null ? null : await this.d.readText(path);
        const parsed = text?.ok && text.value !== null ? parseTranscriptFile(text.value) : null;
        return parsed?.meetingId === meetingId ? parsed.lines : null;
    }

    /** The meeting a note is about, when its speakers can be named here. */
    /** Where the note of a meeting is now, or null. */
    notePathOf(meetingId: MeetingId | undefined): string | null {
        return meetingId === undefined ? null : this.notePath(meetingId);
    }

    meetingOf(notePath: string): MeetingId | null {
        for (const [id, n] of this.vaultIndex().notes) if (n.path === notePath) return this.transcriptPath(id) === null ? null : id;
        return null;
    }

    /** The meeting, or voice note with several speakers, whose speakers can be named from this note */
    speakersOf(notePath: string): MeetingId | null {
        const meeting = this.meetingOf(notePath);
        if (meeting !== null) return meeting;
        for (const [id, n] of this.vaultIndex().voices) if (n.path === notePath && this.severalSpeak.has(id)) return this.transcriptPath(id) === null ? null : id;
        return null;
    }

    /** This note waits for the person to say who was there; the menu of the note then starts with it. */
    namesWaitFor(notePath: string): boolean {
        if (!this.wanted()) return false;
        return this.list().some((r) => r.notePath === notePath && (r.state === 'waiting' || r.state === 'answer-missing' || r.state === 'two-answers' || r.state === 'without-names'))
            || this.missing().some((r) => r.notePath === notePath);
    }

    // ---- speakers without a name ------------------------------------------------------------------------------------------------

    /** Every meeting whose speakers have no name yet, newest first. Empty while "ask who was there" is off. */
    missing(): readonly MissingRow[] { return this.on() && !this.stopped ? this.missingRows : []; }

    /** Finished notes, made on this computer, with speaker labels left. */
    stale(): readonly StaleRow[] { return this.on() && !this.stopped ? this.staleRows : []; }

    private async lookForStale(): Promise<boolean> {
        const rows: StaleRow[] = [];
        const journal = this.journal();
        const written = this.store.get().written;
        // A voice note has labels to put right too, whether one person speaks in it or more
        const { notes, voices } = this.vaultIndex();
        for (const [id, note] of [...notes, ...[...voices].filter(([v]) => !notes.has(v))]) {
            const filed = written.get(id)?.filed;
            const file = this.plugin.app.vault.getAbstractFileByPath(note.path);
            if (!this.d.labelsLeft || !filed?.length || journal.get(id)?.stage !== 'written' || !(file instanceof TFile) || !this.d.allowed(note.path)) continue;
            const sig = `${file.stat.mtime}:${file.stat.size}:${JSON.stringify(filed)}:${JSON.stringify(this.plugin.settings.meetingTranscriptCorrections ?? [])}`;
            let known = this.looked.get(note.path);
            if (known?.sig !== sig) this.looked.set(note.path, known = { sig, left: await this.d.labelsLeft(note.path) });
            if (known.left) rows.push({ meetingId: id, title: note.title, recorded: note.recorded, notePath: note.path });
        }
        if (this.stopped || JSON.stringify(rows) === JSON.stringify(this.staleRows)) return false;
        this.staleRows = rows;
        return true;
    }

    /** Work the list out again; calls during a run give one more run. */
    lookForMissing(): Promise<void> {
        if (!this.on() || this.stopped || !this.started) return Promise.resolve();
        if (this.looking) { this.lookAgain = true; return this.looking; }
        this.looking = (async () => {
            try {
                do { this.lookAgain = false; await this.lookOnce(); } while (this.lookAgain && !this.stopped);
            } catch (e) {
                logger.warn('MeetingPipeline', 'The meetings without names could not be listed', e);
            } finally {
                this.looking = null;
            }
        })();
        return this.looking;
    }

    private async lookOnce(): Promise<void> {
        const c = this.store.get();
        const index = this.vaultIndex();
        const rows: MissingRow[] = [];
        for (const id of new Set([...index.notes.keys(), ...index.transcripts.keys()])) {
            const transcriptPath = this.transcriptPath(id);
            const voice = index.notes.has(id) ? undefined : index.voices.get(id);
            if (voice) {
                // One person speaking to themself has nobody to name
                const said = transcriptPath !== null && this.d.allowed(transcriptPath) ? await this.cachedLines(id, transcriptPath) : null;
                if (said !== null && distinctSpeakers(said).length > 1) this.severalSpeak.add(id); else this.severalSpeak.delete(id);
                if (!this.severalSpeak.has(id)) continue;
            }
            const notePath = this.notePath(id);
            if (transcriptPath === null || !this.d.allowed(transcriptPath) || (notePath !== null && !this.d.allowed(notePath))) continue;
            const lines = await this.cachedLines(id, transcriptPath);
            if (lines === null || !this.d.allowed(notePath ?? transcriptPath, lines.map((l) => l.text).join('\n'))) continue;
            const count = speakersStillMissing(c, id, lines, await sha(speakersKey(lines))).length;
            if (count === 0) continue;
            const note = this.noteOf(id);
            const name = (notePath ?? transcriptPath).slice((notePath ?? transcriptPath).lastIndexOf('/') + 1).replace(/\.md$/i, '');
            rows.push({ meetingId: id, title: note?.title ?? name, recorded: note?.recorded ?? /^\d{4}-\d{2}-\d{2}/.exec(name)?.[0] ?? '', notePath, count });
        }
        rows.sort((a, b) => b.recorded.localeCompare(a.recorded) || a.title.localeCompare(b.title));
        const staleChanged = await this.lookForStale();
        if (this.stopped || (!staleChanged && JSON.stringify(rows) === JSON.stringify(this.missingRows))) return;
        this.missingRows = rows;
        this.d.emit();
        this.plugin.app.workspace.trigger?.(NAMES_MISSING_EVENT);
    }

    /** A transcript is read again only when the file changed */
    private async cachedLines(meetingId: MeetingId, path: string): Promise<TranscriptLine[] | null> {
        const file = this.plugin.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile) || file.stat.size > MAX_TRANSCRIPT_BYTES) return null;
        const sig = `${file.stat.mtime}:${file.stat.size}`;
        const known = this.transcriptLines.get(path);
        if (known?.sig === sig) return known.lines;
        const text = await this.d.readText(path);
        const parsed = text.ok && text.value !== null ? parseTranscriptFile(text.value) : null;
        if (parsed?.meetingId !== meetingId) return null;
        this.transcriptLines.set(path, { sig, lines: parsed.lines });
        return parsed.lines;
    }

    // ---- what waits ----------------------------------------------------------------------------------------------------------------

    /** Every meeting that needs the person or waits for a computer, oldest recording first. */
    list(): NamesRow[] {
        if (this.rowCache) return this.rowCache;
        const c = this.store.get();
        const journal = this.journal();
        const held = [...journal.values()].filter(isWaitingForNames).map((e) => e.meetingId);
        const ids = new Set<MeetingId>([...held, ...c.waiting.keys(), ...c.live.keys()]);
        const rows: NamesRow[] = [];
        for (const id of ids) {
            const entry = journal.get(id);
            const state = this.stateOf(c, id, entry);
            if (state === null) continue;
            const w = c.waiting.get(id);
            const note = this.noteOf(id);
            const live = (c.live.get(id) ?? []).filter((a) => a.kind !== 'planned');
            rows.push({
                meetingId: id, state, here: entry !== undefined, notePath: this.notePath(id, entry ?? null),
                title: note?.title ?? entry?.notePath.slice(entry.notePath.lastIndexOf('/') + 1).replace(/\.md$/i, '') ?? '',
                recorded: (isOpen(w) ? w.recorded : '') || note?.recorded || live[0]?.recorded || (entry ? this.d.recordedOf(entry) : ''),
                basis: { speakersSha256: isOpen(w) ? w.speakersSha256 : live[0]?.speakersSha256 ?? '', answers: live.map((a) => a.id) },
            });
        }
        this.rowCache = rows.sort((a, b) => a.recorded.localeCompare(b.recorded) || a.title.localeCompare(b.title) || (a.meetingId < b.meetingId ? -1 : 1));
        return this.rowCache;
    }

    private stateOf(c: CombinedPeople, id: MeetingId, entry: JournalEntry | undefined): NamesState | null {
        const heldHere = entry !== undefined && isWaitingForNames(entry);
        if (entry?.stage === 'released') return null;
        const w = c.waiting.get(id);
        const note = this.noteOf(id);
        const finished = !heldHere && (note?.finished === true || entry?.stage === 'written');
        if (!heldHere && !finished && !isOpen(w)) return null;
        if (note === undefined && this.notePath(id, entry ?? null) === null) return heldHere ? 'note-missing' : null;
        if (missingAnswers(c, id).length > 0) return 'answer-missing';
        const state = answerState(c, id, !finished && isOpen(w) ? w.speakersSha256 : undefined);
        if (state.state === 'two') return 'two-answers';
        if (state.state === 'none') {
            if (finished) return isOpen(w) ? 'without-names' : null;
            // Its worker has it: the summary is on its way.
            if (entry && !heldHere) return null;
            return this.transcriptPath(id, entry ?? null) === null ? 'no-transcript' : 'waiting';
        }
        if (finished) {
            const used = this.unpublished.get(id) ?? c.written.get(id)?.answers ?? [];
            if (state.ids.some((x) => used.includes(x))) return null;
            return entry ? 'rewrite' : 'other-computer';
        }
        if (!entry) return 'other-computer';
        return heldHere && !this.d.processingOn() ? 'processing-off' : null;
    }

    counts(): NamesCounts {
        const rows = this.list();
        const n = (...states: NamesState[]): number => rows.filter((r) => states.includes(r.state)).length;
        return { waiting: n('waiting', 'answer-missing'), toCheck: n('two-answers', 'rewrite', 'without-names', 'note-missing') };
    }

    health(): PeopleHealth { return this.store.health(); }

    // ---- people ------------------------------------------------------------------------------------------------------------------

    /** Kept people in the order to offer them: the regulars of `folder` first. Names only; what the order comes from stays inside. */
    people(folder: string | null): Person[] {
        const c = this.store.get();
        const index = this.vaultIndex();
        const now = new Date();
        const today = isoDay(now);
        const key = JSON.stringify([folder, today]);
        if (!this.orderCache || this.orderCache.c !== c || this.orderCache.index !== index || this.orderCache.key !== key) {
            this.orderCache = { c, index, key, ids: orderPeople(c, (m) => index.notes.get(m)?.folder, folder, today) };
        }
        return this.orderCache.ids.map((id) => c.people.get(id)!);
    }

    /** Names from before that nobody confirmed. */
    seenBefore(): string[] {
        const c = this.store.get();
        const mine = new Set(this.plugin.settings.meetingMyNames.map(sameNameKey));
        return this.plugin.settings.meetingKnownPeople.filter((n) => !mine.has(sameNameKey(n)) && keptPerson(c, n) === undefined);
    }

    async renamePerson(id: PersonId, name: string): Promise<Result<void>> {
        const clean = cleanSpeakerName(name);
        if (clean === '') return err('meeting-people-not-saved');
        return this.store.update((c) => renamePatch(c, id, clean));
    }
    /**
     * Fixes how a kept person is written. A name that is already another kept person's makes the two one person (theirs stays the shown
     * name), so a typo and its correction do not stand side by side. Written to this computer's file only; meeting notes are not touched.
     */
    async renameOrMerge(id: PersonId, name: string): Promise<Result<{ id: PersonId; name: string; merged: boolean }>> {
        const clean = cleanSpeakerName(name);
        if (clean === '') return err('meeting-people-not-saved');
        const c0 = this.store.get();
        const own = c0.people.get(c0.finalId(id) ?? '');
        if (!own) return err('meeting-people-not-saved');
        const other = [...c0.people.values()].find((p) => p.id !== own.id && sameNameKey(p.name) === sameNameKey(clean));
        if (other) {
            const done = await this.mergePeople(own.id, other.id);
            return done.ok ? ok({ id: other.id, name: other.name, merged: true }) : done;
        }
        const done = await this.renamePerson(own.id, clean);
        return done.ok ? ok({ id: own.id, name: clean, merged: false }) : done;
    }
    async mergePeople(from: PersonId, into: PersonId): Promise<Result<void>> { return this.store.update((c) => mergePatch(c, from, into)); }
    /** Kept people who were not at a meeting, and whose name is nearly that of somebody who was: perhaps one person, kept twice. */
    doublesOf(meetingId: MeetingId): { from: Person; into: Person }[] {
        const c = this.store.get();
        const there = new Set((c.live.get(meetingId) ?? []).filter((a) => a.kind === 'named').flatMap((a) => presentNow(c, a)));
        const was = [...there].flatMap((id) => c.people.get(id) ?? []);
        return [...c.people.values()].filter((p) => !there.has(p.id)).flatMap((from) => { const into = was.find((p) => nearlySame(from.name, p.name)); return into ? [{ from, into }] : []; }).slice(0, MAX_DOUBLES);
    }

    /** The names of who was at a meeting, as the person said; empty when nobody was named. */
    presentNames(meetingId: MeetingId): string[] {
        const c = this.store.get();
        const there = new Set((c.live.get(meetingId) ?? []).filter((a) => a.kind === 'named').flatMap((a) => presentNow(c, a)));
        return [...there].flatMap((id) => c.people.get(id)?.name ?? []);
    }

    /** Who the answers about a meeting say was there, its speakers included */
    presentAt(meetingId: MeetingId): string[] {
        const c = this.store.get();
        const answers = (c.live.get(meetingId) ?? []).filter((a) => a.kind === 'named');
        return answers.flatMap((a) => [...presentNow(c, a), ...a.labels.flatMap((l) => (l.personId === undefined ? [] : [c.finalId(l.personId)]))]).flatMap((id) => (id ? c.people.get(id)?.name ?? [] : []));
    }

    /** One at a time, so that each sees what the one before kept */
    private remembering: Promise<unknown> = Promise.resolve();
    keptNames(): string[] { return [...this.store.get().people.values()].map((p) => p.name); }

    /** What the spellings ticked for one meeting can add to the corrections list. `there`: names of who was at it. */
    rememberable(fixes: readonly SpellingFix[], always: ReadonlySet<string>, there: readonly string[]): ReturnType<typeof rememberedLines> {
        const { meetingMyNames, meetingTranscriptCorrections } = this.plugin.settings;
        return rememberedLines(fixes, always, [...there, ...meetingMyNames, ...this.keptNames()], meetingTranscriptCorrections ?? []);
    }
    /** Keep them for the next meetings. The list in the settings is the only place that says what is remembered. */
    remember(fixes: readonly SpellingFix[], always: ReadonlySet<string>, there: readonly string[]): Promise<Result<void>> {
        const run = this.remembering.then(() => this.rememberNow(fixes, always, there)).catch((e: unknown): Result<void> => {
            logger.warn('MeetingPipeline', 'The spellings could not be remembered', e);
            return err('unknown');
        });
        this.remembering = run;
        return run;
    }
    private async rememberNow(fixes: readonly SpellingFix[], always: ReadonlySet<string>, there: readonly string[]): Promise<Result<void>> {
        const { lines } = this.rememberable(fixes, always, there);
        if (lines.length === 0) return ok(undefined);
        const s = this.plugin.settings;
        const before = s.meetingTranscriptCorrections ?? [];
        const mine = [...before, ...lines];
        s.meetingTranscriptCorrections = mine;
        try { await saveSettingsData(this.plugin, s); return ok(undefined); } catch (e) {
            logger.warn('MeetingPipeline', 'The spellings could not be remembered', e);
            // The list may have been edited in the settings meanwhile: that stays.
            if (s.meetingTranscriptCorrections === mine) s.meetingTranscriptCorrections = before;
            return err('unknown');
        }
    }
    /** The transcription of the next recording gets the list of names and terms. */
    wordsAreSent(): boolean {
        const s = this.plugin.settings;
        return !s.meetingUsePlaudTranscript && sendsWordList(s);
    }
    async removePerson(id: PersonId): Promise<Result<void>> {
        const done = await this.store.update((c) => removePatch(c, id, sha));
        if (done.ok) await this.cleanHints();
        return done;
    }
    /** A name from before that nobody confirmed. */
    async removeSeen(name: string): Promise<Result<void>> {
        const done = await this.store.update((c) => removeNamePatch(c, crypto.randomUUID(), name, sha));
        if (done.ok) await this.cleanHints();
        return done;
    }
    /** The person said that files which are gone will not come back. */
    async ignoreMissing(): Promise<void> { await this.store.ignoreMissing(); await this.sync(); }

    // ---- one meeting ----------------------------------------------------------------------------------------------------------------

    /** The recording's own transcript, when it may be read. */
    async transcriptOf(meetingId: MeetingId): Promise<Result<{ notePath: string; transcriptPath: string; lines: TranscriptLine[] }>> {
        const notePath = this.notePath(meetingId);
        if (notePath === null) return err('meeting-names-note-missing');
        const transcriptPath = this.transcriptPath(meetingId);
        if (!this.d.allowed(notePath) || (transcriptPath !== null && !this.d.allowed(transcriptPath))) return err('plaud-process-kept-out');
        const lines = await this.readLines(meetingId);
        if (lines === null || transcriptPath === null) return err('meeting-names-no-transcript');
        return this.d.allowed(notePath, lines.map((l) => l.text).join('\n')) ? ok({ notePath, transcriptPath, lines }) : err('plaud-process-kept-out');
    }
    /** Where a meeting's transcript is, also one that was not imported here */
    transcriptPathOf(meetingId: MeetingId): string | null { return this.transcriptPath(meetingId); }
    /** The kept person a name of a transcript belongs to */
    knownAs(name: string): Person | undefined { return matchSuggestion(this.store.get(), name); }

    async open(meetingId: MeetingId): Promise<Result<NamesView>> {
        await this.start();
        await this.store.refresh();
        const c = this.store.get();
        const own = await this.transcriptOf(meetingId);
        if (!own.ok) return err(own.error);
        const { notePath: path, transcriptPath, lines } = own.value;
        const speakersSha256 = await sha(speakersKey(lines));
        const state = answerState(c, meetingId, speakersSha256);
        const older = state.state === 'none' ? answerState(c, meetingId) : state;
        const w = c.waiting.get(meetingId);
        const index = this.vaultIndex();
        const note = this.noteOf(meetingId);
        const entry = this.entryOf(meetingId);
        const importFolder = normalisePath(this.d.importFolder());
        const newest = new Map<string, string>();
        for (const n of index.notes.values()) if (n.folder !== importFolder && (newest.get(n.folder) ?? '') <= n.recorded) newest.set(n.folder, n.recorded);
        const text = await this.d.readText(path);
        const generic = speakersToName(lines);
        const source = await this.d.readText(transcriptPath);
        const finished = note?.finished === true || entry?.stage === 'written';
        const actions = finished && entry && text.ok && text.value !== null ? await this.actionsOf(meetingId, text.value, lines) : null;
        return ok({
            meetingId, transcriptPath, speakers: generic.map((label) => this.speakerView(c, label, lines, isOpen(w) && w.speakersSha256 === speakersSha256 ? w : null)),
            title: note?.title ?? path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, ''),
            recorded: note?.recorded || (entry ? this.d.recordedOf(entry) : ''),
            basis: { speakersSha256, answers: (c.live.get(meetingId) ?? []).map((a) => a.id) },
            current: state.state === 'one' ? this.answerView(c, state.answer) : older.state === 'one' ? { ...this.answerView(c, older.answer), labels: [] } : this.plannedView(c, meetingId),
            differing: state.state === 'two' ? state.answers.map((a) => this.answerView(c, a)) : [],
            missing: missingAnswers(c, meetingId).length > 0,
            folders: [...newest].sort((a, b) => b[1].localeCompare(a[1]) || a[0].localeCompare(b[0])).map(([f]) => f),
            folder: note && newest.has(note.folder) ? note.folder : null,
            audioPath: this.audioOf(path, entry, text.ok ? text.value : null),
            origin: source.ok && source.value !== null ? transcriptOrigin(source.value) : null,
            cutInto: source.ok && source.value !== null ? transcriptParts(source.value) : null,
            here: entry !== undefined, finished, actions,
            canSuggest: entry !== undefined && isWaitingForNames(entry) && generic.length > 0 && distinctSpeakers(lines).length > 1,
            readOnly: this.store.health().readOnly,
        });
    }

    private async actionsOf(meetingId: MeetingId, text: string, lines: readonly TranscriptLine[]): Promise<NamesView['actions']> {
        // Actions are offered to move only from a note that says clearly which heading holds them
        const read = actionsForWrite(text, this.plugin.settings.meetingMyNames, this.vaultIndex().voices.has(meetingId));
        if (!read.ok) return { left: read.error };
        if (read.value.lines.length === 0) return null;
        const parsed = read.value;
        const decided = await this.d.decided(meetingId);
        return decided.ok ? { parsed, known: this.knownActions(meetingId, lines), decided: decided.value } : { left: decided.error };
    }

    /** At most this many folders are shown at once. */
    static readonly foldersShown = MAX_FOLDERS;

    private plannedView(c: CombinedPeople, id: MeetingId): AnswerView | null {
        const planned = (c.live.get(id) ?? []).find((a) => a.kind === 'planned');
        return planned ? this.answerView(c, planned) : null;
    }
    private speakerView(c: CombinedPeople, label: string, lines: readonly TranscriptLine[], w: OpenWaiting | null): SpeakerView {
        const s = w?.suggested?.find((x) => x.label === label);
        const person = s ? matchSuggestion(c, s.name) : undefined;
        return { label, quotes: pickQuotes(lines, label), ...(s ? { suggested: { name: person?.name ?? s.name, heard: s.name, quote: s.quote, at: s.at, ...(person ? { personId: person.id } : {}) } } : {}) };
    }
    private answerView(c: CombinedPeople, a: Answer): AnswerView {
        return {
            id: a.id, kind: a.kind, present: presentNow(c, a).map((id) => ({ id, name: c.people.get(id)!.name })),
            labels: a.labels.map((l) => { const id = l.personId === undefined ? undefined : c.finalId(l.personId); return { label: l.label, name: nameNow(c, l), ...(id ? { personId: id } : {}) }; }),
        };
    }
    private audioOf(notePath: string, entry: JournalEntry | undefined, text: string | null): string | null {
        const { vault, metadataCache } = this.plugin.app;
        if (entry && !entry.source && vault.getAbstractFileByPath(entry.audioPath) instanceof TFile) return entry.audioPath;
        const link = text === null ? undefined : AUDIO_EMBED.exec(text)?.[1];
        return link === undefined ? null : metadataCache.getFirstLinkpathDest(link, notePath)?.path ?? null;
    }

    /**
     * Store an answer. Resolves when it is safely stored, not when a summary is made. `basis` is what the person was looking at: other
     * speakers, or an answer they have not seen, is refused so the window can show it. `added`: what goes into the summary from the transcript
     * of the call itself; it is stored together with the answer or not at all. `summaryToo`: the note is out of date even with the same names.
     * `plan`: what a finished note with an added transcript needs now.
     */
    async answer(meetingId: MeetingId, kind: Exclude<AnswerKind, 'planned'>, value: AnswerValue, basis: Basis, added?: AddedChange): Promise<Result<{ next: NextStep; summaryToo?: true; plan?: ConfirmPlan }>> {
        const entry = this.entryOf(meetingId);
        const transcriptPath = this.transcriptPath(meetingId, entry);
        const thereBefore = this.presentNames(meetingId);
        let changed = false;
        if (added) {
            // Only the computer that writes the note keeps it; storing the names alone would lose what was ticked without a word.
            if (!entry || transcriptPath === null) return err('plaud-other-device');
            const lines = await this.readLines(meetingId);
            if (lines === null) return err('meeting-names-no-transcript');
            // Other words than it was compared with: the window compares again.
            if ((await sha(transcriptText(lines))) !== added.transcriptSha256) return err('meeting-names-transcript-changed');
            const both = await this.d.added().change({ meetingId, transcriptPath }, added.opened, added.next, () => this.storeAnswer(meetingId, kind, value, basis));
            if (!both.ok) return err(both.error);
            changed = both.value.changed;
        } else {
            const stored = await this.storeAnswer(meetingId, kind, value, basis);
            if (!stored.ok) return err(stored.error);
        }
        this.rowCache = null;
        await this.sync();
        const finished = this.noteOf(meetingId)?.finished === true || entry?.stage === 'written';
        // A summary that stopped on the old file goes on with the new one.
        if (changed && (entry?.stage === 'failed' || entry?.stage === 'kept-out') && !isWaitingForNames(entry)) { const r = await this.d.retry(entry.plaudId); if (!r.ok) logger.debug('MeetingPipeline', `A meeting could not be tried again (${r.error})`); }
        // Event 2: the names of a finished note were confirmed or corrected: only the people who changed get or lose a link.
        if (finished) {
            const thereNow = this.presentNames(meetingId);
            const keys = (names: readonly string[]): Set<string> => new Set(names.map(sameNameKey));
            const [was, is] = [keys(thereBefore), keys(thereNow)];
            void linkAttendees(this.plugin, this.notePath(meetingId, entry ?? null), { add: thereNow.filter((n) => !was.has(sameNameKey(n))), remove: thereBefore.filter((n) => !is.has(sameNameKey(n))) }).catch((e: unknown) => logger.warn('MeetingPipeline', 'The attendee links could not be changed', e));
        }
        const next = this.nextOf(meetingId, finished, entry);
        if (added?.next && finished && entry) {
            const plan = await this.d.plan(meetingId);
            if (plan.ok) return ok(plan.value.do === 'rewrite' ? { next: 'rewrite-offered', summaryToo: true, plan: plan.value } : { next: 'done', plan: plan.value });
        }
        return ok(changed && finished && entry ? { next: 'rewrite-offered', summaryToo: true } : { next });
    }

    /** The note was made with another answer than the one that counts */
    namesStale(meetingId: MeetingId): boolean { return this.list().some((r) => r.meetingId === meetingId && r.state === 'rewrite'); }

    /** What Confirm would do to the note with what is chosen in the window now. Null: it has no finished note here, or nothing is added. */
    async planOf(v: NamesView, value: AnswerValue, added: AddedChange, applied: Applied | undefined): Promise<ConfirmPlan | null> {
        if (!v.here || !v.finished || (added.next === null && added.opened === null)) return null;
        if (added.next === null) return { do: 'rewrite', reason: 'taken-away', gone: applied?.fixes ?? [] };
        const lines = await this.readLines(v.meetingId);
        if (lines === null) return null;
        const c = this.store.get();
        const fresh: Record<PersonId, PersonRecord> = {};
        const name = (ref: PersonRef): string[] => { const who = this.personOf(c, fresh, ref); return who ? [who.name] : []; };
        const given = value.labels.flatMap((l) => name(l.person).map((n) => ({ label: l.label, name: n })));
        const present = [...given.map((l) => l.name), ...value.present.flatMap(name)];
        return planConfirm(applied, { namesSha256: await sha(namesText(labelsWith(lines, given), present)), restSha256: await sha(restText(added.next)), fixes: wholeFixes(added.next) }, this.namesStale(v.meetingId));
    }
    /** Correct the words in the note; what is stored decides which. */
    async correctNote(meetingId: MeetingId): Promise<Result<Corrected>> {
        const done = await this.d.correctNote(meetingId);
        this.changed();
        return done;
    }

    private async storeAnswer(meetingId: MeetingId, kind: Exclude<AnswerKind, 'planned'>, value: AnswerValue, basis: Basis): Promise<Result<void>> {
        const lines = await this.readLines(meetingId);
        if (lines === null) return err('meeting-names-no-transcript');
        if ((await sha(speakersKey(lines))) !== basis.speakersSha256) return err('meeting-names-transcript-changed');
        const note = this.noteOf(meetingId);
        const entry = this.entryOf(meetingId);
        const labelsThere = new Set(speakersToName(lines));
        let refused: string | null = null;
        const saved = await this.store.update((c) => {
            const people: Record<PersonId, PersonRecord> = {};
            const idOf = (ref: PersonRef): { id: PersonId; name: string } | null => this.personOf(c, people, ref);
            const labels: AnswerLabel[] = [];
            const present: PersonId[] = [];
            for (const l of kind === 'labels' ? [] : value.labels) {
                if (!labelsThere.has(l.label) || labels.length >= LIMITS.labels) continue;
                // Suggested names are used as they were heard: nobody is kept.
                if (kind === 'suggested') { const name = 'name' in l.person ? cleanSpeakerName(l.person.name) : ''; if (name !== '') labels.push({ label: l.label, name }); continue; }
                const who = idOf(l.person);
                if (who) { labels.push({ label: l.label, name: who.name, personId: who.id }); present.push(who.id); }
            }
            if (kind === 'named') for (const p of value.present) { const who = idOf(p); if (who) present.push(who.id); }
            return this.answerChange(c, meetingId, {
                id: crypto.randomUUID(), kind, speakersSha256: basis.speakersSha256, labels, present: [...new Set(present)].slice(0, LIMITS.people),
                recorded: this.dayOf(c, meetingId, note?.recorded, entry),
            }, basis, people, (code) => { refused = code; });
        });
        if (refused !== null) return err(refused);
        return saved.ok ? ok(undefined) : err(saved.error);
    }

    /** Someone who is kept, or a new record in `added`. */
    private personOf(c: CombinedPeople, added: Record<PersonId, PersonRecord>, ref: PersonRef): { id: PersonId; name: string } | null {
        if ('id' in ref) { const id = c.finalId(ref.id); const p = id ? c.people.get(id) : undefined; return p ? { id: p.id, name: ref.full !== undefined && fullerName(p, ref.full) ? cleanSpeakerName(ref.full) : p.name } : null; }
        const name = cleanSpeakerName(ref.name);
        if (name === '') return null;
        // As typed first: an addition such as "(External)" is still told apart from the name before it is cleaned.
        const kept = keptPerson(c, ref.name) ?? keptPerson(c, name);
        if (kept) return { id: kept.id, name: kept.name };
        const before = Object.entries(added).find(([, p]) => sameNameKey(p.name) === sameNameKey(name));
        if (before) return { id: before[0], name: before[1].name };
        const id = crypto.randomUUID();
        added[id] = { name, aliases: [], n: c.maxN + 1 };
        return { id, name };
    }

    /** Who will be there, said before the recording is transcribed. It helps the spelling and ticks them in the window; it answers nothing. */
    async plan(meetingId: MeetingId, present: readonly PersonRef[], recorded: string): Promise<Result<void>> {
        if (!this.on() || present.length === 0) return ok(undefined);
        await this.start();
        return this.store.update((c) => {
            if (answersOf(c, meetingId).length > 0) return null;
            const people: Record<PersonId, PersonRecord> = {};
            const ids = present.flatMap((p) => { const who = this.personOf(c, people, p); return who ? [who.id] : []; });
            return ids.length === 0 ? null : answerPatch(c, meetingId, { id: crypto.randomUUID(), kind: 'planned', recorded, present: [...new Set(ids)].slice(0, LIMITS.people), labels: [] }, people);
        });
    }

    /**
     * Whose names help the transcription to spell: who is there when that is known, then the people met most. Those are sorted by name, so a
     * request does not show whom the person meets most. Null while the setting is off. `namesOf` gives the names.
     */
    /** Whether the names of kept people go to the transcription, so that it spells them right */
    helpsSpelling(): boolean { return this.on() || (sendsHints(this.plugin.settings) && this.store.hasFiles()); }
    phrasePeople(meetingId: MeetingId): PersonId[] | null {
        if (!this.helpsSpelling()) return null;
        const c = this.store.get();
        const there = [...new Set((c.live.get(meetingId) ?? []).flatMap((a) => presentNow(c, a)))].slice(0, MAX_PHRASE_PEOPLE - PHRASE_PEOPLE);
        const rest = this.people(null).filter((p) => !there.includes(p.id)).slice(0, PHRASE_PEOPLE).sort((a, b) => a.name.localeCompare(b.name));
        return [...there, ...rest.map((p) => p.id)];
    }

    /** The names of these people as they are now; null when one was removed, or while the setting is off. */
    namesOf(ids: readonly PersonId[]): string[] | null {
        if (!this.helpsSpelling()) return null;
        const c = this.store.get();
        const names = ids.map((id) => c.people.get(c.finalId(id) ?? '')?.name);
        return names.every((n) => n !== undefined) ? names : null;
    }

    private dayOf(c: CombinedPeople, id: MeetingId, noted: string | undefined, entry: JournalEntry | undefined): string {
        const w = c.waiting.get(id);
        return (isOpen(w) ? w.recorded : '') || noted || (entry ? this.d.recordedOf(entry) : '') || new Date().toISOString().slice(0, 10);
    }

    /** The records for an answer, or null when it changes nothing or was refused. */
    private answerChange(c: CombinedPeople, id: MeetingId, a: Omit<Parameters<typeof answerPatch>[2], never>, basis: Basis, people: Record<PersonId, PersonRecord>, refuse: (code: string) => void): PeoplePatch | null {
        const live = (c.live.get(id) ?? []).filter((x) => x.kind !== 'planned');
        const said = meaning({ ...c, finalId: (p) => (Object.hasOwn(people, p) ? p : c.finalId(p)) }, { ...a, n: 0, replaces: [] });
        const equal = live.find((x) => meaning(c, x) === said);
        const gone = c.replaced.get(id) ?? new Set<string>();
        // Pressed twice: what was said is already what counts.
        if (equal && live.every((x) => meaning(c, x) === said) && missingAnswers(c, id).length === 0) return null;
        if (live.some((x) => !basis.answers.includes(x.id)) || basis.answers.some((x) => gone.has(x))) { refuse(ANSWER_CHANGED); return null; }
        // Choosing one of two keeps its id, so a note that was written with it needs no rewrite.
        return answerPatch(c, id, equal ? { ...a, id: equal.id } : a, people);
    }

    private nextOf(id: MeetingId, finished: boolean, entry: JournalEntry | undefined): NextStep {
        if (!entry) return 'other-computer';
        if (finished) return this.list().some((r) => r.meetingId === id && r.state === 'rewrite') ? 'rewrite-offered' : 'done';
        return this.d.processingOn() ? 'queued' : 'processing-off';
    }

    /** Choose one of two differing answers as it is. */
    async useAnswer(meetingId: MeetingId, answerId: string, basis: Basis): Promise<Result<{ next: NextStep }>> {
        const chosen = (this.store.get().live.get(meetingId) ?? []).find((a) => a.id === answerId);
        if (!chosen || chosen.kind === 'planned') return err(ANSWER_CHANGED);
        let refused: string | null = null;
        const saved = await this.store.update((c) => this.answerChange(c, meetingId, {
            id: chosen.id, kind: chosen.kind, recorded: chosen.recorded, speakersSha256: chosen.speakersSha256 ?? basis.speakersSha256, present: chosen.present, labels: chosen.labels,
        }, basis, {}, (code) => { refused = code; }));
        if (refused !== null) return err(refused);
        if (!saved.ok) return err(saved.error);
        this.rowCache = null;
        await this.sync();
        const entry = this.entryOf(meetingId);
        return ok({ next: this.nextOf(meetingId, this.noteOf(meetingId)?.finished === true || entry?.stage === 'written', entry) });
    }

    /** Speaker labels for many meetings, 25 to a write. A stop halfway leaves whole groups skipped and the rest waiting. */
    async skipAll(items: readonly { meetingId: MeetingId; basis: Basis }[]): Promise<Result<{ skipped: number; changed: number; stopped?: string }>> {
        let skipped = 0;
        for (let i = 0; i < items.length; i += SKIP_GROUP) {
            const group = items.slice(i, i + SKIP_GROUP);
            let taken = 0;
            const saved = await this.store.update((c) => {
                const answers: Record<MeetingId, Answer> = {};
                for (const { meetingId: id, basis } of group) {
                    const w = c.waiting.get(id);
                    if (!isOpen(w) || w.speakersSha256 !== basis.speakersSha256 || missingAnswers(c, id).length > 0 || answerState(c, id).state !== 'none') continue;
                    const patch = answerPatch(c, id, { id: crypto.randomUUID(), kind: 'labels', recorded: w.recorded, speakersSha256: w.speakersSha256, present: [], labels: [] });
                    Object.assign(answers, patch.answers);
                }
                taken = Object.keys(answers).length;
                return taken > 0 ? { answers } : null;
            });
            if (!saved.ok) { this.rowCache = null; await this.sync(); return skipped > 0 ? ok({ skipped, changed: items.length - skipped, stopped: saved.error }) : err(saved.error); }
            skipped += taken;
        }
        this.rowCache = null;
        await this.sync();
        return ok({ skipped, changed: items.length - skipped });
    }

    /** Write the note again with the names that were given (the importing computer only). `summaryToo`: although the names are the same. */
    async rewrite(meetingId: MeetingId, request?: RelabelRequest, summaryToo = false): Promise<Result<Rewritten>> {
        const entry = this.entryOf(meetingId);
        if (!entry) return err('plaud-other-device');
        const path = this.notePath(meetingId) ?? entry.notePath;
        // With the summary already made from this answer, only the actions are left to move: no model is asked.
        const onlyActions = !summaryToo && request !== undefined && !this.list().some((r) => r.meetingId === meetingId && r.state === 'rewrite');
        const moved = onlyActions ? await this.d.moveActions(path, request) : null;
        // New names only: the names are put right in the note as it stands, and nothing is read again. A summary asked for again, or one whose
        // talk changed with an added call transcript (`summaryToo`), and anything the names cannot be put right in, is made again.
        const renamed = moved === null && !summaryToo && this.d.renameNote ? await this.d.renameNote(path, request) : null;
        const done: Result<Rewritten> = moved === null ? renamed ?? await this.d.regenerate(path, request) : moved.ok ? ok({ newActions: 0, ...(moved.value?.bottomKept ? { bottomKept: moved.value.bottomKept } : {}) }) : err(moved.error);
        this.changed();
        return done;
    }

    /** The note of a waiting meeting is gone: stop waiting for it. */
    async discard(meetingId: MeetingId): Promise<Result<void>> {
        const entry = this.entryOf(meetingId);
        if (!entry) return err('plaud-other-device');
        const done = await this.d.dropHeld(entry.plaudId);
        if (!done.ok) return done;
        await this.sync();
        return ok(undefined);
    }

    // ---- suggestions -------------------------------------------------------------------------------------------------------------

    private askLater(meetingId: MeetingId): void {
        if (this.queued.has(meetingId) || this.stopped) return;
        this.queued.add(meetingId);
        this.asking = this.asking.then(async () => {
            this.queued.delete(meetingId);
            if (this.stopped) return;
            const r = await this.ask(meetingId, false);
            if (!r.ok) logger.debug('MeetingPipeline', `No names were suggested (${r.error})`);
        });
    }

    /** The person asks for suggestions. */
    async suggest(meetingId: MeetingId): Promise<Result<void>> {
        const run = this.asking.then(() => this.ask(meetingId, true));
        this.asking = run.then(() => undefined);
        return run;
    }
    /** Resolves when no suggestion is being asked for (tests). */
    whenAsked(): Promise<void> { return this.asking; }

    private async ask(meetingId: MeetingId, again: boolean): Promise<Result<void>> {
        try {
            const entry = this.entryOf(meetingId);
            if (!entry || !isWaitingForNames(entry)) return err('plaud-process-note-changed');
            const raw = await this.readLines(meetingId);
            if (raw === null) return err('meeting-names-no-transcript');
            const speakers = distinctSpeakers(raw);
            if (speakers.length < 2 || !speakers.some(isGenericSpeaker)) return ok(undefined);
            const speakersSha256 = await sha(speakersKey(raw));
            let mine: string | null = null;
            // Saved before the call, so that a stop in between does not ask, and pay, again by itself.
            const marked = await this.store.update((c) => {
                const w = c.waiting.get(meetingId);
                if (!isOpen(w) || w.speakersSha256 !== speakersSha256 || (w.asked && !again)) return null;
                mine = w.ask;
                return w.asked ? null : { waiting: { [meetingId]: { ...w, n: c.maxN + 1, asked: true } } };
            });
            if (!marked.ok) return err(marked.error);
            if (mine === null) return ok(undefined);
            const lines = correctLines(raw, parseCorrections(this.plugin.settings.meetingTranscriptCorrections ?? []).rules);
            const transcriptPath = this.transcriptPath(meetingId);
            if (transcriptPath === null || !this.d.allowed(transcriptPath)) return err('plaud-process-kept-out');
            // Where the note is now: it may have been filed while it waited.
            const path = this.notePath(meetingId, entry);
            if (path === null || !this.d.allowed(path, lines.map((l) => l.text).join('\n'))) return err('plaud-process-kept-out');
            const allowed = await this.d.egressAllowed();
            if (!allowed.ok) return err(allowed.error);
            await this.cleanHints();
            const found = await suggestSpeakerNames(this.plugin, labelledTranscript(lines), this.hints(meetingId), this.abort.signal);
            if (this.stopped) return ok(undefined);
            if (!found.ok) return err('meeting-names-no-suggestions');
            const suggested = found.value.filter((s) => isGenericSpeaker(s.label)).map((s) => ({ label: s.label, name: cleanSpeakerName(s.name), quote: s.quote.slice(0, 200), at: Math.floor(s.atMs / 1000) })).filter((s) => s.name !== '').slice(0, LIMITS.labels);
            if (suggested.length === 0) return again ? err('meeting-names-no-suggestions') : ok(undefined);
            return await this.store.update((c) => {
                const w = c.waiting.get(meetingId);
                // The wait it was asked for is over, or it has other speakers now.
                if (!isOpen(w) || w.ask !== mine || w.speakersSha256 !== speakersSha256) return null;
                return { waiting: { [meetingId]: { ...w, n: c.maxN + 1, suggested } } };
            });
        } catch (e) {
            logger.warn('MeetingPipeline', `Names could not be suggested (${e instanceof Error ? e.message : 'unknown'})`);
            return err('meeting-names-no-suggestions');
        }
    }

    /** Names the model may expect: the person's own, who was there when that is known, else people they meet. Sorted by name, so a request does not show whom they meet most. */
    private hints(meetingId: MeetingId): string[] {
        const c = this.store.get();
        const s = this.plugin.settings;
        const known = [...new Set((c.live.get(meetingId) ?? []).flatMap((a) => presentNow(c, a)))].map((id) => c.people.get(id)!.name);
        const all = known.length > 0 ? [...s.meetingMyNames, ...known] : [...s.meetingMyNames, ...this.people(null).slice(0, KEPT_HINTS).map((p) => p.name), ...s.meetingKnownPeople];
        const out = new Map<string, string>();
        for (const n of all) { const k = sameNameKey(n); if (k !== '' && !out.has(k) && out.size < ALL_HINTS) out.set(k, n.trim()); }
        return [...out.values()].sort((a, b) => a.localeCompare(b));
    }
}
