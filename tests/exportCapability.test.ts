/**
 * Export capability is part of pattern selection: nothing the designer is offered reaches PowerPoint
 * as a picture. The picture kinds (image, svg, custom) are filtered out of every menu.
 */
import { describe, it, expect } from 'vitest';
import { VISUAL_CAPABILITIES } from '../src/services/presentationIr/visualCapabilities';
import { isPatternId } from '../src/services/presentationIr/patternBlocks';
import { drawnNativelyInPptx } from '../src/services/presentationIr/designerMenu';

describe('every offerable capability is drawn natively in PowerPoint', () => {
    it('the picture kinds are refused, every other kind is offered', () => {
        const refused = VISUAL_CAPABILITIES.filter((c) => !drawnNativelyInPptx(c)).map((c) => c.irKind).sort();
        expect(refused).toEqual(['custom', 'image', 'svg']);
    });
    it('every pattern capability names a pattern or exhibit the shared layout draws', () => {
        const unknown = VISUAL_CAPABILITIES.filter((c) => c.irKind === 'pattern' && !(c.patternId && (isPatternId(c.patternId) || ['roadmap', 'issue-tree', 'team-org'].includes(c.patternId)))).map((c) => c.id);
        expect(unknown).toEqual([]);
    });
});
