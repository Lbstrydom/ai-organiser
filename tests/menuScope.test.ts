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

/** Work a command left running: the modules it imports on demand, then what it does with them. */
async function settled(): Promise<void> {
    for (let round = 0; round < 3; round++) {
        await vi.dynamicImportSettled();
        for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 1));
    }
}

async function run(id: string): Promise<{ reads: string[]; stopped: string | null }> {
    const { seen, commands } = setup();
    const command = commands.get(id);
    if (!command?.callback && !command?.checkCallback) throw new Error(`${id} is not registered as a plain command`);
    let stopped: string | null = null;
    seen.length = 0; // what registration itself asked for is not the command's doing
    try { await (command.callback ? command.callback() : command.checkCallback!(false)); } catch (e) { stopped = String(e); }
    await settled();
    return { reads: [...new Set(seen)], stopped };
}
const reads = async (id: string): Promise<string[]> => (await run(id)).reads;

describe('global actions never read the open note', () => {
    const ignore = (): void => {};
    beforeAll(() => { process.on('unhandledRejection', ignore); vi.spyOn(console, 'error').mockImplementation(ignore); });
    afterAll(() => { process.off('unhandledRejection', ignore); vi.restoreAllMocks(); });
    const globals = ACTIONS.filter((d) => d.menu && d.menu !== 'search-only' && d.menu.scope === 'global').map((d) => d.id);

    it('the harness notices a command that does (positive control)', async () => {
        for (const id of ['chat-with-ai', 'research-web', 'create-ai-context-pack']) expect(await reads(id), id).not.toEqual([]);
    }, 60000);
    it('it also waits for work a command does not return (positive control)', async () => {
        let late = false;
        void import('../src/ui/modals/CommandPickerModal').then(() => new Promise((r) => setTimeout(r, 2))).then(() => { late = true; });
        await settled();
        expect(late).toBe(true);
    });
    it('there are such actions, and the exceptions are among them', () => {
        expect(globals.length).toBeGreaterThan(15);
        for (const id of Object.keys(MAY_LOOK)) expect(globals).toContain(id);
    });
    it.each(globals.filter((id) => !(id in MAY_LOOK)))('%s', async (id) => {
        // It must also get to the end: a command that stops early proves nothing.
        expect(await run(id)).toEqual({ reads: [], stopped: null });
    }, 60000);
});
