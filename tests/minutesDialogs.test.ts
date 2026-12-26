// @vitest-environment happy-dom
/** The small dialogs of the meeting-note window: closing one with Escape or the X is Cancel. */
import { expect, it, vi } from 'vitest';
import { Modal } from 'obsidian';
import { MinutesCreationModal } from '../src/ui/modals/MinutesCreationModal';

type Ask = (this: unknown, ...args: string[]) => Promise<unknown>;
const proto = MinutesCreationModal.prototype as unknown as { promptForText: Ask; confirmAction: Ask };
const host = { app: {}, plugin: { t: {} } };

/** Opens a dialog that the person then closes without pressing a button. */
function closedByPerson(): void {
    vi.spyOn(Modal.prototype, 'open').mockImplementationOnce(function (this: Modal) {
        queueMicrotask(() => { this.close(); (this as unknown as { onClose?: () => void }).onClose?.(); });
    });
}
const answer = (asked: Promise<unknown>) => Promise.race([asked, new Promise((r) => setTimeout(() => r('still waiting'), 50))]);

it('a name dialog closed with Escape answers as Cancel', async () => {
    closedByPerson();
    expect(await answer(proto.promptForText.call(host, 'Name?', 'x'))).toBeNull();
});

it('a confirm dialog closed with Escape answers as Cancel', async () => {
    closedByPerson();
    expect(await answer(proto.confirmAction.call(host, 'Sure?'))).toBe(false);
});
