// Talks to the API and keeps the current page's copy in memory. Nothing is persisted
// in the browser.

const MESSAGES = {
  network: 'サーバーに接続できませんでした。通信状況を確認して、もう一度お試しください。',
  unexpected_response: 'サーバーから想定外の応答がありました。再読み込みして、ログイン状態を確認してください。',
  database_unavailable: 'データベース（D1）が接続されていません。ホスティングの設定で DB バインディングを確認してください。',
  schema_missing: 'データベースの準備が完了していません。マイグレーションを適用してください。',
  invalid_payload: '入力データに問題があります。',
  body_too_large: 'データが大きすぎます。1日分は1MB以内にしてください。',
  cross_origin: '別のサイトからの書き込みと判断されたため、保存しませんでした。',
  write_conflict: '同時に別の更新がありました。もう一度お試しください。',
  phrase_id_conflict: 'フレーズのidが、別のフレーズですでに使われています。',
  phrase_not_found: 'このフレーズは見つかりませんでした。再読み込みしてください。',
  vocabulary_not_found: 'この単語は見つかりませんでした。再読み込みしてください。',
  day_not_found: 'この日の記録はありません。',
};

export class ApiError extends Error {
  constructor(code, details = []) {
    super(MESSAGES[code] ?? '処理に失敗しました。しばらくしてから、もう一度お試しください。');
    this.code = code;
    this.details = details;
  }
}

async function request(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('network');
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiError('unexpected_response');
  }
  if (!response.ok) throw new ApiError(data?.error?.code ?? 'unknown', data?.error?.details);
  return data;
}

export const store = {
  days: [],
  byDate: new Map(),
  today: '',
  timeZone: '',
  loadedAt: 0,
  phrases: null,
  vocabulary: null,
};

let details = new Map();

export function latestSelectableDate() {
  const latest = store.days.at(-1)?.date ?? '';
  return latest > store.today ? latest : store.today;
}

export async function loadDays() {
  const { days, today, timeZone } = await request('/api/days');
  details = new Map();
  store.phrases = null;
  store.vocabulary = null;
  Object.assign(store, { days, today, timeZone, loadedAt: Date.now() });
  store.byDate = new Map(days.map((day) => [day.date, day]));
}

export async function loadDaily(date) {
  if (!details.has(date)) {
    const cache = details;
    const { day } = await request(`/api/daily?date=${encodeURIComponent(date)}`);
    cache.set(date, day);
    return day;
  }
  return details.get(date);
}

export async function loadPhrases() {
  if (!store.phrases) store.phrases = (await request('/api/phrases')).phrases;
  return store.phrases;
}

export async function loadVocabulary() {
  if (!store.vocabulary) store.vocabulary = (await request('/api/vocabulary')).vocabulary;
  return store.vocabulary;
}

export async function savePhraseStatus(id, status) {
  const { phrase } = await request(`/api/phrases/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status } });
  if (store.phrases) store.phrases = store.phrases.map((item) => (item.id === id ? phrase : item));
  return phrase;
}

export function saveDaily(payload) {
  return request('/api/daily', { method: 'POST', body: payload });
}
