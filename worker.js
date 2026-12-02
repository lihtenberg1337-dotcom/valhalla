/**
 * Valhalla push worker (Cloudflare Worker, ES module).
 *
 * Принимает от портала два формата и пересылает их в OneSignal API v16:
 *
 *   1) сообщение в чате (app.js → sendChatPush):
 *      { "senderNick": "Ник", "text": "текст или 🎤 / 📷", "url": "https://.../#chat" }
 *
 *   2) кнопка «Тест пуша» (app.js → pushTest):
 *      { "title": "Valhalla", "text": "Тестовый пуш: всё работает!", "url": "https://.../#chat" }
 *
 * Переменные окружения (Settings → Variables and Secrets):
 *   ONESIGNAL_APP_ID    — App ID приложения OneSignal
 *   ONESIGNAL_REST_KEY  — REST API Key (Key ...), НЕ app id
 */

const ONESIGNAL_API = 'https://api.onesignal.com/notifications';
const SEGMENT = 'Subscribed Users';

/** Портал живёт на GitHub Pages; * оставлен как запасной вариант. */
const ALLOWED_ORIGINS = [
  'https://lihtenberg1337-dotcom.github.io',
  'http://127.0.0.1:5173',
  'http://localhost:5173',
];

/** Иконка для уведомления. Замените, если портал переедет. */
const ICON_URL = 'https://lihtenberg1337-dotcom.github.io/valhalla/icon.svg';

const MAX_TEXT = 180;

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : '*';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(request, body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(request) },
  });
}

function clean(value, limit) {
  return String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

/** OneSignal возвращает errors массивом строк/объектов — приводим к читаемой строке. */
function describeErrors(payload) {
  if (!payload) return '';
  const errors = payload.errors;
  if (!errors) return '';
  if (typeof errors === 'string') return errors;
  if (Array.isArray(errors)) {
    return errors
      .map((e) => (typeof e === 'string' ? e : e && (e.title || e.message || e.code) ? [e.code, e.title || e.message].filter(Boolean).join(': ') : JSON.stringify(e)))
      .join('; ');
  }
  if (typeof errors === 'object') return errors.title || errors.message || JSON.stringify(errors);
  return '';
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    // Диагностика: только факт наличия секретов, без значений.
    if (request.method === 'GET') {
      return json(request, {
        ok: true,
        worker: 'valhalla-push',
        endpoint: ONESIGNAL_API,
        hasAppId: Boolean(env.ONESIGNAL_APP_ID),
        hasRestKey: Boolean(env.ONESIGNAL_REST_KEY),
        segment: SEGMENT,
        hint: 'POST { senderNick?, title?, text?, url? } для отправки пуша',
      });
    }

    if (request.method !== 'POST') {
      return json(request, { ok: false, error: 'Method not allowed, use POST' }, 405);
    }

    if (!env.ONESIGNAL_APP_ID || !env.ONESIGNAL_REST_KEY) {
      return json(
        request,
        {
          ok: false,
          error: 'Worker is not configured: set ONESIGNAL_APP_ID and ONESIGNAL_REST_KEY',
          hasAppId: Boolean(env.ONESIGNAL_APP_ID),
          hasRestKey: Boolean(env.ONESIGNAL_REST_KEY),
        },
        500,
      );
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json(request, { ok: false, error: 'Body must be valid JSON' }, 400);
    }
    if (!body || typeof body !== 'object') {
      return json(request, { ok: false, error: 'Body must be a JSON object' }, 400);
    }

    const senderNick = clean(body.senderNick, 40);
    const text = clean(body.text, MAX_TEXT) || 'Новое сообщение в портале Valhalla';
    const title = clean(body.title, 60) || (senderNick ? `Valhalla · ${senderNick}` : 'Valhalla');
    const targetUrl = clean(body.url, 500) || 'https://lihtenberg1337-dotcom.github.io/valhalla/#chat';

    /** @type {Record<string, unknown>} */
    const payload = {
      app_id: env.ONESIGNAL_APP_ID,
      target_channel: 'push',
      headings: { en: title, ru: title },
      contents: { en: text, ru: text },
      url: targetUrl,
      chrome_web_icon: ICON_URL,
      chrome_web_badge: ICON_URL,
      // iOS: показывать контент сразу, без кнопки «показать»
      ios_badgeType: 'Increase',
      ios_badgeCount: 1,
    };

    // ВАЖНО: OneSignal запрещает смешивать included_segments и filters
    // («Filters and segment can not be used together»), поэтому либо сегмент,
    // либо фильтр по тегу ника — отправителю пуш не приходит.
    if (senderNick) {
      payload.filters = [{ field: 'tag', key: 'nick', relation: '!=', value: senderNick }];
    } else {
      payload.included_segments = [SEGMENT];
    }

    let apiRes;
    let apiText = '';
    try {
      apiRes = await fetch(ONESIGNAL_API, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: `Key ${env.ONESIGNAL_REST_KEY}`,
        },
        body: JSON.stringify(payload),
      });
      apiText = await apiRes.text();
    } catch (e) {
      return json(request, { ok: false, error: `OneSignal request failed: ${e && e.message ? e.message : e}`, sent: payload }, 502);
    }

    let apiData = null;
    try {
      apiData = apiText ? JSON.parse(apiText) : null;
    } catch (e) {
      apiData = null;
    }

    const apiErrors = apiData && apiData.errors ? describeErrors(apiData) : '';

    // OneSignal ответил HTTP 200, но доставить некому: ни одна подписка не активна.
    // Это не поломка воркера, поэтому отдаём 200 с понятным текстом и recipients: 0,
    // иначе портал показывает бесполезное «HTTP 502».
    if (apiRes.ok && apiData && apiErrors && !apiData.id) {
      const noSubscribers = /not subscribed/i.test(apiErrors);
      return json(
        request,
        {
          ok: false,
          recipients: 0,
          needSubscribers: noSubscribers,
          error: apiErrors,
          hint: noSubscribers
            ? 'Ни одно устройство не подписано на уведомления: откройте портал на телефоне, нажмите «Включить уведомления» и разрешите уведомления в браузере.'
            : 'OneSignal не принял уведомление, подробности в поле onesignal.',
          segment: payload.included_segments || null,
          filter: payload.filters || null,
          onesignal: apiData,
          sent: payload,
        },
        200,
      );
    }

    // Настоящая ошибка OneSignal (401/400/…).
    if (!apiRes.ok || !apiData || apiData.errors) {
      const reason = describeErrors(apiData) || clean(apiText, 500) || `OneSignal HTTP ${apiRes.status}`;
      return json(
        request,
        {
          ok: false,
          status: apiRes.status,
          error: reason,
          recipients: 0,
          onesignal: apiData || clean(apiText, 1000),
          sent: payload,
        },
        502,
      );
    }

    const recipients = typeof apiData.recipients === 'number' ? apiData.recipients : 0;
    const accepted = Boolean(apiData.id);

    return json(
      request,
      {
        ok: accepted,
        recipients,
        id: apiData.id || null,
        externalId: apiData.external_id || null,
        warning:
          recipients === 0
            ? 'OneSignal принял пуш, но получателей 0: ни одно устройство не подписано на уведомления (или фильтр по нику исключил всех).'
            : null,
        filter: payload.filters || null,
        segment: payload.included_segments || null,
        onesignal: apiData,
      },
      accepted ? 200 : 502,
    );
  },
};
