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
  APP_VERSION: '1.0.3',

  // Project URL, например https://abcdefgh.supabase.co
  SUPABASE_URL: 'https://cbcjgakdxbrfskncjdpy.supabase.co',

  // Публичный publishable key (sb_publishable_...). Безопасен для браузера.
  SUPABASE_ANON_KEY: 'sb_publishable_aO3akJlODpfb8qHHLcuSqw_B-cVWcIm',

  // Мастер-код, который открывает роль «Разраб» (dev).
  ADMIN_PASSWORD: 'clan2026',

  /**
   * Коды доступа ролей (как в Discord).
   * Введите код в админке — роль сохранится в localStorage и покажется бейджем.
   *
   * sections — разделы админки, доступные роли.
   * caps     — особые права: chatmod (удаление сообщений, баны), dev (тех. вкладка).
   */
  ROLES: {
    officer: {
      label: 'Офицер',
      short: 'ОФ',
      code: 'officer2026',
      sections: ['promocodes', 'events'],
      caps: [],
    },
    elder: {
      label: 'Старейшина',
      short: 'СТ',
      code: 'elder2026',
      sections: ['promocodes', 'events', 'cw_roster', 'punishments'],
      caps: [],
    },
    leader: {
      label: 'Лидер',
      short: 'ЛД',
      code: 'leader2026',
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
