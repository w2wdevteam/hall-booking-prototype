// A stand-in for amoCRM, so the two-way flow can be tried without a real account.
// It receives our webhooks (checks the signature, ignores repeats by event id), can be switched to "flaky"
// to show retries, and sends incoming events back to the platform the way a real CRM would.

import { randomUUID } from "node:crypto";
import { type Db, one } from "../../db/db.ts";
import { type Router, HttpError, badRequest } from "../../http.ts";
import { requireTenant } from "../../core/tenancy.ts";
import { sign, validSignature } from "./webhooks.ts";

type Received = { id: string; type: string; receivedAt: string; times: number; data: any };
type MockState = { flaky: boolean; calls: number; events: Received[]; sent: any[] };

const state = new Map<string, MockState>();
const of = (businessId: string) => {
  if (!state.has(businessId)) state.set(businessId, { flaky: false, calls: 0, events: [], sent: [] });
  return state.get(businessId)!;
};

export function registerMockCrm(router: Router, db: Db, baseUrl: () => string) {
  router.post("/mock-crm/:businessId/webhook", (ctx) => {
    const s = of(ctx.params.businessId);
    const ep = one(db, "SELECT secret FROM webhook_endpoints WHERE business_id = ? AND url LIKE '%/mock-crm/%' AND active = 1", ctx.params.businessId);
    if (!ep || !validSignature(ep.secret, ctx.rawBody, ctx.req.headers["x-signature"]))
      throw new HttpError(401, "bad_signature", "mock: неверная подпись");
    s.calls++;
    if (s.flaky && s.calls % 3 !== 0) throw new HttpError(503, "flaky", "mock: временно недоступен");
    const id = String(ctx.req.headers["x-event-id"]);
    const known = s.events.find((e) => e.id === id);
    if (known) {
      known.times++;
      return { ok: true, duplicate: true };
    }
    s.events.unshift({ id, type: ctx.body.type, receivedAt: new Date().toISOString(), times: 1, data: ctx.body.data });
    s.events.length = Math.min(s.events.length, 100);
    return { ok: true };
  });

  router.get("/api/businesses/:businessId/mock-crm", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    const s = of(businessId);
    return { flaky: s.flaky, events: s.events, sent: s.sent };
  });

  router.post("/api/businesses/:businessId/mock-crm/flaky", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    of(businessId).flaky = Boolean(ctx.body.flaky);
    return { flaky: of(businessId).flaky };
  });

  // The CRM changes a booking: signed call to our inbound endpoint. "repeat" sends the same event id again.
  router.post("/api/businesses/:businessId/mock-crm/send", async (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    const s = of(businessId);
    const { type, booking_id, status, repeat } = ctx.body;
    if (!booking_id) throw badRequest("booking_id обязателен");
    const eventId = repeat && s.sent[0] ? s.sent[0].id : randomUUID();
    const body = JSON.stringify({ id: eventId, type, data: { booking_id, status, reason: "Отменено в CRM" } });
    const secret = one(db, "SELECT inbound_secret FROM businesses WHERE id = ?", businessId)!.inbound_secret;
    const res = await fetch(`${baseUrl()}/api/integrations/${businessId}/inbound`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-event-id": eventId, "x-signature": sign(secret, body) },
      body,
    });
    const answer = await res.json();
    s.sent.unshift({ id: eventId, type, booking_id, status, httpStatus: res.status, answer, at: new Date().toISOString() });
    s.sent.length = Math.min(s.sent.length, 50);
    return { httpStatus: res.status, answer };
  });
}
