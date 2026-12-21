// @vitest-environment happy-dom
/** Full or brief by part in "Update this meeting note": the section, its states, focus mode, saving and the remake. Invented meeting. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) { this.modalEl.setAttribute('role', 'dialog'); }
        setTitle(t: string): void { this.modalEl.setAttribute('aria-label', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); this.onClose(); }
    }
    return { ...real, Modal: DomModal };
});

import { en } from '../src/i18n/en';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { err, ok, type Result } from '../src/core/result';
import { partsOf, type MeetingPart } from '../src/services/meetingPipeline/meetingParts';
import { PartChoices, type PartChoicesPorts } from '../src/services/meetingPipeline/noteChanges/partChoices';
import { NoteChangesService } from '../src/services/meetingPipeline/noteChanges/noteChangesService';
import { MeetingNoteChangesModal } from '../src/ui/modals/MeetingNoteChangesModal';
import type { PartsOffer } from '../src/ui/modals/meetingPartsSection';
import { partCoverageOn } from '../src/services/plaudImport/plaudGate';
import { installObsidianDomShims } from './helpers/obsidianDom';

const t = en.noteChanges;
const NOTE = ['---', 'aio-meeting-id: 11111111-2222-4333-8444-555555555555', 'aio-note-type: meeting', '---', '', '## Actions', ''].join('\n');
const READING: MeetingPart[] = [
    { id: 'T1', title: 'Opening', spans: [[0, 300]], brief: 'The chair opened.' },
    { id: 'T2', title: 'Budget', spans: [[300, 2700], [4200, 4800]], brief: null },
    { id: 'T3', title: 'Garden', spans: [[2700, 4200]], brief: 'The garden is planned.' },
];

interface World { note: string; reading: MeetingPart[] | null; saveError: string | null; readError: boolean; remade: number; offer: PartsOffer }
function world(over: Partial<World> = {}): World {
    const w: World = { note: NOTE, reading: READING, saveError: null, readError: false, remade: 0, offer: undefined as never, ...over };
    const ports: PartChoicesPorts = {
        readNote: async () => (w.readError ? err('x') : ok(w.note)),
        meetingOf: () => 'm1',
        readingParts: async () => w.reading,
        editNote: async (_p, _b, recompute): Promise<Result<void>> => {
            if (w.saveError) return err(w.saveError);
            const r = recompute(w.note);
            if (!r.ok) return r;
            w.note = r.value;
            return ok(undefined);
        },
    };
    w.offer = { service: new PartChoices(ports), remake: () => { w.remade++; } };
    return w;
}
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); };
const noChanges = (): NoteChangesService => ({ read: vi.fn(), prepare: vi.fn(), save: vi.fn(), refresh: vi.fn() }) as unknown as NoteChangesService;

async function open(w: World | null): Promise<MeetingNoteChangesModal> {
    const modal = new MeetingNoteChangesModal({} as never, { t: en } as never, noChanges(), 'M/board.md', undefined, w?.offer);
    modal.open();
    await flush();
    return modal;
}
const group = (): HTMLElement | null => document.querySelector(`details[aria-label="${t.partsTitle}"]`);
const nameOf = (el: HTMLElement): string | null => document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ?? null;
const rows = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('[role="radiogroup"]'));
const radio = (row: HTMLElement, label: string): HTMLInputElement => Array.from(row.querySelectorAll('label')).find((l) => l.textContent === label)!.querySelector('input')!;
const button = (text: string): HTMLButtonElement => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text)!;

beforeEach(() => { installObsidianDomShims(); document.body.empty?.(); document.body.innerHTML = ''; });

describe('the section', () => {
    it('is not there without the offer, and the offer needs its setting, the window and the standard style', async () => {
        await open(null);
        expect(group()).toBeNull();
        const on = { ...DEFAULT_SETTINGS, enabledFeatures: undefined, meetingReadWhole: true, meetingNoteChanges: true, meetingPartCoverage: true } as AIOrganiserSettings;
        const gate = (s: Partial<AIOrganiserSettings>): boolean => partCoverageOn({ ...on, ...s } as never);
        expect(gate({ meetingPartCoverage: false })).toBe(false);
        expect(gate({ meetingNoteChanges: false })).toBe(false);
        expect(gate({ minutesStyle: 'smart-brevity' } as never)).toBe(false);
    });

    it('lists the parts of the last reading as labelled switches, full first; a part without a short version cannot be brief', async () => {
        const w = world();
        await open(w);
        expect(group()).not.toBeNull();
        expect((group() as HTMLDetailsElement).open).toBe(false);
        expect(rows().map(nameOf)).toEqual(['Opening', 'Budget', 'Garden']);
        for (const r of rows()) expect(radio(r, t.partsFull).checked).toBe(true);
        expect(radio(rows()[1], t.partsBrief).disabled).toBe(true);
        expect(rows()[1].textContent).toContain(t.partsNoShort);
        expect(rows()[1].textContent).toContain('05:00–45:00, 1:10:00–1:20:00');
        expect(button(t.partsRemake).disabled).toBe(false);
    });

    it('says when no parts are known yet', async () => {
        await open(world({ reading: null }));
        expect(group()!.textContent).toContain(t.partsEmpty);
        expect(rows()).toEqual([]);
    });

    it('saves the choices in the note, closes and runs the remake', async () => {
        const w = world();
        await open(w);
        const brief = radio(rows()[2], t.partsBrief);
        brief.checked = true;
        brief.dispatchEvent(new Event('change'));
        button(t.partsRemake).click();
        await flush();
        expect(w.remade).toBe(1);
        expect(document.querySelector('[role="dialog"]')).toBeNull();
        expect(partsOf(w.note)).toEqual({ kind: 'valid', parts: [
            { id: 'T1', choice: 'full', title: 'Opening', spans: [[0, 300]] },
            { id: 'T2', choice: 'full', title: 'Budget', spans: [[300, 2700], [4200, 4800]] },
            { id: 'T3', choice: 'brief', title: 'Garden', spans: [[2700, 4200]] },
        ] });
    });

    it('focus mode makes the unticked parts brief, and a part without a short version stays full', async () => {
        const w = world();
        await open(w);
        button(t.partsFocus).click();
        const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(`.ai-organiser-meeting-parts input[type="checkbox"]`));
        expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([[true, false], [true, true], [true, false]]);
        boxes[0].checked = false;
        boxes[2].checked = true;
        button(t.partsUse).click();
        expect(rows().map((r) => radio(r, t.partsBrief).checked)).toEqual([true, false, false]);
        button(t.partsRemake).click();
        await flush();
        expect(partsOf(w.note).kind === 'valid' && (partsOf(w.note) as { parts: Array<{ choice: string }> }).parts.map((p) => p.choice)).toEqual(['brief', 'full', 'full']);
    });

    it('with one part there is nothing to focus on', async () => {
        await open(world({ reading: [READING[0]] }));
        expect(rows()).toHaveLength(1);
        expect(Array.from(document.querySelectorAll('button')).some((b) => b.textContent === t.partsFocus)).toBe(false);
    });

    it('shows the kept choices of the note', async () => {
        const w = world({ note: NOTE.replace('aio-note-type: meeting\n', 'aio-note-type: meeting\naio-parts:\n  - "T1 brief 00:00-05:00 Opening"\n  - "T3 brief 45:00-1:10:00 Garden"\n') });
        await open(w);
        expect(rows().map((r) => radio(r, t.partsBrief).checked)).toEqual([true, false, true]);
    });

    it('a save that fails keeps the window open and the choices as set', async () => {
        const w = world({ saveError: 'protected-path' });
        await open(w);
        const brief = radio(rows()[0], t.partsBrief);
        brief.checked = true;
        brief.dispatchEvent(new Event('change'));
        button(t.partsRemake).click();
        await flush();
        expect(w.remade).toBe(0);
        expect(document.querySelector('[role="dialog"]')).not.toBeNull();
        expect(group()!.querySelector('[role="alert"]')!.textContent).toContain(en.guidance['meeting-parts-save-failed'].message);
        expect(radio(rows()[0], t.partsBrief).checked).toBe(true);
        expect(w.note).toBe(NOTE);
    });

    it('a value that cannot be read is shown as such, never rewritten, until Start over', async () => {
        const bad = NOTE.replace('aio-note-type: meeting\n', 'aio-note-type: meeting\naio-parts: sometimes\n');
        const w = world({ note: bad });
        await open(w);
        expect(rows()).toEqual([]);
        expect(group()!.textContent).toContain(en.guidance['meeting-parts-invalid'].message);
        expect(w.note).toBe(bad);
        button(t.partsStartOver).click();
        await flush();
        expect(partsOf(w.note)).toMatchObject({ kind: 'valid' });
        expect(rows()).toHaveLength(3);
    });

    it('a list that cannot be read offers Try again', async () => {
        const w = world({ readError: true });
        await open(w);
        expect(group()!.textContent).toContain(en.guidance['meeting-parts-unreadable'].message);
        w.readError = false;
        button(t.partsTryAgain).click();
        await flush();
        expect(rows()).toHaveLength(3);
    });
});

describe('the wiring', () => {
    it('the offer reads the note and the record, and its remake reuses the reading', async () => {
        const { partsOfferFor } = await import('../src/commands/plaudImportCommands');
        const regenerate = vi.fn(async () => ({ ok: true, value: { newActions: 0 } }));
        const plugin = {
            t: en, settings: DEFAULT_SETTINGS,
            app: { vault: { getFileByPath: (p: string) => ({ path: p }) } },
            plaudImport: {
                processing: { readText: async () => ok(NOTE), readingParts: async () => READING, regenerate },
                names: { meetingOf: () => 'm1' },
            },
        };
        const offer = partsOfferFor(plugin as never, 'M/board.md')!;
        const view = await offer.service.load('M/board.md');
        expect(view.ok && view.value.source).toBe('record');
        offer.remake();
        await flush();
        expect(regenerate).toHaveBeenCalledWith('M/board.md', undefined, { reuse: true });
    });
});
