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

function badgeFor(frontmatters: Array<Record<string, unknown> | undefined>) {
    const items = [item(), item()];
    let next = 0;
    const files = frontmatters.map((_, i) => ({ path: `n${i}.md`, stat: { ctime: Date.now() } }));
    const plugin = {
        t: getTranslations('en'),
        settings: { ...DEFAULT_SETTINGS, featureFlags: { 'plaud-import': true } },
        plaudImport: { subscribe: () => () => undefined, checkStatus: () => ({ newCount: 0 }) },
        addStatusBarItem: () => items[next++],
        registerEvent: vi.fn(),
        app: {
            vault: { getMarkdownFiles: () => files },
            metadataCache: {
                on: vi.fn(),
                getFileCache: (f: { path: string }) => ({ frontmatter: frontmatters[files.findIndex((x) => x.path === f.path)] }),
            },
        },
    };
    new PlaudStatusBar(plugin as never, () => undefined).mount();
    return items[1]; // the review badge is the second status item
}

describe('Plaud review badge', () => {
    it('counts a well-formed meeting note with pending actions', () => {
        const badge = badgeFor([{ 'aio-actions': 'pending', 'aio-meeting-id': ID, 'aio-note-type': 'meeting' }]);
        expect(badge.hidden).toBe(false);
    });

    it('does not count a string id without a known note type, or a malformed id, or actions that are not pending', () => {
        const badge = badgeFor([
            { 'aio-actions': 'pending', 'aio-meeting-id': ID },
            { 'aio-actions': 'pending', 'aio-meeting-id': 'not-a-uuid', 'aio-note-type': 'meeting' },
            { 'aio-actions': 'done', 'aio-meeting-id': ID, 'aio-note-type': 'meeting' },
            { 'aio-actions': 'pending', 'aio-meeting-id': 7, 'aio-note-type': 'meeting' },
            undefined,
        ]);
        expect(badge.hidden).toBe(true);
    });
});

describe('the "waiting for names" item', () => {
    const bar = (counts: { waiting: number; toCheck: number }, over: { started?: boolean; unreadable?: number } = {}) => {
        const items: ReturnType<typeof item>[] = [];
        const plugin = {
            t: getTranslations('en'),
            settings: { ...DEFAULT_SETTINGS, featureFlags: { 'plaud-import': true } },
            plaudImport: { subscribe: () => () => undefined, checkStatus: () => ({ newCount: 0 }), names: { isStarted: () => over.started ?? true, counts: () => counts, health: () => ({ unreadable: over.unreadable ?? 0, missing: [], files: 1, many: false, readOnly: false }) } },
            addStatusBarItem: () => { const i = item(); items.push(i); return i; },
            registerEvent: vi.fn(),
            app: { vault: { getMarkdownFiles: () => [] }, metadataCache: { on: vi.fn(), getFileCache: () => null } },
        };
        const open = vi.fn();
        new PlaudStatusBar(plugin as never, () => undefined, () => undefined, () => undefined, open).mount();
        return { items, open };
    };

    it('says how many wait, and opens them', () => {
        const { items, open } = bar({ waiting: 2, toCheck: 1 });
        expect([items[2].hidden, items[2].text]).toEqual([false, '2 meetings waiting for names']);
        const click = items[2].addEventListener.mock.calls.find(([type]: string[]) => type === 'click')!;
        (click[1] as () => void)();
        expect(open).toHaveBeenCalledTimes(1);
    });

    it('nothing waits but something needs a look; a file that cannot be read is said in the label', () => {
        const { items } = bar({ waiting: 0, toCheck: 1 }, { unreadable: 1 });
        expect(items[2].text).toBe('Names: 1 to check');
        const label = items[2].setAttribute.mock.calls.filter(([k]: string[]) => k === 'aria-label').at(-1)![1] as string;
        expect(label.length).toBeGreaterThan('Names: 1 to check. Open the meetings that wait for names.'.length);
    });

    it('is not shown with nothing to do, and not even made when names were never used', () => {
        expect(bar({ waiting: 0, toCheck: 0 }).items[2]?.hidden ?? true).toBe(true);
        expect(bar({ waiting: 3, toCheck: 0 }, { started: false }).items).toHaveLength(2);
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
