import { Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';

/** Show the two-sentence guidance for a stable error code. */
export function showGuidance(plugin: AIOrganiserPlugin, code: string): void {
    new Notice(formatGuidance(describeError(plugin.t, code)), 9000);
}
