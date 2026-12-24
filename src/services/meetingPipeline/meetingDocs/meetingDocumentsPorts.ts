/** The plugin behind {@link MeetingDocumentsService}: one service per plugin, so there is never more than one run. */
import { loadPdfJs, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { err, ok } from '../../../core/result';
import { assertWritable } from '../../../core/protectedPaths';
import { sha256Hex } from '../../attachmentDuplicateService';
import { sweepPolicy } from '../../inboxSweep/sweepCommit';
import { ImageProcessorService } from '../../imageProcessorService';
import { isMultimodalService, pluginContext, sendMultimodal, summarizeText } from '../../llmFacade';
import { applyNoteEdit } from '../../noteEdit/applyNoteEdit';
import { loadPdfBytes } from '../../pdf/pdfPageRenderer';
import { meetingDocumentsOn, meetingTaskListOn } from '../../plaudImport/plaudGate';
import { getMaxContentCharsForModel, getModelOutputLimit } from '../../tokenLimits';
import { describeLlm, egressMismatch, resolveMeetingEgress } from '../meetingEgress';
import { meetingGuardPolicy } from '../meetingPolicy';
import { meetingFunctionsOn } from '../meetingFunctions';
import { createPlaudVaultPort } from '../../plaudImport/plaudWriter';
import { loadInvite, saveInvite } from '../people/inviteStore';
import { sameFullName } from '../people/personName';
import { DocumentSources, nodeDisk } from './documentSources';
import { drawPieces } from './picturePieces';
import { inAnyFolder, MeetingDocumentsService, type DocumentsPorts } from './meetingDocumentsService';
import { isoDay } from '../../../utils/smallHelpers';

const services = new WeakMap<AIOrganiserPlugin, MeetingDocumentsService>();

export function meetingDocuments(plugin: AIOrganiserPlugin): MeetingDocumentsService {
    let service = services.get(plugin);
    if (!service) {
        const made = new MeetingDocumentsService(documentsPorts(plugin));
        plugin.register(() => made.drop());
        services.set(plugin, made);
        service = made;
    }
    return service;
}

const sha256 = (bytes: Uint8Array): Promise<string> => sha256Hex(bytes.slice().buffer);

const localDay = (): string => {
    const d = new Date();
    return isoDay(d);
};

export function documentsPorts(plugin: AIOrganiserPlugin): DocumentsPorts {
    const { app } = plugin;
    const fileAt = (path: string): TFile | null => {
        const f = app.vault.getAbstractFileByPath(path);
        return f instanceof TFile ? f : null;
    };
    const frontmatter = (f: TFile): Record<string, unknown> | undefined => app.metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined;
    const entryOf = (meetingId: string) => plugin.plaudImport?.processing.entries().find((e) => e.meetingId === meetingId);
    const provider = (): [string, string] => (plugin.settings.serviceType === 'cloud'
        ? [plugin.settings.cloudServiceType, plugin.settings.cloudModel]
        : ['local', plugin.settings.localModel]);
    const readText: DocumentsPorts['readText'] = async (path) => {
        const file = fileAt(path);
        try {
            return ok(file ? await app.vault.cachedRead(file) : null);
        } catch {
            return err('meeting-docs-unreadable');
        }
    };

    /** The day of the recording as the journal or the note states it, or null. */
    const dayOf = (file: TFile): string | null => {
        const fm = frontmatter(file);
        const entry = entryOf(typeof fm?.['aio-meeting-id'] === 'string' ? fm['aio-meeting-id'].toLowerCase() : '');
        const stated = typeof fm?.recorded === 'string' ? fm.recorded.slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.exec(file.basename)?.[0];
        return (entry ? plugin.plaudImport?.processing.recordedOf(entry) : stated) ?? null;
    };

    return {
        enabled: () => meetingDocumentsOn(plugin.settings),
        functions: () => meetingFunctionsOn(plugin.settings),
        taskLists: () => meetingTaskListOn(plugin.settings),
        meetingDay: (notePath) => {
            const file = fileAt(notePath);
            const day = file ? dayOf(file) : null;
            return day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
        },
        namedLines: async (meetingId, raw) => {
            const entry = entryOf(meetingId);
            const named = entry ? await plugin.plaudImport?.names.decideAgain(entry, raw) : undefined;
            return named?.ok && named.value.do === 'go' ? named.value.named.lines : null;
        },
        readText,
        transcriptPaths: (meetingId) => app.vault.getMarkdownFiles().filter((f) => {
            const of = frontmatter(f)?.['aio-transcript-of'];
            return typeof of === 'string' && of.toLowerCase() === meetingId;
        }).map((f) => f.path),
        journalTranscript: (meetingId) => entryOf(meetingId)?.transcriptPath,
        recordedMs: (notePath) => {
            const file = fileAt(notePath);
            if (!file) return null;
            const day = dayOf(file);
            const at = day ? Date.parse(`${day}T12:00:00`) : Number.NaN;
            return Number.isNaN(at) ? file.stat.ctime : at;
        },
        inboxFiles: () => {
            const folders = [...plugin.settings.sweepInboxFolders, plugin.settings.meetingInboxFolder];
            const claimed = new Set((plugin.plaudImport?.processing.entries() ?? []).flatMap((e) => [e.transcriptPath, e.audioPath].filter((p): p is string => typeof p === 'string')));
            return { files: app.vault.getFiles().filter((f) => inAnyFolder(f.path, folders)).map((f) => ({ path: f.path, name: f.name, mtime: f.stat.mtime })), claimed };
        },
        policy: () => meetingGuardPolicy(plugin),
        writable: (path) => assertWritable(plugin.settings, 'modify', path).ok,
        corrections: () => plugin.settings.meetingTranscriptCorrections ?? [],
        saveDocumentFile: async (near, name, text) => {
            const runtime = plugin.plaudImport?.processing;
            return runtime ? runtime.saveDocumentFile(near, name, text) : err('meeting-docs-file-not-saved');
        },
        keepInvited: (meetingId, rows) => {
            const invite = loadInvite(app, meetingId);
            const had = [...invite.invited, ...invite.pending].map((i) => i.name);
            const fresh = rows.filter((r, i) => !had.some((h) => sameFullName(h, r.name)) && !rows.slice(0, i).some((x) => sameFullName(x.name, r.name)));
            return fresh.length === 0 || saveInvite(app, meetingId, { ...invite, pending: [...invite.pending, ...fresh] }) ? fresh.length : null;
        },
        bringIn: async (name, bytes, notePath) => {
            try {
                const path = await app.fileManager.getAvailablePathForAttachment(name, notePath);
                const made = await createPlaudVaultPort(plugin).createAudio(path, bytes);
                return made.ok ? ok(path) : err('meeting-docs-copy-failed');
            } catch { return err('meeting-docs-copy-failed'); }
        },
        recipient: () => describeLlm(plugin.settings),
        consentStale: async () => {
            const consent = plugin.settings.plaudAutoProcessConsent;
            return consent ? egressMismatch(consent, 'llm', (await resolveMeetingEgress(plugin)).llm) !== null : false;
        },
        providerChars: () => getMaxContentCharsForModel(...provider()),
        outputLimit: () => getModelOutputLimit(...provider()),
        canReadImages: () => plugin.settings.serviceType === 'cloud' && isMultimodalService(plugin.llmService) && plugin.llmService.getMultimodalCapability() !== 'text-only',
        askText: (prompt, maxTokens, signal) => summarizeText(pluginContext(plugin), prompt, { maxTokens, disableThinking: true, signal }),
        askPictures: (parts, maxTokens) => sendMultimodal(pluginContext(plugin), parts, { maxTokens }),
        reader: {
            parseXml: (xml) => new DOMParser().parseFromString(xml, 'application/xml'),
            openPdf: (bytes) => loadPdfBytes(bytes, {
                loadPdfJs: () => loadPdfJs(),
                createCanvas: (w, h) => {
                    const canvas = activeDocument.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const context = canvas.getContext('2d');
                    return context ? { canvas, context } : null;
                },
            }),
        },
        sources: new DocumentSources({
            basePath: () => {
                const adapter = app.vault.adapter as { getBasePath?: () => string };
                return adapter.getBasePath?.() ?? null;
            },
            size: (path) => fileAt(path)?.stat.size ?? null,
            read: async (path) => {
                const file = fileAt(path);
                if (!file) throw new Error('gone');
                return app.vault.readBinary(file);
            },
        }, nodeDisk, () => sweepPolicy(plugin)),
        pictures: {
            process: (bytes, ext, maxDimension) => new ImageProcessorService(app).processImageBytes(bytes, ext, { maxDimension }),
            pieces: (bytes, ext) => drawPieces(bytes, ext),
        },
        edit: (path, baseline, recompute) => applyNoteEdit(plugin, {
            kind: 'composite', filePath: path, baseline,
            recompute: (current) => {
                const next = recompute(current);
                return next.ok ? ok({ content: next.value }) : next;
            },
        // The person has seen and ticked every line that is written.
        }, { review: false }),
        sha256,
        today: localDay,
    };
}
