/**
 * X BuzzBot - Side Panel JS
 *
 * 仕様:
 * ・バズ一覧: 各投稿に「AI生成」ボタン1つ
 * ・AI生成タブ: 3パターン表示 → 新規投稿 / 引用投稿 / コピー
 * ・新規投稿: クリップボードにコピー + 投稿モーダルを開く（Ctrl+Vで貼付）
 * ・引用投稿: クリップボードにコピー + 引用ページを開く（Ctrl+Vで貼付）
 * ・コピー:   クリップボードにコピーのみ
 * ・予約機能: 廃止
 */

'use strict';

async function sw(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, payload });
}

function fmt(n) {
  if (n >= 1_000_000) return `${(n/1_000_000).toFixed(1)}M`;
  if (n >= 1_000)     return `${(n/1_000).toFixed(1)}K`;
  return String(n);
}

function scoreClass(score) {
  if (score >= 10_000) return 'score-hot';
  if (score >= 1_000)  return 'score-warm';
  return 'score-normal';
}

function timeAgo(isoStr) {
  if (!isoStr) return '';
  const diff = Date.now() - new Date(isoStr).getTime();
  const min  = Math.floor(diff / 60_000);
  if (min < 1)  return 'たった今';
  if (min < 60) return `${min}分前`;
  const hr = Math.floor(min / 60);
  if (hr < 24)  return `${hr}時間前`;
  return `${Math.floor(hr/24)}日前`;
}

function escHtml(str) {
  return (str||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function truncate(str, len) {
  return !str ? '' : str.length > len ? str.slice(0,len)+'…' : str;
}

// ============================================================
// バズ一覧タブ
// ============================================================

async function renderBuzzList() {
  const { posts } = await sw('GET_BUZZ_POSTS');
  const listEl    = document.getElementById('buzz-list');
  document.getElementById('stat-buzz').textContent = (posts||[]).length;

  if (!posts || posts.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🔍</div>
        <p>X.comを開いてタイムラインをスクロールすると<br>バズ投稿が自動検出されます</p>
      </div>`;
    return;
  }

  listEl.innerHTML = posts.map(post => `
    <div class="post-card">
      <div class="post-card-header">
        <span class="buzz-score-badge ${scoreClass(post.buzzScore)}">
          🔥 ${post.buzzScore.toLocaleString()}
        </span>
        <div class="post-meta">
          <span class="post-time">${timeAgo(post.scannedAt)}</span>
        </div>
      </div>
      <div class="post-text">${escHtml(truncate(post.text, 100))}</div>
      <div class="post-actions">
        <div class="post-metrics">
          <span class="metric metric-likes">♥ ${fmt(post.metrics.likes)}</span>
          <span class="metric metric-retweets">↺ ${fmt(post.metrics.retweets)}</span>
          <span class="metric metric-views">👁 ${fmt(post.metrics.views)}</span>
        </div>
        <button class="btn-generate" data-tweet-id="${post.tweetId}">✨ AI生成</button>
      </div>
    </div>
  `).join('');

  listEl.querySelectorAll('.btn-generate').forEach(btn => {
    btn.addEventListener('click', () => {
      const post = posts.find(p => p.tweetId === btn.dataset.tweetId);
      if (post) startGenerate(post);
    });
  });
}

// ============================================================
// AI生成タブ
// ============================================================

let currentBuzzPost = null;

async function startGenerate(buzzPost) {
  currentBuzzPost = buzzPost;
  switchTab('generate');

  const card    = document.getElementById('selected-buzz-card');
  const textEl  = document.getElementById('selected-buzz-text');
  const scoreEl = document.getElementById('selected-buzz-score');
  card.classList.remove('hidden');
  textEl.textContent  = truncate(buzzPost.text, 80);
  scoreEl.textContent = `🔥 BuzzScore: ${buzzPost.buzzScore.toLocaleString()}`;

  document.getElementById('generate-empty').classList.add('hidden');
  document.getElementById('generated-list').innerHTML = '';
  document.getElementById('generating-indicator').classList.remove('hidden');
  document.querySelector('.generating-text').textContent = 'AIが投稿を生成中…';
  document.querySelector('.generating-sub').textContent  = 'Claude で3パターン作成';

  try {
    const generatedPosts = await generatePosts(buzzPost);
    renderGeneratedPosts(generatedPosts, buzzPost);
  } catch (err) {
    document.getElementById('generating-indicator').classList.add('hidden');
    showGenerateError(err);
  }
}

async function generatePosts(buzzPost) {
  const settings = (await sw('GET_SETTINGS')).settings;
  if (!settings.apiKey) throw new Error('APIキーが設定されていません');

  // 設定画面のカスタムプロンプトを使用（未設定の場合はデフォルト）
  const prompt = buildPrompt(buzzPost, settings.customPrompt);

  let posts;
  if (settings.apiProvider === 'claude') {
    posts = await callClaudeAPI(prompt, settings.apiKey);
  } else {
    posts = await callOpenAIAPI(prompt, settings.apiKey);
  }

  const tweetPageUrl = `https://x.com/${buzzPost.authorId}/status/${buzzPost.tweetId}`;
  return posts.map(p => ({ ...p, tweetPageUrl, tweetId: buzzPost.tweetId }));
}

const DEFAULT_PROMPT = `あなたはXで投稿を生成するアシスタントです。
以下のキャラクター設定と条件に従って、X投稿を3パターン生成してください。

【キャラクター設定】
・普通の会社員おじさん（@neco_oji3）
・野良猫が大好き
・新しい情報や世の中の出来事に素直に反応する
・難しいことを難しく言わない、等身大の言葉を使う
・ちょっとユーモアがあって、共感されやすいトーン
・「すごい」「なるほど」「これは…」など素直な感想が自然に出る
・上から目線にならない、一緒に考えるスタンス

【投稿の条件】
・140文字以内（厳守）
・1文目で思わず止まるフックを入れる
・おじさんらしい等身大の感想や共感を含める
・ユーモアや軽さを忘れない
・説教くさくしない
・適切な改行で読みやすくする
・コピーではなくオリジナルの文章

【参考にするバズ投稿】
{{buzz_text}}

いいね: {{likes}} / RT: {{retweets}} / BuzzScore: {{buzz_score}}

【良い投稿の例（トーンの参考）】
・「これ見た瞬間、思わず猫に話しかけてしまった」
・「おじさんにもわかるように言うと、要するにすごいってこと」
・「なんかこう…じわじわくる。わかる人いる？」`;

function buildPrompt(buzzPost, customPrompt) {
  // カスタムプロンプトのプレースホルダーを実際の値に置換
  const template = (customPrompt || DEFAULT_PROMPT);
  const filled = template
    .replace(/{{buzz_text}}/g,   buzzPost.text)
    .replace(/{{likes}}/g,       String(buzzPost.metrics.likes))
    .replace(/{{retweets}}/g,    String(buzzPost.metrics.retweets))
    .replace(/{{buzz_score}}/g,  String(buzzPost.buzzScore));

  // 出力形式指定を末尾に自動追加
  return `${filled}

【出力形式（必ずこの形式で返す）】
[{"text":"投稿内容1"},{"text":"投稿内容2"},{"text":"投稿内容3"}]`;
}

async function callClaudeAPI(prompt, apiKey) {
  const res = await sw('CALL_CLAUDE_API', { prompt, apiKey });
  if (!res.ok) throw res.error || { type: 'unknown', message: 'Claude APIエラー', action: '再試行してください' };
  return parseGeneratedJSON(res.raw);
}

async function callOpenAIAPI(prompt, apiKey) {
  const res = await sw('CALL_OPENAI_API', { prompt, apiKey });
  if (!res.ok) throw res.error || { type: 'unknown', message: 'OpenAI APIエラー', action: '再試行してください' };
  return parseGeneratedJSON(res.raw);
}

function parseGeneratedJSON(raw) {
  const cleaned = raw.replace(/```json\s*/g,'').replace(/```\s*/g,'').trim();
  const match   = cleaned.match(/\[[\s\S]*\]/);
  if (!match) throw new Error('AIのレスポンスを解析できませんでした');
  const arr = JSON.parse(match[0]);
  if (!Array.isArray(arr)) throw new Error('不正なレスポンス形式');
  return arr.filter(item => item?.text);
}

// ============================================================
// 生成済み投稿を描画
// ============================================================

function renderGeneratedPosts(posts, buzzPost) {
  document.getElementById('generating-indicator').classList.add('hidden');
  const listEl = document.getElementById('generated-list');

  if (!posts || posts.length === 0) {
    listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">😅</div><p>生成に失敗しました。もう一度お試しください</p></div>`;
    return;
  }

  listEl.innerHTML = posts.map((post, i) => {
    const len     = post.text.replace(/\n/g, '').length;
    const overLen = len > 140;
    return `
      <div class="post-card generated-card">
        <div class="post-card-header">
          <span class="pattern-label">パターン ${i + 1}</span>
          <span class="char-count ${overLen ? 'char-over' : ''}">${len}文字${overLen ? ' ⚠️超過' : ''}</span>
        </div>
        <div class="post-text">${escHtml(post.text)}</div>
        <div class="action-btn-group">
          <button class="btn-action btn-new-post"   data-index="${i}">📝 新規投稿</button>
          <button class="btn-action btn-quote-post" data-index="${i}">💬 引用投稿</button>
          <button class="btn-action btn-copy-only"  data-index="${i}">📋 コピー</button>
        </div>
      </div>`;
  }).join('');

  // 📝 新規投稿: コピー + 投稿モーダルを開く
  listEl.querySelectorAll('.btn-new-post').forEach(btn => {
    btn.addEventListener('click', async () => {
      const post = posts[parseInt(btn.dataset.index)];
      await navigator.clipboard.writeText(post.text);
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.url?.includes('x.com') || tab?.url?.includes('twitter.com')) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const b = document.querySelector('[data-testid="SideNav_NewTweet_Button"]');
            if (b) b.click();
          }
        }).catch(() => {});
      } else {
        chrome.tabs.create({ url: 'https://x.com/intent/tweet' });
      }
      showFeedback(btn, '✅ コピー済 → Ctrl+V で貼付', 3000);
    });
  });

  // 💬 引用投稿: ツイートページを開いて引用ボタンをDOMクリック + テキストをコピー
  listEl.querySelectorAll('.btn-quote-post').forEach(btn => {
    btn.addEventListener('click', async () => {
      const post = posts[parseInt(btn.dataset.index)];
      await navigator.clipboard.writeText(post.text);

      // ツイートページを新タブで開く
      const newTab = await chrome.tabs.create({ url: post.tweetPageUrl, active: true });

      // ページ読み込み後に引用ボタンをクリック
      chrome.tabs.onUpdated.addListener(function listener(tabId, info) {
        if (tabId !== newTab.id || info.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(listener);

        // 少し待ってからRTボタン→引用を順にクリック
        setTimeout(() => {
          chrome.scripting.executeScript({
            target: { tabId: newTab.id },
            func: () => {
              // RTボタンを探してクリック（メニューを開く）
              const rtBtn = document.querySelector('[data-testid="retweet"]');
              if (rtBtn) {
                rtBtn.click();
                // メニューが開いたら「引用する」をクリック
                setTimeout(() => {
                  const quoteItem = Array.from(
                    document.querySelectorAll('[role="menuitem"]')
                  ).find(el => el.textContent.includes('引用'));
                  if (quoteItem) quoteItem.click();
                }, 600);
              }
            }
          }).catch(() => {});
        }, 2000);
      });

      showFeedback(btn, '✅ コピー済 → Ctrl+V で貼付', 4000);
    });
  });

  // 📋 コピーのみ
  listEl.querySelectorAll('.btn-copy-only').forEach(btn => {
    btn.addEventListener('click', async () => {
      const post = posts[parseInt(btn.dataset.index)];
      await navigator.clipboard.writeText(post.text);
      showFeedback(btn, '✅ コピーしました', 2000);
    });
  });

  // Service Workerに保存
  posts.forEach(post => {
    sw('SAVE_GENERATED_POST', {
      text: post.text, sourceTweetId: buzzPost.tweetId,
      buzzScore: buzzPost.buzzScore, status: 'draft',
    });
  });
}

function showFeedback(btn, message, duration) {
  const orig = btn.textContent;
  btn.textContent = message;
  btn.style.color = 'var(--green)';
  btn.disabled    = true;
  setTimeout(() => {
    btn.textContent = orig;
    btn.style.color = '';
    btn.disabled    = false;
  }, duration);
}

// ============================================================
// エラー表示
// ============================================================

function showGenerateError(err) {
  let errObj;
  if (err && typeof err === 'object' && err.type) {
    errObj = err;
  } else if (err instanceof Error) {
    errObj = parseErrorMessage(err.message);
  } else if (typeof err === 'string') {
    errObj = parseErrorMessage(err);
  } else {
    errObj = { type: 'unknown', message: '不明なエラー', action: '再試行してください' };
  }

  const icons  = { billing:'💳', auth:'🔑', rate_limit:'⏱', network:'📡', server:'🔧', unknown:'⚠️' };
  const colors = { billing:'#F59E0B', auth:'#EF4444', rate_limit:'#A78BFA', network:'#64748B', server:'#F59E0B', unknown:'#64748B' };
  const actionBtns = {
    billing: `<button class="err-action-btn" data-action="billing">💳 Billing を開く</button>`,
    auth:    `<button class="err-action-btn" data-action="settings">🔑 設定画面を開く</button>`,
  };

  const type    = errObj.type || 'unknown';
  const color   = colors[type] || colors.unknown;
  const btnHtml = actionBtns[type] || `<button class="err-action-btn" data-action="retry">🔄 再試行</button>`;

  const listEl  = document.getElementById('generated-list');
  listEl.innerHTML = `
    <div class="error-card" style="border-color:${color}40;background:${color}0d">
      <div class="error-icon">${icons[type]||'⚠️'}</div>
      <div class="error-message">${escHtml(errObj.message)}</div>
      <div class="error-action-text">${escHtml(errObj.action)}</div>
      <div class="error-btn-wrap">${btnHtml}</div>
    </div>`;

  const btn = listEl.querySelector('.err-action-btn');
  if (btn) {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
      if (action === 'billing') {
        chrome.tabs.create({ url: 'https://console.anthropic.com/settings/billing' });
      } else if (action === 'settings') {
        try { await chrome.runtime.openOptionsPage(); }
        catch { chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html') }); }
      } else if (action === 'retry') {
        if (currentBuzzPost) startGenerate(currentBuzzPost);
      }
    });
  }
}

function parseErrorMessage(msg) {
  if (!msg) return { type:'unknown', message:'不明なエラー', action:'再試行してください' };
  if (msg.includes('credit balance') || msg.includes('クレジット残高'))
    return { type:'billing', message:'クレジット残高が不足しています', action:'console.anthropic.com の「Billing」でチャージしてください' };
  if (msg.includes('401') || msg.includes('invalid') || msg.includes('APIキーが無効'))
    return { type:'auth', message:'APIキーが無効です', action:'設定画面でAPIキーを確認・再入力してください' };
  if (msg.includes('429') || msg.includes('rate'))
    return { type:'rate_limit', message:'APIのレート制限に達しました', action:'1〜2分後にもう一度お試しください' };
  if (msg.includes('APIキーが設定されていません'))
    return { type:'auth', message:'APIキーが設定されていません', action:'設定画面でAPIキーを入力してください' };
  return { type:'unknown', message:msg, action:'再試行するか、設定画面でAPIキーを確認してください' };
}

// ============================================================
// オリジナル投稿生成タブ
// ============================================================

const DEFAULT_ORIGINAL_PROMPT = `あなたはXで投稿を生成するアシスタントです。
以下のキャラクター設定と条件に従って、X投稿を3パターン生成してください。

【キャラクター設定】
・普通の会社員おじさん（@neco_oji3）
・野良猫が大好き
・新しい情報や世の中の出来事に素直に反応する
・難しいことを難しく言わない、等身大の言葉を使う
・ちょっとユーモアがあって、共感されやすいトーン
・「すごい」「なるほど」「これは…」など素直な感想が自然に出る
・上から目線にならない、一緒に考えるスタンス

【投稿の条件】
・140文字以内（厳守）
・1文目で思わず止まるフックを入れる
・おじさんらしい等身大の感想や共感を含める
・ユーモアや軽さを忘れない
・説教くさくしない
・適切な改行で読みやすくする
・コピーではなくオリジナルの文章

【投稿のテーマ・ネタ】
{{topic}}

【良い投稿の例（トーンの参考）】
・「これ見た瞬間、思わず猫に話しかけてしまった」
・「おじさんにもわかるように言うと、要するにすごいってこと」
・「なんかこう…じわじわくる。わかる人いる？」`;

function buildOriginalPrompt(topic) {
  const filled = DEFAULT_ORIGINAL_PROMPT.replace(/{{topic}}/g, topic);
  return `${filled}

【出力形式（必ずこの形式で返す）】
[{"text":"投稿内容1"},{"text":"投稿内容2"},{"text":"投稿内容3"}]`;
}

async function startGenerateOriginal(topic) {
  const settings = (await sw('GET_SETTINGS')).settings;
  if (!settings.apiKey) {
    showOriginalError({ type: 'auth', message: 'APIキーが設定されていません', action: '設定画面でAPIキーを入力してください' });
    return;
  }

  document.getElementById('original-empty').classList.add('hidden');
  document.getElementById('original-list').innerHTML = '';
  document.getElementById('original-generating').classList.remove('hidden');
  document.getElementById('btn-generate-original').disabled = true;

  try {
    const prompt = buildOriginalPrompt(topic);
    let posts;
    if (settings.apiProvider === 'claude') {
      posts = await callClaudeAPI(prompt, settings.apiKey);
    } else {
      posts = await callOpenAIAPI(prompt, settings.apiKey);
    }
    renderOriginalPosts(posts);
  } catch (err) {
    document.getElementById('original-generating').classList.add('hidden');
    showOriginalError(err);
  } finally {
    document.getElementById('btn-generate-original').disabled = false;
  }
}

function renderOriginalPosts(posts) {
  document.getElementById('original-generating').classList.add('hidden');
  const listEl = document.getElementById('original-list');

  if (!posts || posts.length === 0) {
    listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">😅</div><p>生成に失敗しました。もう一度お試しください</p></div>`;
    return;
  }

  listEl.innerHTML = posts.map((post, i) => {
    const len     = post.text.replace(/\n/g, '').length;
    const overLen = len > 140;
    return `
      <div class="post-card generated-card">
        <div class="post-card-header">
          <span class="pattern-label">パターン ${i + 1}</span>
          <span class="char-count ${overLen ? 'char-over' : ''}">${len}文字${overLen ? ' ⚠️超過' : ''}</span>
        </div>
        <div class="post-text">${escHtml(post.text)}</div>
        <div class="action-btn-group">
          <button class="btn-action btn-new-post"  data-index="${i}">📝 新規投稿</button>
          <button class="btn-action btn-copy-only" data-index="${i}">📋 コピー</button>
        </div>
      </div>`;
  }).join('');

  listEl.querySelectorAll('.btn-new-post').forEach(btn => {
    btn.addEventListener('click', async () => {
      const post = posts[parseInt(btn.dataset.index)];
      await navigator.clipboard.writeText(post.text);
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.url?.includes('x.com') || tab?.url?.includes('twitter.com')) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const b = document.querySelector('[data-testid="SideNav_NewTweet_Button"]');
            if (b) b.click();
          }
        }).catch(() => {});
      } else {
        chrome.tabs.create({ url: 'https://x.com/intent/tweet' });
      }
      showFeedback(btn, '✅ コピー済 → Ctrl+V で貼付', 3000);
    });
  });

  listEl.querySelectorAll('.btn-copy-only').forEach(btn => {
    btn.addEventListener('click', async () => {
      const post = posts[parseInt(btn.dataset.index)];
      await navigator.clipboard.writeText(post.text);
      showFeedback(btn, '✅ コピーしました', 2000);
    });
  });
}

function showOriginalError(err) {
  let errObj;
  if (err && typeof err === 'object' && err.type) {
    errObj = err;
  } else if (err instanceof Error) {
    errObj = parseErrorMessage(err.message);
  } else {
    errObj = { type: 'unknown', message: '不明なエラー', action: '再試行してください' };
  }

  const icons  = { billing:'💳', auth:'🔑', rate_limit:'⏱', network:'📡', server:'🔧', unknown:'⚠️' };
  const colors = { billing:'#F59E0B', auth:'#EF4444', rate_limit:'#A78BFA', network:'#64748B', server:'#F59E0B', unknown:'#64748B' };
  const type   = errObj.type || 'unknown';
  const color  = colors[type] || colors.unknown;

  const listEl = document.getElementById('original-list');
  listEl.innerHTML = `
    <div class="error-card" style="border-color:${color}40;background:${color}0d">
      <div class="error-icon">${icons[type]||'⚠️'}</div>
      <div class="error-message">${escHtml(errObj.message)}</div>
      <div class="error-action-text">${escHtml(errObj.action)}</div>
      <div class="error-btn-wrap">
        <button class="err-action-btn" data-action="${type === 'auth' ? 'settings' : 'retry'}">
          ${type === 'auth' ? '🔑 設定画面を開く' : '🔄 再試行'}
        </button>
      </div>
    </div>`;

  listEl.querySelector('.err-action-btn')?.addEventListener('click', async (e) => {
    const action = e.currentTarget.dataset.action;
    if (action === 'settings') {
      try { await chrome.runtime.openOptionsPage(); }
      catch { chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html') }); }
    } else {
      const topic = document.getElementById('original-topic').value.trim();
      if (topic) startGenerateOriginal(topic);
    }
  });
}

// ============================================================
// 統計
// ============================================================

async function loadStats() {
  const { posts } = await sw('GET_BUZZ_POSTS');
  document.getElementById('stat-buzz').textContent  = (posts||[]).length;
  document.getElementById('stat-today').textContent = '—';
}

// ============================================================
// タブ切り替え
// ============================================================

function switchTab(tabId) {
  document.querySelectorAll('.tab').forEach(t => {
    t.classList.toggle('active', t.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-content').forEach(c => {
    c.classList.toggle('active', c.id === `tab-${tabId}`);
  });
  if (tabId === 'buzz') renderBuzzList();
}

// ============================================================
// 初期化
// ============================================================

document.addEventListener('DOMContentLoaded', async () => {
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });

  document.getElementById('btn-scan-now').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => window.dispatchEvent(new CustomEvent('buzzbot-force-scan')),
      }).catch(() => {});
    }
    setTimeout(renderBuzzList, 2000);
  });

  const topicEl = document.getElementById('original-topic');
  topicEl.addEventListener('input', () => {
    document.getElementById('original-topic-count').textContent = `${topicEl.value.length}文字`;
  });

  document.getElementById('btn-generate-original').addEventListener('click', () => {
    const topic = topicEl.value.trim();
    if (!topic) {
      topicEl.focus();
      return;
    }
    startGenerateOriginal(topic);
  });

  document.getElementById('btn-settings').addEventListener('click', async () => {
    try { await chrome.runtime.openOptionsPage(); }
    catch { chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html') }); }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'SCAN_RESULT') {
      const el = document.getElementById('last-scan-time');
      if (el) el.textContent = `最終スキャン: ${new Date().toLocaleTimeString('ja-JP', {hour:'2-digit',minute:'2-digit'})}`;
      loadStats();
      if (document.querySelector('.tab[data-tab="buzz"]')?.classList.contains('active')) {
        renderBuzzList();
      }
    }
  });

  await loadStats();
  await renderBuzzList();
  console.log('[BuzzBot SidePanel] 起動 ✅');
});
