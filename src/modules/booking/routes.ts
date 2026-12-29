// HTTP routes of the booking module: admin calendar, public booking page, client's account.

import { type Db, one, all } from "../../db/db.ts";
import { type Router, badRequest, notFound } from "../../http.ts";
import { requireUser, normalizePhone, findOrCreateUser } from "../../core/auth.ts";
import { requireTenant } from "../../core/tenancy.ts";
import { idempotent } from "../../core/idempotency.ts";
import {
  availability, cancelBooking, createBooking, getBooking, listBookings, moveBooking, priceFor, requireOwnBooking, setStatus, nowLocal,
} from "./bookings.ts";

function publicBusiness(db: Db, slug: string) {
  const b = one(db, "SELECT id, slug, name, timezone FROM businesses WHERE slug = ?", slug);
  if (!b) throw notFound("Студия не найдена");
  return b;
}

export function registerBookings(router: Router, db: Db) {
  // ---- Admin ----
  router.get("/api/businesses/:businessId/calendar", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    return availability(db, businessId, ctx.query.get("date") ?? "", true);
  });

  router.get("/api/businesses/:businessId/bookings", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    const from = ctx.query.get("from"), to = ctx.query.get("to");
    if (!from || !to) throw badRequest("Нужны from и to");
    return listBookings(db, businessId, from, to);
  });

  router.post("/api/businesses/:businessId/quote", (ctx) =>
    priceFor(db, requireTenant(db, ctx).businessId, { hallId: ctx.body.hall_id, start: ctx.body.start, end: ctx.body.end }));

  // Admin books for a client by phone (walk-in, phone call). The client can then see it in their account.
  router.post("/api/businesses/:businessId/bookings", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    return idempotent(db, ctx, `admin:${businessId}`, () => {
      const client = findOrCreateUser(db, normalizePhone(ctx.body.client_phone), ctx.body.client_name ?? "");
      return createBooking(db, businessId, {
        hallId: ctx.body.hall_id, start: ctx.body.start, end: ctx.body.end, clientId: client.id, comment: ctx.body.comment, source: "admin",
      });
    });
  });

  router.get("/api/businesses/:businessId/bookings/:id", (ctx) =>
    getBooking(db, requireTenant(db, ctx).businessId, ctx.params.id));

  router.patch("/api/businesses/:businessId/bookings/:id", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    if (ctx.body.status) return setStatus(db, businessId, ctx.params.id, ctx.body.status, "admin");
    return moveBooking(db, businessId, ctx.params.id, {
      hallId: ctx.body.hall_id, start: ctx.body.start, end: ctx.body.end, expectedVersion: ctx.body.version,
    });
  });

  router.post("/api/businesses/:businessId/bookings/:id/cancel", (ctx) =>
    cancelBooking(db, requireTenant(db, ctx).businessId, ctx.params.id, "admin", ctx.body.reason ?? ""));

  // ---- Public booking page /b/<slug> ----
  router.get("/api/public/:slug", (ctx) => {
    const b = publicBusiness(db, ctx.params.slug);
    const now = nowLocal(b.timezone);
    return { slug: b.slug, name: b.name, today: now.slice(0, 10), now };
  });

  router.get("/api/public/:slug/availability", (ctx) => {
    const b = publicBusiness(db, ctx.params.slug);
    return availability(db, b.id, ctx.query.get("date") ?? "", false);
  });

  router.post("/api/public/:slug/quote", (ctx) => {
    const b = publicBusiness(db, ctx.params.slug);
    return priceFor(db, b.id, { hallId: ctx.body.hall_id, start: ctx.body.start, end: ctx.body.end });
  });

  router.post("/api/public/:slug/bookings", (ctx) => {
    const b = publicBusiness(db, ctx.params.slug);
    const user = requireUser(db, ctx);
    return idempotent(db, ctx, `client:${user.id}`, () =>
      createBooking(db, b.id, {
        hallId: ctx.body.hall_id, start: ctx.body.start, end: ctx.body.end, clientId: user.id, comment: ctx.body.comment,
        source: "client", notInPast: true,
      }));
  });

  // ---- Client's account: own bookings in every company ----
  router.get("/api/me/bookings", (ctx) => {
    const user = requireUser(db, ctx);
    const rows = all(db,
      `SELECT b.id, b.start_at, b.end_at, b.status, b.price, h.name AS hall_name, z.name AS business_name, z.slug, z.timezone
       FROM bookings b JOIN halls h ON h.id = b.hall_id JOIN businesses z ON z.id = b.business_id
       WHERE b.client_id = ? ORDER BY b.start_at DESC`, user.id);
    return rows.map(({ timezone, ...b }) => ({ ...b, can_cancel: b.status !== "cancelled" && b.start_at > nowLocal(timezone) }));
  });

  router.post("/api/me/bookings/:id/cancel", (ctx) => {
    const user = requireUser(db, ctx);
    const businessId = requireOwnBooking(db, user.id, ctx.params.id);
    const b = getBooking(db, businessId, ctx.params.id);
    const tz = one(db, "SELECT timezone FROM businesses WHERE id = ?", businessId)!.timezone;
    if (b.start_at <= nowLocal(tz)) throw badRequest("Начавшуюся или прошедшую бронь отменить нельзя");
    return cancelBooking(db, businessId, b.id, "client");
  });
}
