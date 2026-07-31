-- Vision-model output, plus the counter that keeps us inside the free tier.

CREATE TABLE frame_analyses (
  id                    bigserial PRIMARY KEY,
  frame_id              uuid        NOT NULL UNIQUE REFERENCES frames (id) ON DELETE CASCADE,

  provider              text        NOT NULL,
  model                 text,

  -- How this row was produced: a real model call, a copy of a near-identical
  -- neighbouring frame, or the offline heuristic classifier.
  source                text        NOT NULL DEFAULT 'model',
  reused_from_frame_id  uuid        REFERENCES frames (id) ON DELETE SET NULL,

  category              text        NOT NULL,
  activity              text,
  app_guess             text,
  summary               text,
  entities              jsonb       NOT NULL DEFAULT '[]'::jsonb,
  confidence            real,
  sensitive             boolean     NOT NULL DEFAULT false,

  latency_ms            integer,
  created_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT frame_analyses_source_check CHECK (source IN ('model', 'reused', 'heuristic'))
);

CREATE INDEX frame_analyses_category_idx ON frame_analyses (category);

-- One row per provider per day. The analysis worker increments this before it
-- calls out, so a restart cannot silently reset the daily budget.
CREATE TABLE provider_usage (
  day            date    NOT NULL,
  provider       text    NOT NULL,
  request_count  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider)
);
