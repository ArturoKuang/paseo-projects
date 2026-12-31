const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Common schedules in words; anything else as the expression itself. */
export function describeCron(cron: string): string {
  const [minute, hour, day, month, weekday] = cron.trim().split(/\s+/);
  if (weekday === undefined) return cron;
  if (day === "*" && month === "*" && weekday === "*" && hour === "*") {
    if (/^\d+$/.test(minute)) return `Every hour at :${minute.padStart(2, "0")}`;
    const every = /^\*\/(\d+)$/.exec(minute);
    if (every) return `Every ${every[1]} minutes`;
  }
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && month === "*") {
    const at = new Date(2000, 0, 1, Number(hour), Number(minute)).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (day === "*" && weekday === "*") return `Every day at ${at}`;
    if (day === "*" && weekday === "1-5") return `Weekdays at ${at}`;
    if (day === "*" && /^[0-7]$/.test(weekday)) return `Every ${DAYS[Number(weekday) % 7]} at ${at}`;
    if (weekday === "*" && /^\d+$/.test(day)) return `Day ${day} of every month at ${at}`;
  }
  return cron;
}
