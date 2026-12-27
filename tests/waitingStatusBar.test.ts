// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';

const platform = vi.hoisted(() => ({ isMobile: false }));
vi.mock('obsidian', () => ({ Platform: platform, setIcon: vi.fn() }));

import { WaitingStatusBar, waitingStatus } from '../src/ui/components/WaitingStatusBar';
import { WaitingStore, type WaitingRead } from '../src/services/process/waitingStore';
import { buildSnapshot } from '../src/services/process/waitingModel';
import { getTranslations } from '../src/i18n';

const t = getTranslations('en').process;
const row = (group: 'meetings' | 'captures' | 'filing', n: number) => ({ group, items: Array.from({ length: n }, (_, i) => ({ sourceId: `${group}${i}`, group, title: 'x', actions: ['review' as const], route: { type: 'command' as const, id: 'x' } })) });
const extras = { newRecordings: 0, processing: 0, reading: 0, signedOut: false };

describe('the one "N waiting" item', () => {
    it('says the number, and the tooltip lists the parts', () => {
        const s = buildSnapshot(1, [row('meetings', 14), row('captures', 2), { group: 'recordings', items: [] }], { ...extras, newRecordings: 12 });
        const out = waitingStatus(s, t)!;
        expect(out.text).toBe('14 meetings · 12 recordings · +2');
        expect(out.tip).toContain('12 recordings');
        expect(out.tip).toContain('14 meetings');
        expect(out.tip).toContain('2 captures');
    });

    it('is hidden only when nothing waits, nothing failed and nothing is running', () => {
        expect(waitingStatus(buildSnapshot(1, [row('meetings', 0)], extras), t)).toBeNull();
        expect(waitingStatus(null, t)).toBeNull();
    });

    it('nothing counted but a part cannot be read: "Waiting list incomplete", never hidden', () => {
        const s = buildSnapshot(1, [{ group: 'captures', items: [], error: 'unknown' }], extras);
        expect(waitingStatus(s, t)!.text).toBe('Waiting list incomplete');
    });

    it('nothing counted while captures are being read: "Reading 2 captures"', () => {
        expect(waitingStatus(buildSnapshot(1, [row('captures', 0)], { ...extras, reading: 2 }), t)!.text).toBe('Reading 2 captures');
    });

    it('a count above zero still names a part that failed, in the tooltip', () => {
        const s = buildSnapshot(1, [row('meetings', 1), { group: 'captures', items: [], error: 'unknown' }], extras);
        const out = waitingStatus(s, t)!;
        expect(out.text).toBe('1 meeting');
        expect(out.tip).toContain(t.statusIncomplete);
    });
});

describe('the status item follows the store', () => {
    function mountBar(initial: WaitingRead) {
        const el = { hidden: true, text: '', addClass: vi.fn(), hide() { el.hidden = true; }, show() { el.hidden = false; }, setAttribute: vi.fn(), addEventListener: vi.fn(), remove: vi.fn(), empty() { el.text = ''; }, createSpan(o?: { text?: string }) { el.text += o?.text ?? ''; return {}; } };
        let reading = initial;
        let tick = 0;
        const store = new WaitingStore({ read: () => Promise.resolve(reading), timers: { set: (fn) => { fn(); return ++tick; }, clear: () => undefined } });
        const plugin = { t: getTranslations('en'), addStatusBarItem: () => el };
        const open = vi.fn();
        new WaitingStatusBar(plugin as never, store, open).mount();
        return { el, store, open, set: (r: WaitingRead) => { reading = r; } };
    }
    const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

    it('shows the store\'s number, never its own', async () => {
        const b = mountBar({ groups: [row('meetings', 3)], ...extras });
        b.store.request({ immediate: true });
        await flush();
        expect([b.el.hidden, b.el.text]).toEqual([false, '3 meetings']);
        b.set({ groups: [row('meetings', 0)], ...extras });
        b.store.request({ immediate: true });
        await flush();
        expect(b.el.hidden).toBe(true);
    });

    it('a click opens the page; a phone gets no item', async () => {
        const b = mountBar({ groups: [row('meetings', 1)], ...extras });
        const click = b.el.addEventListener.mock.calls.find(([k]: string[]) => k === 'click')![1] as () => void;
        click();
        expect(b.open).toHaveBeenCalledTimes(1);
        platform.isMobile = true;
        const add = vi.fn();
        new WaitingStatusBar({ t: getTranslations('en'), addStatusBarItem: add } as never, new WaitingStore({ read: () => Promise.resolve({ groups: [], ...extras }), timers: { set: () => 1, clear: () => undefined } }), () => undefined).mount();
        expect(add).not.toHaveBeenCalled();
        platform.isMobile = false;
    });
});

describe('what the counter names', () => {
    it('keeps the notes to file beside the meetings, however many other things wait', () => {
        const s = buildSnapshot(1, [row('meetings', 2), row('captures', 10), row('filing', 3)], { newRecordings: 0, processing: 0, reading: 0, signedOut: false });
        expect(waitingStatus(s, t)!.text).toBe('2 meetings · 3 notes · +10');
    });
});
