// A tiny router on node:http. Modules register routes; handlers get a context and return JSON.

import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (msg: string) => new HttpError(400, "bad_request", msg);
export const notFound = (msg = "Не найдено") => new HttpError(404, "not_found", msg);
export const conflict = (code: string, msg: string) => new HttpError(409, code, msg);

export type Ctx = {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  body: any;
  rawBody: string;
  cookies: Record<string, string>;
  setCookie: (value: string) => void;
};

type Handler = (ctx: Ctx) => Promise<unknown> | unknown;
type Route = { method: string; parts: string[]; handler: Handler };

export class Router {
  routes: Route[] = [];

  add(method: string, path: string, handler: Handler) {
    this.routes.push({ method, parts: path.split("/").filter(Boolean), handler });
  }
  get(path: string, h: Handler) { this.add("GET", path, h); }
  post(path: string, h: Handler) { this.add("POST", path, h); }
  put(path: string, h: Handler) { this.add("PUT", path, h); }
  patch(path: string, h: Handler) { this.add("PATCH", path, h); }
  delete(path: string, h: Handler) { this.add("DELETE", path, h); }

  match(method: string, pathname: string) {
    const parts = pathname.split("/").filter(Boolean);
    for (const r of this.routes) {
      if (r.method !== method || r.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      const ok = r.parts.every((p, i) => {
        if (p.startsWith(":")) return (params[p.slice(1)] = decodeURIComponent(parts[i])), true;
        return p === parts[i];
      });
      if (ok) return { handler: r.handler, params };
    }
    return null;
  }
}

function parseCookies(header = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new HttpError(413, "too_large", "Слишком большой запрос");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

// Pages: /b/<slug> is the public booking page of a business, the rest are files in public/.
async function serveStatic(pathname: string, res: ServerResponse, publicDir: string) {
  let file = pathname === "/" ? "index.html" : pathname.slice(1);
  if (/^b\/[^/]+$/.test(file)) file = "book.html";
  if (!extname(file)) file += ".html";
  const full = normalize(join(publicDir, file));
  if (!full.startsWith(normalize(publicDir))) return false;
  try {
    const data = await readFile(full);
    res.writeHead(200, { "content-type": MIME[extname(full)] ?? "application/octet-stream" });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}

export function handler(router: Router, publicDir: string) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(data));
    };
    if (url.pathname === "/favicon.ico") return void res.writeHead(204).end();
    try {
      const found = router.match(req.method ?? "GET", url.pathname);
      if (!found) {
        if (req.method === "GET" && !url.pathname.startsWith("/api/") && (await serveStatic(url.pathname, res, publicDir))) return;
        return send(404, { error: "not_found", message: "Нет такого адреса" });
      }
      const rawBody = req.method === "GET" ? "" : await readBody(req);
      let body: any = {};
      if (rawBody) {
        try { body = JSON.parse(rawBody); } catch { throw badRequest("Тело запроса должно быть JSON"); }
      }
      const cookieOut: string[] = [];
      const ctx: Ctx = {
        req, res, params: found.params, query: url.searchParams, body, rawBody,
        cookies: parseCookies(req.headers.cookie),
        setCookie: (v) => cookieOut.push(v),
      };
      const result = await found.handler(ctx);
      if (cookieOut.length) res.setHeader("set-cookie", cookieOut);
      send(200, result ?? { ok: true });
    } catch (e: any) {
      if (e instanceof HttpError) return send(e.status, { error: e.code, message: e.message });
      console.error(e);
      send(500, { error: "internal", message: "Внутренняя ошибка" });
    }
  };
}
