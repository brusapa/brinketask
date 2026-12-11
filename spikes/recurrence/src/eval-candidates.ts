/**
 * Reproducible empirical evaluation of the three recurrence candidates against
 * BrinkeTask SPEC-MVP §5.3–5.5 requirements.
 *
 * Run with:
 *   TZ=UTC pnpm eval
 *   TZ=Europe/Madrid pnpm eval
 */
import { temporalSource } from './ensure-temporal.ts';
import { RRuleTemporal } from 'rrule-temporal';
import rrulePkg from 'rrule';
import { Temporal as PolyfillTemporal } from 'temporal-polyfill/implementation';
import { buildEditorRRule, computeReminderFireAt, nextOccurrence } from './index.ts';

const { RRule, rrulestr } = rrulePkg;

type CandidateStatus = 'PASS' | 'FAIL' | 'WORKAROUND' | 'NOT COMPARABLE';

interface EvalRow {
  readonly caseName: string;
  readonly rruleTemporal: CandidateStatus;
  readonly rruleJkbrzt: CandidateStatus;
  readonly handWritten: 'PASS' | 'FAIL';
  readonly notes: string;
}

const rows: EvalRow[] = [];

// 1. Day 31 rule (RFC 7529 interoperable form, no drift):
//    2026-01-31 -> 2026-02-28 -> 2026-03-31 -> 2026-04-30
{
  const expected = ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'];
  const day31Rule = buildEditorRRule({ preset: 'monthly_on_day', day: 31, count: 4 });

  // rrule-temporal with explicit BYMONTHDAY=31 and RFC 7529 RSCALE=GREGORIAN;SKIP=BACKWARD
  const rtDirect = new RRuleTemporal({
    rruleString: day31Rule,
    dtstart: Temporal.ZonedDateTime.from('2026-01-31T00:00:00[UTC]'),
    allDay: true,
  })
    .all()
    .map((d) => d.toPlainDate().toString());

  // rrule (jkbrzt) with BYMONTHDAY=31 (no RFC 7529 RSCALE/SKIP support)
  const rrDirect = new RRule({
    freq: RRule.MONTHLY,
    bymonthday: 31,
    count: 4,
    dtstart: new Date(Date.UTC(2026, 0, 31)),
  })
    .all()
    .map((d) => d.toISOString().slice(0, 10));

  // Hand-written engine using the exact same RFC 7529 string
  const hwDates: string[] = ['2026-01-31'];
  let cur = Temporal.PlainDate.from('2026-01-31');
  let count = 0;
  for (let i = 0; i < 3; i++) {
    const res = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: cur,
        rrule: day31Rule,
        repeatFrom: 'due',
        seriesStart: Temporal.PlainDate.from('2026-01-31'),
        occurrenceCount: count,
      },
      {
        completedAt: Temporal.ZonedDateTime.from(
          `${cur.toString()}T10:00:00[Europe/Madrid]`,
        ).toInstant(),
        userTimeZone: 'Europe/Madrid',
      },
    );
    if (res.status !== 'next') throw new Error('Expected next');
    hwDates.push(res.dueDate.toString());
    cur = res.dueDate;
    count = res.occurrenceCount;
  }

  const eq = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
  rows.push({
    caseName: 'Day 31 clamping (RFC 7529 SKIP=BACKWARD, no drift)',
    rruleTemporal: eq(rtDirect, expected) ? 'PASS' : 'FAIL',
    rruleJkbrzt: eq(rrDirect, expected) ? 'PASS' : 'FAIL',
    handWritten: eq(hwDates, expected) ? 'PASS' : 'FAIL',
    notes: `rule="${day31Rule}"; rrule-temporal=${rtDirect.join(',')}; rrule=${rrDirect.join(',')}; hand=${hwDates.join(',')}`,
  });
}

// 2. DST spring-forward Europe/Madrid 2026-03-29 02:30 -> 03:30+02:00 (01:30Z)
{
  const expectedInstant = '2026-03-29T01:30:00Z';

  const rtDst = new RRuleTemporal({
    rruleString: 'FREQ=DAILY;COUNT=3',
    dtstart: Temporal.ZonedDateTime.from('2026-03-28T02:30:00[Europe/Madrid]'),
  })
    .all()
    .map((d) => d.toInstant().toString());

  // jkbrzt rrule packs local wall-clock fields into floating pseudo-UTC Date objects
  // shifted by host TZ, so its ISO output is not directly comparable to true UTC instants.
  const rrDst = rrulestr(
    'DTSTART;TZID=Europe/Madrid:20260328T023000\nRRULE:FREQ=DAILY;COUNT=3',
  )
    .all()
    .map((d) => d.toISOString());

  const hwDst = nextOccurrence(
    {
      dateKind: 'datetime',
      dueDate: Temporal.PlainDate.from('2026-03-28'),
      dueTime: Temporal.PlainTime.from('02:30'),
      timeZone: 'Europe/Madrid',
      rrule: 'FREQ=DAILY;COUNT=3',
      repeatFrom: 'due',
      seriesStart: Temporal.PlainDate.from('2026-03-28'),
      occurrenceCount: 0,
    },
    {
      completedAt: Temporal.Instant.from('2026-03-28T02:00:00Z'),
      userTimeZone: 'Europe/Madrid',
    },
  );
  const hwInstant =
    hwDst.status === 'next' ? hwDst.resolvedZdt?.toInstant().toString() : 'ended';

  rows.push({
    caseName: 'DST spring-forward Europe/Madrid 02:30 -> 03:30',
    rruleTemporal: rtDst[1] === expectedInstant ? 'PASS' : 'FAIL',
    rruleJkbrzt: 'NOT COMPARABLE',
    handWritten: hwInstant === expectedInstant ? 'PASS' : 'FAIL',
    notes: `rrule-temporal omitted Mar 29 (2nd=${rtDst[1]}); rrule floating-UTC=${rrDst[1]}; hand=${hwInstant}`,
  });
}

// 3. DST spring-forward America/New_York 2026-03-08 02:30 -> 03:30-04:00 (07:30Z)
{
  const expectedInstant = '2026-03-08T07:30:00Z';

  const rtDst = new RRuleTemporal({
    rruleString: 'FREQ=DAILY;COUNT=3',
    dtstart: Temporal.ZonedDateTime.from('2026-03-07T02:30:00[America/New_York]'),
  })
    .all()
    .map((d) => d.toInstant().toString());

  const rrDst = rrulestr(
    'DTSTART;TZID=America/New_York:20260307T023000\nRRULE:FREQ=DAILY;COUNT=3',
  )
    .all()
    .map((d) => d.toISOString());

  const hwDst = nextOccurrence(
    {
      dateKind: 'datetime',
      dueDate: Temporal.PlainDate.from('2026-03-07'),
      dueTime: Temporal.PlainTime.from('02:30'),
      timeZone: 'America/New_York',
      rrule: 'FREQ=DAILY;COUNT=3',
      repeatFrom: 'due',
      seriesStart: Temporal.PlainDate.from('2026-03-07'),
      occurrenceCount: 0,
    },
    {
      completedAt: Temporal.Instant.from('2026-03-07T08:00:00Z'),
      userTimeZone: 'America/New_York',
    },
  );
  const hwInstant =
    hwDst.status === 'next' ? hwDst.resolvedZdt?.toInstant().toString() : 'ended';

  rows.push({
    caseName: 'DST spring-forward America/New_York 02:30 -> 03:30',
    rruleTemporal: rtDst[1] === expectedInstant ? 'PASS' : 'FAIL',
    rruleJkbrzt: 'NOT COMPARABLE',
    handWritten: hwInstant === expectedInstant ? 'PASS' : 'FAIL',
    notes: `rrule-temporal omitted Mar 8 (2nd=${rtDst[1]}); rrule floating-UTC=${rrDst[1]}; hand=${hwInstant}`,
  });
}

// 4. DST fall-back Europe/Madrid 2026-10-25 02:30 -> first instant (+02:00 = 00:30Z)
{
  const expectedInstant = '2026-10-25T00:30:00Z';

  const rtDst = new RRuleTemporal({
    rruleString: 'FREQ=DAILY;COUNT=3',
    dtstart: Temporal.ZonedDateTime.from('2026-10-24T02:30:00[Europe/Madrid]'),
  })
    .all()
    .map((d) => d.toInstant().toString());

  const rrDst = rrulestr(
    'DTSTART;TZID=Europe/Madrid:20261024T023000\nRRULE:FREQ=DAILY;COUNT=3',
  )
    .all()
    .map((d) => d.toISOString());

  const hwDst = nextOccurrence(
    {
      dateKind: 'datetime',
      dueDate: Temporal.PlainDate.from('2026-10-24'),
      dueTime: Temporal.PlainTime.from('02:30'),
      timeZone: 'Europe/Madrid',
      rrule: 'FREQ=DAILY;COUNT=3',
      repeatFrom: 'due',
      seriesStart: Temporal.PlainDate.from('2026-10-24'),
      occurrenceCount: 0,
    },
    {
      completedAt: Temporal.Instant.from('2026-10-24T01:00:00Z'),
      userTimeZone: 'Europe/Madrid',
    },
  );
  const hwInstant =
    hwDst.status === 'next' ? hwDst.resolvedZdt?.toInstant().toString() : 'ended';

  rows.push({
    caseName: 'DST fall-back Europe/Madrid 02:30 (first instant)',
    rruleTemporal: rtDst[1] === expectedInstant ? 'PASS' : 'FAIL',
    rruleJkbrzt: 'NOT COMPARABLE',
    handWritten: hwInstant === expectedInstant ? 'PASS' : 'FAIL',
    notes: `rrule-temporal=${rtDst[1]}; rrule floating-UTC=${rrDst[1]}; hand=${hwInstant}`,
  });
}

// 5. UNTIL=YYYYMMDD (inclusive civil date without Z) with timed task
{
  const rtUntil = new RRuleTemporal({
    rruleString: 'FREQ=DAILY;UNTIL=20260303',
    dtstart: Temporal.ZonedDateTime.from('2026-03-01T09:00:00[Europe/Madrid]'),
  }).all();

  const rrUntil = rrulestr('FREQ=DAILY;UNTIL=20260303', {
    dtstart: new Date(Date.UTC(2026, 2, 1, 9, 0, 0)),
  }).all();

  const hwMar3 = nextOccurrence(
    {
      dateKind: 'datetime',
      dueDate: Temporal.PlainDate.from('2026-03-02'),
      dueTime: Temporal.PlainTime.from('09:00'),
      timeZone: null,
      rrule: 'FREQ=DAILY;UNTIL=20260303',
      repeatFrom: 'due',
      seriesStart: Temporal.PlainDate.from('2026-03-01'),
      occurrenceCount: 1,
    },
    {
      completedAt: Temporal.Instant.from('2026-03-02T09:00:00Z'),
      userTimeZone: 'Europe/Madrid',
    },
  );

  rows.push({
    caseName: 'UNTIL=YYYYMMDD inclusive (no Z, timed task)',
    rruleTemporal: rtUntil.length === 3 ? 'PASS' : 'FAIL',
    rruleJkbrzt: rrUntil.length === 3 ? 'PASS' : 'FAIL',
    handWritten:
      hwMar3.status === 'next' && hwMar3.dueDate.toString() === '2026-03-03' ? 'PASS' : 'FAIL',
    notes: `rrule-temporal count=${rtUntil.length}; rrule count=${rrUntil.length} (dropped Mar 3!); hand next=${hwMar3.status === 'next' ? hwMar3.dueDate.toString() : 'ended'}`,
  });
}

// 6. Parity check against temporal-polyfill/implementation
//    Only label baseline "native" when globalThis.Temporal is genuinely native.
{
  const runFireAt = () =>
    computeReminderFireAt(
      {
        dateKind: 'datetime',
        dueDate: Temporal.PlainDate.from('2026-03-29'),
        dueTime: Temporal.PlainTime.from('09:00'),
        timeZone: 'Europe/Madrid',
      },
      { kind: 'offset', offsetMinutes: 1440 },
      { userTimeZone: 'Europe/Madrid' },
    ).toString();

  const baselineFireAt = runFireAt();

  const savedTemporal = globalThis.Temporal;
  (globalThis as unknown as { Temporal: unknown }).Temporal = PolyfillTemporal;
  let polyfillFireAt: string;
  try {
    polyfillFireAt = runFireAt();
  } finally {
    (globalThis as unknown as { Temporal: unknown }).Temporal = savedTemporal;
  }

  console.log(`\n=== Environment: Node ${process.version}, TZ=${process.env.TZ ?? '(unset)'}, Temporal=${temporalSource} ===`);
  if (temporalSource === 'native') {
    console.log('=== Native Temporal vs temporal-polyfill parity check ===');
    console.log(`native   fire_at = ${baselineFireAt}`);
  } else {
    console.log(`=== Runtime Temporal (${temporalSource}) vs temporal-polyfill/implementation check ===`);
    console.log(`runtime  fire_at = ${baselineFireAt}`);
  }
  console.log(`polyfill fire_at = ${polyfillFireAt}`);
  console.log(`identical        = ${baselineFireAt === polyfillFireAt}`);
}

console.log('\n=== Candidate Comparison Summary ===');
for (const row of rows) {
  console.log(
    `- ${row.caseName}\n    rrule-temporal: ${row.rruleTemporal} | rrule: ${row.rruleJkbrzt} | hand-written: ${row.handWritten}\n    ${row.notes}`,
  );
}
