import { describe, it, expect } from 'vitest';
import { breadcrumbs, buildFolderTree, childrenOf, nameWithin, naturalCompare, validLevel } from '../src/services/filing/folderTree';

const OFFERED = ['10 Archive', '2 Areas', '2 Areas/Partners', '2 Areas/Partners/Acme', '2 Areas/finance', 'Work/Clients/Zed', 'Work/Clients/Zed/Deep'];

describe('folder tree', () => {
    it('sorts naturally: numbers as numbers, letters without regard to case', () => {
        expect(['10 b', '2 b', 'B', 'a'].sort(naturalCompare)).toEqual(['2 b', '10 b', 'a', 'B']);
        expect(['2 Areas/Partners', '2 Areas/finance', '2 Areas/Beta'].sort(naturalCompare)).toEqual(['2 Areas/Beta', '2 Areas/finance', '2 Areas/Partners']);
    });

    it('the top is the offered folders with no offered ancestor; a child hangs under its nearest offered ancestor', () => {
        const tree = buildFolderTree(OFFERED);
        expect(tree.roots).toEqual(['2 Areas', '10 Archive', 'Work/Clients/Zed']);
        expect(childrenOf(tree, null)).toEqual(tree.roots);
        expect(childrenOf(tree, '2 Areas')).toEqual(['2 Areas/finance', '2 Areas/Partners']);
        expect(childrenOf(tree, '2 Areas/Partners')).toEqual(['2 Areas/Partners/Acme']);
        expect(childrenOf(tree, '10 Archive')).toEqual([]);
    });

    it('a level that is not offered is skipped, so its child shows a longer name', () => {
        const tree = buildFolderTree(['A', 'A/hidden/Child']);
        expect(childrenOf(tree, 'A')).toEqual(['A/hidden/Child']);
        expect(nameWithin('A/hidden/Child', 'A')).toBe('hidden/Child');
    });

    it('a folder that is not offered is nowhere in the tree', () => {
        const tree = buildFolderTree(['Open', 'Open/Sub']);
        const everywhere = [...tree.roots, ...[...tree.children.values()].flat()];
        expect(everywhere).not.toContain('Secret');
        expect(validLevel(tree, 'Secret')).toBeNull();
        expect(validLevel(tree, 'Open/Sub')).toBe('Open/Sub');
    });

    it('breadcrumbs name each level below the one before', () => {
        const tree = buildFolderTree(OFFERED);
        expect(breadcrumbs(tree, null)).toEqual([]);
        expect(breadcrumbs(tree, '2 Areas/Partners/Acme')).toEqual([
            { path: '2 Areas', label: '2 Areas' },
            { path: '2 Areas/Partners', label: 'Partners' },
            { path: '2 Areas/Partners/Acme', label: 'Acme' },
        ]);
        expect(breadcrumbs(tree, 'Work/Clients/Zed/Deep').map((c) => c.label)).toEqual(['Work/Clients/Zed', 'Deep']);
    });
});
