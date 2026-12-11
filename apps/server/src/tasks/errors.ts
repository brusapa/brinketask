import {
  RecurrenceExhaustedError,
  RecurrenceValidationError,
  ReminderValidationError,
  RRuleParseError,
} from '@brinketask/core';

export type ApiErrorStatus = 400 | 401 | 403 | 404 | 409 | 503;

/** Structured domain/API error mapped cleanly to a stable JSON error response. */
export class ApiError extends Error {
  override name = 'ApiError';

  constructor(
    readonly status: ApiErrorStatus,
    readonly code: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(code);
  }
}

export function notFound(): ApiError {
  return new ApiError(404, 'not_found');
}

export function badRequest(code: string, details?: Record<string, unknown>): ApiError {
  return new ApiError(400, code, details);
}

export function conflict(code: string, details?: Record<string, unknown>): ApiError {
  return new ApiError(409, code, details);
}

/**
 * Translates `@brinketask/core` validation errors into HTTP 400 {@link ApiError}s with their
 * stable error codes; rethrows unknown errors untouched.
 */
export function mapDomainError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  if (
    error instanceof RRuleParseError ||
    error instanceof RecurrenceValidationError ||
    error instanceof RecurrenceExhaustedError ||
    error instanceof ReminderValidationError
  ) {
    throw new ApiError(400, error.code);
  }
  throw error;
}
