/** Nothing is said twice: a description adds something to its name, and a card says its line once. */
import { describe, expect, it } from 'vitest';
import { PLACES } from '../src/core/settingsPlaces';
import { en } from '../src/i18n/en';

/** Words that carry nothing on their own. */
const FILLER = new Set(('a an and or of to in on for from with your you my this that the these is are be it its as by at not no if when then can will '
    + 'which where what how choose select set setting option use used enter specify').split(' '));
const words = (s: string): string[] => (s.toLowerCase().replace(/\{[^}]*\}/g, '').match(/[a-z]{2,}/g) ?? [])
    .filter((w) => !FILLER.has(w)).map((w) => w.replace(/(ing|es|s|ed)$/, ''));
const onlyRepeats = (name: string, desc: string): boolean => {
    const said = new Set(words(name));
    return words(desc).every((w) => said.has(w));
};

function pairs(part: unknown, path: string): [string, string, string][] {
    if (part === null || typeof part !== 'object') return [];
    const texts = part as Record<string, unknown>;
    const own: [string, string, string][] = [];
    for (const [key, value] of Object.entries(texts)) {
        if (typeof value !== 'string' || !value) continue;
        const base = /^(.*?)(Desc|Description)$/.exec(key)?.[1];
        const name = base !== undefined ? texts[`${base}Name`] ?? texts[`${base}Label`] ?? texts[`${base}Title`] ?? texts[base]
            : key === 'description' || key === 'desc' ? texts.name ?? texts.label ?? texts.title : undefined;
        if (typeof name === 'string') own.push([`${path}.${key}`, name, value]);
    }
    return [...own, ...Object.entries(texts).flatMap(([key, value]) => pairs(value, path ? `${path}.${key}` : key))];
}

/**
 * The sections of a card that may open with a line of their own, because it says what the card's line does not (what is sent, changed or needed).
 * A new one is added here only when it does.
 */
const INTROS: Record<string, string | undefined> = {
    'sub-audio': en.settings.audioTranscription.description,
    'sub-inbox-sweep': en.inboxSweep.description,
    'sub-capture-inbox': en.captureInbox.description,
    'sub-google-tasks': en.googleTasks.description,
    'sub-cloud-inventory': en.cloudInventory.description,
    'sub-vault-upkeep': en.vaultUpkeep.description,
    'sub-ai-workspaces': en.aiWorkspaces.description,
    'sub-agent-connectors': en.agentConnectors.description,
    'sub-agent-index': en.agentIndex.description,
    'sub-notebooklm': en.settings.notebookLM.description,
    'sub-mermaid': en.modals.mermaidChat.settingsDescription,
};

/** Card sections that open with their rows, or with a note of their own that is not a description of the feature (brand, Claude import). */
const NO_INTRO = new Set(['tagging', 'sub-sketch', 'sub-plaud-import', 'sub-projects', 'sub-claude-import', 'sub-find-embeds', 'ai-chat', 'sub-visual-search', 'sub-research', 'sub-pres-models', 'sub-brand']);

describe('short words', () => {
    it('no description only repeats its name', () => {
        expect(pairs(en, '').filter(([, name, desc]) => onlyRepeats(name, desc)).map(([path, name, desc]) => `${path}: "${name}" / "${desc}"`)).toEqual([]);
    });

    it('the check sees a repeat', () => {
        expect(onlyRepeats('Default output', 'Choose the default output')).toBe(true);
        expect(onlyRepeats('Default output', 'Where research results go')).toBe(false);
    });

    it('every card section is decided: a listed intro, or none', () => {
        const parts: Record<string, unknown> = {
            summarization: en.settings.summarization, 'meeting-minutes': en.settings.minutes, 'sub-audio-narration': en.settings.audioNarration,
            'sub-digitisation': en.settings.digitisation, 'sub-kindle': en.settings.kindle, 'sub-semantic-search': en.settings.semanticSearch,
            'sub-canvas': en.canvas, 'sub-bases': en.settings.bases, 'sub-newsletter': en.settings.newsletter, 'sub-export': en.settings.export,
        };
        for (const [id, part] of Object.entries(parts)) {
            const { description, settingsDescription } = part as { description?: string; settingsDescription?: string };
            expect(description ?? settingsDescription, id).toBeUndefined();
        }
        for (const card of PLACES.flatMap((p) => p.cards)) {
            for (const id of card.sections) {
                const intro = INTROS[id];
                if (intro === undefined) { expect(id in parts || NO_INTRO.has(id), `new card section "${id}": list it in INTROS or NO_INTRO`).toBe(true); continue; }
                expect(onlyRepeats(`${en.features[card.feature].label} ${en.features[card.feature].desc}`, intro), id).toBe(false);
            }
        }
    });
});
