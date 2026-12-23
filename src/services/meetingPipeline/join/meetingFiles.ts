/** What of a meeting is not used yet: files in its note or its My notes file, an addition its summary has not read, notes that look like its own. */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { ok, type Result } from '../../../core/result';
import { assertWritable } from '../../../core/protectedPaths';
import { isRecord } from '../../../utils/typeGuards';
import { applyNoteEdit } from '../../noteEdit/applyNoteEdit';
import { pathExclusion } from '../../captureInbox/capturePolicy';
import { meetingDocumentsOn } from '../../plaudImport/plaudGate';
import { AGENDA_KEY, DOCUMENTS_KEY, pathListOf } from '../agendaLink';
import { isMeetingNote } from '../meetingClaim';
import { meetingGuardPolicy } from '../meetingPolicy';
import { notesPath } from '../noteChanges/myNotes';
import { appRanges, unusedFiles, withOtherFiles, type NoteLink } from './fileStates';

const WIKI = /(!?)\[\[([^\]|#^\n]+)[^\]\n]*\]\]/g;
const MARKDOWN = /(!?)\[[^\]\n]*\]\(<?([^)>\n]+?)>?(?:\s+"[^"\n]*")?\)/g;

function linksIn(plugin: AIOrganiserPlugin, text: string, from: string): NoteLink[] {
    const ranges = appRanges(text);
    const out: NoteLink[] = [];
    for (const m of [...text.matchAll(WIKI), ...text.matchAll(MARKDOWN)]) {
        let name = m[2].trim();
        try { name = decodeURIComponent(name); } catch { /* a percent sign of its own */ }
        const path = plugin.app.metadataCache.getFirstLinkpathDest(name, from)?.path;
        if (path !== undefined) out.push({ path, embed: m[1] === '!', inApp: ranges.some(([a, b]) => m.index > a && m.index < b) });
    }
    return out;
}

/** Files of a meeting not used yet, as the note stands in `text`. Nothing is read from the files themselves. */
export async function filesNotUsed(plugin: AIOrganiserPlugin, notePath: string, text: string): Promise<string[]> {
    const { app } = plugin;
    const meeting = meetingDocumentsOn(plugin.settings) ? isMeetingNote(text) : null;
    const runtime = plugin.plaudImport;
    if (!meeting || !runtime) return [];
    const links = linksIn(plugin, text, notePath);
    const transcript = runtime.names.transcriptPathOf(meeting.meetingId);
    const mine = transcript === null ? null : app.vault.getAbstractFileByPath(notesPath(transcript));
    if (mine instanceof TFile) links.push(...linksIn(plugin, await app.vault.cachedRead(mine), mine.path).map((l) => ({ ...l, inApp: false })));
    // The files the app wrote for pictures and documents of this meeting say what they were read from
    const named = [AGENDA_KEY, DOCUMENTS_KEY].flatMap((k) => { const v = pathListOf(text, k, Infinity); return typeof v === 'string' ? [] : v; });
    const sources = [...new Set([...named, ...links.map((l) => l.path)])].flatMap((path) => {
        const file = path.endsWith('.md') ? app.vault.getAbstractFileByPath(path) : null;
        const cache = file instanceof TFile ? app.metadataCache.getFileCache(file) : null;
        const fm: unknown = cache?.frontmatter;
        if (!isRecord(fm) || fm['aio-document-of'] !== meeting.meetingId) return [];
        return [path, ...(cache?.links ?? []).flatMap((l) => app.metadataCache.getFirstLinkpathDest(l.link, path)?.path ?? [])];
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
    if (!(file instanceof TFile)) return ok(undefined);
    const done = await applyNoteEdit(plugin, {
        kind: 'composite', filePath: notePath, baseline: await plugin.app.vault.read(file),
        recompute: (current) => ok({ content: withOtherFiles(current, paths) }),
    }, { review: false });
    return done.ok ? ok(undefined) : done;
}
