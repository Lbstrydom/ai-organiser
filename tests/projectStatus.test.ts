/** @vitest-environment happy-dom */
/** The project status button: which notes get it, what it says, what a pick writes, and the rows the Properties view hides. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { MarkdownView, createTFile, type TFile } from './mocks/obsidian';
import { projectStatusChoice } from '../src/core/projectStatus';
import { setActiveProtection } from '../src/core/protectedPaths';
import { CLOSED_STATUSES } from '../src/services/rhythm/weeklyReviewModel';
import { setProjectStatus, withStatus } from '../src/services/projects/projectStatusWrite';
import { ProjectStatusButtons, openStatusMenu, statusLabel } from '../src/ui/projectStatusButton';
import { en } from '../src/i18n/en';

const t = en.projectStatus;
afterEach(() => { setActiveProtection(null); document.body.replaceChildren(); });

describe('spellings', () => {
    it('reads the spellings the weekly review accepts, and shows anything else as written', () => {
        for (const s of ['done', 'complete', 'Completed', 'closed']) expect(projectStatusChoice(s)).toBe('done');
        for (const s of ['on hold', 'on-hold', 'paused']) expect(projectStatusChoice(s)).toBe('on hold');
        for (const s of ['planning', 'cancelled', 'archived', 'constructor']) expect(statusLabel(t, s)).toBe(s);
        expect(statusLabel(t, '')).toBe('Not set');
    });

    it('the three closed choices leave the weekly review, and Active does not', () => {
        for (const s of ['on hold', 'someday', 'done']) expect(CLOSED_STATUSES).toContain(s);
        expect(CLOSED_STATUSES).not.toContain('active');
    });
});

describe('the write', () => {
    it('changes only the status line, or adds it', () => {
        expect(withStatus('---\r\nz: 1 # keep\r\nstatus: planning\r\na: "2"\r\n---\r\nBody', 'on hold')).toBe('---\r\nz: 1 # keep\r\nstatus: on hold\r\na: "2"\r\n---\r\nBody');
        expect(withStatus('---\naio-role: project\n---\nB', 'done')).toBe('---\naio-role: project\nstatus: done\n---\nB');
        expect(withStatus('---\nk: "keep"\nstatus:\nz: 1\n---\n', 'done')).toBe('---\nk: "keep"\nstatus: done\nz: 1\n---\n');
        expect(withStatus('---\r\nstatus:\r\n  - a\r\n  - b\r\nk: "keep"\r\n---\r\n', 'done')).toBe('---\r\nstatus: done\r\nk: "keep"\r\n---\r\n');
        expect(withStatus('---\nstatus:\n  - a\n\n  - b\n\nk: "keep" # mine\n---\n', 'done')).toBe('---\nstatus: done\n\nk: "keep" # mine\n---\n');
        expect(withStatus('---\n"status": [a]\n---\n', 'done')).toBeNull();
    });

    function world(text: string) {
        const fm: Record<string, unknown> = {};
        let now = text;
        const app = {
            vault: { process: vi.fn(async (_f: TFile, fn: (s: string) => string) => { now = fn(now); }), read: async () => now },
            fileManager: { processFrontMatter: vi.fn(async (_f: TFile, m: (x: Record<string, unknown>) => void) => { m(fm); }) },
        };
        return { app, fm, text: () => now };
    }

    it('falls back to Obsidian\'s property writer when a line edit cannot do it', async () => {
        const w = world('---\n"status": [a]\n---\n');
        expect((await setProjectStatus(w.app as never, createTFile('P.md') as never, 'done')).ok).toBe(true);
        expect(w.fm.status).toBe('done');
    });

    it('does not write a note that moved into a protected folder while the write was on its way', async () => {
        for (const text of ['---\nstatus: active\n---\n', '---\n"status": [a]\n---\n']) {
            setActiveProtection(() => ['Locked']);
            const w = world(text);
            const file = createTFile('P.md') as unknown as { path: string };
            w.app.vault.process.mockImplementationOnce(async (_f: TFile, fn: (s: string) => string) => {
                if (text.includes('[')) fn(text);
                file.path = 'Locked/P.md';
                if (!text.includes('[')) expect(fn(text)).toBe(text);
            });
            expect(await setProjectStatus(w.app as never, file as never, 'done')).toEqual({ ok: false, error: 'protected-path' });
            expect(w.fm.status).toBeUndefined();
        }
    });

    it('never writes a protected note', async () => {
        setActiveProtection(() => ['Locked']);
        const w = world('---\nstatus: active\n---\n');
        expect(await setProjectStatus(w.app as never, createTFile('Locked/P.md') as never, 'done')).toEqual({ ok: false, error: 'protected-path' });
        expect(w.app.vault.process).not.toHaveBeenCalled();
    });
});

describe('the button', () => {
    function world(frontmatter: Record<string, unknown>, source = false) {
        const containerEl = document.createElement('div');
        containerEl.innerHTML = '<div class="markdown-source-view"><div class="inline-title"></div></div><div class="markdown-reading-view"><div class="inline-title"></div></div>';
        document.body.append(containerEl);
        const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, { containerEl, file: createTFile('P.md'), getState: () => ({ source }) });
        const app = {
            workspace: { getLeavesOfType: () => [{ view }] },
            metadataCache: { getFileCache: () => ({ frontmatter }) },
        };
        const buttons = new ProjectStatusButtons({ app: app as never, t: () => en });
        buttons.refresh();
        return { containerEl, buttons, frontmatter };
    }
    const drawn = (el: HTMLElement): string[] => Array.from(el.querySelectorAll('.ai-organiser-project-status-button')).map((b) => b.textContent ?? '');

    it('is drawn under the title of a project note only, once, and follows the status', () => {
        const w = world({ 'aio-role': 'project', status: 'active' });
        w.buttons.refresh();
        expect(drawn(w.containerEl)).toEqual(['Project status: Active▾', 'Project status: Active▾']);
        w.frontmatter.status = 'planning';
        w.buttons.refresh();
        expect(drawn(w.containerEl)[0]).toBe('Project status: planning▾');
        w.frontmatter['aio-role'] = 'area';
        w.buttons.refresh();
        expect(drawn(w.containerEl)).toEqual([]);
        expect(drawn(world({ status: 'active' }).containerEl)).toEqual([]);
    });

    it('closes the open list when its button leaves the page', () => {
        const w = world({ 'aio-role': 'project', status: 'active' });
        w.containerEl.querySelector('button')!.click();
        w.frontmatter['aio-role'] = 'area';
        w.buttons.refresh();
        expect(document.querySelector('[role="menu"]')).toBeNull();
    });

    it('keeps the keyboard on the button when the status redraws it', () => {
        const w = world({ 'aio-role': 'project', status: 'active' });
        w.containerEl.querySelector('button')!.focus();
        w.frontmatter.status = 'done';
        w.buttons.refresh();
        expect(document.activeElement).toBe(w.containerEl.querySelector('button'));
        expect(document.activeElement?.textContent).toContain('Done');
    });

    it('leaves Source mode alone', () => {
        const w = world({ 'aio-role': 'project', status: 'processed' }, true);
        expect(w.containerEl.querySelector('.markdown-source-view button')).toBeNull();
        expect(drawn(w.containerEl)).toEqual(['Project status: Not set▾']);
    });

    it('offers four choices by keyboard, with the current one checked', () => {
        const button = document.createElement('button');
        document.body.append(button);
        const pick = vi.fn();
        openStatusMenu(button, t, 'paused', false, pick);
        const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
        expect(items.map((i) => i.querySelector('.ai-organiser-project-status-name')?.textContent)).toEqual(['Active', 'On hold', 'Someday', 'Done']);
        expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false']);
        expect(document.activeElement).toBe(items[1]);
        items[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        expect(document.activeElement).toBe(items[2]);
        items[2].click();
        expect(pick).toHaveBeenCalledWith('someday');
        expect(document.querySelector('[role="menu"]')).toBeNull();
        expect(document.activeElement).toBe(button);
    });

    it('opens as a sheet without descriptions on a phone, and Escape closes it', () => {
        const button = document.createElement('button');
        document.body.append(button);
        openStatusMenu(button, t, '', true, vi.fn());
        expect(document.querySelector('.ai-organiser-project-status-layer-sheet')).not.toBeNull();
        expect(document.querySelector('.ai-organiser-project-status-desc')).toBeNull();
        document.querySelector('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(document.querySelector('[role="menu"]')).toBeNull();
        expect(button.getAttribute('aria-expanded')).toBe('false');
    });
});

describe('hidden properties', () => {
    it('hides the plugin\'s own rows but not the return date, only in the Properties view', () => {
        const css = fs.readFileSync('styles.css', 'utf8');
        expect(css).toContain('.metadata-container .metadata-property[data-property-key^="aio-"]:not([data-property-key="aio-later"])');
    });
});
