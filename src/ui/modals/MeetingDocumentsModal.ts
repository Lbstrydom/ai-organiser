/**
 * "Add documents to this meeting": choose files, see what would be sent and to whom, press, tick the links found, add. It holds only
 * what is on screen; every rule, check and write is in `MeetingDocumentsService`. Closing the window drops the run.
 */
import { App, Modal, Notice, Platform, TFile } from 'obsidian';
import { err, ok, type Result } from '../../core/result';
import { NAMES_WAITING } from '../../services/meetingPipeline/processingJournal';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { plural } from '../../utils/plural';
import { AGENDA_STATES, lineLabel, placeWord } from '../../services/meetingPipeline/meetingDocs/documentBlock';
import { MAX_REQUESTS_PER_RUN } from '../../services/meetingPipeline/meetingDocs/documentLinks';
import { MAX_DOCUMENT_BYTES, MAX_PASTED_PICTURE_BYTES, parseGoogleLink, PICTURE_EXTENSIONS, type GoogleDocument } from '../../services/meetingPipeline/meetingDocs/documentSources';
import type {
    Added, Chosen, ComparisonRun, DocumentPick, FoundLink, FoundLinks, ListOptions, MeetingDocumentsService, Opened, PickedDocument, Preview,
    Named, NamedEdit, NamedFiles, Progress, ReadPicture,
} from '../../services/meetingPipeline/meetingDocs/meetingDocumentsService';
import { meetingDocuments } from '../../services/meetingPipeline/meetingDocs/meetingDocumentsPorts';
import { formatClock } from '../../services/meetingPipeline/transcriptFile';
import { filesNotUsed } from '../../services/meetingPipeline/join/meetingFiles';
import { leaveFilesOut, noteUsed } from '../../services/meetingPipeline/join/meetingFiles';
import { isWrittenPage, sketchStart } from '../../services/sketch/sketchPage';
import { noteJoiner } from '../../services/meetingPipeline/join/joinPorts';
import type { Joined } from '../../services/meetingPipeline/join/joinNote';
import { isMeetingNote } from '../../services/meetingPipeline/meetingClaim';
import { recipientName } from '../../services/meetingPipeline/meetingEgress';
import { TEXT_EXTENSIONS } from '../../services/meetingPipeline/meetingDocs/textReader';
import { JoinSection } from '../components/JoinSection';
import { joinedSays, undoneSays } from '../components/joinWords';
import { listen } from '../utils/domUtils';
import { logger } from '../../utils/logger';
import { openVaultFilePicker, tryNativeFilePicker } from '../utils/filePickers';
import { drawListOptions, drawListResult, ListChoices, type PanelTools } from '../components/TaskListPanel';
import type { ListStep } from '../../services/meetingPipeline/meetingDocs/taskListRun';
import { nameContainer } from '../utils/domUtils';
import { pad2 } from '../../utils/smallHelpers';

export const SLOW_FILE_MS = 60_000;
const EXTENSIONS = ['pptx', 'docx', 'pdf', 'xlsx', 'gslides', 'gdoc', 'ppt', 'doc', ...TEXT_EXTENSIONS, ...PICTURE_EXTENSIONS];

type Pick = DocumentPick;
const keyOf = (pick: Pick): string => ('vaultPath' in pick ? pick.vaultPath : 'diskPath' in pick ? pick.diskPath : pick.pasted.name);
const PASTED_TYPES: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** A file from the clipboard or a drop, read when its turn comes. */
interface Incoming { type: string; /** A file with a name of its own that is no picture */ name?: string; /** Known before reading for a file; a larger one is never read. */ size?: number; read: () => Promise<Uint8Array> }
const incoming = (file: File): Incoming => ({ type: file.type, size: file.size, read: async () => new Uint8Array(await file.arrayBuffer()), ...(file.type in PASTED_TYPES || file.name === '' ? {} : { name: file.name }) });
const DATA_PICTURE = /<img\b[^>]*?\bsrc\s*=\s*["']data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)["']/gi;

/** At most this many pictures are taken from one copied text, and none larger than this (in its encoded form, about 30 MB). */
export const MAX_PICTURES_IN_TEXT = 20;
const MAX_PICTURE_CHARS = 40_000_000;

/**
 * The pictures inside copied text (a chat, a page, a slide), when the copy carries them in itself. A picture that is only a web
 * address is not fetched: it may need a sign-in, and nothing is sent anywhere from a paste. Each is decoded only when its turn
 * comes; one too large, or past the count, is not taken (`skipped` says how many).
 */
export function picturesInHtml(html: string): { pictures: Incoming[]; skipped: number } {
    const pictures: Incoming[] = [];
    let skipped = 0;
    for (const m of html.matchAll(DATA_PICTURE)) {
        const encoded = m[2];
        if (pictures.length >= MAX_PICTURES_IN_TEXT || encoded.length > MAX_PICTURE_CHARS) { skipped++; continue; }
        pictures.push({
            type: m[1].toLowerCase(),
            read: () => {
                try { const raw = atob(encoded.replace(/\s+/g, '')); return Promise.resolve(Uint8Array.from(raw, (c) => c.charCodeAt(0))); } catch { return Promise.reject(new Error('The picture in the copied text could not be decoded')); }
            },
        });
    }
    return { pictures, skipped };
}

/** Where typing goes: a paste there keeps its text, and only a picture alone is taken from it. */
function isEditable(target: EventTarget | null): boolean {
    const el = target as { tagName?: string; isContentEditable?: boolean } | null;
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable === true);
}

/** `Screenshot 2026-12-16 14.32.05.png`, the local time of the paste. */
export function pastedName(at: Date, ext: string, taken: ReadonlySet<string>): string {
    const stem = `Screenshot ${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ${pad2(at.getHours())}.${pad2(at.getMinutes())}.${pad2(at.getSeconds())}`;
    let name = `${stem}.${ext}`;
    for (let n = 2; taken.has(name); n++) name = `${stem} (${n}).${ext}`;
    return name;
}
interface Row {
    pick: Pick;
    name: string;
    options: { notes: boolean; hidden: boolean };
    pictures: boolean;
    replace: boolean;
    /** Sheets of a spreadsheet the person unticked. */
    skipSheets: Set<number>;
    /** Set once the file was read and shared task lists are on. */
    list?: { on: boolean; options: ListOptions };
    picked?: PickedDocument;
    /** The last good reading, kept on screen (and its ticks with the focus) while the file is read again. */
    shown?: PickedDocument;
    error?: string;
    /** What the person said the file is; not set: its name, or the text read from a picture, decides. */
    what?: 'agenda' | 'document' | 'attendees' | 'own';
    /** A page written by hand: its words as the person has them now, and whether they are used. Not set: as they were read, and used. */
    words?: string;
    leaveOut?: true;
    /** The text read from this picture reads like an agenda. */
    detected?: boolean;
}

const kindOfRow = (row: Row): PickedDocument['doc']['kind'] | undefined => (row.picked ?? row.shown)?.doc.kind;
/** A spreadsheet and a shared task list are never the agenda. */
function canBeAgenda(row: Row): boolean {
    const kind = kindOfRow(row);
    return kind !== undefined && kind !== 'xlsx' && !row.list?.on;
}
type Phase = 'opening' | 'choose' | 'pictures' | 'sorting' | 'comparing' | 'pictures-failed' | 'find-failed' | 'lists' | 'lists-approve' | 'lists-failed' | 'found' | 'done';
/** The note being made again after files were named with the meeting. */
type Remake = 'running' | 'done' | 'names' | { problem: string } | { failed: string; undone: boolean };

export interface MeetingDocumentsOptions {
    /** An inbox note the person just said belongs to this meeting: it is joined on opening */
    placeholder?: string;
    /** The person pressed a button that named this recipient: what is there is used at once, unless something needs their eye first */
    start?: string;
    /** The way to the call's transcript, where this meeting can take one */
    transcript?: () => void;
    /** The window closed: what the caller shows may be out of date */
    closed?: () => void;
}

export class MeetingDocumentsModal extends Modal {
    private readonly cleanups: Array<() => void> = [];
    private parts: Array<() => void> = [];
    private rows: Row[] = [];
    private opened: Opened | null = null;
    private phase: Phase = 'opening';
    private error: string | null = null;
    private reading: AbortController | null = null;
    private slow = false;
    private slowTimer: number | null = null;
    private removing = false;
    private adding = false;
    private readingRow: Row | null = null;
    private running: AbortController | null = null;
    private run: ComparisonRun | null = null;
    private progress = { done: 0, total: 0 };
    private listStep: ListStep = { kind: 'find', done: 0, total: 0 };
    private detailsOpen = false;
    private links: FoundLink[] = [];
    private agendas: NonNullable<FoundLinks['agendas']> = [];
    private agendasOff = new Set<number>();
    private unticked = new Set<number>();
    private compared: number[] = [];
    private added = 0;
    private lists: ListChoices[] = [];
    private listsAdded = 0;
    private agendaAdded = false;
    /** The edit that named files with the meeting; the remake then reads them. Taken back when the note cannot be made again. */
    private named: NamedEdit | null = null;
    /** The rows of the run's files, in the run's order. */
    private runRows: Row[] = [];
    /** Which picture already in the note the person made the agenda (`null`: none of them); not set: nothing changed. */
    private noteAgenda: string | null | undefined;
    /** Saving the agenda or remaking the note: Send waits */
    private sending = false;
    private remake: Remake | null = null;
    /** Requests a press would send now: the ones that are missing. */
    private more = { found: 0, extra: 0 };
    private noText: string[] = [];
    /** Pasted pictures named and not yet read; they are read one paste after another, so they keep their order. */
    private readonly pasting = new Set<string>();
    private pasteQueue: Promise<void> = Promise.resolve();
    /** Small pictures of what was pasted, by name; let go when the picture is removed or the window closes. */
    private readonly thumbs = new Map<string, string>();
    private link = '';
    private google: GoogleDocument | null = null;
    private closed = false;
    /** The note that joined on opening, and what taking it back said */
    private joined: Joined | null = null;
    private joinNotice: string | null = null;
    /** The press that named the recipient is spent */
    private started = false;
    private auto = false;
    private invited: number | null = null;
    /** Handwritten pages this window put into My notes, and the tasks found on them */
    /** Handwritten pages dealt with, by path: left out, or the number of tasks that came with them. A second try counts none twice. */
    private readonly pagesDone = new Map<string, 'left' | number>();
    private get pagesLeft(): number { return [...this.pagesDone.values()].filter((v) => v === 'left').length; }
    private get pagesUsed(): number { return this.pagesDone.size - this.pagesLeft; }
    private get pageTasks(): number { return [...this.pagesDone.values()].reduce<number>((n, v) => n + (v === 'left' ? 0 : v), 0); }
    private readonly suggestions: JoinSection;
    private body!: HTMLElement;
    private live!: HTMLElement;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly service: MeetingDocumentsService, private readonly notePath: string, private readonly options: MeetingDocumentsOptions = {}) {
        super(app);
        this.suggestions = new JoinSection(plugin, () => { if (this.phase === 'choose') this.render(); }, (path) => { void this.join(path).then(() => (this.closed ? undefined : this.load())); });
    }

    private get t(): AIOrganiserPlugin['t']['meetingDocs'] { return this.plugin.t.meetingDocs; }
    private say(code: string): string { return formatGuidance(describeError(this.plugin.t, code)); }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-meeting-docs');
        this.setTitle(this.t.title);
        this.live = this.contentEl.createDiv({ cls: 'ai-organiser-plaud-status', attr: { 'aria-live': 'polite', role: 'status' } });
        this.body = this.contentEl.createDiv();
        this.cleanups.push(listen(this.modalEl.ownerDocument, 'paste', (e) => { this.paste(e); }));
        // A drop beside the marked area counts as well
        this.cleanups.push(listen(this.modalEl, 'dragover', (e) => e.preventDefault()));
        this.cleanups.push(listen(this.modalEl, 'drop', (e) => this.drop(e)));
        this.render();
        void (async () => {
            if (this.options.placeholder !== undefined) await this.join(this.options.placeholder);
            if (!this.closed) await this.load();
        })();
    }

    // ---- the note that joins -----------------------------------------------------------------------------------------------------

    private async join(path: string): Promise<void> {
        const runtime = this.plugin.plaudImport;
        const done: Result<Joined> = runtime ? await noteJoiner(this.plugin, runtime).join(this.notePath, path) : err('meeting-docs-run-ended');
        if (done.ok) { this.joined = done.value; this.joinNotice = null; } else { this.started = true; this.joinNotice = this.say(done.error); }
    }

    private async undoJoin(): Promise<void> {
        const runtime = this.plugin.plaudImport;
        const joined = this.joined;
        if (!joined || !runtime || this.sending || this.adding || this.remake === 'running') return;
        this.sending = true;
        const back = await noteJoiner(this.plugin, runtime).undo(joined);
        this.sending = false;
        if (this.closed) return;
        this.joinNotice = !back.ok ? this.say(back.error) : undoneSays(this.plugin.t, back.value);
        if (back.ok) {
            this.joined = null;
            this.started = true;
            // Files of the vault are listed again where they are still unused; what the person brought in here stands nowhere else
            this.rows = this.phase === 'choose' ? this.rows.filter((r) => !('vaultPath' in r.pick)) : [];
            this.named = null;
            this.remake = null;
            await this.load();
        } else this.render();
    }

    private drawJoined(el: HTMLElement): void {
        const t = this.plugin.t.meetingJoin;
        const j = this.joined;
        if (this.joinNotice !== null) el.createEl('p', { text: this.joinNotice, attr: { role: 'status' } });
        if (!j) return;
        const row = el.createDiv({ cls: 'ai-organiser-meeting-docs-line', attr: { role: 'status' } });
        row.createSpan({ text: joinedSays(this.plugin.t, j, this.opened?.waits === true).join(' ') });
        this.button(row, t.undo, 'undo-join', () => { void this.undoJoin(); }).disabled = this.sending || this.remake === 'running';
    }

    /**
     * Ctrl+V with pictures on the clipboard: screenshots, or the pictures inside a copy of a chat, a page or a slide. In a field you
     * type in, a copy that also has text is left to the field, so its text is pasted as always.
     */
    private paste(event: ClipboardEvent): void {
        if (this.closed || this.phase !== 'choose' || !this.opened) return;
        const data = event.clipboardData;
        // Some clipboards (and older platforms) offer items without getData.
        const textOf = (kind: string): string => (typeof data?.getData === 'function' ? data.getData(kind) : '');
        if (isEditable(event.target) && textOf('text/plain').trim() !== '') return;
        const files: Incoming[] = Array.from(data?.items ?? [])
            .filter((item) => item.kind === 'file')
            .flatMap((item) => { const file = item.getAsFile(); return file ? [incoming(file)] : []; });
        // A copy that carries its pictures as files has them above; only without those are the ones inside its text taken.
        const inText = files.length > 0 ? { pictures: [], skipped: 0 } : picturesInHtml(textOf('text/html'));
        const all = [...files, ...inText.pictures];
        if (all.length === 0 && inText.skipped === 0) return;
        event.preventDefault();
        if (inText.skipped > 0) { this.error = 'meeting-docs-too-much'; this.render(); }
        if (all.length > 0) this.takePictures(all);
    }

    /** Files dropped on the window: a picture as if pasted, any other file under its own name. */
    private drop(event: DragEvent): void {
        if (this.closed || this.phase !== 'choose' || !this.opened) return;
        if (event.defaultPrevented) return;
        const files = Array.from(event.dataTransfer?.files ?? []).map(incoming);
        event.preventDefault();
        if (files.length === 0) { this.error = 'meeting-docs-picture-unreadable'; this.render(); return; }
        this.takePictures(files);
    }

    private takePictures(files: readonly Incoming[]): void {
        const at = new Date();
        // Named before anything is awaited, so two pastes in one second keep their order and their own names.
        const named = files.map((file) => {
            if (file.name !== undefined) {
                const name = file.name;
                if (this.pasting.has(name) || this.rows.some((r) => r.name === name)) return null;
                this.pasting.add(name);
                return { file, name };
            }
            const ext = PASTED_TYPES[file.type];
            if (!ext) return null;
            const taken = new Set([...this.pasting, ...this.rows.map((r) => r.name)]);
            const name = pastedName(at, ext, taken);
            this.pasting.add(name);
            return { file, name };
        });
        if (named.some((n, i) => n === null && files[i].name === undefined)) { this.error = 'meeting-docs-picture-unreadable'; this.render(); }
        this.render();
        this.pasteQueue = this.pasteQueue.then(async () => {
            for (const one of named) {
                if (!one) continue;
                let bytes: Uint8Array | null;
                // Too large is said before it is read, so a huge file is never pulled into memory.
                const [most, tooLarge] = one.file.name === undefined ? [MAX_PASTED_PICTURE_BYTES, 'meeting-docs-picture-too-large'] as const : [MAX_DOCUMENT_BYTES, 'meeting-docs-too-large'] as const;
                if ((one.file.size ?? 0) > most) { this.pasting.delete(one.name); this.error = tooLarge; this.render(); continue; }
                try { bytes = await one.file.read(); } catch (error: unknown) {
                    logger.warn('MeetingDocs', `Picture not read: ${error instanceof Error ? error.message : 'unknown'}`);
                    bytes = null;
                }
                if (this.closed) return;
                this.pasting.delete(one.name);
                // A picture that could not be read is said once and left out; the others still come.
                if (bytes === null) { this.error = 'meeting-docs-picture-unreadable'; this.render(); continue; }
                if (bytes.length > most) { this.error = tooLarge; this.render(); continue; }
                this.addPick({ pasted: { name: one.name, bytes } }, one.name);
            }
        }).catch((error: unknown) => {
            // One failure must not stop every later paste, or leave Send off.
            logger.warn('MeetingDocs', `Paste failed: ${error instanceof Error ? error.message : 'unknown'}`);
            for (const one of named) if (one) this.pasting.delete(one.name);
            this.error = 'meeting-docs-picture-unreadable';
            this.render();
        });
    }

    onClose(): void {
        this.closed = true;
        for (const url of this.thumbs.values()) URL.revokeObjectURL(url);
        this.thumbs.clear();
        this.stopSlowTimer();
        this.reading?.abort();
        this.running?.abort();
        this.service.drop();
        for (const c of [...this.parts.splice(0), ...this.cleanups.splice(0)]) c();
        this.contentEl.empty();
        this.options.closed?.();
    }

    private async load(): Promise<void> {
        const opened = await this.service.open(this.notePath);
        if (this.closed) return;
        this.opened = opened.ok ? opened.value : null;
        this.error = opened.ok ? null : opened.error;
        this.phase = 'choose';
        this.render();
        if (!opened.ok) return;
        const listed = await this.takeWaiting();
        if (this.closed) return;
        if (listed) this.startNow();
        // Going on by itself would make the note without files nobody was told about
        else { this.started = true; this.error = 'meeting-docs-files-not-listed'; this.render(); }
    }

    /** The files put into the note, or into a note that joined it, and not used yet: they stand in the list, to be used or removed. */
    private async takeWaiting(): Promise<boolean> {
        if (!this.service.agendaWithMeeting()) return true;
        try {
            const file = this.app.vault.getAbstractFileByPath(this.notePath);
            if (!(file instanceof TFile)) return true;
            const text = await this.app.vault.cachedRead(file);
            const meeting = isMeetingNote(text);
            const files = await filesNotUsed(this.plugin, this.notePath, text);
            if (this.closed) return true;
            for (const path of files) this.addPick({ vaultPath: path }, path.split('/').pop() ?? path);
            if (meeting) await this.suggestions.load(meeting.meetingId);
            return true;
        } catch (error: unknown) { logger.warn('MeetingDocs', 'The files in the note could not be listed', error); return false; }
    }

    /** After the press that named the recipient: go on without a second one, unless something here needs the person's eye. */
    private startNow(): void {
        const opened = this.opened;
        const start = this.options.start;
        if (this.started || start === undefined || !opened || this.phase !== 'choose' || this.reading || this.closed) return;
        this.started = true;
        const pictures = this.rows.some((r) => r.picked?.doc.kind === 'image');
        const plain = this.rows.every((r) => r.picked !== undefined && !r.list?.on && (this.isNamed(r) || this.isReadOnly(r)));
        if (start !== recipientName(opened.recipient) || !plain || (pictures && (!opened.pictures || opened.keepOutWords))) return;
        if (this.rows.length === 0 && !this.wordsWait()) return;
        this.auto = true;
        this.send();
    }

    /** Words of the person that joined and are not in the summary yet. */
    private wordsWait(): boolean { return this.joined !== null || this.pagesUsed > 0 || this.opened?.waits === true; }

    /** When the handwritten pages were last changed as they were read here */
    private readonly mtimes = new Map<string, number>();

    // ---- choosing files ----------------------------------------------------------------------------------------------------------

    private addPick(pick: Pick, name: string): void {
        const key = keyOf(pick);
        if (this.rows.some((r) => keyOf(r.pick) === key)) return;
        // A page of our own sketch pad was written by the person; any other picture is something they were shown
        const own = 'vaultPath' in pick && this.service.agendaWithMeeting() && sketchStart(pick.vaultPath) !== null;
        const row: Row = { pick, name, options: { notes: false, hidden: false }, pictures: true, replace: true, skipSheets: new Set(), ...(own ? { what: 'own' as const } : {}) };
        this.rows.push(row);
        // One file at a time: a later choice waits its turn instead of stopping the one being read.
        if (this.reading) this.render(); else void this.readRow(row);
    }

    private async readRow(row: Row): Promise<void> {
        this.reading?.abort();
        const stop = new AbortController();
        this.reading = stop;
        this.readingRow = row;
        this.slow = false;
        row.picked = undefined;
        row.error = undefined;
        this.error = null;
        this.render();
        this.stopSlowTimer();
        this.slowTimer = window.setTimeout(() => { if (this.reading === stop) { this.slow = true; this.render(); } }, SLOW_FILE_MS);
        const vaultPath = 'vaultPath' in row.pick ? row.pick.vaultPath : '';
        const mtime = isWrittenPage(vaultPath) ? this.app.vault.getFileByPath(vaultPath)?.stat.mtime : undefined;
        const read = await this.service.read(row.pick, { ...row.options, signal: stop.signal });
        // A later read took over, or the window is gone.
        if (this.closed || this.reading !== stop) return;
        this.stopSlowTimer();
        this.reading = null;
        this.slow = false;
        if (read.ok) { row.picked = read.value; row.shown = read.value; if (mtime !== undefined) this.mtimes.set(vaultPath, mtime); } else row.error = read.error;
        if (read.ok && this.opened?.lists && (read.value.doc.kind === 'xlsx' || read.value.doc.kind === 'image') && !row.list) {
            const list = this.service.suggestList(read.value);
            if (list) row.list = { on: list.planner, options: list.options };
        }
        this.render();
        const waiting = this.rows.find((r) => !r.picked && !r.error);
        if (waiting) void this.readRow(waiting); else this.startNow();
    }

    /** An option changed: read this file again, after the one being read if that is another. */
    private reread(row: Row): void {
        if (!this.reading || this.readingRow === row) { void this.readRow(row); return; }
        row.picked = undefined;
        row.error = undefined;
        this.render();
    }

    private stopSlowTimer(): void {
        if (this.slowTimer !== null) window.clearTimeout(this.slowTimer);
        this.slowTimer = null;
    }

    private remove(row: Row): void {
        this.rows = this.rows.filter((r) => r !== row);
        if (this.reading && this.readingRow === row) { this.stopSlowTimer(); this.reading.abort(); this.reading = null; this.slow = false; }
        this.render();
        const waiting = this.rows.find((r) => !r.picked && !r.error);
        if (waiting && !this.reading) void this.readRow(waiting);
    }

    private async chooseFromDisk(downloads = false): Promise<void> {
        const paths = await tryNativeFilePicker([{ name: this.t.fileFilter, extensions: EXTENSIONS }], downloads ? { defaultPath: downloadsFolder() } : {});
        if (this.closed) return;
        if (paths === null) { this.chooseWithInput(); return; }
        for (const path of paths) this.addPick({ diskPath: path }, path.split(/[\\/]/).pop() ?? path);
    }

    /** Where the system dialog cannot be reached. */
    private chooseWithInput(): void {
        const input = this.contentEl.createEl('input', { cls: 'ai-organiser-hidden', attr: { type: 'file', multiple: 'true', accept: EXTENSIONS.map((e) => `.${e}`).join(',') } });
        input.onchange = () => {
            let dropped = 0;
            for (const file of Array.from(input.files ?? [])) {
                const path = (file as File & { path?: string }).path;
                if (path) this.addPick({ diskPath: path }, file.name); else dropped++;
            }
            // Without a path there is nothing to read: say so rather than ignore the choice.
            if (dropped > 0) { this.error = 'meeting-docs-unreadable'; this.render(); }
            input.remove();
        };
        input.click();
    }

    private chooseFromVault(): void {
        openVaultFilePicker(this.app, {
            predicate: (f: TFile) => EXTENSIONS.includes(f.extension.toLowerCase()),
            onChoose: (f) => this.addPick({ vaultPath: f.path }, f.name),
        });
    }

    private async removeSource(id: string, list = false): Promise<void> {
        if (this.removing) return;
        this.removing = true;
        this.render();
        const removed = await this.service.remove(this.notePath, id, list);
        if (this.closed) return;
        this.noteAgenda = undefined;
        await this.load();
        this.removing = false;
        this.render();
        if (!removed.ok) { this.error = removed.error; this.render(); }
    }

    // ---- sending -----------------------------------------------------------------------------------------------------------------

    /** The one file that is the agenda: the one the person said, else the first whose name or text says so. */
    private agendaRow(): Row | undefined {
        const can = this.rows.filter(canBeAgenda);
        return can.find((r) => r.what === 'agenda') ?? can.find((r) => r.what === undefined && (/agenda/i.test(r.name) || r.detected === true));
    }

    private isAgenda(row: Row): boolean { return this.agendaRow() === row; }

    /** The person's choice for one file; only one file is the agenda, so choosing a second moves the choice. */
    private choose(row: Row, what: 'agenda' | 'document' | 'list' | 'attendees' | 'own'): void {
        if (row.list) row.list.on = what === 'list';
        if (what === 'list') return;
        if (what === 'agenda') {
            for (const other of this.rows) if (other !== row && canBeAgenda(other)) other.what = 'document';
            this.noteAgenda = undefined;
        }
        row.what = what;
    }

    /** A file of the vault read with the meeting as agenda or context: named in the note, never compared or copied here. */
    private isNamed(row: Row): boolean {
        return row.picked !== undefined && !row.list?.on && this.service.contextDocument(row.picked);
    }

    /** A picture that is only read here: the note's remake reads its text. */
    private isReadOnly(row: Row): boolean {
        return this.service.agendaWithMeeting() && !row.list?.on && row.picked?.doc.kind === 'image';
    }

    /** Handwritten by the person. Only a page that is in the vault: My notes shows it beside its words. */
    private isOwn(row: Row): boolean { return row.what === 'own' && this.isReadOnly(row) && row.picked?.vaultPath !== undefined; }

    private namedFiles(): NamedFiles {
        const opened = this.opened;
        const named = (r: Row): Named[] => {
            if (!r.picked) return [];
            const old = opened?.sources.find((s) => s.name === r.name);
            return [{ picked: r.picked, ...(old ? { replaceId: old.id } : {}) }];
        };
        const rows = this.rows.filter((r) => this.isNamed(r));
        const agenda = rows.filter((r) => this.isAgenda(r)).flatMap(named)[0];
        return { ...(agenda ? { agenda } : {}), documents: rows.filter((r) => !this.isAgenda(r)).flatMap(named) };
    }

    private chosen(): Chosen[] {
        return this.rows.filter((r) => !this.isNamed(r)).flatMap((r) => (r.picked ? [{
            picked: r.picked, pictures: r.pictures, skipSheets: [...r.skipSheets], ...(r.list?.on ? { list: r.list.options } : {}),
            ...(this.isAgenda(r) ? { agenda: true as const } : {}), ...(this.isReadOnly(r) ? { readOnly: true as const } : {}), ...(this.isOwn(r) ? { own: true as const } : {}),
        }] : []));
    }

    /** Files that are compared as documents: the numbers of the run's files count only these. */
    private documents(): Chosen[] { return this.chosen().filter((c) => !c.list); }

    /** Whether this press leads to the note being made again, which sends the transcript. */
    private willRemake(): boolean {
        const named = this.namedFiles();
        return named.agenda !== undefined || named.documents.length > 0 || this.rows.some((r) => r.picked !== undefined && this.isReadOnly(r));
    }

    private send(): void {
        if (this.sending) return;
        this.sending = true;
        this.render();
        void this.sendAll().finally(() => { this.sending = false; if (!this.closed) this.render(); });
    }

    /**
     * With nothing to read or compare, the files are named in the note now and it is made again. Else the run starts, and what it
     * names is written by Add.
     */
    private async sendAll(): Promise<void> {
        const named = this.namedFiles();
        const files = [...(named.agenda ? [named.agenda] : []), ...named.documents];
        if (files.some((n) => n.picked.vaultPath === undefined)) {
            const kept = await this.service.bringIn(this.notePath, named);
            if (this.closed) return;
            if (!kept.ok) { this.error = kept.error; this.render(); return; }
        }
        if (this.chosen().length === 0 && files.length === 0 && this.wordsWait()) {
            this.error = null;
            this.phase = 'done';
            this.render();
            await this.remakeNote();
            return;
        }
        if (this.chosen().length === 0 && files.length > 0) {
            const saved = await this.service.nameWithMeeting(this.notePath, named);
            if (this.closed) return;
            if (!saved.ok) { this.error = saved.error; this.render(); return; }
            this.named = saved.value;
            this.error = null;
            this.phase = 'done';
            this.render();
            await this.remakeNote();
            return;
        }
        const run = this.service.confirm(this.chosen());
        if (!run.ok) { this.error = run.error; this.render(); return; }
        this.run = run.value;
        this.runRows = this.documents().flatMap((c) => this.rows.filter((r) => r.picked === c.picked));
        this.error = null;
        this.progress = { done: 0, total: run.value.preview.requests };
        this.links = [];
        this.agendas = [];
        this.agendasOff = new Set();
        this.noText = [];
        this.unticked = new Set();
        this.lists = [];
        // Only shared task lists: there is no document to read or compare.
        if (run.value.preview.files.length === 0) void this.compareLists(); else void this.readPictures();
    }

    /**
     * After files were named or a note joined: the note is made again, so it reads them. The person's actions are kept, as with Regenerate.
     * A meeting that waits for its names keeps the naming: its first summary reads them. After any other failure the naming is taken back.
     */
    private async remakeNote(): Promise<void> {
        const runtime = this.plugin.plaudImport;
        const named = this.named;
        if ((!named && !this.wordsWait()) || this.remake === 'running') return;
        this.remake = 'running';
        this.render();
        // Without the pipeline the note cannot be made again, which is treated as any other failure.
        const made = runtime ? await runtime.processing.regenerate(this.notePath, undefined, { keepActions: true }) : err('meeting-docs-run-ended');
        if (made.ok && runtime) {
            // The note was made, but its agenda gave no line: say why, not that the line was added.
            const problem = named ? runtime.processing.agendaProblemOf(this.notePath) : undefined;
            this.remake = problem ? { problem } : 'done';
            // What was found and not added is listed in "Update this meeting note"; say so here too
            const leftOut = (made.value as { leftOut?: number } | undefined)?.leftOut;
            if (leftOut) new Notice(plural(this.plugin.t.noteChanges.leftOutNotice, leftOut), 9000);
        } else if (!made.ok && made.error === NAMES_WAITING) this.remake = 'names';
        else if (!named) this.remake = { failed: made.ok ? 'meeting-docs-run-ended' : made.error, undone: false };
        else {
            const undone = await this.service.undoNamed(this.notePath, named);
            this.remake = { failed: made.ok ? 'meeting-docs-run-ended' : made.error, undone: undone.ok };
        }
        if (!this.closed) this.render();
    }

    private async readPictures(): Promise<void> {
        const run = this.run;
        if (!run) return;
        // With no picture to read, the window goes straight to the step that has requests.
        this.phase = run.preview.steps.pictures > 0 ? 'pictures' : 'comparing';
        this.render();
        const stop = new AbortController();
        this.running = stop;
        const read = await this.service.readPictures(run, stop.signal, (p) => this.show(p));
        if (this.closed || this.running !== stop) return;
        if (!read.ok) {
            if (read.error === 'meeting-docs-pictures-failed') this.fail('pictures-failed', read.error); else this.fail('choose', read.error);
            return;
        }
        await this.afterPictures();
    }

    /**
     * A picture whose text reads like an agenda is taken for one, unless another file is or the person already said. Where the agenda is
     * compared here, the person sees that before anything more is sent; else it is shown with the results.
     */
    private async afterPictures(): Promise<void> {
        const run = this.run;
        if (!run) return;
        if (!this.agendaRow()) {
            const found = this.service.pictures(run).find((p) => p.looks && this.runRows[p.file]?.what === undefined);
            if (found) {
                const row = this.runRows[found.file];
                row.detected = true;
                const sorted = this.sortNow(run);
                if (!sorted.ok) { this.fail('choose', sorted.error); return; }
                if (!this.service.agendaWithMeeting()) { this.phase = 'sorting'; this.error = null; this.render(); return; }
            }
        }
        // A picture with people under the headings of an attendee list is one, unless the person said otherwise.
        for (const p of this.service.pictures(run)) {
            const row = this.runRows[p.file];
            if (row && row.what === undefined && !row.detected && row.picked && this.isReadOnly(row) && p.people.length > 0) row.what = 'attendees';
        }
        if (this.runRows.some((r) => r.what === 'attendees')) {
            const sorted = this.sortNow(run);
            if (!sorted.ok) { this.fail('choose', sorted.error); return; }
        }
        await this.compare();
    }

    /** The run told what each of its pictures is, as the rows say it. */
    private sortNow(run: ComparisonRun): ReturnType<MeetingDocumentsService['sortPictures']> {
        const agenda = this.runRows.findIndex((r) => r.picked?.doc.kind === 'image' && this.isAgenda(r));
        return this.service.sortPictures(run, agenda < 0 ? null : agenda, this.runRows.flatMap((r, i) => (r.what === 'attendees' ? [i] : [])), this.runRows.flatMap((r, i) => (this.isOwn(r) ? [i] : [])));
    }

    private async compare(): Promise<void> {
        const run = this.run;
        if (!run) return;
        this.phase = 'comparing';
        this.render();
        const stop = new AbortController();
        this.running = stop;
        const found = await this.service.find(run, stop.signal, (p) => this.show(p));
        if (this.closed || this.running !== stop) return;
        if (!found.ok) {
            if (found.error === 'meeting-docs-find-failed') this.fail('find-failed', found.error); else this.fail('choose', found.error);
            return;
        }
        this.links = found.value.links;
        this.agendas = found.value.agendas ?? [];
        this.noText = found.value.noText;
        this.compared = found.value.compared;
        this.unticked = new Set();
        this.error = null;
        if (run.preview.lists) { await this.compareLists(); return; }
        this.phase = 'found';
        this.render();
        // Nothing to tick and nothing guessed: the press that started this goes through to the note.
        if (this.auto && this.links.length === 0 && this.agendas.length === 0 && this.noText.length === 0 && this.service.pictures(run).every((p) => !p.agenda && !p.attendees && !p.own)) void this.add();
    }

    /** `approve`: the person pressed for the requests that are still missing. */
    private async compareLists(approve = false): Promise<void> {
        const run = this.run;
        if (!run) return;
        this.phase = 'lists';
        this.error = null;
        const lists = run.preview.lists;
        if (!approve && lists) {
            const pictures = lists.files.filter((f) => f.picture).length;
            this.listStep = pictures > 0 ? { kind: 'picture', done: 0, total: pictures } : { kind: 'find', done: 0, total: lists.first };
        }
        this.render();
        const stop = new AbortController();
        this.running = stop;
        const state = await this.service.compareLists(run, stop.signal, (p) => this.show(p), approve);
        if (this.closed || this.running !== stop) return;
        if (!state.ok) {
            this.more = { found: 0, extra: this.service.listRequestsLeft(run) };
            this.fail(state.error === 'meeting-tasks-failed' ? 'lists-failed' : 'choose', state.error);
            return;
        }
        if (state.value.at === 'approve') { this.more = state.value; this.phase = 'lists-approve'; this.render(); return; }
        this.lists = state.value.lists.map((l) => new ListChoices(l));
        this.phase = 'found';
        this.render();
    }

    private show(progress: Progress): void {
        this.progress = progress;
        if (progress.step) this.listStep = progress.step;
        this.render();
    }

    private fail(phase: Phase, code: string): void {
        this.phase = phase;
        this.error = code;
        if (phase === 'choose') this.run = null;
        this.render();
    }

    private cancel(): void {
        this.running?.abort();
        this.running = null;
        this.run = null;
        this.service.drop();
        this.phase = 'choose';
        this.error = null;
        this.render();
    }

    private async add(): Promise<void> {
        const run = this.run;
        const opened = this.opened;
        if (!run || !opened || this.adding) return;
        const chosen = this.links.filter((l) => !this.unticked.has(l.id)).map((l) => l.id);
        const ready = this.runRows;
        const lists = this.rows.filter((r) => r.picked && r.list?.on).map((row, i) => {
            const old = opened.lists?.sources.find((s) => s.name === row.name && s.id !== row.picked?.hash.slice(0, 12));
            return { ...(this.lists[i]?.decision ?? { left: new Set<string>(), answers: new Map<string, never>() }), ...(old && row.replace ? { replaceId: old.id } : {}) };
        });
        const replace: Record<number, string> = {};
        for (const [i, row] of ready.entries()) {
            const old = opened.sources.find((s) => s.name === row.name && s.id !== row.picked?.hash.slice(0, 12));
            if (old && row.replace) replace[i] = old.id;
        }
        // While the note is being written there is nothing to cancel or press again.
        this.adding = true;
        this.render();
        const agendas = this.agendaFiles();
        const named = this.namedFiles();
        const pages = await this.addPages(run);
        if (this.closed) return;
        if (!pages.ok) { this.adding = false; this.error = pages.error; this.render(); return; }
        if (!pages.value && !named.agenda && named.documents.length === 0) { this.adding = false; await this.finished({ added: 0 }, false); return; }
        const added = await (named.agenda || named.documents.length > 0 ? this.service.add(run, chosen, replace, lists, agendas, named)
            : agendas.length > 0 ? this.service.add(run, chosen, replace, lists, agendas)
                : lists.length > 0 ? this.service.add(run, chosen, replace, lists) : this.service.add(run, chosen, replace));
        this.adding = false;
        if (this.closed || this.run !== run) return;
        if (!added.ok) { this.error = added.error; this.render(); return; }
        await this.finished(added.value, agendas.length > 0);
    }

    private async finished(added: Added, agenda: boolean): Promise<void> {
        noteUsed(this.plugin, this.notePath, [...this.mtimes.keys()].filter((p) => this.runRows.some((r) => r.picked?.vaultPath === p)), this.mtimes);
        this.added = added.added;
        this.listsAdded = added.lists ?? 0;
        this.agendaAdded = agenda;
        this.named = added.named ?? null;
        this.invited = added.invited ?? null;
        this.run = null;
        this.error = null;
        this.phase = 'done';
        this.render();
        await this.remakeNote();
    }

    private ownPages(run: ComparisonRun | null): Array<{ row: Row; path: string; words: string }> {
        return !run || !this.service.agendaWithMeeting() ? [] : this.service.pictures(run).flatMap((p) => {
            const row = this.runRows[p.file];
            const path = row?.picked?.vaultPath;
            return p.own && row && path !== undefined ? [{ row, path, words: row.words ?? p.own.text }] : [];
        });
    }

    /** The handwritten pages first, one after another; one that is in already is not put in again. `false`: there is nothing else to add. */
    private async addPages(run: ComparisonRun): Promise<Result<boolean>> {
        const pages = this.ownPages(run);
        const runtime = this.plugin.plaudImport;
        for (const { row, path, words } of pages) {
            if (row.leaveOut) {
                const left = await leaveFilesOut(this.plugin, this.notePath, [path]);
                if (!left.ok) return left;
                this.pagesDone.set(path, 'left');
            } else if (words.trim() !== '') {
                const used: Result<{ tasks: number }> = runtime ? await noteJoiner(this.plugin, runtime).usePage(this.notePath, path, words) : err('meeting-docs-run-ended');
                if (!used.ok) return used;
                const before = this.pagesDone.get(path);
                this.pagesDone.set(path, (typeof before === 'number' ? before : 0) + used.value.tasks);
            }
        }
        return ok(pages.length < run.preview.files.length || run.preview.lists !== undefined);
    }

    /** A picture already in the note was made the agenda, or no longer is: the note is changed and made again. */
    private updateNote(): void {
        const agenda = this.noteAgenda;
        if (this.sending || agenda === undefined) return;
        this.sending = true;
        this.render();
        void this.service.changeRoles(this.notePath, agenda).then(async (changed) => {
            if (this.closed) return;
            if (!changed.ok) { this.error = changed.error; return; }
            this.named = changed.value;
            this.error = null;
            this.phase = 'done';
            this.render();
            await this.remakeNote();
        }).finally(() => { this.sending = false; if (!this.closed) this.render(); });
    }

    // ---- drawing -----------------------------------------------------------------------------------------------------------------

    private render(): void {
        if (this.closed) return;
        const active = this.body.ownerDocument.activeElement;
        const focused = active instanceof HTMLElement && this.body.contains(active) ? active.getAttribute('data-ctl') : null;
        for (const c of this.parts.splice(0)) c();
        this.body.empty();
        if (this.error !== null) this.body.createEl('p', { cls: 'ai-organiser-plaud-error', text: this.say(this.error), attr: { role: 'alert' } });
        if (this.phase === 'opening') this.body.createEl('p', { text: this.t.opening });
        else if (this.phase === 'choose') { this.drawJoined(this.body); this.drawChoose(this.body); }
        else if (this.phase === 'sorting') this.drawSorting(this.body);
        else if (this.phase === 'found') this.drawFound(this.body);
        else if (this.phase === 'done') this.drawDone(this.body);
        else this.drawWorking(this.body);
        this.live.setText(this.status());
        if (focused === null) return;
        // The control may be gone (a new step, a removed line): focus stays in the window, on its main button.
        const same = this.body.querySelector<HTMLElement>(`[data-ctl="${CSS.escape(focused)}"]`);
        (same ?? this.body.querySelector<HTMLElement>('button.mod-cta:not([disabled])') ?? this.body.querySelector<HTMLElement>('button:not([disabled])'))?.focus();
    }

    /** What a screen reader hears about the step. */
    private status(): string {
        if (this.phase === 'pictures' || this.phase === 'comparing' || this.phase === 'lists') return this.stepText();
        if (this.phase === 'sorting') return this.t.pictureSort;
        if (this.phase === 'lists-approve') return plural(this.t.tasks.approve, this.more.extra);
        if (this.phase === 'found') return [...(this.hasDocuments() ? [this.links.length === 0 ? this.t.noLinks : plural(this.t.linksFound, this.links.length)] : []), ...this.listCounts()].join(' ');
        if (this.phase === 'done') return this.doneText();
        return this.reading ? this.t.reading : '';
    }

    /** The running step with its own count: a total of the whole run beside one step's name reads as that many files. */
    private stepText(): string {
        const t = this.t;
        const line = (text: string, done: number, total: number, form = t.countOf): string =>
            (total > 1 ? `${text} ${form.replace('{at}', String(Math.min(Math.max(done, 0) + 1, total))).replace('{total}', String(total))}` : text);
        if (this.phase === 'lists') {
            const { kind, done, total } = this.listStep;
            if (kind === 'picture') return line(plural(t.tasks.readingPictures, total), done, total);
            return kind === 'find' ? line(t.tasks.comparing, done, total, t.partOf) : line(t.tasks.checking, done, total);
        }
        const preview = this.run?.preview;
        if (!preview) return '';
        const { pictures, compare, agenda } = preview.steps;
        const done = this.progress.done;
        if (this.phase === 'pictures') {
            const count = preview.files.reduce((n, f) => n + f.pictures, 0);
            // One request can read several pictures: then it is parts that are counted.
            return line(plural(t.readingPictures, count), done, pictures, pictures === count ? t.countOf : t.partOf);
        }
        const compared = done - pictures;
        if (agenda > 0 && compared >= compare) return line(t.comparingAgenda, compared - compare, agenda);
        return line(t.comparing, compared, compare, t.partOf);
    }

    private hasDocuments(): boolean { return this.run?.preview.files.some((f) => !f.agenda && !f.readOnly) ?? false; }
    private agendaFiles(): number[] { return this.agendas.filter((a) => a.points.length > 0 && !this.agendasOff.has(a.file)).map((a) => a.file); }
    private listCounts(): string[] {
        if (this.lists.length === 0) return [];
        const sum = (of: 'changes' | 'questions'): number => this.lists.reduce((n, l) => n + l.counts()[of], 0);
        return [plural(this.t.tasks.changesFound, sum('changes')), plural(this.t.tasks.questionsFound, sum('questions'))];
    }
    private doneText(): string {
        const t = this.t;
        const remake = this.remake;
        const named = this.named;
        // Nothing was kept: only that is said.
        if (typeof remake === 'object' && remake !== null && 'failed' in remake) {
            if (!named) return this.say(remake.failed);
            if (!remake.undone) return `${t.keptAdded} ${this.say(remake.failed)}`;
            return t.notChanged.replace('{reason}', () => this.say(remake.failed));
        }
        const documents = named?.documents === true;
        return [
            ...(this.added > 0 || (this.listsAdded === 0 && !this.agendaAdded && !named && this.invited === null && remake === null && this.pagesUsed + this.pagesLeft === 0) ? [plural(t.added, this.added)] : []),
            ...(this.agendaAdded ? [t.agendaAdded] : []), ...(named?.agenda ? [t.agendaNamed] : []), ...(documents ? [t.documentsNamed] : []), ...(this.listsAdded > 0 ? [t.tasks.added] : []),
            ...(this.pagesLeft === 0 ? [] : [plural(t.ownLeft, this.pagesLeft)]),
            ...(this.pagesUsed === 0 ? [] : [plural(t.ownAdded, this.pagesUsed), ...(this.pageTasks > 0 ? [plural(this.plugin.t.meetingJoin.joinedTasks, this.pageTasks)] : [])]),
            ...(this.invited === null ? [] : [this.invited > 0 ? plural(t.invitedAdded, this.invited) : t.invitedNone]),
            ...(remake === 'names' ? [this.plugin.t.meetingJoin.usedAfterNames] : []),
            ...(remake === 'running' ? [named?.agenda ? t.agendaRemaking : t.documentsRemaking] : remake === 'done' ? [named?.agenda ? t.agendaRemade : t.documentsRemade] : remake && typeof remake === 'object' && 'problem' in remake ? [this.say(remake.problem)] : []),
        ].join(' ');
    }
    private get tools(): PanelTools {
        return {
            t: this.t, say: (code) => this.say(code), redraw: () => this.render(),
            checkbox: (el, label, control, checked, change) => this.checkbox(el, label, control, checked, change),
            button: (el, text, control, onClick) => this.button(el, text, control, onClick),
            on: (el, event, handler) => { this.parts.push(listen(el, event, handler)); },
        };
    }

    private button(row: HTMLElement, text: string, control: string, onClick: () => void, cta = false): HTMLButtonElement {
        const b = row.createEl('button', { text, attr: { type: 'button', 'data-ctl': control } });
        if (cta) b.addClass('mod-cta');
        this.parts.push(listen(b, 'click', onClick));
        return b;
    }

    private checkbox(el: HTMLElement, label: string, control: string, checked: boolean, change: (on: boolean) => void): HTMLInputElement {
        const wrap = el.createEl('label', { cls: 'ai-organiser-meeting-docs-check' });
        const box = wrap.createEl('input', { attr: { type: 'checkbox', 'data-ctl': control } });
        box.checked = checked;
        wrap.createSpan({ text: label });
        this.parts.push(listen(box, 'change', () => change(box.checked)));
        return box;
    }

    private drawChoose(el: HTMLElement): void {
        const t = this.t;
        const opened = this.opened;
        if (!opened) { this.button(el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' }), t.close, 'close', () => this.close()); return; }
        const inNote = [...opened.sources.map((s) => ({ ...s, list: false, older: false })), ...(opened.lists?.sources ?? []).map((s) => ({ ...s, list: true }))];
        if (inNote.length > 0) {
            el.createEl('h4', { text: t.inNote });
            for (const s of inNote) {
                const row = el.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
                row.createSpan({ text: s.changed ? `${s.name} (${t.changedByYou})` : s.name });
                if (s.older) row.createSpan({ cls: 'setting-item-description', text: t.tasks.olderTalk });
                // A part changed by hand is the person's: no Remove, and why is said.
                if (s.changed) { row.createSpan({ cls: 'setting-item-description', text: t.changedNoRemove }); continue; }
                const b = this.button(row, t.remove, `remove-source-${s.list ? 'list-' : ''}${s.id}`, () => { void this.removeSource(s.id, s.list); });
                b.setAttribute('aria-label', `${t.remove} ${s.name}`);
                b.disabled = this.removing;
                if ('picture' in s && s.picture) this.drawNoteChoice(el, opened, s.id, s.name);
            }
            this.drawNoteUpdate(el, opened);
        }
        this.suggestions.draw(el, this.parts);
        this.drawSuggestions(el, opened);
        const pickers = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        this.button(pickers, t.chooseFile, 'choose-file', () => { void this.chooseFromDisk(); });
        this.button(pickers, t.chooseVault, 'choose-vault', () => this.chooseFromVault());
        const transcript = this.options.transcript;
        if (transcript) this.button(pickers, t.addTranscript, 'add-transcript', () => { this.close(); transcript(); });
        this.drawPasteArea(el);
        this.drawGoogle(el);
        if (this.rows.length === 0) el.createEl('p', { cls: 'setting-item-description', text: t.emptyHint });
        if (opened.keepOutWords && this.rows.some((x) => x.pictures)) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: t.keepOutPictures });
        for (const row of this.rows) this.drawRow(el, opened, row);
        if (this.slow) {
            const slow = el.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
            slow.createSpan({ cls: 'ai-organiser-plaud-warning', text: t.slowFile, attr: { role: 'alert' } });
            this.button(slow, t.tryAgain, 'slow-again', () => { const r = this.rows.find((x) => !x.picked && !x.error); if (r) void this.readRow(r); });
        }
        this.drawSend(el, opened);
    }

    /** The picture already in the note that is its agenda now, as the person has it on screen. */
    private noteAgendaNow(opened: Opened): string | null {
        return this.noteAgenda !== undefined ? this.noteAgenda : opened.sources.find((s) => s.picture?.agenda)?.id ?? null;
    }

    private drawNoteChoice(el: HTMLElement, opened: Opened, id: string, name: string): void {
        const current = this.noteAgendaNow(opened);
        const set = (agenda: string | null): void => {
            const before = opened.sources.find((s) => s.picture?.agenda)?.id ?? null;
            this.noteAgenda = agenda === before ? undefined : agenda;
            if (agenda !== null) for (const row of this.rows) if (canBeAgenda(row)) row.what = 'document';
            this.render();
        };
        this.drawRadios(el, name, `note-${id}`, [
            { label: this.t.asAgenda, control: `what-agenda-${id}`, on: current === id, pick: () => set(id) },
            { label: this.t.asDocument, control: `what-document-${id}`, on: current !== id, pick: () => set(current === id ? null : current) },
        ]);
    }

    /** What changing the note's agenda sends, and the button that does it. */
    private drawNoteUpdate(el: HTMLElement, opened: Opened): void {
        if (this.noteAgenda === undefined) return;
        el.createEl('p', { text: this.t.remakeNow });
        const who = recipientName(opened.recipient);
        const b = this.button(el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' }), this.t.updateNote.replace('{recipient}', () => who), 'update-note', () => this.updateNote(), true);
        b.disabled = this.sending || this.removing;
    }

    /** "What is this?": one group of choices, with the file's name for a screen reader. */
    private drawRadios(box: HTMLElement, name: string, group: string, choices: ReadonlyArray<{ label: string; control: string; on: boolean; pick: () => void; help?: string }>): void {
        const set = box.createEl('fieldset', { cls: 'ai-organiser-meeting-docs-what' });
        const legend = set.createEl('legend', { text: this.t.whatIsThis });
        legend.createSpan({ cls: 'ai-organiser-visually-hidden', text: ` ${name}` });
        for (const choice of choices) {
            const wrap = set.createEl('label', { cls: 'ai-organiser-meeting-docs-check' });
            const input = wrap.createEl('input', { attr: { type: 'radio', name: `ai-organiser-what-${group}`, 'data-ctl': choice.control } });
            input.checked = choice.on;
            wrap.createSpan({ text: choice.label });
            this.parts.push(listen(input, 'change', () => choice.pick()));
            if (choice.on && choice.help !== undefined) {
                const id = `ai-organiser-meeting-docs-what-help-${group}`;
                input.setAttribute('aria-describedby', id);
                set.createEl('p', { cls: 'setting-item-description', text: choice.help, attr: { id } });
            }
        }
    }

    /** One picture of the run after it was read: what it is, and for an agenda the points found in it. */
    private resort(run: ComparisonRun, row: Row, what: 'agenda' | 'document' | 'attendees' | 'own'): void {
        this.choose(row, what);
        const sorted = this.sortNow(run);
        this.error = sorted.ok ? null : sorted.error;
        this.render();
    }

    /** The person's own page beside the words read from it. They count only as they stand here when the person presses Add. */
    private drawPage(el: HTMLElement, picture: ReadPicture, own: NonNullable<ReadPicture['own']>, row: Row): void {
        const t = this.t;
        const run = this.run;
        const card = el.createDiv({ cls: 'ai-organiser-meeting-docs-file' });
        card.createEl('strong', { text: t.ownPage });
        const both = card.createDiv({ cls: 'ai-organiser-meeting-docs-own' });
        const page = both.createDiv({ cls: 'ai-organiser-meeting-docs-screenshot', attr: { tabindex: '0' } });
        for (const image of own.images) page.createEl('img', { cls: 'ai-organiser-meeting-docs-picture', attr: { src: `data:${image.mediaType};base64,${image.base64}`, alt: picture.name } });
        const words = both.createEl('textarea', { cls: 'ai-organiser-meeting-docs-words', attr: { rows: '10', 'aria-label': `${t.ownWords}: ${picture.name}`, 'data-ctl': `words-${picture.file}` } });
        words.value = row.words ?? own.text;
        words.disabled = this.adding || row.leaveOut === true;
        // Not drawn again while typing: the press that follows would land on a button that is gone
        this.parts.push(listen(words, 'input', () => {
            row.words = words.value;
            const add = this.body.querySelector<HTMLButtonElement>('button[data-ctl="add"]');
            if (add) add.disabled = !this.mayAdd();
        }));
        card.createEl('p', { cls: own.text.includes('[unreadable]') || !picture.read ? 'ai-organiser-plaud-warning' : 'setting-item-description', text: picture.read ? own.text.includes('[unreadable]') ? t.ownGaps : t.ownHow : t.ownNotRead });
        this.checkbox(card, t.ownUse, `own-use-${picture.file}`, row.leaveOut !== true, (on) => { row.leaveOut = on ? undefined : true; this.render(); });
        if (run) this.button(card, t.ownNot, `own-not-${picture.file}`, () => this.resort(run, row, 'document'));
    }

    private drawPicture(el: HTMLElement, picture: ReadPicture): void {
        const t = this.t;
        const run = this.run;
        const row = this.runRows[picture.file];
        if (run && row && picture.own) { this.drawPage(el, picture, picture.own, row); return; }
        if (!run || !row || !picture.read) return;
        const card = el.createDiv({ cls: 'ai-organiser-meeting-docs-file' });
        card.createEl('strong', { text: picture.name });
        const pick = (what: 'agenda' | 'document' | 'attendees' | 'own'): void => this.resort(run, row, what);
        this.drawRadios(card, picture.name, `picture-${picture.file}`, [
            { label: t.asAgenda, control: `what-agenda-${picture.file}`, on: picture.agenda, pick: () => pick('agenda') },
            { label: t.asDocument, control: `what-document-${picture.file}`, on: !picture.agenda && !picture.attendees, pick: () => pick('document') },
            ...(this.isReadOnly(row) ? [{ label: t.asAttendees, control: `what-attendees-${picture.file}`, on: picture.attendees, pick: () => pick('attendees') }] : []),
            ...(this.isReadOnly(row) && row.picked?.vaultPath !== undefined ? [{ label: t.asOwn, control: `what-own-${picture.file}`, on: false, pick: () => pick('own') }] : []),
        ]);
        if (picture.attendees) {
            card.createEl('p', { text: picture.people.length > 0 ? `${plural(t.attendeesFound, picture.people.length)} ${picture.people.join(', ')}` : t.attendeesNone });
            if (picture.people.length > 0) card.createEl('p', { cls: 'setting-item-description', text: t.attendeesHow });
            return;
        }
        if (!picture.agenda) {
            if (this.service.agendaWithMeeting()) card.createEl('p', { cls: 'setting-item-description', text: t.pictureContext });
            return;
        }
        if (picture.topics.length === 0) { card.createEl('p', { cls: 'ai-organiser-plaud-warning', text: t.agendaNoPoints }); return; }
        card.createEl('p', { text: plural(t.agendaPointsFound, picture.topics.length) });
        const list = card.createEl('ol');
        for (const topic of picture.topics) list.createEl('li', { text: topic });
    }

    /** Before anything more is sent: the app took a picture for the agenda, and the person can say otherwise. */
    private drawSorting(el: HTMLElement): void {
        const t = this.t;
        const run = this.run;
        if (!run) return;
        el.createEl('p', { text: t.pictureSort });
        for (const picture of this.service.pictures(run)) this.drawPicture(el, picture);
        const buttons = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        this.drawSendText(el, buttons, run.preview);
        this.button(buttons, t.goOn, 'go-on', () => { this.progress = { done: run.preview.steps.pictures, total: run.preview.requests }; void this.compare(); }, true);
        this.button(buttons, t.cancel, 'cancel', () => this.cancel());
    }

    /**
     * Where a screenshot goes: a box that says so, takes the focus on a click, shows each pasted picture small, and says that
     * pasting again adds another. A paste anywhere in the window still works.
     */
    private drawPasteArea(el: HTMLElement): void {
        const t = this.t;
        const pasted = this.rows.flatMap((r) => ('pasted' in r.pick ? [{ name: r.name, bytes: r.pick.pasted.bytes }] : []));
        for (const [name, url] of this.thumbs) if (!pasted.some((p) => p.name === name)) { URL.revokeObjectURL(url); this.thumbs.delete(name); }
        const key = Platform.isMacOS ? 'Cmd+V' : 'Ctrl+V';
        const box = el.createDiv({ cls: 'ai-organiser-meeting-docs-paste', attr: { tabindex: '0', role: 'group', 'data-ctl': 'paste-area' } });
        nameContainer(box, t.pasteHere);
        box.createDiv({ cls: 'ai-organiser-meeting-docs-paste-title', text: t.pasteHere });
        box.createDiv({ cls: 'setting-item-description', text: (pasted.length === 0 ? t.pasteHow : t.pasteMore).replace('{key}', key) });
        if (pasted.length > 0 || this.pasting.size > 0) {
            const strip = box.createDiv({ cls: 'ai-organiser-meeting-docs-paste-strip' });
            for (const p of pasted) {
                let url = this.thumbs.get(p.name);
                if (!url && p.bytes.length > 0) { url = URL.createObjectURL(new Blob([p.bytes as BlobPart])); this.thumbs.set(p.name, url); }
                if (url) strip.createEl('img', { cls: 'ai-organiser-meeting-docs-paste-thumb', attr: { src: url, alt: p.name } });
            }
            if (this.pasting.size > 0) strip.createSpan({ cls: 'setting-item-description', text: t.pasteReading });
        }
        this.parts.push(listen(box, 'click', () => box.focus()));
        this.parts.push(listen(box, 'dragover', (e) => { e.preventDefault(); box.addClass('is-dragging'); }));
        this.parts.push(listen(box, 'dragleave', () => box.removeClass('is-dragging')));
        this.parts.push(listen(box, 'drop', (e) => { box.removeClass('is-dragging'); this.drop(e); }));
    }

    private drawSuggestions(el: HTMLElement, opened: Opened): void {
        const fresh = opened.suggestions.filter((s) => !this.rows.some((r) => 'vaultPath' in r.pick && r.pick.vaultPath === s.path));
        if (fresh.length === 0) return;
        el.createEl('h4', { text: this.t.suggestions });
        for (const s of fresh) {
            const when = new Date(s.mtime).toLocaleDateString();
            const row = el.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
            row.createSpan({ text: `${s.name} (${when})` });
            const add = row.createEl('button', { text: this.t.suggestionAdd, attr: { 'data-ctl': `suggest-${s.path}`, 'aria-label': this.t.suggestionAddNamed.replace('{name}', () => s.name) } });
            this.parts.push(listen(add, 'click', () => this.addPick({ vaultPath: s.path }, s.name)));
        }
    }

    private drawGoogle(el: HTMLElement): void {
        const t = this.t;
        const row = el.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
        const input = row.createEl('input', { attr: { type: 'url', 'data-ctl': 'google-link', 'aria-label': t.googleLink, placeholder: t.googleLink } });
        input.value = this.link;
        const bad = el.createEl('p', { cls: 'setting-item-description' });
        const sayBad = (): void => bad.setText(this.link.trim() !== '' && this.google === null ? this.say('meeting-docs-bad-link') : '');
        sayBad();
        el.createEl('p', { cls: 'setting-item-description', text: t.sharePointHint });
        this.parts.push(listen(input, 'input', () => {
            this.link = input.value;
            const parsed = parseGoogleLink(input.value);
            // Drawn again only when the answer changes, so typing is not interrupted.
            if ((parsed === null) !== (this.google === null) || parsed?.downloadUrl !== this.google?.downloadUrl) { this.google = parsed; this.render(); }
            else sayBad();
        }));
        const google = this.google;
        if (!google) return;
        const buttons = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        this.button(buttons, google.kind === 'slides' ? t.downloadSlides : t.downloadDoc, 'google-download', () => { window.open(google.downloadUrl); });
        this.button(buttons, t.chooseDownloaded, 'google-choose', () => { void this.chooseFromDisk(true); });
        el.createEl('p', { cls: 'setting-item-description', text: t.downloadByMenu });
    }

    private drawRow(el: HTMLElement, opened: Opened, row: Row): void {
        const t = this.t;
        const box = el.createDiv({ cls: 'ai-organiser-meeting-docs-file' });
        const head = box.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
        head.createEl('strong', { text: row.name });
        const key = keyOf(row.pick);
        this.button(head, t.remove, `remove-${key}`, () => this.remove(row)).setAttribute('aria-label', `${t.remove} ${row.name}`);
        if (row.error) { box.createEl('p', { cls: 'ai-organiser-plaud-error', text: `${row.name}: ${this.say(row.error)}`, attr: { role: 'alert' } }); return; }
        const picked = row.picked ?? row.shown;
        if (!row.picked) box.createEl('p', { cls: 'ai-organiser-text-muted', text: t.reading });
        if (!picked) return;
        const d = picked.doc;
        const counts = d.counts;
        this.drawWhatIsThis(box, opened, row, key);
        if (this.drawAsList(box, opened, row, picked, key)) return;
        if (d.kind === 'xlsx') { this.drawSheets(box, opened, row, picked, key); return; }
        const word = placeWord(d.kind, d.unnamedSections);
        const counted = { Sheet: t.sheetCount, Picture: t.pictureCount, Slide: t.slideCount, Page: t.pageCount, Section: t.sectionCount, Part: t.partCount }[word] ?? t.partCount;
        const facts = [plural(counted, d.places.length)];
        if (counts.charts > 0) facts.push(plural(t.chartCount, counts.charts));
        if (counts.hidden > 0) facts.push(plural(t.hiddenCount, counts.hidden));
        if (counts.unread > 0) facts.push(plural(t.notReadCount, counts.unread));
        box.createEl('p', { cls: 'setting-item-description', text: facts.join(' · ') });
        const options = box.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
        if (this.isNamed(row) && picked.vaultPath === undefined) box.createEl('p', { cls: 'setting-item-description', text: t.copySaved });
        else if ('pasted' in row.pick) box.createEl('p', { cls: 'setting-item-description', text: t.pastedNotSaved });
        if (d.kind === 'image') {
            if (!opened.pictures) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say('meeting-docs-picture-needs-vision') });
            else if (this.isReadOnly(row) && !this.isAgenda(row) && !this.isOwn(row)) box.createEl('p', { cls: 'setting-item-description', text: t.pictureContext });
        } else if (this.isNamed(row)) {
            if (!this.isAgenda(row)) box.createEl('p', { cls: 'setting-item-description', text: t.readWithMeeting });
        } else if (d.pictures.length > 0 && !this.isAgenda(row)) {
            const tick = this.checkbox(options, plural(t.readPictures, d.pictures.length), `pictures-${key}`, opened.pictures && row.pictures, (on) => { row.pictures = on; this.render(); });
            if (!opened.pictures) { tick.disabled = true; box.createEl('p', { cls: 'setting-item-description', text: t.noPictureReading }); }
        }
        if (d.kind === 'pdf') box.createEl('p', { cls: 'setting-item-description', text: t.pdfOrder });
        if (d.hasNotes || row.options.notes) this.checkbox(options, t.speakerNotes, `notes-${key}`, row.options.notes, (on) => { row.options.notes = on; this.reread(row); });
        if (counts.hidden > 0) this.checkbox(options, t.hiddenSlides, `hidden-${key}`, row.options.hidden, (on) => { row.options.hidden = on; this.reread(row); });
        this.drawReplace(options, opened, row, picked, key);
    }

    /** One control per file: the agenda, slides or another document, or the team's list whose tasks are compared one by one. */
    private drawWhatIsThis(box: HTMLElement, opened: Opened, row: Row, key: string): void {
        const t = this.t;
        const list = row.list && opened.lists ? row.list : undefined;
        const agenda = !list?.on && this.isAgenda(row);
        const own = this.isOwn(row) && !list?.on;
        const option = (label: string, what: 'agenda' | 'document' | 'list' | 'attendees' | 'own', on: boolean, help?: string): { label: string; control: string; on: boolean; pick: () => void; help?: string } =>
            ({ label, control: `what-${what}-${key}`, on, pick: () => { this.choose(row, what); this.render(); }, ...(help !== undefined ? { help } : {}) });
        const choices = [
            ...(kindOfRow(row) !== 'xlsx' ? [option(t.asAgenda, 'agenda', agenda)] : []),
            option(t.asDocument, 'document', !agenda && !list?.on && row.what !== 'attendees' && !own),
            ...(this.isReadOnly(row) || row.what === 'attendees' ? [option(t.asAttendees, 'attendees', row.what === 'attendees' && !list?.on, t.attendeesHow)] : []),
            ...(this.isReadOnly(row) && row.picked?.vaultPath !== undefined ? [option(t.asOwn, 'own', own, t.asOwnHelp)] : []),
            ...(list ? [option(t.tasks.asList, 'list', list.on, t.tasks.asListHelp)] : []),
        ];
        // A spreadsheet that can be nothing else is not asked about.
        if (choices.length > 1) this.drawRadios(box, row.name, `${this.rows.indexOf(row)}`, choices);
    }

    /** A shared task list and its options; false: the file is drawn as a document. */
    private drawAsList(box: HTMLElement, opened: Opened, row: Row, picked: PickedDocument, key: string): boolean {
        const list = row.list;
        if (!list?.on || !opened.lists) return false;
        if (picked.doc.kind === 'image') {
            if (!opened.pictures) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say('meeting-docs-picture-needs-vision') });
            if ('pasted' in row.pick) box.createEl('p', { cls: 'setting-item-description', text: this.t.pastedNotSaved });
            drawListOptions(box, this.tools, picked, list.options, null, key, false);
        } else {
            const facts = this.service.listFacts(picked, list.options);
            const preview = this.reading ? null : this.service.preview(this.chosen());
            drawListOptions(box, this.tools, picked, list.options, facts.ok ? facts.value : { error: facts.error }, key, preview !== null && !preview.ok && preview.error.startsWith('meeting-tasks-too'));
        }
        this.drawReplace(box, opened, row, picked, key);
        return true;
    }

    private drawReplace(el: HTMLElement, opened: Opened, row: Row, picked: PickedDocument, key: string): void {
        if ((row.list?.on ? opened.lists?.sources ?? [] : opened.sources).some((s) => s.name === row.name && s.id !== picked.hash.slice(0, 12))) {
            this.checkbox(el, this.t.replaceEarlier, `replace-${key}`, row.replace, (on) => { row.replace = on; });
        }
    }

    /** A spreadsheet: each sheet with what of it is read and what is not, ticked when there are several. */
    private drawSheets(box: HTMLElement, opened: Opened, row: Row, picked: PickedDocument, key: string): void {
        const t = this.t;
        const { places, counts } = picked.doc;
        for (const place of places) {
            const f = place.sheet;
            if (!f) continue;
            const line = `${place.title} · ${plural(t.rowCount, f.rows)}`;
            if (places.length > 1) {
                this.checkbox(box.createDiv(), line, `sheet-${place.n}-${key}`, !row.skipSheets.has(place.n), (on) => {
                    if (on) row.skipSheets.delete(place.n); else row.skipSheets.add(place.n);
                    this.render();
                });
            } else box.createEl('p', { cls: 'setting-item-description', text: line });
            // The headings found, so a wrong heading row is seen before anything is sent.
            box.createEl('p', { cls: 'ai-organiser-text-muted', text: `${t.headingsFound} ${f.headings.join(' · ')}` });
            const lost = ([[f.rowsNotRead, t.rowsNotRead], [f.columnsNotRead, t.columnsNotRead], [f.unreadCells, t.formulasNotRead], [f.shortenedCells, t.cellsShortened], [f.mergesNotRead, t.mergesNotRead]] as const)
                .filter(([n]) => n > 0).map(([n, text]) => plural(text, n));
            if (lost.length > 0) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: `${place.title}: ${lost.join(' · ')}` });
        }
        // As the note will count them: only of the ticked sheets.
        const ticked = places.filter((p) => !row.skipSheets.has(p.n));
        const hidden = ([[counts.hidden, t.hiddenSheetCount], [ticked.reduce((n, p) => n + (p.sheet?.hiddenRows ?? 0), 0), t.hiddenRowCount],
            [ticked.reduce((n, p) => n + (p.sheet?.hiddenColumns ?? 0), 0), t.hiddenColumnCount]] as const).filter(([n]) => n > 0).map(([n, text]) => plural(text, n));
        if (hidden.length > 0) box.createEl('p', { cls: 'setting-item-description', text: `${t.leftOut} ${hidden.join(' · ')}` });
        if ((counts.sheetsNotRead ?? 0) > 0) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: plural(t.sheetsNotRead, counts.sheetsNotRead ?? 0) });
        this.drawReplace(box, opened, row, picked, key);
    }

    private drawSend(el: HTMLElement, opened: Opened): void {
        const t = this.t;
        const chosen = this.chosen();
        const buttons = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        let preview: Preview | null = null;
        if (chosen.length > 0 && !this.reading) {
            const got = this.service.preview(chosen);
            if (got.ok) preview = got.value;
            // A list that cannot be read as it is chosen says so itself, above.
            else if (!chosen.some((c) => { const facts = c.list ? this.service.listFacts(c.picked, c.list) : null; return facts !== null && !facts.ok && facts.error === got.error; })) el.insertBefore(el.createEl('p', { cls: 'ai-organiser-plaud-error', text: this.say(got.error), attr: { role: 'alert' } }), buttons);
        }
        const named = this.namedFiles();
        // Only files of the vault read with the meeting: nothing is read or compared, the note is made again with them.
        const wordsOnly = this.rows.length === 0 && this.wordsWait();
        const namedOnly = wordsOnly || (chosen.length === 0 && (named.agenda !== undefined || named.documents.length > 0));
        if (preview) this.drawSendText(el, buttons, preview);
        else if (namedOnly) el.insertBefore(el.createEl('p', { text: t.remakeNow }), buttons);
        const recipient = preview?.recipient ?? opened.recipient;
        const who = recipientName(recipient);
        const send = this.button(buttons, wordsOnly ? this.plugin.t.meetingJoin.updateNote : namedOnly ? (named.documents.length > 0 ? t.documentsSave : t.agendaSave) : t.sendTo.replace('{recipient}', who), 'send', () => this.send(), true);
        send.disabled = (preview === null && !namedOnly) || this.sending || this.removing || this.pasting.size > 0;
        this.button(buttons, t.cancel, 'close', () => this.close());
    }

    /**
     * What leaves the computer, in plain words and naming every kind of thing sent: this is what the person agrees to by pressing
     * Send. The exact counts are folded under Details.
     */
    private drawSendText(el: HTMLElement, buttons: HTMLElement, preview: Preview): void {
        const t = this.t;
        const say = (text: string, cls?: string): void => { el.insertBefore(el.createEl('p', { text, ...(cls ? { cls } : {}) }), buttons); };
        if (preview.files.length > 0) say(sendsLine(t, preview, this.documents()));
        const lists = listLines(t, preview);
        for (const line of lists.sends) say(line);
        const remake = this.willRemake();
        if (remake) say(t.remakeAfterAdd);
        if (preview.talkParts > 1 || (preview.lists?.talkParts ?? 0) > 1) say(t.longMeeting);
        const keptOut = preview.files.reduce((n, f) => n + f.keptOut, 0);
        if (keptOut > 0) say(plural(t.rowsKeptOut, keptOut), 'ai-organiser-plaud-warning');
        if (lists.keptOut > 0) say(plural(t.tasks.keptOut, lists.keptOut), 'ai-organiser-plaud-warning');
        const details = el.createEl('details');
        details.open = this.detailsOpen;
        details.createEl('summary', { text: t.details, attr: { 'data-ctl': 'send-details' } });
        if (preview.files.length > 0) {
            details.createEl('p', { cls: 'setting-item-description', text: t.requestCount.replace('{count}', String(preview.requests)) });
            if (preview.transcriptSends > 0) details.createEl('p', { cls: 'setting-item-description', text: plural(t.transcriptCount, preview.transcriptSends) });
        }
        if (remake) details.createEl('p', { cls: 'setting-item-description', text: t.remakeRequests });
        for (const line of lists.details) details.createEl('p', { cls: 'setting-item-description', text: line });
        this.parts.push(listen(details, 'toggle', () => { this.detailsOpen = details.open; }));
        el.insertBefore(details, buttons);
    }

    private drawWorking(el: HTMLElement): void {
        const t = this.t;
        const failed = this.phase === 'pictures-failed' || this.phase === 'find-failed' || this.phase === 'lists-failed' || this.phase === 'lists-approve';
        if (!failed) {
            el.createEl('p', { text: this.stepText() });
        }
        const buttons = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        if (this.phase === 'pictures-failed') {
            this.button(buttons, t.tryAgain, 'again', () => { this.error = null; void this.readPictures(); }, true);
            this.button(buttons, t.withoutPictures, 'skip', () => {
                const run = this.run;
                if (!run) return;
                const skipped = this.service.skipPictures(run);
                this.error = skipped.ok ? null : skipped.error;
                if (skipped.ok) void this.afterPictures(); else this.fail('choose', skipped.error);
            });
        }
        if (this.phase === 'lists-approve') {
            if (this.more.found > 0) el.insertBefore(el.createEl('p', { text: plural(t.tasks.foundSoFar, this.more.found) }), buttons);
            el.insertBefore(el.createEl('p', { text: plural(t.tasks.approve, this.more.extra) }), buttons);
        }
        // The number stands on the button: it is what this press sends.
        if (this.phase === 'lists-approve' || this.phase === 'lists-failed') this.button(buttons, plural(t.tasks.goOn, Math.min(this.more.extra, MAX_REQUESTS_PER_RUN)), 'again', () => { void this.compareLists(true); }, true);
        if (this.phase === 'find-failed') this.button(buttons, t.tryAgain, 'again', () => { this.error = null; void this.compare(); }, true);
        this.button(buttons, t.cancel, 'cancel', () => this.cancel());
    }

    /** Whether Add names a file or a picture with the meeting */
    private naming(pictures: readonly ReadPicture[]): boolean {
        const named = this.namedFiles();
        return pictures.some((p) => p.read && !p.attendees && !p.own) || named.agenda !== undefined || named.documents.length > 0;
    }

    /** Is there anything Add would put in or deal with, as the window stands now */
    private mayAdd(): boolean {
        const run = this.run;
        const pictures = run && this.service.agendaWithMeeting() ? this.service.pictures(run) : [];
        return !this.adding && (this.unticked.size < this.links.length || this.agendaFiles().length > 0 || this.naming(pictures) || pictures.some((p) => p.attendees && p.people.length > 0)
            || this.ownPages(run).some((p) => p.row.leaveOut === true || p.words.trim() !== '') || this.noText.length > 0 || this.lists.some((l) => l.adds));
    }

    private drawFound(el: HTMLElement): void {
        const t = this.t;
        const run = this.run;
        if (run) {
            for (const [i, file] of run.preview.files.entries()) {
                const kind = this.documents()[i]?.picked.doc.kind;
                if (kind === 'image' || kind === 'xlsx' || file.agenda || file.readOnly) continue;
                const text = t.comparedLine.replace('{name}', () => file.name).replace('{compared}', String(this.compared[i])).replace('{total}', String(file.places));
                el.createEl('p', { cls: 'setting-item-description', text });
            }
        }
        for (const name of this.noText) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: `${name}: ${this.say('meeting-docs-picture-empty')}`, attr: { role: 'alert' } });
        if (this.links.length === 0 && this.hasDocuments()) el.createEl('p', { text: t.noLinks });
        for (const link of this.links) {
            const card = el.createDiv({ cls: 'ai-organiser-meeting-docs-file' });
            const where = `${link.name} · ${placeWord(link.kind, link.unnamedSections)} ${link.place}${link.title ? ` · ${link.title}` : ''}${link.row !== undefined ? ` · ${t.rowMark.replace('{row}', String(link.row))}` : ''}`;
            const name = `${where}${link.hidden ? ` (${t.hiddenMark})` : ''} · ${formatClock(link.said.at)}`;
            this.checkbox(card, name, `link-${link.id}`, !this.unticked.has(link.id), (on) => {
                if (on) this.unticked.delete(link.id); else this.unticked.add(link.id);
                this.render();
            });
            for (const line of link.lines) {
                card.createDiv({ cls: 'ai-organiser-meeting-docs-text', text: `${lineLabel(link.kind, line.label)}: ${line.text}` });
                if (line.picture) {
                    const shown = link.kind === 'image' ? card.createDiv({ cls: 'ai-organiser-meeting-docs-screenshot', attr: { tabindex: '0' } }) : card;
                    for (const image of [line.picture, ...(line.more ?? [])]) {
                        shown.createEl('img', {
                            cls: 'ai-organiser-meeting-docs-picture',
                            attr: { src: `data:${image.mediaType};base64,${image.base64}`, alt: t.pictureAlt.replace('{place}', String(link.place)) },
                        });
                    }
                    card.createDiv({ cls: 'ai-organiser-plaud-warning', text: t.checkNumbers });
                }
            }
            card.createDiv({ cls: 'ai-organiser-text-muted', text: `${t.possiblyMeant.replace('{time}', formatClock(link.said.at))}: "${link.said.text}"` });
        }
        const pictures = run && this.service.agendaWithMeeting() ? this.service.pictures(run) : [];
        for (const picture of pictures) this.drawPicture(el, picture);
        for (const agenda of this.agendas) this.drawAgenda(el, agenda);
        for (const [i, list] of this.lists.entries()) drawListResult(el, this.tools, list, String(i));
        if ((this.naming(pictures) || this.ownPages(run).some((p) => p.row.leaveOut !== true && p.words.trim() !== '')) && this.service.agendaWithMeeting()) el.createEl('p', { text: t.remakeAfterAdd });
        const buttons = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        const add = this.button(buttons, t.addToNote, 'add', () => { void this.add(); }, true);
        add.disabled = !this.mayAdd();
        this.button(buttons, t.cancel, 'cancel', () => this.cancel()).disabled = this.adding;
    }

    private drawAgenda(el: HTMLElement, agenda: NonNullable<FoundLinks['agendas']>[number]): void {
        const card = el.createDiv({ cls: 'ai-organiser-meeting-docs-file' });
        if (agenda.points.length === 0) { card.createEl('p', { cls: 'ai-organiser-plaud-warning', text: `${agenda.name}: ${this.t.agendaNoPoints}` }); return; }
        this.checkbox(card, `${this.t.agendaCheck} · ${agenda.name}`, `agenda-result-${agenda.file}`, !this.agendasOff.has(agenda.file), (on) => {
            if (on) this.agendasOff.delete(agenda.file); else this.agendasOff.add(agenda.file);
            this.render();
        });
        for (const state of Object.keys(AGENDA_STATES) as Array<keyof typeof AGENDA_STATES>) {
            const points = agenda.points.filter((p) => p.state === state);
            if (points.length === 0) continue;
            card.createEl('strong', { text: `${AGENDA_STATES[state]} (${points.length})` });
            for (const p of points) {
                card.createDiv({ cls: 'ai-organiser-meeting-docs-text', text: p.words });
                if (p.said) card.createDiv({ cls: 'ai-organiser-text-muted', text: `${formatClock(p.said.at)}: "${p.said.text}"` });
            }
        }
        if (agenda.leftOut > 0) card.createEl('p', { cls: 'ai-organiser-plaud-warning', text: plural(this.t.agendaLeftOut, agenda.leftOut) });
    }

    private drawDone(el: HTMLElement): void {
        this.drawJoined(el);
        const said = this.doneText();
        if (said !== '') el.createEl('p', { text: said });
        const buttons = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        const meetingId = (this.invited ?? 0) > 0 ? this.plugin.plaudImport?.names.meetingOf(this.notePath) ?? null : null;
        if (meetingId !== null) {
            this.button(buttons, this.t.checkNames, 'check-names', () => { this.close(); void import('./MeetingNamesModal').then((m) => m.openMeetingNames(this.plugin, meetingId)); });
        }
        this.button(buttons, this.t.close, 'close', () => this.close(), true);
    }
}

/** The documents part of a press, as one sentence. */
function sendsLine(t: AIOrganiserPlugin['t']['meetingDocs'], preview: Preview, documents: readonly Chosen[]): string {
    const places = documents.reduce((n, c, i) => n + (c.picked.doc.kind === 'image' || c.picked.doc.kind === 'xlsx' ? 0 : preview.files[i]?.compared ?? 0), 0);
    const pictures = preview.files.reduce((n, f) => n + f.pictures, 0);
    const rows = preview.files.reduce((n, f) => n + f.rows, 0);
    // A picture that is only read sends no text of its own now: that goes with the note's remake.
    const compared = preview.files.reduce((n, f) => n + (f.readOnly ? 0 : f.pictures), 0);
    const text = [...(places > 0 ? [plural(t.placeTotal, places)] : []), ...(rows > 0 ? [plural(t.rowCount, rows)] : [])];
    const things = [
        ...(text.length > 0 ? [t.sendsText.replace('{what}', () => inWords(t, text))] : []),
        ...(pictures > 0 ? [plural(t.pictureCount, pictures), ...(compared > 0 ? [plural(t.sendsPictures, compared)] : [])] : []),
        ...(preview.transcriptSends > 0 ? [t.sendsTranscript] : []),
    ];
    return t.sends.replace('{things}', () => inWords(t, things));
}

function inWords(t: AIOrganiserPlugin['t']['meetingDocs'], items: readonly string[]): string {
    if (items.length < 2) return items[0] ?? '';
    const first = items.slice(0, -1).join(', ');
    const last = items[items.length - 1];
    return (items.length === 2 ? t.listTwo : t.listMore).replace('{first}', () => first).replace('{last}', () => last);
}

/** What leaves the computer for the shared task lists of a press, the counts for Details, and the tasks held back. */
function listLines(t: AIOrganiserPlugin['t']['meetingDocs'], preview: Preview): { sends: string[]; details: string[]; keptOut: number } {
    const lists = preview.lists;
    if (!lists) return { sends: [], details: [], keptOut: 0 };
    const read = lists.files.filter((f) => !f.picture);
    const sum = (of: 'compared' | 'all' | 'keptOut'): number => read.reduce((n, f) => n + f[of], 0);
    const fill = (text: string): string => text.replace('{tasks}', plural(t.tasks.taskCount, sum('compared'))).replace('{all}', plural(t.tasks.taskCount, sum('all')))
        .replace('{actions}', plural(t.tasks.actionCount, lists.actions));
    return {
        sends: [...(read.length > 0 ? [fill(sum('compared') > 0 ? t.tasks.sends : t.tasks.sendsNames)] : []), ...(read.length < lists.files.length ? [fill(t.tasks.sendsPicture)] : [])],
        details: [t.tasks.requests.replace('{first}', String(lists.first)).replace('{checks}', String(lists.checks)), ...(lists.talkSends > 0 ? [plural(t.tasks.transcriptCount, lists.talkSends)] : [])],
        keptOut: sum('keptOut'),
    };
}

/** The one way in: the command, the right-click item and the names window. */
export function openMeetingDocuments(plugin: AIOrganiserPlugin, notePath: string, options: MeetingDocumentsOptions = {}): void {
    new MeetingDocumentsModal(plugin.app, plugin, meetingDocuments(plugin), notePath, options).open();
}

function downloadsFolder(): string {
    const home = (window as unknown as { process?: { env: Record<string, string | undefined> } }).process?.env;
    const dir = home?.USERPROFILE ?? home?.HOME;
    return dir ? `${dir}/Downloads` : '';
}
