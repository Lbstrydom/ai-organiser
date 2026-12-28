/**
 * The meeting pipeline while Obsidian runs: it owns the journal store and the queue, builds the real ports (providers, vault, sweep
 * guard, consent check) and exposes the import handshake the Plaud importer calls. It does nothing while automatic processing is off
 * or its consent is missing; existing entries then simply wait where they are.
 */
import { rewriteOnRename } from '../../core/protectedPaths';
import { DeclinedError } from '../adapters/declined';
import { afterRemake, pruned, stillMissing, type LeftOutItem, type Remade, type ShownItem } from './leftOut';
import { readLeftOut, writeLeftOut } from './leftOutStore';
import { Platform, TFile } from 'obsidian';
import { agendaPathOf, documentListOf } from './agendaLink';
import { documentKeys, wordsOf, type ContextDocument } from './meetingDocs/documentContext';
import type { ReadDocument } from './meetingDocs/documentTypes';
import { isAgendaForCheck, keepSettledBefore, listedBefore, meetingAgendaPoints, reflectedLines, type AgendaForCheck, type AgendaRead, type AgendaSource } from './meetingDocs/agendaCheck';
import { partLinesOf } from './meetingDocs/documentBlock';
import { carryForward, priorMattersOf, withoutTakenOut, type PriorMatter } from './priorMatters';
import { keepShownLines, otherLinesOf, shownLinesOf, withoutTakenOutShown } from './remakeKeep';
import { withoutActionsShown } from './levelsBuild';
import { meetingFunctionsOn, wantedLayout } from './meetingFunctions';
import { getModelOutputLimit } from '../tokenLimits';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettings } from '../../core/settings';
import { Result, err, ok } from '../../core/result';
import { assertWritable, isInsideOrEqual, isProtectedPath, normalisePath } from '../../core/protectedPaths';
import { getLanguageNameForPrompt } from '../languages';
import { logger } from '../../utils/logger';
import { sha256Hex } from '../attachmentDuplicateService';
import { convertToWav, wavBytes } from '../../utils/audioToWav';
import { transcribeAudioFromData, transcribeAudioWithFullWorkflow, type TranscriptionOptions } from '../audioTranscriptionService';
import { getAudioTranscriptionApiKey } from '../apiKeyHelpers';
import { createDiarizationProviderFor, resolveDiarizationFor } from '../diarization/diarizationSelection';
import { MinutesService } from '../minutesService';
import { summarizeText, pluginContext } from '../llmFacade';
import { exclusionReason } from '../inboxSweep/sweepGuard';
import { sweepPolicy } from '../inboxSweep/sweepCommit';
import { meetingGuardPolicy } from './meetingPolicy';
import { pathExclusion } from '../captureInbox/capturePolicy';
import { spokenTasks } from '../captureInbox/spokenTasks';
import { suggestSpeakerNames } from '../speakerNames/speakerNameSuggester';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { namesWaitingState, putNamesWaiting, renderNamesWaiting, stripNamesWaiting } from './namesWaitingBlock';
import { createPlaudVaultPort, type PlaudVaultPort } from '../plaudImport/plaudWriter';
import { displayTitle } from '../plaudImport/plaudParse';
import { parseDurationSec } from '../plaudImport/plaudTypes';
import type { ImportClaim, ImportHooks } from '../plaudImport/plaudService';
import type { PlaudLedger } from '../plaudImport/plaudLedger';
import { diarizationRecipient, egressMismatch, resolveMeetingEgress, transcriptionRecipient } from './meetingEgress';
import type { Recipient } from './meetingConsent';
import { isStoredExecBrief, briefInputOf, type BriefInput, type ExecBriefV1 } from './execBrief';
import { BRIEF_STORE_UNREADABLE, glanceWriteId, keepBriefIn, keepNoteCopyIn, parseBriefStore, refreshFromStore, withStoredBrief, type BottomKept, type ExecBriefStoreV1 } from './execBriefFinish';
import { briefWithSpeakers, earlierNames, othersThere, sameSpelt, namedBlocks, namesShown, noteWithSpeakers, renamedBrief, renamedNote, renamesOf, wordIn, speakersNamed, writtenNames, type Naming } from './people/renameInNote';
import { generateMeetingContent, generateVoiceContent, normText, summaryBudgetChars, type GenerateMeetingPorts, type LlmReply } from './generateMeetingContent';
import type { LevelsSource } from './levelsBuild';
import { keepLevelsBrief, type LevelsKept } from './levelsKeep';
import { decodeWholeJson, modelRoom, readWhole } from '../minutes/wholeReading';
import { MEETING_CSS_CLASS, replaceOwnedBlocks, writeMeetingNote, type WriteOptions, type WriterPorts } from './meetingNoteWriter';
import { isMeetingNote } from './meetingClaim';
import { removePropertyText } from '../../utils/frontmatterBlock';
import { dueFor, fencedLines, hasStoredBrief, isLevels, isStoredLayout, withoutMinutesTitle, type Layout, type MeetingAction, type NoteContent } from './meetingNoteFormat';
import { isGlanceV2 } from './glanceSections';
import { ADDED_PROPERTY, transcriptText as ownText, type AddedTranscript } from './addedTranscript';
import { namesText, planConfirm, restText, wholeFixes, type Applied, type ConfirmPlan } from './confirmPlan';
import { nameKeptActions, namedLabels, namedTalkCopy, type Renamed } from './keptActionNames';
import { correctActions, correctNoteText, openActionsWith, type NoteCorrection } from './noteSpelling';
import { editedSpellings, writtenTexts, type EditedSpelling } from './editedSpellings';
import { kindOf } from './meetingRecord';
import { AddedTranscriptStore } from './addedTranscriptStore';
import { saveDocumentFile as saveDocumentFileVia } from './meetingDocs/documentFileWriter';
import { MyNotesStore } from './noteChanges/myNotesStore';
import { NOTES_PROPERTY, notesForReading, type MyNoteEntry } from './noteChanges/myNotes';
import { renameAfterWrite, settleRenameIntent, type RenamePorts } from './meetingNoteRename';
import { confirmedSpeakers, isGenericSpeaker, knownPeopleRemember, nameSpeakersInLines, namedParticipants, namingHints, transcriptPeople } from './speakerLabels';
import { saveSettingsData } from '../../core/pluginDataStore';
import { ANSWER_CHANGED, MADE_FOR_OTHER_SETTINGS, PROCESSING_CONCURRENCY, MeetingProcessingQueue, type NamesDecision, type QueuePorts } from './processingQueue';
import type { Corrected, MeetingNamesService, Rewritten } from './people/meetingNamesService';
import { movesStillRight, planActions, type RelabelRequest } from './people/relabelActions';
import { sameNameKey } from './people/meetingPeople';
import { actionsForWrite, actionsHeadingFor, layoutGuard, layoutOf, moveActions, parseMeetingActions } from './meetingActions';
import { sameBodyAndIds, withoutGlanceWriteId, finishRemake, planLayout, planSwitch, remadeNote, renderRemake, swapForRemake, untouchedActions, type RemakeLayout } from './remakeActions';
import { isOrderTwo, toOrderOne, toOrderTwo } from './meetingNoteOrder';
import { ACTIONS_CHANGED, type MeetingActionsService } from './meetingActionsService';
import { participantsWith, type NamedLines } from './people/namesForMeeting';
import { inFull } from './fullNames';
import { advance, isWaitingForNames, MAX_AUTO_ATTEMPTS, MAX_PHRASE_PEOPLE, NAMES_WAITING, reconcileImports, reconcileOnStart, TERMINAL_STAGES, isUnderWay, type JournalEntry, type SplitSnapshot } from './processingJournal';
import { claimInboxRecording, settleInboxClaims, type InboxFile } from './inboxRecording';
import { MeetingInboxScanner, entriesByAudioPath, importedTranscript, isInboxMaterial, takenAsIs, type InboxRefusal, type InboxScanPorts, type LinkingNote } from './meetingInboxScan';
import { checkMeetingInbox } from './meetingInboxGate';
import { ProcessingJournalStore } from './processingJournalStore';
import { DIARIZED_MAX_BYTES, LARGE_AUDIO_BYTES, PLAIN_DIRECT_MAX_BYTES, cutAfterTimeout, isAudioTooLong, isSpeechTimeout, TRANSCRIBE_TIMEOUT, transcribeRecording, type Heard, type LongRecordingPorts, type Route, type TranscribePorts } from './transcribeRecording';
import { sameRecipient } from './meetingConsent';
import { PHRASE_RULES, resolveSpeechModelRequest, sendsHints } from '../azure/speechModel';
import type { DiarizationResult } from '../diarization/types';
import { checkSplitCapability, cutPart, disposeSplit, prepareSplit, probeAudioDurationSec, recodeWhole } from '../audioSplitService';
import type { PartResult } from './longRecording';
import type { StitchSegment } from './speakerStitch';
import { apartSections } from './apartSections';
import { leanMinutes, minutesRows, type LeanMinutes } from './leanMinutes';
import type { SettledMinutes } from '../minutes/minutesEvidence';
import { MeetingRecords, clearOldWork, workFiles, type NoteState, type RecordPorts } from './meetingRecord';
import { appLinesOf, keepAppLines } from './appLines';
import { carryDecided, stubNote } from './remadeNote';
import { keepWrittenLines, linesAsWritten, readWrittenLines } from './writtenActions';
import { loadInvite, saveInvite, speakerCap } from './people/inviteStore';
import { inTalkTime } from './replyTimes';
import { stripInnerNotes } from '../../utils/minutesUtils';
import { distinctSpeakers, formatClock, parseTranscriptFile, type TranscriptLine } from './transcriptFile';
import { plaudTranscriptSource } from './plaudTranscript';
import type { FiledNames } from './people/relabelActions';
import { correctLines, parseCorrections, type CorrectionRule } from './transcriptCorrections';
import { importMeetingTranscript, reconcileTranscriptImports, type TranscriptFileInfo, type TranscriptImported, type NewTranscript, type TranscriptImportPorts , uniquePath } from './transcriptImport';
import { addCallTranscriptOn, noteChangesOn, partCoverageOn } from '../plaudImport/plaudGate';
import { partsOf, reconcile, storedOf, type MeetingPart, type StoredParts } from './meetingParts';
import { coverageView } from './partCoverage';
import type { SameCall } from './callTranscripts';
import { transcriptText } from './transcriptSourceText';
import { checkImportFolder, meetingDocumentsOn, meetingTaskListOn } from '../plaudImport/plaudGate';
import { isRecord } from '../../utils/typeGuards';
import { bufferOf, isoDay, oneAtATimeByKey } from '../../utils/smallHelpers';
import { archivedTasks } from './join/placeholderText';
import { pendingOf, withoutPending } from './join/pendingUpdate';
import { keepEmbeds } from './join/keepEmbeds';

/** A remake with saved names that replaces an untouched Actions list; `committed` is the note as written. */
interface NamedSwap { untouched: string; written: ReadonlyArray<{ person: string; line: string }> | null; committed?: string }

void PROCESSING_CONCURRENCY;

/** How one chosen transcript is imported */
export interface ImportHow {
    /** The person wants a note of its own, whatever is there */
    separate?: boolean;
    found?(same: SameCall): void;
    signal?: AbortSignal;
}

/** What the pipeline uses of "Ask who was there" */
export type NamesPort = Pick<MeetingNamesService, 'on' | 'plan' | 'refresh' | 'helpsSpelling' | 'phrasePeople' | 'namesOf' | 'namesStale' | 'notePathOf' | 'confirmedLabels' | 'presentAt'
    | 'holdStarted' | 'decide' | 'decideAgain' | 'answerCounts' | 'knownActions' | 'keepActionNames' | 'keepReceipt' | 'keepReceiptAgain' | 'writeEnded'>;

export interface ProcessingDeps {
    /** The importer's ledger (for settling `importing` claims at start) */
    plaudLedger(): PlaudLedger;
    sidecarFolder(): string;
    /** This computer imports */
    ownsImport(): boolean;
    emit(): void;
    /** A processed note was renamed to its title: the importer's record follows (best effort) */
    notePathMoved?(plaudId: string, from: string, to: string): Promise<void>;
    /** Where an imported transcript's note is created (the importer's folder, as typed) */
    importFolder?(): string;
    /** A file from the meeting inbox folder became a meeting note that is now being worked on */
    inboxStarted?(file: InboxFile, notePath: string): void;
    /** Files in the meeting inbox folder that cannot be used (each told once) */
    inboxRefused?(refused: InboxRefusal[]): void;
    /** The segment lines of Plaud's own transcript of a recording */
    plaudTranscript?(plaudId: string, signal: AbortSignal): Promise<Result<string[]>>;
    /** "Ask who was there" */
    names?(): NamesPort;
    /** The note this call already has. Asked only while adding a transcript to a recording is on. */
    sameCall?: (transcript: NewTranscript) => Promise<SameCall | null>;
    /** Whoever decides on actions: a note's action headings change only inside its lock */
    actions(): MeetingActionsService;
    /**
     * The points of an agenda file in the vault, in its order, bounded; err when it cannot be read. Only asked with the minutes by function
     * on. With the read they came from (`AgendaRead`), the agenda can go into the Agenda check; the points alone keep the agenda line.
     */
    agendaPoints?(vaultPath: string, signal: AbortSignal, meetingId?: string): Promise<Result<string[] | AgendaRead>>;
    /** A document in the vault, read as text (no pictures), for the documents read with the meeting; err when it cannot be read. */
    documentRead?(vaultPath: string, signal: AbortSignal, meetingId?: string): Promise<Result<ReadDocument>>;
    /** The agenda or a document the note names gave nothing: tell the person why. */
    agendaProblem?(notePath: string, code: AgendaProblem | 'meeting-check-not-done'): void;
    /**
     * Writes the agenda the note names, with what became of each point, as the agenda's part of the Agenda check (after the note was
     * written). Only while Add documents to this meeting is on; err with a guidance code when it could not be written.
     */
    agendaCheck?(notePath: string, check: AgendaForCheck, signal: AbortSignal): Promise<Result<void>>;
}

/** Why an agenda gave no agenda line, or a document named with the meeting could not be read; each is a guidance code. */
export type AgendaProblem = 'meeting-agenda-unreadable' | 'meeting-agenda-empty' | 'meeting-agenda-too-long' | 'meeting-documents-unreadable' | 'meeting-documents-list-invalid' | 'meeting-docs-kept-out' | 'ai-declined'
    /** The note's Agenda check could not show the agenda: its part was changed by hand, its file was not saved, or the agenda changed meanwhile */
    | 'meeting-docs-block-changed' | 'meeting-docs-file-not-saved' | 'meeting-agenda-changed' | 'meeting-agenda-not-shown';

const hashBytes = (b: Uint8Array): Promise<string> => sha256Hex(bufferOf(b));
const hashText = (t: string): Promise<string> => hashBytes(new TextEncoder().encode(t));
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');

/** A request for a whole recording, or for a part of hours, can take this long */
const SPEECH_LONG_TIMEOUT_MS = 30 * 60 * 1000;
/** The topics call of a note in levels: its time, the room for its answer and the longest answer read */
const TOPICS_MS = 300_000;
const TOPICS_ROOM = 20_000;
const TOPICS_MAX_CHARS = 200_000;
/** The speaker service refused the audio itself (a 422 or an unreadable format), not the request: worth a try with a copy it can read. */
const LONG_COPY_FAILED = 'long-copy-failed';
const AUDIO_NOT_DECODED = /http-422|InvalidAudioFormat|could not be decoded/i;
/** The speaker service decoded the audio and found nothing to transcribe (Azure Speech answers a silent clip with no phrases). */
const NO_SPEECH = /\bno-phrases\b/;

/**
 * Extra terms for the MAI phrase list: the people you meet (only while the pipeline names speakers) and the spellings in your transcript
 * corrections. Both empty, the request is as it was.
 */
export function phraseNames(settings: Pick<AIOrganiserSettings, 'meetingNameSpeakers' | 'meetingKnownPeople' | 'meetingTranscriptCorrections'>): readonly string[] {
    const people = settings.meetingNameSpeakers ? settings.meetingKnownPeople : [];
    const hints = parseCorrections(settings.meetingTranscriptCorrections ?? []).hints;
    return hints.length === 0 ? people : [...people, ...hints];
}
/** The lines of a speaker transcription. How they were made is known for Azure Speech only. */
const heardOf = (r: DiarizationResult): Heard => ({
    lines: r.labelled.segments.map((s) => ({ at: s.startMs / 1000, ...(s.speaker ? { speaker: s.speaker } : {}), text: s.text })),
    ...(r.provider === 'azure-speech' ? { made: { model: r.model ?? 'default', hints: r.hints ?? 0, ...(r.hintsLeft ? { left: r.hintsLeft } : {}) } } : {}),
});
/** Between Confirm and the write it turned out that the note needs something else than was shown. */
export const PLAN_CHANGED = 'meeting-note-plan-changed';
/** How long a text that could not be written waits for the next try */
const UNWRITTEN_MS = 10 * 60_000;
/** The names "Ask who was there" knows first, then the list above, without repeats. */
export function phraseNamesWith(people: readonly string[], rest: readonly string[]): string[] {
    const out = new Map<string, string>();
    for (const n of [...people, ...rest]) { const k = sameNameKey(n); if (k !== '' && !out.has(k) && out.size < MAX_PHRASE_PEOPLE) out.set(k, n); }
    return [...out.values()];
}

/** What one making made besides its content. Each remake holds its own, so two of one meeting at once never take each other's. */
interface Making { parts?: NonNullable<RemakeLayout['parts']>; digest?: string }

/** A hash of the phrase list a MAI request would carry (null when none), so a changed glossary or name list is seen on resume. */
async function phrasesSha(plugin: AIOrganiserPlugin, names: readonly string[]): Promise<string | null> {
    const phrases = resolveSpeechModelRequest(plugin.settings, names.length > 0 ? { extraNames: names } : {}).phrases;
    return phrases && phrases.length > 0 ? hashText(JSON.stringify(phrases)) : null;
}

/** An id for a kept item, not from the UUID source the note's own write ids come from */
const leftOutId = (): string => `aio-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;

export class ProcessingRuntime {
    readonly store: ProcessingJournalStore;
    private readonly queue: MeetingProcessingQueue;
    private readonly vault: PlaudVaultPort;
    private readonly inbox: MeetingInboxScanner;
    /** Meetings whose last reading for a brief was paid for but no note content was made from it: a remake may use it once */
    private readonly readingUnused = new Set<string>();
    /** The last text that was made but not written because its actions had changed */
    private readonly unwritten = new Map<string, { key: string; content: NoteContent; until: number; inputs: string; parts?: RemakeLayout['parts'] }>();
    /** The briefs a remake of the same talk made with the note's own lines kept (`withShown`): only theirs lose a line taken out meanwhile */
    private readonly keptShown = new WeakSet<ExecBriefV1>();
    /** Briefs in levels that kept the note's reading layers, with what the note's text keeps of them */
    private readonly keptLevels = new WeakMap<ExecBriefV1, LevelsKept>();
    /** Digest of what the last generation read besides the transcript: the person's notes, agenda, documents and the settings it follows */
    /** Notes whose inputs are only being digested: a problem found then is told by the making that follows, not twice. By note, so another meeting's problem is still told. */
    private readonly quiet = new Map<string, number>();
    private started = false;
    /** Data save only: a full saveSettings would rebuild the LLM service between naming and generation. */
    private readonly rememberPeople = knownPeopleRemember({
        get: () => this.plugin.settings.meetingKnownPeople,
        myNames: () => this.plugin.settings.meetingMyNames,
        set: (next) => { this.plugin.settings.meetingKnownPeople = next; },
        save: () => saveSettingsData(this.plugin, this.plugin.settings),
    });

    /** One per runtime: it fetches one Plaud transcript at a time. */
    private readonly plaudLines = plaudTranscriptSource({
        fetch: (plaudId, signal) => this.deps.plaudTranscript?.(plaudId, signal) ?? Promise.resolve(err('plaud-transcript-empty')),
        durationSec: (plaudId) => parseDurationSec(this.deps.plaudLedger().entries[plaudId]?.duration ?? ''),
        remember: async (entry, lines) => {
            // As for an imported transcript: its named people become hints, while the speaker step is on and the text is not kept out.
            const people = transcriptPeople(distinctSpeakers(lines));
            if (!this.plugin.settings.meetingNameSpeakers || people.length === 0) return;
            if (exclusionReason(entry.notePath, lines.map((l) => l.text).join('\n'), meetingGuardPolicy(this.plugin)) !== null) return;
            await this.rememberPeople(people);
        },
        log: (m) => logger.debug('MeetingPipeline', m),
    });

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly deps: ProcessingDeps) {
        this.store = new ProcessingJournalStore(plugin);
        this.vault = createPlaudVaultPort(plugin);
        this.queue = new MeetingProcessingQueue(this.queuePorts());
        this.inbox = new MeetingInboxScanner(this.inboxScanPorts());
    }

    /** Automatic processing is on, its consent is on record, and this computer imports. */
    enabled(): boolean {
        const s = this.plugin.settings;
        return s.plaudAutoProcess && s.plaudAutoProcessConsent !== null && this.deps.ownsImport();
    }

    /** True until this recording's worker has ended, the renaming of its note included. */
    isWorkingOn(plaudId: string): boolean {
        return this.queue.isRunning(plaudId);
    }

    entries(): JournalEntry[] {
        return Object.values(this.store.get().entries);
    }

    get pausedCode(): string | null { return this.queue.pausedCode; }
    isStarted(): boolean { return this.started; }

    async start(): Promise<void> {
        const loaded = await this.store.load();
        if (!loaded.ok) { this.deps.emit(); return; }
        const now = new Date();
        const settled = reconcileImports(this.store.get(), this.deps.plaudLedger(), now);
        const restarted = reconcileOnStart(settled.journal, now);
        if (settled.queued.length + settled.dropped.length + restarted.changed.length > 0) {
            const saved = await this.store.save(restarted.journal);
            // Nothing may start from a state that was not made durable.
            if (!saved.ok) { logger.warn('MeetingPipeline', `The processing record could not be saved at start (${saved.error})`); this.deps.emit(); return; }
        }
        const settledTranscripts = await reconcileTranscriptImports(this.store.get(), this.transcriptImportPorts());
        if (settledTranscripts.changed.length > 0) {
            const saved = await this.store.save(settledTranscripts.journal);
            if (!saved.ok) { logger.warn('MeetingPipeline', `The processing record could not be saved at start (${saved.error})`); this.deps.emit(); return; }
        }
        await this.settleInbox();
        for (const e of this.entries()) if (e.again === 'stub') await this.finishStub(e);
        await this.finishInterruptedReleases();
        await this.settleNamesLines();
        await this.settleRenames();
        await clearOldWork(this.recordPorts(), this.noteState());
        this.started = true;
        this.deps.emit();
        this.pump();
    }

    /** A hand-off the app was closed in the middle of: the entry is released but its note still carries the claim. Finish removing it. */
    private async finishInterruptedReleases(): Promise<void> {
        for (const e of this.entries()) {
            if (e.stage !== 'released') continue;
            const text = await this.vault.readText(e.notePath);
            if (!text.ok || text.value === null || isMeetingNote(text.value)?.meetingId !== e.meetingId) continue; // only this entry's own claim
            const done = await applyNoteEdit(this.plugin, {
                kind: 'composite', filePath: e.notePath, baseline: text.value,
                // Checked again on the text being written: the note may have been replaced by another meeting's since it was read.
                recompute: (current) => (isMeetingNote(current)?.meetingId === e.meetingId ? ok({ content: stripClaim(current) }) : err('plaud-process-note-changed')),
            }, { review: false });
            if (!done.ok) logger.warn('MeetingPipeline', `Could not finish releasing ${e.notePath} (${done.error})`);
        }
    }

    /**
     * A rename to the generated title that the app was closed in the middle of: the vault decides which name won. Then the importer's
     * record is brought in line with any note a rename moved (its "Open note" link), which a failed best-effort update left behind.
     */
    private async settleRenames(): Promise<void> {
        const ports = this.renamePorts();
        for (const e of this.entries()) if (e.renameIntent) await settleRenameIntent(e, ports);
        if (!this.deps.notePathMoved) return;
        const ledger = this.deps.plaudLedger();
        for (const e of this.entries()) {
            const recorded = ledger.entries[e.plaudId];
            if (e.stage !== 'written' || !recorded || recorded.state !== 'imported' || !recorded.path || recorded.path === e.notePath) continue;
            // The record follows the note that carries this meeting, whatever now sits at the old path (the person may have reused it).
            const atOld = await this.vault.readText(recorded.path);
            const atNew = await this.vault.readText(e.notePath);
            if (!atOld.ok || !atNew.ok) continue;
            const here = (text: string | null): boolean => text !== null && isMeetingNote(text)?.meetingId === e.meetingId;
            // A filing whose journal could not be saved: the note and the record are at the new place and only the journal is behind.
            if (here(atOld.value) && !here(atNew.value)) {
                const j = this.store.get();
                j.entries[e.plaudId] = { ...e, notePath: recorded.path };
                const saved = await this.store.save(j);
                if (!saved.ok) logger.warn('MeetingPipeline', `The journal still names the old note path (${saved.error})`);
                continue;
            }
            if (!here(atNew.value) || here(atOld.value)) continue;
            try { await this.deps.notePathMoved(e.plaudId, recorded.path, e.notePath); } catch (err2) { logger.warn('MeetingPipeline', 'The import record could not follow a renamed note', err2); }
        }
    }

    /**
     * The person filed a finished meeting note: the journal and the importer's record follow it, so "Open note" and the retry that
     * looks for the note still find it. Only a note whose work has ended moves; one still being made keeps its path (filing refuses it).
     */
    async followNoteMove(from: string, to: string): Promise<void> {
        // The pipeline's own rename of the note it just wrote records itself (journal and import record): the rename event is not a second writer.
        if (this.ownRenames.has(from)) return;
        const j = this.store.get();
        const moved = Object.values(j.entries).filter((e) => e.notePath === from && TERMINAL_STAGES.includes(e.stage));
        if (moved.length > 0) {
            for (const e of moved) j.entries[e.plaudId] = { ...e, notePath: to };
            const saved = await this.store.save(j);
            if (!saved.ok) logger.warn('MeetingPipeline', `The journal still names the old note path (${saved.error})`);
            this.deps.emit();
        }
        // The import record is by exact path too, so an import with no finished journal entry (a plain transcript import) follows as well.
        const ids = new Set(moved.map((e) => e.plaudId));
        const stillMaking = new Set(Object.values(j.entries).filter((e) => e.notePath === from && !TERMINAL_STAGES.includes(e.stage)).map((e) => e.plaudId));
        for (const [id, rec] of Object.entries(this.deps.plaudLedger?.().entries ?? {})) if (rec.state === 'imported' && rec.path === from && !stillMaking.has(id)) ids.add(id);
        for (const id of ids) {
            try { await this.deps.notePathMoved?.(id, from, to); } catch (err2) { logger.warn('MeetingPipeline', 'The import record could not follow a filed note', err2); }
        }
    }

    /** What people added to their meetings from the transcript of the call itself. Without such a file nothing here changes anything. */
    readonly added = new AddedTranscriptStore({
        readText: (path) => this.vault.readText(path),
        exists: (path) => this.vault.exists(path),
        create: (path, text) => this.vault.createNote(path, text),
        change: async (path, baseline, text) => {
            let stale = false;
            const r = await applyNoteEdit(this.plugin, { kind: 'composite', filePath: path, baseline, recompute: (current) => { stale = current !== baseline; return stale ? err('stale') : ok({ content: text }); } }, { review: false });
            return r.ok ? ok(undefined) : err(stale ? 'stale' : r.error);
        },
        trash: async (path, baseline) => {
            const now = await this.vault.readText(path);
            if (!now.ok) return err(now.error);
            if (now.value === null) return ok(undefined);
            return now.value === baseline ? this.vault.trashFile(path) : err('stale');
        },
        found: (meetingId) => {
            const { vault, metadataCache } = this.plugin.app;
            return vault.getMarkdownFiles().filter((f) => metadataCache.getFileCache(f)?.frontmatter?.[ADDED_PROPERTY] === meetingId).map((f) => f.path);
        },
        allowed: (notePath, text) => exclusionReason(notePath, text, meetingGuardPolicy(this.plugin)) === null,
        sha: hashText,
    });

    /** A meeting document's own file beside the transcript; never overwrites anything but the app's own unedited file (`documentFileWriter.ts`). */
    saveDocumentFile(near: string, name: string, text: string): Promise<Result<string>> {
        return saveDocumentFileVia({
            readText: (path) => this.vault.readText(path),
            create: (path, body) => this.vault.createNote(path, body),
            rewrite: async (path, baseline, body) => {
                const r = await applyNoteEdit(this.plugin, { kind: 'composite', filePath: path, baseline, recompute: (current) => (current === baseline ? ok({ content: body }) : err('stale')) }, { review: false });
                return r.ok ? ok(undefined) : err(r.error);
            },
        }, near, name, text);
    }

    /** The person's own notes about a meeting, beside its transcript (`noteChanges/myNotes.ts`). Read and written only while that is on. */
    readonly myNotes = new MyNotesStore({
        readText: (path) => this.vault.readText(path),
        exists: (path) => this.vault.exists(path),
        create: (path, text) => this.vault.createNote(path, text),
        change: async (path, baseline, text) => {
            let stale = false;
            const r = await applyNoteEdit(this.plugin, { kind: 'composite', filePath: path, baseline, recompute: (current) => { stale = current !== baseline; return stale ? err('stale') : ok({ content: text }); } }, { review: false });
            return r.ok ? ok(undefined) : err(stale ? 'stale' : r.error);
        },
        found: (meetingId) => {
            const { vault, metadataCache } = this.plugin.app;
            return vault.getMarkdownFiles().filter((f) => metadataCache.getFileCache(f)?.frontmatter?.[NOTES_PROPERTY] === meetingId).map((f) => f.path);
        },
    });

    private recordPorts(): RecordPorts {
        return {
            files: workFiles(this.plugin.app.vault.adapter, `${this.plugin.manifest.dir ?? ''}/plaud-processing`),
            sha: hashText, now: () => new Date(), log: (m) => logger.debug('MeetingPipeline', m),
        };
    }

    /** Whether the note of a meeting is in the vault. Not known while the vault is still loading. */
    private noteState(): (meetingId: string) => NoteState {
        const { vault, metadataCache, workspace } = this.plugin.app;
        let seen: { ids: Set<string>; whole: boolean } | null = null;
        return (meetingId) => {
            if (!seen) {
                const files = vault.getMarkdownFiles();
                const ids = new Set<string>();
                let whole = workspace.layoutReady && files.length > 0;
                for (const f of files) {
                    const cache = metadataCache.getFileCache(f);
                    if (!cache) whole = false;
                    const id: unknown = cache?.frontmatter?.['aio-meeting-id'];
                    if (typeof id === 'string') ids.add(id);
                }
                seen = { ids, whole };
            }
            return seen.ids.has(meetingId) ? 'there' : seen.whole ? 'gone' : 'unknown';
        };
    }

    /** What the note's action lines read when they were written. Only for a meeting that was read in one call; the note never depends on it. */
    private async keepWritten(entry: JournalEntry, content: NoteContent): Promise<void> {
        if (content.kind !== 'meeting' || !entry.writeId || !content.actions.some((a) => a.evidence)) return;
        // As the person sees it: a note open in an editor reaches the file about two seconds after the write
        const note = await (this.vault.readLive ?? this.vault.readText).call(this.vault, entry.notePath);
        if (!note.ok || note.value === null) return;
        await keepWrittenLines(this.recordPorts(), entry.meetingId, entry.writeId, linesAsWritten(note.value, content.actions, this.plugin.settings.meetingMyNames));
    }

    /** Paths the pipeline is renaming itself right now: the rename listener leaves these to it */
    private readonly ownRenames = new Set<string>();

    private renamePorts(): RenamePorts {
        return {
            exists: (path) => this.vault.exists(path),
            readText: (path) => this.vault.readText(path),
            pathAllowed: (path) => this.notePathAllowed(path),
            rename: async (from, to) => {
                this.ownRenames.add(from);
                try { return await this.vault.renameNote(from, to); } finally { this.ownRenames.delete(from); }
            },
            saveEntry: (entry) => this.transcribePorts().saveEntry(entry),
            notePathMoved: async (id, from, to) => { await this.deps.notePathMoved?.(id, from, to); },
            log: (m) => logger.debug('MeetingPipeline', m),
        };
    }

    pump(): void {
        if (this.started) this.queue.pump();
    }
    resume(): void { this.queue.resume(); }
    stop(): void { this.queue.stop(); }
    retry(plaudId: string): Promise<Result<void>> { return this.queue.retry(plaudId); }
    restartTranscription(plaudId: string): Promise<Result<void>> { return this.queue.restartTranscription(plaudId); }
    /** A held meeting was answered */
    release(plaudId: string): Promise<Result<void>> {
        return contained('release', 'plaud-process-note-changed', () => this.releaseNow(plaudId));
    }

    private async releaseNow(plaudId: string): Promise<Result<void>> {
        const held = this.store.get().entries[plaudId];
        const r = await this.queue.release(plaudId);
        // Answered: the line that asked for the names goes (a failed edit is left for the write of the summary, which removes it too).
        if (r.ok && held) await this.removeNamesLine(held);
        return r;
    }

    /** Line edits run one at a time, so an answer given while the line is being written cannot be overtaken by that write. */
    private namesLineChain: Promise<void> = Promise.resolve();
    private inTurn(work: () => Promise<void>): Promise<void> {
        this.namesLineChain = this.namesLineChain.then(work).catch((e: unknown) => { logger.warn('MeetingPipeline', 'The names line could not be updated', e); });
        return this.namesLineChain;
    }

    private stillWaits(plaudId: string): boolean {
        const now = this.store.get().entries[plaudId];
        return !!now && isWaitingForNames(now);
    }

    private async markNamesLine(plaudId: string, there: boolean): Promise<void> {
        const now = this.store.get().entries[plaudId];
        if (!now || !!now.namesLine === there) return;
        const next: JournalEntry = { ...now, namesLine: true };
        if (!there) delete next.namesLine;
        const saved = await this.transcribePorts().saveEntry(next);
        if (!saved.ok) logger.warn('MeetingPipeline', `The names line could not be recorded (${saved.error})`);
    }

    /** One owned line on a note that waits for names, with a link that opens the naming window for it. With the setting off, never written. */
    private showNamesLine(entry: JournalEntry): Promise<void> {
        return this.inTurn(async () => {
            if (!this.plugin.settings.meetingNamesFirst || !this.stillWaits(entry.plaudId) || !this.notePathAllowed(entry.notePath)) return;
            const text = await this.vault.readText(entry.notePath);
            if (!text.ok || text.value === null || isMeetingNote(text.value)?.meetingId !== entry.meetingId) return;
            const state = namesWaitingState(text.value);
            if (state === 'damaged') return;
            if (state === 'gone') {
                const block = renderNamesWaiting(this.plugin.app.vault.getName(), entry.meetingId);
                const done = await applyNoteEdit(this.plugin, {
                    kind: 'composite', filePath: entry.notePath, baseline: text.value,
                    recompute: (current) => {
                        if (!this.plugin.settings.meetingNamesFirst || !this.stillWaits(entry.plaudId) || isMeetingNote(current)?.meetingId !== entry.meetingId) return err('plaud-process-note-changed');
                        const put = putNamesWaiting(current, block);
                        return put.ok ? ok({ content: put.value }) : err(put.error);
                    },
                }, { review: false });
                if (!done.ok) { logger.warn('MeetingPipeline', `Could not add the names line to ${entry.notePath} (${done.error})`); return; }
            }
            await this.markNamesLine(entry.plaudId, true);
        });
    }

    private removeNamesLine(entry: JournalEntry): Promise<void> {
        return this.inTurn(async () => {
            if (!this.notePathAllowed(entry.notePath)) return;
            const text = await this.vault.readText(entry.notePath);
            if (!text.ok || text.value === null) return;
            const state = namesWaitingState(text.value);
            if (state === 'damaged') return;
            if (state === 'there') {
                const done = await applyNoteEdit(this.plugin, {
                    kind: 'composite', filePath: entry.notePath, baseline: text.value,
                    recompute: (current) => (isMeetingNote(current)?.meetingId === entry.meetingId ? ok({ content: stripNamesWaiting(current) }) : err('plaud-process-note-changed')),
                }, { review: false });
                if (!done.ok) { logger.warn('MeetingPipeline', `Could not remove the names line from ${entry.notePath} (${done.error})`); return; }
            }
            await this.markNamesLine(entry.plaudId, false);
        });
    }

    /**
     * At start: a meeting that already waits gets its line once (the flag in its entry), and a line left behind on a meeting that no
     * longer waits (the removal failed or the app was closed in between) is taken away.
     */
    private async settleNamesLines(): Promise<void> {
        if (!this.deps.ownsImport()) return;
        for (const e of this.entries()) {
            // An unfinished meeting is looked at even without the flag: the line may have been written and the flag not saved.
            if (!isWaitingForNames(e)) { if (e.namesLine || !TERMINAL_STAGES.includes(e.stage)) await this.removeNamesLine(e); }
            else if (!e.namesLine && this.plugin.settings.meetingNamesFirst) await this.showNamesLine(e);
        }
    }
    /** A held meeting whose note is gone: nothing is left to write to, so it is let go like a recording handed elsewhere. */
    dropHeld(plaudId: string): Promise<Result<void>> {
        return contained('dropHeld', 'plaud-process-note-changed', () => this.dropHeldNow(plaudId));
    }

    private async dropHeldNow(plaudId: string): Promise<Result<void>> {
        const e = this.store.get().entries[plaudId];
        if (!e || !isWaitingForNames(e) || (await this.vault.exists(e.notePath))) return err('plaud-process-note-changed');
        return this.transcribePorts().saveEntry(advance(e, 'released', new Date()));
    }
    readText(path: string): Promise<Result<string | null>> { return this.vault.readText(path); }
    /** The keep-out rules: for a file, and for a meeting's text. */
    readAllowed(path: string, text?: string): boolean {
        return pathExclusion(normalisePath(path), sweepPolicy(this.plugin)) === null && (text === undefined || exclusionReason(path, text, meetingGuardPolicy(this.plugin)) === null);
    }
    llmAllowed(): Promise<Result<void>> { return this.checkEgress('llm'); }
    /** The day a meeting was recorded (YYYY-MM-DD). */
    recordedOf(entry: JournalEntry): string {
        const day = (entry.source ?? entry.inbox)?.recorded ?? this.deps.plaudLedger().entries[entry.plaudId]?.recorded ?? /^\d{4}-\d{2}-\d{2}/.exec(baseName(entry.notePath))?.[0] ?? '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
        // The day here, not in Greenwich
        const d = new Date(entry.at);
        return Number.isNaN(d.getTime()) ? entry.at.slice(0, 10) : isoDay(d);
    }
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
                const saved = await this.store.save(j);
                this.deps.emit();
                // Not queued durably: stays `importing`, and the next start settles it against the import record.
                if (saved.ok) this.pump(); else logger.warn('MeetingPipeline', `Could not queue ${plaudId} (${saved.error})`);
            },
            onImportAbandoned: async (plaudId) => {
                const j = this.store.get();
                if (!j.entries[plaudId]) return;
                delete j.entries[plaudId];
                const saved = await this.store.save(j);
                if (!saved.ok) logger.warn('MeetingPipeline', `Could not drop the abandoned claim ${plaudId} (${saved.error})`);
                this.deps.emit();
            },
        };
    }

    /**
     * Whether the same recording already has a meeting note made from the meeting inbox folder, and that note is still there. A note that
     * cannot be read is not known to be gone: that is an error, so no second note is made beside it.
     */
    private async madeFromInbox(sha256: string): Promise<Result<boolean>> {
        for (const e of this.entries()) {
            if (!e.inbox || e.audioSha256 !== sha256) continue;
            const note = await this.vault.readText(e.notePath);
            if (!note.ok) return err('plaud-inbox-note-unreadable');
            if (note.value !== null && (e.stage === 'released' || isMeetingNote(note.value)?.meetingId === e.meetingId)) return ok(true);
        }
        return ok(false);
    }

    private async onImporting(claim: ImportClaim): Promise<Result<{ meetingId: string }>> {
        const made = await this.madeFromInbox(claim.audioSha256);
        if (!made.ok) return made;
        if (made.value) return err('plaud-in-meeting-inbox');
        const j = this.store.get();
        const existing = j.entries[claim.plaudId];
        if (existing && existing.stage !== 'importing') return err('plaud-process-note-changed');
        const meetingId = existing?.meetingId ?? crypto.randomUUID();
        // An invite is for a meeting: it helps the spelling, the naming window and, for this one recording, the speaker cap.
        const invite = claim.kind === 'meeting' ? claim.invite : undefined;
        const cap = invite ? speakerCap(invite.invited, claim.planned?.present ?? []) : null;
        j.entries[claim.plaudId] = {
            plaudId: claim.plaudId, meetingId, kind: claim.kind, kindSource: claim.kindSource, notePath: claim.notePath,
            audioPath: claim.audioPath, audioSha256: claim.audioSha256, stage: 'importing', attempts: 0, at: new Date().toISOString(),
            ...(cap === null ? {} : { maxSpeakers: cap }),
        };
        const saved = await this.store.save(j);
        if (!saved.ok) return err(saved.error);
        if (invite && !saveInvite(this.plugin.app, meetingId, invite)) logger.warn('MeetingPipeline', 'The invite could not be kept for a new recording');
        // Help for the spelling and the naming window: without it the import goes on, and the window asks with nobody ticked.
        if (claim.planned && claim.kind === 'meeting') {
            // A planner that throws is one that could not keep it: the claim is saved, so the import still goes on
            const { present, recorded } = claim.planned;
            const planned = await Promise.resolve().then(() => this.deps.names?.().plan(meetingId, present, recorded))
                .catch((e: unknown) => { logger.warn('MeetingPipeline', 'Who was there could not be kept for a new recording', e); return undefined; });
            if (planned && !planned.ok) logger.warn('MeetingPipeline', `Who was there could not be kept for a new recording (${planned.error})`);
        }
        return ok({ meetingId });
    }

    /** Transcript import is wanted (its own setting, default off) and the pipeline may run. */
    transcriptImportOn(): boolean {
        return this.plugin.settings.meetingTranscriptImport && this.enabled();
    }

    /**
     * Make a meeting note from a transcript Teams, Zoom or Meet exported (see `transcriptImport.ts`). Off, it writes nothing and records
     * nothing.
     */
    importTranscript(file: TranscriptFileInfo, how: ImportHow = {}): Promise<Result<TranscriptImported>> {
        return contained('importTranscript', 'plaud-import-failed', () => this.importTranscriptNow(file, how));
    }

    private async importTranscriptNow(file: TranscriptFileInfo, how: ImportHow = {}): Promise<Result<TranscriptImported>> {
        return this.importTranscriptWhile(file, () => this.transcriptImportOn(), how);
    }

    /** `on` is the permission this import runs under: the transcript setting for a chosen file, the meeting inbox for a file found there. */
    private async importTranscriptWhile(file: TranscriptFileInfo, on: () => boolean, how: ImportHow = {}): Promise<Result<TranscriptImported>> {
        if (!on()) return err('meeting-transcript-off');
        const folder = checkImportFolder(this.deps.importFolder?.() ?? '', (path) => isProtectedPath(this.plugin.settings, path), this.plugin.app.vault.configDir);
        if (!folder.ok) return err(folder.error);
        const done = await importMeetingTranscript(file, { ...this.transcriptImportPorts(), enabled: on, importFolder: () => folder.value, ...this.sameCallPort(how),
            ...(addCallTranscriptOn(this.plugin.settings) ? { pageText: true } : {}),
            ...(how.signal ? { cancelled: () => how.signal?.aborted === true } : {}),
        });
        this.deps.emit();
        if (done.ok) {
            // The transcript names its people: they join the known-people hints, exactly as names the speaker step finds do (and only
            // while that step is on). Its failure never changes the import.
            const people = transcriptPeople(done.value.speakers);
            if (this.plugin.settings.meetingNameSpeakers && people.length > 0) {
                try { await this.rememberPeople(people); } catch (e) { logger.warn('Meetings', `names not remembered (${e instanceof Error ? e.message : 'unknown'})`); }
            }
            this.pump();
        }
        return done;
    }

    private sameCallPort(how: ImportHow): Pick<TranscriptImportPorts, 'sameCall'> {
        const ask = this.deps.sameCall;
        if (!ask || how.separate || !addCallTranscriptOn(this.plugin.settings)) return {};
        return {
            sameCall: async (transcript) => {
                const same = await ask(transcript);
                if (same) how.found?.(same);
                return same?.code ?? null;
            },
        };
    }

    /** The meeting inbox folder is wanted (its own setting, default off) and the pipeline may run. Independent of the transcript setting. */
    meetingInboxOn(): boolean {
        return this.plugin.settings.meetingInboxEnabled && this.enabled();
    }

    /** One look at the meeting inbox folder. Off, it returns before anything is listed. */
    async lookInInbox(): Promise<void> {
        if (!this.started || !this.meetingInboxOn()) return;
        if (await this.settleInbox()) this.pump();
        await this.inbox.look();
    }

    /** Claims from the inbox folder that were interrupted. One that cannot be saved stays `importing`, which the queue never runs, and is tried again at the next look. */
    private async settleInbox(): Promise<boolean> {
        const settled = await settleInboxClaims({ journal: this.store, readText: (path) => this.vault.readText(path), now: () => new Date() });
        if (!settled.ok) logger.warn('MeetingPipeline', `An interrupted meeting inbox claim could not be settled (${settled.error})`);
        return settled.ok && settled.value > 0;
    }

    /** The folder, or what is wrong with it. */
    inboxFolder(): Result<string> {
        return checkMeetingInbox(this.plugin.settings, this.plugin.app.vault.configDir, (path) => !this.transcriptSourceAllowed(path));
    }

    /** Files the meeting inbox could not use, for the settings. */
    inboxRefusals(): InboxRefusal[] { return this.inbox.refusals(); }

    /** How many recordings and transcripts in the folder are not known to be taken: the most that turning the inbox on would send (a copy is only recognised once read). */
    inboxWaiting(folder: string): number {
        const taken = entriesByAudioPath(this.store.get());
        return this.inboxFiles(folder).filter((f) => isInboxMaterial(f) && !takenAsIs(taken, f) && !importedTranscript(taken, f)).length;
    }

    /** Files in the folder whose call already has a note, with that note's name */
    private readonly belongsTo = new Map<string, string>();

    private inboxFiles(folder: string): InboxFile[] {
        return this.plugin.app.vault.getFiles().filter((f) => isInsideOrEqual(f.path, folder))
            .map((f) => ({ path: f.path, basename: f.basename, extension: f.extension, size: f.stat.size, mtime: f.stat.mtime }));
    }

    private inboxScanPorts(): InboxScanPorts {
        const { app } = this.plugin;
        const importFolder = (): Result<string> => checkImportFolder(this.deps.importFolder?.() ?? '', (path) => isProtectedPath(this.plugin.settings, path), app.vault.configDir);
        return {
            intake: () => {
                if (!this.meetingInboxOn()) return null;
                const folder = this.inboxFolder();
                const notes = importFolder();
                if (!folder.ok || !notes.ok) return null;
                // Everything that decides what is taken and where it goes. The providers are checked before every request, by the queue.
                return { folder: folder.value, key: JSON.stringify([folder.value, notes.value, this.deps.sidecarFolder(), sweepPolicy(this.plugin), addCallTranscriptOn(this.plugin.settings)]) };
            },
            listFiles: (folder) => this.inboxFiles(folder),
            stat: (path) => { const f = app.vault.getAbstractFileByPath(path); return f instanceof TFile ? { size: f.stat.size, mtime: f.stat.mtime } : null; },
            journal: this.store,
            pathAllowed: (path) => this.transcriptSourceAllowed(path),
            isRunning: (key) => this.queue.isRunning(key),
            linkedFrom: (paths) => {
                const found = new Map<string, LinkingNote[]>();
                for (const [from, targets] of Object.entries(app.metadataCache.resolvedLinks)) {
                    for (const path of Object.keys(targets)) {
                        if (!paths.has(path)) continue;
                        const id: unknown = app.metadataCache.getCache(from)?.frontmatter?.['aio-meeting-id'];
                        const note: LinkingNote = { path: from, ...(typeof id === 'string' ? { meetingId: id } : {}) };
                        const at = found.get(path);
                        if (at) at.push(note); else found.set(path, [note]);
                    }
                }
                return found;
            },
            read: (path) => this.vault.readAudio(path),
            sha256: hashBytes,
            claimRecording: async (file, sha256, still) => {
                const claimed = await claimInboxRecording(file, sha256, {
                    journal: this.store, still, isRunning: (key) => this.queue.isRunning(key),
                    importFolder: () => normalisePath(this.deps.importFolder?.() ?? ''),
                    notePathAllowed: (path) => this.notePathAllowed(path),
                    ensureFolder: (folder) => this.vault.ensureFolder(folder),
                    exists: (path) => this.vault.exists(path),
                    createNote: (path, text) => this.vault.createNote(path, text),
                    readText: (path) => this.vault.readText(path),
                    uuid: () => crypto.randomUUID(),
                    now: () => new Date(),
                });
                this.deps.emit();
                if (claimed.ok && claimed.value) this.pump();
                return claimed;
            },
            importTranscript: (file, still) => {
                this.belongsTo.delete(file.path);
                return this.importTranscriptWhile(file, still, { found: (same) => this.belongsTo.set(file.path, same.name) });
            },
            now: () => Date.now(),
            onStarted: (file, notePath) => this.deps.inboxStarted?.(file, notePath),
            onRefused: (refused) => { this.deps.inboxRefused?.(refused.map((r) => { const note = this.belongsTo.get(r.path); return note === undefined ? r : { ...r, note }; })); this.deps.emit(); },
        };
    }

    /** A transcript file the chooser and the menu may offer: not in a folder the sweep excludes or the person keeps out. */
    transcriptSourceAllowed(path: string): boolean {
        return pathExclusion(normalisePath(path), sweepPolicy(this.plugin)) === null;
    }

    private transcriptImportPorts(): TranscriptImportPorts {
        const plugin = this.plugin;
        return {
            enabled: () => this.transcriptImportOn(),
            journal: this.store,
            readSource: async (path) => {
                const r = await this.vault.readAudio(path);
                return r.ok ? (r.value ? ok(r.value) : err('meeting-transcript-unreadable')) : err(r.error);
            },
            sourceText: (bytes, format) => transcriptText(bytes, format),
            sha256: hashBytes,
            sourceAllowed: (path) => this.transcriptSourceAllowed(path),
            notePathAllowed: (path) => this.notePathAllowed(path),
            textAllowed: (notePath, text) => exclusionReason(notePath, text, meetingGuardPolicy(plugin)) === null,
            importFolder: () => normalisePath(this.deps.importFolder?.() ?? ''),
            transcriptFolder: () => normalisePath(this.deps.sidecarFolder()),
            ensureFolder: (folder) => this.vault.ensureFolder(folder),
            exists: (path) => this.vault.exists(path),
            createNote: (path, text) => this.vault.createNote(path, text),
            readText: (path) => this.vault.readText(path),
            uuid: () => crypto.randomUUID(),
            now: () => new Date(),
        };
    }

    /** A folder of recordings moved: the recorded paths follow, so a file already done is known by its new place. */
    async filesMoved(oldPath: string, newPath: string): Promise<void> {
        const j = this.store.get();
        let moved = false;
        for (const e of Object.values(j.entries)) {
            for (const key of ['audioPath', 'notePath', 'transcriptPath'] as const) {
                const path = e[key];
                if (!path) continue;
                const at = rewriteOnRename([path], oldPath, newPath);
                if (at.changed) { e[key] = at.list[0]; moved = true; }
            }
        }
        if (!moved) return;
        const saved = await this.store.save(j);
        if (!saved.ok) logger.warn('MeetingPipeline', `The journal still names the old folder (${saved.error})`);
    }

    /** Whether the note of this meeting is gone for good, as far as this computer's record goes: it was written, or waited for names. */
    canMakeNote(meetingId: string): { here: boolean; written: boolean; making: boolean } {
        const e = this.entries().find((x) => x.meetingId === meetingId);
        return {
            here: e?.transcriptPath !== undefined && e.stage !== 'released',
            written: e?.stage === 'written',
            making: e?.again !== undefined && isUnderWay(e),
        };
    }

    /**
     * A note for a meeting whose note is gone, from the transcript that is there; nothing is transcribed again. The record is kept before
     * the empty note, so a stop halfway is finished at the next start, and asking twice gives one note.
     */
    makeNote(meetingId: string): Promise<Result<void>> {
        return contained('makeNote', 'plaud-process-note-changed', () => this.perMeeting(meetingId, () => this.makeNoteNow(meetingId)));
    }

    private async makeNoteNow(meetingId: string): Promise<Result<void>> {
        const entry = this.entries().find((e) => e.meetingId === meetingId);
        if (!entry || entry.stage === 'released') return err('plaud-other-device');
        if (this.noteExists(meetingId) || (entry.again === 'stub' && await this.vault.exists(entry.notePath))) return ok(undefined);
        const file = entry.transcriptPath ? await this.vault.readText(entry.transcriptPath) : null;
        if (!file?.ok || file.value === null || parseTranscriptFile(file.value)?.meetingId !== meetingId) return err('meeting-names-no-transcript');
        const held = isWaitingForNames(entry);
        if (!held) {
            if (!this.enabled()) return err('plaud-process-consent-needed');
            const allowed = await this.checkEgress('llm');
            if (!allowed.ok) return err(allowed.error);
        }
        const folder = entry.notePath.slice(0, Math.max(0, entry.notePath.lastIndexOf('/')));
        const notePath = await uniquePath(folder, baseName(entry.notePath), entry.meetingId.slice(-6), (p) => this.vault.exists(p));
        if (notePath === null || !this.notePathAllowed(notePath)) return err('plaud-process-kept-out');
        const next: JournalEntry = { ...(held ? entry : advance(entry, 'transcribed', new Date(), { attempts: 0 })), notePath, again: 'stub' };
        if (!held) { delete next.contentSha256; delete next.writeId; }
        delete next.renameIntent;
        delete next.namesLine;
        const saved = await this.saveEntry(next);
        if (!saved.ok) return saved;
        return this.finishStub(next);
    }

    /** A note that carries this meeting is in the vault */
    private noteExists(meetingId: string): boolean {
        const { vault, metadataCache } = this.plugin.app;
        return vault.getMarkdownFiles().some((f) => metadataCache.getFileCache(f)?.frontmatter?.['aio-meeting-id'] === meetingId);
    }

    private async finishStub(entry: JournalEntry): Promise<Result<void>> {
        const own = entry.source ?? entry.inbox;
        const recorded = this.deps.plaudLedger().entries[entry.plaudId];
        const name = baseName(entry.notePath);
        const day = /^\d{4}-\d{2}-\d{2}/.exec(name)?.[0];
        if (!(await this.vault.exists(entry.notePath))) {
            const audio = entry.audioPath !== entry.transcriptPath && !entry.source && await this.vault.exists(entry.audioPath) ? entry.audioPath : undefined;
            const made = await this.vault.createNote(entry.notePath, stubNote({
                source: entry.source?.platform ?? (entry.inbox ? 'recording' : 'plaud'), ...(own ? {} : { plaudId: entry.plaudId }),
                recorded: own?.recorded ?? recorded?.recorded ?? day ?? entry.at.slice(0, 10), title: own?.title ?? recorded?.title ?? name.slice(day ? day.length + 1 : 0),
                meetingId: entry.meetingId, kind: entry.kind, ...(audio === undefined ? {} : { audioPath: audio }),
            }));
            if (!made.ok) return err(made.error);
        }
        const saved = await this.saveEntry({ ...entry, again: 'made' });
        if (!saved.ok) return saved;
        // A held meeting gets its "Name the speakers" line again
        if (this.started) { await this.settleNamesLines(); this.pump(); }
        return ok(undefined);
    }

    private async saveEntry(entry: JournalEntry): Promise<Result<void>> {
        const j = this.store.get();
        j.entries[entry.plaudId] = entry;
        const saved = await this.store.save(j);
        this.deps.emit();
        return saved;
    }

    /**
     * The one explicit hand-off: remove the meeting keys from the note (one reviewed edit) so the capture inbox sees an ordinary Plaud
     * audio note again, and keep the journal entry as a tombstone that is never processed again.
     */
    handToCaptureInbox(plaudId: string): Promise<Result<void>> {
        return contained('handToCaptureInbox', 'plaud-process-note-changed', () => this.handToCaptureInboxNow(plaudId));
    }

    private async handToCaptureInboxNow(plaudId: string): Promise<Result<void>> {
        const entry = this.store.get().entries[plaudId];
        if (!entry || entry.stage === 'released') return err('plaud-process-note-changed');
        if (entry.stage === 'written') return err('plaud-process-note-changed');
        // Work in flight would write over the release.
        if (this.queue.isRunning(plaudId)) return err('plaud-process-note-changed');
        const text = await this.vault.readText(entry.notePath);
        if (!text.ok || text.value === null) return err('plaud-process-note-changed');
        // The journal is released FIRST: from that save on, the queue never schedules this entry and a late save from its worker is refused.
        // Were the note edit to fail, the entry is put back, so the note is never left claimable by capture while the journal still owns it.
        const pre = this.store.get();
        pre.entries[plaudId] = advance(entry, 'released', new Date());
        const first = await this.store.save(pre);
        if (!first.ok) return err(first.error);
        this.deps.emit();
        const edited = await applyNoteEdit(this.plugin, {
            kind: 'composite', filePath: entry.notePath, baseline: text.value,
            // Checked on the text being written, not only when it was read: a note that now belongs to another meeting is left alone.
            recompute: (current) => (isMeetingNote(current)?.meetingId === entry.meetingId ? ok({ content: stripClaim(current) }) : err('plaud-process-note-changed')),
        });
        if (!edited.ok) {
            const back = this.store.get();
            back.entries[plaudId] = entry;
            const restored = await this.store.save(back);
            if (!restored.ok) logger.warn('MeetingPipeline', `The hand-off could not be undone (${restored.error})`);
            this.deps.emit();
            return err(edited.error);
        }
        return ok(undefined);
    }

    /**
     * Rewrite the two owned blocks of a meeting note from its stored transcript (one reviewed edit). The person's Actions and edits stay;
     * actions the transcript yields that the note does not already have are counted, not added. With the person's answer, undecided actions
     * of a speaker who has another name now move to that person: those of `request`, or without one those that are clear.
     */
    /**
     * The spellings the person corrected by hand in a meeting note, compared in code with what the app first wrote and with the
     * transcript. Nothing is sent. Empty when a part is missing, the note is not one of this computer's meetings, or it is kept out.
     */
    async editedSpellings(notePath: string): Promise<EditedSpelling[]> {
        try {
            const note = await this.vault.readText(notePath);
            const identity = note.ok && note.value !== null ? isMeetingNote(note.value) : null;
            const entry = identity ? this.entries().find((e) => e.meetingId === identity.meetingId) : undefined;
            if (!note.ok || note.value === null || !entry?.transcriptPath || !this.notePathAllowed(notePath) || !this.notePathAllowed(entry.transcriptPath)) return [];
            const file = await this.vault.readText(entry.transcriptPath);
            const heard = file.ok && file.value !== null ? parseTranscriptFile(file.value) : null;
            const content = heard ? await this.storedContent(entry) : null;
            if (!heard || !content?.ok || content.value === null) return [];
            return editedSpellings(writtenTexts(content.value), heard.lines.map((l) => l.text).join('\n'), note.value);
        } catch (e) {
            logger.debug('MeetingPipeline', 'Could not compare the note with what was written: ' + kindOf(e));
            return [];
        }
    }

    /**
     * `how.reuse`: the remake only changes which parts are told in full, so the meeting's last reading serves again when nothing else changed.
     * `how.fresh`: the person starts fresh: the note's earlier lines are not carried (`priorMatters.ts`), and nothing the earlier version's
     * Agenda check counted as settled is kept so; the note as it was is kept first, in the plugin folder (`keepCopyBeforeFresh`).
     * `how.keepActions`: documents were added to a finished note, which is no reason to replace its actions: the list stays, touched or not,
     * the Bottom line stays, and only a matter the note does not have is added.
     * Saved speaker names and spellings are still put right in it, as in every remake that keeps its actions.
     */
    regenerate(notePath: string, request?: RelabelRequest, how: { reuse?: true; fresh?: true; keepActions?: true; /** For new names: the note keeps the layout it has */ ownLayout?: true; /** The person's own choice of layout for a note in levels */ kind?: 'levels' | 'info' } = {}): Promise<Result<Rewritten>> {
        return contained('regenerate', 'plaud-process-generate-failed', () => this.regenerateNow(notePath, request, how));
    }

    private async regenerateNow(notePath: string, request?: RelabelRequest, how: { reuse?: true; fresh?: true; keepActions?: true; ownLayout?: true; kind?: 'levels' | 'info' } = {}): Promise<Result<Rewritten>> {
        // The one snapshot of the note for this remake, as the person sees it: an agenda just named through the editor is in it
        const text = await (this.vault.readLive ?? this.vault.readText).call(this.vault, notePath);
        if (!text.ok || text.value === null) return err('plaud-process-note-changed');
        const identity = isMeetingNote(text.value);
        if (!identity) return err('plaud-process-note-changed');
        const entry = this.entries().find((e) => e.meetingId === identity.meetingId);
        if (!entry || !entry.transcriptPath) return err('plaud-process-transcribe-failed');
        // A meeting that waits for the names of its speakers is made when the person names them, and not before.
        if (isWaitingForNames(entry)) return err(NAMES_WAITING);
        // The same gate the queue applies before it sends anything: a note moved into a protected or excluded place is not read out.
        if (!this.notePathAllowed(notePath) || !this.notePathAllowed(entry.transcriptPath)) return err('plaud-process-kept-out');
        // The layout is decided from the note as read, before any model call (plan D6): content, heading and property are written together.
        // A voice note has no brief layout, whatever the setting says: what is generated for it is always classic.
        let wanted: Layout = entry.kind === 'meeting' ? wantedLayout(this.plugin.settings) : 'classic';
        // The person's choice of kind stands only while the layouts in levels are wanted
        if (how.kind && wanted === 'levels') wanted = how.kind;
        const noteLayout = layoutOf(text.value);
        // A brief note without the functions cannot be written as a brief again; it takes the setting's layout, as before
        if (how.ownLayout && entry.kind === 'meeting' && (noteLayout !== 'brief' || this.plugin.settings.meetingNoteFunctions)) wanted = noteLayout === 'info' ? 'levels' : noteLayout;
        let plan = how.kind === 'levels' && wanted === 'levels' && layoutOf(text.value) === 'info' ? planSwitch(text.value, 'levels') : planLayout(text.value, wanted);
        if (plan.refused === 'layout-unknown') return err('meeting-note-layout-unclear');
        // A brief note is not remade without the reading a brief is made from (plan D6 1b), and nothing is sent: when the target stays
        // brief (a conversion back to classic refused, an edited heading keeping the note brief), and while the layout is still wanted,
        // so the note is not turned classic behind the person's back. With the layout turned off and the conversion possible, the target
        // is classic and the remake turns the note back.
        const readingOff = !meetingFunctionsOn(this.plugin.settings);
        if (hasStoredBrief(plan.target) && readingOff) return err('meeting-brief-needs-reading');
        if (hasStoredBrief(plan.current) && (this.plugin.settings.meetingExecLayout === true || this.plugin.settings.meetingLevelsLayout === true) && wanted === 'classic') return err('meeting-brief-needs-reading');
        if (plan.refused) logger.debug('MeetingPipeline', `The note keeps its layout (${plan.refused})`);
        // Starting fresh: the note as it is now is kept before anything is made, so it can be found again; without that copy nothing is made.
        if (how.fresh === true) {
            const copied = await this.keepCopyBeforeFresh(entry.meetingId, text.value);
            if (!copied.ok) return err(copied.error);
        }
        const allowed = await this.checkEgress('llm');
        if (!allowed.ok) return err(allowed.error);
        const file = await this.vault.readText(entry.transcriptPath);
        const parsed = file.ok && file.value !== null ? parseTranscriptFile(file.value) : null;
        if (!parsed) return err('plaud-process-transcribe-failed');
        if (exclusionReason(notePath, parsed.lines.map((l) => l.text).join('\n'), meetingGuardPolicy(this.plugin)) !== null) return err('plaud-process-kept-out');
        const signal = new AbortController().signal;
        const names = this.deps.names?.();
        const decided = names ? await names.decideAgain(entry, parsed.lines) : ok<Exclude<NamesDecision, { do: 'wait' }>>({ do: 'auto' });
        if (!decided.ok) return err(decided.error);
        const answer = decided.value.do === 'go' ? decided.value.named : null;
        const named = answer ? answer.lines : await this.nameSpeakers(parsed.lines, signal);
        // A text that was made but not written, because an action was decided on meanwhile, is used when the person tries again soon.
        // Regenerate on its own always makes a new one.
        const sameText = answer && request ? await hashText(JSON.stringify([entry.meetingId, answer.lines, answer.present, answer.labels])) : null;
        const meeting = { meetingId: entry.meetingId, transcriptPath: entry.transcriptPath };
        await this.added.refresh(meeting);
        // Actions nobody has touched are only the old reading's list: the remade note takes the new reading's list with its minutes. Saved
        // speaker names do not change that: the new reading already uses them. Only an answer given now in the names window keeps the list,
        // because that window moves the person's own actions.
        // A change of the kind of note changes only that: the actions stay, and the last reading of the talk is used again
        const switching = how.kind !== undefined && how.fresh !== true && layoutOf(text.value) !== how.kind;
        // A note with no action yet has no list to keep: the other kind may give it one
        const keepList = how.keepActions === true || (switching && parseMeetingActions(text.value, this.plugin.settings.meetingMyNames, false).lines.length > 0);
        const reviewed = (names && answer && request) || keepList || this.plugin.settings.meetingReadWhole !== true ? null : await this.deps.actions().decided(entry.meetingId);
        const written = reviewed?.ok ? await readWrittenLines(this.recordPorts().files, entry.meetingId) : null;
        const untouched = reviewed?.ok ? untouchedActions(text.value, this.plugin.settings.meetingMyNames, reviewed.value, written) : null;
        // What generation reads besides the transcript must be what it was when the text was made: a changed note of the person's, agenda,
        // document or setting makes the text stale, however soon the person tries again.
        const keep = this.unwritten.get(entry.meetingId);
        // Start fresh never takes a text made before (nor its parts): it is made anew from the recording
        const reuse = how.fresh !== true && sameText !== null && keep?.key === sameText && Date.now() < keep.until && this.added.counts(entry.meetingId, usedOf(keep.content)) && layoutOfContent(keep.content) === plan.target && !(keep.content.kind === 'meeting' && keep.content.agendaCheck && !meetingDocumentsOn(this.plugin.settings)) && keep.inputs === await this.inputsDigest(entry, signal, text.value, plan.target);
        const making: Making = {};
        const fresh = how.fresh === true;
        const made = reuse && keep ? ok(keep.content) : await this.generate(entry, named, signal, new MinutesService(this.plugin), answer?.present, true, untouched === null, plan.target, how.reuse === true || switching, text.value, fresh, keepList, how.kind, making);
        if (!made.ok) return err(made.error);
        const used = usedOf(made.value);
        const added = await this.added.refresh(meeting);
        const addedCounts = (): string | null => (this.added.counts(entry.meetingId, used) ? null : ANSWER_CHANGED);
        // Only the owned blocks are replaced below: the title, the file name and the transcript link stay as they are.
        const opts = { writeId: crypto.randomUUID(), myNames: this.plugin.settings.meetingMyNames };
        // An older note remade into the layouts in levels takes the kind the reading gave it
        if (plan.target === 'levels' && layoutOfContent(made.value) === 'info') { wanted = 'info'; plan = planLayout(text.value, wanted); }
        if (layoutOfContent(made.value) !== plan.target) return err('plaud-process-note-changed');
        const rendered = renderRemake(made.value, plan, opts);
        // What the new reading found is kept before the note is written, so nothing it leaves out is lost
        const run: Remade | null = noteChangesOn(this.plugin.settings) ? { before: text.value, rendered, written: written ?? await readWrittenLines(this.recordPorts().files, entry.meetingId), fresh } : null;
        if (run) { const kept = await this.keepLeftOut(entry.meetingId, run); if (!kept.ok) return err(kept.error); }
        // The parts belong to the content they were made with: a retry of kept content writes back the same ones
        const parts = reuse && keep ? keep.parts : making.parts;
        const layout: RemakeLayout = { plan, wanted, ...(made.value.kind === 'meeting' && made.value.layout !== undefined ? { brief: made.value.brief } : {}), ...(parts ? { parts } : {}) };
        const levelsKept = layout.brief ? this.keptLevels.get(layout.brief) : undefined;
        if (levelsKept) layout.keep = levelsKept;
        // At the moment of writing: a line of Decided or Still open the person took out while the remake ran is not written back, nor, when
        // the remake kept them from the note, one of Worth knowing, Also discussed or Smaller follow-ups
        const baselineText = text.value;
        let wrote: { rendered: string; layout: RemakeLayout } = { rendered, layout };
        const renderFor = (current: string): { rendered: string; layout: RemakeLayout } => {
            const decidedKept = layout.brief ? withoutTakenOut(layout.brief, baselineText, current) : undefined;
            // The other sections only where the remake kept them from the note (the same talk): elsewhere the new reading's lines are its own
            const shownKept = decidedKept && layout.brief && this.keptShown.has(layout.brief) ? withoutTakenOutShown(decidedKept, baselineText, current) : decidedKept;
            // An action list that is kept still shows its actions: "Also said" does not list them a second time
            const brief = shownKept && !swap ? withoutActionsShown(shownKept, current) : shownKept;
            wrote = brief === undefined || brief === layout.brief || made.value.kind !== 'meeting' || made.value.layout === undefined
                ? { rendered, layout }
                : { rendered: renderRemake({ ...made.value, brief }, plan, opts), layout: { ...layout, brief } };
            return wrote;
        };
        const existing = new Set(text.value.split(/\r?\n/).filter((l) => /^\s*- \[[ xX]\]/.test(l)).map((l) => normText(l.replace(/^\s*- \[[ xX]\]\s*/, '').replace(/\s*\[(?:due|at):: [^\]]*\]/g, '').replace(/\s*\^aio-\w+\s*$/, ''))));
        // A brief note, and one in levels, is always lean: its actions section never carries the guidance line
        const lean = made.value.kind === 'meeting' && (made.value.layout !== undefined || made.value.lean === true);
        const swap = lean && untouched !== null;
        const newActions = swap ? 0 : made.value.actions.filter((a) => !existing.has(normText(a.text))).length;
        if (names && answer) {
            const swapNamed: NamedSwap | undefined = swap && untouched !== null ? { untouched, written } : undefined;
            const done = await this.regenerateNamed(names, answer, entry.meetingId, { notePath, baseline: text.value, writeId: opts.writeId, rendered, newActions, heard: parsed.lines, request, addedCounts, fixes: added && added.sha256 === used ? wholeFixes(added.value) : [], layout, renderFor, ...(swapNamed ? { swap: swapNamed } : {}) });
            if (done.ok && swapNamed?.committed !== undefined) {
                // As below: the new lines are what the app wrote now, so a later remake can tell whether the person touched them.
                await keepWrittenLines(this.recordPorts(), entry.meetingId, opts.writeId, linesAsWritten(swapNamed.committed, made.value.actions, this.plugin.settings.meetingMyNames));
            }
            if (done.ok && wrote.layout.brief && hasStoredBrief(plan.target)) await this.keepBrief(entry.meetingId, opts.writeId, wrote.layout.brief);
            if (done.ok && used !== undefined) await this.noteMade(entry, used, answer, done.value.left === undefined ? undefined : text.value);
            if (done.ok) await this.writeAgendaCheck(notePath, made.value, signal);
            if (!done.ok && done.error === ACTIONS_CHANGED && sameText !== null) this.unwritten.set(entry.meetingId, { key: sameText, content: made.value, until: Date.now() + UNWRITTEN_MS, inputs: reuse && keep ? keep.inputs : (making.digest ?? ''), ...(layout.parts ? { parts: layout.parts } : {}) });
            else this.unwritten.delete(entry.meetingId);
            if (!done.ok || !run) return done;
            const leftOut = await this.countLeftOut(entry.meetingId, notePath);
            return leftOut > 0 ? ok({ ...done.value, leftOut }) : done;
        }
        const myNames = this.plugin.settings.meetingMyNames;
        const seen = pendingOf(text.value);
        let committed: string | null = null;
        const baseline = text.value;
        const own = await appLinesOf(this.recordPorts(), entry.meetingId, baseline);
        let replaced = baseline;
        const write = (stillUntouched: (current: string) => boolean): Promise<Result<unknown>> => applyNoteEdit(this.plugin, {
            kind: 'composite', filePath: notePath, baseline,
            recompute: (current) => {
                // Another meeting's note may stand here by now
                if (isMeetingNote(current)?.meetingId !== entry.meetingId) return err('plaud-process-note-changed');
                const late = addedCounts();
                if (late !== null) return err(late);
                // Everything that made the list untouched is checked again at the moment of writing, not only the section's words.
                if (swap && !stillUntouched(current)) return err('plaud-process-note-changed');
                const now = renderFor(current);
                const done = remadeNote(current, now.rendered, { layout: now.layout, lean, untouched: swap ? untouched : null }, myNames);
                committed = done.ok ? this.withDropped(current, done.value, seen) : null;
                replaced = current;
                return done.ok && committed !== null ? ok({ content: committed }) : err(done.ok ? 'plaud-process-note-changed' : done.error);
            },
        }, { result: { own } });
        // A swap runs inside the review's lock, so no decision is taken on these actions while they are replaced.
        const edited = swap
            ? await this.deps.actions().relabel(entry.meetingId, async (decided) => {
                const r = await write((current) => decided.ok && untouchedActions(current, myNames, decided.value(), written) === untouched);
                return { moved: r.ok ? 'maybe' as const : 'no' as const, result: r };
            })
            : await write(() => true);
        if (edited.ok && committed !== null) await keepAppLines(this.recordPorts(), entry.meetingId, replaced, committed);
        if (edited.ok && swap && committed !== null) {
            // The new lines are what the app wrote now: a later remake sees whether the person touched them. Without this record a
            // later remake keeps the list, as before this rule.
            await keepWrittenLines(this.recordPorts(), entry.meetingId, opts.writeId, linesAsWritten(committed, made.value.actions, myNames));
        }
        // The brief this remake rendered, kept for the write id its glance block now carries
        if (edited.ok && wrote.layout.brief && hasStoredBrief(plan.target)) await this.keepBrief(entry.meetingId, opts.writeId, wrote.layout.brief);
        if (edited.ok) await this.writeAgendaCheck(notePath, made.value, signal);
        if (!edited.ok) return err(edited.error);
        const leftOut = run ? await this.countLeftOut(entry.meetingId, notePath) : 0;
        return ok({ newActions, ...(leftOut > 0 ? { leftOut } : {}) });
    }

    /** One change of a kept list at a time, whoever asks: each is a read and a write of the whole file */
    private leftOutTurn: Promise<unknown> = Promise.resolve();
    private leftOutInTurn<T>(step: () => Promise<T>): Promise<T> {
        const next = this.leftOutTurn.then(step, step);
        this.leftOutTurn = next.catch(() => undefined);
        return next;
    }

    private keepLeftOut(meetingId: string, run: Remade): Promise<Result<void>> {
        return this.leftOutInTurn(async () => {
            const files = this.recordPorts().files;
            const stored = await readLeftOut(files, meetingId);
            if (!stored.ok) return err(stored.error);
            return writeLeftOut(files, meetingId, afterRemake(stored.value, run, this.plugin.settings.meetingMyNames, leftOutId));
        });
    }

    /** After a remake: what the note now has is forgotten as an offer; returns how many stay left out */
    private countLeftOut(meetingId: string, notePath: string): Promise<number> {
        return this.leftOutInTurn(async () => {
            const note = await (this.vault.readLive ?? this.vault.readText).call(this.vault, notePath);
            const files = this.recordPorts().files;
            const stored = await readLeftOut(files, meetingId);
            if (!stored.ok) return 0;
            // A note that cannot be read just now: every offer counts, and the window shows what is true when it opens
            if (!note.ok || note.value === null) return stored.value.filter((i) => i.state === 'offered').length;
            const kept = pruned(stored.value, note.value, this.plugin.settings.meetingMyNames);
            const saved = await writeLeftOut(files, meetingId, kept);
            if (!saved.ok) logger.warn('MeetingPipeline', 'What the note now has could not be taken off the kept list');
            return stillMissing(kept, note.value, this.plugin.settings.meetingMyNames).length;
        });
    }

    readLive(path: string): Promise<Result<string | null>> { return (this.vault.readLive ?? this.vault.readText).call(this.vault, path); }

    /** What the last remakes found and `note` does not have */
    async leftOut(meetingId: string, note: string): Promise<Result<ShownItem[]>> {
        const stored = await this.leftOutInTurn(() => readLeftOut(this.recordPorts().files, meetingId));
        return stored.ok ? ok(stillMissing(stored.value, note, this.plugin.settings.meetingMyNames)) : err(stored.error);
    }

    /** The person added these, or does not want them */
    settleLeftOut(meetingId: string, ids: readonly string[], state: Exclude<LeftOutItem['state'], 'offered'>): Promise<Result<void>> {
        return this.leftOutInTurn(async () => {
            const files = this.recordPorts().files;
            const stored = await readLeftOut(files, meetingId);
            if (!stored.ok) return err(stored.error);
            return writeLeftOut(files, meetingId, stored.value.map((i) => (ids.includes(i.id) ? { ...i, state } : i)));
        });
    }

    /**
     * New names for the speakers of a finished note, put right in the note as it stands: no model is asked. The summary names people only by
     * the names its speakers had when it was written (`writtenNames`: the newest each label was filed under, or the label), so each old name
     * becomes the new one in the owned blocks and in the brief the note was written with (`renameInNote.ts`); the actions move as on any
     * answer, inside the same lock and receipt as a remake with names. The person's own text, a Bottom line they edited, and Decided and
     * Still open lines are kept as they are, apart from the names.
     *
     * Null, and the summary is made again as before, when it cannot be done so: no names service or no answer that counts, an added call
     * transcript that changed in more than the names, two speakers who had one name, no glance block, or a brief note whose brief is not on file.
     */
    renameNote(notePath: string, request?: RelabelRequest): Promise<Result<Rewritten> | null> {
        return contained('renameNote', 'plaud-process-generate-failed', () => this.renameNoteNow(notePath, request));
    }

    private async renameNoteNow(notePath: string, request?: RelabelRequest): Promise<Result<Rewritten> | null> {
        const text = await (this.vault.readLive ?? this.vault.readText).call(this.vault, notePath);
        const identity = text.ok && text.value !== null ? isMeetingNote(text.value) : null;
        const entry = identity ? this.entries().find((e) => e.meetingId === identity.meetingId) : undefined;
        const names = this.deps.names?.();
        if (!text.ok || text.value === null || !entry?.transcriptPath || !names) return null;
        if (!this.notePathAllowed(notePath)) return err('plaud-process-kept-out');
        const file = await this.vault.readText(entry.transcriptPath);
        const parsed = file.ok && file.value !== null ? parseTranscriptFile(file.value) : null;
        if (!parsed) return null;
        const decided = await names.decideAgain(entry, parsed.lines);
        if (!decided.ok || decided.value.do !== 'go') return null;
        const answer = decided.value.named;
        // An added call transcript must say the same as when the note was made, apart from the names
        const meeting = { meetingId: entry.meetingId, transcriptPath: entry.transcriptPath };
        const addedFile = await this.added.read(meeting);
        if (!addedFile.ok) return null;
        let used: string | undefined;
        if (addedFile.value !== null) {
            const planned = await this.planNote(entry.meetingId);
            if (!planned.ok || planned.value.plan.do === 'correct' || (planned.value.plan.do === 'rewrite' && planned.value.plan.reason !== 'names')) return null;
            used = planned.value.used;
        }
        const written = writtenNames(answer.labels, names.knownActions(entry.meetingId).filed);
        // A label that had another person's name then is no correction to make by text: what was said of that name may be about them
        const rules = this.spellingRules();
        if (written.some((w) => {
            const now = answer.labels.find((l) => l.label === w.label)?.name ?? w.name;
            return !isGenericSpeaker(w.name) && !sameSpelt(w.name, now, rules) && !wordIn(w.name, now) && !wordIn(now, w.name);
        })) return null;
        // Who else was there is read only when a name is to be changed by text
        const changes = written.some((w) => !isGenericSpeaker(w.name) && answer.labels.some((l) => l.label === w.label && l.name !== w.name));
        const there = changes ? await this.thereAt(entry.meetingId) : [];
        if (there === null) return null;
        const renames = renamesOf(written, answer.labels, [...answer.present, ...othersThere(there, answer.labels)]);
        if (renames === null) return null;
        const writeId = crypto.randomUUID();
        const wroteWith = glanceWriteId(text.value);
        // A note in levels is never read again for names alone: a second reading tells the same matters a second time in other words
        const levels = ['levels', 'info'].includes(layoutOf(text.value));
        // Everyone named now must already stand in the summary under their old name: a person it never mentions needs a new reading
        const shown = [...answer.labels.filter((l) => !isGenericSpeaker(l.name)).map((l) => l.name), ...answer.present];
        // A brief note's Bottom line is made again from its brief, so the brief it was written with must be on file, and gets the names too
        let brief: ExecBriefV1 | undefined;
        let store: Result<ExecBriefStoreV1 | null> | undefined;
        let namings: Naming[] = [];
        if (hasStoredBrief(layoutOf(text.value))) {
            const read = await this.briefStore(entry.meetingId);
            const stored = read.ok && read.value !== null && wroteWith !== undefined ? read.value.briefs.find((b) => b.writeId === wroteWith) : undefined;
            const before = stored ? renamedBrief(stored.brief, renames) : null;
            namings = before ? speakersNamed(before, parsed.lines, renames) : [];
            brief = before ? briefWithSpeakers(before, namings) ?? undefined : undefined;
            if (!brief || !read.ok || read.value === null) return null;
            store = ok(withStoredBrief(read.value, entry.meetingId, writeId, brief));
        }
        const renamed = (current: string): string | null => {
            const out = renamedNote(current, renames, writeId);
            return out === null ? null : noteWithSpeakers(out, namings);
        };
        const rendered = renamed(text.value);
        if (rendered === null || (!levels && !namesShown(rendered, shown))) return null;
        const done = await this.regenerateNamed(names, answer, entry.meetingId, {
            notePath, baseline: text.value, writeId, rendered, newActions: 0, heard: parsed.lines, request, fixes: [],
            // An added call transcript changed while the edit waited: the names alone may not be all that changed
            addedCounts: () => (this.added.counts(entry.meetingId, addedFile.value?.sha256) ? null : ANSWER_CHANGED),
            // The note as it is at the write; one whose glance block is gone, or was written again meanwhile (another brief), gets nothing:
            // no owned block is replaced, and the write is refused as changed
            renderFor: (current) => ({ rendered: glanceWriteId(current) === wroteWith ? renamed(current) ?? '' : '' }), ...(store ? { store } : {}),
        });
        if (done.ok && brief) await this.keepBrief(entry.meetingId, writeId, brief);
        if (done.ok && used !== undefined) await this.noteMade(entry, used, answer);
        if (done.ok) logger.debug('MeetingPipeline', `New names were put into the note without a new reading (${renames.length} name(s))`);
        return done;
    }

    /** Everybody known to have been at a meeting: as answered, invited, and speaking in its transcript or an added one. Null: that cannot be told. */
    private async thereAt(meetingId: string): Promise<string[] | null> {
        const entry = this.entries().find((e) => e.meetingId === meetingId);
        const there = [...this.deps.names?.()?.presentAt(meetingId) ?? [], ...loadInvite(this.plugin.app, meetingId).invited.map((i) => i.name)];
        if (!entry?.transcriptPath) return there;
        const file = await this.vault.readText(entry.transcriptPath);
        const parsed = file.ok && file.value !== null ? parseTranscriptFile(file.value) : null;
        const added = await this.added.read({ meetingId, transcriptPath: entry.transcriptPath });
        if (!parsed || !added.ok) return null;
        const more = added.value ? [...added.value.value.lines.flatMap((l) => l.lines), ...added.value.value.splits] : [];
        return [...there, ...[...parsed.lines, ...more].flatMap((l) => (l.speaker ? [l.speaker] : []))];
    }

    /** The earlier names that may be replaced: surely the same person, and nobody else at the meeting is called so */
    private async earlierNamesOf(meetingId: string, labels: readonly { label: string; name: string }[], filed: FiledNames, present: readonly string[]): Promise<Map<string, string>> {
        const rules = this.spellingRules();
        const found = earlierNames(labels, filed, present, rules);
        if (found.size === 0) return found;
        // Not knowing who else was there is doubt: then no older name is replaced
        const there = await this.thereAt(meetingId);
        return there === null ? new Map() : earlierNames(labels, filed, [...present, ...othersThere(there, labels)], rules);
    }

    private spellingRules(): CorrectionRule[] { return parseCorrections(this.plugin.settings.meetingTranscriptCorrections ?? []).rules; }

    /**
     * Only the actions of a finished note, moved to the people of the answer that counts. No model is asked and nothing else changes.
     */
    moveActions(notePath: string, request: RelabelRequest): Promise<Result<{ bottomKept?: BottomKept; unchanged?: true }>> {
        return contained('moveActions', 'plaud-process-note-changed', () => this.moveActionsNow(notePath, request));
    }

    private async moveActionsNow(notePath: string, request: RelabelRequest): Promise<Result<{ bottomKept?: BottomKept; unchanged?: true }>> {
        const text = await this.vault.readText(notePath);
        const identity = text.ok && text.value !== null ? isMeetingNote(text.value) : null;
        const entry = identity ? this.entries().find((e) => e.meetingId === identity.meetingId) : undefined;
        const names = this.deps.names?.();
        if (!text.ok || text.value === null || !entry?.transcriptPath || !names) return err('plaud-process-note-changed');
        const file = await this.vault.readText(entry.transcriptPath);
        const parsed = file.ok && file.value !== null ? parseTranscriptFile(file.value) : null;
        if (!parsed) return err('meeting-names-no-transcript');
        const decided = await names.decideAgain(entry, parsed.lines);
        if (!decided.ok) return err(decided.error);
        if (decided.value.do !== 'go') return err('meeting-names-answer-changed');
        const answer = decided.value.named;
        const kept = await names.keepActionNames(entry.meetingId, answer, request.learned);
        if (!kept.ok) return kept;
        // Everything may be in the right place and already named: then only what the person said about it was to be kept.
        // Decisions that cannot be read are not "nothing left to name": say why, and write nothing
        const left = request.moves.length === 0 ? await this.namesLeft(notePath) : ok(true);
        if (!left.ok) return err(left.error);
        if (!left.value) return ok({ unchanged: true });
        // As a remake: nothing of the meeting is written into a note that is kept out
        if (!this.notePathAllowed(notePath) || exclusionReason(notePath, parsed.lines.map((l) => l.text).join('\n'), meetingGuardPolicy(this.plugin)) !== null) return err('plaud-process-kept-out');
        const done = await this.writeNamed(names, answer, entry.meetingId, { notePath, baseline: text.value, request });
        if (!done.ok) return err(done.error);
        return done.value.left === undefined ? ok({ ...(done.value.bottomKept ? { bottomKept: done.value.bottomKept } : {}), ...(done.value.same ? { unchanged: true as const } : {}) }) : err(done.value.left);
    }

    /**
     * Whether the finished note of a meeting still says "Speaker N" (or an earlier name) somewhere the app may put the name: an action's
     * words or heading, its own blocks, a copy of the talk. False when that cannot be told.
     */
    async labelsLeft(notePath: string): Promise<boolean> {
        const left = await this.namesLeft(notePath);
        return left.ok && left.value;
    }

    private async namesLeft(notePath: string): Promise<Result<boolean>> {
        const text = await this.vault.readText(notePath);
        const identity = text.ok && text.value !== null ? isMeetingNote(text.value) : null;
        const names = this.deps.names?.();
        if (!text.ok) return err('plaud-process-note-changed');
        if (!identity || text.value === null || !names) return ok(false);
        const newest = new Map(names.confirmedLabels(identity.meetingId).map((c) => [c.label, c]));
        if (newest.size === 0) return ok(false);
        const labels = [...newest.values()];
        const decided = await this.deps.actions().decided(identity.meetingId);
        if (!decided.ok) return err(decided.error);
        const mine = this.plugin.settings.meetingMyNames;
        const named = namedLabels(labels);
        const earlier = await this.earlierNamesOf(identity.meetingId, labels, names.knownActions(identity.meetingId).filed, []);
        const service = this.deps.actions();
        const tried = nameKeptActions(text.value, labels, mine, decided.value, service.rekeyCandidates(identity.meetingId), earlier).renamed;
        const rekeyable = await service.rekeyVerified(identity.meetingId, tried);
        const kept = nameKeptActions(text.value, labels, mine, decided.value, rekeyable, earlier).text;
        return ok(namedTalkCopy(namedBlocks(kept, named), new Map([...named, ...earlier])) !== text.value);
    }

    /** Put the saved names into a finished note that was named before: no name is typed again and no model is asked. */
    putNames(notePath: string): Promise<Result<{ bottomKept?: BottomKept; unchanged?: true }>> {
        return this.moveActions(notePath, { moves: [], learned: [] });
    }

    /**
     * Say in the added file what the note was made with. Not being able to costs a summary later and nothing else. `untouched`: the note,
     * when its actions could not be corrected: spellings that are still wrong in them are not counted as done, so Confirm offers them again.
     */
    private async noteMade(entry: JournalEntry, used: string, answer: Pick<NamedLines, 'labels' | 'present'>, untouched?: string): Promise<void> {
        if (!entry.transcriptPath) return;
        const meeting = { meetingId: entry.meetingId, transcriptPath: entry.transcriptPath };
        const file = await this.added.read(meeting);
        const made = file.ok && file.value ? await this.madeWith(file.value.value, answer) : null;
        const read = untouched === undefined ? null : actionsForWrite(untouched, this.plugin.settings.meetingMyNames, false);
        // A note that does not say which heading holds its actions was not changed, so nothing is noted as made with it
        if (read && !read.ok) { logger.debug('MeetingPipeline', `What the note was made with is not noted (${read.error})`); return; }
        const actions = read ? read.value : null;
        if (made && actions) made.fixes = made.fixes.filter((f) => openActionsWith(actions, new Set(), f.from) === 0);
        const done = made ? await this.added.noteMade(meeting, used, made) : err('unknown');
        if (!done.ok) logger.debug('MeetingPipeline', `It could not be noted what a note was made with (${done.error})`);
    }
    private async madeWith(added: AddedTranscript, answer: Pick<NamedLines, 'labels' | 'present'>): Promise<Applied> {
        return { namesSha256: await hashText(namesText(answer.labels, answer.present)), restSha256: await hashText(restText(added)), fixes: wholeFixes(added) };
    }

    /** What the finished note of a meeting needs now: the answer and the added file, against what the note was last made with. */
    planNote(meetingId: string): Promise<Result<{ plan: ConfirmPlan; entry: JournalEntry; answer: NamedLines; used: string }>> {
        return contained('planNote', 'plaud-process-note-changed', () => this.planNoteNow(meetingId));
    }

    private async planNoteNow(meetingId: string): Promise<Result<{ plan: ConfirmPlan; entry: JournalEntry; answer: NamedLines; used: string }>> {
        const entry = this.entries().find((e) => e.meetingId === meetingId);
        const names = this.deps.names?.();
        if (!entry?.transcriptPath || !names) return err('plaud-process-note-changed');
        const file = await this.vault.readText(entry.transcriptPath);
        const parsed = file.ok && file.value !== null ? parseTranscriptFile(file.value) : null;
        if (!parsed) return err('meeting-names-no-transcript');
        const decided = await names.decideAgain(entry, parsed.lines);
        if (!decided.ok) return err(decided.error);
        if (decided.value.do !== 'go') return err(ANSWER_CHANGED);
        const answer = decided.value.named;
        const added = await this.added.refresh({ meetingId, transcriptPath: entry.transcriptPath });
        if (!added) return err(PLAN_CHANGED);
        if (added.value.transcriptSha256 !== (await hashText(ownText(parsed.lines)))) return err('meeting-names-transcript-changed');
        return ok({ plan: planConfirm(added.value.applied, await this.madeWith(added.value, answer), names.namesStale(meetingId)), entry, answer, used: added.sha256 });
    }

    /**
     * Put the ticked spellings that are missing into a finished note. No model is asked and nothing is sent. It is worked out again inside
     * the lock of the actions review: when the summary would have to be written again after all, nothing is changed.
     */
    correctNote(meetingId: string): Promise<Result<Corrected>> {
        const names = this.deps.names?.();
        if (!names) return Promise.resolve(err('plaud-process-note-changed'));
        return this.deps.actions().relabel<Result<Corrected>>(meetingId, async (decided) => {
            const no = (code: string): { moved: 'no'; result: Result<Corrected> } => ({ moved: 'no', result: err(code) });
            const now = await this.planNote(meetingId);
            if (!now.ok) return no(now.error);
            const { plan, answer, used, entry } = now.value;
            if (plan.do === 'rewrite') return no(PLAN_CHANGED);
            if (plan.do === 'nothing') return { moved: 'no', result: ok({ words: 0, decidedLeft: 0 }) };
            const path = names.notePathOf(meetingId);
            const text = path === null ? null : await this.vault.readText(path);
            if (path === null || !text?.ok || text.value === null) return no('meeting-names-note-missing');
            const refused = (): string | null => {
                const writable = assertWritable(this.plugin.settings, 'modify', path);
                if (!writable.ok) return writable.error;
                return this.notePathAllowed(path) ? (names.answerCounts(meetingId, answer) ?? (this.added.counts(meetingId, used) ? null : PLAN_CHANGED)) : 'plaud-process-kept-out';
            };
            const work = (current: string): Result<NoteCorrection> => {
                const late = refused();
                if (late !== null) return err(late);
                if (isMeetingNote(current)?.meetingId !== meetingId) return err('plaud-process-note-changed');
                return correctNoteText(current, plan.fixes, decided.ok ? decided.value() : null);
            };
            let done = work(text.value);
            if (!done.ok) return no(done.error);
            let replaced = text.value;
            const own = await appLinesOf(this.recordPorts(), meetingId, text.value);
            let edited: Result<void> = ok(undefined);
            if (done.value.words > 0) edited = await applyNoteEdit(this.plugin, {
                kind: 'composite', filePath: path, baseline: text.value,
                recompute: (current) => { done = work(current); replaced = current; return done.ok ? ok({ content: done.value.text }) : err(done.error); },
            }, this.plugin.settings.enableReviewedEdits ? { result: { own } } : { review: false });
            if (edited.ok && done.ok && done.value.words > 0) await keepAppLines(this.recordPorts(), meetingId, replaced, done.value.text);
            const touched = done.ok && done.value.actions > 0 && (edited.ok || edited.error !== 'rejected');
            if (!edited.ok || !done.ok) return { moved: touched ? 'maybe' : 'no', result: err(!edited.ok ? edited.error : 'unknown') };
            await this.noteMade(entry, used, answer, decided.ok ? undefined : text.value);
            const { words, decidedLeft } = done.value;
            return { moved: touched ? 'yes' : 'no', result: ok({ words, decidedLeft, ...(decided.ok ? {} : { left: decided.error }) }) };
        }).catch((e: unknown) => {
            logger.warn('MeetingPipeline', 'A note could not be corrected', e);
            return err('unknown');
        });
    }

    /** The note change of a Regenerate made with the person's answer: only while that answer counts, and noted once it has landed. */
    private async regenerateNamed(
        names: NamesPort, answer: NamedLines, meetingId: string, w: { notePath: string; baseline: string; writeId: string; rendered: string; newActions: number; heard: readonly TranscriptLine[]; request?: RelabelRequest; addedCounts(): string | null; fixes: readonly CorrectionRule[]; swap?: NamedSwap; layout?: RemakeLayout; renderFor?: (current: string) => { rendered: string; layout?: RemakeLayout }; store?: Result<ExecBriefStoreV1 | null> },
    ): Promise<Result<Rewritten>> {
        await names.refresh();
        const changed = names.answerCounts(meetingId, answer);
        if (changed !== null) return err(changed);
        const kept = await names.keepReceiptAgain(meetingId, w.writeId, answer, w.request?.learned);
        if (!kept.ok) return err(kept.error);
        const edited = await this.writeNamed(names, answer, meetingId, w);
        const refused = !edited.ok && ['rejected', ACTIONS_CHANGED, ANSWER_CHANGED].includes(edited.error);
        await names.writeEnded(meetingId, w.writeId, edited.ok ? 'written' : refused ? 'rejected' : 'failed');
        return edited.ok ? ok({ newActions: w.newActions, ...edited.value }) : err(edited.error);
    }

    /**
     * The edit itself, inside the lock of the actions review: the summary blocks (when there are new ones) and the headings of undecided
     * actions, checked against the note and the decisions at the moment of writing. `left`: why no action moved.
     */
    private async writeNamed(
        names: NamesPort, answer: NamedLines, meetingId: string, w: { notePath: string; baseline: string; rendered?: string; heard?: readonly TranscriptLine[]; request?: RelabelRequest; addedCounts?(): string | null; fixes?: readonly CorrectionRule[]; swap?: NamedSwap; layout?: RemakeLayout; renderFor?: (current: string) => { rendered: string; layout?: RemakeLayout }; store?: Result<ExecBriefStoreV1 | null> },
    ): Promise<Result<{ left?: string; stayed?: number; bottomKept?: BottomKept; named?: number; unchanged?: 'kept' | 'swapped'; same?: true }>> {
        const mine = this.plugin.settings.meetingMyNames;
        const known = names.knownActions(meetingId, w.heard);
        // Actions moved without a remake: the brief the note was written with, read before the lock, makes "Your move" again
        const store = w.store ?? (w.layout ? ok(null) : await this.briefStore(meetingId));
        const older = await this.earlierNamesOf(meetingId, answer.labels, known.filed, answer.present);
        const result = w.rendered === undefined ? {} : { result: { own: await appLinesOf(this.recordPorts(), meetingId, w.baseline) } };
        return this.deps.actions().relabel(meetingId, async (decided) => {
            if (!decided.ok && w.rendered === undefined) return { moved: 'no', result: ok<{ left?: string; stayed?: number; bottomKept?: BottomKept }>({ left: decided.error }) };
            let found = false;
            let stayed = 0;
            let bottomKept: BottomKept | undefined;
            let named = 0;
            let after: string | null = null;
            let replaced = w.baseline;
            // Decided actions that only differ by a speaker label: the note is written FIRST, then their record is re-keyed (same lock). A
            // re-key that fails or never runs is healed at the next read, which sees a line that is only a confirmed relabel of its record.
            // Anything that does not check against the stored fingerprint keeps the label.
            let rekey: Renamed[] = [];
            const rekeyable = new Set<string>();
            const spoken = namedLabels(answer.labels);
            const earlier = older;
            if (decided.ok && !w.swap && (w.rendered !== undefined || decided.value().size > 0)) {
                const service = this.deps.actions();
                const tried = nameKeptActions(w.baseline, answer.labels, mine, decided.value(), service.rekeyCandidates(meetingId), earlier).renamed;
                const checked = await service.rekeyVerified(meetingId, tried);
                const plan = nameKeptActions(w.baseline, answer.labels, mine, decided.value(), checked, earlier).renamed;
                rekey = plan;
                for (const r of plan) rekeyable.add(r.blockId);
            }
            const edited = await applyNoteEdit(this.plugin, {
                kind: 'composite', filePath: w.notePath, baseline: w.baseline,
                recompute: (raw) => {
                    const late = names.answerCounts(meetingId, answer) ?? w.addedCounts?.() ?? null;
                    if (late !== null) return err(late);
                    // The note on disk is still this meeting's: one replaced by another meeting's while the edit waited is left alone.
                    if (isMeetingNote(raw)?.meetingId !== meetingId) return err('plaud-process-note-changed');
                    // Kept out while the edit waited
                    if (!this.notePathAllowed(w.notePath)) return err('plaud-process-kept-out');
                    // Moving actions or remaking: a note that does not say clearly which heading holds its actions is not changed.
                    if (!layoutGuard(raw).ok) return err('meeting-note-layout-unclear');
                    // Every change is made to the note in order one, and brought back to the order it had
                    const current = toOrderOne(raw, mine);
                    // What a remake writes, for the note as it is now (a line taken out meanwhile is not written back)
                    const now = w.renderFor ? w.renderFor(current) : { rendered: w.rendered, layout: w.layout };
                    const finish = (out: string): Result<{ content: string }> => {
                        const done = finishOne(out);
                        if (!done.ok) return done;
                        const target = now.layout?.plan.target;
                        // A remake in levels is in order two; actions only moved leave the order as it was
                        const two = target === 'levels' || (target === undefined && isOrderTwo(raw));
                        after = !two ? done.value.content : done.value.content === current && isOrderTwo(raw) ? raw : toOrderTwo(done.value.content, mine, raw);
                        replaced = raw;
                        return ok({ content: after });
                    };
                    const finishOne = (out: string): Result<{ content: string }> => {
                        // Actions moved without a remake: a brief note's "Your move" is made again from the stored brief; a Bottom line the
                        // person edited is left as it is, and the move still goes ahead
                        // No action moved by the person: only names change, and nothing is made again
                        if (!now.layout && w.request?.moves.length === 0) return ok({ content: out });
                        if (!now.layout) { const moved = refreshFromStore(out, store, mine, current); bottomKept = moved.kept; return ok({ content: moved.text }); }
                        const done = finishRemake(current, out, now.layout, mine);
                        return done.ok ? ok({ content: this.withDropped(current, done.value, w.rendered === undefined ? null : pendingOf(w.baseline)) }) : err(done.error);
                    };
                    const next = now.rendered === undefined ? current : replaceOwnedBlocks(current, now.rendered);
                    if (next === null) return err('plaud-process-note-changed');
                    if (w.swap && now.rendered !== undefined) {
                        // Everything that made the list untouched is checked again at the moment of writing, as on a remake without names.
                        if (!decided.ok || untouchedActions(current, mine, decided.value(), w.swap.written) !== w.swap.untouched) return err('plaud-process-note-changed');
                        const swapped = swapForRemake(next, w.swap.untouched, now.rendered, now.layout);
                        if (swapped === null) return err('plaud-process-note-changed');
                        const written = finish(swapped);
                        if (!written.ok) return written;
                        w.swap.committed = written.value.content;
                        found = true;
                        return written;
                    }
                    if (!decided.ok) return finish(next);
                    const parsed = parseMeetingActions(next, mine, false);
                    const all = w.request ? movesStillRight(parsed, w.request, answer.labels, mine, decided.value()) : planActions(parsed, known, answer.labels, mine, decided.value()).moves;
                    // Nobody was asked: an action whose present owner may be right stays.
                    const moves = w.request ? all : all?.filter((m) => !m.doubt) ?? null;
                    stayed = (all?.length ?? 0) - (moves?.length ?? 0);
                    const content = moves === null ? null : moveActions(next, new Map(moves.map((m) => [m.id, m.to])), mine[0], mine);
                    // Nobody was shown anything: the summary does not fail over actions that cannot move.
                    if (content === null && w.request) return err(ACTIONS_CHANGED);
                    // The summary is new; open actions keep their words, so the ticked spellings are put into them here.
                    const spelled = w.fixes && w.fixes.length > 0 ? correctActions(content ?? next, w.fixes, decided.value()) : null;
                    // A speaker who has a name now is named in the kept actions too (a decided one only when its record follows).
                    const keptNames = nameKeptActions(spelled?.text ?? content ?? next, answer.labels, mine, decided.value(), rekeyable, earlier);
                    // The note must now change exactly the decided lines whose record was re-keyed, to the words it was re-keyed for.
                    const planned = (r: readonly Renamed[]): string => JSON.stringify([...r].map((x) => [x.blockId, x.after.text, x.after.heading]).sort());
                    if (planned(keptNames.renamed) !== planned(rekey)) return err('plaud-process-note-changed');
                    named = keptNames.headings + keptNames.lines;
                    const actions = named > 0 ? keptNames.text : spelled?.text ?? content ?? next;
                    const everywhere = namedTalkCopy(namedBlocks(actions, spoken), new Map([...spoken, ...earlier]));
                    if (everywhere !== actions) named++;
                    const written = finish(everywhere);
                    if (!written.ok) return written;
                    found = (content !== null && (moves ?? []).length > 0) || (spelled?.actions ?? 0) > 0 || named > 0;
                    return written;
                },
                // With reviewed edits off there is nothing to show, and the result of the write is needed here.
            }, this.plugin.settings.enableReviewedEdits ? result : { review: false });
            if (edited.ok && after !== null) await keepAppLines(this.recordPorts(), meetingId, replaced, after);
            if (edited.ok && rekey.length > 0) {
                const keyed = await this.deps.actions().rekeyNow(meetingId, rekey).catch((e: unknown) => err<void>(e instanceof Error ? e.message : 'rekey-failed'));
                if (!keyed.ok) logger.warn('MeetingPipeline', `The actions record was not re-keyed after the relabel (${keyed.error}); the next read heals it`);
            }
            const moved = !found || (!edited.ok && edited.error === 'rejected') ? 'no' : edited.ok ? 'yes' : 'maybe';
            const kept = bottomKept ? { bottomKept } : {};
            // Nothing the person can see changed (the write id of the glance block does not count): the remake says so.
            const extra = { ...(w.rendered === undefined && after !== null && after === replaced ? { same: true as const } : {}), ...(named > 0 ? { named } : {}), ...(w.rendered !== undefined && after !== null && (w.swap ? sameBodyAndIds(after, w.baseline) : withoutGlanceWriteId(after) === withoutGlanceWriteId(w.baseline)) ? { unchanged: w.swap ? 'swapped' as const : 'kept' as const } : {}) };
            return { moved, result: edited.ok ? ok(decided.ok ? { ...(stayed > 0 ? { stayed } : {}), ...kept, ...extra } : { left: decided.error, ...kept, ...extra }) : err(edited.error) };
        });
    }

    // ---- ports -------------------------------------------------------------------------------------------------------------

    private notePathAllowed(path: string): boolean {
        return pathExclusion(normalisePath(path), sweepPolicy(this.plugin)) === null && assertWritable(this.plugin.settings, 'modify', path).ok;
    }

    private async checkEgress(kind: 'transcription' | 'diarization' | 'llm'): Promise<Result<void>> {
        if (!this.plugin.settings.plaudAutoProcessConsent) return err('plaud-process-consent-needed');
        const resolved = await resolveMeetingEgress(this.plugin);
        return this.agreedTo(kind, resolved[kind]);
    }

    /** Whether the person approved exactly this recipient. Without a wait, so a send right after it goes to the recipient that was checked. */
    private agreedTo(kind: 'transcription' | 'diarization' | 'llm', recipient: Recipient | null): Result<void> {
        const consent = this.plugin.settings.plaudAutoProcessConsent;
        if (!consent) return err('plaud-process-consent-needed');
        return egressMismatch(consent, kind, recipient) === null ? ok(undefined) : err('plaud-process-consent-stale');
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
            canChunk: () => !Platform.isMobile,
            egressAllowed: (route) => this.checkEgress(route === 'diarized' || route === 'diarized-split' ? 'diarization' : 'transcription'),
            ...(Platform.isMobile ? {} : { long: this.longPorts() }),
            ...(plugin.settings.meetingUsePlaudTranscript ? { plaudTranscript: this.plaudLines } : {}),
            transcribe: (route, bytes, entry, signal) => this.transcribeProvider(route, bytes, entry, signal),
            sayHowMade: () => plugin.settings.azureSpeechPhraseHints || addCallTranscriptOn(plugin.settings),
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
                // A release (hand-off to the capture inbox) is final: a late save from work that was running must not undo it.
                if (j.entries[entry.plaudId]?.stage === 'released' && entry.stage !== 'released') return err('plaud-process-note-changed');
                j.entries[entry.plaudId] = entry;
                const r = await this.store.save(j);
                this.deps.emit();
                return r;
            },
            now: () => new Date(),
        };
    }

    private partPath(entry: JournalEntry, i: number): string {
        return `${this.plugin.manifest.dir ?? ''}/plaud-processing/${entry.meetingId}.part-${i}.json`;
    }

    /** The long-recording path (desktop only): FFmpeg split, per-part provider calls, per-part durable results. */
    private longPorts(): LongRecordingPorts {
        const plugin = this.plugin;
        const speechModel: LongRecordingPorts['model'] = () => (plugin.settings.azureSpeechModel === 'mai-transcribe' ? 'mai-transcribe' : 'default');
        const snapshotAllowed: LongRecordingPorts['snapshotAllowed'] = async (snapshot, entry) => {
            const resolved = await resolveMeetingEgress(plugin);
            if (!sameRecipient(snapshot.recipient, resolved.diarization)) return err('plaud-process-consent-stale');
            // What the parts are asked for is pinned too: a setting changed since the plan would mix two recognitions in one transcript.
            const s = plugin.settings;
            if (speechModel() !== snapshot.model) return err('plaud-process-split-settings-changed');
            if (this.speakerLimit(entry) !== snapshot.maxSpeakers) return err('plaud-process-split-settings-changed');
            // Planned before names and terms went to the default model: its parts go on without them.
            if (sendsHints(s) && snapshot.phraseRules === undefined) return ok(undefined);
            // Someone removed or renamed since is not sent any more as before, not even in the parts that are left.
            const names = await this.splitPhrases(snapshot, entry);
            return names !== null && (await phrasesSha(plugin, names)) === snapshot.phrasesSha256 ? ok(undefined) : err('plaud-process-split-settings-changed');
        };
        return {
            model: speechModel,
            probeDuration: (bytes, ext) => probeAudioDurationSec(bytes, ext),
            canSplit: () => checkSplitCapability(),
            makeSnapshot: async (entry) => {
                const resolved = await resolveMeetingEgress(plugin);
                const s = plugin.settings;
                const { names, people } = await this.phraseNamesFor(entry);
                return {
                    recipient: resolved.diarization ?? { provider: '', host: '', deployment: '' },
                    model: speechModel(),
                    locale: null, maxSpeakers: this.speakerLimit(entry), timestamps: 'word', phrasesSha256: await phrasesSha(plugin, names),
                    ...(people === null ? {} : { phrasePeople: people }),
                    ...(sendsHints(s) ? { phraseRules: PHRASE_RULES } : {}),
                };
            },
            snapshotAllowed,
            beforePart: async (entry) => {
                const consent = await this.checkEgress('diarization');
                if (!consent.ok) return consent;
                return entry.split ? snapshotAllowed(entry.split.snapshot, entry) : err('plaud-process-split-failed');
            },
            prepare: async (entry, signal) => {
                const audio = await this.vault.readAudio(entry.audioPath);
                if (!audio.ok || !audio.value) return err('plaud-process-audio-changed');
                if (!entry.split) return err('plaud-process-split-failed');
                if ((await hashBytes(audio.value)) !== entry.audioSha256) return err('plaud-process-audio-changed');
                return prepareSplit(audio.value, entry.audioPath.split('.').pop() ?? 'bin', entry.split.durationSec, signal);
            },
            dispose: (src) => disposeSplit(src),
            cut: (src, i, startSec, lenSec, signal) => cutPart(src, i, startSec, lenSec, signal),
            transcribePart: async (bytes, i, signal, entry, refused) => {
                try {
                    const bare = sendsHints(plugin.settings) && (entry.split?.hintsRefused === true || entry.split?.snapshot.phraseRules === undefined);
                    const names = bare ? [] : entry.split ? await this.splitPhrases(entry.split.snapshot, entry) : phraseNames(plugin.settings);
                    if (names === null) return err('plaud-process-split-settings-changed');
                    // Chosen after the names, which took time, and checked without another wait: the part goes to the recipient that was approved.
                    const sel = await resolveDiarizationFor(plugin);
                    if (sel.kind !== 'available') return err('plaud-process-transcribe-failed');
                    const recipient = diarizationRecipient(sel, plugin.settings);
                    const agreed = this.agreedTo('diarization', recipient);
                    if (!agreed.ok) return err(agreed.error);
                    // Another model or recipient chosen since the plan would mix two recognitions in one transcript.
                    const pinned = entry.split?.snapshot;
                    if (pinned && (!sameRecipient(pinned.recipient, recipient) || pinned.model !== speechModel())) return err('plaud-process-split-settings-changed');
                    if (signal.aborted) return err('plaud-process-transcribe-failed');
                    const provider = createDiarizationProviderFor(plugin, sel.providerName);
                    const res = await provider.transcribeWithDiarization(plugin.app, bufferOf(bytes), { signal, filename: `part-${i}.mp3`, mimeType: 'audio/mpeg', timestamps: 'word', timeoutMs: SPEECH_LONG_TIMEOUT_MS, phraseNames: names, maxSpeakers: pinned?.maxSpeakers ?? entry.maxSpeakers,
                        withoutPhrases: bare, onPhrasesRefused: refused });
                    if (!res.ok) {
                        logger.warn('MeetingPipeline', `Part ${i} failed: ${String(res.error)}`);
                        return err(isSpeechTimeout(String(res.error)) ? TRANSCRIBE_TIMEOUT : 'plaud-process-transcribe-failed');
                    }
                    const segments: StitchSegment[] = res.value.labelled.segments.map((s) => ({
                        startMs: s.startMs, endMs: s.endMs, text: s.text, ...(s.speaker ? { speaker: s.speaker } : {}), ...(s.words ? { words: s.words } : {}),
                    }));
                    const { hints, hintsLeft } = res.value;
                    return ok({ segments, model: res.value.model ?? 'default', ...(hints === undefined ? {} : { hints }), ...(hintsLeft === undefined ? {} : { hintsLeft }) });
                } catch (e) {
                    logger.warn('MeetingPipeline', 'A part failed', e);
                    return err('plaud-process-transcribe-failed');
                }
            },
            savePart: async (entry, i, part) => {
                try {
                    const dir = `${plugin.manifest.dir ?? ''}/plaud-processing`;
                    if (!(await plugin.app.vault.adapter.exists(dir))) await plugin.app.vault.adapter.mkdir(dir);
                    const text = JSON.stringify(part);
                    await plugin.app.vault.adapter.write(this.partPath(entry, i), text);
                    return ok(await hashText(text));
                } catch (e) {
                    logger.warn('MeetingPipeline', 'Could not keep a part', e);
                    return err('plaud-process-split-storage');
                }
            },
            loadPart: async (entry, i, sha256) => {
                const path = this.partPath(entry, i);
                let text: string;
                try {
                    if (!(await plugin.app.vault.adapter.exists(path))) return ok(null);
                    text = await plugin.app.vault.adapter.read(path);
                } catch (e) {
                    logger.warn('MeetingPipeline', 'Could not read a kept part', e);
                    return err('plaud-process-split-storage');
                }
                if ((await hashText(text)) !== sha256) return ok(null);
                try {
                    const parsed = JSON.parse(text) as Partial<PartResult>;
                    return Array.isArray(parsed.segments) && (parsed.model === 'default' || parsed.model === 'mai-transcribe') ? ok(parsed as PartResult) : ok(null);
                } catch {
                    return ok(null);
                }
            },
            saveEntry: (entry) => this.transcribePorts().saveEntry(entry),
            discardParts: async (entry) => {
                try {
                    const dir = `${plugin.manifest.dir ?? ''}/plaud-processing`;
                    const listed = await plugin.app.vault.adapter.list(dir);
                    for (const f of listed.files) if (f.slice(f.lastIndexOf('/') + 1).startsWith(`${entry.meetingId}.part-`)) await plugin.app.vault.adapter.remove(f);
                } catch (e) { logger.warn('MeetingPipeline', 'Could not remove the kept parts; they stay in the plugin data folder', e); }
            },
        };
    }

    /** The spelling help for one recording, worked out once when its transcription starts. */
    private async phraseNamesFor(entry: JournalEntry): Promise<{ names: readonly string[]; people: string[] | null }> {
        const rest = phraseNames(this.plugin.settings);
        const service = this.deps.names?.();
        if (!service?.helpsSpelling()) return { names: rest, people: null };
        await service.refresh();
        const people = service.phrasePeople(entry.meetingId) ?? [];
        return { names: phraseNamesWith([...this.invitedNames(service, entry), ...(service.namesOf(people) ?? [])], rest), people };
    }

    /** Who was on the recording's invite, under the name each has now. None: the list is as it was. */
    private invitedNames(service: NamesPort, entry: JournalEntry | undefined): string[] {
        if (!entry) return [];
        return loadInvite(this.plugin.app, entry.meetingId).invited.flatMap((i) => (i.id === undefined ? [i.name] : service.namesOf([i.id]) ?? []));
    }

    /** The speaker cap for one recording: from its invite, else the setting. */
    private speakerLimit(entry: JournalEntry | undefined): number | null {
        const setting = this.plugin.settings.azureSpeechMaxSpeakers;
        return entry?.maxSpeakers ?? (typeof setting === 'number' ? setting : null);
    }

    /**
     * For a check by hand: transcribe one vault recording whole, with speakers, as processing would send it. Nothing is written anywhere.
     * The consent and keep-out rules apply.
     */
    transcribeOnce(audioPath: string, options: { maxSpeakers?: number } = {}): Promise<Result<{ durationSec: number; speakers: string[]; lines: TranscriptLine[] }>> {
        return contained('transcribeOnce', 'plaud-process-transcribe-failed', () => this.transcribeOnceNow(audioPath, options));
    }

    private async transcribeOnceNow(audioPath: string, options: { maxSpeakers?: number } = {}): Promise<Result<{ durationSec: number; speakers: string[]; lines: TranscriptLine[] }>> {
        const plugin = this.plugin;
        if (!this.readAllowed(audioPath)) return err('plaud-process-kept-out');
        const audio = await this.vault.readAudio(audioPath);
        if (!audio.ok || !audio.value) return err('plaud-process-audio-changed');
        const consent = await this.checkEgress('diarization');
        if (!consent.ok) return consent;
        const sel = await resolveDiarizationFor(plugin);
        if (sel.kind !== 'available') return err('plaud-process-transcribe-failed');
        const agreed = this.agreedTo('diarization', diarizationRecipient(sel, plugin.settings));
        if (!agreed.ok) return err(agreed.error);
        const name = audioPath.slice(audioPath.lastIndexOf('/') + 1);
        const provider = createDiarizationProviderFor(plugin, sel.providerName);
        const send = (bytes: Uint8Array, filename: string, mimeType?: string): ReturnType<typeof provider.transcribeWithDiarization> => provider.transcribeWithDiarization(plugin.app, bufferOf(bytes), {
            filename, ...(mimeType ? { mimeType } : {}), timeoutMs: SPEECH_LONG_TIMEOUT_MS, phraseNames: phraseNames(plugin.settings), maxSpeakers: options.maxSpeakers,
        });
        let res = await send(audio.value, name);
        if (!res.ok && AUDIO_NOT_DECODED.test(String(res.error))) {
            const copy = await this.readableCopy(audio.value, name, undefined);
            if (!copy.ok) return err(copy.error);
            const still = this.agreedTo('diarization', diarizationRecipient(sel, plugin.settings));
            if (!still.ok) return err(still.error);
            res = await send(copy.value.bytes, copy.value.name, copy.value.mime);
        }
        if (!res.ok) return err(String(res.error));
        const { lines } = heardOf(res.value);
        return ok({ durationSec: (res.value.labelled.segments.at(-1)?.endMs ?? 0) / 1000, speakers: distinctSpeakers(lines), lines });
    }

    /** The spelling help a split was planned with, or null when one of its people was removed or the setting is off now. */
    private async splitPhrases(snapshot: SplitSnapshot, entry?: JournalEntry): Promise<readonly string[] | null> {
        const rest = phraseNames(this.plugin.settings);
        if (!snapshot.phrasePeople) return rest;
        const service = this.deps.names?.();
        if (!service?.helpsSpelling()) return null;
        await service.refresh();
        const names = service.namesOf(snapshot.phrasePeople);
        return names && phraseNamesWith([...this.invitedNames(service, entry), ...names], rest);
    }

    private async transcribeProvider(route: Route, bytes: Uint8Array, entry: JournalEntry, signal: AbortSignal): Promise<Result<Heard>> {
        const plugin = this.plugin;
        const name = entry.audioPath.slice(entry.audioPath.lastIndexOf('/') + 1);
        if (signal.aborted) return err('plaud-process-transcribe-failed');
        try {
            if (route === 'diarized') {
                const { names: spelling } = await this.phraseNamesFor(entry);
                // Chosen after the names, which took time, and checked without another wait: the recording goes to the recipient that was approved.
                const sel = await resolveDiarizationFor(plugin);
                if (sel.kind !== 'available') return err('plaud-process-transcribe-failed');
                const agreed = this.agreedTo('diarization', diarizationRecipient(sel, plugin.settings));
                if (!agreed.ok) return err(agreed.error);
                const provider = createDiarizationProviderFor(plugin, sel.providerName);
                if (signal.aborted) return err('plaud-process-transcribe-failed');
                // A long recording is cut after a timeout (`transcribeRecording`), not sent whole again
                const cuts = async (): Promise<boolean> => (await cutAfterTimeout(bytes, name.split('.').pop() ?? 'bin', { canSplit: checkSplitCapability, probeDuration: probeAudioDurationSec })) !== null;
                const res = await provider.transcribeWithDiarization(plugin.app, bufferOf(bytes), { signal, filename: name, timeoutMs: SPEECH_LONG_TIMEOUT_MS, phraseNames: spelling, maxSpeakers: entry.maxSpeakers, stopOnGatewayTimeout: cuts });
                if (res.ok) return ok(heardOf(res.value));
                // The stored guidance is generic; the real reason goes to the log so a failure can be diagnosed.
                logger.warn('MeetingPipeline', `Speaker transcription failed: ${String(res.error)}`);
                if (NO_SPEECH.test(String(res.error))) return err('plaud-process-no-speech');
                // A recording the speaker service cannot decode (Plaud's Opus audio, for one) is still transcribed, without speaker labels:
                // a meeting without names is far better than no meeting. The plain provider is a separate consent recipient, so it is checked first.
                // The service said the recording is longer than one request takes (the duration probe was unavailable or wrong).
                if (isAudioTooLong(String(res.error))) return err('plaud-process-audio-too-long');
                if (isSpeechTimeout(String(res.error))) return err(TRANSCRIBE_TIMEOUT);
                if (!AUDIO_NOT_DECODED.test(String(res.error)) || signal.aborted) return err('plaud-process-transcribe-failed');
                // First choice: send a copy it can read and keep the speaker labels.
                const copy = await this.readableCopy(bytes, name, signal);
                if (signal.aborted) return err('plaud-process-transcribe-failed');
                if (copy.ok) {
                    // The permission is checked again just before this send: the conversion took time and the recipient may have changed.
                    // Chosen anew, so the copy goes to the recipient that is checked here, not to one chosen before the conversion.
                    const now = await resolveDiarizationFor(plugin);
                    if (now.kind !== 'available') return err('plaud-process-consent-stale');
                    const still = this.agreedTo('diarization', diarizationRecipient(now, plugin.settings));
                    if (!still.ok) return err(still.error);
                    if (signal.aborted) return err('plaud-process-transcribe-failed');
                    const again = await createDiarizationProviderFor(plugin, now.providerName).transcribeWithDiarization(plugin.app, bufferOf(copy.value.bytes), { signal, filename: copy.value.name, mimeType: copy.value.mime, timeoutMs: SPEECH_LONG_TIMEOUT_MS, phraseNames: spelling, maxSpeakers: entry.maxSpeakers, stopOnGatewayTimeout: cuts });
                    if (again.ok) return ok(heardOf(again.value));
                    logger.warn('MeetingPipeline', `Speaker transcription of the ${copy.value.mime} copy failed: ${String(again.error)}`);
                    if (NO_SPEECH.test(String(again.error))) return err('plaud-process-no-speech');
                    if (signal.aborted) return err('plaud-process-transcribe-failed');
                    if (isAudioTooLong(String(again.error))) return err('plaud-process-audio-too-long');
                    // A long recording without speakers is of little use: a fault of the moment is tried again, never settled for.
                    if (copy.value.long && !AUDIO_NOT_DECODED.test(String(again.error))) return err(isSpeechTimeout(String(again.error)) ? TRANSCRIBE_TIMEOUT : 'plaud-process-transcribe-failed');
                } else if (copy.error === LONG_COPY_FAILED) return err('plaud-process-transcribe-failed');
                const plainRoute: Route | null = bytes.byteLength <= PLAIN_DIRECT_MAX_BYTES ? 'plain' : (Platform.isMobile ? null : 'plain-chunked');
                if (plainRoute === null) return err('plaud-process-transcribe-failed');
                const allowed = await this.checkEgress('transcription');
                if (!allowed.ok) return err(allowed.error);
                if (signal.aborted) return err('plaud-process-transcribe-failed');
                return await this.transcribePlain(plainRoute, bytes, entry, name, signal);
            }
            return await this.transcribePlain(route, bytes, entry, name, signal);
        } catch (e) {
            logger.warn('MeetingPipeline', 'Transcription failed', e);
            return err('plaud-process-transcribe-failed');
        }
    }

    /**
     * A copy of a recording the speaker service could not decode, in a format it can. WAV, by the shell's own codecs; a recording whose WAV
     * would be over the upload limit (from about 1 h 49 min) is made a compact MP3 by FFmpeg instead, else it would lose its speakers.
     */
    private async readableCopy(bytes: Uint8Array, name: string, signal: AbortSignal | undefined): Promise<Result<{ bytes: Uint8Array; name: string; mime: string; long: boolean }>> {
        const stem = name.replace(/\.[^.]+$/, '');
        const ext = name.split('.').pop() ?? 'bin';
        const probed = await probeAudioDurationSec(bytes, ext);
        if (probed.ok && wavBytes(probed.value) > DIARIZED_MAX_BYTES && (await checkSplitCapability()).ok) {
            const mp3 = await recodeWhole(bytes, ext, signal);
            return mp3.ok ? ok({ bytes: mp3.value, name: `${stem}.mp3`, mime: 'audio/mpeg', long: true }) : err(LONG_COPY_FAILED);
        }
        const wav = await convertToWav(bytes);
        return wav.ok ? ok({ bytes: wav.value, name: `${stem}.wav`, mime: 'audio/wav', long: false }) : err(wav.error);
    }

    /** The plain lane: one provider call over the bytes, or the vault file with FFmpeg chunking for a large file. */
    private async transcribePlain(route: Route, bytes: Uint8Array, entry: JournalEntry, name: string, signal: AbortSignal): Promise<Result<Heard>> {
        const plugin = this.plugin;
        const cfg = await getAudioTranscriptionApiKey(plugin);
        // Stopped while the key was read: nothing is sent.
        if (!cfg || signal.aborted) return err('plaud-process-transcribe-failed');
        // Reading the key took time: the permission is checked for exactly the key and endpoint this request uses.
        const agreed = this.agreedTo('transcription', transcriptionRecipient(cfg));
        if (!agreed.ok) return err(agreed.error);
        const opts: TranscriptionOptions = { provider: cfg.provider, apiKey: cfg.key, ...(cfg.azureEndpoint ? { azureEndpoint: cfg.azureEndpoint } : {}), extension: name.split('.').pop()?.toLowerCase(), signal };
        let result;
        if (route === 'plain-chunked') {
            const file = plugin.app.vault.getAbstractFileByPath(entry.audioPath);
            if (!(file instanceof TFile)) return err('plaud-process-audio-changed');
            result = await transcribeAudioWithFullWorkflow(plugin.app, file, opts);
        } else {
            result = await transcribeAudioFromData(bytes, name, opts);
        }
        if (!result.success) {
            logger.warn('MeetingPipeline', `Plain transcription failed: ${String(result.errorCode ?? result.error ?? '')}`);
            return err(result.errorCode ?? 'plaud-process-transcribe-failed');
        }
        const segs = (result.segments ?? []).map((s) => ({ at: s.start, text: s.text.trim() })).filter((l) => l.text !== '');
        if (segs.length > 0) return ok({ lines: segs });
        // A successful answer with no words: the recording has no speech, which no change of provider or key would fix.
        const whole = (result.transcript ?? '').trim();
        return whole !== '' ? ok({ lines: [{ at: 0, text: whole }] }) : err('plaud-process-no-speech');
    }

    private briefStorePath(meetingId: string): string {
        return `${this.plugin.manifest.dir ?? ''}/plaud-processing/${meetingId}.briefs.json`;
    }

    /**
     * The briefs this meeting's brief notes were written with (`BriefStoreV1`), read for a write that changes actions without a remake.
     * `ok(null)` when there is none; `BRIEF_STORE_UNREADABLE` when the file cannot be read, does not parse or is not this meeting's valid
     * store. Either way "Your move" is then left as it is, never guessed from the note's text.
     */
    async briefStore(meetingId: string): Promise<Result<ExecBriefStoreV1 | null>> {
        const path = this.briefStorePath(meetingId);
        let text: string;
        try {
            if (!(await this.plugin.app.vault.adapter.exists(path))) return ok(null);
            text = await this.plugin.app.vault.adapter.read(path);
        } catch (e) {
            logger.warn('MeetingPipeline', 'Could not read the stored briefs', e);
            return err(BRIEF_STORE_UNREADABLE);
        }
        const store = parseBriefStore(text, meetingId);
        return store ? ok(store) : err(BRIEF_STORE_UNREADABLE);
    }

    /**
     * The note as it is before a fresh start replaces its summary, kept in the plugin folder (`<meeting id>.before-fresh.md`, the latest
     * one only) so nothing the person wrote is gone for good. Not being able to keep it stops the remake.
     */
    private async keepCopyBeforeFresh(meetingId: string, text: string): Promise<Result<void>> {
        const dir = `${this.plugin.manifest.dir ?? ''}/plaud-processing`;
        try {
            await keepNoteCopyIn(this.plugin.app.vault.adapter, dir, `${dir}/${meetingId}.before-fresh.md`, text);
            return ok(undefined);
        } catch (e) {
            logger.warn('MeetingPipeline', 'Could not keep the note before starting fresh', e);
            return err('meeting-fresh-copy-failed');
        }
    }

    /**
     * Keeps the brief a brief write rendered, right after the note was written with it (the note is the source of truth: the brief is
     * used only for the write id its glance block carries). Not being able to costs only "Your move" on a later action change.
     */
    private async keepBrief(meetingId: string, writeId: string, brief: ExecBriefV1): Promise<void> {
        try {
            await keepBriefIn(this.plugin.app.vault.adapter, `${this.plugin.manifest.dir ?? ''}/plaud-processing`, this.briefStorePath(meetingId), meetingId, writeId, brief);
        } catch (e) {
            logger.warn('MeetingPipeline', 'Could not keep the brief the note was written with', e);
        }
    }

    /**
     * The content a note was generated from, as stored beside the journal. `null`: none, one that is not the journal's (its hash differs) or
     * of another shape. An error: the store could not be read, which is not the same as none, so the queue retries the read.
     */
    private async storedContent(entry: JournalEntry): Promise<Result<NoteContent | null>> {
        const adapter = this.plugin.app.vault.adapter;
        const path = this.sidecarPath(entry);
        let text: string;
        try {
            if (!(await adapter.exists(path))) return ok(null);
            text = await adapter.read(path);
        } catch (e) {
            logger.warn('MeetingPipeline', 'Could not read the generated content', e);
            return err('plaud-process-generate-failed');
        }
        if (entry.contentSha256 && (await hashText(text)) !== entry.contentSha256) return ok(null);
        try {
            const parsed = JSON.parse(text) as unknown;
            // A sidecar of another shape is regenerated, never rendered.
            return ok(isNoteContent(parsed) ? parsed : null);
        } catch {
            return ok(null);
        }
    }

    private sidecarPath(entry: JournalEntry): string {
        const dir = this.plugin.manifest.dir ?? '';
        return `${dir}/plaud-processing/${entry.meetingId}.json`;
    }

    private queuePorts(): QueuePorts {
        const plugin = this.plugin;
        const tp = (): TranscribePorts => this.transcribePorts();
        return {
            journal: this.store,
            enabled: () => this.enabled(),
            isLarge: (entry) => {
                if (entry.source) return Promise.resolve(false);
                const f = plugin.app.vault.getAbstractFileByPath(entry.audioPath);
                return Promise.resolve(f instanceof TFile && f.stat.size > LARGE_AUDIO_BYTES);
            },
            // A transcript import has its transcript from the start: reaching transcription means its import never finished. No provider is asked.
            transcribe: (entry, signal) => (entry.source ? Promise.resolve(err('meeting-transcript-import-interrupted')) : transcribeRecording(entry, tp(), signal)),
            transcriptAllowed: (entry, text) => exclusionReason(entry.notePath, text, meetingGuardPolicy(plugin)) === null,
            nameSpeakers: (lines, signal) => this.nameSpeakers(lines, signal),
            ...(this.deps.names ? { names: (entry, lines) => this.deps.names!().decide(entry, lines), held: (entry) => { this.deps.names!().holdStarted(entry); void this.showNamesLine(entry); } } : {}),
            discardParts: Platform.isMobile ? undefined : (entry) => this.longPorts().discardParts(entry),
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
            // A fresh service per run: its notification hook is per-instance state, so overlapping jobs never share it.
            generate: (entry, lines, signal, present) => this.generate(entry, lines, signal, new MinutesService(plugin), present),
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
            loadContent: (entry) => this.storedContent(entry),
            write: async (entry, content, signal) => {
                // An agenda made for the Agenda check while the documents are now off would be lost: the note is made again, with the agenda in it
                if (content.kind === 'meeting' && content.agendaCheck && !meetingDocumentsOn(plugin.settings)) return err(MADE_FOR_OTHER_SETTINGS);
                const written = await this.writeNote(entry, content);
                if (!written.ok || !written.value.writeId) return written;
                await this.keepWritten(written.value, content);
                if (content.kind === 'meeting' && content.layout !== undefined) await this.keepBrief(entry.meetingId, written.value.writeId, content.brief);
                // The agenda named with the meeting goes into the Agenda check of the note as written, before it is renamed
                await this.writeAgendaCheck(written.value.notePath, content, signal);
                // The note is written and valid; renaming it to its title is a separate, fail-open step.
                const recorded = this.deps.plaudLedger().entries[entry.plaudId];
                const own = entry.source ?? entry.inbox;
                const imported = own
                    ? { recorded: own.recorded, title: own.title, plaudId: entry.plaudId }
                    : recorded ? { recorded: recorded.recorded, title: recorded.title, plaudId: entry.plaudId } : undefined;
                return ok(await renameAfterWrite(written.value, content.title, written.value.writeId, this.renamePorts(), imported));
            },
            now: () => new Date(),
            onChange: () => this.deps.emit(),
            log: (m) => logger.debug('MeetingPipeline', m),
        };
    }

    /** The names part of a write: only content made with the person's answer has one. */
    private async writeNote(entry: JournalEntry, content: NoteContent): Promise<Result<JournalEntry>> {
        const names = this.deps.names?.();
        let keepIds: WriterPorts['keepIds'];
        // A note made again keeps the actions the person had decided on. What cannot be told now blocks the review as well.
        if (entry.again) {
            const records = await this.deps.actions().records(entry.meetingId);
            // Unreadable is not "none": a note written without them would offer a sent action again.
            if (!records.ok) return err(records.error);
            if (records.value.length > 0) {
                const owners = content.actions.map((a) => a.owner).concat(names?.confirmedLabels(entry.meetingId).map((c) => c.name) ?? [], this.plugin.settings.meetingMyNames);
                const carried = await carryDecided(content.actions, records.value, owners, this.plugin.settings.meetingMyNames, content.kind === 'voice');
                content = { ...content, actions: carried.actions };
                keepIds = (drawn) => carried.ids(drawn);
            }
        }
        const used = content.kind === 'meeting' ? content.names : undefined;
        if (entry.transcriptPath) await this.added.refresh({ meetingId: entry.meetingId, transcriptPath: entry.transcriptPath });
        const addedCounts = (): string | null => (!entry.transcriptPath || content.kind !== 'meeting' || this.added.counts(entry.meetingId, content.added) ? null : ANSWER_CHANGED);
        if (!names || content.kind !== 'meeting' || !used) return this.writeContent(entry, content, { answerCounts: addedCounts, keepIds });
        await names.refresh();
        let writeId: string | null = null;
        const written = await this.writeContent(entry, content, {
            keepIds,
            answerCounts: () => names.answerCounts(entry.meetingId, used) ?? addedCounts(),
            receipt: (id) => { writeId = id; return names.keepReceipt(entry.meetingId, id, content, used); },
        });
        const id = written.ok ? written.value.writeId ?? writeId : writeId;
        if (id !== null && id !== undefined) await names.writeEnded(entry.meetingId, id, written.ok ? 'written' : 'failed');
        if (written.ok && content.added !== undefined) {
            const now = await this.planNote(entry.meetingId);
            // Only while the names are still those the summary was made with
            if (now.ok && now.value.used === content.added && JSON.stringify(now.value.answer.labels) === JSON.stringify(used.labels) && names.answerCounts(entry.meetingId, used) === null) await this.noteMade(entry, content.added, now.value.answer);
        }
        return written;
    }

    /** What the person dropped into a part the app writes stays, and what was added is no longer waiting when this summary has read it. */
    private withDropped(current: string, next: string, seen: string | null): string {
        return meetingDocumentsOn(this.plugin.settings) ? withoutPending(keepEmbeds(current, next), seen) : next;
    }

    /** Joins and the first write of one meeting's note take turns, so a typed task never falls between them. */
    readonly perMeeting = oneAtATimeByKey();
    /** The `aio-update` each meeting's note had when its content was made: only that one is answered by writing it */
    private readonly seenUpdate = new Map<string, string | null>();

    /** Before anything is read for the first summary: what is added later waits for the next one. */
    private async seeUpdate(entry: JournalEntry, noteText: string | null): Promise<void> {
        const read = noteText === null ? await this.vault.readText(entry.notePath) : ok(noteText);
        this.seenUpdate.set(entry.meetingId, read.ok && read.value !== null ? pendingOf(read.value) : null);
    }

    private async writeContent(entry: JournalEntry, content: NoteContent, names: Pick<WriterPorts, 'answerCounts' | 'receipt' | 'keepIds'>): Promise<Result<JournalEntry>> {
        if (!meetingDocumentsOn(this.plugin.settings) || !entry.transcriptPath) return this.writeContentNow(entry, content, names, {});
        const meeting = { meetingId: entry.meetingId, transcriptPath: entry.transcriptPath };
        return this.perMeeting(entry.meetingId, async () => {
            const file = await this.myNotes.read(meeting);
            // A notes file that cannot be read may hold tasks: the note waits, as it does when it is made
            if (!file.ok) return err('meeting-notes-remake-unreadable');
            return this.writeContentNow(entry, content, names, { typedTasks: file.value ? archivedTasks(file.value.text) : [], seenUpdate: this.seenUpdate.get(entry.meetingId) ?? null });
        });
    }

    private writeContentNow(entry: JournalEntry, content: NoteContent, names: Pick<WriterPorts, 'answerCounts' | 'receipt' | 'keepIds'>, joined: Pick<WriteOptions, 'typedTasks' | 'seenUpdate'>): Promise<Result<JournalEntry>> {
        const plugin = this.plugin;
        const tp = (): TranscribePorts => this.transcribePorts();
        // The heading the importer wrote, from its own record: only that heading may be replaced by the generated title.
        const importedTitle = (entry.source ?? entry.inbox)?.title ?? this.deps.plaudLedger().entries[entry.plaudId]?.title;
        return writeMeetingNote(entry, content, {
            readText: (p) => this.vault.readText(p),
            editNote: async (path, baseline, recompute) => {
                // The texts of the edit itself: what the person typed before or after it is not the app's.
                let made: { from: string; to: string } | null = null as { from: string; to: string } | null;
                const edited = await applyNoteEdit(plugin, {
                    kind: 'composite', filePath: path, baseline,
                    recompute: (current) => { const r = recompute(current); made = r.ok ? { from: current, to: r.value } : null; return r.ok ? ok({ content: r.value }) : err(r.error); },
                }, { review: false });
                if (edited.ok && made) await keepAppLines(this.recordPorts(), entry.meetingId, made.from, made.to);
                return edited;
            },
            notePathAllowed: (p) => this.notePathAllowed(p),
            saveEntry: (e) => tp().saveEntry(e),
            uuid: () => crypto.randomUUID(),
            now: () => new Date(),
            ...names,
        }, {
            myNames: plugin.settings.meetingMyNames, ...joined,
            ...(meetingDocumentsOn(plugin.settings) ? { documents: true } : {}), ...(meetingTaskListOn(plugin.settings) ? { taskLists: true } : {}),
            ...(entry.transcriptPath ? { transcriptPath: entry.transcriptPath } : {}),
            // Today's rendering and the one before 2026-12-14, so a recording imported earlier is still retitled.
            ...(importedTitle !== undefined ? { importedHeadings: [displayTitle(importedTitle), displayTitle(importedTitle, true)] } : {}),
        });
    }

    /**
     * Grounded names for `Speaker N` labels, under the pipeline's own setting (`meetingNameSpeakers`). The call goes to the LLM the
     * person approved for this pipeline, so the same consent check as generation runs first. Fails open: any refusal or error gives the
     * lines back unchanged, and the queue's own consent check then decides. The person's transcript corrections are applied first, here,
     * because every path to generation (the queue and Regenerate) comes through this step.
     */
    private nameSpeakers(raw: TranscriptLine[], signal: AbortSignal): Promise<TranscriptLine[]> {
        const plugin = this.plugin;
        // The person's transcript corrections, first, so naming, the summary, the facts and the actions all read the same words.
        const lines = correctLines(raw, parseCorrections(plugin.settings.meetingTranscriptCorrections ?? []).rules);
        return nameSpeakersInLines(lines, {
            enabled: () => plugin.settings.meetingNameSpeakers,
            egressAllowed: () => this.checkEgress('llm'),
            suggest: (labelled) => suggestSpeakerNames(plugin, labelled, namingHints(plugin.settings.meetingMyNames, plugin.settings.meetingKnownPeople), signal),
            aborted: () => signal.aborted,
            log: (m) => logger.debug('MeetingPipeline', m),
            // While the person is asked who was there, a guessed name joins no list.
            ...(this.deps.names?.().on() ? {} : { remember: this.rememberPeople }),
        });
    }

    /** Per note, why its agenda gave no line at the last making: a guidance code. Gone when the line was made. */
    private readonly agendaProblems = new Map<string, AgendaProblem>();

    /** Why the note's agenda gave no line when the note was last made; null when it did, or the note names no agenda. */
    agendaProblemOf(notePath: string): AgendaProblem | null { return this.agendaProblems.get(notePath) ?? null; }

    /**
     * The note's agenda (`aio-agenda`), as points; none when it names no file. A file that cannot be read, has no points or is too long gives
     * none either, the note is still made, and the person is told why (never cut silently).
     */
    private async agendaOf(notePath: string, note: string | null, signal: AbortSignal): Promise<{ points: string[]; source?: AgendaSource }> {
        const path = note !== null ? agendaPathOf(note) : null;
        if (path === null || !this.deps.agendaPoints) return { points: [] };
        // A reader that throws is a file that cannot be read.
        const read: Result<string[] | AgendaRead> = await this.deps.agendaPoints(path, signal, meetingIdOf(note)).catch(() => err('meeting-agenda-unreadable'));
        const points = read.ok ? (Array.isArray(read.value) ? read.value : read.value.points) : [];
        const problem: AgendaProblem | null = !read.ok ? (read.error === 'meeting-docs-too-much' ? 'meeting-agenda-too-long' : read.error === 'meeting-docs-kept-out' ? 'meeting-docs-kept-out' : read.error === 'ai-declined' ? 'ai-declined' : 'meeting-agenda-unreadable')
            : points.length === 0 ? 'meeting-agenda-empty' : null;
        if (problem === null && read.ok) return { points, ...(!Array.isArray(read.value) && read.value.source.path === path ? { source: read.value.source } : {}) };
        // A cancelled run read nothing wrong: no problem is recorded and nobody is told.
        if (signal.aborted) return { points: [] };
        logger.warn('MeetingPipeline', 'The agenda named in the note gives no agenda line', problem);
        if (problem) this.tellProblem(notePath, problem);
        return { points: [] };
    }

    /**
     * The matters the brief note being remade shows: its Decided and Still open lines, read from the note itself (`priorMattersOf`), so a
     * note made on another computer, or whose stored briefs were lost, keeps them too. The stored brief its glance block was rendered from,
     * when it is on file, is a hint: the kind and words of a line it rendered, and what the talk was (`heard`). Not a brief note: none.
     */
    private async priorOf(meetingId: string, note: string): Promise<Prior> {
        if (!hasStoredBrief(layoutOf(note))) return { matters: [] };
        const writeId = glanceWriteId(note);
        const store = writeId === undefined ? null : await this.briefStore(meetingId);
        const stored = store?.ok && store.value !== null ? store.value.briefs.find((b) => b.writeId === writeId) : undefined;
        return {
            matters: priorMattersOf(stored?.brief ?? null, note), note, brief: stored?.brief ?? null,
            ...(stored?.brief.heard !== undefined ? { heard: stored.brief.heard } : {}),
        };
    }

    /**
     * The rest of the note of the same talk, kept as the note shows it (`keepShownLines`): Worth knowing, Also discussed, Smaller follow-ups,
     * and the Bottom line while Decided and Still open are as they were. Changed talk, or no brief note being remade: the brief as made.
     */
    private withShown(content: NoteContent, prior: Prior, heard: string | undefined, parts: Making['parts']): Result<NoteContent> {
        if (content.kind === 'meeting' && content.layout !== undefined && isLevels(content.layout) && prior.note !== undefined && prior.brief && layoutOf(prior.note) === content.layout && !talkChangedOf(prior, heard)) {
            const kept: LevelsKept = { prior: prior.brief, changed: parts ? parts.to.filter((p) => parts.from.some((f) => f.title === p.title && f.choice !== p.choice)) : [] };
            const brief = keepLevelsBrief(content.brief, kept, prior.note);
            this.keptLevels.set(brief, kept);
            return ok({ ...content, brief });
        }
        if (content.kind !== 'meeting' || content.layout !== 'brief' || prior.note === undefined || talkChangedOf(prior, heard)) return ok(content);
        const out = keepShownLines(content.brief, prior.note, prior.brief ?? null, prior.onlyNew === true);
        // Never the new reading in their place: lines the reader has seen are not lost without a word. Start fresh makes a new take.
        if (out.refused) { logger.warn('MeetingPipeline', `The remake could not keep the note's other lines (${out.refused})`); return err('meeting-remake-keep-failed'); }
        logger.debug('MeetingPipeline', `The remake kept the note's lines: Worth knowing ${out.counts.worth.kept} kept, ${out.counts.worth.added} added; Also discussed ${out.counts.also.kept} kept, ${out.counts.also.added} added; Smaller follow-ups ${out.counts.small.kept} kept, ${out.counts.small.added} added; Bottom line ${out.bottom}`);
        this.keptShown.add(out.brief);
        return ok({ ...content, brief: out.brief });
    }

    /**
     * The reading with the note's earlier lines. Of the same talk (unchanged or unknown), every line is kept as the note says it and a row of
     * the reading that tells the same matter again goes; only when the talk changed since the note was made (`heard` on file and not the
     * talk's now: an added call transcript, notes or corrections, never documents) does the new reading win, and earlier lines the talk does not
     * hold whole are dropped (`carryForward`).
     */
    private withPrior(settled: SettledMinutes | undefined, prior: Prior, lines: readonly TranscriptLine[], heard: string | undefined, agenda: readonly string[]): SettledMinutes | undefined {
        if (!settled || (prior.matters.length === 0 && !prior.onlyNew)) return settled;
        const out = carryForward(settled, prior.matters, lines, { talkChanged: talkChangedOf(prior, heard), agenda, ...(prior.onlyNew && prior.note !== undefined ? { onlyNew: otherLinesOf(prior.note) } : {}) });
        if (out.carried.length > 0 || out.dropped.length > 0) logger.debug('MeetingPipeline', `The remake kept ${out.carried.length} earlier line(s) as written (${out.replaced} reading row(s) told the same matter again); ${out.dropped.length} the changed talk does not hold were dropped`);
        return out.settled;
    }

    /**
     * After a remake was written: the agenda it read goes into the note's Agenda check. A part that cannot be written leaves the note as the
     * remake wrote it, and the person is told why (the window shows it instead of saying the agenda was added).
     */
    private async writeAgendaCheck(notePath: string, content: NoteContent, signal: AbortSignal): Promise<void> {
        const check = content.kind === 'meeting' ? content.agendaCheck : undefined;
        if (!check || !this.deps.agendaCheck) return;
        // The documents were turned off while this note was made: its agenda has no place now, and that is told, never lost without a word
        if (!meetingDocumentsOn(this.plugin.settings)) { this.tellProblem(notePath, 'meeting-agenda-not-shown'); return; }
        const written = await this.deps.agendaCheck(notePath, check, signal).catch((): Result<void> => err('meeting-agenda-unreadable'));
        if (written.ok) return;
        logger.warn('MeetingPipeline', 'The agenda could not be written into the Agenda check', written.error);
        const known: readonly AgendaProblem[] = ['meeting-docs-block-changed', 'meeting-docs-file-not-saved', 'meeting-docs-kept-out', 'meeting-agenda-changed'];
        this.tellProblem(notePath, known.find((c) => c === written.error) ?? 'meeting-agenda-unreadable');
    }

    /**
     * The person's notes after the meeting, for the reading: only while Tell this note what changed or Add to this meeting is on. No file: none, and the note is
     * made as it always was. A file that is there but cannot be read is an error, never taken for none.
     */
    private async notesOf(entry: JournalEntry): Promise<Result<MyNoteEntry[]>> {
        if (entry.kind !== 'meeting' || !entry.transcriptPath || !(noteChangesOn(this.plugin.settings) || meetingDocumentsOn(this.plugin.settings))) return ok([]);
        const file = await this.myNotes.read({ meetingId: entry.meetingId, transcriptPath: entry.transcriptPath });
        if (!file.ok) { logger.warn('MeetingPipeline', `The notes of a meeting could not be read for its remake (${file.error})`); return err('meeting-notes-remake-unreadable'); }
        if (file.value === null) return ok([]);
        const { notes, left, cut } = notesForReading(file.value.value.entries);
        if (cut) logger.warn('MeetingPipeline', 'A long note was shortened to fit the remake');
        // The remake has no notice of its own to say this in: it is logged.
        if (left > 0) logger.warn('MeetingPipeline', `${left} older notes were left out of the remake: only the newest fit`);
        return ok(notes);
    }

    /** Everything a generation reads besides the transcript, as one digest: a text made from other inputs is not reused. */
    /** `snapshot`: the note as the remake read it, once; every input of the making is taken from it, never read again (absent: read now). */
    /** `target`: the layout the remake writes; the earlier matters count only where the making reads them (a remake to a brief note). */
    private async inputsDigest(entry: JournalEntry, signal: AbortSignal, snapshot?: string, target?: Layout): Promise<string> {
        const plugin = this.plugin;
        const records = plugin.settings.meetingReadWhole === true;
        const functions = records && entry.kind === 'meeting' && meetingFunctionsOn(plugin.settings);
        this.quiet.set(entry.notePath, (this.quiet.get(entry.notePath) ?? 0) + 1);
        try {
            const noteNow = functions ? await this.noteNow(entry.notePath, snapshot) : null;
            const noteText = noteNow?.ok ? noteNow.value : null;
            const agenda = functions ? agendaDigest(await this.agendaOf(entry.notePath, noteText, signal)) : [];
            const documents = functions ? await this.documentsOf(entry.notePath, noteText, signal) : [];
            const read = records ? await this.notesOf(entry) : ok<MyNoteEntry[]>([]);
            const parts = records && entry.kind === 'meeting' && partCoverageOn(plugin.settings) ? (await this.storedParts(entry.notePath, snapshot)) ?? 'unreadable' : null;
            // The earlier matters the remake would carry, as the note shows them now: a person's change to Decided or Still open makes it anew
            // Under the same condition as the making (`generate`: a remake, to a brief note, with the functions and a note read)
            const prior: Prior = target !== undefined && hasStoredBrief(target) && functions && noteText !== null ? await this.priorOf(entry.meetingId, noteText) : { matters: [] };
            // And the other lines a remake of the same talk keeps, of whichever stored layout the note has: a hand edit there makes it anew too
            const shown = prior.note !== undefined ? shownLinesOf(prior.note) : [];
            return await this.digestOf(agenda, documents.length > 0 ? [wordsOf(documents), documentKeys(documents)] : [], read.ok ? read.value : read.error, parts, prior.matters, shown);
        } finally {
            const left = (this.quiet.get(entry.notePath) ?? 1) - 1;
            if (left > 0) this.quiet.set(entry.notePath, left); else this.quiet.delete(entry.notePath);
        }
    }

    /**
     * `parts`: the parts the note keeps, only while Full or brief by part is on; null leaves the digest as it always was. The setting
     * itself counts only while it is on, so adding it changed no digest of a note made without it. `prior`: the earlier matters a remake
     * carries (`priorMattersOf`, their exact lines), only when there are some.
     */
    private digestOf(agenda: unknown, words: unknown, notes: unknown, parts: StoredParts | 'unreadable' | null = null, prior: readonly PriorMatter[] = [], shown: readonly string[] = []): Promise<string> {
        // The settings a generation follows; the people the app remembers change as the meeting is named, so they are not part of it.
        const settings = Object.entries(this.plugin.settings as unknown as Record<string, unknown>)
            .filter(([k, v]) => ((k.startsWith('meeting') && k !== 'meetingKnownPeople' && k !== 'meetingActionChoices') || k === 'summaryLanguage') && !((k === 'meetingPartCoverage' || k === 'meetingLevelsLayout') && v !== true))
            .sort(([a], [b]) => (a < b ? -1 : 1));
        // The glossary goes to the calls of a note in levels only: a change to it makes such a note anew
        const s = this.plugin.settings;
        if (s.meetingLevelsLayout === true && (s.azureSpeechGlossary?.length ?? 0) > 0) settings.push(['azureSpeechGlossary', s.azureSpeechGlossary]);
        // Earlier matters count only when there are some, so a note without them keeps the digest it always had
        return hashText(JSON.stringify([agenda, words, notes, settings, ...(parts !== null ? [parts] : []), ...(prior.length > 0 || shown.length > 0 ? [shown.length > 0 ? { prior, shown } : { prior }] : [])]));
    }

    /** The parts of the meeting as its last reading on this computer gave them (the Update window lists them); null without one. */
    readingParts(meetingId: string): Promise<MeetingPart[] | null> {
        return new MeetingRecords(this.recordPorts()).readingParts(meetingId);
    }

    /** The parts the note keeps with the person's choices: none while there is no note yet; null when it cannot be read (which says nothing about the choices). */
    private async storedParts(notePath: string, snapshot?: string): Promise<StoredParts | null> {
        const r = await this.noteNow(notePath, snapshot);
        if (!r.ok) return null;
        return r.value === null ? { kind: 'absent' } : partsOf(r.value);
    }

    /** The note's text: the snapshot a remake took, when there is one, else read now. */
    private noteNow(notePath: string, snapshot: string | undefined): Promise<Result<string | null>> {
        return snapshot !== undefined ? Promise.resolve(ok(snapshot)) : this.vault.readText(notePath);
    }

    /** The first problem of a making is kept for the window; each is told once. */
    private tellProblem(notePath: string, problem: AgendaProblem): void {
        if (this.quiet.has(notePath)) return;
        if (!this.agendaProblems.has(notePath)) this.agendaProblems.set(notePath, problem);
        this.deps.agendaProblem?.(notePath, problem);
    }

    /**
     * The documents the note names (`aio-documents`), read as text: context for spelling, pointers and the check of figures, never content.
     * One that cannot be read is left out and the person is told; the note is still made.
     */
    private async documentsOf(notePath: string, note: string | null, signal: AbortSignal): Promise<ContextDocument[]> {
        const read = this.deps.documentRead?.bind(this.deps);
        // Off means absent: no document reaches a generation or its digest.
        if (!meetingDocumentsOn(this.plugin.settings) || note === null || !read) return [];
        const list = documentListOf(note);
        if (list === 'none') return [];
        if (list === 'invalid') { this.tellProblem(notePath, 'meeting-documents-list-invalid'); return []; }
        // At most six files, each read on its own: together, so a slow one does not hold up the others.
        const meetingId = meetingIdOf(note);
        const docs = await Promise.all(list.map(async (path) => ({ path, doc: await read(path, signal, meetingId).catch((): Result<ReadDocument> => err('meeting-documents-unreadable')) })));
        if (signal.aborted) return [];
        const failed = docs.flatMap((d) => (d.doc.ok ? [] : [d.doc.error]));
        if (failed.length > 0) {
            logger.warn('MeetingPipeline', 'A document named with the meeting was left out');
            // A file now in a keep-out folder, or with a keep-out word, is kept out, and the person is told that rather than "could not be read".
            this.tellProblem(notePath, failed.includes('meeting-docs-kept-out') ? 'meeting-docs-kept-out' : failed.includes('ai-declined') ? 'ai-declined' : 'meeting-documents-unreadable');
        }
        // A Markdown file that could be read is the app's own file of a picture: the note links it in its documents block already.
        return docs.flatMap((d) => (d.doc.ok ? [{ path: d.path, doc: d.doc.value, ...(/\.md$/i.test(d.path) ? { own: true as const } : {}) }] : []));
    }

    /**
     * `answered`: who was there, when the person said so. `again`: the note exists. `keeps`: it keeps its actions; when not, a lean note
     * takes the new list, so its minutes need no word about actions that may appear twice.
     */
    /**
     * `target`: the layout a remake decided for the note (plan D6). Absent for a note written for the first time: then the brief layout
     * when it is wanted and the note as read has no Next steps heading of the person's own, else the classic one from the same reading.
     */
    private async generate(entry: JournalEntry, named: TranscriptLine[], signal: AbortSignal, minutes: MinutesService, answered?: readonly string[], again = false, keeps = again, target?: Layout, reuseReading = false, snapshot?: string, fresh = false, onlyNew = false, chosen?: 'levels' | 'info', making: Making = {}): Promise<Result<NoteContent>> {
        const plugin = this.plugin;
        const { transcriptPath } = entry;
        const present = answered ?? [];
        const records = plugin.settings.meetingReadWhole === true ? new MeetingRecords(this.recordPorts()) : null;
        const functions = records !== null && entry.kind === 'meeting' && meetingFunctionsOn(plugin.settings);
        this.agendaProblems.delete(entry.notePath);
        const noteNow = functions ? await this.noteNow(entry.notePath, snapshot) : null;
        // A note that cannot be read is no note without an agenda: stop, as any other read failure does.
        if (noteNow && !noteNow.ok) return err(noteNow.error);
        const noteText = noteNow?.ok ? noteNow.value : null;
        if (!again && meetingDocumentsOn(plugin.settings)) await this.seeUpdate(entry, noteText);
        const layout = entry.kind !== 'meeting' ? 'classic' : target ?? firstWriteLayout(plugin.settings, noteText);
        const agendaRead = functions ? await this.agendaOf(entry.notePath, noteText, signal) : { points: [] };
        const agenda = agendaRead.points;
        const agendaPath = functions && agenda.length > 0 && noteText !== null ? agendaPathOf(noteText) : null;
        // With Add documents to this meeting on, the agenda goes into the Agenda check, its one place in the note, at the first write and
        // at every remake: the minutes then carry no agenda line or section of their own. The reading still gets the points, so it can
        // tie its items to them. What became of each point goes with the content (`agendaCheck`), so a write of kept content writes it too.
        const agendaSource = agendaPath !== null && meetingDocumentsOn(plugin.settings) && this.deps.agendaCheck !== undefined ? agendaRead.source : undefined;
        const agendaInCheck = agendaSource !== undefined;
        const shownAgenda = agendaInCheck ? [] : agenda;
        let forCheck: AgendaForCheck | undefined;
        // A remake of a brief note accounts for the matters the note it replaces showed (`priorMatters.ts`).
        const prior: Prior = again && !fresh && hasStoredBrief(layout) && functions && noteText !== null ? await this.priorOf(entry.meetingId, noteText) : { matters: [] };
        if (onlyNew) prior.onlyNew = true;
        const documents = functions ? await this.documentsOf(entry.notePath, noteText, signal) : [];
        const words = documents.length > 0 ? wordsOf(documents) : [];
        // A picture's own file gives names and figures only: no pointer, figure check or Documents line comes from it.
        const cited = documents.filter((d) => !d.own);
        const added = entry.kind === 'meeting' && transcriptPath
            ? await this.added.apply({ meetingId: entry.meetingId, notePath: entry.notePath, transcriptPath }, named, async () => { const r = await this.vault.readText(transcriptPath); return r.ok && r.value !== null ? parseTranscriptFile(r.value)?.lines ?? null : null; })
            : ok<{ lines: TranscriptLine[]; used?: string }>({ lines: named });
        if (!added.ok) return err(added.error);
        const { lines, used } = added.value;
        const read = records !== null ? await this.notesOf(entry) : ok<MyNoteEntry[]>([]);
        // Notes that are there but cannot be read stop the making: a note made without them would drop what the person saved.
        if (!read.ok) return err(read.error);
        const notes = read.value;
        // Full or brief by part: the reading lists the parts, and the note's kept choices are applied to it. Off: nothing of it is read.
        const coverage = records !== null && entry.kind === 'meeting' && partCoverageOn(plugin.settings);
        const stored: StoredParts | null = coverage ? await this.storedParts(entry.notePath, snapshot) : null;
        // Choices that cannot be read now are not taken as none: the note is not made without them
        if (coverage && stored === null) return err('plaud-process-note-changed');
        making.digest = await this.digestOf(agendaDigest(agendaRead), documents.length > 0 ? [words, documentKeys(documents)] : words, notes, stored, prior.matters, prior.note !== undefined ? shownLinesOf(prior.note) : []);
        // What was heard, kept with a brief so its remake knows whether that changed since (`ExecBriefV1.heard`): the talk, and the person's
        // notes when there are any (a note without them keeps the hash it always had). Names are not part of it, and neither are documents or
        // the agenda: they change what is read beside the talk, not what was said, so a note keeps its lines when they are added or removed.
        const talk = lines.map((l) => [l.at, l.text]);
        const heard = hasStoredBrief(layout) && functions ? await hashText(JSON.stringify(notes.length > 0 ? { talk, documents: [], notes } : talk)) : undefined;
        // A brief made while the documents still counted has them in its hash: with the same documents now, the talk is the same
        if (documents.length > 0 && heard !== undefined && prior.heard === await hashText(JSON.stringify({ talk, documents: [words, documentKeys(documents)], notes }))) prior.heard = heard;
        const language = getLanguageNameForPrompt(plugin.settings.summaryLanguage) || 'American English';
        // A remake keeps the note's own kind, and a list the person worked on stays a working meeting's; an older note follows the reading
        const onNote = again && noteText !== null ? layoutOf(noteText) : 'classic';
        const noteKind = chosen ?? (isLevels(onNote) ? onNote : again && keeps && noteText !== null && parseMeetingActions(noteText, plugin.settings.meetingMyNames, false).lines.length > 0 ? 'levels' as const : undefined);
        // The reader's own spellings go to the calls of a note in levels
        const knownTerms = isLevels(layout)
            ? [...new Set([...(plugin.settings.azureSpeechGlossary ?? []), ...parseCorrections(plugin.settings.meetingTranscriptCorrections ?? []).hints])].slice(0, 200)
            : [];
        const ports: GenerateMeetingPorts = {
            callLlm: async (prompt: string, maxTokens: number, sig: AbortSignal): Promise<Result<LlmReply>> => {
                // Before each send, not only before the operation: the reading and naming before it took time.
                const allowed = await this.checkEgress('llm');
                if (!allowed.ok) return err(allowed.error);
                const r = await summarizeText(pluginContext(plugin), prompt, { maxTokens, disableThinking: true, signal: sig, timeoutMs: 120_000 });
                return r.success && r.content ? ok({ text: inTalkTime(stripInnerNotes(r.content), lines), truncated: r.truncated === true }) : err(r.declined ? 'ai-declined' : 'plaud-process-generate-failed');
            },
            minutes: async (ls: readonly TranscriptLine[], sig: AbortSignal): Promise<Result<{ actions: MeetingAction[]; markdown: string; lean?: LeanMinutes; brief?: BriefInput; levels?: LevelsSource }>> => {
                // Set when a send inside the minutes was refused: the person is told that, not that the model failed
                let refused: string | null = null;
                try {
                    const allowed = await this.checkEgress('llm');
                    if (!allowed.ok) return err(allowed.error);
                    // The day it was RECORDED: relative words in the talk ("by Friday") and the minutes header are about that day, not today.
                    const date = this.recordedOf(entry);
                    const text = ls.map((l) => `[${formatClock(l.at)}] ${l.speaker ? `${l.speaker}: ` : ''}${l.text}`).join('\n');
                    const title = baseName(entry.notePath).replace(/^\d{4}-\d{2}-\d{2}\s+/, '');
                    const content = await minutes.generateMinutesContent({
                        metadata: {
                            title, date, startTime: '', endTime: '', timezone: '',
                            meetingContext: 'internal', outputAudience: 'internal', confidentialityLevel: 'internal', chair: '', location: '',
                            agenda: [...agenda], dualOutput: false, obsidianTasksFormat: false, minuteTaker: '',
                        },
                        participantsRaw: inFull(present.length > 0 ? participantsWith(ls, present) : namedParticipants(ls), records !== null ? plugin.settings.meetingMyNames : null, plugin.settings.meetingKnownPeople ?? []), transcript: text, outputFolder: '', abortSignal: sig,
                    }, {
                        notify: (m) => logger.debug('MeetingPipeline', m),
                        allowed: async () => {
                            const answer = await this.checkEgress('llm');
                            if (!answer.ok) refused = answer.error;
                            return answer;
                        },
                        ...(records ? {
                            whole: {
                                ...(functions ? { functions: true as const } : {}),
                                ...(coverage ? { parts: true as const } : {}),
                                // A layout in levels keeps the action of an absent person, marked, and notes a time that is no day
                                ...(isLevels(layout) ? { levels: true as const, onCheckFailed: () => { if (!this.quiet.has(entry.notePath)) this.deps.agendaProblem?.(entry.notePath, 'meeting-check-not-done'); } } : {}),
                                // Of every agenda point, whether it was talked about and when: only where the Agenda check uses the answer
                                ...(functions && agendaInCheck && agenda.length > 0 ? { agendaPoints: agenda.length } : {}),
                                ...(words.length > 0 ? { words } : {}),
                                ...(notes.length > 0 ? { notes } : {}),
                                lines: ls, confirmedSpeakers: confirmedSpeakers(ls, { answered: answered !== undefined, platform: entry.source !== undefined }), myNames: plugin.settings.meetingMyNames, meaning: true,
                                ...(knownTerms.length > 0 ? { knownTerms } : {}),
                                ...(present.length > 0 ? { present } : {}),
                                // Without it the model passes over what was promised in half a sentence, however the prompt asks for it
                                thinking: 'adaptive' as const, signal: sig,
                                // Regenerate always reads anew, whatever is on file, unless the last one failed after its reading was paid for
                                // A remake that only changes which parts are told in full takes the last reading when its input is the same.
                                record: { take: (input) => (again && !this.readingUnused.has(entry.meetingId) && !reuseReading ? Promise.resolve(null) : records.take(entry.meetingId, input, reuseReading ? { done: true } : {})), keep: (input, found) => records.keep(entry.meetingId, input, found) },
                            },
                        } : {}),
                    });
                    const reading = this.withPrior(content.settled, prior, ls, heard, agenda);
                    // The note uses the reading without its parts; with kept choices, each part told as chosen. Off: the reading as it is.
                    // Only the standard layout is drawn from the reading by code; another style keeps its own text, so it is told in full.
                    const standard = content.json.metadata?.style === 'standard';
                    const reconciled = coverage && standard && reading?.parts ? reconcile(stored?.kind === 'valid' ? stored.parts : null, reading.parts) : null;
                    const settled = coverage && reading ? coverageView(reading, stored?.kind === 'valid' ? reconciled : null) : reading;
                    // Only after a reading that gave its parts, and only over a valid kept list: what the person chose is never lost to a failed one.
                    if (reconciled && stored?.kind === 'valid') making.parts = { from: stored.parts, to: storedOf(reconciled) };
                    const shown = settled && reading !== settled ? new Set(settled.json.actions.map((a) => a.id)) : null;
                    const actions: MeetingAction[] = (content.json.actions ?? []).filter((a) => shown === null || shown.has(a.id)).map((a) => {
                        const due = dueFor(a.due_date, date);
                        const at = a.source_timecodes?.[0];
                        const evidence = settled?.evidence[a.id];
                        return { text: a.text, owner: a.owner ?? '', ...(due ? { due } : {}), ...(at ? { at } : {}), ...(evidence ? { evidence } : {}), ...(evidence?.away ? { away: true as const } : {}), ...(evidence?.dueSaid ? { dueSaid: true as const } : {}), ...(evidence?.awaited ? { awaited: true as const } : {}) };
                    });
                    const asApart = (s: SettledMinutes, appendix: boolean, kept = again): string => apartSections(s, { myNames: plugin.settings.meetingMyNames, again: kept, appendix, ...(functions ? { functions: true } : {}) });
                    // (with a document added, the rows left out of the note as said already count too)
                    // What became of each agenda point, from the checked reading, in every minutes style: the Agenda check is the agenda's place in all of them
                    const points = agendaSource && settled ? meetingAgendaPoints(agenda, prior.onlyNew && content.settled ? [...minutesRows(settled), ...minutesRows(content.settled)] : minutesRows(settled), settled.agendaSaid) : [];
                    // A remake keeps settled what the note's earlier check of this very agenda (its id is the file's checksum) counted as settled
                    const before = again && agendaSource && noteText !== null && !fresh ? partLinesOf(noteText, agendaSource.partId ?? agendaSource.sha256.slice(0, 12)) : null;
                    forCheck = agendaSource && settled ? { source: agendaSource, points: before === null ? points : keepSettledBefore(points, listedBefore(before), reflectedLines(noteText ?? '', ['## Still open'], false)) } : undefined;
                    // The standard style is our own layout. The others are a style the person chose, so they keep theirs.
                    if (settled && content.json.metadata?.style === 'standard') {
                        const lean = leanMinutes(settled, asApart(settled, true, keeps), functions ? { agenda: shownAgenda, endSeconds: ls.length > 0 ? ls[ls.length - 1].at : 0, lines: ls, myNames: plugin.settings.meetingMyNames, ...(agendaPath && !agendaInCheck ? { agendaPath } : {}), ...(cited.length > 0 ? { documents: { docs: cited, lines: ls } } : {}) } : undefined);
                        // The brief is made from the same checked reading; the request that read it is the same either way.
                        const brief = hasStoredBrief(layout) && functions && lean.parts ? { ...briefInputOf(settled, lean.parts, shownAgenda, plugin.settings.meetingMyNames), ...(heard !== undefined ? { heard } : {}) } : undefined;
                        if (brief) this.readingUnused.add(entry.meetingId);
                        const levels: LevelsSource | undefined = brief && isLevels(layout) ? {
                            actionIds: (content.json.actions ?? []).filter((a) => shown === null || shown.has(a.id)).map((a) => a.id),
                            unsure: [...settled.unstated, ...settled.ownerOpen],
                            mitigations: Object.fromEntries((settled?.json.risks ?? []).flatMap((r, i) => (r.mitigation ? [[`R${i + 1}`, r.mitigation]] : []))),
                            briefParts: (reconciled ?? []).flatMap((part) => (part.level === 'brief' && part.brief !== null ? [{ title: part.title, brief: part.brief, spans: part.spans }] : [])),
                        } : undefined;
                        return ok({ actions, markdown: lean.render(new Set()), lean, ...(brief ? { brief } : {}), ...(levels ? { levels } : {}) });
                    }
                    const markdown = withoutMinutesTitle(content.markdown, [title, content.json.metadata?.title, 'Meeting Minutes']);
                    const apart = settled ? asApart(settled, content.json.metadata?.style === 'detailed') : '';
                    return ok({ actions, markdown: apart === '' ? markdown : `${markdown.trimEnd()}\n\n${apart}` });
                } catch (e) {
                    logger.warn('MeetingPipeline', 'Minutes generation failed', e);
                    return err(refused ?? (e instanceof DeclinedError ? 'ai-declined' : 'plaud-process-generate-failed'));
                }
            },
            spokenTasks: (text: string) => spokenTasks(text).map((t) => t.text),
            ...(isLevels(layout) ? {
                meetingDay: this.recordedOf(entry),
                noteLanguage: plugin.settings.summaryLanguage,
                ...(knownTerms.length > 0 ? { knownTerms } : {}),
                ...(noteKind ? { levelsKind: noteKind } : {}),
                topics: async (system: string, user: string, transcriptChars: number, sig: AbortSignal): Promise<Result<Record<string, unknown>>> => {
                    const { serviceType, cloudServiceType, cloudModel } = plugin.settings;
                    // Asked before every attempt: a reply that ran out of room is asked again, and the consent may have gone meanwhile
                    let refused: string | null = null;
                    const started = Date.now();
                    const read = await readWhole({
                        system, user, transcriptChars, firstRoom: TOPICS_ROOM,
                        model: serviceType === 'cloud' ? modelRoom(cloudServiceType, cloudModel) : null,
                        call: async (prompt, options) => {
                            const allowed = await this.checkEgress('llm');
                            if (allowed.ok) {
                                const reply = await summarizeText(pluginContext(plugin), prompt, options);
                                if (reply.declined) refused = 'ai-declined';
                                return reply;
                            }
                            refused = allowed.error;
                            return { success: false, error: allowed.error };
                        },
                        decode: (answer) => (answer.length > TOPICS_MAX_CHARS ? 'unreadable' : decodeWholeJson(inTalkTime(stripInnerNotes(answer), lines))),
                        thinking: 'low', label: 'meeting-topics', budgetMs: TOPICS_MS, signal: sig,
                    });
                    logger.debug('MeetingPipeline', `The topics call took ${Math.round((Date.now() - started) / 1000)} s`);
                    if (refused) return err(refused);
                    if (read.ok) return ok(read.value);
                    if (read.error === 'cancelled') return err('plaud-cancelled');
                    return err(read.error === 'provider' || read.error === 'timeout' ? 'plaud-process-generate-failed' : read.error);
                },
            } : {}),
            language,
            inputBudgetChars: 60_000,
            summaryBudgetChars: plugin.settings.serviceType === 'cloud'
                ? summaryBudgetChars(plugin.settings.cloudServiceType, plugin.settings.cloudModel)
                : summaryBudgetChars('local', plugin.settings.localModel),
            log: (m: string) => logger.debug('MeetingPipeline', m),
            // Chooses the layout of THIS generation only; stored content always renders by its own version.
            summaryStyle: plugin.settings.meetingSummaryStyle === 'sections' ? 'sections' : 'classic',
            ...(hasStoredBrief(layout) ? {
                layout,
                // Only a first write falls back to the classic note; a remake made for a brief target never does (plan D6 step 2)
                ...(target === undefined ? { briefFallback: true } : {}),
                // The queue tries a failed call again with the reading on file; its last try ends in the brief code makes alone
                ...(!again && entry.attempts >= MAX_AUTO_ATTEMPTS - 1 ? { briefLastTry: true } : {}),
                outputLimit: plugin.settings.serviceType === 'cloud' ? getModelOutputLimit(plugin.settings.cloudServiceType, plugin.settings.cloudModel) : getModelOutputLimit('local', plugin.settings.localModel),
            } : {}),
        };
        if (entry.kind !== 'meeting') {
            const voice = await generateVoiceContent(lines, ports, signal);
            return voice.ok ? ok({ ...voice.value, actions: voice.value.actions.map((a) => withDue(a, dueFor(a.due, this.recordedOf(entry)))) }) : voice;
        }
        const made = await generateMeetingContent(lines, ports, signal);
        // Before the reading counts as used: a remake that cannot keep the note's lines writes nothing, and the next remake takes the reading again
        const shown = made.ok && made.value.kind === 'meeting' ? this.withShown(made.value, prior, heard, making.parts) : null;
        if (shown !== null && !shown.ok) return shown;
        if (made.ok) this.readingUnused.delete(entry.meetingId);
        if (made.ok && records) await records.done(entry.meetingId);
        if (!made.ok || made.value.kind !== 'meeting' || shown === null) return made;
        return ok({ ...shown.value, ...(used !== undefined ? { added: used } : {}), ...(forCheck ? { agendaCheck: forCheck } : {}) });
    }
}

/**
 * The layout of a note written for the first time (plan D6 1a): brief only when it is wanted (with the whole reading and the functions)
 * and the note as read has no line `## Next steps` of the person's own outside fenced code; else classic, never refused for the layout.
 */
function firstWriteLayout(s: Parameters<typeof wantedLayout>[0], note: string | null): Layout {
    const wanted = wantedLayout(s);
    // A note with an actions heading of its own is refused by the writer in every layout; only the brief one can step back to classic
    if (wanted !== 'brief') return wanted;
    const lines = (note ?? '').split(/\r?\n/);
    const fenced = fencedLines(lines);
    if (lines.some((l, i) => !fenced[i] && l.trim() === actionsHeadingFor('brief'))) {
        logger.debug('MeetingPipeline', 'The note is written in the classic layout: it has a Next steps heading of its own');
        return 'classic';
    }
    return 'brief';
}

/** The meeting a note belongs to; undefined for a note that claims none. */
const meetingIdOf = (note: string | null): string | undefined => (note === null ? undefined : isMeetingNote(note)?.meetingId);

/**
 * What a remake knows of the brief note it replaces: the matters of Decided and Still open; when the note is a brief note, its text and the
 * brief its glance block was rendered from (null when not on file); and the talk that brief was made from (`heard`). `onlyNew`: a document was
 * added and nothing else, so only a matter the note does not have becomes a line.
 */
interface Prior { matters: PriorMatter[]; note?: string; brief?: ExecBriefV1 | null; heard?: string; onlyNew?: true }

/** The talk changed since the note was made: its brief kept what it heard and that is not what was heard now. Unknown: not changed. */
const talkChangedOf = (prior: Prior, heard: string | undefined): boolean => prior.heard !== undefined && heard !== undefined && prior.heard !== heard;

/** What of an agenda counts for reusing a text: its points, and the file they came from when it is known (the points alone as before) */
const agendaDigest = (read: { points: string[]; source?: AgendaSource }): unknown => (read.source ? [read.points, read.source.sha256] : read.points);

/** A public operation answers with its Result: whatever throws under it becomes that operation's own error */
async function contained<T>(what: string, code: string, run: () => Promise<T>): Promise<T | { ok: false; error: string }> {
    try {
        return await run();
    } catch (error) {
        logger.error('MeetingPipeline', `${what} threw: ${error instanceof Error ? error.message : String(error)}`);
        return { ok: false, error: code };
    }
}

const layoutOfContent = (c: NoteContent): Layout => (c.kind === 'meeting' && c.layout !== undefined ? c.layout : 'classic');

/** Not a method of the runtime class, so it stays testable through the deps. */
const withDue = ({ due: _, ...a }: MeetingAction, due: string | undefined): MeetingAction => (due === undefined ? a : { ...a, due });

const usedOf = (c: NoteContent): string | undefined => (c.kind === 'meeting' ? c.added : undefined);

/** Remove the pipeline's keys from the OPENING frontmatter block only: the person's own text, fenced examples included, is never touched. Each property goes whole, a block list under it included. */
function stripClaim(current: string): string {
    return stripNamesWaiting(CLAIM_KEYS.reduce((text, key) => removePropertyText(text, key), current));
}

const CLAIM_KEYS = ['aio-meeting-id', 'aio-note-type', 'aio-actions'] as const;

export function isNoteContent(v: unknown): v is NoteContent {
    if (typeof v !== 'object' || v === null) return false;
    const o = v as Record<string, unknown>;
    const strings = (x: unknown): boolean => Array.isArray(x) && x.every((e) => typeof e === 'string');
    const actionsOk = Array.isArray(o.actions) && o.actions.every((a) => isRecord(a) && typeof a.text === 'string' && typeof a.owner === 'string' && (a.due === undefined || typeof a.due === 'string') && (a.at === undefined || typeof a.at === 'string'));
    const optText = (x: unknown): boolean => x === undefined || typeof x === 'string';
    // `title` arrived later: a sidecar written before it has none and is still rendered.
    if (!optText(o.title) || !optText(o.added) || !(o.lean === undefined || o.lean === true) || !(o.outline === undefined || strings(o.outline))) return false;
    if (o.agendaCheck !== undefined && (o.kind !== 'meeting' || !isAgendaForCheck(o.agendaCheck))) return false;
    // A brief note's content is checked by its own stored validator; any other layout, or a brief with classic fields, is regenerated.
    if (o.kind === 'meeting' && o.layout !== undefined) return isStoredLayout(o.layout) && actionsOk && isStoredExecBrief(o.brief) && (o.brief.levels?.kind ?? 'brief') === o.layout && o.glance === undefined && o.minutes === undefined && o.lean === undefined && o.outline === undefined;
    if (o.kind === 'meeting') {
        const g = o.glance;
        // A sections glance is checked by its own canonical validator; anything else must be the classic shape, checked as before.
        if (isRecord(g) && 'schemaVersion' in g) return typeof o.minutes === 'string' && actionsOk && isGlanceV2(g);
        return typeof o.minutes === 'string' && actionsOk && isRecord(g) && optText(g.purpose) && optText(g.coreIssue) && Array.isArray(g.keyFacts) && g.keyFacts.every((k) => isRecord(k) && typeof k.text === 'string' && typeof k.at === 'string') && strings(g.options) && strings(g.nextSteps);
    }
    if (o.kind === 'voice') return typeof o.summary === 'string' && actionsOk && strings(o.ideas);
    return false;
}

export { MEETING_CSS_CLASS };
