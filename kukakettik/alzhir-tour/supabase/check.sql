-- ПРОВЕРКА ТЕКУЩЕЙ БАЗЫ. Только читает, ничего не меняет.
-- Supabase → SQL Editor → вставить → Run. Результат: одна таблица.
select 'колонка' as what, table_name as object, column_name || ' : ' || data_type as detail
  from information_schema.columns where table_schema = 'public'
union all
select 'RLS', c.relname, case when c.relrowsecurity then 'включён' else 'ВЫКЛЮЧЕН' end
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
union all
select 'политика', tablename, policyname || ' ' || cmd || ' ' || roles::text
  from pg_policies where schemaname = 'public'
union all
select 'функция', p.proname, pg_get_function_identity_arguments(p.oid)
  from pg_proc p where p.pronamespace = 'public'::regnamespace
union all
select 'триггер', event_object_table, trigger_name
  from information_schema.triggers where trigger_schema = 'public'
union all
select 'число строк', t, (xpath('//c/text()', query_to_xml(format('select count(*) c from public.%I', t), false, true, '')))[1]::text
  from (select tablename as t from pg_tables where schemaname = 'public') s
order by 1, 2, 3;
