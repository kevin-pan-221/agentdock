-- Discord OAuth owner linking, key-based device pairing, and revocation.
ALTER TABLE users ADD COLUMN discord_username text, ADD COLUMN oauth_linked_at timestamptz;

ALTER TABLE devices
  ALTER COLUMN token_hash DROP NOT NULL,
  ADD COLUMN public_key text UNIQUE,
  ADD COLUMN fingerprint text,
  ADD COLUMN revoked_by text REFERENCES users(id),
  ADD COLUMN revocation_reason text CHECK (revocation_reason IN ('dashboard','local','legacy_credential'));

ALTER TABLE outbox_events ADD COLUMN cancelled_at timestamptz;
DROP INDEX outbox_ready;
CREATE INDEX outbox_ready ON outbox_events(available_at) WHERE delivered_at IS NULL AND cancelled_at IS NULL;

-- Bearer-token devices predate key pairing. They cannot authenticate any more, so retire them and their queued work.
UPDATE devices SET revoked_at = now(), revocation_reason = 'legacy_credential' WHERE public_key IS NULL AND revoked_at IS NULL;
UPDATE runs r SET status = 'cancelled', updated_at = now() FROM outbox_events o, devices d
  WHERE o.run_id = r.id AND d.id = o.device_id AND d.revoked_at IS NOT NULL AND r.status IN ('queued','running','awaiting_input');
UPDATE outbox_events o SET cancelled_at = now() FROM devices d
  WHERE d.id = o.device_id AND d.revoked_at IS NOT NULL AND o.delivered_at IS NULL;
ALTER TABLE devices ADD CONSTRAINT devices_active_identity CHECK (revoked_at IS NOT NULL OR public_key IS NOT NULL);

CREATE TABLE pairings (
  id uuid PRIMARY KEY,
  user_code_hash text UNIQUE NOT NULL,
  device_code_hash text UNIQUE NOT NULL,
  public_key text NOT NULL,
  fingerprint text NOT NULL,
  device_name text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','consumed')),
  approved_by text REFERENCES users(id),
  approved_at timestamptz,
  device_id uuid REFERENCES devices(id),
  failed_completions integer NOT NULL DEFAULT 0,
  last_polled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at <= created_at + interval '5 minutes'),
  CHECK (status NOT IN ('approved','consumed') OR approved_by IS NOT NULL)
);

CREATE TABLE oauth_states (
  state_hash text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE web_sessions (
  id uuid PRIMARY KEY,
  token_hash text UNIQUE NOT NULL,
  user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE device_challenges (
  nonce_hash text PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES devices(id),
  purpose text NOT NULL CHECK (purpose IN ('connect','revoke')),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE device_sessions (
  id uuid PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES devices(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX device_sessions_active ON device_sessions(device_id) WHERE revoked_at IS NULL AND ended_at IS NULL;

CREATE TABLE rate_limits (
  bucket text NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL,
  PRIMARY KEY (bucket, window_start)
);
