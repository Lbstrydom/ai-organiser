// @vitest-environment happy-dom
/**
 * Cluster D audit r1: H11 (a scoped edit must not commit after Clear during its theme await)
 * and H12 (a version cannot be restored while a deck mutation holds the run lock).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/services/chat/refineDeckIrSelective', async (orig) => ({
    ...(await orig<typeof import('../src/services/chat/refineDeckIrSelective')>()),
    refineDeckIrSelective: vi.fn(),
}));

vi.mock('../src/services/chat/presentationHtmlService', async (orig) => ({
    ...(await orig<typeof import('../src/services/chat/presentationHtmlService')>()),
    buildHtmlFromDeckIr: vi.fn(() => ({ ok: true, value: '<div class="deck"><section class="slide"></section></div>' })),
}));

import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';
import { refineDeckIrSelective } from '../src/services/chat/refineDeckIrSelective';
import { coffeeDeckIr } from './fixtures/coffeeDeckIr';
import { en } from '../src/i18n/en';
import { resolveTheme } from '../src/services/export/exportTheme';

type Priv = {
    deck: Record<string, unknown> & { versions: unknown[]; versionIndex: number; pushVersion: (l: string) => void };
    run: { lock: () => unknown; unlock: (t?: unknown) => void; end: () => void; begin: (u: (m: string) => void, t: unknown) => AbortController; isLocked: () => boolean };
    themeResolver: { resolve: () => Promise<unknown> };
    commitDeckMutation: (o: unknown) => void;
    restoreVersion: (i: number) => void;
    runScopedEdit: (r: unknown, s: unknown, m: string, f: unknown) => Promise<{ finalContent: string }>;
    renderVersionNav: (c: HTMLElement) => void;
};

function makeHandler(): { h: PresentationModeHandler; p: Priv } {
    const h = new PresentationModeHandler();
    const p = h as unknown as Priv;
    Object.assign(p.deck, { html: '<deck>', deckIr: coffeeDeckIr, phase: 'preview-ready' });
    return { h, p };
}

describe('H12: restoreVersion is refused while a mutation holds the lock', () => {
    it('does not swap the deck while locked, and does when idle', () => {
        const { p } = makeHandler();
        p.deck.versions = [
            { html: '<v1>', deckIr: coffeeDeckIr, activeSlideIndex: 0, label: 'a' },
            { html: '<v2>', deckIr: coffeeDeckIr, activeSlideIndex: 0, label: 'b' },
        ];
        p.deck.versionIndex = 1;
        const token = p.run.lock();
        p.restoreVersion(0);
        expect(p.deck.html).toBe('<deck>');
        expect(p.deck.versionIndex).toBe(1);
        p.run.unlock(token);
        // Idle: the restore goes ahead (the canvas is not mounted, which restoreVersion tolerates).
        try { p.restoreVersion(0); } catch { /* canvas not mounted in this harness */ }
        expect(p.deck.html).toBe('<v1>');
    });

    it('the version buttons are disabled while locked', () => {
        const { p } = makeHandler();
        p.deck.versions = [{ html: 'a' }, { html: 'b' }, { html: 'c' }];
        p.deck.versionIndex = 1;
        const render = (): boolean[] => {
            const buttons: Array<{ disabled: boolean }> = [];
            const el = (): Record<string, unknown> => {
                const node: Record<string, unknown> = { disabled: false, addEventListener: () => undefined };
                node.createEl = (tag: string) => { const c = el(); if (tag === 'button') buttons.push(c as { disabled: boolean }); return c; };
                return node;
            };
            p.renderVersionNav(el() as unknown as HTMLElement);
            return buttons.map((b) => b.disabled);
        };
        expect(render()).toEqual([false, false]);
        const token = p.run.lock();
        expect(render()).toEqual([true, true]);
        p.run.unlock(token);
    });
});

describe('H11: a scoped edit re-checks ownership after the theme await', () => {
    it('a cancel that force-releases the run during theme resolution means no deck mutation is committed', async () => {
        const { p } = makeHandler();
        vi.mocked(refineDeckIrSelective).mockResolvedValue({ ok: true, value: coffeeDeckIr } as never);
        const commit = vi.spyOn(p, 'commitDeckMutation').mockImplementation(() => undefined);
        const abort = p.run.begin(() => undefined, en.modals.unifiedChat);
        p.themeResolver = { resolve: async () => { p.run.end(); return resolveTheme('navy-gold', '', '', 'Inter', 14); } };
        const streamCb = new Proxy({}, { get: () => vi.fn() });
        const r = {
            ctx: { plugin: { t: en, settings: { summaryLanguage: 'en' } }, app: {}, fullPlugin: { settings: { summaryLanguage: 'en' } }, options: {} },
            streamCb, abort, llmCtx: {}, theme: { css: '' }, effectiveQuery: 'tighten', history: '', originalQuery: 'tighten', noteContent: undefined,
        };
        Object.assign(p.deck, { html: '<deck>', deckIr: coffeeDeckIr });
        const out = await p.runScopedEdit(r, { kind: 'slide', slideIndex: 0 }, 'content', {});
        expect(commit).not.toHaveBeenCalled();
        expect(out.finalContent).toBe(en.modals.unifiedChat.generationCancelled);
    });
});
