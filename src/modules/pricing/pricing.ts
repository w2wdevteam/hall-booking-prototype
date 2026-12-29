// Price of a booking. Pure function: no database, easy to test.
//
// Each minute of the booking costs the hourly rate of the tariff that covers it:
// a hall's own tariff wins over an "all halls" tariff, a narrower time window wins over a wider one.
// No tariff covers the minute -> the hall's base price. Minutes with the same rate are merged into lines,
// so a booking 17:00-20:00 over "day" and "evening" tariffs shows two lines. Then the best duration discount applies.

import { hhmm, minuteOfDay, toMinutes, weekdayOf, fromMinutes } from "../../core/time.ts";

export type Tariff = {
  id: string;
  hall_id: string | null;
  name: string;
  weekdays: string;        // "1,2,3,4,5"
  from_time: string;       // "09:00"
  to_time: string;         // "18:00" or "24:00"
  price_per_hour: number;  // kopecks
};

export type DurationDiscount = { hall_id: string | null; min_minutes: number; percent: number };

export type PriceLine = { from: string; to: string; minutes: number; rate: number; tariff: string; amount: number };

export type Quote = { lines: PriceLine[]; subtotal: number; discountPercent: number; discount: number; total: number };

type Rule = { id: string; name: string; hallSpecific: boolean; days: Set<number>; from: number; to: number; rate: number };

function toRules(hallId: string, tariffs: Tariff[]): Rule[] {
  return tariffs
    .filter((t) => t.hall_id === null || t.hall_id === hallId)
    .map((t) => ({
      id: t.id,
      name: t.name || `${t.from_time}-${t.to_time}`,
      hallSpecific: t.hall_id !== null,
      days: new Set(t.weekdays.split(",").map(Number)),
      from: hhmm(t.from_time),
      to: hhmm(t.to_time),
      rate: t.price_per_hour,
    }))
    // Most specific first: own hall, then the narrowest window.
    .sort((a, b) => Number(b.hallSpecific) - Number(a.hallSpecific) || a.to - a.from - (b.to - b.from));
}

function rateAt(minute: number, rules: Rule[], basePrice: number) {
  const day = weekdayOf(minute);
  const m = minuteOfDay(minute);
  const rule = rules.find((r) => r.days.has(day) && m >= r.from && m < r.to);
  return rule ? { rate: rule.rate, tariff: rule.name } : { rate: basePrice, tariff: "Базовая цена" };
}

export function quote(input: {
  hallId: string;
  basePrice: number;
  start: string;
  end: string;
  tariffs: Tariff[];
  discounts: DurationDiscount[];
}): Quote {
  const startMin = toMinutes(input.start);
  const endMin = toMinutes(input.end);
  const rules = toRules(input.hallId, input.tariffs);

  const lines: PriceLine[] = [];
  for (let t = startMin; t < endMin; t++) {
    const { rate, tariff } = rateAt(t, rules, input.basePrice);
    const last = lines[lines.length - 1];
    if (last && last.rate === rate && last.tariff === tariff) {
      last.minutes++;
      last.to = fromMinutes(t + 1);
    } else {
      lines.push({ from: fromMinutes(t), to: fromMinutes(t + 1), minutes: 1, rate, tariff, amount: 0 });
    }
  }
  for (const l of lines) l.amount = Math.round((l.rate * l.minutes) / 60);
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);

  const duration = endMin - startMin;
  const discountPercent = input.discounts
    .filter((d) => (d.hall_id === null || d.hall_id === input.hallId) && duration >= d.min_minutes)
    .reduce((best, d) => Math.max(best, d.percent), 0);
  const discount = Math.round((subtotal * discountPercent) / 100);

  return { lines, subtotal, discountPercent, discount, total: subtotal - discount };
}
