/**
 * X BuzzBot - Content Script (Phase 1)
 * 
 * 役割:
 * - X.com のタイムラインDOMを監視
 * - 各ツイートのエンゲージメント数を取得
 * - BuzzScore を算出してService Workerへ送信
 * 
 * X API は一切使用しない（DOMスクレイピングのみ）
 */

'use strict';

// ============================================================
// 定数
// ============================================================

const SCAN_INTERVAL_MS = 60_000; // 60秒ごとにスキャン
const MAX_POSTS_PER_SCAN = 50;   // 1回のスキャンで取得する最大件数

/**
 * X.com の DOMセレクタ定義
 * XのUIアップデートで変わる可能性があるため、ここに集約して管理する
 */
const SELECTORS = {
  tweet:         '[data-testid="tweet"]',
  tweetText:     '[data-testid="tweetText"]',
  likeButton:    '[data-testid="like"]',
  retweetButton: '[data-testid="retweet"]',
  replyButton:   '[data-testid="reply"]',
  viewCount:     '[data-testid="app-text-transition-container"]',
  userName:      '[data-testid="User-Name"]',
  time:          'time[datetime]',
  tweetLink:     'a[href*="/status/"]',
  // メディア
  image:         '[data-testid="tweetPhoto"] img',
  video:         'video',
  card:          '[data-testid="card.wrapper"] a',
};

// ============================================================
// ユーティリティ関数
// ============================================================

/**
 * "1,234" や "12.3K" "4.5M" などX特有の表記を数値に変換する
 * @param {string} str
 * @returns {number}
 */
function parseXNumber(str) {
  if (!str) return 0;
  const cleaned = str.replace(/,/g, '').trim();
  if (cleaned.endsWith('M')) return Math.round(parseFloat(cleaned) * 1_000_000);
  if (cleaned.endsWith('K')) return Math.round(parseFloat(cleaned) * 1_000);
  const num = parseInt(cleaned, 10);
  return isNaN(num) ? 0 : num;
}

/**
 * ボタン要素のaria-labelから数値を抽出する
 * 例: "1,234件のいいね" → 1234
 * @param {Element} el
 * @returns {number}
 */
function extractCountFromAriaLabel(el) {
  if (!el) return 0;
  const label = el.getAttribute('aria-label') || '';
  // 数字（カンマ区切りや小数点含む）+ K/M を抽出
  const match = label.match(/([\d,]+\.?\d*[KMkm]?)/);
  return match ? parseXNumber(match[1]) : 0;
}

/**
 * ボタン内のspan要素から数値テキストを取得する（aria-labelが空の場合のフォールバック）
 * @param {Element} buttonEl
 * @returns {number}
 */
function extractCountFromSpan(buttonEl) {
  if (!buttonEl) return 0;
  const spans = buttonEl.querySelectorAll('span[data-testid]');
  for (const span of spans) {
    const text = span.textContent.trim();
    if (text && /^[\d,.KMkm]+$/.test(text)) return parseXNumber(text);
  }
  // フォールバック: テキストノードから取得
  const allSpans = buttonEl.querySelectorAll('span');
  for (const span of allSpans) {
    const text = span.textContent.trim();
    if (text && /^\d[\d,.]*[KMkm]?$/.test(text)) return parseXNumber(text);
  }
  return 0;
}

/**
 * 要素からメトリクス数値を取得する（複数手段を試みる）
 * @param {Element} el
 * @returns {number}
 */
function getMetricCount(el) {
  if (!el) return 0;
  // 方法1: aria-label
  const fromLabel = extractCountFromAriaLabel(el);
  if (fromLabel > 0) return fromLabel;
  // 方法2: span内テキスト
  return extractCountFromSpan(el);
}

/**
 * tweet_idをURLから抽出する
 * @param {Element} tweetEl
 * @returns {string|null}
 */
function extractTweetId(tweetEl) {
  const link = tweetEl.querySelector(SELECTORS.tweetLink);
  if (!link) return null;
  const match = link.href.match(/\/status\/(\d+)/);
  return match ? match[1] : null;
}

/**
 * 投稿者のユーザーIDを取得する
 * @param {Element} tweetEl
 * @returns {string}
 */
function extractAuthorId(tweetEl) {
  const userNameEl = tweetEl.querySelector(SELECTORS.userName);
  if (!userNameEl) return 'unknown';
  // @username 形式のテキストを探す
  const spans = userNameEl.querySelectorAll('span');
  for (const span of spans) {
    const text = span.textContent.trim();
    if (text.startsWith('@')) return text.slice(1);
  }
  return 'unknown';
}

/**
 * ツイート要素からメディア（画像・動画・リンク）を抽出する
 * @param {Element} tweetEl
 * @returns {{ images: string[], videos: string[], links: string[] }}
 */
function extractMedia(tweetEl) {
  // 画像URL
  const images = Array.from(tweetEl.querySelectorAll(SELECTORS.image))
    .map(img => {
      // Xの画像URLから高解像度版を取得（?format=jpg&name=large）
      const src = img.getAttribute('src') || '';
      return src.replace(/&name=\w+$/, '&name=large');
    })
    .filter(src => src && src.includes('pbs.twimg.com'));

  // 動画URL（poster画像をサムネとして使用）
  const videos = Array.from(tweetEl.querySelectorAll(SELECTORS.video))
    .map(v => v.getAttribute('poster') || v.getAttribute('src') || '')
    .filter(Boolean);

  // カードリンク（外部リンク）
  const links = Array.from(tweetEl.querySelectorAll(SELECTORS.card))
    .map(a => a.href)
    .filter(href => href && !href.includes('x.com') && !href.includes('twitter.com'));

  return { images, videos, links };
}

// ============================================================
// BuzzScore算出
// ============================================================

/**
 * BuzzScore を算出する
 * 設計書: BuzzScore = (Likes × 1) + (Retweets × 3) + (Replies × 2)
 * 
 * @param {{likes: number, retweets: number, replies: number}} metrics
 * @returns {number}
 */
function calcBuzzScore({ likes, retweets, replies }) {
  return (likes * 1) + (retweets * 3) + (replies * 2);
}

/**
 * EngagementRate を算出する
 * 設計書: EngagementRate = (Likes + Retweets + Replies) / Views
 * 
 * @param {{likes: number, retweets: number, replies: number, views: number}} metrics
 * @returns {number}
 */
function calcEngagementRate({ likes, retweets, replies, views }) {
  if (views === 0) return 0;
  return (likes + retweets + replies) / views;
}

/**
 * RetweetRate を算出する（ゼロ除算ガード付き）
 * 設計書: RetweetRate = Retweets / Likes
 * 
 * @param {{retweets: number, likes: number}} metrics
 * @returns {number}
 */
function calcRetweetRate({ retweets, likes }) {
  if (likes === 0) return 0; // ゼロ除算ガード
  return retweets / likes;
}

/**
 * バズ判定を行う
 * 設計書:
 *   条件1: BuzzScore > 300 AND GrowthRate > 2.0
 *   条件2: RetweetRate > 0.25
 * 
 * Phase 1 では GrowthRate の計算に前回データが必要なため、
 * BuzzScore単体の閾値チェックのみ実施する（Phase 2で成長率を追加）
 * 
 * @param {object} metrics
 * @returns {boolean}
 */
function isBuzz(metrics) {
  const score = calcBuzzScore(metrics);
  const retweetRate = calcRetweetRate(metrics);
  // Phase 1 暫定: BuzzScore > 300 OR RetweetRate > 0.25
  return score > 300 || retweetRate > 0.25;
}

// ============================================================
// DOMスキャン
// ============================================================

/**
 * タイムライン上のツイートをスキャンしてデータを抽出する
 * @returns {Array<object>} 抽出したツイートデータの配列
 */
function scanTimeline() {
  const tweetEls = document.querySelectorAll(SELECTORS.tweet);
  const results = [];
  const seen = new Set(); // 同一ツイートの重複排除

  for (const el of tweetEls) {
    if (results.length >= MAX_POSTS_PER_SCAN) break;

    try {
      const tweetId = extractTweetId(el);
      if (!tweetId || seen.has(tweetId)) continue;
      seen.add(tweetId);

      // テキスト取得
      const textEl = el.querySelector(SELECTORS.tweetText);
      const text = textEl ? textEl.innerText.trim() : '';
      if (!text) continue;

      // メトリクス取得
      const likeEl    = el.querySelector(SELECTORS.likeButton);
      const rtEl      = el.querySelector(SELECTORS.retweetButton);
      const replyEl   = el.querySelector(SELECTORS.replyButton);

      const likes    = getMetricCount(likeEl);
      const retweets = getMetricCount(rtEl);
      const replies  = getMetricCount(replyEl);

      // 閲覧数（取得できない場合は0）
      const viewContainers = el.querySelectorAll(SELECTORS.viewCount);
      let views = 0;
      for (const vc of viewContainers) {
        const count = parseXNumber(vc.textContent.trim());
        if (count > views) views = count;
      }

      // 投稿時刻
      const timeEl = el.querySelector(SELECTORS.time);
      const createdAt = timeEl ? timeEl.getAttribute('datetime') : null;

      // 投稿者
      const authorId = extractAuthorId(el);

      // メディア取得
      const media = extractMedia(el);

      const metrics = { likes, retweets, replies, views };
      const buzzScore = calcBuzzScore(metrics);
      const engagementRate = calcEngagementRate(metrics);
      const retweetRate = calcRetweetRate(metrics);

      results.push({
        tweetId,
        text,
        authorId,
        createdAt,
        media,       // { images: [], videos: [], links: [] }
        metrics,
        buzzScore,
        engagementRate,
        retweetRate,
        isBuzz: isBuzz(metrics),
        scannedAt: new Date().toISOString(),
      });

    } catch (err) {
      // 個別ツイートのエラーはスキップ（スキャン全体を止めない）
      console.warn('[BuzzBot] ツイートのパース中にエラー:', err);
    }
  }

  // BuzzScoreの高い順にソート
  results.sort((a, b) => b.buzzScore - a.buzzScore);
  return results;
}

// ============================================================
// Service Worker との通信
// ============================================================

/**
 * スキャン結果をService Workerへ送信する
 * @param {Array<object>} posts
 */
function sendToServiceWorker(posts) {
  chrome.runtime.sendMessage({
    type: 'SCAN_RESULT',
    payload: {
      posts,
      scannedAt: new Date().toISOString(),
      url: location.href,
    }
  }).catch(() => {
    // Service Workerが起動していない場合は無視
  });
}

// ============================================================
// MutationObserver（タイムライン変化の監視）
// ============================================================

let scanTimer = null;
let lastScanAt = 0;

/**
 * スキャンをデバウンス付きで実行する
 * （スクロール等で連続DOMが更新されても過剰にスキャンしない）
 */
function debouncedScan() {
  const now = Date.now();
  // 最後のスキャンから10秒以内なら何もしない
  if (now - lastScanAt < 10_000) return;

  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    const posts = scanTimeline();
    if (posts.length > 0) {
      sendToServiceWorker(posts);
      console.log(`[BuzzBot] スキャン完了: ${posts.length}件 (バズ: ${posts.filter(p => p.isBuzz).length}件)`);
    }
    lastScanAt = Date.now();
  }, 1_500); // 1.5秒後に実行
}

// タイムラインのDOMが変化したら（新しいツイートが読み込まれたら）スキャン
const observer = new MutationObserver((mutations) => {
  const hasNewContent = mutations.some(m =>
    m.addedNodes.length > 0 &&
    Array.from(m.addedNodes).some(n =>
      n.nodeType === 1 && (
        n.matches?.(SELECTORS.tweet) ||
        n.querySelector?.(SELECTORS.tweet)
      )
    )
  );
  if (hasNewContent) debouncedScan();
});

// ============================================================
// 定期スキャン（タブを開いている間ずっと動く）
// ============================================================

setInterval(() => {
  debouncedScan();
}, SCAN_INTERVAL_MS);

// ============================================================
// 初期化
// ============================================================

function init() {
  // タイムラインの監視開始
  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });

  // 初回スキャン（ページ読み込み直後）
  setTimeout(() => {
    debouncedScan();
  }, 3_000); // DOMが安定するまで3秒待つ

  console.log('[BuzzBot] Content Script 起動 ✅');
}

// DOMが準備できていればすぐに、そうでなければ待つ
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
