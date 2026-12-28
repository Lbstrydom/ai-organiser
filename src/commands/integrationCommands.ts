/**
 * "Keep for later" and "Work in what I kept": the commands, and the run from the kept things to the note.
 */

import { actionIcon, REPLACED_IDS, actionName } from '../core/actionRegistry';
import { notPeopleFile } from '../core/peopleFiles';
import { assertWritable } from '../core/protectedPaths';
import { err, ok, type Result } from '../core/result';
import { KeepForLaterModal } from '../ui/modals/KeepForLaterModal';
import { detailOf, WorkInModal, type WorkInChoice } from '../ui/modals/WorkInModal';
import { WorkInReviewModal } from '../ui/modals/WorkInReviewModal';
import { Editor, Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { logger } from '../utils/logger';
import { PlacementStrategy, FormatStrategy, DetailStrategy, DEFAULT_PLACEMENT_STRATEGY, DEFAULT_FORMAT_STRATEGY, DEFAULT_DETAIL_STRATEGY } from '../core/constants';
import { buildWorkInPrompt, getPlacementInstructions, getFormatInstructions, getDetailInstructions } from '../services/prompts/integrationPrompts';
import { holdNote, noteOfFile, type NoteTarget } from '../services/noteEdit/applyNoteEdit';
import { frontmatterText, mainContentText } from '../services/noteEdit/noteMutation';
import { entriesOf, type KeptEntry } from '../utils/keptSection';
import { fitKept, isWhole, parseAdditions, thingTitle, type Addition, type Fitted, type ReadKept } from '../services/keptForLater/workInText';
import { readKept } from '../services/keptForLater/workInReading';
import { readNote, textOf, writeResult } from '../ui/resultWindow';
import { showReviewOrApply } from '../utils/reviewEditsHelper';
import { markNoteProcessed } from '../services/metadataPostOp';
import { getServiceType, summarizeText, pluginContext } from '../services/llmFacade';
import { withProgressResult } from '../services/progress';
import { getAuditProviderConfig } from '../services/apiKeyHelpers';
import { plural } from '../utils/plural';
import { getMaxContentChars } from '../services/tokenLimits';
import { validateIntegrationOutput } from '../services/validators/integrationValidator';
import { auditIntegrationWithLLM } from '../services/validators/integrationAuditor';

/** The "Keep for later" window for the note in front, or the one that is given, with what is marked in it filled in. */
export function keepForLater(plugin: AIOrganiserPlugin, view: { file: TFile | null; editor?: Editor } | null = plugin.app.workspace.activeEditor): void {
    new KeepForLaterModal(plugin, noteInFront(plugin, view), view?.editor?.getSelection().trim() ?? '').open();
}

/** The note in front, held, whether it is open for writing or for reading. */
function noteInFront(plugin: AIOrganiserPlugin, view: { file: TFile | null; editor?: Editor } | null): NoteTarget | null {
    const front = plugin.app.workspace.getActiveFile();
    return holdNote(plugin.app, view) ?? (front?.extension === 'md' && notPeopleFile(front) ? noteOfFile(front) : null);
}

const failed = (plugin: AIOrganiserPlugin) => (e: unknown): void => {
    logger.error('Integration', 'Working in stopped', e);
    new Notice(plugin.t.oneDriveLink.unexpectedErrorNotice, 6000);
};

export function registerIntegrationCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'add-to-pending-integration',
        name: actionName(plugin.t, 'add-to-pending-integration'),
        icon: actionIcon('add-to-pending-integration'),
        callback: () => keepForLater(plugin)
    });
    // The former ids stay registered, so a hotkey on one still works; they are not offered beside the one that took their place
    const work: Record<string, () => void> = { 'add-to-pending-integration': () => keepForLater(plugin), 'integrate-pending-content': () => { workInWhatIKept(plugin).catch(failed(plugin)); } };
    for (const [id, now] of Object.entries(REPLACED_IDS)) {
        plugin.addCommand({ id, name: actionName(plugin.t, now), checkCallback: (checking) => { if (!checking) work[now](); return !checking; } });
    }

    plugin.addCommand({
        id: 'integrate-pending-content',
        name: actionName(plugin.t, 'integrate-pending-content'),
        icon: actionIcon('integrate-pending-content'),
        callback: () => { workInWhatIKept(plugin).catch(failed(plugin)); }
    });
}

/** What came back for the kept things: separate additions, one text for a whole place, or an answer that is not in the agreed form. */
interface Proposal extends Fitted {
    /** Nothing of these could be read, and they have no words of their own. */
    readonly notRead: readonly ReadKept[];
    readonly answer: { readonly kind: 'additions'; readonly additions: readonly Addition[] } | { readonly kind: 'text'; readonly text: string };
}
/** "Work in what I kept" for the note in front. Held before the first wait: what the AI writes belongs to this note, not to the one that is open by then. */
export async function workInWhatIKept(plugin: AIOrganiserPlugin): Promise<void> {
    const m = plugin.t.messages;
    const into = noteInFront(plugin, plugin.app.workspace.activeEditor);
    if (!into) { new Notice(m.openNote); return; }
    if (!assertWritable(plugin.settings, 'modify', into.file.path).ok) { new Notice(m.protectedNoteNotModified, 6000); return; }
    await choose(plugin, into);
}

async function choose(plugin: AIOrganiserPlugin, into: NoteTarget): Promise<void> {
    const m = plugin.t.messages;
    const now = await readNote(plugin, into);
    if (!now.ok) { new Notice(m.noteUnreadable, 6000); return; }
    const entries = entriesOf(now.value);
    const personas = await plugin.configService.getPersonas();
    const persona = await plugin.configService.getDefaultPersona();
    const ask = (choice: WorkInChoice): void => new WorkInModal(plugin, entries, personas, choice, {
        keep: () => new KeepForLaterModal(plugin, into).open(),
        // What was chosen is still there when it did not work
        go: (chosen) => { void run(plugin, into, entries, chosen).then((done) => (done === 'changed' ? choose(plugin, into) : done || ask(chosen))).catch(failed(plugin)); },
    }).open();
    ask({ off: new Set(), placement: 'add', format: DEFAULT_FORMAT_STRATEGY, detail: null, persona, tags: false });
}

/** Read, ask and show. False when it did not work and the choices should come back, `changed` when the kept things are others by now; the reason has been said by then. */
async function run(plugin: AIOrganiserPlugin, into: NoteTarget, entries: readonly KeptEntry[], choice: WorkInChoice): Promise<boolean | 'changed'> {
    const chosen = entries.filter((_, i) => !choice.off.has(i));
    if (!chosen.length) return false;
    const now = await readNote(plugin, into);
    if (!now.ok) { new Notice(plugin.t.messages.noteUnreadable, 6000); return false; }
    const there = new Set(entriesOf(now.value).map((e) => e.raw));
    if (chosen.some((e) => !there.has(e.raw))) { new Notice(plugin.t.modals.workIn.keptChanged, 6000); return 'changed'; }
    const note = mainContentText(now.value);
    const got = await propose(plugin, into.file, note, chosen, choice);
    if (!got.ok) return got.error === 'cancelled';
    const { sent, answer } = got.value;
    if (choice.placement === 'add') {
        new WorkInReviewModal(plugin, into, {
            things: [...sent, ...got.value.notRead.map((r) => ({ ...r, cut: false }))],
            additions: answer.kind === 'additions' ? answer.additions : [],
            loose: answer.kind === 'text' ? answer.text : null,
            tooLong: got.value.tooLong,
        }, () => finish(plugin, into, choice)).open();
        return true;
    }
    if (answer.kind === 'text') await writeWhole(plugin, into, note, got.value, answer.text, choice.placement, choice.format, () => finish(plugin, into, choice));
    return true;
}

async function propose(plugin: AIOrganiserPlugin, file: TFile, note: string, chosen: readonly KeptEntry[], choice: WorkInChoice): Promise<Result<Proposal>> {
    const t = plugin.t.modals.workIn;
    const { placement, format } = choice;
    const detail = detailOf(choice);
    const withNote = placement === 'add' || placement === 'callout' || placement === 'merge';
    const abortController = new AbortController();
    const { signal } = abortController;
    return withProgressResult<Proposal, 'reading' | 'asking'>({
        plugin, abortController,
        initialPhase: { key: 'reading', params: { text: t.readingStart } },
        resolvePhase: (p) => (typeof p.params?.text === 'string' ? p.params.text : ''),
    }, async (reporter) => {
        if (withNote && placement !== 'add' && !note.trim()) return err(plugin.t.messages.noMainContentToIntegrateInto);
        const persona = await plugin.configService.getPersonaPrompt(choice.persona.id);
        const promptOf = (things: { title: string; text: string }[]): string => (placement === 'add' ? buildWorkInPrompt(note, things, { format, detail, persona })
            : buildIntegrationPrompt(note, things.map((k) => `### ${k.title}\n\n${k.text}`).join('\n\n'), plugin, persona, placement, format, detail));
        const room = getMaxContentChars(getServiceType(pluginContext(plugin)).provider) - promptOf([]).length;
        // The note alone fills the room: nothing is sent, and nothing is cut
        if (room < 500) return err(t.noteTooLong);
        const read = await readKept(plugin, chosen, file, (name, current, total) => reporter.setPhase({ key: 'reading', params: { text: t.reading.replace('{current}', String(current)).replace('{total}', String(total)).replace('{name}', () => name) } }), signal);
        if (!read.ok) return read;
        const notRead = read.value.filter((r) => !r.text);
        const { sent, tooLong } = fitKept(read.value.filter((r) => r.text), room);
        if (!sent.length) return placement === 'add' ? ok({ sent, tooLong, notRead, answer: { kind: 'additions', additions: [] } }) : err(t.nothingRead);
        reporter.setPhase({ key: 'asking', params: { text: t.asking } });
        const response = await summarizeText(pluginContext(plugin), promptOf(sent.map((s) => ({ title: thingTitle(s.entry), text: s.text }))), { signal });
        // An answer that comes after Cancel is thrown away
        if (signal.aborted) return err('cancelled');
        // Half an answer would stand in the note as if it were all, and take out what was kept
        if (response.truncated) return err(t.answerCut);
        if (!response.success || !response.content?.trim()) return err(response.error || plugin.t.messages.noResponseFromLlm);
        const additions = placement === 'add' ? parseAdditions(response.content, sent.length, note) : null;
        return ok({ sent, tooLong, notRead, answer: additions ? { kind: 'additions', additions } : { kind: 'text', text: response.content.trim() } });
    });
}

/** One text for one place, or the note written anew after a look at the differences. */
async function writeWhole(plugin: AIOrganiserPlugin, into: NoteTarget, note: string, { sent, tooLong, notRead }: Proposal, answer: string, placement: PlacementStrategy, format: FormatStrategy, done: () => Promise<void>): Promise<void> {
    const kept = sent.map((s) => s.text).join('\n\n');
    const validation = validateIntegrationOutput(answer, { placement, format, originalContent: note, pendingContent: kept });
    const text = validation.data;
    if (validation.issues.length > 0) logger.debug('Integration', 'Integration validation:', validation.issues);
    const warnings = validation.issues.filter((i) => i.severity === 'warning').length;
    if (warnings > 0) new Notice(plugin.t.messages.integrationValidationWarnings.replace('{count}', String(warnings)), 4000);
    if (placement === 'merge' || placement === 'callout') await audit(plugin, text, note, kept, placement, format);

    const used = sent.filter(isWhole).map((s) => s.entry.raw), sources = sent.flatMap((s) => s.read);
    const said = saidAfter(plugin, used.length, sent.length + tooLong.length + notRead.length - used.length);
    let written = false;
    if (placement === 'cursor') written = await writeResult(plugin, into, text, (m, snap) => m.insertBlock(snap, text).settlePending(used, sources), said);
    else if (placement === 'append') written = await writeResult(plugin, into, text, (m) => m.appendSection(`\n\n${text}\n`).settlePending(used, sources), said);
    else {
        // The note keeps its properties when the AI left them out
        const properties = frontmatterText(text) ? '' : frontmatterText(note);
        const rewritten = properties ? `${properties.trimEnd()}\n${text}` : text;
        await showReviewOrApply(plugin, note, rewritten, async () => {
            written = await writeResult(plugin, into, text, (m) => m.replaceMain(note, rewritten).settlePending(used, sources), said);
        });
    }
    if (written) await done();
}

/** What to say after a write: how many were worked in, and how many stay. */
export function saidAfter(plugin: AIOrganiserPlugin, used: number, stay: number): string {
    const t = plugin.t.modals.workIn;
    return [plural(t.done, used), stay > 0 ? plural(t.stay, stay) : ''].filter(Boolean).join(' ');
}

/** The second look of an AI at a rewritten note, when that is switched on. It never stops the work. */
async function audit(plugin: AIOrganiserPlugin, text: string, note: string, kept: string, placement: PlacementStrategy, format: FormatStrategy): Promise<void> {
    if (!plugin.settings.enableLLMAudit || !plugin.llmService) return;
    try {
        const seen = await auditIntegrationWithLLM(text, note, kept, placement, format, plugin.llmService, await getAuditProviderConfig(plugin), { app: plugin.app });
        if (!seen.approved) new Notice(plural(plugin.t.messages.auditFlaggedIntegration, seen.issues.length), 6000);
        if (seen.issues.length > 0) logger.debug('Integration', 'Integration audit:', seen.issues);
    } catch {
        logger.debug('Integration', 'Integration audit skipped (error)');
    }
}

/** After a write: the note's own properties, and tags when they were asked for. */
async function finish(plugin: AIOrganiserPlugin, into: NoteTarget, choice: WorkInChoice): Promise<void> {
    const now = await textOf(plugin, into);
    await markNoteProcessed(plugin, into.file, {}, { contentForWordCount: now });
    if (choice.tags) await plugin.analyzeAndTagNote(into.file, now);
}

/**
 * Build the prompt for integrating pending content
 */
export function buildIntegrationPrompt(
    mainContent: string,
    pendingContent: string,
    plugin: AIOrganiserPlugin,
    personaPrompt?: string,
    placement: PlacementStrategy = DEFAULT_PLACEMENT_STRATEGY,
    format: FormatStrategy = DEFAULT_FORMAT_STRATEGY,
    detail: DetailStrategy = DEFAULT_DETAIL_STRATEGY
): string {
    const language = plugin.settings.summaryLanguage || 'English';
    const personaSection = personaPrompt ? `\n${personaPrompt}\n` : '';
    const placementInstructions = getPlacementInstructions(placement);
    const formatInstructions = getFormatInstructions(format);
    const detailInstructions = getDetailInstructions(detail);

    const needsMainContent = placement === 'callout' || placement === 'merge';

    const mainContentSection = needsMainContent ? `
<main_content>
${mainContent}
</main_content>
` : '';

    return `<task>
You are helping to integrate new content into an existing note.

${placementInstructions}
</task>
${personaSection}
<requirements>
- Output ONLY the content - no explanations or meta-commentary
- Keep the same writing style as the main content
- ${formatInstructions}
- ${detailInstructions}
- If there are conflicting facts, include both with appropriate context
- Output in ${language}
</requirements>
${mainContentSection}
<pending_content_to_integrate>
${pendingContent}
</pending_content_to_integrate>

<output_format>
Return ONLY the integrated note content. Do not include:
- Any introductory text like "Here is the integrated content"
- The "## References" or "## Kept for later" sections (these are managed separately)
- Any markdown code fences around the output
</output_format>`;
}
