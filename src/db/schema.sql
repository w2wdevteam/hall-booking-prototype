-- Every business-owned table carries business_id: one platform, many companies, data split by tenant.
-- Times are local to the business ("YYYY-MM-DDTHH:MM"), money is in kopecks (integer).

CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  phone       TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS login_codes (
  phone       TEXT PRIMARY KEY,
  code        TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS businesses (
  id              TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  timezone        TEXT NOT NULL DEFAULT 'Europe/Moscow',
  inbound_secret  TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Who runs a business (owner/admin). Clients are plain users, they need no membership.
CREATE TABLE IF NOT EXISTS memberships (
  business_id  TEXT NOT NULL REFERENCES businesses(id),
  user_id      TEXT NOT NULL REFERENCES users(id),
  role         TEXT NOT NULL CHECK (role IN ('owner', 'admin')),
  PRIMARY KEY (business_id, user_id)
);

CREATE TABLE IF NOT EXISTS halls (
  id                    TEXT PRIMARY KEY,
  business_id           TEXT NOT NULL REFERENCES businesses(id),
  name                  TEXT NOT NULL,
  description           TEXT NOT NULL DEFAULT '',
  base_price_per_hour   INTEGER NOT NULL DEFAULT 0,
  active                INTEGER NOT NULL DEFAULT 1,
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS halls_business ON halls(business_id);

-- Opening hours: weekday 1 (Mon) .. 7 (Sun), several intervals a day allowed.
CREATE TABLE IF NOT EXISTS hall_hours (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  hall_id      TEXT NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  weekday      INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  open_time    TEXT NOT NULL,
  close_time   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hall_hours_hall ON hall_hours(hall_id, weekday);

-- Price per hour by hall (NULL = all halls), weekdays and time of day.
CREATE TABLE IF NOT EXISTS tariffs (
  id              TEXT PRIMARY KEY,
  business_id     TEXT NOT NULL REFERENCES businesses(id),
  hall_id         TEXT REFERENCES halls(id) ON DELETE CASCADE,
  name            TEXT NOT NULL DEFAULT '',
  weekdays        TEXT NOT NULL,            -- "1,2,3,4,5"
  from_time       TEXT NOT NULL,            -- "09:00"
  to_time         TEXT NOT NULL,            -- "18:00", "24:00" = end of day
  price_per_hour  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tariffs_business ON tariffs(business_id);

-- Long bookings get a discount: from min_minutes, percent off.
CREATE TABLE IF NOT EXISTS duration_discounts (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES businesses(id),
  hall_id      TEXT REFERENCES halls(id) ON DELETE CASCADE,
  min_minutes  INTEGER NOT NULL,
  percent      INTEGER NOT NULL CHECK (percent BETWEEN 0 AND 100)
);

CREATE TABLE IF NOT EXISTS bookings (
  id              TEXT PRIMARY KEY,
  business_id     TEXT NOT NULL REFERENCES businesses(id),
  hall_id         TEXT NOT NULL REFERENCES halls(id),
  client_id       TEXT NOT NULL REFERENCES users(id),
  start_at        TEXT NOT NULL,
  end_at          TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'paid', 'completed', 'cancelled')),
  price           INTEGER NOT NULL,
  price_breakdown TEXT NOT NULL DEFAULT '[]',
  comment         TEXT NOT NULL DEFAULT '',
  source          TEXT NOT NULL DEFAULT 'admin',   -- admin | client | external
  version         INTEGER NOT NULL DEFAULT 1,
  cancelled_at    TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS bookings_hall_time ON bookings(hall_id, start_at, end_at);
CREATE INDEX IF NOT EXISTS bookings_business_time ON bookings(business_id, start_at);
CREATE INDEX IF NOT EXISTS bookings_client ON bookings(client_id);

-- Same request sent twice (double click, network retry) creates one booking.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope        TEXT NOT NULL,
  key          TEXT NOT NULL,
  response     TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (scope, key)
);

-- Integrations. Outgoing: transactional outbox + deliveries with retries. Incoming: processed event ids.
CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES businesses(id),
  url          TEXT NOT NULL,
  secret       TEXT NOT NULL,
  active       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS outbox_events (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL,
  type         TEXT NOT NULL,
  payload      TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id               TEXT PRIMARY KEY,
  event_id         TEXT NOT NULL REFERENCES outbox_events(id),
  endpoint_id      TEXT NOT NULL REFERENCES webhook_endpoints(id),
  business_id      TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  INTEGER NOT NULL,
  last_error       TEXT NOT NULL DEFAULT '',
  delivered_at     TEXT
);
CREATE INDEX IF NOT EXISTS deliveries_due ON webhook_deliveries(status, next_attempt_at);

CREATE TABLE IF NOT EXISTS inbound_events (
  business_id  TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  type         TEXT NOT NULL,
  result       TEXT NOT NULL,
  received_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (business_id, event_id)
);
