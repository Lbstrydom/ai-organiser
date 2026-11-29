/**
 * A guided setup's red message goes away once the person changes something on the step (adds a folder, types a word,
 * flips a switch): it never stays on screen next to the choice that answers it. Next checks again.
 */
import { describe, it, expect, vi } from 'vitest';
import { GuidedSetupModal } from '../src/ui/modals/GuidedSetupModal';
import { err } from '../src/core/result';
import { en } from '../src/i18n/en';

interface Fake { text: string; listeners: Map<string, Array<() => void>> }

function element(all: Fake[]): Record<string, unknown> {
  const self: Fake = { text: '', listeners: new Map() };
  all.push(self);
  return {
    self,
    setText: (s: string) => { self.text = s; },
    empty: () => undefined,
    createEl: () => element(all),
    createDiv: () => element(all),
    focus: () => undefined,
    addEventListener: (type: string, fn: () => void) => { self.listeners.set(type, [...(self.listeners.get(type) ?? []), fn]); },
    removeEventListener: () => undefined,
  };
}

describe('GuidedSetupModal messages', () => {
  for (const event of ['input', 'change', 'click']) {
    it(`clears the message on ${event} in the step`, async () => {
      const all: Fake[] = [];
      let body: Fake | undefined;
      const modal = new GuidedSetupModal({} as never, en, {
        title: 'Setup',
        steps: [
          { id: 'a', title: 'A', validate: () => err('capture-no-folders'), render: (el) => { body = (el as unknown as { self: Fake }).self; } },
          { id: 'b', title: 'B', render: () => undefined },
        ],
        onFinish: () => err('write-failed'),
      });
      (modal as unknown as { contentEl: unknown }).contentEl = element(all);
      modal.onOpen();
      await vi.waitFor(() => expect(body?.listeners.size).toBeGreaterThan(0));
      await (modal as unknown as { next(): Promise<void> }).next();
      const message = all.find((f) => f.text.startsWith('No inbox folders are chosen.'));
      expect(message).toBeDefined();
      for (const fn of body!.listeners.get(event) ?? []) fn();
      expect(message!.text).toBe('');
    });
  }
});
