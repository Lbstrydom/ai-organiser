/** A row chosen in the file list of a phone or tablet that shows a page: the list goes away, so that the page is seen. */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { Platform } from 'obsidian';
import { openWaitingPage } from '../src/commands/processCommands';

const device = Platform as { isMobile: boolean };
const world = (list: object = {}) => {
    const collapse = vi.fn(), setViewState = vi.fn(async () => undefined);
    openWaitingPage({ app: { workspace: { leftSplit: { collapse, ...list }, getLeavesOfType: () => [], getLeaf: () => ({ setViewState }) } } } as never);
    expect(setViewState).toHaveBeenCalledTimes(1);
    return collapse.mock.calls.length;
};
afterEach(() => { device.isMobile = false; });

describe('openWaitingPage', () => {
    it('puts the file list away on a phone or tablet, unless it is pinned or closed', () => {
        expect(world()).toBe(0);
        device.isMobile = true;
        expect([world(), world({ isPinned: true }), world({ collapsed: true })]).toEqual([1, 0, 0]);
    });
});
