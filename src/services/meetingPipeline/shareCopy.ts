/**
 * The shared version of a meeting on the clipboard (pure): rich text for a Teams message or an Outlook mail, and the same lines as plain
 * text. Every word is escaped, never read as markup. Only simple tags, because both programs drop or change the rest.
 */
import type { Block, DocumentAction, MeetingDocument, Run } from './meetingDocument';
import { actionGroups, actionRuns, personRuns, sectionTitle, type ShareLabels } from './shareVersion';
import { escapeHtml } from './teamCopy';

export interface ShareCopy { html: string; plain: string }

function htmlRuns(runs: readonly Run[]): string {
    return runs.map((r) => {
        let x = escapeHtml(r.text);
        if (r.strike) x = `<s>${x}</s>`;
        if (r.italic) x = `<em>${x}</em>`;
        if (r.bold) x = `<strong>${x}</strong>`;
        return r.newLine ? `<br>${x}` : x;
    }).join('');
}
const plainRuns = (runs: readonly Run[], indent: string): string => runs.map((r) => (r.newLine ? `\n${indent}${r.text}` : r.text)).join('');

type Item = Extract<Block, { type: 'item' }>;

/** A run of list lines as nested lists. A deeper line sits inside the one above it; another list at the same level is a list of its own. */
function htmlList(items: readonly Item[]): string {
    let html = '';
    for (let i = 0; i < items.length;) {
        const { level, list, ordered } = items[i];
        let inner = '';
        const from = items[i].start;
        while (i < items.length && items[i].level === level && items[i].list === list) {
            let j = i + 1;
            while (j < items.length && items[j].level > level) j++;
            inner += `<li>${htmlRuns(items[i].runs)}${htmlList(items.slice(i + 1, j))}</li>`;
            i = j;
        }
        // A list that starts inside a removed one begins deeper than its neighbours: each stretch of one list stands by itself
        html += ordered ? `<ol${from === 1 ? '' : ` start="${from}"`}>${inner}</ol>` : `<ul>${inner}</ul>`;
    }
    return html;
}

function plainList(items: readonly Item[]): string[] {
    const count = new Map<number, number>();
    return items.map((it) => {
        const n = count.get(it.list) ?? it.start;
        count.set(it.list, n + 1);
        const indent = '  '.repeat(it.level);
        const mark = it.ordered ? `${n}. ` : '- ';
        return `${indent}${mark}${plainRuns(it.runs, `${indent}${' '.repeat(mark.length)}`)}`;
    });
}

/** Paragraphs of text with an empty line between what does not belong together */
class Writer {
    readonly html: string[] = [];
    readonly plain: string[] = [];
    gap(): void { if (this.plain.length > 0 && this.plain[this.plain.length - 1] !== '') this.plain.push(''); }
    heading(tag: 'h2' | 'h3' | 'p', runs: readonly Run[]): void {
        this.gap();
        const text = htmlRuns(runs.map((r) => ({ ...r, bold: false })));
        this.html.push(tag === 'p' ? `<p><strong>${text}</strong></p>` : `<${tag}>${text}</${tag}>`);
        this.plain.push(plainRuns(runs, ''));
    }
    blocks(blocks: readonly Block[]): void {
        for (let i = 0; i < blocks.length; i++) {
            const b = blocks[i];
            switch (b.type) {
                case 'heading': this.heading('p', b.runs); break;
                case 'paragraph': this.html.push(`<p>${b.quote ? `<em>${htmlRuns(b.runs)}</em>` : htmlRuns(b.runs)}</p>`); this.plain.push(plainRuns(b.runs, '')); break;
                case 'code': this.html.push(`<p>${b.lines.map(escapeHtml).join('<br>')}</p>`); this.plain.push(...b.lines); break;
                case 'box':
                    if (b.title.length > 0) this.heading('p', b.title);
                    this.blocks(b.blocks);
                    this.gap();
                    break;
                case 'table':
                    this.html.push(`<table>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${htmlRuns(c)}</td>`).join('')}</tr>`).join('')}</table>`);
                    this.plain.push(...b.rows.map((r) => r.map((c) => plainRuns(c, '')).join(' | ')));
                    break;
                case 'item': {
                    let j = i;
                    const items: Item[] = [];
                    for (; j < blocks.length; j++) { const x = blocks[j]; if (x.type !== 'item') break; items.push(x); }
                    this.html.push(htmlList(items));
                    this.plain.push(...plainList(items));
                    i = j - 1;
                    break;
                }
            }
        }
    }
    actions(actions: readonly DocumentAction[], people: boolean, labels: ShareLabels): void {
        for (const g of people ? actionGroups(actions) : [{ owner: null, away: false, actions }]) {
            if (people) this.heading('p', personRuns(g, labels));
            const lines = g.actions.map((a) => actionRuns(a, labels));
            this.html.push(`<ul>${lines.map((r) => `<li>${htmlRuns(r)}</li>`).join('')}</ul>`);
            this.plain.push(...lines.map((r) => `- ${plainRuns(r, '  ')}`));
        }
    }
    done(): ShareCopy { return { html: this.html.join(''), plain: this.plain.join('\n').trim() }; }
}

/** The document as it stands: title, day and every section. `doc` is what the person left in (`selected`). */
export function buildShareCopy(doc: MeetingDocument, labels: ShareLabels): ShareCopy {
    const w = new Writer();
    w.heading('h2', [{ text: doc.title }]);
    if (doc.date) { const day = labels.formatDate(doc.date, 'long'); w.html.push(`<p>${escapeHtml(day)}</p>`); w.plain.push(day); }
    for (const s of doc.sections) {
        w.heading('h3', [{ text: sectionTitle(doc, s.id, labels.sections) }]);
        if (s.id === 'actions') w.actions(s.actions, doc.kind === 'meeting', labels);
        else w.blocks(s.blocks);
    }
    return w.done();
}

/** The actions alone, by person */
export function buildActionsCopy(doc: MeetingDocument, labels: ShareLabels): ShareCopy {
    const w = new Writer();
    for (const s of doc.sections) if (s.id === 'actions') w.actions(s.actions, doc.kind === 'meeting', labels);
    return w.done();
}
