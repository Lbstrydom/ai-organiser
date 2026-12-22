// @vitest-environment happy-dom
/** Match template layouts: rows per kind of slide, the confirm transaction and its messages. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => {
    const m = await import('./mocks/obsidian');
    class DomModal {
        contentEl: HTMLElement = document.createElement('div');
        titleEl: HTMLElement = document.createElement('div');
        modalEl: HTMLElement = document.createElement('div');
        closed = false;
        constructor(public app: unknown) {}
        open(): void { (this as unknown as { onOpen(): void }).onOpen(); }
        close(): void { this.closed = true; (this as unknown as { onClose(): void }).onClose(); }
    }
    class DomButton {
        buttonEl = document.createElement('button');
        private handler: (() => void) | null = null;
        constructor(parent: HTMLElement) { parent.appendChild(this.buttonEl); this.buttonEl.addEventListener('click', () => this.handler?.()); }
        setButtonText(t: string) { this.buttonEl.textContent = t; return this; }
        setCta() { return this; }
        setIcon() { return this; }
        setDisabled(d: boolean) { this.buttonEl.disabled = d; return this; }
        onClick(cb: () => void) { this.handler = cb; return this; }
    }
    class DomDropdown {
        selectEl = document.createElement('select');
        constructor(parent: HTMLElement) { parent.appendChild(this.selectEl); }
        addOption(value: string, text: string) { const o = document.createElement('option'); o.value = value; o.textContent = text; this.selectEl.appendChild(o); return this; }
        setValue(v: string) { this.selectEl.value = v; return this; }
        onChange(cb: (v: string) => void) { this.selectEl.addEventListener('change', () => cb(this.selectEl.value)); return this; }
    }
    class DomSetting {
        settingEl = document.createElement('div');
        nameEl = document.createElement('div');
        descEl = document.createElement('div');
        controlEl = document.createElement('div');
        constructor(parent: HTMLElement) { this.settingEl.append(this.nameEl, this.descEl, this.controlEl); parent.appendChild(this.settingEl); }
        setName(n: string) { this.nameEl.textContent = n; return this; }
        setDesc(d: string) { this.descEl.textContent = d; return this; }
        addButton(cb: (b: DomButton) => void) { cb(new DomButton(this.controlEl)); return this; }
        addDropdown(cb: (d: DomDropdown) => void) { cb(new DomDropdown(this.controlEl)); return this; }
    }
    return { ...m, Modal: DomModal, Setting: DomSetting, ButtonComponent: DomButton, setIcon: () => undefined };
});

import { SlideTemplateReviewModal } from '../src/ui/modals/SlideTemplateReviewModal';
import { getTranslations } from '../src/i18n';
import { err, ok, type Result } from '../src/core/result';
import type { TemplateProfile } from '../src/services/slideTemplate/templateTypes';
import { deriveBindings } from '../src/services/slideTemplate/templateDeriver';
import { layoutPath, scannedProfile } from './helpers/slideTemplateFixture';

type Opts = { text?: string; cls?: string; attr?: Record<string, string> };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.addClass = function (this: HTMLElement, c: string) { this.classList.add(...c.split(' ')); };
proto.createDiv = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('div', o); };
proto.createSpan = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('span', o); };
proto.empty = function (this: HTMLElement) { this.replaceChildren(); };
proto.setText = function (this: HTMLElement, t: string) { this.textContent = t; };
proto.setAttr = function (this: HTMLElement, k: string, v: string) { this.setAttribute(k, v); };
proto.setCssProps = function (this: HTMLElement, props: Record<string, string>) { for (const [k, v] of Object.entries(props)) this.style.setProperty(k, v); };

const t = getTranslations('en').settings.brand.template;
const settle = () => new Promise((r) => setTimeout(r, 5));

async function open(initial?: TemplateProfile['bindings'], result: Result<void> = ok(undefined)) {
    const { inspection } = await scannedProfile();
    const derived = deriveBindings(inspection);
    if (!derived.ok) throw new Error(derived.error);
    const onConfirm = vi.fn(async (_b: TemplateProfile['bindings']) => result);
    const plugin = { t: getTranslations('en') };
    const modal = new SlideTemplateReviewModal({} as never, plugin as never, { scanned: { path: 'Brand/template.potx', sha256: 'a'.repeat(64), inspection, derivation: derived.value }, initial: initial ?? derived.value.bindings, onConfirm });
    modal.open();
    const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
    const confirm = Array.from(el.querySelectorAll("button")).find((b) => b.textContent === t.confirm) as HTMLButtonElement;
    const select = (label: string) => el.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement;
    return { modal, el, confirm, select, onConfirm, derived: derived.value };
}

beforeEach(() => { vi.clearAllMocks(); });

describe('Match template layouts window', () => {
    it('shows one row per kind of slide, with "Not used" only for optional ones', async () => {
        const { el, select } = await open();
        expect(el.querySelectorAll('select')).toHaveLength(6);
        const values = (s: HTMLSelectElement) => Array.from(s.options).map((o) => o.value);
        expect(values(select(t.archetypes['title-slide']))).not.toContain('');
        expect(values(select(t.archetypes['content-slide']))).not.toContain('');
        expect(values(select(t.archetypes['end-slide']))).toContain('');
        expect(select(t.archetypes['content-slide']).value).toBe(layoutPath(2));
    });

    it('shows the theme colours as named swatches without inline styles beyond the colour variable', async () => {
        const { el } = await open();
        const chips = Array.from(el.querySelectorAll(".ai-organiser-template-swatch-chip")) as HTMLElement[];
        expect(chips.length).toBeGreaterThan(0);
        expect(chips[0].style.getPropertyValue('--ai-organiser-swatch')).toMatch(/^#[0-9A-F]{6}$/i);
        // A group is named by aria-labelledby (nameContainer), never aria-label: Obsidian draws a hint box over an aria-label container.
        const group = el.querySelector('.ai-organiser-template-swatches') as HTMLElement;
        expect(group.getAttribute('role')).toBe('group');
        expect(group.hasAttribute('aria-label')).toBe(false);
        const nameId = group.getAttribute('aria-labelledby') as string;
        expect(nameId).toBeTruthy();
        expect(el.querySelector(`#${nameId}`)?.textContent).toBe(t.coloursLabel);
    });

    it('confirms the chosen layouts and closes once the save succeeded', async () => {
        const { modal, confirm, select, onConfirm } = await open();
        const end = select(t.archetypes['end-slide']);
        end.value = '';
        end.dispatchEvent(new Event('change'));
        confirm.click();
        await settle();
        expect(onConfirm).toHaveBeenCalledTimes(1);
        const sent = onConfirm.mock.calls[0][0];
        expect(sent['end-slide']).toBeUndefined();
        expect(sent['content-slide']?.layoutPath).toBe(layoutPath(2));
        expect((modal as unknown as { closed: boolean }).closed).toBe(true);
    });

    it('stays open and says why when the file changed during the review', async () => {
        const { modal, el, confirm } = await open(undefined, err('slide-template-changed'));
        confirm.click();
        await settle();
        expect((modal as unknown as { closed: boolean }).closed).toBe(false);
        expect(el.querySelector('.ai-organiser-template-message')?.textContent).toBe(t.changedDuringReview);
        expect(confirm.disabled).toBe(false);
    });

    it('stays open and says so when saving failed', async () => {
        const { el, confirm } = await open(undefined, err('save-failed'));
        confirm.click();
        await settle();
        expect(el.querySelector('.ai-organiser-template-message')?.textContent).toBe(t.saveFailed);
    });

    it('cannot confirm without a content layout', async () => {
        const { derived } = await open();
        const { confirm, onConfirm } = await open({ ...derived.bindings, 'content-slide': undefined });
        expect(confirm.disabled).toBe(true);
        confirm.click();
        await settle();
        expect(onConfirm).not.toHaveBeenCalled();
    });

    it('confirms only once while a save is in flight', async () => {
        const { confirm, onConfirm } = await open();
        confirm.click();
        confirm.click();
        await settle();
        expect(onConfirm).toHaveBeenCalledTimes(1);
    });
});
