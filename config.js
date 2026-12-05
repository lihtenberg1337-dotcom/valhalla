/**
 * ============================================================
 *  Valhalla — конфигурация портала
 * ============================================================
 *  Заполните SUPABASE_URL и SUPABASE_ANON_KEY значениями
 *  из Supabase → Project Settings → API.
 *
 *  anon-ключ публичный и предназначен для браузера.
 *  Никогда не вставляйте сюда service_role ключ!
 * ============================================================
 */
window.CONFIG = {
  // Версия сборки: при изменении обновите также VERSION в инлайн-скрипте index.html
  // и параметры ?v= у style.css / config.js / app.js.
  APP_VERSION: '1.7.4',

  // Ссылка на опрос: кнопка «Опрос» в шапке чата открывает её в новой вкладке.
  // Замените заглушку на ссылку Google-формы, например https://forms.gle/xxxx
  SURVEY_URL: '[ВСТАВЬ_ССЫЛКУ_НА_ГУГЛ_ФОРМУ]',

  // OneSignal (Web Push v16): REST App ID из OneSignal → Settings → Keys & IDs.
  ONESIGNAL_APP_ID: '38acf9f5-316d-49a9-bf7f-e709d4b93a28',

  // Cloudflare Worker, который рассылает фоновые пуши (POST { senderNick, text, url }).
  PUSH_WORKER_URL: 'https://valhalla-push.lihtenberg1337.workers.dev/',

  // Project URL, например https://abcdefgh.supabase.co
  SUPABASE_URL: 'https://cbcjgakdxbrfskncjdpy.supabase.co',

  // Публичный publishable key (sb_publishable_...). Безопасен для браузера.
  SUPABASE_ANON_KEY: 'sb_publishable_aO3akJlODpfb8qHHLcuSqw_B-cVWcIm',

  // Мастер-код, который открывает роль «Разраб» (dev).
  ADMIN_PASSWORD: 'clan2026',

  // Эпоха авторизации: сессии, созданные до её смены, принудительно разлогиниваются.
  AUTH_EPOCH: '2',

  /**
   * Пароль есть только у роли «Разраб» (code ниже).
   * Остальные роли — Офицер / Старейшина / Лидер — выдаются в базе (таблица members)
   * из админ-панели во вкладке «Состав».
   *
   * sections — разделы админки, доступные роли.
   * caps     — особые права: chatmod (удаление сообщений, баны), dev (тех. вкладка).
   */
  ROLES: {
    officer: {
      label: 'Офицер',
      short: 'ОФ',
      sections: ['promocodes', 'events'],
      caps: [],
    },
    elder: {
      label: 'Старейшина',
      short: 'СТ',
      sections: ['promocodes', 'events', 'cw_roster', 'punishments'],
      caps: [],
    },
    leader: {
      label: 'Лидер',
      short: 'ЛД',
      sections: ['promocodes', 'events', 'cw_roster', 'punishments', 'members', 'guides', 'rules'],
      caps: ['chatmod'],
    },
    dev: {
      label: 'Разраб',
      short: 'DEV',
      code: 'dev2026',
      sections: ['promocodes', 'events', 'cw_roster', 'punishments', 'members', 'guides', 'rules', 'dev'],
      caps: ['chatmod', 'dev'],
    },
  },

  // Оформление шапки
  CLAN_NAME: 'Valhalla',
  CLAN_TAG: '#VLH',
};
