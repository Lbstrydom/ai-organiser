/**
 * A few seconds of a recording, to hear who is speaking. Shared by the speaker review panel and the naming window. The caller owns the
 * `<audio>` element and releases the listener.
 */
import { setIcon, setTooltip } from 'obsidian';
import { listen } from '../utils/domUtils';
import { logger } from '../../utils/logger';

const SAMPLE_SECONDS = 5;

/** The URL of one sample: an HTML5 time fragment stops the playback by itself. */
export const sampleUrl = (url: string, startMs: number): string => `${url}#t=${(startMs / 1000).toFixed(2)},${((startMs + SAMPLE_SECONDS * 1000) / 1000).toFixed(2)}`;

/** Play a sample from its start; a repeated click plays the same seconds again. A refused playback is silent. */
export function playSample(audio: HTMLAudioElement, startMs: number): void {
    const refused = (e: unknown): void => logger.debug('SpeakerNames', `A sample was not played (${e instanceof Error ? e.message : 'unknown'})`);
    try {
        audio.currentTime = Number((startMs / 1000).toFixed(2));
        // Naming works without sound.
        audio.play().catch(refused);
    } catch (e) {
        refused(e);
    }
}

export function renderSampleButton(container: HTMLElement, o: { tooltip: string; speaker: string; onPlay: () => void }): () => void {
    const btn = container.createEl('button', {
        cls: 'ai-organiser-speaker-review-play',
        attr: { 'data-testid': 'speaker-play-preview', 'aria-label': `${o.tooltip} ${o.speaker}` },
    });
    setIcon(btn.createSpan(), 'play');
    setTooltip(btn, o.tooltip);
    return listen(btn, 'click', o.onPlay);
}
