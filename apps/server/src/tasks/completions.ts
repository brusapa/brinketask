import { sql, type AnyColumn, type SQL } from 'drizzle-orm';

/**
 * Shared SQL predicates for "current completion" semantics on `task_completions`.
 *
 * A `task_completions` row is current iff:
 * - `kind IN ('completed', 'skipped')` (or restricted to `'completed'` by the Completed view), AND
 * - no row with `kind IN ('reverted', 'reopened')` references it via `reverts_id`.
 *
 * Every path (per-occurrence uniqueness guard, Completed view, undo eligibility, and reopen's
 * completion lookup) uses this single helper so they cannot drift.
 */

export type ActiveCompletionKind = 'completed' | 'skipped';

export function isNotSupersededCompletionSql(completionIdExpr: SQL | AnyColumn): SQL {
  return sql`NOT EXISTS (
    SELECT 1
    FROM task_completions rev
    WHERE rev.kind IN ('reverted', 'reopened')
      AND rev.reverts_id = ${completionIdExpr}
  )`;
}

export function isCurrentCompletionSql(
  columns: {
    readonly id: SQL | AnyColumn;
    readonly kind: SQL | AnyColumn;
  },
  options?: { readonly kinds?: readonly ActiveCompletionKind[] },
): SQL {
  const kinds = options?.kinds;
  // Emit literal SQL predicates so PostgreSQL always matches partial indexes such as
  // `task_completions_completed_at_id_idx` (`WHERE kind = 'completed'`).
  const kindPredicate =
    kinds?.length === 1 && kinds[0] === 'completed'
      ? sql`${columns.kind} = 'completed'`
      : kinds?.length === 1 && kinds[0] === 'skipped'
        ? sql`${columns.kind} = 'skipped'`
        : sql`${columns.kind} IN ('completed', 'skipped')`;
  return sql`(${kindPredicate} AND ${isNotSupersededCompletionSql(columns.id)})`;
}
