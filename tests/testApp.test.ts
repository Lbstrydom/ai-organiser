import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildProblem, builtSha, newestAsar, ownProcessIds, runDir } from '../scripts/test-app.mjs';

describe('test app helper', () => {
    it('ends only processes that name its own user-data folder', () => {
        const profile = 'C:\\Temp\\aio-test-app\\abc\\profile';
        const processes = [
            { processId: 1, commandLine: '"Obsidian.exe"' },
            { processId: 2, commandLine: `Obsidian.exe --user-data-dir=${profile} --remote-debugging-port=0` },
            { processId: 3, commandLine: `Obsidian.exe --type=renderer --user-data-dir="${profile}"` },
            { processId: 4, commandLine: `Obsidian.exe --user-data-dir=${profile}-other` },
            { processId: 5, commandLine: null },
        ];
        expect(ownProcessIds(processes, profile)).toEqual([2, 3]);
    });

    it('gives each checkout its own folder', () => {
        expect(runDir('/a/one')).not.toBe(runDir('/a/two'));
    });

    it('picks the newest app update by version, not by name order', () => {
        expect(newestAsar(['obsidian-1.9.14.asar', 'obsidian-1.16.2.asar', 'obsidian.json'])).toBe('obsidian-1.16.2.asar');
        expect(newestAsar(['obsidian.json'])).toBeNull();
    });

    describe('stale build', () => {
        let root: string;
        const at = (file: string, seconds: number) => utimesSync(join(root, file), seconds, seconds);

        beforeEach(() => {
            root = mkdtempSync(join(tmpdir(), 'aio-test-app-spec-'));
            mkdirSync(join(root, 'src'));
            writeFileSync(join(root, 'src', 'a.ts'), 'a');
            at(join('src', 'a.ts'), 1000);
        });
        afterEach(() => rmSync(root, { recursive: true, force: true }));

        it('refuses a missing or older build, and a build the running app has not loaded', () => {
            expect(buildProblem(root)).toContain('no main.js');
            writeFileSync(join(root, 'main.js'), 'built');
            at('main.js', 500);
            expect(buildProblem(root)).toContain('newer than main.js');
            at('main.js', 2000);
            expect(buildProblem(root)).toBeNull();
            writeFileSync(join(root, 'styles.css'), 'a {}');
            writeFileSync(join(root, 'manifest.json'), '{}');
            const loaded = builtSha(root);
            expect(buildProblem(root, loaded)).toBeNull();
            writeFileSync(join(root, 'styles.css'), 'b {}');
            expect(buildProblem(root, loaded)).toContain('old copy');
        });
    });
});
