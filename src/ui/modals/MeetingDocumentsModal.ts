/**
 * "Add documents to this meeting": choose files, see what would be sent and to whom, press, tick the links found, add. It holds only
 * what is on screen; every rule, check and write is in `MeetingDocumentsService`. Closing the window drops the run.
 */
import { App, Modal, Platform, TFile } from 'obsidian';
import { NAMES_WAITING } from '../../services/meetingPipeline/processingJournal';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { plural } from '../../utils/plural';
import { AGENDA_STATES, lineLabel, placeWord } from '../../services/meetingPipeline/meetingDocs/documentBlock';
import { MAX_REQUESTS_PER_RUN } from '../../services/meetingPipeline/meetingDocs/documentLinks';
import { MAX_PASTED_PICTURE_BYTES, parseGoogleLink, PICTURE_EXTENSIONS, type GoogleDocument } from '../../services/meetingPipeline/meetingDocs/documentSources';
import type {
    Chosen, ComparisonRun, DocumentPick, FoundLink, FoundLinks, ListOptions, MeetingDocumentsService, Opened, PickedDocument, Preview,
    Named, Progress,
} from '../../services/meetingPipeline/meetingDocs/meetingDocumentsService';
import { meetingDocuments } from '../../services/meetingPipeline/meetingDocs/meetingDocumentsPorts';
import { formatClock } from '../../services/meetingPipeline/transcriptFile';
import { listen } from '../utils/domUtils';
import { logger } from '../../utils/logger';
import { openVaultFilePicker, tryNativeFilePicker } from '../utils/filePickers';
import { drawListOptions, drawListResult, ListChoices, type PanelTools } from '../components/TaskListPanel';
import type { ListStep } from '../../services/meetingPipeline/meetingDocs/taskListRun';
import { nameContainer } from '../utils/domUtils';
import { pad2 } from '../../utils/smallHelpers';

export const SLOW_FILE_MS = 60_000;
const EXTENSIONS = ['pptx', 'docx', 'pdf', 'xlsx', 'gslides', 'gdoc', 'ppt', 'doc', ...PICTURE_EXTENSIONS];

type Pick = DocumentPick;
const keyOf = (pick: Pick): string => ('vaultPath' in pick ? pick.vaultPath : 'diskPath' in pick ? pick.diskPath : pick.pasted.name);
const PASTED_TYPES: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** A picture from the clipboard or a drop, read when its turn comes. */
interface Incoming { type: string; /** Known before reading for a file; a larger one is never read. */ size?: number; read: () => Promise<Uint8Array> }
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
    /** The person's tick for "this is the agenda"; not set: the name decides. */
    agenda?: boolean;
}

/** A document that is compared point by point with the talk. A spreadsheet, a picture and a shared task list are not. */
function isAgenda(row: Row): boolean {
    const kind = (row.picked ?? row.shown)?.doc.kind;
    return kind !== undefined && kind !== 'xlsx' && kind !== 'image' && !row.list?.on && (row.agenda ?? /agenda/i.test(row.name));
}
type Phase = 'opening' | 'choose' | 'pictures' | 'comparing' | 'pictures-failed' | 'find-failed' | 'lists' | 'lists-approve' | 'lists-failed' | 'found' | 'done';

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
    /** The agenda was named in the note; the remake then reads it with the meeting */
    private agendaNamed = false;
    private documentsNamed = false;
    /** Saving the agenda or remaking the note: Send waits */
    private sending = false;
    /** The remake after the agenda was saved: running, done, or the code it failed with */
    private remake: 'running' | 'done' | 'after-names' | { failed: string } | null = null;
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
    private body!: HTMLElement;
    private live!: HTMLElement;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly service: MeetingDocumentsService, private readonly notePath: string) {
        super(app);
    }

    private get t(): AIOrganiserPlugin['t']['meetingDocs'] { return this.plugin.t.meetingDocs; }
    private say(code: string): string { return formatGuidance(describeError(this.plugin.t, code)); }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-meeting-docs');
        this.setTitle(this.t.title);
        this.live = this.contentEl.createDiv({ cls: 'ai-organiser-plaud-status', attr: { 'aria-live': 'polite', role: 'status' } });
        this.body = this.contentEl.createDiv();
        this.cleanups.push(listen(this.modalEl.ownerDocument, 'paste', (e) => { this.paste(e); }));
        this.render();
        void this.load();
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
            .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
            .flatMap((item) => { const file = item.getAsFile(); return file ? [{ type: file.type, size: file.size, read: async () => new Uint8Array(await file.arrayBuffer()) }] : []; });
        // A copy that carries its pictures as files has them above; only without those are the ones inside its text taken.
        const inText = files.length > 0 ? { pictures: [], skipped: 0 } : picturesInHtml(textOf('text/html'));
        const all = [...files, ...inText.pictures];
        if (all.length === 0 && inText.skipped === 0) return;
        event.preventDefault();
        if (inText.skipped > 0) { this.error = 'meeting-docs-too-much'; this.render(); }
        if (all.length > 0) this.takePictures(all);
    }

    /** Pictures dropped on the paste area, as if pasted. */
    private drop(event: DragEvent): void {
        if (this.closed || this.phase !== 'choose' || !this.opened) return;
        const files: Incoming[] = Array.from(event.dataTransfer?.files ?? [])
            .filter((file) => file.type.startsWith('image/'))
            .map((file) => ({ type: file.type, size: file.size, read: async () => new Uint8Array(await file.arrayBuffer()) }));
        event.preventDefault();
        if (files.length === 0) { this.error = 'meeting-docs-picture-unreadable'; this.render(); return; }
        this.takePictures(files);
    }

    private takePictures(files: readonly Incoming[]): void {
        const at = new Date();
        // Named before anything is awaited, so two pastes in one second keep their order and their own names.
        const named = files.map((file) => {
            const ext = PASTED_TYPES[file.type];
            if (!ext) return null;
            const taken = new Set([...this.pasting, ...this.rows.map((r) => r.name)]);
            const name = pastedName(at, ext, taken);
            this.pasting.add(name);
            return { file, name };
        });
        if (named.some((n) => n === null)) { this.error = 'meeting-docs-picture-unreadable'; this.render(); }
        this.render();
        this.pasteQueue = this.pasteQueue.then(async () => {
            for (const one of named) {
                if (!one) continue;
                let bytes: Uint8Array | null;
                // Too large is said before it is read, so a huge file is never pulled into memory.
                if ((one.file.size ?? 0) > MAX_PASTED_PICTURE_BYTES) { this.pasting.delete(one.name); this.error = 'meeting-docs-picture-too-large'; this.render(); continue; }
                try { bytes = await one.file.read(); } catch (error: unknown) {
                    logger.warn('MeetingDocs', `Picture not read: ${error instanceof Error ? error.message : 'unknown'}`);
                    bytes = null;
                }
                if (this.closed) return;
                this.pasting.delete(one.name);
                // A picture that could not be read is said once and left out; the others still come.
                if (bytes === null) { this.error = 'meeting-docs-picture-unreadable'; this.render(); continue; }
                if (bytes.length > MAX_PASTED_PICTURE_BYTES) { this.error = 'meeting-docs-picture-too-large'; this.render(); continue; }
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
    }

    private async load(): Promise<void> {
        const opened = await this.service.open(this.notePath);
        if (this.closed) return;
        this.opened = opened.ok ? opened.value : null;
        this.error = opened.ok ? null : opened.error;
        this.phase = 'choose';
        this.render();
    }

    // ---- choosing files ----------------------------------------------------------------------------------------------------------

    private addPick(pick: Pick, name: string): void {
        const key = keyOf(pick);
        if (this.rows.some((r) => keyOf(r.pick) === key)) return;
        const row: Row = { pick, name, options: { notes: false, hidden: false }, pictures: true, replace: true, skipSheets: new Set() };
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
        const read = await this.service.read(row.pick, { ...row.options, signal: stop.signal });
        // A later read took over, or the window is gone.
        if (this.closed || this.reading !== stop) return;
        this.stopSlowTimer();
        this.reading = null;
        this.slow = false;
        if (read.ok) { row.picked = read.value; row.shown = read.value; } else row.error = read.error;
        if (read.ok && this.opened?.lists && (read.value.doc.kind === 'xlsx' || read.value.doc.kind === 'image') && !row.list) {
            const list = this.service.suggestList(read.value);
            if (list) row.list = { on: list.planner, options: list.options };
        }
        this.render();
        const waiting = this.rows.find((r) => !r.picked && !r.error);
        if (waiting) void this.readRow(waiting);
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
        await this.load();
        this.removing = false;
        this.render();
        if (!removed.ok) { this.error = removed.error; this.render(); }
    }

    // ---- sending -----------------------------------------------------------------------------------------------------------------

    /** A deck or report read with the meeting as context: named in the note, never compared or copied here. */
    private isContext(row: Row): boolean {
        return row.picked !== undefined && !isAgenda(row) && !row.list?.on && this.service.contextDocument(row.picked);
    }

    private chosen(): Chosen[] {
        // An agenda or a document read with the meeting is not compared here: it is named in the note and read at the next remake.
        const asAgenda = (r: Row): boolean => isAgenda(r) && !this.service.agendaWithMeeting();
        return this.rows.filter((r) => !(this.service.agendaWithMeeting() && isAgenda(r)) && !this.isContext(r)).flatMap((r) => (r.picked ? [{ picked: r.picked, pictures: r.pictures, skipSheets: [...r.skipSheets], ...(r.list?.on ? { list: r.list.options } : {}), ...(asAgenda(r) ? { agenda: true as const } : {}) }] : []));
    }

    /** Files that are compared as documents: the numbers of the run's files count only these. */
    private documents(): Chosen[] { return this.chosen().filter((c) => !c.list); }

    private send(): void {
        if (this.sending) return;
        this.sending = true;
        this.render();
        void this.sendAll().finally(() => { this.sending = false; if (!this.closed) this.render(); });
    }

    /** With files read with the meeting: first the agenda and documents are named in the note, then the rest is compared as before. */
    private async sendAll(): Promise<void> {
        const agenda = this.service.agendaWithMeeting() ? this.rows.find((r) => r.picked && isAgenda(r)) : undefined;
        const context = this.rows.filter((r) => this.isContext(r));
        if ((agenda?.picked || context.length > 0) && this.opened) {
            const opened = this.opened;
            const named = (r: Row): Named | null => {
                if (!r.picked) return null;
                const old = opened.sources.find((s) => s.name === r.name);
                return { picked: r.picked, ...(old ? { replaceId: old.id } : {}) };
            };
            const agendaNamed = agenda ? named(agenda) : null;
            const saved = await this.service.nameWithMeeting(this.notePath, { ...(agendaNamed ? { agenda: agendaNamed } : {}), documents: context.flatMap((r) => { const n = named(r); return n ? [n] : []; }) });
            if (this.closed) return;
            if (!saved.ok) { this.error = saved.error; this.render(); return; }
            this.agendaNamed = agendaNamed !== null;
            this.documentsNamed = context.length > 0;
            if (this.chosen().length === 0) { this.error = null; this.phase = 'done'; this.render(); await this.remakeNote(); return; }
        }
        const run = this.service.confirm(this.chosen());
        if (!run.ok) { this.error = run.error; this.render(); return; }
        this.run = run.value;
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

    /** After the agenda was saved: the note is made again, so the agenda line is in it. The person's actions are kept, as with Regenerate. */
    private async remakeNote(): Promise<void> {
        const runtime = this.plugin.plaudImport;
        if ((!this.agendaNamed && !this.documentsNamed) || !runtime || this.remake === 'running') return;
        this.remake = 'running';
        this.render();
        const made = await runtime.processing.regenerate(this.notePath);
        // The note was made, but its agenda gave no line: say why, not that the line was added.
        const problem = made.ok ? runtime.processing.agendaProblemOf(this.notePath) : null;
        // The meeting waits for the names of its speakers: what was saved is used when they are named, so nothing is remade now.
        this.remake = !made.ok ? (made.error === NAMES_WAITING ? 'after-names' : { failed: made.error }) : problem ? { failed: problem } : 'done';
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
        await this.compare();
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
        const ready = this.rows.filter((r) => r.picked && !r.list?.on);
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
        const added = await (agendas.length > 0 ? this.service.add(run, chosen, replace, lists, agendas)
            : lists.length > 0 ? this.service.add(run, chosen, replace, lists) : this.service.add(run, chosen, replace));
        this.adding = false;
        if (this.closed || this.run !== run) return;
        if (!added.ok) { this.error = added.error; this.render(); return; }
        this.added = added.value.added;
        this.listsAdded = added.value.lists ?? 0;
        this.agendaAdded = agendas.length > 0;
        this.run = null;
        this.error = null;
        this.phase = 'done';
        this.render();
        await this.remakeNote();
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
        else if (this.phase === 'choose') this.drawChoose(this.body);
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

    private hasDocuments(): boolean { return this.run?.preview.files.some((f) => !f.agenda) ?? false; }
    private agendaFiles(): number[] { return this.agendas.filter((a) => a.points.length > 0 && !this.agendasOff.has(a.file)).map((a) => a.file); }
    private listCounts(): string[] {
        if (this.lists.length === 0) return [];
        const sum = (of: 'changes' | 'questions'): number => this.lists.reduce((n, l) => n + l.counts()[of], 0);
        return [plural(this.t.tasks.changesFound, sum('changes')), plural(this.t.tasks.questionsFound, sum('questions'))];
    }
    private doneText(): string {
        return [
            ...(this.added > 0 || (this.listsAdded === 0 && !this.agendaAdded && !this.agendaNamed && !this.documentsNamed) ? [plural(this.t.added, this.added)] : []),
            ...(this.agendaAdded ? [this.t.agendaAdded] : []), ...(this.agendaNamed ? [this.t.agendaNamed] : []), ...(this.documentsNamed ? [this.t.documentsNamed] : []), ...(this.listsAdded > 0 ? [this.t.tasks.added] : []),
            ...(this.remake === 'running' ? [this.documentsNamed ? this.t.documentsRemaking : this.t.agendaRemaking] : this.remake === 'done' ? [this.documentsNamed ? this.t.documentsRemade : this.t.agendaRemade] : this.remake === 'after-names' ? [this.t.madeAfterNames] : this.remake ? [this.say(this.remake.failed)] : []),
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
            }
        }
        this.drawSuggestions(el, opened);
        const pickers = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        this.button(pickers, t.chooseFile, 'choose-file', () => { void this.chooseFromDisk(); });
        this.button(pickers, t.chooseVault, 'choose-vault', () => this.chooseFromVault());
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
        if (this.drawAsList(box, opened, row, picked, key)) return;
        if (d.kind !== 'xlsx' && d.kind !== 'image') {
            this.checkbox(box, t.isAgenda, `agenda-${key}`, isAgenda(row), (on) => { row.agenda = on; this.render(); });
        }
        if (d.kind === 'xlsx') { this.drawSheets(box, opened, row, picked, key); return; }
        const word = placeWord(d.kind, d.unnamedSections);
        const counted = { Sheet: t.sheetCount, Picture: t.pictureCount, Slide: t.slideCount, Page: t.pageCount, Section: t.sectionCount, Part: t.partCount }[word] ?? t.partCount;
        const facts = [plural(counted, d.places.length)];
        if (counts.charts > 0) facts.push(plural(t.chartCount, counts.charts));
        if (counts.hidden > 0) facts.push(plural(t.hiddenCount, counts.hidden));
        if (counts.unread > 0) facts.push(plural(t.notReadCount, counts.unread));
        box.createEl('p', { cls: 'setting-item-description', text: facts.join(' · ') });
        const options = box.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
        if ('pasted' in row.pick) box.createEl('p', { cls: 'setting-item-description', text: t.pastedNotSaved });
        if (d.kind === 'image') {
            if (!opened.pictures) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say('meeting-docs-picture-needs-vision') });
        } else if (this.isContext(row)) {
            box.createEl('p', { cls: 'setting-item-description', text: t.readWithMeeting });
        } else if (d.pictures.length > 0 && !isAgenda(row)) {
            const tick = this.checkbox(options, plural(t.readPictures, d.pictures.length), `pictures-${key}`, opened.pictures && row.pictures, (on) => { row.pictures = on; this.render(); });
            if (!opened.pictures) { tick.disabled = true; box.createEl('p', { cls: 'setting-item-description', text: t.noPictureReading }); }
        }
        if (d.kind === 'pdf') box.createEl('p', { cls: 'setting-item-description', text: t.pdfOrder });
        if (d.hasNotes || row.options.notes) this.checkbox(options, t.speakerNotes, `notes-${key}`, row.options.notes, (on) => { row.options.notes = on; this.reread(row); });
        if (counts.hidden > 0) this.checkbox(options, t.hiddenSlides, `hidden-${key}`, row.options.hidden, (on) => { row.options.hidden = on; this.reread(row); });
        this.drawReplace(options, opened, row, picked, key);
    }

    /** The tick that makes a file a shared task list, and its options; false: it is drawn as a document. */
    private drawAsList(box: HTMLElement, opened: Opened, row: Row, picked: PickedDocument, key: string): boolean {
        const list = row.list;
        if (!list || !opened.lists) return false;
        this.drawWhatIsThis(box, row, list, key);
        if (!list.on) return false;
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

    /** One choice per file that could be either: a document, or the team's list whose tasks are compared one by one. */
    private drawWhatIsThis(box: HTMLElement, row: Row, list: NonNullable<Row['list']>, key: string): void {
        const t = this.t;
        const set = box.createEl('fieldset', { cls: 'ai-organiser-meeting-docs-what' });
        const legend = set.createEl('legend', { text: t.whatIsThis });
        legend.createSpan({ cls: 'ai-organiser-visually-hidden', text: ` ${row.name}` });
        const at = this.rows.indexOf(row);
        const radio = (label: string, control: string, on: boolean): HTMLInputElement => {
            const wrap = set.createEl('label', { cls: 'ai-organiser-meeting-docs-check' });
            const input = wrap.createEl('input', { attr: { type: 'radio', name: `ai-organiser-what-${at}`, 'data-ctl': `what-${control}-${key}` } });
            input.checked = list.on === on;
            wrap.createSpan({ text: label });
            this.parts.push(listen(input, 'change', () => { list.on = on; this.render(); }));
            return input;
        };
        radio(t.asDocument, 'document', false);
        const asList = radio(t.tasks.asList, 'list', true);
        if (!list.on) return;
        const help = `ai-organiser-meeting-docs-what-help-${at}`;
        asList.setAttribute('aria-describedby', help);
        set.createEl('p', { cls: 'setting-item-description', text: t.tasks.asListHelp, attr: { id: help } });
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
        if (preview) this.drawSendText(el, buttons, preview);
        const recipient = preview?.recipient ?? opened.recipient;
        const who = [recipient.provider, recipient.deployment].filter((x) => x !== '').join(' · ');
        // Only an agenda that is read with the meeting: nothing is sent now.
        const hasContext = this.rows.some((r) => this.isContext(r));
        const agendaOnly = chosen.length === 0 && this.service.agendaWithMeeting() && (hasContext || this.rows.some((r) => r.picked && isAgenda(r)));
        const send = this.button(buttons, agendaOnly ? (hasContext ? t.documentsSave : t.agendaSave) : t.sendTo.replace('{recipient}', who), 'send', () => this.send(), true);
        send.disabled = (preview === null && !agendaOnly) || this.sending || this.removing || this.pasting.size > 0;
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
        if (preview.talkParts > 1 || (preview.lists?.talkParts ?? 0) > 1) say(t.longMeeting);
        const keptOut = preview.files.reduce((n, f) => n + f.keptOut, 0);
        if (keptOut > 0) say(plural(t.rowsKeptOut, keptOut), 'ai-organiser-plaud-warning');
        if (lists.keptOut > 0) say(plural(t.tasks.keptOut, lists.keptOut), 'ai-organiser-plaud-warning');
        const details = el.createEl('details');
        details.open = this.detailsOpen;
        details.createEl('summary', { text: t.details, attr: { 'data-ctl': 'send-details' } });
        if (preview.files.length > 0) {
            details.createEl('p', { cls: 'setting-item-description', text: t.requestCount.replace('{count}', String(preview.requests)) });
            details.createEl('p', { cls: 'setting-item-description', text: plural(t.transcriptCount, preview.transcriptSends) });
        }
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
                if (skipped.ok) void this.compare(); else this.fail('choose', skipped.error);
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

    private drawFound(el: HTMLElement): void {
        const t = this.t;
        const run = this.run;
        if (run) {
            for (const [i, file] of run.preview.files.entries()) {
                const kind = this.documents()[i]?.picked.doc.kind;
                if (kind === 'image' || kind === 'xlsx' || file.agenda) continue;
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
        for (const agenda of this.agendas) this.drawAgenda(el, agenda);
        for (const [i, list] of this.lists.entries()) drawListResult(el, this.tools, list, String(i));
        const buttons = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        const add = this.button(buttons, t.addToNote, 'add', () => { void this.add(); }, true);
        add.disabled = this.adding || (this.unticked.size === this.links.length && this.agendaFiles().length === 0 && !this.lists.some((l) => l.adds));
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
        el.createEl('p', { text: this.doneText() });
        this.button(el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' }), this.t.close, 'close', () => this.close(), true);
    }
}

/** The documents part of a press, as one sentence. */
function sendsLine(t: AIOrganiserPlugin['t']['meetingDocs'], preview: Preview, documents: readonly Chosen[]): string {
    const places = documents.reduce((n, c, i) => n + (c.picked.doc.kind === 'image' || c.picked.doc.kind === 'xlsx' ? 0 : preview.files[i]?.compared ?? 0), 0);
    const pictures = preview.files.reduce((n, f) => n + f.pictures, 0);
    const rows = preview.files.reduce((n, f) => n + f.rows, 0);
    const text = [...(places > 0 ? [plural(t.placeTotal, places)] : []), ...(rows > 0 ? [plural(t.rowCount, rows)] : [])];
    const things = [
        ...(text.length > 0 ? [t.sendsText.replace('{what}', () => inWords(t, text))] : []),
        ...(pictures > 0 ? [plural(t.pictureCount, pictures), plural(t.sendsPictures, pictures)] : []),
        t.sendsTranscript,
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
        details: [t.tasks.requests.replace('{first}', String(lists.first)).replace('{checks}', String(lists.checks)), ...(sum('compared') > 0 ? [plural(t.tasks.transcriptCount, lists.talkSends)] : [])],
        keptOut: sum('keptOut'),
    };
}

/** The one way in: the command, the right-click item and the names window. */
export function openMeetingDocuments(plugin: AIOrganiserPlugin, notePath: string): void {
    new MeetingDocumentsModal(plugin.app, plugin, meetingDocuments(plugin), notePath).open();
}

function downloadsFolder(): string {
    const home = (window as unknown as { process?: { env: Record<string, string | undefined> } }).process?.env;
    const dir = home?.USERPROFILE ?? home?.HOME;
    return dir ? `${dir}/Downloads` : '';
}
