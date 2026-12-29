// Domain events. A module calls emit() inside its own transaction: the event row is saved together with
// the change (transactional outbox), so a booking is never saved without its event or the other way round.
// Other modules subscribe (integrations turns events into webhook deliveries) without the booking code knowing them.

import { type Db, run, newId } from "../db/db.ts";

export type DomainEvent = { id: string; businessId: string; type: string; payload: Record<string, unknown>; createdAt: string };
type Listener = (db: Db, event: DomainEvent) => void;

const listeners: Listener[] = [];

export function subscribe(fn: Listener) {
  listeners.push(fn);
}

export function emit(db: Db, businessId: string, type: string, payload: Record<string, unknown>): DomainEvent {
  const event: DomainEvent = { id: newId(), businessId, type, payload, createdAt: new Date().toISOString() };
  run(db, "INSERT INTO outbox_events (id, business_id, type, payload) VALUES (?, ?, ?, ?)",
    event.id, businessId, type, JSON.stringify(payload));
  for (const fn of listeners) fn(db, event);
  return event;
}
