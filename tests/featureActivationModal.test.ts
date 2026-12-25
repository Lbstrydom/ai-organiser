/** @vitest-environment happy-dom */
/** The window "Turn on {feature}" says what is still to do afterwards, as the list of steps does. */
import { beforeEach, expect, it, vi } from 'vitest';
import { en } from '../src/i18n/en';
import type { FeatureId } from '../src/core/features';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { FeatureActivationModal } from '../src/ui/modals/FeatureActivationModal';
import { installObsidianDomShims } from './helpers/obsidianDom';

vi.mock('obsidian', async (orig) => (await import('./helpers/domObsidian')).domObsidian(await orig() as object));
beforeEach(() => { installObsidianDomShims(); });

const textOf = (feature: FeatureId): string => {
    const facts = { cloud: 'claude', ownServerIsMain: false, mainReady: true, companyKeys: new Set(['claude']), ownKeys: new Map(), ownServerForSearch: false, builtInAllowed: false, strictSound: false, chosen: {}, azure: null };
    const plugin = { t: en, settings: structuredClone(DEFAULT_SETTINGS), aiFacts: { current: () => facts } };
    const modal = new FeatureActivationModal({} as never, plugin as never, { feature });
    modal.open();
    return modal.contentEl.textContent ?? '';
};

it('newsletters need Gmail, sound needs a key, and a sketch needs nothing', () => {
    expect(textOf('newsletter')).toContain(en.settingsPages.needs.newsletter.name);
    expect(textOf('newsletter')).not.toContain(en.activation.setupNone);
    expect(textOf('audio-narration')).toContain(en.guide.setUp.stepAi);
    expect(textOf('sketch')).toContain(en.activation.setupNone);
});
