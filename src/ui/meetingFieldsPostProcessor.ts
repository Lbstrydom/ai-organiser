/**
 * Reading view of a meeting or voice note: the `[at:: 01:57]` and `[due:: 2026-12-18]` fields on an action line become small muted
 * labels instead of raw bracket text. Display only: the note's text is not touched and the parser still reads the fields as written.
 */
import type { MarkdownPostProcessorContext } from 'obsidian';

const FIELD = /\[(at|due):: ([^\]\n]+)\]/g;

export function isMeetingFrontmatter(fm: Record<string, unknown> | null | undefined): boolean {
    return fm?.['aio-note-type'] === 'meeting' || fm?.['aio-note-type'] === 'voice';
}

/** What a field reads as, in Reading view and in Live Preview. */
export function meetingFieldLabel(kind: string, value: string): string {
    if (kind !== 'due') return value;
    return value.trim() === 'needed' ? 'date needed' : `due ${value}`;
}

export function meetingFieldsPostProcessor(el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
    if (!isMeetingFrontmatter(ctx.frontmatter as Record<string, unknown> | null | undefined)) return;
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const hits: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        // Code and already-made labels are shown as written.
        if (/\[(?:at|due):: /.test(n.nodeValue ?? '') && !n.parentElement?.closest('code, pre, .ai-organiser-meeting-field')) hits.push(n as Text);
    }
    for (const node of hits) {
        const text = node.nodeValue ?? '';
        const frag = el.ownerDocument.createDocumentFragment();
        let last = 0;
        FIELD.lastIndex = 0;
        for (let m = FIELD.exec(text); m; m = FIELD.exec(text)) {
            if (m.index > last) frag.appendChild(el.ownerDocument.createTextNode(text.slice(last, m.index).replace(/\s+$/, ' ')));
            const span = el.ownerDocument.createElement('span');
            span.className = 'ai-organiser-meeting-field';
            span.textContent = meetingFieldLabel(m[1], m[2]);
            frag.appendChild(span);
            last = m.index + m[0].length;
        }
        if (last < text.length) frag.appendChild(el.ownerDocument.createTextNode(text.slice(last)));
        node.replaceWith(frag);
    }
}
