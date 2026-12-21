import ts from 'typescript';
import { IntlMessageFormat } from 'intl-messageformat';
import { expect, it } from 'vitest';
import { SNOOZE_PRESETS } from '@brinketask/core';
import { presets, units } from '../useSchedule';
import { reportMetrics } from '../report-metrics';
import en from './locales/en.json';

const sources = import.meta.glob<string>(
  ['../**/*.{tsx,ts}', '!../**/*.test.*', '!../**/*.test-data.ts', '!../**/*.d.ts'],
  { query: '?raw', import: 'default', eager: true },
);

const frequencies = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
const kinds = ['folders', 'lists', 'tags'];
const errors = [
  'failed',
  'id_conflict',
  'invalid_title',
  'title_too_long',
  'description_too_long',
  'invalid_priority',
  'invalid_date',
  'validation',
  'not_found',
  'version_conflict',
  'unauthenticated',
  'cannot_restore',
  'cannot_undo',
  'incompatible_reminder_kind',
  'too_many_reminders',
  'invalid_rrule',
  'recurrence_exhausted',
  'not_fired',
  'stale_occurrence',
  'already_handled',
];
// The production call sites below narrow runtime strings before formatting.
// Each pattern contributes keys only while the corresponding call site exists.
const domains: Record<string, readonly string[]> = {
  'report.${key}': reportMetrics,
  'errors.${kind}': errors,
  'errors.${e.kind}': errors,
  'summary.${rule.freq}': frequencies,
  'actions.${p}': SNOOZE_PRESETS,
  'actions.${result.status}': ['snoozed', 'already_handled'],
  'shell.${theme}': ['system', 'light', 'dark'],
  'shell.${v}': ['system', 'light', 'dark'],
  'push.${permission}': ['granted', 'denied', 'default'],
  'priority.p${row.priority}': ['1', '3', '5'],
  'priority.p${priority}': ['0', '1', '3', '5'],
  'priority.p${p}': ['0', '1', '3', '5'],
  'priority.p${token.value}': ['1', '3', '5'],
  'quickAdd.${token.type}': ['tag', 'list', 'priority', 'date'],
  'views.${view}': ['today', 'tomorrow', 'next7', 'completed'],
  'views.${group.heading}': ['today', 'overdue'],
  'views.${mode}': ['manual', 'date', 'priority'],
  'org.create_${kind}': kinds,
  'org.create_${editor.kind}': kinds,
  'org.delete_${editor.kind}': kinds,
  'org.edit_${editor.kind}': kinds,
  'org.consequence_${editor.kind}': kinds,
  'org.${name}': ['blue', 'green', 'purple', 'orange'],
  'schedule.${key}': [
    'zone',
    'preset',
    'frequency',
    'nth',
    'weekday',
    'end',
    'date',
    'time',
    'until',
    'interval',
    'day',
    'count',
  ],
  'schedule.${field}': ['interval', 'day', 'count'],
  'schedule.${s}': [
    ...presets,
    ...Object.keys(units),
    ...frequencies,
    'stored',
    'allday',
    'datetime',
    'never',
  ],
};
function messageKeys(node: ts.Expression): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node))
    return [...messageKeys(node.whenTrue), ...messageKeys(node.whenFalse)];
  if (ts.isIdentifier(node) && node.text === 'message')
    return ['actions.skipped', 'shell.completed'];
  if (ts.isTemplateExpression(node) && node.templateSpans.length === 1) {
    const span = node.templateSpans[0]!;
    const variable = ts.isAsExpression(span.expression)
      ? span.expression.expression
      : span.expression;
    const values = domains[node.head.text + '${' + variable.getText() + '}'];
    if (values) return values.map((v) => node.head.text + v + span.literal.text);
  }
  throw new Error('Unaccounted message ID: ' + node.getText());
}

it('matches catalog entries to production references and parses every ICU message', () => {
  const keys: string[] = [];
  const literals: string[] = [];
  for (const [path, source] of Object.entries(sources)) {
    const file = ts.createSourceFile(
      path,
      source,
      ts.ScriptTarget.Latest,
      true,
      path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText();
        const arg = node.arguments[0];
        if (arg && (callee === 't' || callee.endsWith('.t'))) keys.push(...messageKeys(arg));
        if (arg && callee.endsWith('.formatMessage') && ts.isObjectLiteralExpression(arg)) {
          const id = arg.properties.find(
            (p) => ts.isPropertyAssignment(p) && p.name.getText() === 'id',
          );
          if (id && ts.isPropertyAssignment(id)) keys.push(...messageKeys(id.initializer));
        }
      }
      if (ts.isPropertyAccessExpression(node) && /^en\.\w+\.\w+$/.test(node.getText()))
        keys.push(node.getText().slice(3));
      if (ts.isJsxText(node) && /[a-z]/i.test(node.text))
        literals.push(path + ' ' + node.text.trim());
      if (
        ts.isJsxAttribute(node) &&
        ['aria-label', 'title', 'placeholder'].includes(node.name.getText()) &&
        node.initializer &&
        ts.isStringLiteral(node.initializer)
      )
        literals.push(path + ' ' + node.initializer.text);
      if (
        ts.isJsxExpression(node) &&
        node.expression &&
        ts.isStringLiteralLike(node.expression) &&
        /[a-z]/i.test(node.expression.text) &&
        (!ts.isJsxAttribute(node.parent) ||
          ['title', 'placeholder', 'aria-label'].includes(node.parent.name.getText()))
      )
        literals.push(path + ' ' + node.expression.text);
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  expect(literals).toEqual([]);
  const catalog = Object.entries(en).flatMap(([group, entries]) =>
    Object.entries(entries).map(([key, message]) => {
      new IntlMessageFormat(message, 'en');
      return group + '.' + key;
    }),
  );
  expect([...new Set(keys)].sort()).toEqual(catalog.sort());
});

it.each([
  [0, false, 'Task updated.'],
  [0, true, 'Change undone.'],
  [1, false, 'Could not update the task.'],
  [1, true, 'Could not undo the change.'],
])('formats the single-task outcome with failed=%s and undo=%s', (failed, undo, expected) => {
  expect(
    new IntlMessageFormat(en.menu.single, 'en').format({
      failed: Number(failed),
      undo: String(undo),
    }),
  ).toBe(expected);
});
