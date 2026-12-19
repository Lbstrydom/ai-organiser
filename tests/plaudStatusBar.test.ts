// @vitest-environment happy-dom
/** The unreviewed-actions badge counts real meeting notes only: the same strict test the review window applies. */
import { describe, it, expect, vi } from 'vitest';

const platform = vi.hoisted(() => ({ isMobile: false }));
const notices = vi.hoisted(() => [] as string[]);
vi.mock('obsidian', () => ({
    Platform: platform,
    Notice: class { constructor(t: string) { notices.push(t); } },
    debounce: (fn: () => void) => fn,
    setIcon: vi.fn(),
}));

import { PlaudStatusBar } from '../src/ui/components/PlaudStatusBar';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { getTranslations } from '../src/i18n';

const ID = '3f2b8a4e-1c6d-4e5f-9a7b-0c1d2e3f4a5b';

function item() {
    const e = {
        hidden: true, text: '',
        addClass: vi.fn(), hide() { e.hidden = true; }, show() { e.hidden = false; },
        setAttribute: vi.fn(), addEventListener: vi.fn(), remove: vi.fn(),
        setText(t: string) { e.text = t; },
    };
    return e;
}

function mount(over: { code?: string | null; newCount?: number; autoCheck?: boolean } = {}) {
    const items: ReturnType<typeof item>[] = [];
    const plugin = {
        t: getTranslations('en'),
        settings: { ...DEFAULT_SETTINGS, featureFlags: { 'plaud-import': true }, plaudAutoCheck: over.autoCheck ?? true },
        plaudImport: { subscribe: () => () => undefined, checkStatus: () => ({ newCount: over.newCount ?? 0, code: over.code ?? null }), processing: { entries: () => [], isWorkingOn: () => false, enabled: () => true, pausedCode: null } },
        addStatusBarItem: () => { const i = item(); items.push(i); return i; },
        registerEvent: vi.fn(),
        app: { vault: { getMarkdownFiles: () => [] }, metadataCache: { on: vi.fn(), getFileCache: () => null } },
    };
    const openSetup = vi.fn();
    new PlaudStatusBar(plugin as never, () => undefined, openSetup).mount();
    return { items, openSetup };
}

describe('the Plaud item no longer counts what the waiting item counts', () => {
    it('makes one item only: no review badge and no names item, whatever waits', () => {
        expect(mount({ newCount: 12 }).items).toHaveLength(1);
    });

    it('new recordings are not said here (the waiting item says them)', () => {
        expect(mount({ newCount: 12 }).items[0].hidden).toBe(true);
    });

    it('signed out is still said here, and opens the setup', () => {
        const { items, openSetup } = mount({ code: 'plaud-signed-out' });
        expect([items[0].hidden, items[0].text]).toEqual([false, getTranslations('en').meetingPipeline.statusSignedOut]);
        (items[0].addEventListener.mock.calls.find(([k]: string[]) => k === 'click')![1] as () => void)();
        expect(openSetup).toHaveBeenCalledTimes(1);
    });
});

describe('recordings being processed', () => {
    const entry = (plaudId: string, stage: string, over: Record<string, unknown> = {}) => ({ plaudId, stage, attempts: 0, notePath: `Inbox/${plaudId}.md`, ...over });
    const follow = (first: unknown[]) => {
        notices.length = 0;
        const items: ReturnType<typeof item>[] = [];
        let entries = first;
        let working: string[] = [];
        let emit = (): void => undefined;
        const plugin = {
            t: getTranslations('en'),
            settings: { ...DEFAULT_SETTINGS, featureFlags: { 'plaud-import': true } },
            plaudImport: { subscribe: (f: () => void) => { emit = f; return () => undefined; }, checkStatus: () => ({ newCount: 0 }), processing: { entries: () => entries, isWorkingOn: (id: string) => working.includes(id), enabled: () => true, pausedCode: null } },
            addStatusBarItem: () => { const i = item(); items.push(i); return i; },
            registerEvent: vi.fn(),
            app: { vault: { getMarkdownFiles: () => [] }, metadataCache: { on: vi.fn(), getFileCache: () => null } },
        };
        new PlaudStatusBar(plugin as never, () => undefined).mount();
        return { el: items[0], to: (next: unknown[], stillWorking: string[] = []) => { entries = next; working = stillWorking; emit(); } };
    };

    it('counts them while they run, then says once that the note is ready, under its final name', () => {
        const b = follow([entry('a', 'transcribing'), entry('done', 'written')]);
        expect([b.el.hidden, b.el.text]).toEqual([false, 'Processing 1 recording']);
        // Saved as written, before the rename is even planned
        b.to([entry('a', 'written')], ['a']);
        expect(notices).toEqual([]);
        b.to([entry('a', 'written', { renameIntent: {} })], ['a']);
        expect(notices).toEqual([]);
        b.to([entry('a', 'written', { notePath: 'Inbox/Budget.md' })]);
        b.to([entry('a', 'written', { notePath: 'Inbox/Budget.md' })]);
        expect(notices).toEqual(['Note ready: Budget']);
        expect(b.el.hidden).toBe(true);
    });

    it('says a failure only when there are no automatic attempts left, and is quiet about what waits for the person', () => {
        const b = follow([entry('a', 'generating'), entry('b', 'transcribing')]);
        b.to([entry('a', 'failed', { attempts: 1 }), entry('b', 'kept-out', { code: 'meeting-names-waiting' })]);
        expect(notices).toEqual([]);
        b.to([entry('a', 'failed', { attempts: 3 })]);
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain('a could not be processed');
    });
});
