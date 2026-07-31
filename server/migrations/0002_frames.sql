-- Captured screenshots.
--
-- The JPEG itself lives on disk under FRAMES_DIR; only the path and metadata are
-- stored here. Keeping multi-megabyte binaries out of Postgres keeps dumps small
-- and lets a wipe delete pixels by unlinking files.

CREATE TABLE frames (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id         uuid        NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  session_id        uuid        REFERENCES sessions (id) ON DELETE SET NULL,

  client_id         text        NOT NULL,

  ts                timestamptz NOT NULL,
  url               text,
  domain            text,
  title             text,

  width             integer,
  height            integer,
  bytes             integer,

  -- 64-bit difference hash as 16 hex chars. Used to detect that the screen has
  -- not meaningfully changed, which is how we avoid burning model quota.
  phash             char(16),

  storage_path      text        NOT NULL,
  blurred           boolean     NOT NULL DEFAULT false,
  capture_reason    text,

  analysis_state    text        NOT NULL DEFAULT 'pending',
  analysis_attempts integer     NOT NULL DEFAULT 0,
  analysis_error    text,

  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT frames_analysis_state_check CHECK (analysis_state IN (
    'pending',
    'processing',
    'done',
    'skipped_duplicate',
    'skipped_budget',
    'failed',
    'sensitive_discarded'
  ))
);

CREATE UNIQUE INDEX frames_device_client_idx ON frames (device_id, client_id);
CREATE INDEX frames_device_ts_idx ON frames (device_id, ts DESC);

-- Partial index: the analysis worker only ever scans for work that is waiting.
CREATE INDEX frames_pending_idx ON frames (ts) WHERE analysis_state = 'pending';
