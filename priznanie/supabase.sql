create table public.priznanie (
  id bigint generated always as identity primary key,
  name text not null check (char_length(name) between 1 and 20),
  created_at timestamptz not null default now()
);
alter table public.priznanie enable row level security;

create function public.create_love(p_name text) returns bigint
language sql security definer set search_path = '' as
$$ insert into public.priznanie(name) values (trim(p_name)) returning id $$;

create function public.get_love(p_id bigint) returns text
language sql security definer set search_path = '' as
$$ select name from public.priznanie where id = p_id $$;

grant execute on function public.create_love(text), public.get_love(bigint) to anon;
