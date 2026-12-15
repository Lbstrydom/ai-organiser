/**
 * The registry says an action is `global` when it never reads the open note, and the right-click
 * menu offers it on any target because of that. Here every such command really runs against a
 * workspace that records who asks for the open note, until its promises have settled.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { ACTIONS } from '../src/core/actionRegistry';
import { REGISTER_BY_FEATURE } from '../src/commands/index';
import { registerProcessCommands } from '../src/commands/processCommands';
import { FEATURE_REGISTRY } from '../src/core/features';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';

/** These may look, because what they do with it is shown to the person before anything happens. */
const MAY_LOOK: Record<string, string> = {
    'record-audio': 'its window offers to insert into the open note, and shows that choice',
    'build-cluster-canvas': 'the folder of the open note is only proposed in a chooser',
};

const READS = new Set(['getActiveFile', 'activeEditor', 'getActiveViewOfType', 'getMostRecentLeaf', 'activeLeaf']);

function inert(): unknown {
    const fn = function () { return proxy; };
    const proxy: unknown = new Proxy(fn, {
        get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : key === 'then' ? undefined : key === Symbol.iterator ? () => [][Symbol.iterator]() : proxy),
        apply: () => proxy,
        construct: () => proxy as object,
    });
    return proxy;
}

interface Command { id: string; callback?: () => unknown; checkCallback?: (c: boolean) => unknown }

function setup() {
    const seen: string[] = [];
    const base = inert() as Record<string | symbol, unknown>;
    const workspace = new Proxy({}, { get: (_t, key) => {
        if (typeof key === 'string' && READS.has(key)) seen.push(key);
        return key === 'getActiveFile' || key === 'getActiveViewOfType' ? () => null : key === 'activeEditor' ? null : base[key];
    } });
    const app = new Proxy({}, { get: (_t, key) => (key === 'workspace' ? workspace : base[key]) });
    const settings = { ...DEFAULT_SETTINGS, featureFlags: Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, true])) };
    const commands = new Map<string, Command>();
    const own: Record<string | symbol, unknown> = { t: en, settings, app, addCommand: (c: Command) => { commands.set(c.id, c); return c; } };
    const plugin = new Proxy(own, { get: (t, key) => (key in t ? t[key] : base[key]) });
    for (const r of [...Object.values(REGISTER_BY_FEATURE).flat(), registerProcessCommands]) (r as (p: unknown) => void)(plugin);
    return { seen, commands };
}

async function reads(id: string): Promise<string[]> {
    const { seen, commands } = setup();
    const command = commands.get(id)!;
    seen.length = 0; // what registration itself asked for is not the command's doing
    try { await (command.callback ? command.callback() : command.checkCallback!(false)); } catch { /* the stand-ins are not real; only the reads matter */ }
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1));
    return [...new Set(seen)];
}

describe('global actions never read the open note', () => {
    const ignore = (): void => {};
    beforeAll(() => { process.on('unhandledRejection', ignore); vi.spyOn(console, 'error').mockImplementation(ignore); });
    afterAll(() => { process.off('unhandledRejection', ignore); vi.restoreAllMocks(); });
    const globals = ACTIONS.filter((d) => d.menu && d.menu !== 'search-only' && d.menu.scope === 'global').map((d) => d.id);

    it('the harness notices a command that does (positive control)', async () => {
        for (const id of ['chat-with-ai', 'research-web', 'create-ai-context-pack']) expect(await reads(id), id).not.toEqual([]);
    }, 60000);
    it('there are such actions, and the exceptions are among them', () => {
        expect(globals.length).toBeGreaterThan(15);
        for (const id of Object.keys(MAY_LOOK)) expect(globals).toContain(id);
    });
    it.each(globals.filter((id) => !(id in MAY_LOOK)))('%s', async (id) => {
        expect(await reads(id)).toEqual([]);
    }, 60000);
});
