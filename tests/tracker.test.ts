import { describe, it, expect } from 'vitest';
import { trackerMode, trackerStrips } from '../src/services/presentationIr/tracker';
import type { SlideDeckIr } from '../src/services/presentationIr/slideIr';

const slide = (type: string, title: string) => ({ id: `${type}-${title}`, type, title, blocks: [] });
const deck = (types: [string, string][]): SlideDeckIr => ({ schemaVersion: 1, slides: types.map(([t, n]) => slide(t, n)) } as unknown as SlideDeckIr);

const eight = deck([
    ['title', 'Plan'], ['section', 'Market'], ['content', 'a'], ['content', 'b'],
    ['section', 'Options'], ['content', 'c'], ['content', 'd'], ['closing', 'Thanks'],
]);

describe('section tracker (plan §7.2)', () => {
    it('the setting wins when on, else the brand key, else off', () => {
        expect(trackerMode('off', undefined)).toBe('off');
        expect(trackerMode('off', 'auto')).toBe('auto');
        expect(trackerMode('on', 'off')).toBe('on');
    });

    it('off gives no strips', () => {
        expect(trackerStrips(eight, 'off').size).toBe(0);
    });

    it('marks each content slide with its own section, none before the first section', () => {
        const s = trackerStrips(eight, 'auto');
        expect([...s.keys()]).toEqual([2, 3, 5, 6]);
        expect(s.get(2)).toEqual({ sections: ['Market', 'Options'], current: 0 });
        expect(s.get(6)?.current).toBe(1);
    });

    it('auto needs at least two sections and eight slides; on does not', () => {
        const short = deck([['section', 'Only'], ['content', 'a'], ['content', 'b']]);
        expect(trackerStrips(short, 'auto').size).toBe(0);
        expect(trackerStrips(short, 'on').size).toBe(2);
        const oneSection = deck([['section', 'A'], ...Array.from({ length: 8 }, (_, i) => ['content', `c${i}`] as [string, string])]);
        expect(trackerStrips(oneSection, 'auto').size).toBe(0);
    });

    it('leaves the tracker out when there are too many sections to share one strip', () => {
        const many = deck(Array.from({ length: 8 }, (_, i) => [['section', `S${i}`], ['content', `c${i}`]] as [string, string][]).flat());
        expect(trackerStrips(many, 'on').size).toBe(0);
    });
});
