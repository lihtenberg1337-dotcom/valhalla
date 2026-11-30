# NOVA LEGION — мобильный портал клана

Мобильное веб-приложение (Mobile First) для игрового клана: главная с таймером ивента и
промокодами, состав и состав на КВ, realtime-чат с Telegram, расписание, гайды, правила и
админ-панель. Данные хранятся в Supabase.

```
index.html      — разметка, CDN (Tailwind, Lucide, supabase-js)
style.css       — тёмная тема, tab bar, чат, модальные окна
app.js          — вся логика: данные, роутер, realtime, админка
config.js       — ключи Supabase, пароль админки, название клана
schema.sql      — таблицы, демо-данные, RLS, Realtime
bot.js          — Telegram ↔ Supabase мост
package.json    — зависимости бота (grammy, @supabase/supabase-js)
```

## 1. Быстрый запуск фронтенда

Открывать файл напрямую (`file://`) не стоит: браузер ограничит Clipboard API и запросы.
Запустите локальный сервер из папки проекта:

```bash
# Python
python -m http.server 5173

# или Node
npx serve .
```

Затем откройте http://localhost:5173

Пока ключи Supabase не заданы, портал работает в **демо-режиме** на встроенных тестовых данных.

## 2. Supabase

1. Создайте проект на https://supabase.com.
2. Откройте **SQL Editor → New query**, вставьте содержимое `schema.sql` и нажмите **Run**.
   Если в проекте остались таблицы предыдущей версии портала, скрипт один раз удалит их
   (см. блок 0 в начале файла) — сначала выгрузите нужные данные, если они важны.
   Скрипт создаст таблицы `messages`, `members`, `cw_roster`, `promocodes`, `events`,
   `guides`, `rules`, добавит демо-данные, RLS-политики и включит Realtime для `messages`.
3. Возьмите ключи: **Project Settings → API**.

### Куда вставить ключи

Откройте `config.js` и замените плейсхолдеры:

```js
window.CONFIG = {
  SUPABASE_URL: 'https://xxxxx.supabase.co',   // ← Project URL
  SUPABASE_ANON_KEY: 'eyJhbGciOi...',           // ← anon / publishable key
  ADMIN_PASSWORD: 'clan2026',                   // ← пароль админ-панели, смените
  CLAN_NAME: 'NOVA LEGION',
  CLAN_TAG: '#NVL',
};
```

> В новых проектах Supabase вместо `anon` и `service_role` выдаёт ключи
> `sb_publishable_...` и `sb_secret_...`. Публичный (`publishable`) идёт в `config.js`,
> секретный (`secret`) — только в `.env` для бота.
>
> `publishable`/`anon` ключ публичный и предназначен для браузера. **Никогда** не вставляйте
> в `config.js` ключ `sb_secret_...`/`service_role` — он даёт полный доступ к базе.

Админ-панель открывается по нажатию на полупрозрачный щит в правом верхнем углу шапки.
Пароль хранится в `config.js`, поэтому это защита «от случайных людей», а не полноценная
аутентификация. Для публичного продакшена замените демо-политики записи в `schema.sql`
на политики с Supabase Auth.

## 3. Telegram-бот

### 3.1 Создание бота

1. В Telegram напишите **@BotFather** → `/newbot` → получите `TELEGRAM_BOT_TOKEN`.
2. `/setprivacy` → выберите бота → **Disable**. Без этого бот не видит обычные сообщения в группе.
3. Добавьте бота в клановую группу и сделайте его участником (лучше — админом, чтобы он мог писать).
4. Узнайте ID группы: добавьте в группу **@RawDataBot** или вызовите
   `https://api.telegram.org/bot<TOKEN>/getUpdates` после любого сообщения.
   ID группы выглядит как `-1001234567890`.

### 3.2 Переменные окружения

Создайте файл `.env` рядом с `bot.js`:

```env
SUPABASE_URL=https://xxxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=sb_secret_...    # Project Settings → API → secret key
SUPABASE_ANON_KEY=eyJhbGciOi...           # запасной вариант, если нет service_role
TELEGRAM_BOT_TOKEN=123456789:AAH...
TELEGRAM_CHAT_ID=-1001234567890
```

`SUPABASE_SERVICE_ROLE_KEY` нужен, чтобы бот мог писать в базу в обход RLS и читать
Realtime-поток. Храните его только на сервере, не в браузере и не в git.

### 3.3 Запуск

```bash
npm install
node --env-file=.env bot.js     # Node 20.6+
# либо задайте переменные окружения вручную:
npm start
```

Что делает бот:

- сообщения из группы → `messages` с `source = 'tg'`;
- новые записи `messages` c `source = 'web'` → в группу в формате `🌐 [Ник]: текст`;
- команды (`/...`), сообщения ботов и чужие чаты игнорируются — петли исключены.

## 4. Проверка синхронизации

1. Отправьте сообщение на сайте — оно должно появиться в группе Telegram.
2. Ответьте в группе — сообщение появится в чате сайта с бейджем `[TG]` без перезагрузки.
3. Если сайт не получает сообщения: **Database → Publications** → проверьте, что
   `messages` включена в `supabase_realtime`.
4. Если бот не видит сообщения группы: включён ли Privacy Mode off и является ли бот участником чата.

## 5. Деплой

Фронтенд — статические файлы: загрузите `index.html`, `style.css`, `app.js`, `config.js`
на любой хостинг статики (Netlify, Vercel, GitHub Pages, Cloudflare Pages).
`bot.js`, `package.json` и `.env` на хостинг статики не нужны — бот запускается отдельно
(сервер, VPS, Railway, Fly.io, Render).
