/**
 * What this computer itself remembers about the live packs it writes, outside the synced settings. A sync service can put an older
 * settings file in place while Obsidian is closed, and then nothing in memory can correct it. So the approvals given here, and the
 * last one ended for each project, are kept in local storage: an older file neither forgets a live pack nor turns one on again.
 */
import { isRecord } from '../../utils/typeGuards';
import { normaliseWorkspaces, type WorkspaceRecord } from './workspaceRecord';

export interface LiveMemory {
    /** Records whose live pack this computer writes */
    on: Record<string, WorkspaceRecord>;
    /** Per project, when the last approval that was ended here had been given */
    ended: Record<string, string>;
}

export interface LiveMemoryStore {
    load(): LiveMemory;
    save(memory: LiveMemory): void;
}

export function localStorageMemory(load: (key: string) => unknown, save: (key: string, value: unknown) => void, key = 'ai-organiser-live-packs'): LiveMemoryStore {
    return {
        load: () => {
            const raw = load(key);
            if (!isRecord(raw)) return { on: {}, ended: {} };
            const ended = Object.entries(isRecord(raw.ended) ? raw.ended : {}).filter((e): e is [string, string] => typeof e[1] === 'string' && !Number.isNaN(Date.parse(e[1])));
            return { on: normaliseWorkspaces(raw.on), ended: Object.fromEntries(ended) };
        },
        save: (memory) => save(key, memory),
    };
}

/** The memory after the settings changed here: a remembered live pack that is no longer in them was ended. */
export function rememberLive(memory: LiveMemory, now: Record<string, WorkspaceRecord>, thisDevice: string): LiveMemory {
    const on = Object.fromEntries(Object.entries(now).filter(([, r]) => r.live?.deviceId === thisDevice));
    const ended = { ...memory.ended };
    for (const [id, r] of Object.entries(memory.on)) if (r.live && !on[id]) ended[id] = r.live.approvedAt;
    return { on, ended };
}

/** Without the approvals of this computer that were already ended here: they come from an older settings file. */
export function dropEnded(records: Record<string, WorkspaceRecord>, ended: Record<string, string>, thisDevice: string): Record<string, WorkspaceRecord> {
    const out = { ...records };
    for (const [id, r] of Object.entries(records)) {
        if (!r.live || r.live.deviceId !== thisDevice || !ended[id] || Date.parse(r.live.approvedAt) > Date.parse(ended[id])) continue;
        out[id] = { ...r };
        delete out[id].live;
    }
    return out;
}
