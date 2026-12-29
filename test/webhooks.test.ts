import { test, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, login, futureDate, studioWithHall } from "./helpers.ts";
import { deliverDue, sign, MAX_ATTEMPTS } from "../src/modules/integrations/webhooks.ts";
import { run } from "../src/db/db.ts";

const { app, base } = await startApp();
after(() => app.close());
const day = futureDate();

async function setup(phone: string) {
  const admin = await login(base, phone);
  const { biz, hall } = await studioWithHall(admin);
  await admin("POST", `/api/businesses/${biz.id}/integrations/endpoints`, { url: "http://crm.test/hook" });
  const booking = (await admin("POST", `/api/businesses/${biz.id}/bookings`, {
    hall_id: hall.id, start: `${day}T10:00`, end: `${day}T11:00`, client_phone: "+79000009999",
  })).data;
  return { admin, biz, hall, booking };
}

test("outgoing events are signed, retried on errors and stop after max attempts", async () => {
  const { admin, biz } = await setup("+79000001001");
  const calls: any[] = [];
  let fail = true;
  const fakeFetch = (async (_url: string, init: any) => {
    calls.push(init);
    return new Response("", { status: fail ? 500 : 200 });
  }) as typeof fetch;

  await deliverDue(app.db, fakeFetch);
  const integ = (await admin("GET", `/api/businesses/${biz.id}/integrations`)).data;
  const secret = integ.endpoints[0].secret;
  assert.equal(calls[0].headers["x-signature"], sign(secret, calls[0].body));
  assert.equal(JSON.parse(calls[0].body).type, "booking.created");
  assert.equal(integ.deliveries[0].status, "pending");
  assert.equal(integ.deliveries[0].last_error, "HTTP 500");

  // Make retries due now and fail until the limit.
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    run(app.db, "UPDATE webhook_deliveries SET next_attempt_at = 0 WHERE business_id = ?", biz.id);
    await deliverDue(app.db, fakeFetch);
  }
  let d = (await admin("GET", `/api/businesses/${biz.id}/integrations`)).data.deliveries[0];
  assert.equal(d.status, "failed");
  assert.equal(d.attempts, MAX_ATTEMPTS);
  // Every attempt carries the same event id, so the receiver can drop repeats.
  assert.equal(new Set(calls.map((c) => c.headers["x-event-id"])).size, 1);

  fail = false;
  await admin("POST", `/api/businesses/${biz.id}/integrations/deliveries/${d.id}/retry`, {});
  await deliverDue(app.db, fakeFetch);
  d = (await admin("GET", `/api/businesses/${biz.id}/integrations`)).data.deliveries[0];
  assert.equal(d.status, "delivered");
});

test("incoming: bad signature refused, status change applied once, repeat event ignored", async () => {
  const { admin, biz, booking } = await setup("+79000001101");
  const secret = (await admin("GET", `/api/businesses/${biz.id}/integrations`)).data.inbound.secret;
  const send = (eventId: string, body: object, key = secret) => {
    const raw = JSON.stringify(body);
    return fetch(`${base}/api/integrations/${biz.id}/inbound`, {
      method: "POST", headers: { "x-event-id": eventId, "x-signature": sign(key, raw) }, body: raw,
    }).then(async (r) => ({ status: r.status, data: (await r.json()) as any }));
  };

  assert.equal((await send("e1", { type: "booking.status_changed", data: { booking_id: booking.id, status: "paid" } }, "wrong")).status, 401);

  const paid = await send("e1", { type: "booking.status_changed", data: { booking_id: booking.id, status: "paid" } });
  assert.equal(paid.data.status, "paid");
  const again = await send("e1", { type: "booking.status_changed", data: { booking_id: booking.id, status: "paid" } });
  assert.equal(again.data.duplicate, true);
  assert.equal(again.data.version, paid.data.version);

  const cancelled = await send("e2", { type: "booking.cancelled", data: { booking_id: booking.id } });
  assert.equal(cancelled.data.status, "cancelled");
  // The slot is free again.
  const avail = (await admin("GET", `/api/businesses/${biz.id}/calendar?date=${day}`)).data;
  assert.equal(avail.halls[0].busy.length, 0);

  // One event per real change: created, paid, cancelled.
  const types = (await admin("GET", `/api/businesses/${biz.id}/integrations`)).data.deliveries.map((d: any) => d.type);
  assert.deepEqual(types.sort(), ["booking.cancelled", "booking.created", "booking.updated"]);
});
