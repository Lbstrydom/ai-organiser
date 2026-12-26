// @vitest-environment happy-dom
/** When the first window closes: the list of ticks comes once, with what was ticked in "Help me choose". */
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
type Seen = (summarised: boolean, wanted: ReadonlySet<string>) => void;
const actions = vi.hoisted(() => ({ seen: (() => undefined) as Seen }));
vi.mock('../src/ui/modals/FirstTimeModal', () => ({
    FirstTimeModal: class { constructor(_app: unknown, _plugin: unknown, given: { seen: Seen }) { actions.seen = given.seen; } open(): void { /* the test closes it */ } },
}));
import AIOrganiserPlugin from '../src/main';

const plugin = { app: {}, settings: { welcomeSeen: false, wantListSeen: false }, saveData: vi.fn(async () => undefined), openWantList: vi.fn(), openCommandPicker: vi.fn() };
// A failed settings write queues a timer: run it while there is still a window.
afterAll(() => new Promise<void>((done) => { setTimeout(done, 10); }));

beforeEach(() => {
    vi.clearAllMocks();
    plugin.settings = { welcomeSeen: false, wantListSeen: false };
    AIOrganiserPlugin.prototype.openWelcome.call(plugin as never);
});

it('after a summary, with or without ticks', () => {
    actions.seen(true, new Set());
    expect(plugin.openWantList).toHaveBeenCalledOnce();
    expect(plugin.settings).toEqual({ welcomeSeen: true, wantListSeen: true });
});
it('closed before a summary: what was ticked is not lost', () => {
    actions.seen(false, new Set(['newsletters']));
    expect(plugin.openWantList).toHaveBeenCalledWith(new Set(['newsletters']));
});
it('closed at once, with nothing ticked: no second window', () => {
    actions.seen(false, new Set());
    expect(plugin.openWantList).not.toHaveBeenCalled();
    expect(plugin.settings).toEqual({ welcomeSeen: true, wantListSeen: false });
});
it('not a second time, and never for somebody who used the plugin before', () => {
    plugin.settings.wantListSeen = true;
    actions.seen(true, new Set(['newsletters']));
    expect(plugin.openWantList).not.toHaveBeenCalled();
});
