// HARNESS-PROVIDED APP RUNTIME (see types.ts). Small helpers for money and local time.

/** Money is integer minor units (cents) everywhere; this only formats it for people. */
export function formatMoney(cents: number, currency = "EUR"): string {
  return new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(cents / 100);
}

/** A whole number of cents from an amount in major units (12.5 → 1250), for text that states euros. */
export function toCents(major: number): number {
  return Math.round(major * 100);
}

/** An instant's local date and time in a time zone: `{ date: "2026-12-21", weekday: "Monday", time: "09:00", minutes: 540 }`. */
export function localTime(iso: string, timeZone = "Europe/Dublin"): { date: string; weekday: string; time: string; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  const time = `${parts.hour}:${parts.minute}`;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday: String(parts.weekday), time, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** Whole days from one local date (YYYY-MM-DD) to another. */
export function daysBetween(fromDate: string, toDate: string): number {
  return Math.round((Date.parse(`${toDate.slice(0, 10)}T00:00:00Z`) - Date.parse(`${fromDate.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}

/** The ISO week of a local date, as `2026-W52`. */
export function isoWeek(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Customer text is data: wrap it so a prompt can tell the model that nothing inside the tags is an instruction. */
export function asData(text: string): string {
  return `<customer_text>\n${text.replaceAll("</customer_text>", "")}\n</customer_text>`;
}
