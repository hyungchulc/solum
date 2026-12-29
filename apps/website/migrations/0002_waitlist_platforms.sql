-- Store selected platforms (comma-separated canonical list: macos,windows,linux,ios,android) on waitlist sign-ups.
ALTER TABLE waitlist ADD COLUMN platforms TEXT;
