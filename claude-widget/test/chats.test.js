"use strict";

// 「今天每個聊天大概吃掉多少每週額度」的估算：差值、平分、跨午夜、換新週視窗、介面失敗、設定關閉。

const test = require("node:test");
const assert = require("node:assert/strict");
const { createEnv, fakeClaude, collectTexts, findRow, tableTitles, flush } = require("./scriptable-mock");

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 19, 5, 0, 0); // 台灣時間 13:00（週一）
const RESET = Date.UTC(2026, 9, 22, 6, 0, 0);
const KEY = "sk-ant-sid01-test-key-0000000000000000000000";
const KEYS = { session: "claude-usage-tw.sessionKey", org: "claude-usage-tw.orgId" };
const CACHE = "claude-usage-tw-cache.json";
const SETTINGS = "claude-usage-tw-settings.json";
const CHAT_URL = "https://claude.ai/api/organizations/org-pro-1234/chat_conversations?limit=30";
const plain = (x) => JSON.parse(JSON.stringify(x));

let api;
test.before(async () => {
  api = await createEnv({ now: NOW }).ready;
});

const week = (exact, resetAt = RESET) => ({ percent: Math.round(exact), exact, resetAt });
const chat = (id, updatedAt, name = `聊天 ${id}`) => ({ id, name, updatedAt });

// 記一次更新：每週用量從 before 變成 after，回傳新的狀態
function record(state, before, after, since, list, now) {
  return api.recordChatUsage({ ...state, usage: { sevenDay: after } }, { week: before, at: since }, list, now);
}
const breakdown = (state, now) => plain(api.chatBreakdown(state.chatLog, state.chatNames, now));
const lines = (b) => [...b.rows, ...(b.other ? [b.other] : [])].map((r) => `${r.label} ${r.text}`);

// ---------------------------------------------------------------------------
// 差值與平分

test("漲的量平分給兩次更新之間有更新的聊天，之前就更新過的不算", () => {
  const list = [
    chat("a", NOW - 1 * MIN), chat("b", NOW - 4 * MIN),
    chat("早就更新過", NOW - 6 * MIN), chat("剛好在上次更新", NOW - 5 * MIN)
  ];
  const s = record({}, week(10), week(13), NOW - 5 * MIN, list, NOW);
  assert.deepEqual(lines(breakdown(s, NOW)), ["聊天 a 約 +1.5%", "聊天 b 約 +1.5%"]);
  assert.deepEqual(plain(s.chatNames), { a: "聊天 a", b: "聊天 b" });
});

test("用小數算：18.02 → 18.35 也算得出來，多次累加不會掉", () => {
  let s = {};
  let before = 18.02;
  for (let i = 1; i <= 10; i++) {
    const after = Math.round((before + 0.33) * 100) / 100;
    const now = NOW + i * 5 * MIN;
    s = record(s, week(before), week(after), now - 5 * MIN, [chat("a", now - MIN)], now);
    before = after;
  }
  const b = breakdown(s, NOW + 50 * MIN);
  assert.equal(b.total, 3.3);
  assert.deepEqual(lines(b), ["聊天 a 約 +3.3%"]);
});

test("沒漲、第一次記錄、數字變小：都不記", () => {
  const list = [chat("a", NOW - MIN)];
  assert.equal(record({}, week(10), week(10), NOW - 5 * MIN, list, NOW).chatLog.length, 0);
  assert.equal(record({}, null, week(10), null, list, NOW).chatLog.length, 0);
  assert.equal(record({}, week(10), week(9.9), NOW - 5 * MIN, list, NOW).chatLog.length, 0);
  assert.equal(record({}, week(10), null, NOW - 5 * MIN, list, NOW).chatLog.length, 0);
});

test("從舊版升級：快取只有整數時用整數比，18 → 18.4 不會誤算成漲 0.4", () => {
  const old = { percent: 18, resetAt: RESET };
  assert.equal(api.weeklyDelta(old, week(18.4), NOW), 0);
  assert.equal(api.weeklyDelta(old, week(19.6), NOW), 2);
  assert.equal(api.weeklyDelta(week(18.1), week(18.4), NOW), 0.3);
});

test("前 3 名各自列出，第 4 名以後和找不到的都併進「其他」", () => {
  let s = {};
  const add = (id, pct) => {
    s = record(s, week(10), week(10 + pct), NOW - 5 * MIN, id ? [chat(id, NOW - MIN)] : [], NOW);
  };
  add("a", 4); add("b", 3); add("c", 2); add("d", 1); add(null, 1.5);
  const b = breakdown(s, NOW);
  assert.deepEqual(lines(b), ["聊天 a 約 +4%", "聊天 b 約 +3%", "聊天 c 約 +2%", "其他 約 +2.5%"]);
  assert.equal(b.ranked.length, 4);
  assert.equal(b.total, 11.5);
});

test("找不到聊天時算進「其他（Cowork、Code 等）」，不會擠掉前 3 名", () => {
  let s = record({}, week(10), week(15), NOW - 5 * MIN, [], NOW);
  assert.deepEqual(lines(breakdown(s, NOW)), ["其他（Cowork、Code 等） 約 +5%"]);
  for (const id of ["a", "b", "c"]) {
    s = record(s, week(20), week(21), NOW - 5 * MIN, [chat(id, NOW - MIN)], NOW);
  }
  const b = breakdown(s, NOW);
  assert.equal(b.rows.length, 3);
  assert.equal(b.other.text, "約 +5%");
});

test("不到 0.05% 的聊天不會顯示成「約 +0%」", () => {
  const many = Array.from({ length: 30 }, (_, i) => chat(`c${i}`, NOW - MIN));
  const b = breakdown(record({}, week(10), week(11), NOW - 5 * MIN, many, NOW), NOW);
  assert.equal(b.ranked.length, 0);
  assert.deepEqual(lines(b), ["其他（Cowork、Code 等） 約 +1%"]);
  assert.equal(api.fmtShare(4), "約 +4%");
  assert.equal(api.fmtShare(0.33), "約 +0.3%");
  assert.equal(api.fmtShare(12.4), "約 +12%");
});

// ---------------------------------------------------------------------------
// 跨午夜、換新週視窗

test("跨午夜：昨晚的聊天算昨天，今天早上的才算今天", () => {
  const midnight = Date.UTC(2026, 9, 18, 16, 0, 0); // 台灣時間 10/19 00:00
  const now = midnight + 30 * MIN;
  const list = [chat("昨晚", midnight - 20 * MIN), chat("今天", midnight + 10 * MIN)];
  const s = record({}, week(10), week(14), midnight - HOUR, list, now);
  assert.deepEqual(lines(breakdown(s, now)), ["聊天 今天 約 +2%"]);
  assert.deepEqual(lines(breakdown(s, midnight - MIN)), ["聊天 昨晚 約 +2%"]);

  // 前一天的紀錄過了午夜就不再出現，隔兩天會被清掉
  const day = record({}, week(10), week(12), midnight - HOUR, [chat("a", midnight - 30 * MIN)], midnight - 10 * MIN);
  assert.equal(breakdown(day, midnight - 5 * MIN).total, 2);
  assert.equal(breakdown(day, midnight + MIN).hasData, false);
  assert.equal(api.cleanChatLog(day.chatLog, midnight + 3 * DAY).length, 0);
});

test("換新週視窗：只算新視窗的用量，重置前的聊天不會分到", () => {
  const reset = NOW - HOUR;
  const list = [chat("重置前", reset - 30 * MIN), chat("重置後", NOW - 10 * MIN)];
  const s = record({}, week(90, reset), week(3, reset + 7 * DAY), NOW - 3 * HOUR, list, NOW);
  assert.deepEqual(lines(breakdown(s, NOW)), ["聊天 重置後 約 +3%"]);

  // 新視窗的用量比舊的還高，也是整個算新的，不是相減
  assert.equal(api.weeklyDelta(week(5, reset), week(8, reset + 7 * DAY), NOW), 8);
  // 重置了但還沒開始用
  assert.equal(api.weeklyDelta(week(90, reset), { percent: 0, exact: 0, resetAt: null }, NOW), 0);
  assert.equal(api.weeklyDelta({ percent: 0, exact: 0, resetAt: null }, week(2), NOW), 2);
});

test("重置時間被調整但舊視窗還沒到期（例如換方案）：照樣相減，不會誤算整週用量", () => {
  assert.equal(api.weeklyDelta(week(40), week(40.5, RESET + 2 * DAY), NOW), 0.5);
  assert.equal(api.weeklyDelta(week(40), week(1, RESET + 2 * DAY), NOW), 1);
  // 重置時間差幾秒還是同一個視窗
  assert.equal(api.weeklyDelta(week(40), week(41, RESET + 3000), NOW), 1);
});

test("每日用量也一樣：重置時間往後移，不會冒出一大條", () => {
  const d = api.dailyBreakdown([
    { t: NOW - 2 * HOUR, p: 40, r: RESET },
    { t: NOW - HOUR, p: 41, r: RESET + 2 * DAY }
  ], NOW);
  assert.equal(d.today, 1);
});

test("每日用量：午夜前最後一筆會保留，不會被併到隔天", () => {
  const midnight = Date.UTC(2026, 9, 18, 16, 0, 0);
  let list = [];
  for (const [offset, p] of [[-40, 10], [-15, 10], [-5, 13], [5, 14]]) {
    list = api.recordSample(list, { percent: p, resetAt: RESET }, midnight + offset * MIN, 8 * DAY, 30 * MIN);
  }
  const d = api.dailyBreakdown(list, midnight + 6 * MIN);
  assert.equal(d.days[5].pct, 3);
  assert.equal(d.days[6].pct, 1);
});

// ---------------------------------------------------------------------------
// 回應格式

test("聊天清單：接受陣列、data、conversations；看不懂回傳 null，壞掉的項目略過", () => {
  const good = { uuid: "u1", name: "  微積分\n期末  ", updated_at: "2026-10-19T04:58:00.123456+00:00" };
  const parsed = { id: "u1", name: "微積分 期末", updatedAt: Date.UTC(2026, 9, 19, 4, 58, 0, 123) };
  assert.deepEqual(plain(api.parseChatList([good])), [parsed]);
  assert.deepEqual(plain(api.parseChatList({ data: [good, good] })), [parsed]);
  assert.deepEqual(plain(api.parseChatList({ conversations: [good] })), [parsed]);
  for (const bad of [null, undefined, 42, "x", {}, { data: "x" }, { error: "forbidden" }]) {
    assert.equal(api.parseChatList(bad), null);
  }
  const mixed = [null, 5, {}, { uuid: "x" }, { uuid: 3, updated_at: good.updated_at }, { ...good, name: null }];
  assert.deepEqual(plain(api.parseChatList(mixed)), [{ ...parsed, name: "未命名的聊天" }]);
  // 很長、有表情符號的名稱：切短但不會切壞
  const long = api.parseChatList([{ ...good, name: "🎉".repeat(60) }])[0].name;
  assert.equal([...long].length, 40);
  assert.ok(!/\uFFFD/.test(Buffer.from(long).toString()));
});

test("快取裡的聊天紀錄壞掉也不會出錯", () => {
  for (const bad of [null, "x", 5, {}, [null, 1, { t: "a" }, { t: NOW, d: "x" }, { t: NOW, d: -1 }, { t: NOW, d: 1, ids: "x" }]]) {
    const s = api.sanitizeState({ chatLog: bad, chatNames: bad });
    const view = api.buildView(s, NOW, null);
    assert.equal(typeof view.chats.hasData, "boolean");
  }
});

// ---------------------------------------------------------------------------
// 整合：實際跑小工具

const usageBody = (p7, resetAt = RESET) => JSON.stringify({
  five_hour: { utilization: 42.4, resets_at: new Date(NOW + 3 * HOUR).toISOString() },
  seven_day: { utilization: p7, resets_at: new Date(resetAt).toISOString() },
  extra_usage: { is_enabled: false }
});
const iso = (t) => new Date(t).toISOString();

function widgetEnv(server, extra = {}) {
  return createEnv({
    now: NOW,
    keychain: { [KEYS.session]: KEY, [KEYS.org]: "org-pro-1234" },
    files: {
      [CACHE]: JSON.stringify({ usage: { sevenDay: week(10) }, fetchedAt: NOW - 5 * MIN }),
      ...(extra.files || {})
    },
    handler: fakeClaude(server),
    config: { runsInWidget: true, runsInApp: false, widgetFamily: extra.family || "medium" },
    args: { widgetParameter: extra.param || null }
  });
}

async function run(env) {
  const a = await env.ready;
  await a.main();
  return collectTexts(env.setWidget);
}
const chatRequests = (env) => env.requests.filter((r) => r.url.includes("chat_conversations"));

test("每週用量有漲才抓聊天清單，網址、Cookie 正確，而且等待時間比較短", async () => {
  const chats = [{ uuid: "a", name: "微積分", updated_at: iso(NOW - MIN) }];
  const env = widgetEnv({ usage: usageBody(14), chats });
  const texts = await run(env);
  assert.equal(chatRequests(env).length, 1);
  const [req] = chatRequests(env);
  assert.equal(req.url, CHAT_URL);
  assert.equal(req.headers.Cookie, `sessionKey=${KEY}`);
  assert.ok(req.timeout < env.requests[0].timeout);
  assert.ok(texts.includes("今天吃掉的週額度（估計）"));
  assert.ok(texts.includes("微積分"));
  assert.ok(texts.includes("約 +4%"));
  assert.ok(!env.files.get(CACHE).includes(KEY));

  // 5 分鐘後沒有再漲：不抓清單，之前的紀錄還在
  env.setNow(NOW + 5 * MIN);
  assert.ok((await run(env)).includes("約 +4%"));
  assert.equal(chatRequests(env).length, 1);
});

test("第一次安裝：不知道漲多少，不抓聊天清單也不亂算", async () => {
  const env = widgetEnv({ usage: usageBody(40), chats: [] }, { files: { [CACHE]: "{}" } });
  const texts = await run(env);
  assert.equal(chatRequests(env).length, 0);
  assert.ok(texts.includes("今天還沒有聊天用量紀錄"));
});

test("聊天清單失敗（斷線、401、403、429、500、不是 JSON、格式不符）：小工具照常，漲的量算「其他」", async () => {
  const cases = {
    斷線: () => { throw new Error("offline"); },
    401: { status: 401, body: "{}" },
    "Cloudflare 403": { status: 403, body: "<html>Just a moment...</html>" },
    429: { status: 429, body: "" },
    500: { status: 500, body: "" },
    "不是 JSON": "<html>",
    格式不符: { items: [1, 2, 3] },
    "null 回應": "null"
  };
  for (const [name, chats] of Object.entries(cases)) {
    for (const [family, param] of [["medium", null], ["medium", "B"], ["large", null], ["small", null]]) {
      const env = widgetEnv({ usage: usageBody(14), chats }, { family, param });
      const texts = await run(env);
      assert.ok(texts.includes("42%"), `${name}／${family}`);
      assert.ok(texts.includes("上次更新 13:00"), `${name}／${family} 不該顯示成離線`);
      const saved = JSON.parse(env.files.get(CACHE));
      assert.equal(saved.lastError, undefined, name);
      assert.deepEqual(saved.chatLog, [{ t: NOW, d: 4, ids: [] }], name);
      // 聊天清單的 401 不代表登入失效，不能亂發通知
      assert.ok(!env.scheduled.some((n) => n.id === "claude-usage-tw.auth"), name);
      if (family !== "small") assert.ok(texts.includes("約 +4%"), `${name}／${family}`);
    }
  }
});

test("設定關掉：不抓清單、不顯示，並清掉已記錄的聊天名稱", async () => {
  const old = { chatLog: [{ t: NOW - HOUR, d: 4, ids: ["a"] }], chatNames: { a: "秘密聊天" } };
  const files = {
    [CACHE]: JSON.stringify({ usage: { sevenDay: week(10) }, fetchedAt: NOW - 5 * MIN, ...old }),
    [SETTINGS]: JSON.stringify({ chatBreakdown: false })
  };
  for (const [family, param] of [["medium", null], ["medium", "B"], ["large", null]]) {
    const env = widgetEnv({ usage: usageBody(14), chats: [] }, { files, family, param });
    const texts = await run(env);
    assert.equal(chatRequests(env).length, 0);
    assert.ok(!texts.some((t) => /秘密聊天|估計|約 \+/.test(t)), family);
    assert.ok(!env.files.get(CACHE).includes("秘密聊天"));
  }
  // 剛關掉、還在用快取的那一次也不顯示
  const view = api.buildView({ usage: { sevenDay: week(10) }, fetchedAt: NOW, ...old }, NOW, null, { chatBreakdown: false });
  assert.equal(view.chats.hasData, false);
});

test("App：詳細頁列出今天各聊天，設定可以關掉估算", async () => {
  const env = createEnv({
    now: NOW,
    keychain: { [KEYS.session]: KEY, [KEYS.org]: "org-pro-1234" },
    files: { [CACHE]: JSON.stringify({ usage: { sevenDay: week(10) }, fetchedAt: NOW - 5 * MIN }) },
    handler: fakeClaude({ usage: usageBody(14), chats: [{ uuid: "a", name: "微積分", updated_at: iso(NOW - MIN) }] }),
    alerts: []
  });
  const a = await env.ready;
  await a.main();
  const title = "今天各聊天吃掉的週額度（估計）";
  const cell = findRow(env.presentedTable, title).cells[0];
  assert.equal(cell.subtitle, "約 +4%　微積分");

  env.alertScript.push({ index: 5 }, { index: -1 }); // 估算各聊天用量：開 → 關
  findRow(env.presentedTable, "⚙️ 設定").onSelect();
  await flush();
  assert.equal(JSON.parse(env.files.get(SETTINGS)).chatBreakdown, false);
  assert.ok(!env.files.get(CACHE).includes("微積分"));
  assert.ok(!tableTitles(env.presentedTable).includes(title));
});
