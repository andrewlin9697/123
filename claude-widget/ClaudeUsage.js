// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: orange; icon-glyph: tachometer-alt;

// Claude 用量小工具（iOS Scriptable）v2.3
//
// 第一次請在 Scriptable App 內執行，依照精靈貼上 claude.ai 的 sessionKey。
// 金鑰只會存在本機的 Scriptable Keychain，並且只會送到 claude.ai。
//
// 小工具參數：
//   （空白）或 5h  → 主要顯示 5 小時用量
//   7d             → 主要顯示每週用量
//   B              → 中尺寸換成樣式 B：兩個大數字＋一條彩色比例條（留空是樣式 A：雙圓環＋聊天排行）
//   明細           → 顯示「用量花在哪」：每天用了多少、集中在哪個時段（小／中／鎖定畫面長條、單行）
//
// 支援尺寸：主畫面小／中／大，鎖定畫面圓環／長條／單行；也可從「捷徑」執行取得文字摘要。
// 資料來源是 claude.ai 用量頁使用的非官方介面，隨時可能改版失效。

const VERSION = "2.3.0";
const BASE_URL = "https://claude.ai";
const USAGE_PAGE = "https://claude.ai/settings/usage";
const KEY_SESSION = "claude-usage-tw.sessionKey";
const KEY_ORG = "claude-usage-tw.orgId";
const CACHE_FILE = "claude-usage-tw-cache.json";
const SETTINGS_FILE = "claude-usage-tw-settings.json";
const STATE_VERSION = 2;
const USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FIVE_HOURS = 5 * HOUR;
const SEVEN_DAYS = 7 * DAY;
const REFRESH_MS = 5 * MINUTE;
const BACKOFF_MS = 15 * MINUTE;
// 小工具執行時間有限，兩次請求加起來要留餘裕。
const REQUEST_TIMEOUT_S = 10;
// 聊天清單只是輔助資料，等不到就算了，不能拖垮小工具。
const CHAT_TIMEOUT_S = 6;
// 同時放好幾個小工具時，一分鐘內只打一次 API，其餘共用快取。
const MIN_FETCH_MS = MINUTE;
const LOCK_MS = 25 * 1000;
// 台灣時間 UTC+8，沒有日光節約，所以直接位移即可，不依賴裝置時區。
const TAIPEI_OFFSET_MS = 8 * HOUR;
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

// 顏色門檻：未滿 WARN 綠色，WARN～DANGER 橙色，DANGER 以上紅色。
const WARN_PCT = 60;
const DANGER_PCT = 80;
// 用量節奏：比「時間進度」多或少超過這個百分點才算偏快／從容。
const PACE_MARGIN = 10;

const NOTIFY_RESET_ID = "claude-usage-tw.reset";
const NOTIFY_HIGH_PREFIX = "claude-usage-tw.high.";
const NOTIFY_AUTH_ID = "claude-usage-tw.auth";
const NOTIFY_PACE_PREFIX = "claude-usage-tw.pace.";
const NOTIFY_THREAD = "claude-usage-tw";

// resetMinPct：5 小時用量至少到幾 % 才預約「額度回來了」（0 = 關閉）。
// alertPct：用量超過幾 % 提醒一次（0 = 關閉）。
const DEFAULT_SETTINGS = {
  resetMinPct: 1,
  alertPct: 80,
  notifyWeekly: true,
  notifyAuth: true,
  notifyPace: true,
  chatBreakdown: true
};
const RESET_CHOICES = [1, 50, 80, 0];
const ALERT_CHOICES = [70, 80, 90, 0];

// claude.ai 另外回傳的分類用量。沒列在這裡的欄位也會顯示（用欄位名稱當標籤）。
const KNOWN_WINDOWS = {
  seven_day_oauth_apps: "Claude Code／App 每週",
  seven_day_cowork: "Cowork 每週"
};
const MAIN_FIELDS = ["five_hour", "seven_day", "extra_usage"];
const MAX_CATEGORIES = 6;
// 一天分成四個時段（台灣時間），每段 6 小時。
const PERIODS = ["凌晨", "上午", "下午", "晚上"];
// claude.ai 會另外回傳各模型的用量（例如 seven_day_opus），小工具不顯示分模型的分項。
const MODEL_NAME = /opus|sonnet|haiku|fable|model/i;
// 「用太快提早通知」：照目前速度會比重置早多久用完、而且至少用了幾 % 才提醒，避免剛開始就亂叫。
const PACE_ALERT = {
  fiveHour: { lengthMs: FIVE_HOURS, minPct: 20, minEarlyMs: 30 * MINUTE },
  sevenDay: { lengthMs: SEVEN_DAYS, minPct: 25, minEarlyMs: 12 * HOUR }
};
// 「每個聊天吃掉多少額度」估算：每次更新時看每週用量漲了多少、這段時間哪幾個聊天有更新，
// 就把漲的量平分給那些聊天。claude.ai 沒有提供真正的逐聊天用量，所以這是估計值。
const CHAT_LIST_LIMIT = 30;
const CHAT_TOP = 3;
const CHAT_KEEP_MS = 2 * DAY;
const CHAT_NAME_MAX = 40;
const CHAT_UNNAMED = "未命名的聊天";
const CHAT_OTHER_LABEL = "其他（Cowork、Code 等）";
const CHAT_TITLE = "今天吃掉的週額度（估計）";
const WHERE_WORDS = ["明細", "去向", "花在哪", "每日", "where", "detail", "breakdown", "daily"];

const ERRORS = {
  "no-key": { title: "尚未設定", hint: "點一下開始設定", short: "未設定" },
  auth: { title: "登入已失效", hint: "請重新貼上 sessionKey", short: "需登入" },
  blocked: { title: "被 Cloudflare 擋下", hint: "稍後會自動重試", short: "被阻擋" },
  network: { title: "無法連線", hint: "稍後會自動重試", short: "離線" },
  "rate-limited": { title: "請求太頻繁", hint: "稍後會自動重試", short: "限流" },
  "no-org": { title: "找不到 Claude 組織", hint: "請確認帳號方案", short: "無組織" },
  "not-found": { title: "找不到組織", hint: "會重新查詢組織 ID", short: "錯誤" },
  http: { title: "伺服器錯誤", hint: "稍後會自動重試", short: "錯誤" },
  parse: { title: "回應格式不符", hint: "介面可能已改版，請更新腳本", short: "格式錯" },
  loading: { title: "讀取中…", hint: "稍後會自動更新", short: "讀取中" },
  unexpected: { title: "發生未預期的錯誤", hint: "請在 App 內執行查看詳情", short: "錯誤" }
};

class UsageError extends Error {
  constructor(kind, detail) {
    super(detail ? `${kind}: ${detail}` : kind);
    this.kind = ERRORS[kind] ? kind : "http";
    this.detail = detail || "";
  }
}

function errorInfo(kind) {
  return ERRORS[kind] || ERRORS.http;
}

// ---------------------------------------------------------------------------
// 純邏輯（不碰 Scriptable API，方便測試）

function isNum(value) {
  return typeof value === "number" && Number.isFinite(value);
}

// 合理的時間戳（2000～2100 年），擋掉 1e20 之類會讓日期變成 NaN 的值。
const MIN_TIME = Date.UTC(2000, 0, 1);
const MAX_TIME = Date.UTC(2100, 0, 1);
function isTime(value) {
  return isNum(value) && value >= MIN_TIME && value <= MAX_TIME;
}

function normalizeSessionKey(raw) {
  let key = String(raw || "").trim().replace(/^cookie:\s*/i, "");
  const fromCookie = key.match(/(?:^|;\s*)sessionKey=([^;\s]+)/);
  if (fromCookie) {
    key = fromCookie[1];
  }
  key = key.replace(/^["']+|["']+$/g, "");
  return /^[A-Za-z0-9_-]{20,}$/.test(key) ? key : null;
}

function looksLikeSessionKey(key) {
  return /^sk-ant-sid\d*-/.test(key || "");
}

function isCloudflarePage(body) {
  return /just a moment|cf-chl|challenge-platform|cf-ray|cloudflare/i.test(body || "");
}

function toNumber(value) {
  if (isNum(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function clampPct(value) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function roundTo(value, digits) {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
}

// 保留兩位小數的百分比，給「聊天吃掉多少額度」算差值用。
function exactPct(value) {
  return roundTo(Math.max(0, Math.min(100, value)), 2);
}

// 用「字」切短，不會把表情符號切成一半。
function clip(text, max) {
  return Array.from(text).slice(0, max).join("");
}

// 自己解析 ISO 8601：claude.ai 會回傳 6 位小數秒（.123456+00:00），
// 部分 JavaScriptCore 版本的 Date.parse 不吃這種格式。沒有時區時視為 UTC。
function parseIsoTime(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i
    .exec(String(text).trim());
  if (!m) {
    const t = Date.parse(text);
    return Number.isFinite(t) ? t : null;
  }
  const ms = m[7] ? Math.round(Number(`0.${m[7]}`) * 1000) : 0;
  let t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0), ms);
  if (m[8] && m[8].toUpperCase() !== "Z") {
    const sign = m[8][0] === "-" ? -1 : 1;
    const digits = m[8].slice(1).replace(":", "");
    const offsetMin = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || 0);
    t -= sign * offsetMin * MINUTE;
  }
  return Number.isFinite(t) ? t : null;
}

function parseTime(value) {
  let t = null;
  if (typeof value === "string" && value.trim() !== "") t = parseIsoTime(value);
  // 秒或毫秒都接受
  else if (isNum(value)) t = value < 1e12 ? value * 1000 : value;
  return isTime(t) ? t : null;
}

function parseWindow(src) {
  if (!src || typeof src !== "object") {
    return null;
  }
  const raw = toNumber(src.utilization ?? src.utilization_pct ?? src.used_pct);
  const resetAt = parseTime(src.resets_at ?? src.reset_at ?? src.resetAt);
  if (raw === null) {
    return null;
  }
  // percent 給畫面用（整數）；exact 保留小數，給聊天估算用。
  return { percent: clampPct(raw), exact: exactPct(raw), resetAt };
}

// extra_usage：monthly_limit / used_credits 以「分」為單位（2000 = $20.00），
// 舊格式 budget_limit / current_spending 以「元」為單位。
function parseExtra(src) {
  if (!src || typeof src !== "object") {
    return null;
  }
  const enabled = src.is_enabled ?? src.enabled;
  if (enabled === false) {
    return { enabled: false };
  }
  let limit = toNumber(src.monthly_limit);
  let used = toNumber(src.used_credits);
  if (limit !== null) limit /= 100;
  if (used !== null) used /= 100;
  if (limit === null) limit = toNumber(src.budget_limit);
  if (used === null) used = toNumber(src.current_spending);
  if (used === null && limit === null) {
    return null;
  }
  let percent = toNumber(src.utilization);
  if (percent === null && used !== null && limit) {
    percent = (used / limit) * 100;
  }
  return {
    enabled: true,
    used: used ?? 0,
    limit,
    percent: percent === null ? null : clampPct(percent),
    currency: typeof src.currency === "string" && src.currency ? src.currency.toUpperCase() : "USD"
  };
}

function normalizeUsage(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  // 欄位存在但是 null 代表這個視窗還沒開始，視為 0%。
  const readMain = (key) => (data[key] === null ? { percent: 0, exact: 0, resetAt: null } : parseWindow(data[key]));
  const fiveHour = readMain("five_hour");
  const sevenDay = readMain("seven_day");
  if (!fiveHour && !sevenDay) {
    return null;
  }
  const keys = Object.keys(data).filter((k) => !MAIN_FIELDS.includes(k) && !MODEL_NAME.test(k));
  const ordered = Object.keys(KNOWN_WINDOWS).filter((k) => keys.includes(k))
    .concat(keys.filter((k) => !KNOWN_WINDOWS[k]));
  const models = [];
  for (const key of ordered) {
    const win = parseWindow(data[key]);
    if (win && models.length < MAX_CATEGORIES) {
      models.push({ label: windowLabel(key), percent: win.percent, resetAt: win.resetAt });
    }
  }
  return {
    fiveHour,
    sevenDay,
    extra: parseExtra(data.extra_usage),
    models,
    fields: cleanFields(Object.keys(data).filter((k) => data[k] !== null && data[k] !== undefined)),
    shape: describeShape(data)
  };
}

// 把 API 回應整理成可以貼給開發者看的「結構」：保留欄位名稱、數字、日期和短代號，
// 其他文字（可能是名字、信箱、ID）一律遮掉。回應裡本來就沒有 sessionKey。
function maskValue(v, depth) {
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : "<數字>";
  if (typeof v === "string") {
    const idLike = /[0-9a-f]{8}-[0-9a-f]{4}/i.test(v);
    if (/^\d{4}-\d{2}-\d{2}[T 0-9:.+Zz-]*$/.test(v) && v.length <= 40) return v;
    if (!idLike && /^[A-Za-z][A-Za-z0-9_ .:+-]{0,29}$/.test(v)) return v;
    return `<文字 ${v.length} 字>`;
  }
  if (depth >= 6) return "<…>";
  if (Array.isArray(v)) {
    const out = v.slice(0, 8).map((x) => maskValue(x, depth + 1));
    if (v.length > 8) out.push(`<還有 ${v.length - 8} 筆>`);
    return out;
  }
  if (typeof v === "object") {
    const out = {};
    Object.keys(v).slice(0, 40).forEach((k, i) => {
      const safe = /^[A-Za-z0-9_.-]{1,40}$/.test(k) && !/[0-9a-f]{8}-[0-9a-f]{4}/i.test(k);
      out[safe ? k : `<鍵 ${i + 1}>`] = maskValue(v[k], depth + 1);
    });
    return out;
  }
  return "<?>";
}

function describeShape(data) {
  try {
    return JSON.stringify(maskValue(data, 0), null, 1).slice(0, 12000);
  } catch (e) {
    return "";
  }
}

function windowLabel(key) {
  if (KNOWN_WINDOWS[key]) return KNOWN_WINDOWS[key];
  const m = /^(seven_day|five_hour)_(.+)$/.exec(key);
  const name = (m ? m[2] : String(key)).replace(/_/g, " ").slice(0, 16);
  return m ? `${name} ${m[1] === "seven_day" ? "每週" : "5 小時"}` : name;
}

function cleanFields(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((k) => typeof k === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(k)).slice(0, 24);
}

// 帳號可能同時屬於 API 組織，優先選有 claude_max / claude_pro / chat 的。
function pickOrganization(data) {
  const list = Array.isArray(data)
    ? data
    : data && Array.isArray(data.organizations) ? data.organizations : [];
  let best = null;
  let bestScore = -1;
  for (const org of list) {
    if (!org || typeof org !== "object") continue;
    const id = org.uuid || org.id;
    if (typeof id !== "string" || !id) continue;
    const caps = Array.isArray(org.capabilities) ? org.capabilities : [];
    const score = caps.includes("claude_max") ? 3
      : caps.includes("claude_pro") ? 2
      : caps.includes("chat") ? 1
      : 0;
    if (score > bestScore) {
      best = { id, name: typeof org.name === "string" ? org.name : "" };
      bestScore = score;
    }
  }
  return best;
}

function levelFor(percent) {
  if (!isNum(percent)) return "none";
  if (percent >= DANGER_PCT) return "red";
  if (percent >= WARN_PCT) return "orange";
  return "green";
}

// 重置時間已過的視窗視為歸零（快取資料也一樣）。
function currentWindow(win, now) {
  if (!win || !isNum(win.percent)) return null;
  if (win.resetAt && now >= win.resetAt) {
    return { percent: 0, resetAt: null, expired: true };
  }
  return win;
}

function sameWindow(a, b) {
  return isNum(a) && isNum(b) && Math.abs(a - b) < 15 * MINUTE;
}

// 記錄用量樣本。相鄰兩筆至少間隔 minGapMs（最後一筆會一直更新成最新值）。
function recordSample(samples, win, now, keepMs, minGapMs) {
  const gap = minGapMs || MINUTE;
  const list = cleanSamples(samples).filter((s) => now - s.t <= keepMs && s.t <= now);
  if (!win || !isNum(win.percent)) return list;
  const r = isNum(win.resetAt) ? win.resetAt : null;
  const last = list[list.length - 1];
  const prev = list[list.length - 2];
  if (last) {
    // 跨日或換視窗時要留下前一筆，不然午夜前、重置前的用量會被算到後面。
    const sameSlot = taipeiDayIndex(last.t) === taipeiDayIndex(now) &&
      (last.r === r || sameWindow(last.r, r));
    if (now - last.t < MINUTE || (sameSlot && prev && now - prev.t < gap)) list.pop();
  }
  list.push({ t: now, p: win.percent, r });
  return list.slice(-600);
}

// 兩次讀數之間用掉多少百分點（p：用量、r：重置時間、at：後面那次的時間）。
// 舊視窗到期才算換了新視窗，這時新視窗的用量全部是新的；
// 如果只是 claude.ai 調整了重置時間（例如換方案），照樣相減，免得把整週用量當成剛用掉的。
function usedBetween(a, b, at) {
  if (sameWindow(a.r, b.r)) return Math.max(0, b.p - a.p);
  if (isNum(a.r) && at >= a.r) return b.p;
  return b.p >= a.p ? b.p - a.p : b.p;
}

// 依目前消耗速度預估用完時間。
// 有足夠的近期樣本就用近期速度，否則用「視窗開始到現在」的平均速度。
function predictExhaust(win, lengthMs, samples, now) {
  if (!win || !isNum(win.percent)) return { kind: "unknown" };
  const p = win.percent;
  if (p >= 100) return { kind: "full", at: win.resetAt };

  const recentMs = lengthMs / 5;
  const minSpan = recentMs / 6;
  let rate = null; // 每毫秒增加幾 %

  const recent = cleanSamples(samples)
    .filter((s) => sameWindow(s.r, win.resetAt) && s.t < now && now - s.t <= recentMs)
    .sort((a, b) => a.t - b.t);
  if (recent.length) {
    const first = recent[0];
    const span = now - first.t;
    if (span >= minSpan) {
      rate = Math.max(0, (p - first.p) / span);
    }
  }
  if (rate === null && win.resetAt) {
    const elapsed = now - (win.resetAt - lengthMs);
    if (elapsed >= 5 * MINUTE) {
      rate = p / elapsed;
    }
  }
  if (rate === null) return { kind: "unknown" };
  if (rate <= 0) return { kind: "never" };
  const at = now + (100 - p) / rate;
  if (win.resetAt && at >= win.resetAt) return { kind: "never" };
  return { kind: "at", at };
}

// 用量節奏：把「用了幾 %」跟「視窗時間過了幾 %」比較。
function paceFor(win, lengthMs, now) {
  if (!win || !isNum(win.percent) || !win.resetAt) return null;
  const frac = Math.max(0, Math.min(1, (now - (win.resetAt - lengthMs)) / lengthMs));
  const expected = Math.round(frac * 100);
  const diff = win.percent - expected;
  const kind = diff > PACE_MARGIN ? "fast" : diff < -PACE_MARGIN ? "slow" : "even";
  const label = kind === "fast" ? "偏快" : kind === "slow" ? "從容" : "剛好";
  return {
    expected,
    diff,
    kind,
    label,
    level: kind === "fast" ? (diff > 25 ? "red" : "orange") : "green",
    text: `${label}（時間過了 ${expected}%，用了 ${win.percent}%）`
  };
}

// 相鄰兩筆樣本之間增加了多少用量（百分點）。視窗重置後從 0 重新算。
function usageDeltas(samples) {
  const list = cleanSamples(samples).sort((a, b) => a.t - b.t);
  const deltas = [];
  for (let i = 1; i < list.length; i++) {
    const d = usedBetween(list[i - 1], list[i], list[i].t);
    if (d > 0) deltas.push({ t: list[i].t, d });
  }
  return { list, deltas };
}

// 「用量花在哪」：把每週用量的增加量分到最近 7 天（台灣時間）與四個時段。
// 數字是「佔每週額度的百分點」。開始記錄以前的日子是 null（沒有資料）。
function dailyBreakdown(samples, now) {
  const { list, deltas } = usageDeltas(samples);
  const today = taipeiDayIndex(now);
  const firstDay = list.length ? taipeiDayIndex(list[0].t) : null;
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const index = today - i;
    days.push({
      index,
      // 1970-01-01 是星期四
      label: WEEKDAYS[(((index + 4) % 7) + 7) % 7],
      isToday: i === 0,
      pct: firstDay !== null && index >= firstDay ? 0 : null
    });
  }
  const buckets = PERIODS.map(() => 0);
  let total = 0;
  for (const { t, d } of deltas) {
    const day = days.find((x) => x.index === taipeiDayIndex(t));
    if (!day || day.pct === null) continue;
    day.pct += d;
    total += d;
    buckets[Math.floor(taipeiParts(t).hour / 6)] += d;
  }
  const known = days.filter((x) => x.pct !== null);
  const max = known.reduce((m, x) => Math.max(m, x.pct), 0);
  const busiest = max > 0 ? known.find((x) => x.pct === max) : null;
  const periods = total > 0
    ? PERIODS.map((label, i) => ({ label, share: Math.round((buckets[i] / total) * 100) }))
      .filter((x) => x.share > 0)
    : [];
  return {
    days,
    today: days[6].pct,
    total,
    max,
    avg: known.length ? Math.round(total / known.length) : null,
    busiest,
    periods,
    periodsText: periods.map((x) => `${x.label} ${x.share}%`).join("・"),
    hasData: list.length >= 2
  };
}

function fmtToday(daily) {
  return daily && isNum(daily.today) ? `今天 +${daily.today}%` : "";
}

// ---- 每個聊天吃掉多少額度（估計） ----

// chat_conversations 的回應 → [{ id, name, updatedAt }]；看不懂就回傳 null。
function parseChatList(data) {
  const list = Array.isArray(data) ? data
    : data && Array.isArray(data.data) ? data.data
      : data && Array.isArray(data.conversations) ? data.conversations : null;
  if (!list) return null;
  const byId = new Map();
  for (const c of list) {
    if (!c || typeof c !== "object") continue;
    const id = typeof c.uuid === "string" ? c.uuid : c.id;
    const updatedAt = parseTime(c.updated_at ?? c.updatedAt);
    if (!isChatId(id) || !updatedAt || byId.has(id)) continue;
    const name = typeof c.name === "string" ? clip(c.name.replace(/\s+/g, " ").trim(), CHAT_NAME_MAX) : "";
    byId.set(id, { id, name: name || CHAT_UNNAMED, updatedAt });
  }
  return [...byId.values()];
}

function isChatId(id) {
  return typeof id === "string" && id.length > 0 && id.length <= 64;
}

// 兩次更新之間，每週用量漲了多少百分點。第一次記錄（沒有前一筆）不知道漲多少，算 0。
function weeklyDelta(prev, next, now) {
  if (!prev || !next) return 0;
  // 舊版快取只有整數，這時兩邊都用整數比，免得 18 → 18.4 被當成漲了。
  const key = isNum(prev.exact) && isNum(next.exact) ? "exact" : "percent";
  if (!isNum(prev[key]) || !isNum(next[key])) return 0;
  return roundTo(usedBetween({ p: prev[key], r: prev.resetAt }, { p: next[key], r: next.resetAt }, now), 2);
}

// 把漲的量平分給 start～now 之間有更新的聊天；找不到（或清單抓不到）就記成「其他」（ids 是空的）。
// 每個聊天記在自己最後更新的那一天（台灣時間），隔夜才更新時，昨晚的聊天才不會算進今天。
function chatEntries(delta, list, start, now) {
  const hits = Array.isArray(list)
    ? list.filter((c) => c.updatedAt > start && c.updatedAt <= now + MINUTE) : [];
  if (!hits.length) return [{ t: now, d: delta, ids: [] }];
  const byDay = new Map();
  for (const c of hits) {
    const t = Math.min(c.updatedAt, now);
    const day = taipeiDayIndex(t);
    const entry = byDay.get(day) || { t, d: 0, ids: [] };
    entry.t = Math.max(entry.t, t);
    entry.d += delta / hits.length;
    entry.ids.push(c.id);
    byDay.set(day, entry);
  }
  return [...byDay.values()].sort((a, b) => a.t - b.t);
}

// 畫面只用得到今天的紀錄，留兩天就夠了。
function cleanChatLog(list, now) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((e) => e && isTime(e.t) && isNum(e.d) && e.d > 0 && e.d <= 100 &&
      (!isNum(now) || (now - e.t <= CHAT_KEEP_MS && e.t <= now + MINUTE)))
    .map((e) => ({
      t: e.t,
      d: roundTo(e.d, 4),
      ids: Array.isArray(e.ids) ? e.ids.filter(isChatId).slice(0, CHAT_LIST_LIMIT) : []
    }))
    .slice(-500);
}

function cleanChatNames(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const id of Object.keys(raw).slice(-200)) {
    if (isChatId(id) && typeof raw[id] === "string" && raw[id]) out[id] = clip(raw[id], CHAT_NAME_MAX);
  }
  return out;
}

// 把這次更新記進聊天紀錄（回傳新的狀態）。prev 是更新前的 { week: 每週視窗, at: 上次更新時間 }。
function recordChatUsage(state, prev, list, now) {
  const log = cleanChatLog(state.chatLog, now);
  const names = cleanChatNames(state.chatNames);
  const week = prev && prev.week;
  const delta = weeklyDelta(week, state.usage && state.usage.sevenDay, now);
  if (delta > 0) {
    let start = isNum(prev.at) ? prev.at : now;
    // 中間重置過的話，重置前的聊天用的是舊視窗的額度，不能算進來。
    if (isNum(week.resetAt) && now >= week.resetAt) start = Math.max(start, week.resetAt);
    log.push(...chatEntries(delta, list, start, now));
  }
  const used = new Set(log.flatMap((e) => e.ids));
  for (const c of Array.isArray(list) ? list : []) names[c.id] = c.name;
  for (const id of Object.keys(names)) if (!used.has(id)) delete names[id];
  return { ...state, chatLog: log.slice(-500), chatNames: names };
}

function fmtShare(pct) {
  return `約 +${pct >= 10 ? Math.round(pct) : roundTo(pct, 1)}%`;
}

// 今天（台灣時間）各聊天大約吃掉多少每週額度：
// ranked：全部聊天由多到少；rows：前 3 名；other：其餘的量（沒有就是 null）。
function chatBreakdown(log, names, now) {
  const today = taipeiDayIndex(now);
  const sums = new Map();
  let total = 0;
  for (const e of cleanChatLog(log, now)) {
    if (taipeiDayIndex(e.t) !== today) continue;
    total += e.d;
    for (const id of e.ids) sums.set(id, (sums.get(id) || 0) + e.d / e.ids.length);
  }
  // 不到 0.05% 會顯示成「約 +0%」，直接併進「其他」。
  const visible = (pct) => pct >= 0.05;
  const item = (label, pct) => ({ label, pct, text: fmtShare(pct) });
  const ranked = [...sums]
    .filter(([, pct]) => visible(pct))
    .sort((a, b) => b[1] - a[1])
    .map(([id, pct]) => item((names && typeof names[id] === "string" && names[id]) || CHAT_UNNAMED, pct));
  const rows = ranked.slice(0, CHAT_TOP);
  const rest = total - rows.reduce((sum, r) => sum + r.pct, 0);
  // 排不進前 3 名的聊天也在裡面時，就不能只寫「Cowork、Code 等」。
  const other = visible(rest) ? item(ranked.length > CHAT_TOP ? "其他" : CHAT_OTHER_LABEL, rest) : null;
  return { ranked, rows, other, total: roundTo(total, 2), hasData: rows.length > 0 || !!other };
}

// 小工具參數：全形字、大小寫都接受。
function cleanParam(raw) {
  return String(raw || "").normalize("NFKC").trim().toLowerCase();
}

function parseStyle(raw) {
  const p = cleanParam(raw);
  return p.includes("大數字") || /(^|[^a-z0-9])b($|[^a-z0-9])/.test(p) ? "b" : "a";
}

// ---- 時間格式（Asia/Taipei） ----

function taipeiParts(ts) {
  const d = new Date(ts + TAIPEI_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    weekday: d.getUTCDay()
  };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function fmtClock(ts) {
  const p = taipeiParts(ts);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

function taipeiDayIndex(ts) {
  return Math.floor((ts + TAIPEI_OFFSET_MS) / DAY);
}

// 今天 → 14:05；明天 → 明天 14:05；一週內 → 週三 14:05；更久 → 10/23 14:05
function fmtWhen(ts, now) {
  const diff = taipeiDayIndex(ts) - taipeiDayIndex(now);
  const clock = fmtClock(ts);
  if (diff === 0) return clock;
  if (diff === 1) return `明天 ${clock}`;
  const p = taipeiParts(ts);
  if (diff > 1 && diff < 7) return `週${WEEKDAYS[p.weekday]} ${clock}`;
  return `${p.month}/${p.day} ${clock}`;
}

function splitDuration(ms) {
  const totalMin = Math.ceil(ms / MINUTE);
  return {
    days: Math.floor(totalMin / 1440),
    hours: Math.floor((totalMin % 1440) / 60),
    mins: totalMin % 60
  };
}

function fmtDuration(ms) {
  if (!(ms > 0)) return "即將";
  const { days, hours, mins } = splitDuration(ms);
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小時` : `${days} 天`;
  if (hours > 0) return mins > 0 ? `${hours} 小時 ${mins} 分` : `${hours} 小時`;
  return `${mins} 分`;
}

function fmtDurationShort(ms) {
  if (!(ms > 0)) return "即將";
  const { days, hours, mins } = splitDuration(ms);
  if (days > 0) return `${days}天${hours}時`;
  if (hours > 0) return `${hours}時${pad2(mins)}分`;
  return `${mins}分`;
}

function fmtCountdown(resetAt, now) {
  if (!resetAt) return "尚未開始計時";
  const ms = resetAt - now;
  return ms <= 0 ? "即將重置" : `${fmtDuration(ms)}後重置`;
}

function fmtAgo(ts, now) {
  const ms = Math.max(0, now - ts);
  if (ms < MINUTE) return "剛剛";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} 分鐘前`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)} 小時前`;
  return `${Math.floor(ms / DAY)} 天前`;
}

function fmtMoney(amount, currency) {
  const symbols = { USD: "$", TWD: "NT$", EUR: "€", GBP: "£", JPY: "¥" };
  const sym = symbols[currency] || `${currency || ""} `;
  return `${sym}${Number(amount || 0).toFixed(2)}`;
}

function predictionText(pred, now) {
  switch (pred.kind) {
    case "full":
      return pred.at ? `已用完，${fmtWhen(pred.at, now)} 恢復` : "已用完";
    case "never":
      return "照目前速度，重置前用不完";
    case "at":
      return `照目前速度，約 ${fmtWhen(pred.at, now)} 用完`;
    default:
      return "資料不足，暫無預估";
  }
}

function predictionShort(pred, now) {
  switch (pred.kind) {
    case "full": return pred.at ? `已用完，${fmtWhen(pred.at, now)} 恢復` : "已用完";
    case "never": return "重置前用不完";
    case "at": return `約 ${fmtWhen(pred.at, now)} 用完`;
    default: return "";
  }
}

function extraText(extra) {
  if (!extra || !extra.enabled) return null;
  const used = fmtMoney(extra.used, extra.currency);
  if (!isNum(extra.limit)) return `已花 ${used}`;
  return `${used} / ${fmtMoney(extra.limit, extra.currency)}`;
}

// 參數可以混著寫，例如「7d 明細」。
function parseParam(raw) {
  const p = cleanParam(raw);
  if (/週|周/.test(p) || /(^|[^a-z0-9])(7d|7|w|week|weekly)($|[^a-z0-9])/.test(p)) return "7d";
  return "5h";
}

function parseMode(raw) {
  const p = cleanParam(raw);
  return WHERE_WORDS.some((w) => p.includes(w)) ? "where" : "usage";
}

// 下次更新：5 分鐘後，或任一視窗重置後 1 分鐘（取較早者）。被限流時拉長。
function nextRefreshAt(usage, now, error) {
  const slow = error && (error.kind === "rate-limited" || error.kind === "blocked");
  let next = now + (slow ? BACKOFF_MS : REFRESH_MS);
  for (const win of [usage && usage.fiveHour, usage && usage.sevenDay]) {
    if (win && isNum(win.resetAt) && win.resetAt > now) {
      next = Math.min(next, win.resetAt + MINUTE);
    }
  }
  return next;
}

// ---- 設定與快取的驗證（檔案可能損毀或來自舊版） ----

function cleanSettings(raw) {
  const s = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== "object") return s;
  if (RESET_CHOICES.includes(raw.resetMinPct)) s.resetMinPct = raw.resetMinPct;
  if (ALERT_CHOICES.includes(raw.alertPct)) s.alertPct = raw.alertPct;
  if (typeof raw.notifyWeekly === "boolean") s.notifyWeekly = raw.notifyWeekly;
  if (typeof raw.notifyAuth === "boolean") s.notifyAuth = raw.notifyAuth;
  if (typeof raw.notifyPace === "boolean") s.notifyPace = raw.notifyPace;
  if (typeof raw.chatBreakdown === "boolean") s.chatBreakdown = raw.chatBreakdown;
  return s;
}

function cleanWindow(w) {
  if (!w || typeof w !== "object" || !isNum(w.percent)) return null;
  const out = {
    percent: clampPct(w.percent),
    resetAt: isTime(w.resetAt) ? w.resetAt : null
  };
  if (isNum(w.exact)) out.exact = exactPct(w.exact);
  return out;
}

function cleanExtra(e) {
  if (!e || typeof e !== "object") return null;
  if (e.enabled === false) return { enabled: false };
  if (e.enabled !== true || !isNum(e.used)) return null;
  return {
    enabled: true,
    used: e.used,
    limit: isNum(e.limit) ? e.limit : null,
    percent: isNum(e.percent) ? clampPct(e.percent) : null,
    currency: typeof e.currency === "string" && e.currency ? e.currency : "USD"
  };
}

function cleanSamples(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => s && isTime(s.t) && isNum(s.p))
    .map((s) => ({ t: s.t, p: clampPct(s.p), r: isTime(s.r) ? s.r : null }));
}

function cleanNotify(raw) {
  const n = { resetFor: null, alerted: {}, paced: {}, authNotified: false };
  if (!raw || typeof raw !== "object") return n;
  if (isNum(raw.resetFor)) n.resetFor = raw.resetFor;
  for (const group of ["alerted", "paced"]) {
    if (raw[group] && typeof raw[group] === "object") {
      for (const key of ["fiveHour", "sevenDay"]) {
        if (isNum(raw[group][key])) n[group][key] = raw[group][key];
      }
    }
  }
  n.authNotified = raw.authNotified === true;
  return n;
}

function sanitizeState(raw) {
  const s = { v: STATE_VERSION, samples5h: [], samples7d: [], chatLog: [], chatNames: {}, notify: cleanNotify(null) };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return s;
  const u = raw.usage;
  if (u && typeof u === "object") {
    const fiveHour = cleanWindow(u.fiveHour);
    const sevenDay = cleanWindow(u.sevenDay);
    if (fiveHour || sevenDay) {
      const models = Array.isArray(u.models)
        ? u.models
          .map((m) => {
            const w = cleanWindow(m);
            // 舊版快取裡可能還有分模型的分項
            return w && m && typeof m.label === "string" && m.label && !MODEL_NAME.test(m.label)
              ? { label: m.label.slice(0, 30), ...w } : null;
          })
          .filter(Boolean)
          .slice(0, MAX_CATEGORIES)
        : [];
      s.usage = {
        fiveHour,
        sevenDay,
        extra: cleanExtra(u.extra),
        models,
        fields: cleanFields(u.fields),
        shape: typeof u.shape === "string" ? u.shape.slice(0, 12000) : ""
      };
    }
  }
  if (isTime(raw.fetchedAt)) s.fetchedAt = raw.fetchedAt;
  if (typeof raw.orgName === "string") s.orgName = raw.orgName;
  s.samples5h = cleanSamples(raw.samples5h);
  s.samples7d = cleanSamples(raw.samples7d);
  s.chatLog = cleanChatLog(raw.chatLog);
  s.chatNames = cleanChatNames(raw.chatNames);
  s.notify = cleanNotify(raw.notify);
  if (raw.lastError && typeof raw.lastError.kind === "string" && isNum(raw.lastError.at)) {
    s.lastError = { kind: raw.lastError.kind, at: raw.lastError.at };
  }
  if (isNum(raw.lockUntil)) s.lockUntil = raw.lockUntil;
  return s;
}

// 計算這次要預約／立即送出／取消的通知（純函式，回傳新的通知狀態）。
// samples 是 { fiveHour: [...], sevenDay: [...] }，用來預估用完時間（用太快提早通知）。
function planNotifications(notifyState, usage, now, settings, error, samples) {
  const s = cleanSettings(settings);
  const state = cleanNotify(notifyState);
  const schedule = [];
  const immediate = [];
  const cancel = [];

  if (error && error.kind === "auth") {
    if (s.notifyAuth && !state.authNotified) {
      immediate.push({
        id: NOTIFY_AUTH_ID,
        title: "Claude 小工具需要重新登入",
        body: "sessionKey 已失效，點這裡重新設定。"
      });
      state.authNotified = true;
    }
  } else if (!error) {
    state.authNotified = false;
  }
  if (!usage) return { schedule, immediate, cancel, state };

  const fh = currentWindow(usage.fiveHour, now);
  const wantReset = s.resetMinPct > 0 && fh && isNum(fh.resetAt) && fh.resetAt > now &&
    fh.percent >= s.resetMinPct;
  if (wantReset) {
    if (!sameWindow(state.resetFor, fh.resetAt)) {
      schedule.push({
        id: NOTIFY_RESET_ID,
        title: "Claude 額度回來了 🎉",
        body: "5 小時用量已重置，可以繼續使用 Claude 了。",
        at: fh.resetAt + 30 * 1000
      });
      state.resetFor = fh.resetAt;
    }
  } else if (state.resetFor && state.resetFor > now) {
    // 設定改成不提醒：把還沒響的通知取消掉。
    cancel.push(NOTIFY_RESET_ID);
    state.resetFor = null;
  }

  const windows = [["fiveHour", "5 小時"]];
  if (s.notifyWeekly) windows.push(["sevenDay", "每週"]);

  // 用太快提早通知：照目前速度，會比重置早一段時間用完，就先提醒一次（每個視窗一次）。
  // 斷線時的舊資料不能拿來預估，所以只在更新成功時判斷。
  if (s.notifyPace && !error) {
    for (const [name, label] of windows) {
      const cfg = PACE_ALERT[name];
      const win = currentWindow(usage[name], now);
      if (!win || !isNum(win.resetAt) || win.resetAt <= now) continue;
      if (win.percent >= 100 || win.percent < cfg.minPct) continue;
      // 已經到高用量門檻就交給「高用量提醒」，這則只負責「還沒到之前」先講。
      if (s.alertPct > 0 && win.percent >= s.alertPct) continue;
      if (sameWindow(state.paced[name], win.resetAt)) continue;
      const list = samples && Array.isArray(samples[name]) ? samples[name] : [];
      const pred = predictExhaust(win, cfg.lengthMs, list, now);
      if (pred.kind !== "at" || win.resetAt - pred.at < cfg.minEarlyMs) continue;
      immediate.push({
        id: NOTIFY_PACE_PREFIX + name,
        title: `Claude ${label}用量用得有點快`,
        body: `現在 ${win.percent}%，照目前速度約 ${fmtWhen(pred.at, now)} 用完，` +
          `比重置（${fmtWhen(win.resetAt, now)}）早 ${fmtDuration(win.resetAt - pred.at)}。`
      });
      state.paced[name] = win.resetAt;
    }
  }

  if (s.alertPct > 0) {
    for (const [name, label] of windows) {
      const win = currentWindow(usage[name], now);
      if (!win || !isNum(win.resetAt) || win.percent < s.alertPct) continue;
      if (sameWindow(state.alerted[name], win.resetAt)) continue;
      immediate.push({
        id: NOTIFY_HIGH_PREFIX + name,
        title: `Claude ${label}用量已達 ${win.percent}%`,
        body: `${fmtCountdown(win.resetAt, now)}（${fmtWhen(win.resetAt, now)}），請斟酌使用。`
      });
      state.alerted[name] = win.resetAt;
    }
  }
  return { schedule, immediate, cancel, state };
}

// 把 API 結果合併進快取狀態。
function applySuccess(state, result, now) {
  const next = sanitizeState(state);
  next.usage = result.usage;
  next.fetchedAt = now;
  next.orgName = result.orgName || next.orgName || "";
  delete next.lastError;
  next.samples5h = recordSample(next.samples5h, result.usage.fiveHour, now, 6 * HOUR, 2 * MINUTE);
  next.samples7d = recordSample(next.samples7d, result.usage.sevenDay, now, 8 * DAY, 30 * MINUTE);
  return next;
}

function storedError(state) {
  const e = state && state.lastError;
  if (!e) return null;
  if (state.fetchedAt && e.at < state.fetchedAt) return null;
  return new UsageError(e.kind);
}

// 依快取狀態整理出畫面要用的資料。
function buildView(rawState, now, error, settings) {
  const chatEnabled = cleanSettings(settings).chatBreakdown;
  const state = sanitizeState(rawState);
  const usage = state.usage;
  const fh = usage ? currentWindow(usage.fiveHour, now) : null;
  const sd = usage ? currentWindow(usage.sevenDay, now) : null;
  const make = (win, lengthMs, samples, label, weekly) => {
    if (!win) return null;
    const pred = predictExhaust(win, lengthMs, samples, now);
    const resetWhen = win.resetAt ? fmtWhen(win.resetAt, now) : null;
    const countdown = fmtCountdown(win.resetAt, now);
    const countdownShort = win.resetAt ? `${fmtDurationShort(win.resetAt - now)}後重置` : "未計時";
    return {
      label,
      percent: win.percent,
      resetAt: win.resetAt,
      level: levelFor(win.percent),
      countdown,
      countdownShort,
      resetWhen,
      resetLabel: weekly && resetWhen ? `${resetWhen} 重置` : countdown,
      resetLabelShort: weekly && resetWhen ? `${resetWhen} 重置` : countdownShort,
      // 跟 resetLabelShort 互補：5 小時補上時刻，每週補上倒數
      resetHint: !resetWhen ? "" : weekly ? `${fmtDurationShort(win.resetAt - now)}後` : resetWhen,
      prediction: pred,
      predictionText: predictionText(pred, now),
      predictionShort: predictionShort(pred, now),
      pace: paceFor(win, lengthMs, now)
    };
  };
  const extra = usage ? usage.extra : null;
  const models = usage
    ? usage.models
      .map((m) => {
        const w = currentWindow(m, now);
        return w ? {
          label: m.label,
          percent: w.percent,
          level: levelFor(w.percent),
          resetWhen: w.resetAt ? fmtWhen(w.resetAt, now) : null
        } : null;
      })
      .filter(Boolean)
    : [];
  return {
    hasData: !!(fh || sd),
    fiveHour: make(fh, FIVE_HOURS, state.samples5h, "5 小時", false),
    sevenDay: make(sd, SEVEN_DAYS, state.samples7d, "每週", true),
    models,
    daily: dailyBreakdown(state.samples7d, now),
    chatEnabled,
    chats: chatBreakdown(chatEnabled ? state.chatLog : [], state.chatNames, now),
    fields: usage ? usage.fields : [],
    extra,
    extraText: extraText(extra),
    extraLevel: extra && extra.enabled ? levelFor(extra.percent) : "none",
    samples5h: state.samples5h,
    samples7d: state.samples7d,
    orgName: state.orgName || "",
    fetchedAt: state.fetchedAt || null,
    updatedText: state.fetchedAt ? `上次更新 ${fmtAgo(state.fetchedAt, now)}` : "尚未更新",
    error: error || null,
    stale: !!error && !!state.fetchedAt
  };
}

// 小工具上的「上次更新」：一定附上絕對時間，iOS 晚更新也不會誤導。
function statusLine(view, now) {
  if (!view.fetchedAt) return view.error ? errorInfo(view.error.kind).short : "尚未更新";
  if (view.stale) {
    return `⚠️ ${errorInfo(view.error.kind).short}・${fmtAgo(view.fetchedAt, now)}資料`;
  }
  const ago = now - view.fetchedAt >= MINUTE ? `・${fmtAgo(view.fetchedAt, now)}` : "";
  return `上次更新 ${fmtClock(view.fetchedAt)}${ago}`;
}

// 給「捷徑」用的一段文字摘要。
function summaryText(view, now) {
  if (!view.hasData) {
    const info = errorInfo(view.error ? view.error.kind : "loading");
    return `Claude 用量：${info.title}（${info.hint}）`;
  }
  const parts = [];
  if (view.fiveHour) {
    const w = view.fiveHour;
    const extra = w.predictionShort ? `，${w.predictionShort}` : "";
    parts.push(`5 小時 ${w.percent}%（${w.countdown}${extra}）`);
  }
  if (view.sevenDay) {
    const w = view.sevenDay;
    const extra = w.predictionShort ? `，${w.predictionShort}` : "";
    parts.push(`每週 ${w.percent}%（${w.resetLabel}${extra}）`);
  }
  if (view.extraText) parts.push(`使用量額度 ${view.extraText}`);
  if (view.daily.hasData && isNum(view.daily.today)) {
    parts.push(`今天用掉每週額度 ${view.daily.today}%`);
  }
  let text = `Claude 用量：${parts.join("；")}`;
  if (view.stale) {
    text += `（⚠️ ${errorInfo(view.error.kind).title}，資料為 ${fmtAgo(view.fetchedAt, now)}）`;
  }
  return text;
}

// 示範資料：還沒設定前可以先看看小工具長什麼樣子。
function demoState(now) {
  const resetAt = now + 3 * HOUR;
  const samples5h = [];
  for (let i = 24; i >= 0; i--) {
    samples5h.push({ t: now - i * 5 * MINUTE, p: Math.round(42 - i * 1.4), r: resetAt });
  }
  const weekReset = now + 3 * DAY;
  const samples7d = [];
  for (let i = 192; i >= 0; i--) {
    samples7d.push({ t: now - i * 30 * MINUTE, p: Math.round(18 * Math.pow(1 - i / 192, 1.3)), r: weekReset });
  }
  return sanitizeState({
    usage: {
      fiveHour: { percent: 42, resetAt },
      sevenDay: { percent: 18, resetAt: weekReset },
      extra: { enabled: true, used: 3.2, limit: 50, percent: 6, currency: "USD" },
      models: [],
      fields: ["five_hour", "seven_day", "extra_usage"]
    },
    fetchedAt: now,
    orgName: "示範資料",
    samples5h: samples5h.map((s) => ({ ...s, p: Math.max(0, s.p) })),
    samples7d,
    chatLog: [
      { t: now, d: 4, ids: ["demo-1"] },
      { t: now, d: 2.5, ids: ["demo-2"] },
      { t: now, d: 1.2, ids: ["demo-3"] },
      { t: now, d: 1.8, ids: [] }
    ],
    chatNames: { "demo-1": "微積分期末複習", "demo-2": "小工具開發", "demo-3": "英文作文修改" }
  });
}

// ---------------------------------------------------------------------------
// claude.ai 非官方介面

async function apiGet(path, sessionKey, timeoutS) {
  const req = new Request(BASE_URL + path);
  req.method = "GET";
  req.timeoutInterval = timeoutS || REQUEST_TIMEOUT_S;
  req.headers = {
    Cookie: `sessionKey=${sessionKey}`,
    Accept: "application/json",
    "User-Agent": USER_AGENT,
    Referer: `${BASE_URL}/settings/usage`,
    Origin: BASE_URL
  };

  let body;
  try {
    body = await req.loadString();
  } catch (e) {
    throw new UsageError("network", e && e.message);
  }

  const status = req.response && req.response.statusCode ? req.response.statusCode : 0;
  if (status === 401) throw new UsageError("auth", "HTTP 401");
  if (status === 403) throw new UsageError(isCloudflarePage(body) ? "blocked" : "auth", "HTTP 403");
  if (status === 404) throw new UsageError("not-found", "HTTP 404");
  if (status === 429) throw new UsageError("rate-limited", "HTTP 429");
  if (status < 200 || status >= 300) {
    throw new UsageError(status === 0 ? "network" : "http", `HTTP ${status}`);
  }
  try {
    return JSON.parse(body);
  } catch (e) {
    throw new UsageError(isCloudflarePage(body) ? "blocked" : "parse", "回應不是 JSON");
  }
}

async function resolveOrganization(sessionKey) {
  const org = pickOrganization(await apiGet("/api/organizations", sessionKey));
  if (!org) throw new UsageError("no-org");
  return org;
}

async function fetchUsageFor(orgId, sessionKey) {
  const usage = normalizeUsage(
    await apiGet(`/api/organizations/${encodeURIComponent(orgId)}/usage`, sessionKey)
  );
  if (!usage) throw new UsageError("parse", "找不到 five_hour / seven_day 欄位");
  return usage;
}

// 抓不到、被擋、格式看不懂都回傳 null，不影響用量；這次漲的量會算進「其他」。
async function fetchChatList(orgId, sessionKey) {
  try {
    const path = `/api/organizations/${encodeURIComponent(orgId)}/chat_conversations?limit=${CHAT_LIST_LIMIT}`;
    return parseChatList(await apiGet(path, sessionKey, CHAT_TIMEOUT_S));
  } catch (e) {
    return null;
  }
}

// 每週用量有漲時才去抓聊天清單；設定關掉時連舊紀錄（含聊天名稱）一起清掉。
async function updateChatUsage(state, prev, settings, orgId, sessionKey, now) {
  if (!settings.chatBreakdown) return forgetChats(state);
  try {
    const rose = weeklyDelta(prev.week, state.usage.sevenDay, now) > 0;
    return recordChatUsage(state, prev, rose ? await fetchChatList(orgId, sessionKey) : null, now);
  } catch (e) {
    // 估算只是附加資訊，出任何錯都不能影響已經抓到的用量
    return state;
  }
}

function forgetChats(state) {
  return { ...state, chatLog: [], chatNames: {} };
}

async function fetchUsage(sessionKey, orgId) {
  if (orgId) {
    try {
      return { orgId, usage: await fetchUsageFor(orgId, sessionKey) };
    } catch (e) {
      // 快取的組織可能已失效（換帳號、離開團隊），重新查一次。
      if (e.kind !== "not-found" && e.kind !== "auth") throw e;
    }
  }
  const org = await resolveOrganization(sessionKey);
  return { orgId: org.id, orgName: org.name, usage: await fetchUsageFor(org.id, sessionKey) };
}

// ---------------------------------------------------------------------------
// 儲存（Keychain 存金鑰，檔案存非機密的快取與設定）

function readSecret(key) {
  try {
    return Keychain.contains(key) ? Keychain.get(key) : null;
  } catch (e) {
    return null;
  }
}

function filePath(name) {
  const fm = FileManager.local();
  return { fm, path: fm.joinPath(fm.documentsDirectory(), name) };
}

function readJson(name) {
  try {
    const { fm, path } = filePath(name);
    if (!fm.fileExists(path)) return null;
    return JSON.parse(fm.readString(path));
  } catch (e) {
    return null;
  }
}

function writeJson(name, data) {
  try {
    const { fm, path } = filePath(name);
    fm.writeString(path, JSON.stringify(data));
  } catch (e) {
    // 寫不進去不影響顯示
  }
}

function loadState() {
  return sanitizeState(readJson(CACHE_FILE));
}

function saveState(state) {
  writeJson(CACHE_FILE, state);
}

function loadSettings() {
  return cleanSettings(readJson(SETTINGS_FILE));
}

function saveSettings(settings) {
  writeJson(SETTINGS_FILE, cleanSettings(settings));
}

function resetCredentials() {
  for (const key of [KEY_SESSION, KEY_ORG]) {
    try {
      if (Keychain.contains(key)) Keychain.remove(key);
    } catch (e) {
      // 忽略
    }
  }
  try {
    const { fm, path } = filePath(CACHE_FILE);
    if (fm.fileExists(path)) fm.remove(path);
  } catch (e) {
    // 忽略
  }
  try {
    Promise.resolve(Notification.removePending([NOTIFY_RESET_ID])).catch(() => {});
  } catch (e) {
    // 忽略
  }
}

// 抓最新資料；失敗時保留上次成功的資料並記錄錯誤。
// 非 force 時，如果別的小工具剛抓過（或正在抓），就直接用快取。
async function refresh(now, opts) {
  const force = !!(opts && opts.force);
  let state = loadState();
  const settings = loadSettings();
  const sessionKey = readSecret(KEY_SESSION);
  if (!sessionKey) {
    return { state, settings, error: new UsageError("no-key") };
  }
  if (!force) {
    const fresh = state.fetchedAt && now >= state.fetchedAt && now - state.fetchedAt < MIN_FETCH_MS &&
      !storedError(state);
    const locked = state.lockUntil && state.lockUntil > now && state.lockUntil - now <= LOCK_MS;
    if (fresh || locked) {
      return { state, settings, error: storedError(state), cached: true };
    }
  }
  state.lockUntil = now + LOCK_MS;
  saveState(state);

  let error = null;
  try {
    const result = await fetchUsage(sessionKey, readSecret(KEY_ORG));
    if (result.orgId && result.orgId !== readSecret(KEY_ORG)) {
      Keychain.set(KEY_ORG, result.orgId);
    }
    const prev = { week: state.usage ? state.usage.sevenDay : null, at: state.fetchedAt };
    state = applySuccess(state, result, now);
    state = await updateChatUsage(state, prev, settings, result.orgId, sessionKey, now);
  } catch (e) {
    error = e instanceof UsageError ? e : new UsageError("network", e && e.message);
    state.lastError = { kind: error.kind, at: now };
  }
  delete state.lockUntil;
  await applyNotifications(state, settings, now, error);
  saveState(state);
  return { state, settings, error };
}

async function sendNotification(item) {
  const n = new Notification();
  n.identifier = item.id;
  n.title = item.title;
  n.body = item.body;
  n.sound = "default";
  n.threadIdentifier = NOTIFY_THREAD;
  try {
    n.openURL = URLScheme.forRunningScript();
  } catch (e) {
    // 沒有 URLScheme 也能發通知
  }
  if (item.at) n.setTriggerDate(new Date(item.at));
  await n.schedule();
}

async function applyNotifications(state, settings, now, error) {
  const plan = planNotifications(state.notify, state.usage, now, settings, error,
    { fiveHour: state.samples5h, sevenDay: state.samples7d });
  if (plan.cancel.length) {
    try {
      await Notification.removePending(plan.cancel);
    } catch (e) {
      // 忽略
    }
  }
  for (const item of plan.schedule) {
    try {
      await Notification.removePending([item.id]);
      await sendNotification(item);
    } catch (e) {
      // 通知失敗不影響小工具
    }
  }
  for (const item of plan.immediate) {
    try {
      await sendNotification(item);
    } catch (e) {
      // 通知失敗不影響小工具
    }
  }
  state.notify = plan.state;
  return plan;
}

// ---------------------------------------------------------------------------
// 繪圖

// 文字與底色用動態顏色，深淺色切換時 iOS 會自動換，不需要重新執行腳本。
const PALETTE = {
  bg: () => Color.dynamic(new Color("#FAF9F5"), new Color("#1F1E1D")),
  text: () => Color.dynamic(new Color("#1F1E1D"), new Color("#F5F4EF")),
  dim: () => Color.dynamic(new Color("#6B6A64"), new Color("#A3A29C")),
  track: () => Color.dynamic(new Color("#E6E4DC"), new Color("#3A3936")),
  bar: () => Color.dynamic(new Color("#BDB9AB"), new Color("#6B6862")),
  accent: () => new Color("#D97757"),
  green: () => Color.dynamic(new Color("#2E9E5B"), new Color("#4CC27A")),
  orange: () => Color.dynamic(new Color("#E08A00"), new Color("#FFB23F")),
  red: () => Color.dynamic(new Color("#D64545"), new Color("#FF6B6B"))
};

// 聊天第 1～3 名的顏色（淺色底、深色底各一組，色盲也分得出來），「其他」用灰色。
const CHAT_COLORS = [["#CF6340", "#D97757"], ["#257DE0", "#338CED"], ["#00907A", "#00A888"]];
const CHAT_OTHER_COLOR = ["#8E8B82", "#85827B"];

function chatColor(index) {
  const [light, dark] = CHAT_COLORS[index] || CHAT_OTHER_COLOR;
  return Color.dynamic(new Color(light), new Color(dark));
}

// 小工具大小（pt）。Scriptable 不會告訴腳本實際大小，只能用螢幕高度推估；
// 認不得的機型就當成最小的 4.7 吋，寧可留白也不要被裁切。
const WIDGET_SIZES = [
  { minScreen: 926, width: 364, medium: 170, large: 382 },
  { minScreen: 844, width: 338, medium: 158, large: 354 },
  { minScreen: 812, width: 329, medium: 155, large: 345 },
  { minScreen: 0, width: 321, medium: 148, large: 324 }
];

function widgetSize() {
  const smallest = WIDGET_SIZES[WIDGET_SIZES.length - 1];
  try {
    if (!Device.isPhone()) return smallest;
    const screen = Device.screenSize();
    const height = Math.max(screen.width, screen.height);
    return WIDGET_SIZES.find((x) => height >= x.minScreen) || smallest;
  } catch (e) {
    return smallest;
  }
}

// 圖片（圓環、趨勢圖）無法用動態顏色，所以挑深淺底色上都清楚的中間色，
// 不依賴 Device.isUsingDarkAppearance()（它在小工具裡不可靠）。
const IMAGE_COLORS = {
  green: "#34A85A",
  orange: "#F59E0B",
  red: "#E5484D",
  none: "#8E8E93",
  track: "#8E8E93"
};

function levelColor(level) {
  if (level === "red") return PALETTE.red();
  if (level === "orange") return PALETTE.orange();
  if (level === "green") return PALETTE.green();
  return PALETTE.dim();
}

function isDark() {
  try {
    return Device.isUsingDarkAppearance();
  } catch (e) {
    return false;
  }
}

function newContext(width, height) {
  const ctx = new DrawContext();
  ctx.size = new Size(width, height);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  return ctx;
}

// 圓環：底圈用描邊，進度用一串圓點畫出來（兩端自然是圓角）。
function ringImage(o) {
  const size = o.size;
  const line = o.line;
  const ctx = newContext(size, size);
  const c = size / 2;
  const r = c - line / 2 - 1;
  ctx.setStrokeColor(new Color(o.trackHex || IMAGE_COLORS.track, o.trackAlpha ?? 0.25));
  ctx.setLineWidth(line);
  ctx.strokeEllipse(new Rect(c - r, c - r, 2 * r, 2 * r));
  const p = isNum(o.percent) ? Math.max(0, Math.min(100, o.percent)) : 0;
  if (p > 0) {
    ctx.setFillColor(new Color(o.colorHex));
    const sweep = (360 * p) / 100;
    const dot = (deg) => {
      const rad = ((deg - 90) * Math.PI) / 180;
      const x = c + r * Math.cos(rad);
      const y = c + r * Math.sin(rad);
      ctx.fillEllipse(new Rect(x - line / 2, y - line / 2, line, line));
    };
    for (let deg = 0; deg < sweep; deg += 1.5) dot(deg);
    dot(sweep);
  }
  if (o.text) {
    ctx.setTextAlignedCenter();
    ctx.setTextColor(new Color(o.textHex || "#FFFFFF"));
    const textSize = o.textSize || Math.round(size * 0.28);
    ctx.setFont(Font.boldRoundedSystemFont(textSize));
    if (o.sub) {
      ctx.drawTextInRect(o.text, new Rect(0, size * 0.27, size, textSize * 1.25));
      ctx.setTextColor(new Color(o.subHex || o.textHex || "#FFFFFF"));
      ctx.setFont(Font.semiboldSystemFont(Math.round(size * 0.14)));
      ctx.drawTextInRect(o.sub, new Rect(0, size * 0.6, size, size * 0.2));
    } else {
      ctx.drawTextInRect(o.text, new Rect(0, (size - textSize * 1.25) / 2, size, textSize * 1.25));
    }
  }
  return ctx.getImage();
}

// 趨勢折線圖；資料點不足兩個時回傳 null。
function sparkImage(samples, now, spanMs, width, height, colorHex) {
  const from = now - spanMs;
  const pts = cleanSamples(samples)
    .filter((s) => s.t >= from && s.t <= now)
    .sort((a, b) => a.t - b.t);
  if (pts.length < 2) return null;
  const ctx = newContext(width, height);
  const pad = 2;
  const x = (t) => pad + ((width - 2 * pad) * (t - from)) / spanMs;
  const y = (p) => pad + (height - 2 * pad) * (1 - p / 100);

  const guide = new Path();
  guide.move(new Point(0, y(DANGER_PCT)));
  guide.addLine(new Point(width, y(DANGER_PCT)));
  ctx.addPath(guide);
  ctx.setStrokeColor(new Color(IMAGE_COLORS.track, 0.35));
  ctx.setLineWidth(1);
  ctx.strokePath();

  const points = pts.map((s) => new Point(x(s.t), y(s.p)));
  const area = new Path();
  area.move(new Point(points[0].x, height));
  for (const pt of points) area.addLine(pt);
  area.addLine(new Point(points[points.length - 1].x, height));
  area.closeSubpath();
  ctx.addPath(area);
  ctx.setFillColor(new Color(colorHex, 0.18));
  ctx.fillPath();

  const line = new Path();
  line.move(points[0]);
  for (const pt of points.slice(1)) line.addLine(pt);
  ctx.addPath(line);
  ctx.setStrokeColor(new Color(colorHex));
  ctx.setLineWidth(1.5);
  ctx.strokePath();

  const last = points[points.length - 1];
  ctx.setFillColor(new Color(colorHex));
  ctx.fillEllipse(new Rect(last.x - 2.5, last.y - 2.5, 5, 5));
  return ctx.getImage();
}

// 鎖定畫面的進度條（鎖定畫面會統一染色，只看亮度）。
function accessoryBarImage(percent, width, height) {
  const ctx = newContext(width, height);
  const r = height / 2;
  const track = new Path();
  track.addRoundedRect(new Rect(0, 0, width, height), r, r);
  ctx.addPath(track);
  ctx.setFillColor(new Color("#FFFFFF", 0.3));
  ctx.fillPath();
  const p = isNum(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  if (p > 0) {
    const fill = new Path();
    fill.addRoundedRect(new Rect(0, 0, Math.max(height, (width * p) / 100), height), r, r);
    ctx.addPath(fill);
    ctx.setFillColor(new Color("#FFFFFF"));
    ctx.fillPath();
  }
  return ctx.getImage();
}

function symbolImage(name, size) {
  try {
    const sym = SFSymbol.named(name);
    if (!sym) return null;
    sym.applyFont(Font.boldSystemFont(size));
    return sym.image;
  } catch (e) {
    return null;
  }
}

// 太長時預設最多縮到 70%；scale: 1 代表不縮字，直接用「…」截斷（聊天名稱用）。
function addText(stack, text, font, color, opts) {
  const t = stack.addText(String(text));
  t.font = font;
  if (color) t.textColor = color;
  t.lineLimit = (opts && opts.lines) || 1;
  t.minimumScaleFactor = (opts && opts.scale) || 0.7;
  return t;
}

// 用 stack 疊出來的進度條，可以用動態顏色。
function addBar(parent, percent, width, height, color) {
  const track = parent.addStack();
  track.size = new Size(width, height);
  track.cornerRadius = height / 2;
  track.backgroundColor = PALETTE.track();
  track.layoutHorizontally();
  const p = isNum(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  if (p > 0) {
    const fill = track.addStack();
    fill.size = new Size(Math.max(height, Math.round((width * p) / 100)), height);
    fill.cornerRadius = height / 2;
    fill.backgroundColor = color;
  }
  track.addSpacer();
}

// 圓環儀表：圓環是背景圖，中間的百分比是文字（才能跟著深淺色變色）。
function addRing(parent, win, diameter, line, fontSize, caption) {
  const ring = parent.addStack();
  ring.size = new Size(diameter, diameter);
  ring.backgroundImage = ringImage({
    percent: win.percent,
    colorHex: IMAGE_COLORS[win.level] || IMAGE_COLORS.none,
    size: diameter,
    line
  });
  ring.layoutVertically();
  ring.addSpacer();
  const mid = ring.addStack();
  mid.layoutHorizontally();
  mid.addSpacer();
  addText(mid, isNum(win.percent) ? `${win.percent}%` : "--", Font.boldRoundedSystemFont(fontSize),
    levelColor(win.level), { scale: 0.5 });
  mid.addSpacer();
  if (caption) {
    const cap = ring.addStack();
    cap.layoutHorizontally();
    cap.addSpacer();
    addText(cap, caption, Font.mediumSystemFont(Math.max(8, Math.round(fontSize * 0.5))), PALETTE.dim());
    cap.addSpacer();
  }
  ring.addSpacer();
  return ring;
}

// 每日用量長條圖（用 stack 疊出來，深淺色會自動換色）。今天用強調色。
function addDailyBars(parent, daily, colW, barMaxH, showValues) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.bottomAlignContent();
  const scale = Math.max(daily.max, 5);
  const barW = Math.max(6, Math.round(colW * 0.56));
  const centered = (col, build) => {
    const r = col.addStack();
    r.layoutHorizontally();
    r.addSpacer();
    build(r);
    r.addSpacer();
  };
  for (const day of daily.days) {
    const col = row.addStack();
    col.layoutVertically();
    col.size = new Size(colW, 0);
    const h = day.pct ? Math.max(3, Math.round((barMaxH * day.pct) / scale)) : 2;
    // 用固定間距把長條推到底，欄高就不會因為字型行高不同而被裁切
    if (barMaxH > h) col.addSpacer(barMaxH - h);
    if (showValues) {
      centered(col, (r) => addText(r, day.pct === null ? "–" : `${day.pct}`, Font.mediumSystemFont(8),
        day.isToday ? PALETTE.accent() : PALETTE.dim()));
    }
    centered(col, (r) => {
      const bar = r.addStack();
      bar.size = new Size(barW, h);
      bar.cornerRadius = Math.min(3, h / 2);
      bar.backgroundColor = !day.pct ? PALETTE.track() : day.isToday ? PALETTE.accent() : PALETTE.bar();
    });
    col.addSpacer(2);
    centered(col, (r) => addText(r, day.label, day.isToday ? Font.boldSystemFont(9) : Font.systemFont(9),
      day.isToday ? PALETTE.text() : PALETTE.dim()));
  }
  return row;
}

// 每日用量長條圖（圖片版，給鎖定畫面和 App 詳細頁用）。
function dailyBarsImage(daily, width, height, hex, todayHex) {
  const ctx = newContext(width, height);
  const n = daily.days.length;
  const colW = width / n;
  const barW = Math.max(3, colW * 0.6);
  const scale = Math.max(daily.max, 5);
  daily.days.forEach((day, i) => {
    const h = day.pct ? Math.max(2, (height * day.pct) / scale) : 1.5;
    const path = new Path();
    const r = Math.min(2.5, h / 2);
    path.addRoundedRect(new Rect(i * colW + (colW - barW) / 2, height - h, barW, h), r, r);
    ctx.addPath(path);
    ctx.setFillColor(day.isToday && day.pct ? new Color(todayHex) : new Color(hex, day.pct ? 0.55 : 0.3));
    ctx.fillPath();
  });
  return ctx.getImage();
}

function addHeader(parent, title, rightText, rightColor) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  const sym = symbolImage("sparkle", 11);
  if (sym) {
    const img = row.addImage(sym);
    img.imageSize = new Size(11, 11);
    img.tintColor = PALETTE.accent();
    row.addSpacer(4);
  }
  addText(row, title, Font.boldSystemFont(12), PALETTE.accent());
  row.addSpacer();
  if (rightText) addText(row, rightText, Font.semiboldSystemFont(10), rightColor || PALETTE.dim());
  return row;
}

function statusColor(view) {
  return view.stale ? PALETTE.orange() : PALETTE.dim();
}

function pickWindows(view, primaryKey) {
  const primary = view[primaryKey] || view.fiveHour || view.sevenDay;
  const secondary = primary === view.fiveHour ? view.sevenDay : view.fiveHour;
  return { primary, secondary };
}

function buildErrorWidget(widget, error, family) {
  const info = errorInfo(error ? error.kind : "http");
  if (family === "accessoryInline") {
    widget.addText(`Claude：${info.short}`);
    return widget;
  }
  if (family === "accessoryCircular" || family === "accessoryRectangular") {
    widget.addAccessoryWidgetBackground = family === "accessoryCircular";
    addText(widget, "Claude", Font.boldSystemFont(12));
    addText(widget, family === "accessoryCircular" ? info.short : info.title, Font.systemFont(12));
    if (family === "accessoryRectangular") addText(widget, info.hint, Font.systemFont(11));
    return widget;
  }
  widget.backgroundColor = PALETTE.bg();
  widget.setPadding(12, 14, 12, 14);
  addHeader(widget, "Claude 用量");
  widget.addSpacer(8);
  addText(widget, info.title, Font.semiboldSystemFont(15), PALETTE.text(), { lines: 2 });
  widget.addSpacer(2);
  addText(widget, info.hint, Font.systemFont(12), PALETTE.dim(), { lines: 2 });
  widget.addSpacer();
  return widget;
}

// 主畫面・小（寬度以最小的 148pt 設計，避免小螢幕被裁切）
function buildSmall(widget, view, primaryKey, now) {
  widget.backgroundColor = PALETTE.bg();
  widget.setPadding(12, 12, 10, 12);
  const { primary, secondary } = pickWindows(view, primaryKey);
  addHeader(widget, "Claude", primary.label);
  widget.addSpacer(6);

  const row = widget.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  addRing(row, primary, 54, 6, 15);
  row.addSpacer(8);
  const side = row.addStack();
  side.layoutVertically();
  if (secondary) {
    addText(side, secondary.label, Font.semiboldSystemFont(10), PALETTE.dim());
    addText(side, `${secondary.percent}%`, Font.boldRoundedSystemFont(16), levelColor(secondary.level));
    side.addSpacer(3);
    addBar(side, secondary.percent, 44, 4, levelColor(secondary.level));
  }
  row.addSpacer();

  widget.addSpacer(6);
  addText(widget, primary.resetLabel, Font.semiboldSystemFont(11), PALETTE.text());
  if (primary.predictionShort) {
    addText(widget, primary.predictionShort, Font.mediumSystemFont(10), levelColor(primary.level));
  }
  widget.addSpacer();
  addText(widget, statusLine(view, now), Font.systemFont(9), statusColor(view));
}

// 圓環、大數字旁邊已經有重置時間，用完時就不用再寫一次幾點恢復。
function predictionNote(win) {
  return win.prediction.kind === "full" ? "已用完" : win.predictionShort;
}

// 預估文字的顏色：會提早用完是橙色（用量已經紅了就紅色），用不完是綠色。
function predictionColor(win) {
  if (win.prediction.kind === "never") return PALETTE.green();
  return win.prediction.kind === "full" || win.level === "red" ? PALETTE.red() : PALETTE.orange();
}

// 使用量額度；沒開的話改顯示今天用了多少與本週節奏。
function sideNote(view) {
  if (view.extraText) {
    return { text: `使用量額度 ${view.extraText}`, color: levelColor(view.extraLevel) };
  }
  const pace = view.sevenDay && view.sevenDay.pace;
  const parts = [fmtToday(view.daily), pace ? `節奏${pace.label}` : ""].filter(Boolean);
  if (!parts.length) return null;
  return { text: parts.join("・"), color: pace ? levelColor(pace.level) : PALETTE.dim() };
}

// 圓環＋三行字：名稱與另一種重置時間、重置、預估（樣式 A 用）。
// 5 小時第一行是時刻、第二行是倒數；每週反過來，跟其他尺寸一樣以時刻為主。
function addRingInfo(parent, win, name, diameter) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  if (!win) {
    addText(row, `${name}：無資料`, Font.systemFont(11), PALETTE.dim());
    return;
  }
  addRing(row, win, diameter, 5, 13);
  row.addSpacer(6);
  const info = row.addStack();
  info.layoutVertically();
  addText(info, win.resetHint ? `${win.label}・${win.resetHint}` : win.label, Font.semiboldSystemFont(10), PALETTE.dim());
  addText(info, win.resetLabelShort, Font.semiboldSystemFont(10), PALETTE.text());
  if (win.predictionShort) {
    addText(info, predictionNote(win), Font.mediumSystemFont(10), predictionColor(win));
  }
}

// 要列出來的聊天：前 3 名；不到 3 名時把「其他」也列成一條，其餘情況「其他」另外寫在旁邊。
function chatRows(chats) {
  const rows = chats.rows.map((r, i) => ({ ...r, color: chatColor(i) }));
  const listOther = chats.other && rows.length < CHAT_TOP;
  if (listOther) rows.push({ ...chats.other, color: chatColor(-1), scale: 0.7 });
  return { rows, leftover: chats.other && !listOther ? chats.other : null };
}

// 固定寬度的橫向格子。名稱和百分比各放一格，名稱再長也擠不到百分比。
function addCell(parent, width) {
  const cell = parent.addStack();
  cell.size = new Size(width, 0);
  cell.layoutHorizontally();
  return cell;
}

// 聊天排行：名稱＋「約 +4%」一行，細長條一行。長條以最多的那一條為滿格。
function addChatRows(parent, rows, width, gap) {
  const pctW = 46;
  const max = Math.max(...rows.map((r) => r.pct));
  rows.forEach((r, i) => {
    if (i > 0) parent.addSpacer(gap);
    const line = addCell(parent, width);
    const name = addCell(line, width - pctW);
    addText(name, r.label, Font.mediumSystemFont(10), PALETTE.text(), { scale: r.scale || 1 });
    name.addSpacer();
    const pct = addCell(line, pctW);
    pct.addSpacer();
    addText(pct, r.text, Font.semiboldRoundedSystemFont(10), PALETTE.text());
    parent.addSpacer(2);
    addBar(parent, (r.pct / max) * 100, width, 4, r.color);
  });
}

// 一條彩色比例條（樣式 B）。用 stack 疊，深淺色會自動換色；每段至少 4pt 才看得到。
function addRatioBar(parent, items, width, height) {
  const gap = 2;
  const minW = 4;
  const total = items.reduce((sum, r) => sum + r.pct, 0);
  const free = width - gap * (items.length - 1) - minW * items.length;
  const bar = parent.addStack();
  bar.size = new Size(width, height);
  bar.cornerRadius = height / 2;
  bar.layoutHorizontally();
  let used = 0;
  items.forEach((r, i) => {
    if (i > 0) bar.addSpacer(gap);
    const last = i === items.length - 1;
    const w = last ? free - used : Math.round((free * r.pct) / total);
    used += w;
    const seg = bar.addStack();
    seg.size = new Size(minW + w, height);
    seg.backgroundColor = r.color;
  });
}

// 比例條的圖例：一格一個聊天，上面是名字、下面是「約 +4%」（排成一行字的話，小螢幕名字只剩兩個字）。
function addLegend(parent, items, width) {
  const gap = 8;
  const dotW = 10;
  const chats = items.filter((r) => !r.other).length;
  // 只有「其他」時用整條寬度，不然固定留 46pt 給它，剩下的平分給聊天。
  const otherW = chats ? 46 : width;
  const free = width - gap * (items.length - 1) - (chats < items.length ? otherW : 0);
  const chatW = chats ? Math.min(110, Math.floor(free / chats)) : 0;
  const row = parent.addStack();
  row.layoutHorizontally();
  items.forEach((r, i) => {
    if (i > 0) row.addSpacer(gap);
    const cellW = r.other ? otherW : chatW;
    const cell = row.addStack();
    cell.layoutVertically();
    const top = addCell(cell, cellW);
    top.centerAlignContent();
    const dot = top.addStack();
    dot.size = new Size(7, 7);
    dot.cornerRadius = 3.5;
    dot.backgroundColor = r.color;
    top.addSpacer(dotW - 7);
    const name = addCell(top, cellW - dotW);
    addText(name, r.label, Font.mediumSystemFont(9), PALETTE.text(), { scale: 1 });
    name.addSpacer();
    const bottom = addCell(cell, cellW);
    bottom.addSpacer(dotW);
    addText(bottom, r.text, Font.semiboldRoundedSystemFont(9), PALETTE.dim());
    bottom.addSpacer();
  });
}

// 大數字（樣式 B 與大尺寸）：名稱＋重置時間、百分比、預估
function addBigNumber(parent, win, name, size) {
  const col = parent.addStack();
  col.layoutVertically();
  const head = col.addStack();
  head.layoutHorizontally();
  addText(head, name, Font.semiboldSystemFont(10), PALETTE.text());
  if (win) {
    head.addSpacer(5);
    addText(head, win.resetLabelShort, Font.mediumSystemFont(10), PALETTE.dim());
  }
  addText(col, win ? `${win.percent}%` : "--", Font.boldRoundedSystemFont(size),
    win ? levelColor(win.level) : PALETTE.dim());
  if (win && win.predictionShort) {
    addText(col, predictionNote(win), Font.semiboldSystemFont(10), predictionColor(win));
  }
}

function addBigNumbers(parent, view, size, gap) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.topAlignContent();
  addBigNumber(row, view.fiveHour, "5 小時", size);
  row.addSpacer(gap);
  addBigNumber(row, view.sevenDay, "每週", size);
  row.addSpacer();
  return row;
}

function addTrend(parent, view, now, width, height) {
  const level = view.fiveHour ? view.fiveHour.level : "none";
  const image = sparkImage(view.samples5h, now, FIVE_HOURS, width, height, IMAGE_COLORS[level]);
  if (image) {
    parent.addImage(image).imageSize = new Size(width, height);
  } else {
    addText(parent, "累積資料中…（每次更新會記錄一筆）", Font.systemFont(10), PALETTE.dim());
  }
}

function mediumFrame(widget, view, now) {
  widget.backgroundColor = PALETTE.bg();
  widget.setPadding(10, 14, 10, 14);
  addHeader(widget, "Claude 用量", statusLine(view, now), statusColor(view));
}

// 主畫面・中（預設，樣式 A）：左邊兩個圓環，右邊今天前 3 名聊天的細長條，最下面一行小字
function buildMedium(widget, view, now) {
  const size = widgetSize();
  const width = size.width - 28;
  const rightW = Math.round(width * 0.48);
  mediumFrame(widget, view, now);
  widget.addSpacer(5);

  const body = widget.addStack();
  body.layoutHorizontally();
  body.topAlignContent();
  const left = body.addStack();
  left.size = new Size(width - rightW - 10, 0);
  left.layoutHorizontally();
  const rings = left.addStack();
  rings.layoutVertically();
  const diameter = size.medium >= 155 ? 44 : 40;
  addRingInfo(rings, view.fiveHour, "5 小時", diameter);
  rings.addSpacer(5);
  addRingInfo(rings, view.sevenDay, "每週", diameter);
  left.addSpacer();
  body.addSpacer(10);

  const right = body.addStack();
  right.layoutVertically();
  const { rows, leftover } = chatRows(view.chats);
  if (rows.length) {
    addText(right, CHAT_TITLE, Font.semiboldSystemFont(9), PALETTE.dim());
    right.addSpacer(3);
    addChatRows(right, rows, rightW, size.medium >= 155 ? 6 : 4);
  } else {
    addText(right, "近 5 小時趨勢", Font.semiboldSystemFont(9), PALETTE.dim());
    right.addSpacer(3);
    addTrend(right, view, now, rightW, 36);
    if (view.chatEnabled) {
      right.addSpacer(5);
      addText(right, "今天還沒有聊天用量紀錄", Font.systemFont(9), PALETTE.dim());
    }
  }

  widget.addSpacer();
  const foot = widget.addStack();
  foot.layoutHorizontally();
  if (leftover) addText(foot, `${leftover.label} ${leftover.text}`, Font.mediumSystemFont(9), PALETTE.dim());
  foot.addSpacer();
  const note = sideNote(view);
  if (note) addText(foot, note.text, Font.mediumSystemFont(9), note.color);
}

// 主畫面・中（參數 B）：兩個大數字，下面一條比例條合併前 3 名和「其他」，再一行圖例
function buildMediumB(widget, view, now) {
  const size = widgetSize();
  const width = size.width - 28;
  mediumFrame(widget, view, now);
  widget.addSpacer(3);
  addBigNumbers(widget, view, size.medium >= 158 ? 30 : 26, 22);
  widget.addSpacer();

  const { rows, other } = view.chats;
  const items = rows.map((r, i) => ({ ...r, color: chatColor(i) }));
  if (other) items.push({ ...other, label: rows.length ? "其他" : other.label, other: true, color: chatColor(-1) });
  if (items.length) {
    addText(widget, CHAT_TITLE, Font.semiboldSystemFont(9), PALETTE.dim());
    widget.addSpacer(2);
    addRatioBar(widget, items, width, 8);
    widget.addSpacer(3);
    addLegend(widget, items, width);
    return;
  }
  if (view.chatEnabled) {
    addText(widget, "今天還沒有聊天用量紀錄", Font.systemFont(10), PALETTE.dim());
    widget.addSpacer(3);
  }
  const note = sideNote(view);
  if (note) addText(widget, note.text, Font.mediumSystemFont(10), note.color);
}

function whereFooterText(view) {
  const cats = view.models.filter((m) => m.percent > 0).slice(0, 3);
  if (cats.length) return cats.map((m) => `${m.label} ${m.percent}%`).join("・");
  if (view.daily.periodsText) return `時段　${view.daily.periodsText}`;
  return "累積資料中…（每次更新會記錄一筆）";
}

// 主畫面・小（參數「明細」）：今天用了多少＋近 7 天長條
function buildSmallWhere(widget, view, now) {
  const d = view.daily;
  widget.backgroundColor = PALETTE.bg();
  widget.setPadding(12, 12, 10, 12);
  addHeader(widget, "Claude", "今天");
  widget.addSpacer(4);
  addText(widget, isNum(d.today) ? `+${d.today}%` : "--", Font.boldRoundedSystemFont(24), PALETTE.accent());
  addText(widget, "佔每週額度", Font.mediumSystemFont(10), PALETTE.dim());
  widget.addSpacer(4);
  addDailyBars(widget, d, 16, 24, false);
  widget.addSpacer();
  addText(widget, statusLine(view, now), Font.systemFont(9), statusColor(view));
}

// 主畫面・中（參數「明細」）：近 7 天每日用量、今天、日均、時段或分類
function buildMediumWhere(widget, view, now) {
  const d = view.daily;
  widget.backgroundColor = PALETTE.bg();
  widget.setPadding(12, 14, 12, 14);
  addHeader(widget, "Claude 用量去向", statusLine(view, now), statusColor(view));
  widget.addSpacer(6);

  const row = widget.addStack();
  row.layoutHorizontally();
  row.bottomAlignContent();
  addDailyBars(row, d, 21, 38, true);
  row.addSpacer(12);
  const side = row.addStack();
  side.layoutVertically();
  addText(side, "今天用掉每週額度", Font.semiboldSystemFont(10), PALETTE.dim());
  addText(side, isNum(d.today) ? `+${d.today}%` : "--", Font.boldRoundedSystemFont(22), PALETTE.accent());
  if (isNum(d.avg)) {
    addText(side, `近 7 天 +${d.total}%・日均 ${d.avg}%`, Font.mediumSystemFont(10), PALETTE.text());
  }
  if (view.sevenDay) {
    addText(side, `每週 ${view.sevenDay.percent}%・${view.sevenDay.resetLabelShort}`, Font.mediumSystemFont(10),
      levelColor(view.sevenDay.level));
  }
  row.addSpacer();

  widget.addSpacer();
  addText(widget, whereFooterText(view), Font.mediumSystemFont(10), PALETTE.dim());
}

// 主畫面・大：B 的大數字、近 5 小時趨勢、A 的聊天長條、近 7 天每日用量、使用量額度。
// 以 4.7 吋（321×324）排滿，螢幕較大時把多出來的高度分給圖表和間距。
function buildLarge(widget, view, now) {
  const size = widgetSize();
  const width = size.width - 32;
  const { rows, leftover } = chatRows(view.chats);
  // 聊天長條不滿三條時空出來的高度，平分給趨勢圖和每日長條
  const unused = rows.length ? (CHAT_TOP - rows.length) * 23 : view.chatEnabled ? 36 : 70;
  const spare = size.large - 324;
  const gap = 7 + Math.floor(spare * 0.1);
  const title = (parent, text) => addText(parent, text, Font.semiboldSystemFont(10), PALETTE.dim());
  const titleRow = (left, right, color) => {
    const row = widget.addStack();
    row.size = new Size(width, 0);
    row.layoutHorizontally();
    title(row, left);
    row.addSpacer();
    if (right) addText(row, right, Font.semiboldSystemFont(10), color);
  };

  widget.backgroundColor = PALETTE.bg();
  widget.setPadding(12, 16, 12, 16);
  addHeader(widget, "Claude 用量", statusLine(view, now), statusColor(view));
  widget.addSpacer(gap);

  const row = addBigNumbers(widget, view, 28, 16);
  const pace = view.sevenDay && view.sevenDay.pace;
  if (pace) {
    const col = row.addStack();
    col.layoutVertically();
    title(col, "本週");
    addText(col, `節奏${pace.label}`, Font.semiboldSystemFont(11), levelColor(pace.level));
  }

  widget.addSpacer(gap);
  title(widget, "近 5 小時趨勢");
  widget.addSpacer(2);
  addTrend(widget, view, now, width, 22 + Math.round(spare * 0.3 + unused / 2));

  if (rows.length) {
    widget.addSpacer(gap);
    titleRow(CHAT_TITLE, leftover ? `其他 ${leftover.text}` : "", PALETTE.dim());
    widget.addSpacer(3);
    addChatRows(widget, rows, width, 4);
  } else if (view.chatEnabled) {
    widget.addSpacer(gap);
    title(widget, CHAT_TITLE);
    addText(widget, "今天還沒有紀錄，每週用量上漲後才會出現", Font.systemFont(10), PALETTE.dim());
  }

  const d = view.daily;
  widget.addSpacer(gap);
  titleRow("每日用量（佔每週額度）",
    [fmtToday(d), isNum(d.avg) ? `日均 ${d.avg}%` : ""].filter(Boolean).join("・"), PALETTE.accent());
  widget.addSpacer(2);
  addDailyBars(widget, d, Math.floor(width / 7), 18 + Math.round(spare * 0.25 + unused / 2), true);
  if (d.periodsText && !rows.length) {
    widget.addSpacer(3);
    addText(widget, `時段　${d.periodsText}`, Font.mediumSystemFont(10), PALETTE.dim());
  }

  widget.addSpacer(5);
  const extra = widget.addStack();
  extra.size = new Size(width, 0);
  extra.layoutHorizontally();
  extra.centerAlignContent();
  title(extra, "使用量額度");
  if (view.extraText) {
    const hasPct = isNum(view.extra.percent);
    if (hasPct) {
      extra.addSpacer(8);
      addBar(extra, view.extra.percent, 60, 4, levelColor(view.extraLevel));
    }
    extra.addSpacer();
    addText(extra, `${view.extraText}${hasPct ? `（${view.extra.percent}%）` : ""}`, Font.mediumSystemFont(10),
      levelColor(view.extraLevel));
  } else {
    extra.addSpacer();
    addText(extra, "未開啟", Font.mediumSystemFont(10), PALETTE.dim());
  }
  widget.addSpacer();
}

function buildCircular(widget, view, primaryKey) {
  widget.addAccessoryWidgetBackground = true;
  const { primary } = pickWindows(view, primaryKey);
  const label = primary === view.sevenDay ? "週" : "5h";
  const img = widget.addImage(ringImage({
    percent: primary.percent,
    colorHex: "#FFFFFF",
    trackHex: "#FFFFFF",
    trackAlpha: 0.3,
    size: 120,
    line: 12,
    text: isNum(primary.percent) ? `${primary.percent}` : "--",
    sub: label,
    textSize: 34
  }));
  img.imageSize = new Size(60, 60);
  img.centerAlignImage();
}

function buildRectangular(widget, view, primaryKey, now) {
  const { primary, secondary } = pickWindows(view, primaryKey);
  addText(widget, `Claude ${primary.label} ${primary.percent}%`, Font.boldSystemFont(13));
  widget.addSpacer(2);
  const bar = widget.addImage(accessoryBarImage(primary.percent, 140, 5));
  bar.imageSize = new Size(140, 5);
  widget.addSpacer(2);
  const reset = primary.resetLabelShort;
  addText(widget, primary.predictionShort ? `${reset}・${primary.predictionShort}` : reset, Font.systemFont(11));
  if (view.stale) {
    addText(widget, statusLine(view, now), Font.systemFont(10));
  } else if (secondary) {
    addText(widget, `${secondary.label} ${secondary.percent}%`, Font.systemFont(11));
  }
}

function buildInline(widget, view, primaryKey) {
  const { primary } = pickWindows(view, primaryKey);
  const tag = primary === view.sevenDay ? "週" : "5h";
  const tail = primary === view.sevenDay && primary.resetWhen ? `${primary.resetWhen}重置` : primary.countdownShort;
  widget.addText(`Claude ${tag} ${primary.percent}%・${tail}${view.stale ? "・離線" : ""}`);
}

function buildRectangularWhere(widget, view) {
  const d = view.daily;
  addText(widget, `Claude ${fmtToday(d) || "今天 --"}`, Font.boldSystemFont(13));
  widget.addSpacer(2);
  const img = widget.addImage(dailyBarsImage(d, 140, 18, "#FFFFFF", "#FFFFFF"));
  img.imageSize = new Size(140, 18);
  widget.addSpacer(2);
  const week = view.sevenDay ? `・每週 ${view.sevenDay.percent}%` : "";
  addText(widget, `近 7 天 +${d.total}%${week}${view.stale ? "・離線" : ""}`, Font.systemFont(11));
}

function buildInlineWhere(widget, view) {
  const week = view.sevenDay ? `・週 ${view.sevenDay.percent}%` : "";
  widget.addText(`Claude ${fmtToday(view.daily) || "今天 --"}${week}${view.stale ? "・離線" : ""}`);
}

function newWidget(now, usage, error) {
  const widget = new ListWidget();
  widget.refreshAfterDate = new Date(nextRefreshAt(usage, now, error));
  // 點小工具一律執行這個腳本（打開詳細頁），不必另外設定「When Interacting」。
  try {
    widget.url = URLScheme.forRunningScript();
  } catch (e) {
    // 取不到就用小工具本身的設定
  }
  return widget;
}

function buildWidget(view, family, param, now, usage) {
  const widget = newWidget(now, usage, view.error);
  const primaryKey = parseParam(param) === "7d" ? "sevenDay" : "fiveHour";
  const where = parseMode(param) === "where";
  if (!view.hasData) {
    return buildErrorWidget(widget, view.error || new UsageError("loading"), family);
  }
  switch (family) {
    case "accessoryCircular":
      buildCircular(widget, view, primaryKey);
      break;
    case "accessoryRectangular":
      if (where) buildRectangularWhere(widget, view);
      else buildRectangular(widget, view, primaryKey, now);
      break;
    case "accessoryInline":
      if (where) buildInlineWhere(widget, view);
      else buildInline(widget, view, primaryKey);
      break;
    case "small":
      if (where) buildSmallWhere(widget, view, now);
      else buildSmall(widget, view, primaryKey, now);
      break;
    case "large":
    case "extraLarge":
      buildLarge(widget, view, now);
      break;
    default:
      if (where) buildMediumWhere(widget, view, now);
      else if (parseStyle(param) === "b") buildMediumB(widget, view, now);
      else buildMedium(widget, view, now);
  }
  return widget;
}

// ---------------------------------------------------------------------------
// App 內畫面

async function showAlert(title, message, actions) {
  const a = new Alert();
  a.title = title;
  a.message = message || "";
  for (const act of actions || ["好"]) a.addAction(act);
  return await a.present();
}

async function previewWidget(state, error, settings) {
  const options = [
    ["主畫面・小", "small", "presentSmall"],
    ["主畫面・中", "medium", "presentMedium"],
    ["主畫面・大", "large", "presentLarge"],
    ["主畫面・中（參數「B」）", "medium", "presentMedium", "B"],
    ["鎖定畫面・圓環", "accessoryCircular", "presentAccessoryCircular"],
    ["鎖定畫面・長條", "accessoryRectangular", "presentAccessoryRectangular"],
    ["鎖定畫面・單行", "accessoryInline", "presentAccessoryInline"],
    ["用量去向・中（參數「明細」）", "medium", "presentMedium", "明細"],
    ["用量去向・小（參數「明細」）", "small", "presentSmall", "明細"],
    ["用量去向・鎖定畫面長條", "accessoryRectangular", "presentAccessoryRectangular", "明細"]
  ];
  const a = new Alert();
  a.title = "預覽哪一種？";
  for (const [label] of options) a.addAction(label);
  a.addCancelAction("取消");
  const idx = await a.present();
  if (idx < 0 || idx >= options.length) return;
  const now = Date.now();
  const [, family, method, param] = options[idx];
  const view = buildView(state, now, error, settings);
  const widget = buildWidget(view, family, param || args.widgetParameter, now, state.usage);
  if (typeof widget[method] === "function") await widget[method]();
}

async function setupWizard() {
  for (;;) {
    const intro = new Alert();
    intro.title = "Claude 用量小工具設定";
    intro.message =
      "需要你 claude.ai 的 sessionKey（登入 cookie）。\n\n" +
      "1. 用電腦瀏覽器登入 claude.ai\n" +
      "2. 開發者工具 → Application（應用程式）→ Cookies → https://claude.ai\n" +
      "3. 複製 sessionKey 的值（sk-ant-sid… 開頭）\n\n" +
      "⚠️ sessionKey 等於你的帳號鑰匙，只會存在這支手機的 Keychain，請勿外流。";
    intro.addAction("我已複製，開始貼上");
    intro.addAction("先看示範畫面");
    intro.addCancelAction("取消");
    const choice = await intro.present();
    if (choice === -1) return false;
    if (choice === 1) {
      await previewWidget(demoState(Date.now()), null);
      continue;
    }
    break;
  }

  let prefill = "";
  try {
    const k = normalizeSessionKey(Pasteboard.paste());
    if (k && looksLikeSessionKey(k)) prefill = k;
  } catch (e) {
    // 讀不到剪貼簿就不預填
  }

  for (;;) {
    const a = new Alert();
    a.title = "貼上 sessionKey";
    a.message = "可直接貼上整段 Cookie，程式會自動擷取 sessionKey。";
    a.addSecureTextField("sk-ant-sid01-…", prefill);
    a.addAction("驗證並儲存");
    a.addCancelAction("取消");
    if ((await a.present()) === -1) return false;
    prefill = "";
    const key = normalizeSessionKey(a.textFieldValue(0));
    if (!key) {
      await showAlert("格式不正確", "看起來不像 sessionKey，請確認複製的是 sessionKey 這個 cookie 的值。", ["重新輸入"]);
      continue;
    }
    if (!looksLikeSessionKey(key)) {
      const idx = await showAlert(
        "確定是 sessionKey 嗎？",
        "一般 sessionKey 以 sk-ant-sid 開頭，你貼上的不是。仍要試試看嗎？",
        ["仍要驗證", "重新輸入"]
      );
      if (idx !== 0) continue;
    }
    try {
      const org = await resolveOrganization(key);
      Keychain.set(KEY_SESSION, key);
      Keychain.set(KEY_ORG, org.id);
      const state = loadState();
      state.orgName = org.name;
      saveState(state);
      await showAlert(
        "設定完成 ✅",
        `已找到組織「${org.name || org.id}」。\n接著到主畫面或鎖定畫面加入 Scriptable 小工具，並選擇這個腳本。`
      );
      return true;
    } catch (e) {
      const info = errorInfo(e && e.kind);
      const idx = await showAlert(`驗證失敗：${info.title}`, `${info.hint}\n（${(e && e.message) || "未知錯誤"}）`, ["重新輸入", "取消"]);
      if (idx !== 0) return false;
    }
  }
}

function resetChoiceLabel(v) {
  if (v === 0) return "關閉";
  if (v === 1) return "有使用就提醒";
  return `用量 ≥ ${v}% 才提醒`;
}

function nextChoice(list, current) {
  const i = list.indexOf(current);
  return list[(i + 1) % list.length];
}

async function settingsMenu(settings) {
  const s = cleanSettings(settings);
  for (;;) {
    const a = new Alert();
    a.title = "設定";
    a.message = "點選項目可以切換；設定只存在這支手機。\n" +
      "「估算各聊天用量」會在每週用量上漲時多抓一次聊天清單，關掉會清除已記錄的聊天名稱。";
    a.addAction(`重置提醒：${resetChoiceLabel(s.resetMinPct)}`);
    a.addAction(`高用量提醒：${s.alertPct ? `${s.alertPct}%` : "關閉"}`);
    a.addAction(`每週用量也提醒：${s.notifyWeekly ? "開" : "關"}`);
    a.addAction(`登入失效提醒：${s.notifyAuth ? "開" : "關"}`);
    a.addAction(`用太快提早提醒：${s.notifyPace ? "開" : "關"}`);
    a.addAction(`估算各聊天用量：${s.chatBreakdown ? "開" : "關"}`);
    a.addCancelAction("完成");
    const idx = await a.present();
    if (idx === 0) s.resetMinPct = nextChoice(RESET_CHOICES, s.resetMinPct);
    else if (idx === 1) s.alertPct = nextChoice(ALERT_CHOICES, s.alertPct);
    else if (idx === 2) s.notifyWeekly = !s.notifyWeekly;
    else if (idx === 3) s.notifyAuth = !s.notifyAuth;
    else if (idx === 4) s.notifyPace = !s.notifyPace;
    else if (idx === 5) s.chatBreakdown = !s.chatBreakdown;
    else break;
    saveSettings(s);
  }
  return s;
}

function detailRows(table, view, settings, now, handlers) {
  table.removeAllRows();
  const dark = isDark();
  const textHex = dark ? "#F5F4EF" : "#1F1E1D";
  const dimHex = dark ? "#A3A29C" : "#6B6A64";

  const header = new UITableRow();
  header.isHeader = true;
  header.height = 60;
  const h = header.addText("Claude 用量", view.orgName ? `組織：${view.orgName}` : "Claude Pro");
  h.titleFont = Font.boldSystemFont(22);
  table.addRow(header);

  if (view.hasData) {
    const hero = new UITableRow();
    hero.height = 130;
    for (const win of [view.fiveHour, view.sevenDay]) {
      if (!win) continue;
      const cell = hero.addImage(ringImage({
        percent: win.percent,
        colorHex: IMAGE_COLORS[win.level] || IMAGE_COLORS.none,
        size: 120,
        line: 11,
        text: `${win.percent}%`,
        sub: win.label,
        textHex,
        subHex: dimHex,
        textSize: 28
      }));
      cell.centerAligned();
    }
    table.addRow(hero);
  }

  if (view.error) {
    const info = errorInfo(view.error.kind);
    const r = new UITableRow();
    r.height = 64;
    const c = r.addText(`⚠️ ${info.title}`, view.stale ? `${info.hint}，目前顯示上次成功的資料` : info.hint);
    c.titleColor = PALETTE.red();
    table.addRow(r);
  }

  const addInfo = (title, subtitle, color, height) => {
    const r = new UITableRow();
    r.height = height || 64;
    const c = r.addText(title, subtitle);
    c.subtitleFont = Font.systemFont(13);
    if (color) c.titleColor = color;
    table.addRow(r);
  };

  if (view.fiveHour) {
    const w = view.fiveHour;
    const pace = w.pace ? `\n用量節奏：${w.pace.text}` : "";
    addInfo(
      `5 小時用量：${w.percent}%`,
      `${w.countdown}${w.resetWhen ? `（${w.resetWhen}）` : ""}\n${w.predictionText}${pace}`,
      levelColor(w.level),
      w.pace ? 84 : 64
    );
  }
  const spark5 = sparkImage(view.samples5h, now, FIVE_HOURS, 300, 60,
    IMAGE_COLORS[view.fiveHour ? view.fiveHour.level : "none"]);
  if (spark5) {
    const r = new UITableRow();
    r.height = 80;
    const t = r.addText("近 5 小時", "趨勢");
    t.widthWeight = 25;
    const img = r.addImage(spark5);
    img.widthWeight = 75;
    table.addRow(r);
  }
  if (view.sevenDay) {
    const w = view.sevenDay;
    const pace = w.pace ? `\n用量節奏：${w.pace.text}` : "";
    addInfo(
      `每週用量：${w.percent}%`,
      `${w.resetWhen ? `${w.resetWhen} 重置（${w.countdown}）` : w.countdown}\n${w.predictionText}${pace}`,
      levelColor(w.level),
      w.pace ? 84 : 64
    );
  }
  if (view.extra && view.extra.enabled) {
    const pct = isNum(view.extra.percent) ? `（${view.extra.percent}%）` : "";
    addInfo(`使用量額度：${view.extraText}${pct}`, "已花 / 每月上限", levelColor(view.extraLevel));
  } else if (view.extra && !view.extra.enabled) {
    addInfo("使用量額度：未開啟", "可在 claude.ai 設定中開啟");
  }
  addInfo(
    view.updatedText,
    view.fetchedAt ? `資料時間 ${fmtWhen(view.fetchedAt, now)}（台灣時間）` : "尚無成功的資料"
  );

  if (view.hasData) {
    const d = view.daily;
    const where = new UITableRow();
    where.isHeader = true;
    where.addText("用量花在哪");
    table.addRow(where);
    if (view.chatEnabled) {
      const lines = view.chats.ranked.slice(0, 8).map((r) => `${r.text}　${r.label}`);
      const listed = view.chats.ranked.slice(0, 8).reduce((sum, r) => sum + r.pct, 0);
      const rest = view.chats.total - listed;
      if (rest >= 0.05) lines.push(`${fmtShare(rest)}　${CHAT_OTHER_LABEL}`);
      addInfo(
        "今天各聊天吃掉的週額度（估計）",
        lines.length ? lines.join("\n") : "今天還沒有紀錄，每週用量上漲後才會出現",
        null,
        46 + 18 * Math.max(1, lines.length)
      );
    }
    if (d.hasData) {
      const busiest = d.busiest ? `\n最多的一天：${d.busiest.isToday ? "今天" : `週${d.busiest.label}`} +${d.busiest.pct}%` : "";
      addInfo(
        `今天用掉每週額度：+${isNum(d.today) ? d.today : 0}%`,
        `近 7 天共 +${d.total}%，平均每天 ${isNum(d.avg) ? d.avg : 0}%${busiest}`,
        PALETTE.accent(),
        74
      );
      const chart = new UITableRow();
      chart.height = 80;
      const t = chart.addText("每日", "近 7 天");
      t.widthWeight = 25;
      const img = chart.addImage(dailyBarsImage(d, 300, 60, IMAGE_COLORS.track, "#D97757"));
      img.widthWeight = 75;
      table.addRow(chart);
      addInfo(
        "每日明細",
        d.days.map((x) => `${x.isToday ? "今天" : x.label} ${x.pct === null ? "–" : `${x.pct}%`}`).join("・"),
        null,
        74
      );
      if (d.periodsText) addInfo("時段分布", d.periodsText, null, 60);
    } else {
      addInfo("累積資料中…", "小工具每次更新會記錄一筆，過一陣子就能看到每天用了多少");
    }
    for (const m of view.models) {
      addInfo(`${m.label}：${m.percent}%`, m.resetWhen ? `${m.resetWhen} 重置` : "", levelColor(m.level), 54);
    }
    if (view.fields.length) {
      addInfo(
        "claude.ai 提供的欄位",
        `${view.fields.join("、")}\n小工具只能顯示 claude.ai 有提供的分類`,
        null,
        104
      );
    }
  }

  const section = new UITableRow();
  section.isHeader = true;
  section.addText("操作");
  table.addRow(section);

  const action = (title, fn, color) => {
    const r = new UITableRow();
    r.height = 50;
    const c = r.addText(title);
    c.titleColor = color || PALETTE.accent();
    r.dismissOnSelect = false;
    r.onSelect = () => {
      Promise.resolve()
        .then(fn)
        .catch((e) => showAlert(errorInfo("unexpected").title, String((e && e.message) || e)));
    };
    table.addRow(r);
  };
  action("🔄 立即更新", handlers.refresh);
  action("🌐 打開 claude.ai 用量頁", handlers.openPage);
  action("👀 預覽小工具", handlers.preview);
  action("📋 複製欄位結構（回報用）", handlers.copyShape);
  action(`⚙️ 設定：通知、聊天估算（高用量 ${settings.alertPct ? `${settings.alertPct}%` : "關"}）`, handlers.settings);
  action("🔑 重設登入資料", handlers.reset, PALETTE.red());

  const foot = new UITableRow();
  foot.height = 44;
  const f = foot.addText(`v${VERSION}・非官方介面，可能隨 claude.ai 改版失效`);
  f.titleFont = Font.systemFont(11);
  f.titleColor = PALETTE.dim();
  table.addRow(foot);
}

async function showDetail(initial) {
  let { state, error } = initial;
  let settings = initial.settings || loadSettings();
  const table = new UITable();
  table.showSeparators = true;
  const handlers = {};
  const render = () => {
    const now = Date.now();
    detailRows(table, buildView(state, now, error, settings), settings, now, handlers);
    table.reload();
  };
  handlers.refresh = async () => {
    ({ state, error } = await refresh(Date.now(), { force: true }));
    render();
    if (!error) {
      await showAlert("已更新", `資料時間 ${fmtClock(state.fetchedAt)}`);
    }
  };
  handlers.openPage = () => Safari.open(USAGE_PAGE);
  handlers.copyShape = async () => {
    const shape = state.usage && state.usage.shape;
    if (!shape) {
      await showAlert("還沒有資料", "請先按「立即更新」成功一次。");
      return;
    }
    Pasteboard.copyString(shape);
    await showAlert(
      "已複製欄位結構",
      "內容是 claude.ai 用量回應的欄位名稱、數字和日期；名字、信箱、ID 之類的文字已經遮掉，也不含 sessionKey。\n\n貼出去之前可以先貼到備忘錄看一眼。"
    );
  };
  handlers.preview = () => previewWidget(state, error, settings);
  handlers.settings = async () => {
    settings = await settingsMenu(settings);
    if (!settings.chatBreakdown) state = forgetChats(state);
    // 設定改了馬上套用（例如關掉重置提醒時取消已預約的通知）
    await applyNotifications(state, settings, Date.now(), error);
    saveState(state);
    render();
  };
  handlers.reset = async () => {
    const idx = await showAlert(
      "重設登入資料？",
      "會刪除 Keychain 內的 sessionKey 與組織 ID，以及本機快取。",
      ["重設", "取消"]
    );
    if (idx !== 0) return;
    resetCredentials();
    state = sanitizeState(null);
    error = new UsageError("no-key");
    render();
    if (await setupWizard()) {
      ({ state, error } = await refresh(Date.now(), { force: true }));
    }
    render();
  };
  render();
  await table.present(false);
}

// ---------------------------------------------------------------------------
// 進入點

async function runWidget(now) {
  const { state, settings, error } = await refresh(now);
  const view = buildView(state, now, error, settings);
  Script.setWidget(buildWidget(view, config.widgetFamily, args.widgetParameter, now, state.usage));
}

async function runApp() {
  if (!readSecret(KEY_SESSION)) {
    if (!(await setupWizard())) return;
  }
  const result = await refresh(Date.now(), { force: true });
  await showDetail(result);
}

// 從「捷徑」或 Siri 執行：輸出文字摘要，可以接著做自動化。
async function runShortcut(now) {
  const { state, settings, error } = await refresh(now);
  const view = buildView(state, now, error, settings);
  Script.setShortcutOutput(summaryText(view, now));
  if (config.runsWithSiri) {
    const widget = buildWidget(view, "medium", args.widgetParameter, now, state.usage);
    await widget.presentMedium();
  }
}

async function main() {
  const now = Date.now();
  try {
    if (config.runsInWidget) await runWidget(now);
    else if (config.runsInApp) await runApp();
    else await runShortcut(now);
  } catch (e) {
    // 最後一道防線：任何沒預料到的錯誤都顯示成友善訊息，而不是 Scriptable 的紅色錯誤畫面。
    const detail = String((e && e.message) || e);
    try {
      if (config.runsInWidget) {
        const widget = newWidget(now, null, null);
        Script.setWidget(buildErrorWidget(widget, new UsageError("unexpected", detail), config.widgetFamily));
      } else if (config.runsInApp) {
        await showAlert(errorInfo("unexpected").title, detail);
      } else {
        Script.setShortcutOutput(`Claude 用量：${errorInfo("unexpected").title}（${detail}）`);
      }
    } catch (ignored) {
      // 連錯誤畫面都畫不出來就放棄
    }
  } finally {
    Script.complete();
  }
}

const __api = {
  VERSION, UsageError, errorInfo, normalizeSessionKey, looksLikeSessionKey, isCloudflarePage,
  parseIsoTime, parseTime, parseWindow, parseExtra, normalizeUsage, pickOrganization, levelFor,
  currentWindow, sameWindow, recordSample, predictExhaust, paceFor, taipeiParts, fmtClock, fmtWhen,
  fmtDuration, fmtDurationShort, fmtCountdown, fmtAgo, fmtMoney, predictionText, predictionShort,
  extraText, parseParam, parseMode, parseStyle, parseChatList, weeklyDelta, chatEntries, recordChatUsage,
  chatBreakdown, cleanChatLog, fmtShare, maskValue, describeShape, usageDeltas, dailyBreakdown, windowLabel,
  nextRefreshAt, cleanSettings, sanitizeState, planNotifications,
  applySuccess, buildView, statusLine, summaryText, demoState, sparkImage, ringImage,
  apiGet, fetchUsage, refresh, applyNotifications, buildWidget, loadState, saveState,
  loadSettings, saveSettings, resetCredentials, setupWizard, settingsMenu, showDetail, main,
  constants: { KEY_SESSION, KEY_ORG, CACHE_FILE, SETTINGS_FILE, USAGE_PAGE, WARN_PCT, DANGER_PCT,
    FIVE_HOURS, SEVEN_DAYS, REFRESH_MS, MIN_FETCH_MS, LOCK_MS, NOTIFY_RESET_ID, NOTIFY_HIGH_PREFIX,
    NOTIFY_AUTH_ID, NOTIFY_PACE_PREFIX, DEFAULT_SETTINGS }
};

if (typeof __CLAUDE_USAGE_TEST__ === "object" && __CLAUDE_USAGE_TEST__) {
  __CLAUDE_USAGE_TEST__.api = __api;
} else {
  await main();
}
