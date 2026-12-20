// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

/** An `aria-label` on a container makes Obsidian draw a hint box over its whole content; a container is named by `nameContainer` (aria-labelledby). */
function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) sources(p, out); else if (p.endsWith('.ts')) out.push(p);
    }
    return out;
}

describe('containers are named by aria-labelledby', () => {
    it('no group, list, region, radiogroup or listbox carries an aria-label', () => {
        const bad: string[] = [];
        const container = /(role:\s*'(?:group|region|radiogroup|listbox|list)'[^}\n]*'aria-label')|('aria-label'[^}\n]*role:\s*'(?:group|region|radiogroup|listbox|list)')|(createEl\(\s*'(?:ul|ol)'[^\n]*'aria-label')/;
        for (const file of sources('src')) {
            readFileSync(file, 'utf8').split('\n').forEach((line, i) => { if (container.test(line)) bad.push(`${file}:${i + 1}`); });
        }
        expect(bad).toEqual([]);
    });
    it('the helper names a container from a hidden line before it', async () => {
        const { nameContainer } = await import('../src/ui/utils/domUtils');
        const host = document.createElement('div');
        const ul = host.appendChild(document.createElement('ul'));
        nameContainer(ul, 'Things');
        expect(ul.hasAttribute('aria-label')).toBe(false);
        const id = ul.getAttribute('aria-labelledby') as string;
        expect(host.querySelector(`#${id}`)?.textContent).toBe('Things');
        expect(host.firstElementChild?.id).toBe(id);
    });
});
