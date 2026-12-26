/** Two styles that come with the plugin are listed by what you get. Ids, stored choices and the person's files are untouched. */
const SHOWN: Record<string, string> = { 'Business Operator': 'Business: for a decision', 'Feynman': 'Simple words: three levels' };

export const shownStyleName = (name: string): string => (Object.hasOwn(SHOWN, name) ? SHOWN[name] : name);
