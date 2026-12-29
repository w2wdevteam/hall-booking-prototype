// Bookings: create, move, cancel, status changes, availability.
// All business rules live here; the admin, client and integration routes only call these functions.

import { type Db, one, all, run, newId, tx } from "../../db/db.ts";
import { HttpError, badRequest, notFound, conflict } from "../../http.ts";
import { emit } from "../../core/events.ts";
import { isLocalDateTime, toMinutes, weekdayOf, minuteOfDay, hhmm, fromMinutes } from "../../core/time.ts";
import { getHall, listTariffs, listDiscounts } from "../business/business.ts";
import { quote, type Quote } from "../pricing/pricing.ts";

export const SLOT_MINUTES = 30;
export const STATUSES = ["pending", "confirmed", "paid", "completed", "cancelled"] as const;
const ACTIVE = "status != 'cancelled'";

export type BookingInput = { hallId: string; start: string; end: string };

export function nowLocal(timezone: string): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date());
  return parts.replace(" ", "T");
}

function checkTimes(input: BookingInput) {
  if (!isLocalDateTime(input.start) || !isLocalDateTime(input.end)) throw badRequest("Время в формате YYYY-MM-DDTHH:MM");
  const s = toMinutes(input.start);
  const e = toMinutes(input.end);
  if (e <= s) throw badRequest("Конец брони должен быть позже начала");
  if (s % SLOT_MINUTES || e % SLOT_MINUTES) throw badRequest(`Бронь по шагу ${SLOT_MINUTES} минут`);
  return { s, e };
}

// The booking must sit inside one opening interval of that day.
function checkOpen(db: Db, hallId: string, s: number, e: number) {
  const startOfDay = s - minuteOfDay(s);
  const intervals = all(db, "SELECT open_time, close_time FROM hall_hours WHERE hall_id = ? AND weekday = ?", hallId, weekdayOf(s));
  const fits = intervals.some((h) => s >= startOfDay + hhmm(h.open_time) && e <= startOfDay + hhmm(h.close_time));
  if (!fits) throw conflict("hall_closed", "Зал в это время не работает");
}

function checkFree(db: Db, hallId: string, start: string, end: string, exceptId: string | null) {
  // Strings compare in time order thanks to the fixed format. Touching bookings (10:00-11:00 and 11:00-12:00) are fine.
  const clash = one(db,
    `SELECT id, start_at, end_at FROM bookings WHERE hall_id = ? AND ${ACTIVE} AND start_at < ? AND end_at > ? AND id IS NOT ?`,
    hallId, end, start, exceptId);
  if (clash) throw conflict("slot_taken", `Зал уже занят: ${clash.start_at.slice(11)}-${clash.end_at.slice(11)}`);
}

export function priceFor(db: Db, businessId: string, input: BookingInput): Quote {
  const hall = getHall(db, businessId, input.hallId);
  checkTimes(input);
  return quote({
    hallId: hall.id, basePrice: hall.base_price_per_hour, start: input.start, end: input.end,
    tariffs: listTariffs(db, businessId) as any, discounts: listDiscounts(db, businessId) as any,
  });
}

export function getBooking(db: Db, businessId: string, id: string) {
  const b = one(db,
    `SELECT b.*, h.name AS hall_name, u.phone AS client_phone, u.name AS client_name FROM bookings b
     JOIN halls h ON h.id = b.hall_id JOIN users u ON u.id = b.client_id WHERE b.id = ? AND b.business_id = ?`, id, businessId);
  if (!b) throw notFound("Бронь не найдена");
  b.price_breakdown = JSON.parse(b.price_breakdown);
  return b;
}

// What goes out in webhooks: no internal fields, the client's phone is there for the CRM to match a contact.
function eventPayload(b: any, extra: Record<string, unknown> = {}) {
  return {
    booking: {
      id: b.id, hall_id: b.hall_id, hall_name: b.hall_name, start: b.start_at, end: b.end_at, status: b.status,
      price: b.price, version: b.version, client: { phone: b.client_phone, name: b.client_name }, source: b.source,
    },
    ...extra,
  };
}

export function createBooking(db: Db, businessId: string, input: BookingInput & {
  clientId: string; comment?: string; source: "admin" | "client" | "external"; notInPast?: boolean;
}) {
  const { s, e } = checkTimes(input);
  const hall = getHall(db, businessId, input.hallId);
  if (!hall.active) throw conflict("hall_inactive", "Зал закрыт для брони");
  if (input.notInPast) {
    const tz = one(db, "SELECT timezone FROM businesses WHERE id = ?", businessId)!.timezone;
    if (input.start < nowLocal(tz)) throw badRequest("Это время уже прошло");
  }
  return tx(db, () => {
    checkOpen(db, hall.id, s, e);
    checkFree(db, hall.id, input.start, input.end, null);
    const q = priceFor(db, businessId, input);
    const id = newId();
    run(db,
      `INSERT INTO bookings (id, business_id, hall_id, client_id, start_at, end_at, status, price, price_breakdown, comment, source)
       VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?)`,
      id, businessId, hall.id, input.clientId, input.start, input.end, q.total, JSON.stringify(q), input.comment ?? "", input.source);
    const booking = getBooking(db, businessId, id);
    emit(db, businessId, "booking.created", eventPayload(booking));
    return booking;
  });
}

// Move to another time or hall. expectedVersion protects from two admins editing the same booking at once.
export function moveBooking(db: Db, businessId: string, id: string, change: Partial<BookingInput> & { expectedVersion?: number }) {
  return tx(db, () => {
    const old = getBooking(db, businessId, id);
    if (old.status === "cancelled") throw conflict("cancelled", "Бронь отменена");
    if (change.expectedVersion !== undefined && change.expectedVersion !== old.version)
      throw conflict("version_mismatch", "Бронь уже изменили, обновите календарь");
    const next = { hallId: change.hallId ?? old.hall_id, start: change.start ?? old.start_at, end: change.end ?? old.end_at };
    const { s, e } = checkTimes(next);
    getHall(db, businessId, next.hallId);
    checkOpen(db, next.hallId, s, e);
    checkFree(db, next.hallId, next.start, next.end, id);
    const q = priceFor(db, businessId, next);
    run(db,
      `UPDATE bookings SET hall_id = ?, start_at = ?, end_at = ?, price = ?, price_breakdown = ?, version = version + 1,
       updated_at = datetime('now') WHERE id = ? AND business_id = ?`,
      next.hallId, next.start, next.end, q.total, JSON.stringify(q), id, businessId);
    const booking = getBooking(db, businessId, id);
    emit(db, businessId, "booking.updated", eventPayload(booking, {
      previous: { hall_id: old.hall_id, start: old.start_at, end: old.end_at, price: old.price },
    }));
    return booking;
  });
}

// Cancelling twice is not an error and sends one event: retries from any side are safe.
export function cancelBooking(db: Db, businessId: string, id: string, by: "admin" | "client" | "external", reason = "") {
  return tx(db, () => {
    const b = getBooking(db, businessId, id);
    if (b.status === "cancelled") return b;
    run(db,
      `UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now'), version = version + 1, updated_at = datetime('now')
       WHERE id = ? AND business_id = ?`, id, businessId);
    const booking = getBooking(db, businessId, id);
    emit(db, businessId, "booking.cancelled", eventPayload(booking, { cancelled_by: by, reason }));
    return booking;
  });
}

export function setStatus(db: Db, businessId: string, id: string, status: string, by: "admin" | "external") {
  if (!STATUSES.includes(status as any)) throw badRequest(`Статус: ${STATUSES.join(", ")}`);
  if (status === "cancelled") return cancelBooking(db, businessId, id, by);
  return tx(db, () => {
    const b = getBooking(db, businessId, id);
    if (b.status === status) return b;
    if (b.status === "cancelled") throw conflict("cancelled", "Отменённую бронь нельзя вернуть, создайте новую");
    run(db, "UPDATE bookings SET status = ?, version = version + 1, updated_at = datetime('now') WHERE id = ? AND business_id = ?",
      status, id, businessId);
    const booking = getBooking(db, businessId, id);
    emit(db, businessId, "booking.updated", eventPayload(booking, { previous: { status: b.status }, changed_by: by }));
    return booking;
  });
}

export function listBookings(db: Db, businessId: string, from: string, to: string) {
  return all(db,
    `SELECT b.id, b.hall_id, b.start_at, b.end_at, b.status, b.price, b.version, b.source, b.comment,
            u.phone AS client_phone, u.name AS client_name
     FROM bookings b JOIN users u ON u.id = b.client_id
     WHERE b.business_id = ? AND b.start_at < ? AND b.end_at > ? ORDER BY b.start_at`, businessId, to, from);
}

// One day for the calendar: each active hall with its opening hours and busy times.
export function availability(db: Db, businessId: string, date: string, withClients: boolean) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest("date: YYYY-MM-DD");
  const dayStart = toMinutes(`${date}T00:00`);
  const from = `${date}T00:00`;
  const to = fromMinutes(dayStart + 1440);
  const weekday = weekdayOf(dayStart);
  const halls = all(db, "SELECT id, name, description, base_price_per_hour FROM halls WHERE business_id = ? AND active = 1 ORDER BY created_at, rowid", businessId);
  const bookings = listBookings(db, businessId, from, to).filter((b) => b.status !== "cancelled");
  return {
    date,
    weekday,
    slotMinutes: SLOT_MINUTES,
    halls: halls.map((h) => ({
      ...h,
      hours: all(db, "SELECT open_time, close_time FROM hall_hours WHERE hall_id = ? AND weekday = ? ORDER BY open_time", h.id, weekday),
      busy: bookings.filter((b) => b.hall_id === h.id).map((b) =>
        withClients ? b : { start_at: b.start_at, end_at: b.end_at }),
    })),
  };
}

export function requireOwnBooking(db: Db, clientId: string, id: string) {
  const b = one(db, "SELECT business_id FROM bookings WHERE id = ? AND client_id = ?", id, clientId);
  if (!b) throw new HttpError(404, "not_found", "Бронь не найдена");
  return b.business_id as string;
}
