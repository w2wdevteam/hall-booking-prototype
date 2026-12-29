import { test, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, login, futureDate, studioWithHall } from "./helpers.ts";

const { app, base } = await startApp();
after(() => app.close());
const day = futureDate();

test("phone login: wrong code is refused, 0000 works", async () => {
  await fetch(base + "/api/auth/code", { method: "POST", body: JSON.stringify({ phone: "+7 999 111-22-33" }) });
  const bad = await fetch(base + "/api/auth/verify", { method: "POST", body: JSON.stringify({ phone: "+79991112233", code: "1234" }) });
  assert.equal(bad.status, 400);
  const ok = await fetch(base + "/api/auth/verify", { method: "POST", body: JSON.stringify({ phone: "89991112233", code: "0000" }) });
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as any).user.phone, "+79991112233");
});

test("overlapping bookings of one hall are refused, touching ones are fine", async () => {
  const admin = await login(base, "+79000000101");
  const { biz, hall } = await studioWithHall(admin);
  const book = (start: string, end: string) =>
    admin("POST", `/api/businesses/${biz.id}/bookings`, { hall_id: hall.id, start: `${day}T${start}`, end: `${day}T${end}`, client_phone: "+79000000102" });

  assert.equal((await book("10:00", "12:00")).status, 200);
  const clash = await book("11:00", "13:00");
  assert.equal(clash.status, 409);
  assert.equal(clash.data.error, "slot_taken");
  assert.equal((await book("12:00", "13:00")).status, 200);
  assert.equal((await book("07:00", "08:00")).data.error, "hall_closed");
});

test("cancel frees the time; move checks overlap and version", async () => {
  const admin = await login(base, "+79000000201");
  const { biz, hall } = await studioWithHall(admin);
  const path = `/api/businesses/${biz.id}/bookings`;
  const a = (await admin("POST", path, { hall_id: hall.id, start: `${day}T10:00`, end: `${day}T11:00`, client_phone: "+79000000202" })).data;
  const b = (await admin("POST", path, { hall_id: hall.id, start: `${day}T11:00`, end: `${day}T12:00`, client_phone: "+79000000202" })).data;

  assert.equal((await admin("PATCH", `${path}/${b.id}`, { start: `${day}T10:30`, end: `${day}T11:30` })).status, 409);
  await admin("POST", `${path}/${a.id}/cancel`, {});
  const moved = await admin("PATCH", `${path}/${b.id}`, { start: `${day}T10:00`, end: `${day}T11:00`, version: b.version });
  assert.equal(moved.status, 200);
  assert.equal(moved.data.version, b.version + 1);
  const stale = await admin("PATCH", `${path}/${b.id}`, { start: `${day}T14:00`, end: `${day}T15:00`, version: b.version });
  assert.equal(stale.data.error, "version_mismatch");
});

test("same Idempotency-Key creates one booking", async () => {
  const admin = await login(base, "+79000000301");
  const { biz, hall } = await studioWithHall(admin);
  const body = { hall_id: hall.id, start: `${day}T15:00`, end: `${day}T16:00`, client_phone: "+79000000302" };
  const first = await admin("POST", `/api/businesses/${biz.id}/bookings`, body, { "idempotency-key": "k-1" });
  const second = await admin("POST", `/api/businesses/${biz.id}/bookings`, body, { "idempotency-key": "k-1" });
  assert.equal(second.status, 200);
  assert.equal(second.data.id, first.data.id);
});

test("companies are isolated: another admin can not see or change the data", async () => {
  const owner = await login(base, "+79000000401");
  const { biz, hall } = await studioWithHall(owner);
  const stranger = await login(base, "+79000000402");
  assert.equal((await stranger("GET", `/api/businesses/${biz.id}/halls`)).status, 404);
  assert.equal((await stranger("POST", `/api/businesses/${biz.id}/bookings`, { hall_id: hall.id, start: `${day}T10:00`, end: `${day}T11:00`, client_phone: "+79000000403" })).status, 404);
  const own = await studioWithHall(stranger, "Другая студия");
  // A hall id of another company is not found inside your company either.
  const cross = await stranger("POST", `/api/businesses/${own.biz.id}/bookings`, { hall_id: hall.id, start: `${day}T10:00`, end: `${day}T11:00`, client_phone: "+79000000403" });
  assert.equal(cross.status, 404);
});

test("client books on the public page and sees bookings of two companies in one account", async () => {
  const a = await login(base, "+79000000501");
  const s1 = await studioWithHall(a, "Первая");
  const b = await login(base, "+79000000502");
  const s2 = await studioWithHall(b, "Вторая");
  const client = await login(base, "+79000000503", "Ира");

  for (const s of [s1, s2]) {
    const r = await client("POST", `/api/public/${s.biz.slug}/bookings`, { hall_id: s.hall.id, start: `${day}T18:00`, end: `${day}T19:00` });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const mine = (await client("GET", "/api/me/bookings")).data;
  assert.deepEqual(mine.map((x: any) => x.business_name).sort(), ["Вторая", "Первая"]);

  const cancel = await client("POST", `/api/me/bookings/${mine[0].id}/cancel`, {});
  assert.equal(cancel.data.status, "cancelled");
  const avail = (await client("GET", `/api/public/${s1.biz.slug}/availability?date=${day}`)).data;
  assert.equal(avail.halls[0].busy[0]?.client_phone, undefined, "public page must not show other clients");
});
