/**
 * Slides and documents as meeting context: the window's one collaborator. Read -> press -> pictures -> links -> choose -> one
 * note edit. A run is made by the press and by nothing else; before every request it is checked afresh that the request may still
 * go out; only the last step writes. Nothing here rejects past its `Result`.
 */
import { err, ok, type Result } from '../../../core/result';
import { logger } from '../../../utils/logger';
import { isInsideOrEqual, normalisePath } from '../../../core/protectedPaths';
import { pathExclusion } from '../../captureInbox/capturePolicy';
import { exclusionReason, type SweepPolicy } from '../../inboxSweep/sweepGuard';
import type { ContentPart } from '../../adapters/types';
import type { LLMCallResult } from '../../llmFacade';
import { sameRecipient, type Recipient } from '../meetingConsent';
import { isMeetingNote } from '../meetingClaim';
import { parseTranscriptFile, type TranscriptLine } from '../transcriptFile';
import { correctLines, parseCorrections } from '../transcriptCorrections';
import {
    addPart, findBlock, removePart, renderPart, type DocPart, type Extract, type ExtractLine, type FoundPart, type SheetCoverage,
} from './documentBlock';
import { documentKindOf, readDocument, type ReaderPorts } from './documentReader';
import { suggestDocuments, type DocumentSources, type SourceFile, type SuggestionCandidate } from './documentSources';
import {
    parsePictureAnswer, pictureBudget, pictureRequest, preparePicture, type PictureImage, type PicturePreparePort, type PictureText, type PreparedPicture,
} from './documentPictures';
import {
    combineLinks, LINK_ANSWER_TOKENS, linkPrompt, parseLinkAnswer, passagesOf, planRequests, renderPlace, ROW_LINK_ANSWER_TOKENS, type Link, type LinkPlan, type Passage,
} from './documentLinks';
import type { PictureData, ReadDocument, ReadOptions, SheetFacts } from './documentTypes';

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
}

export interface ExistingSource { id: string; name: string; talk: string; changed: boolean }
export interface Opened {
    sources: ExistingSource[];
    recipient: Recipient;
    passages: number;
    suggestions: SuggestionCandidate[];
    /** The provider can read pictures. */
    pictures: boolean;
    /** Keep-out words are set, which a picture cannot be checked against before it is sent. */
    keepOutWords: boolean;
}
export interface PickedDocument {
    /** The whole sha256 of the file. */
    hash: string;
    name: string;
    vaultPath?: string;
    doc: ReadDocument;
    options: { notes: boolean; hidden: boolean };
}
export interface Chosen {
    picked: PickedDocument;
    pictures: boolean;
    /** Numbers of the sheets the person unticked. */
    skipSheets?: readonly number[];
}
export interface Preview {
    recipient: Recipient;
    files: Array<{ name: string; places: number; compared: number; pictures: number; rows: number; keptOut: number }>;
    /** All requests of the run, and how often the transcript goes out. */
    requests: number;
    transcriptSends: number;
}
/** Opaque: the service keeps the one that is valid. */
export interface ComparisonRun { readonly preview: Preview }
export interface Progress { done: number; total: number }
/** A pasted picture, held in memory. */
export interface Pasted { name: string; bytes: Uint8Array }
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
}

interface Note { path: string; text: string; meetingId: string; transcript: string; lines: TranscriptLine[]; talk: string }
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
    used: boolean;
}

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
                sources: block.state === 'ok' ? block.parts.map((p: FoundPart) => ({ id: p.id, name: p.name, talk: p.talk, changed: p.changed })) : [],
                recipient: this.d.recipient(),
                passages: passagesOf(note.value.lines).length,
                suggestions: recorded === null ? [] : suggestDocuments(files.filter((f) => pathExclusion(f.path, this.d.policy()) === null), recorded, claimed),
                pictures: this.d.canReadImages(),
                keepOutWords: this.d.policy().excludedTerms.length > 0,
            });
        });
    }

    async read(pick: DocumentPick, options: ReadOptions): Promise<Result<PickedDocument>> {
        return guard(async () => {
            const signal = options.signal ?? new AbortController().signal;
            const file: Result<SourceFile> = 'pasted' in pick ? this.d.sources.fromBytes(pick.pasted.name, pick.pasted.bytes)
                : 'vaultPath' in pick ? await this.d.sources.fromVault(pick.vaultPath, signal) : await this.d.sources.fromDisk(pick.diskPath, signal);
            if (!file.ok) return file;
            if (!documentKindOf(file.value.name)) return err('meeting-docs-protected-file');
            const hash = await this.d.sha256(file.value.bytes);
            const read = await readDocument(file.value.name, file.value.bytes, { ...options, signal }, this.d.reader);
            if (!read.ok) return read;
            return ok({
                hash, name: file.value.name, doc: read.value, options: { notes: options.notes, hidden: options.hidden },
                ...(file.value.vaultPath !== undefined ? { vaultPath: file.value.vaultPath } : {}),
            });
        });
    }

    /** What a press would send. Plans every request and sends nothing. */
    preview(chosen: readonly Chosen[]): Result<Preview> {
        const built = this.build(chosen);
        return built.ok ? ok(built.value.preview) : built;
    }

    private build(chosen: readonly Chosen[]): Result<{ preview: Preview; files: RunFile[]; plan: LinkPlan; passages: Passage[]; batches: Run['pictureBatches']; recipient: Recipient }> {
        const note = this.note;
        if (!note || chosen.length === 0) return err('meeting-docs-run-ended');
        const vision = this.d.canReadImages();
        if (!vision && chosen.some((c) => c.picked.doc.kind === 'image')) return err('meeting-docs-picture-needs-vision');
        const files: RunFile[] = chosen.map((c) => {
            // A screenshot is nothing but its picture, so there is nothing to leave out.
            const use = c.picked.doc.kind === 'image' || (c.pictures && vision);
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
        const plan = planRequests({ passages, files: files.map((f) => f.doc), providerChars: this.d.providerChars(), picturesPerRequest: perRequest });
        if (!plan.ok) return err(plan.error);
        const batches: Run['pictureBatches'] = [];
        for (const [file, f] of files.entries()) {
            for (let i = 0; i < f.doc.pictures.length; i += perRequest) batches.push({ file, pictures: f.doc.pictures.slice(i, i + perRequest) });
        }
        const recipient = this.d.recipient();
        const preview: Preview = {
            recipient,
            files: files.map((f, i) => ({ name: f.picked.name, places: f.doc.counts.total, compared: plan.value.compared[i], pictures: f.doc.pictures.length, rows: rowsOf(f.doc), keptOut: f.keptOut })),
            requests: batches.length + plan.value.requests.length,
            transcriptSends: plan.value.requests.length,
        };
        return ok({ preview, files, plan: plan.value, passages, batches, recipient });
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
            plan: built.value.plan, files: built.value.files, pictureBatches: built.value.batches, picturesDone: 0, answers: new Map(), links: null, used: false,
        };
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
        return this.run === run ? ok(undefined) : err('meeting-docs-run-ended');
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
                    const answer = await this.d.askPictures(pictureRequest(prepared), maxTokens);
                    if (this.live(handle) !== run || signal.aborted) return err('meeting-docs-cancelled');
                    if (!answer.success && !answer.truncated) return err('meeting-docs-pictures-failed');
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
                const answer = await this.d.askText(linkPrompt(request, file.doc, file.texts), request.parts ? Math.min(ROW_LINK_ANSWER_TOKENS, this.d.outputLimit()) : LINK_ANSWER_TOKENS, signal);
                if (this.live(handle) !== run || signal.aborted) return err('meeting-docs-cancelled');
                // A cut-off list of links may look valid and still be missing some.
                if (!answer.success || answer.truncated) return err('meeting-docs-find-failed');
                const links = parseLinkAnswer(answer.content ?? '', request, file.doc, file.texts);
                if (!links.ok) return links;
                run.answers.set(i, links.value);
                onProgress({ done: run.pictureBatches.length + run.answers.size, total: run.handle.preview.requests });
            }
            run.links = this.foundLinks(run);
            const noText = run.files.filter((f) => f.doc.kind === 'image' && f.doc.places.every((p) => renderPlace(p, f.texts) === '')).map((f) => f.picked.name);
            return ok({ links: run.links, compared: run.plan.compared, noText });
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
            id: hex12(picked.hash), talk: run.talk, kind: doc.kind, name: picked.name, extracts,
            ...(picked.vaultPath !== undefined ? { link: picked.vaultPath } : {}),
            ...(doc.unnamedSections ? { unnamedSections: true as const } : {}),
            coverage: {
                on: this.d.today(), compared: run.plan.compared[file], total: doc.counts.total, picturesRead: f.texts.size,
                notRead: doc.counts.unread + f.unread.size,
                hiddenLeftOut: picked.options.hidden ? 0 : doc.counts.hidden, notesLeftOut: doc.hasNotes && !picked.options.notes,
                ...(doc.kind === 'xlsx' ? { sheets: sheetCoverageOf(f) } : {}),
            },
        };
    }

    /**
     * Writes the ticked links, one part per file, in one edit. `replace` names, per file number, an earlier part to take the place of.
     * The run is used up only when the edit has succeeded.
     */
    async add(handle: ComparisonRun, chosen: readonly number[], replace: Readonly<Record<number, string>> = {}): Promise<Result<{ added: number }>> {
        return guard(async () => {
            const run = this.live(handle);
            if (!run || !run.links || chosen.length === 0) return err('meeting-docs-run-ended');
            const links = chosen.map((id) => run.links?.[id]);
            if (links.some((l) => l === undefined) || new Set(chosen).size !== chosen.length) return err('meeting-docs-run-ended');
            if (!this.d.enabled()) return err('meeting-docs-run-ended');
            const note = await this.readNote(run.notePath);
            if (!note.ok) return note;
            if (note.value.meetingId !== run.meetingId) return err('meeting-docs-not-meeting');
            if (note.value.talk !== run.talk) return err('meeting-docs-transcript-changed');
            if (!this.d.writable(run.notePath)) return err('meeting-docs-kept-out');
            const parts = run.files.flatMap((_, file) => {
                const own = (links as FoundLink[]).filter((l) => l.file === file);
                return own.length === 0 ? [] : [{ part: this.partFor(run, file, own), replaceId: replace[file] }];
            });
            const apply = (current: string): Result<string> => {
                // Cancel, closing or a new press may have come while the note was read.
                if (this.run !== run) return err('meeting-docs-run-ended');
                if (isMeetingNote(current)?.meetingId !== run.meetingId) return err('meeting-docs-not-meeting');
                let text = current;
                for (const { part, replaceId } of parts) {
                    const next = addPart(text, renderPart(part), part.id, replaceId);
                    if (!next.ok) return next;
                    text = next.value;
                }
                return ok(text);
            };
            const written = await this.writeNote(run.notePath, note.value.text, apply);
            if (!written.ok) return written;
            run.used = true;
            if (this.run === run) this.drop();
            return ok({ added: chosen.length });
        });
    }

    async remove(notePath: string, id: string): Promise<Result<void>> {
        return guard(async () => {
            const note = await this.d.readText(notePath);
            if (!note.ok || note.value === null) return err('meeting-docs-not-meeting');
            if (!isMeetingNote(note.value)) return err('meeting-docs-not-meeting');
            if (!this.d.writable(notePath)) return err('meeting-docs-kept-out');
            return this.writeNote(notePath, note.value, (current) => (isMeetingNote(current) ? removePart(current, id) : err('meeting-docs-not-meeting')));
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
        return ok({ path, text: text.value, meetingId: identity.meetingId, transcript, lines, talk });
    }
}

const rowsOf = (doc: ReadDocument): number => (doc.kind === 'xlsx' ? doc.places.reduce((n, p) => n + p.parts.length, 0) : 0);

function sheetCoverageOf(f: RunFile): SheetCoverage {
    // From the file as it was read, not from what is sent: a sheet whose rows were all taken out keeps its omissions.
    const skip = new Set(f.skipSheets ?? []);
    const sum = (of: (s: SheetFacts) => number): number => f.picked.doc.places.reduce((n, p) => n + (p.sheet && !skip.has(p.n) ? of(p.sheet) : 0), 0);
    return {
        rows: rowsOf(f.doc), rowsNotRead: sum((s) => s.rowsNotRead), columnsNotRead: sum((s) => s.columnsNotRead), sheetsNotRead: f.doc.counts.sheetsNotRead ?? 0,
        unreadCells: sum((s) => s.unreadCells), shortenedCells: sum((s) => s.shortenedCells), mergesNotRead: sum((s) => s.mergesNotRead), hiddenSheets: f.doc.counts.hidden,
        hiddenRows: sum((s) => s.hiddenRows), hiddenColumns: sum((s) => s.hiddenColumns), sheetsNotChosen: f.sheetsNotChosen, keptOut: f.keptOut,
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
