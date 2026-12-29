// Demo data: one studio with three halls, tariffs, a discount, the mock CRM and a few bookings today and tomorrow.
//   npm run seed            (uses data/booking.db, the server can be running or not)

import { randomBytes } from "node:crypto";
import { openDb, one, run, newId } from "./db/db.ts";
import { findOrCreateUser } from "./core/auth.ts";
import { createBusiness, createHall } from "./modules/business/business.ts";
import { createBooking, nowLocal } from "./modules/booking/bookings.ts";
import "./modules/integrations/webhooks.ts"; // subscribes deliveries to booking events

const db = openDb(process.env.DB_FILE ?? "data/booking.db");
const port = Number(process.env.PORT ?? 3000);

const owner = findOrCreateUser(db, "+79000000001", "Администратор");
if (one(db, "SELECT 1 FROM memberships WHERE user_id = ?", owner.id)) {
  console.log("Demo data is already there.");
  process.exit(0);
}

const studio = createBusiness(db, owner.id, "Демо студия танцев");
const rub = (n: number) => n * 100;
const big = createHall(db, studio.id, { name: "Большой зал", description: "120 м², зеркала, звук", base_price_per_hour: rub(2000) });
const small = createHall(db, studio.id, { name: "Малый зал", description: "40 м²", base_price_per_hour: rub(1200) });
createHall(db, studio.id, {
  name: "Зал для йоги", description: "60 м², коврики",
  base_price_per_hour: rub(1500),
  hours: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, open_time: "08:00", close_time: "22:00" })),
});

const tariff = (hallId: string | null, name: string, weekdays: string, from: string, to: string, price: number) =>
  run(db, "INSERT INTO tariffs (id, business_id, hall_id, name, weekdays, from_time, to_time, price_per_hour) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    newId(), studio.id, hallId, name, weekdays, from, to, rub(price));
tariff(null, "Будни, день", "1,2,3,4,5", "09:00", "17:00", 1500);
tariff(null, "Будни, вечер", "1,2,3,4,5", "17:00", "23:00", 2500);
tariff(null, "Выходные", "6,7", "09:00", "23:00", 2000);
tariff(big.id, "Большой зал, вечер", "1,2,3,4,5", "17:00", "23:00", 3500);
run(db, "INSERT INTO duration_discounts (id, business_id, hall_id, min_minutes, percent) VALUES (?, ?, NULL, 180, 10)", newId(), studio.id);

run(db, "INSERT INTO webhook_endpoints (id, business_id, url, secret) VALUES (?, ?, ?, ?)",
  newId(), studio.id, `http://localhost:${port}/mock-crm/${studio.id}/webhook`, randomBytes(16).toString("hex"));

const today = nowLocal("Europe/Moscow").slice(0, 10);
const tomorrow = new Date(Date.parse(today) + 86400_000).toISOString().slice(0, 10);
const client = findOrCreateUser(db, "+79000000002", "Анна");
const book = (hallId: string, day: string, from: string, to: string) => {
  try {
    createBooking(db, studio.id, { hallId, start: `${day}T${from}`, end: `${day}T${to}`, clientId: client.id, source: "admin" });
  } catch (e: any) {
    console.log(`skip ${day} ${from}: ${e.message}`);
  }
};
book(big.id, tomorrow, "10:00", "12:00");
book(big.id, tomorrow, "18:00", "20:00");
book(small.id, tomorrow, "16:00", "19:00");
book(small.id, today, "21:00", "22:00");

console.log(`Demo studio: http://localhost:${port}/b/${studio.slug}`);
console.log("Admin: +7 900 000-00-01, client: +7 900 000-00-02, code 0000");
