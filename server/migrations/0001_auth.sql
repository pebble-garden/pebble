-- Accounts, sessions and one-time codes for first-party authentication.
create extension if not exists citext;

create table users (
  id uuid primary key default gen_random_uuid(),
  email citext not null unique,
  email_confirmed_at timestamptz,
  -- argon2id ($argon2id$…) for new passwords; bcrypt ($2…) for accounts migrated from Supabase.
  -- Null for accounts that only sign in with Google.
  password_hash text,
  banned_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint users_email_length check (char_length(email::text) between 3 and 254)
);

create table identities (
  provider text not null check (provider in ('google')),
  provider_user_id text not null,
  user_id uuid not null references users on delete cascade,
  email citext,
  created_at timestamptz not null default now(),
  primary key (provider, provider_user_id)
);
create index identities_user on identities (user_id);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  created_at timestamptz not null default now(),
  -- Last time the user proved who they are (password, emailed link or code, Google).
  -- Sensitive changes such as a new password require this to be recent.
  authenticated_at timestamptz not null default now(),
  last_refreshed_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  user_agent text
);
create index sessions_user on sessions (user_id) where revoked_at is null;

-- Refresh tokens rotate on every use. A used token may be replayed for a short grace period
-- (concurrent tabs) and yields a fresh token; replay after that revokes the whole session.
create table refresh_tokens (
  token_hash bytea primary key,
  session_id uuid not null references sessions on delete cascade,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index refresh_tokens_session on refresh_tokens (session_id);

-- Single-use secrets sent by email or handed to the app after Google sign-in. Only hashes are stored.
create table auth_codes (
  token_hash bytea primary key,
  purpose text not null check (purpose in (
    'confirm_email', 'reset_password', 'reauthenticate', 'email_change_old', 'email_change_new', 'oauth_exchange', 'oauth_state'
  )),
  user_id uuid references users on delete cascade,
  data jsonb not null default '{}',
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index auth_codes_user_purpose on auth_codes (user_id, purpose) where used_at is null;
create index auth_codes_expiry on auth_codes (expires_at);

-- An email change completes only after both the old and the new address confirm it.
create table email_changes (
  user_id uuid primary key references users on delete cascade,
  new_email citext not null,
  old_confirmed_at timestamptz,
  new_confirmed_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- Fixed-window counters shared by every API instance.
create table rate_limits (
  key text primary key,
  window_start timestamptz not null,
  count integer not null
);
