/** The waiting page's rows for the Kindle Scribe: one per book or notebook, and one for older copies that can go. */
import { plural } from '../../utils/plural';
import type { Translations } from '../../i18n/types';
import type { ScribeState } from '../scribe/scribeRuntime';
import type { ProcessItem } from './processProjection';

export function scribeItems(state: ScribeState, t: Translations['scribe']): ProcessItem[] {
    const rows: ProcessItem[] = state.sources.map((s) => ({
        sourceId: s.sourceId, group: 'kindle', title: s.title,
        detail: s.ask ? t.rowAsk : [
            s.fresh > 0 ? plural(s.kind === 'book' ? t.rowItems : t.rowPages, s.fresh) : '',
            s.unread > 0 ? plural(t.rowUnread, s.unread) : '',
        ].filter(Boolean).join(', '),
        actions: ['import'], route: { type: 'scribe', sourceId: s.sourceId },
    }));
    if (state.tidy.length > 0) rows.push({ sourceId: 'tidy', group: 'kindle', title: plural(t.rowTidy, state.tidy.length), actions: ['review'], route: { type: 'scribe', sourceId: null } });
    return rows;
}
