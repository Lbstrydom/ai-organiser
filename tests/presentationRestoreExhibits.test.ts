/**
 * A saved deck keeps the exhibits it was built with: the snapshot carries the timeline and tree
 * members, a reload validates the deck IR with them, and saving the restored deck again keeps them.
 */
import { describe, it, expect } from 'vitest';
import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';

const timelineDeck = {
    schemaVersion: 2, slides: [{ id: 's1', type: 'content', title: 'Plan', blocks: [{
        kind: 'timeline', scale: 'dates', milestones: [
            { label: 'Survey', date: '2027-01', provenance: { kind: 'planned' } },
            { label: 'Pilot', date: '2027-06', provenance: { kind: 'planned' } },
        ] }] }],
};
const snapshot = (extra: Record<string, unknown>) => ({
    schemaVersion: 1, html: '<deck/>', conversation: [], brandEnabled: false,
    versions: [{ html: '<deck/>', userPrompt: 'p', timestamp: 1, activeSlideIndex: 0 }],
    deckIr: timelineDeck, ...extra,
});
interface H { restoreState(d: unknown): boolean; getSerializableState(): Record<string, unknown> | null; deck: { deckIr: { slides: { blocks: { kind: string }[] }[] } | null } }

describe('restore keeps a deck\'s exhibits', () => {
    it('with the members in the snapshot: the timeline survives the reload and the next save', () => {
        const h = new PresentationModeHandler() as unknown as H;
        expect(h.restoreState(snapshot({ exhibits: { timeline: true, tree: false } }))).toBe(true);
        expect(h.deck.deckIr?.slides[0].blocks[0].kind).toBe('timeline');
        expect(h.getSerializableState()?.exhibits).toEqual({ timeline: true, tree: false });
        const again = new PresentationModeHandler() as unknown as H;
        again.restoreState(h.getSerializableState());
        expect(again.deck.deckIr?.slides[0].blocks[0].kind).toBe('timeline');
    });
    it('without them (a snapshot from before): validated with the members off, as before', () => {
        const h = new PresentationModeHandler() as unknown as H;
        expect(h.restoreState(snapshot({}))).toBe(true);
        expect(h.deck.deckIr?.slides[0].blocks[0].kind).toBe('table');
        expect(h.getSerializableState()?.exhibits).toBeUndefined();
    });
});
