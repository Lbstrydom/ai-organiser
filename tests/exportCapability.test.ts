/**
 * Export capability is part of pattern selection: nothing the designer is offered reaches PowerPoint
 * as a picture. Only kinds with a native PPTX painter are offered (an allowlist, pinned here against
 * the renderer's own dispatch), so a new kind is never offered before its painter exists.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { VISUAL_CAPABILITIES } from '../src/services/presentationIr/visualCapabilities';
import { isPatternId } from '../src/services/presentationIr/patternBlocks';
import { drawnNativelyInPptx, PPTX_NATIVE_KINDS } from '../src/services/presentationIr/designerMenu';

const PICTURE_KINDS = ['custom', 'image', 'svg'];

describe('every offerable capability is drawn natively in PowerPoint', () => {
    it('the allowlist is exactly the PPTX renderer\'s cases minus the picture kinds', () => {
        const src = readFileSync('src/services/presentationIr/irToPptx.ts', 'utf8');
        const body = src.slice(src.indexOf('function renderBlock('));
        const cases = new Set([...body.slice(0, body.indexOf('\n}\n')).matchAll(/case '([a-z0-9-]+)'/g)].map((m) => m[1]));
        const expected = [...cases].filter((k) => !PICTURE_KINDS.includes(k)).sort();
        expect([...PPTX_NATIVE_KINDS].sort()).toEqual(expected);
    });
    it('the picture kinds are refused', () => {
        const refused = VISUAL_CAPABILITIES.filter((c) => !drawnNativelyInPptx(c)).map((c) => c.irKind).sort();
        expect(refused).toEqual(PICTURE_KINDS);
    });
    it('every pattern capability names a pattern or exhibit the shared layout draws', () => {
        const unknown = VISUAL_CAPABILITIES.filter((c) => c.irKind === 'pattern' && !(c.patternId && (isPatternId(c.patternId) || ['roadmap', 'issue-tree', 'team-org'].includes(c.patternId)))).map((c) => c.id);
        expect(unknown).toEqual([]);
    });
});
