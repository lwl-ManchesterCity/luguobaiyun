CREATE TABLE app.anchors (
  id text PRIMARY KEY,
  kind text NOT NULL,
  name text NOT NULL,
  lng text NOT NULL,
  lat text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL,
  card_count integer NOT NULL DEFAULT 0
);

CREATE TABLE app.cards (
  id text PRIMARY KEY,
  anchor_id text NOT NULL REFERENCES app.anchors(id),
  kind text NOT NULL,
  body text,
  image_path text,
  is_sample boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  ip_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active'
);

CREATE INDEX cards_anchor_created_idx ON app.cards (anchor_id, created_at);
CREATE INDEX cards_created_idx ON app.cards (created_at);
CREATE INDEX cards_ip_created_idx ON app.cards (ip_hash, created_at);