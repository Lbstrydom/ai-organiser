/**
 * The action registry (docs/plans/navigation-discoverability.md, Phase 2).
 *
 * - Classification harness: every command any registrar can register, with every feature on,
 *   on desktop and on mobile, is either an action or a declared hidden command. Nothing can
 *   become palette-only again by accident.
 * - One label: each registered command's palette name is its registry label.
 * - Migration oracle: the picker lists the Phase 1 actions, unchanged, plus exactly the enumerated
 *   additions; only their placement moved (stages became the All actions filter).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { Platform } from 'obsidian';
import { inert } from './helpers/inert';
import { ACTIONS, ACTION_BY_ID, HIDDEN_COMMANDS, actionName, readsOpenNote } from '../src/core/actionRegistry';
import { REGISTER_BY_FEATURE } from '../src/commands/index';
import { registerProcessCommands } from '../src/commands/processCommands';
import { registerFilingCommands } from '../src/commands/filingCommands';
import { registerRhythmCommands } from '../src/commands/rhythmCommands';
import { buildCommandCategories } from '../src/ui/modals/CommandPickerModal';
import { FEATURE_REGISTRY } from '../src/core/features';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { MENU_GROUPS, MENU_GROUP_MAX, type ActionMenu } from '../src/core/menuGroups';
import { TABLE_IDS } from '../src/core/noteKind';
import { snapshotPickerTree, type LeafRow } from './helpers/pickerTreeSnapshot';

type Registrar = (plugin: never) => void;

/** Run registrars against a fake plugin and record every addCommand call, duplicates included. */
function collectAll(registrars: readonly Registrar[]): Array<{ id: string; name: string }> {
    const commands: Array<{ id: string; name: string }> = [];
    const settings = { ...DEFAULT_SETTINGS, featureFlags: Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, true])) };
    const plugin = new Proxy({
        t: en,
        settings,
        addCommand: (c: { id: string; name: string }) => { commands.push({ id: c.id, name: c.name }); return c; },
    } as Record<string | symbol, unknown>, {
        get: (target, key) => (key in target ? target[key] : inert()),
    });
    for (const register of registrars) register(plugin as never);
    return commands;
}

/** The same calls keyed by id (for the checks that need a lookup). */
function collect(registrars: readonly Registrar[]): Map<string, string> {
    return new Map(collectAll(registrars).map((c) => [c.id, c.name]));
}

const ALL_REGISTRARS: Registrar[] = [
    ...Object.values(REGISTER_BY_FEATURE).flat() as Registrar[],
    registerProcessCommands as Registrar,
    registerFilingCommands as Registrar,
    registerRhythmCommands as Registrar,
];

const setPlatform = (mobile: boolean): void => {
    Object.assign(Platform, { isMobile: mobile, isMobileApp: mobile, isDesktop: !mobile, isDesktopApp: !mobile });
};
afterEach(() => setPlatform(false));

function registeredOn(mobile: boolean): Array<{ id: string; name: string }> {
    setPlatform(mobile);
    const calls = collectAll(ALL_REGISTRARS);
    setPlatform(false);
    return calls;
}

/** main.ts registers the picker command itself; read its id from the source rather than assume it. */
function mainRegisteredIds(): string[] {
    const src = readFileSync('src/main.ts', 'utf8');
    return [...src.matchAll(/this\.addCommand\(\{\s*id: '([^']+)'/g)].map((m) => m[1]);
}

/** Ids that are neither an action nor a declared hidden command. */
function unclassified(ids: Iterable<string>): string[] {
    return [...ids].filter((id) => !ACTION_BY_ID.has(id) && !(id in HIDDEN_COMMANDS)).sort();
}

describe('an action that takes the open note says so', () => {
    it('every command that picks a project from the open note', () => {
        const source = readFileSync('src/commands/aiWorkspaceCommands.ts', 'utf8');
        const ids = [...source.matchAll(/id: '([\w-]+)',(?:(?!id: ')[\s\S])*?callback: \(\) => chooseProject/g)].map((m) => m[1]);
        expect(ids).toHaveLength(4);
        for (const id of ids) expect(readsOpenNote(ACTION_BY_ID.get(id)!), id).toBe(true);
        expect(readsOpenNote(ACTION_BY_ID.get('open-welcome')!)).toBe(false);
    });
});

describe('classification: every registered command is an action or declared hidden', () => {
    const desktop = registeredOn(false);
    const mobile = registeredOn(true);
    const registered = new Map<string, string>([...mobile, ...desktop].map((c) => [c.id, c.name]));
    for (const id of mainRegisteredIds()) registered.set(id, '(main.ts)');

    it('main.ts registers exactly the picker, welcome, guide and model name commands (observed from its source)', () => {
        expect(mainRegisteredIds()).toEqual(['open-picker', 'open-welcome', 'open-feature-guide', 'replace-model-name']);
    });

    it('no command id is registered twice on one platform', () => {
        for (const calls of [desktop, mobile]) {
            const ids = calls.map((c) => c.id);
            expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
        }
    });

    it('finds the commands (positive control: the harness really collects)', () => {
        expect(registered.size).toBeGreaterThan(90);
        expect(registered.has('resume-offload')).toBe(true); // desktop-only registration
    });

    it('leaves nothing unclassified', () => {
        expect(unclassified(registered.keys())).toEqual([]);
    });

    it('every action and every hidden id is really registered (no stale entries)', () => {
        for (const def of ACTIONS) expect(registered.has(def.id), def.id).toBe(true);
        for (const id of Object.keys(HIDDEN_COMMANDS)) expect(registered.has(id), id).toBe(true);
    });

    it('no id is both an action and hidden, and no action is listed twice', () => {
        for (const id of Object.keys(HIDDEN_COMMANDS)) expect(ACTION_BY_ID.has(id), id).toBe(false);
        expect(new Set(ACTIONS.map((a) => a.id)).size).toBe(ACTIONS.length);
    });

    it('each action command is named by its registry label in Ctrl+P, on both platforms', () => {
        for (const c of [...desktop, ...mobile]) {
            if (ACTION_BY_ID.has(c.id)) expect(c.name, c.id).toBe(actionName(en, c.id));
        }
    });

    it('catches an unclassified command under a default-off feature', () => {
        const offFeature = FEATURE_REGISTRY.find((f) => !f.defaultOn && !f.core)!;
        expect(offFeature).toBeDefined();
        const extra: Registrar = (p) => { (p as { addCommand: (c: unknown) => void }).addCommand({ id: 'sneaky-off-feature', name: 'Sneaky' }); };
        expect(unclassified(collect([extra]).keys())).toEqual(['sneaky-off-feature']);
    });

    it('catches an unclassified command inside a desktop-only branch', () => {
        const desktopOnly: Registrar = (p) => {
            if (!Platform.isDesktopApp) return;
            (p as { addCommand: (c: unknown) => void }).addCommand({ id: 'sneaky-desktop', name: 'Sneaky' });
        };
        setPlatform(true);
        expect(collect([desktopOnly]).size).toBe(0);
        setPlatform(false);
        expect(unclassified(collect([desktopOnly]).keys())).toEqual(['sneaky-desktop']);
    });
});

describe('registry shape', () => {
    it('every label and description resolves to a non-empty English string', () => {
        const desc = en.modals.commandPicker.descriptions;
        for (const def of ACTIONS) {
            expect(typeof en.commands[def.labelKey], def.id).toBe('string');
            expect(actionName(en, def.id).length, def.id).toBeGreaterThan(0);
            expect((desc[def.descKey] || def.descFallback).length, def.id).toBeGreaterThan(0);
        }
    });

    it('setup actions are kind setup', () => {
        for (const def of ACTIONS) if (def.id.startsWith('setup-')) expect(def.kind, def.id).toBe('setup');
    });

    it('actionName throws on an unknown id (a bug, never a silent blank)', () => {
        expect(() => actionName(en, 'no-such-action')).toThrow();
    });

    it('the registry imports nothing from src/commands (no cycle)', () => {
        const src = readFileSync('src/core/actionRegistry.ts', 'utf8');
        expect(src).not.toMatch(/from '\.\.\/commands/);
    });
});

describe('the right-click menu: every action says where it goes', () => {
    const placed = ACTIONS.flatMap((d) => (d.menu && d.menu !== 'search-only' ? [{ def: d, menu: d.menu as ActionMenu }] : []));
    const inGroup = (id: string) => placed.filter((p) => p.menu.group === id).map((p) => p.def);

    it('every daily action has a group or says it is search only', () => {
        expect(ACTIONS.filter((d) => d.kind === 'daily' && !d.menu).map((d) => d.id)).toEqual([]);
        expect(placed.length).toBeGreaterThan(40); // positive control
    });
    it('no setup action is in the menu', () => {
        expect(placed.filter((p) => p.def.kind === 'setup').map((p) => p.def.id)).toEqual([]);
    });
    it('no group is empty or above its limit with every feature on, its own settings all on or all off, and its labels are unique', () => {
        const allOn = { meetingDocuments: true, meetingAddTranscript: true, meetingNoteChanges: true, meetingReadWhole: true };
        for (const settings of [{}, allOn]) {
            for (const { id } of MENU_GROUPS) {
                const names = inGroup(id).filter((d) => !d.shownWhen || d.shownWhen(settings)).map((d) => actionName(en, d.id));
                expect(names.length, id).toBeGreaterThan(0);
                expect(names.length, id).toBeLessThanOrEqual(MENU_GROUP_MAX[id]);
                expect(new Set(names).size, id).toBe(names.length);
            }
        }
        // Positive control: all on, the meetings group is full (Share and Add to this meeting each stand for two items)
        expect(inGroup('meetings').filter((d) => !d.shownWhen || d.shownWhen(allOn))).toHaveLength(MENU_GROUP_MAX.meetings);
    });
    it('everything about a meeting is in the meetings group, except its Word export', () => {
        const meeting = placed.filter((p) => p.def.feature === 'plaud-import' && p.def.id !== 'export-meeting-docx');
        expect(meeting.length).toBeGreaterThan(5); // positive control
        expect(meeting.filter((p) => p.menu.group !== 'meetings').map((p) => p.def.id)).toEqual([]);
    });
    it('an action that works only on the clicked thing says on what', () => {
        expect(placed.filter((p) => p.menu.scope === 'item' && !p.menu.on?.length).map((p) => p.def.id)).toEqual([]);
    });
    it('the rows of the menu are actions, or items a feature offers for the clicked thing itself', () => {
        const ofProviders = ['ask-ai-selection', 'translate-selection', 'highlight-selection', 'remove-highlight', 'drop-selection-pending', 'protect-folder', 'change-protection', 'open-sketch-page'];
        expect(TABLE_IDS.filter((id) => !ACTIONS.some((d) => d.id === id) && !ofProviders.includes(id))).toEqual([]);
    });
});

describe('migration oracle: the Phase 1 actions plus the enumerated additions, unchanged', () => {
    const phase1: LeafRow[] = JSON.parse(readFileSync('tests/fixtures/navigation/picker-tree-phase1.json', 'utf8'));
    const rows = snapshotPickerTree(buildCommandCategories(en, () => {}, [], { settings: { meetingDocuments: true, meetingAddTranscript: true } }));
    // The picker lists each action once, plus the default Pinned cross-listings.
    const current = new Map(rows.filter((r) => r.category !== 'pinned').map((r) => [r.id, r]));
    /** Public commands that were palette-only before Phase 2, plus the AI workspaces settings action (Phase 3), the live pack refresh, the reviewed aio-status move and Import from Claude. */
    const ADDED = [
        'newsletter-regenerate-audio', 'refresh-task-status', 'copy-combined-google-script',
        'ensure-note-structure', 'quick-add-text-pending', 'quick-add-url-pending', 'drop-selection-pending',
        'manage-index', 'notebooklm-toggle-selection', 'notebooklm-clear-selection', 'notebooklm-open-export-folder',
        'open-ai-workspaces-settings', 'open-welcome', 'open-feature-guide', 'refresh-ai-live-pack', 'move-ai-status-marks',
        'import-from-claude', 'new-meeting-note', 'note-for-meeting', 'open-claude-import-settings', 'import-plaud-meetings', 'import-meeting-transcript', 'check-plaud-recordings', 'regenerate-meeting-summary', 'review-meeting-actions', 'copy-meeting-actions', 'export-meeting-docx', 'name-meeting-speakers', 'open-plaud-import-settings', 'share-meeting', 'add-to-meeting', 'replace-model-name', 'file-note', 'bring-back-on', 'link-earlier-meetings', 'same-meeting-as', 'weekly-review', 'process-inbox',
    ];
    /** Labels changed since, to name the outcome and where it goes (docs/features/platform.md). */
    const RENAMED: Record<string, Partial<LeafRow>> = {
        'narrate-note': { name: 'Create audio narration' },
        'open-process': { name: "What's waiting for me", anyOfFeatures: ['plaud-import', 'capture-inbox', 'inbox-sweep', 'ai-workspaces'] },
        'process-capture-inbox': { name: 'Read new captures' },
        'sweep-inbox': { name: 'Find tasks in inbox' },
        'adopt-project': { name: 'Make this note a project' },
        'presentation-chat': { name: 'Create slides or a presentation' },
        'build-presentation-from-storyline': { name: 'Create slides from this outline', requires: 'storyline-note' },
    };
    const phase1Ids = new Set(phase1.filter((r) => r.category !== 'pinned').map((r) => r.id));

    it('lists exactly the Phase 1 actions plus the additions, each once', () => {
        expect([...current.keys()].sort()).toEqual([...phase1Ids, ...ADDED].sort());
        expect(rows.filter((r) => r.category !== 'pinned').length).toBe(current.size);
    });

    it('keeps every Phase 1 action\'s name, owner, stage, requirement, platform and gates', () => {
        const strip = (r: LeafRow) => ({ ...r, category: undefined, group: undefined });
        for (const old of phase1) {
            if (old.category === 'pinned') continue;
            expect(strip(current.get(old.id)!), old.id).toEqual({ ...strip(old), ...(RENAMED[old.id] ?? {}) });
        }
    });

    it('each addition carries its command\'s label and owning feature', () => {
        for (const id of ADDED) {
            const row = current.get(id)!;
            expect(row.name).toBe(actionName(en, id));
            expect(row.feature).toBe(ACTION_BY_ID.get(id)!.feature);
        }
    });
});
