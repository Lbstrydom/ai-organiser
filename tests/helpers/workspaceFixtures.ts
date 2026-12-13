const ID = '3f2b8f4e-1c2d-4e5f-8a6b-7c8d9e0f1a2b';

export const packInput = () => ({
    vaultId: 'vault',
    aioId: ID,
    projectName: 'Pkm',
    project: { path: 'Projects/Pkm/Pkm.md', text: '---\nstatus: active\n---\n# Pkm\n\nKeep the phone project current.\n' },
    area: { path: 'Areas/Learning.md', text: '# Learning\n\n## AI context\n\nPrefer short answers.\n' },
    sources: [{ path: 'Projects/Pkm/Reading.md', text: 'Read the Drive docs.\n' }],
    reasonNotShareable: () => null,
    resolveLink: () => null,
    linksOf: () => [],
    sharePolicyRevision: 'a'.repeat(64),
});
