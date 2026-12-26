/** One job, one icon: the registry, the commands and the right-click rows must agree. */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { ACTIONS as ACTION_REGISTRY } from '../src/core/actionRegistry';
import { ACTION_JOB, JOB_ICONS } from '../src/core/jobIcons';
import { readTextMarks } from '../src/services/textMarks';

const iconOf = new Map(ACTION_REGISTRY.map((a) => [a.id, a.icon]));

describe('job icons', () => {
    it('gives every job action the icon of its job', () => {
        for (const [id, job] of Object.entries(ACTION_JOB)) expect(iconOf.get(id), id).toBe(JOB_ICONS[job]);
    });

    it('gives no other action a job symbol', () => {
        const symbols = new Set<string>(Object.entries(JOB_ICONS).filter(([job]) => job !== 'setup').map(([, icon]) => icon));
        expect(ACTION_REGISTRY.filter((a) => !ACTION_JOB[a.id] && symbols.has(a.icon)).map((a) => `${a.id} ${a.icon}`)).toEqual([]);
    });

    it('keeps sparkles for improving only', () => {
        expect(ACTION_REGISTRY.filter((a) => a.icon === 'sparkles').map((a) => a.id)).toEqual(['enhance-note']);
    });

    it('lets no command write a job icon of its own', () => {
        const wrong: string[] = [];
        for (const file of readdirSync('src/commands')) {
            const source = readFileSync(`src/commands/${file}`, 'utf8');
            for (const [, id, icon] of source.matchAll(/id: '([a-z-]+)',[^}]{0,200}?icon: '([a-z0-9-]+)'/g)) {
                if (ACTION_JOB[id] && icon !== JOB_ICONS[ACTION_JOB[id]]) wrong.push(`${file} ${id} ${icon}`);
            }
        }
        expect(wrong).toEqual([]);
    });
});

describe('quick look', () => {
    it('has nothing to look at in a note without links', () => {
        expect(readTextMarks('Just my own words.').sources).toBe(false);
        expect(readTextMarks('See [[Other note]].').sources).toBe(false);
        expect(readTextMarks('See [[Other note|report.pdf]].').sources).toBe(false);
    });

    it('reads a long run of brackets in no time', () => {
        const start = Date.now();
        readTextMarks('[['.repeat(100_000) + ']('.repeat(100_000));
        expect(Date.now() - start).toBeLessThan(2000);
    });

    it('has something to look at with a web address or a linked file', () => {
        expect(readTextMarks('https://example.com').sources).toBe(true);
        expect(readTextMarks('![[report.pdf]]').sources).toBe(true);
        expect(readTextMarks('[the slides](files/deck.pptx)').sources).toBe(true);
    });
});
