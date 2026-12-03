create table public.companies (
  id serial primary key, name text not null, owner text, country text, club_type text, client_range text
);
create table public.locations (
  id serial primary key, company_id integer not null references public.companies,
  city text, name text not null, address text, zip_code text
);
create table public.user_access (
  id serial primary key, company_id integer not null references public.companies,
  location_id integer not null references public.locations, user_id uuid not null references auth.users,
  role text not null, unique (user_id, location_id)
);
create table public.clients (
  id serial primary key, company_id integer not null references public.companies,
  name text not null, last_name text, email text, phone_number text, gender text, image_url text,
  date_of_birth date, createdat timestamptz default now(), updatedat timestamptz default now()
);
create table public.plans (
  id serial primary key, company_id integer not null references public.companies,
  name text not null, price numeric, duration interval, is_active boolean not null default true
);
create table public.subscriptions (
  id serial primary key, client_id integer not null references public.clients,
  plan_id integer not null references public.plans, location_id integer not null references public.locations,
  start_date date, end_date date
);
create table public.shifts (
  id serial primary key, location_id integer not null references public.locations, opened_by uuid not null references auth.users,
  opened_at timestamptz not null default now(), closed_at timestamptz, cash_amount numeric not null default 0,
  card_amount numeric not null default 0, other_amount numeric not null default 0, total_amount numeric not null default 0, notes text
);
create table public.payments (
  id serial primary key, subscription_id integer references public.subscriptions, location_id integer not null references public.locations,
  shift_id integer references public.shifts, registered_by uuid references auth.users,
  amount numeric, payment_method text, payment_type text, payment_date timestamptz default now()
);

alter table public.user_access enable row level security;
create policy local_own_access on public.user_access for select to authenticated using (user_id = auth.uid());

alter table public.companies enable row level security;
create policy local_company on public.companies for select to authenticated
  using (exists (select from public.user_access a where a.company_id = companies.id));

alter table public.locations enable row level security;
create policy local_location on public.locations for select to authenticated
  using (exists (select from public.user_access a where a.location_id = locations.id));

alter table public.clients enable row level security;
create policy local_clients on public.clients for select to authenticated
  using (exists (select from public.user_access a where a.company_id = clients.company_id));

alter table public.plans enable row level security;
create policy local_plans on public.plans for select to authenticated
  using (exists (select from public.user_access a where a.company_id = plans.company_id));

alter table public.subscriptions enable row level security;
create policy local_subscriptions on public.subscriptions for select to authenticated
  using (exists (select from public.user_access a where a.location_id = subscriptions.location_id));

alter table public.shifts enable row level security;
create policy local_shifts on public.shifts for select to authenticated using (opened_by = auth.uid());

alter table public.payments enable row level security;
create policy local_payments on public.payments for select to authenticated
  using (exists (select from public.user_access a where a.location_id = payments.location_id));

grant select on public.companies, public.locations, public.user_access, public.clients, public.plans,
  public.subscriptions, public.shifts, public.payments to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
