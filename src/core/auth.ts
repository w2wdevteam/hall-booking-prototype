// Phone login: request a code, confirm it, get a session cookie.
// Prototype: no SMS gateway, the code is always 0000 (as the task allows). Swap sendCode() for a real provider.

import { randomBytes } from "node:crypto";
import { type Db, one, run, newId } from "../db/db.ts";
import { type Ctx, HttpError, badRequest } from "../http.ts";

const TEST_CODE = "0000";
const CODE_TTL_MS = 5 * 60_000;
const SESSION_TTL_MS = 30 * 24 * 3600_000;
const MAX_ATTEMPTS = 5;

// +7 999 123-45-67 -> +79991234567
export function normalizePhone(input: unknown): string {
  const digits = String(input ?? "").replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) throw badRequest("Неверный номер телефона");
  return "+" + (digits.length === 10 ? "7" + digits : digits.replace(/^8(\d{10})$/, "7$1"));
}

export function findOrCreateUser(db: Db, phone: string, name = ""): { id: string; phone: string; name: string } {
  const found = one(db, "SELECT id, phone, name FROM users WHERE phone = ?", phone);
  if (found) {
    if (name && !found.name) run(db, "UPDATE users SET name = ? WHERE id = ?", name, found.id);
    return { id: found.id, phone, name: found.name || name };
  }
  const id = newId();
  run(db, "INSERT INTO users (id, phone, name) VALUES (?, ?, ?)", id, phone, name);
  return { id, phone, name };
}

function sendCode(_phone: string, _code: string) {
  // Real version: SMS / Telegram / flash call provider.
}

export function requestCode(db: Db, phoneInput: unknown) {
  const phone = normalizePhone(phoneInput);
  run(
    db,
    `INSERT INTO login_codes (phone, code, expires_at, attempts) VALUES (?, ?, ?, 0)
     ON CONFLICT(phone) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at, attempts = 0`,
    phone, TEST_CODE, Date.now() + CODE_TTL_MS,
  );
  sendCode(phone, TEST_CODE);
  return { phone, hint: "Тестовый код: 0000" };
}

export function verifyCode(db: Db, phoneInput: unknown, code: unknown, name?: string) {
  const phone = normalizePhone(phoneInput);
  const row = one(db, "SELECT code, expires_at, attempts FROM login_codes WHERE phone = ?", phone);
  if (!row || row.expires_at < Date.now()) throw new HttpError(400, "code_expired", "Код устарел, запросите новый");
  if (row.attempts >= MAX_ATTEMPTS) throw new HttpError(429, "too_many_attempts", "Слишком много попыток");
  if (String(code) !== row.code) {
    run(db, "UPDATE login_codes SET attempts = attempts + 1 WHERE phone = ?", phone);
    throw new HttpError(400, "wrong_code", "Неверный код");
  }
  run(db, "DELETE FROM login_codes WHERE phone = ?", phone);
  const user = findOrCreateUser(db, phone, name?.trim() ?? "");
  const token = randomBytes(24).toString("base64url");
  run(db, "INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)", token, user.id, Date.now() + SESSION_TTL_MS);
  return { user, token };
}

export const sessionCookie = (token: string) =>
  `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`;

export function currentUser(db: Db, ctx: Ctx) {
  const token = ctx.cookies.sid;
  if (!token) return null;
  const row = one(
    db,
    "SELECT u.id, u.phone, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?",
    token, Date.now(),
  );
  return row ? { id: row.id as string, phone: row.phone as string, name: row.name as string } : null;
}

export function requireUser(db: Db, ctx: Ctx) {
  const user = currentUser(db, ctx);
  if (!user) throw new HttpError(401, "unauthorized", "Войдите по номеру телефона");
  return user;
}
