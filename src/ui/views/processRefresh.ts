/** Kept apart from the view so the commands and the review windows can ask for a refresh without importing the view. */
import type { App } from 'obsidian';
import type { WaitingStore } from '../../services/process/waitingStore';

export const PROCESS_VIEW_TYPE = 'ai-organiser-process';

interface Refreshable { refresh(): void }
const isRefreshable = (view: unknown): view is Refreshable => typeof view === 'object' && view !== null && typeof (view as Refreshable).refresh === 'function';

const stores = new WeakMap<App, WaitingStore>();

/** The waiting store of this app, so a review or a send can ask for a read without knowing the plugin. */
export function registerWaitingStore(app: App, store: WaitingStore | null): void {
    if (store) stores.set(app, store); else stores.delete(app);
}

/** Ask for a read now (a review or a send just changed what the page lists). The store tells the page and the status item alike. */
export function refreshProcessViews(app: App): void {
    const store = stores.get(app);
    if (store) { store.request({ immediate: true }); return; }
    for (const leaf of app.workspace.getLeavesOfType(PROCESS_VIEW_TYPE)) if (isRefreshable(leaf.view)) leaf.view.refresh();
}
