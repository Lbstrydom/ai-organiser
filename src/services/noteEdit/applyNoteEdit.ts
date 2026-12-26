/**
 * applyNoteEdit — the single write primitive for the command layer (D1).
 *
 * Compare-and-commit against the file CAPTURED at command start. A long async
 * pipeline (fetch + extract + transcribe + N LLM calls) runs between capture and
 * commit; this primitive guarantees the result lands in the right note or is safely
 * refused — never a blind write to a stale/changed buffer (the data-loss class).
 *
 * Flow:
 *   1. capture a snapshot at command start (`captureSnapshot`) — file path + baseline
 *      content + cursor/selection anchors.
 *   2. after the async work, build a typed `EditTarget` carrying the snapshot + the
 *      produced content.
 *   3. `applyNoteEdit` re-resolves the file, optionally shows the review modal, and on
 *      approval re-validates + commits via `NoteWritePort` — the write targets
 *      `target.filePath`, NOT whatever is active at commit (R2-H1).
 *
 * Validation happens INSIDE the atomic write (NoteWritePort), so there is no
 * check-then-write window (G2). Rewrites (`full-replace`) refuse on baseline
 * divergence (the result is preserved on the clipboard, never silently dropped).
 * Additive edits (`append`/`cursor-insert`/`composite`) carry no baseline gate, so a
 * benign concurrent keystroke can't discard the result (G2); they recompute against
 * the live content at commit.
 *
 * BASELINE NOTE: the plan specifies an sha256 hash for the rewrite baseline; we keep
 * the captured baseline STRING and compare by exact equality. This is semantically
 * identical (exact-match refusal when the buffer changed) but synchronous — required
 * because the `vault.process` callback cannot await a hash — and has no
 * crypto-unavailable failure mode.
 */

import { MarkdownView, Notice, TFile } from 'obsidian';
import type { App, Editor } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable } from '../../core/protectedPaths';
import { logger } from '../../utils/logger';
import { showReviewOrApply } from '../../utils/reviewEditsHelper';
import { writeNote, type ApplyFn, type ApplyOutcome } from './noteWritePort';
import {
    insertAtAnchorText,
    insertBeforeTrailingSectionsText,
    replaceAnchoredSelectionText,
    type AnchoredSelection,
} from './noteMutation';

const CURSOR_ANCHOR_CHARS = 120;
const SELECTION_ANCHOR_CHARS = 80;

/** Snapshot of the positional edit context captured at command start. */
export interface EditSnapshot {
    filePath: string;
    baseline: string;
    /** Where the cursor stood in `baseline`. */
    cursorOffset: number;
    /** ~120 chars of body immediately before the cursor at capture (content anchor). */
    cursorAnchor: string;
    /** The selection + its surrounding anchors, or null when there is no selection. */
    selection: AnchoredSelection | null;
}

interface BaseTarget {
    filePath: string;
    baseline: string;
}

/** Replace the whole note (genuine rewrite). Refuses on baseline divergence. */
export interface FullReplaceTarget extends BaseTarget {
    kind: 'full-replace';
    nextContent: string;
}
/** Replace a captured selection, re-located by its anchors. */
export interface RangeReplaceTarget extends BaseTarget {
    kind: 'range-replace';
    selection: AnchoredSelection;
    replacement: string;
}
/** Insert text after the captured cursor anchor (degrades to append on anchor loss). */
export interface CursorInsertTarget extends BaseTarget {
    kind: 'cursor-insert';
    anchorSnippet: string;
    text: string;
    /** Pad `text` to stand alone as a block; omit for an inline insert. */
    block?: boolean;
}
/** Append a section before the trailing structural sections (additive). */
export interface AppendTarget extends BaseTarget {
    kind: 'append';
    text: string;
}
/** An ordered set of pure transforms (additive-with-cleanup), applied atomically. */
export interface CompositeTarget extends BaseTarget {
    kind: 'composite';
    recompute: (current: string) => Result<ApplyOutcome>;
}

export type EditTarget =
    | FullReplaceTarget
    | RangeReplaceTarget
    | CursorInsertTarget
    | AppendTarget
    | CompositeTarget;

export interface ApplyNoteEditOptions {
    /**
     * When true (default), route through the Reviewed Edits modal (which itself
     * honours `settings.enableReviewedEdits`). Pass false when the caller already
     * owns a preview gate (e.g. the summary preview modal) to avoid a double prompt.
     */
    review?: boolean;
    /** One sentence shown above the diff in the review, for a change the diff alone does not explain. */
    reviewNote?: string;
    /** The review shows the new note and short lists of what changes, with the diff one click away. `own`: what the app wrote in the note. */
    result?: { own: ReadonlyMap<string, number> | null };
}

/** Build a snapshot from a file path + its (captured) editor. */
function buildSnapshot(filePath: string, editor: Editor): EditSnapshot {
    const baseline = editor.getValue();
    const cursor = editor.getCursor();
    const cursorOffset = editor.posToOffset(cursor);
    const cursorAnchor = baseline.slice(Math.max(0, cursorOffset - CURSOR_ANCHOR_CHARS), cursorOffset);

    let selection: AnchoredSelection | null = null;
    const selectedText = editor.getSelection();
    if (selectedText && editor.somethingSelected()) {
        const from = editor.posToOffset(editor.getCursor('from'));
        const to = editor.posToOffset(editor.getCursor('to'));
        selection = {
            before: baseline.slice(Math.max(0, from - SELECTION_ANCHOR_CHARS), from),
            selected: baseline.slice(from, to),
            after: baseline.slice(to, to + SELECTION_ANCHOR_CHARS),
        };
    }

    return { filePath, baseline, cursorOffset, cursorAnchor, selection };
}

/** Capture the edit context at command start. Returns null when there is no file. */
export function captureSnapshot(view: MarkdownView): EditSnapshot | null {
    const file = view.file;
    const editor = view.editor;
    if (!file || !editor) return null;
    return buildSnapshot(file.path, editor);
}

/**
 * Capture a snapshot from a bare editor by finding its owning markdown leaf/file.
 * Used by call sites that only hold an `Editor` reference (the summarize insert
 * helpers). The owning leaf identifies the correct note even if the user navigated
 * to a different note (the editor still belongs to its original file). Returns null
 * when the editor isn't backed by an open markdown file.
 */
export function captureSnapshotFromEditor(app: App, editor: Editor): EditSnapshot | null {
    const file = viewOfEditor(app, editor)?.file;
    return file ? buildSnapshot(file.path, editor) : null;
}

/** The view this editor belongs to, whichever note is in front. */
export function viewOfEditor(app: App, editor: Editor): MarkdownView | null {
    for (const leaf of app.workspace.getLeavesOfType('markdown')) {
        if (leaf.view instanceof MarkdownView && leaf.view.editor === editor && leaf.view.file) return leaf.view;
    }
    return null;
}

/**
 * One note, held from the start of a command to its last write. An `Editor` is not that: a tab keeps its editor when another note is
 * opened in it, so what is asked of the editor after a wait can be about another note.
 */
export interface NoteTarget {
    readonly file: TFile;
    /** Where to write: as the note stands in its editor now, or as it was at the start when that editor shows another note. */
    readonly snapshot: () => EditSnapshot;
    /** The note's text in its editor, with what is not saved yet; undefined when the editor shows another note. */
    readonly openText: () => string | undefined;
    /** `text` was put at the place that was held: what comes next goes below it. */
    readonly after: (text: string) => void;
}

export function holdNote(app: App, view: { file: TFile | null; editor?: Editor } | null | undefined): NoteTarget | null {
    const { file, editor } = view ?? {};
    if (!file || !editor) return null;
    let start = buildSnapshot(file.path, editor);
    const here = (): boolean => viewOfEditor(app, editor)?.file === file;
    return {
        file,
        // A renamed note is found under its new name
        snapshot: () => (here() ? buildSnapshot(file.path, editor) : { ...start, filePath: file.path }),
        openText: () => (here() ? editor.getValue() : undefined),
        after: (text) => { start = { ...start, baseline: '', cursorAnchor: text.trimEnd().slice(-CURSOR_ANCHOR_CHARS), selection: null }; },
    };
}

/** A note by its file, open or not: nothing is known of a cursor in it. */
export function noteOfFile(file: TFile): NoteTarget {
    return { file, snapshot: () => ({ filePath: file.path, baseline: '', cursorOffset: 0, cursorAnchor: '', selection: null }), openText: () => undefined, after: () => undefined };
}

/** Hold the note this editor shows now. */
export function holdEditorNote(app: App, editor: Editor): NoteTarget | null {
    return holdNote(app, viewOfEditor(app, editor));
}

/** Map a target to its pure commit transform (run inside the atomic write). */
function resolveApply(target: EditTarget): ApplyFn {
    switch (target.kind) {
        case 'full-replace':
            return (current) =>
                current === target.baseline
                    ? ok({ content: target.nextContent })
                    : err('baseline-changed');
        case 'range-replace':
            return (current) => replaceAnchoredSelectionText(current, target.selection, target.replacement);
        case 'cursor-insert':
            return (current) => insertAtAnchorText(current, target.anchorSnippet, target.text, { block: target.block });
        case 'append':
            return (current) => ok({ content: insertBeforeTrailingSectionsText(current, target.text) });
        case 'composite':
            return target.recompute;
    }
}

/** True when the new content this target introduces is empty/whitespace (no-op write). */
function isEmptyOutput(target: EditTarget): boolean {
    switch (target.kind) {
        case 'full-replace':
            return target.nextContent.trim() === '';
        case 'range-replace':
            return target.replacement.trim() === '';
        case 'cursor-insert':
            return target.text.trim() === '';
        case 'append':
            return target.text.trim() === '';
        case 'composite':
            return false; // composite owns its own emptiness; caller guarantees content
    }
}

async function preserveOnClipboard(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        logger.warn('NoteEdit', 'Failed to copy preserved output to clipboard', e);
    }
}

/**
 * Apply an edit to the captured note. Never throws — every outcome is a typed
 * `Result`. `ok(undefined)` = written. `err(code)` = not written (the code is from
 * the §5 failure matrix). Failure / degrade Notices are fired here; the caller fires
 * success Notices.
 */
export async function applyNoteEdit(
    plugin: AIOrganiserPlugin,
    target: EditTarget,
    opts: ApplyNoteEditOptions = {},
): Promise<Result<void>> {
    const { app } = plugin;
    const m = plugin.t.messages;

    // 1. Re-resolve the captured file.
    const file = app.vault.getAbstractFileByPath(target.filePath);
    if (!(file instanceof TFile)) {
        new Notice(m.noteDeletedEditCancelled, 6000);
        logger.warn('NoteEdit', `Target note missing at commit: ${target.filePath}`);
        return err('target-missing');
    }

    // 1b. Protected folders: refuse before any review modal is shown (the write port re-checks).
    const allowed = assertWritable(plugin.settings, 'modify', file.path);
    if (!allowed.ok) return finishWithError(allowed.error, plugin, target);

    // 2. Empty-output guard — never perform a destructive no-op write.
    if (isEmptyOutput(target)) {
        new Notice(m.nothingToInsert, 4000);
        logger.warn('NoteEdit', 'Empty output — write skipped');
        return err('empty-output');
    }

    const apply = resolveApply(target);

    // 3. Build the preview candidate from the captured baseline (for the review diff).
    const previewRes = apply(target.baseline);
    if (!previewRes.ok) {
        // The captured baseline itself can't satisfy the edit (e.g. anchor already
        // ambiguous at capture). Surface and abort.
        return finishWithError(previewRes.error, plugin, target);
    }
    const candidate = previewRes.value.content;

    // 4. Review (or commit directly when the caller owns the gate).
    let commitRes: Result<ApplyOutcome> = err('not-committed');
    if (opts.review === false) {
        commitRes = await writeNote(app, file, apply, plugin.settings);
    } else {
        const action = await showReviewOrApply(plugin, target.baseline, candidate, async () => {
            commitRes = await writeNote(app, file, apply, plugin.settings);
        }, opts.reviewNote, opts.result ? { own: opts.result.own, path: file.path } : undefined);
        if (action === 'reject' || action === 'copy') {
            // User chose not to apply (copy already wrote to clipboard via the modal).
            return err('rejected');
        }
    }

    // 5. Map the commit result.
    if (!commitRes.ok) {
        return finishWithError(commitRes.error, plugin, target);
    }
    if (commitRes.value.info === 'degraded-append') {
        new Notice(m.insertionPointMovedAppended, 5000);
    }
    return ok(undefined);
}

/** Fire the appropriate Notice for a commit/preview error and preserve output when relevant. */
function finishWithError(code: string, plugin: AIOrganiserPlugin, target: EditTarget): Result<void> {
    const m = plugin.t.messages;
    switch (code) {
        case 'baseline-changed':
        case 'range-invalid': {
            // Preserve the result — never silently drop it (§5).
            const preserved = target.kind === 'full-replace' ? target.nextContent
                : target.kind === 'range-replace' ? target.replacement
                : target.kind === 'cursor-insert' ? target.text
                : target.kind === 'append' ? target.text
                : '';
            if (preserved) void preserveOnClipboard(preserved);
            new Notice(m.noteChangedReRun, 7000);
            logger.warn('NoteEdit', `Write aborted (${code}) for ${target.filePath}`);
            return err(code);
        }
        case 'write-failed':
            new Notice(m.couldNotWriteNote, 6000);
            return err(code);
        case 'protected-path':
            new Notice(m.protectedNoteNotModified, 6000);
            return err(code);
        default:
            logger.warn('NoteEdit', `Write not applied (${code}) for ${target.filePath}`);
            return err(code);
    }
}
