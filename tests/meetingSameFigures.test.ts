import { describe, expect, it } from 'vitest';
import { sameFigures } from '../src/services/meetingPipeline/heldTalk';

it('a loss is not a profit, and a range has no minus', () => {
    const loss = 'Plant profit is -10M against a 20M forecast';
    expect(sameFigures(loss, 'Plant profit is 10M against a 20M forecast')).toBe(false);
    expect(sameFigures('Plant profit is minus 10 million against 20 million', loss)).toBe(true);
    expect(sameFigures('Plant profit is −€10M against €20M', loss)).toBe(true);
    expect(sameFigures('Plant profit is $-10M against $20M', loss)).toBe(true);
    expect(sameFigures('Plant profit is $-10M against $20M', 'Plant profit is $10M against $20M')).toBe(false);
    expect(sameFigures('Plant profit is minus $10 million against $20 million', loss)).toBe(true);
    expect(sameFigures('Plant profit:-10M against 20M', 'Plant profit:10M against 20M')).toBe(false);
    expect(sameFigures('Plants sell for €4-€5', 'Plants sell for €4 to €5')).toBe(true);
    expect(sameFigures('Plant profit: 20M forecast, 5M -10M actual', 'Plant profit: 20M forecast, 5M and 10M actual')).toBe(false);
});

describe('the same figures, however they are written', () => {
    const line = 'Plant sales stand at 1,414M against a 450M forecast; about 20% arrives in January';
    it.each([
        ['Plant sales are at 1.414 billion against a 450 million forecast', true],
        ['Sales of 450 million, 20 percent of it in January', true],
        // One figure alone says too little; another figure is another matter; a percentage is no plain number; nothing in common
        ['Plant sales are at 450 million', false],
        ['Plant sales are at 1414 million against a 460 million forecast', false],
        ['Plant sales are 450M, and 20 shops sell them', false],
        ['Rent is 450M for the 20% share', false],
    ])('%s: %s', (row, same) => { expect(sameFigures(row, line)).toBe(same); });
});

it('a date, a year or a count alone is no figure in common', () => {
    expect(sameFigures('Plant sales on 18.12.2026 are 450M, up 20%', 'Plant sales on 19.12.2026 are 450M, up 20%')).toBe(false);
    expect(sameFigures('Plant inspection on 18 December 2026', 'Plant order due 18 December 2026')).toBe(false);
    expect(sameFigures('Sorting plants takes 4-5 days', 'Plants sell for 4 or 5 euro')).toBe(false);
    expect(sameFigures('Plant sales in 2027: 450M, up 20%', 'Plant sales in 2026: 450M, up 20%')).toBe(false);
});
