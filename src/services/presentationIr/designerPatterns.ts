/**
 * Pattern answers of the designer pass (slide-designer-framework plan §2.3, §6.1).
 * The designer fills a pattern's slots BY REFERENCE; code resolves each reference to
 * the item's own text (or a permitted shortening) and builds the `pattern` block.
 *
 * Patterns ship in PR 3 of the plan; until then no pattern entry is ever on a menu
 * (the `patterns` member is not built), and any pattern answer is refused.
 */
import type { Result } from '../../core/result';
import { err } from '../../core/result';
import type { Block } from './slideIr';
import type { SlideItem } from './designerItems';
import type { MenuEntry } from './designerMenu';

export interface DesignerPatternAnswer {
    readonly slideId: string;
    readonly outcome: 'pattern';
    readonly entryId: string;
    readonly slots: Record<string, unknown>;
}

export interface PatternAcceptance {
    readonly block: Block;
    /** True when the block is built from the slide's sentences, so the paragraph is replaced. */
    readonly consumesSentences: boolean;
}

export function acceptPatternAnswer(
    _answer: DesignerPatternAnswer,
    _entry: MenuEntry,
    _items: readonly SlideItem[],
    _numbers: ReadonlySet<string>,
): Result<PatternAcceptance> {
    return err('patterns-not-built');
}
