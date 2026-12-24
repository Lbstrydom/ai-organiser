// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { err, ok } from '../src/core/result';
import { en } from '../src/i18n/en';
import { leftOutOffer } from '../src/services/meetingPipeline/leftOutActions';
import type { LeftOutItem, ShownItem } from '../src/services/meetingPipeline/leftOut';
import { LeftOutSection } from '../src/ui/modals/leftOutSection';
import { installObsidianDomShims } from './helpers/obsidianDom';

installObsidianDomShims();

const item = (id: string, text: string): LeftOutItem => ({ id, kind: 'action', text, person: 'Ben', lines: [`- [ ] ${text} [due:: 2026-12-20]`], due: '2026-12-20', state: 'offered' });
const NOTE = '---\naio-meeting-id: m1\n---\n## Actions\n\n### Anna\n- [ ] Buy candles ^aio-candle\n\n<!-- aio:meeting-minutes -->\n<!-- /aio:meeting-minutes -->\n';

function world(fail = false) {
    let note = NOTE;
    let stored: LeftOutItem[] = [item('aio-one111', 'Book the player'), item('aio-two222', 'Order the cake')];
    const offer = leftOutOffer({
        editNote: async (_p, _b, recompute) => { if (fail) return err('plaud-process-note-changed'); const r = recompute(note); if (!r.ok) return r; note = r.value; return ok(undefined); },
        guarded: async (_m, _c, body) => body(async () => ok([])),
        meeting: () => ({ meetingId: 'm1', transcriptPath: 't.md', day: '' }),
        myNames: () => ['Anna'],
    }, {
        // The only reader: the file of an open note lags, so it is never asked
        readLive: async () => ok(note),
        leftOut: async (_m, text) => ok(stored.filter((i) => i.state === 'offered' && !text.includes(i.text)) as ShownItem[]),
        settleLeftOut: async (_m, ids, state) => { stored = stored.map((i) => (ids.includes(i.id) ? { ...i, state } : i)); return ok(undefined); },
    }, 'M/garden.md');
    return { offer, note: () => note, stored: () => stored };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
async function open(w: ReturnType<typeof world>): Promise<{ el: HTMLElement; press: (name: string) => Promise<void> }> {
    const el = document.createElement('div');
    new LeftOutSection(el, { t: en } as never, w.offer);
    await settle();
    return { el, press: async (name) => { const b = Array.from(el.querySelectorAll('button')).find((x) => (x.getAttribute('aria-label') ?? x.textContent) === name)!; b.click(); await settle(); } };
}

describe('found but not added', () => {
    it('names each with owner and date, adds one, declines another', async () => {
        const w = world();
        const { el, press } = await open(w);
        expect(el.textContent).toContain('Found but not added (2)');
        expect(el.textContent).toContain('Ben · due 2026-12-20');
        expect(w.note()).toBe(NOTE);
        await press('Add: Book the player');
        expect(w.note()).toContain('Book the player');
        expect(w.note()).toContain('- [ ] Buy candles ^aio-candle');
        expect(el.textContent).toContain('Found but not added (1)');
        await press('Not needed: Order the cake');
        expect(el.textContent).toBe('');
        expect(w.stored().map((i) => i.state)).toEqual(['added', 'declined']);
    });

    it('adds all at once', async () => {
        const w = world();
        const { press } = await open(w);
        await press('Add all');
        expect(w.note()).toContain('Book the player');
        expect(w.note()).toContain('Order the cake');
    });

    it('a write that is refused says so and keeps the rows', async () => {
        const w = world(true);
        const { el, press } = await open(w);
        await press('Add all');
        expect(w.note()).toBe(NOTE);
        expect(el.querySelector('[role="alert"]')?.textContent).toContain('Nothing was changed');
        expect(el.textContent).toContain('Found but not added (2)');
    });
});
