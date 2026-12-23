// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField } from 'obsidian';
import { addOptions, registerPlaudImportCommands, shareOptions } from '../src/commands/plaudImportCommands';
import { menuProviders } from '../src/ui/pluginMenu';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { meetingActionsButtonExtension, meetingActionsButtonPostProcessor, reviewButtonLine, type ActionsButtonDeps } from '../src/ui/meetingActionsButton';

const FM = '---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\naio-actions: pending\n---\n';
const NOTE = `${FM}Intro\n\n## Actions\n\n### Louis\n- [ ] Call the bank ^aio-abc123\n`;
const CLS = '.ai-organiser-meeting-review-button';
const deps = (active = true) => ({ active: () => active, label: () => 'Review actions', open: vi.fn<(notePath: string) => void>() });

describe('where the Review actions button goes', () => {
    it('next to the Actions heading of a meeting note that has actions, and nowhere else', () => {
        expect(reviewButtonLine(NOTE)).toBe(8);
        expect(reviewButtonLine(NOTE.replace(/- \[ \].*\n/, ''))).toBeNull();
        expect(reviewButtonLine(NOTE.replace('aio-meeting-id', 'other'))).toBeNull();
        expect(reviewButtonLine(`${FM}Text`)).toBeNull();
    });
});

describe('the button in Reading view', () => {
    const render = (d: ActionsButtonDeps, text: string, heading = 'Actions'): HTMLElement => {
        const el = document.createElement('div');
        el.innerHTML = `<h2>${heading}</h2>`;
        meetingActionsButtonPostProcessor(d)(el, { sourcePath: 'Inbox/M.md', getSectionInfo: () => ({ text, lineStart: 7, lineEnd: 7 }) } as never);
        return el;
    };
    it('opens the review at this note', () => {
        const d = deps();
        render(d, NOTE).querySelector<HTMLButtonElement>(CLS)!.click();
        expect(d.open).toHaveBeenCalledWith('Inbox/M.md');
    });
    it('is absent when the feature is off, in another note and on another heading', () => {
        expect(render(deps(false), NOTE).querySelector(CLS)).toBeNull();
        expect(render(deps(), '## Actions\n- [ ] x').querySelector(CLS)).toBeNull();
        expect(render(deps(), NOTE, 'Decisions').querySelector(CLS)).toBeNull();
    });
    it('goes on Next steps in a brief note, and only there', () => {
        const brief = NOTE.replace('aio-actions: pending\n', 'aio-actions: pending\naio-layout: brief\n').replace('## Actions', '## Next steps');
        const at = { text: brief, lineStart: 8, lineEnd: 8 };
        const el = document.createElement('div');
        el.innerHTML = '<h2>Next steps</h2>';
        meetingActionsButtonPostProcessor(deps())(el, { sourcePath: 'Inbox/M.md', getSectionInfo: () => at } as never);
        expect(el.querySelector(CLS)).not.toBeNull();
        // The same heading in a note without the property is the person's own text
        expect(render(deps(), NOTE.replace('## Actions', '## Next steps'), 'Next steps').querySelector(CLS)).toBeNull();
        // And an Actions heading in a brief note is not its actions section
        const other = document.createElement('div');
        other.innerHTML = '<h2>Actions</h2>';
        meetingActionsButtonPostProcessor(deps())(other, { sourcePath: 'Inbox/M.md', getSectionInfo: () => at } as never);
        expect(other.querySelector(CLS)).toBeNull();
    });
});

describe('the button in Live Preview', () => {
    const editor = (d: ActionsButtonDeps, doc: string, live = true): EditorView => new EditorView({
        parent: document.body,
        state: EditorState.create({ doc, extensions: [
            (editorInfoField as any).init(() => ({ file: { path: 'Inbox/M.md' } })), (editorLivePreviewField as any).init(() => live), meetingActionsButtonExtension(d),
        ] }),
    });
    it('opens the review at this note and leaves the text alone', () => {
        const d = deps();
        const v = editor(d, NOTE);
        v.dom.querySelector<HTMLButtonElement>(CLS)!.click();
        expect(d.open).toHaveBeenCalledWith('Inbox/M.md');
        expect(v.state.doc.toString()).toBe(NOTE);
        v.destroy();
    });
    it('is absent in source mode, when off and in other notes, and goes when the last action goes', () => {
        for (const v of [editor(deps(), NOTE, false), editor(deps(false), NOTE), editor(deps(), '## Actions\n- [ ] x')]) { expect(v.dom.querySelector(CLS)).toBeNull(); v.destroy(); }
        const v = editor(deps(), NOTE);
        const at = NOTE.indexOf('- [ ]');
        v.dispatch({ changes: { from: at, to: NOTE.length } });
        expect(v.dom.querySelector(CLS)).toBeNull();
        v.destroy();
    });
});

describe('the right-click items of a meeting note', () => {
    const items = (fm: Record<string, unknown>, kind: 'file' | 'editor' = 'file', runtime: unknown = { names: { wanted: () => false } }, settings: Record<string, unknown> = {}): string[] => {
        const file = { path: 'Inbox/M.md', extension: 'md' };
        const plugin = { t: en, settings, plaudImport: runtime, addCommand: () => {}, registerEvent: () => {}, app: { vault: { on: () => ({}) }, metadataCache: { on: () => ({}), getFileCache: () => ({ frontmatter: fm }) } } };
        registerPlaudImportCommands(plugin as never);
        return menuProviders(plugin).flatMap((p) => p({ kind, file, editor: {}, selection: '' } as never)).map((c) => c.id);
    };
    /** Whether the call transcript is one of the choices of "Add to this meeting…" for this note. */
    const transcriptOffered = (fm: Record<string, unknown>, _kind: 'file' | 'editor', runtime: unknown, settings: Record<string, unknown>): boolean => {
        const plugin = { t: en, settings, plaudImport: runtime, app: { vault: { on: () => ({}) }, metadataCache: { on: () => ({}), getFileCache: () => ({ frontmatter: fm }) } } };
        return addOptions(plugin as never, { path: 'Inbox/M.md', extension: 'md' } as never).some((o) => o.label === en.meetingPipeline.addTranscript);
    };
    const id = '11111111-2222-4333-8444-555555555555';
    it('start with the review, from the file list and from the text, for meeting and voice notes', () => {
        for (const type of ['meeting', 'voice']) for (const kind of ['file', 'editor'] as const) {
            expect(items({ 'aio-meeting-id': id, 'aio-note-type': type }, kind).slice(0, 2)).toEqual(['review-meeting-actions', 'share-meeting']);
        }
    });
    it('naming the speakers comes after them, and only where names are in use', () => {
        const names = { wanted: () => true, meetingOf: () => id };
        const meeting = { 'aio-meeting-id': id, 'aio-note-type': 'meeting' };
        for (const kind of ['file', 'editor'] as const) expect(items(meeting, kind, { names })).toEqual(['review-meeting-actions', 'share-meeting', 'regenerate-meeting-summary', 'name-meeting-speakers']);
        expect(items({ ...meeting, 'aio-note-type': 'voice' }, 'file', { names })).not.toContain('name-meeting-speakers');
        expect(items(meeting)).not.toContain('name-meeting-speakers');
    });
    it('Share this meeting offers the copy for the team and the Word file', () => {
        expect(shareOptions({ t: en } as never, { path: 'Inbox/M.md' } as never).map((o) => o.label)).toEqual([en.meetingPipeline.shareCopy, en.meetingPipeline.shareWord]);
    });
    it('one item adds documents or the call transcript, offered while either of their settings is on', () => {
        const names = { wanted: () => false, meetingOf: () => id };
        const meeting = { 'aio-meeting-id': id, 'aio-note-type': 'meeting', source: 'plaud' };
        const on = { ...DEFAULT_SETTINGS, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true } };
        for (const s of [{ meetingAddTranscript: true }, { meetingDocuments: true }, { meetingAddTranscript: true, meetingDocuments: true }]) {
            const listed = items(meeting, 'file', { names }, { ...on, ...s });
            expect(listed.filter((x) => x === 'add-to-meeting')).toHaveLength(1);
            expect(listed).not.toContain('add-meeting-documents');
            expect(listed).not.toContain('add-call-transcript');
        }
        expect(items(meeting, 'file', { names }, on)).not.toContain('add-to-meeting');
    });
    it('a call transcript is offered for a recorded meeting, and only while its setting is on', () => {
        const names = { wanted: () => false, meetingOf: () => id };
        const meeting = { 'aio-meeting-id': id, 'aio-note-type': 'meeting', source: 'plaud' };
        const on = { ...DEFAULT_SETTINGS, meetingAddTranscript: true, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true } };
        for (const kind of ['file', 'editor'] as const) {
            expect(transcriptOffered(meeting, kind, { names }, on)).toBe(true);
            expect(transcriptOffered(meeting, kind, { names }, { ...on, meetingAddTranscript: false })).toBe(false);
        }
        expect(transcriptOffered({ ...meeting, 'aio-note-type': 'voice' }, 'file', { names }, on)).toBe(false);
        expect(transcriptOffered({ ...meeting, source: 'teams' }, 'file', { names }, on)).toBe(false);
    });
    it('are absent without a valid meeting id, and the review is absent where it cannot run', () => {
        expect(items({ 'aio-note-type': 'meeting' })).not.toContain('review-meeting-actions');
        expect(items({ 'aio-meeting-id': 'nope', 'aio-note-type': 'meeting' })).not.toContain('copy-meeting-actions');
        expect(items({ 'aio-meeting-id': id, 'aio-note-type': 'meeting' }, 'file', null)).toEqual(expect.not.arrayContaining(['review-meeting-actions']));
    });
});
