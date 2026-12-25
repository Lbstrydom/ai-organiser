/**
 * NoteMutation — pure, composable string transforms for the note-edit write seam.
 *
 * Every method here is a PURE function of note content → note content. No editor,
 * no vault, no Obsidian mutation. This is the single place the command layer composes
 * a note edit; `NoteWritePort` turns the resulting candidate into a minimal targeted
 * write. Keeping the composition pure makes it trivially testable (no editor mocks)
 * and is the SSOT for "what the note becomes" (D3).
 *
 * The lower-level text helpers reuse the EXISTING pure exports from
 * `noteStructure.ts` (`formatSourceReference`, `findSectionInText`, the header
 * constants) and `sourceDetection.ts` (`removeProcessedSources`) so behaviour stays
 * in lock-step with the editor-based helpers. They intentionally mirror the offset
 * math of the editor helpers (`addToReferencesSection`, `ensureStandardStructure`,
 * `replaceMainContent`) so a migrated write produces the same bytes as before
 * (parity is locked by the Cluster C golden tests).
 *
 * NOTE: the editor-based helpers in `noteStructure.ts` are NOT changed by this
 * cluster (out of scope). A future consolidation can reimplement them over these
 * pure cores; for now they coexist and the parity tests keep them aligned.
 */

import { Result, ok, err } from '../../core/result';
import { standaloneBlock } from '../../utils/blockInsert';
import {
    REFERENCES_HEADER,
    PENDING_INTEGRATION_HEADER,
    SECTION_DIVIDER,
    findSectionInText,
    formatPendingContent,
    formatSourceReference,
    stripTrailingSections,
    trailingHeaderLine,
    type PendingSource,
    type SourceReference,
} from '../../utils/noteStructure';
import { findAppendSectionOffset } from '../../utils/editorUtils';
import { removeProcessedSources } from '../../utils/sourceDetection';
import type { ApplyOutcome } from './noteWritePort';
import type { EditSnapshot } from './applyNoteEdit';

/** Character offset of the start of line `line` (0-based) in `content`. */
function lineStartOffset(content: string, line: number): number {
    if (line <= 0) return 0;
    let offset = 0;
    let seen = 0;
    for (let i = 0; i < content.length && seen < line; i++) {
        if (content.charCodeAt(i) === 10 /* \n */) {
            seen++;
            offset = i + 1;
        }
    }
    return offset;
}

/**
 * Remove processed source URLs / vault paths from the body. Pure delegate to the
 * existing `removeProcessedSources`. No-op when nothing matches.
 */
export function cleanupSourcesText(content: string, urls: string[], vaultPaths: string[] = []): string {
    if (urls.length === 0 && vaultPaths.length === 0) return content;
    return removeProcessedSources(content, urls, vaultPaths);
}

/**
 * Ensure the Pending Integration section exists (idempotent). Mirrors
 * `ensurePendingIntegrationExists` — appends the section block at end of doc when
 * absent.
 */
function ensurePendingText(content: string): string {
    if (findSectionInText(content, PENDING_INTEGRATION_HEADER).found) return content;
    return content + `${SECTION_DIVIDER}\n${PENDING_INTEGRATION_HEADER}\n\n`;
}

/**
 * Ensure the References section exists (idempotent), placed BEFORE Pending
 * Integration when that section is present. Mirrors `ensureReferencesExists`.
 */
function ensureReferencesText(content: string): string {
    if (findSectionInText(content, REFERENCES_HEADER).found) return content;

    const pending = findSectionInText(content, PENDING_INTEGRATION_HEADER);
    const block = `${SECTION_DIVIDER}\n${REFERENCES_HEADER}\n\n`;

    if (pending.found) {
        const lines = content.split('\n');
        let insertLine = pending.headerLine;
        while (insertLine > 0 && lines[insertLine - 1].trim() === '---') {
            insertLine--;
        }
        const offset = lineStartOffset(content, insertLine);
        return content.slice(0, offset) + block + content.slice(offset);
    }

    // No pending section — append at end of document.
    return content + block;
}

/**
 * Ensure standard structure (References + Pending Integration) when enabled.
 * Order matches `ensureStandardStructure`: pending first, then references-before-pending.
 */
export function ensureStructureText(content: string, enabled: boolean): string {
    if (!enabled) return content;
    return ensureReferencesText(ensurePendingText(content));
}

/**
 * Insert a formatted source reference at the top of the References section,
 * creating the section if needed. Mirrors `addToReferencesSection`.
 */
export function addReferenceText(content: string, ref: SourceReference): string {
    const ensured = ensureReferencesText(content);
    const refs = findSectionInText(ensured, REFERENCES_HEADER);
    const lines = ensured.split('\n');
    lines.splice(refs.startLine, 0, formatSourceReference(ref));
    return lines.join('\n');
}

/** The first line of the References and Pending sections, with the dividers above them; -1 when there is neither. */
function trailingStartLine(content: string): number {
    let start = trailingHeaderLine(content);
    if (start === -1) return -1;
    const lines = content.split('\n');
    // The last line of the properties looks like a divider too
    const top = frontmatterText(content).split('\n').length - 1;
    while (start > top && lines[start - 1].trim() === '---') start--;
    return start;
}

/** Replace the main content while preserving the trailing References / Pending sections, in whichever order they stand. */
export function replaceMainContentText(content: string, newMain: string): string {
    const start = trailingStartLine(content);
    if (start === -1) return newMain;
    const kept = content.split('\n').slice(start);
    // Text right above a divider is a heading in Markdown
    return [newMain.trimEnd(), ...(kept[0].trim() === '---' ? [''] : []), ...kept].join('\n');
}

/** The note above its References / Pending sections, without the dividers. */
export function mainContentText(content: string): string {
    const start = trailingStartLine(content);
    return (start === -1 ? content : content.split('\n').slice(0, start).join('\n')).trim();
}

/** The text of a section, without its header; '' when there is none. */
function sectionText(content: string, header: string): string {
    const at = findSectionInText(content, header);
    return at.found ? content.split('\n').slice(at.startLine, at.endLine + 1).join('\n').trim() : '';
}

export const pendingText = (content: string): string => sectionText(content, PENDING_INTEGRATION_HEADER);

/** The frontmatter block with its last line end, or ''. */
export function frontmatterText(content: string): string {
    return /^---\r?\n[\s\S]*?\n---(?:\r?\n|$)/.exec(content)?.[0] ?? '';
}

/** Whether a text names this source: the whole address, not one that only starts the same. */
function namesLink(text: string, s: SourceReference): boolean {
    if (s.isInternal) return text.includes(`[[${s.link}]]`);
    return text.split(s.link).slice(1).some((after) => !/^[^\s)\]>"|]/.test(after));
}

/** Put `next` in the place of `asked`, a part of the Pending section. Null when that part is not there as it was. */
function swapPendingText(content: string, asked: string, next: string): string | null {
    const at = findSectionInText(content, PENDING_INTEGRATION_HEADER);
    if (!at.found || asked === '') return null;
    const lines = content.split('\n');
    const count = at.endLine + 1 - at.startLine;
    const part = lines.slice(at.startLine, at.endLine + 1).join('\n');
    // Whole lines only: a newer source can start with the same words
    let i = part.indexOf(asked);
    while (i !== -1 && ((i > 0 && part[i - 1] !== '\n') || !['\n', '\r', undefined].includes(part[i + asked.length]))) i = part.indexOf(asked, i + 1);
    if (i === -1) return null;
    lines.splice(at.startLine, count, part.slice(0, i) + next + part.slice(i + asked.length));
    return lines.join('\n');
}

/** The Pending section without the sources that were used, one by one: the part was changed meanwhile, and a source that was changed stays. */
function withoutEntries(content: string, used: string): string {
    for (const entry of used.split(/\n(?=### )/)) content = swapPendingText(content, entry.trim(), '') ?? content;
    return content;
}

/** Add a source at the top of the Pending section, made when it is not there. Mirrors `addToPendingIntegration`. */
export function addPendingText(content: string, source: PendingSource): string {
    const ensured = ensurePendingText(content);
    const lines = ensured.split('\n');
    lines.splice(findSectionInText(ensured, PENDING_INTEGRATION_HEADER).startLine, 0, formatPendingContent(source));
    return lines.join('\n');
}

/** See NoteMutation.insertBlock. */
function insertBlockText(content: string, snap: EditSnapshot, text: string, overSelection: boolean): Result<ApplyOutcome> {
    const sel = overSelection ? snap.selection : null;
    if (sel) {
        const needle = sel.before + sel.selected + sel.after;
        const at = content.indexOf(needle);
        const from = at + sel.before.length;
        const fitted = at !== -1 && content.indexOf(needle, at + 1) === -1 ? standaloneBlock(content, from, from + sel.selected.length, text) : null;
        if (fitted) return ok({ content: content.slice(0, fitted.from) + fitted.text + content.slice(fitted.to) });
    }
    if (content === snap.baseline) return ok({ content: spliceText(content, snap.cursorOffset, text, true) });
    return insertAtAnchorText(content, snap.cursorAnchor, text, { block: true });
}

/** Put the Quick Peek section in the place of the one that is there, else before the trailing sections. */
export function quickPeekText(content: string, section: string): string {
    const old = /(?:^|\n)## Quick Peek\n[\s\S]*?(?=\n##? |\n*$)/.exec(content);
    if (!old) return insertBeforeTrailingSectionsText(content, `\n\n${section}\n`);
    return content.slice(0, old.index) + (old[0].startsWith('\n') ? '\n' : '') + section + content.slice(old.index + old[0].length);
}

/**
 * Insert `addition` before the earliest trailing structural section (References /
 * Pending Integration), or at end of document. Mirrors the multi-source translate
 * append logic exactly (including the `\n---\n` horizontal-rule lookback).
 */
export function insertBeforeTrailingSectionsText(content: string, addition: string): string {
    return spliceText(content, trailingSectionsOffset(content), addition, false);
}

/** The offset `insertBeforeTrailingSectionsText` inserts at. */
function trailingSectionsOffset(content: string): number {
    let insertIndex = findAppendSectionOffset(content);

    const hrBeforeRef = content.lastIndexOf('\n---\n', insertIndex);
    if (hrBeforeRef > -1 && insertIndex - hrBeforeRef < 10) {
        insertIndex = hrBeforeRef;
    }

    return insertIndex;
}

/** Splice `text` in at `offset`; `block` pads it to stand alone (see `standaloneBlock`). */
function spliceText(content: string, offset: number, text: string, block: boolean): string {
    if (!block) return content.slice(0, offset) + text + content.slice(offset);
    const fitted = standaloneBlock(content, offset, offset, text);
    if (!fitted) return content;
    return content.slice(0, fitted.from) + fitted.text + content.slice(fitted.to);
}

/**
 * Insert `text` after a content anchor (the ~chars immediately before the cursor at
 * capture). Re-locates the anchor's LAST occurrence in the current content (D1). If
 * the anchor is empty (cursor at doc start) inserts at offset 0. If the anchor can't
 * be located (surrounding text changed) DEGRADES to inserting before the trailing
 * sections, with an advisory `info` message (G1).
 *
 * With `block`, `text` is padded to stand alone wherever it lands. Without it, `text`
 * is inserted verbatim (an inline link).
 */
export function insertAtAnchorText(
    content: string,
    anchorSnippet: string,
    text: string,
    { block = false }: { block?: boolean } = {},
): Result<ApplyOutcome> {
    if (anchorSnippet === '') {
        return ok({ content: spliceText(content, 0, text, block) });
    }
    const idx = content.indexOf(anchorSnippet);
    const lastIdx = content.lastIndexOf(anchorSnippet);
    // Degrade when the anchor is ABSENT (idx === -1) OR AMBIGUOUS (more than one
    // occurrence — idx !== lastIdx): we can't know which one the cursor sat after,
    // so appending is safer than inserting at the wrong spot (plan D1). Emit a stable
    // CODE (not UI copy); the UI layer (applyNoteEdit) translates it.
    if (idx === -1 || idx !== lastIdx) {
        return ok({
            content: spliceText(content, trailingSectionsOffset(content), text, block),
            info: 'degraded-append',
        });
    }
    return ok({ content: spliceText(content, idx + anchorSnippet.length, text, block) });
}

/** A captured selection range, anchored by its surrounding text for re-location. */
export interface AnchoredSelection {
    before: string;
    selected: string;
    after: string;
}

/**
 * Replace a captured selection located by its `before`/`selected`/`after` anchors.
 * Re-locates in the current content (handles text shifting above — G-R3 G2). Returns
 * `err('range-invalid')` when the span can't be uniquely located (the surrounding
 * text changed) so the caller aborts rather than replacing the wrong span.
 */
export function replaceAnchoredSelectionText(content: string, sel: AnchoredSelection, replacement: string): Result<ApplyOutcome> {
    const needle = sel.before + sel.selected + sel.after;
    const first = content.indexOf(needle);
    if (first === -1) {
        return err('range-invalid');
    }
    if (content.indexOf(needle, first + 1) !== -1) {
        // Ambiguous — more than one match. Refuse rather than guess.
        return err('range-invalid');
    }
    const selStart = first + sel.before.length;
    const selEnd = selStart + sel.selected.length;
    return ok({ content: content.slice(0, selStart) + replacement + content.slice(selEnd) });
}

/**
 * Fluent builder composing an ordered set of pure body transforms into a single
 * `recompute(current) => Result<ApplyOutcome>` for an additive `composite` edit.
 * Each step runs against the running content; the first step that errors aborts
 * the whole composite (atomic — all-or-nothing).
 */
export class NoteMutation {
    private readonly steps: Array<(content: string) => Result<ApplyOutcome>> = [];

    /** Strip processed source links/embeds from the body. */
    cleanupSources(urls: string[], vaultPaths: string[] = []): this {
        this.steps.push((c) => ok({ content: cleanupSourcesText(c, urls, vaultPaths) }));
        return this;
    }

    /** Append a section before the trailing structural sections (or at end), standing alone: the note may end without a line break. */
    appendSection(section: string): this {
        this.steps.push((c) => ok({ content: spliceText(c, trailingSectionsOffset(c), section, true) }));
        return this;
    }

    /** Append raw text to the very end of the body (after trimming trailing whitespace). */
    appendToEnd(text: string): this {
        this.steps.push((c) => ok({ content: c.trimEnd() + '\n' + text }));
        return this;
    }

    /** Insert a standalone block after a content anchor, degrading to append on anchor loss. */
    insertBlockAtAnchor(anchorSnippet: string, text: string): this {
        this.steps.push((c) => insertAtAnchorText(c, anchorSnippet, text, { block: true }));
        return this;
    }

    /**
     * Insert a standalone block at the cursor: exactly there while the note is as it was captured, else after the cursor's anchor.
     * With `overSelection` it takes the place of what was selected, when that is still found.
     */
    insertBlock(snap: EditSnapshot, text: string, { overSelection = false }: { overSelection?: boolean } = {}): this {
        this.steps.push((c) => insertBlockText(c, snap, text, overSelection));
        return this;
    }

    /** Replace the lines that find() points at; when it finds none, insert the text at the cursor. */
    replaceLines(find: (content: string) => { startLine: number; endLine: number } | null, snap: EditSnapshot, text: string): this {
        this.steps.push((c) => {
            const at = find(c);
            if (!at) return insertBlockText(c, snap, text, false);
            const lines = c.split('\n');
            return ok({ content: [...lines.slice(0, at.startLine), text, ...lines.slice(at.endLine + 1)].join('\n') });
        });
        return this;
    }

    /** Replace the text of the note, keeping its properties and trailing sections. Aborts when that text is no longer the one asked about. */
    replaceBody(askedBody: string, next: string): this {
        this.steps.push((c) => {
            const head = frontmatterText(c);
            if (stripTrailingSections(c.slice(head.length)) !== askedBody) return err('baseline-changed');
            return ok({ content: replaceMainContentText(c, (head && !head.endsWith('\n') ? head + '\n' : head) + next) });
        });
        return this;
    }

    /** Replace everything above the trailing sections. Aborts when that is no longer what was asked about. */
    replaceMain(askedMain: string, next: string): this {
        this.steps.push((c) => (mainContentText(c) === askedMain ? ok({ content: replaceMainContentText(c, next) }) : err('baseline-changed')));
        return this;
    }

    /** Put back a whole note, only while it is exactly as it was left. */
    swapWhole(left: string, back: string): this {
        this.steps.push((c) => (c === left ? ok({ content: back }) : err('baseline-changed')));
        return this;
    }

    /** Add a source to the Pending section. */
    addPending(source: PendingSource): this {
        this.steps.push((c) => ok({ content: addPendingText(c, source) }));
        return this;
    }

    /** Change a part of the Pending section; aborts when it is no longer there as it was. */
    swapPending(asked: string, next: string): this {
        this.steps.push((c) => { const content = swapPendingText(c, asked, next); return content === null ? err('baseline-changed') : ok({ content }); });
        return this;
    }

    /** Take what was used out of the Pending section and list its sources. What was added there meanwhile stays. */
    settlePending(used: string, sources: SourceReference[]): this {
        this.steps.push((c) => {
            let content = swapPendingText(c, used, '') ?? withoutEntries(c, used);
            for (const s of sources) if (!namesLink(sectionText(content, REFERENCES_HEADER), s)) content = addReferenceText(content, s);
            return ok({ content });
        });
        return this;
    }

    /** Replace a captured selection (re-located by its anchors); aborts on ambiguity. */
    replaceSelection(sel: AnchoredSelection, replacement: string): this {
        this.steps.push((c) => replaceAnchoredSelectionText(c, sel, replacement));
        return this;
    }

    /** Add a formatted source reference to the References section. */
    addReference(ref: SourceReference): this {
        this.steps.push((c) => ok({ content: addReferenceText(c, ref) }));
        return this;
    }

    /** Ensure standard note structure when enabled in settings. */
    ensureStructure(enabled: boolean): this {
        this.steps.push((c) => ok({ content: ensureStructureText(c, enabled) }));
        return this;
    }

    /** Run an arbitrary pure transform (escape hatch for bespoke composition). */
    transform(fn: (content: string) => string): this {
        this.steps.push((c) => ok({ content: fn(c) }));
        return this;
    }

    /** Build the composite recompute. Carries forward the LAST advisory `info`. */
    build(): (current: string) => Result<ApplyOutcome> {
        const steps = this.steps;
        return (current: string): Result<ApplyOutcome> => {
            let content = current;
            let info: string | undefined;
            for (const step of steps) {
                const res = step(content);
                if (!res.ok) return res;
                content = res.value.content;
                if (res.value.info) info = res.value.info;
            }
            return ok({ content, info });
        };
    }
}
