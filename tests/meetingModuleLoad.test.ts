/**
 * The modules of the brief layout load whichever of them is imported first. The headings both layouts share stand in a module that
 * imports nothing, so no module reads a constant of one that is still loading.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const DIR = resolve(__dirname, '../src/services/meetingPipeline');
const source = (name: string): string => readFileSync(resolve(DIR, `${name}.ts`), 'utf8');
/** What a module loads from its own folder; types are gone when it runs */
const loads = (name: string): string[] => [...source(name).matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from '\.\/([^']+)';/gm)].map((m) => m[1]);

const ENTRIES: Record<string, () => Promise<object>> = {
    noteHeadings: () => import('../src/services/meetingPipeline/noteHeadings'),
    execBriefShape: () => import('../src/services/meetingPipeline/execBriefShape'),
    meetingNoteFormat: () => import('../src/services/meetingPipeline/meetingNoteFormat'),
    execBriefRender: () => import('../src/services/meetingPipeline/execBriefRender'),
    execBrief: () => import('../src/services/meetingPipeline/execBrief'),
    execBriefFinish: () => import('../src/services/meetingPipeline/execBriefFinish'),
    meetingActions: () => import('../src/services/meetingPipeline/meetingActions'),
    meetingNoteWriter: () => import('../src/services/meetingPipeline/meetingNoteWriter'),
    remakeActions: () => import('../src/services/meetingPipeline/remakeActions'),
};

describe('each module of the brief layout, loaded first on its own', () => {
    beforeEach(() => { vi.resetModules(); });
    it.each(Object.keys(ENTRIES))('%s', async (name) => {
        expect(Object.keys(await ENTRIES[name]()).length).toBeGreaterThan(0);
        // The rest then loads too, and the headings are whole, plain values
        const { BRIEF_HEADING } = await import('../src/services/meetingPipeline/execBriefShape');
        const { ACTIONS_HEADING, NEXT_STEPS_HEADING } = await import('../src/services/meetingPipeline/meetingNoteFormat');
        expect([ACTIONS_HEADING, NEXT_STEPS_HEADING]).toEqual(['## Actions', '## Next steps']);
        expect(Object.getOwnPropertyDescriptor(BRIEF_HEADING, 'next')).toMatchObject({ value: '## Next steps' });
    });
});

describe('the shared headings', () => {
    it('stand in a module that imports nothing, and the brief\'s shape loads only that one', () => {
        expect(source('noteHeadings')).not.toMatch(/\bimport\b|\bfrom\s+'/);
        expect(loads('execBriefShape')).toEqual(['noteHeadings']);
        // The instrument works: these two do load modules of the folder
        expect(loads('meetingNoteFormat')).toContain('execBriefRender');
        expect(loads('execBriefRender')).toContain('execBriefShape');
    });
});
