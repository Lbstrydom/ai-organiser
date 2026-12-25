/**
 * Cross-surface taxonomy consistency — THE drift-killer (unified-feature-taxonomy plan §9).
 *
 * Every action declares its stage; where a feature stands in the settings is checked in `settingsPlaces.test.ts`, where an action stands in the
 * full window in `actionEntries.test.ts`. A stage that differs from the one of its feature must be an enumerated override, never a hand-edit.
 */

import { describe, it, expect } from 'vitest';
import { ACTIONS } from '../src/core/actionRegistry';
import { FEATURE_REGISTRY, FEATURE_BY_ID, SECTION_FEATURE, SECTION_HOSTED_FEATURES } from '../src/core/features';
import { WORKFLOW_STAGES } from '../src/core/workflowStages';
import { en } from '../src/i18n/en';

const STAGES = new Set<string>(WORKFLOW_STAGES);

const leaves = ACTIONS.map((leaf) => ({ leaf }));

/**
 * The ONLY sanctioned cross-stage leaf placements: a leaf whose `stage` differs from its
 * owning feature's primary `stage`. Each is intentional (a feature whose commands span
 * stages) and asserted here so a NEW divergence can't sneak in silently.
 */
const DECLARED_OVERRIDES: Record<string, string> = {
    'smart-tag': 'create',          // tagging (refine) → a Create action
    'show-tag-network': 'maintain', // tagging (refine) → vault admin
    'collect-all-tags': 'maintain', // tagging (refine) → vault admin
    'record-audio': 'capture',      // summarize (create) → pulls new audio in
    'refresh-onedrive-embed': 'refine', // onedrive-link (capture) → mutates an existing note's embeds
    'open-project': 'find',         // google-tasks-export (refine) → navigates to a project note, changes nothing
    'open-feature-guide': 'find',   // provider (core) → the note that says what can be done, a way into everything
    'open-welcome': 'find',         // provider (core) → the welcome window, a way into everything
};

describe('cross-surface taxonomy — shared vocabulary', () => {
    it('every feature declares a stage in the shared vocabulary', () => {
        for (const f of FEATURE_REGISTRY) expect(STAGES.has(f.stage)).toBe(true);
    });

    it('every action declares a stage in the shared vocabulary', () => {
        for (const { leaf } of leaves) {
            expect(leaf.stage, `leaf ${leaf.id} missing stage`).toBeDefined();
            expect(STAGES.has(leaf.stage!), `leaf ${leaf.id} stage ${leaf.stage}`).toBe(true);
        }
    });
});

describe('cross-surface taxonomy — declared divergences only (no un-mirrored hand-edits)', () => {
    it('any leaf whose stage differs from its feature stage is an ENUMERATED override', () => {
        for (const { leaf } of leaves) {
            if (!leaf.feature || !leaf.stage) continue;
            const featureStage = FEATURE_BY_ID[leaf.feature].stage;
            if (leaf.stage !== featureStage) {
                expect(DECLARED_OVERRIDES[leaf.id], `undeclared override: ${leaf.id} (${featureStage}→${leaf.stage})`).toBe(leaf.stage);
            }
        }
    });

    it('every enumerated override actually occurs (no stale entries)', () => {
        const actual = new Set(
            leaves
                .filter(({ leaf }) => leaf.feature && leaf.stage && FEATURE_BY_ID[leaf.feature].stage !== leaf.stage)
                .map(({ leaf }) => leaf.id),
        );
        expect(new Set(Object.keys(DECLARED_OVERRIDES))).toEqual(actual);
    });

});

describe('cross-surface taxonomy — shared labels', () => {
    it('stages are labelled from t.workflowStages.* (one source)', () => {
        for (const stage of STAGES) expect(typeof en.workflowStages[stage as keyof typeof en.workflowStages]).toBe('string');
    });
});

describe('cross-surface taxonomy — completeness', () => {
    // Declared exceptions (SSOT: features.ts SECTION_HOSTED_FEATURES, C17): features
    // with NO picker command whose settings panel is hosted INSIDE another feature's
    // section, so an own SECTION_FEATURE mapping would hide the consent UI when disabled.
    const SECTION_HOSTED: ReadonlySet<string> = new Set(SECTION_HOSTED_FEATURES);

    it('every non-core feature is reachable from ≥1 picker leaf or owns a settings section', () => {
        const leafFeatures = new Set(leaves.map(({ leaf }) => leaf.feature).filter(Boolean));
        const sectionOwners = new Set(Object.values(SECTION_FEATURE));
        for (const f of FEATURE_REGISTRY) {
            if (f.core) continue;
            const reachable = leafFeatures.has(f.id) || sectionOwners.has(f.id) || SECTION_HOSTED.has(f.id);
            expect(reachable, `feature ${f.id} unreachable from both surfaces`).toBe(true);
        }
    });

    it('section-hosted exceptions are not ALSO reachable normally (no stale entries)', () => {
        const leafFeatures = new Set(leaves.map(({ leaf }) => leaf.feature).filter(Boolean));
        const sectionOwners = new Set(Object.values(SECTION_FEATURE));
        for (const id of SECTION_HOSTED) {
            expect(leafFeatures.has(id as never) || sectionOwners.has(id as never),
                `'${id}' is reachable normally — remove it from SECTION_HOSTED`).toBe(false);
        }
    });
});
