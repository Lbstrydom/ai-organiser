import { describe, expect, it } from 'vitest';
import { ok, err, type Result } from '../src/core/result';
import { KNOWN_PEOPLE_CAP, acceptedSpeakerNames, knownPeopleRemember, mergeKnownPeople, nameSpeakersInLines, namingHints, type NamingPorts } from '../src/services/meetingPipeline/speakerLabels';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { resolveSpeechModelRequest } from '../src/services/azure/speechModel';

const lines: TranscriptLine[] = [
    { at: 1, speaker: 'Speaker 1', text: 'Hi, I am Louis.' }, { at: 5, speaker: 'Speaker 3', text: 'Thanks Thorsten.' }, { at: 9, speaker: 'Speaker 2', text: 'Sure.' },
];

function ports(over: Partial<NamingPorts> = {}): NamingPorts & { remembered: string[][] } {
    const p = {
        remembered: [] as string[][],
        enabled: () => true,
        egressAllowed: async () => ok(undefined) as Result<void>,
        suggest: async () => ok([{ label: 'Speaker 2', name: 'Thorsten' }, { label: 'Speaker 1', name: 'Louis' }]),
        aborted: () => false,
        log: () => undefined,
        remember: async (names: string[]) => { p.remembered.push(names); },
        ...over,
    };
    return p;
}

describe('people you meet', () => {
    it('newly named people go first, duplicates and my own names are dropped, the list is capped', () => {
        expect(mergeKnownPeople(['Priya', 'thorsten'], ['Thorsten', 'Louis', 'Kenneth'], ['Louis'])).toEqual(['thorsten', 'Kenneth', 'Priya']);
        const many = Array.from({ length: KNOWN_PEOPLE_CAP }, (_, i) => `Person ${i}`);
        const merged = mergeKnownPeople(many, ['Thorsten'], []);
        expect(merged).toHaveLength(KNOWN_PEOPLE_CAP);
        expect(merged[0]).toBe('Thorsten');
        expect(merged).not.toContain(`Person ${KNOWN_PEOPLE_CAP - 1}`);
    });
    it('returns the same array when nothing changes, so nothing is saved', () => {
        const known = ['Thorsten', 'Priya'];
        expect(mergeKnownPeople(known, ['thorsten'], [])).toEqual(known);
        expect(mergeKnownPeople(known, ['Thorsten'], [])).toBe(known);
        expect(mergeKnownPeople(known, [], [])).toBe(known);
    });
    it('the hints are my names then the people I meet, de-duplicated', () => {
        expect(namingHints(['Louis', ' '], ['louis', 'Thorsten', ''])).toEqual(['Louis', 'Thorsten']);
    });
    it('the names put on labels are remembered once per meeting', async () => {
        const p = ports();
        const named = await nameSpeakersInLines(lines, p);
        expect(named[2].speaker).toBe('Thorsten (Speaker 2)');
        expect(p.remembered).toEqual([['Thorsten', 'Louis']]);
    });
    it('a cancel while the names are looked up puts no name on a label and remembers nobody', async () => {
        let cancelled = false;
        const p = ports({ aborted: () => cancelled, suggest: async () => { cancelled = true; return ok([{ label: 'Speaker 2', name: 'Thorsten' }]); } });
        expect(await nameSpeakersInLines(lines, p)).toBe(lines);
        expect(p.remembered).toEqual([]);
    });
    it('nothing is remembered when nothing was named, and a failing save never changes the lines', async () => {
        const none = ports({ suggest: async () => ok([]) });
        await nameSpeakersInLines(lines, none);
        expect(none.remembered).toEqual([]);
        const failed = ports({ suggest: async () => err('no-response') });
        await nameSpeakersInLines(lines, failed);
        expect(failed.remembered).toEqual([]);
        const throws = ports({ remember: async () => { throw new Error('disk'); } });
        const named = await nameSpeakersInLines(lines, throws);
        expect(named[2].speaker).toBe('Thorsten (Speaker 2)');
    });
    it('the setting starts empty and a malformed value is reset', () => {
        expect(DEFAULT_SETTINGS.meetingKnownPeople).toEqual([]);
        const o = { meetingKnownPeople: 'Thorsten' } as unknown as Parameters<typeof migrateOldSettings>[0];
        migrateOldSettings(o);
        expect((o as unknown as { meetingKnownPeople: string[] }).meetingKnownPeople).toEqual([]);
        const kept = { meetingKnownPeople: ['Thorsten'] } as unknown as Parameters<typeof migrateOldSettings>[0];
        migrateOldSettings(kept);
        expect((kept as unknown as { meetingKnownPeople: string[] }).meetingKnownPeople).toEqual(['Thorsten']);
    });
    it('people I meet join the phrase list only when a caller passes them; the settings list alone changes nothing', () => {
        const base = { azureSpeechModel: 'mai-transcribe' as const, azureSpeechGlossary: ['Wartsila'], meetingMyNames: ['Louis'] };
        expect(resolveSpeechModelRequest(base, { extraNames: ['Thorsten'] }).phrases).toEqual(['Louis', 'Thorsten', 'Wartsila']);
        expect(resolveSpeechModelRequest(base, { extraNames: [] })).toEqual(resolveSpeechModelRequest(base));
        const withList = { ...base, meetingKnownPeople: ['Thorsten'] } as typeof base;
        expect(resolveSpeechModelRequest(withList)).toEqual(resolveSpeechModelRequest(base));
    });
    it('only names actually put on a label present in the lines are remembered', async () => {
        const suggestions = [
            { label: 'Speaker 2', name: 'Thorsten' }, { label: 'Speaker 2', name: 'Priya' },
            { label: 'Speaker 9', name: 'Ghost' }, { label: 'Speaker 3', name: '::' },
        ];
        expect([...acceptedSpeakerNames(lines, suggestions)]).toEqual([['Speaker 2', 'Thorsten']]);
        const p = ports({ suggest: async () => ok(suggestions) });
        const named = await nameSpeakersInLines(lines, p);
        expect(p.remembered).toEqual([['Thorsten']]);
        expect(named.map((l) => l.speaker)).toEqual(['Speaker 1', 'Speaker 3', 'Thorsten (Speaker 2)']);
    });
    it('a failed save is retried at the next meeting even when it adds nobody new', async () => {
        let list: string[] = [];
        let saves = 0;
        let fail = true;
        const remember = knownPeopleRemember({
            get: () => list, myNames: () => ['Louis'], set: (n) => { list = n; },
            save: async () => { saves++; if (fail) throw new Error('disk'); },
        });
        await expect(remember(['Thorsten'])).rejects.toThrow('disk');
        expect(list).toEqual(['Thorsten']);
        fail = false;
        await remember(['Thorsten']);
        expect(saves).toBe(2);
        await remember(['Thorsten', 'Louis']);
        expect(saves).toBe(2);
    });
    it('overlapping calls run one at a time, so a failed save is never marked saved by an older one', async () => {
        let list: string[] = [];
        let saves = 0;
        let releaseFirst: () => void = () => undefined;
        const remember = knownPeopleRemember({
            get: () => list, myNames: () => [], set: (n) => { list = n; },
            save: () => {
                saves++;
                if (saves === 1) return new Promise<void>((resolve) => { releaseFirst = resolve; });
                if (saves === 2) return Promise.reject(new Error('disk'));
                return Promise.resolve();
            },
        });
        const a = remember(['Alice']);
        const b = remember(['Bob']);
        await Promise.resolve();
        releaseFirst();
        await a;
        await expect(b).rejects.toThrow('disk');
        // Bob is in the list but unsaved: the next call saves even though it adds nobody new.
        await remember(['Bob']);
        expect(saves).toBe(3);
    });
});
