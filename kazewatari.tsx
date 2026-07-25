import React, { useEffect, useRef, useState } from "react";

/* ============================================================
   風渡り — Kazewatari (watercolor migration, prototype)
   ・操作は「風を描く」のみ。風は青白いインクとして濡れた紙
     （ウェットレイヤー）に堆積し、カールノイズで移流して
     墨流しのように滲み、乾いて消える。
   ・全シルエットはノイズ歪み輪郭＋エッジダークニング。
   ・空と紙はウォッシュ／テクスチャの事前焼き込み。
   ============================================================ */

const ARRIVAL_WINDOW = 16;
// 三日間の渡り：ステージ定義
const STAGES = [
  { name: "一日目・海渡り", dur: 90,
    gust: { n: 2, warn: 3, blow: [6.5, 9], fx: -160, fy: 50, turb: 95 },
    hawk: { windMult: 1, catchMax: 1, always3: false, endBoost: false, baseIv: [16, 24], nightIv: [7, 11], spd: 105, endRate: 1 },
    cloudMult: 1, regenMult: 1, drafts: false, fog: false, lightning: false, rain: false, nightFloor: 0, panic: 1 },
  { name: "二日目・山越え", dur: 100,
    gust: { n: 2, warn: 3, blow: [6, 8], fx: -68, fy: 263, turb: 120 },
    hawk: { windMult: 0.75, catchMax: 2, always3: false, endBoost: true, baseIv: [15, 22], nightIv: [7, 11], spd: 105, endRate: 1 },
    cloudMult: 1, regenMult: 1, drafts: true, fog: true, lightning: false, rain: false, nightFloor: 0, panic: 2 },
  { name: "三日目・嵐の夜", dur: 110,
    gust: { n: 4, warn: 2, blow: [5, 7], fx: -480, fy: 150, turb: 285 },
    hawk: { windMult: 0.5, catchMax: 3, always3: true, endBoost: false, baseIv: [9, 13], nightIv: [9, 13], spd: 210, endRate: 2 },
    cloudMult: 1.5, regenMult: 0.8, drafts: false, fog: false, lightning: true, rain: true, nightFloor: 0.45, panic: 3 },
];
const SCROLL = 46;
const MAX_STROKES = 6;
const WIND_MAX = 185;
const WIND_COST = 0.085;   // 1pxあたり
const WIND_REGEN = 13;     // 回復強化
const WET_DOWN = 4;        // ウェットレイヤー縮小率
const VW = 800, VH = 600;  // 仮想解像度（全デバイスで物理挙動を同一にする）

const SKYSETS = [
  [ // 一日目：海渡り
    ["#f7cfa6", "#f3e3c8", "#cfe0d6"],
    ["#9fc6dd", "#cfe5e8", "#eef2e2"],
    ["#e98a62", "#f2bd85", "#8e7ca6"],
    ["#1f2c4c", "#36456a", "#181f33"],
  ],
  [ // 二日目：山越え（澄んだ寒色）
    ["#adc8dc", "#d6e5e6", "#e8eedd"],
    ["#8fbcdc", "#c8e0e6", "#dce8d8"],
    ["#d98e6a", "#e8bb8d", "#7a7aa0"],
    ["#1c2a44", "#2f4060", "#141c2e"],
  ],
  [ // 三日目：嵐（全フェーズ鉛色）
    ["#8e99a8", "#a8b0ba", "#6f7886"],
    ["#6f7b8c", "#8b94a2", "#565e70"],
    ["#565870", "#6e6884", "#3c3f54"],
    ["#232a3c", "#303a52", "#121826"],
  ],
];
const HILLSETS = [
  ["#b8c9b4", "#9db9b0", "#7e9aa0", "#2a3450"],
  ["#9fb4ae", "#7d99a0", "#5d7886", "#222c44"],
  ["#4a5668", "#3c4858", "#303c4e", "#161e2e"],
];
const PHASE_NAME = ["朝", "昼", "夕", "夜"];

// ---------- utils ----------
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const smooth = (t) => t * t * (3 - 2 * t);
const hex2rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (h1, h2, t) => {
  const a = hex2rgb(h1), b = hex2rgb(h2);
  return `rgb(${Math.round(lerp(a[0], b[0], t))},${Math.round(lerp(a[1], b[1], t))},${Math.round(lerp(a[2], b[2], t))})`;
};
const mixA = (h1, h2, t, alpha) => {
  const a = hex2rgb(h1), b = hex2rgb(h2);
  return `rgba(${Math.round(lerp(a[0], b[0], t))},${Math.round(lerp(a[1], b[1], t))},${Math.round(lerp(a[2], b[2], t))},${alpha})`;
};

// 1次元の周期ノイズ（輪郭歪み用）
const n1 = (seed, a) =>
  Math.sin(a * 3 + seed) * 0.5 + Math.sin(a * 5.3 + seed * 1.7) * 0.3 + Math.sin(a * 8.1 + seed * 2.3) * 0.2;

// カールノイズ（移流の速度場、発散ゼロ）
function curl(x, y, t) {
  const e = 1.4;
  const pot = (px, py) =>
    Math.sin(px * 0.10 + t * 0.45) + Math.cos(py * 0.13 - t * 0.36) +
    Math.sin((px + py) * 0.06 + t * 0.21) + Math.sin(px * 0.045 - py * 0.075 + t * 0.3);
  const dx = (pot(x + e, y) - pot(x - e, y)) / (2 * e);
  const dy = (pot(x, y + e) - pot(x, y - e)) / (2 * e);
  return [dy, -dx];
}

// ノイズ歪みブロブ（エッジダークニング込み）
function drawBlob(ctx, cx, cy, r, seed, wob, fill, fillA, edge, edgeA, ry = r) {
  const N = 16;
  ctx.beginPath();
  for (let k = 0; k <= N; k++) {
    const a = (k / N) * Math.PI * 2;
    const rr = 1 + 0.15 * n1(seed + wob, a);
    const x = cx + Math.cos(a) * r * rr;
    const y = cy + Math.sin(a) * ry * rr;
    k === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.globalAlpha = fillA;
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.globalAlpha = edgeA;
  ctx.strokeStyle = edge;
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

// 雲用：低解像度のソフトグラデ塊（拡大描画で輪郭が自然にぼける）
function makeCloudSprite(rgb) {
  const c = document.createElement("canvas");
  c.width = 64; c.height = 64;
  const g = c.getContext("2d");
  const rg = g.createRadialGradient(32, 32, 4, 32, 32, 30);
  rg.addColorStop(0, `rgba(${rgb},0.55)`);
  rg.addColorStop(0.6, `rgba(${rgb},0.28)`);
  rg.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = rg;
  g.fillRect(0, 0, 64, 64);
  return c;
}

// ---------- 性格 ----------
const TYPES = {
  normal:   { jp: "ふつう",     max: 55,  lag: 7,  coh: 1.0,  bonus: 0 },
  hasty:    { jp: "せっかち",   max: 185, lag: 0,  coh: 0.04, bonus: 15 }, // 群れをほぼ無視する一匹狼
  easy:     { jp: "のんびり",   max: 28,  lag: 38, coh: 1.1,  bonus: 15 }, // 完全な介護対象
  leader:   { jp: "リーダー",   max: 60,  lag: 6,  coh: 1.0,  bonus: 15 },
  timid:    { jp: "臆病",       max: 60,  lag: 8,  coh: 1.0,  bonus: 15 },
  windr:    { jp: "風読み",     max: 60,  lag: 8,  coh: 0.5,  bonus: 15 },
  nighteye: { jp: "夜目",       max: 56,  lag: 8,  coh: 1.0,  bonus: 15 },
  singer:   { jp: "旅の歌い手", max: 46,  lag: 11, coh: 1.0,  bonus: 15 },
};
const SPECIALS = ["hasty", "easy", "leader", "timid", "windr", "nighteye", "singer"];
function pickType() {
  // 個性は合計約30%
  const r = Math.random();
  if (r < 0.045) return "hasty";
  if (r < 0.09) return "easy";
  if (r < 0.135) return "leader";
  if (r < 0.18) return "timid";
  if (r < 0.225) return "windr";
  if (r < 0.2625) return "nighteye";
  if (r < 0.3) return "singer";
  return "normal";
}
// 彩度設計：通常＝白基調にうっすら色味、個性＝色相固定のパステル
function birdColor(type) {
  let h, s, l;
  if (type === "hasty") { h = 12; s = rand(32, 42); l = rand(68, 74); }            // 珊瑚
  else if (type === "easy") { h = 150; s = rand(30, 38); l = rand(62, 70); }       // 白緑
  else if (type === "leader") { h = 44; s = rand(34, 42); l = rand(66, 72); }      // 淡黄
  else if (type === "timid") { h = 275; s = rand(30, 38); l = rand(70, 76); }      // 薄紫
  else if (type === "windr") { h = 205; s = rand(30, 38); l = rand(70, 76); }      // 白藍
  else if (type === "nighteye") { h = 258; s = rand(34, 42); l = rand(66, 72); }   // 藤色
  else if (type === "singer") { h = 185; s = rand(34, 42); l = rand(62, 68); }     // 浅葱
  else { h = rand(0, 360); s = rand(4, 10); l = rand(78, 88); }                    // ほぼ白
  return {
    h, s, l,
    body: `hsl(${h} ${s}% ${l}%)`,
    wing: `hsl(${h} ${Math.min(s + 6, 60)}% ${l - 10}%)`,
    edge: `hsl(${h} ${Math.min(s + 8, 65)}% ${Math.max(l - 14, 30)}%)`,
    bleed: `hsla(${h} ${s}% ${l}% / 0.3)`,
  };
}

// ---------- 手描き素材（N画・base64埋め込み） ----------
const ART_PNG = {
  down: "data:image/png;base64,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",
  mid: "data:image/png;base64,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",
  up: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFgAAABYCAYAAABxlTA0AAABamlDQ1BJQ0MgUHJvZmlsZQAAeJx1kL1Lw1AUxU+rUtA6iA4dHDKJQ9TSCnZxaCsURTBUBatTmn4JbXwkKVJxE1cp+B9YwVlwsIhUcHFwEEQHEd2cOim4aHjel1TaIt7H5f04nHO5XMAbUBkr9gIo6ZaRTMSktdS65HuDh55TqmayqKIsCv79u+vz0fXeT4hZTbt2ENlPXJfOLpd2ngJTf/1d1Z/Jmhr939RBjRkW4JGJlW2LCd4lHjFoKeKq4LzLx4LTLp87npVknPiWWNIKaoa4SSynO/R8B5eKZa21g9jen9VXl8Uc6lHMYRMmGIpQUYEEBeF//NOOP44tcldgUC6PAizKREkRE7LE89ChYRIycQhB6pC4c+t+D637yW1t7xWYbXDOL9raQgM4naGT1dvaeAQYGgBu6kw1VEfqofbmcsD7CTCYAobvKLNh5sIhd3t/DOh74fxjDPAdAnaV868jzu0ahZ+BK/0HFylqvLiAv9gAAA6JSURBVHja7ZxtcFTXecf/59y7r1q9oRUIISFpMUYtSBiQwZFdEMVpppl6Yns6jttvzkysQYjVGAePm2Y6msaNWwLCEjKtUlM3ZaaNqZ2Z1u3UTCbENgEKWEEW7wILWPZF6GW12r13996995zTD7CU8BKQdmEXpP8XzWi0R/f+7nP+5znPc+5KyD2Rnp6e2vLycqO3t1fHQy4p1y7o448/rl25cuVHnmrPdxufbnTW1dV9tX//fnUGcGZEX3jhhd21i2q/Nqtklnvu3Llft1gs325sbLQsXbr0xIEDB/QZwGno7bffXl5WVvajsrIyapomrFYrKisrCwuLCr/OGPvWmjVrxvbu3XviYQJMc+lirFbrc0WFRTIBAQBwzmGaJuaVz0NTU9PvPfbYY//W1dX171u3bq2aATyVi6H0aZvNdsvvGWOwWWxYsXwFVq5c+af5+fmfb9u27U9mAE9CXV1dBYSQRZJ0e9figoNzjvmV8/HM08/Md7vdP+/o6Hh9BvC9q4JSWnYnwDdGc3FxMRobGy3l5eVbOzo6tra3t9MZwHe3B4/lqiCEuCtkp8OJJxueRGVl5etFRUU7chWynCsXwjmvttvtuFsE3/D3sNvtWLF8BYQQLZxzFcAbMxF85wiuuPZzMg8FNpsNy55YBrfbvbmjo6NlBvDv8GAAIITc1SJuhpyXl4dlTyxDXl7etu3btzfNAL69Cqb6QcYYSkpKsPj3F9sppbvefffdshnAt8o5mci9HeSqqipUVVV5DMPYPgP4VlmEEBBCgBAyVR/HwscWwul0vtzZ2fnyDOAbJIQgQghwztPJRFBcXIya6hoIId7u7u4umQF8TYQQJoSAaZrppnvweDxwu93VjLHvzwD+/whWhRDQdX3KFnFtHDgcDlRXV4NSur6rq2vpDOCrETwKAJquZWLTgsqKSrjdbgeAt7O5y8ulRW4QAFRFzcRsgMViQdX8KkiS9MezZs16cSaCCTkHAIqiIJ107cYonjdvHoqKigBgU3t7uzytAXPOT5imaSqqAsMw0vLhVBRbLVbMLp0NIURDaWnpwmkN2Gq1fkUI8em6DjWupg0YAAQEiouLYbPZLIyxJ6c14Obm5rgQ4rAQApHxSEYAp+oUsiyDELJ8ui9yoJT+txACI6MjmZwZkCQJQoj6aQ84mUzuY4yNj4+Pp50Pp3xYkqRUjbl8z5491mkN+LXXXgsRQvbquo5wODyp2vAdMhOktt+EEOulS5cs0xrwNd98nzEmgqFgRsZjjIExBgCJhoYGfdoDttlsv2KMHR0bG0MikUjLJgghUJSraR8IAmvXrjWnPeDm5maDENIRj8cRGgqlZROEEARDwaslUJBPsnE/Gdnd7Ny5sxjAZlmW56iqepFzftBms/W1traOTWW8OXPmfBgKhT7z+/1r5lfOn1IUE0KgaRqGhoZgmuaQYRj//NAC1jRtW319/SsLPAtwZfgKLly4gLGxsWBnZ+dhWZb/U5blvc3NzaF7LkoMDrqsVuuHIyMjq4eGhkhFRUXKRyeT8iEUCkFRFBBCwpzz57Zu3XrK4XCc3rBhg/LASgDpDtDV1fWUzWbbv/oPVsuFhYXXF5bx8XEEAgGEhkJQFGWYEPI/lNKflpaWHnjppZeSdxhrGefcm5eXt65iXsUcTdeskUgETWuacC/nJW6UJEk4dOgQNF3DksVLEIvF4PP5eGQicsEwjIOU0v+glO6937DTBrx9+/YfL1iw4Hsrlq/4rW4EpfT6IhMMBREKhTA6OgohxHFK6S8AfEIp/aKlpWW8p6fHqet6u8Vi2eDxeJyeGg9cLheSySROnDgBj8eD/Pz8SQEmhCASicDpdMJut4OAwGQmYrEY/AE//H4/VFU9I6h4TybyP7W0tIznKuCfLa1f+u3a2trbTmNCCCilMAwDIyMjCA2FEA6HEYvFwBgLUEqPcc5LS0pKVtUtqUNpaemNuSsIIVNuI1FKkerz3fzg4/E4AsEALl68iGg0OgDg+xs3bvwopwDv2LGjJplMdj/11FPfrKmuuatPpk7tJBIJjIyMIBAMIBKJwGazoWFFAwoKCibttelkGJIkQVEUnDt3DhcuXgDn/CdWq/WN5ubmiawD3rFjxxuyLP+gsLDQuXzZcsnlct3zFE5FtRACalyFLMmw2WxpNTzTAU0pxSXfJQwMDCAaje4H8PLGjRuDWQPc3d39OOe8r25JnWPhwoXX9/1TvcF0Pp8pSZKESCSCvi/7MDo6esw0zec2bdoUyMpGgzH2YmlpqcPj8aQN52aPzJYYYygqKkLDigaUlpYukyTpX3ft2pWfFcCc86/Nnj170qlTrosxBpfLhSeWPoHi4uLViqK8l26radKAe3p6LJIkLZhVPAuPohhjKCwsRH1dPfLy8l4qKSl59YEC1nXdQSkttNlsj1T03gx5zpw5WPT4InDOf9DV1VX6wAAnk0mrLMvWR80eboFsXj1MOLds7lzO+XenmhBMtVQl3ZgBPIoSEJBlGeXzymGxWP66u7t73zvvvLP6vgNWFEUxTfPMkaNHMtJ1yGVxzuEucaO8vJw2NTU15eXl7d2+ffv6+wq4vb1dI4T82fDw8OXx8fFHO4qvnXNzOp364sWL8fzzz9vdbvfOzs7OV+51jKmmIOPkqvAoixACXdfBGLMFg0GcOnUKmqYphBB2XwEzxigAcre6ASEEBASEkjtOwVxeKCmlGB0bhd/vJ8FgEIqi7JNlebPX6/3NfQUcDoeVoqIifzwRn3cLUEJACQUXHMlkEpqmIR6PQ0/q12sNzGSwWCxwu91wOp23QKaUwjTNKfl7qqCUiaIRYww+nw+6rv8vpXR3JBL5SXt7+6T6elOe452dnbsqKiq+s2rlqusgNE1DZCKCyHgEE9EJqKoKXddhmuZvFXJSB62dDifWrFkDh8NxHTIhBKdPn0ZCS+DmGvO9eOa5c+cgyRI8NZ601gdJknDx4kV80fvFeUmSlk21MD/lbaAQ4pNEIvEd0zQRU2LwX/ZjeGQYExMTJuc8SCkdJIT4CSE+IcQ4pTQOwCWEqABQRSldlTSSczRNQ15eHhhjoJTi1KlTOHnqJBobGyftl4Zh4PxX56GqKjjjuFON+l6sYSI6gdNnToMx9lder3fKXY8pP+Kenh4L59zrcrm+EYlExgzDuCjLcr8syydN07zo9Xqjd5kBa2VZ/kVZWZn0ZMOTsFgsCAQC+PWBX6O2thb1dfVT6sNd9l/GkSNHYLfbse4P12GyO05KKZLJJHp7e+EP+n/W5m37c0KIeOCAM6Hu7u4tsixvnls2VyxZsgSf7/+cEEKwtmlt6jzZ5Kc2lXDo8CFcunQJq1auQk1NzT0/qBTcY33HcPny5WN2u/2PmpubRx94NS1Tmj179l8YhvFDf8CvffrZp0RVVdTX1addpfPUeK53le9lHEIIZFnGRHQCR784Cr/f32/l1hfThZv1CL4hktcD2FldVY3ly5ennQFwzrFv3z4wzvDsumchyRIg7ryYGaYBn8+H8+fPIxaLfWyz2Zonc8wgZyMYAPbs2SNxzr/hcDjw+OOPZ6RtJMsyXPku6LqOZDIJclMcpfpxQgj4A34cPnwYfX19Q4qibAqHwy9mCm5aWUSmNDIy8oIkSd+qrKyEy+XKSP5KCIHVagXjDKZp3rLhSSQSGLoyhEAggOHh4Rhj7O8JITu8Xq8/0/eXVcA9PT0WXdffKCgogMfjyWjT0263A+IqbNM0kUgkMDExgdGxUYyOjiIajUYB/JcQYktbW9uX9+seswpY07RnJElqKJ9bDqfDmdGWfWpH19/fD5OZiEajMAzDJ4Q4SgjZK8vyL1taWgbv9z1mFTCl9CW73U4qKioyXpNQFRVCiMSV4SufEUIOUkp/ZbPZjmfyzENOA+7o6HBwztcVFBSgoKAgo/ZgGEbqTaVPvV7vN7MaRNn6x3a7fSGAmlJ3aUaL9pRSxOPx1OHtA1mvyGXrH3POl9ntdnlWyayM2gMhBOFwGPF4nEuS9MtsA86aRQghVjidTuS78jMKWAiBK8NXwDk/MzY21jdtI5gxttjlciGT7X9KKaLRKK61sn7e3t6uTUvAHR0dDgDV+a78jPb0CCHwXfZBURSVUro7F8oAWQFstVpnE0Jm5xfkZxSuoioIhUKglH7Y2to6MG0BCyEqLBaLy5Xnyqg9DA4OIhqNxgkhP0aOKFseXJ462p8JwJRSRCIRBINBEEL+sbW19eS0Bsw5r3Q4HJk7nSmAgYEBxGIxnyzLP0IOKSuAGWMlk/ki0LvVHHx+H4KhoJBl+fX169cPT3vAAAqsFmvaGQSl9Po7FoZhvL9hw4YPkWPKCmBCiPN2XyU+2ayBc46Tp05ifHz8hMVi+R5yUNmKYIcsy7d0GiYbvQMDA/D7/VFK6Sv36z23h3KrLCBMSikEprbASZIEn8+HgXMDghDS2tra+gVyVNmxCJD4VINXkiRcuXIFJ06egK7rP2xtbd2NHFa2sgiFcz5pi5AkCcMjw+j7sg+qqv5DW1tbO3JcWbEIQsi4YRiTsohU5PZ92YdoNPpTu93uTefEzSMNmHMe1DV9UnD9AT+OHz8OVVXfs9vtLc3NzQYeAmUri7iU0BJ33cWlXnMdHBxEb28vVFX9u3A43PywwM1mBAc0TdOFELbfBVcIgbMDZ3HmzJkJzvlrXq/3fTxkykoEj42NBXVdH2aM3XY3lzqA3d/fj5MnTx41TXPdxo0bHzq4WQO8ZcsWJZlMfnW7b7uWJAmqquLAwQP87PmzXQCebWtr68VDqmz15ISmaf2JRKIpVbJM+e3w8DB6f9N7PhwOb9q8efPHeMiVtZ6cpmmHJiYmroMlhOD0mdM4cvTIvwwNDT3zKMDNZgQjFosdGh0bVRYtWuRSFAX9x/vPDg0N/eWrr776EWaUmf3GBx988DcHDxyc2L1799+++eabxTNIMqz29vaCt956q+FRvsf/A+gC/fHTZxypAAAAAElFTkSuQmCC",
  leaderDown: "data:image/png;base64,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",
  leaderMid: "data:image/png;base64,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",
  leaderUp: "data:image/png;base64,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",
  hawkOpen: "data:image/png;base64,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",
  hawkClosed: "data:image/png;base64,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",
  note1: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAACj0lEQVR42u2ZPYsTQRjH/zN7waAogYPYBAS5VBoki2ksr7L0g1hZWIXJzJAPYGPllxBsBS2FSSpTpZBIyoPzIuaFxOzY7IYlZpPdzc7sBfZfLbuZl988L/PMBChUqJARdTqd7zbGoaY61lo/OXkrMMY802OQ2wYgpaS3BkAI8blWq11Wq9VYv1dKJQY5M2zhL+PxODZAq9X6z3qHQKjJ2Wut36dtG8AcckOjAJzzGwCYTCbGICgsaDabwZQlrAAsFouj2odjIw+Am+l0aiwt2wD4tlwuj+4kygqm0ygIIZ+01i/DOT6sSqWCer2eun/jAOv1+oxSGpnPGWMzpVQ5jr/nEgOU0qd+SnUjSoe7UkoaACqlEGWtXAA8z+v5jy/i1EFhkK1+8gGQUn7wd+VnxxR0/X5/53sr+4AfzM+TtpnP5/m7kL/6KwAXSdsNBoNNlRqVBFJlofCGQgjRQgjnwOpPANxPOk6pVNo7+dgA2ztgo9FAuVwOVodsf98x4G8A50kBVqsVAKxS7wOMsTUAsi83b39TSu2q5a8BPE5wIbDWWgeLcSfViYwx5jmOA9d1U/n9cDjclNGO43zUWr8CcMk5/xrX4nFOZSSqA9d14TjO0QGslAKlm3m84Zy/s3KtksXkAxcLbUKvrdwLJa1HElSSD40DmLrL8d3oXrfbfWTFhbJWs9kEALTb7Z8nCRAUZFlbeBfAH1MAWcfWTgAp5YMk9Xjeojhx0YjiS5sYbDQa2QEQQjgm3Ojq6sqeC0kpaZYQoeKMWosBQsivrCB6vR4opRdWg1gIca61fnssRNCec/4j86NqklNY0jweTDxrt0kFsF0r7YNJ80+LNYCI0xMB4FFKy5zzvyhUqJA1/QPnIhjSAHptcAAAAABJRU5ErkJggg==",
  note2: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAADE0lEQVR42u2Yv2sTYRjHn+dNK1naKqbiomRw6ZDF5sBFEApuIiLoIoIgBFdHse+9vAcdurjagi5tsgSXxFX/gN47CR26eBShLaEQCR1aau5xyZVrerm75O5NW73v9t4l772f9/n5vgCZMmXKlOl/FuqamHNOjDFwXffUcyklXgqAZrNJQc83Nja6iJjzxkT00bKsNxcKQAjhzs/Px5p7f38fHMc5GTPGJoUQf+J+a0IHABHF3phCoQCFQuFkrJQ65pz7f/JaSvlprBYwTZPK5XIqc21vb0Or1RoYQ6gheB8hYiMtgD7LglLqFARLPa0himKxqCUx7O7unnnGNHznruM4YNv2mRSaVJ1OZzxB7Dcx5/wknRqGkWjeg4MD2Nvbu6IdIASmBQCzSWBWV1ePtQEsLS1dPzo6CoO50V+t41onyH1SBzg8PLw3qnUWFxdfIOLaIKB2uw1EpBcAEb8i4uNR/mtZ1joArPuqOXNdt+uNZ2Zm9HeGpmmSrrmFED/8LhfLAt4fGGMLQojv59k2E1EJANxIAG/RfT74rdFogFIKAOC3lPLaeUBIKXOhhYxzToZhBGYERITeu6tBpuScPzkPKNa/+DgyDONMv88Ye6DR/x9GAiQ9tBDRzaA0l5LyoQArKyuTo1bGWq1GPRd7mvZx0bc5zwdtzgQAQKVSOV5eXoa5ubmhJ5+amgLO+SsiysU5J/e5XU4IEdnxIeL9UACvUUpQwD6H1AaLiN7n83kolUr9r7ve6SvMekR0CwDeaWslyuUy2LYduONEFNrneO+q1SptbW0NBGGMOaFBLKXEoEUkVdzYmp6eBsMwIChFAwBsbm7WI7OQLohhgf0QQog7AAD1er0bK41eQIhnsQpZEgjbtlO/cfNB3B4awA8RBRK1+J2dnZEhisUiENEsAPxMdC80KLCIqGtZVmRHm+QsrJQCRDSFEHJsF1tpQiilgIjeSik/pN4LDXN0HDUx9CpwR0szNy4IxtiXRDGQtjvFKXAebFR2GztA2JWKd/fZ05qU8iVcBnHOfw3KdJkyZfrH9RdNvHL3qXyTJQAAAABJRU5ErkJggg==",
};

// グレースケール素材への着色：multiplyで陰影を保存→destination-inで透過復元→滲みを焼く
function tintArt(img, color, size, fit, bleed) {
  const t = document.createElement("canvas");
  t.width = size; t.height = size;
  const g = t.getContext("2d");
  const k = fit / Math.max(img.width, img.height);
  const w = img.width * k, h = img.height * k;
  const ox = (size - w) / 2, oy = (size - h) / 2;
  g.drawImage(img, ox, oy, w, h);
  g.globalCompositeOperation = "multiply";
  g.fillStyle = color;
  g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = "destination-in";
  g.drawImage(img, ox, oy, w, h);
  const out = document.createElement("canvas");
  out.width = size; out.height = size;
  const og = out.getContext("2d");
  og.shadowColor = bleed;
  og.shadowBlur = 7;
  og.drawImage(t, 0, 0);
  return out;
}

const bakeBirdArt = (imgs, col) =>
  imgs.map((im) => tintArt(im, `hsl(${col.h} ${col.s}% ${Math.min(96, col.l + 12)}%)`, 88, 74, col.bleed));

// 音符（純ベクター描画：白フチ＋淡浅葱。v=0で♪、v=1で♫）
const makeNoteP = (b, v) => ({
  x: b.x + rand(-10, 10), y: b.y - rand(6, 16),
  vx: rand(-16, 22), vy: rand(-34, -20),
  t: 0, rot: rand(-0.5, 0.5), tw: Math.random() * 6, v: v ? 1 : 0,
});
function drawVecNote(ctx, x, y, rot, alpha, scale, v) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const stems = () => {
    ctx.beginPath();
    if (v) {
      // ♫：2本の符幹＋連桁
      ctx.moveTo(-3, 7); ctx.lineTo(-3, -9);
      ctx.lineTo(7, -7); ctx.lineTo(7, 9);
    } else {
      // ♪：符幹＋旗
      ctx.moveTo(1.5, 7); ctx.lineTo(1.5, -10);
      ctx.quadraticCurveTo(8, -9, 10, -3);
    }
  };
  const heads = () => {
    ctx.beginPath();
    if (v) {
      ctx.ellipse(-6.5, 8, 4.5, 3.4, -0.3, 0, 7);
      ctx.moveTo(8, 10);
      ctx.ellipse(3.5, 10, 4.5, 3.4, -0.3, 0, 7);
    } else {
      ctx.ellipse(-3.5, 8, 5.5, 4, -0.3, 0, 7);
    }
  };
  const COL = "hsl(186, 52%, 56%)";
  // 白フチ
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 6;
  stems(); ctx.stroke();
  ctx.lineWidth = 5;
  heads(); ctx.stroke();
  // 本体（淡浅葱）
  ctx.strokeStyle = COL;
  ctx.lineWidth = 2.6;
  stems(); ctx.stroke();
  ctx.fillStyle = COL;
  heads(); ctx.fill();
  ctx.restore();
}

function bakePaper() {
  // overlay合成用の紙目：中間グレー128を基準に、明暗両方の粒と繊維で凹凸感を出す。
  // overlayは128を境に暗部を暗く・明部を明るくするので、明暗を両方入れて視認性を上げる
  const c = document.createElement("canvas");
  c.width = 512; c.height = 512;
  const g = c.getContext("2d");
  g.fillStyle = "#808080";
  g.fillRect(0, 0, 512, 512);
  // 粒（明暗両方・目を細かく：サイズ1/3・数を増やして密度維持）
  for (let i = 0; i < 19000; i++) {
    const dv = (Math.random() - 0.5) * 130;
    const v = Math.round(128 + dv);
    g.fillStyle = `rgba(${v},${v},${Math.round(v * 0.99)},${0.4 + Math.random() * 0.45})`;
    g.fillRect(Math.random() * 512, Math.random() * 512, Math.random() * 1, Math.random() * 1);
  }
  // 繊維の筋（明暗両方・細かく）
  for (let i = 0; i < 660; i++) {
    const dv = (Math.random() - 0.5) * 110;
    const v = Math.round(128 + dv);
    g.strokeStyle = `rgba(${v},${v},${v},${0.2 + Math.random() * 0.3})`;
    g.lineWidth = Math.random() * 0.6;
    g.beginPath();
    const x = Math.random() * 512, y = Math.random() * 512;
    g.moveTo(x, y);
    g.quadraticCurveTo(x + rand(-5, 5), y + rand(-5, 5), x + rand(-9, 9), y + rand(-9, 9));
    g.stroke();
  }
  return c;
}

function bakeSky(stage, phase) {
  // 低解像度のウォッシュ重ね塗りを事前生成
  const c = document.createElement("canvas");
  c.width = 480; c.height = 270;
  const g = c.getContext("2d");
  const [top, mid, bot] = SKYSETS[stage][phase];
  const grad = g.createLinearGradient(0, 0, 0, 270);
  grad.addColorStop(0, top);
  grad.addColorStop(0.55, mid);
  grad.addColorStop(1, bot);
  g.fillStyle = grad;
  g.fillRect(0, 0, 480, 270);

  // 横方向のウォッシュ帯（境界をノイズで割る）
  const bands = [
    { y: 70, col: top, a: 0.30 },
    { y: 150, col: mid, a: 0.26 },
    { y: 215, col: bot, a: 0.3 },
  ];
  for (const b of bands) {
    const seed = Math.random() * 30;
    const edge = [];
    for (let x = -10; x <= 500; x += 30) edge.push([x, b.y + n1(seed, x * 0.02) * 22]);
    g.beginPath();
    g.moveTo(-10, 300);
    g.lineTo(edge[0][0], edge[0][1]);
    for (let i = 1; i < edge.length - 1; i++) {
      g.quadraticCurveTo(edge[i][0], edge[i][1], (edge[i][0] + edge[i + 1][0]) / 2, (edge[i][1] + edge[i + 1][1]) / 2);
    }
    g.lineTo(edge[edge.length - 1][0], edge[edge.length - 1][1]);
    g.lineTo(500, 300);
    g.closePath();
    g.globalAlpha = b.a;
    g.fillStyle = b.col;
    g.fill();
    g.globalAlpha = 1;
    // 縁ストロークは廃止：低解像度焼き→拡大の補間で境界は自然に溶ける
  }
  // にじみの斑
  for (let i = 0; i < 5; i++) {
    const x = rand(40, 440), y = rand(20, 230), r = rand(30, 80);
    const rg = g.createRadialGradient(x, y, r * 0.2, x, y, r);
    const tint = Math.random() < 0.5 ? top : bot;
    rg.addColorStop(0, mixA(tint, "#ffffff", 0.3, 0.12));
    rg.addColorStop(1, mixA(tint, "#ffffff", 0.3, 0));
    g.fillStyle = rg;
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  return c;
}

function makeBird(x, y, joining, sprites, forceType) {
  const type = forceType || pickType();
  let col, spr;
  if (type === "normal") {
    const e = sprites.normal[Math.floor(Math.random() * sprites.normal.length)];
    col = e.col; spr = e.frames;
  } else {
    const e = sprites.special[type];
    col = e.col; spr = e.frames;
  }
  return {
    x, y,
    vx: joining ? rand(110, 150) : rand(20, 50),
    vy: rand(-12, 12),
    type, col, spr,
    flap: Math.random() * Math.PI * 2,
    flapSpd: rand(7, 10),
    panic: 0,
    wob: Math.random() * 1000,
    songT: rand(0.5, 3), sing: 0, glow: 0, ang: 0, notes: [],
    size: type === "leader" ? 1.25 : type === "easy" ? 0.8 : type === "singer" ? 1.1 : 0.95,
    arrived: false,
  };
}

// ---------- BGM（Web Audio直合成。3曲・ループ演奏） ----------
const SOUND_ICONS = {
  on: "data:image/png;base64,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",
  off: "data:image/png;base64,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",
};

const BGM_TRACKS = {
  umi: {
    title: "うみわたりのうた", bpm: 67, loopSec: 28.8,
    melodyInst: "flue",
    melody: [[0.0,84,0.9,76],[0.9,81,0.6,68],[1.5,79,0.3,60],[1.8,81,1.8,70],[3.6,82,0.9,74],[4.5,86,0.6,68],[5.1,84,0.3,60],[5.4,86,1.2,72],[6.6,77,0.6,62],[7.2,79,0.9,74],[8.1,76,0.6,66],[8.7,79,0.3,60],[9.0,84,1.8,72],[10.8,81,0.9,72],[11.7,77,0.6,64],[12.3,79,0.3,58],[12.6,81,1.8,66],[14.4,86,0.9,78],[15.3,81,0.6,70],[15.9,86,0.3,64],[16.2,88,1.2,80],[17.4,84,0.6,68],[18.0,86,0.9,82],[18.9,89,0.6,88],[19.5,86,0.3,70],[19.8,84,1.8,64],[21.6,82,0.6,68],[22.2,81,0.6,62],[22.8,79,0.6,56],[23.4,81,0.9,66],[24.3,79,0.6,58],[24.9,76,0.3,52],[25.2,77,1.8,62],[28.5,79,0.3,54]],
    arp: [[0.0,65,0.3,50],[0.6,72,0.3,44],[1.2,69,0.3,47],[1.8,65,0.3,50],[2.4,72,0.3,44],[3.0,69,0.3,47],[3.6,58,0.3,50],[4.2,65,0.3,44],[4.8,62,0.3,47],[5.4,58,0.3,50],[6.0,65,0.3,44],[6.6,67,0.3,47],[7.2,60,0.3,50],[7.8,67,0.3,44],[8.4,64,0.3,47],[9.0,60,0.3,50],[9.6,67,0.3,44],[10.2,64,0.3,47],[10.8,65,0.3,50],[11.4,72,0.3,44],[12.0,69,0.3,47],[12.6,65,0.3,50],[13.2,72,0.3,44],[13.8,74,0.3,47],[14.4,62,0.3,50],[15.0,69,0.3,44],[15.6,65,0.3,47],[16.2,62,0.3,46],[16.5,69,0.3,48],[16.8,65,0.3,50],[17.1,69,0.3,52],[17.4,74,0.3,55],[17.7,77,0.3,58],[18.0,58,0.3,50],[18.6,65,0.3,44],[19.2,69,0.3,47],[19.8,58,0.3,50],[20.4,65,0.3,44],[21.0,67,0.3,47],[21.6,55,0.3,50],[22.2,62,0.3,44],[22.8,58,0.3,47],[23.4,60,0.3,50],[24.0,67,0.3,44],[24.6,64,0.3,47],[25.2,65,0.3,50],[25.8,72,0.3,44],[26.4,69,0.3,47],[27.0,65,0.3,50],[27.6,72,0.3,44],[28.2,74,0.3,47]],
    pad: [[0.0,53,1.8,32],[0.0,57,1.8,32],[0.0,60,1.8,32],[1.8,53,1.8,32],[1.8,57,1.8,32],[1.8,60,1.8,32],[3.6,46,1.8,32],[3.6,50,1.8,32],[3.6,53,1.8,32],[5.4,46,1.8,32],[5.4,50,1.8,32],[5.4,53,1.8,32],[7.2,48,1.8,32],[7.2,52,1.8,32],[7.2,55,1.8,32],[9.0,48,1.8,32],[9.0,52,1.8,32],[9.0,55,1.8,32],[10.8,53,1.8,32],[10.8,57,1.8,32],[10.8,60,1.8,32],[12.6,53,1.8,32],[12.6,57,1.8,32],[12.6,60,1.8,32],[14.4,50,1.8,32],[14.4,53,1.8,32],[14.4,57,1.8,32],[16.2,50,1.8,32],[16.2,53,1.8,32],[16.2,57,1.8,32],[18.0,46,1.8,38],[18.0,50,1.8,38],[18.0,53,1.8,38],[18.0,57,1.8,38],[19.8,46,1.8,38],[19.8,50,1.8,38],[19.8,53,1.8,38],[19.8,57,1.8,38],[21.6,43,1.8,32],[21.6,46,1.8,32],[21.6,50,1.8,32],[23.4,48,1.8,32],[23.4,52,1.8,32],[23.4,55,1.8,32],[25.2,53,1.8,32],[25.2,57,1.8,32],[25.2,60,1.8,32],[27.0,53,1.8,32],[27.0,57,1.8,32],[27.0,60,1.8,32]],
    bass: [[0.0,41,1.5,46],[0.9,48,0.6,38],[1.8,41,1.5,46],[2.7,48,0.6,38],[3.6,34,1.5,46],[4.5,41,0.6,38],[5.4,34,1.5,46],[6.3,41,0.6,38],[7.2,36,1.5,46],[8.1,43,0.6,38],[9.0,36,1.5,46],[9.9,43,0.6,38],[10.8,41,0.9,46],[11.7,48,0.6,38],[12.6,41,1.5,46],[13.5,48,0.6,38],[14.4,38,1.5,46],[15.3,45,0.6,38],[16.2,38,1.5,46],[17.1,45,0.6,38],[18.0,34,0.9,46],[19.8,34,1.5,46],[20.7,41,0.6,38],[21.6,31,1.5,46],[22.5,38,0.6,38],[23.4,36,1.5,46],[24.3,43,0.6,38],[25.2,41,1.5,46],[26.1,48,0.6,38],[27.0,41,1.5,46],[27.9,48,0.6,38]],
  },
  yama: {
    title: "やまごえのうた", bpm: 75, loopSec: 51.2,
    melodyInst: "feltpiano",
    melody: [[0.0,86,1.6,72],[1.6,82,0.8,64],[2.4,81,0.8,58],[3.2,86,0.8,70],[4.0,88,0.8,66],[4.8,89,1.6,74],[6.4,89,0.8,72],[7.2,86,0.8,64],[8.0,82,1.6,60],[9.6,84,0.8,66],[10.4,88,0.8,62],[11.2,79,1.6,56],[12.8,81,1.6,68],[14.4,86,1.6,64],[16.0,82,0.8,70],[16.8,79,0.8,62],[17.6,86,1.6,66],[19.2,85,1.6,74],[20.8,88,0.8,70],[21.6,81,0.8,60],[22.4,76,3.2,54],[25.6,89,0.8,80],[26.4,93,1.6,86],[28.0,91,0.8,72],[28.8,88,0.8,76],[29.6,91,0.8,78],[30.4,84,1.6,66],[32.0,89,1.6,78],[33.6,86,0.8,68],[34.4,89,0.8,70],[35.2,81,0.8,62],[36.0,84,0.8,66],[36.8,77,1.6,58],[38.4,79,0.8,60],[39.2,82,0.8,64],[40.0,86,1.6,68],[41.6,89,1.6,72],[43.2,86,0.8,62],[44.0,84,0.8,58],[44.8,85,1.6,70],[46.4,88,0.8,64],[47.2,86,0.8,56],[48.0,86,3.2,60]],
    arp: [[0.0,62,0.8,46],[0.8,69,0.8,42],[1.6,74,0.8,48],[2.4,77,0.8,44],[3.2,58,0.8,46],[4.0,65,0.8,42],[4.8,70,0.8,48],[5.6,74,0.8,44],[6.4,60,0.8,46],[7.2,67,0.8,42],[8.0,72,0.8,48],[8.8,76,0.8,44],[9.6,62,0.8,46],[10.4,69,0.8,42],[11.2,74,0.8,48],[12.0,77,0.8,44],[12.8,62,0.8,46],[13.6,69,0.8,42],[14.4,74,0.8,48],[15.2,77,0.8,44],[16.0,55,0.8,46],[16.8,62,0.8,42],[17.6,67,0.8,48],[18.4,70,0.8,44],[19.2,57,0.8,46],[20.0,64,0.8,42],[20.8,69,0.8,48],[21.6,73,0.8,44],[22.4,57,0.8,46],[23.2,64,0.8,42],[24.0,69,0.8,48],[24.8,73,0.8,44],[25.6,65,0.4,46],[26.0,72,0.4,48],[26.4,77,0.4,50],[26.8,81,0.4,52],[27.2,65,0.4,46],[27.6,72,0.4,48],[28.0,77,0.4,50],[28.4,81,0.4,52],[28.8,60,0.4,46],[29.2,67,0.4,48],[29.6,72,0.4,50],[30.0,76,0.4,52],[30.4,60,0.4,46],[30.8,67,0.4,48],[31.2,72,0.4,50],[31.6,76,0.4,52],[32.0,58,0.4,46],[32.4,65,0.4,48],[32.8,70,0.4,50],[33.2,74,0.4,52],[33.6,58,0.4,46],[34.0,65,0.4,48],[34.4,70,0.4,50],[34.8,74,0.4,52],[35.2,65,0.4,46],[35.6,72,0.4,48],[36.0,77,0.4,50],[36.4,81,0.4,52],[36.8,65,0.4,46],[37.2,72,0.4,48],[37.6,77,0.4,50],[38.0,81,0.4,52],[38.4,55,0.8,46],[39.2,62,0.8,42],[40.0,67,0.8,48],[40.8,70,0.8,44],[41.6,58,0.8,46],[42.4,65,0.8,42],[43.2,70,0.8,48],[44.0,74,0.8,44],[44.8,57,0.8,46],[45.6,64,0.8,42],[46.4,69,0.8,48],[47.2,73,0.8,44],[48.0,62,0.8,46],[48.8,69,0.8,42],[49.6,74,0.8,48],[50.4,77,0.8,44]],
    pad: [[0.0,50,3.2,30],[0.0,57,3.2,30],[0.0,62,3.2,30],[3.2,46,3.2,30],[3.2,53,3.2,30],[3.2,58,3.2,30],[6.4,48,3.2,30],[6.4,55,3.2,30],[6.4,60,3.2,30],[9.6,50,3.2,30],[9.6,57,3.2,30],[9.6,62,3.2,30],[12.8,50,3.2,30],[12.8,57,3.2,30],[12.8,62,3.2,30],[16.0,43,3.2,30],[16.0,50,3.2,30],[16.0,55,3.2,30],[19.2,45,3.2,30],[19.2,52,3.2,30],[19.2,57,3.2,30],[22.4,45,3.2,30],[22.4,52,3.2,30],[22.4,57,3.2,30],[25.6,53,3.2,36],[25.6,57,3.2,36],[25.6,60,3.2,36],[28.8,48,3.2,36],[28.8,52,3.2,36],[28.8,55,3.2,36],[32.0,46,3.2,36],[32.0,50,3.2,36],[32.0,53,3.2,36],[35.2,53,3.2,36],[35.2,57,3.2,36],[35.2,60,3.2,36],[38.4,43,3.2,30],[38.4,50,3.2,30],[38.4,55,3.2,30],[41.6,46,3.2,30],[41.6,53,3.2,30],[41.6,58,3.2,30],[44.8,45,3.2,30],[44.8,52,3.2,30],[44.8,57,3.2,30],[48.0,50,3.2,30],[48.0,57,3.2,30],[48.0,62,3.2,30]],
    bass: [[0.0,38,2.4,48],[3.2,34,2.4,48],[6.4,36,2.4,48],[9.6,38,2.4,48],[12.0,50,0.8,40],[12.8,38,2.4,48],[16.0,31,2.4,48],[19.2,33,2.4,48],[22.4,33,2.4,48],[25.6,41,2.4,48],[28.8,36,2.4,48],[32.0,34,2.4,48],[35.2,41,2.4,48],[37.6,53,0.8,40],[38.4,31,2.4,48],[41.6,34,2.4,48],[44.8,33,2.4,48],[48.0,38,2.4,48],[50.4,50,0.8,40]],
  },
  arashi: {
    title: "あらしのよるのうた", bpm: 80, loopSec: 54.0,
    melodyInst: "mutedmusicbox",
    melody: [[0.0,76,0.75,70],[0.75,81,0.75,76],[1.5,84,0.75,72],[2.25,83,1.5,74],[3.75,76,0.75,62],[4.5,81,0.75,72],[5.25,84,0.75,76],[6.0,89,0.75,80],[6.75,88,1.875,78],[9.0,81,0.75,74],[9.75,83,0.375,66],[10.125,84,0.375,68],[10.5,83,0.75,62],[11.25,81,0.75,70],[12.0,77,0.75,64],[12.75,74,0.75,58],[13.5,76,1.5,66],[15.0,80,0.75,72],[15.75,83,2.25,68],[18.0,84,0.75,76],[18.75,81,0.75,68],[19.5,77,0.75,60],[20.25,83,0.75,72],[21.0,86,0.75,78],[21.75,79,0.75,62],[22.5,88,1.5,82],[24.0,84,0.75,70],[24.75,81,2.25,64],[27.0,80,1.5,84],[28.5,77,0.75,70],[29.25,79,0.75,66],[30.0,83,0.75,74],[30.75,86,0.75,80],[31.5,88,2.25,88],[33.75,83,1.125,60],[34.875,80,1.125,54],[36.0,84,1.125,72],[37.125,81,0.75,64],[37.875,79,0.375,58],[38.25,81,2.25,62],[40.5,79,0.75,60],[41.25,76,0.75,56],[42.0,79,0.75,58],[42.75,84,2.25,64],[45.0,81,0.75,62],[45.75,77,0.75,56],[46.5,81,0.75,60],[47.25,83,1.5,64],[48.75,86,0.75,68],[49.5,84,2.25,66],[51.75,79,0.75,54],[52.5,76,0.75,50],[53.25,76,0.75,58]],
    arp: [[0.0,76,0.75,52],[0.75,72,0.75,46],[1.5,69,0.75,40],[2.25,76,0.75,52],[3.0,72,0.75,46],[3.75,69,0.75,40],[4.5,72,0.75,52],[5.25,69,0.75,46],[6.0,65,0.75,40],[6.75,71,0.75,52],[7.5,68,0.75,46],[8.25,64,0.75,40],[9.0,76,0.75,52],[9.75,72,0.75,46],[10.5,69,0.75,40],[11.25,74,0.75,52],[12.0,69,0.75,46],[12.75,65,0.75,40],[13.5,71,0.75,52],[14.25,68,0.75,46],[15.0,64,0.75,40],[15.75,71,0.75,52],[16.5,68,0.75,46],[17.25,64,0.75,40],[18.0,72,0.75,52],[18.75,69,0.75,46],[19.5,65,0.75,40],[20.25,74,0.75,52],[21.0,71,0.75,46],[21.75,67,0.75,40],[22.5,76,0.75,52],[23.25,72,0.75,46],[24.0,69,0.75,40],[24.75,76,0.75,52],[25.5,72,0.75,46],[26.25,69,0.75,40],[27.0,72,0.75,52],[27.75,68,0.75,46],[28.5,65,0.75,40],[29.25,74,0.75,52],[30.0,71,0.75,46],[30.75,67,0.75,40],[31.5,71,0.375,56],[31.875,64,0.375,56],[32.25,71,0.375,56],[32.625,64,0.375,56],[33.0,71,0.375,56],[33.375,64,0.375,56],[33.75,71,0.375,56],[34.125,64,0.375,56],[34.5,71,0.375,56],[34.875,64,0.375,56],[35.25,71,0.375,56],[35.625,64,0.375,56],[36.0,60,0.75,44],[36.75,67,0.75,40],[37.5,64,0.75,42],[38.25,53,0.75,44],[39.0,60,0.75,40],[39.75,57,0.75,42],[40.5,60,0.75,44],[41.25,67,0.75,40],[42.0,64,0.75,42],[42.75,57,0.75,44],[43.5,64,0.75,40],[44.25,60,0.75,42],[45.0,53,0.75,44],[45.75,60,0.75,40],[46.5,57,0.75,42],[47.25,55,0.75,44],[48.0,62,0.75,40],[48.75,59,0.75,42],[49.5,60,0.75,44],[50.25,67,0.75,40],[51.0,64,0.75,42],[51.75,60,0.75,44],[52.5,67,0.75,40],[53.25,64,0.75,42]],
    pad: [[0.0,45,2.25,40],[0.0,48,2.25,40],[0.0,52,2.25,40],[2.25,45,2.25,40],[2.25,48,2.25,40],[2.25,52,2.25,40],[4.5,41,2.25,40],[4.5,45,2.25,40],[4.5,48,2.25,40],[6.75,40,2.25,40],[6.75,44,2.25,40],[6.75,47,2.25,40],[9.0,45,2.25,40],[9.0,48,2.25,40],[9.0,52,2.25,40],[11.25,50,2.25,40],[11.25,53,2.25,40],[11.25,57,2.25,40],[13.5,40,2.25,40],[13.5,44,2.25,40],[13.5,47,2.25,40],[15.75,40,2.25,40],[15.75,44,2.25,40],[15.75,47,2.25,40],[18.0,41,2.25,40],[18.0,45,2.25,40],[18.0,48,2.25,40],[20.25,43,2.25,40],[20.25,47,2.25,40],[20.25,50,2.25,40],[22.5,45,2.25,40],[22.5,48,2.25,40],[22.5,52,2.25,40],[24.75,45,2.25,40],[24.75,48,2.25,40],[24.75,52,2.25,40],[27.0,41,2.25,40],[27.0,44,2.25,40],[27.0,48,2.25,40],[29.25,43,2.25,40],[29.25,47,2.25,40],[29.25,50,2.25,40],[31.5,40,2.25,40],[31.5,44,2.25,40],[31.5,47,2.25,40],[33.75,40,2.25,40],[33.75,44,2.25,40],[33.75,47,2.25,40],[36.0,48,2.25,30],[36.0,52,2.25,30],[36.0,55,2.25,30],[38.25,41,2.25,30],[38.25,45,2.25,30],[38.25,48,2.25,30],[40.5,48,2.25,30],[40.5,52,2.25,30],[40.5,55,2.25,30],[42.75,45,2.25,30],[42.75,48,2.25,30],[42.75,52,2.25,30],[45.0,41,2.25,30],[45.0,45,2.25,30],[45.0,48,2.25,30],[47.25,43,2.25,30],[47.25,47,2.25,30],[47.25,50,2.25,30],[49.5,48,2.25,30],[49.5,52,2.25,30],[49.5,55,2.25,30],[51.75,48,2.25,30],[51.75,52,2.25,30],[51.75,55,2.25,30]],
    bass: [[0.0,33,0.3,50],[0.375,33,0.3,42],[0.75,33,0.3,46],[1.125,33,0.3,42],[1.5,33,0.3,48],[1.875,33,0.3,42],[2.25,33,0.3,50],[2.625,33,0.3,42],[3.0,33,0.3,46],[3.375,33,0.3,42],[3.75,33,0.3,48],[4.125,33,0.3,42],[4.5,41,0.3,50],[4.875,41,0.3,42],[5.25,41,0.3,46],[5.625,41,0.3,42],[6.0,41,0.3,48],[6.375,41,0.3,42],[6.75,40,0.3,50],[7.125,40,0.3,42],[7.5,40,0.3,46],[7.875,40,0.3,42],[8.25,40,0.3,48],[8.625,40,0.3,42],[9.0,33,0.3,50],[9.375,33,0.3,42],[9.75,33,0.3,46],[10.125,33,0.3,42],[10.5,33,0.3,48],[10.875,33,0.3,42],[11.25,38,0.3,50],[11.625,38,0.3,42],[12.0,38,0.3,46],[12.375,38,0.3,42],[12.75,38,0.3,48],[13.125,38,0.3,42],[13.5,40,0.3,50],[13.875,40,0.3,42],[14.25,40,0.3,46],[14.625,40,0.3,42],[15.0,40,0.3,48],[15.375,40,0.3,42],[15.75,40,0.3,50],[16.125,40,0.3,42],[16.5,40,0.3,46],[16.875,40,0.3,42],[17.25,40,0.3,48],[17.625,40,0.3,42],[18.0,41,0.3,50],[18.375,41,0.3,42],[18.75,41,0.3,46],[19.125,41,0.3,42],[19.5,41,0.3,48],[19.875,41,0.3,42],[20.25,43,0.3,50],[20.625,43,0.3,42],[21.0,43,0.3,46],[21.375,43,0.3,42],[21.75,43,0.3,48],[22.125,43,0.3,42],[22.5,33,0.3,50],[22.875,33,0.3,42],[23.25,33,0.3,46],[23.625,33,0.3,42],[24.0,33,0.3,48],[24.375,33,0.3,42],[24.75,33,0.3,50],[25.125,33,0.3,42],[25.5,33,0.3,46],[25.875,33,0.3,42],[26.25,33,0.3,48],[26.625,33,0.3,42],[27.0,41,0.3,50],[27.375,41,0.3,42],[27.75,41,0.3,46],[28.125,41,0.3,42],[28.5,41,0.3,48],[28.875,41,0.3,42],[29.25,43,0.3,50],[29.625,43,0.3,42],[30.0,43,0.3,46],[30.375,43,0.3,42],[30.75,43,0.3,48],[31.125,43,0.3,42],[31.5,40,0.3,54],[31.875,40,0.3,54],[32.25,40,0.3,54],[32.625,40,0.3,54],[33.0,40,0.3,54],[33.375,40,0.3,54],[33.75,40,0.3,54],[34.125,40,0.3,54],[34.5,40,0.3,54],[34.875,40,0.3,54],[35.25,40,0.3,54],[35.625,40,0.3,54],[36.0,36,2.25,42],[38.25,41,2.25,42],[40.5,36,2.25,42],[42.75,33,2.25,42],[45.0,41,2.25,42],[47.25,43,2.25,42],[49.5,36,2.25,42],[51.75,36,2.25,42]],
  },
  clear: {
    title: "あたらしいそらへ", bpm: 58, loopSec: 44.5,
    melodyInst: "flue", reverb: true,
    melody: [[0.0, 84, 1.35, 62], [1.35, 81, 0.9, 56], [2.25, 79, 0.45, 50], [2.7, 81, 2.7, 58], [5.4, 82, 1.35, 60], [6.75, 86, 0.9, 56], [7.65, 84, 0.45, 50], [8.1, 86, 1.8, 60], [9.9, 77, 0.45, 52], [10.35, 79, 1.35, 58], [11.7, 76, 0.9, 52], [12.6, 79, 0.45, 48], [13.05, 84, 2.7, 60], [16.2, 86, 1.35, 62], [17.55, 88, 1.35, 64], [18.9, 89, 2.7, 66], [21.6, 84, 2.4, 52], [24.8276, 72, 1.0345, 46], [25.8621, 76, 1.0345, 50], [26.8966, 79, 1.0345, 54], [27.931, 84, 1.0345, 58], [28.9655, 86, 1.0345, 60], [30.0, 88, 1.0345, 64], [31.0345, 91, 1.0345, 68], [32.069, 89, 3.9, 58]],
    arp: [[0.0, 65, 0.45, 36], [1.35, 72, 0.45, 32], [2.7, 69, 0.45, 34], [4.05, 65, 0.45, 36], [5.4, 70, 0.45, 34], [6.75, 74, 0.45, 36], [8.1, 70, 0.45, 34], [9.0, 74, 0.45, 32], [9.9, 69, 0.45, 34], [11.25, 72, 0.45, 32], [12.6, 69, 0.45, 34], [13.5, 72, 0.45, 36], [14.85, 76, 0.45, 34], [16.2, 72, 0.45, 36], [17.55, 76, 0.45, 34], [18.9, 69, 0.45, 36], [20.25, 72, 0.45, 34], [21.6, 72, 0.45, 32], [22.95, 69, 0.45, 26], [24.1, 64, 0.4, 30], [25.4, 67, 0.4, 32], [26.7, 72, 0.4, 32], [28.7, 74, 0.4, 32], [30.0, 76, 0.4, 32], [31.3, 77, 0.5, 20]],
    pad: [[0.0, 53, 2.5, 30], [0.0, 57, 2.5, 30], [0.0, 60, 2.5, 30], [2.5, 53, 2.5, 30], [2.5, 57, 2.5, 30], [2.5, 60, 2.5, 30], [5.0, 55, 2.5, 32], [5.0, 59, 2.5, 32], [5.0, 62, 2.5, 32], [7.5, 55, 2.5, 32], [7.5, 59, 2.5, 32], [7.5, 62, 2.5, 32], [9.9, 57, 3.6, 34], [9.9, 60, 3.6, 34], [9.9, 64, 3.6, 34], [13.5, 57, 2.7, 32], [13.5, 60, 2.7, 32], [13.5, 64, 2.7, 32], [16.2, 60, 2.7, 34], [16.2, 64, 2.7, 34], [16.2, 72, 2.7, 30], [18.9, 57, 2.7, 34], [18.9, 60, 2.7, 34], [18.9, 65, 2.7, 30], [21.6, 60, 1.8, 28], [21.6, 64, 1.8, 28], [21.6, 67, 1.8, 24], [24.1, 60, 2.6, 30], [24.1, 64, 2.6, 30], [24.1, 67, 2.6, 26], [26.7, 60, 1.3, 30], [26.7, 64, 1.3, 30], [26.7, 67, 1.3, 26], [30.0, 60, 1.3, 30], [30.0, 64, 1.3, 30], [30.0, 67, 1.3, 26], [31.3, 53, 3.5, 26], [31.3, 60, 3.5, 26], [31.3, 65, 3.5, 26], [31.3, 69, 3.5, 26], [34.8, 53, 3.5, 18], [34.8, 57, 3.5, 18], [34.8, 65, 3.5, 14], [38.3, 53, 3.0, 9], [38.3, 65, 3.0, 7]],
    bass: [[0.0, 41, 2.4, 42], [2.5, 41, 2.4, 42], [5.0, 43, 2.4, 42], [7.5, 43, 2.4, 42], [9.9, 45, 3.4, 42], [13.5, 45, 2.6, 40], [16.2, 48, 2.7, 40], [18.9, 41, 2.7, 38], [21.6, 48, 1.6, 30], [24.1, 48, 2.6, 34], [26.7, 48, 1.3, 34], [30.0, 48, 5.0, 26]],
    strings: [[0.0, 53, 2.5, 26], [0.0, 60, 2.5, 22], [2.5, 53, 2.5, 26], [2.5, 60, 2.5, 22], [5.0, 55, 2.5, 27], [5.0, 62, 2.5, 23], [7.5, 55, 2.5, 27], [7.5, 62, 2.5, 23], [9.9, 57, 3.6, 30], [9.9, 64, 3.6, 26], [13.5, 57, 2.7, 31], [13.5, 64, 2.7, 27], [16.2, 60, 2.7, 33], [16.2, 67, 2.7, 28], [18.9, 57, 2.7, 33], [18.9, 65, 2.7, 28], [21.6, 60, 2.6, 28], [21.6, 67, 2.6, 24], [22.5, 57, 2.2, 20], [22.5, 64, 2.2, 17], [24.1, 60, 2.6, 34], [24.1, 67, 2.6, 29], [26.7, 60, 1.3, 35], [26.7, 67, 1.3, 30], [30.0, 60, 1.3, 37], [30.0, 67, 1.3, 32], [31.3, 53, 3.5, 32], [31.3, 60, 3.5, 28], [31.3, 65, 3.5, 23], [34.8, 53, 3.5, 18], [34.8, 65, 3.5, 13], [38.3, 53, 3.0, 9], [30.3, 84, 0.9, 33], [31.2, 86, 3.8, 31]],
  },
};

// ---------- スコア履歴（localStorage・上位20件、破損時は握り潰して空配列にフォールバック） ----------
const HISTORY_KEY = "kazewatari:history";
const HISTORY_MAX = 20;

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e) => e && typeof e.score === "number");
  } catch (e) {
    return []; // 保存が壊れてもゲームは止めない
  }
}

function saveHistoryEntry(entry) {
  try {
    const list = loadHistory();
    list.push(entry);
    list.sort((a, b) => b.score - a.score);
    const trimmed = list.slice(0, HISTORY_MAX);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(trimmed));
    return trimmed;
  } catch (e) {
    return loadHistory(); // 書き込み失敗時は既存分だけ返す（ゲームは止めない）
  }
}

function clearHistory() {
  try { localStorage.removeItem(HISTORY_KEY); } catch (e) {}
}

// ---------- オーディオエンジン（Web Audio直合成・Fable設計のplay/crossTo/duck/setMute準拠） ----------
function createAudioEngine() {
  let ctx = null, master = null, muted = false, volume = 0.55, duckOn = false;
  let gens = { umi: 0, yama: 0, arashi: 0, clear: 0 }; // 曲ごとの世代カウンタ（ループ予約の無効化用）
  let activeGain = null; // 現在再生中の曲のゲイン（クロスフェード対象）
  let currentKey = null;
  let currentTimer = null;

  const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

  function ensure() {
    if (ctx) return ctx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    ctx = new Ctx();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : volume;
    // マスター段のリミッター：多パート同時発音＋リバーブ累積による飽和/音割れ対策
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -12;
    limiter.knee.value = 18;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;
    master.connect(limiter);
    limiter.connect(ctx.destination);
    buildReverb();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return ctx;
  }

  function onVisibilityChange() {
    if (document.visibilityState === "visible" && ctx && ctx.state === "suspended") ctx.resume();
  }

  // --- リバーブ（クリア曲など reverb:true 指定のトラックのみ、トラックバス単位で送る） ---
  let reverbConvolver = null, reverbWet = null;
  function buildIR(sec, decay) {
    const r = ctx.sampleRate, len = Math.max(1, Math.floor(r * sec));
    const buf = ctx.createBuffer(2, len, r);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }
  function buildReverb() {
    reverbConvolver = ctx.createConvolver();
    reverbConvolver.buffer = buildIR(2.8, 2.6);
    reverbWet = ctx.createGain();
    reverbWet.gain.value = 0.22;
    reverbConvolver.connect(reverbWet);
    reverbWet.connect(master);
  }

  // --- 音色（原曲のWeb Audio直合成をそのまま移植。音質を変えない） ---
  function noteMusicBox(dest, t0, midi, dur, vel, filterHz) {
    const freq = midiToFreq(midi);
    const o1 = ctx.createOscillator(); o1.type = "sine"; o1.frequency.value = freq;
    const o2 = ctx.createOscillator(); o2.type = "sine"; o2.frequency.value = freq * 2.008;
    const peak = clampN(vel / 127, 0.05, 1) * 0.5;
    const attack = 0.006;
    const release = Math.min(dur * 2.4 + 0.3, 2.0) * (filterHz ? 1.5 : 1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + release);
    const g2 = ctx.createGain(); g2.gain.value = 0.25;
    if (filterHz) {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass"; filter.frequency.value = filterHz;
      o1.connect(filter); o2.connect(g2); g2.connect(filter); filter.connect(g);
    } else {
      o1.connect(g); o2.connect(g2); g2.connect(g);
    }
    g.connect(dest);
    const stopAt = t0 + attack + release + 0.05;
    o1.start(t0); o1.stop(stopAt); o2.start(t0); o2.stop(stopAt);
  }
  function noteTriangle(dest, t0, midi, dur, vel) {
    const freq = midiToFreq(midi);
    const o = ctx.createOscillator(); o.type = "triangle"; o.frequency.value = freq;
    const peak = clampN(vel / 127, 0.05, 1) * 0.22;
    const attack = 0.008, release = Math.min(dur * 1.1 + 0.15, 1.0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + release);
    o.connect(g); g.connect(dest);
    o.start(t0); o.stop(t0 + attack + release + 0.05);
  }
  function notePad(dest, t0, midi, dur, vel) {
    const freq = midiToFreq(midi);
    const o1 = ctx.createOscillator(); o1.type = "sine"; o1.frequency.value = freq;
    const o2 = ctx.createOscillator(); o2.type = "sine"; o2.frequency.value = freq * 1.003;
    const filter = ctx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 1400;
    const peak = clampN(vel / 127, 0.05, 1) * 0.14;
    const attack = Math.min(dur * 0.4, 0.9), release = Math.min(dur * 0.5, 1.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    g.gain.setValueAtTime(peak, t0 + Math.max(dur - release, attack));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o1.connect(filter); o2.connect(filter); filter.connect(g); g.connect(dest);
    o1.start(t0); o1.stop(t0 + dur + 0.05); o2.start(t0); o2.stop(t0 + dur + 0.05);
  }
  function noteBass(dest, t0, midi, dur, vel) {
    const freq = midiToFreq(midi);
    const o = ctx.createOscillator(); o.type = "sine"; o.frequency.value = freq;
    const peak = clampN(vel / 127, 0.05, 1) * 0.3;
    const attack = 0.01, release = Math.min(dur * 0.9, 1.1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + release);
    o.connect(g); g.connect(dest);
    o.start(t0); o.stop(t0 + attack + release + 0.05);
  }
  function noteFlue(dest, t0, midi, dur, vel) {
    const freq = midiToFreq(midi);
    const o1 = ctx.createOscillator(); o1.type = "sine"; o1.frequency.value = freq;
    const o2 = ctx.createOscillator(); o2.type = "triangle"; o2.frequency.value = freq;
    const g2 = ctx.createGain(); g2.gain.value = 0.12;
    const lfo = ctx.createOscillator(); lfo.type = "sine"; lfo.frequency.value = 5;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = freq * 0.006;
    lfo.connect(lfoGain); lfoGain.connect(o1.frequency); lfoGain.connect(o2.frequency);
    const peak = clampN(vel / 127, 0.05, 1) * 0.28;
    const attack = 0.08, release = Math.min(dur * 0.6 + 0.25, 1.1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + release);
    o1.connect(g); o2.connect(g2); g2.connect(g); g.connect(dest);
    const stopAt = t0 + attack + release + 0.05;
    o1.start(t0); o1.stop(stopAt); o2.start(t0); o2.stop(stopAt); lfo.start(t0); lfo.stop(stopAt);
  }
  function noteFeltPiano(dest, t0, midi, dur, vel) {
    const freq = midiToFreq(midi);
    const o1 = ctx.createOscillator(); o1.type = "sine"; o1.frequency.value = freq;
    const o2 = ctx.createOscillator(); o2.type = "sine"; o2.frequency.value = freq * 2.0;
    const g2 = ctx.createGain(); g2.gain.value = 0.08;
    const filter = ctx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 2000;
    const peak = clampN(vel / 127, 0.05, 1) * 0.32;
    const attack = 0.012, release = Math.min(dur * 1.6 + 0.4, 2.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + release);
    o1.connect(filter); o2.connect(g2); g2.connect(filter); filter.connect(g); g.connect(dest);
    const stopAt = t0 + attack + release + 0.05;
    o1.start(t0); o1.stop(stopAt); o2.start(t0); o2.stop(stopAt);
  }
  function noteMutedMusicBox(dest, t0, midi, dur, vel) { noteMusicBox(dest, t0, midi, dur, vel, 3800); }
  function noteStrings(dest, t0, midi, dur, vel) {
    const freq = midiToFreq(midi);
    const sum = ctx.createGain();
    for (const cents of [-7, 0, 7]) {
      const o = ctx.createOscillator(); o.type = "triangle";
      o.frequency.value = freq; o.detune.value = cents;
      o.connect(sum);
      const atk2 = Math.min(dur * 0.5, 0.7), stopAt2 = t0 + atk2 + Math.min(dur * 0.6 + 0.3, 1.8) + 0.05;
      o.start(t0); o.stop(stopAt2);
    }
    const filter = ctx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 2400;
    const peak = clampN(vel / 127, 0.05, 1) * 0.16;
    const attack = Math.min(dur * 0.5, 0.7), release = Math.min(dur * 0.6 + 0.3, 1.8);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + release);
    sum.connect(filter); filter.connect(g); g.connect(dest);
  }

  const MELODY_INST = {
    flue: noteFlue, feltpiano: noteFeltPiano, mutedmusicbox: noteMutedMusicBox, musicbox: noteMusicBox,
  };

  // 曲ごとのゲイン（クロスフェード制御対象）へ全パートを鳴らす
  function scheduleLoop(key, track, dest, startTime, gen) {
    const melodyFn = MELODY_INST[track.melodyInst] || noteMusicBox;
    for (const [t, midi, dur, vel] of track.melody) melodyFn(dest, startTime + t, midi, dur, vel);
    for (const [t, midi, dur, vel] of track.arp) noteTriangle(dest, startTime + t, midi, dur, vel);
    for (const [t, midi, dur, vel] of track.pad) notePad(dest, startTime + t, midi, dur, vel);
    for (const [t, midi, dur, vel] of track.bass) noteBass(dest, startTime + t, midi, dur, vel);
    if (track.strings) for (const [t, midi, dur, vel] of track.strings) noteStrings(dest, startTime + t, midi, dur, vel);
    currentTimer = setTimeout(() => {
      if (gens[key] !== gen) return; // 曲切り替え後なら予約を捨てる
      // タブ非アクティブ復帰などでsetTimeoutが遅延した場合、経過ループ数を計算して現在時刻以降の正しい開始点へ補正する
      // （補正しないと、遅延中に本来鳴るはずだった過去ループ分がまとめて発火し、多重再生＝音割れに聴こえる）
      let nextStart = startTime + track.loopSec;
      const now = ctx ? ctx.currentTime : nextStart;
      if (now > nextStart) {
        const elapsedLoops = Math.floor((now - nextStart) / track.loopSec) + 1;
        nextStart = nextStart + elapsedLoops * track.loopSec;
      }
      scheduleLoop(key, track, dest, nextStart, gen);
    }, Math.max(track.loopSec - 1.5, 0.5) * 1000);
  }

  function fadeGain(g, to, sec) {
    if (!ctx) return;
    const now = ctx.currentTime;
    g.gain.cancelScheduledValues(now);
    g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), now);
    g.gain.linearRampToValueAtTime(Math.max(0.0001, to), now + sec);
  }
  // 未来のAudioContext時刻を起点にランプを予約する版（曲間ギャップの開始をずらすのに使う）
  function fadeGainAt(g, from, to, atTime, sec) {
    if (!ctx) return;
    g.gain.cancelScheduledValues(atTime);
    g.gain.setValueAtTime(Math.max(0.0001, from), atTime);
    g.gain.linearRampToValueAtTime(Math.max(0.0001, to), atTime + sec);
  }

  return {
    // 「渡りを始める」「次の日へ」等、必ずユーザークリック起点で呼ぶ（自動再生ポリシー対策）
    // gapSec: 旧曲がフェードし切ってから新曲が鳴り出すまでの無音区間。手動切替=0.12秒、自動切替(クリア曲など)=0.8秒
    play(key, fadeSec = 1.5, gapSec = 0.12) {
      try {
        const c = ensure();
        if (!c) return;
        if (c.state === "suspended") c.resume();
        const track = BGM_TRACKS[key];
        if (!track) return;
        if (currentKey === key) return; // 同じ曲なら継続
        const now = c.currentTime;
        if (activeGain) { const og = activeGain; fadeGain(og, 0, fadeSec); setTimeout(() => { try { og.disconnect(); } catch (e) {} }, (fadeSec + 0.3) * 1000); }
        if (currentTimer) clearTimeout(currentTimer);
        if (currentKey) gens[currentKey]++; // 旧曲のループ予約を無効化
        const startAt = now + fadeSec + gapSec; // 旧曲が完全に無音になってからgapSec後に新曲を開始
        const dest = c.createGain();
        dest.gain.value = 0.0001;
        dest.connect(master);
        if (track.reverb && reverbConvolver) dest.connect(reverbConvolver);
        fadeGainAt(dest, 0.0001, duckOn ? 0.4 : 1, startAt, Math.min(fadeSec, 1.2));
        activeGain = dest; currentKey = key;
        const gen = ++gens[key];
        scheduleLoop(key, track, dest, startAt, gen);
      } catch (e) { /* 音が死んでもゲームは止めない */ }
    },
    crossTo(key, fadeSec = 1.5, gapSec = 0.12) { this.play(key, fadeSec, gapSec); },
    duck(on) {
      duckOn = on;
      if (activeGain) fadeGain(activeGain, on ? 0.4 : 1, 1.2);
    },
    stop(fadeSec = 2) {
      try {
        if (activeGain) { const og = activeGain; fadeGain(og, 0, fadeSec); setTimeout(() => { try { og.disconnect(); } catch (e) {} }, (fadeSec + 0.3) * 1000); }
        if (currentTimer) clearTimeout(currentTimer);
        if (currentKey) gens[currentKey]++;
        currentKey = null; activeGain = null;
      } catch (e) {}
    },
    setMute(v) {
      muted = v;
      if (master) master.gain.linearRampToValueAtTime(v ? 0 : volume, (ctx ? ctx.currentTime : 0) + 0.15);
    },
    isMuted() { return muted; },
    dispose() {
      try {
        if (currentTimer) clearTimeout(currentTimer);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        if (ctx) ctx.close();
      } catch (e) {}
    },
  };
}


export default function Kazewatari() {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const S = useRef(null);
  const [screen, setScreen] = useState("title");
  const [hud, setHud] = useState({ wind: 100, count: 0, phase: "朝", prog: 0, drawing: false });
  const [result, setResult] = useState(null);
  const [box, setBox] = useState({ w: 800, h: 600 });
  const [ready, setReady] = useState(false);
  const [muted, setMuted] = useState(false);
  const [history, setHistory] = useState(() => loadHistory());
  const [showHistory, setShowHistory] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false); // 記録消去の確認段階フラグ（誤爆防止のワンクッション）
  const screenRef = useRef("title");
  screenRef.current = screen;

  // 4:3ボックスをJSで算出（CSSのaspectRatio・vh非対応環境でも確実に収まる）
  useEffect(() => {
    const fit = () => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const w = Math.min(vw, vh * (4 / 3));
      setBox({ w, h: w * 0.75 });
    };
    fit();
    window.addEventListener("resize", fit);
    window.addEventListener("orientationchange", fit);
    return () => {
      window.removeEventListener("resize", fit);
      window.removeEventListener("orientationchange", fit);
    };
  }, []);

  // ---------------- setup ----------------
  function freshState(assets, stage, carryTypes) {
    const W = VW, H = VH;
    const cfg = STAGES[stage];
    const birds = [];
    if (carryTypes && carryTypes.length) {
      // 前日の生存者を引き継ぐ（種類を保存）
      for (const tp of carryTypes) {
        birds.push(makeBird(rand(W * 0.16, W * 0.32), rand(H * 0.3, H * 0.58), false, assets.sprites, tp));
      }
    } else {
      for (let i = 0; i < 6; i++) {
        // スターター保証枠：1羽目は必ず個性鳥（種類はランダム）
        const force = i === 0 ? SPECIALS[Math.floor(rand(0, SPECIALS.length))] : undefined;
        birds.push(makeBird(rand(W * 0.18, W * 0.3), rand(H * 0.32, H * 0.55), false, assets.sprites, force));
      }
    }
    // ウェットレイヤー初期化（自前バッファ）
    assets.bufA.fill(0); assets.bufB.fill(0);
    assets.cur = assets.bufA;
    assets.region = null; assets.lastRA = null; assets.lastRB = null;
    {
      const d = assets.img.data;
      for (let i = 3; i < d.length; i += 4) d[i] = 0;
    }
    assets.wctx.clearRect(0, 0, assets.wet.width, assets.wet.height);
    const gustQ = (cfg.gust.n === 4
      ? [rand(0.13, 0.24), rand(0.33, 0.45), rand(0.55, 0.66), rand(0.78, 0.88)]
      : [rand(0.27, 0.42), rand(0.6, 0.77)]
    ).map((f) => f * cfg.dur);
    return {
      W, H, t: 0, last: performance.now(),
      stage, dur: cfg.dur, cfg,
      birds, spawned: birds.length, maxBirds: 24,
      nextJoin: rand(4, 7),
      strokes: [], drawing: null,
      wind: WIND_MAX,
      clouds: [], nextCloud: rand(6, 9),
      hawks: [], nextHawk: cfg.hawk.always3 ? rand(8, 12) : rand(18, 26),
      drafts: [], nextDraft: rand(6, 10),
      fogLv: 0, fogOn: false, fogT: rand(10, 15),
      bolts: [], nextBolt: rand(7, 11),
      fx: [],
      gust: { phase: "none", T: 0, q: gustQ },
      feathers: [], nextFeather: rand(8, 12), feathersGot: 0,
      motes: Array.from({ length: 8 }, () => ({
        x: rand(0, W), y: rand(H * 0.15, H * 0.75),
        ph: rand(0, 6.28), spd: rand(-6, 14), r: rand(1.6, 2.8),
      })),
      lost: 0, caught: 0,
      arrivedBirds: [],
      hudAcc: 0, shake: 0, over: false,
    };
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    if (S.audio) S.audio.setMute(next);
  }

  function start(stage = 0, carryTypes = null) {
    if (!S.assets || !S.assets.sprites) return;
    S.stageIdx = stage;
    if (stage === 0) { S.total = 0; S.carryTypes = null; S.survTotal = 0; S.featherTotal = 0; }
    S.assets.skies = [0, 1, 2, 3].map((p) => bakeSky(stage, p));
    S.current = freshState(S.assets, stage, carryTypes);
    setResult(null);
    setScreen("play");
    // BGM切替（クリック起点＝ユーザージェスチャー内なので自動再生ポリシーを満たす）
    if (S.audio) {
      const key = ["umi", "yama", "arashi"][stage] || "umi";
      S.audio.duck(false);
      S.audio.crossTo(key, 1.5);
    }
  }

  // ---------------- 風の力場（物理は軽量な点列で計算） ----------------
  function windForceAt(st, x, y) {
    let fx = 0, fy = 0;
    for (const s of st.strokes) {
      const age = st.t - s.born;
      const fade = clamp(1 - age / s.life, 0, 1);
      if (fade <= 0) continue;
      const R = 48 + age * 26;
      const pts = s.pts;
      for (let i = 0; i < pts.length - 1; i += 2) {
        const p = pts[i], q = pts[Math.min(i + 1, pts.length - 1)];
        const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
        const dx = x - mx, dy = y - my;
        const d2 = dx * dx + dy * dy;
        if (d2 > R * R) continue;
        const d = Math.sqrt(d2) || 1;
        let ux = q.x - p.x, uy = q.y - p.y;
        const ul = Math.hypot(ux, uy) || 1;
        ux /= ul; uy /= ul;
        const w = (1 - d / R) * fade * p.str;
        fx += ux * w; fy += uy * w;
      }
    }
    const m = Math.hypot(fx, fy);
    const cap = 320;
    if (m > cap) { fx = fx / m * cap; fy = fy / m * cap; }
    return { x: fx, y: fy, m: Math.min(m, cap) };
  }

  // ---------------- update ----------------
  function update(st, dt) {
    st.t += dt;
    const t = st.t;
    const phaseFv = clamp(t / st.dur * 4, 0, 3.999);
    const phase = Math.floor(phaseFv);
    const pfv = smooth(phaseFv - phase);
    const nightU = Math.max(phase === 3 ? lerp(0.35, 1, pfv) : phase === 2 ? pfv * 0.35 : 0, st.cfg.nightFloor);
    const arrival = t > st.dur - ARRIVAL_WINDOW;
    const goal = { x: st.W - 70, y: st.H * 0.42 };

    // 突風イベント（予告3秒→本体6.5〜9秒）
    const g = st.gust;
    if (g.phase === "none" && g.q.length && t >= g.q[0] && !arrival) {
      g.q.shift(); g.phase = "warn"; g.T = st.cfg.gust.warn;
    } else if (g.phase === "warn") {
      g.T -= dt;
      if (g.T <= 0) { g.phase = "blow"; g.T = rand(st.cfg.gust.blow[0], st.cfg.gust.blow[1]); }
    } else if (g.phase === "blow") {
      g.T -= dt;
      st.shake = Math.max(st.shake, 0.12);
      if (g.T <= 0) g.phase = "none";
    }
    const gustOn = g.phase === "blow";

    // 突風中は風の回復が半減（メーター管理の山場）
    st.wind = clamp(st.wind + WIND_REGEN * st.cfg.regenMult * (gustOn ? 0.5 : 1) * dt, 0, WIND_MAX);
    st.strokes = st.strokes.filter((s) => t - s.born < s.life);

    // 上下から合流（突風＝左向きの力と直交する進入経路）
    if (st.spawned < st.maxBirds && t < st.dur * 0.7) {
      st.nextJoin -= dt;
      if (st.nextJoin <= 0) {
        const n = Math.random() < 0.35 ? 2 : 1;
        for (let i = 0; i < n && st.spawned < st.maxBirds; i++) {
          const bs0 = st.birds;
          const cxJ = bs0.length ? bs0.reduce((a, b) => a + b.x, 0) / bs0.length : st.W * 0.35;
          const top = Math.random() < 0.5;
          const nb = makeBird(clamp(cxJ + rand(-60, 90), 60, st.W - 90), top ? -16 : st.H + 16, true, S.assets.sprites);
          nb.vx = rand(10, 40);
          nb.vy = top ? rand(90, 130) : rand(-130, -90);
          st.birds.push(nb);
          st.spawned++;
        }
        st.nextJoin = rand(5.5, 9);
      }
    }

    // 嵐の雲
    st.nextCloud -= dt;
    if (st.nextCloud <= 0 && !arrival) {
      st.clouds.push({
        x: st.W + 120, y: rand(st.H * 0.12, st.H * 0.6), r: rand(58, 96),
        seed: Math.random() * 100, flash: 0,
        sprD: makeCloudSprite("86,96,118"), sprN: makeCloudSprite("39,46,68"),
      });
      st.nextCloud = rand(7.5, 12) * (phase === 3 ? 1.25 : 1) / st.cfg.cloudMult;
    }
    for (const c of st.clouds) {
      c.x -= SCROLL * dt;
      c.flash = Math.random() < 0.0075 ? 0.85 : Math.max(0, c.flash - dt);
    }
    st.clouds = st.clouds.filter((c) => c.x > -160);

    // 上昇・下降気流の帯（山越え）
    if (st.cfg.drafts) {
      st.nextDraft -= dt;
      if (st.nextDraft <= 0 && st.drafts.length < 2 && !arrival) {
        st.drafts.push({ x: st.W + 90, w: rand(70, 110), dir: Math.random() < 0.5 ? -1 : 1, seed: Math.random() * 10 });
        st.nextDraft = rand(8, 13);
      }
      for (const d of st.drafts) d.x -= (SCROLL + 14) * dt;
      st.drafts = st.drafts.filter((d) => d.x + d.w > -40);
    }

    // 谷霧（山越え：周期的にせり上がる）
    if (st.cfg.fog) {
      st.fogT -= dt;
      if (st.fogT <= 0) { st.fogOn = !st.fogOn; st.fogT = st.fogOn ? rand(8, 12) : rand(11, 16); }
      st.fogLv += (((st.fogOn && !arrival) ? 1 : 0) - st.fogLv) * Math.min(1, dt * 0.27);
    }

    // 雷（嵐の夜：1.2秒の予告→落雷。直撃はパニックのみ）
    if (st.cfg.lightning) {
      st.nextBolt -= dt;
      if (st.nextBolt <= 0 && !arrival) {
        const fbx = st.birds.length ? st.birds.reduce((a, b) => a + b.x, 0) / st.birds.length : st.W * 0.4;
        st.bolts.push({ x: clamp(fbx + rand(-160, 220), 70, st.W - 70), t: 0, phase: "warn", jag: null });
        st.nextBolt = rand(5, 8);
      }
      for (let bi = st.bolts.length - 1; bi >= 0; bi--) {
        const bo = st.bolts[bi];
        bo.t += dt;
        if (bo.phase === "warn" && bo.t >= 1.2) {
          bo.phase = "strike"; bo.t = 0;
          st.shake = Math.max(st.shake, 0.45);
          bo.jag = [];
          let jx = bo.x;
          for (let yy = 0; yy <= st.H - 70; yy += 34) { bo.jag.push([jx, yy]); jx = bo.x + rand(-18, 18); }
          bo.jag.push([bo.x, st.H - 54]);
          st.shake = Math.max(st.shake, 0.9); // 画面を大きく揺らす
          // 落雷の範囲内の鳥は激しく混乱する（吹き飛ばしは控えめにし、画面外脱落を防ぐ）
          for (const b of st.birds) {
            if (Math.abs(b.x - bo.x) < 220) {
              b.panic = Math.max(b.panic || 0, 7);
              b.vx += (b.x < bo.x ? -1 : 1) * 130;
              b.vy += rand(-110, 110);
            }
          }
        } else if (bo.phase === "strike" && bo.t >= 0.28) { bo.phase = "fade"; bo.t = 0; }
        else if (bo.phase === "fade" && bo.t >= 0.4) st.bolts.splice(bi, 1);
      }
    }

    // 光の羽（リスクボーナス：雲の真下や上端ぎわに出現）
    st.nextFeather -= dt;
    if (st.nextFeather <= 0 && !arrival) {
      let fx0, fy0;
      const rc = st.clouds.length ? st.clouds[Math.floor(rand(0, st.clouds.length))] : null;
      if (rc && Math.random() < 0.55 && rc.x < st.W - 60 && rc.x > 60) {
        fx0 = rc.x + rand(-26, 26); fy0 = rc.y + rc.r * 0.9 + rand(8, 34);
      } else {
        fx0 = rand(st.W * 0.45, st.W * 0.95); fy0 = rand(44, 92);
      }
      st.feathers.push({ x: fx0, y: clamp(fy0, 40, st.H - 70), ph: rand(0, 6), life: 12 });
      st.nextFeather = rand(9, 14);
    }
    for (let i = st.feathers.length - 1; i >= 0; i--) {
      const f = st.feathers[i];
      f.x -= SCROLL * 0.85 * dt; f.ph += dt; f.life -= dt;
      let got = false;
      for (const b of st.birds) {
        if (Math.hypot(b.x - f.x, b.y - f.y) < 16) { got = true; break; }
      }
      if (got) {
        st.feathersGot++;
        st.wind = clamp(st.wind + 12, 0, WIND_MAX);
        st.fx.push({ x: f.x, y: f.y, t: 0, kind: "feather" });
        st.feathers.splice(i, 1);
        continue;
      }
      if (f.life <= 0 || f.x < -20) st.feathers.splice(i, 1);
    }

    // 鷹（ステージ別：夕は増え、夜はラッシュ。嵐の夜は常時3羽、山越えは終盤強化）
    const cfgH = st.cfg.hawk;
    const endGame = t > st.dur * 0.75;
    let hawkRate = cfgH.always3 ? 1 : phase === 0 ? 0 : phase === 2 ? 2.2 : 1;
    if (endGame) hawkRate *= (cfgH.endRate || 1);
    let maxHawks = cfgH.always3 ? 3 : phase === 2 ? 2 : phase === 3 ? 3 : 1;
    if (cfgH.endBoost && endGame) maxHawks = Math.min(3, maxHawks + 1);
    st.nextHawk -= dt * hawkRate;
    if (st.nextHawk <= 0 && st.hawks.length < maxHawks && !arrival && (phase > 0 || cfgH.always3)) {
      // 全方位のランダムな辺から出現し、群れの予測位置へ直線急襲。照準は出現時に固定
      const bs = st.birds;
      const n0 = bs.length || 1;
      const fcx = (bs.reduce((a, b) => a + b.x, 0) / n0) || st.W * 0.4;
      const fcy = (bs.reduce((a, b) => a + b.y, 0) / n0) || st.H * 0.45;
      const fvx = bs.reduce((a, b) => a + b.vx, 0) / n0;
      const fvy = bs.reduce((a, b) => a + b.vy, 0) / n0;
      const edge = Math.floor(rand(0, 4));
      let hx, hy;
      if (edge === 0) { hx = rand(60, st.W - 60); hy = -40; }
      else if (edge === 1) { hx = rand(60, st.W - 60); hy = st.H + 40; }
      else if (edge === 2) { hx = -40; hy = rand(50, st.H - 70); }
      else { hx = st.W + 40; hy = rand(50, st.H - 70); }
      const tx = fcx + fvx * 0.6, ty = fcy + fvy * 0.6;
      const dd0 = Math.hypot(tx - hx, ty - hy) || 1;
      const hspd = cfgH.spd || 105;
      st.hawks.push({
        x: hx, y: hy,
        vx: (tx - hx) / dd0 * hspd, vy: (ty - hy) / dd0 * hspd,
        stun: 0, warn: 0.8, life: 11, fed: false, wob: Math.random() * 10,
        v: Math.floor(rand(0, 3)),
        wx: clamp(hx, 26, st.W - 26), wy: clamp(hy, 26, st.H - 26),
      });
      const iv = cfgH.always3 ? cfgH.baseIv : phase === 3 ? cfgH.nightIv : (cfgH.endBoost && endGame ? [8, 12] : cfgH.baseIv);
      st.nextHawk = rand(iv[0], iv[1]);
    }

    const alive = st.birds;
    const flockY = alive.length ? alive.reduce((a, b) => a + b.y, 0) / alive.length : st.H * 0.45;
    const flockX = alive.length ? alive.reduce((a, b) => a + b.x, 0) / alive.length : st.W * 0.35;

    // 鳥
    for (let i = alive.length - 1; i >= 0; i--) {
      const b = alive[i];
      const T = TYPES[b.type];
      let ax = 0, ay = 0;

      // 旅の歌い手：約2.6秒周期で歌い、1.5秒間の整速オーラ。
      // 音符は歌い手自身が保持し、鳥と同じ描画経路で出す（fx非依存）
      if (b.type === "singer") {
        if (!b.notes) b.notes = [];
        b.songT -= dt;
        if (b.songT <= 0) {
          b.songT = 2.6; b.sing = 1.5;
          b.noteAlt = !b.noteAlt;
          b.notes.push(makeNoteP(b, b.noteAlt)); // 歌い始めに1個
        }
        if (b.sing > 0) {
          b.sing -= dt;
          if (Math.random() < dt * 2 && b.notes.length < 5) {
            b.noteAlt = !b.noteAlt;
            b.notes.push(makeNoteP(b, b.noteAlt)); // ♪と♫を交互に
          }
        }
        for (let q = b.notes.length - 1; q >= 0; q--) {
          const nt = b.notes[q];
          nt.t += dt;
          nt.x += nt.vx * dt;
          nt.y += nt.vy * dt;
          if (nt.t > 2.6) b.notes.splice(q, 1);
        }
      }

      // 夜目：夜は明滅して光る（glowは引き寄せ判定にも使う）
      if (b.type === "nighteye") {
        b.glow = nightU > 0.3 ? 0.5 + 0.5 * Math.sin(t * 2.5 + b.wob * 0.1) : 0;
      }

      // せっかち：群れ回帰本能（重心から260px超で帰ってくる）
      if (b.type === "hasty") {
        const dxF = flockX - b.x, dyF = flockY - b.y;
        if (Math.hypot(dxF, dyF) > 260) { ax += dxF * 0.6; ay += dyF * 0.6; }
      }

      // 臆病：鷹と雲を遠くから察知して大きく逃げる（左端では左向き逃走を抑制し画面外自殺を防ぐ）
      let fleeF = 0;
      if (b.type === "timid") {
        let fxT = 0, fyT = 0;
        for (const hk of st.hawks) {
          const d = Math.hypot(hk.x - b.x, hk.y - b.y);
          if (d < 320) { const k = (1 - d / 320) * 650 / (d || 1); fxT += (b.x - hk.x) * k; fyT += (b.y - hk.y) * k; }
        }
        for (const c of st.clouds) {
          const d = Math.hypot(c.x - b.x, c.y - b.y);
          const R = c.r * 3.0;
          if (d < R) { const k = (1 - d / R) * 480 / (d || 1); fxT += (b.x - c.x) * k; fyT += (b.y - c.y) * k; }
        }
        if (fxT !== 0 || fyT !== 0) {
          fleeF = 1;
          if (b.x < 140 && fxT < 0) fxT = 0;
          ax += fxT; ay += fyT;
        }
      }

      let sx = 0, sy = 0, axv = 0, ayv = 0, cx = 0, cy = 0, n = 0;
      let lx = 0, ly = 0, ln = 0, singerB = 0;
      for (const o of alive) {
        if (o === b) continue;
        const dx = o.x - b.x, dy = o.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < 70 * 70) {
          n++;
          cx += o.x; cy += o.y;
          axv += o.vx; ayv += o.vy;
          if (d2 < 26 * 26) { const d = Math.sqrt(d2) || 1; sx -= dx / d; sy -= dy / d; }
        }
        if (o.type === "leader" && d2 < 300 * 300) { lx += dx; ly += dy; ln++; }
        if (o.type === "singer" && o.sing > 0 && d2 < 190 * 190) singerB = 1;
        if (o.type === "nighteye" && (o.glow || 0) > 0.55 && d2 < 170 * 170) { ax += dx * 1.5; ay += dy * 1.5; } // 光る灯台へ
      }
      if (n > 0) {
        const fogged = st.cfg.fog && st.fogLv > 0.3 && b.y > st.H * (1 - 0.06 - 0.32 * st.fogLv);
        const cohW = (b.panic > 0 ? 0.08 : 1) * T.coh * (fleeF ? 0.25 : 1) * (fogged ? 0.4 : 1);
        // 歌の整速：個性鳥には半分だけ効く（個性を和らげるが消さない）
        const aliW = 1.1 * (1 + 4.5 * singerB * (b.type === "normal" ? 1 : 0.5));
        ax += (cx / n - b.x) * 0.9 * cohW;
        ay += (cy / n - b.y) * 0.9 * cohW;
        ax += (axv / n - b.vx) * aliW;
        ay += (ayv / n - b.vy) * aliW;
        ax += sx * 60; ay += sy * 60;
      }
      if (ln > 0 && b.type !== "leader") {
        const lw = b.type === "hasty" ? 0.35 : 2.2;
        ax += (lx / ln) * lw; ay += (ly / ln) * lw;
      }

      // 風読みは風への反応2.8倍、夜目は夜に強く昼にやや鈍い
      const windK = b.type === "windr" ? 7.3 : 2.6;
      let mxMult = 1, lagMult = 1;
      if (b.type === "nighteye") {
        if (nightU > 0.3) { mxMult = 1.75; lagMult = 0.25; } else mxMult = 0.85;
      }

      const wf = windForceAt(st, b.x, b.y);
      ax += wf.x * windK; ay += wf.y * windK;
      ax -= T.lag * lagMult * (b.panic > 0 ? 1.6 : 1);

      // 上昇・下降気流の帯（山越え）：帯内では強い揚力＋横の渦
      if (st.cfg.drafts) {
        for (const dr of st.drafts) {
          if (b.x > dr.x && b.x < dr.x + dr.w) {
            ay += dr.dir < 0 ? -320 : 360; // 揚力を大幅強化
            ax += Math.sin(t * 8 + b.wob) * 90; // 渦に揉まれる横揺れ
          }
        }
      }

      // 突風：ステージごとの向きと威力。最速の翼（せっかち）は風を切る
      if (gustOn) {
        const gK = b.type === "hasty" ? 0.6 : 1;
        const gcf = st.cfg.gust;
        ax += (gcf.fx + Math.sin(t * 1.7) * 16) * gK;
        ay += (gcf.fy + Math.sin(t * 6 + b.wob * 3) * gcf.turb) * gK;
      }

      b.wob += dt;
      ax += Math.sin(b.wob * 1.3) * 8;
      ay += Math.cos(b.wob * 1.7) * 4;
      ay += (flockY - b.y) * (b.type === "normal" ? 0.3 : 0.18); // 高度アンカー（一般鳥は強め）

      if (b.panic > 0) {
        // 風に乗せれば早く立ち直る（風力120以上で4倍速回復）
        b.panic -= dt * (wf.m > 120 ? 4 : 1);
        ax += rand(-160, 160); ay += rand(-96, 96);
      }
      for (const c of st.clouds) {
        const d = Math.hypot(b.x - c.x, b.y - c.y);
        if (d < c.r * 0.8 && b.panic <= 0) {
          const pm = st.cfg.panic || 1;
          b.panic = 2.2 * pm;
          const k = 220 / (d || 1);
          b.vx += (b.x - c.x) * k * 0.08 * pm + rand(-130, 130) * pm;
          b.vy += (b.y - c.y) * k * 0.08 * pm + rand(-130, 130) * pm;
          st.shake = Math.max(st.shake, 0.35);
        }
      }

      if (arrival) {
        ax += (goal.x - b.x) * 0.55;
        ay += (goal.y - b.y) * 0.55;
      } else if (b.x > st.W - 110) ax -= (b.x - (st.W - 110)) * 2.4;
      if (b.y < 46) ay += (46 - b.y) * 3;
      if (b.y > st.H - 56) ay -= (b.y - (st.H - 56)) * 3;

      b.vx += ax * dt; b.vy += ay * dt;
      const sp = Math.hypot(b.vx, b.vy);
      const mx = T.max * mxMult * (b.panic > 0 ? 1.3 : 1) * (1 + 0.25 * clamp(wf.m / 200, 0, 1));
      if (sp > mx) { b.vx = b.vx / sp * mx; b.vy = b.vy / sp * mx; }
      b.vy *= Math.exp(-0.9 * dt); // 縦速度の減衰＝水平飛行の安定化
      b.x += b.vx * dt; b.y += b.vy * dt;
      b.flap += dt * (b.flapSpd + sp * 0.05);
      // 描画の向き：vxが負（取り残され中）でも右向き基調を保ち、傾きを平滑化
      const tang = Math.atan2(b.vy, Math.max(b.vx, 40)) * 0.5;
      b.ang += (tang - b.ang) * Math.min(1, dt * 8);

      if (arrival && Math.hypot(b.x - goal.x, b.y - goal.y) < 56) {
        b.arrived = true;
        st.arrivedBirds.push(b);
        alive.splice(i, 1);
        st.fx.push({ x: b.x, y: b.y, t: 0, kind: "arrive", col: b.col.body });
        continue;
      }
      if (b.x < -34 || b.y < -60 || b.y > st.H + 60) {
        alive.splice(i, 1);
        st.lost++;
        st.fx.push({ x: clamp(b.x, 8, st.W - 8), y: clamp(b.y, 8, st.H - 8), t: 0, kind: "lost", col: b.col.bleed });
      }
    }

    // 鷹AI（直線急襲型：再照準なし。風で逸れたらそのまま外れる）
    for (let i = st.hawks.length - 1; i >= 0; i--) {
      const h = st.hawks[i];
      h.wob += dt;
      if (h.warn > 0) { h.warn -= dt; continue; } // 予告中は待機
      h.life -= dt;
      const wf = windForceAt(st, h.x, h.y);
      if (wf.m * st.cfg.hawk.windMult > 150 && h.stun <= 0) { h.stun = 1.0; st.fx.push({ x: h.x, y: h.y, t: 0, kind: "gust", col: "rgba(235,242,252,0.6)" }); }
      if (h.stun > 0) {
        h.stun -= dt;
        h.vx += wf.x * 2.2 * st.cfg.hawk.windMult * dt + Math.sin(h.wob * 9) * 30 * dt;
        h.vy += wf.y * 2.2 * st.cfg.hawk.windMult * dt + Math.cos(h.wob * 9) * 30 * dt;
        h.vx *= 0.99; h.vy *= 0.99;
      }
      h.x += h.vx * dt; h.y += h.vy * dt;
      // 急降下姿勢（最寄りの鳥150px以内で翼を畳む）
      let nd = 1e9;
      for (const b of alive) { const d = Math.hypot(b.x - h.x, b.y - h.y); if (d < nd) nd = d; }
      h.dive = !h.fed && h.stun <= 0 && nd < 150;
      // 捕食（ステージごとの上限羽数まで・スタン中は無効）
      if (!h.fed && h.stun <= 0) {
        for (let j = alive.length - 1; j >= 0; j--) {
          const b = alive[j];
          if (Math.hypot(b.x - h.x, b.y - h.y) < 21) {
            alive.splice(j, 1);
            st.lost++; st.caught++;
            st.fx.push({ x: b.x, y: b.y, t: 0, kind: "caught", col: b.col.bleed });
            st.shake = 0.5;
            h.caught = (h.caught || 0) + 1;
            h.vy -= 40; // 獲物を掴んで浮き上がる
            if (h.caught >= st.cfg.hawk.catchMax) { h.fed = true; break; }
          }
        }
      }
      if (h.life <= 0 || h.x < -90 || h.x > st.W + 90 || h.y < -90 || h.y > st.H + 90) st.hawks.splice(i, 1);
    }

    for (const f of st.fx) f.t += dt;
    st.fx = st.fx.filter((f) => {
      return f.t < 1.6;
    });
    st.shake = Math.max(0, st.shake - dt);

    // 浮遊綿毛（速度手がかり）
    for (const m of st.motes) {
      m.x -= (SCROLL + m.spd) * dt;
      m.ph += dt;
      if (m.x < -12) { m.x = st.W + rand(4, 40); m.y = rand(st.H * 0.15, st.H * 0.75); }
    }

    // 終了判定
    if (!st.over && (t >= st.dur || alive.length === 0)) {
      st.over = true;
      const survivors = [...st.arrivedBirds, ...(t >= st.dur ? alive : [])];
      const special = survivors.filter((b) => b.type !== "normal");
      const score = survivors.length * 10 + special.reduce((a, b) => a + TYPES[b.type].bonus, 0) + st.feathersGot * 8;
      const cleared = survivors.length > 0;
      S.total = (S.total || 0) + score;
      S.survTotal = (S.survTotal || 0) + survivors.length;
      S.featherTotal = (S.featherTotal || 0) + st.feathersGot;
      S.carryTypes = survivors.map((b) => b.type);
      setResult({
        cleared,
        day: st.stage + 1,
        survivors: survivors.length,
        special: special.length,
        specialList: [...new Set(special.map((b) => TYPES[b.type].jp))],
        spawned: st.spawned,
        feathers: st.feathersGot,
        score,
        total: S.total,
        survTotal: S.survTotal,
        featherTotal: S.featherTotal,
      });
      setScreen(!cleared ? "gameover" : st.stage === 2 ? "final" : "stageEnd");
      // スコア履歴：ランが終了する時点（3日目クリア or 全滅）でのみ記録。道中クリア(stageEnd)は継続中なので記録しない
      if (!cleared || st.stage === 2) {
        setHistory(saveHistoryEntry({
          score: S.total,
          cleared,
          day: st.stage + 1,
          survTotal: S.survTotal,
          featherTotal: S.featherTotal,
          date: new Date().toISOString(),
        }));
      }
      // BGM：道中クリアは当日曲をduckして継続、最終クリアはクリアBGMへクロスフェード、全滅はフェードアウト
      if (S.audio) {
        if (!cleared) S.audio.stop(2);
        else if (st.stage === 2) S.audio.crossTo("clear", 2.5, 0.8);
        else S.audio.duck(true);
      }
    }

    st.hudAcc += dt;
    if (st.hudAcc > 0.15) {
      st.hudAcc = 0;
      setHud({
        wind: st.wind,
        count: alive.length + st.arrivedBirds.length,
        phase: arrival ? "渡り先" : PHASE_NAME[phase],
        prog: clamp(t / st.dur, 0, 1), day: st.stage + 1,
        drawing: !!st.drawing,
      });
    }
  }

  // ---------------- ウェットレイヤー：堆積と移流（自前バッファ・ダーティ矩形管理） ----------------
  function depositInk(assets, x, y, w) {
    const W4 = assets.wet.width, H4 = assets.wet.height;
    const lx = x / WET_DOWN, ly = y / WET_DOWN;
    const r = clamp(w * 0.5 / WET_DOWN, 2.4, 8);
    const buf = assets.cur;
    const x0 = Math.max(0, (lx - r) | 0), x1 = Math.min(W4 - 1, Math.ceil(lx + r));
    const y0 = Math.max(0, (ly - r) | 0), y1 = Math.min(H4 - 1, Math.ceil(ly + r));
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx - lx, dy = yy - ly;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > r) continue;
        // 芯（低濃度）＋縁のエッジライト（高濃度の輪）
        let add = 30 * (1 - d / r);
        const ring = Math.abs(d - r * 0.85);
        if (ring < 1) add += 58 * (1 - ring);
        const o = yy * W4 + xx;
        const v = buf[o] + add;
        buf[o] = v > 255 ? 255 : v;
      }
    }
    const R = assets.region;
    if (!R) assets.region = { x0, y0, x1, y1 };
    else {
      if (x0 < R.x0) R.x0 = x0;
      if (y0 < R.y0) R.y0 = y0;
      if (x1 > R.x1) R.x1 = x1;
      if (y1 > R.y1) R.y1 = y1;
    }
  }

  function advectWet(assets, t, dt) {
    const { wet, wctx } = assets;
    const W4 = wet.width, H4 = wet.height;
    const img = assets.img, id = img.data;
    const src = assets.cur;
    const dst = src === assets.bufA ? assets.bufB : assets.bufA;
    const dstLastKey = src === assets.bufA ? "lastRB" : "lastRA";
    const dstLast = assets[dstLastKey];

    // インクが無ければ過去の書き込み跡だけ消して終了（風を描いていない間はほぼゼロコスト）
    if (!assets.region) {
      if (dstLast) {
        for (let y = dstLast.y0; y <= dstLast.y1; y++) {
          for (let x = dstLast.x0; x <= dstLast.x1; x++) {
            dst[y * W4 + x] = 0;
            id[(y * W4 + x) * 4 + 3] = 0;
          }
        }
        wctx.putImageData(img, 0, 0, dstLast.x0, dstLast.y0, dstLast.x1 - dstLast.x0 + 1, dstLast.y1 - dstLast.y0 + 1);
        assets[dstLastKey] = null;
      }
      assets.cur = dst;
      return;
    }

    // 粗グリッド速度場（8px間隔で毎フレーム計算、ピクセル側は補間参照）
    const GS = 8;
    const gw = (W4 / GS | 0) + 2, gh = (H4 / GS | 0) + 2;
    if (!assets.velX) {
      assets.velX = new Float32Array(gw * gh);
      assets.velY = new Float32Array(gw * gh);
    }
    const vX = assets.velX, vY = assets.velY;
    const speed = 58 * dt;
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const cv = curl(gx * GS, gy * GS, t);
        vX[gy * gw + gx] = cv[0] * speed;
        vY[gy * gw + gx] = cv[1] * speed;
      }
    }

    // 処理領域R＝インク領域＋余白。書き込み領域U＝Rと前回dst書き込み跡の和集合
    // （Rの外は必ずゼロという不変条件を維持し、縮小時の残滓を確実に消す）
    const M = 4;
    const R = {
      x0: Math.max(0, assets.region.x0 - M),
      y0: Math.max(0, assets.region.y0 - M),
      x1: Math.min(W4 - 1, assets.region.x1 + M),
      y1: Math.min(H4 - 1, assets.region.y1 + M),
    };
    const U = dstLast ? {
      x0: Math.min(R.x0, dstLast.x0), y0: Math.min(R.y0, dstLast.y0),
      x1: Math.max(R.x1, dstLast.x1), y1: Math.max(R.y1, dstLast.y1),
    } : R;

    // ピクセル単位の後退移流。バイリニア補間の数値拡散がそのまま滲みとして効く。
    // 減衰は「掛け算＋切り捨て」：整数切り捨ては丸め停止を起こさず必ずゼロへ到達する
    const decay = Math.exp(-0.62 * dt);
    const sub = 4 * dt;
    let nx0 = W4, ny0 = H4, nx1 = -1, ny1 = -1;
    for (let y = U.y0; y <= U.y1; y++) {
      const inY = y >= R.y0 && y <= R.y1;
      const gyf = y / GS; const gy0 = gyf | 0; const fy = gyf - gy0;
      const r0 = gy0 * gw, r1 = (gy0 + 1) * gw;
      for (let x = U.x0; x <= U.x1; x++) {
        let ai = 0;
        if (inY && x >= R.x0 && x <= R.x1) {
          const gxf = x / GS; const gx0 = gxf | 0; const fx = gxf - gx0;
          const vx = (vX[r0 + gx0] * (1 - fx) + vX[r0 + gx0 + 1] * fx) * (1 - fy)
                   + (vX[r1 + gx0] * (1 - fx) + vX[r1 + gx0 + 1] * fx) * fy;
          const vy = (vY[r0 + gx0] * (1 - fx) + vY[r0 + gx0 + 1] * fx) * (1 - fy)
                   + (vY[r1 + gx0] * (1 - fx) + vY[r1 + gx0 + 1] * fx) * fy;
          let sxp = x - vx, syp = y - vy;
          if (sxp < 0) sxp = 0; else if (sxp > W4 - 1.001) sxp = W4 - 1.001;
          if (syp < 0) syp = 0; else if (syp > H4 - 1.001) syp = H4 - 1.001;
          const x0 = sxp | 0, y0 = syp | 0;
          const fxs = sxp - x0, fys = syp - y0;
          const x1 = x0 + 1 < W4 ? x0 + 1 : x0;
          const y1 = y0 + 1 < H4 ? y0 + 1 : y0;
          const a = (src[y0 * W4 + x0] * (1 - fxs) + src[y0 * W4 + x1] * fxs) * (1 - fys)
                  + (src[y1 * W4 + x0] * (1 - fxs) + src[y1 * W4 + x1] * fxs) * fys;
          const av = a * decay - sub;
          ai = av > 0 ? av | 0 : 0;
        }
        const o = y * W4 + x;
        dst[o] = ai;
        id[o * 4 + 3] = ai;
        if (ai > 0) {
          if (x < nx0) nx0 = x;
          if (x > nx1) nx1 = x;
          if (y < ny0) ny0 = y;
          if (y > ny1) ny1 = y;
        }
      }
    }
    wctx.putImageData(img, 0, 0, U.x0, U.y0, U.x1 - U.x0 + 1, U.y1 - U.y0 + 1);
    assets[dstLastKey] = R;
    assets.region = nx1 >= 0 ? { x0: nx0, y0: ny0, x1: nx1, y1: ny1 } : null;
    assets.cur = dst;
  }

  // ---------------- タイトルシーン（titleCGの配置をコードで再現・鳥は生きて動く） ----------------
  const TITLE_CURVE = [[-40, 330], [120, 372], [300, 330], [460, 230], [580, 160], [700, 118]];
  function curvePoint(u) {
    const n = TITLE_CURVE.length - 1;
    const f = clamp(u, 0, 1) * n;
    const i = Math.min(n - 1, f | 0);
    const k = f - i;
    return [
      lerp(TITLE_CURVE[i][0], TITLE_CURVE[i + 1][0], k),
      lerp(TITLE_CURVE[i][1], TITLE_CURVE[i + 1][1], k),
    ];
  }
  function renderTitle(ctx, assets, tt) {
    const W = VW, H = VH;
    // 空（夕明かりのグラデ）
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#7e96a8");
    g.addColorStop(0.45, "#9fb0bc");
    g.addColorStop(0.72, "#bcc8ce");
    g.addColorStop(1, "#cdd4d2");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // 丘（セージの3層）
    const hillCols = ["#a8c1aa", "#8cad98", "#6e9487"];
    for (let L = 0; L < 3; L++) {
      const base = H * (0.72 + L * 0.08);
      ctx.beginPath();
      ctx.moveTo(-20, H + 20);
      for (let x = -20; x <= W + 20; x += 26) {
        const y = base + Math.sin(x * 0.011 + L * 7) * 16 * (1 + L * 0.3) + Math.sin(x * 0.027 + L * 3) * 6;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W + 20, H + 20);
      ctx.closePath();
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = hillCols[L];
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    // 海
    ctx.fillStyle = "#41607a";
    ctx.fillRect(0, H - 56, W, 56);
    ctx.strokeStyle = "rgba(235,246,250,0.4)";
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    for (let k = 0; k < 14; k++) {
      const s1 = Math.sin(k * 78.233) * 43758.5453;
      const rs = s1 - Math.floor(s1);
      const wx2 = (((k * 67 - tt * 26) % (W + 40)) + (W + 40)) % (W + 40) - 20;
      const wy2 = H - 48 + rs * 36;
      ctx.beginPath(); ctx.moveTo(wx2 - 7, wy2); ctx.lineTo(wx2 + 7, wy2); ctx.stroke();
    }
    // 風のS字（柔らかい白帯・ゆっくり脈動）
    const pulse = 0.85 + 0.15 * Math.sin(tt * 0.8);
    const last = TITLE_CURVE[TITLE_CURVE.length - 1];
    for (const [lw, a] of [[64, 0.16], [34, 0.2], [12, 0.28]]) {
      ctx.strokeStyle = `rgba(255,253,248,${a * pulse})`;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(TITLE_CURVE[0][0], TITLE_CURVE[0][1]);
      for (let i = 1; i < TITLE_CURVE.length - 1; i++) {
        ctx.quadraticCurveTo(
          TITLE_CURVE[i][0], TITLE_CURVE[i][1],
          (TITLE_CURVE[i][0] + TITLE_CURVE[i + 1][0]) / 2,
          (TITLE_CURVE[i][1] + TITLE_CURVE[i + 1][1]) / 2
        );
      }
      ctx.lineTo(last[0], last[1]);
      ctx.stroke();
    }
    // 群れ（S字に沿って羽ばたく。先頭は大きなリーダー）
    if (assets.sprites) {
      const FR = [0, 1, 2, 1];
      const flock = [0.1, 0.2, 0.3, 0.42, 0.54, 0.66, 0.78];
      flock.forEach((u, i) => {
        const [x, y] = curvePoint(u);
        const e = assets.sprites.normal[i % assets.sprites.normal.length];
        const fr = FR[Math.floor(tt * 8 + i * 1.3) % 4];
        const bob = Math.sin(tt * 1.4 + i) * 5;
        ctx.save();
        ctx.translate(x, y + bob);
        ctx.rotate(-0.12);
        ctx.scale(0.62, 0.62);
        ctx.drawImage(e.frames[fr], -44, -44);
        ctx.restore();
      });
      const lp = curvePoint(0.9);
      const le = assets.sprites.special.leader;
      const lfr = FR[Math.floor(tt * 8) % 4];
      ctx.save();
      ctx.translate(lp[0], lp[1] + Math.sin(tt * 1.4 + 9) * 5);
      ctx.rotate(-0.16);
      ctx.drawImage(le.frames[lfr], -44, -44);
      ctx.restore();
    }
    // 紙とビネット
    if (assets.paperPat) {
      ctx.globalAlpha = 0.14;
      ctx.globalCompositeOperation = "soft-light";
      ctx.fillStyle = assets.paperPat;
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
    }
    const vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.4, W / 2, H / 2, H * 0.95);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, "rgba(120,90,50,0.14)");
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  }

  // ---------------- render ----------------
  function render(st, ctx, assets) {
    const { W, H, t } = st;
    const phaseF = clamp(t / st.dur * 4, 0, 3.999);
    const pi = Math.floor(phaseF);
    const pf = smooth(phaseF - pi);
    const pj = Math.min(pi + 1, 3);
    const arrival = t > st.dur - ARRIVAL_WINDOW;
    const night = Math.max(pi === 3 ? lerp(0.35, 1, pf) : pi === 2 ? pf * 0.35 : 0, st.cfg.nightFloor);

    ctx.save();
    if (st.shake > 0) ctx.translate(rand(-1, 1) * st.shake * 8, rand(-1, 1) * st.shake * 8);

    // 空：事前焼き込みウォッシュをクロスフェード
    ctx.drawImage(assets.skies[pi], 0, 0, W, H);
    if (pf > 0.01 && pj !== pi) {
      ctx.globalAlpha = pf;
      ctx.drawImage(assets.skies[pj], 0, 0, W, H);
      ctx.globalAlpha = 1;
    }

    // 太陽／月・星
    const dayT = clamp(t / (st.dur * 0.75), 0, 1);
    if (pi < 3 && st.stage !== 2) {
      const sunX = lerp(W * 0.15, W * 0.85, dayT);
      const sunY = H * 0.32 - Math.sin(dayT * Math.PI) * H * 0.18;
      const sg = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 70);
      const warm = pi === 2 ? "rgba(255,150,90," : "rgba(255,230,180,";
      sg.addColorStop(0, warm + "0.85)");
      sg.addColorStop(1, warm + "0)");
      ctx.fillStyle = sg;
      ctx.beginPath(); ctx.arc(sunX, sunY, 70, 0, 7); ctx.fill();
    } else {
      const mxp = W * 0.78, myp = H * 0.2;
      const mg = ctx.createRadialGradient(mxp, myp, 3, mxp, myp, 54);
      mg.addColorStop(0, "rgba(235,238,255,0.9)");
      mg.addColorStop(0.35, "rgba(220,228,255,0.35)");
      mg.addColorStop(1, "rgba(220,228,255,0)");
      ctx.fillStyle = mg;
      ctx.beginPath(); ctx.arc(mxp, myp, 54, 0, 7); ctx.fill();
      for (let i = 0; i < 26; i++) {
        const sx = (i * 173.3 + 40) % W, sy = (i * 97.7 + 20) % (H * 0.5);
        const tw = 0.5 + 0.5 * Math.sin(t * 2 + i);
        ctx.globalAlpha = 0.6 * night * tw;
        ctx.fillStyle = "rgba(255,255,255,1)";
        ctx.fillRect(sx, sy, 1.6, 1.6);
      }
      ctx.globalAlpha = 1;
    }

    // 丘（パララックス・ステージ別の色と起伏。山越えは険しい稜線）
    const HS = HILLSETS[st.stage];
    const amp2 = st.stage === 1 ? 2.1 : 1;
    const off = t * SCROLL;
    for (let L = 0; L < 3; L++) {
      const speed = 0.25 + L * 0.32;
      const base = H * (0.74 + L * 0.09) - (st.stage === 1 ? 24 : 0);
      const ridge = [];
      for (let x = -24; x <= W + 24; x += 26) {
        const wx = (x + off * speed) * 0.012;
        const y = base + Math.sin(wx) * 14 * (1 + L * 0.4) * amp2 + Math.sin(wx * 2.3 + L * 9) * 5.5 * amp2;
        ridge.push([x, y]);
      }
      ctx.beginPath();
      ctx.moveTo(-24, H + 20);
      ctx.lineTo(ridge[0][0], ridge[0][1]);
      for (let i = 1; i < ridge.length - 1; i++) {
        ctx.quadraticCurveTo(ridge[i][0], ridge[i][1], (ridge[i][0] + ridge[i + 1][0]) / 2, (ridge[i][1] + ridge[i + 1][1]) / 2);
      }
      ctx.lineTo(ridge[ridge.length - 1][0], ridge[ridge.length - 1][1]);
      ctx.lineTo(W + 24, H + 20);
      ctx.closePath();
      ctx.globalAlpha = 0.5 + L * 0.18 - night * 0.15;
      const fillCol = L === 2 ? mix(HS[2], HS[3], night) : mix(HS[L], HS[3], night * 0.8);
      ctx.fillStyle = fillCol;
      ctx.fill();
      // 稜線のエッジダークニング（スムージング後のパス・弱め）
      ctx.globalAlpha = (0.5 + L * 0.18) * 0.4;
      ctx.strokeStyle = mix("#5a6b66", "#22293a", 0.45 + night * 0.3);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(ridge[0][0], ridge[0][1]);
      for (let i = 1; i < ridge.length - 1; i++) {
        ctx.quadraticCurveTo(ridge[i][0], ridge[i][1], (ridge[i][0] + ridge[i + 1][0]) / 2, (ridge[i][1] + ridge[i + 1][1]) / 2);
      }
      ctx.lineTo(ridge[ridge.length - 1][0], ridge[ridge.length - 1][1]);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // 遠景の霞（低速で流れる無害な明色の帯＝速度手がかり）
    for (let i = 0; i < 3; i++) {
      const span = W + 400;
      const hx = ((i * span / 3 - off * 0.18) % span + span) % span - 200;
      const hy = H * (0.56 + i * 0.05);
      ctx.save();
      ctx.translate(hx, hy);
      ctx.scale(3.6, 1);
      const hg = ctx.createRadialGradient(0, 0, 6, 0, 0, 78);
      hg.addColorStop(0, `rgba(255,255,255,${0.32 * (1 - night * 0.4)})`);
      hg.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = hg;
      ctx.beginPath(); ctx.arc(0, 0, 78, 0, 7); ctx.fill();
      ctx.restore();
    }

    // 渡り先の島
    if (arrival) {
      const ap = smooth(clamp((t - (st.dur - ARRIVAL_WINDOW)) / 5, 0, 1));
      const gx = lerp(W + 200, W - 110, ap);
      ctx.save();
      const lg = ctx.createRadialGradient(gx + 40, H * 0.42, 10, gx + 40, H * 0.42, 180);
      lg.addColorStop(0, "rgba(255,238,200,0.5)");
      lg.addColorStop(1, "rgba(255,238,200,0)");
      ctx.fillStyle = lg;
      ctx.fillRect(gx - 160, 0, 360, H);
      drawBlob(ctx, gx + 70, H * 0.62, 130, 7.3, t * 0.12,
        mix("#6e8a72", "#33415a", night * 0.6), 0.9,
        mix("#42584a", "#222c40", night * 0.6), 0.55, 56);
      ctx.strokeStyle = mix("#4c6450", "#2a3548", night * 0.6);
      ctx.lineWidth = 6; ctx.lineCap = "round";
      for (let i = 0; i < 4; i++) {
        const tx = gx + 28 + i * 28;
        ctx.beginPath(); ctx.moveTo(tx, H * 0.6); ctx.lineTo(tx - 6, H * 0.42 - i * 8); ctx.stroke();
        drawBlob(ctx, tx - 8, H * 0.4 - i * 8, 18, i * 3 + 1.1, t * 0.2,
          mix("#7da275", "#3c4a64", night * 0.6), 0.85,
          mix("#50704c", "#28324a", night * 0.6), 0.5);
      }
      ctx.restore();
    }

    // 嵐の雲（柔らかいグラデ塊のみ・輪郭線なし、昼夜の色をクロスフェード）
    for (const c of st.clouds) {
      const breath = 1 + 0.05 * Math.sin(t * 0.8 + c.seed);
      for (let k = 0; k < 4; k++) {
        const ox = Math.sin(c.seed + k * 2.1 + t * 0.6) * 10 + (k - 1.5) * c.r * 0.45;
        const oy = Math.cos(c.seed + k * 1.7 + t * 0.5) * 6;
        const rr = c.r * (0.55 + 0.14 * Math.sin(c.seed + k)) * breath;
        const dx = c.x + ox - rr, dy = c.y + oy - rr;
        ctx.globalAlpha = 0.38 * (1 - night);
        if (ctx.globalAlpha > 0.01) ctx.drawImage(c.sprD, dx, dy, rr * 2, rr * 2);
        ctx.globalAlpha = 0.38 * night;
        if (ctx.globalAlpha > 0.01) ctx.drawImage(c.sprN, dx, dy, rr * 2, rr * 2);
      }
      ctx.globalAlpha = 1;
      // 雷光（強調：発光グロー＋二重ストロークの稲妻）
      if (c.flash > 0) {
        const fg = ctx.createRadialGradient(c.x, c.y, 4, c.x, c.y, c.r * 1.5);
        fg.addColorStop(0, `rgba(255,250,220,${c.flash * 0.45})`);
        fg.addColorStop(1, "rgba(255,250,220,0)");
        ctx.fillStyle = fg;
        ctx.beginPath(); ctx.arc(c.x, c.y, c.r * 1.5, 0, 7); ctx.fill();
        const bolt = () => {
          ctx.beginPath();
          ctx.moveTo(c.x, c.y + c.r * 0.25);
          ctx.lineTo(c.x - 9, c.y + c.r * 0.65);
          ctx.lineTo(c.x + 5, c.y + c.r * 0.78);
          ctx.lineTo(c.x - 7, c.y + c.r * 1.3);
          ctx.stroke();
        };
        ctx.lineCap = "round";
        ctx.strokeStyle = `rgba(255,248,200,${c.flash * 0.35})`;
        ctx.lineWidth = 6.5;
        bolt();
        ctx.strokeStyle = `rgba(255,253,238,${Math.min(c.flash * 1.2, 1)})`;
        ctx.lineWidth = 2.4;
        bolt();
      }
    }

    // ウェットレイヤー（風）：screen合成で「白い気流が光る」
    const windVis = 1 - night * 0.6;
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = windVis;
    ctx.drawImage(assets.wet, 0, 0, W, H);
    ctx.restore();

    // 流れの粒（方向の読み取り補助）
    for (const s of st.strokes) {
      const age = t - s.born;
      const fade = clamp(1 - age / s.life, 0, 1);
      if (fade <= 0 || s.pts.length < 2) continue;
      ctx.fillStyle = `rgba(245,250,255,${0.6 * fade * windVis})`;
      const n = s.pts.length;
      for (let k = 0; k < 4; k++) {
        const u = ((t * 0.9 + k * 0.25) % 1) * (n - 1);
        const i0 = Math.floor(u), fr = u - i0;
        const p = s.pts[i0], q = s.pts[Math.min(i0 + 1, n - 1)];
        ctx.beginPath();
        ctx.arc(lerp(p.x, q.x, fr), lerp(p.y, q.y, fr), 2.1, 0, 7);
        ctx.fill();
      }
    }

    // 突風の風脈（予告で薄く、本体で濃く流れる）
    const gst = st.gust;
    const gi = gst.phase === "warn" ? (1 - gst.T / 3) * 0.5 : gst.phase === "blow" ? 1 : 0;
    if (gi > 0) {
      ctx.lineCap = "round";
      for (let k = 0; k < 20; k++) {
        const s1 = Math.sin(k * 91.7) * 43758.5453;
        const rs = s1 - Math.floor(s1);
        const yk = (k * 41.3 + rs * 30) % H;
        const len = 50 + rs * 90;
        const span4 = W + 200;
        const xk = span4 - ((t * (700 + rs * 260) + k * 137) % span4) - 100;
        ctx.strokeStyle = `rgba(235,244,255,${(0.1 + 0.2 * gi) * (0.4 + rs * 0.6)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(xk + len, yk - len * 0.12);
        ctx.lineTo(xk, yk);
        ctx.stroke();
      }
      if (gst.phase === "blow") {
        ctx.fillStyle = `rgba(96,116,150,${0.07 * gi})`;
        ctx.fillRect(-10, -10, W + 20, H + 20);
      }
    }

    // 光の羽（リスクボーナス）
    for (const f of st.feathers) {
      const fy2 = f.y + Math.sin(f.ph * 1.6) * 5;
      const fade = Math.min(1, f.life / 2);
      const fg = ctx.createRadialGradient(f.x, fy2, 2, f.x, fy2, 16);
      fg.addColorStop(0, `rgba(255,222,140,${0.5 * fade})`);
      fg.addColorStop(1, "rgba(255,222,140,0)");
      ctx.fillStyle = fg;
      ctx.beginPath(); ctx.arc(f.x, fy2, 16, 0, 7); ctx.fill();
      ctx.save();
      ctx.translate(f.x, fy2);
      ctx.rotate(Math.sin(f.ph * 1.1) * 0.4 - 0.5);
      ctx.fillStyle = `rgba(252,228,160,${0.9 * fade})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, 7, 2.6, 0, 0, 7);
      ctx.fill();
      ctx.strokeStyle = `rgba(220,180,100,${0.8 * fade})`;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(-6, 0); ctx.lineTo(7, 0); ctx.stroke();
      ctx.restore();
    }

    // 浮遊する綿毛（夜は数を減らし淡い光点に）
    const moteN = night > 0.4 ? 4 : st.motes.length;
    for (let i = 0; i < moteN; i++) {
      const m = st.motes[i];
      const my2 = m.y + Math.sin(m.ph * 1.4) * 9;
      ctx.fillStyle = "rgba(255,255,255,0.16)";
      ctx.beginPath(); ctx.arc(m.x, my2, m.r * 2.6, 0, 7); ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${0.5 + night * 0.2})`;
      ctx.beginPath(); ctx.arc(m.x, my2, m.r, 0, 7); ctx.fill();
    }

    // 海面（鳥より奥に描く：鳥が水面の裏に潜らないように）
    {
      const sOff = off * 1.4;
      const seaTop = H - 20 + Math.sin(t * 0.7) * 1.5;
      const spts = [];
      for (let x = -24; x <= W + 24; x += 30) {
        const wx = (x + sOff) * 0.012;
        spts.push([x, seaTop + Math.sin(wx) * 3 + Math.sin(wx * 0.43 + 2) * 2]);
      }
      // 本体：昼→夜を night で連続的に補間（唐突な切り替わりを解消）
      const seaA = mix("#3f6b86", "#1a2c44", clamp(night, 0, 1));
      const seaB = mix("#27506a", "#0b1322", clamp(night, 0, 1));
      const sg2 = ctx.createLinearGradient(0, seaTop - 8, 0, H);
      sg2.addColorStop(0, seaA);
      sg2.addColorStop(1, seaB);
      ctx.beginPath();
      ctx.moveTo(-24, H + 20);
      ctx.lineTo(spts[0][0], spts[0][1]);
      for (let i = 1; i < spts.length - 1; i++) {
        ctx.quadraticCurveTo(spts[i][0], spts[i][1], (spts[i][0] + spts[i + 1][0]) / 2, (spts[i][1] + spts[i + 1][1]) / 2);
      }
      ctx.lineTo(spts[spts.length - 1][0], spts[spts.length - 1][1]);
      ctx.lineTo(W + 24, H + 20);
      ctx.closePath();
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = sg2;
      ctx.fill();
      ctx.globalAlpha = 1;
      // 光る水際
      ctx.strokeStyle = `rgba(235,246,250,${0.35 * (1 - night * 0.4)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(spts[0][0], spts[0][1]);
      for (let i = 1; i < spts.length - 1; i++) {
        ctx.quadraticCurveTo(spts[i][0], spts[i][1], (spts[i][0] + spts[i + 1][0]) / 2, (spts[i][1] + spts[i + 1][1]) / 2);
      }
      ctx.lineTo(spts[spts.length - 1][0], spts[spts.length - 1][1]);
      ctx.stroke();
      // 波頭のハイライト（世界座標固定・決定的乱数で配置）
      ctx.lineCap = "round";
      const span3 = W + 60;
      for (let k = 0; k < Math.ceil(span3 / 46); k++) {
        const wx = k * 46;
        const sx = ((wx - sOff) % span3 + span3) % span3 - 30;
        const s1 = Math.sin(k * 78.233) * 43758.5453;
        const rs = s1 - Math.floor(s1);
        if (rs < 0.35) continue;
        const wy2 = seaTop + 2 + rs * 6 + Math.sin(t * 1.2 + k) * 1.2;
        ctx.strokeStyle = `rgba(240,248,252,${(0.16 + rs * 0.2) * (1 - night * 0.45) * 0.7})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(sx - (5 + rs * 8), wy2);
        ctx.lineTo(sx + (5 + rs * 8), wy2);
        ctx.stroke();
      }
      // 太陽の映り込み（上空の太陽と同X座標・同色を、超横長の楕円で海面に落とす）
      if (pi < 3 && st.stage !== 2) {
        const dayT3 = clamp(t / (st.dur * 0.75), 0, 1);
        const sunX2 = lerp(W * 0.15, W * 0.85, dayT3);
        const warm3 = pi === 2 ? "255,150,90" : "255,230,180";
        const reflTop = seaTop + 2;
        const reflH = H - reflTop;
        // 海面に映る太陽：横に大きく潰した楕円のグラデ（揺らぎ付き）
        const ry = reflTop + reflH * 0.4;
        const rrx = 90 + Math.sin(t * 1.5) * 6;  // 横幅（ゆらめき）
        const rry = Math.max(4, reflH * 0.55) * 1.2;   // 縦比率を1.2倍に
        const rg = ctx.createRadialGradient(sunX2, ry, 1, sunX2, ry, rrx);
        rg.addColorStop(0, `rgba(${warm3},0.6)`);
        rg.addColorStop(0.5, `rgba(${warm3},0.28)`);
        rg.addColorStop(1, `rgba(${warm3},0)`);
        ctx.save();
        ctx.translate(sunX2, ry);
        ctx.scale(1, rry / rrx); // 超横長に潰す
        ctx.translate(-sunX2, -ry);
        ctx.fillStyle = rg;
        ctx.beginPath(); ctx.arc(sunX2, ry, rrx, 0, 7); ctx.fill();
        ctx.restore();
      }
    }

    // 鳥（焼き込みスプライト）
    for (const b of st.birds) {
      if (b.type === "nighteye" && night > 0.25) {
        // 夜目：明滅する灯台。光っている間は周囲の鳥を引き寄せる
        const gl = b.glow || 0;
        ctx.save();
        ctx.globalCompositeOperation = "screen";
        const ng = ctx.createRadialGradient(b.x, b.y, 2, b.x, b.y, 42);
        ng.addColorStop(0, `rgba(224,214,255,${(0.55 + 0.45 * gl) * night})`);
        ng.addColorStop(0.35, `rgba(198,184,255,${(0.3 + 0.45 * gl) * night})`);
        ng.addColorStop(1, "rgba(198,184,255,0)");
        ctx.fillStyle = ng;
        ctx.beginPath(); ctx.arc(b.x, b.y, 42, 0, 7); ctx.fill();
        if (gl > 0.8) {
          // 最大発光の瞬間の十字の煌めき
          const sp2 = (gl - 0.8) / 0.2;
          ctx.strokeStyle = `rgba(242,238,255,${0.85 * sp2 * night})`;
          ctx.lineWidth = 1.4;
          const L = 10 + sp2 * 9;
          ctx.beginPath();
          ctx.moveTo(b.x - L, b.y); ctx.lineTo(b.x + L, b.y);
          ctx.moveTo(b.x, b.y - L); ctx.lineTo(b.x, b.y + L);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (b.type === "singer" && b.sing > 0) {
        // 歌っている間の浅葱グロー
        const sg2 = ctx.createRadialGradient(b.x, b.y, 2, b.x, b.y, 20);
        sg2.addColorStop(0, "rgba(150,222,222,0.45)");
        sg2.addColorStop(1, "rgba(150,222,222,0)");
        ctx.fillStyle = sg2;
        ctx.beginPath(); ctx.arc(b.x, b.y, 20, 0, 7); ctx.fill();
      }
      if (b.type === "singer" && b.notes) {
        // 音符：グローと同じ（＝視認実証済みの）描画箇所で純ベクター描画
        for (const nt of b.notes) {
          const al = Math.max(0, 1 - nt.t / 2.6);
          const pop = 1 + 0.4 * Math.max(0, 1 - nt.t * 4);
          drawVecNote(
            ctx,
            nt.x + Math.sin(nt.t * 5 + nt.tw) * 5,
            nt.y,
            nt.rot + Math.sin(nt.t * 6) * 0.2,
            al, pop * 0.5, nt.v
          );
        }
      }
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.ang);
      const sc = 0.5 * b.size;
      ctx.scale(sc, sc);
      const sv = Math.sin(b.flap);
      const fi = sv > 0.33 ? 0 : sv < -0.33 ? 2 : 1;
      ctx.drawImage(b.spr[fi], -44, -44);
      ctx.restore();
    }

    // 鷹
    for (const h of st.hawks) {
      if (h.warn > 0) {
        // 予告：出現位置で赤い影が明滅
        const pl = 0.5 + 0.5 * Math.sin(t * 14);
        const wg = ctx.createRadialGradient(h.wx, h.wy, 2, h.wx, h.wy, 20);
        wg.addColorStop(0, `rgba(190,60,60,${0.55 * pl})`);
        wg.addColorStop(1, "rgba(190,60,60,0)");
        ctx.fillStyle = wg;
        ctx.beginPath(); ctx.arc(h.wx, h.wy, 20, 0, 7); ctx.fill();
        continue;
      }
      if (!assets.hawk) continue;
      ctx.save();
      ctx.translate(h.x, h.y);
      ctx.rotate(Math.atan2(h.vy, h.vx) + (h.stun > 0 ? Math.sin(t * 18) * 0.5 : 0));
      if (h.stun > 0) ctx.globalAlpha = 0.8;
      const hv = assets.hawk[h.v || 0];
      const hspr = h.dive ? hv.closed : hv.open;
      ctx.scale(0.7, 0.7);
      ctx.drawImage(hspr, -64, -64);
      ctx.restore();
    }

    // ===== 気流帯・雷（鷹の警告光と同じ階層・同じradialGradient方式で確実に見せる） =====
    // 気流帯（山越え）：上昇＝赤、下降＝青の「光の玉」が柱に沿って流れる
    if (st.cfg.drafts) {
      for (const dr of st.drafts) {
        const up = dr.dir < 0;
        const col = up ? "235,90,80" : "70,150,235"; // 上昇=赤 / 下降=青
        const cxD = dr.x + dr.w / 2;
        const top = 10, bot = H - 48, hgt = bot - top;
        // 中央を流れる「光の玉」のみ（薄め 0.3・ぼかし強め）
        for (let k = 0; k < 6; k++) {
          const prog = (t * 0.6 + k / 6) % 1;
          const oy = up ? bot - 20 - prog * (hgt - 40) : top + 20 + prog * (hgt - 40);
          const orad = 30;
          const a = Math.sin(prog * Math.PI) * 0.3;
          const og = ctx.createRadialGradient(cxD, oy, 1, cxD, oy, orad);
          og.addColorStop(0, `rgba(255,255,255,${a * 0.9})`);
          og.addColorStop(0.25, `rgba(${col},${a})`);
          og.addColorStop(0.6, `rgba(${col},${a * 0.4})`);
          og.addColorStop(1, `rgba(${col},0)`);
          ctx.fillStyle = og;
          ctx.beginPath(); ctx.arc(cxD, oy, orad, 0, 7); ctx.fill();
        }
      }
    }

    // 雷（嵐の夜）：本体は純白の稲妻（描画は薄め 0.5）。予告光は表示しない
    if (st.cfg.lightning) {
      for (const bo of st.bolts) {
        if (bo.phase === "warn") {
          // 予告中は画面表示なし（落下位置の予兆演出は削除）
        } else if (bo.jag) {
          const fadeA = (bo.phase === "strike" ? 1 : Math.max(0, 1 - bo.t / 0.4)) * 0.5; // 描画を薄く
          if (bo.phase === "strike") {
            ctx.fillStyle = `rgba(252,253,255,${0.4 * (1 - bo.t / 0.28)})`;
            ctx.fillRect(0, 0, W, H);
          }
          ctx.lineCap = "round"; ctx.lineJoin = "round";
          const stroke = (w, c) => {
            ctx.strokeStyle = c; ctx.lineWidth = w;
            ctx.beginPath();
            ctx.moveTo(bo.jag[0][0], bo.jag[0][1]);
            for (let i2 = 1; i2 < bo.jag.length; i2++) ctx.lineTo(bo.jag[i2][0], bo.jag[i2][1]);
            ctx.stroke();
          };
          stroke(40, `rgba(140,180,255,${0.4 * fadeA})`);
          stroke(22, `rgba(180,205,255,${0.6 * fadeA})`);
          stroke(10, `rgba(225,235,255,${0.92 * fadeA})`);
          stroke(4, `rgba(255,255,255,${fadeA})`);
          for (let i2 = 1; i2 < bo.jag.length - 1; i2++) {
            const [bx, by] = bo.jag[i2]; const dir = i2 % 2 ? 1 : -1;
            ctx.strokeStyle = `rgba(225,235,255,${0.85 * fadeA})`;
            ctx.lineWidth = 3.5;
            ctx.beginPath(); ctx.moveTo(bx, by);
            ctx.lineTo(bx + dir * 38, by + 26); ctx.lineTo(bx + dir * 32, by + 46); ctx.stroke();
          }
        }
      }
    }

    // 谷霧（濃く・鷹警告光と同階層）：下からせり上がる白靄
    if (st.cfg.fog && st.fogLv > 0.02) {
      const fogTop = H * (1 - 0.06 - 0.36 * st.fogLv);
      const fg2 = ctx.createLinearGradient(0, fogTop - 70, 0, H);
      fg2.addColorStop(0, "rgba(238,244,246,0)");
      fg2.addColorStop(0.4, `rgba(238,244,246,${0.78 * st.fogLv})`);
      fg2.addColorStop(1, `rgba(228,236,240,${0.98 * st.fogLv})`);
      ctx.fillStyle = fg2;
      ctx.fillRect(0, fogTop - 70, W, H - fogTop + 70);
    }

    // 雨（嵐の夜・濃く・鷹警告光と同階層）
    if (st.cfg.rain) {
      const blow = st.gust.phase === "blow";
      ctx.strokeStyle = `rgba(220,232,248,${0.5 + 0.2 * night})`;
      ctx.lineWidth = 1.8;
      const slant = blow ? -90 : -34;
      for (let k = 0; k < 110; k++) {
        const s1 = Math.sin(k * 127.1) * 43758.5453;
        const rs = s1 - Math.floor(s1);
        const rx = ((k * 41 + rs * 40 + t * slant * 4) % (W + 120) + (W + 120)) % (W + 120) - 60;
        const ry = ((rs * H + t * (480 + rs * 180)) % (H + 60)) - 30;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx + slant * 0.2, ry + 20);
        ctx.stroke();
      }
    }


    // 紙テクスチャ（沈み専用・夜ほど弱める）。パターンが無効な時は塗らない（白化バグ防止）
    // 水彩紙テクスチャ（overlay合成で凹凸をはっきり・夜はやや弱める）
    if (assets.paperPat) {
      ctx.globalCompositeOperation = "overlay";
      ctx.fillStyle = assets.paperPat;
      ctx.globalAlpha = 0.7 * (1 - night * 0.3);
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
    }

    // 紙の焼け（暖色ビネット）
    const vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.4, W / 2, H / 2, H * 0.95);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, "rgba(120,90,50,0.16)");
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);


    // fx（最前面：紙やビネットに沈まないよう最後に描く）
    for (const f of st.fx) {
      const u = f.t / 1.6;
      if (f.kind === "arrive") {
        // 到着：黄金の三重リング＋光芒（濃度50%）
        for (let r = 0; r < 3; r++) {
          const uu = clamp(u * 1.2 - r * 0.18, 0, 1);
          if (uu <= 0) continue;
          ctx.strokeStyle = `rgba(255,228,150,${(1 - uu) * 0.45})`;
          ctx.lineWidth = 3;
          ctx.beginPath(); ctx.arc(f.x, f.y, 6 + uu * 60, 0, 7); ctx.stroke();
        }
        const ag = ctx.createRadialGradient(f.x, f.y, 1, f.x, f.y, 30 * (1 - u));
        ag.addColorStop(0, `rgba(255,245,200,${(1 - u) * 0.4})`);
        ag.addColorStop(1, "rgba(255,245,200,0)");
        ctx.fillStyle = ag;
        ctx.beginPath(); ctx.arc(f.x, f.y, 30 * (1 - u), 0, 7); ctx.fill();
      } else if (f.kind === "caught") {
        // 捕食：赤い飛沫が四方に散る＋衝撃リング（濃度50%）
        ctx.strokeStyle = `rgba(200,70,70,${(1 - u) * 0.42})`;
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(f.x, f.y, 4 + u * 40, 0, 7); ctx.stroke();
        ctx.fillStyle = `rgba(170,40,50,${(1 - u) * 0.45})`;
        for (let k = 0; k < 8; k++) {
          const ang = (k / 8) * Math.PI * 2;
          const d = u * 38;
          ctx.beginPath();
          ctx.arc(f.x + Math.cos(ang) * d, f.y + Math.sin(ang) * d, 3.5 * (1 - u), 0, 7);
          ctx.fill();
        }
      } else if (f.kind === "feather") {
        // 羽の取得（金の輪）
        ctx.strokeStyle = `rgba(255,215,130,${(1 - u) * 0.85})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(f.x, f.y, 6 + u * 30, 0, 7); ctx.stroke();
      } else {
        ctx.fillStyle = f.col;
        ctx.globalAlpha = (1 - u) * 0.7;
        ctx.beginPath(); ctx.arc(f.x, f.y, 6 + u * 22, 0, 7); ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    // 夜の帳
    if (night > 0) {
      ctx.fillStyle = `rgba(14,18,40,${night * 0.34})`;
      ctx.fillRect(-10, -10, W + 20, H + 20);
    }

    ctx.restore();
  }

  // ---------------- loop & input ----------------
  useEffect(() => {
    const cv = canvasRef.current;
    const wrap = wrapRef.current;
    const ctx = cv.getContext("2d");

    // アセット焼き込み（仮想解像度 VW×VH 基準）
    const wet = document.createElement("canvas");
    wet.width = VW / WET_DOWN; wet.height = VH / WET_DOWN;
    const wctx = wet.getContext("2d");
    const wpx = wet.width * wet.height;
    const assets = {
      paper: bakePaper(),
      skies: [bakeSky(0, 0), bakeSky(0, 1), bakeSky(0, 2), bakeSky(0, 3)],
      sprites: null, hawk: null,
      wet, wctx,
      bufA: new Uint8Array(wpx), bufB: new Uint8Array(wpx),
      cur: null, region: null, lastRA: null, lastRB: null,
      img: wctx.createImageData(wet.width, wet.height),
      paperPat: null,
    };
    assets.cur = assets.bufA;
    {
      const d = assets.img.data;
      for (let i = 0; i < d.length; i += 4) { d[i] = 235; d[i + 1] = 242; d[i + 2] = 252; d[i + 3] = 0; }
    }
    assets.paperPat = ctx.createPattern(assets.paper, "repeat");
    S.assets = assets;
    if (!S.audio) S.audio = createAudioEngine(); // AudioContext自体はユーザークリック(play)まで生成しない

    // 素材→着色スプライト（全個性を起動時に焼く。種類別グラのオーバーライド対応）
    let mounted = true;
    const buildFromArt = (art) => {
      if (!mounted) return;
      const artFor = (tp) => (tp === "leader" && art.leaderBird ? art.leaderBird : art.bird);
      const sprites = {
        normal: Array.from({ length: 6 }, () => {
          const col = birdColor("normal");
          return { col, frames: bakeBirdArt(art.bird, col) };
        }),
        special: {},
      };
      for (const tp of SPECIALS) {
        const col = birdColor(tp);
        sprites.special[tp] = { col, frames: bakeBirdArt(artFor(tp), col) };
      }
      assets.sprites = sprites;
      // 鷹：3系統の色（臙脂・焦茶・青鈍）×開閉ポーズ
      const HAWK_TINTS = ["rgb(190,95,105)", "rgb(185,140,100)", "rgb(135,118,165)"];
      assets.hawk = HAWK_TINTS.map((c) => ({
        open: tintArt(art.hawkOpen, c, 128, 118, "rgba(70,30,36,0.45)"),
        closed: tintArt(art.hawkClosed, c, 128, 118, "rgba(70,30,36,0.45)"),
      }));
      setReady(true);
    };
    const load = (s) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = s; });
    Promise.all([
      ART_PNG.down, ART_PNG.mid, ART_PNG.up,
      ART_PNG.leaderDown, ART_PNG.leaderMid, ART_PNG.leaderUp,
      ART_PNG.hawkOpen, ART_PNG.hawkClosed,
      ART_PNG.note1, ART_PNG.note2,
    ].map(load)).then(([bd, bm, bu, ld, lm, lu, ho, hc, n1, n2]) =>
      buildFromArt({ bird: [bd, bm, bu], leaderBird: [ld, lm, lu], hawkOpen: ho, hawkClosed: hc, notes: [n1, n2] })
    );

    let raf;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scaleRef = { current: 1 }; // 仮想解像度→実画面のスケール

    function resize() {
      const r = wrap.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = Math.max(1, r.width * dpr);
      cv.height = Math.max(1, r.height * dpr);
      cv.style.width = r.width + "px";
      cv.style.height = r.height + "px";
      scaleRef.current = r.width / VW;
    }
    resize();
    window.addEventListener("resize", resize);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(wrap);

    let titleLast = 0;
    function loop(now) {
      raf = requestAnimationFrame(loop);
      const st = S.current;
      if (!st || screenRef.current === "title") {
        // タイトルは静かなアニメなので30fpsに間引く（負荷半減）
        if (now - titleLast < 33) return;
        titleLast = now;
        const scv = dpr * scaleRef.current;
        ctx.setTransform(scv, 0, 0, scv, 0, 0);
        renderTitle(ctx, assets, now / 1000);
        return;
      }
      const scv = dpr * scaleRef.current;
      ctx.setTransform(scv, 0, 0, scv, 0, 0);
      // プレイ終了後（リザルト表示中）は背景アニメを30fpsに間引く
      if (st.over) {
        if (now - titleLast < 33) return;
        titleLast = now;
        render(st, ctx, assets);
        return;
      }
      const dt = clamp((now - st.last) / 1000, 0, 0.05);
      st.last = now;
      if (screenRef.current === "play") {
        update(st, dt);
        advectWet(assets, st.t, dt);
      }
      render(st, ctx, assets);
    }
    raf = requestAnimationFrame(loop);

    // ---- pointer: 風を描く ----
    function pos(e) {
      const r = cv.getBoundingClientRect();
      const k = scaleRef.current || 1;
      return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
    }
    function down(e) {
      const st = S.current;
      if (!st || screenRef.current !== "play" || st.wind <= 2) return;
      cv.setPointerCapture?.(e.pointerId);
      const p = pos(e);
      const stroke = { pts: [{ ...p, str: 90, t: performance.now() }], born: st.t, life: 5.2 };
      st.strokes.push(stroke);
      if (st.strokes.length > MAX_STROKES) st.strokes.shift();
      st.drawing = stroke;
      depositInk(assets, p.x, p.y, 22);
    }
    function move(e) {
      const st = S.current;
      if (!st || !st.drawing) return;
      const p = pos(e);
      const last = st.drawing.pts[st.drawing.pts.length - 1];
      const d = Math.hypot(p.x - last.x, p.y - last.y);
      if (d < 9) return;
      const cost = d * WIND_COST;
      if (st.wind < cost) { st.drawing = null; return; }
      st.wind -= cost;
      const dtMs = Math.max(performance.now() - last.t, 1);
      const spd = (d / dtMs) * 1000;
      const str = clamp(60 + spd * 0.12, 70, 220);
      const wWidth = clamp(18 + spd * 0.05, 18, 44); // 速いほど太い気流
      st.drawing.pts.push({ x: p.x, y: p.y, str, t: performance.now() });
      st.drawing.born = st.t - 0.0001;
      if (st.drawing.pts.length > 64) st.drawing.pts.shift();
      // 経路に沿ってインク堆積（補間）
      const steps = Math.ceil(d / 6);
      for (let i = 1; i <= steps; i++) {
        depositInk(assets, lerp(last.x, p.x, i / steps), lerp(last.y, p.y, i / steps), wWidth);
      }
    }
    function up() { const st = S.current; if (st) st.drawing = null; }

    cv.addEventListener("pointerdown", down);
    cv.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    cv.addEventListener("pointerleave", up);

    return () => {
      mounted = false;
      if (S.audio) { S.audio.dispose(); S.audio = null; }
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      if (ro) ro.disconnect();
      cv.removeEventListener("pointerdown", down);
      cv.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      cv.removeEventListener("pointerleave", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------- UI ----------------
  const windPct = clamp(hud.wind / WIND_MAX, 0, 1);
  const windColor = `hsl(215 ${lerp(10, 48, windPct)}% ${lerp(74, 62, windPct)}%)`;
  const serif = '"Hiragino Mincho ProN","Yu Mincho","Noto Serif JP",serif';

  return (
    <div
      style={{
        width: "100%", height: "100vh", minHeight: 320,
        display: "flex", alignItems: "center", justifyContent: "center",
        background: "#e9e2d0", fontFamily: serif, userSelect: "none",
        overflow: "hidden",
      }}
    >
      <div
        ref={wrapRef}
        style={{
          position: "relative",
          width: box.w, height: box.h,
          overflow: "hidden", background: "#f3eee2", touchAction: "none",
          boxShadow: "0 4px 30px rgba(60,50,30,0.25)",
        }}
      >
      <canvas ref={canvasRef} style={{ position: "absolute", inset: 0, cursor: "crosshair" }} />

      {screen === "play" && (
        <>
          <div style={{
            position: "absolute", top: 14, left: 16, color: "#3a3a46", pointerEvents: "none",
            background: "rgba(247,243,234,0.72)", borderRadius: 10, padding: "6px 14px",
            boxShadow: "0 1px 6px rgba(60,50,40,0.15)", fontSize: 15, letterSpacing: "0.08em",
          }}>
            群れ <b style={{ fontSize: 20 }}>{hud.count}</b> 羽
          </div>

          <div style={{
            position: "absolute", top: 14, left: "50%", transform: "translateX(-50%)", pointerEvents: "none",
            width: "min(300px,42vw)", background: "rgba(247,243,234,0.72)",
            borderRadius: 10, padding: "8px 14px", boxShadow: "0 1px 6px rgba(60,50,40,0.15)",
          }}>
            <div style={{ fontSize: 12, color: "#5a5a66", letterSpacing: "0.2em", textAlign: "center", marginBottom: 4 }}>
              {["一", "二", "三"][(hud.day || 1) - 1]}日目 ・ {hud.phase}の空
            </div>
            <div style={{
              height: 8, borderRadius: 6, overflow: "hidden",
              background: "linear-gradient(90deg,#f7cfa6,#9fc6dd,#e98a62,#1f2c4c)",
              position: "relative",
            }}>
              <div style={{
                position: "absolute", top: -2, left: `calc(${hud.prog * 100}% - 6px)`,
                width: 12, height: 12, borderRadius: "50%",
                background: "#fffdf5", border: "2px solid #8a7f6a",
              }} />
            </div>
          </div>

          {/* 風ゲージ（アイコンなし） */}
          <div style={{
            position: "absolute", top: 14, right: 16, pointerEvents: "none",
            background: "rgba(247,243,234,0.72)", borderRadius: 10, padding: "8px 14px",
            boxShadow: "0 1px 6px rgba(60,50,40,0.15)", width: 110,
          }}>
            <div style={{ fontSize: 11, color: "#5a5a66", letterSpacing: "0.15em", marginBottom: 4 }}>
              {windPct < 0.15 ? "風が凪いだ…" : hud.drawing ? "風を描いている" : "風"}
            </div>
            <div style={{ height: 7, background: "rgba(90,90,110,0.18)", borderRadius: 5, overflow: "hidden" }}>
              <div style={{
                width: `${windPct * 100}%`, height: "100%", borderRadius: 5,
                background: windColor, transition: "width 0.15s linear, background 0.3s",
              }} />
            </div>
          </div>

          {/* サウンドOn/Offボタン（HUDはpointerEvents:none全体禁止のため、ここだけauto例外化） */}
          <button
            onClick={toggleMute}
            style={{
              position: "absolute", top: 14 + 62, right: 16, pointerEvents: "auto",
              width: 34, height: 34, borderRadius: "50%", border: "none", padding: 0,
              background: "rgba(247,243,234,0.82)", boxShadow: "0 1px 6px rgba(60,50,40,0.18)",
              cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
            }}
            aria-label={muted ? "サウンドオン" : "サウンドオフ"}
          >
            <img src={muted ? SOUND_ICONS.off : SOUND_ICONS.on} alt="" style={{ width: 20, height: 20 }} />
          </button>
        </>
      )}

      {screen === "title" && (
        <div style={{ position: "absolute", inset: 0 }}>
          <button
            onClick={toggleMute}
            style={{
              position: "absolute", top: 14, right: 16, zIndex: 2,
              width: 34, height: 34, borderRadius: "50%", border: "none", padding: 0,
              background: "rgba(247,243,234,0.82)", boxShadow: "0 1px 6px rgba(60,50,40,0.18)",
              cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
            }}
            aria-label={muted ? "サウンドオン" : "サウンドオフ"}
          >
            <img src={muted ? SOUND_ICONS.off : SOUND_ICONS.on} alt="" style={{ width: 20, height: 20 }} />
          </button>
          <button
            onClick={() => setShowHistory(true)}
            style={{
              position: "absolute", top: 14, right: 58, zIndex: 2,
              height: 34, padding: "0 14px", borderRadius: 17, border: "none",
              background: "rgba(247,243,234,0.82)", boxShadow: "0 1px 6px rgba(60,50,40,0.18)",
              cursor: "pointer", fontSize: 12, letterSpacing: "0.1em", color: "#3c4258", fontFamily: "inherit",
            }}
          >
            記録
          </button>
          {/* タイトル（右側・縦書き：titleCGの配置） */}
          <div style={{
            position: "absolute", left: "50%", transform: "translateX(-50%)", top: box.h * 0.1,
            display: "flex", gap: Math.max(8, box.w * 0.015),
          }}>
            <h1 style={{
              writingMode: "vertical-rl", margin: 0,
              fontSize: Math.round(Math.min(76, Math.max(30, box.h * 0.155))),
              color: "#3c4258", letterSpacing: "0.22em", fontWeight: 700,
              textShadow: "0 0 18px rgba(255,250,240,0.95), 0 0 32px rgba(150,180,230,0.4)",
            }}>
              風渡り
            </h1>
            <div style={{
              writingMode: "vertical-rl", marginTop: box.h * 0.05,
              fontSize: Math.round(Math.min(14, Math.max(10, box.h * 0.024))),
              color: "#525a70", letterSpacing: "0.2em", lineHeight: 2,
              maxHeight: box.h * 0.62,
              textShadow: "0 0 8px rgba(255,250,240,0.95)",
            }}>
              指で風を描き、三日間の旅へ。
            </div>
          </div>
          {/* 操作説明とボタン（下部中央） */}
          <div style={{
            position: "absolute", left: 0, right: 0, bottom: box.h * 0.045,
            display: "flex", flexDirection: "column", alignItems: "center",
          }}>
            <div style={{
              fontSize: Math.round(Math.min(13, Math.max(10, box.h * 0.022))),
              color: "#3f4452", lineHeight: 1.8, textAlign: "center", letterSpacing: "0.04em",
              background: "rgba(246,242,232,0.62)", borderRadius: 8, padding: "6px 14px",
            }}>
              ドラッグ ＝ 風を描く（速く描くほど強い風）／ 風が凪ぐと描けない<br />
              嵐の雲は群れを散らし、鷹は群れを狙う。取り残された鳥は脱落する。
            </div>
            <button
              onClick={() => start(0)}
              disabled={!ready}
              style={{ ...btnStyle, marginTop: 10, padding: "10px 36px", fontSize: 15, opacity: ready ? 1 : 0.5 }}
            >
              {ready ? "渡りを始める" : "筆を支度中…"}
            </button>
          </div>
        </div>
      )}

      {(screen === "stageEnd" || screen === "final" || screen === "gameover") && result && (
        <div style={overlayStyle}>
          <div style={overlayInner}>
          <h2 style={{
            margin: 0, fontSize: Math.round(Math.min(40, Math.max(22, box.h * 0.075))),
            letterSpacing: "0.25em",
            color: screen === "gameover" ? "#5a3c46" : "#3c5a46", fontWeight: 600,
            textAlign: "center",
          }}>
            {screen === "gameover"
              ? "群れは空に消えた"
              : screen === "final"
              ? "渡り、果たせり"
              : `${["一", "二", "三"][result.day - 1]}日目を 渡りきった`}
          </h2>
          {screen === "final" && (
            <div style={{ marginTop: 6, fontSize: 13, color: "#6a6f80", letterSpacing: "0.15em" }}>
              三日間の渡りの果てに、{result.survivors} 羽が新しい空へ。
            </div>
          )}
          {screen === "gameover" && result.day < 3 && (
            <div style={{ marginTop: 6, fontSize: 13, color: "#6a6f80", letterSpacing: "0.15em" }}>
              {["一", "二", "三"][result.day - 1]}日目の空で、渡りは途絶えた。
            </div>
          )}
          <div style={{ marginTop: Math.max(10, box.h * 0.03), fontSize: Math.min(16, Math.max(12, box.h * 0.028)), color: "#4a4e5c", lineHeight: 2, textAlign: "center" }}>
            生き延びた鳥　<b style={{ fontSize: 20 }}>{result.survivors}</b> ／ {result.spawned} 羽<br />
            個性的な鳥の生還　<b>{result.special}</b> 羽
            {result.special > 0 && (
              <span style={{ fontSize: 12, color: "#7a7e8c" }}>（{result.specialList.join("・")}）</span>
            )}
            <br />
            光の羽　<b>{result.feathers}</b> 枚
          </div>
          <div style={{
            marginTop: Math.max(8, box.h * 0.022), display: "flex", gap: 26, alignItems: "flex-end",
          }}>
            <div style={{ textAlign: "center" }}>
              <div style={{ fontSize: 12, letterSpacing: "0.2em", color: "#6a6f80" }}>本日</div>
              <div style={{ fontSize: Math.round(Math.min(38, Math.max(24, box.h * 0.066))), color: "#3c4258", fontWeight: 700, lineHeight: 1.2 }}>
                {result.score}
              </div>
            </div>
            <div style={{ textAlign: "center" }}>
              <div style={{ fontSize: 12, letterSpacing: "0.2em", color: "#6a6f80" }}>三日間 合計</div>
              <div style={{ fontSize: Math.round(Math.min(52, Math.max(32, box.h * 0.09))), color: "#3c4258", fontWeight: 700, lineHeight: 1.2 }}>
                {result.total}
              </div>
            </div>
          </div>
          {screen === "final" && (
            <div style={{
              marginTop: Math.max(8, box.h * 0.022), padding: "10px 22px",
              background: "rgba(60,70,110,0.08)", borderRadius: 10,
              fontSize: Math.min(15, Math.max(12, box.h * 0.026)), color: "#3c4258",
              lineHeight: 2, textAlign: "center", letterSpacing: "0.05em",
            }}>
              <div style={{ fontSize: 12, letterSpacing: "0.2em", color: "#6a6f80", marginBottom: 2 }}>三日間の歩み</div>
              合計スコア　<b style={{ fontSize: 20 }}>{result.total}</b><br />
              渡りきった鳥（延べ）　<b style={{ fontSize: 18 }}>{result.survTotal}</b> 羽<br />
              集めた光の羽（延べ）　<b style={{ fontSize: 18 }}>{result.featherTotal}</b> 枚
            </div>
          )}
          {screen === "stageEnd" && (
            <button onClick={() => start(S.stageIdx + 1, S.carryTypes)} style={{ ...btnStyle, marginTop: Math.max(12, box.h * 0.03), padding: "10px 36px", fontSize: 15 }}>
              次の日へ
            </button>
          )}
          {screen === "final" && (
            <button onClick={() => start(0)} style={{ ...btnStyle, marginTop: Math.max(12, box.h * 0.03), padding: "10px 36px", fontSize: 15 }}>
              はじめから 渡る
            </button>
          )}
          {screen === "gameover" && (
            <button onClick={() => start(0)} style={{ ...btnStyle, marginTop: Math.max(12, box.h * 0.03), padding: "10px 36px", fontSize: 15 }}>
              一日目から やり直す
            </button>
          )}
          </div>
        </div>
      )}

      {showHistory && (
        <div style={overlayStyle}>
          <div style={overlayInner}>
            <div style={{ fontSize: 13, letterSpacing: "0.2em", color: "#6a6f80", marginBottom: 10 }}>記録（上位{HISTORY_MAX}件）</div>
            {history.length === 0 ? (
              <div style={{ fontSize: 13, color: "#7a7e8c", padding: "20px 0" }}>まだ記録がありません</div>
            ) : (
              <div style={{ width: Math.min(320, box.w * 0.8), maxHeight: box.h * 0.55, overflowY: "auto" }}>
                {history.map((h, i) => (
                  <div key={i} style={{
                    display: "flex", justifyContent: "space-between", alignItems: "baseline",
                    padding: "7px 4px", borderBottom: "1px solid rgba(60,66,88,0.1)",
                    fontSize: 13, color: "#3c4258",
                  }}>
                    <span style={{ color: "#8a8f9c", width: 22 }}>{i + 1}</span>
                    <span style={{ fontWeight: 700, fontSize: 16, flex: 1, textAlign: "left", marginLeft: 6 }}>{h.score}</span>
                    <span style={{ fontSize: 11, color: "#6a6f80", marginRight: 8 }}>
                      {h.cleared ? "渡りきった" : `${h.day}日目で途絶`}
                    </span>
                    <span style={{ fontSize: 10, color: "#9a9fac" }}>
                      {h.date ? new Date(h.date).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" }) : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {confirmClear ? (
              <div style={{ marginTop: 18, textAlign: "center" }}>
                <div style={{ fontSize: 12, color: "#8a5a5a", lineHeight: 1.7, marginBottom: 10 }}>
                  記録をすべて消します。<br />元に戻すことはできません。
                </div>
                <div style={{ display: "flex", gap: 12, justifyContent: "center" }}>
                  <button
                    onClick={() => { clearHistory(); setHistory([]); setConfirmClear(false); }}
                    style={{ ...btnStyle, marginTop: 0, padding: "8px 22px", fontSize: 12, background: "#8a5a5a" }}
                  >
                    消す
                  </button>
                  <button
                    onClick={() => setConfirmClear(false)}
                    style={{ ...btnStyle, marginTop: 0, padding: "8px 22px", fontSize: 12 }}
                  >
                    やめる
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 12, marginTop: 18 }}>
                {history.length > 0 && (
                  <button
                    onClick={() => setConfirmClear(true)}
                    style={{ ...btnStyle, marginTop: 0, padding: "8px 22px", fontSize: 12, background: "#8a5a5a" }}
                  >
                    記録を消去
                  </button>
                )}
                <button
                  onClick={() => { setShowHistory(false); setConfirmClear(false); }}
                  style={{ ...btnStyle, marginTop: 0, padding: "8px 22px", fontSize: 12 }}
                >
                  閉じる
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

const overlayStyle = {
  position: "absolute", inset: 0, display: "flex",
  background: "rgba(246,242,232,0.78)", backdropFilter: "blur(3px)",
  overflowY: "auto",
};

const overlayInner = {
  margin: "auto", padding: 16,
  display: "flex", flexDirection: "column", alignItems: "center",
};

const btnStyle = {
  marginTop: 28, padding: "12px 44px", fontSize: 17, letterSpacing: "0.3em",
  fontFamily: "inherit", color: "#f6f2e8", background: "#46506e",
  border: "none", borderRadius: 4, cursor: "pointer",
  boxShadow: "0 3px 12px rgba(60,70,110,0.35)",
};
