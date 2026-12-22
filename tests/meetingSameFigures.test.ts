import { describe, expect, it } from 'vitest';
import { sameFigures } from '../src/services/meetingPipeline/heldTalk';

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
