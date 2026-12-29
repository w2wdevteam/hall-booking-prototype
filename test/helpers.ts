import { buildApp } from "../src/app.ts";
import { nowLocal } from "../src/modules/booking/bookings.ts";

// A fresh app on a random port with an in-memory database.
export async function startApp() {
  const app = buildApp(":memory:", { worker: false });
  const base = await app.listen(0);
  return { app, base };
}

// A logged-in API client: keeps the session cookie between calls.
export async function login(base: string, phone: string, name = "") {
  let cookie = "";
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, data: (await res.json()) as any };
  };
  await call("POST", "/api/auth/code", { phone });
  const verified = await call("POST", "/api/auth/verify", { phone, code: "0000", name });
  if (verified.status !== 200) throw new Error("login failed");
  return call;
}

export function futureDate(daysAhead = 7) {
  // A Monday a week or more ahead, so tests do not depend on today's weekday.
  const today = Date.parse(nowLocal("Europe/Moscow").slice(0, 10));
  let d = today + daysAhead * 86400_000;
  while (new Date(d).getUTCDay() !== 1) d += 86400_000;
  return new Date(d).toISOString().slice(0, 10);
}

export async function studioWithHall(call: Awaited<ReturnType<typeof login>>, name = "Студия") {
  const biz = (await call("POST", "/api/businesses", { name })).data;
  const hall = (await call("POST", `/api/businesses/${biz.id}/halls`, { name: "Зал 1", base_price_per_hour: 100000 })).data;
  return { biz, hall };
}
