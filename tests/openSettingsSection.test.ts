// @vitest-environment happy-dom
/** Opening the settings at one section ends at that section, also when the sections above it fill in later. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSettingsSection } from '../src/utils/noticeUtils';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function settings(tab: Record<string, unknown>): Parameters<typeof openSettingsSection>[0] {
    return { app: { setting: { open: vi.fn(), openTabById: vi.fn(), activeTab: tab } }, manifest: { id: 'x' } } as never;
}

it('puts the section in its place after the page is drawn, not before', async () => {
    const containerEl = document.createElement('div');
    const put = vi.fn();
    let drawn: () => void = () => undefined;
    const reveal = vi.fn();
    openSettingsSection(settings({ containerEl, revealSubSection: reveal, render: () => new Promise<void>((done) => { drawn = done; }) }), 'integrations', 'sub-google-tasks');
    expect(reveal).toHaveBeenCalledWith('integrations', 'sub-google-tasks');
    await vi.advanceTimersByTimeAsync(1000);
    expect(put).not.toHaveBeenCalled();
    const section = containerEl.appendChild(document.createElement('details'));
    section.dataset.sectionId = 'sub-google-tasks';
    section.scrollIntoView = put;
    drawn();
    await vi.advanceTimersByTimeAsync(1000);
    expect(put).toHaveBeenLastCalledWith({ block: 'start' });
});

it('a page that is closed or has no such section meanwhile is left alone', async () => {
    openSettingsSection(settings({ containerEl: document.createElement('div'), render: () => Promise.resolve() }), 'a', 'b');
    await expect(vi.advanceTimersByTimeAsync(1000)).resolves.not.toThrow();
});
