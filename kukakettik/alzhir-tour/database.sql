-- ALZHIR BOOKING SYSTEM: схема для password-only Edge Function
-- Запускайте в Supabase SQL Editor в новом проекте/пустой схеме public.
create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  visit_date date not null,
  start_time time not null,
  visitor_count integer not null check(visitor_count between 1 and 20),
  organization text,
  contact_name text not null,
  phone text not null,
  comment text,
  status text not null default 'pending'
    check(status in ('pending','approved','rejected','cancelled','completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.kuka_orders (
  id uuid primary key default gen_random_uuid(),
  operator_id text not null,
  visit_date date not null,
  start_time time not null,
  visitor_count integer not null check(visitor_count between 1 and 20),
  organization text,
  contact_name text not null,
  phone text not null,
  comment text,
  status text not null default 'pending'
    check(status in ('pending','approved','rejected','cancelled','completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists bookings_visit_date_idx on public.bookings(visit_date);
create index if not exists kuka_orders_operator_date_idx on public.kuka_orders(operator_id,visit_date);
alter table public.bookings enable row level security;
alter table public.kuka_orders enable row level security;
-- Прямой доступ клиентам закрыт. Edge Function обращается к БД с service_role
-- только на сервере после проверки подписанной сессии и роли.
revoke all on public.bookings from anon, authenticated;
revoke all on public.kuka_orders from anon, authenticated;
grant usage on schema public to service_role;
grant all on public.bookings to service_role;
grant all on public.kuka_orders to service_role;
