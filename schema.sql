-- =====================================================================
--  Valhalla — схема базы данных для Supabase
--  Выполните этот файл целиком в Supabase → SQL Editor → New query.
--  Скрипт идемпотентен: повторный запуск не ломает существующие данные.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 0. ОДНОРАЗОВАЯ ОЧИСТКА УСТАРЕВШЕЙ СХЕМЫ
-- Если в проекте остались таблицы предыдущей версии портала
-- (members.nickname, messages.username, promocodes.is_active),
-- они удаляются один раз, чтобы ниже создать актуальные.
-- После пересоздания условие не срабатывает — блок безвреден.
-- ВНИМАНИЕ: данные таблиц старого формата будут потеряны.
-- ---------------------------------------------------------------------

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'members'
      and column_name = 'nickname'
  ) then
    drop table if exists public.messages   cascade;
    drop table if exists public.members    cascade;
    drop table if exists public.cw_roster  cascade;
    drop table if exists public.promocodes cascade;
    drop table if exists public.events     cascade;
    drop table if exists public.guides     cascade;
    drop table if exists public.rules      cascade;
    raise notice 'Valhalla: устаревшие таблицы удалены.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. ТАБЛИЦЫ
-- ---------------------------------------------------------------------

-- Состав клана
create table if not exists public.members (
  id          uuid primary key default gen_random_uuid(),
  nick        text        not null,
  game_id     text,
  role        text        not null default 'Участник'
                          check (role in ('Глава', 'Лидер', 'Старейшина', 'Офицер', 'Участник', 'Разраб')),
  password_hash text,
  power       bigint      default 0,
  level       int         default 1,
  created_at  timestamptz not null default now()
);

-- Миграция ролей (1.0.5): разрешаем «Лидер», «Старейшина» и «Разраб».
-- Выполните этот блок в SQL Editor Supabase, если таблица members создана раньше.
alter table public.members drop constraint if exists members_role_check;
alter table public.members
  add constraint members_role_check
  check (role in ('Глава', 'Лидер', 'Старейшина', 'Офицер', 'Участник', 'Разраб'));

-- Миграция 1.0.6: личный пароль игрока (SHA-256 в hex, задаётся при первом входе).
alter table public.members add column if not exists password_hash text;

-- Миграция 1.0.8: медиа в чате (картинки и голосовые из Storage).
alter table public.messages add column if not exists media_url  text;
-- media_url хранит одну ссылку на файл или JSON-массив ссылок (пачка фото в одном сообщении).
alter table public.messages add column if not exists media_type text;
-- Ответ на конкретное сообщение (цитата в стиле ВК)
alter table public.messages add column if not exists reply_to_id   text;
alter table public.messages add column if not exists reply_to_nick text;
alter table public.messages add column if not exists reply_to_text text;
alter table public.messages alter column text drop not null;
alter table public.messages alter column text set default '';
alter table public.messages drop constraint if exists messages_text_check;
alter table public.messages add constraint messages_text_check
  check (char_length(coalesce(text, '')) <= 1000);
alter table public.messages drop constraint if exists messages_media_type_check;
alter table public.messages add constraint messages_media_type_check
  check (media_type is null or media_type in ('image', 'audio'));

-- Состав на клановые войны: main = основа, reserve = замена/резерв
create table if not exists public.cw_roster (
  id           uuid primary key default gen_random_uuid(),
  member_nick  text        not null,
  game_id      text,
  group_type   text        not null default 'main'
                           check (group_type in ('main', 'reserve')),
  position     int         not null default 1,
  task         text,
  created_at   timestamptz not null default now()
);

-- Промокоды
create table if not exists public.promocodes (
  id          uuid primary key default gen_random_uuid(),
  code        text        not null,
  reward      text        not null default '',
  status      text        not null default 'active'
                          check (status in ('active', 'expired')),
  expires_at  timestamptz,
  created_at  timestamptz not null default now()
);

-- Расписание ивентов
create table if not exists public.events (
  id          uuid primary key default gen_random_uuid(),
  title       text        not null,
  description text,
  starts_at   timestamptz not null,
  location    text,
  created_at  timestamptz not null default now()
);

-- Гайды
create table if not exists public.guides (
  id          uuid primary key default gen_random_uuid(),
  title       text        not null,
  category    text        not null default 'Общее',
  content     text        not null default '',
  created_at  timestamptz not null default now()
);

-- Устав клана
create table if not exists public.rules (
  id           uuid primary key default gen_random_uuid(),
  section      text        not null default 'Общее',
  title        text        not null,
  content      text        not null default '',
  order_index  int         not null default 0,
  created_at   timestamptz not null default now()
);

-- Общий чат (текст может быть пустым, если приложено медиа)
create table if not exists public.messages (
  id          uuid primary key default gen_random_uuid(),
  nick        text        not null,
  text        text        not null default '' check (char_length(text) <= 1000),
  source      text        not null default 'web'
                          check (source in ('web', 'tg')),
  media_url     text,
  media_type    text        check (media_type is null or media_type in ('image', 'audio')),
  reply_to_id   text,
  reply_to_nick text,
  reply_to_text text,
  created_at    timestamptz not null default now()
);

-- Наказания: warn = варн, mute = мут чата, ban = блок доступа к порталу
-- expires_at = null означает бессрочное наказание
create table if not exists public.punishments (
  id           uuid primary key default gen_random_uuid(),
  target_nick  text        not null,
  type         text        not null check (type in ('warn', 'mute', 'ban')),
  reason       text,
  expires_at   timestamptz,
  issued_by    text,
  created_at   timestamptz not null default now()
);

-- Настройки портала: key/value (сейчас — только auth_epoch).
create table if not exists public.app_settings (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

-- Эпоха авторизации: увеличивается кнопкой «Разлогинить всех игроков».
insert into public.app_settings (key, value)
values ('auth_epoch', '2')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- 2. ИНДЕКСЫ
-- ---------------------------------------------------------------------

create index if not exists members_power_idx      on public.members (power desc);
create index if not exists cw_roster_group_idx    on public.cw_roster (group_type, position);
create index if not exists promocodes_status_idx  on public.promocodes (status);
create index if not exists events_starts_idx      on public.events (starts_at);
create index if not exists messages_created_idx   on public.messages (created_at desc);
create index if not exists punishments_target_idx on public.punishments (lower(target_nick));

-- ---------------------------------------------------------------------
-- 3. RLS
--    Публичное чтение для всех таблиц.
--    Запись в чат — для всех (сайт + бот).
--    Запись в админ-таблицы — для anon: ДЕМО-режим.
--    В продакшене замените политики записи на проверку auth.uid()
--    или используйте service_role ключ только на сервере.
-- ---------------------------------------------------------------------

alter table public.members    enable row level security;
alter table public.cw_roster  enable row level security;
alter table public.promocodes enable row level security;
alter table public.events     enable row level security;
alter table public.guides     enable row level security;
alter table public.rules      enable row level security;
alter table public.messages   enable row level security;
alter table public.punishments enable row level security;
alter table public.app_settings enable row level security;

-- Чтение
drop policy if exists "public read members"    on public.members;
drop policy if exists "public read cw_roster"  on public.cw_roster;
drop policy if exists "public read promocodes" on public.promocodes;
drop policy if exists "public read events"     on public.events;
drop policy if exists "public read guides"     on public.guides;
drop policy if exists "public read rules"      on public.rules;
drop policy if exists "public read messages"   on public.messages;
drop policy if exists "public read punishments" on public.punishments;

create policy "public read members"    on public.members    for select using (true);
create policy "public read cw_roster"  on public.cw_roster  for select using (true);
create policy "public read promocodes" on public.promocodes for select using (true);
create policy "public read events"     on public.events     for select using (true);
create policy "public read guides"     on public.guides     for select using (true);
create policy "public read rules"      on public.rules      for select using (true);
create policy "public read messages"   on public.messages   for select using (true);
create policy "public read punishments" on public.punishments for select using (true);

-- Настройки портала: читают все, сбрасывает эпоху Разраб из админки.
drop policy if exists "public read app_settings"  on public.app_settings;
drop policy if exists "public write app_settings" on public.app_settings;
create policy "public read app_settings"  on public.app_settings for select using (true);
create policy "public write app_settings" on public.app_settings for all using (true) with check (true);

-- Запись в чат (сайт и Telegram-бот)
drop policy if exists "public insert messages" on public.messages;
create policy "public insert messages" on public.messages
  for insert with check (
    source in ('web', 'tg')
    and char_length(coalesce(text, '')) <= 1000
    and (char_length(coalesce(text, '')) > 0 or media_url is not null)
  );

-- Удаление сообщений: кнопка «Очистить чат» и удаление сообщения модератором.
-- Без политики DELETE PostgREST отвечает 200 и удаляет 0 строк, а чат
-- после перезагрузки снова появляется.
drop policy if exists "public delete messages" on public.messages;
create policy "public delete messages" on public.messages for delete using (true);

-- Админ-запись (демо). Для продакшена ограничьте доступ.
drop policy if exists "demo write members"    on public.members;
drop policy if exists "demo write cw_roster"  on public.cw_roster;
drop policy if exists "demo write promocodes" on public.promocodes;
drop policy if exists "demo write events"     on public.events;
drop policy if exists "demo write guides"     on public.guides;
drop policy if exists "demo write rules"      on public.rules;
drop policy if exists "demo write punishments" on public.punishments;

create policy "demo write members"    on public.members    for all using (true) with check (true);
create policy "demo write cw_roster"  on public.cw_roster  for all using (true) with check (true);
create policy "demo write promocodes" on public.promocodes for all using (true) with check (true);
create policy "demo write events"     on public.events     for all using (true) with check (true);
create policy "demo write guides"     on public.guides     for all using (true) with check (true);
create policy "demo write rules"      on public.rules      for all using (true) with check (true);
create policy "demo write punishments" on public.punishments for all using (true) with check (true);

-- Авто-очистка медиа в приложении обнуляет media_url у старых сообщений,
-- поэтому нужна политика UPDATE (иначе PostgREST молча обновит 0 строк).
drop policy if exists "public update messages" on public.messages;
create policy "public update messages" on public.messages for update using (true) with check (true);

-- ---------------------------------------------------------------------
-- 3.5 STORAGE: бакет chat-media
-- Чтение публичное, загрузка и удаление — anon-ключом из портала.
-- Без политики DELETE файлы не удалятся (кнопки удаления/очистки чата).
-- ---------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('chat-media', 'chat-media', true)
on conflict (id) do update set public = true;

drop policy if exists "chat-media read"   on storage.objects;
drop policy if exists "chat-media insert" on storage.objects;
drop policy if exists "chat-media delete" on storage.objects;

create policy "chat-media read" on storage.objects
  for select using (bucket_id = 'chat-media');
create policy "chat-media insert" on storage.objects
  for insert with check (bucket_id = 'chat-media');
create policy "chat-media delete" on storage.objects
  for delete using (bucket_id = 'chat-media');

-- ---------------------------------------------------------------------
-- 4. ГРАНТЫ
-- Supabase обычно выдаёт их сам, но если таблицы созданы в обход
-- стандартного шаблона (или права отозваны), REST API отвечает
-- "permission denied for table ..." (код 42501). Блок возвращает доступы.
-- ---------------------------------------------------------------------

grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public
  to anon, authenticated, service_role;
grant usage, select on all sequences in schema public
  to anon, authenticated, service_role;
alter default privileges in schema public
  grant select, insert, update, delete on tables to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. REALTIME для messages
-- ---------------------------------------------------------------------

alter table public.messages replica identity full;
alter table public.punishments replica identity full;
alter table public.app_settings replica identity full;

do $$
begin
  alter publication supabase_realtime add table public.messages;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.punishments;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.app_settings;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;

-- ---------------------------------------------------------------------
-- 6. ДЕМО-ДАННЫЕ (только если таблица пуста)
-- ---------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from public.members) then
    insert into public.members (nick, game_id, role, power, level) values
      ('Vortex',  '7420193', 'Глава',    1284000, 62),
      ('Kira',    '7104552', 'Офицер',   1156000, 59),
      ('Ragnar',  '7390011', 'Офицер',   1102300, 58),
      ('Nyx',     '7821340', 'Участник',  964200, 55),
      ('Ghost',   '7551290', 'Участник',  918700, 54),
      ('Lumen',   '7668021', 'Участник',  884500, 52),
      ('Sable',   '7701993', 'Участник',  821000, 50),
      ('Orion',   '7912884', 'Участник',  790300, 49);
  end if;
end $$;

do $$
begin
  if not exists (select 1 from public.cw_roster) then
    insert into public.cw_roster (member_nick, game_id, group_type, position, task) values
      ('Vortex', '7420193', 'main',    1, 'Левый фланг, инициация'),
      ('Kira',   '7104552', 'main',    2, 'Поддержка / хилы'),
      ('Ragnar', '7390011', 'main',    3, 'Танк, держит центр'),
      ('Nyx',    '7821340', 'main',    4, 'Правый фланг, урон'),
      ('Ghost',  '7551290', 'reserve', 1, 'Замена танка'),
      ('Lumen',  '7668021', 'reserve', 2, 'Замена ДД'),
      ('Sable',  '7701993', 'reserve', 3, 'Резерв');
  end if;
end $$;

do $$
begin
  if not exists (select 1 from public.promocodes) then
    insert into public.promocodes (code, reward, status, expires_at) values
      ('NOVA2026',   '1 500 алмазов + 10 билетов', 'active',  now() + interval '72 hours'),
      ('LEGIONGOLD', 'Сундук легенды ×2',           'active',  now() + interval '30 hours'),
      ('WEEKENDX2',  'x2 опыт на 24 часа',         'expired', now() - interval '10 hours');
  end if;
end $$;

do $$
begin
  if not exists (select 1 from public.events) then
    insert into public.events (title, description, starts_at, location) values
      ('Клановые войны vs PHANTOM', 'Сбор за 20 минут до старта в чате. Основа по расписанию клановых войн.', now() + interval '5 hours 30 minutes', 'Арена кланов'),
      ('Мировой босс',         'Общий заход в 20:00, не забываем баффы.',                    now() + interval '28 hours',           'Пустошь'),
      ('Клановая тренировка',  'Разбор тактики и спарринги внутри клана.',                   now() + interval '52 hours',           'Тренировочный зал');
  end if;
end $$;

do $$
begin
  if not exists (select 1 from public.guides) then
    insert into public.guides (title, category, content) values
      ('Как быстро поднять боевую мощь', 'Прокачка',
       E'1. Каждый день закрывайте ежедневки — это ~40% прироста.\n2. Приоритет снаряжения: оружие → аксессуары → броня.\n3. Не тратьте ресурсы на редкие скины до 50 уровня.\n4. Вступайте в клановые данжи минимум 3 раза в день.'),
      ('Тактика на клановых войнах: 5х5', 'Клановые войны',
       E'Основа держит центр, фланги заходят после первой инициации.\nХил не выходит вперёд — держит дистанцию.\nРезерв входит на 40 секунде, если основа потеряла игрока.'),
      ('Где фармить золото без доната', 'Экономика',
       E'Ежедневный босс, арена 5 побед, клановый сундук по средам.\nПродавайте лишние материалы на рынке в часы пик (19:00–22:00).'),
      ('Настройка уведомлений', 'Интерфейс',
       E'Включите push-уведомления о клановых войнах в настройках игры.\nОтключите лишние анимации — экономит батарею в длинных сессиях.');
  end if;
end $$;

do $$
begin
  if not exists (select 1 from public.rules) then
    insert into public.rules (section, title, content, order_index) values
      ('Общее',     'Активность',  'Онлайн минимум 3 дня в неделю. Отсутствие дольше 5 дней — предупредить офицера.', 1),
      ('Общее',     'Уважение',    'Без токсичности, оскорблений и политики в общем чате.',                          2),
      ('Клановые войны', 'Явка',       'Запись на клановые войны закрывается за 3 часа до старта. Не записался — не в основе.', 3),
      ('Клановые войны', 'Дисциплина', 'Выполняем задачу линии. Смена роли — только через офицера.',                            4),
      ('Ресурсы',   'Взносы',      'Минимум 30 000 очков клана в неделю. Неделя без взноса — предупреждение.',        5);
  end if;
end $$;

-- Готово. Таблицы созданы, RLS включён, Realtime для messages активен.
-- Чат намеренно остаётся пустым: сообщения появляются только от игроков.

-- ---------------------------------------------------------------------
-- Миграция 1.7.0: профили игроков, кастомные теги и Dev-лог
-- ---------------------------------------------------------------------

alter table public.members add column if not exists bio        text;
alter table public.members add column if not exists avatar_url  text;
alter table public.members add column if not exists main_class  text;
alter table public.members add column if not exists custom_tag  text;
alter table public.members add column if not exists tag_color   text default '#6366f1';

-- История обновлений портала: заполняется из админки → «Тех.»
create table if not exists public.devlog (
  id         uuid primary key default gen_random_uuid(),
  version    text        not null,
  title      text        not null default '',
  changes    text        not null default '',
  created_at timestamptz not null default now()
);

alter table public.devlog enable row level security;

drop policy if exists "public read devlog"  on public.devlog;
drop policy if exists "public write devlog" on public.devlog;
create policy "public read devlog"  on public.devlog for select using (true);
create policy "public write devlog" on public.devlog for all using (true) with check (true);

-- =====================================================================
-- Миграция 1.8.0: внутренняя валюта, магазин тегов и инвентарь игрока
-- Выполните этот блок в SQL Editor Supabase.
-- =====================================================================

-- Баланс монет. ADD COLUMN ... DEFAULT заполняет 10 000 всем существующим игрокам.
alter table public.members add column if not exists coins bigint not null default 10000;

create table if not exists public.shop_items (
  id         uuid primary key default gen_random_uuid(),
  name       text        not null unique,
  color      text        not null default '#6366f1',
  price      int         not null default 1500 check (price >= 0),
  created_at timestamptz not null default now()
);

create table if not exists public.member_tags (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid        not null references public.members(id) on delete cascade,
  item_id    uuid        not null references public.shop_items(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (member_id, item_id)
);

alter table public.shop_items enable row level security;
alter table public.member_tags enable row level security;

drop policy if exists "public read shop_items"  on public.shop_items;
drop policy if exists "public write shop_items" on public.shop_items;
create policy "public read shop_items"  on public.shop_items for select using (true);
create policy "public write shop_items" on public.shop_items for all using (true) with check (true);

drop policy if exists "public read member_tags"  on public.member_tags;
drop policy if exists "public write member_tags" on public.member_tags;
create policy "public read member_tags"  on public.member_tags for select using (true);
create policy "public write member_tags" on public.member_tags for all using (true) with check (true);

-- Готовая витрина: 8 тегов с ценами 1 000–2 500 монет.
insert into public.shop_items (name, color, price) values
  ('Легенда',     '#f59e0b', 2500),
  ('Валькирия',   '#ec4899', 2300),
  ('Берсерк',     '#ef4444', 2200),
  ('Душа клана',  '#a855f7', 2000),
  ('Фармила',     '#10b981', 1800),
  ('Киберспорт',  '#6366f1', 1700),
  ('Охотник',     '#38bdf8', 1500),
  ('Титан',       '#94a3b8', 1000)
on conflict (name) do nothing;

-- =====================================================================
-- Миграция 1.8.1: интерактивный опрос (видео-кружочки)
-- Выполните этот блок в SQL Editor Supabase.
-- =====================================================================

create table if not exists public.poll_settings (
  id         int primary key default 1 check (id = 1),
  enabled    boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.poll_settings (id, enabled) values (1, true)
on conflict (id) do nothing;

create table if not exists public.poll_votes (
  voter_nick text primary key,
  option_key text not null check (option_key in ('yes', 'no', 'meh')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.poll_settings enable row level security;
alter table public.poll_votes enable row level security;

drop policy if exists "public read poll_settings"  on public.poll_settings;
drop policy if exists "public write poll_settings" on public.poll_settings;
create policy "public read poll_settings"  on public.poll_settings for select using (true);
create policy "public write poll_settings" on public.poll_settings for all using (true) with check (true);

drop policy if exists "public read poll_votes"  on public.poll_votes;
drop policy if exists "public write poll_votes" on public.poll_votes;
create policy "public read poll_votes"  on public.poll_votes for select using (true);
create policy "public write poll_votes" on public.poll_votes for all using (true) with check (true);

-- =====================================================================
-- Миграция 1.8.3: кастомные стикеры в стиле Telegram
-- Выполните этот блок в SQL Editor Supabase.
-- =====================================================================

create table if not exists public.sticker_packs (
  id          uuid primary key default gen_random_uuid(),
  title       text        not null,
  order_index int         not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists public.stickers (
  id          uuid primary key default gen_random_uuid(),
  pack_id     uuid        not null references public.sticker_packs(id) on delete cascade,
  image_url   text        not null,
  order_index int         not null default 0,
  created_at  timestamptz not null default now()
);

create index if not exists stickers_pack_idx on public.stickers (pack_id);

alter table public.sticker_packs enable row level security;
alter table public.stickers enable row level security;

drop policy if exists "public read sticker_packs"  on public.sticker_packs;
drop policy if exists "public write sticker_packs" on public.sticker_packs;
create policy "public read sticker_packs"  on public.sticker_packs for select using (true);
create policy "public write sticker_packs" on public.sticker_packs for all using (true) with check (true);

drop policy if exists "public read stickers"  on public.stickers;
drop policy if exists "public write stickers" on public.stickers;
create policy "public read stickers"  on public.stickers for select using (true);
create policy "public write stickers" on public.stickers for all using (true) with check (true);
