import { describe, it, expect } from 'vitest';
import { upsertEntry } from '../src/services/captureInbox/captureJournal';
import { captureItems, handbackItems } from '../src/services/process/processProjection';
import { dismissOpen, freeze, isOpenItem, normaliseHandbacks, prune, MAX_HANDBACK_RECORDS, setState, supersede, type HandbackRecord, type ItemState, type JournalItem } from '../src/services/aiWorkspaces/handbackJournal';
import { emptyJournal, type CaptureEntry, type CaptureState } from '../src/services/captureInbox/captureTypes';

const HELP = { read: 'Read help', transcribe: 'Transcribe help' };
const capture = (id: string, state: CaptureState, extra: Partial<CaptureEntry> = {}): CaptureEntry =>
    ({ id, state, fingerprint: 'f', createdAt: 0, updatedAt: 0, attempts: 0, ...extra } as CaptureEntry);

describe('captures: what is decided is not counted', () => {
    it('leaves accepted, organised and processed captures out, and keeps the ones that wait', () => {
        let j = emptyJournal();
        for (const e of [capture('a.md', 'accepted'), capture('o.md', 'organised'), capture('p.md', 'organised', { processedAt: 1 }),
            capture('r.md', 'awaiting_review'), capture('f.md', 'failed', { failedStage: 'transcribe' })]) j = upsertEntry(j, e);
        expect(captureItems(j, 10, 0, HELP).map((i) => i.sourceId).sort()).toEqual(['f.md', 'r.md']);
    });

    it('a failed capture says why even when nothing was recorded', () => {
        const j = upsertEntry(emptyJournal(), capture('f.md', 'failed'));
        expect(captureItems(j, 10, 0, HELP)[0].detail).toBe('Read help.');
    });
});

const rec = (id: string, path: string, items: Record<string, [ItemState, JournalItem['section']?]>): HandbackRecord => ({
    version: 1, id, notePath: path, createdAt: '2027-01-01',
    items: Object.fromEntries(Object.entries(items).map(([k, [state, section]]) => [k, { state, section: section ?? 'decisions' }])),
});
const listed = (records: HandbackRecord[]): string[] => handbackItems(Object.fromEntries(records.map((r) => [r.id, r])), () => true).map((i) => i.sourceId);

describe('hand-backs: to review or done', () => {
    it('lists only a record that still has something to apply', () => {
        expect(listed([
            rec('applied', 'a.md', { x: ['applied'] }),
            rec('left', 'b.md', { x: ['declined'] }),
            rec('files', 'c.md', { x: ['pending', 'deliverables'] }),
            rec('mixed', 'd.md', { x: ['applied'], y: ['pending'] }),
        ])).toEqual(['mixed']);
    });

    it('the record cap drops finished hand-backs before one the person left alone', () => {
        const many = Object.fromEntries(Array.from({ length: MAX_HANDBACK_RECORDS + 1 }, (_, i) => {
            const r = { ...rec(`r${i}`, `${i}.md`, { x: [i === 0 ? 'declined' : 'applied'] }), createdAt: String(1000 + i) };
            return [r.id, r];
        }));
        expect(prune(many).r0).toBeDefined();
    });

    it('a write never drops the record it is writing', () => {
        const many = Object.fromEntries([...Array.from({ length: MAX_HANDBACK_RECORDS }, (_, i) => rec(`r${i}`, `${i}.md`, { x: ['declined'] })), rec('new', 'n.md', { x: ['pending'] })].map((r) => [r.id, r]));
        expect(prune(many, 'new').new).toBeDefined();
        expect(Object.keys(prune(many, 'new'))).toHaveLength(MAX_HANDBACK_RECORDS);
    });

    it('"Nothing to track here" leaves out what waits and touches nothing applied, being applied or a file', () => {
        const out = dismissOpen(rec('r', 'a.md', { p: ['pending'], f: ['failed'], a: ['applied'], g: ['applying'], d: ['pending', 'deliverables'] }));
        expect(Object.fromEntries(Object.entries(out.items).map(([k, v]) => [k, v.state]))).toEqual({ p: 'declined', f: 'declined', a: 'applied', g: 'applying', d: 'pending' });
    });

    it('a newer version replaces the older one without changing any choice, and reopening the older brings it back', () => {
        const old = rec('old', 'a.md', { p: ['pending'], f: ['failed'], d: ['declined'], a: ['applied'], g: ['applying'] });
        const both = { old, new: rec('new', 'a.md', { n: ['pending'] }), other: rec('other', 'b.md', { x: ['pending'] }) };
        const after = supersede(both, 'new');
        expect(Object.entries(after.old.items).filter(([, i]) => i.replaced).map(([k]) => k)).toEqual(['p', 'f', 'd']);
        expect(Object.values(after.old.items).map((i) => i.state)).toEqual(Object.values(old.items).map((i) => i.state));
        expect(after.other.items.x.replaced).toBeUndefined();
        const again = supersede(after, 'old');
        expect(again.old).toEqual(old);
        expect(again.new.items.n.replaced).toBe(true);
    });

    it('the replaced mark survives saving, a state change and a re-read', () => {
        const flagged = supersede({ old: rec('old', 'a.md', { p: ['pending'] }), new: rec('new', 'a.md', {}) }, 'new').old;
        expect(isOpenItem(flagged.items.p)).toBe(false);
        expect(normaliseHandbacks({ old: flagged }).old.items.p.replaced).toBe(true);
        expect(setState(flagged, 'p', 'applying').items.p.replaced).toBe(true);
        expect(freeze(flagged, 'old', 'a.md', 'now', []).items.p.replaced).toBe(true);
    });
});
