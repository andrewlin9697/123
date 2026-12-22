"use strict";

// 「用太快提早通知」：照目前速度會比重置早用完時先推播一次。

const test = require("node:test");
const assert = require("node:assert/strict");
const { createEnv, fakeClaude } = require("./scriptable-mock");

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 19, 5, 0, 0); // 台灣時間 13:00（週一）
const KEY = "sk-ant-sid01-test-key-0000000000000000000000";
const KEYS = { session: "claude-usage-tw.sessionKey", org: "claude-usage-tw.orgId" };
const CACHE = "claude-usage-tw-cache.json";
let api;
test.before(async () => {
  api = await createEnv({ now: NOW }).ready;
});

const R5 = NOW + 3 * HOUR; // 5 小時視窗開始於 2 小時前
// 近 1 小時從 30% 到 40%：照這速度要 6 小時後才用完，比重置晚 → 不提醒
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

// 用「開始到現在的平均速度」或樣本，做出剛好早 earlyMs 用完的情況
function early(name, percent, earlyMs) {
  const length = name === "fiveHour" ? 5 * HOUR : 7 * DAY;
  // 用掉 percent% 花了 span，剩下的照同樣速度用完，剛好比重置早 earlyMs
  const resetAt = NOW + length / 2;
  const left = length / 2 - earlyMs;
  const span = (left * percent) / (100 - percent);
  const recent = length / 5;
  const from = percent - percent * Math.min(1, recent / span);
  const usage = { fiveHour: null, sevenDay: null, [name]: { percent, resetAt } };
  const samples = { [name]: [{ t: NOW - Math.min(span, recent), p: from, r: resetAt }] };
  return api.planNotifications({}, usage, NOW, { resetMinPct: 0 }, null, samples).immediate.map((n) => n.id);
}

test("用太快的門檻：5 小時早 30 分鐘以上、用了 20% 以上；每週早 12 小時以上、用了 25% 以上", () => {
  // 樣本的用量是整數，留一點誤差
  assert.deepEqual([...early("fiveHour", 40, 40 * MIN)], ["claude-usage-tw.pace.fiveHour"]);
  assert.deepEqual([...early("fiveHour", 40, 15 * MIN)], []);
  assert.deepEqual([...early("fiveHour", 20, 60 * MIN)], ["claude-usage-tw.pace.fiveHour"]);
  assert.deepEqual([...early("fiveHour", 19, 60 * MIN)], []);
  assert.deepEqual([...early("sevenDay", 50, 16 * HOUR)], ["claude-usage-tw.pace.sevenDay"]);
  assert.deepEqual([...early("sevenDay", 50, 6 * HOUR)], []);
  assert.deepEqual([...early("sevenDay", 25, 30 * HOUR)], ["claude-usage-tw.pace.sevenDay"]);
  assert.deepEqual([...early("sevenDay", 24, 30 * HOUR)], []);
});

test("用太快通知過後，到 80% 還是會有原本的高用量提醒，兩則各一次", () => {
  const s = { resetMinPct: 0 };
  const samples = (p) => ({ fiveHour: [{ t: NOW - 50 * MIN, p: p - 30, r: R5 }] });
  const ids = (plan) => [...plan.immediate.map((n) => n.id)];
  const a = api.planNotifications({}, usage5(79), NOW, s, null, samples(79));
  assert.deepEqual(ids(a), ["claude-usage-tw.pace.fiveHour"]);
  const b = api.planNotifications(a.state, usage5(80), NOW + 5 * MIN, s, null, samples(80));
  assert.deepEqual(ids(b), ["claude-usage-tw.high.fiveHour"]);
  const c = api.planNotifications(b.state, usage5(90), NOW + 10 * MIN, s, null, samples(90));
  assert.deepEqual(ids(c), []);
});

test("斷線時不會拿舊資料發「用太快」通知，恢復連線後才判斷", () => {
  const offline = new api.UsageError("network");
  const a = api.planNotifications({}, usage5(40), NOW, { resetMinPct: 0 }, offline, { fiveHour: fast });
  assert.equal(a.immediate.length, 0);
  assert.equal(a.state.paced.fiveHour, undefined);
  const b = api.planNotifications(a.state, usage5(40), NOW, { resetMinPct: 0 }, null, { fiveHour: fast });
  assert.equal(b.immediate.length, 1);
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
  await (await env.ready).main();
  const sent = env.scheduled.map((n) => n.id);
  assert.ok(sent.includes("claude-usage-tw.pace.fiveHour"), `實際送出：${sent.join(", ")}`);
});
