// Builds the app from modules. A new module (CRM, finance, analytics...) is one more register* call:
// it gets the router and the database, and can subscribe to domain events (src/core/events.ts).

import { createServer } from "node:http";
import { join } from "node:path";
import { type Db, openDb } from "./db/db.ts";
import { Router, handler } from "./http.ts";
import { requestCode, verifyCode, sessionCookie, currentUser } from "./core/auth.ts";
import { registerBusiness } from "./modules/business/business.ts";
import { registerBookings } from "./modules/booking/routes.ts";
import { registerIntegrations, startWorker } from "./modules/integrations/webhooks.ts";
import { registerMockCrm } from "./modules/integrations/mock-crm.ts";
import { registerAnalytics } from "./modules/analytics/analytics.ts";

function registerAuth(router: Router, db: Db) {
  router.post("/api/auth/code", (ctx) => requestCode(db, ctx.body.phone));
  router.post("/api/auth/verify", (ctx) => {
    const { user, token } = verifyCode(db, ctx.body.phone, ctx.body.code, ctx.body.name);
    ctx.setCookie(sessionCookie(token));
    return { user };
  });
  router.post("/api/auth/logout", (ctx) => {
    ctx.setCookie("sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return { ok: true };
  });
  router.get("/api/auth/me", (ctx) => ({ user: currentUser(db, ctx) }));
}

export function buildApp(dbFile: string, options: { worker?: boolean } = {}) {
  const db = openDb(dbFile);
  const router = new Router();
  let base = "http://localhost:3000";
  const baseUrl = () => base;

  registerAuth(router, db);
  registerBusiness(router, db);
  registerBookings(router, db);
  registerIntegrations(router, db, baseUrl);
  registerMockCrm(router, db, baseUrl);
  registerAnalytics(router, db);

  const server = createServer(handler(router, join(import.meta.dirname, "..", "public")));
  const stopWorker = options.worker === false ? () => {} : startWorker(db);

  return {
    db,
    server,
    listen(port: number) {
      return new Promise<string>((resolve) => {
        server.listen(port, () => {
          const addr = server.address();
          base = `http://localhost:${typeof addr === "object" && addr ? addr.port : port}`;
          resolve(base);
        });
      });
    },
    close() {
      stopWorker();
      server.close();
      db.close();
    },
  };
}
