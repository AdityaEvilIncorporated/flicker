-- True once an email sign-in was used on a shared device. It never gives owner rights after that,
-- even if the browser no longer says it is a shared device.
ALTER TABLE auth_sessions ADD COLUMN shared_device boolean NOT NULL DEFAULT false;

-- For clearing out what has expired.
CREATE INDEX auth_sessions_expires_at ON auth_sessions (expires_at);
CREATE INDEX auth_verifications_expires_at ON auth_verifications (expires_at);
