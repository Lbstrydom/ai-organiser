/** Cluster D: one inbox entry in the menu, filing next to it only while on, one meaning per icon, and the old names still found. */
import { describe, expect, it, vi } from 'vitest';
import { ACTIONS, ACTION_BY_ID, actionName } from '../src/core/actionRegistry';
import { MENU_GROUPS, MENU_GROUP_MAX, type MenuFact } from '../src/core/menuGroups';
import { planMenu, type MenuPorts } from '../src/ui/menuPlan';
import { buildCommandCategories } from '../src/ui/modals/CommandPickerModal';
import { inboxStrip } from '../src/services/process/inboxStrip';
import { en } from '../src/i18n/en';

const menuOf = (id: string) => ACTION_BY_ID.get(id)!.menu;

describe('the inbox in the menu', () => {
    it('the three inbox items leave the menu and stay in the picker and Ctrl+P by their own names', () => {
        for (const id of ['sweep-inbox', 'process-capture-inbox', 'review-captures']) expect(menuOf(id), id).toBe('search-only');
        const all = buildCommandCategories(en, vi.fn()).find((c) => c.id === 'all')!.commands.map((c) => c.id);
        for (const id of ['sweep-inbox', 'process-capture-inbox', 'review-captures']) expect(all, id).toContain(id);
        expect(actionName(en, 'sweep-inbox')).toBe('Find tasks in inbox');
        expect(actionName(en, 'process-capture-inbox')).toBe('Read new captures');
        expect(actionName(en, 'review-captures')).toBe('Review captures');
    });

    it('Process my inbox is one daily action in the tasks group, and the old names are search words on it', () => {
        const def = ACTION_BY_ID.get('process-inbox')!;
        expect(def.kind).toBe('daily');
        expect(def.menu).toMatchObject({ group: 'tasks', scope: 'global' });
        expect(actionName(en, 'process-inbox')).toBe('Process my inbox');
        for (const w of ['find tasks in inbox', 'read new captures', 'review captures']) expect(def.synonyms, w).toContain(w);
    });

    it('What is waiting for me is a daily action and the first of its group', () => {
        expect(ACTION_BY_ID.get('open-process')!.kind).toBe('daily');
        const tasks = ACTIONS.filter((a) => a.menu && a.menu !== 'search-only' && a.menu.group === 'tasks');
        expect(tasks[0].id).toBe('open-process');
    });

    it('the tasks group declares nine actions or fewer, and no limit was raised', () => {
        const declared = ACTIONS.filter((a) => a.menu && a.menu !== 'search-only' && a.menu.group === 'tasks');
        expect(declared.length).toBeLessThanOrEqual(9);
        expect(MENU_GROUP_MAX).toEqual({ meetings: 11, tasks: 9, write: 10, slides: 10, find: 10, web: 10, export: 10 });
    });
});

describe('File this note in the menu', () => {
    const def = ACTION_BY_ID.get('file-note')!;
    it('is in the tasks group, on the clicked note, and only while filing is on', () => {
        expect(def.menu).toMatchObject({ group: 'tasks', scope: 'item' });
        expect((def.menu as unknown as { on: MenuFact[] }).on).toEqual(expect.arrayContaining(['meeting', 'note']));
        expect(def.menuWhen?.({ noteFiling: true })).toBe(true);
        expect(def.menuWhen?.({ noteFiling: false })).toBe(false);
        expect(def.menuWhen?.({})).toBe(false);
    });
    const ports = (filing: boolean): MenuPorts => ({
        kind: 'file', facts: new Set<MenuFact>(['meeting', 'note']), isOpenFile: false, contributions: [], commandReady: () => true, acceptsFile: () => true,
        offered: (d) => !d.menuWhen || d.menuWhen({ noteFiling: filing }), label: (d) => d.id, runOnFile: vi.fn(), runOnOpen: vi.fn(), runCommand: vi.fn(),
    });
    it('a meeting note\'s top items: review, file, update, copy with filing on; as before with filing off', () => {
        const on = planMenu(ports(true));
        expect(on.top.map((a) => a.id)).toEqual(['review-meeting-actions', 'file-note', 'copy-meeting-actions', 'export-meeting-docx']);
        const off = planMenu(ports(false));
        expect(off.top.map((a) => a.id)).toEqual(['review-meeting-actions', 'copy-meeting-actions', 'export-meeting-docx', 'regenerate-meeting-summary']);
        expect(off.groups.flatMap((g) => g.onItem.map((a) => a.id))).not.toContain('file-note');
    });
});

describe('one meaning per icon', () => {
    it('no two daily actions of one menu group share an icon', () => {
        for (const { id } of MENU_GROUPS) {
            const mine = ACTIONS.filter((a) => a.kind === 'daily' && a.menu && a.menu !== 'search-only' && a.menu.group === id);
            const seen = new Map<string, string>();
            for (const a of mine) {
                expect(seen.get(a.icon), `${id}: ${a.id} repeats the icon of ${seen.get(a.icon)}`).toBeUndefined();
                seen.set(a.icon, a.id);
            }
        }
    });
    it('the plan\'s icons', () => {
        const icon = (id: string) => ACTION_BY_ID.get(id)!.icon;
        expect([icon('open-process'), icon('review-meeting-actions'), icon('process-inbox'), icon('file-note')]).toEqual(['list-todo', 'list-checks', 'inbox', 'folder-input']);
        expect([icon('sweep-inbox'), icon('process-capture-inbox'), icon('review-captures')]).toEqual(['search-check', 'scan-text', 'clipboard-check']);
        expect(MENU_GROUPS.find((g) => g.id === 'tasks')!.icon).toBe('inbox');
    });
});

describe('the inbox strip', () => {
    it('counts meeting notes, captures to read and other notes, and offers the two existing commands', () => {
        const s = inboxStrip({ meetings: 15, captures: 3, other: 10 }, { capture: true, sweep: true }, en.process)!;
        expect(s.summary).toBe('28 notes: 15 meeting notes, 3 recordings to read, 10 other notes');
        expect(s.buttons).toEqual([{ id: 'process-capture-inbox', label: 'Read captures (3)' }, { id: 'sweep-inbox', label: 'Find tasks in 10 notes' }]);
    });
    it('a feature that is off shows no button, and nothing to read or find shows none either', () => {
        expect(inboxStrip({ meetings: 2, captures: 3, other: 10 }, { capture: false, sweep: true }, en.process)!.buttons.map((b) => b.id)).toEqual(['sweep-inbox']);
        expect(inboxStrip({ meetings: 2, captures: 0, other: 0 }, { capture: true, sweep: true }, en.process)!.buttons).toEqual([]);
    });
    it('says one note in the singular and shows nothing for an empty inbox', () => {
        expect(inboxStrip({ meetings: 0, captures: 0, other: 1 }, { capture: true, sweep: true }, en.process)!.summary).toBe('1 note: 1 other note');
        expect(inboxStrip({ meetings: 0, captures: 0, other: 0 }, { capture: true, sweep: true }, en.process)).toBeNull();
    });
});

describe('the picker\'s first row', () => {
    it('while something waits, the first section is one row that opens the waiting page; with nothing waiting there is none', () => {
        const open = vi.fn();
        const cats = buildCommandCategories(en, vi.fn(), [], { waiting: { count: 27, open } });
        expect(cats[0].id).toBe('waiting');
        expect(cats[0].commands.map((c) => c.name)).toEqual(["What's waiting for me (27)"]);
        cats[0].commands[0].callback();
        expect(open).toHaveBeenCalledOnce();
        expect(buildCommandCategories(en, vi.fn(), [], { waiting: { count: 0, open } }).map((c) => c.id)).not.toContain('waiting');
    });
});
