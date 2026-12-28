/**
 * Smart Note Commands
 * Commands for generating and improving notes from embedded multimedia content
 */

import { setAsideDataBlocks } from '../utils/hiddenBlocks';
import { jobNotice } from '../ui/components/jobNotice';
import { JOB_ICONS } from '../core/jobIcons';
import { toModelText } from '../utils/excalidrawContent';
import { actionIcon, actionName } from '../core/actionRegistry';
import { MarkdownView, Notice } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { getLanguageNameForPrompt } from '../services/languages';
import { ensurePrivacyConsent } from '../services/privacyNotice';
// BUILTIN_PERSONAS no longer imported - using configurationService for summary personas
import { ImproveNoteModal, ImproveNotePlacement } from '../ui/modals/ImproveNoteModal';
import { ImprovePreviewModal, ImprovePreviewAction } from '../ui/modals/ImprovePreviewModal';
import { showReviewOrApply } from '../utils/reviewEditsHelper';
import { FindResourcesModal } from '../ui/modals/FindResourcesModal';
import { searchResources } from '../services/resourceSearchService';
import { stripTrailingSections } from '../utils/noteStructure';
import { holdNote, type NoteTarget } from '../services/noteEdit/applyNoteEdit';
import { frontmatterText } from '../services/noteEdit/noteMutation';
import { copyText, keepText, textOf, withTextBelow, writeResult } from '../ui/resultWindow';
import { getAvailableFilePath } from '../utils/minutesUtils';
import { MermaidDiagramModal, MermaidDiagramResult } from '../ui/modals/MermaidDiagramModal';
import { MermaidChatModal } from '../ui/modals/MermaidChatModal';
import { MermaidBlockPickerModal } from '../ui/modals/MermaidBlockPickerModal';
import { buildDiagramPrompt, cleanMermaidOutput, wrapInCodeFence } from '../services/prompts/diagramPrompts';
import { findAllMermaidBlocks } from '../utils/mermaidUtils';
import { EnhanceNoteModal, EnhanceAction } from '../ui/modals/EnhanceNoteModal';
import { filterEnabledActions } from '../ui/utils/featureActions';
import { exportFlashcards } from './flashcardCommands';
import { SEARCH_TERM_SNIPPET_CHARS } from '../core/constants';
import { getServiceType, summarizeText, pluginContext } from '../services/llmFacade';
import { withBusyIndicator } from '../utils/busyIndicator';
import { withStoppableProgress } from '../services/progress';
import { logger } from '../utils/logger';



import { assertWritableActive } from '../core/protectedPaths';
export function registerSmartNoteCommands(plugin: AIOrganiserPlugin): void {

    // Command: Enhance note (action menu)
    plugin.addCommand({
        id: 'enhance-note',
        name: actionName(plugin.t, 'enhance-note'),
        icon: actionIcon('enhance-note'),
        callback: () => openEnhanceModal(plugin)
    });
}

/**
 * Mermaid-chat command — EXTRACTED from registerSmartNoteCommands (FT-9b) so the
 * `mermaid-chat` feature owns its own register-fn and gates independently. If it rode
 * inside registerSmartNoteCommands, the command would still register into the native
 * palette even when `mermaid-chat` is off. Same file area, just a thin feature-keyed fn.
 * Uses callback (not editorCallback) so it works from CommandPickerModal via executeCommandById.
 */
export function registerMermaidChatCommand(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'edit-mermaid-diagram',
        name: actionName(plugin.t, 'edit-mermaid-diagram'),
        icon: actionIcon('edit-mermaid-diagram'),
        callback: () => executeEditMermaidDiagram(plugin)
    });
}

function openEnhanceModal(plugin: AIOrganiserPlugin): void {
    // Each action declares its owning feature (FT-13) so the shared
    // `filterEnabledActions` helper drops it when that feature is disabled.
    // "Improve" is the host action (no toggle) and stays ungated.
    const actions: EnhanceAction[] = [
        {
            id: 'improve',
            icon: JOB_ICONS.improve,
            label: plugin.t.modals.enhance.improve,
            description: plugin.t.modals.enhance.improveDesc,
            onClick: () => executeImproveNote(plugin)
        },
        {
            id: 'diagram',
            icon: 'git-branch',
            label: plugin.t.modals.enhance.diagram,
            description: plugin.t.modals.enhance.diagramDesc,
            feature: 'mermaid-chat',
            onClick: () => executeGenerateMermaidDiagram(plugin)
        },
        {
            id: 'resources',
            icon: 'search',
            label: plugin.t.modals.enhance.resources,
            description: plugin.t.modals.enhance.resourcesDesc,
            feature: 'research',
            onClick: () => executeFindResources(plugin)
        },
        {
            id: 'flashcards',
            icon: JOB_ICONS.flashcards,
            label: plugin.t.modals.enhance.flashcards,
            description: plugin.t.modals.enhance.flashcardsDesc,
            feature: 'flashcards',
            onClick: () => exportFlashcards(plugin)
        }
    ];

    new EnhanceNoteModal(plugin.app, plugin, filterEnabledActions(actions, plugin.settings)).open();
}

function getActiveMarkdownView(plugin: AIOrganiserPlugin): MarkdownView | null {
    return plugin.app.workspace.getActiveViewOfType(MarkdownView);
}

async function executeImproveNote(plugin: AIOrganiserPlugin): Promise<void> {
    const view = getActiveMarkdownView(plugin);
    if (!view?.file) {
        new Notice(plugin.t.messages.openNote);
        return;
    }

    // Held before the first wait: the answer belongs to this note
    const into = holdNote(plugin.app, view);
    if (!into?.snapshot().baseline.trim()) {
        new Notice(plugin.t.messages.noContent);
        return;
    }

    const configService = plugin.configService;
    const personas = await configService.getPersonas();
    const defaultPersona = await configService.getDefaultPersona();

    const modal = new ImproveNoteModal(
        plugin.app,
        plugin.t,
        personas,
        defaultPersona,
        async (result) => {
            // The note as it is now, with the latest edits
            const content = await textOf(plugin, into);

            const personaPrompt = result.personaId
                ? await configService.getPersonaPrompt(result.personaId)
                : await configService.getPersonaPrompt();

            await improveNoteWithQuery(plugin, into, content, result.query, personaPrompt, result.placement);
        }
    );
    modal.open();
}

async function executeFindResources(plugin: AIOrganiserPlugin): Promise<void> {
    const view = getActiveMarkdownView(plugin);
    if (!view?.file) {
        new Notice(plugin.t.messages.openNote);
        return;
    }

    const { file } = view;
    const content = toModelText(await plugin.app.vault.read(file), file.path);
    if (!content.trim()) {
        new Notice(plugin.t.messages.noContent);
        return;
    }

    const modal = new FindResourcesModal(
        plugin.app,
        plugin.t,
        async (query: string) => {
            if (!query.trim()) {
                return;
            }

            await findAndShowResources(plugin, content, query, file.path);
        }
    );
    modal.open();
}

async function executeGenerateMermaidDiagram(plugin: AIOrganiserPlugin): Promise<void> {
    const view = getActiveMarkdownView(plugin);
    if (!view?.file) {
        new Notice(plugin.t.messages.openNote);
        return;
    }

    // Held before any wait: the diagram lands where the command was run
    const into = holdNote(plugin.app, view);
    const content = toModelText(await plugin.app.vault.read(view.file), view.file.path);
    if (!into || !content.trim()) {
        new Notice(plugin.t.messages.noContent);
        return;
    }

    const modal = new MermaidDiagramModal(
        plugin.app,
        plugin.t,
        async (result: MermaidDiagramResult) => {
            await generateMermaidDiagram(plugin, into, content, result);
        }
    );
    modal.open();
}

/**
 * Open MermaidChatModal to edit (or create) a Mermaid diagram
 */
function executeEditMermaidDiagram(plugin: AIOrganiserPlugin): void {
    const view = getActiveMarkdownView(plugin);
    if (!view?.file) {
        new Notice(plugin.t.messages.openNote);
        return;
    }

    const editor = view.editor;
    const content = editor.getValue();
    const cursorLine = editor.getCursor().line;

    const allBlocks = findAllMermaidBlocks(content);

    // If cursor is inside a block, use that one directly
    const blockAtCursor = allBlocks.find(b => cursorLine > b.startLine && cursorLine < b.endLine);
    if (blockAtCursor) {
        new MermaidChatModal(plugin, editor, blockAtCursor).open();
        return;
    }

    // Multiple blocks and cursor not inside any — let the user pick
    if (allBlocks.length > 1) {
        new MermaidBlockPickerModal(
            plugin.app,
            allBlocks,
            (block) => new MermaidChatModal(plugin, editor, block).open(),
            plugin.t.modals.mermaidChat.selectDiagram,
        ).open();
        return;
    }

    // Single block or no blocks — open with closest or null
    new MermaidChatModal(plugin, editor, allBlocks[0] ?? null).open();
}

/**
 * Generate Mermaid diagram from note content
 */
async function generateMermaidDiagram(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    noteContent: string,
    options: MermaidDiagramResult
): Promise<void> {
    const { provider: serviceType } = getServiceType(pluginContext(plugin));

    // Privacy notice gating (centralized)
    {
        const proceed = await ensurePrivacyConsent(plugin, serviceType);
        if (!proceed) return;
    }

    // Build the prompt
    const prompt = buildDiagramPrompt({
        diagramType: options.diagramType,
        instruction: options.instruction,
        noteContent: noteContent
    });

    type DiagramPhase = 'diagramming' | 'validating';
    const t = plugin.t;
    const r = await withStoppableProgress<string | null, DiagramPhase>(
        {
            plugin,
            initialPhase: { key: 'diagramming' },
            resolvePhase: (p) => t.progress.smartNote[p.key],
        },
        async (reporter) => {
            const response = await summarizeText(pluginContext(plugin), prompt, { signal: reporter.signal });
            if (!response.success || !response.content) {
                throw new Error(response.error || t.messages.unknownError);
            }
            reporter.setPhase({ key: 'validating' });
            return response.content;
        },
    );
    if (!r.ok) return; // reporter showed the toast

    const cleanedDiagram = cleanMermaidOutput(r.value!);
    const wrappedDiagram = wrapInCodeFence(cleanedDiagram);
    await writeResult(plugin, into, wrappedDiagram, (m, snap) => m.insertBlock(snap, wrappedDiagram).tidyHeadings(), t.messages.diagramGenerated);
}

/**
 * Improve note based on user query
 */
async function improveNoteWithQuery(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    noteContent: string,
    query: string,
    personaPrompt?: string,
    placement: ImproveNotePlacement = 'replace'
): Promise<void> {
    const { provider: serviceType } = getServiceType(pluginContext(plugin));

    // Privacy notice gating (centralized)
    {
        const proceed = await ensurePrivacyConsent(plugin, serviceType);
        if (!proceed) return;
    }

    // Extract frontmatter if present
    const frontmatter = frontmatterText(noteContent);
    const bodyContent = noteContent.slice(frontmatter.length);

    // Strip References/Pending sections before sending to LLM to prevent duplication
    const strippedBody = stripTrailingSections(bodyContent);

    const aside = setAsideDataBlocks(strippedBody);
    const prompt = buildImprovePrompt(aside.text, query, plugin.settings.summaryLanguage, personaPrompt, placement);

    type ImprovePhase = 'improving' | 'validating';
    const t = plugin.t;
    const r = await withStoppableProgress<string, ImprovePhase>(
        {
            plugin,
            initialPhase: { key: 'improving' },
            resolvePhase: (p) => t.progress.smartNote[p.key],
        },
        async (reporter) => {
            const response = await summarizeText(pluginContext(plugin), prompt, { signal: reporter.signal });
            if (!response.success || !response.content) {
                throw new Error(response.error || t.messages.unknownError);
            }
            reporter.setPhase({ key: 'validating' });
            return response.content;
        },
    );
    if (!r.ok) return; // reporter showed the toast

    // Put back where the whole body is replaced; an addition elsewhere must not carry a second copy of them.
    const content = placement === 'replace' ? aside.back(r.value) : r.value;

    const apply = () => applyImprovement(plugin, into, content, frontmatter, strippedBody, placement);

    if (plugin.settings.enableReviewedEdits && placement === 'replace') {
        await showReviewOrApply(plugin, strippedBody, content, apply);
        return;
    }
    for (;;) {
        const action = await new Promise<ImprovePreviewAction>((resolve) => new ImprovePreviewModal(plugin.app, plugin, content, placement, resolve).open());
        if (action === 'confirm') await apply();
        // A text the clipboard refuses stays in its window
        if (action !== 'copy' || await copyText(plugin, content)) return;
    }
}

/** Put the improved text where it was asked for, in the note it was asked in. */
async function applyImprovement(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    content: string,
    frontmatter: string,
    askedBody: string,
    placement: ImproveNotePlacement
): Promise<void> {
    const said = plugin.t.messages.noteImproved;
    if (placement === 'replace') {
        await writeResult(plugin, into, content, (m) => m.replaceBody(askedBody, content).tidyHeadings(), withTextBelow(plugin.t, into.snapshot().baseline, said), 'improve');
    } else if (placement === 'cursor') {
        await writeResult(plugin, into, content, (m, snap) => m.insertBlock(snap, content).tidyHeadings(), said, 'improve');
    } else {
        const create = () => createImprovedNote(plugin, into, frontmatter + content);
        if (await create()) jobNotice('improve', said, 3000);
        else await keepText(plugin, frontmatter + content, create, said);
    }
}

async function createImprovedNote(plugin: AIOrganiserPlugin, into: NoteTarget, content: string): Promise<boolean> {
    try {
        const safePath = await getAvailableFilePath(plugin.app.vault, into.file.parent?.path || '', `${into.file.basename} (improved).md`);
        if (!assertWritableActive('create', safePath).ok) {
            new Notice(plugin.t.messages.protectedNoteNotModified, 6000);
            return false;
        }
        const made = await plugin.app.vault.create(safePath, content);
        // It is written by now: a tab that does not open is no reason to make it again
        await plugin.app.workspace.getLeaf(true).openFile(made).catch((e: unknown) => logger.warn('SmartNote', 'Could not open the improved note', e));
        return true;
    } catch (e) {
        logger.error('SmartNote', 'Could not create the improved note', e);
        new Notice(plugin.t.messages.couldNotWriteNote, 6000);
        return false;
    }
}

/**
 * Build prompt for note improvement
 */
function buildImprovePrompt(
    noteContent: string,
    query: string,
    language?: string,
    personaPrompt?: string,
    placement: ImproveNotePlacement = 'replace'
): string {
    const languageInstruction = language
        ? `Write your response in ${getLanguageNameForPrompt(language)}.`
        : 'Write your response in the same language as the note.';

    // Include persona if provided
    const personaSection = personaPrompt ? `\n${personaPrompt}\n` : '';

    // Placement-specific return instructions
    const returnInstruction = placement === 'cursor'
        ? '- Return ONLY the new or improved content to be inserted — do NOT return the entire note'
        : '- Return the COMPLETE note with your improvements integrated in the appropriate location(s)';

    const fullNoteInstructions = placement === 'cursor'
        ? ''
        : `
- Do NOT just return the new content - return the entire note with changes woven in`;

    return `<task>
You are helping to improve and enhance a study note based on the user's request.${placement === 'cursor' ? '' : ' You must return the COMPLETE improved note with your changes integrated into the relevant sections.'}
</task>
${personaSection}
<current_note>
${noteContent}
</current_note>

<user_request>
${query}
</user_request>

<instructions>
${returnInstruction}${fullNoteInstructions}
- Place new content in the most relevant section of the note
- If adding an analogy, place it right after the concept it explains
- If expanding a section, integrate the expansion naturally within that section
- If adding examples, place them where they best illustrate the concept
- Maintain the original structure, headings, and formatting of the note
- Keep all existing content unless specifically asked to remove something
- Format your response in markdown
- ${languageInstruction}
- Do NOT include any frontmatter (---) in your response
- Do NOT include References or Kept for later sections in your response
- Do NOT add explanations before or after the note - just output the improved note content
</instructions>`;
}

/**
 * Find and show resources related to the note
 */
async function findAndShowResources(
    plugin: AIOrganiserPlugin,
    noteContent: string,
    query: string,
    notePath: string
): Promise<void> {
    const { provider: serviceType } = getServiceType(pluginContext(plugin));

    // Privacy notice gating (centralized)
    {
        const proceed = await ensurePrivacyConsent(plugin, serviceType);
        if (!proceed) return;
    }

    new Notice(plugin.t.messages.searchingResources || 'Searching for resources...');

    try {
        // First, ask AI to generate search terms based on the note and query
        const searchTermsPrompt = buildSearchTermsPrompt(noteContent, query);

        const searchTermsResponse = await withBusyIndicator(plugin, () => summarizeText(pluginContext(plugin), searchTermsPrompt));

        if (!searchTermsResponse.success || !searchTermsResponse.content) {
            new Notice(plugin.t.messages.searchFailed || 'Failed to generate search terms');
            return;
        }

        // Parse search terms from AI response
        const searchTerms = parseSearchTerms(searchTermsResponse.content);

        if (searchTerms.length === 0) {
            new Notice(plugin.t.messages.noSearchTerms || 'No search terms generated');
            return;
        }

        // Search for resources
        const results = await searchResources(searchTerms, query);

        if (results.length === 0) {
            new Notice(plugin.t.messages.noResourcesFound || 'No resources found');
            return;
        }

        // Show results modal
        const { ResourceResultsModal } = await import('../ui/modals/ResourceResultsModal');
        const modal = new ResourceResultsModal(plugin, results, notePath);
        modal.open();

    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        new Notice(`${plugin.t.messages.searchFailed || 'Search failed'}: ${errorMessage}`);
    }
}

/**
 * Build prompt for generating search terms
 */
function buildSearchTermsPrompt(noteContent: string, query: string): string {
    return `<task>
Based on the note content and user's request, generate 3-5 specific search terms that would help find relevant YouTube videos, articles, or educational resources.
</task>

<note_content>
${noteContent.substring(0, SEARCH_TERM_SNIPPET_CHARS)}
</note_content>

<user_request>
${query}
</user_request>

<instructions>
- Generate 3-5 search terms/phrases
- Make them specific enough to find relevant educational content
- Include variations (e.g., "tutorial", "explained", "introduction")
- Output ONLY the search terms, one per line
- No explanations or additional text
</instructions>

<output_format>
search term 1
search term 2
search term 3
</output_format>`;
}

/**
 * Parse search terms from AI response
 */
function parseSearchTerms(response: string): string[] {
    return response
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0 && line.length < 100)
        .filter(line => !line.startsWith('<') && !line.startsWith('-'))
        .slice(0, 5);
}

