/** A note in order two has no `## Actions` section, so whoever looks only there finds nothing: each such export converts first or says why not. */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const ROOT = join(__dirname, '..', 'src');
/** What finds the actions in one section only */
const ONE_SECTION = new Set(['actionsSection', 'actionsBounds', 'actionsHeadingOf']);
/** What reads or converts a note in either order */
const EITHER = new Set(['toOrderOne', 'inOrderOne', 'actionPlaces', 'actionAreas']);
/** Exports that are given a note already in order one, or ask only which heading it is */
const GIVEN_ORDER_ONE: Record<string, string> = {
    'services/meetingPipeline/meetingActions.ts:actionsSection': 'the finder of the one section itself; its callers are followed here',
    'services/meetingPipeline/remakeActions.ts:swapActions': 'a piece of the remake, which converts the note before it (remadeNote, writeNamed)',
    'services/meetingPipeline/remakeActions.ts:swapForRemake': 'swapActions for a remake, on the same converted note',
    'services/meetingPipeline/remakeActions.ts:withoutGuidance': 'a piece of the remake, on the same converted note',
};

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));

/** Whether the finder gets a parameter of the function that toOrderOne is not assigned back to */
function handsOverAsGiven(fn: ts.Node): boolean {
    const params = new Set(((fn as ts.FunctionLikeDeclaration).parameters ?? []).map((p) => p.name.getText()));
    const converted = new Set<string>();
    const given: string[] = [];
    const walk = (n: ts.Node): void => {
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isCallExpression(n.right) && n.right.expression.getText() === 'toOrderOne') converted.add(n.left.getText());
        if (ts.isCallExpression(n) && ONE_SECTION.has(n.expression.getText()) && n.arguments[0] && ts.isIdentifier(n.arguments[0])) given.push(n.arguments[0].text);
        ts.forEachChild(n, walk);
    };
    walk(fn);
    return given.some((g) => params.has(g) && !converted.has(g));
}

function offenders(path: string): string[] {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const uses = new Map<string, Set<string>>();
    // Converts, yet hands the finder a parameter it did not convert
    const raw = new Set<string>();
    const exported: string[] = [];
    for (const s of source.statements) {
        const decls: Array<[string, ts.Node]> = ts.isFunctionDeclaration(s) && s.name ? [[s.name.text, s]]
            : ts.isVariableStatement(s) ? s.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) && d.initializer && ts.isArrowFunction(d.initializer) ? [[d.name.text, d.initializer] as [string, ts.Node]] : [])) : [];
        const isExported = ts.canHaveModifiers(s) && (ts.getModifiers(s) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
        for (const [name, node] of decls) {
            const called = new Set<string>();
            const walk = (n: ts.Node): void => { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) called.add(n.expression.text); ts.forEachChild(n, walk); };
            walk(node);
            if ([...called].some((c) => EITHER.has(c)) && handsOverAsGiven(node)) raw.add(name);
            uses.set(name, called);
            if (isExported) exported.push(name);
        }
    }
    // Through this file's own functions, stopping at one that converts
    const reaches = (name: string, seen: Set<string>): boolean => {
        const called = uses.get(name);
        if (!called || seen.has(name) || [...called].some((c) => EITHER.has(c))) return false;
        seen.add(name);
        return [...called].some((c) => ONE_SECTION.has(c) || reaches(c, seen));
    };
    return exported.filter((n) => raw.has(n) || reaches(n, new Set())).map((n) => `${relative(ROOT, path).replace(/\\/g, '/')}:${n}`);
}

describe('who looks for the actions in one section only', () => {
    it('is listed, with why that is enough', () => {
        expect(files(ROOT).flatMap(offenders).sort()).toEqual(Object.keys(GIVEN_ORDER_ONE).sort());
    });
});
