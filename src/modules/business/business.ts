// Business setup: the company itself, its halls, opening hours, tariffs and duration discounts.

import { randomBytes } from "node:crypto";
import { type Db, one, all, run, newId, tx } from "../../db/db.ts";
import { type Router, badRequest, notFound } from "../../http.ts";
import { requireUser } from "../../core/auth.ts";
import { requireTenant } from "../../core/tenancy.ts";
import { hhmm, isHhmm } from "../../core/time.ts";

type Hours = { weekday: number; open_time: string; close_time: string };

const DEFAULT_HOURS: Hours[] = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, open_time: "09:00", close_time: "23:00" }));

function slugify(name: string) {
  const map: Record<string, string> = {
    а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m",
    н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch",
    ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  };
  const latin = [...name.toLowerCase()].map((c) => map[c] ?? c).join("");
  return latin.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "studio";
}

function uniqueSlug(db: Db, base: string) {
  let slug = base;
  for (let i = 2; one(db, "SELECT 1 FROM businesses WHERE slug = ?", slug); i++) slug = `${base}-${i}`;
  return slug;
}

function checkHours(hours: unknown): Hours[] {
  if (!Array.isArray(hours)) throw badRequest("hours: нужен список");
  return hours.map((h: any) => {
    const weekday = Number(h.weekday);
    if (!(weekday >= 1 && weekday <= 7)) throw badRequest("weekday: от 1 до 7");
    if (!isHhmm(h.open_time) || !isHhmm(h.close_time) || hhmm(h.open_time) >= hhmm(h.close_time))
      throw badRequest(`Неверные часы работы: ${h.open_time}-${h.close_time}`);
    return { weekday, open_time: h.open_time, close_time: h.close_time };
  });
}

function checkPrice(v: unknown, field: string): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw badRequest(`${field}: неверная цена`);
  return Math.round(n);
}

export function createBusiness(db: Db, userId: string, name: string) {
  if (!name?.trim()) throw badRequest("Введите название");
  return tx(db, () => {
    const id = newId();
    const slug = uniqueSlug(db, slugify(name));
    run(db, "INSERT INTO businesses (id, slug, name, inbound_secret) VALUES (?, ?, ?, ?)",
      id, slug, name.trim(), randomBytes(16).toString("hex"));
    run(db, "INSERT INTO memberships (business_id, user_id, role) VALUES (?, ?, 'owner')", id, userId);
    return { id, slug, name: name.trim() };
  });
}

export function setHours(db: Db, businessId: string, hallId: string, hours: Hours[]) {
  run(db, "DELETE FROM hall_hours WHERE hall_id = ? AND business_id = ?", hallId, businessId);
  for (const h of hours)
    run(db, "INSERT INTO hall_hours (id, business_id, hall_id, weekday, open_time, close_time) VALUES (?, ?, ?, ?, ?, ?)",
      newId(), businessId, hallId, h.weekday, h.open_time, h.close_time);
}

export function createHall(db: Db, businessId: string, body: any) {
  if (!body.name?.trim()) throw badRequest("Введите название зала");
  const hours = body.hours ? checkHours(body.hours) : DEFAULT_HOURS;
  return tx(db, () => {
    const id = newId();
    run(db, "INSERT INTO halls (id, business_id, name, description, base_price_per_hour) VALUES (?, ?, ?, ?, ?)",
      id, businessId, body.name.trim(), body.description ?? "", checkPrice(body.base_price_per_hour ?? 0, "base_price_per_hour"));
    setHours(db, businessId, id, hours);
    return getHall(db, businessId, id);
  });
}

export function getHall(db: Db, businessId: string, hallId: string) {
  if (typeof hallId !== "string" || !hallId) throw badRequest("Нужен hall_id");
  const hall = one(db, "SELECT * FROM halls WHERE id = ? AND business_id = ?", hallId, businessId);
  if (!hall) throw notFound("Зал не найден");
  hall.hours = all(db, "SELECT weekday, open_time, close_time FROM hall_hours WHERE hall_id = ? ORDER BY weekday, open_time", hallId);
  return hall;
}

export function listHalls(db: Db, businessId: string, onlyActive = false) {
  const rows = all(db, `SELECT id FROM halls WHERE business_id = ? ${onlyActive ? "AND active = 1" : ""} ORDER BY created_at, rowid`, businessId);
  return rows.map((r) => getHall(db, businessId, r.id));
}

export function listTariffs(db: Db, businessId: string) {
  return all(db, "SELECT * FROM tariffs WHERE business_id = ? ORDER BY hall_id IS NOT NULL, from_time", businessId);
}

export function listDiscounts(db: Db, businessId: string) {
  return all(db, "SELECT * FROM duration_discounts WHERE business_id = ? ORDER BY min_minutes", businessId);
}

function checkTariff(db: Db, businessId: string, body: any) {
  const days = String(body.weekdays ?? "").split(",").map(Number);
  if (!days.length || days.some((d) => !(d >= 1 && d <= 7))) throw badRequest("weekdays: например 1,2,3,4,5");
  if (!isHhmm(body.from_time) || !isHhmm(body.to_time) || hhmm(body.from_time) >= hhmm(body.to_time))
    throw badRequest("Неверный интервал тарифа");
  const hallId = body.hall_id || null;
  if (hallId) getHall(db, businessId, hallId);
  return {
    hallId,
    name: String(body.name ?? ""),
    weekdays: [...new Set(days)].sort().join(","),
    from: body.from_time,
    to: body.to_time,
    price: checkPrice(body.price_per_hour, "price_per_hour"),
  };
}

export function registerBusiness(router: Router, db: Db) {
  router.get("/api/my/businesses", (ctx) => {
    const user = requireUser(db, ctx);
    return all(db,
      `SELECT b.id, b.slug, b.name, m.role FROM businesses b JOIN memberships m ON m.business_id = b.id
       WHERE m.user_id = ? ORDER BY b.created_at`, user.id);
  });

  router.post("/api/businesses", (ctx) => createBusiness(db, requireUser(db, ctx).id, ctx.body.name));

  router.get("/api/businesses/:businessId", (ctx) => {
    const t = requireTenant(db, ctx);
    const b = one(db, "SELECT id, slug, name, timezone FROM businesses WHERE id = ?", t.businessId);
    return { ...b, role: t.role };
  });

  router.patch("/api/businesses/:businessId", (ctx) => {
    const t = requireTenant(db, ctx);
    if (ctx.body.name?.trim()) run(db, "UPDATE businesses SET name = ? WHERE id = ?", ctx.body.name.trim(), t.businessId);
    return one(db, "SELECT id, slug, name FROM businesses WHERE id = ?", t.businessId);
  });

  // Halls
  router.get("/api/businesses/:businessId/halls", (ctx) => listHalls(db, requireTenant(db, ctx).businessId));
  router.post("/api/businesses/:businessId/halls", (ctx) => createHall(db, requireTenant(db, ctx).businessId, ctx.body));
  router.patch("/api/businesses/:businessId/halls/:hallId", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    const hall = getHall(db, businessId, ctx.params.hallId);
    const b = ctx.body;
    const hours = b.hours ? checkHours(b.hours) : null;
    tx(db, () => {
      run(db, "UPDATE halls SET name = ?, description = ?, base_price_per_hour = ?, active = ? WHERE id = ? AND business_id = ?",
        b.name?.trim() || hall.name, b.description ?? hall.description,
        b.base_price_per_hour === undefined ? hall.base_price_per_hour : checkPrice(b.base_price_per_hour, "base_price_per_hour"),
        b.active === undefined ? hall.active : b.active ? 1 : 0, hall.id, businessId);
      if (hours) setHours(db, businessId, hall.id, hours);
    });
    return getHall(db, businessId, hall.id);
  });

  // Tariffs
  router.get("/api/businesses/:businessId/tariffs", (ctx) => listTariffs(db, requireTenant(db, ctx).businessId));
  router.post("/api/businesses/:businessId/tariffs", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    const t = checkTariff(db, businessId, ctx.body);
    const id = newId();
    run(db, "INSERT INTO tariffs (id, business_id, hall_id, name, weekdays, from_time, to_time, price_per_hour) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id, businessId, t.hallId, t.name, t.weekdays, t.from, t.to, t.price);
    return one(db, "SELECT * FROM tariffs WHERE id = ?", id);
  });
  router.put("/api/businesses/:businessId/tariffs/:tariffId", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    const t = checkTariff(db, businessId, ctx.body);
    const r = run(db, "UPDATE tariffs SET hall_id = ?, name = ?, weekdays = ?, from_time = ?, to_time = ?, price_per_hour = ? WHERE id = ? AND business_id = ?",
      t.hallId, t.name, t.weekdays, t.from, t.to, t.price, ctx.params.tariffId, businessId);
    if (!r.changes) throw notFound("Тариф не найден");
    return one(db, "SELECT * FROM tariffs WHERE id = ?", ctx.params.tariffId);
  });
  router.delete("/api/businesses/:businessId/tariffs/:tariffId", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    run(db, "DELETE FROM tariffs WHERE id = ? AND business_id = ?", ctx.params.tariffId, businessId);
    return { ok: true };
  });

  // Duration discounts
  router.get("/api/businesses/:businessId/discounts", (ctx) => listDiscounts(db, requireTenant(db, ctx).businessId));
  router.post("/api/businesses/:businessId/discounts", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    const min = Math.round(Number(ctx.body.min_minutes));
    const percent = Math.round(Number(ctx.body.percent));
    if (!(min > 0) || !(percent > 0 && percent <= 100)) throw badRequest("Нужны min_minutes > 0 и percent 1-100");
    if (ctx.body.hall_id) getHall(db, businessId, ctx.body.hall_id);
    const id = newId();
    run(db, "INSERT INTO duration_discounts (id, business_id, hall_id, min_minutes, percent) VALUES (?, ?, ?, ?, ?)",
      id, businessId, ctx.body.hall_id || null, min, percent);
    return one(db, "SELECT * FROM duration_discounts WHERE id = ?", id);
  });
  router.delete("/api/businesses/:businessId/discounts/:id", (ctx) => {
    const { businessId } = requireTenant(db, ctx);
    run(db, "DELETE FROM duration_discounts WHERE id = ? AND business_id = ?", ctx.params.id, businessId);
    return { ok: true };
  });
}
