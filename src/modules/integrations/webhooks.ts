// Two-way integration with an outside system (amoCRM in real life, a built-in mock here).
//
// Outgoing: every booking event becomes one delivery per active endpoint, saved in the same transaction.
//   A worker sends due deliveries with an HMAC signature and the event id; errors are retried with
//   growing pauses, after MAX_ATTEMPTS the delivery is "failed" and can be resent by hand.
//   The receiver dedupes by X-Event-Id, because "at least once" may deliver twice.
// Incoming: signed requests with an event id. A repeated event id returns the first result and changes nothing.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type Db, one, all, run, newId, tx } from "../../db/db.ts";
import { type Router, type Ctx, HttpError, badRequest, notFound } from "../../http.ts";
import { subscribe } from "../../core/events.ts";
import { requireTenant } from "../../core/tenancy.ts";
import { cancelBooking, setStatus } from "../booking/bookings.ts";

export const MAX_ATTEMPTS = 6;
const backoffMs = (attempt: number) => Math.min(5_000 * 2 ** (attempt - 1), 10 * 60_000); // 5s, 10s, 20s ... 10 min

export const sign = (secret: string, body: string) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

export function validSignature(secret: string, body: string, header: unknown) {
  if (typeof header !== "string") return false;
  const a = Buffer.from(sign(secret, body));
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Events -> deliveries, inside the transaction that saved the booking.
subscribe((db, event) => {
  for (const ep of all(db, "SELECT id FROM webhook_endpoints WHERE business_id = ? AND active = 1", event.businessId)) {
    run(db,
      `INSERT INTO webhook_deliveries (id, event_id, endpoint_id, business_id, status, next_attempt_at) VALUES (?, ?, ?, ?, 'pending', ?)`,
      newId(), event.id, ep.id, event.businessId, Date.now());
  }
});

type Fetch = typeof fetch;

// One pass of the worker: send what is due. Returns how many were tried (tests call it directly).
export async function deliverDue(db: Db, fetchFn: Fetch = fetch, limit = 20): Promise<number> {
  const due = all(db,
    `SELECT d.id, d.attempts, e.id AS event_id, e.type, e.payload, e.created_at, e.business_id, w.url, w.secret
     FROM webhook_deliveries d JOIN outbox_events e ON e.id = d.event_id JOIN webhook_endpoints w ON w.id = d.endpoint_id
     WHERE d.status = 'pending' AND d.next_attempt_at <= ? ORDER BY d.next_attempt_at LIMIT ?`, Date.now(), limit);

  for (const d of due) {
    const body = JSON.stringify({
      id: d.event_id, type: d.type, business_id: d.business_id, created_at: d.created_at, data: JSON.parse(d.payload),
    });
    const attempt = d.attempts + 1;
    let error = "";
    try {
      const res = await fetchFn(d.url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-event-id": d.event_id, "x-event-type": d.type, "x-signature": sign(d.secret, body) },
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) error = `HTTP ${res.status}`;
    } catch (e: any) {
      error = e?.name === "TimeoutError" ? "timeout" : String(e?.message ?? e);
    }
    if (!error) {
      run(db, "UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, last_error = '', delivered_at = datetime('now') WHERE id = ?", attempt, d.id);
    } else if (attempt >= MAX_ATTEMPTS) {
      run(db, "UPDATE webhook_deliveries SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?", attempt, error, d.id);
    } else {
      run(db, "UPDATE webhook_deliveries SET attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?",
        attempt, error, Date.now() + backoffMs(attempt), d.id);
    }
  }
  return due.length;
}

export function startWorker(db: Db, everyMs = 1000) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await deliverDue(db); } catch (e) { console.error("webhook worker", e); } finally { busy = false; }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

// Incoming events from the outside system.
export function handleInbound(db: Db, businessId: string, rawBody: string, headers: Record<string, unknown>, body: any) {
  const business = one(db, "SELECT inbound_secret FROM businesses WHERE id = ?", businessId);
  if (!business) throw notFound("Бизнес не найден");
  if (!validSignature(business.inbound_secret, rawBody, headers["x-signature"]))
    throw new HttpError(401, "bad_signature", "Неверная подпись");
  const eventId = headers["x-event-id"] ?? body.id;
  if (typeof eventId !== "string" || !eventId) throw badRequest("Нужен X-Event-Id");

  const seen = one(db, "SELECT result FROM inbound_events WHERE business_id = ? AND event_id = ?", businessId, eventId);
  if (seen) return { duplicate: true, ...JSON.parse(seen.result) };

  const bookingId = body.data?.booking_id;
  if (!bookingId) throw badRequest("data.booking_id обязателен");
  let booking;
  if (body.type === "booking.status_changed") booking = setStatus(db, businessId, bookingId, body.data.status, "external");
  else if (body.type === "booking.cancelled") booking = cancelBooking(db, businessId, bookingId, "external", body.data.reason ?? "");
  else throw badRequest("type: booking.status_changed или booking.cancelled");

  const result = { ok: true, booking_id: booking.id, status: booking.status, version: booking.version };
  // A concurrent copy of this event may have been saved meanwhile: keep the first one.
  run(db, "INSERT OR IGNORE INTO inbound_events (business_id, event_id, type, result) VALUES (?, ?, ?, ?)",
    businessId, eventId, body.type, JSON.stringify(result));
  return result;
}

export function registerIntegrations(router: Router, db: Db, baseUrl: () => string) {
  router.post("/api/integrations/:businessId/inbound", (ctx: Ctx) =>
    handleInbound(db, ctx.params.businessId, ctx.rawBody, ctx.req.headers, ctx.body));

  router.get("/api/businesses/:businessId/integrations", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    return {
      endpoints: all(db, "SELECT id, url, secret, active FROM webhook_endpoints WHERE business_id = ?", businessId),
      inbound: {
        url: `${baseUrl()}/api/integrations/${businessId}/inbound`,
        secret: one(db, "SELECT inbound_secret FROM businesses WHERE id = ?", businessId)!.inbound_secret,
      },
      deliveries: all(db,
        `SELECT d.id, d.status, d.attempts, d.last_error, d.delivered_at, e.type, e.created_at, w.url
         FROM webhook_deliveries d JOIN outbox_events e ON e.id = d.event_id JOIN webhook_endpoints w ON w.id = d.endpoint_id
         WHERE d.business_id = ? ORDER BY e.created_at DESC LIMIT 50`, businessId),
      inboundLog: all(db, "SELECT event_id, type, result, received_at FROM inbound_events WHERE business_id = ? ORDER BY received_at DESC LIMIT 20", businessId),
    };
  });

  router.post("/api/businesses/:businessId/integrations/endpoints", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    let url = String(ctx.body.url ?? "");
    if (ctx.body.mock) url = `${baseUrl()}/mock-crm/${businessId}/webhook`;
    if (!/^https?:\/\//.test(url)) throw badRequest("Нужен адрес http(s)://");
    const id = newId();
    run(db, "INSERT INTO webhook_endpoints (id, business_id, url, secret) VALUES (?, ?, ?, ?)",
      id, businessId, url, randomBytes(16).toString("hex"));
    return one(db, "SELECT id, url, secret, active FROM webhook_endpoints WHERE id = ?", id);
  });

  router.delete("/api/businesses/:businessId/integrations/endpoints/:id", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    run(db, "UPDATE webhook_endpoints SET active = 0 WHERE id = ? AND business_id = ?", ctx.params.id, businessId);
    return { ok: true };
  });

  // Manual resend of a failed delivery.
  router.post("/api/businesses/:businessId/integrations/deliveries/:id/retry", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    const r = tx(db, () => run(db,
      "UPDATE webhook_deliveries SET status = 'pending', attempts = 0, next_attempt_at = ? WHERE id = ? AND business_id = ? AND status = 'failed'",
      Date.now(), ctx.params.id, businessId));
    if (!r.changes) throw notFound("Нет такой неудачной отправки");
    return { ok: true };
  });
}
