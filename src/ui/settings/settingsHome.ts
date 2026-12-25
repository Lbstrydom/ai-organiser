/** The first page of the settings: the AI, the places with what is on, and the ways to more. */
import type AIOrganiserPlugin from '../../main';
import { PLACES, SETTINGS_PAGES, type SettingsPage, type SettingsPageId } from '../../core/settingsPlaces';
import type { FeatureId } from '../../core/features';
import { GUIDE_ITEMS, type GuideItem } from '../../services/guide/featureGuide';
import { isOpen } from '../../services/aiAdvice';
import type { AiLine, AiLook } from '../../services/aiLines';
import { JOB_FEATURES, mainAiName } from '../../services/aiJobs';
import { isFeatureEnabled } from '../../services/featureService';
import { setupNeeds, type SetupNeed } from '../../services/setupNeeds';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { drawDoor } from './settingsParts';

const usesMainAi = (id: FeatureId): boolean => id !== 'provider' && ((GUIDE_ITEMS[id] as GuideItem).jobs?.includes('text') ?? false);

/** What a place still needs: the steps of its features, and the jobs of the AI that they use and that cannot be done. A shared job counts in every place. */
export function placeNeeds(plugin: AIOrganiserPlugin, page: SettingsPage, look: AiLook | null, isMobile: boolean): { steps: SetupNeed[]; jobs: AiLine[]; connect: boolean } {
    const on = page.cards.map((card) => card.feature).filter((id) => isFeatureEnabled(plugin.settings, id));
    // The visual search has its switch on the card of the search.
    if (on.includes('semantic-search') && isFeatureEnabled(plugin.settings, 'visual-search')) on.push('visual-search');
    // Without any AI there is one thing to do, and no job by itself is worth naming.
    const connect = !!look && !look.facts.mainReady && on.some(usesMainAi);
    return {
        connect,
        steps: setupNeeds(plugin.settings, isMobile).filter((need) => on.includes(need.feature)),
        jobs: connect ? [] : (look?.lines ?? []).filter((line) => isOpen(line) && JOB_FEATURES[line.job].some((id) => on.includes(id))),
    };
}

export function drawHome(plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab, el: HTMLElement, look: AiLook | null, isMobile: boolean): void {
    const { t, settings } = plugin;
    const p = t.settingsPages;
    const count = (n: number, one: string, many: string): string => (n === 1 ? one : many.replace('{n}', String(n)));
    const group = (): HTMLElement => el.createDiv({ cls: 'ai-organiser-settings-doors' });
    const pageDoor = (parent: HTMLElement, id: SettingsPageId, open = '', desc = p.pages[id].desc): void => {
        drawDoor(parent, { icon: SETTINGS_PAGES.find((page) => page.id === id)?.icon, name: p.pages[id].name, desc, open, id, go: () => tab.go(id) });
    };

    if (look && !look.facts.mainReady) {
        drawDoor(group(), { icon: 'bot', name: p.pages['your-ai'].name, desc: p.home.connect, open: p.home.notConnected, id: 'your-ai', go: () => plugin.openWelcome() });
    } else {
        const missing = look?.lines.filter(isOpen).length ?? 0;
        const main = look ? mainAiName(t, look.facts.ownServerIsMain ? 'own-server' : look.facts.cloud) : t.yourAi.unreadable;
        pageDoor(group(), 'your-ai', missing > 0 ? count(missing, p.home.missingOne, p.home.missing) : '', missing > 0 || !look ? main : `${main} · ${p.home.nothingMissing}`);
    }

    el.createEl('h3', { text: p.home.uses });
    const used = group();
    for (const place of PLACES) {
        const on = place.cards.filter((card) => isFeatureEnabled(settings, card.feature)).map((card) => t.features[card.feature].label);
        if (on.length === 0) continue;
        const { steps, jobs } = placeNeeds(plugin, place, look, isMobile);
        const rest = on.length - 3;
        const names = on.slice(0, 3).join(', ') + (rest > 0 ? ` ${p.home.andMore.replace('{n}', String(rest))}` : '');
        pageDoor(used, place.id, steps.length + jobs.length > 0 ? count(steps.length + jobs.length, p.home.stepOne, p.home.steps) : '', names);
    }

    drawDoor(group(), { icon: 'plus', name: p.home.more, desc: p.home.moreDesc, id: 'more', go: () => plugin.openWantList() });
    const rest = group();
    pageDoor(rest, 'privacy');
    pageDoor(rest, 'advanced');
}
