// Revenue and load per hall for a period. Read-only module: shows how a new module plugs in.

import { type Db, all } from "../../db/db.ts";
import { type Router, badRequest } from "../../http.ts";
import { requireTenant } from "../../core/tenancy.ts";
import { toMinutes, fromMinutes, weekdayOf, hhmm } from "../../core/time.ts";

export function hallStats(db: Db, businessId: string, from: string, to: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw badRequest("from/to: YYYY-MM-DD");
  const start = toMinutes(`${from}T00:00`);
  const end = toMinutes(`${to}T00:00`) + 1440;
  const halls = all(db, "SELECT id, name FROM halls WHERE business_id = ? ORDER BY created_at, rowid", businessId);
  return halls.map((h) => {
    const hours = all(db, "SELECT weekday, open_time, close_time FROM hall_hours WHERE hall_id = ?", h.id);
    let openMinutes = 0;
    for (let day = start; day < end; day += 1440) {
      for (const x of hours) if (x.weekday === weekdayOf(day)) openMinutes += hhmm(x.close_time) - hhmm(x.open_time);
    }
    const rows = all(db,
      "SELECT start_at, end_at, price, status FROM bookings WHERE hall_id = ? AND status != 'cancelled' AND start_at < ? AND end_at > ?",
      h.id, fromMinutes(end), fromMinutes(start));
    const bookedMinutes = rows.reduce((s, b) => s + toMinutes(b.end_at) - toMinutes(b.start_at), 0);
    return {
      hall_id: h.id,
      hall_name: h.name,
      bookings: rows.length,
      revenue: rows.reduce((s, b) => s + b.price, 0),
      paid: rows.filter((b) => b.status === "paid" || b.status === "completed").reduce((s, b) => s + b.price, 0),
      bookedHours: bookedMinutes / 60,
      load: openMinutes ? Math.round((bookedMinutes / openMinutes) * 100) : 0,
    };
  });
}

export function registerAnalytics(router: Router, db: Db) {
  router.get("/api/businesses/:businessId/analytics", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    return hallStats(db, businessId, ctx.query.get("from") ?? "", ctx.query.get("to") ?? "");
  });
}
