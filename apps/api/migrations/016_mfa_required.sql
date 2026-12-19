-- 016: two-step verification (MFA) is enforced by the API, not only by the web app.
--
-- mfa_enabled is switched on by POST /me/mfa and off by DELETE /me/mfa. Both need a token from
-- a two-step sign-in (aal2), so a stolen password alone can neither turn it on for someone else
-- nor turn it off. While it is on, the API refuses the user's password-only (aal1) tokens.
--
-- If a user loses their authenticator and an administrator removes the factor in Supabase,
-- the administrator must also run:
--   UPDATE users SET mfa_enabled = false WHERE email = '<their email>';

ALTER TABLE users ADD COLUMN mfa_enabled boolean NOT NULL DEFAULT false;
