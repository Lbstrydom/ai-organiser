/**
 * The real ports of "Tell this note what changed": the meeting runtime's reads and keep-out rules, the same consent check as every
 * meeting call, the write seam for the note, the actions record and the person's notes file. Nothing else.
 */
import type AIOrganiserPlugin from '../../../main';
import { err, ok } from '../../../core/result';
import { applyNoteEdit } from '../../noteEdit/applyNoteEdit';
import { pluginContext, summarizeText } from '../../llmFacade';
import type { PlaudRuntime } from '../../plaudImport/plaudRuntime';
import { NoteChangesService, CHANGES_CANCELLED, CHANGES_INCOMPLETE, CHANGES_READ_FAILED, type NoteChangesPorts } from './noteChangesService';
import { KNOWN_MAX } from './readChanges';
import { getModelOutputLimit } from '../../tokenLimits';

const randomId = (): string => Array.from({ length: 6 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
const localDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function noteChangesPorts(plugin: AIOrganiserPlugin, runtime: PlaudRuntime): NoteChangesPorts {
    const { processing, names, actions } = runtime;
    return {
        readNote: (path) => processing.readText(path),
        editNote: (path, baseline, recompute) => applyNoteEdit(plugin, {
            kind: 'composite', filePath: path, baseline,
            recompute: (current) => { const r = recompute(current); return r.ok ? ok({ content: r.value }) : err(r.error); },
            // The person accepted each change on its card; the guards for protected folders and a note changed meanwhile still apply.
        }, { review: false }),
        allowed: (path, text) => processing.readAllowed(path, text),
        llmAllowed: () => processing.llmAllowed(),
        outputLimit: () => (plugin.settings.serviceType === 'cloud' ? getModelOutputLimit(plugin.settings.cloudServiceType, plugin.settings.cloudModel) : getModelOutputLimit('local', plugin.settings.localModel)),
        ask: async (prompt, signal, maxTokens) => {
            const r = await summarizeText(pluginContext(plugin), prompt, { maxTokens, disableThinking: true, signal, timeoutMs: 120_000 });
            if (signal.aborted) return err(CHANGES_CANCELLED);
            // A reply cut off at the output limit is not a reading: the same call would be cut off again, so the person says less at once.
            if (r.truncated === true) return err(CHANGES_INCOMPLETE);
            return r.success && r.content ? ok(r.content) : err(CHANGES_READ_FAILED);
        },
        meeting: (notePath) => {
            const meetingId = names.meetingOf(notePath);
            const transcriptPath = meetingId === null ? null : names.transcriptPathOf(meetingId);
            if (meetingId === null || transcriptPath === null) return null;
            const entry = processing.entries().find((e) => e.meetingId === meetingId);
            return { meetingId, transcriptPath, day: entry ? processing.recordedOf(entry) : '' };
        },
        people: (meetingId) => ({ attendees: names.presentNames(meetingId), known: [...names.keptNames(), ...names.seenBefore()].slice(0, KNOWN_MAX) }),
        myNames: () => plugin.settings.meetingMyNames.filter((n) => n.trim() !== ''),
        statuses: (meetingId, lines) => actions.lineStatuses(meetingId, lines),
        guarded: (meetingId, checks, body) => actions.withCheckedLines(meetingId, checks, body),
        notes: processing.myNotes,
        today: () => localDay(new Date()),
        newId: randomId,
        briefStore: (meetingId) => processing.briefStore(meetingId),
    };
}

export const noteChangesFor = (plugin: AIOrganiserPlugin, runtime: PlaudRuntime): NoteChangesService => new NoteChangesService(noteChangesPorts(plugin, runtime));
