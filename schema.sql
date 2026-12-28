-- MA CONTROL CENTER schema. Run once in the Supabase SQL editor (safe to re-run).
create table if not exists guild_settings (
  guild_id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists audit_logs (
  id bigint generated always as identity primary key,
  guild_id text not null, actor_id text, action text not null, target_id text,
  details jsonb not null default '{}'::jsonb,
  source text not null default 'bot', staff boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists audit_guild_idx on audit_logs (guild_id, id desc);
create table if not exists warnings (
  id bigint generated always as identity primary key,
  guild_id text not null, user_id text not null, moderator_id text not null,
  type text not null default 'warning', points int not null default 1,
  reason text not null, active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists warnings_user_idx on warnings (guild_id, user_id);
create table if not exists temp_bans (
  guild_id text not null, user_id text not null, expires_at timestamptz not null,
  primary key (guild_id, user_id)
);
create table if not exists counters (
  guild_id text not null, name text not null, value bigint not null default 0,
  primary key (guild_id, name)
);
create table if not exists tickets (
  id bigint generated always as identity primary key,
  guild_id text not null, number bigint not null, channel_id text,
  opener_id text not null, category text not null default 'support',
  status text not null default 'open' check (status in ('open','claimed','closed','deleted')),
  claimed_by text, closed_by text, close_reason text,
  transcript jsonb, created_at timestamptz not null default now(), closed_at timestamptz,
  unique (guild_id, number)
);
create index if not exists tickets_channel_idx on tickets (channel_id);
create table if not exists application_forms (
  id bigint generated always as identity primary key,
  guild_id text not null, title text not null, questions jsonb not null,
  open boolean not null default true, accept_role_id text, review_channel_id text,
  created_at timestamptz not null default now()
);
create table if not exists applications (
  id bigint generated always as identity primary key,
  form_id bigint not null references application_forms(id) on delete cascade,
  guild_id text not null, user_id text not null, answers jsonb not null,
  status text not null default 'pending' check (status in ('pending','accepted','rejected')),
  reviewer_id text, note text, created_at timestamptz not null default now(), reviewed_at timestamptz
);
create unique index if not exists applications_one_pending on applications (form_id, user_id) where status = 'pending';
create table if not exists suggestions (
  id bigint generated always as identity primary key,
  guild_id text not null, user_id text not null, content text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','implemented')),
  channel_id text, message_id text, staff_note text, created_at timestamptz not null default now()
);
create table if not exists suggestion_votes (
  suggestion_id bigint not null references suggestions(id) on delete cascade,
  user_id text not null, vote smallint check (vote in (-1,1)), stars smallint check (stars between 1 and 5),
  primary key (suggestion_id, user_id)
);
create table if not exists member_levels (
  guild_id text not null, user_id text not null,
  xp bigint not null default 0, points bigint not null default 0, messages bigint not null default 0,
  last_xp_at timestamptz, primary key (guild_id, user_id)
);
create table if not exists staff_ratings (
  id bigint generated always as identity primary key,
  guild_id text not null, staff_id text not null, rater_id text not null,
  stars smallint not null check (stars between 1 and 5), comment text,
  ticket_id bigint references tickets(id) on delete cascade,
  day date not null default current_date, created_at timestamptz not null default now()
);
create unique index if not exists ratings_one_per_ticket on staff_ratings (ticket_id) where ticket_id is not null;
create unique index if not exists ratings_one_per_day on staff_ratings (guild_id, staff_id, rater_id, day) where ticket_id is null;
create table if not exists auto_messages (
  id bigint generated always as identity primary key,
  guild_id text not null, channel_id text not null, content text not null,
  interval_minutes int not null check (interval_minutes >= 5),
  enabled boolean not null default true, last_sent_at timestamptz
);
create table if not exists auto_replies (
  id bigint generated always as identity primary key,
  guild_id text not null, trigger text not null, response text not null,
  match text not null default 'contains' check (match in ('exact','contains','starts')),
  enabled boolean not null default true
);
create table if not exists sessions (
  id text primary key, user_id text not null, username text not null, avatar text,
  guilds jsonb not null, expires_at timestamptz not null
);

create or replace function next_counter(p_guild text, p_name text) returns bigint language sql as $$
  insert into counters (guild_id, name, value) values (p_guild, p_name, 1)
  on conflict (guild_id, name) do update set value = counters.value + 1 returning value
$$;

-- Returns the new XP total, or NULL while the user is still on cooldown.
create or replace function add_xp(p_guild text, p_user text, p_amount int, p_cooldown int) returns bigint language sql as $$
  insert into member_levels (guild_id, user_id, xp, messages, last_xp_at) values (p_guild, p_user, p_amount, 1, now())
  on conflict (guild_id, user_id) do update
    set xp = member_levels.xp + p_amount, messages = member_levels.messages + 1, last_xp_at = now()
    where member_levels.last_xp_at is null or member_levels.last_xp_at <= now() - make_interval(secs => p_cooldown)
  returning xp
$$;

create or replace function add_points(p_guild text, p_user text, p_amount bigint) returns bigint language sql as $$
  insert into member_levels (guild_id, user_id, points) values (p_guild, p_user, greatest(p_amount, 0))
  on conflict (guild_id, user_id) do update set points = greatest(member_levels.points + p_amount, 0)
  returning points
$$;

create or replace function staff_activity(p_guild text, p_since timestamptz)
returns table (actor_id text, total bigint, moderation bigint, tickets bigint, reviews bigint, last_at timestamptz)
language sql stable as $$
  select actor_id, count(*),
    count(*) filter (where action like 'mod.%' or action like 'warn.%'),
    count(*) filter (where action like 'ticket.%'),
    count(*) filter (where action like 'application.%' or action like 'suggestion.%'),
    max(created_at)
  from audit_logs where guild_id = p_guild and staff and actor_id is not null and created_at >= p_since
  group by actor_id order by 2 desc limit 100
$$;

create or replace function rating_summary(p_guild text)
returns table (staff_id text, average numeric, total bigint) language sql stable as $$
  select staff_id, round(avg(stars), 2), count(*) from staff_ratings where guild_id = p_guild
  group by staff_id order by 2 desc, 3 desc limit 100
$$;

-- Only the server (service role) may touch this data. RLS with no policies blocks anon/authenticated.
do $$
declare t text;
begin
  foreach t in array array['guild_settings','audit_logs','warnings','temp_bans','counters','tickets','application_forms',
    'applications','suggestions','suggestion_votes','member_levels','staff_ratings','auto_messages','auto_replies','sessions']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant all on %I to service_role', t);
  end loop;
end $$;
revoke execute on function next_counter(text,text), add_xp(text,text,int,int), add_points(text,text,bigint),
  staff_activity(text,timestamptz), rating_summary(text) from public, anon, authenticated;
grant execute on function next_counter(text,text), add_xp(text,text,int,int), add_points(text,text,bigint),
  staff_activity(text,timestamptz), rating_summary(text) to service_role;
grant usage on all sequences in schema public to service_role;
notify pgrst, 'reload schema';
