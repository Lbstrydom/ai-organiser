/** A button in the header of open notes: drawn where it is wanted, taken away where it is not, or no longer. */
import { MarkdownView, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';

export interface HeaderAction {
    icon: string;
    title: string;
    wants(file: TFile | null): boolean;
    run(view: MarkdownView): void;
    /** What it goes by is in the note itself, so a changed note is looked at again */
    byContent?: boolean;
}

export function addHeaderAction(plugin: AIOrganiserPlugin, a: HeaderAction): void {
    const { workspace, metadataCache } = plugin.app;
    const drawn = new Map<MarkdownView, HTMLElement>();
    const look = (): void => {
        const views = workspace.getLeavesOfType('markdown').flatMap((l) => (l.view instanceof MarkdownView && a.wants(l.view.file) ? [l.view] : []));
        for (const [view, el] of drawn) if (!views.includes(view)) { el.remove(); drawn.delete(view); }
        for (const view of views) if (!drawn.has(view)) drawn.set(view, view.addAction(a.icon, a.title, () => a.run(view)));
    };
    plugin.registerEvent(workspace.on('layout-change', look));
    if (a.byContent) {
        let timer: number | null = null;
        const soon = (): void => { timer ??= window.setTimeout(() => { timer = null; look(); }, 300); };
        plugin.register(() => { if (timer !== null) window.clearTimeout(timer); });
        plugin.registerEvent(workspace.on('file-open', soon));
        plugin.registerEvent(metadataCache.on('changed', soon));
    }
    plugin.register(() => { for (const el of drawn.values()) el.remove(); });
    workspace.onLayoutReady(look);
}
