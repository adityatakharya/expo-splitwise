-- Sign-ins under way. The schema is not exposed by the public API, and row level security with no policy denies
-- every client role; only the server functions, which connect to the database directly, can read it.
create schema if not exists private;

create table private.splitwise_sign_ins (
  state_hash text primary key,
  caller_id text not null,
  return_url text not null,
  code_challenge text not null,
  expires_at timestamptz not null,
  code text,
  finish_hash text unique
);

alter table private.splitwise_sign_ins enable row level security;
revoke all on schema private from anon, authenticated;
revoke all on private.splitwise_sign_ins from anon, authenticated;
