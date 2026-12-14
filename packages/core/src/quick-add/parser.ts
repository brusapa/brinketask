import { englishQuickAddLanguagePack } from './lang-en.js';
import type {
  QuickAddContext,
  QuickAddDate,
  QuickAddEntity,
  QuickAddLanguagePack,
  QuickAddLocale,
  QuickAddPriority,
  QuickAddResult,
  QuickAddToken,
  QuickAddWord,
} from './types.js';

const LANGUAGE_PACKS: Readonly<Record<QuickAddLocale, QuickAddLanguagePack>> = {
  en: englishQuickAddLanguagePack,
};

const WHITESPACE_CHAR_RE = /^\s$/;
const COLLATORS = new Map<QuickAddLocale, Intl.Collator>();

function getCollator(locale: QuickAddLocale): Intl.Collator {
  let collator = COLLATORS.get(locale);
  if (!collator) {
    collator = new Intl.Collator(locale, { sensitivity: 'accent' });
    COLLATORS.set(locale, collator);
  }
  return collator;
}

interface IndexedEntity {
  readonly name: string;
  readonly entity: QuickAddEntity;
}

interface EntityLookup {
  readonly exact: Map<string, QuickAddEntity>;
  readonly groups: readonly IndexedEntity[];
  readonly collator: Intl.Collator;
}

function buildEntityLookup(
  entities: readonly QuickAddEntity[],
  locale: QuickAddLocale,
): EntityLookup {
  const collator = getCollator(locale);
  const exact = new Map<string, QuickAddEntity>();
  const entries: {
    readonly name: string;
    readonly entity: QuickAddEntity;
    readonly order: number;
  }[] = [];

  for (let i = 0; i < entities.length; i += 1) {
    const entity = entities[i]!;
    const { name } = entity;
    if (name.length === 0) continue;
    if (!exact.has(name)) {
      exact.set(name, entity);
    }
    entries.push({ name, entity, order: i });
  }

  entries.sort((a, b) => collator.compare(a.name, b.name) || a.order - b.order);

  const groups: IndexedEntity[] = [];
  for (const entry of entries) {
    const prev = groups[groups.length - 1];
    if (prev === undefined || collator.compare(prev.name, entry.name) !== 0) {
      groups.push({ name: entry.name, entity: entry.entity });
    }
  }

  return { exact, groups, collator };
}

function binarySearchGroups(
  groups: readonly IndexedEntity[],
  candidate: string,
  collator: Intl.Collator,
): QuickAddEntity | null {
  let low = 0;
  let high = groups.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const item = groups[mid]!;
    const cmp = collator.compare(item.name, candidate);
    if (cmp === 0) return item.entity;
    if (cmp < 0) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return null;
}

class LazyEntityLookup {
  private lookup: EntityLookup | null = null;

  constructor(
    private readonly entities: readonly QuickAddEntity[],
    private readonly locale: QuickAddLocale,
  ) {}

  match(candidate: string): QuickAddEntity | null {
    if (candidate.length === 0 || this.entities.length === 0) return null;
    if (this.lookup === null) {
      this.lookup = buildEntityLookup(this.entities, this.locale);
    }
    return (
      this.lookup.exact.get(candidate) ??
      binarySearchGroups(this.lookup.groups, candidate, this.lookup.collator)
    );
  }
}

function isWhitespace(ch: string | undefined): boolean {
  return ch !== undefined && WHITESPACE_CHAR_RE.test(ch);
}

function makeTokenId(type: QuickAddToken['type'], start: number, end: number): string {
  return `${type}:${start}:${end}`;
}

function matchEntityToken(
  type: 'tag' | 'list',
  start: number,
  end: number,
  text: string,
  candidate: string,
  lookup: LazyEntityLookup,
): QuickAddToken | null {
  const matched = lookup.match(candidate);
  if (matched === null) return null;
  return {
    id: makeTokenId(type, start, end),
    type,
    start,
    end,
    text,
    value: { id: matched.id, name: matched.name },
  };
}

interface ScanAtom {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly token: QuickAddToken | null;
}

function scanAtoms(
  input: string,
  tagLookup: LazyEntityLookup,
  listLookup: LazyEntityLookup,
  priorityKeywords: Readonly<Record<string, QuickAddPriority>>,
): ScanAtom[] {
  const atoms: ScanAtom[] = [];
  const len = input.length;
  let i = 0;

  while (i < len) {
    if (isWhitespace(input[i])) {
      i += 1;
      continue;
    }

    const start = i;
    const ch = input[i]!;

    // Quoted `#` or `^` shortcut: must close with `"` followed by whitespace or end-of-string.
    if ((ch === '#' || ch === '^') && input[i + 1] === '"') {
      const closeIdx = input.indexOf('"', i + 2);
      if (closeIdx !== -1 && (closeIdx + 1 === len || isWhitespace(input[closeIdx + 1]))) {
        const end = closeIdx + 1;
        const text = input.slice(start, end);
        const type = ch === '#' ? 'tag' : 'list';
        const token = matchEntityToken(
          type,
          start,
          end,
          text,
          input.slice(i + 2, closeIdx),
          type === 'tag' ? tagLookup : listLookup,
        );
        atoms.push({ start, end, text, token });
        i = end;
        continue;
      }
    }

    while (i < len && !isWhitespace(input[i])) {
      i += 1;
    }
    const end = i;
    const text = input.slice(start, end);
    let token: QuickAddToken | null = null;

    if (text.length > 1) {
      const body = text.slice(1);
      if (ch === '#') {
        token = matchEntityToken('tag', start, end, text, body, tagLookup);
      } else if (ch === '^') {
        token = matchEntityToken('list', start, end, text, body, listLookup);
      } else if (ch === '!') {
        const key = body.toLowerCase();
        const prio = Object.hasOwn(priorityKeywords, key) ? priorityKeywords[key] : undefined;
        if (prio !== undefined) {
          token = {
            id: makeTokenId('priority', start, end),
            type: 'priority',
            start,
            end,
            text,
            value: prio,
          };
        }
      }
    }

    atoms.push({ start, end, text, token });
  }

  return atoms;
}

function buildResult(input: string, tokens: readonly QuickAddToken[]): QuickAddResult {
  const sorted = [...tokens].sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  const tagIds: string[] = [];
  const seenTagIds = new Set<string>();
  let priority: QuickAddPriority | undefined;
  let listId: string | undefined;
  let date: QuickAddDate | undefined;

  for (const token of sorted) {
    if (token.start > cursor) {
      parts.push(input.slice(cursor, token.start));
    }
    cursor = Math.max(cursor, token.end);

    if (token.type === 'tag') {
      if (!seenTagIds.has(token.value.id)) {
        seenTagIds.add(token.value.id);
        tagIds.push(token.value.id);
      }
    } else if (token.type === 'priority') {
      priority = token.value;
    } else if (token.type === 'list') {
      listId = token.value.id;
    } else if (date === undefined) {
      date = token.value;
    }
  }

  if (cursor < input.length) {
    parts.push(input.slice(cursor));
  }

  return {
    input,
    title: parts.join(' ').replace(/\s+/g, ' ').trim(),
    tagIds,
    ...(priority !== undefined ? { priority } : {}),
    ...(listId !== undefined ? { listId } : {}),
    ...(date !== undefined ? { date } : {}),
    tokens: sorted,
  };
}

/**
 * Parses a quick-add task string into a cleaned title, structured task fields, and positioned
 * tokens (`#tag`, `^List`, `!high|!medium|!low`, and a bounded locale date/time grammar).
 *
 * Pure, deterministic, and never throws on arbitrary user text.
 */
export function parseQuickAdd(input: string, ctx: QuickAddContext): QuickAddResult {
  const locale = ctx.locale ?? 'en';
  const weekStart = ctx.weekStart ?? 'monday';
  const dateOrder = ctx.dateOrder ?? 'dmy';
  const tags = ctx.tags ?? [];
  const lists = ctx.lists ?? [];

  const pack = Object.hasOwn(LANGUAGE_PACKS, locale)
    ? LANGUAGE_PACKS[locale]
    : englishQuickAddLanguagePack;
  const tagLookup = new LazyEntityLookup(tags, pack.locale);
  const listLookup = new LazyEntityLookup(lists, pack.locale);

  const atoms = scanAtoms(input, tagLookup, listLookup, pack.priorityKeywords);
  const tokens: QuickAddToken[] = [];
  const wordSegments: QuickAddWord[][] = [];
  let currentSegment: QuickAddWord[] = [];

  for (const atom of atoms) {
    if (atom.token !== null) {
      tokens.push(atom.token);
      if (currentSegment.length > 0) {
        wordSegments.push(currentSegment);
        currentSegment = [];
      }
    } else {
      currentSegment.push({ text: atom.text, start: atom.start, end: atom.end });
    }
  }
  if (currentSegment.length > 0) {
    wordSegments.push(currentSegment);
  }

  if (wordSegments.length > 0) {
    const dateMatch = pack.findFirstDate(wordSegments, { now: ctx.now, weekStart, dateOrder });
    if (dateMatch !== null) {
      tokens.push({
        id: makeTokenId('date', dateMatch.start, dateMatch.end),
        type: 'date',
        start: dateMatch.start,
        end: dateMatch.end,
        text: input.slice(dateMatch.start, dateMatch.end),
        value: dateMatch.value,
      });
    }
  }

  return buildResult(input, tokens);
}

/**
 * Recomputes a `QuickAddResult` after the user dismisses one or more token chips.
 * Dismissed tokens are restored into `title` at their original input positions, and
 * `tagIds` / `priority` / `listId` / `date` are re-derived from the remaining active tokens.
 */
export function applyDismissals(
  result: QuickAddResult,
  dismissedIds: Iterable<string>,
): QuickAddResult {
  const dismissed = dismissedIds instanceof Set ? dismissedIds : new Set(dismissedIds);
  if (dismissed.size === 0) return result;
  const remaining = result.tokens.filter((token) => !dismissed.has(token.id));
  if (remaining.length === result.tokens.length) return result;
  return buildResult(result.input, remaining);
}
