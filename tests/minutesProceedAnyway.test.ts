// @vitest-environment happy-dom
/** The question before minutes are made from an incomplete transcript: each button must give its own answer. */
import { expect, it, vi } from 'vitest';
import { en } from '../src/i18n/en';
import { MinutesCreationModal } from '../src/ui/modals/MinutesCreationModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { Modal } from './mocks/obsidian';

vi.mock('obsidian', async (orig) => (await import('./helpers/domObsidian')).domObsidian(await orig() as object));

type Ask = { showCompletenessWarning(this: unknown, message: string): Promise<boolean> };

it.each([['Proceed anyway', true], ['Cancel', false]])('%s answers %s', async (label, answer) => {
    installObsidianDomShims();
    let shown: HTMLElement | undefined;
    const open = vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) { shown = this.contentEl as unknown as HTMLElement; });
    // As Obsidian does: closing runs onClose at once.
    const close = vi.spyOn(Modal.prototype, 'close').mockImplementation(function (this: Modal) { (this as unknown as { onClose(): void }).onClose(); });
    const asked = (MinutesCreationModal.prototype as unknown as Ask).showCompletenessWarning.call({ app: {}, plugin: { t: { ...en, minutes: {} } } }, 'Half is missing');
    Array.from(shown!.querySelectorAll('button')).find((b) => b.textContent === label)!.click();
    expect(await asked).toBe(answer);
    open.mockRestore();
    close.mockRestore();
});
