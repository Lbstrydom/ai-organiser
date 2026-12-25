// @vitest-environment happy-dom
/** What is asked before a text leaves the device: who gets it, by the name the settings use. */
import { beforeEach, expect, it, vi } from 'vitest';
import { en } from '../src/i18n/en';
import { ensurePrivacyConsent, resetPrivacyNotice } from '../src/services/privacyNotice';
import { ALL_ADAPTERS } from '../src/services/adapters/providerRegistry';
import { companyName } from '../src/services/aiJobs';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { Modal } from './mocks/obsidian';

vi.mock('obsidian', async (orig) => (await import('./helpers/domObsidian')).domObsidian(await orig() as object));

beforeEach(() => { installObsidianDomShims(); resetPrivacyNotice(); });

function ask(provider: string): { answer: Promise<boolean>; shown: HTMLElement } {
    let shown: HTMLElement = document.createElement('div');
    const open = vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) { shown = this.contentEl as unknown as HTMLElement; (this as unknown as { onOpen(): void }).onOpen(); });
    const answer = ensurePrivacyConsent({ app: {} as never, t: en }, provider);
    open.mockRestore();
    return { answer, shown };
}

it('names the company as the settings do, never a code', () => {
    for (const id of ALL_ADAPTERS.filter((x) => !x.startsWith('azure-'))) {
        const { shown } = ask(id);
        expect(shown.textContent, id).toContain(en.modals.privacy.description.replace('{provider}', companyName(id, true)));
    }
});

it('is asked once: after a yes the next text goes, after a no it is asked again', async () => {
    const no = ask('gemini');
    no.shown.querySelector<HTMLElement>('button:not(.mod-cta)')!.click();
    expect(await no.answer).toBe(false);
    const yes = ask('gemini');
    yes.shown.querySelector<HTMLElement>('.mod-cta')!.click();
    expect(await yes.answer).toBe(true);
    expect(ask('openai').shown.textContent).toBe('');
});
