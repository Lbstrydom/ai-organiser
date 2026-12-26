/**
 * NoteMutation — pure, composable string transforms for the note-edit write seam.
 *
 * Every method here is a PURE function of note content → note content. No editor,
 * no vault, no Obsidian mutation. This is the single place the command layer composes
 * a note edit; `NoteWritePort` turns the resulting candidate into a minimal targeted
 * write. Keeping the composition pure makes it trivially testable (no editor mocks)
 * and is the SSOT for "what the note becomes" (D3).
 *
 * Where the note's own sections are is decided in `keptSection.ts` only; how a source is written there in `noteStructure.ts`.
 */

import { Result, ok, err } from '../../core/result';
import { standaloneBlock } from '../../utils/blockInsert';
import { addressSource, formatPendingContent, formatSourceReference, sourcesOfEntry, stripTrailingSections, type PendingSource, type SourceReference } from '../../utils/noteStructure';
import { addBelow, dropEmptyOwn, entriesOf, mainEnd, putInto, sectionText, takeOut, withNextStep } from '../../utils/keptSection';
import { findAppendSectionOffset } from '../../utils/editorUtils';
import { removeProcessedSources } from '../../utils/sourceDetection';
import type { ApplyOutcome } from './noteWritePort';
import type { EditSnapshot } from './applyNoteEdit';

/**
 * Remove processed source URLs / vault paths from the body. Pure delegate to the
 * existing `removeProcessedSources`. No-op when nothing matches.
 */
export function cleanupSourcesText(content: string, urls: string[], vaultPaths: string[] = []): string {
    if (urls.length === 0 && vaultPaths.length === 0) return content;
    return removeProcessedSources(content, urls, vaultPaths);
}

/** Insert a formatted source reference at the top of the References section, made when it is not there. */
export const addReferenceText = (content: string, ref: SourceReference): string => putInto(content, 'references', formatSourceReference(ref));

/** Replace the main content while preserving the trailing References / kept sections, in whichever order they stand. */
export function replaceMainContentText(content: string, newMain: string): string {
    const end = mainEnd(content);
    if (!end) return newMain;
    const kept = content.slice(end.at);
    // Text right above a divider is a heading in Markdown
    return `${newMain.trimEnd()}\n${/^\s*---/.test(kept) ? '\n' : ''}${kept}`;
}

/** The note above its References / kept sections, without the dividers. */
export function mainContentText(content: string): string {
    const end = mainEnd(content);
    return (end ? content.slice(0, end.at) : content).trim();
}

/** What is kept for later in the note, without the heading; '' when there is nothing. */
export const pendingText = (content: string): string => sectionText(content, 'kept');

/** The frontmatter block with its last line end, or ''. */
export function frontmatterText(content: string): string {
    return /^---\r?\n[\s\S]*?\n---(?:\r?\n|$)/.exec(content)?.[0] ?? '';
}

/** Whether a text names this source: the whole address, not one that only starts the same. */
function namesLink(text: string, s: SourceReference): boolean {
    if (s.isInternal) return text.includes(`[[${s.link}]]`);
    return text.split(s.link).slice(1).some((after) => !/^[^\s)\]>"|]/.test(after));
}

/** Keep a thing for later, above what is kept already. The section is made when it is not there. */
export const addPendingText = (content: string, source: PendingSource): string => putInto(content, 'kept', formatPendingContent(source));

/** Keep addresses for later, in their order; one that is kept already is not added again. */
export function addAddresses(content: string, urls: readonly string[]): string {
    const kept = new Set(entriesOf(content).flatMap((e) => sourcesOfEntry(e).map((s) => s.link)));
    return [...new Set(urls)].filter((u) => !kept.has(u)).reverse().reduce((text, url) => addPendingText(text, addressSource(url)), content);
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
 * "Kept for later"), or at end of document. Mirrors the multi-source translate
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

    /** Keep a thing for later. */
    addPending(source: PendingSource): this {
        this.steps.push((c) => ok({ content: addPendingText(c, source) }));
        return this;
    }

    /** Take what was used out of the kept things, each found by its own text, and list its sources. What was added or changed there meanwhile stays. */
    settlePending(used: readonly string[], sources: readonly SourceReference[]): this {
        this.steps.push((c) => {
            let content = takeOut(c, used).text;
            for (const s of sources) if (!namesLink(sectionText(content, 'references'), s)) content = addReferenceText(content, s);
            return ok({ content });
        });
        return this;
    }

    /** Put texts between the person's blocks, each below the block with its words. Refused when one of the places is not there any more. */
    addBelow(additions: readonly { readonly after: string | null; readonly text: string }[]): this {
        this.steps.push((c) => { const r = addBelow(c, additions); return r.ok ? ok({ content: r.value }) : r; });
        return this;
    }

    /** Write the next step at the top. Refused when another one stands there than the one the person was shown. */
    nextStep(words: string, shown: string | null): this {
        this.steps.push((c) => { const r = withNextStep(c, words, shown); return r.ok ? ok({ content: r.value }) : r; });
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

    /** Last step of a write: a References or kept heading that the plugin wrote and that has nothing under it goes. */
    tidyHeadings(): this {
        this.steps.push((c) => ok({ content: dropEmptyOwn(c) }));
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
