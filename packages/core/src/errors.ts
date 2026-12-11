export type ReminderValidationErrorCode =
  | 'incompatible_reminder_kind'
  | 'invalid_offset_minutes'
  | 'invalid_days_before';

export class RecurrenceValidationError extends Error {
  readonly code: string;

  constructor(message: string, code = 'invalid_recurrence') {
    super(message);
    this.name = 'RecurrenceValidationError';
    this.code = code;
  }
}

export class RRuleParseError extends RecurrenceValidationError {
  constructor(message: string, code = 'invalid_rrule') {
    super(message, code);
    this.name = 'RRuleParseError';
  }
}

export class RecurrenceExhaustedError extends Error {
  readonly code: string;

  constructor(message: string, code = 'recurrence_exhausted') {
    super(message);
    this.name = 'RecurrenceExhaustedError';
    this.code = code;
  }
}

export class ReminderValidationError extends Error {
  readonly code: ReminderValidationErrorCode;

  constructor(code: ReminderValidationErrorCode, message: string) {
    super(message);
    this.name = 'ReminderValidationError';
    this.code = code;
  }
}
