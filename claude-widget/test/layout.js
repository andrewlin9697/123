// 粗估小工具排版後的大小，用來檢查 4.7 吋小螢幕會不會被裁切。
// 不是真的 SwiftUI，所以用兩組偏保守的假設各量一次，兩組都要放得下：
//   A：行高 1.2 倍字級、彈性間距至少 8pt；B：中文行高 1.3 倍、彈性間距可以縮到 0。
"use strict";

const { WidgetText, WidgetImage, WidgetStack } = require("./scriptable-mock");

const PROFILES = [
  { name: "A", cjkLine: 1.2, flex: 8 },
  { name: "B", cjkLine: 1.3, flex: 0 }
];
const LATIN_LINE = 1.2;
const isWide = (ch) => ch.codePointAt(0) >= 0x2e80 || /[…⚠️●・]/u.test(ch);

function textWidth(text, size) {
  let w = 0;
  for (const ch of String(text)) {
    if (isWide(ch)) w += size;
    else if (/[%@MW]/.test(ch)) w += size * 0.88;
    else if (/[ .,:!|'ilj]/.test(ch)) w += size * 0.3;
    else w += size * 0.62;
  }
  return w;
}

// 回傳 { w, h }：節點需要的大小；problems 收集「內容比指定大小還大」的地方。
function measure(node, profile, problems) {
  if (node instanceof WidgetText) {
    const size = node.font ? node.font.size : 17;
    const wide = [...String(node.text)].some(isWide);
    const line = Math.ceil(size * (wide ? profile.cjkLine : LATIN_LINE));
    const w = textWidth(node.text, size);
    // 腳本用 minimumScaleFactor = 1 表示「太長就用 … 截斷」（聊天名稱），所以寬度可以縮到很小。
    const scale = node.minimumScaleFactor || 1;
    return { w, h: line, minW: scale === 1 ? Math.min(w, size * 3) : w * scale };
  }
  if (node instanceof WidgetImage) {
    const s = node.imageSize || (node.image && node.image.size) || { width: 0, height: 0 };
    return { w: s.width, h: s.height, minW: s.width };
  }
  if (!(node instanceof WidgetStack)) return { w: 0, h: 0, minW: 0 };
  const main = node.axis === "h" ? "w" : "h";
  let along = 0;
  let alongMin = 0;
  let across = 0;
  let acrossMin = 0;
  for (const child of node.children) {
    if ("spacer" in child) {
      const v = child.spacer === null ? profile.flex : child.spacer;
      along += v;
      alongMin += child.spacer === null ? 0 : v;
      continue;
    }
    const m = measure(child, profile, problems);
    if (main === "w") {
      along += m.w; alongMin += m.minW; across = Math.max(across, m.h);
    } else {
      along += m.h; across = Math.max(across, m.w); acrossMin = Math.max(acrossMin, m.minW);
    }
  }
  const [top, leading, bottom, trailing] = node.padding;
  let w = (main === "w" ? along : across) + leading + trailing;
  let minW = (main === "w" ? alongMin : acrossMin) + leading + trailing;
  let h = (main === "w" ? across : along) + top + bottom;
  if (node.size) {
    if (node.size.width > 0) {
      if (minW > node.size.width + 0.5) problems.push(`寬 ${Math.round(minW)} > ${node.size.width}：${label(node)}`);
      w = minW = node.size.width;
    }
    if (node.size.height > 0) {
      if (h > node.size.height + 0.5) problems.push(`高 ${Math.round(h)} > ${node.size.height}：${label(node)}`);
      h = node.size.height;
    }
  }
  return { w, h, minW };
}

function label(node) {
  if (node instanceof WidgetText) return node.text;
  return (node.children || []).map(label).filter(Boolean).join("｜").slice(0, 60);
}

// 檢查小工具放不放得進 width × height；回傳問題清單（空的代表沒問題）。
function clipping(widget, width, height) {
  const out = [];
  for (const profile of PROFILES) {
    const problems = [];
    const m = measure(widget, profile, problems);
    if (m.h > height) problems.push(`總高 ${Math.round(m.h)} > ${height}`);
    if (m.minW > width) problems.push(`總寬 ${Math.round(m.minW)} > ${width}`);
    out.push(...problems.map((p) => `[${profile.name}] ${p}`));
  }
  return out;
}

module.exports = { clipping, measure, textWidth, PROFILES };
