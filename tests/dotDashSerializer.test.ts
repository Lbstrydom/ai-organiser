import { describe, it, expect } from 'vitest';
import type { ConsultantStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { storyboardToMarkdown, SLIDE_ANCHOR } from '../src/services/presentationIr/dotDashSerializer';
import { findAndDecodeAnchor } from '../src/services/presentationIr/dotDashAnchor';
import type { StructuralFinding } from '../src/services/presentationIr/structuralAuditTypes';
import { sb } from './helpers/storyboardFixtures';

const storyboard = sb({
    schemaVersion: 1,
    thesis: 'Growth was regionally concentrated',
    slides: [{
        id: 's1', role: 'insight', action_title: 'EMEA drove 60% of Q3 growth',
        core_message: 'EMEA led every region', evidence_span_ids: ['e1'],
        suggested_visual: 'bar',
        visual_data: { type: 'bar', unit: '%', items: [{ label: 'EMEA', value: 60, evidence_span_id: 'e1' }] },
    }],
});

describe('storyboardToMarkdown', () => {
    it('renders the thesis and the note guide, with no # title (the file name is the title)', () => {
        const md = storyboardToMarkdown(storyboard);
        expect(md.split('\n')[0]).toBe('> **Thesis:** Growth was regionally concentrated');
        expect(md).not.toMatch(/^# /m);
        expect(md).toContain('**Create slides from this outline**');
        expect(md).not.toContain('comment:');
    });

    it('uses the intro it is given (the chat names the chat actions)', () => {
        const md = storyboardToMarkdown(storyboard, { intro: '_Reply with changes, or click **Create slides**._' });
        expect(md).toContain('_Reply with changes, or click **Create slides**._');
        expect(md).not.toContain('Create slides from this outline');
    });

    it('renders each slide as a ## action title with the hidden machine anchor + dot-dash', () => {
        const md = storyboardToMarkdown(storyboard);
        expect(md).toContain('## EMEA drove 60% of Q3 growth');
        expect(md).toContain(`<!-- ${SLIDE_ANCHOR}`);
        expect(md).toContain('- EMEA led every region');
        expect(md).toContain('> visual: bar');
    });

    it('the anchor carries the full visual_data + evidence ids (base64-encoded, round-trippable)', () => {
        const md = storyboardToMarkdown(storyboard);
        const anchorLine = md.split('\n').find((l) => l.includes(SLIDE_ANCHOR));
        expect(anchorLine).toBeTruthy();
        // Payload is base64 (audit H5/H9) — decode to verify it carries the state.
        const decoded = findAndDecodeAnchor(anchorLine || '');
        expect(decoded?.ok).toBe(true);
        if (decoded?.ok) {
            expect(decoded.state.visual_data).toEqual(storyboard.slides[0].visual_data);
            expect(decoded.state.evidence_span_ids).toEqual(['e1']);
        }
    });

    it('ends with a collapsed check callout saying no issues when the outline is clean', () => {
        const md = storyboardToMarkdown(storyboard);
        expect(md.trimEnd().endsWith('> [!success]- Outline check\n> No issues found.')).toBe(true);
    });

    it('lists slide findings in the collapsed callout at the end, by slide number', () => {
        const bySlide = new Map<string, StructuralFinding[]>([
            ['s1', [{ slideId: 's1', dimension: 'action-title', severity: 'minor', message: 'Title may be a label.' }]],
        ]);
        const md = storyboardToMarkdown(storyboard, { bySlide });
        const callout = md.slice(md.indexOf('> [!warning]- Outline check (1)'));
        expect(callout).toContain('> - Slide 1: Title may be a label.');
        expect(md.indexOf('> [!warning]-')).toBeGreaterThan(md.indexOf('> visual: bar'));
    });

    it('lists outline-wide findings first in the callout, after the slides', () => {
        const bySlide = new Map<string, StructuralFinding[]>([
            ['', [{ dimension: 'mece', severity: 'major', message: 'Slides 2 and 3 overlap.' }]],
        ]);
        const md = storyboardToMarkdown(storyboard, { bySlide });
        const deckIdx = md.indexOf('Slides 2 and 3 overlap.');
        const firstSlideIdx = md.indexOf('## EMEA drove 60%');
        expect(deckIdx).toBeGreaterThan(-1);
        expect(deckIdx).toBeGreaterThan(firstSlideIdx); // the check sits at the end
        expect(md).toContain('> - Whole outline: Slides 2 and 3 overlap.');
    });
});
