// @vitest-environment happy-dom
/**
 * The slides flow cleanup (2026-12): the Plan choice comes first, says what each option does
 * and is remembered; Send says what it will do; slide actions appear only once there are
 * slides; the outline's short title; the outline command is shown once and only on an outline.
 */
import { describe, it, expect, vi } from 'vitest';

import { QUIET_PORTS } from './helpers/quietPorts';
import { renderCreatePanel, type CreatePanelOptions } from '../src/ui/chat/presentation/CreatePanel';
import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';
import { outlineTitle } from '../src/services/presentationIr/outlineTitle';
import { markdownToStoryboard } from '../src/services/presentationIr/dotDashParser';
import { storyboardToMarkdown } from '../src/services/presentationIr/dotDashSerializer';
import { checkRequirement, buildContext } from '../src/ui/modals/pickerRequirements';
import { planMenu, type MenuPorts } from '../src/ui/menuPlan';
import { DEFAULT_CREATION_CONFIG } from '../src/services/chat/presentationSourceService';
import type { CreationConfig } from '../src/services/chat/presentationTypes';
import { sb } from './helpers/storyboardFixtures';
import { en } from '../src/i18n/en';
import { installObsidianDomShims } from './helpers/obsidianDom';

installObsidianDomShims();

const u = en.modals.unifiedChat;

function panel(config: Partial<CreationConfig> = {}, extra: Partial<CreatePanelOptions> = {}) {
    let cfg: CreationConfig = { ...DEFAULT_CREATION_CONFIG, ...config };
    const container = document.createElement('div');
    const onConfigChange = vi.fn((next: CreationConfig) => { cfg = next; });
    const controller = {
        getSnapshot: () => ({ selected: [], states: [], autoDetectedStale: false }),
        subscribe: () => () => {},
        redetectActive: vi.fn(), addSource: vi.fn(), removeSource: vi.fn(), preloadAsync: vi.fn(), getResolvedSources: () => [],
    };
    const plugin = { settings: { serviceType: 'cloud', cloudServiceType: 'claude', cloudModel: '' } };
    renderCreatePanel(container, {
        app: {} as never, plugin: plugin as never, controller: controller as never, t: u,
        getConfig: () => cfg, onConfigChange, ...extra,
    });
    return { container, onConfigChange, config: () => cfg };
}

describe('the create panel', () => {
    it('puts the Plan choice first, each option with its one-line description', () => {
        const { container } = panel();
        const first = container.querySelector('.ai-organiser-pres-create-row');
        expect(first?.querySelector('.ai-organiser-pres-create-row-label')?.textContent).toBe(u.slideCreatePlanLabel);
        const options = Array.from(container.querySelectorAll('.ai-organiser-pres-create-plan-pill'));
        expect(options.map((o) => o.querySelector('.ai-organiser-pres-create-plan-name')?.textContent)).toEqual(['Outline first', 'Straight to slides']);
        expect(options.map((o) => o.querySelector('.ai-organiser-pres-create-plan-desc')?.textContent))
            .toEqual(['Check the titles and story, then build', 'Fastest, refine afterwards']);
    });

    it('a Plan click reports the new choice', () => {
        const { container, config } = panel({ planMode: 'direct' });
        (container.querySelector('.ai-organiser-pres-create-plan-pill') as HTMLElement).click();
        expect(config().planMode).toBe('storyline');
    });

    it('offers Saved presentations only when the chat can show them', () => {
        expect(panel().container.querySelector('.ai-organiser-pres-create-saved')).toBeNull();
        const onOpenSaved = vi.fn();
        const { container } = panel({}, { onOpenSaved });
        const link = container.querySelector('.ai-organiser-pres-create-saved') as HTMLElement;
        expect(link.textContent).toBe('Saved presentations');
        link.click();
        expect(onOpenSaved).toHaveBeenCalledOnce();
    });
});

describe('the slides chat', () => {
    type Probe = {
        creationConfig: CreationConfig; deck: Record<string, unknown>; pendingStoryline: unknown;
        onCreationConfigChange(ctx: unknown, next: CreationConfig): void;
        getPlaceholder: PresentationModeHandler['getPlaceholder'];
        getSendLabel: NonNullable<PresentationModeHandler['getSendLabel']>;
        getActionDescriptors: PresentationModeHandler['getActionDescriptors'];
    };
    const handler = (hooks = {}) => new PresentationModeHandler(hooks) as unknown as Probe;

    it('Send and the input say what happens: draft an outline or make the slides', () => {
        const h = handler();
        h.creationConfig.planMode = 'storyline';
        expect(h.getSendLabel(en)).toBe('Draft outline');
        expect(h.getPlaceholder(en)).toBe(u.placeholderPresentationOutline);
        h.creationConfig.planMode = 'direct';
        expect(h.getSendLabel(en)).toBe('Make slides');
        expect(h.getPlaceholder(en)).toBe(u.placeholderPresentation);
        h.pendingStoryline = { catalog: [], storyboard: {}, storylineMarkdown: '', deckName: 'x' };
        expect(h.getPlaceholder(en)).toBe(u.placeholderPresentationOutlineReview);
        expect(h.getSendLabel(en)).toBe(u.send);
    });

    it('remembers a new Plan choice and refreshes the input; other changes do not save', () => {
        const refreshInput = vi.fn();
        const h = handler({ refreshInput });
        const saveSettings = vi.fn(async () => {});
        const ctx = { fullPlugin: { settings: { presentationPlanMode: 'direct' }, saveSettings } };
        h.onCreationConfigChange(ctx, { ...h.creationConfig, length: 12 });
        expect(saveSettings).not.toHaveBeenCalled();
        h.onCreationConfigChange(ctx, { ...h.creationConfig, planMode: 'storyline' });
        expect(ctx.fullPlugin.settings.presentationPlanMode).toBe('storyline');
        expect(saveSettings).toHaveBeenCalledOnce();
        expect(refreshInput).toHaveBeenCalledOnce();
    });

    it('shows no slide actions before there are slides', () => {
        expect(handler().getActionDescriptors(en)).toEqual([]);
    });

    it('once there are slides: one Export slides with two formats, Polish, and no second Discard', () => {
        const h = handler();
        Object.assign(h.deck, { html: '<deck>', phase: 'preview-ready' });
        const actions = h.getActionDescriptors(en);
        expect(actions.map((a) => a.id)).toEqual(['export-slides', 'polish']);
        expect(actions[0].menu?.map((m) => m.id)).toEqual(['export-html', 'export-pptx']);
        // Every label is a translated key, never hard-coded English.
        for (const a of actions) {
            expect(u[a.labelKey as keyof typeof u], a.labelKey).toBeTypeOf('string');
            expect(u[a.tooltipKey as keyof typeof u], a.tooltipKey).toBeTypeOf('string');
            for (const m of a.menu ?? []) expect(u[m.labelKey as keyof typeof u], m.labelKey).toBeTypeOf('string');
        }
    });
});

describe('the outline title', () => {
    it('takes the subject from a long request, not the whole prompt', () => {
        expect(outlineTitle('Create a presentation about regional growth for the board. Focus on EMEA.')).toBe('Regional growth for the board');
        expect(outlineTitle('please make me a short slide deck on onboarding new starters')).toBe('Onboarding new starters');
        expect(outlineTitle('Quarterly plan: hiring / budget?')).toBe('Quarterly plan hiring budget');
    });
    it.each([
        ['Create slides onboarding new starters', 'Onboarding new starters'],
        ['Create slides forecasting revenue', 'Forecasting revenue'],
        ['make a deck offering options', 'Offering options'],
        ['Create a slideshow plan', 'Create a slideshow plan'],
        ['Create slides for forecasting', 'Forecasting'],
    ])('never cuts into the subject: %s', (input, title) => {
        expect(outlineTitle(input)).toBe(title);
    });
    it('keeps it short and falls back when nothing is left', () => {
        expect(outlineTitle('one two three four five six seven eight nine ten').split(' ')).toHaveLength(8);
        expect(outlineTitle('   ')).toBe('Outline');
        expect(outlineTitle('Create a presentation')).toBe('Outline');
    });
});

describe('the outline note', () => {
    const board = sb({
        schemaVersion: 1, thesis: 'Growth was regionally concentrated',
        slides: [
            { id: 's1', role: 'insight', action_title: 'EMEA led', core_message: 'EMEA grew fastest', evidence_span_ids: [], suggested_visual: 'none', visual_data: { type: 'none' } },
            { id: 's2', role: 'insight', action_title: 'APAC next', core_message: 'APAC follows', evidence_span_ids: [], suggested_visual: 'none', visual_data: { type: 'none' } },
        ],
    });
    it('round-trips with the check callout at the end, which never becomes a slide point', () => {
        const bySlide = new Map([['s2', [{ slideId: 's2', dimension: 'action-title' as const, severity: 'minor' as const, message: 'Title may be a label.' }]]]);
        const md = storyboardToMarkdown(board, { bySlide });
        const back = markdownToStoryboard(md);
        expect(back.ok).toBe(true);
        if (back.ok) {
            expect(back.value.storyboard.slides.map((s) => s.core_message)).toEqual(['EMEA grew fastest', 'APAC follows']);
        }
    });
});

describe('Create slides from this outline', () => {
    const t = en;
    const ctx = (extension: string | null, text: string) => buildContext({
        activeFile: extension ? { extension } : null,
        editor: { somethingSelected: () => false, getValue: () => text },
        hasMarkdownFiles: true, enableSemanticSearch: false, hasVectorStore: false,
    });
    const outline = '## A title\n<!-- aio-slide:1 eyJpZCI6InMxIn0= -->\n- point';

    it('is available only on an outline note', () => {
        expect(checkRequirement('storyline-note', ctx('md', outline), t).met).toBe(true);
        const plain = checkRequirement('storyline-note', ctx('md', '# Just a note'), t);
        expect(plain.met).toBe(false);
        expect(plain.reason).toBe(t.modals.commandPicker.requiresReasonOutline);
        expect(checkRequirement('storyline-note', ctx(null, ''), t).met).toBe(false);
    });

    it('is shown once in the right-click menu, in Slides and diagrams after Create slides', () => {
        const p: MenuPorts = {
            ...QUIET_PORTS, kind: 'file', isOpenFile: true, contributions: [], offered: () => true, commandReady: () => true, acceptsFile: () => false,
            label: (d) => d.id, marked: false, touch: false, canOpenFor: () => false, runOpening: vi.fn(), runOnFile: vi.fn(), runOnOpen: vi.fn(), runCommand: vi.fn(), facts: new Set(['storyline', 'note']),
        };
        const plan = planMenu(p);
        const everywhere = [...plan.top, ...plan.groups.flatMap((g) => [...g.onItem, ...g.anywhere])].map((a) => a.id);
        expect(everywhere.filter((id) => id === 'build-presentation-from-storyline')).toHaveLength(1);
        expect(plan.top.map((a) => a.id)).not.toContain('build-presentation-from-storyline');
        const slides = plan.groups.find((g) => g.id === 'slides')!;
        const order = [...slides.onItem, ...slides.anywhere].map((a) => a.id);
        expect(order.indexOf('presentation-chat')).toBeLessThan(order.indexOf('build-presentation-from-storyline'));
    });
});
