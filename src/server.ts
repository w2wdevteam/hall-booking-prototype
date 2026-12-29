import { buildApp } from "./app.ts";

const port = Number(process.env.PORT ?? 3000);
const app = buildApp(process.env.DB_FILE ?? "data/booking.db");
const url = await app.listen(port);
console.log(`Booking prototype: ${url}`);
console.log(`Demo data: npm run seed, then log in with +7 900 000-00-01, code 0000`);
