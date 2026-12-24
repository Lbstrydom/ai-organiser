/** What of a meeting is not used yet: files in its note or its My notes file, an addition its summary has not read, notes that look like its own. */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { err, ok, type Result } from '../../../core/result';
import { assertWritable } from '../../../core/protectedPaths';
import { isRecord } from '../../../utils/typeGuards';
import { appRanges, writtenLinks } from '../../../utils/embedLinks';
import { applyNoteEdit } from '../../noteEdit/applyNoteEdit';
import { isWrittenPage } from '../../sketch/sketchPage';
import { pathExclusion } from '../../captureInbox/capturePolicy';
import { meetingDocumentsOn } from '../../plaudImport/plaudGate';
import { meetingFunctionsOn } from '../meetingFunctions';
import { AGENDA_KEY, DOCUMENTS_KEY, pathListOf } from '../agendaLink';
import { isMeetingNote } from '../meetingClaim';
import { meetingGuardPolicy } from '../meetingPolicy';
import { joinMemory } from './joinMemory';
import { latePages } from './latePages';
import { OTHER_FILES_KEY, unusedFiles, withOtherFiles, type NoteLink } from './fileStates';

export const LEAVE_OUT_FAILED = 'meeting-files-not-left-out';

function linksIn(plugin: AIOrganiserPlugin, text: string, from: string): NoteLink[] {
    const ranges = appRanges(text);
    return writtenLinks(text).flatMap((l): NoteLink[] => {
        const path = plugin.app.metadataCache.getFirstLinkpathDest(l.name, from)?.path;
        return path === undefined ? [] : [{ path, embed: l.embed, inApp: ranges.some(([a, b]) => l.start > a && l.start < b) }];
    });
}

/** Files of a meeting not used yet, as the note stands in `text`. Nothing is read from the files themselves. */
export async function filesNotUsed(plugin: AIOrganiserPlugin, notePath: string, text: string): Promise<string[]> {
    const { app } = plugin;
    // Only a note that reads its files with the meeting can use them: without that nothing is offered
    const meeting = meetingDocumentsOn(plugin.settings) && meetingFunctionsOn(plugin.settings) ? isMeetingNote(text) : null;
    const runtime = plugin.plaudImport;
    if (!meeting || !runtime) return [];
    const links = linksIn(plugin, text, notePath);
    const transcript = runtime.names.transcriptPathOf(meeting.meetingId);
    // The store knows where the file is, also after the person moved or renamed it
    const at = transcript === null ? null : await runtime.processing.myNotes.pathOf({ meetingId: meeting.meetingId, transcriptPath: transcript });
    if (at !== null && !at.ok) throw new Error(at.error);
    const mine = at === null ? null : app.vault.getAbstractFileByPath(at.value);
    if (mine instanceof TFile) links.push(...linksIn(plugin, await app.vault.cachedRead(mine), mine.path).map((l) => ({ ...l, inApp: false })));
    // The files the app wrote for pictures and documents of this meeting say what they were read from
    const named = [AGENDA_KEY, DOCUMENTS_KEY].flatMap((k) => { const v = pathListOf(text, k, Infinity); return typeof v === 'string' ? [] : v; });
    const sources = [...new Set([...named, ...links.map((l) => l.path)])].flatMap((path) => {
        const file = path.endsWith('.md') ? app.vault.getAbstractFileByPath(path) : null;
        const cache = file instanceof TFile ? app.metadataCache.getFileCache(file) : null;
        const fm: unknown = cache?.frontmatter;
        if (!isRecord(fm) || fm['aio-document-of'] !== meeting.meetingId) return [];
        return [path, ...[...(cache?.links ?? []), ...(cache?.embeds ?? [])].flatMap((l) => app.metadataCache.getFirstLinkpathDest(l.link, path)?.path ?? [])];
    });
    const claimed = new Set(runtime.processing.entries().flatMap((e) => [e.transcriptPath, e.audioPath].filter((p): p is string => typeof p === 'string')));
    if (transcript !== null) claimed.add(transcript);
    const policy = meetingGuardPolicy(plugin);
    const unused = unusedFiles({ note: text, links, sources, claimed }).filter((p) => pathExclusion(p, policy) === null);
    const other = pathListOf(text, OTHER_FILES_KEY, Infinity);
    const used = joinMemory(plugin).usedIn(meeting.meetingId);
    // A page that was used is offered again only when it changed since; one that is not needed stays so
    const late = (latePages(plugin).get(meeting.meetingId) ?? []).filter((p) => used.has(p) || !(Array.isArray(other) && other.includes(p)));
    return [...new Set([...unused, ...late])];
}

/** The person says these files are not for the summary: they are named as dealt with, and nothing else changes. */
export async function leaveFilesOut(plugin: AIOrganiserPlugin, notePath: string, paths: readonly string[]): Promise<Result<void>> {
    const may = assertWritable(plugin.settings, 'modify', notePath);
    if (!may.ok) return may;
    const file = plugin.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) return err(LEAVE_OUT_FAILED);
    let left = false;
    const done = await applyNoteEdit(plugin, {
        kind: 'composite', filePath: notePath, baseline: await plugin.app.vault.read(file),
        recompute: (current) => {
            const content = withOtherFiles(current, paths);
            const now = pathListOf(content, OTHER_FILES_KEY, Infinity);
            left = Array.isArray(now) && paths.every((p) => now.includes(p));
            // A list the person broke is theirs to mend: said, instead of a line that comes back without a reason
            return left ? ok({ content }) : err(LEAVE_OUT_FAILED);
        },
    }, { review: false });
    if (!done.ok) return err(left ? done.error : LEAVE_OUT_FAILED);
    noteUsed(plugin, notePath, paths);
    return ok(undefined);
}

/** How the handwritten pages among these files stand now that they were dealt with: one that changes later is offered again on this computer. */
export function noteUsed(plugin: AIOrganiserPlugin, notePath: string, paths: readonly string[], /** As they were when they were read */ mtimes?: ReadonlyMap<string, number>): void {
    const pages = paths.filter(isWrittenPage);
    const meetingId = pages.length === 0 ? null : plugin.plaudImport?.names.meetingOf(notePath) ?? null;
    if (meetingId === null) return;
    for (const path of pages) {
        const mtime = mtimes?.get(path) ?? plugin.app.vault.getFileByPath(path)?.stat.mtime;
        if (mtime !== undefined) joinMemory(plugin).use(meetingId, path, mtime);
    }
}
