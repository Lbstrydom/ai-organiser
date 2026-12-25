import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { startsWithDate } from '../src/utils/dateInTitle';
import { meetingItems } from '../src/services/process/waitingModel';
import { en } from '../src/i18n/en';

const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
const rule = (selector: string): string => {
    const at = [`${selector} {`, `${selector},`].map((s) => css.indexOf(s)).find((i) => i >= 0) ?? -1;
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
};

describe('selected picker row keeps readable colours', () => {
    it.each(['chevron', 'requires', 'icon'])('%s is not drawn in the accent-on colour', (part) => {
        const body = rule(`.suggestion-item.is-selected .ai-organiser-command-picker-${part}`);
        expect(body, part).not.toBe('');
        expect(body, part).not.toContain('text-on-accent');
        expect(body, part).not.toContain('rgba(255, 255, 255');
    });
});

describe('phone review row', () => {
    it('stays a wrapping row, so the tick box sits beside the text', () => {
        expect(rule('.is-mobile .ai-organiser-meeting-row')).not.toContain('column');
    });
    it('keeps the tick target at 44 px (24 px box and 10 px around it)', () => {
        expect(rule('.is-mobile .ai-organiser-meeting-row > input[type=checkbox]')).toMatch(/--checkbox-size: 24px; margin: 10px/);
    });
});

describe('a date is shown once', () => {
    it('knows when a title starts with the date', () => {
        expect(startsWithDate('2026-12-14 Budget workshop', '2026-12-14')).toBe(true);
        expect(startsWithDate('2026-12-14 Budget workshop', '2026-12-14T09:30')).toBe(true);
        expect(startsWithDate('Budget workshop', '2026-12-14')).toBe(false);
        expect(startsWithDate('2026-12-13 Budget workshop', '2026-12-14')).toBe(false);
        expect(startsWithDate('Budget', '')).toBe(false);
    });
    const text = { states: {} as never, actionsWaiting: '6 actions not reviewed', sharedId: 'shared' };
    const note = (title: string) => ({ path: 'a.md', title, recorded: '2026-12-14', meetingId: 'm1', actionsPending: true });
    it('the waiting page leaves the date out of the detail when the title has it', () => {
        const [row] = meetingItems({ notes: [note('2026-12-14 Budget workshop')], names: [], text } as never);
        expect(row.detail).toBe('6 actions not reviewed');
    });
    it('and keeps it when the title does not', () => {
        const [row] = meetingItems({ notes: [note('Budget workshop')], names: [], text } as never);
        expect(row.detail).toBe('2026-12-14 · 6 actions not reviewed');
    });
});

describe('new recordings row', () => {
    it('says something other than the group heading', () => {
        expect(en.process.recordingsNew).not.toMatch(/new recording/i);
        expect(en.process.recordingsNew).toBe('Choose which to bring in');
    });
});
