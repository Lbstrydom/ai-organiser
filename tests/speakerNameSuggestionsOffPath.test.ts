// @vitest-environment happy-dom
/**
 * Voice memory phase 1 is default off and byte-identical when off:
 * the setting is false, no hints means the panel renders exactly as before,
 * and an off setting never reaches the model.
 */
vi.mock('obsidian', async () => {
    const mod = await import('./mocks/obsidian');
    return mod;
});

import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { renderSpeakerReview } from '../src/ui/components/SpeakerReviewPanel';
import type { SpeakerReviewState } from '../src/ui/components/speakerReviewState';
import type { Translations } from '../src/i18n/types';
import { en } from '../src/i18n/en';

function polyfill(el: HTMLElement): HTMLElement {
    const e = el as unknown as Record<string, unknown>;
    e.empty = (): void => { while (el.firstChild) el.removeChild(el.firstChild); };
    e.addClass = (c: string): void => el.classList.add(c);
    e.removeClass = (c: string): void => el.classList.remove(c);
    e.setText = (txt: string): void => { el.textContent = txt; };
    const make = (tag: string) => (opts?: { cls?: string; text?: string; attr?: Record<string, string> }): HTMLElement => {
        const child = document.createElement(tag);
        if (opts?.cls) child.className = opts.cls;
        if (opts?.text) child.textContent = opts.text;
        if (opts?.attr) for (const [k, v] of Object.entries(opts.attr)) child.setAttribute(k, v);
        el.appendChild(child);
        polyfill(child);
        return child;
    };
    e.createDiv = make('div');
    e.createSpan = make('span');
    e.createEl = (tag: string, opts?: { cls?: string; text?: string; attr?: Record<string, string> }): HTMLElement => make(tag)(opts);
    return el;
}

const t = en as unknown as Translations;

const pending: SpeakerReviewState = {
    kind: 'pending',
    detected: [
        { label: 'Speaker 1', firstUtteranceStartMs: 1000, firstUtteranceText: 'Good morning', occurrenceCount: 4 },
        { label: 'Speaker 2', firstUtteranceStartMs: 5000, firstUtteranceText: "Hi, I'm Anna", occurrenceCount: 3 },
    ],
};

function render(extra: Record<string, unknown> = {}): HTMLElement {
    const root = polyfill(document.createElement('div'));
    renderSpeakerReview(root, {
        state: pending,
        participants: [],
        preview: null,
        timestampsAvailable: false,
        t,
        onConfirm: vi.fn(),
        onSkip: vi.fn(),
        ...extra,
    } as never);
    return root;
}

describe('default off', () => {
    it('the setting is off by default and a stored non-boolean is coerced to off', () => {
        expect(DEFAULT_SETTINGS.suggestSpeakerNamesFromConversation).toBe(false);
        const migrated = migrateOldSettings({ suggestSpeakerNamesFromConversation: 'yes' }) as Record<string, unknown>;
        expect(migrated.suggestSpeakerNamesFromConversation).toBe(false);
        const kept = migrateOldSettings({ suggestSpeakerNamesFromConversation: true }) as Record<string, unknown>;
        expect(kept.suggestSpeakerNamesFromConversation).toBe(true);
    });
});

describe('panel is byte-identical without hints', () => {
    it('absent, undefined and empty hints render the same HTML', () => {
        const base = render().innerHTML;
        expect(render({ speakerHints: undefined }).innerHTML).toBe(base);
        expect(render({ speakerHints: {} }).innerHTML).toBe(base);
        expect(base).not.toContain('speaker-hint');
    });
});

describe('suggestion chip', () => {
    const hints = { 'Speaker 2': { name: 'Anna', quote: "Hi, I'm Anna", atMs: 5000, source: 'conversation' as const } };

    it('shows "Might be Anna?" with the evidence and leaves the name box empty', () => {
        const root = render({ speakerHints: hints });
        const chips = root.querySelectorAll('[data-testid="speaker-hint"]');
        expect(chips).toHaveLength(1);
        expect(chips[0].textContent).toContain('Might be Anna?');
        expect(chips[0].textContent).toContain("Hi, I'm Anna");
        expect(chips[0].textContent).toContain('0:05');
        const inputs = root.querySelectorAll<HTMLInputElement>('input[data-testid="speaker-rename-input"]');
        expect(Array.from(inputs).every((i) => i.value === '')).toBe(true);
    });

    it('Use fills only that row and the confirmed mapping carries the name', () => {
        const onConfirm = vi.fn();
        const root = render({ speakerHints: hints, onConfirm });
        const use = root.querySelector<HTMLButtonElement>('[data-testid="speaker-hint-use"]')!;
        use.click();
        const inputs = root.querySelectorAll<HTMLInputElement>('input[data-testid="speaker-rename-input"]');
        expect(inputs[1].value).toBe('Anna');
        expect(inputs[0].value).toBe('');
        inputs[0].value = 'Pat';
        inputs[0].dispatchEvent(new Event('input'));
        root.querySelector<HTMLButtonElement>('[data-testid="speaker-confirm-btn"]')!.click();
        expect(onConfirm).toHaveBeenCalledWith({ 'Speaker 1': 'Pat', 'Speaker 2': 'Anna' });
    });

    it('shows no chip once the review is confirmed', () => {
        const confirmed: SpeakerReviewState = { kind: 'confirmed', detected: pending.kind === 'pending' ? pending.detected : [], mapping: { 'Speaker 1': 'Pat', 'Speaker 2': 'Anna' } };
        const root = polyfill(document.createElement('div'));
        renderSpeakerReview(root, { state: confirmed, participants: [], preview: null, timestampsAvailable: false, t, onConfirm: vi.fn(), onSkip: vi.fn(), speakerHints: hints } as never);
        expect(root.querySelector('[data-testid="speaker-hint"]')).toBeNull();
    });
});
