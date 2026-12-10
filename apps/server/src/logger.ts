import { pino, type Logger } from 'pino';

export type { Logger };

/** JSON logs to stdout. Use `pino-pretty` in development to make them readable. */
export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'brinketask' },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
  });
}
