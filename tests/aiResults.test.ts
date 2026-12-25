// @vitest-environment happy-dom
/** The result of a test stands beside the row that was changed, on the real settings page. */
import { beforeEach, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => vi.fn());
vi.mock('../src/services/vector/hashUtils', async (orig) => (await import('./helpers/plainHash')).plainHash(await orig<object>()));
vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: http,
}));

import { en } from '../src/i18n/en';
import { drawResults, lineText, sentText } from '../src/ui/settings/aiResults';
import { AI_JOBS } from '../src/services/aiJobs';
import { lookAtAi } from '../src/services/aiLines';
import { AIOrganiserSettingTab } from '../src/ui/settings/AIOrganiserSettingTab';
import { good, reply, type Sent } from './helpers/aiServer';
import { keyOf, started } from './helpers/aiPerson';
import { flushRender, recordedSettings, setupSettingsDom } from './helpers/settingsHarness';

const t = en.yourAi;
const nameOf = (el: Element): string => (el.querySelector('.setting-item-name')?.firstChild?.textContent ?? '').trim();

beforeEach(() => {
    setupSettingsDom();
    recordedSettings.length = 0;
    Object.assign(HTMLElement.prototype, { scrollIntoView: () => undefined });
    document.body.replaceChildren();
    http.mockReset();
    http.mockImplementation(async (req: Sent & { throw?: boolean }) => reply(good(req), req));
});

it('a key that was entered: its test stands under that row, stays through a redraw, and goes with the page', async () => {
    const plugin = await started({ settings: { cloudServiceType: 'claude', embeddingProvider: 'openai', featureFlags: { 'semantic-search': true, minutes: true } as never }, secrets: keyOf('claude') });
    plugin.saveSettings = async () => { plugin.aiRetest.changed(); };
    const tab = new AIOrganiserSettingTab({} as never, plugin);
    tab.containerEl = document.body.appendChild(document.createElement('div'));
    tab.showPage('your-ai');
    await tab.render();
    await flushRender();
    // The field in which the key for YouTube is entered, not in the lines of "Your AI" itself.
    const field = recordedSettings.find((s) => s.el.isConnected && !s.el.closest('[data-section-id="your-ai"]') && s.name === 'Gemini API key' && s.el.querySelector('input[type="password"]'));
    if (!field) throw new Error(`no key field in: ${recordedSettings.map((s) => s.name).join(' | ')}`);
    const input = field.el.querySelector('input[type="password"]') as HTMLInputElement;
    const row = nameOf(field.el);
    // What is set up is tested by itself; it says so in its own lines, not beside a row.
    await vi.waitFor(() => { expect(http).toHaveBeenCalled(); expect(plugin.aiRetest.now).toBeNull(); });
    expect(tab.containerEl.querySelector('.ai-organiser-tested')).toBeNull();
    for (const control of field.controls) if (control.kind === 'text') control.value = 'sk-new';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('blur'));
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    const block = (): HTMLElement | null => tab.containerEl.querySelector('.ai-organiser-tested');
    await vi.waitFor(() => expect(block()?.textContent).toContain(t.tested), { timeout: 4000 });
    expect(block()?.textContent).toContain(t.workedToday);
    expect(block()?.getAttribute('role')).toBe('status');
    expect(nameOf(block()?.previousElementSibling as Element)).toBe(row);
    await tab.render();
    await vi.waitFor(() => expect(block()?.textContent).toContain(t.workedToday));
    expect(nameOf(block()?.previousElementSibling as Element)).toContain(row); // now "Replace …"
    tab.showPage('reading');
    await tab.render();
    expect(block()).toBeNull();
    tab.hide();
});

it('while it is asked, each line says so', async () => {
    const plugin = await started({ secrets: keyOf('openai') });
    const place = document.body.appendChild(document.createElement('div'));
    await drawResults(plugin, place, { jobs: ['recordings', 'text'], changed: ['recordings'], waiting: new Set(['recordings']) });
    expect(place.textContent).toBe(`${t.testing}${en.aiJobs.names.recordings}: ${t.checking}`);
});

it('every job says what its test sends, and every reason for "no result" has its words', async () => {
    for (const job of AI_JOBS) expect(sentText(t, [job])).toBe(t.sends[job]);
    expect(sentText(t, ['text', 'search', 'pictures', 'recordings'])).toBe(`${t.sends.text}, ${t.sends.pictures} ${t.sends.and} ${t.sends.recordings}`);
    const plugin = await started({ secrets: keyOf('openai') });
    const [line] = (await lookAtAi(plugin))?.lines ?? [];
    const texts = (['busy', 'no-connection', 'no-video', 'test-refused', 'loading', 'stopped'] as const).map((unclear) => lineText(en, { ...line, state: 'no-answer', unclear }, false));
    expect(new Set(texts).size).toBe(6);
    const codes = ['ai-busy', 'ai-no-connection', 'ai-test-no-video', 'ai-test-refused', 'ai-test-loading', 'ai-test-stopped'] as const;
    texts.forEach((text, i) => expect(text).toContain(en.guidance[codes[i]].message));
});
