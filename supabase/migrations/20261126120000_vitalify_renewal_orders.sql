create table public.vitalify_renewal_orders (
  id uuid primary key,
  client_id integer not null references public.clients(id),
  payment_id integer not null unique references public.payments(id),
  location_id integer not null references public.locations(id),
  trainer_id integer not null,
  vitalify_client_id integer not null,
  email text not null,
  paid_until date not null,
  includes_gym boolean not null,
  created_at timestamptz not null default now()
);

create index on public.vitalify_renewal_orders (client_id, created_at desc);
alter table public.vitalify_renewal_orders enable row level security;
revoke all on public.vitalify_renewal_orders from anon, authenticated;
grant select on public.vitalify_renewal_orders to service_role;

create function public.record_vitalify_renewal(
  p_order_id uuid,
  p_operator uuid,
  p_client_id integer,
  p_location_id integer,
  p_trainer_id integer,
  p_vitalify_client_id integer,
  p_email text,
  p_amount numeric,
  p_payment_method text,
  p_paid_until date,
  p_today date,
  p_plan_id integer,
  p_subscription_id integer,
  p_previous_gym_end date,
  p_previous_app_end timestamptz,
  p_previous_synced_at timestamptz
) returns void
language plpgsql
set search_path = ''
as $$
declare
  member public.clients%rowtype;
  gym_subscription public.subscriptions%rowtype;
  linked_subscription_id integer;
  active_shift_id integer;
  new_payment_id integer;
begin
  select * into strict member from public.clients where id = p_client_id for update;

  if not exists (
    select 1 from public.user_access a
    join public.locations l on l.id = p_location_id and l.company_id = a.company_id
    join public.companies c on c.id = a.company_id
    where a.user_id = p_operator and a.company_id = member.company_id
      and c.vitalify_id = p_trainer_id
      and (a.role = 'admin' or (a.role = 'worker' and a.location_id = l.id))
  ) then
    raise exception 'Sin acceso a este socio o sucursal' using errcode = '42501';
  end if;

  if exists (select 1 from public.vitalify_renewal_orders where id = p_order_id and client_id = p_client_id) then
    return;
  end if;

  select * into gym_subscription from public.subscriptions
  where client_id = p_client_id order by end_date desc nulls last, id desc limit 1 for update;

  if lower(btrim(member.email)) is distinct from p_email
    or (member.vitalify_client_id is not null and member.vitalify_client_id <> p_vitalify_client_id)
    or member.vitalify_app_paid_until is distinct from p_previous_app_end
    or member.vitalify_billing_synced_at is distinct from p_previous_synced_at
    or gym_subscription.id is distinct from p_subscription_id
    or gym_subscription.end_date::date is distinct from p_previous_gym_end then
    raise exception 'La vigencia o la cuenta cambió. Actualiza el importe antes de cobrar.' using errcode = '40001';
  end if;

  select id into active_shift_id from public.shifts
  where location_id = p_location_id and opened_by = p_operator and closed_at is null
  order by opened_at desc limit 1;

  linked_subscription_id := gym_subscription.id;
  if p_plan_id is not null then
    if gym_subscription.id is null then
      insert into public.subscriptions (client_id, plan_id, location_id, start_date, end_date)
      values (p_client_id, p_plan_id, p_location_id, p_today, p_paid_until)
      returning id into linked_subscription_id;
    else
      update public.subscriptions set plan_id = p_plan_id, location_id = p_location_id, end_date = p_paid_until
      where id = linked_subscription_id;
    end if;
  end if;

  insert into public.payments (subscription_id, amount, payment_method, location_id, shift_id, registered_by, payment_type, payment_date)
  values (linked_subscription_id, p_amount, p_payment_method, p_location_id, active_shift_id, p_operator,
    case when p_plan_id is null then null when gym_subscription.id is null then 'new_subscription' else 'renewal' end, now())
  returning id into new_payment_id;

  insert into public.vitalify_renewal_orders
    (id, client_id, payment_id, location_id, trainer_id, vitalify_client_id, email, paid_until, includes_gym)
  values (p_order_id, p_client_id, new_payment_id, p_location_id, p_trainer_id, p_vitalify_client_id, p_email, p_paid_until, p_plan_id is not null);

  update public.clients set vitalify_client_id = p_vitalify_client_id,
    vitalify_app_paid_until = greatest(vitalify_app_paid_until, p_paid_until::timestamp at time zone 'UTC'),
    vitalify_billing_synced_at = case when p_plan_id is null then null else p_paid_until::timestamp at time zone 'UTC' end
  where id = p_client_id;
end;
$$;

revoke all on function public.record_vitalify_renewal(uuid, uuid, integer, integer, integer, integer, text, numeric, text, date, date, integer, integer, date, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.record_vitalify_renewal(uuid, uuid, integer, integer, integer, integer, text, numeric, text, date, date, integer, integer, date, timestamptz, timestamptz) to service_role;
