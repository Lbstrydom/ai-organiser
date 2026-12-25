/** A recording stand-in for Obsidian's `Menu`, with or without submenus. */
export interface FakeItem { title: string; section?: string; icon?: string; click?: (evt?: unknown) => void; sub?: FakeMenu; label?: boolean }
export class FakeMenu {
    items: Array<FakeItem | 'separator'> = [];
    shownAt: unknown = null;
    constructor(private readonly submenus = true) {}
    addItem(cb: (item: unknown) => void): this {
        const it: FakeItem = { title: '' };
        const api: Record<string, unknown> = {
            setTitle: (t: string) => { it.title = t; return api; },
            setIcon: (i: string) => { it.icon = i; return api; },
            setSection: (s: string) => { it.section = s; return api; },
            setIsLabel: (on: boolean) => { it.label = on; return api; },
            onClick: (fn: (evt?: unknown) => void) => { it.click = fn; return api; },
        };
        if (this.submenus) api.setSubmenu = () => { it.sub = new FakeMenu(); return it.sub; };
        cb(api);
        this.items.push(it);
        return this;
    }
    addSeparator(): this { this.items.push('separator'); return this; }
    showAtPosition(p: unknown): void { this.shownAt = p; }
    showAtMouseEvent(e: unknown): void { this.shownAt = e; }
    /** Titles in order, a separator as a dash. */
    titles(): string[] { return this.items.map((i) => (i === 'separator' ? '—' : i.title)); }
    item(title: string): FakeItem {
        const found = this.items.find((i): i is FakeItem => i !== 'separator' && i.title === title);
        if (!found) throw new Error(`no item "${title}" in ${this.titles().join(', ')}`);
        return found;
    }
}
