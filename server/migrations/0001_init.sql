-- Devices, sessions, and the raw activity event stream.
--
-- One row in `devices` per browser profile that enrolls. The bearer token is
-- stored only as a SHA-256 hash, so a database dump cannot be replayed against
-- the API.

CREATE TABLE devices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text        NOT NULL,
  platform      text,
  token_hash    text        NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz
);

CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id   uuid        NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  started_at  timestamptz NOT NULL,
  ended_at    timestamptz,
  user_agent  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX sessions_device_started_idx ON sessions (device_id, started_at DESC);

CREATE TABLE activity_events (
  id           bigserial PRIMARY KEY,
  device_id    uuid        NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  session_id   uuid        REFERENCES sessions (id) ON DELETE SET NULL,

  -- Client-generated identifier. The extension retries failed uploads, so this
  -- is what makes ingestion idempotent instead of duplicating on every retry.
  client_id    text        NOT NULL,

  ts           timestamptz NOT NULL,
  type         text        NOT NULL,
  url          text,
  domain       text,
  title        text,
  tab_id       integer,
  duration_ms  integer,
  metrics      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT activity_events_type_check CHECK (type IN (
    'tab_activated',
    'tab_updated',
    'navigation',
    'window_focus',
    'window_blur',
    'idle_state',
    'interaction',
    'session_start',
    'session_end'
  ))
);

CREATE UNIQUE INDEX activity_events_device_client_idx
  ON activity_events (device_id, client_id);

CREATE INDEX activity_events_device_ts_idx ON activity_events (device_id, ts DESC);
CREATE INDEX activity_events_domain_idx ON activity_events (device_id, domain);
