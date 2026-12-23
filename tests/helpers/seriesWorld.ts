/** An in-memory vault whose metadata cache follows the notes, for "Open from last time". Every name and matter in it is invented. */
import { readFrontmatterRecord } from '../../src/utils/frontmatterKeys';
import { World } from './raiseWorld';

export const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export interface NoteOf { id?: number; day?: string; people?: string[]; props?: string; decided?: string[]; open?: string[]; actions?: string[] }
/** A meeting note in levels, as the app writes one: `actions` are lines under their `###` owner headings. */
export function meetingNote(o: NoteOf): string {
    const part = (h: string, lines?: string[]): string => (lines && lines.length > 0 ? `${h}\n\n${lines.join('\n')}\n\n` : '');
    return `---\naio-meeting-id: ${uuid(o.id ?? 1)}\naio-note-type: meeting\naio-layout: levels\n${o.day ? `recorded: "${o.day}T09:00:00"\n` : ''}${o.people ? `aio-attendees:\n${o.people.map((p) => `  - "[[5 People/${p}]]"`).join('\n')}\n` : ''}${o.props ? `${o.props}\n` : ''}---\n\n${part('## Decided', o.decided?.map((d) => `- ${d}`))}${part('## Still open', o.open?.map((d) => `- ${d}`))}${part('## Actions', o.actions)}Kept by hand.\n`;
}

export class SeriesWorld extends World {
    ledger: unknown = null;
    metaReads = 0;
    handlers: Array<{ on: string; fn: (f?: unknown) => void }> = [];
    lag = false;
    private stale = new Map<string, string>();
    note(path: string, o: NoteOf): string { const text = meetingNote(o); this.add(path, text); return text; }
    /** The cache as it was: what is written from now on is not in it yet (an open editor saves later). */
    freeze(): void { this.lag = true; this.stale = new Map(this.disk); }
    changed(): void { for (const h of this.handlers) if (h.on === 'resolved') h.fn(); }
    make(over: Record<string, unknown> = {}) {
        const w = this;
        const p = this.plugin(over);
        const on = (name: string, fn: (f?: unknown) => void) => { const h = { on: name, fn }; w.handlers.push(h); return h; };
        Object.assign(p.app.vault, { on });
        Object.assign(p.app.metadataCache, { on, getFileCache: (f: { path: string }) => { w.metaReads++; return { frontmatter: readFrontmatterRecord((w.lag ? w.stale : w.disk).get(f.path) ?? '') ?? undefined }; } });
        return Object.assign(p, { register: () => undefined, registerEvent: () => undefined, loadData: async () => ({ 'meeting-actions': w.ledger }), plaudImport: null as unknown });
    }
}
