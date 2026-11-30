/**
 * =====================================================================
 *  NOVA LEGION — Telegram ↔ Supabase bridge
 * =====================================================================
 *  Двусторонняя синхронизация общего чата клана:
 *    • новые сообщения из группы Telegram → таблица public.messages (source = 'tg')
 *    • новые сообщения с сайта (source = 'web') → группа Telegram
 *
 *  Переменные окружения (см. README.md):
 *    SUPABASE_URL
 *    SUPABASE_SERVICE_ROLE_KEY   (рекомендуется; иначе используется ANON)
 *    SUPABASE_ANON_KEY
 *    TELEGRAM_BOT_TOKEN
 *    TELEGRAM_CHAT_ID            (например -1001234567890)
 * =====================================================================
 */

import { Bot } from 'grammy';
import { createClient } from '@supabase/supabase-js';

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  SUPABASE_ANON_KEY,
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID,
} = process.env;

const SUPABASE_KEY = SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY;

/* ---------------------------------------------------------------------
 * Проверка конфигурации
 * ------------------------------------------------------------------- */
const missing = Object.entries({
  SUPABASE_URL,
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID,
}).filter(([, v]) => !v).map(([k]) => k);

if (!SUPABASE_KEY) missing.push('SUPABASE_SERVICE_ROLE_KEY (или SUPABASE_ANON_KEY)');

if (missing.length) {
  console.error('❌ Не заданы переменные окружения:', missing.join(', '));
  console.error('   Задайте их в .env (формат описан в README.md, раздел 3.2).');
  process.exit(1);
}

const chatId = String(TELEGRAM_CHAT_ID).trim();

/* ---------------------------------------------------------------------
 * Клиенты
 * ------------------------------------------------------------------- */
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const bot = new Bot(TELEGRAM_BOT_TOKEN);

/* ---------------------------------------------------------------------
 * Хелперы
 * ------------------------------------------------------------------- */
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

function displayName(from) {
  if (!from) return 'Гость';
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
  return clean(name || from.username || 'Гость').slice(0, 32) || 'Гость';
}

function isTargetChat(id) {
  return String(id) === chatId;
}

/* ---------------------------------------------------------------------
 * 1. Telegram → Supabase
 * ------------------------------------------------------------------- */
bot.on('message:text', async (ctx) => {
  const msg = ctx.message;

  if (!isTargetChat(ctx.chat.id)) return; // игнорируем другие чаты
  if (ctx.from?.is_bot) return; // защита от петель с ботами
  if (msg.text.startsWith('/')) return; // команды не пересылаем

  const payload = {
    nick: displayName(ctx.from),
    text: msg.text.slice(0, 1000),
    source: 'tg',
  };

  const { error } = await supabase.from('messages').insert(payload);
  if (error) {
    console.error('❌ Не удалось сохранить сообщение из Telegram:', error.message);
  } else {
    console.log(`⬅️  TG → DB  ${payload.nick}: ${payload.text.slice(0, 60)}`);
  }
});

/* ---------------------------------------------------------------------
 * 2. Supabase → Telegram (Realtime INSERT, source = 'web')
 * ------------------------------------------------------------------- */
let channel = null;

function subscribeToWebMessages() {
  channel = supabase
    .channel('tg-bridge-web-messages')
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'messages',
        filter: 'source=eq.web',
      },
      async (payload) => {
        const row = payload.new;
        if (!row || !row.text) return;

        const nick = clean(row.nick || 'Гость').slice(0, 32);
        const text = `🌐 [${nick}]: ${row.text}`;

        try {
          await bot.api.sendMessage(chatId, text, {
            link_preview_options: { is_disabled: true },
          });
          console.log(`➡️  DB → TG  ${nick}: ${row.text.slice(0, 60)}`);
        } catch (err) {
          console.error('❌ Не удалось отправить сообщение в Telegram:', err.description || err.message);
        }
      }
    )
    .subscribe((status) => {
      console.log(`🔌 Realtime: ${status}`);
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn('⚠️  Realtime недоступен. Проверьте, что для public.messages включён Realtime.');
      }
    });
}

/* ---------------------------------------------------------------------
 * Запуск / остановка
 * ------------------------------------------------------------------- */
async function main() {
  console.log('🚀 Запуск моста NOVA LEGION…');

  subscribeToWebMessages();

  bot.catch((err) => {
    console.error('❌ Ошибка бота:', err.error?.message || err.message);
  });

  await bot.start({
    drop_pending_updates: true,
    onStart: (me) => console.log(`✅ Бот @${me.username} запущен. Чат: ${chatId}`),
  });
}

async function shutdown(signal) {
  console.log(`\n👋 ${signal}: останавливаемся…`);
  try {
    if (channel) await supabase.removeChannel(channel);
    await bot.stop();
  } catch (err) {
    console.error(err);
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((err) => {
  console.error('❌ Критическая ошибка:', err);
  process.exit(1);
});
