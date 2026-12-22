"use strict";

// v2.2：中尺寸分項長條、用太快提早通知。

const test = require("node:test");
const assert = require("node:assert/strict");
const { createEnv, fakeClaude, collectTexts } = require("./scriptable-mock");

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 19, 5, 0, 0); // 台灣時間 13:00（週一）
const KEY = "sk-ant-sid01-test-key-0000000000000000000000";
const KEYS = { session: "claude-usage-tw.sessionKey", org: "claude-usage-tw.orgId" };
const CACHE = "claude-usage-tw-cache.json";
const RESET7 = Date.UTC(2026, 9, 22, 6, 0, 0);
const at = (daysAgo, hour, minute = 0) => Date.UTC(2026, 9, 19 - daysAgo, hour - 8, minute, 0);
const HISTORY = [
  { t: at(2, 10), p: 0, r: RESET7 },
  { t: at(2, 14), p: 2, r: RESET7 },
  { t: at(2, 17), p: 4, r: RESET7 },
  { t: at(1, 9), p: 4, r: RESET7 },
  { t: at(1, 20), p: 7, r: RESET7 },
  { t: at(1, 23), p: 10, r: RESET7 },
  { t: at(0, 8), p: 10, r: RESET7 },
  { t: at(0, 10), p: 13, r: RESET7 },
  { t: at(0, 12, 30), p: 18, r: RESET7 }
];

let api;
test.before(async () => {
  api = await createEnv({ now: NOW }).ready;
});

function widgetEnv(family, usageBody, files) {
  return createEnv({
    now: NOW,
    keychain: { [KEYS.session]: KEY, [KEYS.org]: "org-pro-1234" },
    files: files || {},
    handler: fakeClaude(usageBody ? { usage: usageBody } : undefined),
    config: { runsInWidget: true, runsInApp: false, widgetFamily: family },
    args: { widgetParameter: null }
  });
}

async function run(env) {
  const a = await env.ready;
  await a.main();
  return collectTexts(env.setWidget);
}

const WITH_MODELS = JSON.stringify({
  five_hour: { utilization: 42, resets_at: "2026-10-19T08:00:00Z" },
  seven_day: { utilization: 18, resets_at: "2026-10-22T06:00:00Z" },
  seven_day_sonnet: { utilization: 5, resets_at: "2026-10-22T06:00:00Z" },
  seven_day_opus: { utilization: 11, resets_at: "2026-10-22T06:00:00Z" },
  seven_day_oauth_apps: { utilization: 3, resets_at: "2026-10-22T06:00:00Z" },
  extra_usage: { is_enabled: false }
});

// ---------------------------------------------------------------------------
// 中尺寸分項長條

test("中尺寸：有分類時顯示每週分項長條（由多到少），右上保留今天與節奏", async () => {
  const env = widgetEnv("medium", WITH_MODELS, { [CACHE]: JSON.stringify({ samples7d: HISTORY }) });
  const texts = await run(env);
  assert.ok(texts.includes("每週分項"));
  assert.ok(texts.includes("今天 +8%・節奏從容"));
  const i = texts.indexOf("每週分項");
  assert.deepEqual([...texts.slice(i + 1)],
    ["Opus", "11%", "Sonnet", "5%", "Claude Code／App", "3%", "今天 +8%・節奏從容"]);
  // 兩個圓環還在
  assert.ok(texts.includes("42%"));
  assert.ok(texts.includes("18%"));
});

test("中尺寸：沒有分類時改顯示近 7 天用在哪個時段", async () => {
  const body = JSON.stringify({
    five_hour: { utilization: 42, resets_at: "2026-10-19T08:00:00Z" },
    seven_day: { utilization: 18, resets_at: "2026-10-22T06:00:00Z" },
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 320, utilization: 6.4 }
  });
  const texts = await run(widgetEnv("medium", body, { [CACHE]: JSON.stringify({ samples7d: HISTORY }) }));
  assert.ok(texts.includes("近 7 天用在哪個時段"));
  assert.ok(texts.includes("使用量額度 $3.20 / $50.00"));
  const i = texts.indexOf("近 7 天用在哪個時段");
  assert.deepEqual([...texts.slice(i + 1)],
    ["上午", "17%", "下午", "50%", "晚上", "33%", "使用量額度 $3.20 / $50.00"]);
});

test("中尺寸：分類全是 0% 時照樣列出，不會空白", async () => {
  const body = JSON.stringify({
    five_hour: { utilization: 2, resets_at: "2026-10-19T08:00:00Z" },
    seven_day: { utilization: 1, resets_at: "2026-10-22T06:00:00Z" },
    seven_day_sonnet: { utilization: 0, resets_at: "2026-10-22T06:00:00Z" }
  });
  const texts = await run(widgetEnv("medium", body));
  assert.ok(texts.includes("每週分項"));
  assert.ok(texts.includes("Sonnet"));
  assert.ok(texts.includes("0%"));
});

test("中尺寸：剛安裝還沒資料時顯示近 5 小時趨勢", async () => {
  const texts = await run(widgetEnv("medium"));
  assert.ok(!texts.includes("每週分項"));
  assert.ok(!texts.includes("近 7 天用在哪個時段"));
  assert.ok(texts.includes("近 5 小時趨勢"));
  assert.ok(texts.includes("使用量額度 $3.20 / $50.00"));
});

test("大尺寸：分類改成長條，名稱寫完整", async () => {
  const texts = await run(widgetEnv("large", WITH_MODELS, { [CACHE]: JSON.stringify({ samples7d: HISTORY }) }));
  const i = texts.indexOf("Opus 每週");
  assert.ok(i > 0);
  assert.deepEqual([...texts.slice(i, i + 6)], ["Opus 每週", "11%", "Sonnet 每週", "5%", "Claude Code／App 每週", "3%"]);
});

// ---------------------------------------------------------------------------
// 用太快提早通知

const R5 = NOW + 3 * HOUR; // 5 小時視窗開始於 2 小時前
// 近 1 小時從 20% 衝到 40%：照這速度 3 小時後用完，比重置晚 → 不提醒
// 近 1 小時從 10% 衝到 40%：每小時 30%，再 2 小時用完（15:00），比重置（16:00）早 1 小時 → 提醒
const fast = [
  { t: NOW - 60 * MIN, p: 10, r: R5 },
  { t: NOW - 30 * MIN, p: 25, r: R5 },
  { t: NOW, p: 40, r: R5 }
];
const calm = [
  { t: NOW - 60 * MIN, p: 30, r: R5 },
  { t: NOW, p: 40, r: R5 }
];
const usage5 = (p) => ({ fiveHour: { percent: p, resetAt: R5 }, sevenDay: null });

test("用太快：照目前速度會比重置早用完就提醒一次，內容有預估時間", () => {
  const a = api.planNotifications({}, usage5(40), NOW, { resetMinPct: 0 }, null, { fiveHour: fast });
  assert.equal(a.immediate.length, 1);
  const n = a.immediate[0];
  assert.equal(n.id, "claude-usage-tw.pace.fiveHour");
  assert.equal(n.title, "Claude 5 小時用量用得有點快");
  assert.equal(n.body, "現在 40%，照目前速度約 15:00 用完，比重置（16:00）早 1 小時。");
  // 同一個視窗不再提醒
  const b = api.planNotifications(a.state, usage5(45), NOW + 5 * MIN, { resetMinPct: 0 }, null, { fiveHour: fast });
  assert.equal(b.immediate.length, 0);
  // 新視窗會再提醒
  const R5b = R5 + 5 * HOUR;
  const fast2 = fast.map((x) => ({ t: x.t + 5 * HOUR, p: x.p, r: R5b }));
  const c = api.planNotifications(b.state, { fiveHour: { percent: 40, resetAt: R5b }, sevenDay: null },
    NOW + 5 * HOUR, { resetMinPct: 0 }, null, { fiveHour: fast2 });
  assert.equal(c.immediate.length, 1);
});

test("用太快：速度正常、用量太低、已達高用量門檻、或關掉時都不提醒", () => {
  const s = { resetMinPct: 0 };
  assert.equal(api.planNotifications({}, usage5(40), NOW, s, null, { fiveHour: calm }).immediate.length, 0);
  const low = [{ t: NOW - 60 * MIN, p: 0, r: R5 }, { t: NOW, p: 15, r: R5 }];
  assert.equal(api.planNotifications({}, usage5(15), NOW, s, null, { fiveHour: low }).immediate.length, 0);
  assert.equal(api.planNotifications({}, usage5(40), NOW, { ...s, notifyPace: false }, null, { fiveHour: fast })
    .immediate.length, 0);
  // 已經 ≥ 80%：只會有高用量提醒，不會再疊一則
  const high = api.planNotifications({}, usage5(85), NOW, s, null,
    { fiveHour: [{ t: NOW - 60 * MIN, p: 55, r: R5 }, { t: NOW, p: 85, r: R5 }] });
  assert.deepEqual([...high.immediate.map((x) => x.id)], ["claude-usage-tw.high.fiveHour"]);
  // 沒有樣本也不會出錯
  assert.doesNotThrow(() => api.planNotifications({}, usage5(40), NOW, s));
});

test("用太快：每週也會提醒（可以跟著「每週用量也提醒」關掉）", () => {
  const R7 = NOW + 2 * DAY; // 已過 5 天
  const usage = { fiveHour: null, sevenDay: { percent: 60, resetAt: R7 } };
  const samples = { sevenDay: [{ t: NOW - 30 * HOUR, p: 20, r: R7 }, { t: NOW, p: 60, r: R7 }] };
  const a = api.planNotifications({}, usage, NOW, { resetMinPct: 0 }, null, samples);
  assert.deepEqual([...a.immediate.map((x) => x.id)], ["claude-usage-tw.pace.sevenDay"]);
  assert.match(a.immediate[0].title, /每週/);
  const off = api.planNotifications({}, usage, NOW, { resetMinPct: 0, notifyWeekly: false }, null, samples);
  assert.equal(off.immediate.length, 0);
});

test("設定：用太快提醒預設開啟，可以存成關閉；舊快取的通知狀態照樣讀得進來", () => {
  assert.equal(api.cleanSettings({}).notifyPace, true);
  assert.equal(api.cleanSettings({ notifyPace: false }).notifyPace, false);
  assert.equal(api.cleanSettings({ notifyPace: "x" }).notifyPace, true);
  const s = api.sanitizeState({ notify: { alerted: { fiveHour: R5 }, paced: { fiveHour: R5, sevenDay: "壞掉" } } });
  assert.equal(s.notify.paced.fiveHour, R5);
  assert.equal(s.notify.paced.sevenDay, undefined);
  assert.equal(api.sanitizeState({ notify: { alerted: {} } }).notify.paced.fiveHour, undefined);
});

test("小工具執行時會把樣本帶進通知判斷（實際送出用太快通知）", async () => {
  const env = createEnv({
    now: NOW,
    keychain: { [KEYS.session]: KEY, [KEYS.org]: "org-pro-1234" },
    files: { [CACHE]: JSON.stringify({ samples5h: fast.slice(0, 2) }) },
    handler: fakeClaude({ usage: JSON.stringify({
      five_hour: { utilization: 40, resets_at: new Date(R5).toISOString() },
      seven_day: { utilization: 10, resets_at: "2026-10-22T06:00:00Z" }
    }) }),
    config: { runsInWidget: true, runsInApp: false, widgetFamily: "medium" },
    args: { widgetParameter: null }
  });
  await run(env);
  const sent = env.scheduled.map((n) => n.id);
  assert.ok(sent.includes("claude-usage-tw.pace.fiveHour"), `實際送出：${sent.join(", ")}`);
});
