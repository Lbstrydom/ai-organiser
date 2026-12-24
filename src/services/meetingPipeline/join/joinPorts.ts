/** The real ports of a join: live text, the write seam, the trash, and the meeting runtime's own reads and keep-out rules. Nothing else. */
import { TFile, type CachedMetadata } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { err, ok } from '../../../core/result';
import { isProtectedPath } from '../../../core/protectedPaths';
import { pad2, randomId } from '../../../utils/smallHelpers';
import { writtenLinks } from '../../../utils/embedLinks';
import { sketchStart } from '../../sketch/sketchPage';
import { applyNoteEdit } from '../../noteEdit/applyNoteEdit';
import { trashNoteIfUnchanged } from '../../filing/moveCore';
import { buildSnapshot } from '../../inboxSweep/noteSnapshot';
import { createPlaudVaultPort } from '../../plaudImport/plaudWriter';
import { meetingDocumentsOn } from '../../plaudImport/plaudGate';
import type { PlaudRuntime } from '../../plaudImport/plaudRuntime';
import { NoteJoiner, JOIN_FAILED, JOIN_NOTE_CHANGED, JOIN_PROTECTED, type JoinPorts } from './joinNote';
import { joinMemory } from './joinMemory';
import { lyingPictures } from './latePages';
import { forgetHeld } from './meetingHold';
import type { FoundLink } from './placeholderText';

const clockOf = (d: Date): string => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

function linksOf(cache: CachedMetadata | null): FoundLink[] {
    return [...(cache?.links ?? []), ...(cache?.embeds ?? [])].map((l) => ({ start: l.position.start.offset, end: l.position.end.offset, original: l.original, link: l.link }));
}

/** Whether the cache was read from this text: its last section ends where the text does, and each link stands where it says. A picture pasted a moment ago is not in it yet. */
function readFrom(cache: CachedMetadata | null, text: string): boolean {
    const end = cache?.sections?.[cache.sections.length - 1]?.position.end.offset;
    // Not read yet, or read while it was empty: only a text without any link can be trusted then
    if (end === undefined) return !/\[\[|\]\(/.test(text);
    return end <= text.length && text.slice(end).trim() === '' && linksOf(cache).every((l) => text.slice(l.start, l.end) === l.original);
}

/** With the links that are written in the text and that the cache does not know: typed a moment ago in a text of the same length. */
export function withWritten(known: readonly FoundLink[], text: string): FoundLink[] {
    const more = writtenLinks(text).filter((w) => !known.some((l) => l.start < w.end && w.start < l.end));
    return [...known, ...more.map((w) => ({ start: w.start, end: w.end, original: text.slice(w.start, w.end), link: w.name }))];
}

function joinPorts(plugin: AIOrganiserPlugin, runtime: PlaudRuntime): JoinPorts {
    const { processing, names, actions } = runtime;
    const { app } = plugin;
    const vault = createPlaudVaultPort(plugin);
    const file = (path: string): TFile | null => { const f = app.vault.getAbstractFileByPath(path); return f instanceof TFile ? f : null; };
    return {
        enabled: () => meetingDocumentsOn(plugin.settings),
        readNote: (path) => (vault.readLive ?? vault.readText)(path),
        allowed: (path, text) => processing.readAllowed(path, text),
        mayTrash: (path) => !isProtectedPath(plugin.settings, path),
        meeting: (notePath) => {
            const meetingId = names.meetingOf(notePath);
            const transcriptPath = meetingId === null ? null : names.transcriptPathOf(meetingId);
            return meetingId === null || transcriptPath === null ? null : { meetingId, transcriptPath };
        },
        links: (path, text) => { const f = file(path); const cache = f ? app.metadataCache.getFileCache(f) : null; return readFrom(cache, text) ? withWritten(linksOf(cache), text) : null; },
        target: (from, to) => (link) => {
            const dest = (at: string): string | null => app.metadataCache.getFirstLinkpathDest(link, at)?.path ?? null;
            return { from: dest(from), to: dest(to) };
        },
        notes: processing.myNotes,
        editNote: async (path, baseline, recompute) => {
            const done = await applyNoteEdit(plugin, {
                kind: 'composite', filePath: path, baseline,
                recompute: (current) => { const r = recompute(current); return r.ok ? ok({ content: r.value }) : err(r.error); },
            }, { review: false });
            return done.ok ? ok(undefined) : err(done.error);
        },
        trash: async (path, text) => {
            const f = file(path);
            // Gone already: the words are safe, and there is nothing left in the inbox
            if (!f) return ok(undefined);
            const same = await buildSnapshot(path, text, '');
            const done = await trashNoteIfUnchanged(plugin, f, same.contentHash);
            return done.kind === 'trashed' ? ok(undefined) : err(done.kind === 'skipped' && done.reason === 'protected' ? JOIN_PROTECTED : JOIN_NOTE_CHANGED);
        },
        restore: async (path, text) => {
            const stem = path.replace(/\.md$/i, '');
            for (let n = 1; n <= 50; n++) {
                const to = n === 1 ? path : `${stem} (${n}).md`;
                const made = await vault.createNote(to, text);
                if (made.ok) return ok(to);
                if (made.error !== 'exists') return err(made.error);
            }
            return err(JOIN_FAILED);
        },
        decided: async (meetingId) => { const r = await actions.decided(meetingId); return r.ok ? r.value : null; },
        myNames: () => plugin.settings.meetingMyNames.filter((n) => n.trim() !== ''),
        headings: () => ({ from: plugin.t.meetingJoin.archiveHeading, again: plugin.t.meetingJoin.archiveHeadingAgain }),
        pageHeading: (path) => { const at = sketchStart(path); return at === null ? plugin.t.meetingJoin.pageHeading : plugin.t.meetingJoin.pageHeadingAt.replace('{time}', clockOf(new Date(at))); },
        revision: () => randomId(),
        changed: () => forgetHeld(plugin),
        remember: (meetingId, path, text) => joinMemory(plugin).joined(meetingId, path, text, lyingPictures(plugin)),
    };
}

const joiners = new WeakMap<PlaudRuntime, NoteJoiner>();
/** One per runtime: it knows which join can be taken back. */
export function noteJoiner(plugin: AIOrganiserPlugin, runtime: PlaudRuntime): NoteJoiner {
    const had = joiners.get(runtime);
    if (had) return had;
    const made = new NoteJoiner(joinPorts(plugin, runtime), (id, job) => runtime.processing.perMeeting(id, job));
    joiners.set(runtime, made);
    return made;
}
