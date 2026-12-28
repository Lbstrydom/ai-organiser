/**
 * Import the waiting files of one book or notebook into its note. The files are read newest first; an older one only adds
 * what the newer ones lack and never replaces anything.
 *
 * Order of work, so that a cancel or a failure loses nothing and a second run doubles nothing: each AI reading is saved as
 * soon as it arrives; then the pictures are created; then the note is created or edited; only then is the record updated.
 */
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { buildFrontmatter, updateFrontmatterInContent, type KindleHighlightStyle } from '../kindle/kindleNoteBuilder';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import type { ScribePictures } from './scribeDocument';
import type { BookItem, ParsedBook, ParsedNotebook } from './scribeParse';
import { baseName, planFile, type Hash, type Planned } from './scribePlan';
import {
    applyUpdate, continues, crossedOutMaths, findBlocks, itemBody, pageBody, renderBlock, namesSource, safeReading, unchanged, wordsOf, writtenText, type ResolveLink,
    type NoteBlock, type NoteUpdate,
} from './scribeNote';
import type { Block, RecordPort, ScribeRecord, Source } from './scribeRecord';

export interface ImportFile {
    name: string;
    sha: string;
    mtime: number;
    parsed: ParsedBook | ParsedNotebook;
}

export interface NotePort {
    exists(path: string): boolean;
    read(path: string): Promise<string>;
    /** The path of the note that names this book or notebook in its properties, if one is in the Kindle folder. */
    find(sourceId: string, kind: 'book' | 'notebook'): Promise<string | null>;
    /** Notes of this book made by another importer. */
    others(asin: string): Promise<string[]>;
    /** A free path for a new note of this name. */
    freePath(name: string): Promise<string>;
    create(path: string, content: string): Promise<Result<void>>;
    edit(path: string, baseline: string, recompute: (current: string) => string): Promise<Result<void>>;
    /** Create a picture unless one is already there; returns its vault path. */
    picture(notePath: string, fileName: string, bytes: Uint8Array): Promise<Result<string>>;
    resolve: ResolveLink;
}

export interface ImportEnv {
    record: RecordPort;
    notes: NotePort;
    hash: Hash;
    /** The pictures of a file of this run; opened when first asked for. */
    pictures(sha: string): Promise<Result<ScribePictures>>;
    /** Read one picture with the person's AI. `err('scribe-cancelled')` stops the run, `err('scribe-declined')` is the service's refusal. */
    read(picture: Uint8Array, kind: 'handwriting' | 'page', signal?: AbortSignal): Promise<Result<string>>;
    style: KindleHighlightStyle;
    cover: boolean;
    now(): number;
    /** A look at the folder, not the person's click: the note is not written. */
    looking?: boolean;
    text: { unread: string; declined: string; newReading: string; picture: string; openFull: string; aiRead: string };
}

/** `text` lets a block written without a reading be told apart when the record is lost. */
export type PlanEnv = Pick<ImportEnv, 'record' | 'notes' | 'hash'> & Partial<Pick<ImportEnv, 'text'>>;

export interface ImportReport {
    notePath: string;
    created: boolean;
    added: number;
    updated: number;
    unread: number;
    /** Blocks the AI service declined to read, and how many pictures of them. They stay unread in the note. */
    declined: string[];
    declinedPictures: number;
    /** A file declared more items than could be read. */
    incomplete: boolean;
}

interface Task extends Planned {
    file: ImportFile;
    /** Block ids of the file it comes from, in file order. */
    fileIds: string[];
    retry?: boolean;
}

export interface SourcePlan {
    sourceId: string;
    kind: 'book' | 'notebook';
    title: string;
    notePath: string | null;
    content: string;
    source?: Source;
    known: Block[];
    tasks: Task[];
    files: Array<{ file: ImportFile; ids: string[] }>;
    /** Blocks not yet in the note. */
    fresh: number;
    /** Blocks that are in the note without a reading. */
    unread: number;
    /** The note is one the person had already; only what it lacks is added. */
    adopted: boolean;
    /** Highlights whose words that note already has: recorded, never written. */
    present: Task[];
    /** Pictures that would be sent to the AI. */
    pictures: number;
    /** Pictures an earlier, stopped run read: kept, not in the note yet, not sent again. */
    alreadyRead: number;
    incomplete: boolean;
}

const needsReading = (task: Task): boolean => {
    const { parsed } = task.file;
    if (parsed.kind === 'notebook') return !parsed.pages[task.candidate.index].blank;
    const item = parsed.items[task.candidate.index];
    return item.kind === 'note' && item.ink.length > 0;
};

/** One picture per page, or per part of a handwritten note. */
const partsOf = ({ file: { parsed }, candidate }: Task): number => (parsed.kind === 'notebook' ? 1 : parsed.items[candidate.index].ink.length);

/** How many pictures of this block are still to be read. */
function missingReadings(task: Task, readings: ScribeRecord['readings']): number {
    const parts = partsOf(task);
    let missing = 0;
    for (let n = 0; n < parts; n++) if (readings[n === 0 ? task.id : `${task.id}-${n}`] === undefined) missing++;
    return missing;
}

export const titleOf = (file: ImportFile): string => (file.parsed.kind === 'book' ? file.parsed.title : baseName(file.name));

/**
 * The note of a book or notebook: the one at the recorded path only while it is still that note (filing frees the name, and another
 * note may take it), else wherever it is.
 */
export async function noteOf(notes: NotePort, source: { notePath: string; adopted?: boolean; blocks: ReadonlyArray<{ id: string }> } | undefined, sourceId: string, kind: 'book' | 'notebook'): Promise<string | null> {
    const at = source && notes.exists(source.notePath) ? source.notePath : null;
    const content = at ? await notes.read(at) : '';
    const ids = new Set(source?.blocks.map((b) => b.id));
    if (at && findBlocks(content).some((f) => f.marks.some((m) => ids.has(m.id)))) return at;
    // A book note taken over from another importer may name its book only in its links, with no block of ours yet.
    const named = (): boolean => namesSource(readFrontmatterRecord(content) ?? undefined, sourceId, kind)
        || (source?.adopted === true && kind === 'book' && content.includes(`asin=${sourceId.slice('book-'.length)}`));
    return (await notes.find(sourceId, kind)) ?? (at && named() ? at : null);
}

async function planSourceNow(env: PlanEnv, sourceId: string, files: readonly ImportFile[], into?: string): Promise<Result<SourcePlan>> {
    const loaded = await env.record.load();
    if (!loaded.ok) return err(loaded.error);
    const record: ScribeRecord = loaded.value;
    const kind = files[0].parsed.kind;
    const source = record.sources[sourceId];
    let notePath: string | null = into ?? (await noteOf(env.notes, source, sourceId, kind));
    const adopted = into !== undefined || (source?.adopted === true && notePath !== null);
    const content = notePath ? await env.notes.read(notePath) : '';
    // A record whose note is gone starts a new note with everything.
    const known: Block[] = notePath && (into === undefined || into === source?.notePath) ? [...(source?.blocks ?? [])] : [];
    for (const found of findBlocks(content)) {
        for (const mark of found.marks) {
            if (known.some((b) => b.id === mark.id)) continue;
            known.push({ id: mark.id, fp: mark.fp, kind: kind === 'book' ? 'highlight' : 'page', ...(env.text && [env.text.unread, env.text.declined].some((t) => found.body.includes(t)) ? { unread: true } : {}), ...(mark.superseded ? { supersededBy: found.marks[0].id, supersededAt: Number.MAX_SAFE_INTEGER } : {}) });
        }
    }

    const tasks: Task[] = [];
    const planned: SourcePlan['files'] = [];
    let newest = notePath ? source?.newestMtime ?? 0 : 0;
    const working = [...known];
    for (const file of files) {
        const plan = await planFile(file.parsed, sourceId, working, file.mtime, file.mtime >= newest, env.hash);
        newest = Math.max(newest, file.mtime);
        planned.push({ file, ids: plan.ids });
        for (const add of plan.added) {
            tasks.push({ ...add, file, fileIds: plan.ids });
            working.push({ ...add.candidate, id: add.id });
            if (add.replaces) {
                const at = working.indexOf(add.replaces);
                if (at >= 0) working[at] = { ...add.replaces, supersededBy: add.id, supersededAt: file.mtime };
            }
        }
        for (const unread of plan.unread) {
            if (!tasks.some((t) => t.id === unread.id)) tasks.push({ ...unread, file, fileIds: plan.ids, retry: true });
        }
    }
    const present: Task[] = [];
    if (into !== undefined && kind === 'book') {
        const flat = (text: string): string => text.normalize('NFC').replace(/^\s*>\s?/gm, '').replace(/\s+/g, ' ').toLowerCase();
        const have = flat(content);
        for (const task of [...tasks]) {
            const { parsed } = task.file;
            if (parsed.kind !== 'book') continue;
            const item = parsed.items[task.candidate.index];
            // A few words can stand anywhere in a note; only a passage counts as already there.
            if ((item.kind !== 'highlight' && item.kind !== 'underline') || item.text.length < 15 || !have.includes(flat(item.text))) continue;
            tasks.splice(tasks.indexOf(task), 1);
            present.push(task);
        }
    }
    return ok({
        sourceId, kind, title: titleOf(files[0]), notePath, content, source: known.length > 0 ? source : undefined, known, tasks, files: planned, adopted, present,
        fresh: tasks.filter((t) => !t.retry).length,
        unread: tasks.filter((t) => t.retry).length,
        pictures: tasks.filter((t) => needsReading(t)).reduce((n, t) => n + missingReadings(t, record.readings), 0),
        alreadyRead: tasks.filter((t) => needsReading(t)).reduce((n, t) => n + partsOf(t) - missingReadings(t, record.readings), 0),
        incomplete: files.some((f) => !f.parsed.complete),
    });
}

/** Block body per task, or the joined passage for its first task. */
interface Built { task: Task; block: NoteBlock; unread: boolean; declined?: number; alsoIds: Task[]; /** Holds words an AI read. */ ai?: boolean }

const COVER = (width: number, height: number): [number, number, number, number] => [width * 0.04, height - 262, width * 0.19, height - 44];

async function build(env: ImportEnv, plan: SourcePlan, notePath: string, signal: AbortSignal | undefined, onProgress: (done: number, total: number) => void): Promise<Result<Built[]>> {
    const loaded = await env.record.load();
    if (!loaded.ok) return err(loaded.error);
    const readings = { ...loaded.value.readings };
    const built: Built[] = [];
    let done = 0;
    /** Pictures the AI service declined. */
    let declined = 0;

    const reading = async (task: Task, picture: () => Promise<Result<Uint8Array>>, kind: 'handwriting' | 'page'): Promise<Result<string | null>> => {
        const cached = readings[task.id];
        if (cached !== undefined) return ok(cached);
        if (signal?.aborted) return err('scribe-cancelled');
        const bytes = await picture();
        if (!bytes.ok) return bytes;
        const answer = await env.read(bytes.value, kind, signal);
        onProgress(++done, plan.pictures);
        if (!answer.ok) {
            if (answer.error === 'scribe-declined') declined++;
            return answer.error === 'scribe-cancelled' ? err(answer.error) : ok(null);
        }
        const safe = crossedOutMaths(safeReading(answer.value));
        const saved = await env.record.change((r) => { r.readings[task.id] = safe; });
        if (!saved.ok) return err(saved.error);
        readings[task.id] = safe;
        return ok(safe);
    };

    for (const task of plan.tasks) {
        const { parsed, sha } = task.file;
        const rendered = async (page: number, box: [number, number, number, number] | null, width: number): Promise<Result<Uint8Array>> => {
            const pictures = await env.pictures(sha);
            if (!pictures.ok) return pictures;
            try { return ok(await pictures.value.render(page, box, width)); } catch { return err('scribe-pdf-unreadable'); }
        };
        const mark = { id: task.id, fp: task.candidate.fp };

        if (parsed.kind === 'notebook') {
            const page = parsed.pages[task.candidate.index];
            const bytes = await rendered(task.candidate.index, null, 1240);
            if (!bytes.ok) return bytes;
            const before = declined;
            const answer = page.blank ? ok<string | null>('') : await reading(task, () => Promise.resolve(bytes), 'page');
            if (!answer.ok) return err(answer.error);
            const stored = await env.notes.picture(notePath, `${task.id}.jpg`, bytes.value);
            if (!stored.ok) return stored;
            const why = declined > before ? env.text.declined : env.text.unread;
            built.push({ task, unread: answer.value === null, ai: !page.blank && answer.value !== null, declined: declined - before, alsoIds: [], block: { marks: [mark], body: pageBody(page.number, stored.value, answer.value ?? why, answer.value === null, env.text) } });
            continue;
        }

        const item: BookItem = parsed.items[task.candidate.index];
        if (item.kind === 'note' && item.ink.length > 0) {
            const links: string[] = [];
            const answers: Array<string | null> = [];
            const before = declined;
            for (const [n, part] of item.ink.entries()) {
                const pad = 12;
                const box: [number, number, number, number] = [part.box[0] - pad, part.box[1] - pad, part.box[2] + pad, part.box[3] + pad];
                const bytes = await rendered(part.page, box, 700);
                if (!bytes.ok) return bytes;
                const answer = await reading(n === 0 ? task : { ...task, id: `${task.id}-${n}` }, () => Promise.resolve(bytes), 'handwriting');
                if (!answer.ok) return err(answer.error);
                answers.push(answer.value);
                const stored = await env.notes.picture(notePath, `${task.id}-${n}.jpg`, bytes.value);
                if (!stored.ok) return stored;
                // Shown at the size it was written: the box is in the page's own units.
                links.push(`![[${stored.value}|${Math.round(Math.min(700, box[2] - box[0]))}]]`);
            }
            const unread = answers.some((a) => a === null);
            const words = declined > before ? env.text.declined : unread ? env.text.unread : answers.join(' ');
            const body = itemBody(item, '', env.style, links.join('\n\n'), words);
            built.push({ task, unread, ai: !unread, declined: declined - before, alsoIds: [], block: { marks: [mark], body, ...(item.chapter ? { chapter: item.chapter } : {}) } });
            continue;
        }

        const previous = built[built.length - 1];
        const last = previous ? previous.alsoIds[previous.alsoIds.length - 1] ?? previous.task : undefined;
        if (previous && last && !task.retry && last.file === task.file && last.candidate.index === task.candidate.index - 1
            && continues((parsed.items[last.candidate.index]), item)) {
            previous.alsoIds.push(task);
            previous.block.marks.push(mark);
            const ids = [previous.task, ...previous.alsoIds].map((t) => parsed.items[t.candidate.index].text);
            previous.block.body = itemBody(parsed.items[previous.task.candidate.index], ids.join(' '), env.style);
            continue;
        }
        built.push({ task, unread: false, alsoIds: [], block: { marks: [mark], body: itemBody(item, item.text, env.style), ...(item.chapter ? { chapter: item.chapter } : {}) } });
    }
    return ok(built);
}

async function newNote(env: ImportEnv, plan: SourcePlan, notePath: string, built: readonly Built[]): Promise<Result<string>> {
    const main = plan.files[0].file;
    const { parsed } = main;
    const parts: string[] = [];
    if (parsed.kind === 'book') {
        const items = plan.tasks.length;
        parts.push(buildFrontmatter({ asin: parsed.asin, title: parsed.title, author: parsed.author, highlightCount: items, highlights: [] }));
        parts.push(`*by ${parsed.author}*\n`);
        if (built.some((b) => b.ai)) parts.push(`*${env.text.aiRead}*\n`);
        if (env.cover) {
            const pictures = await env.pictures(main.sha);
            if (!pictures.ok) return pictures;
            const bytes = await pictures.value.render(0, COVER(1036, 1372), 200).catch(() => null);
            if (bytes) {
                const stored = await env.notes.picture(notePath, 'cover.jpg', bytes);
                if (!stored.ok) return stored;
                parts.push(`![[${stored.value}]]\n`);
            }
        }
        // Chapter headings stand at the same level: one empty heading above the first would say nothing.
        if (!built.some((b) => b.block.chapter)) parts.push('## Highlights\n');
    } else {
        parts.push(`---\ntitle: ${JSON.stringify(plan.title)}\nsource: kindle-scribe\nkindle_notebook: ${plan.sourceId}\npages: ${parsed.pages.length}\nlast_synced: ${new Date(env.now()).toISOString()}\ntags: []\n---\n`);
        if (built.some((b) => b.ai)) parts.push(`*${env.text.aiRead}*\n`);
    }
    // The blocks stand in the newest file's order; anything only an older copy had goes in by its own place.
    let content = parts.join('\n');
    const order = plan.files[0].ids;
    const inNewest = built.filter((b) => b.task.file === main).sort((a, b) => a.task.candidate.index - b.task.candidate.index);
    let chapter: string | undefined;
    for (const b of inNewest) {
        if (b.block.chapter && b.block.chapter !== chapter) { chapter = b.block.chapter; content += `\n## ${chapter}\n`; }
        content += `\n${renderBlock(b.block)}\n`;
    }
    for (const b of built.filter((o) => o.task.file !== main)) {
        content = applyUpdate(content, { insert: [{ ...b.block, index: b.task.candidate.index }], replace: [], fileIds: b.task.fileIds.length ? b.task.fileIds : order, newReadingLabel: env.text.newReading });
    }
    return ok(content);
}

async function updateNote(env: ImportEnv, plan: SourcePlan, path: string, built: readonly Built[]): Promise<Result<void>> {
    const main = plan.files[0].file;
    // An older copy that arrives late says nothing about the order of pages today.
    const newestExport = main.mtime >= (plan.source?.newestMtime ?? 0);
    const recorded = new Map((plan.source?.blocks ?? []).map((b) => [b.id, b]));
    const found = findBlocks(plan.content);
    const expectedOf = async (id: string): Promise<string | undefined> => {
        const block = found.find((f) => f.marks.some((m) => m.id === id && !m.superseded));
        if (!block) return undefined;
        const at = { notePath: path, recordedPath: plan.source?.notePath ?? path, resolve: env.notes.resolve };
        return (await unchanged(recorded.get(id), block, at, env.hash)) ? writtenText(block.body) : undefined;
    };

    // A note that will not say that an AI read it says so inside the first new reading: nothing else of it changes. A
    // sentence in a block this run replaces whole goes with that block, so it does not count.
    const read = built.find((b) => b.ai);
    if (read) {
        let staying = plan.content;
        for (const b of built) {
            const oldId = b.task.retry ? b.task.id : b.task.replaces?.id;
            if (oldId === undefined || (await expectedOf(oldId)) === undefined) continue;
            const old = findBlocks(staying).find((f) => f.marks.some((m) => m.id === oldId && !m.superseded));
            if (old) staying = staying.slice(0, old.start) + staying.slice(old.end);
        }
        if (!staying.includes(env.text.aiRead)) read.block.body += `\n\n*${env.text.aiRead}*`;
    }

    const updates: NoteUpdate[] = [];
    const numbers = newestExport && main.parsed.kind === 'notebook' ? new Map(plan.files[0].ids.map((id, i) => [id, i + 1])) : undefined;
    for (const { file, ids } of plan.files) {
        const mine = built.filter((b) => b.task.file === file);
        if (mine.length === 0) continue;
        const replace: NoteUpdate['replace'] = [];
        const insert: NoteUpdate['insert'] = [];
        for (const b of mine) {
            const oldId = b.task.retry ? b.task.id : b.task.replaces?.id;
            if (oldId === undefined) insert.push({ ...b.block, index: b.task.candidate.index });
            // A block read again and declined says so; one that only failed again is left as it is.
            else if (!(b.task.retry && b.unread && !b.declined)) {
                const expected = await expectedOf(oldId);
                // Text the person put into an unread block gets no "declined" line under it on every import.
                if (b.task.retry && b.declined && expected === undefined) continue;
                replace.push({ oldId, block: b.block, ...(expected !== undefined ? { expected } : {}) });
            }
        }
        updates.push({ insert, replace, fileIds: ids, newReadingLabel: env.text.newReading });
    }
    const count = new Set([...plan.known.map((b) => b.id), ...plan.tasks.map((t) => t.id)]).size;
    return env.notes.edit(path, plan.content, (current) => {
        let out = updates.reduce((content, update) => applyUpdate(content, update), current);
        if (numbers) out = applyUpdate(out, { insert: [], replace: [], fileIds: [], pageNumbers: numbers, newReadingLabel: env.text.newReading });
        if (out === current) return current;
        try {
            // A note the person had already gets one property at most: what it is, so that it is found when it moves.
            if (plan.adopted) return main.parsed.kind === 'book' ? updateFrontmatterInContent(out, { kindle_asin: main.parsed.asin }) : out;
            return updateFrontmatterInContent(out, {
                ...(main.parsed.kind === 'book' ? { highlights_count: count } : newestExport ? { pages: main.parsed.pages.length } : {}),
                last_synced: new Date(env.now()).toISOString(),
            });
        } catch {
            return out; // the properties stay as the person left them
        }
    });
}

async function commit(env: ImportEnv, plan: SourcePlan, path: string, built: readonly Built[]): Promise<Result<void>> {
    const content = await env.notes.read(path);
    const hashes = new Map<string, { written: string; words: string }>();
    for (const found of findBlocks(content)) {
        const both = { written: await env.hash(writtenText(found.body)), words: await env.hash(wordsOf(found.body, found.marks)) };
        for (const mark of found.marks) if (!mark.superseded) hashes.set(mark.id, both);
    }
    const made = new Map<Built, string>();
    for (const b of built) made.set(b, await env.hash(writtenText(b.block.body)));
    // What is shown to be unchanged is recorded as it stands now, before the recorded path (which shows it) is replaced.
    const loaded = await env.record.load();
    if (!loaded.ok) return err(loaded.error);
    const prior = loaded.value.sources[plan.sourceId];
    const still = new Map<string, { written: string; words: string }>();
    for (const found of findBlocks(content)) {
        for (const mark of found.marks) {
            const known = prior?.blocks.find((b) => b.id === mark.id);
            const now = hashes.get(mark.id);
            if (now && await unchanged(known, found, { notePath: path, recordedPath: prior?.notePath ?? path, resolve: env.notes.resolve }, env.hash)) still.set(mark.id, now);
        }
    }
    const saved = await env.record.change((record) => {
        const old = plan.source ? record.sources[plan.sourceId] : undefined;
        const blocks = new Map((old?.blocks ?? plan.known).map((b) => [b.id, b]));
        for (const [id, now] of still) {
            const block = blocks.get(id);
            if (block) blocks.set(id, { ...block, ...now });
        }
        for (const b of built) {
            for (const task of [b.task, ...b.alsoIds]) {
                const { fp, kind, place, color, date, shape, thumb } = task.candidate;
                const fields = { fp, kind, ...(place !== undefined ? { place } : {}), ...(color ? { color } : {}), ...(date ? { date } : {}), ...(shape ? { shape } : {}), ...(thumb ? { thumb } : {}) };
                // Text that is not exactly what the import made (the person's words stayed in it) is never its own to replace later.
                const inNote = hashes.get(task.id);
                const written = inNote === undefined ? undefined : inNote.written === made.get(b) ? inNote : { written: '', words: '' };
                const before = blocks.get(task.id);
                // An unchanged retry that failed again, or a block the person edited, keeps what was recorded.
                if (b.task.retry && b.unread && !b.declined) continue;
                blocks.set(task.id, { ...fields, ...before, id: task.id, ...written, ...(b.unread ? { unread: true } : { unread: undefined }) });
                if (task.replaces) {
                    const gone = blocks.get(task.replaces.id);
                    if (gone) blocks.set(gone.id, { ...gone, supersededBy: task.id, supersededAt: task.file.mtime });
                }
            }
        }
        for (const task of plan.present) {
            const { fp, kind, place, color, date } = task.candidate;
            blocks.set(task.id, { id: task.id, fp, kind, ...(place !== undefined ? { place } : {}), ...(color ? { color } : {}), ...(date ? { date } : {}) });
        }
        record.sources[plan.sourceId] = {
            kind: plan.kind, title: plan.title, base: baseName(plan.files[0].file.name), notePath: path,
            ...(plan.adopted ? { adopted: true } : {}),
            newestMtime: Math.max(old?.newestMtime ?? 0, ...plan.files.map((f) => f.file.mtime)),
            blocks: [...blocks.values()],
        };
        for (const { file, ids } of plan.files) {
            record.files[file.sha] = { sourceId: plan.sourceId, name: file.name, mtime: file.mtime, ids, complete: file.parsed.complete };
        }
        const unread = new Set(built.filter((b) => b.unread).map((b) => b.task.id));
        for (const task of plan.tasks) {
            // A block with a part still unread keeps the parts already read, so they are not paid for again.
            if (unread.has(task.id)) continue;
            delete record.readings[task.id];
            for (let n = 1; n < 20; n++) delete record.readings[`${task.id}-${n}`];
        }
    });
    return saved.ok ? ok(undefined) : err(saved.error);
}

async function runSourceNow(env: ImportEnv, plan: SourcePlan, signal?: AbortSignal, onProgress: (done: number, total: number) => void = () => undefined): Promise<Result<ImportReport>> {
    const created = plan.notePath === null;
    const path = plan.notePath ?? (await env.notes.freePath(plan.title));
    const built = await build(env, plan, path, signal, onProgress);
    if (!built.ok) return err(built.error);
    if (signal?.aborted) return err('scribe-cancelled');
    if (created) {
        const content = await newNote(env, plan, path, built.value);
        if (!content.ok) return err(content.error);
        const written = await env.notes.create(path, content.value);
        if (!written.ok) return err(written.error);
    } else if (built.value.length > 0 || (plan.kind === 'notebook' && !env.looking)) {
        const written = await updateNote(env, plan, path, built.value);
        if (!written.ok) return err(written.error);
    }
    const saved = await commit(env, plan, path, built.value);
    if (!saved.ok) return err(saved.error);
    return ok({
        notePath: path, created,
        added: built.value.filter((b) => !b.task.retry).reduce((n, b) => n + 1 + b.alsoIds.length, 0),
        updated: built.value.filter((b) => b.task.retry && !b.unread).length,
        unread: built.value.filter((b) => b.unread && !b.declined).length,
        declined: built.value.filter((b) => b.declined).map((b) => b.task.id),
        declinedPictures: built.value.reduce((n, b) => n + (b.declined ?? 0), 0),
        incomplete: plan.incomplete,
    });
}

const guarded = async <T>(what: string, work: () => Promise<Result<T>>): Promise<Result<T>> => {
    try {
        return await work();
    } catch (e) {
        logger.error('Scribe', what, e);
        return err('scribe-write-failed');
    }
};

/** What an import of these files (newest first, all of one source) would do. Reads nothing from the AI, writes nothing. */
export const planSource = (env: PlanEnv, sourceId: string, files: readonly ImportFile[], into?: string): Promise<Result<SourcePlan>> =>
    guarded('The import could not be planned', () => planSourceNow(env, sourceId, files, into));

/** The same plan, narrowed to the blocks the person asked to have read again. */
export const onlyBlocks = (plan: SourcePlan, ids: ReadonlySet<string>, pictures: number): SourcePlan =>
    ({ ...plan, tasks: plan.tasks.filter((t) => t.retry && ids.has(t.id)), present: [], pictures });

export const runSource = (env: ImportEnv, plan: SourcePlan, signal?: AbortSignal, onProgress?: (done: number, total: number) => void): Promise<Result<ImportReport>> =>
    guarded('The import failed', () => runSourceNow(env, plan, signal, onProgress));
