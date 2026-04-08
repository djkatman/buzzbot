/**
 * X BuzzBot - Service Worker (Phase 1)
 * 
 * 役割:
 * - Content Scriptからスキャン結果を受信してChromeStorageに保存
 * - サイドパネルからのメッセージを処理
 * - Chrome Alarms でスケジュール投稿を管理（Phase 3で本実装）
 * - レート制御の状態管理
 */

'use strict';

// ============================================================
// 定数
// ============================================================

const STORAGE_KEYS = {
  SETTINGS:        'settings',
  BUZZ_POSTS:      'buzz_posts',
  GENERATED_POSTS: 'generated_posts',
  POST_SCHEDULE:   'post_schedule',
  POST_LOGS:       'post_logs',
  RATE_LIMITER:    'rate_limiter',
};

const MAX_BUZZ_POSTS      = 200; // 保存するバズ投稿の最大件数
const MAX_GENERATED_POSTS = 500; // 生成投稿の最大件数
const MAX_LOGS            = 200; // 投稿ログの最大件数

// デフォルト設定
const DEFAULT_SETTINGS = {
  apiKey:          '',           // Claude APIキー（sk-ant-...）
  apiProvider:     'claude',     // 'claude' | 'openai'
  buzzThreshold:   300,          // BuzzScore の閾値
  maxPostsPerDay:  30,           // 1日の最大投稿数
  minIntervalMin:  15,           // 投稿間隔（分）
  similarityLimit: 0.7,          // 類似度上限（これ以上は投稿禁止）
  autoPost:        false,        // 自動投稿（Phase 3で有効化）
};

// ============================================================
// Storage ヘルパー
// ============================================================

/**
 * Chrome local storage から値を取得する
 * @param {string} key
 * @returns {Promise<any>}
 */
async function storageGet(key) {
  return new Promise((resolve) => {
    chrome.storage.local.get(key, (result) => {
      resolve(result[key] ?? null);
    });
  });
}

/**
 * Chrome local storage に値を保存する
 * @param {string} key
 * @param {any} value
 * @returns {Promise<void>}
 */
async function storageSet(key, value) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [key]: value }, resolve);
  });
}

/**
 * 設定を取得する（デフォルト値とマージ）
 * @returns {Promise<object>}
 */
async function getSettings() {
  const saved = await storageGet(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(saved || {}) };
}

// ============================================================
// バズ投稿の保存・取得
// ============================================================

/**
 * スキャン結果からバズ投稿を保存する
 * 既存データとマージし、重複排除・件数上限を適用する
 * 
 * @param {Array<object>} newPosts
 * @param {object} settings
 */
async function saveBuzzPosts(newPosts, settings) {
  const existing = (await storageGet(STORAGE_KEYS.BUZZ_POSTS)) || [];

  // 既存データのtweetIdをSetにして重複チェック
  const existingIds = new Set(existing.map(p => p.tweetId));

  // BuzzScore閾値を超えた新規投稿のみ追加
  const toAdd = newPosts.filter(
    p => p.buzzScore >= settings.buzzThreshold && !existingIds.has(p.tweetId)
  );

  if (toAdd.length === 0) return;

  // 先頭に追加してMAX件数でトリム
  const merged = [...toAdd, ...existing].slice(0, MAX_BUZZ_POSTS);
  await storageSet(STORAGE_KEYS.BUZZ_POSTS, merged);

  console.log(`[BuzzBot Worker] バズ投稿を保存: +${toAdd.length}件 (合計: ${merged.length}件)`);
}

// ============================================================
// レート制御
// ============================================================

/**
 * レート制御の状態を取得する
 * @returns {Promise<object>}
 */
async function getRateLimiter() {
  const data = await storageGet(STORAGE_KEYS.RATE_LIMITER);
  const today = new Date().toDateString();

  // 日付が変わっていたら投稿数をリセット
  if (!data || data.date !== today) {
    const fresh = { date: today, todayCount: 0, lastPostedAt: null };
    await storageSet(STORAGE_KEYS.RATE_LIMITER, fresh);
    return fresh;
  }
  return data;
}

/**
 * 今すぐ投稿可能かチェックする
 * @returns {Promise<{ok: boolean, reason: string|null}>}
 */
async function checkRateLimit() {
  const settings = await getSettings();
  const limiter  = await getRateLimiter();

  // 1日上限チェック
  if (limiter.todayCount >= settings.maxPostsPerDay) {
    return { ok: false, reason: `本日の投稿上限(${settings.maxPostsPerDay}回)に達しました` };
  }

  // 投稿間隔チェック
  if (limiter.lastPostedAt) {
    const elapsedMin = (Date.now() - new Date(limiter.lastPostedAt).getTime()) / 60_000;
    if (elapsedMin < settings.minIntervalMin) {
      const waitMin = Math.ceil(settings.minIntervalMin - elapsedMin);
      return { ok: false, reason: `次の投稿まで ${waitMin} 分お待ちください` };
    }
  }

  return { ok: true, reason: null };
}

// ============================================================
// メッセージハンドラー
// ============================================================

/**
 * Content Script / サイドパネルからのメッセージを処理する
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch(err => {
      console.error('[BuzzBot Worker] メッセージ処理エラー:', err);
      sendResponse({ error: err.message });
    });
  return true; // 非同期レスポンスを有効化
});

/**
 * 各メッセージタイプの処理
 * @param {object} message
 * @param {object} sender
 * @returns {Promise<object>}
 */
async function handleMessage(message, sender) {
  const settings = await getSettings();

  switch (message.type) {

    // Content Script からのスキャン結果
    case 'SCAN_RESULT': {
      const { posts } = message.payload;
      await saveBuzzPosts(posts, settings);
      return { ok: true, saved: posts.filter(p => p.buzzScore >= settings.buzzThreshold).length };
    }

    // サイドパネル: バズ投稿一覧を取得
    case 'GET_BUZZ_POSTS': {
      const posts = (await storageGet(STORAGE_KEYS.BUZZ_POSTS)) || [];
      return { ok: true, posts };
    }

    // サイドパネル: 生成投稿一覧を取得
    case 'GET_GENERATED_POSTS': {
      const posts = (await storageGet(STORAGE_KEYS.GENERATED_POSTS)) || [];
      return { ok: true, posts };
    }

    // サイドパネル: 生成投稿を保存
    case 'SAVE_GENERATED_POST': {
      const existing = (await storageGet(STORAGE_KEYS.GENERATED_POSTS)) || [];
      const newPost  = { ...message.payload, id: Date.now().toString(), createdAt: new Date().toISOString() };
      const updated  = [newPost, ...existing].slice(0, MAX_GENERATED_POSTS);
      await storageSet(STORAGE_KEYS.GENERATED_POSTS, updated);
      return { ok: true, post: newPost };
    }

    // サイドパネル: スケジュール一覧を取得
    case 'GET_SCHEDULE': {
      const schedule = (await storageGet(STORAGE_KEYS.POST_SCHEDULE)) || [];
      return { ok: true, schedule };
    }

    // サイドパネル: スケジュールに追加
    case 'ADD_SCHEDULE': {
      const existing = (await storageGet(STORAGE_KEYS.POST_SCHEDULE)) || [];
      const entry    = { ...message.payload, id: Date.now().toString(), status: 'pending', createdAt: new Date().toISOString() };
      await storageSet(STORAGE_KEYS.POST_SCHEDULE, [...existing, entry]);
      // Chrome Alarm を登録（Phase 3で実装）
      // chrome.alarms.create(`post_${entry.id}`, { when: new Date(entry.scheduleTime).getTime() });
      return { ok: true, entry };
    }

    // サイドパネル: レート制御の状態を取得
    case 'GET_RATE_STATUS': {
      const limiter = await getRateLimiter();
      const check   = await checkRateLimit();
      return { ok: true, limiter, canPost: check.ok, reason: check.reason };
    }

    // サイドパネル: 設定を取得
    case 'GET_SETTINGS': {
      return { ok: true, settings };
    }

    // options画面: 設定を保存
    case 'SAVE_SETTINGS': {
      const merged = { ...DEFAULT_SETTINGS, ...message.payload };
      await storageSet(STORAGE_KEYS.SETTINGS, merged);
      return { ok: true };
    }

    // Claude API 呼び出し（CORSエラー回避のためService Worker経由）
    case 'CALL_CLAUDE_API': {
      const { prompt, apiKey } = message.payload;
      try {
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
          body: JSON.stringify({
            model: 'claude-haiku-4-5-20251001',
            max_tokens: 600,
            system: 'あなたはXのバズ投稿を分析してオリジナルの日本語投稿を生成するプロのコピーライターです。必ずJSON配列のみを返してください。説明文やコードブロック記号（```）は一切不要です。',
            messages: [{ role: 'user', content: prompt }],
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { ok: false, error: classifyApiError('claude', res.status, data) };
        }
        const raw = data.content?.[0]?.text?.trim() || '[]';
        return { ok: true, raw };
      } catch (e) {
        return { ok: false, error: classifyNetworkError(e) };
      }
    }

    // OpenAI API 呼び出し（CORSエラー回避のためService Worker経由）
    case 'CALL_OPENAI_API': {
      const { prompt, apiKey } = message.payload;
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            max_tokens: 600,
            temperature: 0.9,
            messages: [
              { role: 'system', content: 'あなたはXのバズ投稿を分析してオリジナルの日本語投稿を生成するプロのコピーライターです。必ずJSON配列のみを返してください。' },
              { role: 'user', content: prompt },
            ],
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { ok: false, error: classifyApiError('openai', res.status, data) };
        }
        const raw = data.choices?.[0]?.message?.content?.trim() || '[]';
        return { ok: true, raw };
      } catch (e) {
        return { ok: false, error: classifyNetworkError(e) };
      }
    }

    case 'GENERATE_IMAGE': {
      const { postText, apiKey } = message.payload;
      try {
        const prompt = `Create a simple, eye-catching social media image for this Japanese tweet topic. No text in the image. Clean, modern style with vibrant colors. Tweet content: ${postText.slice(0, 200)}`;
        const res = await fetch('https://api.openai.com/v1/images/generations', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ model: 'dall-e-3', prompt, n: 1, size: '1024x1024', quality: 'standard' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: classifyApiError('openai', res.status, data) };
        const imageUrl = data.data?.[0]?.url;
        if (!imageUrl) return { ok: false, error: { type: 'unknown', message: '画像URLの取得に失敗しました', action: '再試行してください' } };
        return { ok: true, imageUrl };
      } catch (e) {
        return { ok: false, error: classifyNetworkError(e) };
      }
    }

    case 'LOG_POST': {
      const existing = (await storageGet(STORAGE_KEYS.POST_LOGS)) || [];
      const log      = { ...message.payload, createdAt: new Date().toISOString() };
      const updated  = [log, ...existing].slice(0, MAX_LOGS);
      await storageSet(STORAGE_KEYS.POST_LOGS, updated);
      return { ok: true };
    }

    default:
      return { error: `Unknown message type: ${message.type}` };
  }
}

// ============================================================
// Chrome Alarms（スケジュール投稿 - Phase 3 で本格実装）
// ============================================================

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name.startsWith('post_')) {
    // Phase 3: スケジュール投稿の実行
    console.log(`[BuzzBot Worker] Alarm 発火: ${alarm.name}`);
  }
});

// ============================================================
// 拡張機能アイコンクリック → サイドパネルを開く
// ============================================================

chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ tabId: tab.id });
});

console.log('[BuzzBot Worker] Service Worker 起動 ✅');

// ============================================================
// エラー分類ヘルパー
// ============================================================

/**
 * APIエラーをユーザーに分かりやすいメッセージに変換する
 * @param {'claude'|'openai'} provider
 * @param {number} status - HTTPステータスコード
 * @param {object} data - APIレスポンスのJSONボディ
 * @returns {{ message: string, action: string, type: string }}
 */
function classifyApiError(provider, status, data) {
  const raw = data?.error?.message || '';

  // クレジット残高不足（400 または 403）
  if ((status === 400 || status === 403) && raw.toLowerCase().includes('credit balance')) {
    return {
      type: 'billing',
      message: 'クレジット残高が不足しています',
      action: 'console.anthropic.com の「Billing」でチャージしてください（最低$5）',
    };
  }

  // APIキー無効
  if (status === 401) {
    return {
      type: 'auth',
      message: 'APIキーが無効です',
      action: '設定画面でAPIキーを確認・再入力してください',
    };
  }

  // レート制限
  if (status === 429) {
    return {
      type: 'rate_limit',
      message: 'APIのレート制限に達しました',
      action: '1〜2分後にもう一度お試しください',
    };
  }

  // サーバーエラー
  if (status >= 500) {
    return {
      type: 'server',
      message: `${provider === 'claude' ? 'Claude' : 'OpenAI'} サーバーエラー (${status})`,
      action: 'しばらく待ってから再試行してください',
    };
  }

  // その他
  return {
    type: 'unknown',
    message: `APIエラー (${status})`,
    action: raw || '設定画面でAPIキーを確認してください',
  };
}

/**
 * ネットワークエラーをユーザー向けメッセージに変換する
 * @param {Error} e
 * @returns {{ message: string, action: string, type: string }}
 */
function classifyNetworkError(e) {
  if (e.message.includes('Failed to fetch') || e.message.includes('NetworkError')) {
    return {
      type: 'network',
      message: 'ネットワークに接続できません',
      action: 'インターネット接続を確認してください',
    };
  }
  return {
    type: 'unknown',
    message: '予期しないエラーが発生しました',
    action: e.message,
  };
}
