/**
 * The live side of the cascading menu (src/ui/menuPorts.ts): whether a command can run now, the
 * open note's focus, what a clicked file is, and the clicked target reaching the runner.
 */
import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { QUIET_PORTS } from './helpers/quietPorts';
import { commandReady, focusOpenNote, isEmptyNote, menuFactsOf, menuPortsFor, type MenuHost } from '../src/ui/menuPorts';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { readTextMarks } from '../src/services/textMarks';
import type { MenuFact } from '../src/core/menuGroups';

const file = (path: string): TFile => Object.assign(new TFile(), { path, extension: path.split('.').pop()!, name: path });
interface Setup { open?: TFile | null; shownIn?: TFile | null; focused?: boolean; mode?: string; text?: string; commands?: Record<string, unknown>; cache?: unknown }
function app(o: Setup) {
    const leaf = { view: { file: o.shownIn === undefined ? o.open : o.shownIn, editor: { getValue: () => o.text ?? '' }, getMode: () => o.mode ?? 'source' } };
    const setActiveLeaf = vi.fn();
    const a = {
        workspace: { getActiveFile: () => o.open ?? null, getMostRecentLeaf: () => leaf, activeEditor: o.focused === false ? null : {}, setActiveLeaf },
        metadataCache: { getFileCache: () => o.cache ?? null },
        ...(o.commands ? { commands: { commands: Object.fromEntries(Object.entries(o.commands).map(([k, v]) => [`ai-organiser:${k}`, v])) } } : {}),
    };
    return { a: a as unknown as App, leaf, setActiveLeaf };
}
const note = file('A.md');

describe('commandReady', () => {
    it('a plain command is ready; a check decides; unknown is no', () => {
        const { a } = app({ commands: { plain: { callback: () => {} }, yes: { checkCallback: () => true }, no: { checkCallback: () => false }, odd: {}, boom: { checkCallback: () => { throw new Error('x'); } } } });
        expect(['plain', 'yes', 'no', 'odd', 'boom', 'missing'].map((id) => commandReady(a, id))).toEqual([true, true, false, false, false, false]);
        expect(commandReady(app({}).a, 'plain')).toBe(false); // no command manager
    });
    it('only checks, never runs', () => {
        const checkCallback = vi.fn(() => true);
        commandReady(app({ commands: { x: { checkCallback } } }).a, 'x');
        expect(checkCallback.mock.calls).toEqual([[true]]);
    });
    it('an editor command while the file list has the focus is judged on the open note\'s own view', () => {
        const commands = { ed: { editorCallback: () => {}, checkCallback: () => false } };
        const ready = (o: Setup) => commandReady(app({ commands, focused: false, ...o }).a, 'ed');
        expect(ready({ open: note })).toBe(true);
        expect(ready({ open: note, mode: 'preview' })).toBe(false);
        expect(ready({ open: note, shownIn: file('B.md') })).toBe(false);
        expect(ready({ open: null })).toBe(false);
        expect(ready({ open: note, focused: true })).toBe(false); // the check itself decides
        // A command with a check of its own is never judged by the view.
        const own = app({ commands: { ed: { editorCheckCallback: () => true, checkCallback: () => false } }, open: note, focused: false });
        expect(commandReady(own.a, 'ed')).toBe(false);
    });
});

describe('focusOpenNote', () => {
    it('gives the open note the focus only when it does not have it', () => {
        const away = app({ open: note, focused: false });
        focusOpenNote(away.a);
        expect(away.setActiveLeaf).toHaveBeenCalledWith(away.leaf, { focus: true });
        const there = app({ open: note });
        focusOpenNote(there.a);
        expect(there.setActiveLeaf).not.toHaveBeenCalled();
        const other = app({ open: note, shownIn: file('B.md'), focused: false });
        focusOpenNote(other.a);
        expect(other.setActiveLeaf).not.toHaveBeenCalled();
    });
});

describe('menuFactsOf', () => {
    const facts = (f: TFile, o: Setup, roles: string[] = []): MenuFact[] => [...menuFactsOf(app(o).a, DEFAULT_SETTINGS, f, roles as never)].sort();
    it('an ordinary note, a project note, a recording, a picture', () => {
        expect(facts(note, {})).toEqual(['adoptable', 'note']);
        expect(facts(note, {}, ['project'])).toEqual(['note', 'project']);
        expect(facts(file('a.mp3'), {}, ['audio'])).toEqual(['audio', 'mp3']);
        expect(facts(file('a.png'), {})).toEqual([]);
    });
    it('a meeting note and an AI hand-back, from the cache alone', () => {
        const frontmatter = { 'aio-meeting-id': '11111111-2222-4333-8444-555555555555', 'aio-note-type': 'meeting' };
        expect(facts(note, { cache: { frontmatter } })).toContain('meeting');
        expect(facts(note, { cache: { headings: [{ heading: 'handoff', level: 2 }] } })).toContain('handback');
        expect(facts(note, { cache: { headings: [{ heading: 'Handoff', level: 4 }] } })).not.toContain('handback');
    });
    it('what needs the text comes from what is remembered, never from the note itself', () => {
        const at = (marks: ReturnType<typeof readTextMarks> | null) => [...menuFactsOf(app({ open: note, text: 'https://example.com/a' }).a, DEFAULT_SETTINGS, note, [], { marks, namesWaiting: true })];
        expect(at(null)).toEqual(['note', 'adoptable']);
        expect(at(readTextMarks('see https://example.com/a'))).toEqual(['note', 'adoptable', 'web-links', 'sources', 'mostly-link']);
    });
    it('what waits is a fact of a meeting note only', () => {
        const fm = { 'aio-meeting-id': '11111111-2222-4333-8444-555555555555', 'aio-note-type': 'meeting', 'aio-actions': 'pending' };
        const at = (frontmatter: unknown) => [...menuFactsOf(app({ cache: { frontmatter, sections: [{ type: 'paragraph' }] } }).a, DEFAULT_SETTINGS, note, [], { marks: null, namesWaiting: true })];
        expect(at(fm)).toEqual(expect.arrayContaining(['names-waiting', 'actions-pending']));
        expect(at({ 'aio-actions': 'pending' })).toEqual(['note', 'adoptable']);
    });
    it('a person is a note in the people folder, while the rhythm is on; the plugin\'s own files there are not', () => {
        const settings = { ...DEFAULT_SETTINGS, weeklyRhythm: true, peopleNotesFolder: 'People', featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'capture-inbox': true } };
        const at = (path: string, s = settings) => menuFactsOf(app({}).a, s, file(path), []).has('person');
        expect([at('People/A.md'), at('Peoples/A.md'), at('People/A.md', { ...settings, weeklyRhythm: false })]).toEqual([true, false, false]);
    });
    it('an empty note: no text, or its properties and at most a title', () => {
        const sized = (size: number) => Object.assign(file('E.md'), { stat: { size } });
        const at = (size: number, ...types: string[]) => isEmptyNote(sized(size), { sections: types.map((type) => ({ type })) } as never);
        expect([isEmptyNote(sized(0), null), at(40, 'yaml'), at(40, 'yaml', 'heading'), at(3)]).toEqual([true, true, true, true]);
        expect([isEmptyNote(sized(9), null), at(40, 'heading', 'paragraph'), at(40, 'heading', 'heading'), at(9, 'paragraph')]).toEqual([false, false, false, false]);
    });
});

describe('menuPortsFor', () => {
    const host = (a: App): MenuHost => ({
        ...QUIET_PORTS, app: a, settings: DEFAULT_SETTINGS, offered: () => true, label: (id) => id, rolesOf: () => [], knowledgeOf: () => ({ marks: null, namesWaiting: false }), touch: false,
        acceptsFile: () => false, runOnFile: vi.fn(), runOpening: vi.fn(), runOnOpen: vi.fn(), runCommand: vi.fn(), stale: vi.fn(),
    });
    it('hands the clicked file and its selection on', () => {
        const other = file('B.md');
        const h = host(app({ open: note }).a);
        const onFile = menuPortsFor(h, { kind: 'file', file: other }, []);
        expect(onFile.isOpenFile).toBe(false);
        onFile.runOnFile('smart-tag');
        expect(h.runOnFile).toHaveBeenCalledWith('smart-tag', other);
        const inText = menuPortsFor(h, { kind: 'editor', file: note, editor: {} as never, selection: 'some words' }, []);
        expect(inText.isOpenFile).toBe(true);
        inText.runOnOpen('smart-translate');
        expect(h.runOnOpen).toHaveBeenCalledWith('smart-translate', note, 'some words');
    });
    it('a click in the file list focuses the open note first, unless another note was opened since', () => {
        const s = { open: note as TFile | null, focused: false };
        const { a, setActiveLeaf } = app(s);
        const p = menuPortsFor(host(a), { kind: 'file', file: note }, []);
        p.runOnOpen('enhance-note');
        expect(setActiveLeaf).toHaveBeenCalledTimes(1);
        s.open = file('B.md');
        p.runOnOpen('enhance-note');
        expect(setActiveLeaf).toHaveBeenCalledTimes(1);
    });
    it('what was offered because nothing was open refuses once something is', () => {
        const s = { open: null as TFile | null };
        const h = host(app(s).a);
        const p = menuPortsFor(h, null, []);
        expect([p.kind, p.facts.size, p.isOpenFile]).toEqual(['none', 0, false]);
        p.runCommand('chat-with-ai', true);
        expect(h.runCommand).toHaveBeenCalledTimes(1);
        s.open = note;
        p.runCommand('chat-with-ai', true);
        expect(h.stale).toHaveBeenCalledTimes(1);
        expect(h.runCommand).toHaveBeenCalledTimes(1);
        p.runCommand('semantic-search', false);
        expect(h.runCommand).toHaveBeenCalledTimes(2);
    });
});
