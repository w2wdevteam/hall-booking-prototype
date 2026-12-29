// SQLite through Node's built-in driver: no native packages to install, one file on disk.
// The schema is plain SQL that moves to PostgreSQL almost as is (see README).

import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export type Db = DatabaseSync;
type Row = Record<string, any>;

export function openDb(file: string): Db {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(readFileSync(join(import.meta.dirname, "schema.sql"), "utf8"));
  return db;
}

export const newId = () => randomUUID();

export function one(db: Db, sql: string, ...params: any[]): Row | undefined {
  return db.prepare(sql).get(...params) as Row | undefined;
}

export function all(db: Db, sql: string, ...params: any[]): Row[] {
  return db.prepare(sql).all(...params) as Row[];
}

export function run(db: Db, sql: string, ...params: any[]) {
  return db.prepare(sql).run(...params);
}

// BEGIN IMMEDIATE takes the write lock first, so two bookings of one hall can not both pass the overlap check.
export function tx<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
