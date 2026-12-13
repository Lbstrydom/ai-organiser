import { DEFAULT_SETTINGS } from '../../src/core/settings';
import { type EpisodeNoteInput } from '../../src/services/newsletter/catchUp/catchUpEpisode';
import { buildEpisodeName } from '../../src/services/newsletter/catchUp/catchUpCoverage';
import { type makeCatchUpVault } from './catchUpVault';

export const brief = (n: string) => `### Fixtures\n\n- **Story ${n} alpha**: Synthetic summary alpha for fixture ${n}. (Sources: Fixture A)\n- **Story ${n} beta**: Synthetic summary beta for fixture ${n}. (Sources: Fixture B)\n`;

export const episodeNotePathIn = (folder: string) => (i: EpisodeNoteInput) => `${folder}/${buildEpisodeName(i.from, i.to, i.id)}`;

export const digest = (d: string) => `# Newsletter Digest — ${d}\n\n<!-- DAILY_BRIEF_START -->\n## Daily Brief\n\n${brief(d.slice(-2))}\n<!-- DAILY_BRIEF_END -->\n\n## Sources\n\n- [[${d}/Fixture 1|Fixture 1]]\n- [[${d}/Fixture 2|Fixture 2]]\n`;

/** A repeatable stand-in for Math.random; `reset` starts the sequence again. */
export function counterRandom(): (() => number) & { reset(): void } {
    let counter = 0;
    return Object.assign(() => ((++counter * 0.137) % 1), { reset: () => { counter = 0; } });
}

export const trashedPathsOf = (vault: () => ReturnType<typeof makeCatchUpVault>) => () => vault().app.fileManager.trashFile.mock.calls.map((c: unknown[]) => (c[0] as { path: string }).path);

export const catchUpSettings = (over: Record<string, unknown> = {}) => ({
    ...DEFAULT_SETTINGS,
    featureFlags: { newsletter: true },
    newsletterAudioPodcast: true,
    newsletterAudioMode: 'on-demand',
    newsletterStoryMemory: true,
    newsletterCatchUpLookbackDays: 7,
    newsletterRetentionDays: 30,
    newsletterPodcastVoice: 'Charon',
    ...over,
}) as never;
