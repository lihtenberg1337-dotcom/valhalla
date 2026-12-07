/**
 * ============================================================
 *  Valhalla — app.js
 *  Vanilla JS портал клана: 4 вкладки, realtime-чат,
 *  админ-панель по паролю из config.js.
 * ============================================================
 */
(() => {
  'use strict';

  /* ============================================================
   * 0. Конфиг и клиент Supabase
   * ============================================================ */
  const CFG = window.CONFIG || {};
  const hasCreds =
    typeof CFG.SUPABASE_URL === 'string' &&
    CFG.SUPABASE_URL.startsWith('https://') &&
    !CFG.SUPABASE_URL.includes('YOUR-PROJECT') &&
    typeof CFG.SUPABASE_ANON_KEY === 'string' &&
    CFG.SUPABASE_ANON_KEY.length > 20 &&
    !CFG.SUPABASE_ANON_KEY.includes('YOUR-');

  const DEMO = !hasCreds || !window.supabase;

  const sb = DEMO
    ? null
    : window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);

  const TABLES = ['messages', 'members', 'cw_roster', 'promocodes', 'events', 'guides', 'rules', 'punishments', 'devlog'];

  const state = {
    tab: 'home',
    clanTab: 'members',
    chat: 'general',
    chatMode: localStorage.getItem('nl_chat_mode') === 'cam' ? 'cam' : 'mic',
    search: '',
    guideCat: 'all',
    nick: (localStorage.getItem('nl_nick') || '').trim(),
    authed:
      localStorage.getItem('nl_access') === '1' &&
      !!(localStorage.getItem('nl_nick') || '').trim(),
    role: localStorage.getItem('nl_role') || '',
    messages: [],
    punishments: [],
    members: [],
    shopItems: [],
    memberTags: [],
    coinsReady: false,
    stickerPacks: [],
    stickers: [],
    stickerPack: 'recent',
    emojiTab: 'emoji',
    cw: [],
    promos: [],
    events: [],
    guides: [],
    rules: [],
    devlog: [],
    nextEventTs: 0,
    ticker: null,
    channel: null,
    epochChannel: null,
    pendingImages: [],
    replyTo: null,
    mentionStart: -1,
    mentionCaret: -1,
    mentionActive: 0,
    adminOpen: false,
    adminSection: 'promocodes',
    loading: true,
    dbError: '',
    unread: 0,
    onlineNicks: new Set(),
    presenceChannel: null,
    onlineTimer: 0,
    notifTimer: null,
  };

  // Отложенное нативное приглашение установки PWA (Android / Chrome).
  let installPrompt = null;

  /* ============================================================
   * 1. Утилиты
   * ============================================================ */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  const plural = (n, one, few, many) => {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  };

  /* ---------- Упоминания в тексте сообщений ---------- */
  const MENTION_ROLES = ['Все', 'Лидер', 'Старейшина', 'Офицер'];

  function mentionTokens(text) {
    const out = [];
    const re = /@([A-Za-zА-Яа-яЁё0-9_-]+)/g;
    let m;
    while ((m = re.exec(String(text || '')))) out.push(m[1]);
    return out;
  }

  // В сообщении упомянут я, моя роль или весь клан — пузырь подсвечиваем.
  function isImportantMention(text) {
    const tokens = mentionTokens(text).map((t) => t.toLowerCase());
    if (!tokens.length) return false;
    const mine = String(state.nick || '').trim().toLowerCase();
    const role = myRole();
    const roleLabel = role ? String(role.label || '').toLowerCase() : '';
    return tokens.some((t) => t === 'все' || (mine && t === mine) || (roleLabel && t === roleLabel));
  }

  function highlightMentions(text) {
    return esc(text).replace(/@([A-Za-zА-Яа-яЁё0-9_-]+)/g, '<span class="mention">@$1</span>');
  }

  const timeHM = (iso) => {
    const d = new Date(iso);
    return isNaN(d) ? '--:--' : d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  };

  const dateShort = (iso) => {
    const d = new Date(iso);
    return isNaN(d) ? '—' : d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' });
  };

  const dateFull = (iso) => {
    const d = new Date(iso);
    return isNaN(d)
      ? '—'
      : d.toLocaleDateString('ru-RU', { weekday: 'short', day: '2-digit', month: 'long' });
  };

  const nums = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  const fmtNum = (v) => nums(v).toLocaleString('ru-RU');

  // SHA-256 (hex) личного пароля игрока — нативный Web Crypto.
  async function hashPassword(password) {
    const bytes = new TextEncoder().encode(String(password));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  /* ---------- Эпоха авторизации ---------- */
  const AUTH_EPOCH_KEY = 'nl_auth_epoch';

  function epochNum(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function epochBase() {
    return epochNum(CFG.AUTH_EPOCH) || 1;
  }

  /**
   * Сессии до введения паролей (и после смены эпохи) недействительны:
   * выкидываем на #gate и фиксируем актуальную эпоху в localStorage.
   */
  function guardAuthEpoch() {
    const local = epochNum(localStorage.getItem(AUTH_EPOCH_KEY));
    if (local && local >= epochBase()) return false;
    resetSession();
    localStorage.setItem(AUTH_EPOCH_KEY, String(epochBase()));
    return true;
  }

  async function syncAuthEpoch({ kick = true } = {}) {
    if (DEMO || !sb) return;
    let remote = 0;
    try {
      const { data, error } = await sb
        .from('app_settings')
        .select('value')
        .eq('key', 'auth_epoch')
        .limit(1);
      if (error) {
        console.warn('[auth epoch]', error.message);
        return;
      }
      remote = epochNum(data && data[0] && data[0].value);
    } catch (e) {
      console.warn('[auth epoch]', e);
      return;
    }
    if (!remote) return;
    const local = epochNum(localStorage.getItem(AUTH_EPOCH_KEY));
    if (remote <= local) return;
    if (!kick || !state.authed) {
      localStorage.setItem(AUTH_EPOCH_KEY, String(remote));
      return;
    }
    forceLogoutByEpoch(remote);
  }

  function forceLogoutByEpoch(remote) {
    localStorage.setItem(AUTH_EPOCH_KEY, String(remote));
    if (!state.authed) return;
    resetSession();
    const nickField = $('#gate-nick');
    if (nickField) nickField.value = '';
    closeModal();
    showGate();
    toast('Сессия завершена администратором — войдите заново', 'info', 4800);
  }

  async function bumpAuthEpoch() {
    if (state.role !== 'dev') return;
    if (!window.confirm('Разлогинить всех игроков? Всем придётся войти заново.')) return;
    if (DEMO) {
      localStorage.setItem(AUTH_EPOCH_KEY, String(epochBase() + 1));
      toast('Все игроки разлогинены (демо)', 'success');
      return;
    }
    const { data: cur, error: readErr } = await sb
      .from('app_settings')
      .select('value')
      .eq('key', 'auth_epoch')
      .limit(1);
    if (readErr) {
      console.error('[auth epoch read]', readErr);
      toast(
        `Не удалось прочитать эпоху: ${readErr.message}. Выполните в Supabase SQL таблицу app_settings из schema.sql.`,
        'error',
        9000
      );
      return;
    }
    const remote = epochNum(cur && cur[0] && cur[0].value);
    const local = epochNum(localStorage.getItem(AUTH_EPOCH_KEY));
    const next = String(Math.max(remote, local, epochBase()) + 1);
    const { data: saved, error } = await sb
      .from('app_settings')
      .upsert({ key: 'auth_epoch', value: next, updated_at: new Date().toISOString() }, { onConflict: 'key' })
      .select('key');
    if (error) {
      console.error('[auth epoch write]', error);
      toast(`Не удалось разлогинить игроков: ${error.message}`, 'error', 9000);
      return;
    }
    if (!saved || !saved.length) {
      toast('Supabase не сохранил эпоху: RLS блокирует запись в app_settings.', 'error', 7000);
      return;
    }
    // Свой браузер не выкидываем — эпоха уже актуальная.
    localStorage.setItem(AUTH_EPOCH_KEY, next);
    toast('Все игроки разлогинены: их вернёт на экран входа', 'success', 4800);
  }

  function icons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons({ attrs: { 'stroke-width': 1.9 } });
    }
  }

  /* ============================================================
   * 2. Toast / Modal
   * ============================================================ */
  const TOAST_ICONS = { success: 'check-circle-2', error: 'alert-circle', info: 'info' };

  function toast(message, type = 'info', ms = 2400) {
    const host = $('#toasts');
    if (!host) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<i data-lucide="${TOAST_ICONS[type] || 'info'}"></i><span>${esc(message)}</span>`;
    host.appendChild(el);
    icons();
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 220);
    }, ms);
  }

  function closeModal() {
    const root = $('#modal-root');
    if (root) root.innerHTML = '';
  }

  /**
   * Открывает bottom-sheet / модальное окно.
   * @returns {HTMLElement} корневой .sheet
   */
  function openSheet({ title, subtitle = '', body = '', iconName = 'sparkles', onMount }) {
    const root = $('#modal-root');
    root.innerHTML = `
      <div class="sheet-backdrop" data-backdrop>
        <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
          <div class="flex items-start gap-3 px-4 pb-3 pt-4">
            <div class="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-indigo-400/30 bg-indigo-500/15 text-indigo-200">
              <i data-lucide="${esc(iconName)}" class="h-4 w-4"></i>
            </div>
            <div class="min-w-0 flex-1">
              <h2 class="truncate text-[15px] font-bold text-white">${esc(title)}</h2>
              ${subtitle ? `<p class="mt-0.5 text-[11.5px] leading-snug text-slate-400">${esc(subtitle)}</p>` : ''}
            </div>
            <button type="button" class="icon-btn shrink-0" data-close aria-label="Закрыть">
              <i data-lucide="x"></i>
            </button>
          </div>
          <div class="sheet-body">${body}</div>
        </div>
      </div>`;
    const backdrop = $('[data-backdrop]', root);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
    $$('[data-close]', root).forEach((b) => b.addEventListener('click', closeModal));
    const sheet = $('.sheet', root);
    icons();
    if (typeof onMount === 'function') onMount(sheet);
    return sheet;
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });

  /* ============================================================
   * 3. Загрузка данных
   * ============================================================ */
  // Фоновые сообщения могут прийти позже realtime-событий — склеиваем без дублей.
  function mergeMessages(list) {
    const seen = new Set();
    const merged = [];
    [...(list || []), ...(state.messages || [])].forEach((m) => {
      if (!m || seen.has(m.id)) return;
      seen.add(m.id);
      merged.push(m);
    });
    merged.sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
    state.messages = merged.slice(-200);
  }

  // После фоновой догрузки обновляем только то, что реально изменилось.
  function renderAfterBackgroundLoad() {
    if (!state.authed) return;
    if (state.tab === 'chat' && $('#chat-scroll')) {
      renderMessages();
      refreshUnread();
      return;
    }
    if (state.tab === 'home') {
      refreshUnread();
      return;
    }
    render();
    refreshUnread();
  }

  async function loadAll() {
    state.loading = true;
    state.dbError = '';
    if (DEMO) {
      // Ключей Supabase нет — портал пуст, никаких локальных заготовок.
      state.members = [];
      state.cw = [];
      state.promos = [];
      state.events = [];
      state.guides = [];
      state.rules = [];
      state.messages = [];
      state.punishments = [];
      state.loading = false;
      return;
    }

    const keyMap = { cw_roster: 'cw', promocodes: 'promos' };
    const tableErrors = [];

    const applyResults = (keys, results) => {
      const errors = [];
      results.forEach((res, i) => {
        const key = keyMap[keys[i]] || keys[i];
        if (!res || res.error) {
          const msg = (res && res.error && res.error.message) || 'нет ответа';
          console.warn(`[supabase] ${key}:`, msg);
          // punishments — опциональная таблица: пока её нет, портал работает без наказаний
          if (key !== 'punishments') errors.push(msg);
          return;
        }
        state[key] = res.data || [];
      });
      return errors;
    };

    // 1. Критичные данные стартового экрана — их ждём, чтобы быстро открыть портал.
    const critical = {
      members: sb.from('members').select('id, nick, role, created_at, bio, avatar_url, custom_tag, tag_color').order('nick', { ascending: true }),
      promocodes: sb.from('promocodes').select('*').order('created_at', { ascending: false }),
      events: sb.from('events').select('*').order('starts_at', { ascending: true }),
    };
    const criticalKeys = Object.keys(critical);
    const criticalResults = await Promise.all(criticalKeys.map((k) => critical[k]));
    tableErrors.push(...applyResults(criticalKeys, criticalResults));
    state.dbError = tableErrors[0] || '';
    syncRoleFromDb();
    state.loading = false;

    // 2. Остальные таблицы догружаем в фоне — экран уже разблокирован.
    const background = {
      guides: sb.from('guides').select('*').order('created_at', { ascending: true }),
      rules: sb.from('rules').select('*').order('order_index', { ascending: true }),
      devlog: sb.from('devlog').select('*').order('created_at', { ascending: false }).limit(10),
      cw_roster: sb.from('cw_roster').select('*').order('group_type').order('position'),
      // Только последние 50 сообщений общего канала: тест-чат обычным не грузим.
      messages: sb
        .from('messages')
        .select('*')
        .not('text', 'like', TEST_TAG + '%')
        .order('created_at', { ascending: false })
        .limit(50),
      punishments: sb.from('punishments').select('*').order('created_at', { ascending: false }).limit(200),
    };
    const backgroundKeys = Object.keys(background);
    Promise.all(backgroundKeys.map((k) => background[k]))
      .then(async (results) => {
        tableErrors.push(...applyResults(backgroundKeys, results));
        state.dbError = state.dbError || tableErrors[0] || '';
        mergeMessages((state.messages || []).slice().reverse());
        if (chatAdmin()) {
          const testRes = await sb
            .from('messages')
            .select('*')
            .like('text', TEST_TAG + '%')
            .order('created_at', { ascending: false })
            .limit(50);
          if (!testRes.error && testRes.data) mergeMessages(testRes.data.slice().reverse());
          else if (testRes.error) console.warn('[chat test]', testRes.error.message);
        }
        await Promise.all([loadShopData(), loadStickers()]);
        renderAfterBackgroundLoad();
      })
      .catch((err) => console.warn('[supabase background]', err));
  }

  async function reload(table) {
    if (DEMO) return;
    const map = {
      members: 'members',
      cw_roster: 'cw',
      promocodes: 'promos',
      events: 'events',
      guides: 'guides',
      rules: 'rules',
      devlog: 'devlog',
      punishments: 'punishments',
      shop_items: 'shopItems',
      member_tags: 'memberTags',
      sticker_packs: 'stickerPacks',
      stickers: 'stickers',
    };
    const { data, error } = await sb.from(table).select('*');
    if (error) {
      console.warn('[supabase reload]', error.message);
      toast('Не удалось обновить данные', 'error');
      return;
    }
    const key = map[table];
    state[key] = data || [];
    if (table === 'members') syncRoleFromDb();
  }

  // Валюта и магазин. Пока миграция schema.sql не выполнена, портал работает как раньше.
  async function loadShopData() {
    if (DEMO) return;
    try {
      const { data, error } = await sb.from('members').select('id, coins');
      if (!error && data) {
        state.coinsReady = true;
        data.forEach((row) => {
          const m = (state.members || []).find((x) => String(x.id) === String(row.id));
          if (m) m.coins = Number(row.coins) || 0;
        });
      }
    } catch (e) {
      console.warn('[coins]', e);
    }
    try {
      const { data, error } = await sb.from('shop_items').select('*').order('price', { ascending: true });
      if (!error) state.shopItems = data || [];
    } catch (e) {
      console.warn('[shop]', e);
    }
    try {
      const { data, error } = await sb.from('member_tags').select('*');
      if (!error) state.memberTags = data || [];
    } catch (e) {
      console.warn('[tags]', e);
    }
  }

  // Стикерпаки: создаёт админ в админке, видят все участники клана.
  async function loadStickers() {
    if (DEMO) return;
    try {
      const [packsRes, itemsRes] = await Promise.all([
        sb.from('sticker_packs').select('*').order('order_index', { ascending: true }).order('created_at', { ascending: true }),
        sb.from('stickers').select('*').order('order_index', { ascending: true }).order('created_at', { ascending: true }),
      ]);
      if (!packsRes.error) state.stickerPacks = packsRes.data || [];
      else console.warn('[sticker packs]', packsRes.error.message);
      if (!itemsRes.error) state.stickers = itemsRes.data || [];
      else console.warn('[stickers]', itemsRes.error.message);
    } catch (e) {
      console.warn('[stickers]', e);
    }
    const exists = (state.stickerPacks || []).some((pk) => String(pk.id) === String(state.stickerPack));
    if (!exists) state.stickerPack = 'recent';
  }

  /* ============================================================
   * 5. Общие HTML-блоки
   * ============================================================ */
  function demoBanner() {
    if (!DEMO) return '';
    return `
      <div class="flex items-start gap-2.5 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2.5">
        <i data-lucide="plug-zap" class="mt-0.5 h-4 w-4 shrink-0 text-amber-300"></i>
        <p class="text-[11.5px] leading-relaxed text-amber-100/80">
          Supabase не подключён: данные не загружены. Впишите <b class="text-amber-200">SUPABASE_URL</b> и
          <b class="text-amber-200">SUPABASE_ANON_KEY</b> в <code class="text-amber-200">config.js</code> и выполните <code class="text-amber-200">schema.sql</code>.
        </p>
      </div>`;
  }

  function statusBanner() {
    if (DEMO) return demoBanner();
    if (!state.dbError) return '';
    return `
      <div class="flex items-start gap-2.5 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2.5">
        <i data-lucide="database" class="mt-0.5 h-4 w-4 shrink-0 text-rose-300"></i>
        <p class="text-[11.5px] leading-relaxed text-rose-100/85">
          <b class="text-rose-200">Ответ базы:</b> ${esc(String(state.dbError).slice(0, 140))}.<br />
          Проверьте, что выполнен <code class="text-rose-200">schema.sql</code> и выданы гранты роли anon.
        </p>
      </div>`;
  }

  function roleBadge(role) {
    const r = String(role || 'Участник');
    const cls = /разраб|dev/i.test(r)
      ? 'role-dev'
      : /глав|лидер|lead/i.test(r)
        ? 'role-head'
        : /старейшин|elder/i.test(r)
          ? 'role-elder'
          : /офицер|officer/i.test(r)
            ? 'role-officer'
            : 'role-member';
    return `<span class="badge ${cls}">${esc(r)}</span>`;
  }

  /* ---------- Функциональные роли (доступ) ---------- */
  function roleDef(key) {
    return (CFG.ROLES && CFG.ROLES[key]) || null;
  }

  function myRole() {
    return roleDef(state.role);
  }

  function can(section) {
    const r = myRole();
    return !!(r && Array.isArray(r.sections) && r.sections.includes(section));
  }

  function canCap(cap) {
    const r = myRole();
    return !!(r && Array.isArray(r.caps) && r.caps.includes(cap));
  }

  // Пароль есть только у роли «Разраб». Остальные роли выдаются через базу (members).
  function roleByCode(code) {
    const c = String(code || '').trim().toLowerCase();
    if (!c) return null;
    const devCode = String((CFG.ROLES && CFG.ROLES.dev && CFG.ROLES.dev.code) || '').toLowerCase();
    const master = String(CFG.ADMIN_PASSWORD || '').toLowerCase();
    if ((devCode && c === devCode) || (master && c === master)) return 'dev';
    return null;
  }

  /* ---------- Роли из базы (members.role) ---------- */
  const DB_ROLE_KEYS = {
    'офицер': 'officer',
    'старейшина': 'elder',
    'лидер': 'leader',
    'глава': 'leader',
    'разраб': 'dev',
  };

  function roleKeyFromDb(label) {
    return DB_ROLE_KEYS[String(label || '').trim().toLowerCase()] || '';
  }

  function myMemberRow() {
    const nick = String(state.nick || '').trim().toLowerCase();
    if (!nick) return null;
    return (state.members || []).find((m) => String(m.nick || '').trim().toLowerCase() === nick) || null;
  }

  /**
   * Права всех, кроме Разраба, определяются записью в members.
   * «Разраб» в базе без пароля тех-доступ не даёт — нужен код Разраба.
   */
  function syncRoleFromDb() {
    if (!state.authed) return;
    if (DEMO) {
      updateRoleBadge();
      return;
    }
    if (localStorage.getItem('nl_role') === 'dev') {
      state.role = 'dev';
      updateRoleBadge();
      return;
    }
    const row = myMemberRow();
    const key = row ? roleKeyFromDb(row.role) : '';
    state.role = key === 'dev' ? '' : key;
    if (state.role) localStorage.setItem('nl_role', state.role);
    else localStorage.removeItem('nl_role');
    updateRoleBadge();
  }

  // После ввода кода Разраба сразу ставим звание «Разраб» в составе.
  async function grantDevRoleInDb() {
    if (DEMO || !state.nick) return;
    const pattern = String(state.nick).replace(/[\\%_]/g, (m) => '\\' + m);
    const { data, error } = await sb
      .from('members')
      .update({ role: 'Разраб' })
      .ilike('nick', pattern)
      .select('id, nick, role');
    if (error) {
      console.error('[dev role]', error);
      toast(`Разраб: не удалось обновить звание в составе — ${error.message}${roleSqlHint(error.message)}`, 'error', 9000);
      return;
    }
    if (!data || !data.length) {
      toast('Разраб: база не изменила звание в составе (RLS блокирует UPDATE в members).', 'error', 6000);
      return;
    }
    const row = (state.members || []).find((m) => String(m.id) === String(data[0].id));
    if (row) row.role = 'Разраб';
    onDataChanged();
  }

  async function demoteDevRoleInDb() {
    if (DEMO || !state.nick) return;
    const pattern = String(state.nick).replace(/[\\%_]/g, (m) => '\\' + m);
    const { error } = await sb
      .from('members')
      .update({ role: 'Участник' })
      .ilike('nick', pattern)
      .select('id');
    if (error) console.warn('[dev role exit]', error.message);
    const row = myMemberRow();
    if (row) row.role = 'Участник';
  }

  function updateRoleBadge() {
    updateSideProfile();
    const el = $('#role-badge');
    if (!el) return;
    const r = myRole();
    el.className = r ? `badge role-pill role-${state.role}` : 'badge role-pill hidden';
    el.textContent = r ? r.short || r.label : '';
    el.title = r ? `Доступ: ${r.label}` : '';
  }

  /* ---------- Десктопная колонка: профиль и доступ к админке ---------- */
  function updateSideProfile() {
    const nick = String(state.nick || '').trim();
    const avatar = $('#side-avatar');
    if (avatar) avatar.textContent = nick ? nick.charAt(0).toUpperCase() : '?';
    const nickEl = $('#side-nick');
    if (nickEl) nickEl.textContent = nick || 'Гость';
    const roleEl = $('#side-role');
    if (roleEl) roleEl.textContent = myRole() ? myRole().label : 'Участник';
    // Пункт «Админка» видят только роли с правами: участник и гость — никогда.
    const allow = adminEntryAllowed();
    ['#admin-btn-desk', '#admin-tab'].forEach((sel) => {
      const btn = $(sel);
      if (btn) btn.hidden = !allow;
    });
  }

  /* ---------- Высота шапки с учётом выреза (--hdr) ---------- */
  function syncHeaderHeight() {
    const header = $('header.app-header');
    if (!header) return;
    const h = Math.round(header.getBoundingClientRect().height);
    if (h > 0) document.documentElement.style.setProperty('--hdr', `${h}px`);
  }

  function applyPortalHeader() {
    const name = localStorage.getItem('nl_clan_name') || CFG.CLAN_NAME || 'Valhalla';
    const status = localStorage.getItem('nl_status') || '';
    if ($('#clan-name')) $('#clan-name').textContent = name;
    if ($('#brand-mark')) {
      const mark = name.replace(/[^A-Za-zА-Яа-я0-9]/g, '').slice(0, 3).toUpperCase();
      $('#brand-mark').textContent = mark || 'VAL';
    }
    if ($('#gate-name')) $('#gate-name').textContent = name;
    if ($('#clan-tag')) $('#clan-tag').textContent = status || CFG.CLAN_TAG || '#VLH';
    document.title = `${name} — портал клана`;
  }

  /* ---------- Наказания ---------- */
  function activePunishments(nick) {
    const key = String(nick || '').trim().toLowerCase();
    if (!key) return [];
    const now = Date.now();
    return (state.punishments || []).filter((p) => {
      if (String(p.target_nick || '').trim().toLowerCase() !== key) return false;
      if (p.expires_at && new Date(p.expires_at).getTime() <= now) return false;
      return true;
    });
  }

  function myPenalty(types) {
    if (!state.nick) return null;
    return activePunishments(state.nick).find((p) => types.includes(String(p.type))) || null;
  }

  function penaltyUntil(p) {
    if (!p || !p.expires_at) return 'бессрочно';
    const d = new Date(p.expires_at);
    return isNaN(d) ? 'бессрочно' : `${dateShort(p.expires_at)} ${timeHM(p.expires_at)}`;
  }

  function emptyState(text, iconName = 'inbox') {
    return `
      <div class="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-white/10 px-4 py-8 text-center">
        <i data-lucide="${esc(iconName)}" class="h-6 w-6 text-slate-600"></i>
        <p class="text-[12px] text-slate-500">${esc(text)}</p>
      </div>`;
  }

  function sectionHead(title, hint = '') {
    return `
      <div class="mb-2 flex items-end justify-between gap-3">
        <h2 class="section-title">${esc(title)}</h2>
        ${hint ? `<span class="text-[10.5px] font-medium text-slate-500">${esc(hint)}</span>` : ''}
      </div>`;
  }

  /* ============================================================
   * 6. Вкладка «Главная»
   * ============================================================ */
  function nextEvent() {
    const now = Date.now();
    const list = (state.events || [])
      .filter((e) => e.starts_at)
      .map((e) => ({ ...e, ts: new Date(e.starts_at).getTime() }))
      .filter((e) => !isNaN(e.ts))
      .sort((a, b) => a.ts - b.ts);
    return list.find((e) => e.ts >= now) || list[0] || null;
  }

  function eventCard(ev) {
    if (!ev) {
      return `
        <div class="card">
          ${sectionHead('Ближайший ивент')}
          ${emptyState('Пока нет запланированных ивентов', 'calendar-x')}
        </div>`;
    }
    const live = ev.ts - Date.now() <= 0;
    return `
      <article class="relative overflow-hidden rounded-2xl border border-indigo-400/25 bg-gradient-to-br from-indigo-600/25 via-slate-900/60 to-slate-900/90 p-4">
        <div class="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-indigo-500/25 blur-2xl"></div>
        <div class="relative">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="mb-1 text-[10px] font-bold uppercase tracking-[0.16em] text-indigo-300/80">Ближайший ивент</p>
              <h2 class="text-[17px] font-bold leading-tight text-white">${esc(ev.title || 'Ивент')}</h2>
            </div>
            <span class="badge ${live ? 'badge-live' : 'badge-gold'}">${live ? 'идет' : 'скоро'}</span>
          </div>
          ${
            ev.description
              ? `<p class="mt-1.5 line-clamp-2 text-[12px] leading-relaxed text-slate-300/90">${esc(ev.description)}</p>`
              : ''
          }
          <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
            <span class="inline-flex items-center gap-1"><i data-lucide="calendar" class="h-3.5 w-3.5"></i>${esc(dateFull(ev.starts_at))}</span>
            <span class="inline-flex items-center gap-1"><i data-lucide="clock" class="h-3.5 w-3.5"></i>${esc(timeHM(ev.starts_at))}</span>
            ${ev.location ? `<span class="inline-flex items-center gap-1"><i data-lucide="map-pin" class="h-3.5 w-3.5"></i>${esc(ev.location)}</span>` : ''}
          </div>
          <div id="countdown" class="mt-3.5 grid grid-cols-4 gap-1.5"></div>
        </div>
      </article>`;
  }

  function renderCountdown() {
    const host = $('#countdown');
    if (!host) return;
    if (!state.nextEventTs) {
      host.innerHTML = '';
      return;
    }
    let diff = Math.max(0, state.nextEventTs - Date.now());
    const d = Math.floor(diff / 864e5);
    const h = Math.floor((diff % 864e5) / 36e5);
    const m = Math.floor((diff % 36e5) / 6e4);
    const s = Math.floor((diff % 6e4) / 1e3);
    const cells = [
      [d, 'дней'],
      [h, 'часов'],
      [m, 'минут'],
      [s, 'секунд'],
    ];
    host.innerHTML = cells
      .map(
        ([v, l]) => `
        <div class="cd-chip">
          <span class="cd-num">${String(Math.max(0, v)).padStart(2, '0')}</span>
          <span class="cd-lab">${l}</span>
        </div>`
      )
      .join('');
    if (diff === 0) {
      host.innerHTML = `<div class="col-span-4 rounded-lg border border-emerald-400/30 bg-emerald-400/10 py-2 text-center text-[12px] font-semibold text-emerald-300">Ивент начался — заходите в игру!</div>`;
    }
  }

  function promoCard(p) {
    const code = String(p.code || '');
    return `
      <article class="promo">
        <p class="promo-code">${esc(code)}</p>
        <button class="btn-copy" type="button" data-copy="${esc(code)}" aria-label="Копировать ${esc(code)}">
          <i data-lucide="copy" class="h-4 w-4"></i><span>Копировать</span>
        </button>
      </article>`;
  }

  function renderHome() {
    const ev = nextEvent();
    state.nextEventTs = ev ? ev.ts : 0;

    return `
      <div class="page-in space-y-4 px-4 pt-4">
        ${statusBanner()}
        ${eventCard(ev)}

        <section>
          ${sectionHead('Промокоды', (state.promos || []).length ? `${(state.promos || []).length} ${plural((state.promos || []).length, 'код', 'кода', 'кодов')}` : '')}
          <div class="space-y-2">
            ${
              (state.promos || []).length
                ? (state.promos || []).map(promoCard).join('')
                : emptyState('Промокодов пока нет', 'ticket')
            }
          </div>
        </section>

        <section>
          ${sectionHead('Быстрый доступ')}
          <div class="grid grid-cols-2 gap-2.5">
            <button class="quick-link" type="button" data-goto="info" data-anchor="guides">
              <span class="grid h-9 w-9 place-items-center rounded-xl border border-indigo-400/25 bg-indigo-500/15 text-indigo-200">
                <i data-lucide="book-open" class="h-4 w-4"></i>
              </span>
              <span>
                <span class="block text-[12.5px] font-semibold text-slate-100">Гайды</span>
                <span class="mt-0.5 block text-[10.5px] text-slate-400">${(state.guides || []).length} ${plural((state.guides || []).length, 'материал', 'материала', 'материалов')}</span>
              </span>
            </button>
            <button class="quick-link" type="button" data-goto="clan" data-sub="rules">
              <span class="grid h-9 w-9 place-items-center rounded-xl border border-violet-400/25 bg-violet-500/15 text-violet-200">
                <i data-lucide="scroll-text" class="h-4 w-4"></i>
              </span>
              <span>
                <span class="block text-[12.5px] font-semibold text-slate-100">Правила</span>
                <span class="mt-0.5 block text-[10.5px] text-slate-400">устав клана</span>
              </span>
            </button>
            <button class="quick-link" type="button" data-goto="clan" data-sub="cw">
              <span class="grid h-9 w-9 place-items-center rounded-xl border border-emerald-400/25 bg-emerald-500/15 text-emerald-200">
                <i data-lucide="swords" class="h-4 w-4"></i>
              </span>
              <span>
                <span class="block text-[12.5px] font-semibold text-slate-100">Клановые войны</span>
                <span class="mt-0.5 block text-[10.5px] text-slate-400">основа и замена</span>
              </span>
            </button>
            <button class="quick-link" type="button" data-goto="info" data-anchor="schedule">
              <span class="grid h-9 w-9 place-items-center rounded-xl border border-sky-400/25 bg-sky-500/15 text-sky-200">
                <i data-lucide="calendar-days" class="h-4 w-4"></i>
              </span>
              <span>
                <span class="block text-[12.5px] font-semibold text-slate-100">Расписание</span>
                <span class="mt-0.5 block text-[10.5px] text-slate-400">ивенты клана</span>
              </span>
            </button>
          </div>
        </section>
      </div>`;
  }

  /* ============================================================
   * 6b. Смайлы, стикеры, теги и профили
   * ============================================================ */
  // Эмодзи-пикер: классические жёлтые смайлы и базовые жесты (8 в ряд).
  const EMOJI_PICKER = [
    '😀', '😃', '😄', '😁', '😆', '😂', '🤣', '😊',
    '😇', '🙂', '🙃', '😉', '😌', '😍', '🥰', '😘',
    '😗', '😋', '😛', '😜', '🤪', '🤨', '🧐', '🤓',
    '😎', '🤩', '🥳', '😏', '😒', '😞', '😔', '😟',
    '😕', '🙁', '😣', '😖', '😫', '😩', '🥺', '😢',
    '😭', '😤', '😠', '😡', '🤬', '🤯', '😳', '🥵',
    '🥶', '😱', '😨', '🤔', '🤫', '🤥', '😶', '🙄',
    '😬', '😴', '🤤', '🤢', '🤮', '🤧', '🥴', '😵',
    '🤠', '🤡', '💩', '👻', '💀', '🔥', '❤️', '💔',
    '👍', '👎', '🤝', '🙏', '💪', '👏',
  ];

  const CHAT_STICKERS = [
    { id: 'attack', glyph: '⚔️', label: 'В атаку!', caption: 'Вперёд, за клан' },
    { id: 'gg', glyph: '🎮', label: 'GG', caption: 'Хорошая игра' },
    { id: 'heal', glyph: '💚', label: 'Нужен хил', caption: 'Лечите меня' },
    { id: 'valhalla', glyph: '🏰', label: 'За Вальхаллу!', caption: 'Слава клану' },
    { id: 'f', glyph: '🕯️', label: 'F', caption: 'Почтить память' },
    { id: 'krasava', glyph: '👏', label: 'Красава', caption: 'Уважение' },
    { id: 'sleep', glyph: '😴', label: 'Сплю', caption: 'Ушёл в оффлайн' },
    { id: 'kv', glyph: '🏹', label: 'На КВ!', caption: 'Все на клановые войны' },
    { id: 'boss', glyph: '🐉', label: 'Босс', caption: 'Идём на босса' },
    { id: 'win', glyph: '🏆', label: 'GG WP', caption: 'Победа наша' },
    { id: 'loot', glyph: '💎', label: 'Лут!', caption: 'Дроп пошёл' },
    { id: 'noob', glyph: '🤡', label: 'Нуб', caption: 'Дружеский подкол' },
  ];

  const TAG_COLORS = [
    ['#6366f1', 'Индиго'],
    ['#10b981', 'Изумрудный'],
    ['#f59e0b', 'Янтарный'],
    ['#ec4899', 'Малиновый'],
    ['#38bdf8', 'Голубой'],
  ];

  function stickerById(id) {
    return CHAT_STICKERS.find((s) => s.id === String(id || '')) || null;
  }

  function customStickerById(id) {
    return (state.stickers || []).find((st) => String(st.id) === String(id || '')) || null;
  }

  function stickersOfPack(packId) {
    return (state.stickers || []).filter((st) => String(st.pack_id) === String(packId));
  }

  // Сообщение-стикер: [sticker:<id>]. Поддержаны и старые встроенные стикеры-глифы.
  function parseSticker(text) {
    const match = String(text || '').trim().match(/^\[sticker:([a-z0-9_-]{1,64})\]$/i);
    if (!match) return null;
    const glyphSticker = stickerById(match[1]);
    if (glyphSticker) return { type: 'glyph', glyph: glyphSticker };
    const imageSticker = customStickerById(match[1]);
    return imageSticker ? { type: 'image', image: imageSticker } : null;
  }

  function stickerHtml(ref) {
    if (!ref) return '';
    if (ref.type === 'glyph') {
      const st = ref.glyph;
      return `
      <div class="sticker-card" title="${esc(st.caption)}">
        <span class="sticker-glyph">${st.glyph}</span>
        <span class="sticker-label">${esc(st.label)}</span>
        <span class="sticker-caption">${esc(st.caption)}</span>
      </div>`;
    }
    const img = ref.image;
    return `<img class="msg-sticker-img" src="${esc(img.image_url)}" alt="Стикер" loading="lazy" />`;
  }

  // «Недавние стикеры» пользователя: до 8 id в localStorage.
  const STICKER_RECENT_KEY = 'valhalla.stickerRecent';
  const STICKER_RECENT_MAX = 8;

  function recentStickerIds() {
    try {
      const raw = JSON.parse(localStorage.getItem(STICKER_RECENT_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((id) => typeof id === 'string' && customStickerById(id))
        .slice(0, STICKER_RECENT_MAX);
    } catch (err) {
      return [];
    }
  }

  function rememberSticker(id) {
    const next = [String(id)]
      .concat(recentStickerIds().filter((x) => String(x) !== String(id)))
      .slice(0, STICKER_RECENT_MAX);
    try {
      localStorage.setItem(STICKER_RECENT_KEY, JSON.stringify(next));
    } catch (err) {
      /* приватный режим — просто не запоминаем */
    }
    return next;
  }

  function memberByNick(nick) {
    const key = String(nick || '').trim().toLowerCase();
    if (!key) return null;
    return (state.members || []).find((m) => String(m.nick || '').trim().toLowerCase() === key) || null;
  }

  function tagPill(member) {
    if (!member) return '';
    const tag = String(member.custom_tag || '').trim().slice(0, 16);
    if (!tag) return '';
    const raw = String(member.tag_color || '').trim();
    const color = /^#[0-9a-f]{3,8}$/i.test(raw) ? raw : '#6366f1';
    return `<span class="tag-pill" style="--tag-color:${esc(color)}">${esc(tag)}</span>`;
  }

  const START_COINS = 10000;

  function coinsOf(member) {
    const n = Number(member && member.coins);
    return Number.isFinite(n) ? n : 0;
  }

  function coinsText(value) {
    return Math.max(0, Math.round(Number(value) || 0)).toLocaleString('ru-RU');
  }

  function coinsChip(value, extra = '') {
    return `<span class="coins-pill ${extra}"><i data-lucide="coins"></i>${coinsText(value)}</span>`;
  }

  function shopItemById(id) {
    return (state.shopItems || []).find((i) => String(i.id) === String(id)) || null;
  }

  function ownedTags(memberId) {
    const ids = new Set(
      (state.memberTags || [])
        .filter((r) => String(r.member_id) === String(memberId))
        .map((r) => String(r.item_id))
    );
    return (state.shopItems || []).filter((i) => ids.has(String(i.id)));
  }

  function isTagEquipped(item) {
    const me = memberByNick(state.nick);
    return !!(item && me && String(me.custom_tag || '').trim() === String(item.name).trim());
  }

  function avatarOf(member, size) {
    const cls = size === 'sm' ? 'avatar avatar-sm' : size === 'lg' ? 'avatar avatar-lg' : 'avatar';
    const url = member && member.avatar_url ? String(member.avatar_url) : '';
    if (url) {
      return `<span class="${cls}"><img src="${esc(url)}" alt="${esc((member && member.nick) || '')}" loading="lazy" /></span>`;
    }
    const initial = String((member && member.nick) || '?').trim().charAt(0).toUpperCase() || '?';
    return `<span class="${cls}">${esc(initial)}</span>`;
  }

  function joinedDate(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (!Number.isFinite(d.getTime())) return '—';
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'long', year: 'numeric' });
  }

  /* ============================================================
   * 7. Вкладка «Клан»
   * ============================================================ */
  // Порядок секций — как иерархия ролей в Discord.
  const MEMBER_ROLE_GROUPS = [
    { key: 'devs', title: 'Разрабы', match: /разраб|dev/i },
    { key: 'leaders', title: 'Лидеры', match: /глав|лидер|lead|owner/i },
    { key: 'elders', title: 'Старейшины', match: /старейшин|elder/i },
    { key: 'officers', title: 'Офицеры', match: /офицер|officer/i },
    { key: 'members', title: 'Участники', match: /участник|боец|бойц|member/i },
    { key: 'recruits', title: 'Новички', match: /нов|recruit|trial|кандидат/i },
    { key: 'guests', title: 'Гости', match: /гост|guest/i },
  ];

  function memberGroup(m) {
    const role = String((m && m.role) || '');
    return MEMBER_ROLE_GROUPS.find((g) => g.match.test(role)) || MEMBER_ROLE_GROUPS[3];
  }

  // Онлайн: присутствие в Realtime + свежая активность за последние 3 минуты.
  function isNickOnline(nick) {
    const n = String(nick || '').trim().toLowerCase();
    if (!n) return false;
    if (n === String(state.nick || '').trim().toLowerCase()) return true;
    if (state.onlineNicks && state.onlineNicks.has(n)) return true;
    const cutoff = Date.now() - 3 * 60 * 1000;
    return (state.messages || []).some(
      (m) => String(m.nick || '').toLowerCase() === n && new Date(m.created_at || 0).getTime() > cutoff
    );
  }

  function presenceDot(m) {
    const on = isNickOnline(m && m.nick);
    return `<span class="presence-dot ${on ? 'online' : 'offline'}" aria-label="${on ? 'Онлайн' : 'Оффлайн'}" title="${
      on ? 'Онлайн' : 'Оффлайн'
    }"></span>`;
  }

  function memberRow(m) {
    const nick = String(m.nick || '');
    const online = isNickOnline(nick);
    return `
      <li class="member-row ${online ? 'is-online' : 'offline'}">
        <button class="member-open" type="button" data-profile="${esc(nick)}" aria-label="Профиль ${esc(nick)}">
          <span class="member-avatar">${avatarOf(m)}${presenceDot(m)}</span>
        </button>
        <div class="flex min-w-0 flex-1 items-center gap-1.5">
          <button class="member-name" type="button" data-profile="${esc(nick)}">
            ${tagPill(m)}<span class="truncate text-[13px] font-semibold text-slate-100">${esc(nick)}</span>
          </button>
          ${roleBadge(m.role)}
        </div>
      </li>`;
  }

  function membersList() {
    const q = state.search.trim().toLowerCase();
    const rows = (state.members || []).filter(
      (m) =>
        !q ||
        String(m.nick || '').toLowerCase().includes(q) ||
        String(m.role || '').toLowerCase().includes(q)
    );
    if (!rows.length) {
      return emptyState(q ? 'Никого не нашли по запросу' : 'Состав пока пуст', 'users');
    }
    // Внутри роли сначала онлайн, затем по нику.
    rows.sort((a, b) => {
      const diff = Number(isNickOnline(b.nick)) - Number(isNickOnline(a.nick));
      if (diff) return diff;
      return String(a.nick || '').localeCompare(String(b.nick || ''), 'ru');
    });
    const groups = new Map();
    rows.forEach((m) => {
      const g = memberGroup(m);
      if (!groups.has(g.key)) groups.set(g.key, { title: g.title, items: [] });
      groups.get(g.key).items.push(m);
    });
    return MEMBER_ROLE_GROUPS.filter((g) => groups.has(g.key))
      .map((g) => {
        const group = groups.get(g.key);
        return `
        <section class="member-group">
          <h3 class="member-group-title">${esc(group.title)} <span class="member-group-count">— ${group.items.length}</span></h3>
          <ul class="space-y-1.5">${group.items.map(memberRow).join('')}</ul>
        </section>`;
      })
      .join('');
  }

  function refreshMemberPresence() {
    if (state.tab !== 'clan' || state.clanTab !== 'members') return;
    const box = $('#members-list');
    if (!box) return;
    box.innerHTML = membersList();
    icons();
  }

  function cwGroup(type, title, hint, iconName, accent) {
    const rows = (state.cw || [])
      .filter((r) => String(r.group_type || 'main') === type)
      .sort((a, b) => nums(a.position) - nums(b.position));
    return `
      <section class="mt-4">
        <div class="mb-2 flex items-center gap-2">
          <i data-lucide="${iconName}" class="h-4 w-4 ${accent}"></i>
          <h3 class="text-[13px] font-bold text-slate-100">${esc(title)}</h3>
          <span class="badge role-member">${rows.length}</span>
          <span class="ml-auto text-[10px] text-slate-500">${esc(hint)}</span>
        </div>
        ${
          rows.length
            ? `<ol class="space-y-1.5">${rows
                .map(
                  (r) => `
          <li class="member-row">
            <span class="avatar">${esc(String(nums(r.position) || '•'))}</span>
            <div class="min-w-0 flex-1">
              <p class="truncate text-[13px] font-semibold text-slate-100">${esc(r.member_nick)}</p>
              <p class="mt-0.5 truncate text-[10.5px] text-slate-400">${esc(r.task || 'задача не указана')}</p>
            </div>
          </li>`
                )
                .join('')}</ol>`
            : emptyState('Список пуст', 'user-x')
        }
      </section>`;
  }

  function rulesView() {
    if (!(state.rules || []).length) return emptyState('Устав пока не заполнен', 'scroll-text');
    const groups = new Map();
    (state.rules || [])
      .slice()
      .sort((a, b) => nums(a.order_index) - nums(b.order_index))
      .forEach((r) => {
        const key = r.section || 'Общее';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(r);
      });
    return Array.from(groups.entries())
      .map(
        ([section, items]) => `
      <section class="mt-4 first:mt-0">
        <div class="mb-2 flex items-center gap-2">
          <i data-lucide="shield-check" class="h-4 w-4 text-indigo-300"></i>
          <h3 class="text-[13px] font-bold text-slate-100">${esc(section)}</h3>
        </div>
        <div class="space-y-2">
          ${items
            .map(
              (r) => `
            <article class="card">
              <div class="flex items-start gap-2.5">
                <span class="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md bg-indigo-500/15 font-mono text-[10px] font-bold text-indigo-300">${esc(r.order_index ?? '•')}</span>
                <div class="min-w-0">
                  <p class="text-[12.5px] font-semibold text-slate-100">${esc(r.title || 'Пункт')}</p>
                  <p class="rule-text mt-1 text-[12px] leading-relaxed text-slate-400">${esc(r.content || '')}</p>
                </div>
              </div>
            </article>`
            )
            .join('')}
        </div>
      </section>`
      )
      .join('');
  }

  function renderClan() {
    const tabs = [
      ['members', 'Состав'],
      ['cw', 'Клановые войны'],
      ['rules', 'Правила'],
    ];
    let body = '';
    if (state.clanTab === 'members') {
      body = `
        <div class="relative mt-3">
          <i data-lucide="search" class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"></i>
          <input id="member-search" class="inp pl-9" type="search" placeholder="Поиск по нику, ID или роли"
                 value="${esc(state.search)}" autocomplete="off" />
        </div>
        <div id="members-list" class="mt-3">${membersList()}</div>`;
    } else if (state.clanTab === 'cw') {
      body = `
        <div class="mt-3">
          ${cwGroup('main', 'Основа', 'боевой состав', 'shield', 'text-indigo-300')}
          ${cwGroup('reserve', 'Замена / Резерв', 'готовы подменить', 'user-round-plus', 'text-amber-300')}
        </div>`;
    } else {
      body = `<div class="mt-3">${rulesView()}</div>`;
    }

    return `
      <div class="page-in px-4 pt-4">
        <div class="seg" id="clan-seg">
          ${tabs
            .map(
              ([key, label]) =>
                `<button class="seg-btn ${state.clanTab === key ? 'active' : ''}" type="button" data-sub="${key}">${label}</button>`
            )
            .join('')}
        </div>
        <div class="mt-3">${statusBanner()}</div>
        ${body}
      </div>`;
  }

  /* ============================================================
   * 8. Вкладка «Чат»
   * ============================================================ */
  // Группировка как в ВК: подряд идущие сообщения одного автора (до 3 минут,
  // без реплая) идут одной серией — аватар и ник только у первого, отступ 4px.
  function sameAuthor(a, b) {
    if (!a || !b) return false;
    return String(a.nick || '').trim().toLowerCase() === String(b.nick || '').trim().toLowerCase();
  }

  function isGroupedWith(prev, m) {
    if (!prev || !m) return false;
    if (m.reply_to_id || m.reply_to_nick) return false;
    if (!sameAuthor(prev, m)) return false;
    const t1 = Date.parse(prev.created_at || 0);
    const t2 = Date.parse(m.created_at || 0);
    if (!Number.isFinite(t1) || !Number.isFinite(t2)) return false;
    return Math.abs(t2 - t1) < 3 * 60 * 1000;
  }

  function messageEl(m, prev) {
    const mine = state.nick && String(m.nick || '').toLowerCase() === state.nick.toLowerCase();
    const body = msgText(m);
    const important = isImportantMention(body);
    const grouped = isGroupedWith(prev, m);
    const quote = m.reply_to_nick
      ? `<button class="msg-quote" type="button" data-reply-jump="${esc(String(m.reply_to_id || ''))}" title="Перейти к сообщению">
           <span class="msg-quote-nick">${esc(m.reply_to_nick)}</span>
           <span class="msg-quote-text">${esc(stripTestText(m.reply_to_text) || 'Сообщение')}</span>
         </button>`
      : '';
    const author = memberByNick(m.nick);
    const sticker = parseSticker(body);
    const photoUrls = m.media_type === 'image' ? mediaUrls(m) : [];
    const hasPhoto = photoUrls.length > 0;
    const photoOnly = hasPhoto && !sticker && !body.trim() && !m.reply_to_nick;
    const circle = circleRef(m);
    const circleOnly = !!circle && !sticker && !m.reply_to_nick;
    const bodyHtml = sticker
      ? stickerHtml(sticker)
      : body && !circle
        ? `<p class="whitespace-pre-wrap break-words text-[13px] leading-snug text-slate-100">${highlightMentions(body)}</p>`
        : '';
    return `
      <div class="msg ${mine ? 'msg-mine ml-auto' : 'msg-other'} ${important ? 'msg-important' : ''} ${grouped ? 'msg-grouped' : ''} ${sticker ? 'msg-sticker' : ''} ${hasPhoto ? 'msg-with-photo' : ''} ${photoOnly ? 'msg-photo-only' : ''} ${circleOnly ? 'msg-circle-only' : ''}" data-id="${esc(m.id ?? '')}">
        <span class="msg-swipe-hint" aria-hidden="true"><i data-lucide="reply"></i></span>
        <div class="msg-head flex items-center gap-1.5 ${grouped ? 'is-grouped' : ''}">
          ${grouped ? '' : `<button class="msg-avatar" type="button" data-profile="${esc(m.nick || '')}" aria-label="Профиль ${esc(m.nick || 'Гость')}">${avatarOf(author, 'sm')}</button>`}
          <span class="msg-nick truncate text-[10.5px] font-semibold ${mine ? 'text-indigo-200' : 'text-slate-300'}">${tagPill(author)}<button class="msg-nick-btn" type="button" data-profile="${esc(m.nick || '')}">${esc(m.nick || 'Гость')}</button></span>
          <span class="msg-time ml-auto shrink-0 font-mono text-[9px] text-slate-500">${esc(timeHM(m.created_at || Date.now()))}</span>
        </div>
        ${quote}
        ${bodyHtml}
        ${mediaHtml(m)}
      </div>`;
  }

  async function deleteMessage(id) {
    if (!id) return;
    const target = (state.messages || []).find((m) => String(m.id) === String(id));
    const own =
      target && state.nick && String(target.nick || '').toLowerCase() === String(state.nick).toLowerCase();
    if (!own && !canCap('chatmod')) {
      toast('Удалять можно только свои сообщения', 'error');
      return;
    }
    if (DEMO || String(id).startsWith('local-')) {
      state.messages = state.messages.filter((m) => String(m.id) !== String(id));
      render();
      toast('Сообщение удалено', 'success');
      return;
    }
    if (!confirm('Удалить это сообщение?')) return;
    stopVoiceInMessage(id);
    // Сначала файлы из бакета: после удаления строки ссылки на них потеряются.
    if (target) {
      for (const mediaUrl of mediaUrls(target)) await deleteStorageFileByUrl(mediaUrl);
      const circle = circleRef(target);
      if (circle && circle.url) await deleteStorageFileByUrl(circle.url);
    }
    // PostgREST при RLS-блокировке отвечает 200 и не трогает строки,
    // поэтому просим вернуть удалённые строки и проверяем их количество.
    const { data, error } = await sb.from('messages').delete().eq('id', id).select('id');
    if (error) {
      console.error('[chat delete]', error);
      toast(`Не удалось удалить сообщение: ${error.message}`, 'error', 4200);
      return;
    }
    if (!data || !data.length) {
      toast('Supabase не удалил сообщение: RLS блокирует DELETE в таблице messages. Выполните SQL-политику для messages.', 'error', 6000);
      return;
    }
    state.messages = state.messages.filter((m) => String(m.id) !== String(id));
    toast('Сообщение удалено', 'success');
    if (state.tab === 'chat') render();
  }

  /* ---------- Меню действий над сообщением (тап / долгий тап) ---------- */
  const MSG_LONG_PRESS_MS = 450;
  const MSG_SWIPE_TRIGGER = 48;
  const MSG_SWIPE_MAX = 72;
  let msgMenuId = '';
  let msgPress = null;
  let msgPressTimer = null;

  function closeMsgMenu() {
    const menu = $('#msg-menu');
    if (menu) menu.remove();
    $$('.msg.menu-open').forEach((el) => el.classList.remove('menu-open'));
    msgMenuId = '';
  }

  function copyMessage(m) {
    const raw = msgText(m).trim();
    const sticker = parseSticker(raw);
    if (sticker) {
      copyText(sticker.label);
      return;
    }
    const circle = circleRef(m);
    if (circle && circle.url) {
      copyText(circle.url);
      return;
    }
    if (raw) {
      copyText(raw);
      return;
    }
    if (m && m.media_url) {
      copyText(String(m.media_url));
      return;
    }
    toast('В этом сообщении нечего копировать', 'info');
  }

  function openMsgMenu(msgEl) {
    if (!msgEl) return;
    const id = String(msgEl.dataset.id || '');
    if (!id) return;
    // Повторный тап по тому же сообщению закрывает меню.
    if (msgMenuId === id && $('#msg-menu')) {
      closeMsgMenu();
      return;
    }
    closeMsgMenu();
    const m = (state.messages || []).find((x) => String(x.id) === id);
    if (!m) return;
    const mine =
      !!state.nick && String(m.nick || '').toLowerCase() === String(state.nick).toLowerCase();
    const canDel = mine || canCap('chatmod');
    const menu = document.createElement('div');
    menu.id = 'msg-menu';
    menu.className = 'msg-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `
      <button type="button" role="menuitem" data-menu-act="reply"><i data-lucide="reply"></i>Ответить</button>
      <button type="button" role="menuitem" data-menu-act="copy"><i data-lucide="copy"></i>Скопировать</button>
      ${
        canDel
          ? '<button type="button" role="menuitem" class="danger" data-menu-act="delete"><i data-lucide="trash-2"></i>Удалить</button>'
          : ''
      }`;
    menu.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-menu-act]');
      if (!btn) return;
      const act = btn.dataset.menuAct;
      closeMsgMenu();
      if (act === 'reply') startReply(id);
      else if (act === 'copy') copyMessage(m);
      else if (act === 'delete') deleteMessage(id);
    });
    document.body.appendChild(menu);
    icons();

    // Позиционируем рядом с пузырём, не выпуская за пределы экрана.
    menu.style.visibility = 'hidden';
    const box = msgEl.getBoundingClientRect();
    const mw = menu.offsetWidth || 172;
    const mh = menu.offsetHeight || 118;
    const gap = 8;
    let left = mine ? box.right - mw : box.left;
    left = Math.max(gap, Math.min(window.innerWidth - mw - gap, left));
    let top = box.top + 24;
    if (top + mh > window.innerHeight - gap) top = Math.max(gap, box.bottom - mh - 6);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.style.visibility = '';

    msgMenuId = id;
    msgEl.classList.add('menu-open');
  }

  function resetMsgPress() {
    clearTimeout(msgPressTimer);
    msgPressTimer = null;
    const el = msgPress ? msgPress.el : null;
    msgPress = null;
    if (!el) return;
    el.classList.remove('is-swiping');
    el.style.removeProperty('transform');
    el.style.removeProperty('--swipe');
  }

  // Тап/долгий тап открывает меню, свайп влево — ответ на сообщение.
  function bindMessageActions() {
    if (document.body.dataset.msgActions === '1') return;
    document.body.dataset.msgActions = '1';

    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const target = e.target;
      const msgEl = target.closest ? target.closest('#chat-scroll .msg') : null;
      if (!msgEl) {
        if (!target.closest || !target.closest('#msg-menu')) closeMsgMenu();
        return;
      }
      if (target.closest('#msg-menu')) return;
      // Кнопки, ссылки, картинки и плееры работают как раньше; меню при этом закрываем.
      if (target.closest('button, a, img, audio, .msg-quote, .voice, .msg-circle, [data-lightbox]')) {
        closeMsgMenu();
        return;
      }
      resetMsgPress();
      msgPress = {
        el: msgEl,
        id: String(msgEl.dataset.id || ''),
        x: e.clientX,
        y: e.clientY,
        swipe: false,
        long: false,
      };
      msgPressTimer = setTimeout(() => {
        if (!msgPress) return;
        msgPress.long = true;
        openMsgMenu(msgPress.el);
      }, MSG_LONG_PRESS_MS);
    });

    document.addEventListener(
      'pointermove',
      (e) => {
        if (!msgPress) return;
        const dx = e.clientX - msgPress.x;
        const dy = e.clientY - msgPress.y;
        if (Math.abs(dy) > 24 && !msgPress.swipe) {
          resetMsgPress();
          return;
        }
        if (dx > 0) {
          if (msgPress.swipe) resetMsgPress();
          return;
        }
        if (dx < -8 && Math.abs(dy) < 24) {
          msgPress.swipe = true;
          clearTimeout(msgPressTimer);
          msgPressTimer = null;
          msgPress.el.style.transform = `translateX(${Math.max(-MSG_SWIPE_MAX, dx)}px)`;
          msgPress.el.style.setProperty('--swipe', String(Math.min(1, -dx / MSG_SWIPE_TRIGGER)));
          msgPress.el.classList.add('is-swiping');
        }
      },
      { passive: true }
    );

    document.addEventListener('pointerup', (e) => {
      if (!msgPress) return;
      const press = msgPress;
      const dx = e.clientX - press.x;
      const dy = e.clientY - press.y;
      const swiped = press.swipe && dx <= -MSG_SWIPE_TRIGGER;
      const tapped = !press.long && Math.abs(dx) < 8 && Math.abs(dy) < 8;
      resetMsgPress();
      if (swiped) {
        startReply(press.id);
        return;
      }
      if (tapped) openMsgMenu(press.el);
    });

    document.addEventListener('pointercancel', resetMsgPress);
    document.addEventListener(
      'scroll',
      (e) => {
        if (e.target && e.target.id === 'chat-scroll') closeMsgMenu();
      },
      true
    );
    window.addEventListener('resize', closeMsgMenu);
  }

  /* ---------- Каналы чата: общий и скрытый тест-чат ---------- */
  // Тестовые сообщения живут в той же таблице, но помечены невидимым для ленты
  // префиксом. Общий чат такие строки не запрашивает и не показывает,
  // пуш-уведомления из теста не уходят.
  const TEST_TAG = '[[test]]';

  function isTestText(text) {
    return String(text || '').indexOf(TEST_TAG) === 0;
  }

  function isTestMsg(m) {
    return !!(m && isTestText(m.text));
  }

  function msgText(m) {
    const raw = String((m && m.text) || '');
    return isTestText(raw) ? raw.slice(TEST_TAG.length).replace(/^\s+/, '') : raw;
  }

  function stripTestText(text) {
    const raw = String(text || '');
    return isTestText(raw) ? raw.slice(TEST_TAG.length).replace(/^\s+/, '') : raw;
  }

  function chatAdmin() {
    return canCap('chatmod') || can('dev');
  }

  function activeChat() {
    return state.chat === 'test' && chatAdmin() ? 'test' : 'general';
  }

  function chatTag() {
    return activeChat() === 'test' ? TEST_TAG : '';
  }

  function visibleMessages() {
    const room = activeChat();
    return (state.messages || []).filter((m) => (isTestMsg(m) ? 'test' : 'general') === room);
  }

  function renderChat() {
    const pen = myPenalty(['mute', 'ban']);
    const muted = !!pen;
    return `
      <div class="chat-screen page-in">
        <div id="chat-drop" class="chat-drop" hidden>
          <div class="chat-drop-inner">
            <i data-lucide="image-plus"></i>
            <p>Перетащите изображение сюда, чтобы прикрепить</p>
          </div>
        </div>
        ${statusBanner()}
        <div class="mt-3 shrink-0 chat-head">
          <div class="chat-head-row">
            <div class="min-w-0">
              <h2 class="section-title">${activeChat() === 'test' ? 'Тестовый чат' : 'Общий чат'}</h2>
              <p class="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-slate-500">
                <span class="h-1.5 w-1.5 rounded-full ${
                  activeChat() === 'test' ? 'bg-amber-400' : DEMO ? 'bg-amber-400' : 'bg-emerald-400'
                }"></span>
                ${
                  activeChat() === 'test'
                    ? 'песочница админов · пуши отключены'
                    : DEMO
                      ? 'локальный режим'
                      : 'общий канал клана'
                }
              </p>
            </div>
            ${
              chatAdmin() && activeChat() === 'test'
                ? `<button class="chat-clear-test" type="button" data-test-clear title="Удалить все сообщения и медиа тест-чата">
                     <i data-lucide="trash-2"></i>Очистить
                   </button>`
                : ''
            }
            ${
              chatAdmin()
                ? `<div class="chat-room-switch" role="tablist" aria-label="Канал чата">
                     <button type="button" role="tab" aria-selected="${activeChat() === 'general'}" class="${
                       activeChat() === 'general' ? 'on' : ''
                     }" data-chat-room="general">Общий</button>
                     <button type="button" role="tab" aria-selected="${activeChat() === 'test'}" class="${
                       activeChat() === 'test' ? 'on' : ''
                     }" data-chat-room="test"><i data-lucide="wrench"></i>Тест</button>
                   </div>`
                : ''
            }
          </div>
        </div>


        <div class="chat-feed">
          <div id="chat-scroll" class="chat-scroll thin-scroll mt-3 space-y-2 overflow-y-auto pr-0.5"></div>
          <button id="chat-scroll-down" class="chat-scroll-down" type="button" aria-label="К последним сообщениям" title="Вниз" hidden>
            <i data-lucide="arrow-down"></i>
            <span id="chat-scroll-badge" class="chat-scroll-badge" hidden>0</span>
          </button>
        </div>

        <div class="chat-dock">
        <form id="chat-form" class="composer ${muted ? 'disabled' : ''}" autocomplete="off">
          <div id="chat-mentions" class="mention-pop" hidden></div>
          <div id="chat-reply" class="chat-reply" ${state.replyTo ? '' : 'hidden'}>
            <span class="chat-reply-line" aria-hidden="true"></span>
            <div class="chat-reply-body">
              <p class="chat-reply-nick" id="chat-reply-nick">${state.replyTo ? esc(state.replyTo.nick) : ''}</p>
              <p class="chat-reply-text" id="chat-reply-text">${state.replyTo ? esc(state.replyTo.text) : ''}</p>
            </div>
            <button class="chat-reply-x" type="button" id="chat-reply-x" aria-label="Отменить ответ" title="Отменить"><i data-lucide="x"></i></button>
          </div>
          <div id="chat-preview" class="chat-preview" ${state.pendingImages.length ? '' : 'hidden'}>
            <div id="chat-preview-list" class="chat-preview-list">${imagePreviewHtml()}</div>
          </div>
          <div id="chat-emoji" class="emoji-pop" hidden>
            <div class="emoji-tabs">
              <button class="emoji-tab ${state.emojiTab === 'sticker' ? '' : 'active'}" type="button" data-emoji-tab="emoji">Эмодзи</button>
              <button class="emoji-tab ${state.emojiTab === 'sticker' ? 'active' : ''}" type="button" data-emoji-tab="sticker">Стикеры</button>
            </div>
            <div class="emoji-scroll thin-scroll">
              <div id="emoji-pane" class="emoji-pane" ${state.emojiTab === 'sticker' ? 'hidden' : ''}>
                ${emojiRecentHtml()}
                <div class="emoji-grid">
                  ${EMOJI_PICKER.map((e) => `<button class="emoji-cell" type="button" data-emoji="${esc(e)}" aria-label="${esc(e)}">${e}</button>`).join('')}
                </div>
              </div>
              <div id="sticker-pane" class="sticker-pane" ${state.emojiTab === 'sticker' ? '' : 'hidden'}>
                ${stickerPaneHtml()}
              </div>
            </div>
          </div>
          <div class="composer-main">
            <input id="chat-file" type="file" accept="image/*" multiple hidden />
            <button class="composer-icon" type="button" data-chat-emoji aria-label="Смайлики и стикеры" title="Смайлики" ${muted ? 'disabled' : ''}>
              <i data-lucide="smile"></i>
            </button>
            <button class="composer-icon" type="button" data-chat-attach aria-label="Прикрепить картинку" title="Картинка" ${muted ? 'disabled' : ''}>
              <i data-lucide="paperclip"></i>
            </button>
            <textarea id="chat-input" class="chat-input" rows="1"
                      placeholder="${muted ? 'Отправка сообщений заблокирована' : 'Сообщение...'}"
                      maxlength="600" enterkeyhint="send" aria-label="Сообщение" ${muted ? 'disabled' : ''}></textarea>
            <button class="composer-icon chat-mode" type="button" id="chat-mode"
                    aria-label="${state.chatMode === 'cam' ? 'Записать кружок: зажмите кнопку' : 'Записать голосовое: зажмите кнопку'}"
                    title="${state.chatMode === 'cam' ? 'Кружок · тап — микрофон, удержание — запись' : 'Голосовое · тап — камера, удержание — запись'}"
                    ${muted ? 'disabled' : ''}>
              <i data-lucide="${state.chatMode === 'cam' ? 'video' : 'mic'}"></i>
            </button>
            <button class="send-btn" type="submit" aria-label="Отправить" ${muted ? 'disabled' : ''}>
              <i data-lucide="${muted ? 'lock' : 'send-horizontal'}"></i>
            </button>
          </div>
          <div class="composer-record" id="chat-record" hidden>
            <span class="rec-dot" aria-hidden="true"></span>
            <span class="rec-time" id="rec-time">00:00</span>
            <span class="rec-label">запись…</span>
            <button class="rec-btn" type="button" id="rec-cancel" aria-label="Отменить запись" title="Отменить">
              <i data-lucide="trash-2"></i>
            </button>
            <button class="rec-btn send" type="button" id="rec-send" aria-label="Отправить голосовое" title="Отправить">
              <i data-lucide="check"></i>
            </button>
          </div>
        </form>
        </div>
        ${
          muted
            ? `<div class="mt-2 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2.5 text-[11.5px] leading-relaxed text-rose-100/85">
                 <b class="text-rose-200">${pen.type === 'ban' ? 'Бан' : 'Мут'}:</b> ${esc(pen.reason || 'без причины')}<br />
                 До окончания: <b>${esc(penaltyUntil(pen))}</b>
               </div>`
            : state.nick
              ? ''
              : `<p class="mt-2 text-center text-[10.5px] text-slate-500">Имя не задано — сообщение уйдёт от «Гостя».</p>`
        }
      </div>`;
  }

  // Умный скролл как в Telegram: держим низ только когда игрок читает низ,
  // а на истории не дёргаем ленту и копим счётчик новых сообщений.
  let chatPinned = true;
  let chatNewCount = 0;
  let chatPinOnce = true;
  const CHAT_BOTTOM_GAP = 120;

  function isChatNearBottom(box) {
    if (!box) return true;
    return box.scrollHeight - box.scrollTop - box.clientHeight < CHAT_BOTTOM_GAP;
  }

  function setChatNewCount(n) {
    chatNewCount = Math.max(0, Number(n) || 0);
    const badge = $('#chat-scroll-badge');
    if (!badge) return;
    badge.hidden = !chatNewCount;
    badge.textContent = chatNewCount > 9 ? '9+' : String(chatNewCount);
    const btn = $('#chat-scroll-down');
    if (btn) {
      btn.setAttribute(
        'aria-label',
        chatNewCount ? `Вниз, новых сообщений: ${chatNewCount}` : 'К последним сообщениям'
      );
    }
  }

  function updateScrollDown() {
    const box = $('#chat-scroll');
    const btn = $('#chat-scroll-down');
    if (!btn) return;
    if (!box) {
      btn.hidden = true;
      setChatNewCount(0);
      return;
    }
    const near = isChatNearBottom(box);
    btn.hidden = near;
    if (near) setChatNewCount(0);
  }

  function scrollChat() {
    const box = $('#chat-scroll');
    if (!box) return;
    // CSS scroll-behavior: smooth превращает прыжок в анимацию — на старте нужен мгновенный низ.
    const prev = box.style.scrollBehavior;
    box.style.scrollBehavior = 'auto';
    box.scrollTop = box.scrollHeight;
    box.style.scrollBehavior = prev;
  }

  // Низ нужен только при открытии чата, своей отправке и кнопке «Вниз».
  function pinChatBottom() {
    chatPinned = true;
    setChatNewCount(0);
    scrollChat();
    requestAnimationFrame(scrollChat);
    // Плееры и ленивые картинки меняют высоту ленты — добиваем низ после отрисовки.
    setTimeout(scrollChat, 120);
    setTimeout(scrollChat, 420);
    updateScrollDown();
  }

  // Полный перерендер ленты: на истории сохраняем позицию чтения.
  function restoreChatScroll(box, prevTop, wasNear) {
    if (!box) return;
    if (wasNear) {
      chatPinned = true;
      scrollChat();
      setChatNewCount(0);
    } else {
      box.scrollTop = prevTop;
    }
    updateScrollDown();
  }

  // ---------- Экранная клавиатура ----------
  // На телефоне нижний таб-бар убирается, а док ввода прижимается к клавиатуре.
  function chatComposerFocused() {
    const el = document.activeElement;
    return !!(el && el.closest && el.closest('.chat-dock'));
  }

  function syncKeyboard() {
    const vv = window.visualViewport;
    const inset = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
    const mobile = window.matchMedia('(max-width: 1023px)').matches;
    const onChat = state.tab === 'chat' && !!$('.chat-screen');
    const open = mobile && onChat && (chatComposerFocused() || inset > 120);
    document.body.classList.toggle('kb-open', open);
    document.body.style.setProperty('--kb-inset', open && inset ? `${inset}px` : '0px');
    if (open) requestAnimationFrame(pinChatBottom);
  }

  function bindKeyboardWatcher() {
    const vv = window.visualViewport;
    if (vv) {
      vv.addEventListener('resize', syncKeyboard);
      vv.addEventListener('scroll', syncKeyboard);
    }
    window.addEventListener('resize', syncKeyboard);
    window.addEventListener('orientationchange', syncKeyboard);
    document.addEventListener('focusin', syncKeyboard);
    document.addEventListener('focusout', () => setTimeout(syncKeyboard, 80));
    document.addEventListener('visibilitychange', syncKeyboard);
  }

  function renderMessages() {
    const box = $('#chat-scroll');
    if (!box) return;
    const prevTop = box.scrollTop;
    const wasNear = isChatNearBottom(box);
    const list = visibleMessages();
    box.innerHTML = list.length
      ? list.map((m, i, arr) => messageEl(m, i > 0 ? arr[i - 1] : null)).join('')
      : emptyState(
          activeChat() === 'test' ? 'Тест-чат пуст. Отправьте пробное сообщение.' : 'Сообщений пока нет. Напишите первым!',
          'messages-square'
        );
    icons();
    bindChatImages();
    bindCirclePlayers();
    restoreChatScroll(box, prevTop, wasNear);
  }

  // Скриншоты догружаются позже и «толкают» ленту — держим низ, если игрок был внизу.
  function bindChatImages() {
    const box = $('#chat-scroll');
    if (!box) return;
    $$('img', box).forEach((img) => {
      if (img.dataset.pinBound) return;
      img.dataset.pinBound = '1';
      img.addEventListener('load', () => {
        const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
        if (chatPinned || nearBottom) scrollChat();
      });
    });
  }

  /* ---------- Ответ на конкретное сообщение ---------- */
  function replySnippet(m) {
    const text = msgText(m).trim().replace(/\s+/g, ' ');
    if (m && circleRef(m)) return 'Видеосообщение';
    if (text) return text.slice(0, 120);
    if (m && m.media_type === 'audio') return 'Голосовое сообщение';
    if (m && m.media_type === 'image') return 'Фотография';
    return 'Сообщение';
  }

  function replyFields() {
    if (!state.replyTo) return {};
    return {
      reply_to_id: state.replyTo.id,
      reply_to_nick: state.replyTo.nick,
      reply_to_text: state.replyTo.text,
    };
  }

  function syncReplyBar() {
    const box = $('#chat-reply');
    if (!box) return;
    box.hidden = !state.replyTo;
    if (!state.replyTo) return;
    const nick = $('#chat-reply-nick');
    const text = $('#chat-reply-text');
    if (nick) nick.textContent = state.replyTo.nick;
    if (text) text.textContent = state.replyTo.text;
  }

  function startReply(id) {
    const m = (state.messages || []).find((x) => String(x.id) === String(id));
    if (!m) return;
    state.replyTo = { id: String(m.id), nick: m.nick || 'Гость', text: replySnippet(m) };
    syncReplyBar();
    hideMentions();
    $('#chat-input')?.focus();
  }

  function cancelReply() {
    state.replyTo = null;
    syncReplyBar();
  }

  function jumpToMessage(id) {
    const box = $('#chat-scroll');
    if (!box || !id) return;
    const target = Array.from(box.querySelectorAll('.msg')).find((el) => el.dataset.id === String(id));
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('msg-flash');
    void target.offsetWidth;
    target.classList.add('msg-flash');
    setTimeout(() => target.classList.remove('msg-flash'), 1600);
  }

  /* ---------- Автоподстановка упоминаний ---------- */
  function hideMentions() {
    const pop = $('#chat-mentions');
    if (pop) {
      pop.hidden = true;
      pop.innerHTML = '';
    }
    state.mentionStart = -1;
    state.mentionCaret = -1;
  }

  function mentionSuggestions(query) {
    const q = String(query || '').toLowerCase();
    const roles = MENTION_ROLES.filter((r) => !q || r.toLowerCase().startsWith(q));
    const seen = new Set();
    const nicks = [];
    (state.members || []).forEach((m) => {
      const nick = String(m.nick || '').trim();
      const key = nick.toLowerCase();
      if (!nick || seen.has(key) || (q && !key.startsWith(q))) return;
      seen.add(key);
      nicks.push(nick);
    });
    return { roles, nicks: nicks.slice(0, 6) };
  }

  function showMentions(input) {
    const pop = $('#chat-mentions');
    if (!pop) return;
    const caret = input.selectionStart == null ? input.value.length : input.selectionStart;
    const match = input.value.slice(0, caret).match(/@([A-Za-zА-Яа-яЁё0-9_-]*)$/);
    if (!match) {
      hideMentions();
      return;
    }
    const query = match[1];
    state.mentionStart = caret - query.length - 1;
    state.mentionCaret = caret;
    const { roles, nicks } = mentionSuggestions(query);
    if (!roles.length && !nicks.length) {
      hideMentions();
      return;
    }
    pop.innerHTML = [
      ...roles.map(
        (r) => `<button class="mention-item" type="button" data-mention="${esc(r)}">
            <span class="mention-at">@</span><span>${esc(r)}</span><span class="mention-tag">роль</span>
          </button>`
      ),
      ...nicks.map(
        (n) => `<button class="mention-item" type="button" data-mention="${esc(n)}">
            <span class="mention-at">@</span><span>${esc(n)}</span>
          </button>`
      ),
    ].join('');
    pop.hidden = false;
    setMentionActive(0);
  }

  function mentionButtons() {
    const pop = $('#chat-mentions');
    return pop && !pop.hidden ? Array.from(pop.querySelectorAll('.mention-item')) : [];
  }

  function setMentionActive(index) {
    const items = mentionButtons();
    if (!items.length) return;
    const i = Math.max(0, Math.min(items.length - 1, index));
    state.mentionActive = i;
    items.forEach((el, n) => el.classList.toggle('is-active', n === i));
    items[i].scrollIntoView({ block: 'nearest' });
  }

  function moveMention(delta) {
    const items = mentionButtons();
    if (!items.length) return false;
    const cur = items.findIndex((el) => el.classList.contains('is-active'));
    setMentionActive((cur < 0 ? 0 : cur + delta + items.length) % items.length);
    return true;
  }

  function chooseMention() {
    const items = mentionButtons();
    if (!items.length) return false;
    const cur = items.findIndex((el) => el.classList.contains('is-active'));
    const el = items[cur < 0 ? 0 : cur];
    if (!el) return false;
    insertMention(el.dataset.mention || '');
    return true;
  }

  // Поле ввода растёт под текст до 5 строк, дальше — внутренний скролл.
  function autoGrowComposer() {
    const input = $('#chat-input');
    if (!input) return;
    input.style.height = 'auto';
    const style = getComputedStyle(input);
    const line = parseFloat(style.lineHeight) || 20;
    const max = line * 5;
    input.style.height = Math.min(input.scrollHeight, max) + 'px';
    input.style.overflowY = input.scrollHeight > max + 1 ? 'auto' : 'hidden';
    const form = $('#chat-form');
    if (form) form.classList.toggle('has-text', !!input.value.trim());
  }

  function insertMention(nick) {
    const input = $('#chat-input');
    if (!input) return;
    const caret = state.mentionCaret >= 0 ? state.mentionCaret : input.selectionStart == null ? input.value.length : input.selectionStart;
    const start = state.mentionStart >= 0 ? state.mentionStart : caret;
    const token = `@${nick} `;
    input.value = input.value.slice(0, start) + token + input.value.slice(caret);
    const pos = start + token.length;
    input.setSelectionRange(pos, pos);
    hideMentions();
    autoGrowComposer();
    input.focus();
  }

  function appendMessage(m) {
    const box = $('#chat-scroll');
    if (!box) return;
    if ((isTestMsg(m) ? 'test' : 'general') !== activeChat()) return;
    const own = !!state.nick && String(m.nick || '').toLowerCase() === String(state.nick).toLowerCase();
    const near = isChatNearBottom(box);
    const empty = $('.border-dashed', box);
    if (empty) box.innerHTML = '';
    const idx = (state.messages || []).findIndex((x) => String(x.id) === String(m.id));
    const prev = idx > 0 ? state.messages[idx - 1] : null;
    // Вставка идёт в конец: существующая история не сдвигается, scrollTop сохраняется.
    box.insertAdjacentHTML('beforeend', messageEl(m, prev));
    icons();
    bindChatImages();
    bindCirclePlayers();
    if (own || near) {
      chatPinned = true;
      setChatNewCount(0);
      scrollChat();
      markChatRead();
    } else {
      // Игрок читает историю — не дёргаем ленту, только копим счётчик.
      setChatNewCount(chatNewCount + 1);
    }
    updateScrollDown();
  }

  async function sendMessage(text) {
    const body = String(text || '').trim();
    if (!body) return;
    const pen = myPenalty(['mute', 'ban']);
    if (pen) {
      toast(`Чат заблокирован до ${penaltyUntil(pen)}: ${pen.reason || 'без причины'}`, 'error', 3600);
      return;
    }
    const nick = state.nick || 'Гость';
    const payload = { nick, text: chatTag() + body, source: 'web', ...replyFields() };

    if (DEMO) {
      const m = { id: `local-${Date.now()}`, ...payload, created_at: new Date().toISOString() };
      state.messages.push(m);
      appendMessage(m);
      cancelReply();
      return;
    }

    const { data, error } = await sb.from('messages').insert(payload).select().single();
    if (error) {
      console.error('[chat insert]', error);
      toast('Не удалось отправить сообщение', 'error');
      return;
    }
    cancelReply();
    if (data && !state.messages.some((m) => m.id === data.id)) {
      state.messages.push(data);
      appendMessage(data);
    }
    sendChatPush(parseSticker(body) ? 'Стикер' : body);
  }

  /* ---------- Медиа в чате: картинки и голосовые ---------- */
  const CHAT_BUCKET = 'chat-media';
  const IMAGE_MAX_SIDE = 1280;
  const IMAGE_QUALITY = 0.8;
  const REC_MAX_SECONDS = 120;

  // Путь файла в бакете из публичной ссылки Supabase Storage.
  function storagePathFromUrl(publicUrl) {
    const s = String(publicUrl || '');
    const markers = [
      `/storage/v1/object/public/${CHAT_BUCKET}/`,
      `/storage/v1/object/sign/${CHAT_BUCKET}/`,
      `/storage/v1/object/authenticated/${CHAT_BUCKET}/`,
    ];
    for (const marker of markers) {
      const i = s.indexOf(marker);
      if (i !== -1) {
        return decodeURIComponent(s.slice(i + marker.length).split('?')[0].split('#')[0]);
      }
    }
    return '';
  }

  async function deleteStorageFileByUrl(publicUrl) {
    const path = storagePathFromUrl(publicUrl);
    if (!path || DEMO || !sb) return false;
    const { error } = await sb.storage.from(CHAT_BUCKET).remove([path]);
    if (error) {
      console.warn('[chat media remove]', path, error.message);
      return false;
    }
    return true;
  }

  // Supabase отдаёт папки элементами без id — обходим их рекурсивно.
  async function listChatFiles(prefix, depth) {
    if (!sb) return [];
    const dir = prefix || '';
    const level = depth || 0;
    const { data, error } = await sb.storage
      .from(CHAT_BUCKET)
      .list(dir, { limit: 1000, sortBy: { column: 'name', order: 'asc' } });
    if (error) throw new Error(error.message || 'ошибка Storage');
    const files = [];
    for (const item of data || []) {
      const path = dir ? `${dir}/${item.name}` : item.name;
      if (item.id) files.push(path);
      else if (level < 4) files.push(...(await listChatFiles(path, level + 1)));
    }
    return files;
  }

  async function removeChatFiles(paths) {
    if (!sb || !paths || !paths.length) return 0;
    let removed = 0;
    for (let i = 0; i < paths.length; i += 100) {
      const chunk = paths.slice(i, i + 100);
      const { data, error } = await sb.storage.from(CHAT_BUCKET).remove(chunk);
      if (error) {
        console.warn('[chat media clear]', error.message);
        continue;
      }
      removed += (data || []).length || chunk.length;
    }
    return removed;
  }

  /* ---------- Авто-очистка старых медиа (лимит Storage 1 ГБ) ---------- */
  const MEDIA_TTL_DAYS = 7;
  const MEDIA_PURGE_KEY = 'nl_media_purge_at';
  const MEDIA_PURGE_EVERY = 6 * 60 * 60 * 1000;

  function canPurgeMedia() {
    return ['elder', 'leader', 'dev'].includes(String(state.role || ''));
  }

  // Удаляет файлы медиа старше 7 дней. Сообщение без текста удаляется целиком,
  // сообщение с подписью остаётся, но без media_url.
  async function purgeOldMedia(force) {
    if (DEMO || !sb || !canPurgeMedia()) return 0;
    if (!force) {
      const last = Number(localStorage.getItem(MEDIA_PURGE_KEY) || 0);
      if (last && Date.now() - last < MEDIA_PURGE_EVERY) return 0;
    }
    localStorage.setItem(MEDIA_PURGE_KEY, String(Date.now()));

    const cutoff = new Date(Date.now() - MEDIA_TTL_DAYS * 86400000).toISOString();
    const { data, error } = await sb
      .from('messages')
      .select('id, text, media_url, created_at')
      .not('media_url', 'is', null)
      .lt('created_at', cutoff)
      .limit(200);
    if (error) {
      console.warn('[chat media purge]', error.message);
      return 0;
    }
    if (!data || !data.length) return 0;

    const dropIds = [];
    const clearIds = [];
    for (const m of data) {
      for (const mediaUrl of mediaUrls(m)) await deleteStorageFileByUrl(mediaUrl);
      if (String(m.text || '').trim()) clearIds.push(m.id);
      else dropIds.push(m.id);
    }

    if (clearIds.length) {
      const { data: upd, error: updErr } = await sb
        .from('messages')
        .update({ media_url: null, media_type: null })
        .in('id', clearIds)
        .select('id');
      // PostgREST при RLS-блокировке отвечает 200 и обновляет 0 строк.
      if (updErr || !upd || !upd.length) {
        console.warn('[chat media purge update]', updErr ? updErr.message : 'RLS блокирует UPDATE в messages');
        // Нет политики UPDATE — удаляем сообщения целиком, иначе в чате
        // останутся ссылки на уже удалённые файлы.
        const { data: fb, error: fbErr } = await sb.from('messages').delete().in('id', clearIds).select('id');
        if (fbErr) console.warn('[chat media purge fallback]', fbErr.message);
        else if (fb && fb.length) {
          dropIds.push(...clearIds);
          clearIds.length = 0;
        }
      }
    }
    if (dropIds.length) {
      const { error: delErr } = await sb.from('messages').delete().in('id', dropIds);
      if (delErr) console.warn('[chat media purge delete]', delErr.message);
    }

    const dropSet = new Set(dropIds.map(String));
    state.messages = (state.messages || []).filter((m) => !dropSet.has(String(m.id)));
    state.messages.forEach((m) => {
      if (clearIds.some((id) => String(id) === String(m.id))) {
        m.media_url = null;
        m.media_type = null;
      }
    });
    if (state.tab === 'chat') render();
    console.info(`[chat media purge] файлов: ${data.length}, сообщений удалено: ${dropIds.length}`);
    return data.length;
  }

  // Уменьшаем картинку до 1280px по длинной стороне и жмём в JPEG 0.8.
  function compressImage(file) {
    return new Promise((resolve, reject) => {
      const src = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round((img.width || 1) * scale));
          const h = Math.max(1, Math.round((img.height || 1) * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#0f172a'; // прозрачные PNG не превращаются в чёрные
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(
            (blob) => {
              URL.revokeObjectURL(src);
              if (blob) resolve(blob);
              else reject(new Error('не удалось сжать изображение'));
            },
            'image/jpeg',
            IMAGE_QUALITY
          );
        } catch (err) {
          URL.revokeObjectURL(src);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(src);
        reject(new Error('не удалось прочитать изображение'));
      };
      img.src = src;
    });
  }

  const IMAGE_BATCH_MAX = 10;

  function imagePreviewHtml() {
    return (state.pendingImages || [])
      .map(
        (p, i) => `<div class="chat-preview-item">
          <img src="${esc(p.url)}" alt="Фото ${i + 1}" />
          <button class="chat-preview-x" type="button" data-preview-remove="${i}" aria-label="Убрать фото ${i + 1}" title="Убрать">
            <i data-lucide="x"></i>
          </button>
        </div>`
      )
      .join('');
  }

  function syncImagePreview() {
    const box = $('#chat-preview');
    const list = $('#chat-preview-list');
    if (box) box.hidden = !(state.pendingImages || []).length;
    if (list) list.innerHTML = imagePreviewHtml();
    icons();
    autoGrowComposer();
  }

  // До 10 картинок за раз: скрепка (multiple), Ctrl+V и drag&drop.
  function addImages(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    let added = 0;
    let limitWarned = false;
    for (const file of list) {
      if (state.pendingImages.length >= IMAGE_BATCH_MAX) {
        if (!limitWarned) {
          toast(`Можно прикрепить не больше ${IMAGE_BATCH_MAX} фото`, 'error', 3200);
          limitWarned = true;
        }
        break;
      }
      if (!file || !/^image\//.test(file.type || '')) {
        toast('Можно выбрать только изображения', 'error', 2600);
        continue;
      }
      const gif = (file.type || '') === 'image/gif';
      if (gif && file.size > 8 * 1024 * 1024) {
        toast('GIF больше 8 МБ', 'error');
        continue;
      }
      if (!gif && file.size > 20 * 1024 * 1024) {
        toast('Картинка больше 20 МБ', 'error');
        continue;
      }
      state.pendingImages.push({ file, url: URL.createObjectURL(file) });
      added += 1;
    }
    if (!added) return;
    syncImagePreview();
    $('#chat-input')?.focus();
  }

  function removePendingImage(index) {
    const item = state.pendingImages[index];
    if (!item) return;
    if (item.url) URL.revokeObjectURL(item.url);
    state.pendingImages.splice(index, 1);
    syncImagePreview();
  }

  function clearImagePreview() {
    (state.pendingImages || []).forEach((p) => {
      if (p && p.url) URL.revokeObjectURL(p.url);
    });
    state.pendingImages = [];
    syncImagePreview();
  }

  // media_url хранит либо одну ссылку, либо JSON-массив ссылок (пачка фото).
  function mediaUrls(m) {
    const raw = String((m && m.media_url) || '').trim();
    if (!raw) return [];
    if (raw.charAt(0) === '[') {
      try {
        const list = JSON.parse(raw);
        return Array.isArray(list) ? list.filter((u) => typeof u === 'string' && u) : [];
      } catch (e) {
        return [];
      }
    }
    return [raw];
  }

  function mediaHtml(m) {
    if (!m) return '';
    if (circleRef(m)) return circleHtml(m);
    if (!m.media_url) return '';
    const url = esc(m.media_url);
    if (m.media_type === 'image') {
      const urls = mediaUrls(m);
      if (!urls.length) return '';
      // Одно фото — целиком, в естественных пропорциях, без кропа.
      if (urls.length === 1) {
        return `<img src="${esc(urls[0])}" alt="Фотография" loading="lazy" class="msg-photo" data-lightbox="${esc(urls[0])}" data-gallery-index="0" />`;
      }
      // Несколько фото — коллаж: 2 рядом, 3 (крупное сверху + два снизу), 4+ — сетка 2x2.
      const shown = urls.slice(0, 4);
      const hidden = urls.length - shown.length;
      return `<div class="msg-gallery msg-gallery-${Math.min(urls.length, 4)}">${shown
        .map(
          (u, i) => `<button type="button" class="msg-shot" data-lightbox="${esc(u)}" data-gallery-index="${i}" aria-label="Открыть фото ${i + 1}">
            <img src="${esc(u)}" alt="Фото ${i + 1}" loading="lazy" />
            ${hidden && i === shown.length - 1 ? `<span class="msg-shot-more">+${hidden}</span>` : ''}
          </button>`
        )
        .join('')}</div>`;
    }
    if (m.media_type === 'audio') {
      const bars = voiceBars(m.id)
        .map((h) => `<span class="voice-bar" style="height:${h}%"></span>`)
        .join('');
      return `
        <div class="voice mt-1.5" data-voice data-src="${url}" data-duration="0">
          <button class="voice-play" type="button" data-voice-play aria-label="Воспроизвести" title="Воспроизвести">
            <i data-lucide="play"></i>
          </button>
          <div class="voice-wave" data-voice-wave role="slider" tabindex="0"
               aria-label="Перемотка записи" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">${bars}</div>
          <span class="voice-time" data-voice-time>0:00</span>
          <button class="voice-rate" type="button" data-voice-rate aria-label="Скорость воспроизведения" title="Скорость">1x</button>
        </div>`;
    }
    return '';
  }

  /* ---------- Плеер голосовых в стиле ВК ---------- */
  // Один общий <audio> на всю страницу: одновременно играет только одно ГС.
  let voiceAudio = null;
  let voiceWrap = null;
  let voiceSeek = null; // доля, которую применим после загрузки метаданных
  const VOICE_RATES = [1, 1.5, 2];

  // Детерминированная «волна» по id сообщения: у каждого ГС свой рисунок.
  function voiceBars(id) {
    let h = 2166136261;
    const s = String(id == null ? 'voice' : id);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    let x = (h >>> 0) || 1;
    const out = [];
    for (let i = 0; i < 26; i++) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      out.push(24 + ((x >>> 15) % 77)); // высота 24–100 %
    }
    return out;
  }

  function voiceClock(sec) {
    const total = Math.max(0, Math.round(Number(sec) || 0));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  function ensureVoiceAudio() {
    if (voiceAudio) return voiceAudio;
    const el = new Audio();
    el.preload = 'metadata';
    el.addEventListener('loadedmetadata', () => {
      const wrap = voiceWrap;
      if (!wrap) return;
      const dur = Number.isFinite(el.duration) ? el.duration : 0;
      wrap.dataset.duration = String(dur);
      if (voiceSeek != null && dur) {
        el.currentTime = Math.max(0, Math.min(dur, voiceSeek * dur));
        voiceSeek = null;
      }
      paintVoice(wrap);
    });
    el.addEventListener('timeupdate', () => {
      if (voiceWrap) paintVoice(voiceWrap);
    });
    el.addEventListener('play', () => {
      if (voiceWrap) voiceIcons(voiceWrap, true);
    });
    el.addEventListener('pause', () => {
      if (!voiceWrap) return;
      voiceIcons(voiceWrap, false);
      paintVoice(voiceWrap);
    });
    el.addEventListener('ended', () => {
      const wrap = voiceWrap;
      if (!wrap) return;
      el.currentTime = 0;
      voiceIcons(wrap, false);
      paintVoice(wrap);
    });
    voiceAudio = el;
    return el;
  }

  function voiceIcons(wrap, playing) {
    if (!wrap) return;
    wrap.classList.toggle('playing', !!playing);
    const btn = wrap.querySelector('[data-voice-play]');
    if (!btn) return;
    btn.setAttribute('aria-label', playing ? 'Пауза' : 'Воспроизвести');
    btn.title = playing ? 'Пауза' : 'Воспроизвести';
    btn.innerHTML = `<i data-lucide="${playing ? 'pause' : 'play'}"></i>`;
    icons();
  }

  function paintVoice(wrap) {
    if (!wrap) return;
    const active = !!voiceAudio && voiceWrap === wrap;
    const dur = active && Number.isFinite(voiceAudio.duration) ? voiceAudio.duration : Number(wrap.dataset.duration || 0);
    const cur = active ? voiceAudio.currentTime : 0;
    const ratio = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
    const bars = wrap.querySelectorAll('.voice-bar');
    const lit = Math.round(ratio * bars.length);
    bars.forEach((bar, i) => bar.classList.toggle('on', i < lit));
    const time = wrap.querySelector('[data-voice-time]');
    if (time) time.textContent = voiceClock(dur > 0 ? Math.max(0, dur - cur) : 0);
    const wave = wrap.querySelector('[data-voice-wave]');
    if (wave) wave.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  }

  function stopVoice() {
    if (voiceAudio) {
      try {
        voiceAudio.pause();
      } catch (e) {
        /* ignore */
      }
    }
    if (voiceWrap) {
      voiceIcons(voiceWrap, false);
      paintVoice(voiceWrap);
    }
  }

  function stopVoiceInMessage(id) {
    if (!voiceWrap) return;
    const msg = voiceWrap.closest('[data-id]');
    if (msg && String(msg.dataset.id) === String(id)) stopVoice();
  }

  function toggleVoice(wrap) {
    if (!wrap) return;
    const url = wrap.dataset.src || '';
    if (!url) return;
    const el = ensureVoiceAudio();

    if (voiceWrap === wrap) {
      if (el.paused) {
        el.play().catch((err) => {
          console.warn('[voice play]', err);
          toast('Не удалось воспроизвести запись', 'error');
        });
      } else {
        el.pause();
      }
      return;
    }

    // Новое ГС ставит предыдущее на паузу.
    if (voiceWrap) {
      const prev = voiceWrap;
      try {
        el.pause();
      } catch (e) {
        /* ignore */
      }
      voiceIcons(prev, false);
      paintVoice(prev);
    }

    voiceWrap = wrap;
    voiceSeek = null;
    el.src = url;
    el.playbackRate = Number(wrap.dataset.rate || 1);
    paintVoice(wrap);
    el.play().catch((err) => {
      console.warn('[voice play]', err);
      toast('Не удалось воспроизвести запись', 'error');
    });
  }

  function seekVoice(wrap, ratio) {
    if (!wrap) return;
    const el = ensureVoiceAudio();
    const r = Math.max(0, Math.min(1, Number(ratio) || 0));

    if (voiceWrap !== wrap) {
      toggleVoice(wrap);
      voiceSeek = r; // применим после loadedmetadata
      return;
    }

    const dur = Number.isFinite(el.duration) ? el.duration : 0;
    if (dur > 0) {
      el.currentTime = Math.max(0, Math.min(dur - 0.05, r * dur));
      paintVoice(wrap);
    }
  }

  function nextVoiceRate(wrap) {
    if (!wrap) return;
    const cur = Number(wrap.dataset.rate || 1);
    const idx = VOICE_RATES.indexOf(cur);
    const next = VOICE_RATES[(idx + 1) % VOICE_RATES.length];
    wrap.dataset.rate = String(next);
    const btn = wrap.querySelector('[data-voice-rate]');
    if (btn) btn.textContent = `${next}x`;
    if (voiceWrap === wrap && voiceAudio) voiceAudio.playbackRate = next;
  }

  let lightboxGallery = [];
  let lightboxIndex = 0;

  function ensureLightbox() {
    let box = $('#lightbox');
    if (box) return box;
    box = document.createElement('div');
    box.id = 'lightbox';
    box.className = 'lightbox';
    box.innerHTML = `
      <span class="lightbox-counter" id="lightbox-counter"></span>
      <img alt="Просмотр изображения" />
      <button class="lightbox-nav prev" type="button" id="lightbox-prev" aria-label="Предыдущее фото" title="Назад">
        <i data-lucide="chevron-left"></i>
      </button>
      <button class="lightbox-nav next" type="button" id="lightbox-next" aria-label="Следующее фото" title="Вперёд">
        <i data-lucide="chevron-right"></i>
      </button>
      <button class="lightbox-x" type="button" id="lightbox-close" aria-label="Закрыть">
        <i data-lucide="x"></i>
      </button>`;
    document.body.appendChild(box);
    icons();
    return box;
  }

  function paintLightbox() {
    const box = $('#lightbox');
    if (!box) return;
    const total = lightboxGallery.length;
    const img = $('img', box);
    if (img) img.src = lightboxGallery[lightboxIndex] || '';
    const counter = $('#lightbox-counter', box);
    if (counter) counter.textContent = total > 1 ? `${lightboxIndex + 1} из ${total}` : '';
    box.classList.toggle('has-many', total > 1);
  }

  // gallery — все фото сообщения, index — на какое нажали.
  function openLightbox(url, gallery, index) {
    const urls = Array.isArray(gallery) && gallery.length ? gallery.slice() : url ? [url] : [];
    if (!urls.length) return;
    const box = ensureLightbox();
    lightboxGallery = urls;
    const i = Number(index);
    lightboxIndex = Number.isFinite(i) ? Math.max(0, Math.min(urls.length - 1, i)) : Math.max(0, urls.indexOf(url));
    if (!Number.isFinite(lightboxIndex) || lightboxIndex < 0) lightboxIndex = 0;
    paintLightbox();
    box.classList.add('open');
    document.body.classList.add('lightbox-open');
  }

  function stepLightbox(delta) {
    if (lightboxGallery.length < 2) return;
    lightboxIndex = (lightboxIndex + delta + lightboxGallery.length) % lightboxGallery.length;
    paintLightbox();
  }

  function closeLightbox() {
    const box = $('#lightbox');
    if (!box || !box.classList.contains('open')) return;
    box.classList.remove('open');
    box.classList.remove('has-many');
    document.body.classList.remove('lightbox-open');
    const img = $('img', box);
    if (img) img.removeAttribute('src');
    lightboxGallery = [];
    lightboxIndex = 0;
  }

  async function uploadChatMedia(blob, kind) {
    const type = blob.type || (kind === 'audio' ? 'audio/webm' : 'image/jpeg');
    let ext;
    if (kind === 'image') {
      ext = type.includes('webp')
        ? 'webp'
        : type.includes('png')
          ? 'png'
          : type.includes('gif')
            ? 'gif'
            : 'jpg';
    } else if (kind === 'circle') {
      ext = type.includes('mp4') ? 'mp4' : 'webm';
    } else if (type.includes('mp4')) {
      ext = 'm4a';
    } else if (type.includes('ogg')) {
      ext = 'ogg';
    } else {
      ext = 'webm';
    }
    const day = new Date().toISOString().slice(0, 10);
    const path = `${kind}/${day}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error } = await sb.storage.from(CHAT_BUCKET).upload(path, blob, {
      cacheControl: '31536000',
      contentType: type,
      upsert: false,
    });
    if (error) throw new Error(error.message || 'ошибка Storage');
    const { data } = sb.storage.from(CHAT_BUCKET).getPublicUrl(path);
    if (!data || !data.publicUrl) throw new Error('не удалось получить ссылку');
    return data.publicUrl;
  }

  // Загружает все выбранные фото и отправляет их одним сообщением-коллажем.
  async function sendImageBatch(items, caption) {
    const pen = myPenalty(['mute', 'ban']);
    if (pen) {
      toast(`Чат заблокирован до ${penaltyUntil(pen)}: ${pen.reason || 'без причины'}`, 'error', 3600);
      return;
    }
    const body = String(caption || '').trim().slice(0, 600);
    const nick = state.nick || 'Гость';
    toast(items.length > 1 ? `Загружаем ${items.length} фото…` : 'Загружаем картинку…', 'info', 2600);

    const urls = [];
    for (const item of items) {
      let blob = item.file;
      // GIF прогонять через canvas нельзя: анимация умрёт, уходит оригинальный файл.
      if ((item.file.type || '') !== 'image/gif') {
        try {
          blob = await compressImage(item.file);
        } catch (err) {
          console.warn('[chat image]', err);
        }
      }
      if (DEMO) {
        urls.push(URL.createObjectURL(blob));
        continue;
      }
      try {
        urls.push(await uploadChatMedia(blob, 'image'));
      } catch (err) {
        console.error('[chat upload]', err);
        toast(`Не удалось загрузить фото: ${err.message}`, 'error', 6000);
      }
    }
    if (!urls.length) return;

    const payload = {
      nick,
      text: chatTag() + body,
      source: 'web',
      media_url: urls.length === 1 ? urls[0] : JSON.stringify(urls),
      media_type: 'image',
      ...replyFields(),
    };

    if (DEMO) {
      const m = { id: `local-${Date.now()}`, ...payload, created_at: new Date().toISOString() };
      state.messages.push(m);
      appendMessage(m);
      cancelReply();
      return;
    }

    const { data, error } = await sb.from('messages').insert(payload).select().single();
    if (error) {
      console.error('[chat image insert]', error);
      toast(`Не удалось отправить сообщение: ${error.message}`, 'error', 6000);
      return;
    }
    cancelReply();
    if (data && !state.messages.some((m) => m.id === data.id)) {
      state.messages.push(data);
      appendMessage(data);
    }
    sendChatPush(urls.length > 1 ? `📷 Фотографии (${urls.length})` : '📷 Фотография');
  }

  async function sendMediaMessage(text, blob, kind, duration) {
    const pen = myPenalty(['mute', 'ban']);
    if (pen) {
      toast(`Чат заблокирован до ${penaltyUntil(pen)}: ${pen.reason || 'без причины'}`, 'error', 3600);
      return;
    }
    const body = String(text || '').trim().slice(0, 600);
    const nick = state.nick || 'Гость';
    toast(
      kind === 'audio' ? 'Отправляем голосовое…' : kind === 'circle' ? 'Отправляем кружок…' : 'Загружаем картинку…',
      'info',
      2200
    );

    let url = '';
    if (!DEMO) {
      try {
        url = await uploadChatMedia(blob, kind);
      } catch (err) {
        console.error('[chat upload]', err);
        toast(`Не удалось загрузить файл: ${err.message}`, 'error', 6000);
        return;
      }
    }

    if (DEMO) url = url || URL.createObjectURL(blob);
    // Кружок уходит текстовым маркером: база разрешает только image/audio в media_type.
    const payload =
      kind === 'circle'
        ? {
            nick,
            text: url
              ? chatTag() + `[circle:${url}|${Math.max(1, Math.round(Number(duration) || 0))}]`
              : '',
            source: 'web',
            media_url: null,
            media_type: null,
            ...replyFields(),
          }
        : {
            nick,
            text: chatTag() + body,
            source: 'web',
            media_url: url || null,
            media_type: kind,
            ...replyFields(),
          };

    if (DEMO) {
      const m = {
        id: `local-${Date.now()}`,
        ...payload,
        media_url: kind === 'circle' ? null : url || URL.createObjectURL(blob),
        created_at: new Date().toISOString(),
      };
      state.messages.push(m);
      appendMessage(m);
      cancelReply();
      return;
    }

    const { data, error } = await sb.from('messages').insert(payload).select().single();
    if (error) {
      console.error('[chat media insert]', error);
      toast(`Не удалось отправить сообщение: ${error.message}`, 'error', 6000);
      return;
    }
    cancelReply();
    if (data && !state.messages.some((m) => m.id === data.id)) {
      state.messages.push(data);
      appendMessage(data);
    }
    sendChatPush(
      kind === 'audio' ? '🎤 Голосовое сообщение' : kind === 'circle' ? '🎬 Видеосообщение' : '📷 Фотография'
    );
  }

  /* ---------- Запись голосового сообщения ---------- */
  let recording = null;

  function audioMime() {
    if (typeof MediaRecorder === 'undefined') return '';
    const list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    for (const type of list) {
      try {
        if (MediaRecorder.isTypeSupported(type)) return type;
      } catch (e) {
        /* ignore */
      }
    }
    return '';
  }

  function recClock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const mm = String(Math.floor(total / 60)).padStart(2, '0');
    const ss = String(total % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function setRecordingUi(on) {
    const form = $('#chat-form');
    if (form) form.classList.toggle('recording', on);
    const main = $('.composer-main');
    const panel = $('#chat-record');
    if (main) main.hidden = on;
    if (panel) panel.hidden = !on;
    const timeEl = $('#rec-time');
    if (timeEl) timeEl.textContent = '00:00';
  }

  async function startRecording() {
    if (recording) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast('Браузер не поддерживает запись голоса', 'error');
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      console.error('[rec mic]', err);
      toast('Нет доступа к микрофону', 'error');
      return;
    }
    const mime = audioMime();
    let recorder;
    try {
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch (err) {
      console.error('[rec recorder]', err);
      stream.getTracks().forEach((t) => t.stop());
      toast('Не удалось начать запись', 'error');
      return;
    }
    const r = { recorder, stream, chunks: [], timer: null, started: Date.now(), cancelled: false, quiet: false };
    recording = r;
    // Палец уже отпущен, пока браузер ждал доступ к микрофону: не пишем вхолостую.
    if (micHoldUpAt && Date.now() - micHoldUpAt > 700) {
      cancelRecording({ quiet: true });
    }
    recorder.addEventListener('dataavailable', (ev) => {
      if (ev.data && ev.data.size) r.chunks.push(ev.data);
    });
    recorder.addEventListener('stop', () => finishRecording(r));
    recorder.start();
    setRecordingUi(true);
    r.timer = setInterval(() => {
      if (recording !== r) return;
      const el = $('#rec-time');
      if (el) el.textContent = recClock(Date.now() - r.started);
      if (Date.now() - r.started > REC_MAX_SECONDS * 1000) stopRecording();
    }, 200);
  }

  function stopRecording() {
    if (!recording) return;
    const r = recording;
    if (r.timer) {
      clearInterval(r.timer);
      r.timer = null;
    }
    try {
      if (r.recorder.state !== 'inactive') r.recorder.stop();
    } catch (e) {
      /* ignore */
    }
  }

  function cancelRecording(opts) {
    if (!recording) return;
    recording.cancelled = true;
    recording.quiet = !!(opts && opts.quiet);
    stopRecording();
  }

  async function finishRecording(r) {
    if (recording === r) recording = null;
    if (r.timer) {
      clearInterval(r.timer);
      r.timer = null;
    }
    if (r.stream) r.stream.getTracks().forEach((t) => t.stop());
    setRecordingUi(false);
    if (r.cancelled) {
      if (!r.quiet) toast('Запись отменена', 'info', 2200);
      return;
    }
    const type = r.recorder.mimeType || 'audio/webm';
    const blob = new Blob(r.chunks, { type });
    if (!blob.size) {
      toast('Запись пустая', 'error');
      return;
    }
    await sendMediaMessage('', blob, 'audio');
  }

  /* ---------- Видеосообщения «кружочки» (2.0.0, логика Telegram) ---------- */
  const CIRCLE_MAX_SECONDS = 20;
  const CIRCLE_SIZE = 240;
  const CIRCLE_CAPTURE_FPS = 24;
  const CIRCLE_TTL_MS = 24 * 60 * 60 * 1000;
  const CIRCLE_PURGE_KEY = 'nl_circle_purge_at';
  const CIRCLE_PURGE_EVERY = 10 * 60 * 1000;
  const CIRCLE_RING_LEN = 2 * Math.PI * 47;
  const CIRCLE_DRAG_CANCEL = 90;
  const CIRCLE_DRAG_LOCK = 70;
  const CIRCLE_HOLD_DELAY = 170;
  const CIRCLE_MIN_MS = 1000;
  let circleRec = null;
  let circlePurgeTimer = 0;
  let circleObserver = null;
  let circleGesture = null;
  let modePress = null;
  let micHoldUpAt = 0;

  // Кружок живёт в тексте сообщения: [circle:<url>]. База разрешает в media_type
  // только image/audio, поэтому маркер избавляет от миграции схемы.
  function circleRef(m) {
    const raw = msgText(m).trim();
    if (raw === '[circle-expired]') return { expired: true, url: '', duration: 0 };
    const match = raw.match(/^\[circle:(\S+?)(?:\|([\d.]+))?\]$/i);
    return match ? { expired: false, url: match[1], duration: Number(match[2]) || 0 } : null;
  }

  function circleExpiredHtml() {
    return '<span class="circle-expired"><i data-lucide="video-off"></i>Видеосообщение истекло</span>';
  }

  // Кружок старше 24 часов прячем сразу, даже если файл ещё не удалён из Storage.
  function circleHtml(m) {
    const ref = circleRef(m);
    if (!ref) return '';
    const posted = new Date(m.created_at || 0).getTime();
    if (ref.expired || !ref.url || !posted || Date.now() - posted >= CIRCLE_TTL_MS) return circleExpiredHtml();
    const url = esc(ref.url);
    return `
      <div class="msg-circle" data-circle data-src="${url}" data-duration="${ref.duration || 0}" role="button" tabindex="0" aria-label="Видеосообщение — включить звук">
        <video class="circle-video" src="${url}" playsinline muted loop autoplay preload="metadata"></video>
        <span class="circle-ring" aria-hidden="true">
          <svg viewBox="0 0 100 100">
            <circle class="circle-ring-track" cx="50" cy="50" r="47"></circle>
            <circle class="circle-ring-bar" cx="50" cy="50" r="47"></circle>
          </svg>
        </span>
        <span class="circle-time" data-circle-time>0:00</span>
        <span class="circle-sound" data-circle-sound><i data-lucide="volume-x"></i></span>
      </div>`;
  }

  function circleVideoOf(wrap) {
    return wrap ? $('video.circle-video', wrap) : null;
  }

  function paintCircle(wrap) {
    if (!wrap) return;
    const v = circleVideoOf(wrap);
    if (!v) return;
    const stored = Number(wrap.dataset.duration || 0);
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : stored;
    const ratio = dur ? Math.max(0, Math.min(1, (v.currentTime || 0) / dur)) : 0;
    wrap.style.setProperty('--circle-dash', String(CIRCLE_RING_LEN - CIRCLE_RING_LEN * ratio));
    const t = wrap.querySelector('[data-circle-time]');
    if (t) t.textContent = voiceClock(v.currentTime || 0);
  }

  function paintCircleSound(wrap, on) {
    if (!wrap) return;
    wrap.classList.toggle('sound-on', !!on);
    const badge = wrap.querySelector('[data-circle-sound]');
    if (badge) {
      badge.innerHTML = `<i data-lucide="${on ? 'volume-2' : 'volume-x'}"></i>`;
      icons();
    }
  }

  // Возврат к обычному режиму: маленький круг, без звука, зациклён.
  function resetCircleToLoop(wrap) {
    const v = circleVideoOf(wrap);
    if (!v) return;
    try {
      v.pause();
    } catch (e) {
      /* ignore */
    }
    v.muted = true;
    v.loop = true;
    try {
      v.currentTime = 0;
    } catch (e) {
      /* ignore */
    }
    wrap.classList.remove('sound-on', 'circle-expanded', 'circle-paused');
    paintCircleSound(wrap, false);
    paintCircle(wrap);
    v.play().catch(() => {});
  }

  // Тап по кружку: разворот до 240px, звук с начала, кольцо прогресса.
  // Повторный тап — пауза, ещё один — продолжить. Конец — снова бесшумный луп.
  function toggleCircleSound(wrap) {
    const v = circleVideoOf(wrap);
    if (!v) return;
    if (!wrap.classList.contains('sound-on')) {
      $$('#chat-scroll [data-circle]').forEach((other) => {
        if (other !== wrap) resetCircleToLoop(other);
      });
      wrap.classList.add('circle-expanded', 'sound-on');
      wrap.classList.remove('circle-paused');
      v.loop = false;
      v.muted = false;
      try {
        v.currentTime = 0;
      } catch (e) {
        /* ignore */
      }
      paintCircleSound(wrap, true);
      paintCircle(wrap);
      v.play().catch(() => {
        toast('Не удалось включить звук — нажмите ещё раз', 'error', 2600);
      });
      return;
    }
    if (!v.paused) {
      v.pause();
      wrap.classList.add('circle-paused');
      return;
    }
    wrap.classList.remove('circle-paused');
    v.play().catch(() => {});
  }

  // Играем только видимые кружки без звука.
  function bindCirclePlayers() {
    if (circleObserver) {
      circleObserver.disconnect();
      circleObserver = null;
    }
    const wraps = $$('#chat-scroll [data-circle]');
    if (!wraps.length) return;
    wraps.forEach((wrap) => {
      if (wrap.dataset.circleBound) return;
      wrap.dataset.circleBound = '1';
      const v = circleVideoOf(wrap);
      if (!v) return;
      v.addEventListener('timeupdate', () => paintCircle(wrap));
      v.addEventListener('loadedmetadata', () => paintCircle(wrap));
      v.addEventListener('ended', () => resetCircleToLoop(wrap));
    });
    if (!('IntersectionObserver' in window)) {
      wraps.forEach((wrap) => {
        const v = circleVideoOf(wrap);
        if (v) v.play().catch(() => {});
      });
      return;
    }
    circleObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          const v = circleVideoOf(entry.target);
          if (!v) return;
          if (entry.isIntersecting) {
            if (v.muted) v.play().catch(() => {});
          } else {
            v.pause();
          }
        });
      },
      { threshold: 0.2 }
    );
    wraps.forEach((wrap) => circleObserver.observe(wrap));
  }

  // Удаляем видеофайл через 24 часа и оставляем компактную заглушку.
  async function purgeExpiredCircles(force) {
    if (DEMO || !sb) return 0;
    if (!force) {
      const last = Number(localStorage.getItem(CIRCLE_PURGE_KEY) || 0);
      if (last && Date.now() - last < CIRCLE_PURGE_EVERY) return 0;
    }
    localStorage.setItem(CIRCLE_PURGE_KEY, String(Date.now()));
    const cutoff = new Date(Date.now() - CIRCLE_TTL_MS).toISOString();
    const { data, error } = await sb
      .from('messages')
      .select('id, text, created_at')
      .like('text', '[circle:%')
      .lt('created_at', cutoff)
      .limit(200);
    if (error) {
      console.warn('[circle purge]', error.message);
      return 0;
    }
    if (!data || !data.length) return 0;

    const ids = [];
    for (const m of data) {
      const ref = circleRef(m);
      if (ref && ref.url) await deleteStorageFileByUrl(ref.url);
      ids.push(m.id);
    }
    // Метку тест-канала сохраняем, иначе кружок «переедет» в общий чат.
    const testIds = [];
    const generalIds = [];
    for (const m of data) {
      if (!ids.some((id) => String(id) === String(m.id))) continue;
      (isTestMsg(m) ? testIds : generalIds).push(m.id);
    }
    const updated = [];
    let updErr = null;
    for (const group of [
      { list: generalIds, text: '[circle-expired]' },
      { list: testIds, text: TEST_TAG + '[circle-expired]' },
    ]) {
      if (!group.list.length) continue;
      const { data: upd, error: updateError } = await sb
        .from('messages')
        .update({ text: group.text })
        .in('id', group.list)
        .select('id');
      if (updateError) updErr = updateError;
      if (upd && upd.length) updated.push(...upd);
    }
    if (updErr || !updated.length) {
      // Нет политики UPDATE — убираем строку целиком, чтобы не осталось битой ссылки.
      const { error: delErr } = await sb.from('messages').delete().in('id', ids);
      if (delErr) console.warn('[circle purge delete]', delErr.message);
      else state.messages = (state.messages || []).filter((m) => !ids.some((id) => String(id) === String(m.id)));
    }
    state.messages.forEach((m) => {
      if (!ids.some((id) => String(id) === String(m.id))) return;
      m.text = (isTestMsg(m) ? TEST_TAG : '') + '[circle-expired]';
    });
    if (state.tab === 'chat') render();
    console.info(`[circle purge] истекло видеосообщений: ${ids.length}`);
    return ids.length;
  }

  /* ---------- Универсальная кнопка: микрофон / камера ---------- */
  function chatMode() {
    return state.chatMode === 'cam' ? 'cam' : 'mic';
  }

  function paintChatMode(btn) {
    const el = btn || $('#chat-mode');
    if (!el) return;
    const cam = chatMode() === 'cam';
    el.innerHTML = `<i data-lucide="${cam ? 'video' : 'mic'}"></i>`;
    el.title = cam ? 'Кружок · тап — микрофон, удержание — запись' : 'Голосовое · тап — камера, удержание — запись';
    el.setAttribute('aria-label', cam ? 'Записать кружок: зажмите кнопку' : 'Записать голосовое: зажмите кнопку');
    icons();
  }

  function toggleChatMode() {
    state.chatMode = chatMode() === 'cam' ? 'mic' : 'cam';
    try {
      localStorage.setItem('nl_chat_mode', state.chatMode);
    } catch (e) {
      /* ignore */
    }
    paintChatMode();
  }

  /* ---------- Оверлей записи ---------- */
  function ensureCircleUi() {
    let box = $('#circle-rec');
    if (box) return box;
    box = document.createElement('div');
    box.id = 'circle-rec';
    box.className = 'circle-rec';
    box.hidden = true;
    box.innerHTML = `
      <div class="circle-stage" id="circle-stage">
        <div class="circle-rec-frame" id="circle-frame">
          <video id="circle-preview" playsinline muted autoplay></video>
          <span class="circle-rec-ring" aria-hidden="true">
            <svg viewBox="0 0 100 100">
              <circle class="circle-rec-track" cx="50" cy="50" r="47"></circle>
              <circle class="circle-rec-bar" cx="50" cy="50" r="47"></circle>
            </svg>
          </span>
          <span class="circle-rec-time" id="circle-rec-time">0:00</span>
        </div>
        <p class="circle-rec-hint" id="circle-rec-hint"><b>‹</b> влево — отмена&nbsp;&nbsp;·&nbsp;&nbsp;вверх — закрепить</p>
        <div class="circle-rec-actions" id="circle-rec-actions" hidden>
          <button class="circle-act danger" type="button" id="circle-cancel" aria-label="Отменить запись" title="Отмена">
            <i data-lucide="trash-2"></i>
          </button>
          <button class="circle-act" type="button" id="circle-flip" aria-label="Сменить камеру" title="Сменить камеру" hidden>
            <i data-lucide="refresh-cw"></i>
          </button>
          <button class="circle-act send" type="button" id="circle-send" aria-label="Отправить кружок" title="Отправить">
            <i data-lucide="send-horizontal"></i>
          </button>
        </div>
      </div>`;
    // Оверлей живёт вне #view, поэтому кнопки слушаем на нём самом.
    box.addEventListener('click', (e) => {
      if (e.target.closest('#circle-cancel')) finishCircle(false);
      else if (e.target.closest('#circle-send')) finishCircle(true);
      else if (e.target.closest('#circle-flip')) flipCircleCamera(circleRec);
    });
    // Двойной тап по самому кругу — переворот камеры без разрыва записи.
    const frame = $('#circle-frame', box);
    let lastTap = 0;
    frame.addEventListener('click', () => {
      const now = Date.now();
      if (now - lastTap < 380) {
        flipCircleCamera(circleRec);
        lastTap = 0;
        return;
      }
      lastTap = now;
    });
    document.body.appendChild(box);
    icons();
    return box;
  }

  function setCircleUi(on) {
    const box = ensureCircleUi();
    box.hidden = !on;
    box.classList.remove('locked');
    box.style.removeProperty('--circle-cancel');
    const stage = $('#circle-stage', box);
    if (stage) stage.style.transform = '';
    const actions = $('#circle-rec-actions', box);
    if (actions) actions.hidden = true;
    const hint = $('#circle-rec-hint', box);
    if (hint) hint.hidden = false;
    document.body.classList.toggle('circle-rec-open', !!on);
    const t = $('#circle-rec-time');
    if (t) t.textContent = '0:00';
    const bar = $('.circle-rec-bar', box);
    if (bar) bar.style.strokeDashoffset = String(CIRCLE_RING_LEN);
    if (on) icons();
  }

  function lockCircle(r, quiet) {
    if (!r || r.done) return;
    r.locked = true;
    const box = $('#circle-rec');
    if (!box) return;
    box.classList.add('locked');
    box.style.removeProperty('--circle-cancel');
    const stage = $('#circle-stage');
    if (stage) stage.style.transform = '';
    const actions = $('#circle-rec-actions');
    if (actions) actions.hidden = false;
    const hint = $('#circle-rec-hint');
    if (hint) hint.hidden = true;
    icons();
    if (!quiet) toast('Запись закреплена — отпустите палец', 'info', 1600);
  }

  function circleDrag(dx, dy) {
    const stage = $('#circle-stage');
    if (stage) {
      const tx = Math.max(-110, Math.min(30, dx * 0.35));
      const ty = Math.max(-80, Math.min(30, dy * 0.35));
      stage.style.transform = `translate(${tx}px, ${ty}px)`;
    }
    const box = $('#circle-rec');
    if (box) box.style.setProperty('--circle-cancel', String(Math.max(0, Math.min(1, -dx / CIRCLE_DRAG_CANCEL))));
  }

  function stopCircleStreams(r) {
    if (!r) return;
    if (r.raf) cancelAnimationFrame(r.raf);
    r.raf = 0;
    if (r.timer) {
      clearInterval(r.timer);
      r.timer = 0;
    }
    if (r.stream) r.stream.getTracks().forEach((t) => t.stop());
    if (r.videoStream) r.videoStream.getTracks().forEach((t) => t.stop());
    if (r.source) {
      r.source.pause();
      r.source.srcObject = null;
    }
    const preview = $('#circle-preview');
    if (preview) preview.srcObject = null;
  }

  function finishCircle(send, quiet) {
    const r = circleRec;
    if (!r || r.done) return;
    r.done = true;
    r.cancelled = !send;
    circleRec = null;
    stopCircleStreams(r);
    setCircleUi(false);
    try {
      if (r.recorder && r.recorder.state !== 'inactive') r.recorder.stop();
    } catch (e) {
      /* ignore */
    }
    if (!send && !quiet) toast('Запись отменена', 'info', 2000);
  }

  // Отпустили палец без свайпов: короткий кружок отменяем, остальное отправляем.
  function circleRelease() {
    const r = circleRec;
    if (!r || r.done || r.locked) return;
    if (Date.now() - r.started < CIRCLE_MIN_MS) {
      toast('Кружок слишком короткий', 'info', 1800);
      finishCircle(false, true);
      return;
    }
    finishCircle(true);
  }

  async function finishCircleUpload(r) {
    if (!r || r.cancelled) return;
    const type = (r.recorder && r.recorder.mimeType) || 'video/webm';
    const blob = new Blob(r.chunks, { type });
    if (!blob.size) {
      toast('Запись пустая', 'error');
      return;
    }
    if (blob.size > 1.5 * 1024 * 1024) console.warn('[circle size]', Math.round(blob.size / 1024), 'КБ');
    const seconds = Math.max(1, Math.min(CIRCLE_MAX_SECONDS, Math.round((Date.now() - r.started) / 1000)));
    await sendMediaMessage('', blob, 'circle', seconds);
  }

  function circleMime() {
    if (typeof MediaRecorder === 'undefined') return '';
    const list = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
    for (const type of list) {
      try {
        if (MediaRecorder.isTypeSupported(type)) return type;
      } catch (e) {
        /* ignore */
      }
    }
    return '';
  }

  async function circleCameraCount() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      return list.filter((d) => d.kind === 'videoinput').length;
    } catch (e) {
      return 0;
    }
  }

  // Фронтальная — по умолчанию; задняя — exact environment с откатом на обычный.
  async function circleVideoStream(facing) {
    const ideal = {
      width: { ideal: CIRCLE_SIZE },
      height: { ideal: CIRCLE_SIZE },
      frameRate: { ideal: CIRCLE_CAPTURE_FPS, max: CIRCLE_CAPTURE_FPS },
    };
    const variants =
      facing === 'environment'
        ? [{ facingMode: { exact: 'environment' }, ...ideal }, { facingMode: 'environment', ...ideal }]
        : [{ facingMode: 'user', ...ideal }];
    let lastErr = null;
    for (const video of variants) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: false, video });
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('камера недоступна');
  }

  function paintCircleFacing(r) {
    const user = !r || r.facing === 'user';
    const frame = $('.circle-rec-frame');
    if (frame) frame.classList.toggle('mirrored', user);
    const preview = $('#circle-preview');
    if (preview) preview.classList.toggle('mirrored', user);
    const btn = $('#circle-flip');
    if (btn) {
      btn.title = user ? 'Переключить на основную камеру' : 'Переключить на фронтальную камеру';
      btn.setAttribute('aria-label', btn.title);
    }
  }

  // Меняем камеру прямо во время записи: MediaRecorder читает canvas,
  // поэтому достаточно подменить источник картинки, запись не прерывается.
  async function flipCircleCamera(r) {
    if (!r || r.done || r.switching) return;
    r.switching = true;
    const btn = $('#circle-flip');
    if (btn) btn.classList.add('busy');
    const next = r.facing === 'user' ? 'environment' : 'user';
    try {
      const nextStream = await circleVideoStream(next);
      if (circleRec !== r || r.done) {
        nextStream.getTracks().forEach((t) => t.stop());
        return;
      }
      // Останавливаем только старое видео: аудиодорожка записи остаётся той же.
      if (r.videoStream) r.videoStream.getVideoTracks().forEach((t) => t.stop());
      else if (r.stream) r.stream.getVideoTracks().forEach((t) => t.stop());

      const source = document.createElement('video');
      source.muted = true;
      source.playsInline = true;
      source.srcObject = nextStream;
      try {
        await source.play();
      } catch (e) {
        /* кадр появится в цикле отрисовки */
      }
      if (circleRec !== r || r.done) {
        nextStream.getTracks().forEach((t) => t.stop());
        return;
      }

      const oldSource = r.source;
      r.videoStream = nextStream;
      r.source = source;
      r.facing = next;
      if (oldSource) {
        oldSource.pause();
        oldSource.srcObject = null;
      }
      const preview = $('#circle-preview');
      if (preview) {
        preview.srcObject = nextStream;
        preview.play().catch(() => {});
      }
      paintCircleFacing(r);
    } catch (err) {
      console.warn('[circle flip]', err);
      toast('Не удалось переключить камеру', 'error', 2800);
    } finally {
      r.switching = false;
      if (btn) btn.classList.remove('busy');
    }
  }

  async function startCircleRecording() {
    if (circleRec) return;
    const pen = myPenalty(['mute', 'ban']);
    if (pen) {
      toast(`Чат заблокирован до ${penaltyUntil(pen)}: ${pen.reason || 'без причины'}`, 'error', 3600);
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast('Браузер не поддерживает запись видео', 'error');
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: {
          facingMode: 'user',
          width: { ideal: CIRCLE_SIZE },
          height: { ideal: CIRCLE_SIZE },
          frameRate: { ideal: CIRCLE_CAPTURE_FPS, max: CIRCLE_CAPTURE_FPS },
        },
      });
    } catch (err) {
      console.error('[circle camera]', err);
      toast('Нет доступа к камере или микрофону', 'error');
      return;
    }

    const box = ensureCircleUi();
    const preview = $('#circle-preview', box);
    if (preview) {
      preview.srcObject = stream;
      preview.play().catch(() => {});
    }
    const flipBtn = $('#circle-flip', box);
    if (flipBtn) flipBtn.hidden = (await circleCameraCount()) < 2;

    const canvas = document.createElement('canvas');
    canvas.width = CIRCLE_SIZE;
    canvas.height = CIRCLE_SIZE;
    const ctx = canvas.getContext('2d');
    const source = document.createElement('video');
    source.muted = true;
    source.playsInline = true;
    source.srcObject = stream;
    try {
      await source.play();
    } catch (e) {
      /* первый кадр подтянется в цикле отрисовки */
    }

    const r = {
      stream,
      videoStream: null,
      source,
      facing: 'user',
      switching: false,
      locked: false,
      recorder: null,
      chunks: [],
      started: Date.now(),
      raf: 0,
      timer: 0,
      cancelled: false,
      done: false,
    };
    circleRec = r;
    paintCircleFacing(r);

    // Квадрат 240x240 по центру кадра. Фронтальную камеру зеркалим,
    // основную — нет, чтобы текст в кадре читался нормально.
    const draw = () => {
      if (circleRec !== r) return;
      const src = r.source;
      const vw = (src && src.videoWidth) || CIRCLE_SIZE;
      const vh = (src && src.videoHeight) || CIRCLE_SIZE;
      const side = Math.min(vw, vh) || CIRCLE_SIZE;
      ctx.save();
      if (r.facing === 'user') {
        ctx.translate(CIRCLE_SIZE, 0);
        ctx.scale(-1, 1);
      }
      if (src && src.readyState >= 2) {
        ctx.drawImage(src, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, CIRCLE_SIZE, CIRCLE_SIZE);
      }
      ctx.restore();
      r.raf = requestAnimationFrame(draw);
    };
    draw();

    const canvasStream = canvas.captureStream(CIRCLE_CAPTURE_FPS);
    const mixed = new MediaStream();
    canvasStream.getVideoTracks().forEach((t) => mixed.addTrack(t));
    stream.getAudioTracks().forEach((t) => mixed.addTrack(t));

    const mime = circleMime();
    const opts = { videoBitsPerSecond: 350000, audioBitsPerSecond: 48000 };
    try {
      r.recorder = mime
        ? new MediaRecorder(mixed, { ...opts, mimeType: mime })
        : new MediaRecorder(mixed, opts);
    } catch (err) {
      console.error('[circle recorder]', err);
      stopCircleStreams(r);
      circleRec = null;
      setCircleUi(false);
      toast('Не удалось начать запись видео', 'error');
      return;
    }
    r.recorder.addEventListener('dataavailable', (ev) => {
      if (ev.data && ev.data.size) r.chunks.push(ev.data);
    });
    r.recorder.addEventListener('stop', () => finishCircleUpload(r));
    r.recorder.start();

    setCircleUi(true);
    paintCircleFacing(r);
    if (!circleGesture) lockCircle(r, true);
    r.timer = setInterval(() => {
      if (circleRec !== r) return;
      const elapsed = Date.now() - r.started;
      const el = $('#circle-rec-time');
      if (el) el.textContent = recClock(elapsed);
      const bar = $('.circle-rec-bar');
      if (bar) {
        const ratio = Math.min(1, elapsed / (CIRCLE_MAX_SECONDS * 1000));
        bar.style.strokeDashoffset = String(CIRCLE_RING_LEN - CIRCLE_RING_LEN * ratio);
      }
      if (elapsed >= CIRCLE_MAX_SECONDS * 1000) finishCircle(true);
    }, 100);
  }

  /* ---------- Жесты универсальной кнопки ---------- */
  function endModePress(e, cancelled) {
    if (!modePress || (e && e.pointerId !== modePress.pointerId)) return;
    const p = modePress;
    modePress = null;
    if (p.timer) clearTimeout(p.timer);
    if (!p.started) {
      if (!p.moved && !cancelled && Date.now() - p.at < 600) toggleChatMode();
      return;
    }
    if (p.mode === 'cam') {
      circleGesture = null;
      if (cancelled) {
        if (circleRec) finishCircle(false, true);
        return;
      }
      circleRelease();
      return;
    }
    micHoldUpAt = Date.now();
    if (cancelled) {
      if (recording) cancelRecording({ quiet: true });
      return;
    }
    if (!recording) return;
    const held = Date.now() - recording.started;
    if (held < CIRCLE_MIN_MS) cancelRecording({ quiet: false });
    else stopRecording();
  }

  document.addEventListener(
    'pointerdown',
    (e) => {
      const btn = e.target.closest && e.target.closest('#chat-mode');
      if (!btn || btn.disabled || e.button === 2) return;
      e.preventDefault();
      try {
        btn.setPointerCapture(e.pointerId);
      } catch (err) {
        /* ignore */
      }
      modePress = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        at: Date.now(),
        mode: chatMode(),
        started: false,
        moved: false,
        timer: 0,
      };
      micHoldUpAt = 0;
      modePress.timer = setTimeout(() => {
        if (!modePress || modePress.pointerId !== e.pointerId) return;
        modePress.started = true;
        if (modePress.mode === 'cam') {
          circleGesture = { active: true };
          startCircleRecording();
        } else {
          startRecording();
        }
      }, CIRCLE_HOLD_DELAY);
    },
    { passive: false }
  );

  document.addEventListener('pointermove', (e) => {
    if (!modePress || e.pointerId !== modePress.pointerId) return;
    const dx = e.clientX - modePress.x;
    const dy = e.clientY - modePress.y;
    if (!modePress.started) {
      if (Math.abs(dx) + Math.abs(dy) > 14) {
        modePress.moved = true;
        if (modePress.timer) clearTimeout(modePress.timer);
        modePress.timer = 0;
      }
      return;
    }
    if (modePress.mode !== 'cam' || !circleRec || circleRec.locked) return;
    circleDrag(dx, dy);
    if (dx <= -CIRCLE_DRAG_CANCEL) {
      const r = circleRec;
      circleGesture = null;
      if (r) finishCircle(false, true);
      toast('Запись отменена', 'info', 1600);
      modePress = null;
      return;
    }
    if (dy <= -CIRCLE_DRAG_LOCK) {
      const r = circleRec;
      if (r) lockCircle(r, false);
    }
  });

  document.addEventListener('pointerup', (e) => endModePress(e, false));
  document.addEventListener('pointercancel', (e) => endModePress(e, true));

  window.addEventListener('blur', () => {
    if (modePress) endModePress(null, true);
  });

  function subscribeChat() {
    if (DEMO || !sb || state.channel) return;
    state.channel = sb
      .channel('portal-messages')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
        const m = payload.new;
        if (!m || state.messages.some((x) => x.id === m.id)) return;
        const test = isTestMsg(m);
        // Тест-канал не существует для обычных участников даже в realtime.
        if (test && !chatAdmin()) return;
        state.messages.push(m);
        if (state.messages.length > 200) state.messages.shift();
        if (state.tab === 'chat' && activeChat() === (test ? 'test' : 'general')) appendMessage(m);
        else if (!test) refreshUnread();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'punishments' }, async () => {
        await reload('punishments');
        if (state.tab === 'chat') render();
      })
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR') console.warn('[realtime] канал недоступен, включите Realtime для messages');
      });
  }

  function subscribeAuthEpoch() {
    if (DEMO || !sb || state.epochChannel) return;
    state.epochChannel = sb
      .channel('portal-auth-epoch')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, (payload) => {
        const remote = epochNum(payload && payload.new && payload.new.value);
        if (!remote) return;
        if (remote <= epochNum(localStorage.getItem(AUTH_EPOCH_KEY))) return;
        forceLogoutByEpoch(remote);
      })
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR') {
          console.warn('[realtime] канал auth_epoch недоступен: включите Realtime для app_settings');
        }
      });
  }


  // Мобильные браузеры рвут WebSocket при сворачивании — поднимаем каналы обратно.
  function reviveRealtimeChannels() {
    if (DEMO || !sb || !state.authed) return;
    const dead = (ch) => !ch || ch.state === 'closed' || ch.state === 'errored' || ch.state === 'leaving';
    const chatDown = dead(state.channel);
    const epochDown = dead(state.epochChannel);
    const presenceDown = dead(state.presenceChannel);
    if (!chatDown && !epochDown && !presenceDown) return;
    try {
      if (typeof sb.realtime?.connect === 'function') sb.realtime.connect();
    } catch (e) {
      console.warn('[realtime] connect', e);
    }
    if (chatDown) {
      if (state.channel) {
        try { state.channel.unsubscribe(); } catch (e) { /* ignore */ }
      }
      state.channel = null;
      subscribeChat();
    }
    if (epochDown) {
      if (state.epochChannel) {
        try { state.epochChannel.unsubscribe(); } catch (e) { /* ignore */ }
      }
      state.epochChannel = null;
      subscribeAuthEpoch();
    }
    if (presenceDown) {
      if (state.presenceChannel) {
        try { state.presenceChannel.unsubscribe(); } catch (e) { /* ignore */ }
      }
      state.presenceChannel = null;
      subscribePresence();
    }
  }

  // Возврат из фона: поднимаем realtime и принудительно докачиваем свежие данные.
  const RESUME_THROTTLE = 2000;
  let resumeAt = 0;
  let resuming = false;

  async function resumePortal(force) {
    if (!state.authed || DEMO || resuming || state.loading) return;
    const now = Date.now();
    if (!force && now - resumeAt < RESUME_THROTTLE) return;
    resumeAt = now;
    resuming = true;
    try {
      reviveRealtimeChannels();
      await Promise.all([
        sb
          .from('messages')
          .select('*')
          .not('text', 'like', TEST_TAG + '%')
          .order('created_at', { ascending: false })
          .limit(50)
          .then(({ data, error }) => {
            if (error) throw error;
            mergeMessages((data || []).slice().reverse());
          }),
        reload('events'),
        reload('promocodes'),
        reload('punishments'),
      ]);
      renderAfterBackgroundLoad();
    } catch (e) {
      console.warn('[resume]', e);
    } finally {
      resuming = false;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumePortal(false);
  });
  window.addEventListener('focus', () => resumePortal(false));
  window.addEventListener('pageshow', (e) => resumePortal(!!(e && e.persisted)));

  /* ============================================================
   * 9. Вкладка «Инфо»
   * ============================================================ */
  function scheduleView() {
    const events = (state.events || [])
      .slice()
      .sort((a, b) => new Date(a.starts_at || 0) - new Date(b.starts_at || 0));
    if (!events.length) return emptyState('Расписание пусто', 'calendar-x');
    return `
      <ul class="space-y-2">
        ${events
          .map((e) => {
            const past = new Date(e.starts_at).getTime() < Date.now();
            return `
            <li class="card flex items-center gap-3 ${past ? 'opacity-55' : ''}">
              <div class="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-sky-400/25 bg-sky-500/10 text-center">
                <span class="font-mono text-[11px] font-bold leading-none text-sky-200">${esc(timeHM(e.starts_at))}</span>
                <span class="mt-0.5 text-[8.5px] uppercase tracking-wide text-sky-300/60">${esc(dateShort(e.starts_at))}</span>
              </div>
              <div class="min-w-0 flex-1">
                <p class="truncate text-[12.5px] font-semibold text-slate-100">${esc(e.title)}</p>
                <p class="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-400">${esc(e.description || e.location || '')}</p>
              </div>
            </li>`;
          })
          .join('')}
      </ul>`;
  }

  // Гиды уже экранированы (esc), поэтому здесь работаем по безопасной строке:
  // сначала [текст](url), затем «голые» ссылки вне готовых <a>.
  const GUIDE_LINK_CLS = 'text-indigo-400 underline hover:text-indigo-300';

  function guideLink(url, label, extra) {
    const safeUrl = String(url || '').replace(/"/g, '%22');
    return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="${GUIDE_LINK_CLS}${extra || ''}">${label}</a>`;
  }

  function linkifyText(source) {
    const withMarkdown = String(source || '').replace(
      /\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)]+)\)/g,
      (all, label, url) => guideLink(url, label, '')
    );
    return withMarkdown
      .split(/(<a\s[^>]*>[\s\S]*?<\/a>)/g)
      .map((part) => {
        if (/^<a\s/.test(part)) return part;
        return part.replace(/(https?:\/\/[^\s<>"']+)/g, (url) => {
          const tailMatch = url.match(/[.,;:!?)\]]+$/);
          const tail = tailMatch ? tailMatch[0] : '';
          const clean = tail ? url.slice(0, -tail.length) : url;
          return guideLink(clean, clean, ' break-all') + tail;
        });
      })
      .join('');
  }

  function guidesView() {
    const cats = Array.from(new Set((state.guides || []).map((g) => g.category || 'Общее')));
    const list = (state.guides || []).filter(
      (g) => state.guideCat === 'all' || (g.category || 'Общее') === state.guideCat
    );
    return `
      <div class="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
        <button class="admin-chip ${state.guideCat === 'all' ? 'active' : ''}" type="button" data-guide-cat="all">Все</button>
        ${cats
          .map(
            (c) =>
              `<button class="admin-chip ${state.guideCat === c ? 'active' : ''}" type="button" data-guide-cat="${esc(c)}">${esc(c)}</button>`
          )
          .join('')}
      </div>
      <div class="mt-2.5 space-y-2">
        ${
          list.length
            ? list
                .map(
                  (g) => `
          <details class="guide">
            <summary>
              <span class="min-w-0">
                <span class="block truncate">${esc(g.title)}</span>
                <span class="mt-0.5 block text-[10px] font-medium uppercase tracking-wider text-slate-500">${esc(g.category || 'Общее')}</span>
              </span>
              <i data-lucide="chevron-down" class="chev h-4 w-4"></i>
            </summary>
            <div class="guide-body">${linkifyText(esc(g.content || ''))}</div>
          </details>`
                )
                .join('')
            : emptyState('В этой категории пока нет гайдов', 'book-x')
        }
      </div>`;
  }

  /* ---------- Магазин тегов ---------- */
  function shopCard(item, me) {
    const owned = !!(me && ownedTags(me.id).some((t) => String(t.id) === String(item.id)));
    const active = owned && String(me.custom_tag || '').trim() === String(item.name).trim();
    const color = /^#[0-9a-f]{3,8}$/i.test(String(item.color || '')) ? item.color : '#6366f1';
    const label = owned ? (active ? 'Снять' : 'Надеть') : 'Купить';
    return `<article class="shop-card ${active ? 'is-active' : ''}" style="--tag-color:${esc(color)}">
      <div class="shop-tag-preview"><span class="tag-pill">${esc(item.name)}</span></div>
      <p class="shop-item-name">${esc(item.name)}</p>
      <div class="shop-card-foot">
        <span class="shop-price"><i data-lucide="coins"></i>${coinsText(item.price)}</span>
        <button class="shop-buy ${owned ? 'owned' : ''}" type="button" data-buy-tag="${esc(String(item.id))}">${label}</button>
      </div>
    </article>`;
  }

  function renderShop() {
    const me = memberByNick(state.nick);
    const items = (state.shopItems || []).slice().sort((a, b) => Number(a.price) - Number(b.price));
    return `
      <div class="page-in space-y-4 px-4 pt-4 pb-8">
        ${statusBanner()}
        <section class="shop-hero">
          <div class="min-w-0">
            <h2 class="section-title">Магазин тегов</h2>
            <p class="mt-0.5 text-[10.5px] text-slate-500">Префикс к нику — в чате и составе клана</p>
          </div>
          <div class="shop-balance">
            <span class="shop-balance-label">Монеты</span>
            ${coinsChip(coinsOf(me))}
          </div>
        </section>
        ${
          !state.coinsReady
            ? `<div class="card text-[11.5px] leading-relaxed text-slate-400">
                 Магазин включится после обновления базы портала: выполните SQL-блок из <code>schema.sql</code> в Supabase.
               </div>`
            : items.length
              ? `<div class="shop-grid">${items.map((it) => shopCard(it, me)).join('')}</div>
                 <p class="shop-hint">Купленные теги надеваются здесь или в профиле. Надеть можно только один.</p>`
              : emptyState('Витрина пока пуста', 'shopping-bag')
        }
      </div>`;
  }

  async function equipTag(itemId) {
    const me = memberByNick(state.nick);
    if (!me || !me.id) {
      toast('Сначала войдите в аккаунт', 'error');
      return;
    }
    const item = itemId ? shopItemById(itemId) : null;
    if (itemId && !item) return;
    if (item && !ownedTags(me.id).some((t) => String(t.id) === String(item.id))) {
      toast('Сначала купите этот тег', 'error');
      return;
    }
    if (DEMO) return;
    const patch = item
      ? { custom_tag: item.name, tag_color: item.color || '#6366f1' }
      : { custom_tag: null };
    const { data, error } = await sb.from('members').update(patch).eq('id', me.id).select('id');
    if (error || !data || !data.length) {
      toast(`Не удалось изменить тег: ${(error && error.message) || 'RLS блокирует UPDATE в members'}`, 'error', 6200);
      return;
    }
    await reload('members');
    toast(item ? `Тег «${item.name}» надет` : 'Тег снят', 'success');
    if ($('#profile-card')) {
      closeModal();
      openProfile(state.nick);
    } else {
      render();
    }
  }

  async function toggleShopTag(id) {
    const item = shopItemById(id);
    const me = memberByNick(state.nick);
    if (!item || !me || !me.id) {
      toast('Сначала войдите в аккаунт', 'error');
      return;
    }
    const owned = ownedTags(me.id).some((t) => String(t.id) === String(item.id));
    const active = String(me.custom_tag || '').trim() === String(item.name).trim();
    if (owned) {
      await equipTag(active ? null : item.id);
      return;
    }
    if (DEMO) {
      toast('Покупки недоступны в демо-режиме', 'error');
      return;
    }
    if (!state.coinsReady) {
      toast('Магазин ещё не настроен: выполните SQL из schema.sql', 'error', 6000);
      return;
    }
    const price = Math.max(0, Number(item.price) || 0);
    const balance = coinsOf(me);
    if (balance < price) {
      toast(`Не хватает ${coinsText(price - balance)} монет`, 'error');
      return;
    }
    const { error: ownErr } = await sb.from('member_tags').insert({ member_id: me.id, item_id: item.id });
    if (ownErr) {
      if (/duplicate|unique/i.test(String(ownErr.message || ''))) {
        await reload('member_tags');
        toast('Этот тег уже куплен', 'info');
        render();
        return;
      }
      toast(`Не удалось купить тег: ${ownErr.message}`, 'error', 6200);
      return;
    }
    const { data: upd, error: payErr } = await sb
      .from('members')
      .update({ coins: balance - price })
      .eq('id', me.id)
      .select('id');
    if (payErr || !upd || !upd.length) {
      toast(`Не удалось списать монеты: ${(payErr && payErr.message) || 'RLS блокирует UPDATE в members'}`, 'error', 6200);
      return;
    }
    await reload('members');
    await reload('member_tags');
    toast(`Тег «${item.name}» куплен`, 'success');
    render();
  }

  function devlogView() {
    const list = (state.devlog || []).slice(0, 5);
    if (!list.length) return emptyState('Записей пока нет', 'scroll-text');
    return `<div class="space-y-2">${list
      .map((row) => {
        const changes = String(row.changes || '')
          .split(/\r?\n|;\s*/)
          .map((s) => s.trim())
          .filter(Boolean);
        return `<article class="card devlog-card">
          <div class="flex items-center gap-2">
            <span class="devlog-version">v${esc(row.version || '—')}</span>
            <p class="text-[12px] font-semibold text-slate-100">${esc(row.title || 'Обновление')}</p>
            <span class="ml-auto shrink-0 text-[10px] text-slate-500">${esc(dateShort(row.created_at))}</span>
          </div>
          ${
            changes.length
              ? `<ul class="devlog-list">${changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`
              : ''
          }
        </article>`;
      })
      .join('')}</div>`;
  }

  function openDevlogSheet() {
    openSheet({
      title: 'Что нового',
      subtitle: 'Последние обновления портала',
      iconName: 'scroll-text',
      body: devlogView(),
    });
  }

  function renderInfo() {
    return `
      <div class="page-in space-y-5 px-4 pt-4">
        ${statusBanner()}
        <section id="schedule">
          ${sectionHead('Расписание ивентов', `${(state.events || []).length} событий`)}
          ${scheduleView()}
        </section>
        <section id="guides">
          ${sectionHead('Гайды', `${(state.guides || []).length} ${plural((state.guides || []).length, 'материал', 'материала', 'материалов')}`)}
          ${guidesView()}
        </section>
        <section id="devlog">
          ${sectionHead('Что нового', 'Dev-лог')}
          ${devlogView()}
        </section>

        <p class="info-version" data-info-version title="Что нового">v${esc(currentAppVersion() || '')}</p>
      </div>`;
  }

  /* ============================================================
   * 10. Роутер и рендер
   * ============================================================ */
  const VIEWS = { home: renderHome, clan: renderClan, chat: renderChat, shop: renderShop, info: renderInfo, admin: renderAdminTab };

  // Админка доступна только ролям с реальными правами: офицер, старейшина,
  // лидер, разраб. Участник не должен даже видеть вход в неё.
  function adminEntryAllowed() {
    return !!myRole() && allowedSections().length > 0;
  }

  function banScreen(p) {
    return `
      <div class="page-in px-4 pt-6">
        <div class="card border-rose-400/30 text-center">
          <div class="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl border border-rose-400/30 bg-rose-500/15 text-rose-200">
            <i data-lucide="shield-off" class="h-6 w-6"></i>
          </div>
          <h2 class="text-[15px] font-bold text-white">Доступ к порталу заблокирован</h2>
          <p class="mt-2 text-[12px] leading-relaxed text-slate-300">${esc(p.reason || 'Причина не указана')}</p>
          <p class="mt-2 text-[11px] text-slate-500">До окончания: <b class="text-slate-300">${esc(penaltyUntil(p))}</b></p>
          <p class="mt-3 text-[10.5px] text-slate-600">Выдан: ${esc(p.issued_by || '—')}</p>
        </div>
      </div>`;
  }

  function render() {
    const host = $('#view');
    if (!host) return;
    if (state.tab === 'admin' && !adminEntryAllowed()) state.tab = 'home';
    const ban = myPenalty(['ban']);
    if (state.loading) {
      host.innerHTML = `<div class="flex flex-col items-center gap-3 px-4 py-16">
           <div class="h-8 w-8 animate-spin rounded-full border-2 border-indigo-500/30 border-t-indigo-400"></div>
           <p class="text-[12px] text-slate-500">Загружаем данные клана…</p>
         </div>`;
    } else if (ban) {
      host.innerHTML = banScreen(ban);
    } else {
      host.innerHTML = VIEWS[state.tab]();
    }

    if (!ban && state.tab === 'chat') renderMessages();
    if (!ban && !state.loading && state.tab === 'admin') renderAdminBody($('#admin-body'));

    // На вкладке «Чат» страница не скроллится: двигается только список сообщений.
    document.body.classList.toggle('is-chat', !ban && !state.loading && state.tab === 'chat');

    $$('.tab-btn, .side-btn[data-tab]').forEach((b) =>
      b.classList.toggle('active', b.dataset.tab === state.tab)
    );
    icons();

    if (state.tab === 'home' && !ban) renderCountdown();
    if (state.tab === 'chat' && !ban) {
      if (chatPinOnce) {
        chatPinOnce = false;
        pinChatBottom();
      } else {
        updateScrollDown();
      }
      markChatRead();
    }
    updateUnreadBadge();
    updateOnline();
    updateSideProfile();
    syncKeyboard();
  }

  function startTicker() {
    clearInterval(state.ticker);
    state.ticker = setInterval(() => {
      if (state.tab === 'home' && state.nextEventTs) {
        if (state.nextEventTs - Date.now() <= 0) {
          state.nextEventTs = 0;
          renderCountdown();
        } else {
          renderCountdown();
        }
      }
    }, 1000);
  }

  function switchTab(tab, sub) {
    if (!VIEWS[tab]) return;
    if (tab === 'admin' && !adminEntryAllowed()) return;
    if (tab === 'chat' && state.tab !== 'chat') chatPinOnce = true;
    state.tab = tab;
    if (sub) state.clanTab = sub;
    persistUi();
    render();
    if (tab === 'chat') markChatRead();
    else refreshUnread();
  }

  function updateOnline() {
    const el = $('#online-count');
    if (!el) return;
    const cutoff = Date.now() - 3 * 60e3;
    const nicks = new Set(state.onlineNicks || []);
    (state.messages || []).forEach((m) => {
      const t = new Date(m.created_at || 0).getTime();
      const nick = String(m.nick || '').trim().toLowerCase();
      if (t > cutoff && nick) nicks.add(nick);
    });
    if (state.nick) nicks.add(state.nick.toLowerCase());
    const n = nicks.size;
    el.textContent = `${n} ${plural(n, 'онлайн', 'онлайн', 'онлайн')}`;
  }

  /* ---------- Живое присутствие (Supabase Realtime Presence) ---------- */
  function applyPresence(ch) {
    const stateMap = (ch && ch.presenceState && ch.presenceState()) || {};
    const nicks = new Set();
    Object.values(stateMap).forEach((list) => {
      (list || []).forEach((p) => {
        const nick = String((p && p.nick) || '').trim().toLowerCase();
        if (nick) nicks.add(nick);
      });
    });
    state.onlineNicks = nicks;
    updateOnline();
    refreshMemberPresence();
  }

  function subscribePresence() {
    if (DEMO || !sb || state.presenceChannel) return;
    const me = state.nick || 'guest';
    const key = `${me.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`;
    const ch = sb.channel('portal-presence', { config: { presence: { key } } });
    state.presenceChannel = ch;
    ch.on('presence', { event: 'sync' }, () => applyPresence(ch))
      .on('presence', { event: 'join' }, () => applyPresence(ch))
      .on('presence', { event: 'leave' }, () => applyPresence(ch))
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          ch.track({ nick: state.nick || '', at: Date.now() }).catch(() => {});
        } else if (status === 'CHANNEL_ERROR') {
          console.warn('[presence] канал недоступен, включите Realtime presence в Supabase');
        }
      });
  }

  // Раз в минуту обновляем статусы и счётчик, даже если presence молчит.
  function startPresenceClock() {
    if (state.onlineTimer) clearInterval(state.onlineTimer);
    state.onlineTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      updateOnline();
      refreshMemberPresence();
    }, 60 * 1000);
  }

  /* ---------- Панель смайликов и стикеров ---------- */
  const EMOJI_RECENT_KEY = 'valhalla.emojiRecent';
  const EMOJI_RECENT_MAX = 8;

  // «Часто используемые»: до 8 последних смайлов из localStorage пользователя.
  function recentEmojis() {
    try {
      const raw = JSON.parse(localStorage.getItem(EMOJI_RECENT_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter((e) => typeof e === 'string' && e).slice(0, EMOJI_RECENT_MAX);
    } catch (err) {
      return [];
    }
  }

  function rememberEmoji(emoji) {
    const list = recentEmojis().filter((e) => e !== emoji);
    list.unshift(emoji);
    const next = list.slice(0, EMOJI_RECENT_MAX);
    try {
      localStorage.setItem(EMOJI_RECENT_KEY, JSON.stringify(next));
    } catch (err) {
      /* приватный режим / переполнение — просто не запоминаем */
    }
    return next;
  }

  function emojiRecentHtml() {
    const list = recentEmojis();
    const cells = list
      .map((e) => `<button class="emoji-cell" type="button" data-emoji="${esc(e)}" aria-label="${esc(e)}">${e}</button>`)
      .join('');
    return `
      <div class="emoji-recent">
        <p class="emoji-section-title">Часто используемые</p>
        <div id="emoji-recent" class="emoji-grid${list.length ? '' : ' empty'}">${
          list.length ? cells : '<p class="emoji-recent-empty">Здесь появятся смайлы, которыми вы пользуетесь чаще всего</p>'
        }</div>
      </div>`;
  }

  // Обновляем только строку «Часто используемые», не трогая остальную панель.
  function paintEmojiRecent() {
    const box = $('#emoji-recent');
    if (!box) return;
    const list = recentEmojis();
    box.classList.toggle('empty', !list.length);
    box.innerHTML = list.length
      ? list
          .map((e) => `<button class="emoji-cell" type="button" data-emoji="${esc(e)}" aria-label="${esc(e)}">${e}</button>`)
          .join('')
      : '<p class="emoji-recent-empty">Здесь появятся смайлы, которыми вы пользуетесь чаще всего</p>';
  }

  function toggleEmojiPanel(force) {
    const pop = $('#chat-emoji');
    if (!pop) return;
    const open = force === undefined ? pop.hidden : !!force;
    pop.hidden = !open;
  }

  function switchEmojiTab(tab) {
    const emoji = tab !== 'sticker';
    state.emojiTab = emoji ? 'emoji' : 'sticker';
    $$('[data-emoji-tab]').forEach((b) =>
      b.classList.toggle('active', (b.dataset.emojiTab === 'sticker') === !emoji)
    );
    const emojiPane = $('#emoji-pane');
    const stickerPane = $('#sticker-pane');
    if (emojiPane) emojiPane.hidden = !emoji;
    if (stickerPane) stickerPane.hidden = emoji;
    if (!emoji) paintStickerPane();
  }

  function stickerCellHtml(st) {
    return `<button class="sticker-cell" type="button" data-sticker-image="${esc(String(st.id))}" aria-label="Отправить стикер">
      <img class="sticker-cell-img" src="${esc(st.image_url)}" alt="Стикер" loading="lazy" />
    </button>`;
  }

  // Полоска стикерпаков + сетка 4 колонки. «Недавние» — первая вкладка.
  function stickerPaneHtml() {
    const packs = state.stickerPacks || [];
    if (!packs.length) {
      return '<p class="sticker-empty">Админ ещё не добавил стикерпаки. Они появятся здесь сразу после создания.</p>';
    }
    const tab = (id, label) =>
      `<button class="sticker-pack-tab ${String(state.stickerPack) === String(id) ? 'active' : ''}" type="button" data-sticker-pack="${esc(String(id))}">${label}</button>`;
    const strip = [tab('recent', 'Недавние')]
      .concat(packs.map((pack) => tab(pack.id, esc(pack.title))))
      .join('');
    let items = [];
    if (String(state.stickerPack) === 'recent') {
      items = recentStickerIds().map(customStickerById).filter(Boolean);
    } else {
      items = stickersOfPack(state.stickerPack);
    }
    const grid = items.length
      ? items.map(stickerCellHtml).join('')
      : `<p class="sticker-empty">${
          String(state.stickerPack) === 'recent'
            ? 'Здесь появятся стикеры, которые вы отправляли.'
            : 'В этом паке пока нет стикеров.'
        }</p>`;
    return `<div class="sticker-packs thin-scroll">${strip}</div><div class="sticker-grid">${grid}</div>`;
  }

  function paintStickerPane() {
    const pane = $('#sticker-pane');
    if (!pane) return;
    pane.innerHTML = stickerPaneHtml();
  }

  function insertEmoji(emoji) {
    const input = $('#chat-input');
    if (!input || !emoji) return;
    const start = input.selectionStart == null ? input.value.length : input.selectionStart;
    const end = input.selectionEnd == null ? start : input.selectionEnd;
    input.value = input.value.slice(0, start) + emoji + input.value.slice(end);
    const pos = start + String(emoji).length;
    input.setSelectionRange(pos, pos);
    rememberEmoji(emoji);
    paintEmojiRecent();
    autoGrowComposer();
    input.focus();
  }

  // Стикер уходит в чат одним нажатием, пикер закрывается.
  function sendStickerImage(id) {
    const st = customStickerById(id);
    if (!st) return;
    toggleEmojiPanel(false);
    rememberSticker(st.id);
    sendMessage(`[sticker:${st.id}]`);
  }

  /* ---------- Профили игроков ---------- */
  function profileCardHtml(nick) {
    const m = memberByNick(nick) || { nick };
    const mine = String(nick).toLowerCase() === String(state.nick || '').toLowerCase();
    return `
      <div class="profile-card">
        ${avatarOf(m, 'lg')}
        <div class="min-w-0">
          <p class="profile-nick">${tagPill(m)}<span>${esc(m.nick || nick)}</span></p>
          <p class="profile-role">${roleBadge(m.role)}</p>
        </div>
      </div>
      <dl class="profile-facts">
        <div><dt>Баланс</dt><dd>${state.coinsReady ? `${coinsText(coinsOf(m))} монет` : '—'}</dd></div>
        <div><dt>В клане с</dt><dd>${esc(joinedDate(m.created_at))}</dd></div>
      </dl>
      <p class="profile-bio">${esc(m.bio || (mine ? 'Расскажите о себе в своём профиле.' : 'Игрок пока не заполнил описание.'))}</p>`;
  }

  function openProfile(nick) {
    const name = String(nick || '').trim();
    if (!name) return;
    const mine = String(name).toLowerCase() === String(state.nick || '').toLowerCase();
    openSheet({
      title: mine ? 'Мой профиль' : 'Профиль игрока',
      subtitle: mine ? 'Аватар, тег и описание видны всему клану' : 'Карточка участника клана',
      iconName: 'user-round',
      body: `<div id="profile-card">${profileCardHtml(name)}</div>${mine ? profileEditSectionHtml() : ''}`,
      onMount(sheet) {
        if (!mine) return;
        bindProfileExtras(sheet);
        const avatarInput = $('#profile-avatar', sheet);
        if (avatarInput) {
          avatarInput.addEventListener('change', () => {
            const file = avatarInput.files && avatarInput.files[0];
            avatarInput.value = '';
            if (file) uploadAvatar(file);
          });
        }
        $('#profile-save', sheet)?.addEventListener('click', saveProfile);
      },
    });
  }

  function profileEditSectionHtml() {
    const me = memberByNick(state.nick);
    return `
      <div class="mt-4 rounded-xl border border-white/10 bg-white/[0.03] p-3">
        <p class="text-[12px] font-semibold text-slate-100">Мой профиль</p>
        <div class="mt-2 flex items-center gap-2">
          ${avatarOf(me)}
          <label class="btn-ghost profile-upload" for="profile-avatar">Сменить аватар</label>
          <input id="profile-avatar" type="file" accept="image/*" hidden />
        </div>
        <label class="fld mt-2">
          <span>О себе (до 140 символов)</span>
          <textarea id="profile-bio" class="inp profile-bio-input" rows="2" maxlength="140"
                    placeholder="Пара слов о себе">${esc((me && me.bio) || '')}</textarea>
        </label>
        <button class="btn-primary mt-2" type="button" id="profile-save">Сохранить профиль</button>
      </div>${myTagsHtml()}`;
  }

  // Инвентарь купленных тегов: надеть можно только один, он же показывается у ника.
  function myTagsHtml() {
    const me = memberByNick(state.nick);
    if (!me) return '';
    if (!state.coinsReady) {
      return `<div class="profile-tags">
        <p class="profile-tags-title"><i data-lucide="tag"></i>Мои теги</p>
        <p class="profile-tags-empty">Инвентарь появится после обновления базы портала.</p>
      </div>`;
    }
    const owned = ownedTags(me.id);
    const current = String(me.custom_tag || '').trim();
    return `<div class="profile-tags" id="profile-tags">
      <div class="profile-tags-head">
        <p class="profile-tags-title"><i data-lucide="tag"></i>Мои теги</p>
        <span class="profile-tags-count">${owned.length}</span>
      </div>
      ${
        owned.length
          ? `<div class="profile-tags-list">${owned
              .map((item) => {
                const active = current === String(item.name).trim();
                const color = /^#[0-9a-f]{3,8}$/i.test(String(item.color || '')) ? item.color : '#6366f1';
                return `<div class="profile-tag-item">
                  <span class="tag-pill" style="--tag-color:${esc(color)}">${esc(item.name)}</span>
                  <button class="tag-equip ${active ? 'active' : ''}" type="button"
                          ${active ? 'data-unequip-tag="1"' : `data-equip-tag="${esc(String(item.id))}"`}>
                    ${active ? 'Снять' : 'Надеть'}
                  </button>
                </div>`;
              })
              .join('')}</div>`
          : `<p class="profile-tags-empty">Тегов пока нет — загляните в «Магазин».</p>`
      }
    </div>`;
  }

  async function cropAvatar(file) {
    const dataUrl = await new Promise((resolve, reject) => {
      const src = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const w = img.width || 1;
          const h = img.height || 1;
          const side = Math.min(w, h);
          const canvas = document.createElement('canvas');
          canvas.width = 256;
          canvas.height = 256;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 256, 256);
          URL.revokeObjectURL(src);
          resolve(canvas.toDataURL('image/jpeg', 0.86));
        } catch (e) {
          URL.revokeObjectURL(src);
          reject(e);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(src);
        reject(new Error('не удалось прочитать изображение'));
      };
      img.src = src;
    });
    const bin = atob(String(dataUrl).split(',')[1] || '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: 'image/jpeg' });
  }

  async function uploadAvatar(file) {
    if (!file || !/^image\//.test(file.type || '')) {
      toast('Выберите изображение', 'error');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      toast('Файл больше 12 МБ', 'error');
      return;
    }
    if (DEMO) {
      toast('Аватар недоступен в демо-режиме', 'error');
      return;
    }
    const me = memberByNick(state.nick);
    if (!me || !me.id) {
      toast('Сначала войдите в аккаунт', 'error');
      return;
    }
    toast('Загружаем аватар…', 'info', 2200);
    try {
      const blob = await cropAvatar(file);
      const path = `avatars/${me.id}-${Date.now()}.jpg`;
      const { error } = await sb.storage.from(CHAT_BUCKET).upload(path, blob, {
        cacheControl: '31536000',
        contentType: 'image/jpeg',
        upsert: true,
      });
      if (error) throw new Error(error.message || 'ошибка Storage');
      const { data } = sb.storage.from(CHAT_BUCKET).getPublicUrl(path);
      const url = data && data.publicUrl;
      if (!url) throw new Error('не удалось получить ссылку');
      const { error: updError } = await sb.from('members').update({ avatar_url: url }).eq('id', me.id);
      if (updError) throw new Error(updError.message);
      await reload('members');
      toast('Аватар обновлён', 'success');
      closeModal();
      openProfile(state.nick);
      if (state.tab === 'chat' || state.tab === 'clan') render();
    } catch (e) {
      console.error('[avatar]', e);
      toast(`Не удалось загрузить аватар: ${e.message || e}`, 'error', 6200);
    }
  }

  async function saveProfile() {
    const me = memberByNick(state.nick);
    const bioEl = $('#profile-bio');
    const bio = String((bioEl && bioEl.value) || '').trim().slice(0, 140);
    if (DEMO) {
      toast('Профиль недоступен в демо-режиме', 'error');
      return;
    }
    if (!me || !me.id) {
      toast('Сначала войдите в аккаунт', 'error');
      return;
    }
    const { data, error } = await sb
      .from('members')
      .update({ bio: bio || null })
      .eq('id', me.id)
      .select('id');
    if (error) {
      toast(`Не удалось сохранить профиль: ${error.message}`, 'error', 6200);
      return;
    }
    if (!data || !data.length) {
      toast('Supabase не обновил профиль: RLS блокирует UPDATE в members.', 'error', 6200);
      return;
    }
    await reload('members');
    toast('Профиль сохранён', 'success');
    closeModal();
    openProfile(state.nick);
  }

  /* ============================================================
   * 11. Ник игрока
   * ============================================================ */
  function askNick() {
    openSheet({
      title: 'Игровой ник',
      subtitle: 'Отображается в чате и сохраняется в этом браузере.',
      iconName: 'user-round',
      body: `
        <form id="nick-form">
          <label class="fld">
            <span>Ваш ник в игре</span>
            <input id="nick-input" class="inp" maxlength="24" placeholder="Например, Vortex"
                   value="${esc(state.nick)}" autocomplete="off" />
          </label>
          <button class="btn-primary" type="submit">Сохранить</button>
          <button class="btn-ghost" type="button" data-close>Отмена</button>
          <button class="btn-ghost" type="button" data-logout>Выйти из аккаунта</button>
        </form>
        ${installCardHtml()}
        ${notificationsSectionHtml()}
        ${profileEditSectionHtml()}`,
      onMount(sheet) {
        const input = $('#nick-input', sheet);
        input?.focus();
        bindProfileExtras(sheet);
        const avatarInput = $('#profile-avatar', sheet);
        if (avatarInput) {
          avatarInput.addEventListener('change', () => {
            const file = avatarInput.files && avatarInput.files[0];
            avatarInput.value = '';
            if (file) uploadAvatar(file);
          });
        }
        $('#profile-save', sheet)?.addEventListener('click', saveProfile);
        $('[data-logout]', sheet)?.addEventListener('click', logout);
        $('#nick-form', sheet).addEventListener('submit', (e) => {
          e.preventDefault();
          const v = input.value.trim().slice(0, 24);
          if (!v) {
            toast('Ник не может быть пустым', 'error');
            return;
          }
          state.nick = v;
          localStorage.setItem('nl_nick', v);
          syncPushNick();
          $('#nick-label').textContent = v;
          updateSideProfile();
          closeModal();
          toast(`Ник сохранён: ${v}`, 'success');
          if (state.tab === 'chat') render();
          updateOnline();
        });
      },
    });
  }

  /* ============================================================
   * 12. Админ-панель
   * ============================================================ */
  const ADMIN_SECTIONS = [
    ['promocodes', 'Промокоды'],
    ['events', 'Ивенты'],
    ['cw_roster', 'Клановые войны'],
    ['punishments', 'Наказания'],
    ['members', 'Состав'],
    ['shop', 'Магазин'],
    ['stickers', 'Стикеры'],
    ['guides', 'Гайды'],
    ['rules', 'Правила'],
    ['chat', 'Чат'],
    ['dev', 'Тех.'],
  ];

  const PUNISH_TYPES = { warn: 'Варн', mute: 'Мут', ban: 'Бан' };
  const PUNISH_BADGE = { warn: 'role-member', mute: 'badge-gold', ban: 'badge-danger' };

  function sectionAllowed(key) {
    if (key === 'chat') return canCap('chatmod');
    if (key === 'dev') return can('dev');
    if (key === 'shop' || key === 'stickers') return can('members') || can('dev');
    return can(key);
  }

  function allowedSections() {
    return ADMIN_SECTIONS.filter(([key]) => sectionAllowed(key));
  }

  function adminRows(section) {
    const settings = {
      promocodes: { key: 'promos', main: (p) => p.code, sub: () => '', table: 'promocodes' },
      cw_roster: {
        key: 'cw',
        main: (r) => r.member_nick,
        sub: (r) => `${r.group_type === 'reserve' ? 'Резерв' : 'Основа'} · ${r.task || 'без задачи'}`,
        table: 'cw_roster',
      },
      events: { key: 'events', main: (e) => e.title, sub: (e) => `${dateShort(e.starts_at)} ${timeHM(e.starts_at)}`, table: 'events' },
      guides: { key: 'guides', main: (g) => g.title, sub: (g) => g.category || 'Общее', table: 'guides' },
      rules: { key: 'rules', main: (r) => r.title, sub: (r) => r.section || 'Общее', table: 'rules' },
    }[section];

    const items = state[settings.key] || [];
    if (!items.length) return emptyState('Список пуст — добавьте первую запись', 'plus-circle');

    return `<div class="mt-3 space-y-1.5">
      ${items
        .map(
          (it) => `
        <div class="admin-row">
          <div class="min-w-0">
            <p class="truncate text-[12px] font-semibold text-slate-100">${esc(settings.main(it) || '—')}</p>
            ${settings.sub(it) ? `<p class="truncate text-[10.5px] text-slate-500">${esc(settings.sub(it))}</p>` : ''}
          </div>
          <button class="icon-btn danger" type="button" title="Удалить"
                  data-del-table="${esc(settings.table)}" data-del-id="${esc(it.id)}"
                  data-del-label="${esc(settings.main(it) || '')}">
            <i data-lucide="trash-2"></i>
          </button>
        </div>`
        )
        .join('')}
    </div>`;
  }

  function adminForm(section) {
    if (DEMO) {
      return `<div class="mt-3 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2.5 text-[11.5px] leading-relaxed text-amber-100/80">
        Демо-режим: добавление и удаление работает только после подключения Supabase.
        Внесите ключи в <code>config.js</code>.
      </div>`;
    }
    const forms = {
      promocodes: {
        fields: `
          <label class="fld col-span-2"><span>Промокод</span><input name="code" class="inp" required maxlength="32" placeholder="NOVA2026" autocomplete="off" /></label>`,
        submit: 'Добавить промокод',
      },
      cw_roster: {
        fields: `
          <label class="fld col-span-2"><span>Ник</span><input name="member_nick" class="inp" required maxlength="24" /></label>
          <label class="fld"><span>Группа</span>
            <select name="group_type" class="inp"><option value="main">Основа</option><option value="reserve">Замена / Резерв</option></select>
          </label>
          <label class="fld"><span>Позиция</span><input name="position" type="number" min="1" class="inp" placeholder="1" /></label>
          <label class="fld col-span-2"><span>Задача / линия</span><input name="task" class="inp" maxlength="120" placeholder="Левый фланг, инициация" /></label>`,
        submit: 'Добавить в клановые войны',
      },
      events: {
        fields: `
          <label class="fld col-span-2"><span>Название</span><input name="title" class="inp" required maxlength="80" /></label>
          <label class="fld col-span-2"><span>Описание</span><input name="description" class="inp" maxlength="200" /></label>
          <label class="fld"><span>Дата и время</span><input name="starts_at" type="datetime-local" class="inp" required /></label>
          <label class="fld"><span>Локация</span><input name="location" class="inp" maxlength="60" /></label>`,
        submit: 'Добавить ивент',
      },
      guides: {
        fields: `
          <label class="fld col-span-2"><span>Заголовок</span><input name="title" class="inp" required maxlength="100" /></label>
          <label class="fld col-span-2"><span>Категория</span><input name="category" class="inp" maxlength="40" placeholder="Клановые войны" /></label>
          <label class="fld col-span-2"><span>Текст гайда</span><textarea name="content" class="inp" rows="5" required></textarea></label>`,
        submit: 'Добавить гайд',
      },
      rules: {
        fields: `
          <label class="fld"><span>Раздел</span><input name="section" class="inp" maxlength="40" placeholder="Общее" /></label>
          <label class="fld"><span>Порядок</span><input name="order_index" type="number" min="0" class="inp" placeholder="1" /></label>
          <label class="fld col-span-2"><span>Заголовок пункта</span><input name="title" class="inp" required maxlength="80" /></label>
          <label class="fld col-span-2"><span>Текст правила</span><textarea name="content" class="inp" rows="4" required></textarea></label>`,
        submit: 'Добавить правило',
      },
    }[section];

    return `
      <form id="admin-form" data-section="${section}" class="mt-3 grid grid-cols-2 gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] p-3">
        ${forms.fields}
        <button class="btn-primary col-span-2" type="submit">${forms.submit}</button>
      </form>`;
  }

  function demoNote() {
    return `<div class="mt-3 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2.5 text-[11.5px] leading-relaxed text-amber-100/80">
      Демо-режим: изменения живут только в этом браузере. Подключите Supabase для сохранения.
    </div>`;
  }

  function punishmentState(p) {
    if (!p.expires_at) return 'бессрочно';
    if (new Date(p.expires_at).getTime() <= Date.now()) return 'истекло';
    return `${dateShort(p.expires_at)} ${timeHM(p.expires_at)}`;
  }

  function punishRow(p) {
    return `
      <div class="admin-row">
        <div class="min-w-0">
          <p class="flex items-center gap-1.5 truncate text-[12px] font-semibold text-slate-100">
            <span class="truncate">${esc(p.target_nick)}</span>
            <span class="badge ${PUNISH_BADGE[p.type] || 'role-member'}">${esc(PUNISH_TYPES[p.type] || p.type)}</span>
          </p>
          <p class="truncate text-[10.5px] text-slate-500">${esc(p.reason || 'без причины')} · ${esc(punishmentState(p))}</p>
          <p class="truncate text-[10px] text-slate-600">выдал: ${esc(p.issued_by || '—')}</p>
        </div>
        <button class="icon-btn danger" type="button" title="Снять наказание" data-punish-del="${esc(String(p.id ?? ''))}">
          <i data-lucide="x"></i>
        </button>
      </div>`;
  }

  function punishmentsAdminBody() {
    const list = (state.punishments || [])
      .slice()
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    return `
      <form id="punish-form" class="mt-3 grid grid-cols-2 gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] p-3">
        <label class="fld col-span-2"><span>Ник игрока</span><input name="target_nick" class="inp" required maxlength="24" placeholder="Vortex" /></label>
        <label class="fld"><span>Тип</span>
          <select name="type" class="inp">
            <option value="warn">Варн</option>
            <option value="mute">Мут</option>
            <option value="ban">Бан</option>
          </select>
        </label>
        <label class="fld"><span>Срок</span>
          <select name="duration" class="inp">
            <option value="60">1 час</option>
            <option value="360">6 часов</option>
            <option value="1440">24 часа</option>
            <option value="10080">7 дней</option>
            <option value="0">Бессрочно</option>
          </select>
        </label>
        <label class="fld col-span-2"><span>Причина</span><input name="reason" class="inp" maxlength="140" placeholder="Спам в чате" /></label>
        <button class="btn-primary col-span-2" type="submit">Выдать наказание</button>
      </form>
      ${DEMO ? demoNote() : ''}
      <div class="mt-3 space-y-1.5">
        ${list.length ? list.map(punishRow).join('') : emptyState('Наказаний пока нет', 'gavel')}
      </div>`;
  }

  const BASE_MEMBER_ROLES = ['Участник', 'Офицер', 'Старейшина', 'Лидер'];
  const DB_MEMBER_ROLES = ['Участник', 'Офицер', 'Старейшина', 'Лидер', 'Разраб', 'Глава'];

  function memberRoleOptions(current) {
    const list = BASE_MEMBER_ROLES.slice();
    if (state.role === 'dev') list.push('Разраб');
    const cur = String(current || '').trim();
    if (cur && !list.includes(cur)) list.push(cur);
    return list;
  }

  function membersAdminBody() {
    const rows = (state.members || []).slice().sort((a, b) => String(a.nick || '').localeCompare(String(b.nick || ''), 'ru'));
    const canTag = state.role === 'leader' || state.role === 'dev';
    return `
      <p class="mt-3 text-[11px] leading-relaxed text-slate-500">
        Состав пополняется автоматически: игрок входит по нику и появляется в списке.
        Роли <b class="text-slate-300">Офицер</b>, <b class="text-slate-300">Старейшина</b> и
        <b class="text-slate-300">Лидер</b> выдаются здесь — выберите звание в списке.
        Пароль нужен только для «Разраба», а кнопка с ключом сбрасывает личный пароль игрока.
      </p>
      <div class="mt-3 space-y-1.5">
        ${
          rows.length
            ? rows
                .map(
                  (m) => `
          <div class="admin-row">
            <div class="admin-member-main">
              <p class="admin-nick">${esc(m.nick)}</p>
              <div class="admin-tag-line">
                ${tagPill(m) || '<span class="admin-tag-none">без тега</span>'}
              </div>
            </div>
            <select class="inp" style="max-width:7.5rem;padding:6px 8px;font-size:12px"
                    data-member-role="${esc(String(m.id ?? ''))}" aria-label="Звание ${esc(m.nick)}">
              ${memberRoleOptions(m.role).map((r) => `<option ${r === m.role ? 'selected' : ''}>${r}</option>`).join('')}
            </select>
            <button class="icon-btn" type="button" title="Сброс пароля"
                    data-pass-reset="${esc(String(m.id ?? ''))}" data-pass-nick="${esc(m.nick)}">
              <i data-lucide="key-round"></i>
            </button>
            <button class="icon-btn danger" type="button" title="Удалить игрока"
                    data-del-table="members" data-del-id="${esc(String(m.id ?? ''))}" data-del-label="${esc(m.nick)}">
              <i data-lucide="trash-2"></i>
            </button>
            ${
              canTag
                ? `<div class="member-tag-row">
                     <input class="inp tag-input" maxlength="16" placeholder="тег"
                            data-tag-input="${esc(String(m.id ?? ''))}" value="${esc(m.custom_tag || '')}"
                            aria-label="Тег ${esc(m.nick)}" />
                     <select class="inp tag-color" data-tag-color="${esc(String(m.id ?? ''))}" aria-label="Цвет тега ${esc(m.nick)}">
                       ${TAG_COLORS.map(
                         ([hex, name]) =>
                           `<option value="${hex}" ${hex === (m.tag_color || '#6366f1') ? 'selected' : ''}>${name}</option>`
                       ).join('')}
                     </select>
                     <button class="icon-btn" type="button" title="Сохранить тег"
                             data-tag-save="${esc(String(m.id ?? ''))}">
                       <i data-lucide="tag"></i>
                     </button>
                   </div>`
                : ''
            }
            ${
              state.coinsReady
                ? `<div class="member-coins-row">
                     ${coinsChip(coinsOf(m))}
                     <input class="inp coins-input" type="number" min="1" step="100" value="500"
                            data-coins-input="${esc(String(m.id ?? ''))}" aria-label="Сумма монет для ${esc(m.nick)}" />
                     <button class="icon-btn" type="button" title="Начислить монеты"
                             data-coins-op="add" data-coins-id="${esc(String(m.id ?? ''))}"><i data-lucide="plus"></i></button>
                     <button class="icon-btn" type="button" title="Списать монеты"
                             data-coins-op="sub" data-coins-id="${esc(String(m.id ?? ''))}"><i data-lucide="minus"></i></button>
                   </div>`
                : ''
            }
          </div>`
                )
                .join('')
            : emptyState('Состав пока пуст', 'users')
        }
      </div>`;
  }

  async function changeCoins(id, dir) {
    if (!id) return;
    const member = (state.members || []).find((m) => String(m.id) === String(id));
    if (!member) return;
    const input = document.querySelector(`[data-coins-input="${id}"]`);
    const amount = Math.round(Number((input && input.value) || 0));
    if (!Number.isFinite(amount) || amount <= 0) {
      toast('Укажите сумму больше нуля', 'error');
      return;
    }
    const next = dir === 'sub' ? Math.max(0, coinsOf(member) - amount) : coinsOf(member) + amount;
    if (DEMO) {
      member.coins = next;
      toast(`Баланс: ${coinsText(next)}`, 'success');
      renderAdminBody($('#admin-body'));
      return;
    }
    const { data, error } = await sb.from('members').update({ coins: next }).eq('id', id).select('id');
    if (error || !data || !data.length) {
      toast(`Не удалось изменить баланс: ${(error && error.message) || 'RLS блокирует UPDATE в members'}`, 'error', 6200);
      return;
    }
    await reload('members');
    await loadShopData();
    toast(`Баланс: ${coinsText(next)}`, 'success');
    renderAdminBody($('#admin-body'));
    if (state.tab === 'shop') render();
  }

  async function saveShopItem(id, payload) {
    if (DEMO) return false;
    let patch = payload;
    if (!patch) {
      const priceEl = document.querySelector(`[data-shop-price="${id}"]`);
      const colorEl = document.querySelector(`[data-shop-color="${id}"]`);
      patch = {
        price: Math.max(0, Math.round(Number((priceEl && priceEl.value) || 0))),
        color: String((colorEl && colorEl.value) || '#6366f1'),
      };
    }
    if (id) {
      const { data, error } = await sb.from('shop_items').update(patch).eq('id', id).select('id');
      if (error || !data || !data.length) {
        toast(`Не удалось сохранить тег: ${(error && error.message) || 'RLS блокирует UPDATE в shop_items'}`, 'error', 6200);
        return false;
      }
    } else {
      const { error } = await sb.from('shop_items').insert(patch);
      if (error) {
        toast(`Не удалось добавить тег: ${error.message}`, 'error', 6200);
        return false;
      }
    }
    await reload('shop_items');
    toast('Магазин обновлён', 'success');
    return true;
  }

  function shopAdminBody() {
    const items = (state.shopItems || []).slice().sort((a, b) => Number(a.price) - Number(b.price));
    if (!state.coinsReady) {
      return `
        <div class="mt-3 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2.5 text-[11.5px] leading-relaxed text-amber-100/80">
          Выполните SQL-блок из <code>schema.sql</code> в Supabase, чтобы включить магазин.
        </div>`;
    }
    return `
      <p class="mt-3 text-[11px] leading-relaxed text-slate-500">
        Теги витрины: название, цвет и цена в монетах. Игроки покупают их во вкладке «Магазин»,
        а надевают в своём профиле.
      </p>
      <form id="shop-add-form" class="mt-3 grid grid-cols-2 gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] p-3">
        <label class="fld col-span-2"><span>Название тега</span>
          <input name="name" class="inp" required maxlength="16" placeholder="Легенда" />
        </label>
        <label class="fld"><span>Цена, монет</span>
          <input name="price" type="number" min="100" max="100000" step="100" class="inp" value="1500" required />
        </label>
        <label class="fld"><span>Цвет</span>
          <select name="color" class="inp">
            ${TAG_COLORS.map(([hex, name]) => `<option value="${hex}">${name}</option>`).join('')}
          </select>
        </label>
        <button class="btn-primary col-span-2" type="submit">Добавить тег</button>
      </form>
      <div class="mt-3 space-y-1.5">
        ${items
                .map(
                  (it) => `<div class="admin-row shop-admin-row">
                    <span class="tag-pill" style="--tag-color:${esc(it.color || '#6366f1')}">${esc(it.name)}</span>
                    <input class="inp shop-admin-price" type="number" min="0" step="100" value="${Number(it.price) || 0}"
                           data-shop-price="${esc(String(it.id))}" aria-label="Цена ${esc(it.name)}" />
                    <input class="shop-admin-color" type="color" value="${esc(/^#[0-9a-f]{6}$/i.test(String(it.color || '')) ? it.color : '#6366f1')}"
                           data-shop-color="${esc(String(it.id))}" aria-label="Цвет ${esc(it.name)}" />
                    <button class="icon-btn" type="button" title="Сохранить"
                            data-shop-save="${esc(String(it.id))}"><i data-lucide="check"></i></button>
                    <button class="icon-btn danger" type="button" title="Удалить"
                            data-del-table="shop_items" data-del-id="${esc(String(it.id))}"
                            data-del-label="${esc(it.name)}"><i data-lucide="trash-2"></i></button>
                  </div>`
                )
                .join('')}
      </div>`;
  }

  /* ---------- Стикерпаки (админка) ---------- */
  const STICKER_MAX_SIDE = 256;

  let webpSupport = null;
  function supportsWebp() {
    if (webpSupport !== null) return webpSupport;
    try {
      const c = document.createElement('canvas');
      c.width = 1;
      c.height = 1;
      webpSupport = c.toDataURL('image/webp').indexOf('data:image/webp') === 0;
    } catch (e) {
      webpSupport = false;
    }
    return webpSupport;
  }

  // Сжимаем на клиенте до 256px по длинной стороне, прозрачность сохраняем.
  function compressSticker(file) {
    return new Promise((resolve, reject) => {
      const src = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, STICKER_MAX_SIDE / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round((img.width || 1) * scale));
          const h = Math.max(1, Math.round((img.height || 1) * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const type = supportsWebp() ? 'image/webp' : 'image/png';
          canvas.toBlob(
            (blob) => {
              URL.revokeObjectURL(src);
              if (blob) resolve({ blob, type, ext: type === 'image/webp' ? 'webp' : 'png' });
              else reject(new Error('не удалось сжать картинку'));
            },
            type,
            0.92
          );
        } catch (err) {
          URL.revokeObjectURL(src);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(src);
        reject(new Error('не удалось прочитать картинку'));
      };
      img.src = src;
    });
  }

  async function uploadStickerFile(shot, packId) {
    const path = `stickers/${packId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${shot.ext}`;
    const { error } = await sb.storage.from(CHAT_BUCKET).upload(path, shot.blob, {
      cacheControl: '31536000',
      contentType: shot.type,
      upsert: false,
    });
    if (error) throw new Error(error.message || 'ошибка Storage');
    const { data } = sb.storage.from(CHAT_BUCKET).getPublicUrl(path);
    if (!data || !data.publicUrl) throw new Error('не удалось получить ссылку');
    return data.publicUrl;
  }

  async function createStickerPack(form) {
    if (DEMO) {
      toast('Подключите Supabase, чтобы создавать стикерпаки', 'error');
      return;
    }
    const fileInput = $('#sticker-files', form);
    const files = fileInput && fileInput.files ? Array.from(fileInput.files) : [];
    if (!files.length) {
      toast('Выберите картинки для стикеров', 'error');
      return;
    }
    const title = String(new FormData(form).get('title') || '').trim().slice(0, 32);
    if (!title) return;
    const btn = $('button[type="submit"]', form);
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Создаём пак…';
    }
    let packId = '';
    try {
      const { data: pack, error } = await sb.from('sticker_packs').insert({ title }).select('id').single();
      if (error || !pack) throw new Error((error && error.message) || 'RLS блокирует INSERT в sticker_packs');
      packId = pack.id;
      let done = 0;
      for (const file of files) {
        if (!/^image\//.test(file.type || '')) continue;
        if (btn) btn.textContent = `Обрабатываем ${done + 1} из ${files.length}…`;
        try {
          const shot = await compressSticker(file);
          const url = await uploadStickerFile(shot, packId);
          const { error: insErr } = await sb.from('stickers').insert({ pack_id: packId, image_url: url, order_index: done });
          if (insErr) throw insErr;
          done += 1;
        } catch (err) {
          console.warn('[sticker upload]', file && file.name, err);
        }
      }
      await loadStickers();
      state.stickerPack = packId;
      toast(
        done
          ? `Пак «${title}»: ${done} ${plural(done, 'стикер', 'стикера', 'стикеров')}`
          : `Пак «${title}» создан, но стикеры не загрузились`,
        done ? 'success' : 'error',
        4600
      );
      renderAdminBody($('#admin-body'));
      if (state.tab === 'chat') render();
    } catch (e) {
      console.error('[sticker pack]', e);
      const hint = /relation|does not exist/i.test(String(e.message || ''))
        ? ' Выполните SQL-блок 1.8.3 из schema.sql в Supabase.'
        : '';
      toast(`Не удалось создать пак: ${e.message || e}.${hint}`, 'error', 7200);
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Создать стикерпак';
      }
    }
  }

  async function deleteSticker(id) {
    if (DEMO) return;
    const st = customStickerById(id);
    if (!st) return;
    if (!confirm('Удалить этот стикер?')) return;
    const { data, error } = await sb.from('stickers').delete().eq('id', id).select('id');
    if (error || !data || !data.length) {
      toast(`Не удалось удалить стикер: ${(error && error.message) || 'RLS блокирует DELETE в stickers'}`, 'error', 6200);
      return;
    }
    await deleteStorageFileByUrl(st.image_url);
    await loadStickers();
    toast('Стикер удалён', 'success');
    renderAdminBody($('#admin-body'));
    if (state.tab === 'chat') render();
  }

  async function deleteStickerPack(id) {
    if (DEMO) return;
    const pack = (state.stickerPacks || []).find((pk) => String(pk.id) === String(id));
    if (!pack) return;
    const items = stickersOfPack(id);
    if (!confirm(`Удалить стикерпак «${pack.title}» вместе со ${items.length} ${plural(items.length, 'стикером', 'стикерами', 'стикерами')}?`)) return;
    const { data, error } = await sb.from('sticker_packs').delete().eq('id', id).select('id');
    if (error || !data || !data.length) {
      toast(`Не удалось удалить пак: ${(error && error.message) || 'RLS блокирует DELETE в sticker_packs'}`, 'error', 6200);
      return;
    }
    for (const it of items) await deleteStorageFileByUrl(it.image_url);
    await loadStickers();
    toast('Стикерпак удалён', 'success');
    renderAdminBody($('#admin-body'));
    if (state.tab === 'chat') render();
  }

  function stickersAdminBody() {
    const packs = state.stickerPacks || [];
    const rows = packs
      .map((pack) => {
        const items = stickersOfPack(pack.id);
        return `<div class="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
          <div class="admin-row">
            <p class="text-[12px] font-semibold text-slate-100">${esc(pack.title)}</p>
            <span class="text-[10.5px] text-slate-500">${items.length} ${plural(items.length, 'стикер', 'стикера', 'стикеров')}</span>
            <button class="icon-btn danger ml-auto" type="button" title="Удалить пак"
                    data-sticker-pack-del="${esc(String(pack.id))}"><i data-lucide="trash-2"></i></button>
          </div>
          <div class="sticker-admin-grid mt-2">
            ${
              items.length
                ? items
                    .map(
                      (it) => `<div class="sticker-admin-item">
                        <img src="${esc(it.image_url)}" alt="Стикер" loading="lazy" />
                        <button class="sticker-admin-x" type="button" title="Удалить стикер"
                                data-sticker-del="${esc(String(it.id))}"><i data-lucide="x"></i></button>
                      </div>`
                    )
                    .join('')
                : '<p class="text-[10.5px] text-slate-500">Пусто</p>'
            }
          </div>
        </div>`;
      })
      .join('');
    return `
      <p class="mt-3 text-[11px] leading-relaxed text-slate-500">
        Стикерпаки сразу видны всем участникам клана в пикере чата. Картинки сжимаются на клиенте
        до 256px по длинной стороне с сохранением прозрачности (WebP, при неподдержке — PNG).
      </p>
      <form id="sticker-pack-form" class="mt-3 space-y-2.5 rounded-xl border border-white/10 bg-white/[0.03] p-3">
        <label class="fld"><span>Название стикерпака</span>
          <input name="title" class="inp" required maxlength="32" placeholder="Вальхалла" />
        </label>
        <label class="fld"><span>Картинки стикеров (можно сразу несколько)</span>
          <input id="sticker-files" type="file" accept="image/*" multiple class="inp sticker-file-input" />
        </label>
        <p id="sticker-pack-hint" class="text-[10.5px] text-slate-500">Выбрано: 0</p>
        <button class="btn-primary" type="submit">Создать стикерпак</button>
      </form>
      <div class="mt-3 space-y-2">
        ${rows || emptyState('Стикерпаков пока нет — создайте первый', 'sticker')}
      </div>`;
  }

  const ROLE_CHECK_SQL =
    "alter table public.members drop constraint if exists members_role_check; " +
    "alter table public.members add constraint members_role_check " +
    "check (role in ('Глава','Лидер','Старейшина','Офицер','Участник','Разраб'));";

  function roleSqlHint(message) {
    return /check constraint|members_role_check|violates/i.test(String(message || ''))
      ? ` Сначала разрешите новые роли в Supabase SQL Editor: ${ROLE_CHECK_SQL}`
      : '';
  }

  async function changeMemberRole(id, role) {
    if (!id || !DB_MEMBER_ROLES.includes(role)) return;
    if (role === 'Разраб' && state.role !== 'dev') {
      toast('Роль «Разраб» выдаётся только кодом Разраба', 'error');
      return;
    }
    if (DEMO) {
      const m = (state.members || []).find((x) => String(x.id) === String(id));
      if (m) m.role = role;
      toast('Звание обновлено', 'success');
      return;
    }
    const { data, error } = await sb.from('members').update({ role }).eq('id', id).select('id');
    if (error) {
      console.error('[member role]', error);
      toast(`Не удалось изменить роль: ${error.message}${roleSqlHint(error.message)}`, 'error', 9000);
      return;
    }
    if (!data || !data.length) {
      toast('Supabase не изменил роль: RLS блокирует UPDATE в таблице members. Выполните SQL-политику для members.', 'error', 6000);
      return;
    }
    await reload('members');
    toast('Роль обновлена', 'success');
    onDataChanged();
    renderAdminBody($('#admin-body'));
  }

  async function saveMemberTag(id) {
    if (!id) return;
    const tagEl = $(`[data-tag-input="${id}"]`);
    const colorEl = $(`[data-tag-color="${id}"]`);
    const tag = String((tagEl && tagEl.value) || '').trim().slice(0, 16);
    const color = String((colorEl && colorEl.value) || '').trim();
    if (!TAG_COLORS.some(([hex]) => hex === color)) return;
    if (DEMO) {
      toast(tag ? 'Тег сохранён' : 'Тег убран', 'success');
      return;
    }
    const { data, error } = await sb
      .from('members')
      .update({ custom_tag: tag || null, tag_color: color })
      .eq('id', id)
      .select('id');
    if (error) {
      toast(`Не удалось сохранить тег: ${error.message}`, 'error', 6200);
      return;
    }
    if (!data || !data.length) {
      toast('Supabase не обновил тег: RLS блокирует UPDATE в members.', 'error', 6200);
      return;
    }
    await reload('members');
    toast(tag ? 'Тег сохранён' : 'Тег убран', 'success');
    onDataChanged();
    renderAdminBody($('#admin-body'));
  }

  async function resetMemberPassword(id, nick) {
    if (!id) return;
    if (!window.confirm(`Сбросить пароль игрока ${nick}? При следующем входе он задаст новый.`)) return;
    if (DEMO) {
      toast('Пароль сброшен: при следующем входе игрок задаст новый', 'success', 4200);
      return;
    }
    const { data, error } = await sb
      .from('members')
      .update({ password_hash: null })
      .eq('id', id)
      .select('id');
    if (error) {
      console.error('[password reset]', error);
      toast(`Не удалось сбросить пароль: ${error.message}`, 'error', 6000);
      return;
    }
    if (!data || !data.length) {
      toast('Supabase не сбросил пароль: RLS блокирует UPDATE в таблице members.', 'error', 6000);
      return;
    }
    toast('Пароль сброшен: при следующем входе игрок задаст новый', 'success', 4200);
  }

  function chatAdminBody() {
    const list = (state.messages || []).slice(-40).reverse();
    return `
      <div class="mt-3 flex items-center justify-between gap-2">
        <p class="text-[11px] text-slate-500">Всего сообщений: ${state.messages.length}</p>
        <button class="admin-chip" type="button" data-chat-refresh>Обновить</button>
      </div>
      <div class="mt-2 space-y-1.5">
        ${
          list.length
            ? list
                .map(
                  (m) => `
          <div class="admin-row">
            <div class="min-w-0">
              <p class="truncate text-[12px] font-semibold text-slate-100">${esc(m.nick || 'Гость')}
                <span class="text-[10px] font-normal text-slate-500">${esc(timeHM(m.created_at))}</span>
              </p>
              <p class="truncate text-[10.5px] text-slate-500">${esc(
                circleRef(m)
                  ? circleRef(m).expired
                    ? 'Видеосообщение истекло'
                    : 'Видеосообщение'
                  : msgText(m)
              )}</p>
            </div>
            <button class="icon-btn danger" type="button" title="Удалить" data-msg-del="${esc(String(m.id ?? ''))}">
              <i data-lucide="trash-2"></i>
            </button>
          </div>`
                )
                .join('')
            : emptyState('Сообщений нет', 'messages-square')
        }
      </div>`;
  }

  function devAdminBody() {
    const portalName = localStorage.getItem('nl_clan_name') || CFG.CLAN_NAME || 'Valhalla';
    const status = localStorage.getItem('nl_status') || '';
    const log = (state.punishments || [])
      .slice()
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    return `
      <form id="dev-portal-form" class="mt-3 grid grid-cols-2 gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] p-3">
        <label class="fld col-span-2"><span>Название портала</span><input name="clan_name" class="inp" maxlength="24" value="${esc(portalName)}" /></label>
        <label class="fld col-span-2"><span>Статус в шапке</span><input name="status" class="inp" maxlength="40" placeholder="набор открыт" value="${esc(status)}" /></label>
        <button class="btn-primary col-span-2" type="submit">Сохранить</button>
      </form>
      <form id="devlog-form" class="mt-3 grid gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] p-3">
        <p class="text-[12px] font-semibold text-slate-100">Новая запись Dev-лога</p>
        <label class="fld"><span>Версия</span><input name="version" class="inp" maxlength="12" placeholder="1.7.1" /></label>
        <label class="fld"><span>Заголовок</span><input name="title" class="inp" maxlength="80" placeholder="Что нового" /></label>
        <label class="fld"><span>Изменения (по одному в строке)</span>
          <textarea name="changes" class="inp" rows="4" placeholder="Эмодзи и стикеры в чате&#10;Профили игроков"></textarea>
        </label>
        <button class="btn-primary" type="submit">Опубликовать</button>
      </form>
      <div class="mt-3 flex flex-wrap gap-2">
        <button class="admin-chip" type="button" data-chat-clear>Очистить чат</button>
        <button class="admin-chip danger" type="button" data-auth-reset>Разлогинить всех игроков</button>
      </div>
      <div class="mt-4">
        <p class="section-title mb-2">Лог наказаний</p>
        <div class="space-y-1.5">
          ${log.length ? log.map(punishRow).join('') : emptyState('Лог пуст', 'gavel')}
        </div>
      </div>`;
  }

  // Админка — такая же вкладка, как «Клан» и «Инфо»: заголовок раздела и контент.
  function renderAdminTab() {
    const role = myRole();
    return `
      <div class="page-in space-y-4 px-4 pt-4 pb-8">
        ${statusBanner()}
        ${sectionHead('Админ-панель', role ? 'Роль: ' + esc(role.label) : 'Доступ не выдан')}
        <div id="admin-body"></div>
      </div>`;
  }

  function renderAdminBody(root) {
    if (!root) return;
    const allowed = allowedSections();
    const role = myRole();
    if (!role || !allowed.length) {
      root.innerHTML = `<div class="rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-3 text-[12px] leading-relaxed text-rose-100/85">
        У вашей роли нет прав на управление. Войдите с кодом доступа роли из config.js.
      </div>`;
      return;
    }
    if (!allowed.some(([key]) => key === state.adminSection)) state.adminSection = allowed[0][0];

    let body = '';
    if (state.adminSection === 'punishments') body = punishmentsAdminBody();
    else if (state.adminSection === 'members') body = membersAdminBody();
    else if (state.adminSection === 'chat') body = chatAdminBody();
    else if (state.adminSection === 'shop') body = shopAdminBody();
    else if (state.adminSection === 'stickers') body = stickersAdminBody();
    else if (state.adminSection === 'dev') body = devAdminBody();
    else body = `${adminRows(state.adminSection)}${adminForm(state.adminSection)}`;

    root.innerHTML = `
      <div class="mb-1 flex flex-wrap items-center gap-1.5 pb-1">
        ${allowed
          .map(
            ([key, label]) =>
              `<button class="admin-chip px-3 py-1.5 text-xs ${state.adminSection === key ? 'active' : ''}" type="button" data-admin-sec="${key}">${label}</button>`
          )
          .join('')}
      </div>
      ${body}
      <div class="mt-4 border-t border-white/10 pt-3">
        <p class="mb-2 text-[10.5px] text-slate-500">Вы вошли как <b class="text-slate-300">${esc(role.label)}</b>.</p>
        <button class="btn-ghost" type="button" data-role-exit>Выйти из роли</button>
      </div>`;
    icons();
    bindAdminBody();
  }

  function readForm(form) {
    const data = {};
    new FormData(form).forEach((v, k) => {
      const val = String(v).trim();
      data[k] = val === '' ? null : val;
    });
    return data;
  }

  function normalizePayload(section, data) {
    if (section === 'events' && data.starts_at) data.starts_at = new Date(data.starts_at).toISOString();
    if (section === 'cw_roster') {
      data.position = nums(data.position) || 1;
    }
    if (section === 'rules') data.order_index = nums(data.order_index) || 0;
    return data;
  }

  async function saveAdminEntry(section, data) {
    if (DEMO) {
      toast('Подключите Supabase, чтобы сохранять данные', 'error');
      return false;
    }
    const { data: inserted, error } = await sb.from(section).insert(data).select('id');
    if (error) {
      console.error('[admin insert]', error);
      toast(error.message || 'Ошибка сохранения', 'error', 3200);
      return false;
    }
    if (!inserted || !inserted.length) {
      toast(`Supabase не сохранил запись в ${section}: RLS блокирует INSERT.`, 'error', 6000);
      return false;
    }
    await reload(section === 'cw_roster' ? 'cw_roster' : section);
    return true;
  }

  async function deleteEntry(table, id, label) {
    if (DEMO) {
      toast('Демо-режим: удаление недоступно', 'error');
      return;
    }
    if (!confirm(`Удалить «${label || 'запись'}»?`)) return;
    const { data, error } = await sb.from(table).delete().eq('id', id).select('id');
    if (error) {
      console.error('[admin delete]', error);
      toast(`Не удалось удалить: ${error.message}`, 'error', 4200);
      return;
    }
    if (!data || !data.length) {
      toast(`Supabase не удалил запись: RLS блокирует DELETE в таблице ${table}. Выполните SQL-политику для ${table}.`, 'error', 6000);
      return;
    }
    await reload(table);
    toast('Удалено', 'success');
    onDataChanged();
    const body = $('#admin-body');
    renderAdminBody(body);
  }

  function bindAdminBody() {
    const body = $('#admin-body');
    if (!body) return;

    $$('[data-admin-sec]', body).forEach((b) =>
      b.addEventListener('click', () => {
        state.adminSection = b.dataset.adminSec;
        renderAdminBody(body);
      })
    );

    $$('[data-del-id]', body).forEach((b) =>
      b.addEventListener('click', () => deleteEntry(b.dataset.delTable, b.dataset.delId, b.dataset.delLabel))
    );

    const form = $('#admin-form', body);
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const section = form.dataset.section;
        const btn = $('button[type="submit"]', form);
        btn.disabled = true;
        btn.textContent = 'Сохраняем…';
        const ok = await saveAdminEntry(section, normalizePayload(section, readForm(form)));
        btn.disabled = false;
        btn.textContent = 'Добавлено';
        if (ok) {
          toast('Запись добавлена', 'success');
          form.reset();
          onDataChanged();
          renderAdminBody(body);
        } else {
          btn.textContent = 'Повторить';
        }
      });
    }

    const punishForm = $('#punish-form', body);
    if (punishForm) {
      punishForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('button[type="submit"]', punishForm);
        btn.disabled = true;
        btn.textContent = 'Сохраняем…';
        const ok = await savePunishment(readForm(punishForm));
        btn.disabled = false;
        btn.textContent = 'Выдать наказание';
        if (ok) {
          toast('Наказание выдано', 'success');
          punishForm.reset();
          renderAdminBody(body);
          if (state.tab === 'chat') render();
        }
      });
    }

    $$('[data-punish-del]', body).forEach((b) =>
      b.addEventListener('click', () => removePunishment(b.dataset.punishDel))
    );

    $$('[data-coins-op]', body).forEach((b) =>
      b.addEventListener('click', () => changeCoins(b.dataset.coinsId, b.dataset.coinsOp))
    );

    const shopAdd = $('#shop-add-form', body);
    if (shopAdd) {
      shopAdd.addEventListener('submit', async (e) => {
        e.preventDefault();
        const data = readForm(shopAdd);
        const name = String(data.name || '').trim().slice(0, 16);
        if (!name) return;
        const ok = await saveShopItem(null, {
          name,
          color: data.color || '#6366f1',
          price: Math.max(0, Math.round(Number(data.price) || 0)),
        });
        if (ok) {
          shopAdd.reset();
          renderAdminBody(body);
        }
      });
    }

    $$('[data-shop-save]', body).forEach((b) =>
      b.addEventListener('click', async () => {
        if (await saveShopItem(b.dataset.shopSave)) renderAdminBody(body);
      })
    );

    const stickerForm = $('#sticker-pack-form', body);
    if (stickerForm) {
      const files = $('#sticker-files', stickerForm);
      const hint = $('#sticker-pack-hint', stickerForm);
      if (files) {
        files.addEventListener('change', () => {
          const n = files.files ? files.files.length : 0;
          if (hint) hint.textContent = n ? `Выбрано картинок: ${n} — сожмём до 256px` : 'Выбрано: 0';
        });
      }
      stickerForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        await createStickerPack(stickerForm);
      });
    }
    $$('[data-sticker-del]', body).forEach((b) =>
      b.addEventListener('click', () => deleteSticker(b.dataset.stickerDel))
    );
    $$('[data-sticker-pack-del]', body).forEach((b) =>
      b.addEventListener('click', () => deleteStickerPack(b.dataset.stickerPackDel))
    );

    $$('[data-msg-del]', body).forEach((b) =>
      b.addEventListener('click', async () => {
        await deleteMessage(b.dataset.msgDel);
        if (state.adminSection === 'chat') renderAdminBody(body);
      })
    );

    $$('[data-member-role]', body).forEach((sel) =>
      sel.addEventListener('change', () => changeMemberRole(sel.dataset.memberRole, sel.value))
    );

    $$('[data-pass-reset]', body).forEach((b) =>
      b.addEventListener('click', () => resetMemberPassword(b.dataset.passReset, b.dataset.passNick || ''))
    );

    $('[data-chat-refresh]', body)?.addEventListener('click', async () => {
      await refreshMessages();
      renderAdminBody(body);
    });
    $('[data-chat-clear]', body)?.addEventListener('click', clearChat);
    $('[data-auth-reset]', body)?.addEventListener('click', bumpAuthEpoch);
    $('[data-role-exit]', body)?.addEventListener('click', exitRole);

    $$('[data-tag-save]', body).forEach((b) =>
      b.addEventListener('click', () => saveMemberTag(b.dataset.tagSave))
    );

    const devlogForm = $('#devlog-form', body);
    if (devlogForm) {
      devlogForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const data = readForm(devlogForm);
        if (!data.version || !data.title) {
          toast('Укажите версию и заголовок', 'error');
          return;
        }
        const { error } = await sb.from('devlog').insert({
          version: String(data.version).slice(0, 12),
          title: String(data.title).slice(0, 80),
          changes: data.changes || '',
        });
        if (error) {
          toast(`Не удалось опубликовать: ${error.message}`, 'error', 6200);
          return;
        }
        await reload('devlog');
        devlogForm.reset();
        toast('Запись опубликована', 'success');
        renderAdminBody(body);
      });
    }

    const devForm = $('#dev-portal-form', body);
    if (devForm) {
      devForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const data = readForm(devForm);
        if (data.clan_name) localStorage.setItem('nl_clan_name', data.clan_name);
        else localStorage.removeItem('nl_clan_name');
        if (data.status) localStorage.setItem('nl_status', data.status);
        else localStorage.removeItem('nl_status');
        applyPortalHeader();
        toast('Настройки портала сохранены', 'success');
        render();
      });
    }
  }

  async function savePunishment(data) {
    const nick = String((data && data.target_nick) || '').trim();
    if (!nick) return false;
    if (state.nick && nick.toLowerCase() === state.nick.toLowerCase()) {
      toast('Нельзя наказать самого себя', 'error');
      return false;
    }
    const minutes = nums(data.duration);
    const row = {
      target_nick: nick,
      type: data.type || 'warn',
      reason: data.reason || null,
      issued_by: state.nick || (myRole() ? myRole().label : 'админ'),
      expires_at: minutes > 0 ? new Date(Date.now() + minutes * 60e3).toISOString() : null,
    };
    if (DEMO) {
      state.punishments.unshift({ id: `local-${Date.now()}`, created_at: new Date().toISOString(), ...row });
      return true;
    }
    const { data: inserted, error } = await sb.from('punishments').insert(row).select('id');
    if (error) {
      console.error('[punish insert]', error);
      toast(error.message || 'Не удалось сохранить наказание', 'error', 3200);
      return false;
    }
    if (!inserted || !inserted.length) {
      toast('Supabase не сохранил наказание: RLS блокирует INSERT в таблице punishments.', 'error', 6000);
      return false;
    }
    await reload('punishments');
    return true;
  }

  async function removePunishment(id) {
    if (!id) return;
    if (DEMO || String(id).startsWith('local-')) {
      state.punishments = (state.punishments || []).filter((p) => String(p.id) !== String(id));
    } else {
      const { data, error } = await sb.from('punishments').delete().eq('id', id).select('id');
      if (error) {
        console.error('[punish delete]', error);
        toast(`Не удалось снять наказание: ${error.message}`, 'error', 4200);
        return;
      }
      if (!data || !data.length) {
        toast('Supabase не снял наказание: RLS блокирует DELETE в таблице punishments.', 'error', 6000);
        return;
      }
      await reload('punishments');
    }
    toast('Наказание снято', 'success');
    renderAdminBody($('#admin-body'));
    if (state.tab === 'chat') render();
  }

  async function refreshMessages() {
    if (DEMO) return;
    const { data } = await sb.from('messages').select('*').order('created_at', { ascending: false }).limit(80);
    if (data) state.messages = data.slice().reverse();
  }

  // Очистка только тест-канала: сообщения + их файлы. Общий чат не трогаем.
  async function clearTestChat() {
    if (!chatAdmin()) {
      toast('Очистка тест-чата доступна администраторам', 'error');
      return;
    }
    if (!confirm('Удалить все сообщения и медиа тест-чата? Общий чат останется как есть.')) return;

    const rows = (state.messages || []).filter(isTestMsg);
    if (DEMO) {
      state.messages = (state.messages || []).filter((m) => !isTestMsg(m));
      toast('Тест-чат очищен', 'success');
      render();
      return;
    }

    stopVoice();
    let removedFiles = 0;
    for (const m of rows) {
      for (const mediaUrl of mediaUrls(m)) {
        if (await deleteStorageFileByUrl(mediaUrl)) removedFiles += 1;
      }
      const circle = circleRef(m);
      if (circle && circle.url && (await deleteStorageFileByUrl(circle.url))) removedFiles += 1;
    }

    const { data, error } = await sb
      .from('messages')
      .delete()
      .like('text', TEST_TAG + '%')
      .select('id');
    if (error) {
      console.error('[chat test clear]', error);
      toast(`Не удалось очистить тест-чат: ${error.message}`, 'error', 5200);
      return;
    }
    const deleted = (data || []).length;
    if (!deleted && rows.length) {
      toast(
        'База не удалила сообщения тест-чата: RLS блокирует DELETE в таблице messages.',
        'error',
        6500
      );
      return;
    }
    state.messages = (state.messages || []).filter((m) => !isTestMsg(m));
    toast(`Тест-чат очищен: сообщений — ${deleted}, файлов — ${removedFiles}`, 'success', 4200);
    render();
  }

  async function clearChat() {
    if (!can('dev')) {
      toast('Очистка чата доступна только роли «Разраб»', 'error');
      return;
    }
    if (!confirm('Удалить все сообщения чата? Действие необратимо.')) return;

    if (DEMO) {
      state.messages = [];
      toast('Чат очищен', 'success');
      renderAdminBody($('#admin-body'));
      if (state.tab === 'chat') render();
      return;
    }

    stopVoice();
    // Storage: удаляем все файлы бакета до очистки таблицы.
    let removedFiles = 0;
    try {
      // Файлы стикеров лежат в том же бакете — их очистка чата не трогает.
      const chatFiles = (await listChatFiles()).filter((path) => !path.startsWith('stickers/'));
      removedFiles = await removeChatFiles(chatFiles);
    } catch (err) {
      console.warn('[chat media clear]', err);
      toast(`Storage не очищен: ${err.message}. Сообщения удалим, файлы останутся.`, 'error', 6500);
    }

    // Удаляем все строки и просим вернуть их id: так видно реальное количество.
    const { data, error } = await sb.from('messages').delete().not('id', 'is', null).select('id');
    if (error) {
      console.error('[chat clear]', error);
      toast(`Не удалось очистить чат: ${error.message}`, 'error', 5200);
      return;
    }

    const deleted = (data || []).length;
    if (!deleted) {
      // RLS: PostgREST вернул 200 и пустой список — в базе всё осталось.
      await refreshMessages();
      renderAdminBody($('#admin-body'));
      if (state.tab === 'chat') render();
      toast(
        'База не удалила ни одного сообщения: RLS блокирует DELETE в таблице messages. ' +
          'Выполните в Supabase SQL: create policy "public delete messages" on public.messages for delete using (true);',
        'error',
        9000
      );
      return;
    }

    state.messages = [];
    toast(`Чат очищен: сообщений — ${deleted}, файлов — ${removedFiles}`, 'success', 4200);
    renderAdminBody($('#admin-body'));
    if (state.tab === 'chat') render();
  }

  async function exitRole() {
    if (localStorage.getItem('nl_role') === 'dev') await demoteDevRoleInDb();
    state.role = '';
    localStorage.removeItem('nl_role');
    updateRoleBadge();
    closeModal();
    toast('Роль сброшена', 'info');
    render();
  }

  function onDataChanged() {
    if (state.tab === 'home') render();
    if (state.tab === 'clan') render();
    if (state.tab === 'shop') render();
    if (state.tab === 'info') render();
  }

  function openAdminPanel() {
    if (!adminEntryAllowed()) {
      state.role = '';
      localStorage.removeItem('nl_role');
      updateRoleBadge();
      toast('Сначала введите код доступа', 'error');
      return;
    }
    const first = allowedSections()[0];
    if (first && !eitherAllowed(state.adminSection)) state.adminSection = first[0];
    switchTab('admin');
  }

  // Скрытый вход для Разраба: удержание логотипа клана в шапке 5 секунд.
  const DEV_HOLD_MS = 5000;
  const DEV_HOLD_HINT_MS = 500;
  let devHoldTimer = null;
  let devHoldHintTimer = null;

  function cancelDevHold() {
    clearTimeout(devHoldTimer);
    clearTimeout(devHoldHintTimer);
    devHoldTimer = null;
    devHoldHintTimer = null;
    $('#brand-logo')?.classList.remove('is-holding');
  }

  function bindDevHold() {
    const logo = $('#brand-logo');
    if (!logo || logo.dataset.holdBound) return;
    logo.dataset.holdBound = '1';
    logo.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      cancelDevHold();
      // Подсказка: мягкое свечение через полсекунды удержания.
      devHoldHintTimer = setTimeout(() => logo.classList.add('is-holding'), DEV_HOLD_HINT_MS);
      devHoldTimer = setTimeout(() => {
        cancelDevHold();
        openDevCodeSheet();
      }, DEV_HOLD_MS);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((evt) =>
      logo.addEventListener(evt, cancelDevHold)
    );
    logo.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      cancelDevHold();
    });
    logo.addEventListener('dragstart', (e) => e.preventDefault());
  }

  function openDevCodeSheet() {
    openSheet({
      title: 'Код Разраба',
      subtitle: 'Технический доступ. Код спрашивайте у лидера клана.',
      iconName: 'terminal',
      body: `
        <form id="dev-code">
          <label class="fld">
            <span>Код доступа</span>
            <input id="dev-code-input" type="password" class="inp" required autocomplete="off" placeholder="••••••••" />
          </label>
          <button class="btn-primary" type="submit">Активировать</button>
          <button class="btn-ghost" type="button" data-close>Отмена</button>
        </form>`,
      onMount(sheet) {
        const form = $('#dev-code', sheet);
        const input = $('#dev-code-input', sheet);
        if (!form || !input) return;
        input.focus();
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const role = roleByCode(input.value);
          if (!role) {
            form.classList.add('shake');
            input.value = '';
            toast('Неверный код', 'error');
            setTimeout(() => form.classList.remove('shake'), 450);
            return;
          }
          state.role = role;
          localStorage.setItem('nl_role', role);
          updateRoleBadge();
          closeModal();
          toast(`Роль: ${roleDef(role).label}`, 'success');
          if (role === 'dev') grantDevRoleInDb();
          switchTab('admin');
        });
      },
    });
  }

  function bindVersionTaps() {
    $$('[data-app-version]').forEach((el) => {
      if (el.dataset.tapBound) return;
      el.dataset.tapBound = '1';
      el.title = 'Что нового';
      el.addEventListener('click', () => openDevlogSheet());
    });
  }

  function eitherAllowed(key) {
    return allowedSections().some(([k]) => k === key);
  }

  /* ============================================================
   * 13. Копирование
   * ============================================================ */
  async function copyText(text, silent) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      if (!silent) toast(`«${text}» скопирован`, 'success');
      return true;
    } catch (err) {
      console.warn(err);
      toast('Браузер не разрешил копирование', 'error');
      return false;
    }
  }

  // Кнопка «Копировать» у промокода: код в буфер, текст на пару секунд — «Скопировано ✓».
  async function copyPromoCode(btn) {
    const ok = await copyText(btn.dataset.copy, true);
    if (!ok) return;
    const label = btn.querySelector('span');
    if (!label) return;
    btn.classList.add('copied');
    label.textContent = 'Скопировано ✓';
    if (btn.copyTimer) clearTimeout(btn.copyTimer);
    btn.copyTimer = setTimeout(() => {
      if (btn.isConnected) {
        btn.classList.remove('copied');
        label.textContent = 'Копировать';
      }
      btn.copyTimer = null;
    }, 1800);
  }

  /* ============================================================
   * 14. Делегирование событий
   * ============================================================ */
  function bindGlobal() {
    $$('.tab-btn, .side-btn[data-tab]').forEach((btn) =>
      btn.addEventListener('click', () => {
        if (state.tab === btn.dataset.tab) {
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        switchTab(btn.dataset.tab);
        window.scrollTo({ top: 0, behavior: 'auto' });
      })
    );

    $('#nick-btn')?.addEventListener('click', askNick);
    $('#side-logout')?.addEventListener('click', logout);

    // Клик по смайлу не уводит фокус из поля ввода, иначе теряется позиция курсора.
    $('#view')?.addEventListener('mousedown', (e) => {
      if (e.target.closest && e.target.closest('#chat-emoji [data-emoji]')) e.preventDefault();
    });

    // Делегирование кликов внутри view
    $('#view')?.addEventListener('click', (e) => {
      const profileEl = e.target.closest('[data-profile]');
      if (profileEl) {
        openProfile(profileEl.dataset.profile);
        return;
      }
      const circleEl = e.target.closest('[data-circle]');
      if (circleEl) {
        toggleCircleSound(circleEl);
        return;
      }
      const shopBuy = e.target.closest('[data-buy-tag]');
      if (shopBuy) {
        toggleShopTag(shopBuy.dataset.buyTag);
        return;
      }
      if (e.target.closest('[data-info-version]')) {
        openDevlogSheet();
        return;
      }
      if (e.target.closest('[data-chat-emoji]')) {
        toggleEmojiPanel();
        return;
      }
      const emojiTab = e.target.closest('[data-emoji-tab]');
      if (emojiTab) {
        switchEmojiTab(emojiTab.dataset.emojiTab);
        return;
      }
      const emojiBtn = e.target.closest('[data-emoji]');
      if (emojiBtn) {
        // Строка «Часто используемые» перерисовывается прямо в этом клике,
        // поэтому гасим всплытие: иначе обработчик документа решит, что клик был мимо панели.
        e.stopPropagation();
        insertEmoji(emojiBtn.dataset.emoji);
        return;
      }
      const packTab = e.target.closest('[data-sticker-pack]');
      if (packTab) {
        e.stopPropagation();
        state.stickerPack = packTab.dataset.stickerPack;
        paintStickerPane();
        return;
      }
      const stickerBtn = e.target.closest('[data-sticker-image]');
      if (stickerBtn) {
        e.stopPropagation();
        sendStickerImage(stickerBtn.dataset.stickerImage);
        return;
      }
      if (!e.target.closest('#chat-emoji')) toggleEmojiPanel(false);
      const guideLinkEl = e.target.closest('.guide-body a');
      if (guideLinkEl) {
        // Ссылка открывается в новой вкладке, аккордеон гайда не сворачиваем.
        e.stopPropagation();
        return;
      }
      const delMsg = e.target.closest('[data-msg-del]');
      if (delMsg) {
        deleteMessage(delMsg.dataset.msgDel);
        return;
      }
      const replyBtn = e.target.closest('[data-msg-reply]');
      if (replyBtn) {
        startReply(replyBtn.dataset.msgReply);
        return;
      }
      const quote = e.target.closest('[data-reply-jump]');
      if (quote) {
        jumpToMessage(quote.dataset.replyJump);
        return;
      }
      const mention = e.target.closest('[data-mention]');
      if (mention) {
        insertMention(mention.dataset.mention);
        return;
      }
      const copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) {
        copyPromoCode(copyBtn);
        return;
      }
      const goto = e.target.closest('[data-goto]');
      if (goto) {
        switchTab(goto.dataset.goto, goto.dataset.sub);
        const anchor = goto.dataset.anchor;
        if (anchor) {
          requestAnimationFrame(() => {
            document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        }
        return;
      }
      const sub = e.target.closest('#clan-seg [data-sub]');
      if (sub) {
        state.clanTab = sub.dataset.sub;
        persistUi();
        if (state.tab === 'chat') markChatRead();
        else refreshUnread();
        render();
        return;
      }
      const cat = e.target.closest('[data-guide-cat]');
      if (cat) {
        state.guideCat = cat.dataset.guideCat;
        render();
      }
    });

    // Живой поиск
    $('#view')?.addEventListener('input', (e) => {
      if (e.target.id === 'chat-input') {
        showMentions(e.target);
        autoGrowComposer();
        return;
      }
      if (e.target.id !== 'member-search') return;
      state.search = e.target.value;
      const list = $('#members-list');
      if (list) {
        list.innerHTML = membersList();
        icons();
      }
    });

    // Отправка сообщения / картинки
    $('#view')?.addEventListener('submit', async (e) => {
      if (e.target.id !== 'chat-form') return;
      e.preventDefault();
      const input = $('#chat-input');
      if (!input) return;
      const val = input.value.trim();
      const pending = (state.pendingImages || []).slice();
      if (!val && !pending.length) return;
      input.value = '';
      autoGrowComposer();
      hideMentions();
      toggleEmojiPanel(false);
      if (pending.length) {
        clearImagePreview();
        await sendImageBatch(pending, val);
        return;
      }
      sendMessage(val);
    });

    // Клавиатура как в ВК: Enter — отправить, Shift+Enter — перенос строки,
    // Escape — закрыть подсказки/ответ/картинку.
    $('#view')?.addEventListener('keydown', (e) => {
      const input = e.target.closest && e.target.closest('#chat-input');
      if (!input || e.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (moveMention(e.key === 'ArrowDown' ? 1 : -1)) {
          e.preventDefault();
          return;
        }
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && mentionButtons().length) {
        if (chooseMention()) {
          e.preventDefault();
          return;
        }
      }
      if (e.key === 'Escape') {
        if (mentionButtons().length) hideMentions();
        else if (state.replyTo) cancelReply();
        else if (state.pendingImages.length) clearImagePreview();
        else return;
        e.preventDefault();
        return;
      }
      if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      const form = $('#chat-form');
      if (!form) return;
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    });

    // Ctrl+V с картинкой в буфере: сразу в превью над полем ввода.
    $('#view')?.addEventListener('paste', (e) => {
      if (!e.target.closest || !e.target.closest('.chat-screen')) return;
      const items = (e.clipboardData && e.clipboardData.items) || [];
      const files = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind !== 'file' || !/^image\//.test(item.type || '')) continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
      if (!files.length) return;
      e.preventDefault();
      addImages(files);
    });

    // Drag & Drop изображения прямо в чат.
    let dragDepth = 0;
    const setDropLayer = (on) => {
      const screen = $('.chat-screen');
      const layer = $('#chat-drop');
      if (screen) screen.classList.toggle('dragging-file', on);
      if (layer) layer.hidden = !on;
    };
    const hasFiles = (e) => {
      const types = (e.dataTransfer && e.dataTransfer.types) || [];
      return Array.prototype.indexOf.call(types, 'Files') !== -1;
    };
    $('#view')?.addEventListener('dragenter', (e) => {
      if (!e.target.closest || !e.target.closest('.chat-screen') || !hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      setDropLayer(true);
    });
    $('#view')?.addEventListener('dragover', (e) => {
      if (!e.target.closest || !e.target.closest('.chat-screen') || !hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    $('#view')?.addEventListener('dragleave', (e) => {
      if (!e.target.closest || !e.target.closest('.chat-screen')) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) setDropLayer(false);
    });
    $('#view')?.addEventListener('drop', (e) => {
      if (!e.target.closest || !e.target.closest('.chat-screen') || !hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      setDropLayer(false);
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      const images = files.filter((f) => /^image\//.test(f.type || ''));
      if (images.length) addImages(images);
      else if (files.length) toast('Можно прикрепить только изображения', 'error', 3000);
    });

    // Выбор картинок через скрепку (можно несколько сразу)
    $('#view')?.addEventListener('change', (e) => {
      if (e.target.id !== 'chat-file') return;
      const files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = '';
      if (files.length) addImages(files);
    });

    // Скрепка, микрофон, превью и панель записи
    $('#view')?.addEventListener('click', (e) => {
      const roomBtn = e.target.closest('[data-chat-room]');
      if (roomBtn) {
        const room = roomBtn.dataset.chatRoom === 'test' ? 'test' : 'general';
        if (room === 'test' && !chatAdmin()) return;
        if (state.chat !== room) {
          state.chat = room;
          state.replyTo = null;
          state.pendingImages = [];
          chatPinOnce = true;
          render();
        }
        return;
      }
      if (e.target.closest('[data-test-clear]')) {
        clearTestChat();
        return;
      }
      if (e.target.closest('#chat-scroll-down')) {
        chatPinned = true;
        setChatNewCount(0);
        const box = $('#chat-scroll');
        if (box) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
        markChatRead();
        updateScrollDown();
        return;
      }
      if (e.target.closest('#chat-reply-x')) {
        cancelReply();
        return;
      }
      if (e.target.closest('[data-chat-attach]')) {
        $('#chat-file')?.click();
        return;
      }
      const removeShot = e.target.closest('[data-preview-remove]');
      if (removeShot) {
        removePendingImage(Number(removeShot.dataset.previewRemove));
        return;
      }
      if (e.target.closest('#rec-cancel')) {
        cancelRecording();
        return;
      }
      if (e.target.closest('#rec-send')) stopRecording();
    });

    bindMessageActions();

    // Свайп по фото в полноэкранном просмотрщике (как в ВК).
    if (document.body.dataset.lightboxSwipe !== '1') {
      document.body.dataset.lightboxSwipe = '1';
      let lbPress = null;
      document.addEventListener('pointerdown', (e) => {
        const box = $('#lightbox');
        if (!box || !box.classList.contains('open')) return;
        if (e.target.closest && e.target.closest('button')) return;
        lbPress = { x: e.clientX, y: e.clientY };
      });
      document.addEventListener('pointerup', (e) => {
        if (!lbPress) return;
        const dx = e.clientX - lbPress.x;
        const dy = e.clientY - lbPress.y;
        lbPress = null;
        // Свайп вниз закрывает просмотрщик (как в мессенджерах).
        if (dy >= 60 && dy > Math.abs(dx) * 1.2) {
          closeLightbox();
          return;
        }
        if (Math.abs(dx) < 46 || Math.abs(dx) < Math.abs(dy)) return;
        stepLightbox(dx < 0 ? 1 : -1);
      });
    }

    // Лайтбокс для картинок в чате
    // Если игрок отлистал ленту вверх — перестаём «приклеивать» её к низу.
    document.addEventListener(
      'scroll',
      (e) => {
        const box = e.target;
        if (!box || box.id !== 'chat-scroll') return;
        chatPinned = isChatNearBottom(box);
        if (chatPinned) {
          setChatNewCount(0);
          markChatRead();
        }
        updateScrollDown();
      },
      true
    );
    document.addEventListener('click', (e) => {
      // Отсоединённая цель = элемент уже перерисован, клик не считаем «мимо панели».
      if (!e.target.isConnected) return;
      if (!e.target.closest('#chat-emoji') && !e.target.closest('[data-chat-emoji]')) toggleEmojiPanel(false);
      if (!e.target.closest('#chat-mentions') && !e.target.closest('[data-mention]')) hideMentions();
      if (e.target.closest('#lightbox-prev')) {
        stepLightbox(-1);
        return;
      }
      if (e.target.closest('#lightbox-next')) {
        stepLightbox(1);
        return;
      }
      const media = e.target.closest('[data-lightbox]');
      if (media) {
        const holder = media.closest('.msg');
        const msg = holder
          ? (state.messages || []).find((x) => String(x.id) === String(holder.dataset.id))
          : null;
        const urls = msg && msg.media_type === 'image' ? mediaUrls(msg) : [media.dataset.lightbox];
        openLightbox(media.dataset.lightbox, urls, Number(media.dataset.galleryIndex || 0));
        return;
      }
      const vPlay = e.target.closest('[data-voice-play]');
      if (vPlay) {
        toggleVoice(vPlay.closest('[data-voice]'));
        return;
      }
      const vRate = e.target.closest('[data-voice-rate]');
      if (vRate) {
        nextVoiceRate(vRate.closest('[data-voice]'));
        return;
      }
      const vWave = e.target.closest('[data-voice-wave]');
      if (vWave) {
        const rect = vWave.getBoundingClientRect();
        if (rect.width) seekVoice(vWave.closest('[data-voice]'), (e.clientX - rect.left) / rect.width);
        return;
      }
      if (e.target.closest('#lightbox-close') || e.target.id === 'lightbox') closeLightbox();
    });
    document.addEventListener('keydown', (e) => {
      const circleKey = e.target.closest && e.target.closest('[data-circle]');
      if (circleKey && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        toggleCircleSound(circleKey);
        return;
      }
      const lb = $('#lightbox');
      if (lb && lb.classList.contains('open') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        stepLightbox(e.key === 'ArrowRight' ? 1 : -1);
        return;
      }
      const wave = e.target.closest && e.target.closest('[data-voice-wave]');
      if (wave && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        const wrap = wave.closest('[data-voice]');
        const el = voiceWrap === wrap ? voiceAudio : null;
        const dur = el && Number.isFinite(el.duration) ? el.duration : 0;
        if (dur) seekVoice(wrap, (el.currentTime + (e.key === 'ArrowRight' ? 5 : -5)) / dur);
        return;
      }
      if (e.key !== 'Escape') return;
      hideMentions();
      closeLightbox();
      if (recording) cancelRecording();
      if (circleRec) finishCircle(false);
    });
  }

  /* ============================================================
   * 14.1 Память вкладок/прокрутки и непрочитанные сообщения
   * ============================================================ */
  const UI_TAB_KEY = 'nl_tab';
  const UI_CLAN_KEY = 'nl_clan_tab';
  const READ_KEY = 'nl_last_read_msg_time';
  let scrollSaveTimer = null;

  function uiScrollKey() {
    return `nl_scroll_${state.tab}_${state.clanTab}`;
  }

  function readStore(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function writeStore(key, value) {
    try {
      sessionStorage.setItem(key, String(value));
    } catch (e) {
      /* приватный режим — просто не запоминаем */
    }
  }

  function persistUi() {
    writeStore(UI_TAB_KEY, state.tab);
    writeStore(UI_CLAN_KEY, state.clanTab);
  }

  function persistScroll() {
    // Чат всегда открывается внизу — позицию не запоминаем.
    if (state.tab === 'chat') return;
    writeStore(uiScrollKey(), Math.round(window.scrollY || 0));
  }

  function trackScroll() {
    window.addEventListener(
      'scroll',
      () => {
        clearTimeout(scrollSaveTimer);
        scrollSaveTimer = setTimeout(persistScroll, 180);
      },
      { passive: true }
    );
  }

  function restoreUi() {
    const tab = readStore(UI_TAB_KEY);
    const clanTab = readStore(UI_CLAN_KEY);
    if (tab && VIEWS[tab]) state.tab = tab;
    if (clanTab) state.clanTab = clanTab;
  }

  function restoreScroll() {
    if (state.tab === 'chat') {
      // Для чата сохранённую позицию полностью игнорируем.
      pinChatBottom();
      return;
    }
    const saved = Number(readStore(uiScrollKey()));
    if (!Number.isFinite(saved) || saved <= 0) return;
    window.scrollTo({ top: saved, behavior: 'auto' });
    // Лейаут после рендера может «дорасти» — добиваем позицию вторым проходом.
    setTimeout(() => {
      if (Math.abs((window.scrollY || 0) - saved) > 4) window.scrollTo({ top: saved, behavior: 'auto' });
    }, 220);
  }

  function readStamp() {
    try {
      return localStorage.getItem(READ_KEY) || '';
    } catch (e) {
      return '';
    }
  }

  function markChatRead() {
    const newest = (state.messages || []).reduce((acc, m) => {
      if (isTestMsg(m)) return acc;
      const t = new Date(m.created_at || 0).getTime();
      return t > acc ? t : acc;
    }, 0);
    try {
      localStorage.setItem(READ_KEY, String(newest || Date.now()));
    } catch (e) {
      /* localStorage недоступен */
    }
    state.unread = 0;
    updateUnreadBadge();
  }

  // Метка хранится как epoch-ms, но понимаем и ISO-строку из старых версий.
  function readStampMs() {
    const raw = readStamp();
    if (!raw) return 0;
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
    return Date.parse(raw) || 0;
  }

  function isUnread(m) {
    if (!m || isTestMsg(m)) return false;
    if (state.nick && String(m.nick || '').toLowerCase() === state.nick.toLowerCase()) return false;
    return new Date(m.created_at || 0).getTime() > readStampMs();
  }

  function refreshUnread() {
    if (state.tab === 'chat') {
      markChatRead();
      return;
    }
    // Первый запуск: фиксируем текущую ленту как прочитанную без бейджа.
    if (!readStamp()) {
      markChatRead();
      return;
    }
    state.unread = (state.messages || []).filter(isUnread).length;
    updateUnreadBadge();
  }

  function updateUnreadBadge() {
    const n = state.unread || 0;
    $$('[data-unread-badge]').forEach((el) => {
      el.textContent = n > 9 ? '9+' : String(n);
      el.classList.toggle('hidden', n === 0);
      el.hidden = n === 0;
    });
  }

  /* ============================================================
   * 14b. PWA: установка, Service Worker, уведомления
   * ============================================================ */
  let swReg = null;
  let swBound = false;

  const notifSupported = () => typeof window !== 'undefined' && 'Notification' in window;

  function notifPermission() {
    return notifSupported() ? Notification.permission : 'unsupported';
  }






  /* ---------- Service Worker ---------- */
  function handleSwMessage(event) {
    const data = event.data || {};
    if (data.type !== 'open-tab') return;
    if (!state.authed) return;
    try {
      window.focus();
    } catch (e) {
      /* ignore */
    }
    switchTab(data.tab === 'home' ? 'home' : 'chat');
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (!swBound) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
      swBound = true;
    }
    // OneSignal регистрируется в отдельном scope (push/), поэтому наш sw.js
    // остаётся хозяином корня: офлайн, установка PWA и клики по локальным уведомлениям.
    // Относительный путь: работает и на GitHub Pages в подпапке.
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        swReg = reg;
      })
      .catch((err) => console.warn('[sw]', err));
  }

  /* ---------- Установка приложения ---------- */
  function isStandalone() {
    return (
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  function isIosDevice() {
    const ua = navigator.userAgent || '';
    return /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  }

  function installHint() {
    if (installPrompt) return 'Нажмите кнопку — браузер предложит установить портал на главный экран.';
    if (isIosDevice()) return 'В Safari нажмите «Поделиться» → «На экран Домой».';
    return 'Откройте меню браузера и выберите «Установить приложение» или «На главный экран».';
  }

  function installCardHtml() {
    if (isStandalone()) return '';
    return `
      <section class="mt-4 rounded-xl border border-white/10 bg-white/5 p-3">
        <div class="flex items-center gap-2">
          <i data-lucide="download" class="h-4 w-4 text-indigo-300"></i>
          <p class="text-[12px] font-semibold text-slate-100">Установить как приложение</p>
        </div>
        <p class="mt-1 text-[10.5px] leading-snug text-slate-400">${esc(installHint())}</p>
        <button class="btn-primary" type="button" data-install-app ${installPrompt ? '' : 'hidden'}>Установить</button>
      </section>`;
  }

  async function promptInstall() {
    if (!installPrompt) {
      toast(isIosDevice() ? 'В Safari: «Поделиться» → «На экран Домой»' : 'Меню браузера → «Установить приложение»', 'info', 5200);
      return;
    }
    const ev = installPrompt;
    installPrompt = null;
    try {
      ev.prompt();
      const res = await ev.userChoice;
      if (res && res.outcome === 'accepted') toast('Устанавливаем приложение…', 'success', 3200);
    } catch (e) {
      console.warn('[install]', e);
    }
    const btn = document.querySelector('[data-install-app]');
    if (btn) btn.hidden = true;
  }

  /* ---------- Подсказка «установи на экран телефона» при первом входе ---------- */
  const INSTALL_GUIDE_KEY = 'nl_install_guide_seen';

  function installGuideHtml() {
    const ios = isIosDevice();
    const steps = ios
      ? [
          'Нажмите кнопку «Поделиться» (квадрат со стрелкой вверх) внизу экрана Safari.',
          'Выберите в меню «На экран Домой» и нажмите «Добавить».',
          'Откройте приложение с рабочего стола и включите уведомления в профиле (нажав на свой ник).',
        ]
      : [
          installPrompt
            ? 'Нажмите кнопку «Установить приложение» ниже.'
            : 'Нажмите меню браузера (⋮) и выберите «Установить приложение» / «Добавить на главный экран».',
          'Подтвердите установку — иконка Valhalla появится на главном экране.',
          'Откройте приложение с рабочего стола и включите уведомления в профиле (нажав на свой ник).',
        ];
    const action = ios
      ? ''
      : installPrompt
        ? '<button class="btn-primary" type="button" data-install-app>Установить приложение</button>'
        : '<p class="guide-hint">Меню браузера (⋮) → «Установить приложение» / «Добавить на главный экран», затем включите уведомления в профиле.</p>';
    return `
      <ol class="guide-steps">${steps
        .map((s, i) => `<li class="guide-step"><span class="guide-step-num">${i + 1}</span><div>${esc(s)}</div></li>`)
        .join('')}</ol>
      ${action}
      <button class="btn-primary" type="button" data-install-guide-close>Понятно, закрыть</button>`;
  }

  function maybeShowInstallGuide() {
    try {
      if (localStorage.getItem(INSTALL_GUIDE_KEY) === '1') return;
    } catch (e) {
      /* localStorage недоступен — просто не показываем */
      return;
    }
    if (isStandalone()) return;
    if (window.matchMedia && window.matchMedia('(min-width: 1024px)').matches) return;
    try {
      localStorage.setItem(INSTALL_GUIDE_KEY, '1');
    } catch (e) {
      /* ignore */
    }
    openSheet({
      title: 'Установи Valhalla на экран телефона',
      subtitle: 'Быстрый доступ в один тап и стабильные уведомления об ивентах и чате.',
      iconName: 'smartphone',
      body: installGuideHtml(),
      onMount(sheet) {
        sheet.addEventListener('click', (e) => {
          if (e.target.closest('[data-install-guide-close]')) closeModal();
          else if (e.target.closest('[data-install-app]')) promptInstall();
        });
      },
    });
  }

  /* ---------- Web Push через OneSignal v16 ---------- */
  const PUSH_TAG_KEY = 'nl_push_nick';
  let pushBound = false;

  function oneSignal() {
    const os = window.OneSignal;
    return os && os.User ? os : null;
  }

  function whenOneSignal(cb) {
    const os = oneSignal();
    if (os) {
      cb(os);
      return;
    }
    window.addEventListener(
      'onesignal:ready',
      () => {
        const ready = oneSignal();
        if (ready) cb(ready);
      },
      { once: true }
    );
  }

  function pushSupported() {
    return !!(
      window.CONFIG &&
      window.CONFIG.ONESIGNAL_APP_ID &&
      typeof Notification !== 'undefined' &&
      'serviceWorker' in navigator
    );
  }

  function pushOptedIn() {
    const os = oneSignal();
    try {
      return !!(os && os.User && os.User.PushSubscription && os.User.PushSubscription.optedIn);
    } catch (e) {
      return false;
    }
  }

  function pushStatusLabel() {
    if (!pushSupported()) return { text: 'Недоступно', cls: 'role-member' };
    if (!oneSignal()) return { text: 'Загрузка…', cls: 'role-member' };
    if (pushOptedIn()) return { text: 'Подписка активна', cls: 'badge-live' };
    return { text: 'Не подписан', cls: 'role-member' };
  }

  // Тег nick привязывает устройство к игроку: по нему воркер выбирает получателей.
  async function syncPushNick() {
    const os = oneSignal();
    const nick = String(state.nick || '').trim();
    if (!os || !nick) return false;
    try {
      await os.User.addTag('nick', nick);
      try {
        localStorage.setItem(PUSH_TAG_KEY, nick);
      } catch (e) {
        /* ignore */
      }
      return true;
    } catch (e) {
      console.warn('[push] tag', e);
      return false;
    }
  }

  async function clearPushNick() {
    const os = oneSignal();
    if (!os) return;
    try {
      if (typeof os.User.removeTag === 'function') await os.User.removeTag('nick');
      else await os.User.addTag('nick', '');
    } catch (e) {
      console.warn('[push] remove tag', e);
    }
    try {
      localStorage.removeItem(PUSH_TAG_KEY);
    } catch (e) {
      /* ignore */
    }
  }

  function bindPushEvents() {
    const os = oneSignal();
    if (!os || pushBound) return;
    pushBound = true;
    try {
      os.User.PushSubscription.addEventListener('change', () => refreshNotificationsSection());
    } catch (e) {
      /* ignore */
    }
  }

  // На устройстве могла остаться старая регистрация OneSignal на корне (её
  // подписка жила отдельно от текущей на /push/) — тогда один пуш показывался
  // дважды. Снимаем такие регистрации, но только если актуальная существует.
  async function dropStalePushWorkers() {
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.getRegistrations) return 0;
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      const isPush = (reg) => {
        const worker = reg.active || reg.waiting || reg.installing;
        return String((worker && worker.scriptURL) || '').indexOf('OneSignalSDK') !== -1;
      };
      const isCurrent = (reg) => /\/push\/$/.test(String(reg.scope || ''));
      if (!regs.some((reg) => isPush(reg) && isCurrent(reg))) return 0;
      const stale = regs.filter((reg) => isPush(reg) && !isCurrent(reg));
      await Promise.all(stale.map((reg) => reg.unregister().catch(() => {})));
      if (stale.length) console.info('[push] убраны устаревшие подписки OneSignal:', stale.length);
      return stale.length;
    } catch (e) {
      console.warn('[push] stale workers', e);
      return 0;
    }
  }

  function initOneSignal() {
    if (!pushSupported()) return;
    whenOneSignal(() => {
      bindPushEvents();
      syncPushNick();
      refreshNotificationsSection();
      dropStalePushWorkers();
    });
  }

  function chatPushUrl() {
    return location.origin + location.pathname + '#chat';
  }

  // Фоновый серверный пуш о новом сообщении: страница только просит воркер разослать его.
  function sendChatPush(previewText) {
    const cfg = window.CONFIG || {};
    if (DEMO || !cfg.PUSH_WORKER_URL) return;
    // Песочница админов не должна будить обычных участников.
    if (activeChat() === 'test') return;
    try {
      fetch(cfg.PUSH_WORKER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderNick: state.nick || 'Гость',
          text: String(previewText || '').slice(0, 140),
          url: chatPushUrl(),
        }),
      }).catch((e) => console.warn('[push] send', e));
    } catch (e) {
      console.warn('[push] send', e);
    }
  }

  // Тестовый пуш уходит без фильтра по нику — получают все подписанные устройства.
  async function pushTest() {
    const cfg = window.CONFIG || {};
    if (!cfg.PUSH_WORKER_URL) {
      toast('Push-воркер не настроен', 'error', 3200);
      return;
    }
    toast('Отправляем тестовый пуш…', 'info', 2200);
    try {
      const res = await fetch(cfg.PUSH_WORKER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Valhalla',
          text: 'Тестовый пуш: всё работает!',
          url: chatPushUrl(),
        }),
      });
      const data = await res.json().catch(() => null);
      const recipients = data && typeof data.recipients === 'number' ? data.recipients : null;
      if (!res.ok || (data && data.ok === false)) {
        const raw =
          (data && (data.error || data.warning)) ||
          (data && data.onesignal && data.onesignal.errors && data.onesignal.errors[0]) ||
          `HTTP ${res.status}`;
        const why = typeof raw === 'string' ? raw : JSON.stringify(raw);
        const hint = data && data.needSubscribers ? 'Включите уведомления на этом устройстве' : '';
        toast(`Пуш не ушёл: ${why}${hint ? ' — ' + hint : ''}`, 'error', 7200);
        return;
      }
      if (recipients === 0) {
        toast('Пуш принят, но получателей 0 — включите уведомления на устройстве', 'error', 6200);
        return;
      }
      if (recipients !== null) toast(`Тестовый пуш отправлен. Получателей: ${recipients}`, 'success', 5200);
      else toast('Тестовый пуш отправлен — проверьте уведомления на телефоне', 'success', 4200);
    } catch (e) {
      console.warn('[push] test', e);
      toast('Не удалось связаться с push-воркером', 'error', 4200);
    }
  }

  // Переподключение push: заново просим разрешение, при необходимости
  // подписываем устройство обратно и обновляем тег ника.
  async function reconnectPush() {
    const os = oneSignal();
    if (!os) {
      toast('OneSignal ещё не готов — попробуйте через пару секунд', 'error', 3600);
      return;
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
      toast(
        'Уведомления заблокированы в браузере: разрешите их для этого сайта (замок в адресной строке), затем нажмите ещё раз',
        'error',
        7000
      );
      return;
    }
    toast('Переподключаем уведомления…', 'info', 2600);

    let granted = false;
    try {
      granted = await os.Notifications.requestPermission();
    } catch (e) {
      console.warn('[push] reconnect permission', e);
    }
    if (!granted) {
      toast('Браузер не выдал разрешение на уведомления', 'error', 4600);
      refreshNotificationsSection();
      return;
    }

    // OneSignal мог отписать устройство — подписываем обратно.
    try {
      const sub = os.User && os.User.PushSubscription;
      if (sub && sub.optedIn === false && typeof sub.optIn === 'function') await sub.optIn();
    } catch (e) {
      console.warn('[push] reconnect optIn', e);
    }

    await syncPushNick();
    refreshNotificationsSection();

    // Даём SDK применить состояние и показываем результат.
    setTimeout(() => {
      refreshNotificationsSection();
      if (pushOptedIn()) toast('Уведомления переподключены', 'success', 4200);
      else toast('Разрешение выдано, но подписка не активна: в OneSignal должен быть выключен Token Identity Verification', 'error', 7000);
    }, 1800);
  }

  function bindProfileExtras(sheet) {
    if (!sheet) return;
    sheet.addEventListener('click', (e) => {
      if (e.target.closest('[data-equip-tag]')) {
        equipTag(e.target.closest('[data-equip-tag]').dataset.equipTag);
        return;
      }
      if (e.target.closest('[data-unequip-tag]')) {
        equipTag(null);
        return;
      }
      if (e.target.closest('[data-push-reconnect]')) {
        reconnectPush();
        return;
      }
      if (e.target.closest('[data-push-test]')) {
        pushTest();
        return;
      }
      if (e.target.closest('[data-install-app]')) promptInstall();
    });
  }

  /* ---------- Блок «Уведомления» в окне профиля ---------- */
  // Локальных уведомлений из страницы больше нет: всё, что показывает телефон,
  // приходит серверным пушем OneSignal, поэтому в настройках только push.
  function notificationsSectionHtml() {
    const perm = notifPermission();
    const pushSt = pushStatusLabel();
    const hint =
      perm === 'denied'
        ? 'Уведомления заблокированы в настройках браузера — разрешите их вручную для этого сайта.'
        : 'Push приходят даже при закрытом приложении: устройство привязано к вашему нику.';
    return `
      <section id="notif-section" class="mt-4 rounded-xl border border-white/10 bg-white/5 p-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <i data-lucide="bell" class="h-4 w-4 text-indigo-300"></i>
            <p class="text-[12px] font-semibold text-slate-100">Уведомления</p>
          </div>
          <span class="badge ${pushSt.cls}">${esc(pushSt.text)}</span>
        </div>
        <p class="mt-1 text-[10px] leading-snug text-slate-500">${esc(hint)}</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <button class="btn-ghost" type="button" data-push-reconnect>Переподключить уведомления</button>
          <button class="btn-ghost" type="button" data-push-test>Тест пуша</button>
        </div>
      </section>`;
  }

  function refreshNotificationsSection() {
    const el = $('#notif-section');
    if (!el) return;
    el.outerHTML = notificationsSectionHtml();
    icons();
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    const btn = document.querySelector('[data-install-app]');
    if (btn) btn.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    toast('Портал установлен на главный экран', 'success', 3600);
  });

  /* ============================================================
   * 14b. Проверка новой версии портала
   * ============================================================ */
  const UPDATE_CHECK_MS = 120000;
  let updateTimer = null;
  let updateBusy = false;

  function currentAppVersion() {
    return String((window.CONFIG && window.CONFIG.APP_VERSION) || '').trim();
  }

  // Приводим версию к массиву чисел: 'v1.7.3' -> [1, 7, 3].
  function normalizeVersion(value) {
    const match = String(value || '').trim().match(/(\d+(?:\.\d+)*)/);
    return match ? match[1].split('.').map((n) => parseInt(n, 10) || 0) : null;
  }

  // Обновление предлагаем только если версия с сервера реально новее.
  function isNewerVersion(candidate, current) {
    const a = normalizeVersion(candidate);
    const b = normalizeVersion(current);
    if (!a || !b) return false;
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i += 1) {
      const x = a[i] || 0;
      const y = b[i] || 0;
      if (x !== y) return x > y;
    }
    return false;
  }

  // Показываем полноэкранный блокирующий экран с новой и текущей версиями.
  function showUpdateScreen(serverVersion) {
    const screen = $('#update-screen');
    if (!screen) return;
    const cur = currentAppVersion();
    // Страховка от «обновиться с 1.7.1 на 1.7.1»: показываем только реально новее.
    if (!isNewerVersion(serverVersion, cur)) {
      hideUpdateScreen();
      return;
    }
    const newEl = $('#update-new');
    const curEl = $('#update-cur');
    if (newEl) newEl.textContent = 'v' + String(serverVersion).replace(/^v/i, '');
    if (curEl) curEl.textContent = 'v' + (cur || '?');
    if (!screen.hidden) return;
    screen.hidden = false;
    document.body.classList.add('update-locked');
    icons();
  }

  function hideUpdateScreen() {
    const screen = $('#update-screen');
    document.body.classList.remove('update-locked');
    if (screen) screen.hidden = true;
  }

  // Экран мог остаться открытым после возврата из кэша браузера (bfcache).
  function hideStaleUpdateScreen() {
    const screen = $('#update-screen');
    if (!screen || screen.hidden) return;
    const shown = String((screen.querySelector('#update-new') || {}).textContent || '')
      .replace(/^v/i, '')
      .trim();
    if (isNewerVersion(shown, currentAppVersion())) return;
    hideUpdateScreen();
  }

  // Читаем config.js мимо кэша: service worker и HTTP-кэш здесь не помощники.
  async function checkForAppUpdate() {
    if (updateBusy) return;
    const cur = currentAppVersion();
    if (!cur) return;
    try {
      const res = await fetch('./config.js?nocache=' + Date.now(), { cache: 'no-store' });
      if (!res || !res.ok) return;
      const text = await res.text();
      const match = text.match(/APP_VERSION\s*:\s*['"]([^'"]+)['"]/);
      const server = match ? String(match[1]).trim() : '';
      if (!server || !isNewerVersion(server, cur)) return;
      showUpdateScreen(server);
    } catch (e) {
      /* офлайн или сеть недоступна — тихо пропускаем */
    }
  }

  // Кнопка «Обновить сейчас»: чистим кэши, обновляем SW (кроме push-воркера),
  // запоминаем версию и жёстко перезагружаемся без старого кэша.
  async function applyAppUpdate() {
    if (updateBusy) return;
    updateBusy = true;
    const btn = $('#update-btn');
    const newEl = $('#update-new');
    const serverVersion = String(newEl ? newEl.textContent : '')
      .replace(/^v/i, '')
      .trim();
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Обновление...';
    }

    if ('caches' in window) {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      } catch (e) {
        console.warn('[update] caches', e);
      }
    }

    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistrations) {
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(
          regs.map((reg) => {
            const worker = reg.active || reg.waiting || reg.installing;
            const url = (worker && worker.scriptURL) || '';
            // Push-воркер OneSignal не трогаем: иначе слетит подписка на пуши.
            if (url.indexOf('OneSignalSDKWorker') !== -1) return null;
            return reg.update().catch(() => {});
          })
        );
      } catch (e) {
        console.warn('[update] service worker', e);
      }
    }

    try {
      if (serverVersion) localStorage.setItem('app_version', serverVersion);
    } catch (e) {
      /* приватный режим — не критично */
    }

    const target = location.pathname + '?v=' + encodeURIComponent(serverVersion || Date.now()) + location.hash;
    window.location.replace(target);
  }

  function startUpdateWatch() {
    const btn = $('#update-btn');
    if (btn) btn.addEventListener('click', applyAppUpdate);
    setTimeout(checkForAppUpdate, 1500);
    hideStaleUpdateScreen();
    window.addEventListener('pageshow', hideStaleUpdateScreen);
    if (updateTimer) clearInterval(updateTimer);
    updateTimer = setInterval(checkForAppUpdate, UPDATE_CHECK_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForAppUpdate();
    });
    window.addEventListener('focus', checkForAppUpdate);
  }

  /* ============================================================
   * 15. Старт
   * ============================================================ */
  async function startPortal() {
    restoreUi();
    await syncAuthEpoch();
    if (!state.authed) return;
    await loadAll();
    render();
    restoreScroll();
    startTicker();
    subscribeChat();
    subscribeAuthEpoch();
    subscribePresence();
    startPresenceClock();
    registerServiceWorker();
    initOneSignal();
    resumeAt = Date.now();
    purgeOldMedia().catch((err) => console.warn('[chat media purge]', err));
    purgeExpiredCircles().catch((err) => console.warn('[circle purge]', err));
    if (circlePurgeTimer) clearInterval(circlePurgeTimer);
    circlePurgeTimer = setInterval(() => {
      if (document.visibilityState === 'visible') purgeExpiredCircles();
    }, CIRCLE_PURGE_EVERY);
    refreshUnread();
    persistUi();
    if (state.authed && /^#chat$/.test(location.hash)) switchTab('chat');
  }

  function showGate() {
    const gate = $('#gate');
    if ($('#app')) $('#app').hidden = true;
    if (!gate) return;
    gate.hidden = false;
    gate.style.display = '';
    const nick = $('#gate-nick');
    if (nick && !nick.value) nick.value = state.nick || '';
    icons();
  }

  let signingIn = false;

  // Снимаем экран входа и показываем портал (и атрибутом, и инлайновым стилем)
  function unlockPortal() {
    const gate = $('#gate');
    if (gate) {
      gate.hidden = true;
      gate.style.display = 'none';
    }
    const app = $('#app');
    if (app) {
      app.hidden = false;
      app.style.display = '';
    }
  }

  async function signIn(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (signingIn) return;

    const err = $('#gate-error');
    const fail = (msg) => {
      if (!err) return;
      err.textContent = msg;
      err.classList.remove('hidden');
    };

    const nick = String($('#gate-nick')?.value || '').trim().slice(0, 24);
    const passInput = $('#gate-pass');
    const pass = String(passInput?.value || '').trim();

    if (err) err.classList.add('hidden');
    if (!nick) return fail('Введите игровой ник');
    if (pass.length < 4) return fail('Пароль должен быть не короче 4 символов');

    const btn = $('#gate-submit');
    signingIn = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Проверяем…';
    }

    // Ник принят: дальше любая ошибка базы не должна запирать вход
    // (кроме неверного пароля — он закрывает вход).
    state.nick = state.nick || nick;

    try {
      if (!DEMO) {
        const hash = await hashPassword(pass);
        const pattern = nick.replace(/[\\%_]/g, (m) => '\\' + m);
        const { data: found, error: findErr } = await sb
          .from('members')
          .select('id, nick, role, password_hash')
          .ilike('nick', pattern)
          .limit(1);
        if (findErr) throw findErr;

        const row = found && found[0];
        if (!row) {
          // Новый игрок: сразу сохраняем хэш пароля и стартовый баланс монет.
          let { error: insErr } = await sb.from('members').insert({
            nick,
            role: 'Участник',
            password_hash: hash,
            coins: START_COINS,
          });
          // Старая база без колонки coins: регистрируем без баланса, вход важнее.
          if (insErr && /coins/i.test(String(insErr.message || ''))) {
            ({ error: insErr } = await sb.from('members').insert({
              nick,
              role: 'Участник',
              password_hash: hash,
            }));
          }
          if (insErr) throw insErr;
          state.nick = nick;
        } else if (!row.password_hash) {
          // Запись из старой версии без пароля: задаём пароль при первом входе.
          const { data: upd, error: updErr } = await sb
            .from('members')
            .update({ password_hash: hash })
            .eq('id', row.id)
            .select('id');
          if (updErr) throw updErr;
          if (!upd || !upd.length) throw new Error('RLS блокирует UPDATE в таблице members');
          state.nick = String(row.nick || nick);
        } else if (String(row.password_hash) !== hash) {
          fail('Неверный пароль для этого ника');
          signingIn = false;
          if (btn) {
            btn.disabled = false;
            btn.textContent = 'Войти / Зарегистрироваться';
          }
          return;
        } else {
          state.nick = String(row.nick || nick);
        }
      } else {
        state.nick = nick;
      }
    } catch (error) {
      console.error('[sign in] members', error);
      const msg = String(error?.message || error || 'неизвестная ошибка');
      fail(`Вход выполнен, но состав не синхронизирован: ${msg}`);
      toast(`Состав не синхронизирован: ${msg}`, 'error', 4000);
    }

    try {
      localStorage.setItem('nl_nick', state.nick);
      localStorage.removeItem('nl_game_id');
      localStorage.setItem('nl_access', '1');
      state.authed = true;
      await syncAuthEpoch({ kick: false });

      unlockPortal();
      if (passInput) passInput.value = '';
      if ($('#nick-label')) $('#nick-label').textContent = state.nick;
      closeModal();
      toast(`Добро пожаловать, ${state.nick}`, 'success');
      await startPortal();
      maybeShowInstallGuide();
    } catch (error) {
      console.error('[sign in] portal', error);
      const msg = String(error?.message || error || 'неизвестная ошибка');
      fail(`Портал открыт, но данные не загрузились: ${msg}`);
      unlockPortal();
    } finally {
      signingIn = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Войти / Зарегистрироваться';
      }
    }
  }

  function resetSession() {
    if (recording) cancelRecording({ quiet: true });
    if ((state.pendingImages || []).length) clearImagePreview();
    state.replyTo = null;
    hideMentions();
    stopVoice();
    if (state.channel) {
      try { state.channel.unsubscribe(); } catch (e) { /* ignore */ }
      state.channel = null;
    }
    if (state.epochChannel) {
      try { state.epochChannel.unsubscribe(); } catch (e) { /* ignore */ }
      state.epochChannel = null;
    }
    if (state.ticker) {
      clearInterval(state.ticker);
      state.ticker = null;
    }
    state.authed = false;
    state.role = '';
    state.nick = '';
    state.messages = [];
    state.unread = 0;
    ['nl_access', 'nl_nick', 'nl_role', 'nl_game_id'].forEach((k) => localStorage.removeItem(k));
    clearPushNick();
    updateRoleBadge();
    updateUnreadBadge();
    const label = $('#nick-label');
    if (label) label.textContent = 'Ник';
    const passField = $('#gate-pass');
    if (passField) {
      passField.value = '';
      passField.type = 'password';
    }
  }

  function logout() {
    resetSession();
    const nickField = $('#gate-nick');
    if (nickField) nickField.value = '';
    closeModal();
    showGate();
    toast('Вы вышли из аккаунта', 'info');
  }

  async function init() {
    const epochReset = guardAuthEpoch();
    applyPortalHeader();
    $('#nick-label').textContent = state.nick || 'Ник';
    $('#gate-nick')?.addEventListener('input', () => $('#gate-error')?.classList.add('hidden'));
    $('#gate-pass')?.addEventListener('input', () => $('#gate-error')?.classList.add('hidden'));
    $('#gate-pass-eye')?.addEventListener('click', () => {
      const field = $('#gate-pass');
      if (!field) return;
      const show = field.type === 'password';
      field.type = show ? 'text' : 'password';
      const eye = $('#gate-pass-eye');
      if (eye) {
        eye.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
        eye.title = show ? 'Скрыть пароль' : 'Показать пароль';
        eye.innerHTML = `<i data-lucide="${show ? 'eye-off' : 'eye'}"></i>`;
      }
      icons();
    });
    updateRoleBadge();
    $$('[data-app-version]').forEach((el) => {
      el.textContent = 'v' + ((window.CONFIG && window.CONFIG.APP_VERSION) || '1.8.1');
    });

    bindGlobal();
    bindVersionTaps();
    bindDevHold();
    bindKeyboardWatcher();
    syncHeaderHeight();
    window.addEventListener('resize', syncHeaderHeight);
    window.addEventListener('orientationchange', syncHeaderHeight);
    window.addEventListener('load', syncHeaderHeight);
    trackScroll();
    startUpdateWatch();
    icons();
    registerServiceWorker();

    $('#gate-form')?.addEventListener('submit', signIn);
    $('#gate-submit')?.addEventListener('click', (e) => {
      // Если нативная отправка формы не сработала — обрабатываем клик сами.
      if (e.defaultPrevented) return;
      signIn(e);
    });

    if (epochReset || !state.authed) {
      showGate();
      return;
    }

    unlockPortal();
    try {
      await startPortal();
    } catch (error) {
      console.error('[init] portal', error);
      toast('Не удалось загрузить данные портала', 'error');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
