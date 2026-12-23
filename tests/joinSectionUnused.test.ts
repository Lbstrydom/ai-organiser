/** The names window says which files of a meeting are not used yet, before the summary is made. */
// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const there = vi.hoisted(() => ({ files: [] as string[] }));
vi.mock('../src/services/meetingPipeline/join/meetingFiles', () => ({ filesNotUsed: async () => there.files }));
vi.mock('../src/services/meetingPipeline/join/placeholderAnswer', () => ({ shownPlaceholders: async () => ({ suggested: [], waiting: [] }), answerForMeeting: vi.fn() }));

import { en } from '../src/i18n/en';
import { JoinSection } from '../src/ui/components/JoinSection';
import { installObsidianDomShims } from './helpers/obsidianDom';

beforeEach(() => { installObsidianDomShims(); document.body.replaceChildren(); });
const plugin = { t: en, settings: {}, app: { vault: { getFileByPath: (path: string) => ({ path }), cachedRead: async () => '' } } } as never;

it('names files and handwritten pages, and opens the one window for them', async () => {
    there.files = ['In/a.png', 'In/b.pdf', 'Sk/sketch-1798060399040.png'];
    const use = vi.fn(); const redraw = vi.fn();
    const s = new JoinSection(plugin, redraw, vi.fn(), { notePath: 'M/a.md', use });
    await s.load('a');
    expect(redraw).toHaveBeenCalledTimes(1);
    s.draw(document.body, []);
    expect(document.body.textContent).toContain('Not used yet: 2 files and 1 handwritten page.');
    document.body.querySelector<HTMLButtonElement>('[data-ctl="use-files"]')!.click();
    expect(use).toHaveBeenCalledTimes(1);
});
it('says nothing without any, nor where nobody asked for it', async () => {
    there.files = [];
    const s = new JoinSection(plugin, vi.fn(), vi.fn(), { notePath: 'M/a.md', use: vi.fn() });
    await s.load('a'); s.draw(document.body, []);
    there.files = ['In/a.png'];
    const other = new JoinSection(plugin, vi.fn(), vi.fn());
    await other.load('a'); other.draw(document.body, []);
    expect(document.body.textContent).toBe('');
});
it('an older look that ends last does not bring back what is gone', async () => {
    const answers: Array<(v: string) => void> = [];
    const slow = { t: en, settings: {}, app: { vault: { getFileByPath: (path: string) => ({ path }), cachedRead: () => new Promise<string>((r) => { answers.push(r); }) } } } as never;
    const s = new JoinSection(slow, vi.fn(), vi.fn(), { notePath: 'M/a.md', use: vi.fn() });
    const settle = (): Promise<void> => new Promise((r) => { setTimeout(r, 5); });
    there.files = ['In/a.png'];
    const first = s.load('a'); await settle();
    const second = s.load('a'); await settle();
    there.files = [];
    answers[1](''); await second;
    there.files = ['In/a.png'];
    answers[0](''); await first;
    s.draw(document.body, []);
    expect(document.body.textContent).toBe('');
});
