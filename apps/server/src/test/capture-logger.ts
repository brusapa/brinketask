// A pino logger that keeps every line in memory, to assert on what is (and is not) logged.
// Test-only code.
import { pino, type Logger } from 'pino';

export interface CapturedLogger {
  logger: Logger;
  /** Raw JSON lines written so far. */
  lines: string[];
  /** Everything logged so far, as one string. */
  text(): string;
  clear(): void;
}

export function captureLogger(level = 'trace'): CapturedLogger {
  const lines: string[] = [];
  const logger = pino({ level }, { write: (line: string) => void lines.push(line) });
  return {
    logger,
    lines,
    text: () => lines.join(''),
    clear: () => void lines.splice(0),
  };
}
