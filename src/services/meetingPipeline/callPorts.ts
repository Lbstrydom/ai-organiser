/** The plugin behind {@link CallTranscripts}. */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { sha256Hex } from '../attachmentDuplicateService';
import { sweepPolicy } from '../inboxSweep/sweepCommit';
import type { PlaudRuntime } from '../plaudImport/plaudRuntime';
import { ADDED_KEYS_PROPERTY, ADDED_PROPERTY } from './addedTranscript';
import type { CallPorts, Candidate } from './callTranscripts';
import { DocumentSources, nodeDisk } from './meetingDocs/documentSources';
import { TRANSCRIPT_EXTENSIONS } from './meetingTranscriptParse';
import { parseCorrections } from './transcriptCorrections';
import { TRANSCRIPT_MAX_BYTES, isTranscriptKey, isoOf } from './transcriptImport';
import { transcriptText } from './transcriptSourceText';
import { bufferOf, isoDay } from '../../utils/smallHelpers';

/** What `source` says in a note that was made from a transcript */
const FROM_TRANSCRIPT = new Set(['teams', 'zoom', 'meet', 'transcript']);
/** The day in a file's name (`2026-12-10`, `20261210_100000`), else the day it was changed */
function dayOf(f: TFile): string {
    const m = /(20\d\d)-?([01]\d)-?([0-3]\d)(?!\d)/.exec(f.basename);
    return (m && isoOf(m[1], m[2], m[3])) ?? isoDay(new Date(f.stat.mtime));
}

export const madeFromTranscript = (frontmatter: Record<string, unknown> | undefined): boolean => typeof frontmatter?.source === 'string' && FROM_TRANSCRIPT.has(frontmatter.source);

const fileIn = (plugin: AIOrganiserPlugin, path: string): TFile | null => { const f = plugin.app.vault.getAbstractFileByPath(path); return f instanceof TFile ? f : null; };

/** One reader per plugin, so its cap on reads that hang holds for every caller */
const readers = new WeakMap<AIOrganiserPlugin, DocumentSources>();

export function transcriptSources(plugin: AIOrganiserPlugin): DocumentSources {
    let sources = readers.get(plugin);
    if (!sources) {
        const { app } = plugin;
        sources = new DocumentSources({
            basePath: () => (app.vault.adapter as { getBasePath?: () => string }).getBasePath?.() ?? null,
            size: (path) => fileIn(plugin, path)?.stat.size ?? null,
            read: async (path) => { const f = fileIn(plugin, path); if (!f) throw new Error('gone'); return app.vault.readBinary(f); },
        }, nodeDisk, () => sweepPolicy(plugin), TRANSCRIPT_MAX_BYTES);
        readers.set(plugin, sources);
    }
    return sources;
}

export function callPorts(plugin: AIOrganiserPlugin, runtime: () => Pick<PlaudRuntime, 'names' | 'processing'>): CallPorts {
    const { app } = plugin;
    const fileAt = (path: string): TFile | null => fileIn(plugin, path);
    const frontmatter = (f: TFile): Record<string, unknown> | undefined => app.metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined;
    const sources = transcriptSources(plugin);
    return {
        fromVault: (path, signal) => sources.fromVault(path, signal),
        fromDisk: (path, signal) => sources.fromDisk(path, signal),
        noteInfo: (path) => {
            const f = fileAt(path);
            const fm = f ? frontmatter(f) : undefined;
            const meetingId = fm?.['aio-meeting-id'];
            if (typeof meetingId !== 'string' || !madeFromTranscript(fm)) return null;
            const transcriptPath = runtime().names.transcriptPathOf(meetingId);
            if (transcriptPath === null) return null;
            const key = runtime().processing.entries().find((e) => e.meetingId === meetingId)?.plaudId;
            return { source: String(fm?.source), meetingId, transcriptPath, ...(key !== undefined && isTranscriptKey(key) ? { key } : {}) };
        },
        readText: (path) => runtime().processing.readText(path),
        allowed: (path) => runtime().processing.readAllowed(path),
        wordText: (bytes, format) => transcriptText(bytes, format),
        sha256: (bytes) => sha256Hex(bufferOf(bytes)),
        get pasted() { return plugin.t.callTranscript.pasted; },
        transcriptOf: (id) => runtime().names.transcriptOf(id),
        readAdded: (m) => runtime().processing.added.read(m),
        corrections: () => parseCorrections(plugin.settings.meetingTranscriptCorrections ?? []).rules,
        knownTerms: () => {
            const { meetingMyNames, azureSpeechGlossary, meetingTranscriptCorrections } = plugin.settings;
            return [...runtime().names.keptNames(), ...meetingMyNames, ...(azureSpeechGlossary ?? []), ...parseCorrections(meetingTranscriptCorrections ?? []).hints];
        },
        textAllowed: (path, text) => runtime().processing.readAllowed(path, text),
        sha: (text) => sha256Hex(bufferOf(new TextEncoder().encode(text))),
        recordings: () => runtime().processing.entries().flatMap((e) => (e.source || e.kind !== 'meeting' || !e.transcriptPath ? [] : [{ meetingId: e.meetingId, day: runtime().processing.recordedOf(e) }])),
        addedTo: (key) => app.vault.getMarkdownFiles().flatMap((f) => {
            const fm = frontmatter(f);
            const keys: unknown = fm?.[ADDED_KEYS_PROPERTY];
            const id: unknown = fm?.[ADDED_PROPERTY];
            return typeof id === 'string' && typeof keys === 'string' && keys.split(/\s+/).includes(key) ? [id] : [];
        }),
        notePathOf: (id) => runtime().names.notePathOf(id),
        candidates: () => app.vault.getFiles().flatMap((f): Candidate[] => {
            if (TRANSCRIPT_EXTENSIONS.includes(f.extension.toLowerCase())) return runtime().processing.transcriptSourceAllowed(f.path) ? [{ kind: 'file', path: f.path, name: f.name, day: dayOf(f) }] : [];
            if (f.extension !== 'md') return [];
            const fm = frontmatter(f);
            if (fm?.['aio-meeting-id'] === undefined || !madeFromTranscript(fm) || !runtime().processing.transcriptSourceAllowed(f.path)) return [];
            return [{ kind: 'note', path: f.path, name: f.basename, day: typeof fm.recorded === 'string' ? fm.recorded.slice(0, 10) : dayOf(f) }];
        }),
    };
}
