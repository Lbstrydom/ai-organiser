// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField } from 'obsidian';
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
