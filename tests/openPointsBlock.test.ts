// @vitest-environment happy-dom
/** "Open from last time" as it is drawn: the question, the list, its buttons, the clean-up, and nothing at all with the switch off. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField, MarkdownView } from './mocks/obsidian';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { SeriesWorld, meetingNote, uuid } from './helpers/seriesWorld';
import { mountLastTime } from '../src/ui/components/OpenPointsList';
import { openPointsExtension, openPointsPostProcessor, refreshOpenPoints } from '../src/ui/openPointsBlock';

const SAME = `aio-same-meeting: ${uuid(1)}`;
let releases: Array<() => void> = [];
beforeEach(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (...a: Parameters<SubtleCrypto['digest']>) => { hashing++; try { return await digest(...a); } finally { hashing--; } });
    installObsidianDomShims(); document.body.replaceChildren(); vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(new Date('2026-12-16T12:00:00')); });
afterEach(() => { for (const r of releases) r(); releases = []; vi.useRealTimers(); vi.restoreAllMocks(); });
/** Let reads, hashes and writes finish (they are promises, not timers) */
const settle = async (): Promise<void> => { for (let quiet = 0; quiet < 40; quiet = hashing > 0 ? 0 : quiet + 1) await new Promise((r) => setImmediate(r)); };
/** Hashes run on real threads: how many are under way */
let hashing = 0;

function world(grouped = true, over: Record<string, unknown> = {}) {
    const w = new SeriesWorld();
    w.note('Garden team 1.md', { id: 1, day: '2026-12-09', open: ['Risk: The permit may slip'] });
    w.note('Garden team 2.md', { id: 2, day: '2026-12-16', ...(grouped ? { props: SAME } : {}), open: ['Who pays for the water'], actions: ['### Nina', '', '- [ ] Order plants ^aio-aaaaaa'] });
    const p = w.make(over);
    const mount = async (path = 'Garden team 2.md', page = false) => {
        const host = document.createElement('div');
        document.body.append(host);
        const release = mountLastTime(host, p as never, path, { page, folds: new Set() });
        releases.push(release);
        await settle();
        return { host, release };
    };
    return { w, p, mount };
}
const button = (el: HTMLElement, text: string) => Array.from(el.querySelectorAll('button')).find((b) => b.textContent === text);
const summaries = (el: HTMLElement) => Array.from(el.querySelectorAll('summary')).map((s) => s.textContent);

describe('the question', () => {
    it('nothing is grouped without a click; Yes groups and shows the list', async () => {
        const { w, mount } = world(false);
        const before = new Map(w.disk);
        const { host } = await mount();
        expect(host.textContent).toContain('Same meeting as Garden team 1, 9 December?Same title. Also on a Wednesday at 9:00.');
        expect(['Yes', 'No', 'Another meeting…'].map((t) => button(host, t) !== undefined)).toEqual([true, true, true]);
        expect(host.textContent).not.toContain('Open from last time');
        expect(w.disk).toEqual(before);
        button(host, 'Yes')!.click();
        await settle();
        expect(summaries(host)[0]).toBe('Open from last time (3)');
    });
    it('No is kept in the note and it is not asked again', async () => {
        const { w, mount } = world(false);
        const { host } = await mount();
        button(host, 'No')!.click();
        await settle();
        expect(w.disk.get('Garden team 2.md')).toContain('aio-same-meeting: none');
        expect(host.querySelectorAll('button')).toHaveLength(0);
    });
    it('the waiting page never asks', async () => {
        expect((await world(false).mount('Garden team 2.md', true)).host.textContent).toBe('');
    });
});

describe('the list', () => {
    it('says what is open with owner and date, and every button names its row', async () => {
        const { host } = await world().mount();
        expect(summaries(host)).toEqual(['Open from last time (3)', 'Still open from the three months before (1)']);
        expect(host.textContent).toContain('Order plants · Nina · no date');
        expect(host.textContent).toContain('Risk: The permit may slip · since December');
        const named = Array.from(host.querySelectorAll('button')).filter((b) => b.textContent === 'Take off this list').map((b) => b.getAttribute('aria-label'));
        expect(named).toEqual(['Take off this list: Who pays for the water', 'Take off this list: Order plants', 'Take off this list: Risk: The permit may slip']);
        expect(host.querySelectorAll('.ai-organiser-last-time-row a')).toHaveLength(3);
    });
    it('take off and put back move a row between the folds', async () => {
        const { host } = await world().mount();
        button(host, 'Take off this list')!.click();
        await settle();
        expect(summaries(host)).toEqual(['Open from last time (2)', 'Still open from the three months before (1)', 'Taken off the list (1)']);
        button(host, 'Put back')!.click();
        await settle();
        expect(summaries(host)[0]).toBe('Open from last time (3)');
        expect(Array.from(host.querySelectorAll('button')).filter((b) => b.textContent === 'Show more' && !b.hidden)).toEqual([]);
    });
    it('a write that fails is said and the row stays', async () => {
        const { w, mount } = world();
        const { host } = await mount();
        w.failProcess = true;
        button(host, 'Take off this list')!.click();
        await settle();
        expect(summaries(host)[0]).toBe('Open from last time (3)');
        expect(host.querySelector('[role=status]')?.textContent).not.toBe('');
        expect(button(host, 'Take off this list')!.disabled).toBe(false);
    });
    it('one write at a time, also when the list is drawn again while it runs', async () => {
        const { w, p, mount } = world();
        const { host } = await mount();
        const process = p.app.vault.process;
        let writes = 0; let go = (): void => undefined;
        p.app.vault.process = (async (...a: Parameters<typeof process>) => { writes++; await new Promise<void>((r) => { go = r; }); return process(...a); }) as typeof process;
        button(host, 'Take off this list')!.click();
        await settle();
        w.note('Garden team 1.md', { id: 1, day: '2026-12-09', open: ['Risk: The permit may slip', 'A second matter'] });
        w.changed(); vi.advanceTimersByTime(400); await settle();
        expect(summaries(host)[1]).toBe('Still open from the three months before (2)');
        expect(Array.from(host.querySelectorAll('button')).every((b) => b.disabled)).toBe(true);
        expect(writes).toBe(1);
        go(); await settle();
        expect(Array.from(host.querySelectorAll('button')).some((b) => b.disabled)).toBe(false);
        expect(summaries(host)[0]).toBe('Open from last time (3)');
    });
    it('an earlier note leads to the last one; with nothing open the note says so and the page draws nothing', async () => {
        const { w, mount } = world();
        expect((await mount('Garden team 1.md')).host.textContent).toBe('Later: Garden team 2, 16 December');
        w.note('Garden team 1.md', { id: 1, day: '2026-12-09' });
        w.note('Garden team 2.md', { id: 2, day: '2026-12-16', props: SAME });
        expect(summaries((await mount()).host)).toEqual(['Nothing open from last time']);
        expect((await mount('Garden team 2.md', true)).host.textContent).toBe('');
    });
    it('a second copy of a note of the series is said on every note of it; the list never goes away in silence', async () => {
        const { w, p, mount } = world();
        const said = p.t.process.meetingSharedId;
        w.note('Garden team 1 (conflict).md', { id: 1, day: '2026-12-09', open: ['Risk: The permit may slip'] });
        for (const path of ['Garden team 1.md', 'Garden team 1 (conflict).md', 'Garden team 2.md']) expect((await mount(path)).host.textContent).toBe(said);
        w.note('Garden team 0.md', { id: 5, day: '2026-12-02', props: SAME });
        w.changed();
        const { host } = await mount();
        expect(summaries(host)[0]).toBe('Open from last time (2)');
        expect(host.textContent).toContain(said);
        // Copies of a meeting that was never grouped are left alone
        const alone = new SeriesWorld();
        for (const n of ['A.md', 'B.md']) alone.note(n, { id: 7, day: '2026-12-09' });
        const el = document.createElement('div');
        releases.push(mountLastTime(el, alone.make() as never, 'A.md', { folds: new Set() }));
        await settle();
        expect(el.textContent).toBe('');
    });
    it('a long list opens in steps', async () => {
        const { w, mount } = world();
        w.note('Garden team 2.md', { id: 2, day: '2026-12-16', props: SAME, open: Array.from({ length: 45 }, (_, i) => `matter${i} thing${i}`) });
        const { host } = await mount();
        const count = () => host.querySelector('ul')!.children.length;
        expect(count()).toBe(20);
        button(host, 'Show more')!.click();
        expect(count()).toBe(40);
        button(host, 'Show more')!.click();
        expect(count()).toBe(45);
    });
});

describe('staying up to date', () => {
    it('a change in the vault is read again after things settle', async () => {
        const { w, mount } = world();
        const { host } = await mount();
        w.note('Garden team 2.md', { id: 2, day: '2026-12-16', props: SAME });
        w.changed();
        expect(summaries(host)[0]).toBe('Open from last time (3)');
        vi.advanceTimersByTime(400);
        await settle();
        expect(summaries(host)[0]).toBe('Open from last time (1)');
    });
    it('the day turns: the note of the coming meeting becomes the last one, with no edit, by the clock or on waking', async () => {
        for (const wake of [false, true]) {
            const { w, mount } = world();
            w.note('Garden team 3.md', { id: 3, day: '2026-12-17', props: SAME, open: ['A matter of tomorrow'] });
            vi.setSystemTime(new Date('2026-12-16T12:00:00'));
            const { host } = await mount();
            if (wake) { vi.setSystemTime(new Date('2026-12-17T08:00:00')); window.dispatchEvent(new Event('focus')); } else vi.advanceTimersByTime(12 * 3600_000 + 2000);
            await settle();
            expect(host.textContent).toBe('Later: Garden team 3, 17 December');
        }
    });
    it('a slow reading that is overtaken, or that ends after the release, draws nothing', async () => {
        const { w, p, mount } = world();
        const read = p.app.vault.read;
        let slow: (() => void) | null = null;
        p.app.vault.read = (f) => (slow === null ? new Promise((r) => { slow = () => r('---\naio-meeting-id: ' + uuid(2) + '\naio-note-type: meeting\n---\n## Still open\n- An old matter\n'); }) : read(f));
        const { host } = await mount();
        expect(host.textContent).toBe('');
        w.changed(); vi.advanceTimersByTime(400); await settle();
        const text = host.textContent;
        expect(text).toContain('Open from last time (3)');
        slow!(); await settle();
        expect(host.textContent).toBe(text);
        slow = null;
        const second = await mount();
        second.release(); second.release();
        slow!(); await settle();
        expect(second.host.textContent).toBe('');
    });
    it('mounting and releasing many times leaves no listener', async () => {
        const { w, p, mount } = world();
        for (let i = 0; i < 20; i++) (await mount()).release();
        const metaReads = vi.spyOn(p.app.vault, 'read');
        w.changed();
        vi.advanceTimersByTime(48 * 3600_000);
        window.dispatchEvent(new Event('focus'));
        await settle();
        expect(metaReads).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('where it stands in the note', () => {
    const text = meetingNote({ id: 2, day: '2026-12-16', open: ['x y'] });
    const section = (over: { text?: string; lineStart?: number; active?: boolean } = {}) => {
        const el = document.createElement('div');
        const release = vi.fn();
        const mount = vi.fn((_host: HTMLElement, _path: string) => release);
        const children: Array<{ load(): void; unload(): void }> = [];
        openPointsPostProcessor({ active: () => over.active ?? true, mount })(el, { sourcePath: 'a.md', getSectionInfo: () => ({ text: over.text ?? text, lineStart: over.lineStart ?? 7, lineEnd: 9 }), addChild: (c: { load(): void; unload(): void }) => { children.push(c); c.load(); } } as never);
        return { el, mount, release, children };
    };
    it('Reading view: the first section of a meeting note, released with the section', () => {
        const s = section();
        expect(s.mount).toHaveBeenCalledTimes(1);
        s.children[0].unload(); s.children[0].unload();
        expect(s.release).toHaveBeenCalledTimes(1);
        for (const o of [{ lineStart: 9 }, { text: '---\ntitle: x\n---\n\n\n\nHello' }, { text: text.replace('note-type: meeting', 'note-type: voice') }]) expect(section(o).mount).not.toHaveBeenCalled();
    });
    it('switched off, nothing is added in either view', () => {
        const s = section({ active: false });
        expect([s.el.childNodes.length, s.mount.mock.calls.length]).toEqual([0, 0]);
        expect(editor({ active: false }).dom.querySelector('.ai-organiser-open-points')).toBeNull();
    });
    const editor = (over: { active?: boolean; mount?: () => () => void } = {}) => new EditorView({
        parent: document.body,
        state: EditorState.create({ doc: text, extensions: [editorInfoField.init(() => ({ file: { path: 'a.md' } })), editorLivePreviewField, openPointsExtension({ active: () => over.active ?? true, mount: over.mount ?? (() => () => undefined) })] }),
    });
    it('Live Preview: one block below the properties that typing does not make anew, released with the editor', () => {
        const release = vi.fn();
        const mount = vi.fn(() => release);
        const view = editor({ mount });
        expect(view.dom.querySelectorAll('.ai-organiser-open-points')).toHaveLength(1);
        view.dispatch({ changes: { from: text.length, insert: 'typed' } });
        expect(mount).toHaveBeenCalledTimes(1);
        view.dispatch({ changes: { from: 0, to: text.length, insert: 'no properties' } });
        expect(view.dom.querySelectorAll('.ai-organiser-open-points')).toHaveLength(0);
        expect(release).toHaveBeenCalledTimes(1);
        view.destroy();
    });
    it('the switch changes: only a note whose page is not as it should be is drawn again', () => {
        const make = (has: boolean) => {
            const view = Object.assign(new MarkdownView(), { file: { path: 'a.md' }, containerEl: document.createElement('div'), previewMode: { rerender: vi.fn() } });
            if (has) view.containerEl.innerHTML = '<div class="ai-organiser-open-points"></div>';
            return view;
        };
        const [has, lacks] = [make(true), make(false)];
        const app = { workspace: { getLeavesOfType: () => [{ view: has }, { view: lacks }] } } as never;
        const deps = (on: boolean) => ({ active: () => on, mount: () => () => undefined });
        refreshOpenPoints(app, deps(true), () => true);
        expect([has, lacks].map((v) => v.previewMode.rerender.mock.calls.length)).toEqual([0, 1]);
        refreshOpenPoints(app, deps(false), () => true);
        expect([has, lacks].map((v) => v.previewMode.rerender.mock.calls.length)).toEqual([1, 1]);
    });
});
