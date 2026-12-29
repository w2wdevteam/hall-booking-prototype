// Tenant isolation: every admin request names a business, and the user must be its owner/admin.
// Services then take this business id and use it in every query, so one company never sees another's data.

import { type Db, one } from "../db/db.ts";
import { type Ctx, HttpError } from "../http.ts";
import { requireUser } from "./auth.ts";

export type Tenant = { businessId: string; userId: string; role: string };

export function requireTenant(db: Db, ctx: Ctx): Tenant {
  const user = requireUser(db, ctx);
  const businessId = ctx.params.businessId;
  const m = one(db, "SELECT role FROM memberships WHERE business_id = ? AND user_id = ?", businessId, user.id);
  // Same answer for "no such business" and "not yours": do not reveal other tenants.
  if (!m) throw new HttpError(404, "not_found", "Бизнес не найден");
  return { businessId, userId: user.id, role: m.role };
}
