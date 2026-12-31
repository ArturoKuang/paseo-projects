const RANGES = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
] as const;

function parseField(field: string, [low, high]: readonly [number, number]): Set<number> {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) throw new Error(`Invalid cron field: ${field}`);
    const step = match[4] ? Number(match[4]) : 1;
    const from = match[1] === "*" ? low : Number(match[2]);
    const to = match[1] === "*" || (match[4] && !match[3]) ? high : Number(match[3] ?? match[2]);
    if (step < 1 || from < low || to > high || from > to) throw new Error(`Invalid cron field: ${field}`);
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

/** The next run of a five-field cron expression after `after`, in the host's time zone. */
export function nextRun(expression: string, after: Date): Date | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("A schedule needs five cron fields, such as `0 9 * * 1-5`.");
  const [minutes, hours, days, months, weekdays] = fields.map((f, i) => parseField(f, RANGES[i]));
  if (weekdays.has(7)) weekdays.add(0);
  const anyDay = fields[2].startsWith("*");
  const anyWeekday = fields[4].startsWith("*");
  const day = new Date(after.getFullYear(), after.getMonth(), after.getDate());
  for (let i = 0; i < 366 * 5; i += 1, day.setDate(day.getDate() + 1)) {
    const inMonth = days.has(day.getDate());
    const inWeek = weekdays.has(day.getDay());
    // Cron runs on either match when both day fields are restricted.
    const dayMatches = anyDay || anyWeekday ? inMonth && inWeek : inMonth || inWeek;
    if (!months.has(day.getMonth() + 1) || !dayMatches) continue;
    for (const hour of [...hours].sort((a, b) => a - b)) {
      for (const minute of [...minutes].sort((a, b) => a - b)) {
        const run = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
        if (run > after && run.getHours() === hour) return run;
      }
    }
  }
  return null;
}
