// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { meetingFieldsPostProcessor } from '../src/ui/meetingFieldsPostProcessor';

describe('the Reading view field labels', () => {
    it('turn action fields into labels and leave code as written', () => {
        const el = document.createElement('div');
        el.innerHTML = '<p>Do it [at:: 01:57] [due:: 2026-12-18]</p><p><code>[at:: 02:00]</code></p>';
        meetingFieldsPostProcessor(el, { frontmatter: { 'aio-note-type': 'meeting' } } as never);
        expect(el.querySelectorAll('.ai-organiser-meeting-field').length).toBe(2);
        expect(el.querySelector('code')?.textContent).toBe('[at:: 02:00]');
    });
    it('does nothing on a note that is not a meeting note', () => {
        const el = document.createElement('div');
        el.innerHTML = '<p>Do it [at:: 01:57]</p>';
        meetingFieldsPostProcessor(el, { frontmatter: {} } as never);
        expect(el.querySelectorAll('.ai-organiser-meeting-field').length).toBe(0);
    });
});
