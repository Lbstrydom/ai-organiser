/**
 * Slides and documents as meeting context: the window's one collaborator. Read -> press -> pictures -> links -> choose -> one
 * note edit. A run is made by the press and by nothing else; before every request it is checked afresh that the request may still
 * go out; only the last step writes. Nothing here rejects past its `Result`.
 */
import { err, ok, type Result } from '../../../core/result';
import { logger } from '../../../utils/logger';
import { FOR_MEETING_KEY } from '../join/placeholders';
import { isInsideOrEqual, normalisePath } from '../../../core/protectedPaths';
import { pathExclusion } from '../../captureInbox/capturePolicy';
import { isWrittenPage, writtenOn } from '../../sketch/sketchPage';
import { exclusionReason, type SweepPolicy } from '../../inboxSweep/sweepGuard';
import type { ContentPart } from '../../adapters/types';
import type { LLMCallResult } from '../../llmFacade';
import { sameRecipient, type Recipient } from '../meetingConsent';
import { isMeetingNote } from '../meetingClaim';
import { parseTranscriptFile, type TranscriptLine } from '../transcriptFile';
import { correctLines, parseCorrections } from '../transcriptCorrections';
import {
    addPart, convertEarlier, documentBody, earlierParts, findBlock, partFileOf, relabelPart, removePart, renderPart, retitle, type DocPart, type Extract, type ExtractLine, type FoundPart, type Coverage, type SheetCoverage,
} from './documentBlock';
import { documentKindOf, readDocument, type ReaderPorts } from './documentReader';
import { suggestDocuments, type DocumentSources, type SourceFile, type SuggestionCandidate } from './documentSources';
import {
    parsePictureAnswer, pictureBudget, pictureRequest, preparePicture, type PictureImage, type PicturePreparePort, type PictureText, type PreparedPicture,
} from './documentPictures';
import {
    combineLinks, LINK_ANSWER_TOKENS, linkPrompt, MAX_REQUESTS_PER_RUN, parseLinkAnswer, passagesOf, planRequests, renderPlace, ROW_LINK_ANSWER_TOKENS, type Link, type LinkPlan, type Passage,
} from './documentLinks';
import { cleanTitle, documentFileName, documentFileText, documentLabel, documentSourceOf, readDocumentFile, reflectedLines, type AgendaForCheck, type AgendaRead } from './agendaCheck';
import { AGENDA_KEY, agendaPathOf, documentListOf, DOCUMENTS_KEY, MAX_MEETING_DOCUMENTS, pathListOf, withAgendaPath, withDocumentPaths, withoutProperty } from '../agendaLink';
import { isRawPictureName, pictureAgenda, pictureName } from './pictureAgenda';
import { pictureDocument, pictureFile, type PictureFile } from './pictureFile';
import { AGENDA_ANSWER_TOKENS, agendaData, agendaPointsOf, agendaText, MAX_AGENDA_REQUEST_CHARS, parseAgendaAnswer, talkData, type AgendaPoint, type AgendaResult } from './agenda';
import { buildAgendaPrompt } from '../../prompts/meetingDocumentPrompts';
import type { PictureData, Place, ReadDocument, ReadOptions, SheetFacts } from './documentTypes';
import { actionsForWrite } from '../meetingActions';
import { plainLine } from '../meetingNoteFormat';
import { addTaskPart, findTaskBlock, mayHaveMore, removeTaskPart, renderTaskPart, type Rows, type TaskPart, type Tool } from './taskBlock';
import { CUT_OFF, MAX_REQUESTS_EVER, spokenPassages, type NoteAction, type Spoken } from './taskCompare';
import { eligible, guessColumns, isDone, looksLikePlanner, rowsFromSheet, wordsOfRow, type ListChoice, type ListColumns, type TaskList, type TaskRow } from './taskList';
import { readFrontmatterRecord } from '../../../utils/frontmatterKeys';
import { attendeesIn } from '../join/attendeeText';
import { withOtherFiles } from '../join/fileStates';
import { updateWaits } from '../join/pendingUpdate';
import type { InviteRow } from '../people/inviteList';
import { planLists, TaskListRun, type ListPlan, type ListRequest, type ListSource, type ListStep } from './taskListRun';
import { withAnswers, type ActionResult, type Answer, type ListResult, type TaskResult } from './taskVerdict';

export interface DocumentsPorts {
    /** The setting and the feature, on a desktop computer. */
    enabled(): boolean;
    readText(path: string): Promise<Result<string | null>>;
    /** Vault notes that say they are this meeting's transcript. */
    transcriptPaths(meetingId: string): string[];
    /** The transcript the journal of this computer names, if it imported the meeting. */
    journalTranscript(meetingId: string): string | undefined;
    /** When the meeting was recorded, for the suggestions; null when not known. */
    recordedMs(notePath: string): number | null;
    /** Files of the inbox folders, names and dates only, and those already claimed as transcripts. */
    inboxFiles(): { files: SuggestionCandidate[]; claimed: ReadonlySet<string> };
    policy(): SweepPolicy;
    writable(path: string): boolean;
    corrections(): readonly string[];
    recipient(): Recipient;
    /** True when automatic processing has a stored consent and its language model is not the one a request would go to. */
    consentStale(): Promise<boolean>;
    /** Characters of one request, and the model's answer limit. */
    providerChars(): number;
    outputLimit(): number;
    canReadImages(): boolean;
    askText(prompt: string, maxTokens: number, signal: AbortSignal): Promise<LLMCallResult>;
    askPictures(parts: ContentPart[], maxTokens: number): Promise<LLMCallResult>;
    reader: ReaderPorts;
    sources: DocumentSources;
    pictures: PicturePreparePort;
    edit(path: string, baseline: string, recompute: (current: string) => Result<string>): Promise<Result<void>>;
    sha256(bytes: Uint8Array): Promise<string>;
    today(): string;
    /** Comparing shared task lists is on as well. Left out, with what follows: off. */
    taskLists?(): boolean;
    /** The day of the meeting, YYYY-MM-DD; null when it is not known for certain. */
    meetingDay?(notePath: string): string | null;
    /** The transcript with the speaker names the person confirmed, the person's corrections already applied; null when there is no such answer. */
    namedLines?(meetingId: string, raw: readonly TranscriptLine[]): Promise<readonly TranscriptLine[] | null>;
    /** The minutes follow what the meeting did: an agenda is then read with the meeting, not compared here. Left out: off. */
    functions?(): boolean;
    /**
     * Writes a document's own file beside `near` (the meeting's transcript): created, or written again while it still is the app's own.
     * Gives the vault path. Left out: the note names the document without a link.
     */
    /** Puts names on the meeting's invite, for the person to check. How many were new; null: they could not be kept. */
    keepInvited?(meetingId: string, rows: readonly InviteRow[]): number | null;
    /** A file from outside the vault, copied into it so that every computer finds it. Gives the vault path. */
    bringIn?(name: string, bytes: Uint8Array, notePath: string): Promise<Result<string>>;
    saveDocumentFile?(near: string, name: string, text: string): Promise<Result<string>>;
}

export interface ExistingSource {
    id: string;
    name: string;
    talk: string;
    changed: boolean;
    /** A picture added earlier whose text is on file: it can be made the agenda, or a document, without the picture. */
    picture?: { agenda: boolean };
}
export interface Opened {
    sources: ExistingSource[];
    recipient: Recipient;
    passages: number;
    suggestions: SuggestionCandidate[];
    /** The provider can read pictures. */
    pictures: boolean;
    /** Keep-out words are set, which a picture cannot be checked against before it is sent. */
    keepOutWords: boolean;
    /** Something was added that the summary has not read yet */
    waits: boolean;
    /** Only with shared task lists on: the lists the note has. `older`: compared with a transcript or names that have changed since. */
    lists?: { sources: Array<ExistingSource & { older: boolean }> };
}
export interface PickedDocument {
    /** The whole sha256 of the file. */
    hash: string;
    name: string;
    vaultPath?: string;
    doc: ReadDocument;
    /** Of a file outside the vault that is read with the meeting: it is copied in before it is named */
    bytes?: Uint8Array;
    options: { notes: boolean; hidden: boolean };
    /** Set for a picture's own document file read back: the part of the note it belongs to. */
    partId?: string;
}
export interface Chosen {
    picked: PickedDocument;
    pictures: boolean;
    /** Numbers of the sheets the person unticked. */
    skipSheets?: readonly number[];
    /** The person says it is a shared task list: it is compared task by task and not as a document. */
    list?: ListOptions;
    /** The person says it is the meeting's agenda: its points are compared with the talk, no extracts are copied. */
    agenda?: true;
    /** A picture that is only read here, not compared: the note's remake reads its text, as the agenda or as context. */
    readOnly?: true;
    /** A picture of an invite or an attendee list: its names go to the invite, never into the note. */
    attendees?: true;
    /** A page the person wrote by hand: their own words, which go into My notes after they saw them, never to a file of the app's */
    own?: true;
}
export interface ListOptions extends ListChoice {
    /** The sheet with the list, by its number; without meaning for a picture. */
    sheet: number;
    columns: Partial<ListColumns>;
}
/** What the window shows of a list before anything is sent. */
export interface ListFacts {
    tool: Tool;
    headings: string[];
    list: TaskList;
    tasks: number;
    completed: number;
    buckets: Array<{ name: string; open: number }>;
    noState: number;
}
export interface ListPreview { name: string; picture: boolean; compared: number; all: number; keptOut: number }
export interface ListDecision {
    /** Rows the person did not tick: `t:K3`, `a:A2`. */
    left: ReadonlySet<string>;
    /** Answers to the questions of a task, by its key and the question's number. */
    answers: ReadonlyMap<string, ReadonlyMap<number, Answer>>;
}
export interface FoundList { name: string; tool: Tool; picture: PictureImage[]; partial: boolean; all: number; result: ListResult }
export type ListsState = { at: 'approve'; found: number; extra: number } | { at: 'ready'; lists: FoundList[] };
export interface Preview {
    recipient: Recipient;
    files: Array<{ name: string; places: number; compared: number; pictures: number; rows: number; keptOut: number; agenda?: true; readOnly?: true }>;
    /** All requests of the run, and how often the transcript goes out. */
    requests: number;
    transcriptSends: number;
    /** The same requests by step; they add up to `requests`. */
    steps: { pictures: number; compare: number; agenda: number };
    /** In how many parts the transcript is compared with the files; above 1 the meeting is a long one. */
    talkParts: number;
    /** The shared task lists of the press, apart from the documents. */
    lists?: ListPlan & { files: ListPreview[]; actions: number };
}
/** Opaque: the service keeps the one that is valid. */
export interface ComparisonRun { readonly preview: Preview }
/** `step`: for shared task lists, which of their steps is running and how far it is. */
export interface Progress { done: number; total: number; step?: ListStep }
/** A pasted picture, held in memory. */
export interface Pasted { name: string; bytes: Uint8Array }
/** A file to name with the meeting, and the id of its earlier documents part, if there is one. */
export interface Named { picked: PickedDocument; replaceId?: string }
/** Files of the vault named with the meeting by the same press. */
export interface NamedFiles { agenda?: Named; documents: readonly Named[] }
/** An edit that named files with the meeting: the note before and after, so it can be taken back when the remake does not happen. */
export interface NamedEdit { before: string; after: string; agenda: boolean; documents: boolean }
export interface Added { added: number; /** Names added to the meeting's invite, to be checked by the person */ invited?: number; lists?: number; named?: NamedEdit }
/** What was read from one picture of the run. */
export interface ReadPicture {
    /** Its number among the run's files */
    file: number;
    /** What the note will call it */
    name: string;
    /** The person or the app says it is the agenda */
    agenda: boolean;
    /** It reads like an agenda */
    looks: boolean;
    topics: string[];
    /** Some text was read from it */
    read: boolean;
    /** The person or the app says it is the attendee list; `people`: who stands on it */
    attendees: boolean;
    people: string[];
    /** The person's own page: its words as they were read, and the page itself to compare them with */
    own?: { text: string; images: PictureImage[] };
}

export type DocumentPick = { vaultPath: string } | { diskPath: string } | { pasted: Pasted };
export interface PictureTexts {
    /** Per picture key `file:pictureId`. */
    read: number;
    failed: number;
}
export interface FoundLine { label: ExtractLine['kind']; text: string; picture?: PictureImage; more?: PictureImage[] }
export interface FoundLink {
    id: number;
    file: number;
    name: string;
    kind: ReadDocument['kind'];
    unnamedSections?: true;
    place: number;
    title: string;
    hidden?: true;
    row?: number;
    lines: FoundLine[];
    said: { at: number; text: string };
}
export interface FoundLinks {
    links: FoundLink[];
    compared: number[];
    /** Screenshots from which no text was read. */
    noText: string[];
    agendas?: Array<{ file: number; name: string; points: AgendaPoint[]; leftOut: number }>;
}

interface Note { path: string; text: string; meetingId: string; transcript: string; lines: TranscriptLine[]; talk: string; lists?: { spoken: Spoken[]; talk: string; actions: NoteAction[] } }
interface RunFile extends Chosen {
    /** The document as it is sent: without the pictures that are not ticked. */
    doc: ReadDocument;
    prepared: Map<string, PreparedPicture>;
    texts: Map<string, PictureText>;
    /** Ids of pictures that were not read; a set, so a repeated attempt counts none twice. */
    unread: Set<string>;
    /** Spreadsheet rows taken out for a keep-out word, and sheets the person unticked. */
    keptOut: number;
    sheetsNotChosen: number;
}
interface Run {
    handle: ComparisonRun;
    notePath: string;
    meetingId: string;
    talk: string;
    passages: Passage[];
    recipient: Recipient;
    plan: LinkPlan;
    files: RunFile[];
    pictureBatches: Array<{ file: number; pictures: PictureData[] }>;
    picturesDone: number;
    answers: Map<number, Link[]>;
    links: FoundLink[] | null;
    agendas: Map<number, AgendaResult>;
    used: boolean;
    lists?: { work: TaskListRun; files: RunListFile[]; talk: string; found: FoundList[] | null };
}
interface RunListFile { picked: PickedDocument; options: ListOptions; tool: Tool; place?: Place }

/** Read whole with the meeting, never compared line by line here */
const CONTEXT_KINDS: readonly ReadDocument['kind'][] = ['pptx', 'docx', 'pdf', 'text'];
const hex12 = (s: string): string => s.slice(0, 12);

export class MeetingDocumentsService {
    private note: Note | null = null;
    private run: Run | null = null;
    private opening = 0;

    constructor(private readonly d: DocumentsPorts) {}

    /** Drops the run with its texts and pictures: Cancel, the window closing, the plugin unloading, a new press. */
    drop(): void {
        this.run = null;
    }

    async open(notePath: string): Promise<Result<Opened>> {
        return guard(async () => {
            this.drop();
            // Nothing of an earlier meeting stays usable, also when this one cannot be opened; the latest opening wins.
            this.note = null;
            const opening = ++this.opening;
            const note = await this.readNote(notePath);
            if (!note.ok) return note;
            if (opening !== this.opening) return err('meeting-docs-run-ended');
            this.note = note.value;
            const block = findBlock(note.value.text.split(/\r?\n/));
            const { files, claimed } = this.d.inboxFiles();
            const recorded = this.d.recordedMs(notePath);
            return ok({
                sources: await this.openedSources(note.value, block.state === 'ok' ? block.parts : []),
                recipient: this.d.recipient(),
                passages: passagesOf(note.value.lines).length,
                suggestions: recorded === null ? [] : suggestDocuments(files.filter((f) => pathExclusion(f.path, this.d.policy()) === null), recorded, claimed),
                pictures: this.d.canReadImages(),
                waits: updateWaits(note.value.text),
                keepOutWords: this.d.policy().excludedTerms.length > 0,
                ...(note.value.lists ? { lists: this.openedLists(note.value) } : {}),
            });
        });
    }

    async read(pick: DocumentPick, options: ReadOptions): Promise<Result<PickedDocument>> {
        return guard(async () => {
            const signal = options.signal ?? new AbortController().signal;
            const file: Result<SourceFile> = 'pasted' in pick ? this.d.sources.fromBytes(pick.pasted.name, pick.pasted.bytes)
                : 'vaultPath' in pick ? await this.d.sources.fromVault(pick.vaultPath, signal) : await this.d.sources.fromDisk(pick.diskPath, signal);
            if (!file.ok) return file;
            if (!documentKindOf(file.value.name)) return err(/\.(?:pptm?|docm?|xls[mb]?|od[tps]|rtf)$/i.test(file.value.name) ? 'meeting-docs-protected-file' : 'meeting-docs-format');
            if (/\.md$/i.test(file.value.name) && ownedByApp(new TextDecoder().decode(file.value.bytes))) return err('meeting-docs-own-note');
            const hash = await this.d.sha256(file.value.bytes);
            const read = await readDocument(file.value.name, file.value.bytes, { ...options, signal }, this.d.reader);
            if (!read.ok) return read;
            return ok({
                hash, name: file.value.name, doc: read.value, options: { notes: options.notes, hidden: options.hidden },
                ...(file.value.vaultPath !== undefined ? { vaultPath: file.value.vaultPath } : CONTEXT_KINDS.includes(read.value.kind) ? { bytes: file.value.bytes } : {}),
            });
        });
    }


    private async openedSources(note: Note, parts: readonly FoundPart[]): Promise<ExistingSource[]> {
        const pictures = this.agendaWithMeeting() ? await this.notePictures(note.text, note.meetingId) : [];
        const agenda = agendaPathOf(note.text);
        return parts.map((p) => {
            const picture = pictures.find((x) => x.id === p.id);
            return { id: p.id, name: p.name, talk: p.talk, changed: p.changed, ...(picture ? { picture: { agenda: picture.path === agenda } } : {}) };
        });
    }

    /** The pictures the note's documents block holds whose text is on file, whole, and may be read. */
    private async notePictures(note: string, meetingId: string): Promise<Array<{ id: string; path: string; own: PictureFile }>> {
        const block = findBlock(note.split(/\r?\n/));
        if (block.state !== 'ok') return [];
        const out: Array<{ id: string; path: string; own: PictureFile }> = [];
        for (const part of block.parts) {
            const path = part.changed || part.legacy ? null : partFileOf(note, part.id);
            if (path === null) continue;
            const read = await this.readPictureFile(path, meetingId);
            if (read.ok) out.push({ id: part.id, path, own: read.value.own });
        }
        return out;
    }

    /** A picture's own file, only as the app wrote it for this meeting; keep-out rules apply to it as to any file. */
    private async readPictureFile(path: string, meetingId: string): Promise<Result<{ own: PictureFile; raw: string }>> {
        const policy = this.d.policy();
        if (pathExclusion(path, policy) !== null) return err('meeting-docs-kept-out');
        const raw = await this.d.readText(path);
        if (!raw.ok || raw.value === null) return err('meeting-docs-unreadable');
        const own = pictureFile(raw.value);
        if (!own || !own.whole || own.of !== meetingId) return err('meeting-docs-unreadable');
        // With its properties, and again as plain text, so a word in either keeps it out.
        if (exclusionReason(path, raw.value, policy) !== null || exclusionReason(path, `\n${own.title}\n${own.text}`, policy) !== null) return err('meeting-docs-kept-out');
        return ok({ own, raw: raw.value });
    }

    private openedLists(note: Note): NonNullable<Opened['lists']> {
        const block = findTaskBlock(note.text);
        return { sources: block.state === 'ok' ? block.parts.map((p) => ({ id: p.id, name: p.name, talk: p.talk, changed: p.changed, older: p.talk !== note.lists?.talk })) : [] };
    }

    /** The columns a sheet most likely has its tasks in, and whether it is a Planner export. */
    suggestList(picked: PickedDocument): { planner: boolean; options: ListOptions } | null {
        const choice = { completed: false, buckets: null };
        if (picked.doc.kind === 'image') return { planner: false, options: { ...choice, sheet: 1, columns: {} } };
        const sheets = picked.doc.places.filter((p) => p.sheet);
        const place = sheets.find((p) => looksLikePlanner(p.sheet?.headings ?? [])) ?? sheets.find((p) => guessColumns(p.sheet?.headings ?? []).task !== undefined) ?? sheets[0];
        if (!place?.sheet) return null;
        return { planner: looksLikePlanner(place.sheet.headings), options: { ...choice, sheet: place.n, columns: guessColumns(place.sheet.headings) } };
    }

    /** A sheet as a shared task list, before anything is sent. Nothing is counted that a keep-out word will take out. */
    listFacts(picked: PickedDocument, options: ListOptions): Result<ListFacts> {
        const place = picked.doc.places.find((p) => p.n === options.sheet);
        if (!place?.sheet) return err('meeting-tasks-no-column');
        if (options.columns.task === undefined) return err('meeting-tasks-no-column');
        const list = rowsFromSheet(place, { ...options.columns, task: options.columns.task });
        if (!list.ok) return list;
        const rows = list.value.rows.filter((r) => !this.rowKeptOut(picked, place)(r));
        const open = rows.filter((r) => options.completed || !isDone(r));
        const buckets = new Map(rows.map((r) => [r.bucket, 0]));
        for (const r of open) buckets.set(r.bucket, (buckets.get(r.bucket) ?? 0) + 1);
        return ok({
            tool: looksLikePlanner(place.sheet.headings) ? 'planner' : null, headings: place.sheet.headings, list: list.value, tasks: rows.length, completed: rows.filter(isDone).length,
            buckets: [...buckets].map(([name, n]) => ({ name, open: n })), noState: open.filter((r) => r.state.form !== 'value').length,
        });
    }

    private rowKeptOut(picked: PickedDocument, place?: Place): (row: TaskRow) => boolean {
        const policy = this.d.policy();
        const path = picked.vaultPath ?? this.note?.path ?? '';
        return (row) => exclusionReason(path, `\n${place?.title ?? ''}\n${wordsOfRow(row)}`, policy) !== null;
    }

    private listSources(chosen: readonly Chosen[]): Result<{ sources: ListSource[]; files: RunListFile[] }> {
        const sources: ListSource[] = [];
        const files: RunListFile[] = [];
        for (const c of chosen) {
            if (!c.list) continue;
            const choice = { completed: c.list.completed, buckets: c.list.buckets };
            const screenshot = c.picked.doc.kind === 'image' ? c.picked.doc.pictures[0] : undefined;
            if (screenshot) {
                sources.push({ choice, keptOut: this.rowKeptOut(c.picked), picture: () => preparePicture(screenshot, 'P1', this.d.pictures) });
                files.push({ picked: c.picked, options: c.list, tool: null });
                continue;
            }
            const facts = this.listFacts(c.picked, c.list);
            if (!facts.ok) return facts;
            const place = c.picked.doc.places.find((p) => p.n === c.list?.sheet);
            sources.push({ choice, keptOut: this.rowKeptOut(c.picked, place), list: facts.value.list });
            files.push({ picked: c.picked, options: c.list, tool: facts.value.tool, ...(place ? { place } : {}) });
        }
        return ok({ sources, files });
    }

    private limits(): { providerChars: number; outputLimit: number } { return { providerChars: this.d.providerChars(), outputLimit: this.d.outputLimit() }; }

    /** What a press would send. Plans every request and sends nothing. */
    preview(chosen: readonly Chosen[]): Result<Preview> {
        const built = this.build(chosen);
        return built.ok ? ok(built.value.preview) : built;
    }

    private build(all: readonly Chosen[]): Result<{ preview: Preview; files: RunFile[]; plan: LinkPlan; passages: Passage[]; batches: Run['pictureBatches']; recipient: Recipient; lists?: { sources: ListSource[]; files: RunListFile[] } }> {
        const note = this.note;
        if (!note || all.length === 0) return err('meeting-docs-run-ended');
        const vision = this.d.canReadImages();
        if (!vision && all.some((c) => c.picked.doc.kind === 'image')) return err('meeting-docs-picture-needs-vision');
        const chosen = all.filter((c) => !c.list);
        if (chosen.length < all.length && !note.lists) return err('meeting-docs-run-ended');
        const files: RunFile[] = chosen.map((c) => {
            // A screenshot is nothing but its picture, so there is nothing to leave out.
            const use = c.picked.doc.kind === 'image' || (!c.agenda && !c.readOnly && c.pictures && vision);
            const full = c.picked.doc;
            const doc: ReadDocument = use ? full : { ...full, pictures: [], places: full.places.map((p) => ({ ...p, parts: p.parts.filter((x) => x.picture === undefined) })) };
            const rows = doc.kind === 'xlsx' ? this.allowedRows(c, doc, note) : { doc, keptOut: 0, sheetsNotChosen: 0 };
            return { ...c, ...rows, pictures: use, prepared: new Map(), texts: new Map(), unread: new Set(use ? [] : full.pictures.map((p) => p.id)) };
        });
        const nothing = files.find((f) => !f.doc.places.some((p) => p.parts.length > 0));
        if (nothing) {
            if (nothing.doc.kind !== 'xlsx') return err('meeting-docs-no-text');
            if (nothing.keptOut > 0) return err('meeting-docs-kept-out');
            return err(nothing.sheetsNotChosen > 0 ? 'meeting-docs-no-sheet' : 'meeting-docs-no-text');
        }
        const passages = passagesOf(note.lines);
        const { perRequest } = pictureBudget(this.d.outputLimit());
        const plan: ReturnType<typeof planRequests> = files.length === 0 ? { ok: true, value: { requests: [], compared: [], pictureRequests: 0, total: 0 } }
            : planFiles({ passages, files, providerChars: this.d.providerChars(), picturesPerRequest: perRequest });
        if (!plan.ok) return err(plan.error);
        const batches: Run['pictureBatches'] = [];
        for (const [file, f] of files.entries()) {
            for (let i = 0; i < f.doc.pictures.length; i += perRequest) batches.push({ file, pictures: f.doc.pictures.slice(i, i + perRequest) });
        }
        const recipient = this.d.recipient();
        const preview: Preview = previewOf(recipient, files, plan.value, batches.length);
        if (chosen.length === all.length || !note.lists) return ok({ preview, files, plan: plan.value, passages, batches, recipient });
        const lists = this.listSources(all);
        if (!lists.ok) return lists;
        const planned = planLists({ lists: lists.value.sources, actions: note.lists.actions, talk: note.lists.spoken, limits: this.limits() }, preview.requests);
        if (!planned.ok) return planned;
        preview.lists = {
            ...planned.value, actions: note.lists.actions.length,
            files: lists.value.sources.map((s, i): ListPreview => {
                const rows = s.list ? eligible(s.list.rows, s.choice, s.keptOut) : null;
                return { name: lists.value.files[i].picked.name, picture: !s.list, compared: rows?.open.length ?? 0, all: rows?.all.length ?? 0, keptOut: rows?.keptOut ?? 0 };
            }),
        };
        return ok({ preview, files, plan: plan.value, passages, batches, recipient, lists: lists.value });
    }

    /** A spreadsheet as it is sent: the ticked sheets, without the rows in which a keep-out word stands. */
    private allowedRows(c: Chosen, doc: ReadDocument, note: Note): { doc: ReadDocument; keptOut: number; sheetsNotChosen: number } {
        const skip = new Set(c.skipSheets ?? []);
        const policy = this.d.policy();
        const path = c.picked.vaultPath ?? note.path;
        let keptOut = 0;
        const places = doc.places.filter((p) => !skip.has(p.n)).map((p) => {
            const parts = p.parts.filter((row) => exclusionReason(path, `\n${p.title}\n${row.text}`, policy) === null);
            keptOut += p.parts.length - parts.length;
            return { ...p, parts };
        }).filter((p) => p.parts.length > 0);
        return { doc: { ...doc, places }, keptOut, sheetsNotChosen: doc.places.filter((p) => skip.has(p.n)).length };
    }

    /** The press: from here on this run, and no other, may send. */
    confirm(chosen: readonly Chosen[]): Result<ComparisonRun> {
        this.drop();
        const built = this.build(chosen);
        const note = this.note;
        if (!built.ok || !note) return built.ok ? err('meeting-docs-run-ended') : built;
        if (!this.d.enabled()) return err('meeting-docs-run-ended');
        const handle: ComparisonRun = { preview: built.value.preview };
        this.run = {
            handle, notePath: note.path, meetingId: note.meetingId, talk: note.talk, passages: built.value.passages, recipient: built.value.recipient,
            plan: built.value.plan, files: built.value.files, pictureBatches: built.value.batches, picturesDone: 0, answers: new Map(), links: null, agendas: new Map(), used: false,
        };
        const { lists, preview } = built.value;
        if (lists && preview.lists && note.lists) {
            const run = this.run;
            run.lists = {
                files: lists.files, talk: note.lists.talk, found: null,
                work: new TaskListRun({
                    lists: lists.sources, actions: note.lists.actions, talk: note.lists.spoken, meetingDay: this.d.meetingDay?.(note.path) ?? null, limits: this.limits(),
                    send: (request, signal) => this.sendForLists(run, request, signal),
                }, preview.lists.first + preview.lists.checks, preview.requests),
            };
        }
        return ok(handle);
    }

    private live(handle: ComparisonRun): Run | null {
        return this.run !== null && this.run.handle === handle && !this.run.used ? this.run : null;
    }

    /** Ends the run: what it holds is gone and a new press is needed. */
    private end(code: string): Result<never> {
        this.drop();
        return err(code);
    }

    /** Before every request, also a repeated one: may it still go out as the person approved it? */
    private async maySend(run: Run): Promise<Result<void>> {
        if (!this.d.enabled()) return this.end('meeting-docs-run-ended');
        if (await this.d.consentStale()) return this.end('plaud-process-consent-stale');
        if (!sameRecipient(run.recipient, this.d.recipient())) return this.end('meeting-docs-recipient-changed');
        const note = await this.readNote(run.notePath);
        if (!note.ok) return this.end(note.error);
        if (note.value.meetingId !== run.meetingId) return this.end('meeting-docs-not-meeting');
        if (note.value.talk !== run.talk) return this.end('meeting-docs-transcript-changed');
        const policy = this.d.policy();
        const excluded = (path: string, text: string): boolean => exclusionReason(path, text, policy) !== null;
        if (excluded(run.notePath, note.value.text) || excluded(note.value.transcript, `\n${note.value.lines.map((l) => l.text).join('\n')}`)) return this.end('meeting-docs-kept-out');
        for (const f of run.files) {
            const path = f.picked.vaultPath;
            if (path !== undefined && pathExclusion(path, policy) !== null) return this.end('meeting-docs-kept-out');
            const words = [
                f.picked.name,
                ...f.doc.places.flatMap((p) => [p.title, ...p.parts.map((x) => x.text)]),
                ...[...f.texts.values()].map((t) => t.text),
            ].join('\n');
            // A leading line break: a document's own text is never read as frontmatter.
            if (excluded(path ?? run.notePath, `\n${words}`)) return this.end('meeting-docs-kept-out');
        }
        if (run.lists) {
            const still = this.listsMaySend(run.lists, note.value, excluded);
            if (!still.ok) return this.end(still.error);
        }
        return this.run === run ? ok(undefined) : err('meeting-docs-run-ended');
    }

    /** The same for the lists of the run: the setting, the names of the speakers, and every task that goes out. */
    private listsMaySend(lists: NonNullable<Run['lists']>, note: Note, excluded: (path: string, text: string) => boolean): Result<void> {
        if (!note.lists) return err('meeting-docs-run-ended');
        if (note.lists.talk !== lists.talk) return err('meeting-docs-transcript-changed');
        const policy = this.d.policy();
        if (excluded(note.transcript, `\n${[...new Set(note.lists.spoken.map((p) => p.who))].join('\n')}`)) return err('meeting-docs-kept-out');
        for (const [i, f] of lists.files.entries()) {
            const path = f.picked.vaultPath;
            if ((path !== undefined && pathExclusion(path, policy) !== null) || excluded(path ?? note.path, `\n${f.picked.name}`)) return err('meeting-docs-kept-out');
            if ((lists.work.rows[i]?.eligible.all ?? []).some(this.rowKeptOut(f.picked, f.place))) return err('meeting-docs-kept-out');
        }
        return ok(undefined);
    }

    private async sendForLists(run: Run, request: ListRequest, signal: AbortSignal): Promise<Result<string>> {
        const may = await this.maySend(run);
        if (!may.ok) return may;
        if (signal.aborted) return err('meeting-docs-cancelled');
        const answer = request.parts ? await this.d.askPictures(request.parts, request.maxTokens) : await this.d.askText(request.prompt ?? '', request.maxTokens, signal);
        if (this.run !== run || signal.aborted) return err('meeting-docs-cancelled');
        if (answer.truncated) return err(CUT_OFF);
        return answer.success ? ok(answer.content ?? '') : err(answer.declined ? 'ai-declined' : 'meeting-tasks-failed');
    }

    /**
     * The shared task lists of the run. `approve`: the person pressed for what is still missing. An error after which the run still
     * stands (`meeting-tasks-failed`) can be tried again; any other one ends it.
     */
    async compareLists(handle: ComparisonRun, signal: AbortSignal, onProgress: (p: Progress) => void, approve = false): Promise<Result<ListsState>> {
        return guard(async () => {
            const run = this.live(handle);
            const lists = run?.lists;
            if (!run || !lists) return err('meeting-docs-run-ended');
            if (approve) { const more = lists.work.approve(); if (!more.ok) return this.end(more.error); }
            const state = await lists.work.advance(signal, onProgress);
            if (this.live(handle) !== run) return state.ok ? err('meeting-docs-cancelled') : state;
            if (!state.ok) return state.error === 'meeting-tasks-failed' || state.error === 'meeting-docs-cancelled' ? state : this.end(state.error);
            if (state.value.at === 'approve') return ok(state.value);
            lists.found = state.value.results.map((result, i) => {
                const rows = lists.work.rows[i];
                return { name: lists.files[i].picked.name, tool: lists.files[i].tool, picture: lists.work.pictureOf(i), partial: rows !== null && mayHaveMore({ picture: !lists.files[i].place, hiddenRows: rows.list.hiddenRows, keptOut: rows.eligible.keptOut, unnamed: rows.list.unnamed }), all: rows?.eligible.all.length ?? 0, result };
            });
            return ok({ at: 'ready', lists: lists.found });
        });
    }

    /** Requests a press on "Try again" or "Go on" would send now. */
    listRequestsLeft(handle: ComparisonRun): number {
        return Math.min(this.live(handle)?.lists?.work.remaining ?? 0, MAX_REQUESTS_EVER);
    }

    /** One list as it goes into the note as it is now: what was ticked, with the person's answers. Null when nothing was. */
    private listPart(run: Run, i: number, decision: ListDecision, note: string): TaskPart | null {
        const lists = run.lists;
        const found = lists?.found?.[i];
        const rows = lists?.work.rows[i];
        if (!lists || !found || !rows) return null;
        const f = lists.files[i];
        const shown = (t: TaskResult): boolean => t.group === 'not-found' || t.group === 'not-sure';
        const tasks = found.result.tasks.map((t) => withAnswers(t, decision.answers.get(t.row.key) ?? new Map<number, Answer>()));
        // Everything of an action that was compared, not only its words.
        const compared = (a: NoteAction): string => JSON.stringify([a.text, a.owner, a.due ?? '']);
        const read = actionsOf(note);
        // The write refuses a note whose layout is unclear before any list is put in (see `apply`)
        const now = new Map((read.ok ? read.value : []).map((a) => [a.blockId, compared(a)]));
        const same = found.result.actions.filter((a) => now.get(a.action.blockId) === compared(a.action));
        // What needs no decision has no tick and goes in with the rest; alone, like what was not found, it makes no block.
        const takenTask = (t: TaskResult): boolean => shown(t) || !decision.left.has(`t:${t.row.key}`);
        const takenAction = (a: ActionResult): boolean => a.is === 'partly' || !decision.left.has(`a:${a.action.id}`);
        const ticked = tasks.filter(takenTask);
        const actions = same.filter(takenAction);
        if (!ticked.some((t) => !shown(t)) && !actions.some((a) => a.is !== 'partly') && decision.left.size > 0) return null;
        const left = (open: boolean): Rows => ({ tasks: tasks.filter((t) => !takenTask(t) && (t.group === 'question') === open), actions: same.filter((a) => !takenAction(a) && (a.is === 'question') === open) });
        const { eligible: e, list } = rows;
        return {
            id: hex12(f.picked.hash), talk: lists.talk, name: f.picked.name, tool: f.tool, tasks: ticked, actions,
            ...(f.picked.vaultPath !== undefined ? { link: f.picked.vaultPath } : {}),
            undecided: left(true), leftOut: left(false), changedMeanwhile: found.result.actions.length - same.length, noActions: found.result.actions.length === 0,
            coverage: {
                on: this.d.today(), compared: e.open.length, all: e.all.length, picture: !f.place, completed: e.completed, keptOut: e.keptOut, otherBuckets: e.otherBuckets, hiddenRows: list.hiddenRows, unnamed: list.unnamed,
                noState: e.noState, twoWays: list.twoWays, ...(f.place && f.picked.doc.places.length > 1 ? { sheet: f.place.title } : {}),
            },
        };
    }

    async readPictures(handle: ComparisonRun, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<Result<PictureTexts>> {
        return guard(async () => {
            const run = this.live(handle);
            if (!run) return err('meeting-docs-run-ended');
            const { maxTokens } = pictureBudget(this.d.outputLimit());
            while (run.picturesDone < run.pictureBatches.length) {
                if (signal.aborted) return err('meeting-docs-cancelled');
                const batch = run.pictureBatches[run.picturesDone];
                const file = run.files[batch.file];
                const prepared: PreparedPicture[] = [];
                for (const [i, picture] of batch.pictures.entries()) {
                    const ready = await preparePicture(picture, `P${i + 1}`, this.d.pictures);
                    if (ready) { prepared.push(ready); file.prepared.set(picture.id, ready); } else file.unread.add(picture.id);
                }
                if (prepared.length > 0) {
                    const may = await this.maySend(run);
                    if (!may.ok) return may;
                    if (signal.aborted) return err('meeting-docs-cancelled');
                    const answer = await this.d.askPictures(pictureRequest(prepared, file.own ? 'page' : file.picked.vaultPath !== undefined && writtenOn(file.picked.vaultPath) ? 'written' : undefined), maxTokens);
                    if (this.live(handle) !== run || signal.aborted) return err('meeting-docs-cancelled');
                    if (!answer.success && !answer.truncated) return err(answer.declined ? 'ai-declined' : 'meeting-docs-pictures-failed');
                    const parsed = parsePictureAnswer(answer.content ?? '', prepared.map((p) => p.id), answer.truncated === true,
                        file.doc.kind === 'image');
                    if (!parsed.ok) return err('meeting-docs-pictures-failed');
                    for (const [i, picture] of batch.pictures.entries()) {
                        const text = parsed.value.texts.get(`P${i + 1}`);
                        if (text) { file.texts.set(picture.id, text); file.unread.delete(picture.id); }
                        else file.unread.add(picture.id);
                    }
                }
                run.picturesDone++;
                onProgress({ done: run.picturesDone, total: run.handle.preview.requests });
            }
            // What the pictures say may hold a keep-out word: then nothing of it goes further.
            const may = await this.maySend(run);
            if (!may.ok) return may;
            return ok({ read: run.files.reduce((n, f) => n + f.texts.size, 0), failed: run.files.reduce((n, f) => n + (f.pictures ? f.unread.size : 0), 0) });
        });
    }

    /** Go on without the pictures that could not be read. */
    skipPictures(handle: ComparisonRun): Result<void> {
        const run = this.live(handle);
        if (!run) return err('meeting-docs-run-ended');
        for (const batch of run.pictureBatches.slice(run.picturesDone)) for (const p of batch.pictures) run.files[batch.file].unread.add(p.id);
        run.picturesDone = run.pictureBatches.length;
        return ok(undefined);
    }

    async find(handle: ComparisonRun, signal: AbortSignal, onProgress: (p: Progress) => void): Promise<Result<FoundLinks>> {
        return guard(async () => {
            const run = this.live(handle);
            if (!run) return err('meeting-docs-run-ended');
            if (run.picturesDone < run.pictureBatches.length) return err('meeting-docs-pictures-failed');
            for (const [i, request] of run.plan.requests.entries()) {
                // Only what is missing is sent again after a failure.
                if (run.answers.has(i)) continue;
                if (signal.aborted) return err('meeting-docs-cancelled');
                const may = await this.maySend(run);
                if (!may.ok) return may;
                if (signal.aborted) return err('meeting-docs-cancelled');
                const file = run.files[request.file];
                // Nothing to compare (a screenshot without readable text): the transcript is not sent for it.
                if (file.doc.kind === 'image' && file.texts.size === 0) { run.answers.set(i, []); continue; }
                // Said before each request, so the window names the one that is running, also after one that was skipped.
                onProgress({ done: run.pictureBatches.length + run.answers.size, total: run.handle.preview.requests });
                const answer = await this.d.askText(linkPrompt(request, file.doc, file.texts), request.parts ? Math.min(ROW_LINK_ANSWER_TOKENS, this.d.outputLimit()) : LINK_ANSWER_TOKENS, signal);
                if (this.live(handle) !== run || signal.aborted) return err('meeting-docs-cancelled');
                // A cut-off list of links may look valid and still be missing some.
                if (!answer.success || answer.truncated) return err(answer.declined ? 'ai-declined' : 'meeting-docs-find-failed');
                const links = parseLinkAnswer(answer.content ?? '', request, file.doc, file.texts);
                if (!links.ok) return links;
                run.answers.set(i, links.value);
                onProgress({ done: run.pictureBatches.length + run.answers.size, total: run.handle.preview.requests });
            }
            for (const [i, file] of run.files.entries()) {
                if (!file.agenda || file.readOnly || run.agendas.has(i)) continue;
                if (signal.aborted) return err('meeting-docs-cancelled');
                const agendaDoc = agendaDocument(file);
                // A picture in which no point was found: the transcript is not sent for it.
                if (file.doc.kind === 'image' && agendaText(agendaDoc) === '') { run.agendas.set(i, { points: [], leftOut: 0 }); continue; }
                const may = await this.maySend(run);
                if (!may.ok) return may;
                if (signal.aborted) return err('meeting-docs-cancelled');
                onProgress({ done: run.pictureBatches.length + run.answers.size + run.agendas.size, total: run.handle.preview.requests });
                const answer = await this.d.askText(agendaPrompt(run.passages, agendaDoc), Math.min(AGENDA_ANSWER_TOKENS, this.d.outputLimit()), signal);
                if (this.live(handle) !== run || signal.aborted) return err('meeting-docs-cancelled');
                if (!answer.success || answer.truncated) return err(answer.declined ? 'ai-declined' : 'meeting-docs-find-failed');
                const parsed = parseAgendaAnswer(answer.content ?? '', run.passages, agendaDoc);
                if (!parsed.ok) return parsed;
                run.agendas.set(i, parsed.value);
                onProgress({ done: run.pictureBatches.length + run.answers.size + run.agendas.size, total: run.handle.preview.requests });
            }
            run.links = this.foundLinks(run);
            const agendas = [...run.agendas].map(([file, a]) => ({ file, name: run.files[file].picked.name, ...a }));
            const noText = run.files.filter((f) => f.doc.kind === 'image' && !f.own && f.doc.places.every((p) => renderPlace(p, f.texts) === '')).map((f) => f.picked.name);
            return ok({ links: run.links, compared: run.plan.compared, noText, ...(agendas.length > 0 ? { agendas } : {}) });
        });
    }

    private foundLinks(run: Run): FoundLink[] {
        const out: FoundLink[] = [];
        for (const [file, f] of run.files.entries()) {
            const answers = run.plan.requests.flatMap((r, i) => (r.file === file ? [run.answers.get(i) ?? []] : []));
            for (const link of combineLinks(answers, f.doc.kind === 'xlsx')) {
                const place = f.doc.places[link.place];
                const lines: FoundLine[] = link.parts.flatMap((ix): FoundLine[] => {
                    const part = place.parts[ix];
                    if (part.picture === undefined) return [{ label: part.kind, text: part.text }];
                    const picture = f.prepared.get(part.picture);
                    return [{
                        label: 'picture', text: f.texts.get(part.picture)?.text ?? '',
                        ...(picture ? { picture: { base64: picture.base64, mediaType: picture.mediaType } } : {}),
                        ...(picture?.more ? { more: picture.more } : {}),
                    }];
                });
                out.push({
                    id: out.length, file, name: f.picked.name, kind: f.doc.kind, place: place.n, title: place.title, lines,
                    said: { at: link.passage.at, text: link.passage.text },
                    ...(place.parts[link.parts[0]].row !== undefined ? { row: place.parts[link.parts[0]].row } : {}),
                    ...(f.doc.unnamedSections ? { unnamedSections: true as const } : {}),
                    ...(place.hidden ? { hidden: true as const } : {}),
                });
            }
        }
        return out;
    }

    /** What a file is called in the note: a picture named only after its capture takes the title read from it. */
    private partName(run: Run, file: number): string {
        const f = run.files[file];
        if (f.doc.kind !== 'image') return f.picked.name;
        return pictureName(f.picked.name, textOfPicture(f), f.agenda === true, run.files.slice(0, file + 1).filter((x) => x.doc.kind === 'image').length);
    }

    /** The pictures of the run as they were read, and which of them reads like an agenda. Nothing is sent. */
    pictures(handle: ComparisonRun): ReadPicture[] {
        const run = this.live(handle);
        if (!run) return [];
        return run.files.flatMap((f, i): ReadPicture[] => {
            if (f.doc.kind !== 'image') return [];
            const text = textOfPicture(f);
            const read = pictureAgenda(text);
            const images = [...f.prepared.values()].flatMap((p): PictureImage[] => [p, ...(p.more ?? [])]);
            if (f.own) return [{ file: i, name: f.picked.name, agenda: false, looks: false, topics: [], read: text.trim() !== '', attendees: false, people: [], own: { text, images } }];
            return [{ file: i, name: this.partName(run, i), agenda: f.agenda === true, looks: read.looks, topics: read.topics.map((t) => t.topic), read: text.trim() !== '', attendees: f.attendees === true, people: attendeesIn(text).map((r) => r.name) }];
        });
    }

    /**
     * Which picture of the run is the agenda (`null`: none), said after the pictures were read and before anything else is sent. The
     * requests are planned again: an agenda picture is not compared as a document.
     */
    sortPictures(handle: ComparisonRun, agenda: number | null, attendees: readonly number[] = [], own: readonly number[] = []): Result<void> {
        const run = this.live(handle);
        if (!run) return err('meeting-docs-run-ended');
        const files = run.files.map((f, i) => (f.doc.kind === 'image' ? { ...f, agenda: i === agenda ? true as const : undefined, attendees: f.readOnly && attendees.includes(i) ? true as const : undefined, own: f.readOnly && own.includes(i) ? true as const : undefined } : f));
        // Pictures that are only read are in no request: their part can be said until the note is written.
        if (files.every((f) => f.doc.kind !== 'image' || f.readOnly)) { run.files = files; return ok(undefined); }
        if (run.answers.size > 0 || run.agendas.size > 0 || run.links !== null) return err('meeting-docs-run-ended');
        const plan = planFiles({ passages: run.passages, files, providerChars: this.d.providerChars(), picturesPerRequest: pictureBudget(this.d.outputLimit()).perRequest });
        if (!plan.ok) return err(plan.error);
        run.files = files;
        run.plan = plan.value;
        const lists = run.handle.preview.lists;
        (run.handle as { preview: Preview }).preview = { ...previewOf(run.recipient, files, plan.value, run.pictureBatches.length), ...(lists ? { lists } : {}) };
        return ok(undefined);
    }

    private agendaPart(run: Run, file: number, agenda: AgendaResult): DocPart {
        const { picked, doc } = run.files[file];
        return {
            id: hex12(picked.hash), talk: run.talk, kind: doc.kind, name: this.partName(run, file), extracts: [], agenda,
            ...(picked.vaultPath !== undefined ? { link: picked.vaultPath } : {}),
            coverage: coverageOf(run.files[file], doc.places.length),
        };
    }

    private partFor(run: Run, file: number, links: readonly FoundLink[]): DocPart {
        const f = run.files[file];
        const doc = f.doc;
        const extracts: Extract[] = [];
        for (const link of links) {
            let extract = extracts.find((x) => x.place === link.place && x.row === link.row);
            if (!extract) {
                extract = { place: link.place, title: link.title, lines: [], said: [], ...(link.hidden ? { hidden: true as const } : {}), ...(link.row !== undefined ? { row: link.row } : {}) };
                extracts.push(extract);
            }
            for (const line of link.lines) {
                // The title stands in the heading of the extract already.
                if (line.text === link.title && link.lines.length > 1) continue;
                if (!extract.lines.some((l) => l.kind === line.label && l.text === line.text)) extract.lines.push({ kind: line.label, text: line.text });
            }
            extract.said.push(link.said);
        }
        extracts.sort((a, b) => a.place - b.place || (a.row ?? 0) - (b.row ?? 0));
        const picked = f.picked;
        return {
            id: hex12(picked.hash), talk: run.talk, kind: doc.kind, name: this.partName(run, file), extracts,
            ...(picked.vaultPath !== undefined ? { link: picked.vaultPath } : {}),
            ...(doc.unnamedSections ? { unnamedSections: true as const } : {}),
            coverage: coverageOf(f, run.plan.compared[file]),
        };
    }

    /** A picture that was only read here: its whole text, as its own file holds it, so the note can name that file. */
    private picturePart(run: Run, file: number): DocPart {
        const f = run.files[file];
        const { picked, doc } = f;
        return {
            id: hex12(picked.hash), talk: run.talk, kind: doc.kind, name: this.partName(run, file),
            extracts: [{ place: 1, title: '', lines: [{ kind: 'picture', text: textOfPicture(f) }], said: [] }],
            ...(picked.vaultPath !== undefined ? { link: picked.vaultPath } : {}),
            coverage: coverageOf(f, doc.places.length),
        };
    }

    /**
     * Writes the ticked links, one part per file, in one edit. `replace` names, per file number, an earlier part to take the place of.
     * The run is used up only when the edit has succeeded. `lists`: per shared task list what the person decided; they go in with the same edit.
     * `named`: files of the vault named with the meeting by this press. A picture that was only read is named by its own file, in the same
     * edit; `named` in the result then says what to take back if the note cannot be made again.
     */
    async add(handle: ComparisonRun, chosen: readonly number[], replace: Readonly<Record<number, string>> = {}, lists: ReadonlyArray<ListDecision & { replaceId?: string }> = [],
        /** Numbers of the files whose agenda check goes into the note. */
        agendas: readonly number[] = [], named?: NamedFiles): Promise<Result<Added>> {
        return guard(async () => {
            const run = this.live(handle);
            if (!run || (!run.links && run.files.length > 0)) return err('meeting-docs-run-ended');
            const readOnly = run.files.flatMap((f, i) => (f.readOnly && !f.attendees && !f.own && textOfPicture(f).trim() !== '' ? [i] : []));
            const vault = [...(named?.agenda ? [named.agenda] : []), ...(named?.documents ?? [])];
            const lists0 = run.files.filter((f) => f.attendees);
            const invited = lists0.flatMap((f) => attendeesIn(textOfPicture(f)));
            // A picture nothing could be read from is dealt with too: it is not offered again
            const empty = run.files.filter((f) => f.readOnly && !f.attendees && !f.own && textOfPicture(f).trim() === '');
            if (chosen.length === 0 && lists.length === 0 && agendas.length === 0 && readOnly.length === 0 && lists0.length === 0 && vault.length === 0 && empty.length === 0) return err('meeting-docs-run-ended');
            if (agendas.some((f) => !run.agendas.get(f)?.points.length)) return err('meeting-docs-run-ended');
            if (lists.length > 0 && (!run.lists?.found || lists.length !== run.lists.files.length)) return err('meeting-docs-run-ended');
            const links = chosen.map((id) => run.links?.[id]);
            if (links.some((l) => l === undefined) || new Set(chosen).size !== chosen.length) return err('meeting-docs-run-ended');
            if (!this.d.enabled()) return err('meeting-docs-run-ended');
            if (vault.length > 0) {
                const may = this.mayName(vault);
                if (!may.ok) return may;
            }
            const note = await this.readNote(run.notePath);
            if (!note.ok) return note;
            if (note.value.meetingId !== run.meetingId) return err('meeting-docs-not-meeting');
            if (note.value.talk !== run.talk) return err('meeting-docs-transcript-changed');
            if (!this.d.writable(run.notePath)) return err('meeting-docs-kept-out');
            if (lists.length > 0 && note.value.lists?.talk !== run.lists?.talk) return err(note.value.lists ? 'meeting-docs-transcript-changed' : 'meeting-docs-run-ended');
            let listsAdded = 0;
            const parts = run.files.flatMap((f, file): Array<{ part: DocPart; replaceId: string | undefined; role?: 'agenda' | 'document' }> => {
                if (readOnly.includes(file)) return [{ part: this.picturePart(run, file), replaceId: replace[file], role: f.agenda ? 'agenda' : 'document' }];
                const agenda = agendas.includes(file) ? run.agendas.get(file) : undefined;
                if (agenda) return [{ part: this.agendaPart(run, file, agenda), replaceId: replace[file] }];
                const own = (links as FoundLink[]).filter((l) => l.file === file);
                return own.length === 0 ? [] : [{ part: this.partFor(run, file, own), replaceId: replace[file] }];
            });
            // The same picture in two places is one text file, which names one of them: the other is dealt with too, or it would be offered for good
            const twins: string[] = [];
            /** Files of the app whose picture was written on, or written on again: the new one takes their place */
            const outdated: string[] = [];
            const agendaNow = agendaPathOf(note.value.text);
            const blockParts = findBlock(note.value.text.split(/\r?\n/));
            const read = parts.flatMap((x) => (x.role && x.part.link !== undefined ? [{ id: x.part.id, link: x.part.link }] : []));
            const earlierFrom = new Map<string, string>();
            for (const path of read.length === 0 ? [] : [AGENDA_KEY, DOCUMENTS_KEY].flatMap((k) => { const v = pathListOf(note.value.text, k, Infinity); return typeof v === 'string' ? [] : v; })) {
                const raw = path.endsWith('.md') ? await this.d.readText(path) : null;
                const own = raw?.ok && raw.value !== null ? readDocumentFile(raw.value) : null;
                const from = raw?.ok && raw.value !== null ? documentSourceOf(raw.value) : null;
                if (own?.of !== run.meetingId || from === null) continue;
                const newer = parts.find((x) => x.role && x.part.link !== undefined && x.part.id !== own.id && isWrittenPage(x.part.link) && (from === x.part.link || from === writtenOn(x.part.link)?.original));
                if (!newer) { earlierFrom.set(own.id, from); continue; }
                outdated.push(path);
                if (from !== newer.part.link) twins.push(from);
                if (path === agendaNow) newer.role = 'agenda';
                // One the person worked in stays beside the new one
                if (blockParts.state === 'ok' && blockParts.parts.some((p) => p.id === own.id && !p.changed)) newer.replaceId ??= own.id;
            }
            for (const [i, x] of read.entries()) {
                if (read.some((y, j) => j > i && y.id === x.id && y.link !== x.link)) twins.push(x.link);
                const from = earlierFrom.get(x.id);
                if (from !== undefined && from !== x.link) twins.push(from);
            }
            // The extracts go into the document's own file first: nothing the note used to carry is lost when the note says less.
            for (const x of parts) {
                const made = await this.saveFile(x.part.name, x.part.id, run.meetingId, note.value.transcript, documentBody(x.part), x.part.link);
                if (!made.ok) return made;
                if (made.value !== undefined) x.part.file = made.value;
                // Without its own file there is nothing the note could name.
                else if (x.role) return err('meeting-docs-file-not-saved');
            }
            // A part about to be replaced keeps no earlier file: the one just written is its file.
            const replaced = new Set(parts.flatMap((x) => [x.part.id, ...(x.replaceId !== undefined ? [x.replaceId] : [])]));
            const earlier = await this.saveEarlier(note.value.text, run.meetingId, note.value.transcript, replaced);
            if (!earlier.ok) return earlier;
            const pictureAgendaFile = parts.find((x) => x.role === 'agenda')?.part.file;
            const agendaPath = pictureAgendaFile ?? named?.agenda?.picked.vaultPath;
            const documents = [...parts.flatMap((x) => (x.role === 'document' && x.part.file !== undefined ? [x.part.file] : [])),
                ...(named?.documents ?? []).flatMap((n) => (n.picked.vaultPath === undefined ? [] : [n.picked.vaultPath]))];
            const naming = agendaPath !== undefined || documents.length > 0;
            let edit: NamedEdit | undefined;
            const apply = (current: string): Result<string> => {
                // Cancel, closing or a new press may have come while the note was read.
                if (this.run !== run) return err('meeting-docs-run-ended');
                if (isMeetingNote(current)?.meetingId !== run.meetingId) return err('meeting-docs-not-meeting');
                // A block of an earlier version is made today's first, so the note never holds two kinds of part.
                const text0 = convertEarlier(current, earlier.value) ?? current;
                const said = reflectedLines(text0);
                let text = text0;
                for (const { part, replaceId } of parts) {
                    const next = addPart(text, renderPart(part, said), part.id, replaceId);
                    if (!next.ok) return next;
                    text = next.value;
                }
                listsAdded = 0;
                // Lists are compared with the note's actions: not into a note whose actions heading is unclear
                if (lists.length > 0) { const read = actionsOf(current); if (!read.ok) return err(read.error); }
                for (const [i, decision] of lists.entries()) {
                    const part = this.listPart(run, i, decision, current);
                    if (!part) continue;
                    const next = addTaskPart(text, renderTaskPart(part), part.id, decision.replaceId);
                    if (!next.ok) return next;
                    text = next.value;
                    listsAdded++;
                }
                if (naming) {
                    const next = withNames(text, agendaPath, documents, outdated);
                    if (!next.ok) return next;
                    const cleared = dropEarlierChecks(next.value, vault);
                    if (!cleared.ok) return cleared;
                    text = cleared.value;
                    edit = { before: current, after: text, agenda: agendaPath !== undefined, documents: documents.length > 0 };
                }
                return text === current && lists.length > 0 && parts.length === 0 && listsAdded === 0 ? err('meeting-tasks-nothing-ticked') : ok(text);
            };
            // The names first: a stop after them leaves the picture as not used, and names already on the invite are not added again
            const kept = invited.length > 0 ? this.d.keepInvited?.(run.meetingId, invited) ?? null : 0;
            if (kept === null) return err('meeting-invite-not-kept');
            const others = [...twins, ...[...lists0, ...empty, ...(run.lists?.files ?? [])].flatMap((f) => (f.picked.vaultPath === undefined ? [] : [f.picked.vaultPath]))];
            const written = await this.writeNote(run.notePath, note.value.text, (current) => { const next = apply(current); return next.ok && others.length > 0 ? ok(withOtherFiles(next.value, others)) : next; });
            if (!written.ok) return written;
            run.used = true;
            if (this.run === run) this.drop();
            return ok({ added: chosen.length, ...(lists0.length > 0 ? { invited: kept } : {}), ...(lists.length > 0 ? { lists: listsAdded } : {}), ...(edit ? { named: edit } : {}) });
        });
    }

    /** Files of the vault may be named: every one in the vault, so every computer finds the same one, and none kept out. */
    private mayName(files: readonly Named[]): Result<void> {
        if (!this.agendaWithMeeting()) return err('meeting-docs-run-ended');
        for (const n of files) {
            const path = n.picked.vaultPath;
            if (path === undefined) return err('meeting-docs-agenda-not-in-vault');
            if (pathExclusion(path, this.d.policy()) !== null) return err('meeting-docs-kept-out');
        }
        return ok(undefined);
    }

    /**
     * Makes a picture that is already in the note its agenda (`agendaId`), or none of them (`null`), from the text on file: the picture is
     * not needed and nothing is sent. Every other picture on file is named as a document. The window then makes the note again.
     */
    async changeRoles(notePath: string, agendaId: string | null): Promise<Result<NamedEdit>> {
        return guard(async () => {
            if (!this.d.enabled() || !this.agendaWithMeeting()) return err('meeting-docs-run-ended');
            const note = await this.readNote(notePath);
            if (!note.ok) return note;
            const pictures = await this.notePictures(note.value.text, note.value.meetingId);
            const chosen = agendaId === null ? undefined : pictures.find((p) => p.id === agendaId);
            if (agendaId !== null && !chosen) return err('meeting-docs-unreadable');
            let edit: NamedEdit | undefined;
            const written = await this.writeNote(notePath, note.value.text, (current) => {
                if (isMeetingNote(current)?.meetingId !== note.value.meetingId) return err('meeting-docs-not-meeting');
                const was = agendaPathOf(current);
                // An agenda that is one of these pictures is taken away; one the person named otherwise stays.
                const agenda = chosen ? chosen.path : pictures.some((p) => p.path === was) ? null : undefined;
                const documents = pictures.filter((p) => p !== chosen).map((p) => p.path);
                const named = withNames(current, agenda, documents);
                if (!named.ok) return named;
                let text = named.value;
                for (const [i, p] of pictures.entries()) {
                    const isAgenda = p === chosen;
                    const derived = [true, false].some((a) => p.own.title === pictureName('Screenshot', p.own.text, a, i + 1));
                    const name = isRawPictureName(p.own.title) || derived ? pictureName('Screenshot', p.own.text, isAgenda, i + 1) : p.own.title;
                    // A picture that was the agenda keeps its link only: one note shows one check.
                    text = relabelPart(text, p.id, documentLabel(name, 'image', 1), p.path === was && !isAgenda);
                }
                text = retitle(text);
                edit = { before: current, after: text, agenda: chosen !== undefined, documents: documents.length > 0 };
                return ok(text);
            });
            if (!written.ok) return written;
            return edit ? ok(edit) : err('meeting-docs-unreadable');
        });
    }

    /** Takes back an edit that named files, when the note could not be made again. A note that changed meanwhile is left as it is. */
    async undoNamed(notePath: string, edit: NamedEdit): Promise<Result<void>> {
        return guard(async () => this.writeNote(notePath, edit.after, (current) => (current === edit.after ? ok(edit.before) : err('meeting-docs-block-changed'))));
    }

    private async saveFile(name: string, id: string, meetingId: string, near: string, body: readonly string[], source?: string): Promise<Result<string | undefined>> {
        // Without the port the note would say less than it did and nothing would hold the rest: nothing is changed.
        if (!this.d.saveDocumentFile) return err('meeting-docs-file-not-saved');
        return this.d.saveDocumentFile(near, documentFileName(name, id), documentFileText(meetingId, id, cleanTitle(name), body, source));
    }

    /** The files of the documents that an earlier version of the block holds, by part id: written before the note says less. */
    private async saveEarlier(text: string, meetingId: string, near: string, skip: ReadonlySet<string> = new Set()): Promise<Result<Map<string, string>>> {
        const files = new Map<string, string>();
        for (const part of earlierParts(text) ?? []) {
            if (!part.legacy || skip.has(part.id)) continue;
            const made = await this.saveFile(part.name, part.id, meetingId, near, part.body, part.link);
            if (!made.ok) return made;
            if (made.value !== undefined) files.set(part.id, made.value);
        }
        return ok(files);
    }

    /**
     * Makes the block of an earlier version today's: each document's extracts go into its own file, the note keeps the agenda points that
     * were not covered and one link. Nothing is sent and a block the person changed by hand is left as it is. Called at a remake.
     */
    async upgradeNote(notePath: string): Promise<Result<{ converted: number }>> {
        return guard(async () => {
            if (!this.d.enabled() || !this.d.writable(notePath)) return ok({ converted: 0 });
            const text = await this.d.readText(notePath);
            const identity = text.ok && text.value !== null ? isMeetingNote(text.value) : null;
            if (!text.ok) return err(text.error);
            if (text.value === null) return err('meeting-docs-not-meeting');
            if (!identity) return ok({ converted: 0 });
            const parts = earlierParts(text.value);
            if (parts === null) return ok({ converted: 0 });
            const near = this.d.journalTranscript(identity.meetingId) ?? this.d.transcriptPaths(identity.meetingId)[0] ?? notePath;
            if (pathExclusion(near, this.d.policy()) !== null) return err('meeting-docs-kept-out');
            const files = await this.saveEarlier(text.value, identity.meetingId, near);
            if (!files.ok) return files;
            const written = await this.writeNote(notePath, text.value, (current) => ok(convertEarlier(current, files.value) ?? current));
            return written.ok ? ok({ converted: parts.length }) : written;
        });
    }

    /** An agenda is read with the meeting at its next remake, so it is only named here and nothing is sent. */
    agendaWithMeeting(): boolean { return this.d.functions?.() === true; }

    /**
     * Names the file as the note's agenda (`aio-agenda`), in one edit, and takes out an earlier agenda check of the same file. Nothing is
     * sent: the window then runs the remake, which reads the agenda with the meeting. The file must be in the vault, so every computer finds the same one.
     */
    async useAgenda(notePath: string, picked: PickedDocument, replaceId?: string): Promise<Result<void>> {
        const named = await this.nameWithMeeting(notePath, { agenda: { picked, ...(replaceId !== undefined ? { replaceId } : {}) }, documents: [] });
        return named.ok ? ok(undefined) : named;
    }

    /**
     * A file named with the meeting (the agenda or a document), read again at a remake. The keep-out rules are applied now, not when it was
     * named: its folder, and every word of its text, as for anything sent. `notes`: with the speaker notes of a deck.
     */
    async readNamed(vaultPath: string, notes: boolean, signal: AbortSignal, meetingId?: string): Promise<Result<ReadDocument>> {
        return guard(async () => {
            const picked = await this.readNamedFile(vaultPath, notes, signal, meetingId);
            return picked.ok ? ok(picked.value.doc) : picked;
        });
    }

    private async readNamedFile(vaultPath: string, notes: boolean, signal: AbortSignal, meetingId?: string): Promise<Result<PickedDocument>> {
        // A Markdown file the app keeps itself is read only when it is a picture's own file of that meeting; any other one is a document
        const text0 = /\.md$/i.test(vaultPath) ? await this.d.readText(vaultPath) : null;
        if (text0 && (!text0.ok || text0.value === null)) return err('meeting-docs-unreadable');
        if (text0?.ok && ownedByApp(text0.value ?? '')) {
            if (!this.d.enabled() || meetingId === undefined) return err('meeting-docs-unreadable');
            const read = await this.readPictureFile(vaultPath, meetingId);
            if (!read.ok) return read;
            const { own, raw } = read.value;
            return ok({ hash: await this.d.sha256(new TextEncoder().encode(raw)), name: own.title, vaultPath, doc: pictureDocument(own.text), options: { notes: false, hidden: false }, partId: own.id });
        }
        const picked = await this.read({ vaultPath }, { notes, hidden: false, signal });
        if (!picked.ok) return err(picked.error);
        const text = picked.value.doc.places.filter((p) => p.hidden !== true).flatMap((p) => [p.title, ...p.parts.map((x) => x.text)]).join('\n');
        // A leading line break: a document's own text is never read as frontmatter.
        if (exclusionReason(vaultPath, `\n${picked.value.name}\n${text}`, this.d.policy()) !== null) return err('meeting-docs-kept-out');
        return picked;
    }

    /**
     * The points of the agenda the note names, for the meeting's reading, with the read they came from (the file's whole checksum, its
     * name and its pages), so its part of the Agenda check is written only from these very bytes (`agendaFromMeeting`).
     */
    async readAgenda(vaultPath: string, signal: AbortSignal, meetingId?: string): Promise<Result<AgendaRead>> {
        return guard(async () => {
            const picked = await this.readNamedFile(vaultPath, false, signal, meetingId);
            if (!picked.ok) return err(picked.error);
            const points = agendaPointsOf(picked.value.doc);
            if (!points.ok) return points;
            const { name, hash, doc, partId } = picked.value;
            const text = partId === undefined ? '' : agendaText(doc);
            return ok({ points: points.value, source: { path: vaultPath, sha256: hash, name: partId === undefined ? name : pictureName(name, text, true, 1), pages: doc.counts.total, ...(partId !== undefined ? { partId } : {}) } });
        });
    }

    /**
     * The agenda the note names (`aio-agenda`), with what became of each point as the meeting's own reading said it, written as the agenda's
     * part of the Agenda check: the same part, file and rules as an agenda compared in this window (its id is the file's checksum, so it
     * takes the place of an earlier check of the same file). Called after the note was written, so the points that Decided and Still open
     * already say are left out. Nothing is sent. The file must still be the one the points were made from: a changed agenda writes nothing
     * (`meeting-agenda-changed`). The document's own file is written first; a part the person changed is never replaced.
     */
    async agendaFromMeeting(notePath: string, check: AgendaForCheck, signal: AbortSignal): Promise<Result<void>> {
        return guard(async () => {
            if (!this.d.enabled()) return ok(undefined);
            const note = await this.readNote(notePath);
            if (!note.ok) return note;
            const { source } = check;
            const picked = await this.readNamedFile(source.path, false, signal, note.value.meetingId);
            if (!picked.ok) return err(picked.error);
            if (picked.value.hash !== source.sha256) return err('meeting-agenda-changed');
            const own = picked.value.partId;
            const part: DocPart = {
                id: own ?? hex12(source.sha256), talk: note.value.talk, kind: picked.value.doc.kind, name: source.name, extracts: [],
                agenda: { points: [...check.points], leftOut: 0 },
                coverage: { compared: source.pages, total: source.pages, notRead: 0, hiddenLeftOut: 0 },
                // A picture's own file is what was read: it is linked, and never written over with the check.
                ...(own === undefined ? { link: source.path } : { file: source.path }),
            };
            if (own === undefined) {
                const made = await this.saveFile(source.name, part.id, note.value.meetingId, note.value.transcript, documentBody(part), source.path);
                if (!made.ok) return made;
                if (made.value !== undefined) part.file = made.value;
            }
            const earlier = await this.saveEarlier(note.value.text, note.value.meetingId, note.value.transcript, new Set([part.id]));
            if (!earlier.ok) return earlier;
            return this.writeNote(notePath, note.value.text, (current) => {
                if (isMeetingNote(current)?.meetingId !== note.value.meetingId) return err('meeting-docs-not-meeting');
                const text = convertEarlier(current, earlier.value) ?? current;
                return addPart(text, renderPart(part, reflectedLines(text)), part.id);
            });
        });
    }

    /** The files from outside the vault that will be named are copied into it, so every computer finds the same ones. */
    async bringIn(notePath: string, named: NamedFiles): Promise<Result<NamedFiles>> {
        return guard(async () => {
            const one = async (n: Named): Promise<Result<Named>> => {
                const { bytes, ...picked } = n.picked;
                if (picked.vaultPath !== undefined) return ok(n);
                if (!bytes || !this.d.bringIn || !this.d.enabled()) return err('meeting-docs-agenda-not-in-vault');
                const path = await this.d.bringIn(picked.name, bytes, notePath);
                if (!path.ok) return path;
                // Kept on the row's own file as well: a second press does not copy it again
                delete n.picked.bytes;
                n.picked.vaultPath = path.value;
                return ok(n);
            };
            const agenda = named.agenda ? await one(named.agenda) : null;
            if (agenda && !agenda.ok) return agenda;
            const documents: Named[] = [];
            for (const n of named.documents) { const r = await one(n); if (!r.ok) return r; documents.push(r.value); }
            return ok({ ...(agenda ? { agenda: agenda.value } : {}), documents });
        });
    }

    /** Whether a file is read with the meeting as context (a deck, a report) rather than compared here. */
    contextDocument(picked: PickedDocument): boolean {
        const kind = picked.doc.kind;
        return this.agendaWithMeeting() && CONTEXT_KINDS.includes(kind);
    }

    /**
     * Names the agenda (`aio-agenda`) and the documents (`aio-documents`, added to those named before) in the note, in one edit, and takes
     * out an earlier check of the same files. Nothing is sent: the window then runs the remake, which reads them with the meeting. Every file
     * must be in the vault, so every computer finds the same one.
     */
    async nameWithMeeting(notePath: string, named: NamedFiles): Promise<Result<NamedEdit>> {
        return guard(async () => {
            if (!this.d.enabled() || !this.agendaWithMeeting()) return err('meeting-docs-run-ended');
            const all = [...(named.agenda ? [named.agenda] : []), ...named.documents];
            const may = this.mayName(all);
            if (!may.ok) return may;
            const note = await this.d.readText(notePath);
            if (!note.ok || note.value === null || !isMeetingNote(note.value)) return err('meeting-docs-not-meeting');
            if (!this.d.writable(notePath)) return err('meeting-docs-kept-out');
            let edit: NamedEdit = { before: note.value, after: note.value, agenda: named.agenda !== undefined, documents: named.documents.length > 0 };
            const written = await this.writeNote(notePath, note.value, (current) => {
                if (!isMeetingNote(current)) return err('meeting-docs-not-meeting');
                const next = withNames(current, named.agenda?.picked.vaultPath, named.documents.flatMap((n) => (n.picked.vaultPath === undefined ? [] : [n.picked.vaultPath])));
                if (!next.ok) return next;
                const cleared = dropEarlierChecks(next.value, all);
                if (cleared.ok) edit = { ...edit, before: current, after: cleared.value };
                return cleared;
            });
            return written.ok ? ok(edit) : written;
        });
    }

    /** `list`: the part of a shared task list instead of a document's. */
    async remove(notePath: string, id: string, list = false): Promise<Result<void>> {
        return guard(async () => {
            const note = await this.d.readText(notePath);
            if (!note.ok || note.value === null) return err('meeting-docs-not-meeting');
            if (!isMeetingNote(note.value)) return err('meeting-docs-not-meeting');
            if (!this.d.writable(notePath)) return err('meeting-docs-kept-out');
            return this.writeNote(notePath, note.value, (current) => {
                if (!isMeetingNote(current)) return err('meeting-docs-not-meeting');
                if (list) return removeTaskPart(current, id);
                const file = partFileOf(current, id);
                const removed = removePart(current, id);
                return removed.ok && file !== null ? ok(unnamed(removed.value, file)) : removed;
            });
        });
    }

    /** One edit on the live text; a refusal of ours keeps its own code. */
    private async writeNote(path: string, baseline: string, apply: (current: string) => Result<string>): Promise<Result<void>> {
        let refusal: string | null = null;
        const edited = await this.d.edit(path, baseline, (current) => {
            const next = apply(current);
            refusal = next.ok ? null : next.error;
            return next;
        });
        return edited.ok ? edited : err(refusal ?? edited.error);
    }

    /** The meeting note and its transcript, as they are now. */
    private async readNote(path: string): Promise<Result<Note>> {
        const text = await this.d.readText(path);
        const identity = text.ok && text.value !== null ? isMeetingNote(text.value) : null;
        if (!text.ok || text.value === null || !identity) return err('meeting-docs-not-meeting');
        if (pathExclusion(path, this.d.policy()) !== null || !this.d.writable(path)) return err('meeting-docs-kept-out');
        const named = this.d.journalTranscript(identity.meetingId);
        const found = this.d.transcriptPaths(identity.meetingId);
        const transcript = named !== undefined && found.includes(named) ? named : found.length === 1 ? found[0] : undefined;
        if (transcript === undefined) return err('meeting-docs-no-transcript');
        if (pathExclusion(transcript, this.d.policy()) !== null) return err('meeting-docs-kept-out');
        const file = await this.d.readText(transcript);
        const parsed = file.ok && file.value !== null ? parseTranscriptFile(file.value) : null;
        if (!parsed || parsed.meetingId.toLowerCase() !== identity.meetingId || parsed.lines.length === 0) return err('meeting-docs-no-transcript');
        const lines = correctLines(parsed.lines, parseCorrections(this.d.corrections()).rules);
        const talk = hex12(await this.d.sha256(new TextEncoder().encode(JSON.stringify(passagesOf(lines).map((p) => [p.at, p.text])))));
        const note: Note = { path, text: text.value, meetingId: identity.meetingId, transcript, lines, talk };
        if (!this.d.taskLists?.()) return ok(note);
        // Who spoke matters for a list: the names the person confirmed, else those of the transcript itself.
        const spoken = spokenPassages(await this.d.namedLines?.(identity.meetingId, parsed.lines) ?? lines);
        const said = hex12(await this.d.sha256(new TextEncoder().encode(JSON.stringify(spoken.map((p) => [p.at, p.who, p.text])))));
        const actions = actionsOf(text.value);
        if (!actions.ok) return err(actions.error);
        return ok({ ...note, lists: { spoken, talk: said, actions: actions.value } });
    }
}

/**
 * The open actions of a note that can be named in it: those with an id of their own. `meeting-note-layout-unclear` for a note whose
 * actions heading is unclear: its actions are named in a reply that may be written back, so the person is told why, never shown none.
 */
export function actionsOf(note: string): Result<NoteAction[]> {
    const read = actionsForWrite(note, [], isMeetingNote(note)?.kind === 'voice');
    if (!read.ok) return err(read.error);
    const { lines, duplicateIds } = read.value;
    return ok(lines.flatMap((l) => (l.blockId === undefined || l.ticked || duplicateIds.has(l.blockId) ? [] : [{ blockId: l.blockId, text: l.text, owner: l.ownerKind === 'other' ? plainLine(l.heading).trim() : '', ...(l.due ? { due: l.due } : {}) }]))
        .map((a, i) => ({ id: `A${i + 1}`, ...a })));
}

/** All the text read from a picture of the run. */
const textOfPicture = (f: RunFile): string => (f.doc.kind === 'image' ? [...f.texts.values()].map((t) => t.text).join('\n') : '');

/** An agenda as it is compared here: a picture's is the topics found in its text, one line each. */
const agendaDocument = (f: RunFile): ReadDocument => (f.doc.kind === 'image'
    ? pictureDocument(pictureAgenda(textOfPicture(f)).topics.map((t) => `- ${t.topic}`).join('\n'))
    : f.doc);

/** A Markdown file with a property of the app's is one the app keeps: a transcript, a picture's text, a meeting. */
const ownedByApp = (text: string): boolean => Object.keys(readFrontmatterRecord(text) ?? {}).some((k) => k.startsWith('aio-') && k !== 'aio-later' && k !== FOR_MEETING_KEY);

/** The note with a file no longer named with the meeting. A list of documents the person wrote wrongly stays as it is. */
function unnamed(note: string, path: string): string {
    const next = agendaPathOf(note) === path ? withoutProperty(note, AGENDA_KEY) : note;
    const list = documentListOf(next);
    if (list === 'none' || list === 'invalid' || !list.includes(path)) return next;
    const rest = list.filter((p) => p !== path);
    return rest.length === 0 ? withoutProperty(next, DOCUMENTS_KEY) : withDocumentPaths(next, rest) ?? next;
}

/**
 * The note naming its agenda (`agenda`: a path, `null` for none, left out to keep what it names) and these documents besides those it
 * named before. The agenda is never also a document.
 */
function withNames(note: string, agenda: string | null | undefined, documents: readonly string[], outdated: readonly string[] = []): Result<string> {
    let next: string | null = agenda === undefined ? note : agenda === null ? withoutProperty(note, AGENDA_KEY) : withAgendaPath(note, agenda);
    if (next === null) return err('meeting-docs-agenda-not-in-vault');
    const list = documentListOf(next);
    // A list that is wrong is the person's to fix: it is never rewritten, so no file they named is dropped.
    if (list === 'invalid') return documents.length > 0 ? err('meeting-documents-list-invalid') : ok(next);
    const listed = list === 'none' ? [] : list;
    const before = listed.filter((p) => !outdated.includes(p));
    // The file that is the agenda once this edit is made, newly or from before, is not listed as a document, however it came.
    const isAgendaNow = agendaPathOf(next);
    const combined = [...new Set([...before, ...documents])].filter((p) => p !== isAgendaNow);
    if (combined.length > MAX_MEETING_DOCUMENTS) return err('meeting-documents-too-many');
    if (combined.join('\n') === listed.join('\n')) return ok(next);
    next = combined.length === 0 ? withoutProperty(next, DOCUMENTS_KEY) : withDocumentPaths(next, combined);
    return next === null ? err('meeting-docs-agenda-not-in-vault') : ok(next);
}

/**
 * The note without an earlier check of these very files (a part's id is its content's hash, never one of another file with the same
 * name), in the edit that names them. One the person changed stays, as a remove would leave it.
 */
function dropEarlierChecks(note: string, files: readonly Named[]): Result<string> {
    let next = note;
    for (const id of files.flatMap((n) => (n.replaceId === undefined || n.replaceId !== hex12(n.picked.hash) ? [] : [n.replaceId]))) {
        const block = findBlock(next.split(/\r?\n/));
        const part = block.state === 'ok' ? block.parts.find((x) => x.id === id) : undefined;
        if (part === undefined || part.changed) continue;
        const removed = removePart(next, id);
        if (!removed.ok) return removed;
        next = removed.value;
    }
    return ok(next);
}

/** What a press with this plan would send; shared task lists are added by the caller. */
function previewOf(recipient: Recipient, files: readonly RunFile[], plan: LinkPlan, pictureRequests: number): Preview {
    const agendas = files.filter((f) => f.agenda && !f.readOnly).length;
    // The parts of the talk are the same objects for every file; an agenda takes the whole talk in one.
    const talkParts = Math.max(new Set(plan.requests.map((r) => r.passages)).size, Math.min(agendas, 1));
    return {
        recipient,
        files: files.map((f, i) => ({ name: f.picked.name, places: f.doc.counts.total, compared: plan.compared[i] ?? 0, pictures: f.doc.pictures.length, rows: rowsOf(f.doc), keptOut: f.keptOut, ...(f.agenda ? { agenda: true as const } : {}), ...(f.readOnly ? { readOnly: true as const } : {}) })),
        requests: pictureRequests + plan.requests.length + agendas,
        transcriptSends: plan.requests.length + agendas,
        steps: { pictures: pictureRequests, compare: plan.requests.length, agenda: agendas },
        talkParts,
    };
}

const agendaPrompt = (passages: readonly Passage[], doc: ReadDocument): string => buildAgendaPrompt(talkData(passages), agendaData(agendaText(doc)));

/** The link requests of the documents, and one request for each agenda, which takes the whole talk. */
function planFiles(input: { passages: readonly Passage[]; files: readonly RunFile[]; providerChars: number; picturesPerRequest: number }): ReturnType<typeof planRequests> {
    const documents = input.files.map((f, i) => ({ f, i })).filter((x) => !x.f.agenda && !x.f.readOnly);
    const agendas = input.files.map((f, i) => ({ f, i })).filter((x) => x.f.agenda && !x.f.readOnly);
    const none = { ok: true as const, value: { requests: [], compared: [], pictureRequests: 0, total: 0 } };
    const plan = documents.length === 0 ? none
        : planRequests({ passages: input.passages, files: documents.map((x) => x.f.doc), providerChars: input.providerChars, picturesPerRequest: input.picturesPerRequest });
    // `planRequests` counts the documents only; the caller counts all files.
    if (!plan.ok) return { ...plan, file: documents[plan.file]?.i ?? plan.file };
    // Numbered over all files again, also when a file that is only read stands between them.
    const compared = input.files.map(() => 0);
    plan.value.compared.forEach((n, i) => { compared[documents[i].i] = n; });
    const all = { ...plan.value, requests: plan.value.requests.map((r) => ({ ...r, file: documents[r.file].i })), compared };
    if (agendas.length === 0) return { ok: true, value: all };
    const limit = Math.min(MAX_AGENDA_REQUEST_CHARS, input.providerChars);
    const total = plan.value.total + agendas.length;
    const tooLong = agendas.find((a) => agendaPrompt(input.passages, agendaDocument(a.f)).length > limit);
    if (tooLong || total > MAX_REQUESTS_PER_RUN || input.passages.length === 0) return { ok: false, error: 'meeting-docs-too-much', file: (tooLong ?? agendas[0]).i };
    return { ok: true, value: { ...all, total } };
}

const rowsOf = (doc: ReadDocument): number => (doc.kind === 'xlsx' ? doc.places.reduce((n, p) => n + p.parts.length, 0) : 0);

/** The same for extracts and an agenda: a picture that was not sent was not read. */
function coverageOf(f: RunFile, compared: number): Coverage {
    const { counts, kind } = f.doc;
    return {
        compared, total: counts.total, notRead: counts.unread + f.unread.size, hiddenLeftOut: f.picked.options.hidden ? 0 : counts.hidden,
        ...(kind === 'xlsx' ? { sheets: sheetCoverageOf(f) } : {}),
    };
}

function sheetCoverageOf(f: RunFile): SheetCoverage {
    // From the file as it was read, not from what is sent: a sheet whose rows were all taken out keeps what was not read of it.
    const skip = new Set(f.skipSheets ?? []);
    const sum = (of: (s: SheetFacts) => number): number => f.picked.doc.places.reduce((n, p) => n + (p.sheet && !skip.has(p.n) ? of(p.sheet) : 0), 0);
    return {
        rowsNotRead: sum((s) => s.rowsNotRead), columnsNotRead: sum((s) => s.columnsNotRead), sheetsNotRead: f.doc.counts.sheetsNotRead ?? 0,
        unreadCells: sum((s) => s.unreadCells), shortenedCells: sum((s) => s.shortenedCells), mergesNotRead: sum((s) => s.mergesNotRead),
    };
}

async function guard<T>(work: () => Promise<Result<T>>): Promise<Result<T>> {
    try {
        return await work();
    } catch (error) {
        // The message only: no document or transcript text.
        logger.warn('MeetingDocs', `Unexpected failure: ${error instanceof Error ? error.message : 'unknown'}`);
        return err('meeting-docs-unreadable');
    }
}

/** Whether a path lies in one of the inbox folders (for the suggestions). */
export const inAnyFolder = (path: string, folders: readonly string[]): boolean =>
    folders.map(normalisePath).some((f) => f !== '' && isInsideOrEqual(normalisePath(path), f));
