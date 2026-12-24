/** What of a meeting is not used yet: files in its note or its My notes file, an addition its summary has not read, notes that look like its own. */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { err, ok, type Result } from '../../../core/result';
import { assertWritable } from '../../../core/protectedPaths';
import { isRecord } from '../../../utils/typeGuards';
import { blankCode } from '../../../utils/markdownFences';
import { applyNoteEdit } from '../../noteEdit/applyNoteEdit';
import { pathExclusion } from '../../captureInbox/capturePolicy';
import { meetingDocumentsOn } from '../../plaudImport/plaudGate';
import { meetingFunctionsOn } from '../meetingFunctions';
import { AGENDA_KEY, DOCUMENTS_KEY, pathListOf } from '../agendaLink';
import { isMeetingNote } from '../meetingClaim';
import { meetingGuardPolicy } from '../meetingPolicy';
import { appRanges, OTHER_FILES_KEY, unusedFiles, withOtherFiles, type NoteLink } from './fileStates';

export const LEAVE_OUT_FAILED = 'meeting-files-not-left-out';
const WIKI = /(!?)\[\[([^\]|#^\n]+)[^\]\n]*\]\]/g;
// A name may have brackets of its own: `Report (1).pdf`
const MARKDOWN = /(!?)\[[^\]\n]*\]\((?:<([^>\n]+)>|((?:[^()<\n]|\([^()\n]*\))+?))(?:\s+"[^"\n]*")?\)/g;

function linksIn(plugin: AIOrganiserPlugin, whole: string, from: string): NoteLink[] {
    // An example in a code block is no link and no part of the app's
    const text = blankCode(whole);
    const ranges = appRanges(text);
    const out: NoteLink[] = [];
    for (const m of [...text.matchAll(WIKI), ...text.matchAll(MARKDOWN)]) {
        let name = (m[2] ?? m[3]).trim();
        try { name = decodeURIComponent(name); } catch { /* a percent sign of its own */ }
        const path = plugin.app.metadataCache.getFirstLinkpathDest(name, from)?.path;
        if (path !== undefined) out.push({ path, embed: m[1] === '!', inApp: ranges.some(([a, b]) => m.index > a && m.index < b) });
    }
    return out;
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
    return unusedFiles({ note: text, links, sources, claimed }).filter((p) => pathExclusion(p, policy) === null);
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
    return done.ok ? ok(undefined) : err(left ? done.error : LEAVE_OUT_FAILED);
}
