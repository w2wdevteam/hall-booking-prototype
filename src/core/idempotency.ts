// Idempotency-Key header: the same request sent twice (double click, retry after a timeout)
// returns the first answer instead of doing the work again.
// The handlers run synchronously on one SQLite connection, so two copies of a request can not interleave here;
// with PostgreSQL and many servers the key insert goes into the same transaction as the work.

import { type Db, one, run } from "../db/db.ts";
import type { Ctx } from "../http.ts";

export function idempotent<T>(db: Db, ctx: Ctx, scope: string, work: () => T): T {
  const key = ctx.req.headers["idempotency-key"];
  if (typeof key !== "string" || !key) return work();
  const saved = one(db, "SELECT response FROM idempotency_keys WHERE scope = ? AND key = ?", scope, key);
  if (saved) return JSON.parse(saved.response);
  const result = work();
  run(db, "INSERT INTO idempotency_keys (scope, key, response) VALUES (?, ?, ?)", scope, key, JSON.stringify(result));
  return result;
}
