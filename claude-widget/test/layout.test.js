"use strict";

// 版面：中尺寸 A／B、大尺寸的內容，以及 4.7 吋小螢幕不會被裁切。

const test = require("node:test");
const assert = require("node:assert/strict");
const { createEnv, fakeClaude, collectTexts, collectImages, WidgetStack } = require("./scriptable-mock");
const { clipping } = require("./layout");

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 9, 19, 5, 0, 0); // 台灣時間 13:00（週一）
const KEY = "sk-ant-sid01-test-key-0000000000000000000000";
const CACHE = "claude-usage-tw-cache.json";
const SETTINGS = "claude-usage-tw-settings.json";
const R5 = NOW + 3 * HOUR;
const R7 = Date.UTC(2026, 9, 22, 6, 0, 0);
const at = (daysAgo, hour) => Date.UTC(2026, 9, 19 - daysAgo, hour - 8);

const SAMPLES7 = [[2, 10, 0], [2, 17, 4], [1, 9, 4], [1, 23, 10], [0, 8, 10], [0, 10, 13], [0, 12, 18]]
  .map(([d, h, p]) => ({ t: at(d, h), p, r: R7 }));
// 近 1 小時從 12% 到 42%：再 1 小時 56 分用完（14:56），比 16:00 重置早
const FAST5 = [{ t: NOW - 60 * MIN, p: 12, r: R5 }, { t: NOW - 30 * MIN, p: 27, r: R5 }];
const CALM5 = [{ t: NOW - 60 * MIN, p: 40, r: R5 }, { t: NOW - 30 * MIN, p: 41, r: R5 }];
const NAMES = { a: "微積分期末複習", b: "小工具開發", c: "英文作文修改", d: "物理題目" };
const entry = (d, ...ids) => ({ t: NOW - HOUR, d, ids });
const FOUR = [entry(4, "a"), entry(2.5, "b"), entry(1.2, "c"), entry(0.5, "d"), entry(1.8)];
const TWO = [entry(4, "a"), entry(1.8)];

function widgetEnv(family, param, o = {}) {
  const [p5, p7] = o.used || [42, 18];
  return createEnv({
    now: NOW,
    screen: o.screen,
    isPhone: o.isPhone,
    keychain: { "claude-usage-tw.sessionKey": KEY, "claude-usage-tw.orgId": "org-pro-1234" },
    files: {
      [CACHE]: JSON.stringify({
        usage: { sevenDay: { percent: p7, exact: p7, resetAt: R7 } },
        fetchedAt: NOW - 5 * MIN,
        samples5h: o.samples5 || FAST5,
        samples7d: SAMPLES7,
        chatLog: o.log || FOUR,
        chatNames: o.names || NAMES
      }),
      [SETTINGS]: JSON.stringify(o.settings || {})
    },
    handler: o.handler || fakeClaude({
      usage: JSON.stringify({
        five_hour: { utilization: p5, resets_at: new Date(R5).toISOString() },
        seven_day: { utilization: p7, resets_at: new Date(R7).toISOString() },
        seven_day_opus: { utilization: 11, resets_at: new Date(R7).toISOString() },
        extra_usage: o.extra || { is_enabled: true, monthly_limit: 5000, used_credits: 320, utilization: 6.4 }
      })
    }),
    config: { runsInWidget: true, runsInApp: false, widgetFamily: family },
    args: { widgetParameter: param }
  });
}

async function run(env) {
  const a = await env.ready;
  await a.main();
  return [...collectTexts(env.setWidget)];
}

const after = (texts, title) => texts.slice(texts.indexOf(title) + 1);
const TITLE = "今天吃掉的週額度（估計）";

test("中尺寸 A：左邊兩個圓環各有時刻、倒數、預估；右邊前 3 名；最下面一行小字", async () => {
  const env = widgetEnv("medium", null);
  const texts = await run(env);
  assert.deepEqual(texts.slice(2, 10), [
    "42%", "5 小時・16:00", "3時00分後重置", "約 14:56 用完",
    "18%", "每週・3天1時後", "週四 14:00 重置", "重置前用不完"
  ]);
  assert.deepEqual(after(texts, TITLE), [
    "微積分期末複習", "約 +4%", "小工具開發", "約 +2.5%", "英文作文修改", "約 +1.2%",
    "其他 約 +2.3%", "使用量額度 $3.20 / $50.00"
  ]);
});

test("中尺寸 A：不到 3 個聊天時「其他」自己一條；沒開使用量額度時底部顯示今天與節奏", async () => {
  const texts = await run(widgetEnv("medium", null, { log: TWO, extra: { is_enabled: false } }));
  assert.deepEqual(after(texts, TITLE),
    ["微積分期末複習", "約 +4%", "其他（Cowork、Code 等）", "約 +1.8%", "今天 +8%・節奏從容"]);
});

test("中尺寸 A：今天還沒有聊天紀錄時顯示近 5 小時趨勢", async () => {
  const env = widgetEnv("medium", null, { log: [] });
  const texts = await run(env);
  assert.ok(!texts.includes(TITLE));
  assert.ok(texts.includes("近 5 小時趨勢"));
  assert.ok(texts.includes("今天還沒有聊天用量紀錄"));
  assert.equal(collectImages(env.setWidget).filter((i) => i.kind === "image").length, 1);
});

test("中尺寸 B：兩個大數字（重置時間＋預估）、比例條、圖例含「其他」", async () => {
  for (const param of ["B", "b", " Ｂ ", "7d B", "樣式B", "大數字"]) {
    const texts = await run(widgetEnv("medium", param));
    assert.deepEqual(texts.slice(2), [
      "5 小時", "3時00分後重置", "42%", "約 14:56 用完",
      "每週", "週四 14:00 重置", "18%", "重置前用不完",
      TITLE,
      "微積分期末複習", "約 +4%", "小工具開發", "約 +2.5%", "英文作文修改", "約 +1.2%", "其他", "約 +2.3%"
    ], `參數「${param}」`);
  }
});

test("中尺寸 B：5 小時用不完時也會寫「重置前用不完」", async () => {
  const texts = await run(widgetEnv("medium", "B", { samples5: CALM5 }));
  assert.equal(texts.filter((t) => t === "重置前用不完").length, 2);
});

test("中尺寸 B：比例條剛好填滿寬度，顏色各不相同，深淺色都有", async () => {
  const env = widgetEnv("medium", "B");
  await run(env);
  const find = (node) => {
    if (node.size && node.size.height === 8 && node.size.width === 293) return node;
    for (const c of node.children || []) { const r = find(c); if (r) return r; }
    return null;
  };
  const bar = find(env.setWidget);
  const segs = bar.children.filter((c) => c instanceof WidgetStack);
  assert.equal(segs.length, 4);
  const total = bar.children.reduce((sum, c) => sum + (c.size ? c.size.width : c.spacer), 0);
  assert.equal(total, 293);
  assert.ok(segs[0].size.width > segs[1].size.width && segs[1].size.width > segs[2].size.width);
  assert.equal(new Set(segs.map((s) => s.backgroundColor.dark.hex)).size, 4);
  assert.equal(new Set(segs.map((s) => s.backgroundColor.light.hex)).size, 4);
});

test("參數：B 和其他參數不會互相干擾", async () => {
  const api = await createEnv({ now: NOW }).ready;
  for (const p of [null, "", "5h", "7d", "明細", "breakdown", "abc", "web"]) assert.equal(api.parseStyle(p), "a", `${p}`);
  assert.equal(api.parseParam("7d B"), "7d");
  assert.equal(api.parseMode("明細 B"), "where");
  assert.equal(api.parseParam("７ｄ"), "7d");
});

test("大尺寸：B 的大數字 → 近 5 小時趨勢 → A 的聊天長條 → 每日用量 → 使用量額度", async () => {
  const env = widgetEnv("large", null);
  const texts = await run(env);
  assert.deepEqual(texts.slice(2, 10), [
    "5 小時", "3時00分後重置", "42%", "約 14:56 用完", "每週", "週四 14:00 重置", "18%", "重置前用不完"
  ]);
  const order = ["近 5 小時趨勢", TITLE, "其他 約 +2.3%", "微積分期末複習", "英文作文修改",
    "每日用量（佔每週額度）", "今天 +8%・日均 6%", "使用量額度", "$3.20 / $50.00（6%）"].map((t) => texts.indexOf(t));
  assert.ok(order.every((i) => i > 0), JSON.stringify(order));
  assert.deepEqual(order, order.slice().sort((a, b) => a - b));
  assert.deepEqual(texts.filter((t) => /^(–|\d+)$/.test(t)), ["–", "–", "–", "–", "4", "6", "8"]);
  assert.equal(collectImages(env.setWidget).filter((i) => i.kind === "image").length, 1);
});

test("任何尺寸都不顯示分模型的分項（Opus、Sonnet…）", async () => {
  for (const [family, param] of [["small", null], ["medium", null], ["medium", "B"], ["medium", "明細"], ["large", null]]) {
    for (const log of [FOUR, []]) {
      const texts = await run(widgetEnv(family, param, { log }));
      assert.ok(!texts.some((t) => /opus|sonnet|haiku/i.test(t)), `${family} ${param}`);
    }
  }
});

test("已用完：寫「已用完」，旁邊有重置時間", async () => {
  for (const [family, param] of [["medium", null], ["medium", "B"], ["large", null]]) {
    const texts = await run(widgetEnv(family, param, { used: [100, 100] }));
    assert.equal(texts.filter((t) => t === "已用完").length, 2);
    assert.ok(texts.includes("3時00分後重置"));
    assert.ok(texts.includes("週四 14:00 重置"));
  }
});

// ---------------------------------------------------------------------------
// 不裁切

const SCREENS = [
  { name: "4.7 吋", screen: [375, 667], small: [148, 148], medium: [321, 148], large: [321, 324] },
  { name: "5.4 吋", screen: [375, 812], small: [155, 155], medium: [329, 155], large: [329, 345] },
  { name: "6.1 吋", screen: [390, 844], small: [158, 158], medium: [338, 158], large: [338, 354] },
  { name: "6.7 吋", screen: [430, 932], small: [170, 170], medium: [364, 170], large: [364, 382] },
  { name: "認不得的機型", screen: [0, 0], isPhone: false, small: [148, 148], medium: [321, 148], large: [321, 324] }
];
const LONG = {
  a: "幫我整理這學期所有微積分講義並出一份模擬考",
  b: "Refactor the ClaudeUsage widget layout engine",
  c: "🎉🎉🎉 專題報告最終版真的最終版 v12",
  d: "x"
};
const offline = () => { throw new Error("offline"); };
const CASES = [
  ["一般", {}],
  ["名稱很長", { names: LONG }],
  ["兩個聊天", { log: TWO }],
  ["一個聊天", { log: [entry(0.3, "a")] }],
  ["只有其他", { log: [entry(2)] }],
  ["今天沒有紀錄", { log: [] }],
  ["估算關閉", { settings: { chatBreakdown: false } }],
  ["用完", { used: [100, 100] }],
  ["很高", { used: [86, 97], samples5: [{ t: NOW - 60 * MIN, p: 20, r: R5 }] }],
  ["斷線", { handler: offline }],
  ["金額很大", { extra: { is_enabled: true, monthly_limit: 500000, used_credits: 123456, utilization: 25, currency: "TWD" } }],
  ["沒開額度", { extra: { is_enabled: false } }]
];

for (const dev of SCREENS) {
  test(`不裁切：${dev.name}（中 ${dev.medium.join("×")}、大 ${dev.large.join("×")}）`, async () => {
    for (const [name, o] of CASES) {
      for (const [family, param] of [
        ["medium", null], ["medium", "B"], ["large", null], ["medium", "明細"], ["small", null], ["small", "明細"]
      ]) {
        const env = widgetEnv(family, param, { ...o, screen: dev.screen, isPhone: dev.isPhone });
        await run(env);
        assert.deepEqual(clipping(env.setWidget, ...dev[family]), [], `${name}／${family} ${param || ""}`);
      }
    }
  });
}

test("量測工具本身有效：放不下的小工具會被抓出來", async () => {
  const env = widgetEnv("large", null);
  await run(env);
  assert.ok(clipping(env.setWidget, 321, 290).length > 0);
  assert.ok(clipping(env.setWidget, 250, 324).length > 0);
});
