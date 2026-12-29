-- A/B tests: aggregate exposures per experiment, variant, locale and day,
-- and the variant a waitlist sign-up saw. No visitor id, IP or user agent is stored.
CREATE TABLE IF NOT EXISTS ab_exposures (
  experiment TEXT NOT NULL,
  variant TEXT NOT NULL,
  locale TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (experiment, variant, locale, day)
);

ALTER TABLE waitlist ADD COLUMN ab_experiment TEXT;
ALTER TABLE waitlist ADD COLUMN ab_variant TEXT;
