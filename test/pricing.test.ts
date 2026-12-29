import { test } from "node:test";
import assert from "node:assert/strict";
import { quote, type Tariff } from "../src/modules/pricing/pricing.ts";

const t = (over: Partial<Tariff>): Tariff => ({
  id: Math.random().toString(), hall_id: null, name: "", weekdays: "1,2,3,4,5", from_time: "09:00", to_time: "17:00", price_per_hour: 1000, ...over,
});
// 2026-12-28 is a Monday, 2027-01-02 a Saturday.
const MON = "2026-12-28";
const SAT = "2027-01-02";

test("one tariff, whole hours", () => {
  const q = quote({ hallId: "h", basePrice: 500, start: `${MON}T10:00`, end: `${MON}T12:00`, tariffs: [t({})], discounts: [] });
  assert.equal(q.total, 2000);
  assert.equal(q.lines.length, 1);
});

test("booking over two tariffs is split by time", () => {
  const tariffs = [t({ name: "day" }), t({ name: "evening", from_time: "17:00", to_time: "23:00", price_per_hour: 2000 })];
  const q = quote({ hallId: "h", basePrice: 0, start: `${MON}T16:00`, end: `${MON}T18:30`, tariffs, discounts: [] });
  assert.deepEqual(q.lines.map((l) => [l.tariff, l.minutes, l.amount]), [["day", 60, 1000], ["evening", 90, 3000]]);
  assert.equal(q.total, 4000);
});

test("hall's own tariff wins over the general one", () => {
  const tariffs = [t({ price_per_hour: 1000 }), t({ hall_id: "big", price_per_hour: 3000 })];
  assert.equal(quote({ hallId: "big", basePrice: 0, start: `${MON}T10:00`, end: `${MON}T11:00`, tariffs, discounts: [] }).total, 3000);
  assert.equal(quote({ hallId: "small", basePrice: 0, start: `${MON}T10:00`, end: `${MON}T11:00`, tariffs, discounts: [] }).total, 1000);
});

test("weekday decides the tariff, uncovered time uses the base price", () => {
  const tariffs = [t({}), t({ weekdays: "6,7", price_per_hour: 4000 })];
  assert.equal(quote({ hallId: "h", basePrice: 0, start: `${SAT}T10:00`, end: `${SAT}T11:00`, tariffs, discounts: [] }).total, 4000);
  const evening = quote({ hallId: "h", basePrice: 600, start: `${MON}T20:00`, end: `${MON}T21:30`, tariffs, discounts: [] });
  assert.equal(evening.lines[0].tariff, "Базовая цена");
  assert.equal(evening.total, 900);
});

test("duration discount: the best matching one", () => {
  const discounts = [{ hall_id: null, min_minutes: 120, percent: 5 }, { hall_id: null, min_minutes: 180, percent: 10 }];
  const q = quote({ hallId: "h", basePrice: 1000, start: `${MON}T10:00`, end: `${MON}T13:00`, tariffs: [], discounts });
  assert.equal(q.subtotal, 3000);
  assert.equal(q.discountPercent, 10);
  assert.equal(q.total, 2700);
  const short = quote({ hallId: "h", basePrice: 1000, start: `${MON}T10:00`, end: `${MON}T11:30`, tariffs: [], discounts });
  assert.equal(short.discount, 0);
});

test("booking past midnight crosses into the next day's tariffs", () => {
  const tariffs = [t({ weekdays: "1", from_time: "00:00", to_time: "24:00", price_per_hour: 1000 }), t({ weekdays: "2", from_time: "00:00", to_time: "24:00", price_per_hour: 2000 })];
  const q = quote({ hallId: "h", basePrice: 0, start: `${MON}T23:00`, end: "2026-12-29T01:00", tariffs, discounts: [] });
  assert.equal(q.total, 3000);
});
