/**
 * X BuzzBot - Options Page JS
 */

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

async function load() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
  const s   = res.settings;

  document.getElementById('apiProvider').value    = s.apiProvider    || 'claude';
  document.getElementById('apiKey').value         = s.apiKey         || '';
  document.getElementById('openaiApiKey').value   = s.openaiApiKey   || '';
  document.getElementById('buzzThreshold').value  = s.buzzThreshold  || 300;

  const prompt = s.customPrompt || DEFAULT_PROMPT;
  document.getElementById('customPrompt').value = prompt;
  updateCharCounter(prompt);
}

function updateCharCounter(text) {
  document.getElementById('char-counter').textContent = `${text.length}文字`;
}

document.addEventListener('DOMContentLoaded', () => {
  load();

  // 文字数カウンター
  document.getElementById('customPrompt').addEventListener('input', (e) => {
    updateCharCounter(e.target.value);
  });

  // デフォルトに戻す
  document.getElementById('btn-reset-prompt').addEventListener('click', () => {
    if (!confirm('プロンプトをデフォルトに戻しますか？')) return;
    document.getElementById('customPrompt').value = DEFAULT_PROMPT;
    updateCharCounter(DEFAULT_PROMPT);
  });

  // 保存
  document.getElementById('btn-save').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({
      type: 'SAVE_SETTINGS',
      payload: {
        apiProvider:   document.getElementById('apiProvider').value,
        apiKey:        document.getElementById('apiKey').value,
        openaiApiKey:  document.getElementById('openaiApiKey').value,
        buzzThreshold: parseInt(document.getElementById('buzzThreshold').value),
        customPrompt:  document.getElementById('customPrompt').value,
        // 後方互換のため残す
        maxPostsPerDay: 30,
        minIntervalMin: 15,
      }
    });
    const msg = document.getElementById('saved-msg');
    msg.style.display = 'block';
    setTimeout(() => msg.style.display = 'none', 2000);
  });
});
