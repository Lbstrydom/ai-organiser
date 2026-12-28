/** One job, one icon: a command or menu that names an action takes its icon from the registry. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTIONS, actionIcon } from '../src/core/actionRegistry';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);
const sources = files('src').filter((f) => !f.endsWith('actionRegistry.ts')).map((f) => ({ f, text: readFileSync(f, 'utf8') }));
const constants = new Map(sources.flatMap((s) => [...s.text.matchAll(/const (\w+_(?:ID|CMD)\w*) = '([^']+)'/g)].map((m) => [m[1], m[2]] as const)));
const registered = new Set(ACTIONS.map((a) => a.id));

describe('action icons', () => {
    it('every action has an icon', () => {
        expect(ACTIONS.filter((a) => !actionIcon(a.id)).map((a) => a.id)).toEqual([]);
    });

    it('an unknown id is an error, not a missing icon', () => {
        expect(() => actionIcon('no-such-action')).toThrow();
    });

    it('every command registered under an action name has an icon', () => {
        const bare: string[] = [];
        for (const { f, text } of sources) {
            for (const m of text.matchAll(/\bid: '([^']+)',\s*name: actionName\(/g)) {
                // The registration up to its callback: the icon stands before it.
                if (!/\bicon\b/.test(text.slice(m.index, m.index + 300).split(/[cC]allback\b/)[0])) bare.push(`${f}: ${m[1]}`);
            }
        }
        expect(bare).toEqual([]);
    });

    it('no command or menu lists an icon of its own for an action', () => {
        const own: string[] = [];
        for (const { f, text } of sources) {
            for (const m of text.matchAll(/\bid: ('[^']+'|[A-Z_]+)(?:(?!\bid: )[\s\S]){0,300}?\bicon: (JOB_ICONS\.\w+|'[^']+')/g)) {
                const id = m[1].startsWith("'") ? m[1].slice(1, -1) : constants.get(m[1]) ?? '';
                if (registered.has(id)) own.push(`${f}: ${id}`);
            }
        }
        expect(own).toEqual([]);
    });
});
