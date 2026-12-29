/**
 * "Project status: Active" under the title of a project note (`aio-role: project`), in Live Preview and Reading view;
 * Source mode is left alone. A pick writes the note's `status` and nothing else. The choices open under the button, and
 * at the bottom of the screen on a phone. The button is drawn, never written into the note.
 */
import { App, MarkdownView, Notice, Platform, type Plugin, type TFile } from 'obsidian';
import { PROJECT_STATUS_CHOICES, projectStatusChoice, type ProjectStatusChoice } from '../core/projectStatus';
import { AIO_ROLE_KEY, statusOf } from '../services/projects/projectIndex';
import { setProjectStatus } from '../services/projects/projectStatusWrite';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import type { Translations } from '../i18n/types';

const CLASS = 'ai-organiser-project-status';

export interface ProjectStatusDeps {
    app: App;
    t: () => Translations;
}

/** What is said for a status: one of the four, the note's own word, or "Not set". */
export function statusLabel(t: Translations['projectStatus'], status: string): string {
    const choice = projectStatusChoice(status);
    if (choice) return labelOf(t, choice);
    return status === '' ? t.notSet : status;
}

function labelOf(t: Translations['projectStatus'], choice: ProjectStatusChoice): string {
    return { 'active': t.active, 'on hold': t.onHold, 'someday': t.someday, 'done': t.done }[choice];
}

const tone = (status: string): string => projectStatusChoice(status)?.replace(' ', '-') ?? 'other';

function span(parent: HTMLElement, cls: string, text = ''): HTMLElement {
    const el = parent.ownerDocument.createElement('span');
    el.className = cls;
    el.textContent = text;
    parent.append(el);
    return el;
}

/** Open the list of choices. Returns its close, which is safe to call twice. */
export function openStatusMenu(
    button: HTMLElement, t: Translations['projectStatus'], status: string, phone: boolean,
    pick: (choice: ProjectStatusChoice) => void,
): () => void {
    const doc = button.ownerDocument;
    const layer = doc.createElement('div');
    layer.className = `${CLASS}-layer${phone ? ` ${CLASS}-layer-sheet` : ''}`;
    const menu = doc.createElement('div');
    menu.className = `${CLASS}-menu`;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', t.label);
    if (phone) span(menu, `${CLASS}-menu-title`, t.label).setAttribute('aria-hidden', 'true');
    const current = projectStatusChoice(status);
    const describe: Record<ProjectStatusChoice, string> = { 'active': t.activeDesc, 'on hold': t.notAskedDesc, 'someday': t.notAskedDesc, 'done': t.doneDesc };

    let closed = false;
    const close = (refocus = false): void => {
        if (closed) return;
        closed = true;
        layer.remove();
        button.setAttribute('aria-expanded', 'false');
        if (refocus && button.isConnected) button.focus();
    };
    const items = PROJECT_STATUS_CHOICES.map((choice) => {
        const item = doc.createElement('button');
        item.type = 'button';
        item.className = `${CLASS}-choice`;
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', String(choice === current));
        item.tabIndex = -1;
        span(item, `${CLASS}-dot ${CLASS}-${tone(choice)}`).setAttribute('aria-hidden', 'true');
        const words = span(item, `${CLASS}-words`);
        span(words, `${CLASS}-name`, labelOf(t, choice));
        if (!phone) span(words, `${CLASS}-desc`, describe[choice]);
        span(item, `${CLASS}-check`, choice === current ? '✓' : '').setAttribute('aria-hidden', 'true');
        item.addEventListener('click', () => { close(true); pick(choice); });
        menu.append(item);
        return item;
    });
    menu.addEventListener('keydown', (e) => {
        const at = items.indexOf(doc.activeElement as HTMLButtonElement);
        const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
        if (to !== undefined) { e.preventDefault(); e.stopPropagation(); items[(to + items.length) % items.length].focus(); }
        else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); }
    });
    // A press beside the list closes it
    layer.addEventListener('click', (e) => { if (e.target === layer) close(true); });
    layer.append(menu);
    doc.body.append(layer);
    if (!phone) {
        const at = button.getBoundingClientRect();
        const win = doc.defaultView;
        const below = at.bottom + 6;
        const fits = !win || below + menu.offsetHeight <= win.innerHeight;
        menu.style.top = `${fits ? below : Math.max(0, at.top - 6 - menu.offsetHeight)}px`;
        menu.style.left = `${Math.max(8, Math.min(at.left, (win?.innerWidth ?? at.left + menu.offsetWidth) - menu.offsetWidth - 8))}px`;
    }
    button.setAttribute('aria-expanded', 'true');
    (items[current ? PROJECT_STATUS_CHOICES.indexOf(current) : 0]).focus();
    return () => close();
}

/** Keeps one button in every open view of a project note, and none anywhere else. */
export class ProjectStatusButtons {
    private readonly drawn = new Set<HTMLElement>();
    private closeMenu: (() => void) | null = null;
    private menuButton: HTMLElement | null = null;

    constructor(private readonly deps: ProjectStatusDeps) {}

    register(plugin: Plugin): void {
        const all = (): void => this.refresh();
        plugin.registerEvent(this.deps.app.workspace.on('layout-change', all));
        plugin.registerEvent(this.deps.app.workspace.on('file-open', all));
        plugin.registerEvent(this.deps.app.workspace.on('active-leaf-change', all));
        plugin.registerEvent(this.deps.app.metadataCache.on('changed', all));
        this.deps.app.workspace.onLayoutReady(all);
        plugin.register(() => this.destroy());
    }

    refresh(): void {
        const keep = new Set<HTMLElement>();
        for (const leaf of this.deps.app.workspace.getLeavesOfType('markdown')) {
            const view = leaf.view;
            if (!(view instanceof MarkdownView) || !view.file) continue;
            const frontmatter = this.deps.app.metadataCache.getFileCache(view.file)?.frontmatter;
            if (frontmatter?.[AIO_ROLE_KEY] !== 'project') continue;
            const source = view.getState().source === true;
            for (const title of Array.from(view.containerEl.querySelectorAll<HTMLElement>('.inline-title'))) {
                if (source && title.closest('.markdown-source-view')) continue;
                keep.add(this.draw(title, view.file, statusOf(frontmatter)));
            }
        }
        for (const el of this.drawn) if (!keep.has(el)) el.remove();
        this.drawn.clear();
        for (const el of keep) this.drawn.add(el);
        // The open list belongs to its button: the person moved to another note, or the status changed
        if (this.menuButton && !this.menuButton.isConnected) this.closeMenu?.();
    }

    destroy(): void {
        this.closeMenu?.();
        for (const el of this.drawn) el.remove();
        this.drawn.clear();
    }

    private draw(title: HTMLElement, file: TFile, status: string): HTMLElement {
        const next = title.nextElementSibling as HTMLElement | null;
        const host = next?.classList.contains(CLASS) ? next : title.ownerDocument.createElement('div');
        const key = `${file.path}\n${status}`;
        if (host !== next) { host.className = CLASS; title.after(host); }
        if (host.getAttribute('data-ai-key') === key) return host;
        host.setAttribute('data-ai-key', key);
        const t = this.deps.t().projectStatus;
        const button = title.ownerDocument.createElement('button');
        button.type = 'button';
        button.className = `${CLASS}-button`;
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        span(button, `${CLASS}-dot ${CLASS}-${tone(status)}`).setAttribute('aria-hidden', 'true');
        span(button, `${CLASS}-label`, `${t.label}: `);
        span(button, `${CLASS}-value`, statusLabel(t, status));
        span(button, `${CLASS}-caret`, '▾').setAttribute('aria-hidden', 'true');
        button.addEventListener('click', () => {
            this.closeMenu?.();
            this.menuButton = button;
            this.closeMenu = openStatusMenu(button, t, status, Platform.isPhone, (choice) => { void this.write(file, choice); });
        });
        // A pick redraws the button: the keyboard stays on it
        const focused = host.contains(title.ownerDocument.activeElement);
        host.replaceChildren(button);
        if (focused) button.focus();
        return host;
    }

    private async write(file: TFile, choice: ProjectStatusChoice): Promise<void> {
        const result = await setProjectStatus(this.deps.app, file, choice);
        if (!result.ok) new Notice(formatGuidance(describeError(this.deps.t(), result.error)), 8000);
    }
}
