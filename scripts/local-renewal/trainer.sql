create table public."User" (
  id serial primary key, email text not null unique, role text not null,
  "authProviderId" text not null unique, "isActive" boolean not null default true,
  "isGym" boolean not null default false, "createdAt" timestamptz default now()
);
create table public."UserProfile" (
  "userId" integer primary key references public."User", "firstName" text, "lastName" text,
  "profilePictureUrl" text, "needsOnboarding" boolean not null default false
);
create table public."TrainerClient" (
  id serial primary key, "trainerId" integer not null references public."User",
  "clientId" integer not null references public."User", "isActive" boolean not null default true,
  "startDate" timestamptz default now(), "updatedAt" timestamptz default now(), unique ("trainerId", "clientId")
);
create table public."Membership" (
  id serial primary key, "userId" integer not null unique references public."User", "subscriptionId" text,
  status text not null, provider text not null default 'STRIPE', tier text not null default 'PREMIUM',
  "endDate" timestamptz, "cancelAtPeriodEnd" boolean not null default false
);
create table public."StoreSubscription" (
  id serial primary key, "userId" integer not null references public."User", status text not null,
  "currentPeriodEnd" timestamptz, store text, "willRenew" boolean
);

alter table public."User" enable row level security;
create policy local_own_account on public."User" for select to authenticated using ("authProviderId" = auth.uid()::text);

alter table public."UserProfile" enable row level security;
create policy local_own_profile on public."UserProfile" for select to authenticated
  using (exists (select from public."User" u where u.id = "UserProfile"."userId"));

alter table public."TrainerClient" enable row level security;
create policy local_own_link on public."TrainerClient" for select to authenticated
  using (exists (select from public."User" u where u.id in ("TrainerClient"."clientId", "TrainerClient"."trainerId")));

alter table public."Membership" enable row level security;
alter table public."StoreSubscription" enable row level security;
grant select on public."User", public."UserProfile", public."TrainerClient" to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
