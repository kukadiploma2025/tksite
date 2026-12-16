ALZHIR BOOKING SYSTEM — комплект сайта

В комплекте:
- ADMIN.html — панель администрации музея (вход только по коду)
- TUR.html — кабинет туроператора KETTIK KUKA (вход только по коду)
- app.js / style.css — интерфейс
- database.sql — таблицы Supabase
- supabase/functions/booking-api/index.ts — серверная проверка кодов и API

ВАЖНО: ZIP — исходный комплект, его нужно настроить и развернуть в Supabase.
Коды не находятся в HTML/JS. Не публикуйте секреты.

1. Откройте config.js и вставьте URL проекта и publishable key.
   URL проекта уже указан; ключ вставьте в строку SUPABASE_KEY.
2. В Supabase → SQL Editor выполните database.sql.
   Если вы уже запускали другой SQL с таблицами profiles/auth.users,
   сначала проверьте схему: эта версия использует отдельную password-only
   авторизацию и поле operator_id типа text. Не запускайте поверх несовместимой схемы.
3. Установите Supabase CLI и выполните вход:
   supabase login
   supabase link --project-ref stvbhaueezavmejrqfyi
4. Задайте серверные секреты (значения кодов вводите только в терминале):
   supabase secrets set ADMIN_ACCESS_CODE=393516 OPERATOR_ACCESS_CODE=335585 SESSION_SECRET="СЛУЧАЙНАЯ_ДЛИННАЯ_СТРОКА_НЕ_МЕНЕЕ_32_СИМВОЛОВ"
   SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY обычно доступны Edge Functions как системные secrets.
   Никогда не добавляйте service_role key в config.js или HTML.
5. Разверните функцию:
   supabase functions deploy booking-api --no-verify-jwt
6. Откройте ADMIN.html или TUR.html через локальный сервер/хостинг.
   Не открывайте страницы через file://, если браузер блокирует запросы.
7. Для публикации положите файлы HTML, JS, CSS и config.js на ваш хостинг.

Ограничения этой стартовой версии:
- Один общий кабинет туроператора с operator_id='kettik-kuka'.
- Пока нет календаря, настройки вместимости нескольких параллельных групп,
  журналирования действий, лимита попыток входа и транзакционной проверки
  свободных мест. Не используйте без дополнительной настройки как готовую
  промышленную систему.
- Для production добавьте rate limiting на login, аудит и проверку вместимости
  на уровне БД/серверной транзакции.
