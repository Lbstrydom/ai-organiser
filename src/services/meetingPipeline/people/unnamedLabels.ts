/** The speakers Confirm would leave without a name, in their own order, and how they are listed in a sentence. */
export function unnamedLabels(labels: readonly string[], named: { has(label: string): boolean }): string[] {
    return labels.filter((l) => !named.has(l));
}

/** "A", "A and B", "A, B and C" */
export function joinLabels(labels: readonly string[]): string {
    if (labels.length <= 1) return labels.join('');
    return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}
