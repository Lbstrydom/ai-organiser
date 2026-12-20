import { describe, expect, it } from 'vitest';
import { parseSweepLine } from '../src/services/inboxSweep/sweepLineForm';
import { waitingNameOf } from '../src/services/inboxSweep/sweepReport';
import { kindOfText } from '../src/services/inboxSweep/tasksRouting';
import { legacyTaskKeys } from '../src/services/inboxSweep/sweepItemIdentity';

describe('the kind prefix of a stored sweep line has one reader', () => {
    it.each([
        ['Waiting for Anna Berg: send the figures', 'waiting_for', 'Anna Berg', 'send the figures'],
        ['Waiting: send the figures', 'waiting_for', null, 'send the figures'],
        ['waiting for anna berg:  send the figures', 'waiting_for', 'anna berg', 'send the figures'],
        ['waiting:send the figures', 'waiting_for', null, 'send the figures'],
        ['WAITING FOR  Anna Berg :  send the figures', 'waiting_for', 'Anna Berg', 'send the figures'],
        ['Waiting for A:B: x', 'waiting_for', 'A:B', 'x'],
        ['Project: Launch', 'project', null, 'Launch'],
        ['someday:  Learn Italian', 'someday_maybe', null, 'Learn Italian'],
        ['Send the figures', 'next_action', null, 'Send the figures'],
        ['Waiting for the report to come in', 'next_action', null, 'Waiting for the report to come in'],
        ['Waiting for : x', 'next_action', null, 'Waiting for : x'],
    ])('%s', (text, kind, name, body) => {
        expect(parseSweepLine(text)).toEqual({ kind, name, body });
    });

    it('every reader agrees on the same lines', () => {
        for (const text of ['Waiting for Anna Berg: x', 'waiting for anna berg: x', 'Waiting: x']) {
            expect(kindOfText(text)).toBe('waiting_for');
            expect(legacyTaskKeys(text)).toEqual(['|x']);
        }
        expect(waitingNameOf('waiting for anna berg: x')).toBe('anna berg');
        expect(waitingNameOf('Waiting: x')).toBeNull();
        expect(waitingNameOf('Waiting for [[5 People/Anna Berg|Anna Berg]]: x')).toBe('Anna Berg');
        expect(waitingNameOf('Send it')).toBeNull();
    });

    it('a name is cut at 200 characters, so a longer one is no name', () => {
        expect(parseSweepLine(`Waiting for ${'a'.repeat(201)}: x`).name).toBeNull();
        expect(parseSweepLine(`Waiting for ${'a'.repeat(200)}: x`).name).toBe('a'.repeat(200));
    });
});
