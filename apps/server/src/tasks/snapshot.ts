import type { RepeatFrom, TaskDateKind, TaskStatus } from '@brinketask/core';

export interface SnapshotPendingJob {
  readonly reminderId: string;
  readonly userId: string;
  readonly occurrenceDate: string;
  readonly occurrenceTime: string | null;
  readonly fireAt: string;
  readonly generation: number;
}

export interface SnapshotSubtaskState {
  readonly id: string;
  readonly versionBefore: number;
  readonly versionAfter: number;
  readonly status: TaskStatus;
  readonly completedAt: string | null;
  readonly completedBy: string | null;
  readonly dateKind: TaskDateKind;
  readonly dueDate: string | null;
  readonly dueTime: string | null;
  readonly timeZone: string | null;
  readonly dueAt: string | null;
  readonly pendingJobs: readonly SnapshotPendingJob[];
  readonly checklist: readonly SnapshotChecklistState[];
}

export interface SnapshotChecklistState {
  readonly id: string;
  readonly checked: boolean;
  readonly checkedAt: string | null;
}

export interface SnapshotTaskState {
  readonly status: TaskStatus;
  readonly completedAt: string | null;
  readonly completedBy: string | null;
  readonly dateKind: TaskDateKind;
  readonly dueDate: string | null;
  readonly dueTime: string | null;
  readonly timeZone: string | null;
  readonly dueAt: string | null;
  readonly rrule: string | null;
  readonly repeatFrom: RepeatFrom | null;
  readonly seriesStart: string | null;
  readonly occurrenceCount: number;
}

/**
 * Stored in `task_completions.snapshot` (JSONB) so `POST /tasks/:id/undo` can restore the task,
 * its subtasks, checklist items, and pending reminder jobs atomically.
 */
export interface TaskCompletionSnapshot {
  readonly taskVersion: number;
  readonly userTimeZone: string;
  readonly task: SnapshotTaskState;
  readonly subtasks: readonly SnapshotSubtaskState[];
  readonly checklist: readonly SnapshotChecklistState[];
  readonly pendingJobs: readonly SnapshotPendingJob[];
}
