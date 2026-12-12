/**
 * The meeting pipeline while Obsidian runs: it owns the journal store and the queue, builds the real ports (providers, vault, sweep
 * guard, consent check) and exposes the import handshake the Plaud importer calls. It does nothing while automatic processing is off
 * or its consent is missing; existing entries then simply wait where they are.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, err, ok } from '../../core/result';
import { assertWritable, normalisePath } from '../../core/protectedPaths';
import { getLanguageNameForPrompt } from '../languages';
import { logger } from '../../utils/logger';
import { sha256Hex } from '../attachmentDuplicateService';
import { transcribeAudioFromData, transcribeAudioWithFullWorkflow, type TranscriptionOptions } from '../audioTranscriptionService';
import { getAudioTranscriptionApiKey } from '../apiKeyHelpers';
import { createDiarizationProviderFor, resolveDiarizationFor } from '../diarization/diarizationSelection';
import { MinutesService } from '../minutesService';
import { summarizeText, pluginContext } from '../llmFacade';
import { exclusionReason } from '../inboxSweep/sweepGuard';
import { sweepPolicy } from '../inboxSweep/sweepCommit';
import { pathExclusion } from '../captureInbox/capturePolicy';
import { spokenTasks } from '../captureInbox/spokenTasks';
import { collectSpeakerHints } from '../speakerNames/speakerNameSuggester';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { createPlaudVaultPort, type PlaudVaultPort } from '../plaudImport/plaudWriter';
import type { ImportClaim, ImportHooks } from '../plaudImport/plaudService';
import type { PlaudLedger } from '../plaudImport/plaudLedger';
import type { LabelledTimedTranscript } from '../transcriptTypes';
import { egressMismatch, resolveMeetingEgress } from './meetingEgress';
import { generateMeetingContent, generateVoiceContent, normText, type GenerateMeetingPorts, type LlmReply } from './generateMeetingContent';
import { MEETING_CSS_CLASS, replaceOwnedBlocks, writeMeetingNote } from './meetingNoteWriter';
import { isMeetingNote } from './meetingClaim';
import { renderNoteBody, validDue, type MeetingAction, type NoteContent } from './meetingNoteFormat';
import { PROCESSING_CONCURRENCY, MeetingProcessingQueue, type QueuePorts } from './processingQueue';
import { advance, reconcileImports, reconcileOnStart, type JournalEntry } from './processingJournal';
import { ProcessingJournalStore } from './processingJournalStore';
import { LARGE_AUDIO_BYTES, transcribeRecording, type Route, type TranscribePorts } from './transcribeRecording';
import { formatClock, parseTranscriptFile, type TranscriptLine } from './transcriptFile';

void PROCESSING_CONCURRENCY;

export interface ProcessingDeps {
    /** The importer's ledger (for settling `importing` claims at start) */
    plaudLedger(): PlaudLedger;
    sidecarFolder(): string;
    /** This computer imports */
    ownsImport(): boolean;
    emit(): void;
}

const bytesOf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const hashBytes = (b: Uint8Array): Promise<string> => sha256Hex(bytesOf(b));
const hashText = (t: string): Promise<string> => hashBytes(new TextEncoder().encode(t));
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');

export class ProcessingRuntime {
    readonly store: ProcessingJournalStore;
    private readonly queue: MeetingProcessingQueue;
    private readonly vault: PlaudVaultPort;
    private started = false;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly deps: ProcessingDeps) {
        this.store = new ProcessingJournalStore(plugin);
        this.vault = createPlaudVaultPort(plugin);
        this.queue = new MeetingProcessingQueue(this.queuePorts());
    }

    /** Automatic processing is on, its consent is on record, and this computer imports. */
    enabled(): boolean {
        const s = this.plugin.settings;
        return s.plaudAutoProcess && s.plaudAutoProcessConsent !== null && this.deps.ownsImport();
    }

    entries(): JournalEntry[] {
        return Object.values(this.store.get().entries);
    }

    get pausedCode(): string | null { return this.queue.pausedCode; }

    async start(): Promise<void> {
        const loaded = await this.store.load();
        if (!loaded.ok) { this.deps.emit(); return; }
        const now = new Date();
        const settled = reconcileImports(this.store.get(), this.deps.plaudLedger(), now);
        const restarted = reconcileOnStart(settled.journal, now);
        if (settled.queued.length + settled.dropped.length + restarted.changed.length > 0) await this.store.save(restarted.journal);
        this.started = true;
        this.deps.emit();
        this.pump();
    }

    pump(): void {
        if (this.started) this.queue.pump();
    }
    resume(): void { this.queue.resume(); }
    stop(): void { this.queue.stop(); }
    retry(plaudId: string): Promise<Result<void>> { return this.queue.retry(plaudId); }
    whenIdle(): Promise<void> { return this.queue.whenIdle(); }

    /** The handshake the importer calls (null while processing is off, so an import is then byte-identical to before). */
    hooks(): ImportHooks | null {
        if (!this.enabled() || !this.store.isLoaded()) return null;
        return {
            onImporting: (claim) => this.onImporting(claim),
            onImported: async (plaudId) => {
                const j = this.store.get();
                const e = j.entries[plaudId];
                if (!e || e.stage !== 'importing') return;
                j.entries[plaudId] = advance(e, 'queued', new Date());
                await this.store.save(j);
                this.deps.emit();
                this.pump();
            },
            onImportAbandoned: async (plaudId) => {
                const j = this.store.get();
                if (!j.entries[plaudId]) return;
                delete j.entries[plaudId];
                await this.store.save(j);
                this.deps.emit();
            },
        };
    }

    private async onImporting(claim: ImportClaim): Promise<Result<{ meetingId: string }>> {
        const j = this.store.get();
        const existing = j.entries[claim.plaudId];
        if (existing && existing.stage !== 'importing') return err('plaud-process-note-changed');
        const meetingId = existing?.meetingId ?? crypto.randomUUID();
        j.entries[claim.plaudId] = {
            plaudId: claim.plaudId, meetingId, kind: claim.kind, kindSource: claim.kindSource, notePath: claim.notePath,
            audioPath: claim.audioPath, audioSha256: claim.audioSha256, stage: 'importing', attempts: 0, at: new Date().toISOString(),
        };
        const saved = await this.store.save(j);
        return saved.ok ? ok({ meetingId }) : err(saved.error);
    }

    /**
     * The one explicit hand-off: remove the meeting keys from the note (one reviewed edit) so the capture inbox sees an ordinary Plaud
     * audio note again, and keep the journal entry as a tombstone that is never processed again.
     */
    async handToCaptureInbox(plaudId: string): Promise<Result<void>> {
        const entry = this.store.get().entries[plaudId];
        if (!entry || entry.stage === 'released') return err('plaud-process-note-changed');
        if (entry.stage === 'written') return err('plaud-process-note-changed');
        const text = await this.vault.readText(entry.notePath);
        if (!text.ok || text.value === null) return err('plaud-process-note-changed');
        const edited = await applyNoteEdit(this.plugin, {
            kind: 'composite', filePath: entry.notePath, baseline: text.value,
            recompute: (current) => ok({ content: current.replace(/^(aio-meeting-id|aio-note-type|aio-actions):.*\r?\n/gm, '') }),
        });
        if (!edited.ok) return err(edited.error);
        const j = this.store.get();
        j.entries[plaudId] = advance(entry, 'released', new Date());
        const saved = await this.store.save(j);
        this.deps.emit();
        return saved;
    }

    /**
     * Rewrite the two owned blocks of a meeting note from its stored transcript (one reviewed edit). The person's Actions and edits stay;
     * actions the transcript yields that the note does not already have are counted, not added.
     */
    async regenerate(notePath: string): Promise<Result<{ newActions: number }>> {
        const text = await this.vault.readText(notePath);
        if (!text.ok || text.value === null) return err('plaud-process-note-changed');
        const identity = isMeetingNote(text.value);
        if (!identity) return err('plaud-process-note-changed');
        const entry = this.entries().find((e) => e.meetingId === identity.meetingId);
        if (!entry || !entry.transcriptPath) return err('plaud-process-transcribe-failed');
        const allowed = await this.checkEgress('llm');
        if (!allowed.ok) return err(allowed.error);
        const file = await this.vault.readText(entry.transcriptPath);
        const parsed = file.ok && file.value !== null ? parseTranscriptFile(file.value) : null;
        if (!parsed) return err('plaud-process-transcribe-failed');
        const made = await this.generate(entry, parsed.lines, new AbortController().signal, new MinutesService(this.plugin));
        if (!made.ok) return err(made.error);
        const opts = { writeId: crypto.randomUUID(), myNames: this.plugin.settings.meetingMyNames.length > 0 ? this.plugin.settings.meetingMyNames : ['Louis'] };
        const rendered = renderNoteBody(made.value, opts);
        const existing = new Set(text.value.split(/\r?\n/).filter((l) => /^\s*- \[[ xX]\]/.test(l)).map((l) => normText(l.replace(/^\s*- \[[ xX]\]\s*/, '').replace(/\s*\[(?:due|at):: [^\]]*\]/g, '').replace(/\s*\^aio-\w+\s*$/, ''))));
        const newActions = made.value.actions.filter((a) => !existing.has(normText(a.text))).length;
        const edited = await applyNoteEdit(this.plugin, {
            kind: 'composite', filePath: notePath, baseline: text.value,
            recompute: (current) => { const next = replaceOwnedBlocks(current, rendered); return next === null ? err('plaud-process-note-changed') : ok({ content: next }); },
        });
        return edited.ok ? ok({ newActions }) : err(edited.error);
    }

    // ---- ports -------------------------------------------------------------------------------------------------------------

    private notePathAllowed(path: string): boolean {
        return pathExclusion(normalisePath(path), sweepPolicy(this.plugin)) === null && assertWritable(this.plugin.settings, 'modify', path).ok;
    }

    private async checkEgress(kind: 'transcription' | 'diarization' | 'llm'): Promise<Result<void>> {
        const consent = this.plugin.settings.plaudAutoProcessConsent;
        if (!consent) return err('plaud-process-consent-needed');
        const resolved = await resolveMeetingEgress(this.plugin);
        return egressMismatch(consent, kind, resolved[kind]) === null ? ok(undefined) : err('plaud-process-consent-stale');
    }

    private transcribePorts(): TranscribePorts {
        const plugin = this.plugin;
        return {
            notePathAllowed: (path) => this.notePathAllowed(path),
            readAudio: async (path) => {
                const r = await this.vault.readAudio(path);
                return r.ok ? (r.value ? ok(r.value) : err('plaud-process-audio-changed')) : err(r.error);
            },
            sha256: hashBytes,
            hasDiarizer: async () => (await resolveDiarizationFor(plugin)).kind === 'available',
            canChunk: () => !!(plugin.app as unknown as { isMobile?: boolean }) && !(plugin.app as unknown as { isMobile?: boolean }).isMobile,
            egressAllowed: (route) => this.checkEgress(route === 'diarized' ? 'diarization' : 'transcription'),
            transcribe: (route, bytes, entry, signal) => this.transcribeProvider(route, bytes, entry, signal),
            uuid: () => crypto.randomUUID(),
            transcriptPath: async (entry) => {
                const folder = normalisePath(this.deps.sidecarFolder());
                const made = await this.vault.ensureFolder(folder);
                if (!made.ok) return err(made.error);
                const stem = `${baseName(entry.notePath)} (transcript)`;
                for (let i = 1; i <= 9; i++) {
                    const path = `${folder}/${stem}${i === 1 ? '' : ` ${i}`}.md`;
                    if (!(await this.vault.exists(path))) return ok(path);
                }
                return err('plaud-process-transcribe-failed');
            },
            createTranscript: async (path, text) => {
                const r = await this.vault.createNote(path, text);
                return r.ok ? r : err(r.error === 'exists' ? 'plaud-process-note-changed' : r.error);
            },
            readTranscript: (path) => this.vault.readText(path),
            saveEntry: async (entry) => {
                const j = this.store.get();
                j.entries[entry.plaudId] = entry;
                const r = await this.store.save(j);
                this.deps.emit();
                return r;
            },
            now: () => new Date(),
        };
    }

    private async transcribeProvider(route: Route, bytes: Uint8Array, entry: JournalEntry, signal: AbortSignal): Promise<Result<TranscriptLine[]>> {
        const plugin = this.plugin;
        const name = entry.audioPath.slice(entry.audioPath.lastIndexOf('/') + 1);
        try {
            if (route === 'diarized') {
                const sel = await resolveDiarizationFor(plugin);
                if (sel.kind !== 'available') return err('plaud-process-transcribe-failed');
                const provider = createDiarizationProviderFor(plugin, sel.providerName);
                const res = await provider.transcribeWithDiarization(plugin.app, bytesOf(bytes), { signal, filename: name });
                if (!res.ok) return err('plaud-process-transcribe-failed');
                return ok(res.value.labelled.segments.map((s) => ({ at: s.startMs / 1000, ...(s.speaker ? { speaker: s.speaker } : {}), text: s.text })));
            }
            const cfg = await getAudioTranscriptionApiKey(plugin);
            if (!cfg) return err('plaud-process-transcribe-failed');
            const opts: TranscriptionOptions = { provider: cfg.provider, apiKey: cfg.key, ...(cfg.azureEndpoint ? { azureEndpoint: cfg.azureEndpoint } : {}), extension: name.split('.').pop()?.toLowerCase() };
            let result;
            if (route === 'plain-chunked') {
                const file = plugin.app.vault.getAbstractFileByPath(entry.audioPath);
                if (!(file instanceof TFile)) return err('plaud-process-audio-changed');
                result = await transcribeAudioWithFullWorkflow(plugin.app, file, opts);
            } else {
                result = await transcribeAudioFromData(bytes, name, opts);
            }
            if (!result.success) return err(result.errorCode ?? 'plaud-process-transcribe-failed');
            const segs = result.segments ?? [];
            if (segs.length > 0) return ok(segs.map((s) => ({ at: s.start, text: s.text.trim() })).filter((l) => l.text !== ''));
            return result.transcript ? ok([{ at: 0, text: result.transcript.trim() }]) : err('plaud-process-transcribe-failed');
        } catch (e) {
            logger.warn('MeetingPipeline', 'Transcription failed', e);
            return err('plaud-process-transcribe-failed');
        }
    }

    private sidecarPath(entry: JournalEntry): string {
        const dir = this.plugin.manifest.dir ?? '';
        return `${dir}/plaud-processing/${entry.meetingId}.json`;
    }

    private queuePorts(): QueuePorts {
        const plugin = this.plugin;
        const tp = (): TranscribePorts => this.transcribePorts();
        const minutes = new MinutesService(plugin);
        return {
            journal: this.store,
            enabled: () => this.enabled(),
            isLarge: (entry) => {
                const f = plugin.app.vault.getAbstractFileByPath(entry.audioPath);
                return Promise.resolve(f instanceof TFile && f.stat.size > LARGE_AUDIO_BYTES);
            },
            transcribe: (entry, signal) => transcribeRecording(entry, tp(), signal),
            transcriptAllowed: (entry, text) => exclusionReason(entry.notePath, text, sweepPolicy(plugin)) === null,
            nameSpeakers: (lines) => this.nameSpeakers(lines),
            egressAllowed: () => this.checkEgress('llm'),
            readTranscript: async (entry) => {
                const path = entry.transcriptPath;
                if (!path) return err('plaud-process-transcribe-failed');
                const read = await this.vault.readText(path);
                if (!read.ok || read.value === null) return err('plaud-process-transcribe-failed');
                const { parseTranscriptFile } = await import('./transcriptFile');
                const parsed = parseTranscriptFile(read.value);
                return parsed ? ok(parsed.lines) : err('plaud-process-note-changed');
            },
            generate: (entry, lines, signal) => this.generate(entry, lines, signal, minutes),
            saveContent: async (entry, content) => {
                try {
                    const dir = `${plugin.manifest.dir ?? ''}/plaud-processing`;
                    if (!(await plugin.app.vault.adapter.exists(dir))) await plugin.app.vault.adapter.mkdir(dir);
                    const text = JSON.stringify(content);
                    await plugin.app.vault.adapter.write(this.sidecarPath(entry), text);
                    return ok(await hashText(text));
                } catch (e) {
                    logger.warn('MeetingPipeline', 'Could not keep the generated content', e);
                    return err('plaud-process-generate-failed');
                }
            },
            loadContent: async (entry) => {
                try {
                    const path = this.sidecarPath(entry);
                    if (!(await plugin.app.vault.adapter.exists(path))) return ok(null);
                    const text = await plugin.app.vault.adapter.read(path);
                    if (entry.contentSha256 && (await hashText(text)) !== entry.contentSha256) return ok(null);
                    return ok(JSON.parse(text) as NoteContent);
                } catch {
                    return ok(null);
                }
            },
            write: (entry, content) => writeMeetingNote(entry, content, {
                readText: (p) => this.vault.readText(p),
                editNote: async (path, baseline, recompute) => applyNoteEdit(plugin, {
                    kind: 'composite', filePath: path, baseline,
                    recompute: (current) => { const r = recompute(current); return r.ok ? ok({ content: r.value }) : err(r.error); },
                }, { review: false }),
                notePathAllowed: (p) => this.notePathAllowed(p),
                saveEntry: (e) => tp().saveEntry(e),
                uuid: () => crypto.randomUUID(),
                now: () => new Date(),
            }, { myNames: plugin.settings.meetingMyNames.length > 0 ? plugin.settings.meetingMyNames : ['Louis'] }),
            now: () => new Date(),
            onChange: () => this.deps.emit(),
            log: (m) => logger.debug('MeetingPipeline', m),
        };
    }

    /** Grounded names for `Speaker N` labels; fails open (the lines come back unchanged). */
    private async nameSpeakers(lines: TranscriptLine[]): Promise<TranscriptLine[]> {
        const plugin = this.plugin;
        if (!plugin.settings.suggestSpeakerNamesFromConversation) return lines;
        try {
            const sel = await resolveDiarizationFor(plugin);
            if (sel.kind !== 'available') return lines;
            const speakers = [...new Set(lines.map((l) => l.speaker).filter((s): s is string => !!s))];
            if (speakers.length === 0) return lines;
            const labelled: LabelledTimedTranscript = {
                text: lines.map((l) => l.text).join('\n'),
                segments: lines.map((l, i) => ({ startMs: l.at * 1000, endMs: (lines[i + 1]?.at ?? l.at + 1) * 1000, text: l.text, ...(l.speaker ? { speaker: l.speaker } : {}) })),
                timestampSource: 'whisper-verbose-json', languageCode: 'und', speakers,
            };
            const hints = await collectSpeakerHints(plugin, sel.providerName, labelled, []);
            return lines.map((l) => (l.speaker && hints[l.speaker] ? { ...l, speaker: `${hints[l.speaker].name} (${l.speaker})` } : l));
        } catch {
            return lines;
        }
    }

    private async generate(entry: JournalEntry, lines: TranscriptLine[], signal: AbortSignal, minutes: MinutesService): Promise<Result<NoteContent>> {
        const plugin = this.plugin;
        const language = getLanguageNameForPrompt(plugin.settings.summaryLanguage) || 'American English';
        const ports: GenerateMeetingPorts = {
            callLlm: async (prompt: string, maxTokens: number, sig: AbortSignal): Promise<Result<LlmReply>> => {
                const r = await summarizeText(pluginContext(plugin), prompt, { maxTokens, disableThinking: true, signal: sig, timeoutMs: 120_000 });
                return r.success && r.content ? ok({ text: r.content, truncated: r.truncated === true }) : err('plaud-process-generate-failed');
            },
            minutes: async (ls: readonly TranscriptLine[]): Promise<Result<{ actions: MeetingAction[]; markdown: string }>> => {
                try {
                    const date = new Date().toISOString().slice(0, 10);
                    const text = ls.map((l) => `[${formatClock(l.at)}] ${l.speaker ? `${l.speaker}: ` : ''}${l.text}`).join('\n');
                    const content = await minutes.generateMinutesContent({
                        metadata: {
                            title: baseName(entry.notePath).replace(/^\d{4}-\d{2}-\d{2}\s+/, ''), date, startTime: '', endTime: '', timezone: '',
                            meetingContext: 'internal', outputAudience: 'internal', confidentialityLevel: 'internal', chair: '', location: '',
                            agenda: [], dualOutput: false, obsidianTasksFormat: false, minuteTaker: '',
                        },
                        participantsRaw: '', transcript: text, outputFolder: '',
                    }, { notify: (m) => logger.debug('MeetingPipeline', m) });
                    const actions: MeetingAction[] = (content.json.actions ?? []).map((a) => {
                        const due = validDue(a.due_date);
                        const at = a.source_timecodes?.[0];
                        return { text: a.text, owner: a.owner ?? '', ...(due ? { due } : {}), ...(at ? { at } : {}) };
                    });
                    return ok({ actions, markdown: content.markdown });
                } catch (e) {
                    logger.warn('MeetingPipeline', 'Minutes generation failed', e);
                    return err('plaud-process-generate-failed');
                }
            },
            spokenTasks: (text: string) => spokenTasks(text).map((t) => t.text),
            language,
            inputBudgetChars: 60_000,
            log: (m: string) => logger.debug('MeetingPipeline', m),
        };
        return entry.kind === 'meeting' ? generateMeetingContent(lines, ports, signal) : generateVoiceContent(lines, ports, signal);
    }
}

export { MEETING_CSS_CLASS };
