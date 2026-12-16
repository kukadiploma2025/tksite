-- ALZHIR BOOKING SYSTEM v2. Безопасная миграция: строки не удаляются, таблицы не пересоздаются.
-- Можно запускать повторно. Всё выполняется одной транзакцией: при ошибке не изменится ничего.
begin;

-- 0. Если таблицы уже есть, но устроены иначе — остановиться до любых изменений.
do $$
declare t text; c text; typ text; need text;
begin
  foreach t in array array['bookings','kuka_orders'] loop
    continue when to_regclass('public.'||t) is null;
    foreach c in array array['id:uuid','visit_date:date','start_time:time without time zone','visitor_count:integer',
      'organization:text','contact_name:text','phone:text','comment:text','status:text',
      'created_at:timestamp with time zone','updated_at:timestamp with time zone']
    loop
      need := split_part(c, ':', 2);
      select data_type into typ from information_schema.columns
       where table_schema='public' and table_name=t and column_name=split_part(c, ':', 1);
      if typ is distinct from need then
        raise exception 'Несовместимая таблица %: колонка % должна быть %, а сейчас %. Миграция отменена, пришлите результат check.sql.',
          t, split_part(c, ':', 1), need, coalesce(typ, 'отсутствует');
      end if;
    end loop;
  end loop;
end $$;

-- 1. Основные таблицы (создаются только если их нет)
create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  visit_date date not null,
  start_time time not null,
  visitor_count integer not null check (visitor_count between 1 and 20),
  organization text,
  contact_name text not null,
  phone text not null,
  comment text,
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled','completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.kuka_orders (
  like public.bookings including defaults including constraints including indexes,
  operator_id text
);

-- В существующей базе operator_id имеет тип uuid (связь с auth.users). Колонку не трогаем,
-- только разрешаем оставлять её пустой: вход теперь по коду, оператор хранится в operator_key.
alter table public.kuka_orders add column if not exists operator_id text;
alter table public.kuka_orders alter column operator_id drop not null;
alter table public.kuka_orders add column if not exists operator_key text not null default 'kettik-kuka';
do $$ begin
  if (select data_type from information_schema.columns where table_schema='public'
       and table_name='kuka_orders' and column_name='operator_id') = 'text' then
    update public.kuka_orders set operator_key = operator_id
     where operator_id is not null and operator_key <> operator_id;
  end if;
end $$;

-- 2. Новые таблицы
create table if not exists public.operators (
  id text primary key,
  name text not null,
  code_hash text,               -- null = код берётся из секрета OPERATOR_ACCESS_CODE
  active boolean not null default true,
  created_at timestamptz not null default now()
);
insert into public.operators (id, name) values ('kettik-kuka', 'KETTIK KUKA') on conflict (id) do nothing;

create table if not exists public.app_settings (
  id boolean primary key default true check (id),
  max_groups integer not null default 1 check (max_groups between 1 and 50),
  cancel_hours integer not null default 24 check (cancel_hours between 0 and 720),
  horizon_days integer not null default 180 check (horizon_days between 1 and 730)
);
insert into public.app_settings default values on conflict do nothing;

-- Исключения из расписания: start_time = null — весь день; max_groups = 0 — закрыто.
create table if not exists public.schedule_overrides (
  id bigint generated always as identity primary key,
  visit_date date not null,
  start_time time,
  max_groups integer not null check (max_groups between 0 and 50),
  note text
);
create unique index if not exists schedule_overrides_uq
  on public.schedule_overrides (visit_date, coalesce(start_time, time '00:00'));

create table if not exists public.action_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  actor text not null,
  action text not null,
  booking_id uuid,
  details text
);

create table if not exists public.login_attempts (
  id bigint generated always as identity primary key,
  ip text not null,
  created_at timestamptz not null default now()
);
create index if not exists login_attempts_idx on public.login_attempts (created_at, ip);
create index if not exists bookings_slot_idx on public.bookings (visit_date, start_time);
create index if not exists kuka_orders_slot_idx on public.kuka_orders (visit_date, start_time);

-- 3. Правила расписания
create or replace function public.alzhir_today() returns date
language sql stable as $$ select (now() at time zone 'Asia/Almaty')::date $$;

create or replace function public.alzhir_is_free(d date) returns boolean
language sql immutable as $$
  select extract(dow from d) = 4 and extract(month from d + 7) <> extract(month from d)
$$;

create or replace function public.alzhir_capacity(d date, t time) returns integer
language sql stable set search_path = public as $$
  select case when extract(dow from d) = 1 then 0 else coalesce(
    (select max_groups from schedule_overrides where visit_date = d and start_time = t),
    (select max_groups from schedule_overrides where visit_date = d and start_time is null),
    (select max_groups from app_settings)) end
$$;

-- Сколько групп занимают слот (новые и подтверждённые, из обеих таблиц)
create or replace function public.alzhir_taken(d date, t time, skip uuid default null) returns integer
language sql stable set search_path = public as $$
  select count(*)::int from (
    select id from bookings    where visit_date=d and start_time=t and status in ('pending','approved','completed')
    union all
    select id from kuka_orders where visit_date=d and start_time=t and status in ('pending','approved','completed')
  ) x where id is distinct from skip
$$;

-- 4. Защита на уровне базы: действует при любой записи, даже мимо сайта.
create or replace function public.alzhir_guard() returns trigger
language plpgsql set search_path = public as $$
declare cap int; used int; moved boolean;
begin
  moved := tg_op = 'INSERT' or new.visit_date <> old.visit_date or new.start_time <> old.start_time;
  if tg_op = 'UPDATE' and new.status <> old.status and not (
       (old.status = 'pending'  and new.status in ('approved','rejected','cancelled')) or
       (old.status = 'approved' and new.status in ('completed','cancelled'))) then
    raise exception 'Нельзя изменить статус этой заявки. Обновите список.';
  end if;
  if tg_op = 'UPDATE' and new.status = 'completed' and old.status <> 'completed'
     and (new.visit_date + new.start_time) > (now() at time zone 'Asia/Almaty') then
    raise exception 'Посещение ещё не состоялось';
  end if;
  if new.status not in ('pending','approved') then return new; end if;
  if not moved and new.status = old.status and new.visitor_count = old.visitor_count then return new; end if;

  -- блокировка слота до конца транзакции: параллельные запросы идут по очереди
  perform pg_advisory_xact_lock(hashtext('alzhir:' || new.visit_date || ' ' || new.start_time));

  if extract(dow from new.visit_date) = 1 then raise exception 'Понедельник — выходной день музея'; end if;
  if new.start_time not in ('10:00','11:00','12:00','13:00','14:00','15:00','16:00','17:00') then
    raise exception 'Время посещения: каждый час с 10:00 до 17:00';
  end if;
  if new.visitor_count not between 1 and 20 then raise exception 'В группе от 1 до 20 человек'; end if;
  if (new.visit_date + new.start_time) <= (now() at time zone 'Asia/Almaty') then
    raise exception 'Это время уже прошло';
  end if;
  if moved and new.visit_date > alzhir_today() + (select horizon_days from app_settings) then
    raise exception 'Запись на такую дальнюю дату ещё не открыта';
  end if;
  cap := alzhir_capacity(new.visit_date, new.start_time);
  used := alzhir_taken(new.visit_date, new.start_time, new.id);
  -- при подтверждении считаем только уже подтверждённые, чтобы старые лишние заявки не блокировали друг друга
  if tg_op = 'UPDATE' and new.status = 'approved' and old.status = 'pending' and not moved then
    select count(*) into used from (
      select id from bookings    where visit_date=new.visit_date and start_time=new.start_time and status in ('approved','completed')
      union all
      select id from kuka_orders where visit_date=new.visit_date and start_time=new.start_time and status in ('approved','completed')
    ) x where id <> new.id;
  end if;
  if used >= cap then raise exception 'На это время свободных мест нет'; end if;
  return new;
end $$;

drop trigger if exists alzhir_guard on public.bookings;
create trigger alzhir_guard before insert or update on public.bookings
  for each row execute function public.alzhir_guard();
drop trigger if exists alzhir_guard on public.kuka_orders;
create trigger alzhir_guard before insert or update on public.kuka_orders
  for each row execute function public.alzhir_guard();

-- 5. Операции (вызываются только сервером)
create or replace function public.alzhir_login_allowed(p_ip text) returns boolean
language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('alzhir:login'));
  delete from login_attempts where created_at < now() - interval '1 day';  -- только служебные записи
  if (select count(*) from login_attempts where ip = p_ip and created_at > now() - interval '15 minutes') >= 5
     or (select count(*) from login_attempts where created_at > now() - interval '1 hour') >= 100 then
    return false;
  end if;
  insert into login_attempts (ip) values (p_ip);
  return true;
end $$;

create or replace function public.alzhir_create(p_role text, p_operator text, d jsonb) returns uuid
language plpgsql set search_path = public as $$
declare v_id uuid := gen_random_uuid(); v_date date; v_time time; v_n int;
  v_name text := btrim(coalesce(d->>'contact_name','')); v_phone text := btrim(coalesce(d->>'phone',''));
  v_org text := nullif(btrim(coalesce(d->>'organization','')),''); v_comment text := nullif(btrim(coalesce(d->>'comment','')),'');
begin
  begin
    v_date := (d->>'visit_date')::date; v_time := (d->>'start_time')::time; v_n := (d->>'visitor_count')::int;
  exception when others then raise exception 'Проверьте дату, время и количество посетителей';
  end;
  if v_date is null or v_time is null or v_n is null then raise exception 'Укажите дату, время и количество посетителей'; end if;
  if length(v_name) not between 2 and 120 then raise exception 'Укажите контактное лицо'; end if;
  if length(regexp_replace(v_phone, '\D', '', 'g')) not between 10 and 15 or length(v_phone) > 30 then
    raise exception 'Укажите телефон полностью';
  end if;
  if length(coalesce(v_org,'')) > 200 or length(coalesce(v_comment,'')) > 1000 then raise exception 'Слишком длинный текст'; end if;

  -- одинаковые отправки выстраиваются в очередь, чтобы не было дублей
  perform pg_advisory_xact_lock(hashtext('alzhir:' || v_date || ' ' || v_time));
  if exists (select 1 from (
       select visit_date, start_time, phone, status from bookings
       union all select visit_date, start_time, phone, status from kuka_orders) x
     where visit_date=v_date and start_time=v_time and status in ('pending','approved')
       and regexp_replace(phone,'\D','','g') = regexp_replace(v_phone,'\D','','g')) then
    raise exception 'Заявка с этим телефоном на это время уже есть';
  end if;

  if p_role = 'operator' then
    insert into kuka_orders (id, operator_key, visit_date, start_time, visitor_count, organization, contact_name, phone, comment, status, created_at, updated_at)
    values (v_id, p_operator, v_date, v_time, v_n, v_org, v_name, v_phone, v_comment, 'pending', now(), now());
  else
    insert into bookings (id, visit_date, start_time, visitor_count, organization, contact_name, phone, comment, status, created_at, updated_at)
    values (v_id, v_date, v_time, v_n, v_org, v_name, v_phone, v_comment, 'pending', now(), now());
  end if;
  insert into action_log (actor, action, booking_id, details)
  values (case when p_role='operator' then p_operator else 'admin' end, 'Создана заявка', v_id,
          to_char(v_date,'DD.MM.YYYY') || ' ' || to_char(v_time,'HH24:MI') || ', ' || v_n || ' чел.');
  return v_id;
end $$;

-- Смена статуса. Администратор — любые разрешённые переходы, туроператор — только отмена своей заявки.
create or replace function public.alzhir_set_status(p_role text, p_operator text, p_table text, p_id uuid, p_status text) returns void
language plpgsql set search_path = public as $$
declare r record; hrs int;
begin
  if p_table = 'bookings' then
    select visit_date, start_time, status into r from bookings where id = p_id for update;
  elsif p_table = 'kuka_orders' then
    select visit_date, start_time, status into r from kuka_orders
     where id = p_id and (p_role = 'admin' or operator_key = p_operator) for update;
  else raise exception 'Недопустимое действие';
  end if;
  if not found then raise exception 'Заявка не найдена'; end if;
  if r.status = p_status then raise exception 'Нельзя изменить статус этой заявки. Обновите список.'; end if;
  if p_role <> 'admin' then
    if p_table <> 'kuka_orders' or p_status <> 'cancelled' then raise exception 'Недостаточно прав'; end if;
    select cancel_hours into hrs from app_settings;
    if (r.visit_date + r.start_time) - make_interval(hours => hrs) <= (now() at time zone 'Asia/Almaty') then
      raise exception 'Отменить можно не позднее чем за % ч. до посещения', hrs;
    end if;
  end if;
  if p_table = 'bookings' then
    update bookings set status = p_status, updated_at = now() where id = p_id;
  else
    update kuka_orders set status = p_status, updated_at = now() where id = p_id;
  end if;
  insert into action_log (actor, action, booking_id, details)
  values (case when p_role='operator' then p_operator else 'admin' end, 'Статус изменён', p_id, r.status || ' → ' || p_status);
end $$;

create or replace function public.alzhir_comment(p_role text, p_operator text, p_table text, p_id uuid, p_text text) returns void
language plpgsql set search_path = public as $$
declare line text; n int;
begin
  p_text := btrim(coalesce(p_text,''));
  if length(p_text) not between 1 and 500 then raise exception 'Комментарий: от 1 до 500 символов'; end if;
  line := to_char(now() at time zone 'Asia/Almaty','DD.MM HH24:MI') || ' '
          || case when p_role='admin' then 'Музей' else 'Туроператор' end || ': ' || p_text;
  if p_table = 'kuka_orders' then
    update kuka_orders set comment = concat_ws(E'\n', comment, line), updated_at = now()
     where id = p_id and (p_role='admin' or operator_key = p_operator) and length(coalesce(comment,'')) < 4000;
  elsif p_table = 'bookings' and p_role = 'admin' then
    update bookings set comment = concat_ws(E'\n', comment, line), updated_at = now()
     where id = p_id and length(coalesce(comment,'')) < 4000;
  else raise exception 'Недостаточно прав';
  end if;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Заявка не найдена или переписка слишком длинная'; end if;
  insert into action_log (actor, action, booking_id, details)
  values (case when p_role='operator' then p_operator else 'admin' end, 'Комментарий', p_id, p_text);
end $$;

-- Календарь месяца: по каждому слоту вместимость и занятость
create or replace function public.alzhir_calendar(p_month date) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_agg(jsonb_build_object(
    'date', d, 'free', alzhir_is_free(d), 'monday', extract(dow from d) = 1,
    'slots', (select jsonb_agg(jsonb_build_object(
        'time', to_char(t,'HH24:MI'), 'capacity', alzhir_capacity(d,t), 'taken', alzhir_taken(d,t),
        'open', (d + t) > (now() at time zone 'Asia/Almaty') and d <= alzhir_today() + (select horizon_days from app_settings)
      ) order by t)
      from (select make_time(h,0,0) t from generate_series(10,17) h) s)
  ) order by d)
  from (select g::date d from generate_series(
          date_trunc('month', p_month::timestamp),
          date_trunc('month', p_month::timestamp) + interval '1 month - 1 day', interval '1 day') g) days
$$;

-- Данные для кабинетов (коды и их хеши наружу не отдаются)
create or replace function public.alzhir_data(p_role text, p_operator text) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'settings', (select to_jsonb(s) - 'id' from app_settings s),
    'today', alzhir_today(),
    'kuka_orders', coalesce((select jsonb_agg(to_jsonb(k) - 'operator_id' order by visit_date, start_time)
        from kuka_orders k where p_role = 'admin' or operator_key = p_operator), '[]'::jsonb))
  || case when p_role = 'admin' then jsonb_build_object(
    'bookings', coalesce((select jsonb_agg(to_jsonb(b) order by visit_date, start_time) from bookings b), '[]'::jsonb),
    'overrides', coalesce((select jsonb_agg(to_jsonb(o) order by visit_date, start_time nulls first)
        from schedule_overrides o where visit_date >= alzhir_today()), '[]'::jsonb),
    'operators', (select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'active', active,
        'has_code', code_hash is not null) order by created_at, id) from operators),
    'log', coalesce((select jsonb_agg(to_jsonb(l) order by id desc)
        from (select * from action_log order by id desc limit 200) l), '[]'::jsonb))
  else '{}'::jsonb end
$$;

create or replace function public.alzhir_login_ok(p_ip text) returns void
language sql set search_path = public as $$ delete from login_attempts where ip = p_ip $$;

create or replace function public.alzhir_find_operator(p_hash text) returns text
language sql stable set search_path = public as $$
  select id from operators where active and code_hash = p_hash limit 1
$$;

-- with_default: можно ли ещё войти по коду из секрета OPERATOR_ACCESS_CODE
create or replace function public.alzhir_operator_state(p_id text) returns jsonb
language sql stable set search_path = public as $$
  select coalesce((select jsonb_build_object('active', active, 'with_default', active and code_hash is null, 'name', name)
    from operators where id = p_id), '{"active":false,"with_default":false}'::jsonb)
$$;

create or replace function public.alzhir_save_settings(p_max_groups int, p_cancel_hours int, p_horizon_days int) returns void
language plpgsql set search_path = public as $$
begin
  if p_max_groups is null or p_max_groups not between 1 and 50 or p_cancel_hours is null or p_cancel_hours not between 0 and 720
     or p_horizon_days is null or p_horizon_days not between 1 and 730 then raise exception 'Проверьте значения настроек'; end if;
  update app_settings set max_groups = p_max_groups, cancel_hours = p_cancel_hours, horizon_days = p_horizon_days where id;
  insert into action_log (actor, action, details)
  values ('admin', 'Настройки изменены', format('групп на время: %s; отмена за %s ч.; запись на %s дн.', p_max_groups, p_cancel_hours, p_horizon_days));
end $$;

-- p_groups = null — убрать исключение
create or replace function public.alzhir_save_override(p_date date, p_time time, p_groups int, p_note text) returns void
language plpgsql set search_path = public as $$
begin
  if p_date is null then raise exception 'Укажите дату'; end if;
  if p_groups is not null and p_groups not between 0 and 50 then raise exception 'Групп: от 0 до 50'; end if;
  delete from schedule_overrides where visit_date = p_date and start_time is not distinct from p_time;
  if p_groups is not null then
    insert into schedule_overrides (visit_date, start_time, max_groups, note) values (p_date, p_time, p_groups, left(p_note, 200));
  end if;
  insert into action_log (actor, action, details)
  values ('admin', 'Расписание изменено', to_char(p_date,'DD.MM.YYYY') || ' ' || coalesce(to_char(p_time,'HH24:MI'), 'весь день')
    || ': ' || coalesce(p_groups::text || ' групп', 'обычный режим'));
end $$;

-- p_id = null — новый туроператор; p_hash = null — код не менять
create or replace function public.alzhir_save_operator(p_id text, p_name text, p_hash text, p_active boolean) returns void
language plpgsql set search_path = public as $$
begin
  p_name := btrim(coalesce(p_name,''));
  if length(p_name) not between 2 and 100 then raise exception 'Укажите название туроператора'; end if;
  if p_hash is not null and exists (select 1 from operators where code_hash = p_hash and id is distinct from p_id) then
    raise exception 'Этот код уже занят, придумайте другой';
  end if;
  if p_id is null then
    if p_hash is null then raise exception 'Задайте код входа'; end if;
    insert into operators (id, name, code_hash) values ('op-' || substr(gen_random_uuid()::text, 1, 8), p_name, p_hash);
  else
    update operators set name = p_name, code_hash = coalesce(p_hash, code_hash), active = coalesce(p_active, active) where id = p_id;
    if not found then raise exception 'Туроператор не найден'; end if;
  end if;
  insert into action_log (actor, action, details) values ('admin', 'Туроператор сохранён', p_name
    || case when p_active is false then ' (отключён)' else '' end);
end $$;

-- 6. Доступ: из браузера к таблицам и функциям напрямую нельзя ничего.
do $$
declare t text; f regprocedure;
begin
  foreach t in array array['bookings','kuka_orders','operators','app_settings','schedule_overrides','action_log','login_attempts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
  for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname like 'alzhir\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
grant usage on schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

notify pgrst, 'reload schema';
commit;
