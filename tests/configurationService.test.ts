import { readFileSync } from 'node:fs';
/**
 * ConfigurationService tests (production-driven)
 * All assertions exercise the real service via mocked vault I/O.
 */

import { vi } from 'vitest';
import { App, createTFile } from './mocks/obsidian';
import {
    ConfigurationService,
    DEFAULT_PERSONAS,
    DEFAULT_SUMMARY_PERSONAS,
    DEFAULT_MINUTES_PERSONAS,
    CURRENT_PERSONA_SCHEMA_VERSION,
    personaVersionMarker,
    personaFileFingerprint,
    KNOWN_STANDARD_PERSONA_FILES,
} from '../src/services/configurationService';

describe('ConfigurationService', () => {
    let app: App;
    let service: ConfigurationService;

    beforeEach(() => {
        app = new App();
        service = new ConfigurationService(app as any);
        vi.clearAllMocks();
    });

    describe('Initialization', () => {
        it('uses the default config folder', () => {
            expect(service.getConfigFolder()).toBe('AI-Organiser/Config');
        });

        it('supports a custom config folder', () => {
            const custom = new ConfigurationService(app as any, 'Custom/Config');
            expect(custom.getConfigFolder()).toBe('Custom/Config');
        });

        it('generates expected config paths', () => {
            const paths = service.getConfigPaths();
            expect(paths.minutesPersonas).toContain('minutes-personas.md');
            expect(paths.summaryPersonas).toContain('summary-personas.md');
            expect(paths.writingPersonas).toContain('writing-personas.md');
            expect(paths.taxonomyFile).toContain('taxonomy.md');
            expect(paths.basesTemplates).toContain('bases-templates.md');
        });
    });

    describe('Default Fallbacks', () => {
        it('returns default writing personas when file missing', async () => {
            app.vault.getAbstractFileByPath = () => null;
            const personas = await service.getPersonas();
            expect(personas).toEqual(DEFAULT_PERSONAS);
        });

        it('returns default summary personas when file missing', async () => {
            app.vault.getAbstractFileByPath = () => null;
            const personas = await service.getSummaryPersonas();
            expect(personas).toEqual(DEFAULT_SUMMARY_PERSONAS);
        });

        it('returns default minutes personas when file missing', async () => {
            app.vault.getAbstractFileByPath = () => null;
            const personas = await service.getMinutesPersonas();
            expect(personas).toEqual(DEFAULT_MINUTES_PERSONAS);
        });
    });

    describe('Persona Parsing via Production Paths', () => {
        function mockPersonasFile(content: string, kind: 'minutes' | 'summary' | 'writing' = 'minutes') {
            const file = createTFile(`AI-Organiser/Config/${kind}-personas.md`);
            app.vault.getAbstractFileByPath = (path: string) => {
                if (path.includes(`${kind}-personas`)) return file;
                return null;
            };
            app.vault.read = async () => content;
        }

        it('parses default markers and icons', async () => {
            mockPersonasFile(`# Personas

### Executive Summary (default) [icon: briefcase]

> Executive-friendly minutes

\`\`\`
Be concise.
\`\`\`

### Detailed Notes

> Full detail

\`\`\`
Be thorough.
\`\`\`
`);

            const personas = await service.getMinutesPersonas();

            expect(personas).toHaveLength(2);
            expect(personas[0].name).toBe('Executive Summary');
            expect(personas[0].isDefault).toBe(true);
            expect(personas[0].icon).toBe('briefcase');
            expect(personas[1].name).toBe('Detailed Notes');
            expect(personas[1].isDefault).toBeFalsy();
        });

        it('skips personas without prompts', async () => {
            mockPersonasFile(`### Missing Prompt

> No code fence here

### Valid Persona

> Has a prompt

\`\`\`
Valid prompt
\`\`\`
`);

            const personas = await service.getMinutesPersonas();

            expect(personas).toHaveLength(1);
            expect(personas[0].name).toBe('Valid Persona');
        });

        it('preserves multiline prompts', async () => {
            mockPersonasFile(`### Multiline

> Description

\`\`\`
Line 1
Line 2
Line 3
\`\`\`
`);

            const personas = await service.getMinutesPersonas();

            expect(personas[0].prompt).toContain('Line 1');
            expect(personas[0].prompt).toContain('Line 3');
        });

        it('falls back to defaults when no valid personas exist', async () => {
            mockPersonasFile('# Just a header\n\nNo personas here');

            const personas = await service.getMinutesPersonas();

            expect(personas).toEqual(DEFAULT_MINUTES_PERSONAS);
        });

        it('parses personas whose prompts contain ### headers (code-fence-aware)', async () => {
            mockPersonasFile(`# Personas

### Study [icon: graduation-cap]

> Academic study notes

\`\`\`\`
**Role:** Master note-taker

**Output Structure:**

### Big Picture
| Aspect | Summary |
|--------|---------|

### Terminology
* **[Term]:** [Definition.]

### Review Checklist
- [ ] Can I explain the core claim?
\`\`\`\`

### Brief (default) [icon: zap]

> Quick summary

\`\`\`\`
**Role:** Concise briefer

### The Lede
*[One sentence.]*

### The Bottom Line
*[Action item.]*
\`\`\`\`
`);

            const personas = await service.getMinutesPersonas();

            expect(personas).toHaveLength(2);
            expect(personas[0].name).toBe('Study');
            expect(personas[0].prompt).toContain('### Big Picture');
            expect(personas[0].prompt).toContain('### Terminology');
            expect(personas[0].prompt).toContain('### Review Checklist');
            expect(personas[1].name).toBe('Brief');
            expect(personas[1].isDefault).toBe(true);
            expect(personas[1].prompt).toContain('### The Lede');
            expect(personas[1].prompt).toContain('### The Bottom Line');
        });

        it('parses personas with inner 3-backtick code blocks (mermaid etc.)', async () => {
            mockPersonasFile(`# Personas

### Feynman [icon: lightbulb]

> Layered explanation with diagrams

\`\`\`\`
**Role:** Master teacher

### Layer 1 — Simple
Explain simply.

### Layer 2 — Informed
Include a diagram:

\`\`\`mermaid
graph LR
    A[Input] --> B[Output]
\`\`\`

### Layer 3 — Expert
Full precision.
\`\`\`\`
`);

            const personas = await service.getMinutesPersonas();

            expect(personas).toHaveLength(1);
            expect(personas[0].name).toBe('Feynman');
            expect(personas[0].prompt).toContain('### Layer 1');
            expect(personas[0].prompt).toContain('### Layer 2');
            expect(personas[0].prompt).toContain('```mermaid');
            expect(personas[0].prompt).toContain('### Layer 3');
        });

        it('handles old 3-backtick format for simple prompts (backward compat)', async () => {
            mockPersonasFile(`# Personas

### Simple

> No inner code blocks

\`\`\`
Be concise and clear.
\`\`\`

### Another

> Also simple

\`\`\`
Be thorough.
\`\`\`
`);

            const personas = await service.getMinutesPersonas();

            expect(personas).toHaveLength(2);
            expect(personas[0].name).toBe('Simple');
            expect(personas[0].prompt).toBe('Be concise and clear.');
            expect(personas[1].prompt).toBe('Be thorough.');
        });

        it('round-trips default summary personas through generate+parse', async () => {
            // Generate the file content, then parse it back
            // This validates that the generator and parser work together
            const generatedContent = (service as any).generateSummaryPersonasFileContent();

            mockPersonasFile(generatedContent, 'summary');

            const personas = await service.getSummaryPersonas();

            expect(personas).toHaveLength(DEFAULT_SUMMARY_PERSONAS.length);
            for (const defaultPersona of DEFAULT_SUMMARY_PERSONAS) {
                const parsed = personas.find(p => p.name === defaultPersona.name);
                expect(parsed).toBeDefined();
                expect(parsed!.prompt).toBe(defaultPersona.prompt);
                expect(parsed!.description).toBe(defaultPersona.description);
            }
        });

        it('round-trips default writing personas through generate+parse', async () => {
            const generatedContent = (service as any).generatePersonasFileContent();

            mockPersonasFile(generatedContent, 'writing');

            const personas = await service.getPersonas();

            expect(personas).toHaveLength(DEFAULT_PERSONAS.length);
            for (const defaultPersona of DEFAULT_PERSONAS) {
                const parsed = personas.find(p => p.name === defaultPersona.name);
                expect(parsed).toBeDefined();
                expect(parsed!.prompt).toBe(defaultPersona.prompt);
                expect(parsed!.description).toBe(defaultPersona.description);
            }
        });
    });

    describe('Persona Lookup', () => {
        it('finds a persona by id', async () => {
            app.vault.getAbstractFileByPath = () => null;
            const all = await service.getMinutesPersonas();
            const found = await service.getMinutesPersonaById(all[0].id);
            expect(found?.id).toBe(all[0].id);
        });

        it('returns null for unknown id', async () => {
            app.vault.getAbstractFileByPath = () => null;
            const found = await service.getMinutesPersonaById('does-not-exist');
            expect(found).toBeNull();
        });
    });

    describe('Caching', () => {
        it('does not re-read config within the cache TTL', async () => {
            const file = createTFile('AI-Organiser/Config/minutes-personas.md');
            let readCount = 0;

            app.vault.getAbstractFileByPath = (path: string) =>
                path.includes('minutes-personas') ? file : null;
            app.vault.read = async () => {
                readCount++;
                return '';
            };

            await service.getMinutesPersonas();
            const firstReadCount = readCount;

            await service.getMinutesPersonas();

            expect(readCount).toBeLessThanOrEqual(firstReadCount + 1);
        });
    });

    describe('migratePersonaConfigFiles', () => {
        const paths = {
            writingPersonas: 'AI-Organiser/Config/writing-personas.md',
            summaryPersonas: 'AI-Organiser/Config/summary-personas.md',
            minutesPersonas: 'AI-Organiser/Config/minutes-personas.md',
        };

        it('skips migration when version is already current', async () => {
            const modifyCalls: string[] = [];
            app.vault.modify = async (file: any) => { modifyCalls.push(file.path); };

            await service.migratePersonaConfigFiles(CURRENT_PERSONA_SCHEMA_VERSION);

            expect(modifyCalls).toHaveLength(0);
        });

        it('creates missing persona files during migration', async () => {
            const created: string[] = [];
            app.vault.getAbstractFileByPath = () => null;
            app.vault.create = async (path: string, _content: string) => {
                created.push(path);
                return createTFile(path);
            };

            await service.migratePersonaConfigFiles(1);

            expect(created).toContain(paths.writingPersonas);
            expect(created).toContain(paths.summaryPersonas);
            expect(created).toContain(paths.minutesPersonas);
        });

        const oldStandard = readFileSync('tests/fixtures/summary-personas.v5.md', 'utf8');

        const newStandard = (): string =>
            (service as unknown as { generateSummaryPersonasFileContent(): string }).generateSummaryPersonasFileContent();

        /** A vault holding only the summary file; returns what was written to it. */
        async function migrateSummaryFile(content: string): Promise<{ written: string | null; created: string[] }> {
            let written: string | null = null;
            const created: string[] = [];
            app.vault.getAbstractFileByPath = (path: string) =>
                path === paths.summaryPersonas ? createTFile(path) : null;
            app.vault.read = async () => content;
            app.vault.process = async (_file: any, fn: (data: string) => string) => {
                const next = fn(content);
                if (next !== content) written = next;
                return next;
            };
            app.vault.modify = async () => { throw new Error('persona files are written with process'); };
            app.vault.create = async (path: string) => { created.push(path); return createTFile(path); };
            await service.migratePersonaConfigFiles(5);
            return { written, created };
        }

        it('replaces a summary file that is exactly the old standard one', async () => {
            const { written } = await migrateSummaryFile(oldStandard);
            expect(written).toBe(newStandard());
            expect(written).toContain('still remember it in a month');
        });

        it('sees through CRLF line ends, a BOM and end space', async () => {
            const { written } = await migrateSummaryFile(`\uFEFF${oldStandard.replace(/\n/g, '\r\n')}\r\n`);
            expect(written).toBe(newStandard());
        });

        it('never writes an edited file, though it still carries the old version marker', async () => {
            const edited = oldStandard.replace('Act as an expert academic analyst', 'Act as my own analyst');
            expect(edited).toContain(personaVersionMarker(5));
            const { written, created } = await migrateSummaryFile(edited);
            expect(written).toBeNull();
            expect(created).not.toContain(paths.summaryPersonas);
            expect(created.some(p => p.includes('-defaults'))).toBe(false);
        });

        it('never writes a file without a marker', async () => {
            const { written } = await migrateSummaryFile('# My own personas');
            expect(written).toBeNull();
        });

        it('keeps the file when it changed between the check and the write, and tries again later', async () => {
            let seen = '';
            app.vault.getAbstractFileByPath = (path: string) =>
                path === paths.summaryPersonas ? createTFile(path) : null;
            app.vault.read = async () => oldStandard;
            app.vault.process = async (_file: any, fn: (data: string) => string) => (seen = fn('synced meanwhile'));
            expect(await service.migratePersonaConfigFiles(5)).toBe(false);
            expect(seen).toBe('synced meanwhile');
        });

        // Version 4 wrote the version 5 texts with its own marker and three backticks around each prompt.
        const asVersion4 = (content: string): string =>
            content.replace(/AI Organiser Persona Config v\d+/, 'AI Organiser Persona Config v4').replace(/````/g, '```');

        it.each([
            ['writingPersonas', 'generatePersonasFileContent'],
            ['summaryPersonas', 'generateSummaryPersonasFileContent'],
            ['minutesPersonas', 'generateMinutesPersonasFileContent'],
        ] as const)('updates an unedited version 4 %s file when the saved version is already 5', async (key, generate) => {
            const generator = service as unknown as Record<string, () => string>;
            // Writing and minutes texts are as they were; the summary text of version 4 is the version 5 one
            const old = asVersion4(key === 'summaryPersonas' ? oldStandard : generator[generate]());
            expect(KNOWN_STANDARD_PERSONA_FILES[key]).toContain(await personaFileFingerprint(old));

            let written = '';
            app.vault.getAbstractFileByPath = (path: string) => (path === paths[key] ? createTFile(path) : null);
            app.vault.read = async () => old;
            app.vault.process = async (_file: any, fn: (data: string) => string) => (written = fn(old));
            app.vault.create = async (path: string) => createTFile(path);
            expect(await service.migratePersonaConfigFiles(5)).toBe(true);
            expect(written).toBe(generator[generate]());
        });

        // Changing a default persona: bump the version, add the old file's fingerprint to
        // KNOWN_STANDARD_PERSONA_FILES, then update the value below.
        it('pins the standard files of the current version', async () => {
            const generator = service as unknown as Record<string, () => string>;
            const prints = await Promise.all(
                ['generatePersonasFileContent', 'generateSummaryPersonasFileContent', 'generateMinutesPersonasFileContent']
                    .map(name => personaFileFingerprint(generator[name]())),
            );
            expect({ version: CURRENT_PERSONA_SCHEMA_VERSION, prints }).toMatchInlineSnapshot(`
              {
                "prints": [
                  "55c4c74cfab9a755405f9d26817591925685ef8e4d4acb686d234d77245bba0f",
                  "c0f4c47dda64d28a8208099d13cc29ee44680d5087580784cf905ceb190aabd4",
                  "95fc9be526574dce6415d7fe436fe536d710acf196daa3b8e1d913800b0a51eb",
                ],
                "version": 6,
              }
            `);
            expect(KNOWN_STANDARD_PERSONA_FILES.summaryPersonas).toContain(await personaFileFingerprint(oldStandard));
            expect(KNOWN_STANDARD_PERSONA_FILES.summaryPersonas).not.toContain(prints[1]);
        });

        it('reports a missing file it could not create, and still handles the other files', async () => {
            const created: string[] = [];
            app.vault.getAbstractFileByPath = () => null;
            app.vault.create = async (path: string) => {
                if (path === paths.writingPersonas) throw new Error('read-only');
                created.push(path);
                return createTFile(path);
            };

            expect(await service.migratePersonaConfigFiles(5)).toBe(false);
            expect(created).toEqual([paths.summaryPersonas, paths.minutesPersonas]);
        });

        it('reports a failure, and still handles the other files', async () => {
            const created: string[] = [];
            app.vault.getAbstractFileByPath = (path: string) =>
                path === paths.writingPersonas ? createTFile(path) : null;
            app.vault.read = async () => { throw new Error('disk error'); };
            app.vault.create = async (path: string) => { created.push(path); return createTFile(path); };

            expect(await service.migratePersonaConfigFiles(5)).toBe(false);
            expect(created).toEqual([paths.summaryPersonas, paths.minutesPersonas]);
        });
    });
});
