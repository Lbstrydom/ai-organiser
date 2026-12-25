/** "What's waiting" from the file list of a phone: the list goes away, so that the page is seen. */
import { describe, it, expect, vi } from 'vitest';
import { Platform } from 'obsidian';
import { openWaitingPage } from '../src/commands/processCommands';

const world = () => {
    const collapse = vi.fn(), setViewState = vi.fn(async () => undefined);
    openWaitingPage({ app: { workspace: { leftSplit: { collapse }, getLeavesOfType: () => [], getLeaf: () => ({ setViewState }) } } } as never);
    return { collapse, setViewState };
};
describe('openWaitingPage', () => {
    it('closes the file list on a phone only', () => {
        const device = Platform as { isPhone?: boolean };
        device.isPhone = true;
        const on = world();
        expect([on.collapse, on.setViewState].map((f) => f.mock.calls.length)).toEqual([1, 1]);
        delete device.isPhone;
        const off = world();
        expect([off.collapse, off.setViewState].map((f) => f.mock.calls.length)).toEqual([0, 1]);
    });
});
