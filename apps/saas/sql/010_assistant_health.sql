-- Opt-in background health monitoring. Existing failure alert preferences
-- are preserved; offline/lease alerts require separate owner consent.
ALTER TABLE assistant_monitor
 ADD COLUMN health_alerts boolean NOT NULL DEFAULT false,
 ADD COLUMN health_digest char(64),
 ADD COLUMN health_checked_at timestamptz,
 ADD COLUMN offline_workers integer NOT NULL DEFAULT 0 CHECK (offline_workers>=0),
 ADD COLUMN interrupted_runs integer NOT NULL DEFAULT 0 CHECK (interrupted_runs>=0);
