import type { TaskPriority } from '../task-schemas.js';

/** Supported quick-add natural-language locales (English in the MVP). */
export type QuickAddLocale = 'en';

/** First day of the calendar week used for `next week` and `next <weekday>`. */
export const QUICK_ADD_WEEK_STARTS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;
export type QuickAddWeekStart = (typeof QUICK_ADD_WEEK_STARTS)[number];

/** Numeric date component order (`dd/mm[/yyyy]` vs `mm/dd[/yyyy]`). */
export type QuickAddDateOrder = 'dmy' | 'mdy';

/** Recognised priority value emitted by `!low` (1), `!medium` (3), and `!high` (5). */
export type QuickAddPriority = Exclude<TaskPriority, 0>;

/** Existing tag or list candidate supplied to the quick-add parser. */
export interface QuickAddEntity {
  readonly id: string;
  readonly name: string;
}

/** Injected parsing context (pure and deterministic; never reads the system clock). */
export interface QuickAddContext {
  /** Reference wall-clock instant in the user's profile time zone. */
  readonly now: Temporal.ZonedDateTime;
  /** Natural-language grammar locale (defaults to `'en'`). */
  readonly locale?: QuickAddLocale;
  /** First day of the week (defaults to `'monday'`). */
  readonly weekStart?: QuickAddWeekStart;
  /** Numeric `dd/mm` vs `mm/dd` order (defaults to `'dmy'`). */
  readonly dateOrder?: QuickAddDateOrder;
  /** Existing tags eligible for `#tag` matching. */
  readonly tags?: readonly QuickAddEntity[];
  /** Existing lists eligible for `^List` matching. */
  readonly lists?: readonly QuickAddEntity[];
}

/** Parsed civil date or civil date+time (wall clock; DST resolution stays on the server). */
export type QuickAddDate =
  | { readonly kind: 'all_day'; readonly date: Temporal.PlainDate }
  | {
      readonly kind: 'datetime';
      readonly date: Temporal.PlainDate;
      readonly time: Temporal.PlainTime;
    };

interface QuickAddTokenBase {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface QuickAddTagToken extends QuickAddTokenBase {
  readonly type: 'tag';
  readonly value: QuickAddEntity;
}

export interface QuickAddPriorityToken extends QuickAddTokenBase {
  readonly type: 'priority';
  readonly value: QuickAddPriority;
}

export interface QuickAddListToken extends QuickAddTokenBase {
  readonly type: 'list';
  readonly value: QuickAddEntity;
}

export interface QuickAddDateToken extends QuickAddTokenBase {
  readonly type: 'date';
  readonly value: QuickAddDate;
}

/** Recognised token with UTF-16 offsets `[start, end)` into the original input string. */
export type QuickAddToken =
  QuickAddTagToken | QuickAddPriorityToken | QuickAddListToken | QuickAddDateToken;

/** Result of parsing a quick-add input string. */
export interface QuickAddResult {
  readonly input: string;
  readonly title: string;
  readonly tagIds: readonly string[];
  readonly priority?: QuickAddPriority;
  readonly listId?: string;
  readonly date?: QuickAddDate;
  readonly tokens: readonly QuickAddToken[];
}

/** Whitespace-delimited word with UTF-16 offsets into the original input. */
export interface QuickAddWord {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** Context passed to a language pack's date/time matcher. */
export interface QuickAddDateParseContext {
  readonly now: Temporal.ZonedDateTime;
  readonly weekStart: QuickAddWeekStart;
  readonly dateOrder: QuickAddDateOrder;
}

/** Matched date/time span returned by a language pack. */
export interface QuickAddDateMatch {
  readonly start: number;
  readonly end: number;
  readonly value: QuickAddDate;
}

/**
 * Per-language grammar plugin for quick-add parsing.
 * Additional languages implement this interface and register in the parser's language map.
 */
export interface QuickAddLanguagePack {
  readonly locale: QuickAddLocale;
  readonly priorityKeywords: Readonly<Record<string, QuickAddPriority>>;
  findFirstDate(
    segments: readonly (readonly QuickAddWord[])[],
    ctx: QuickAddDateParseContext,
  ): QuickAddDateMatch | null;
}
