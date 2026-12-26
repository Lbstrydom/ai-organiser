import { describe, it, expect } from 'vitest';
import { meaningfulWords, suggestFolders, type SuggestInput } from '../src/services/filing/suggestFolders';

const base = (over: Partial<SuggestInput> = {}): SuggestInput => ({
    title: '2026-12-15 Scoring workshop',
    projectFolder: null,
    earlier: [],
    folders: ['1 Projects/Scoring', '1 Projects/Pricing', '2 Areas/Partners', '2 Areas/Partners/Acme', '4 Archive'],
    archive: '4 Archive',
    ...over,
});

describe('meaningfulWords', () => {
    it('drops dates, months, weekdays and filler words, lower-cases the rest', () => {
        expect(meaningfulWords('2026-12-15 Weekly meeting update: Scoring Workshop December')).toEqual(['scoring', 'workshop']);
        expect(meaningfulWords('Q4 pricing review')).toEqual(['q4', 'pricing', 'review']);
    });
});

describe('suggestFolders', () => {
    it('no match gives no suggestion: a guess is never shown as one', () => {
        expect(suggestFolders(base({ title: '2026-12-15 Weekly meeting' }))).toEqual([]);
        expect(suggestFolders(base({ title: 'Lunch with Bob' }))).toEqual([]);
    });

    it('the folder beside the note it was added to comes before everything, once, and needs no rule of its own', () => {
        expect(suggestFolders(base({ beside: '9 Elsewhere', projectFolder: '1 Projects/Pricing' })).map((s) => s.reason)).toEqual(['beside', 'project', 'title']);
        expect(suggestFolders(base({ title: 'Lunch', beside: '1 Projects/Pricing', projectFolder: '1 Projects/Pricing' }))).toEqual([{ folder: '1 Projects/Pricing', reason: 'beside' }]);
    });

    it('the project\'s folder comes first, with its reason', () => {
        expect(suggestFolders(base({ projectFolder: '1 Projects/Pricing' }))[0]).toEqual({ folder: '1 Projects/Pricing', reason: 'project' });
    });

    it('where earlier meetings like this were filed: at least two shared meaningful words, most recent first', () => {
        const out = suggestFolders(base({
            title: 'Partner pricing review',
            earlier: [
                { title: 'Partner pricing call', folder: '2 Areas/Partners', mtime: 1 },
                { title: 'Partner pricing sync', folder: '1 Projects/Pricing', mtime: 5 },
                { title: 'Partner lunch', folder: '4 Archive', mtime: 9 },
            ],
        }));
        expect(out.map((s) => [s.folder, s.reason])).toEqual([['1 Projects/Pricing', 'earlier'], ['2 Areas/Partners', 'earlier']]);
    });

    it('a folder whose whole name is in the title, or whose words all are', () => {
        expect(suggestFolders(base({ title: 'Scoring workshop notes' })).map((s) => [s.folder, s.reason])).toEqual([['1 Projects/Scoring', 'title']]);
        expect(suggestFolders(base({ title: 'Acme and partners kickoff' })).map((s) => s.folder)).toEqual(['2 Areas/Partners/Acme', '2 Areas/Partners']);
    });

    it('at most three, no folder twice, never one that is not allowed', () => {
        const out = suggestFolders(base({
            title: 'Scoring pricing partners acme',
            projectFolder: '1 Projects/Scoring',
            folders: ['1 Projects/Scoring', '1 Projects/Pricing', '2 Areas/Partners', '2 Areas/Partners/Acme'],
        }));
        expect(out).toHaveLength(3);
        expect(new Set(out.map((s) => s.folder)).size).toBe(3);
        expect(suggestFolders(base({ title: 'Lunch', projectFolder: '9 Elsewhere/Nope' }))).toEqual([]);
        expect(suggestFolders(base({ title: 'Archive talk' })).map((s) => s.folder)).not.toContain('4 Archive');
    });
});

describe('the title rule matches whole words', () => {
    it('a short folder name inside another word is not a suggestion', () => {
        const out = suggestFolders({ title: 'Partner pricing review', projectFolder: null, earlier: [], folders: ['2 Areas/Art', '2 Areas/Pricing'] });
        expect(out.map((s) => s.folder)).toEqual(['2 Areas/Pricing']);
    });
});

describe('the archive has its own button', () => {
    it('no rule suggests the archive or a folder inside it', () => {
        const out = suggestFolders({ title: 'Photography lens notes', projectFolder: '4 Archive/Old project', earlier: [{ title: 'Photography lens review', folder: '4 Archive/Photography', mtime: 1 }], folders: ['3 Reference/Photography', '4 Archive/Photography', '4 Archive/Old project'], archive: '4 Archive' });
        expect(out.map((s) => s.folder)).toEqual(['3 Reference/Photography']);
    });
});
