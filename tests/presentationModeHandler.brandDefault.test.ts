/** "On-brand by default" sets the On-brand toggle of a new set of slides; off, nothing changes. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let available = true;
vi.mock('../src/services/chat/brandThemeService', async (orig) => ({
    ...(await (orig() as Promise<Record<string, unknown>>)),
    isOnBrandAvailable: () => available,
    isBrandAvailable: () => available,
}));

import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';
import { App } from './mocks/obsidian';
import { en } from '../src/i18n/en';

type Probe = {
    brandEnabled: boolean;
    creationFlowEpoch: number;
    deck: { html: string | null };
    seedBrandDefault: (ctx: never) => void;
    onClear: () => void;
};
const ctx = (onBrandByDefault: boolean) => {
    const settings = { onBrandByDefault, pluginFolder: 'AI-Organiser', configFolderPath: 'Config' };
    return { app: new App(), plugin: { t: en, settings }, fullPlugin: { t: en, settings }, options: {} } as never;
};
const make = () => { const h = new PresentationModeHandler(); return { h, p: h as unknown as Probe }; };
const review = (brandEnabled: boolean) => ({
    schemaVersion: 1, brandEnabled,
    pendingStoryline: { catalog: [], deckName: 'Plan', storyboard: { schemaVersion: 1, thesis: 'Brightwell should act', slides: [
        { id: 's1', role: 'proof', action_title: 'Act now', core_message: 'Act.', evidence_span_ids: [], suggested_visual: 'none', visual_data: { type: 'none' } },
    ] } },
});

beforeEach(() => { available = true; });

describe('On-brand by default', () => {
    it('starts a new set of slides On-brand', () => {
        const { p } = make();
        p.seedBrandDefault(ctx(true));
        expect(p.brandEnabled).toBe(true);
    });

    it('is drawn ticked in the panel', () => {
        const { h, p } = make();
        const seen: boolean[] = [];
        // The toggle is drawn from the state at that moment, so it must be seeded before.
        (h as unknown as { renderBrandToggle: () => void }).renderBrandToggle = () => { seen.push(p.brandEnabled); throw new Error('stop'); };
        expect(() => h.renderContextPanel({ empty: () => undefined } as never, ctx(true))).toThrow('stop');
        expect(() => make().h && h.renderContextPanel({ empty: () => undefined } as never, ctx(true))).toThrow('stop');
        expect(seen).toEqual([true, true]);
    });

    it('keeps an untick for these slides, and starts the next ones On-brand', () => {
        const { h, p } = make();
        p.seedBrandDefault(ctx(true));
        p.brandEnabled = false;
        p.seedBrandDefault(ctx(true));
        expect(p.brandEnabled).toBe(false);
        h.onClear();
        p.seedBrandDefault(ctx(true));
        expect(p.brandEnabled).toBe(true);
    });

    it('with the setting off, nothing is set and a tick is kept as before', () => {
        const { p } = make();
        p.seedBrandDefault(ctx(false));
        expect(p.brandEnabled).toBe(false);
        p.brandEnabled = true;
        p.seedBrandDefault(ctx(false));
        expect(p.brandEnabled).toBe(true);
    });

    it('waits for a brand or template, and leaves an existing deck alone', () => {
        const { p } = make();
        available = false;
        p.seedBrandDefault(ctx(true));
        expect(p.brandEnabled).toBe(false);
        available = true;
        p.seedBrandDefault(ctx(true));
        expect(p.brandEnabled).toBe(true);

        const deck = make().p;
        deck.deck.html = '<deck>';
        deck.seedBrandDefault(ctx(true));
        expect(deck.brandEnabled).toBe(false);
    });

    it('a restored storyline keeps the choice it was saved with', () => {
        const { h, p } = make();
        p.seedBrandDefault(ctx(true));
        expect(h.restoreState(review(false))).toBe(true);
        p.seedBrandDefault(ctx(true));
        expect(p.brandEnabled).toBe(false);
    });
});
