/**
 * Creates the one plugin-scoped waiting store and subscribes it to everything that can change what waits (each source once, all
 * released on unload). The store exists only while a feature that feeds the page is on.
 */
import type AIOrganiserPlugin from '../../main';
import { registerWaitingStore } from '../../ui/views/processRefresh';
import { SETTLED_MS } from '../meetingPipeline/join/latePages';
import { canWriteOn } from '../sketch/sketchPage';
import { WaitingStore } from './waitingStore';
import { readWaiting } from './waitingSources';
import { processViewActive } from './processGate';

export function startWaitingStore(plugin: AIOrganiserPlugin): WaitingStore | null {
    if (!processViewActive(plugin.settings)) return null;
    const store = new WaitingStore({
        read: () => readWaiting(plugin),
        timers: { set: (fn, ms) => window.setTimeout(fn, ms), clear: (id) => window.clearTimeout(id) },
    });
    registerWaitingStore(plugin.app, store);
    plugin.register(() => { registerWaitingStore(plugin.app, null); store.dispose(); });
    // Recordings, processing and names: one subscription of the Plaud runtime.
    if (plugin.plaudImport) store.follow((cb) => plugin.plaudImport!.subscribe(cb));
    plugin.app.workspace.onLayoutReady(() => {
        const request = (): void => store.request();
        // A picture is offered only when it has lain about for a moment, and nothing else happens then
        let settled = 0;
        plugin.register(() => window.clearTimeout(settled));
        const again = (path: string): void => {
            if (!canWriteOn(path)) return;
            window.clearTimeout(settled);
            settled = window.setTimeout(request, SETTLED_MS + 5_000);
        };
        // Undecided actions, hand-back notes and the inbox: the metadata cache, and the vault's own file events.
        plugin.registerEvent(plugin.app.metadataCache.on('changed', request));
        plugin.registerEvent(plugin.app.metadataCache.on('resolved', request));
        plugin.registerEvent(plugin.app.vault.on('create', (file) => { request(); again(file.path); }));
        plugin.registerEvent(plugin.app.vault.on('modify', (file) => again(file.path)));
        plugin.registerEvent(plugin.app.vault.on('rename', request));
        plugin.registerEvent(plugin.app.vault.on('delete', request));
        // A computer that slept or a window that was hidden reads again when it is seen.
        plugin.registerDomEvent(activeDocument, 'visibilitychange', () => { if (activeDocument.visibilityState === 'visible') request(); });
        // The same for a window that was in the background: a set-aside note whose day came while it slept comes back now.
        plugin.registerDomEvent(window, 'focus', request);
        store.request();
    });
    return store;
}
