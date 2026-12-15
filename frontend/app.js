"use strict";

const $ = id => document.getElementById(id);
const STORAGE = "warframe-riven-history-v1";
const units = { percent: "%", meters: "米", seconds: "秒", flat: "", faction_multiplier: "×" };
const POLARITY_LABEL = { vazarin: "D 极性", madurai: "Y 极性", naramon: "— 极性", unknown: "" };

let metadata;
let history = [];
let recognition;
let gradeRequest;
let gradeTimer;
let previewUrl;
let gradeVersion = 0;
let lastCardView = null;

function option(text, value) { return new Option(text, value); }
function message(text) { $("status").textContent = text; }

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "请检查输入后重试。");
  return data;
}

function numberField(input) { return Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null; }
function definitions() { return (metadata && metadata.stats[$("category").value]) || []; }
function editRows() { return [...$("stat-list").querySelectorAll(".stat-edit-row")]; }
function fmtNum(n, digits = 1) { return Number(n.toFixed(digits)).toString(); }
function fmtDelta(delta) { const r = Number(delta.toFixed(1)); return `${r >= 0 ? "+" : ""}${r}%`; }

function positionLabel(percentile) {
  if (percentile >= 95) return "触顶";
  if (percentile >= 72) return "高位";
  if (percentile >= 55) return "中上";
  if (percentile >= 35) return "中位";
  if (percentile >= 18) return "中下";
  if (percentile >= 5) return "低位";
  return "触底";
}

function isPendingStat(stat) {
  return !!(stat && (stat.placeholder || stat.tag === "__pending_curse__" || stat.tag === "__pending_buff__"));
}

function statTheme(stat, pos) {
  if (isPendingStat(stat)) return "theme-placeholder";
  if (!stat.positive) return "theme-pink";
  if (pos === "触顶") return "theme-gold";
  if (stat.delta_pct != null && stat.delta_pct >= 0) return "theme-cyan";
  return "theme-pink";
}

function formatCurrentValue(stat) {
  if (isPendingStat(stat)) return "待揭示";
  if (stat.value == null) return "—";
  if (stat.unit === "faction_multiplier") return "×" + Number(stat.value.toFixed(2));
  const prefix = stat.value > 0 ? "+" : "";
  const suffix = stat.unit === "meters" ? "m" : stat.unit === "seconds" ? "s" : "";
  return prefix + fmtNum(stat.value, 1) + suffix;
}

function formatRangePair(stat) {
  if (stat.min_val == null || stat.max_val == null) return "";
  if (stat.unit === "faction_multiplier") return `×${stat.min_val.toFixed(2)}-×${stat.max_val.toFixed(2)}`;
  return `${fmtNum(stat.min_val, 1)}-${fmtNum(stat.max_val, 1)}`;
}

function readStats() {
  return editRows().map(row => ({
    tag: row.querySelector(".tag").value,
    positive: row.querySelector(".positive").value === "true",
    value: row.dataset.placeholder === "true" ? 0 : numberField(row.querySelector(".value")),
    raw_text: row.dataset.rawText || null,
    placeholder: row.dataset.placeholder === "true",
  }));
}

function updateTagOptions(row, tag) {
  const select = row.querySelector(".tag");
  select.replaceChildren(option(row.dataset.rawText || "请选择词条", ""),
    ...definitions().map(stat => option(stat.zh, stat.tag)));
  if (tag === "__pending_buff__") {
    select.add(option("◆ 待定正面词条（拼接预览）", "__pending_buff__"));
  } else if (tag === "__pending_curse__") {
    select.add(option("◆ 待定负面词条（拼接预览）", "__pending_curse__"));
  } else if (tag && !definitions().some(stat => stat.tag === tag)) {
    const known = Object.values(metadata.stats).flat().find(stat => stat.tag === tag);
    select.add(option(row.dataset.rawText || known?.zh || tag, tag));
  }
  select.value = tag;
  updateUnit(row);
}

function updateUnit(row) {
  const tag = row.querySelector(".tag").value;
  const definition = definitions().find(stat => stat.tag === tag);
  row.querySelector(".unit").textContent = units[definition?.unit] || "";
}

function toggleAdd() { $("add").disabled = !metadata || editRows().length >= 12; }

function appendStat(stat = { tag: "", positive: true, value: null }) {
  const row = $("stat-template").content.firstElementChild.cloneNode(true);
  const isPlaceholder = isPendingStat(stat);
  row.dataset.rawText = stat.raw_text || "";
  row.dataset.placeholder = String(isPlaceholder);
  updateTagOptions(row, stat.tag);
  row.querySelector(".positive").value = String(stat.positive);
  row.querySelector(".value").value = isPlaceholder ? "" : (stat.value ?? "");
  row.querySelector(".value").placeholder = isPlaceholder ? "待揭示" : "数值";
  row.querySelector(".value").disabled = isPlaceholder;
  row.querySelector(".tag").addEventListener("change", () => {
    const val = row.querySelector(".tag").value;
    const nowPlaceholder = val === "__pending_curse__" || val === "__pending_buff__";
    row.dataset.placeholder = String(nowPlaceholder);
    row.querySelector(".value").disabled = nowPlaceholder;
    row.querySelector(".value").placeholder = nowPlaceholder ? "待揭示" : "数值";
    updateUnit(row);
  });
  row.querySelector(".positive").addEventListener("change", () => {
    const input = row.querySelector(".value");
    const def = definitions().find(item => item.tag === row.querySelector(".tag").value);
    const value = numberField(input);
    if (!def || value === null) return;
    const positive = row.querySelector(".positive").value === "true";
    input.value = def.unit === "faction_multiplier"
      ? Number((1 + (positive ? 1 : -1) * Math.abs(value - 1)).toFixed(8))
      : (positive !== def.invert_sign ? 1 : -1) * Math.abs(value);
  });
  row.addEventListener("input", scheduleGrade);
  row.addEventListener("change", scheduleGrade);
  row.querySelector(".remove").addEventListener("click", () => {
    row.remove();
    toggleAdd();
    scheduleGrade();
  });
  $("stat-list").append(row);
  toggleAdd();
}

function renderAnalysisCard(cardView, extraWarnings = []) {
  lastCardView = cardView;
  const warnings = [...new Set([...extraWarnings, ...(cardView.warnings || [])])];
  $("warnings").textContent = warnings.join("\n");
  $("warnings").hidden = !warnings.length;
  const hasContent = Boolean(cardView.weapon_zh || cardView.stats.length);
  $("copy-image").disabled = !hasContent;
  $("save-image").disabled = !hasContent;

  $("card-weapon").textContent = cardView.weapon_zh || cardView.riven_name || "未命名紫卡";
  $("card-weapon-en").textContent = cardView.weapon_en || "";
  const posCount = cardView.stats.filter(s => s.positive).length;
  const negCount = cardView.stats.length - posCount;
  const subParts = [];
  if (cardView.stats.length) subParts.push(`${posCount}正${negCount}负`);
  if (cardView.mr != null && cardView.mr !== "") subParts.push(`段位 ${cardView.mr}`);
  if (cardView.rerolls != null && cardView.rerolls !== "") subParts.push(`${cardView.rerolls}洗`);
  if (cardView.rank != null && cardView.rank < 8) subParts.push(`${cardView.rank}/8级`);
  $("card-subtitle").textContent = subParts.join(" · ") || "等待识别";

  const catLabel = cardView.category ? metadata.categories[cardView.category] || cardView.category : "未选大类";
  $("card-badge-meta").textContent = `${catLabel} · 倾向 ${Number(cardView.disposition).toFixed(2)}`;

  const container = $("analysis-rows");
  container.replaceChildren();
  if (!cardView.stats.length) {
    const empty = document.createElement("p");
    empty.className = "empty analysis-empty";
    empty.textContent = "上传或粘贴紫卡截图后，将在此展示每条属性的参考区间、位置与偏差。";
    container.append(empty);
  } else {
    for (const stat of cardView.stats) {
      const isPlaceholder = isPendingStat(stat);
      const displayPct = stat.percentile == null
        ? 50
        : stat.unit === "faction_multiplier" && !stat.positive ? 100 - stat.percentile : stat.percentile;
      const clampedPct = Math.max(0, Math.min(100, displayPct));
      const pos = isPlaceholder ? "待揭示" : stat.percentile != null ? positionLabel(stat.percentile) : "—";
      const theme = statTheme(stat, pos);
      const row = document.createElement("div");
      row.className = `analysis-row ${theme}${stat.warning ? " is-warning" : ""}`;

      const col1 = document.createElement("div");
      const pill = document.createElement("span");
      pill.className = "col-stat-pill";
      pill.textContent = isPlaceholder ? (stat.positive ? "◆ 待定正面" : "◆ 待定负面") : stat.name || stat.raw_text || "未识别词条";
      col1.append(pill);

      const col2 = document.createElement("div");
      col2.className = "col-value";
      col2.textContent = formatCurrentValue(stat);
      if (stat.projected_max_val != null) {
        const def = definitions().find(d => d.tag === stat.tag);
        const sign = def && stat.positive !== def.invert_sign ? 1 : -1;
        const maxDisp = stat.unit === "faction_multiplier"
          ? `×${(1 + (sign * stat.projected_max_val) / 100).toFixed(2)}`
          : `${sign > 0 ? "+" : ""}${fmtNum(sign * stat.projected_max_val, 1)}`;
        const proj = document.createElement("small");
        proj.textContent = `满级 ${maxDisp}`;
        col2.append(proj);
      }

      const col3 = document.createElement("div");
      col3.className = "col-range";
      if (!isPlaceholder && stat.min_val != null && stat.max_val != null) {
        const label = document.createElement("div");
        label.className = "range-label";
        label.textContent = formatRangePair(stat);
        const bar = document.createElement("div");
        bar.className = "range-bar";
        bar.setAttribute("role", "img");
        bar.setAttribute("aria-label", `参考区间 ${label.textContent}`);
        const fill = document.createElement("div");
        fill.className = "range-fill";
        fill.style.width = `${clampedPct}%`;
        const tick = document.createElement("div");
        tick.className = "range-mid-tick";
        const dot = document.createElement("div");
        dot.className = "range-dot";
        dot.style.left = `${clampedPct}%`;
        bar.append(fill, tick, dot);
        col3.append(label, bar);
      } else if (isPlaceholder) {
        const label = document.createElement("div");
        label.className = "range-label";
        label.textContent = stat.positive ? "拼接预览占位（占 1 正词条槽位）" : "拼接预览占位（占 1 负词条槽位）";
        col3.append(label);
      }
      if (stat.warning) {
        const note = document.createElement("div");
        note.className = "row-note";
        note.textContent = stat.warning;
        col3.append(note);
      }

      const col4 = document.createElement("div");
      col4.className = "col-pos";
      col4.textContent = pos;

      const col5 = document.createElement("div");
      col5.className = "col-delta";
      const deltaEl = document.createElement("span");
      deltaEl.className = "delta-pill";
      deltaEl.textContent = isPlaceholder ? "待定" : stat.delta_pct != null ? fmtDelta(stat.delta_pct) : "—";
      col5.append(deltaEl);

      row.append(col1, col2, col3, col4, col5);
      container.append(row);
    }
  }

  const positives = cardView.stats.filter(s => s.positive).map(s => (isPendingStat(s) ? "待定正面" : s.name || s.raw_text)).filter(Boolean);
  const negatives = cardView.stats.filter(s => !s.positive).map(s => (isPendingStat(s) ? "待定负面" : s.name || s.raw_text)).filter(Boolean);
  const footParts = [];
  if (positives.length) footParts.push(`正向: ${positives.join(" / ")}`);
  if (negatives.length) footParts.push(`负向: ${negatives.join(" / ")}`);
  if (cardView.polarity && POLARITY_LABEL[cardView.polarity]) footParts.push(POLARITY_LABEL[cardView.polarity]);
  if (cardView.riven_name) footParts.push(cardView.riven_name);
  $("card-summary").textContent = footParts.join("   ") || "支持普通紫卡与更新 44 拼接紫卡";
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.closePath();
}

function exportAnalysisCanvas(cardView) {
  const scale = 2, W = 960, rowH = 74, headerH = 148, tableHeadH = 44;
  const rowsH = Math.max(1, cardView.stats.length) * rowH;
  const H = headerH + tableHeadH + rowsH + 76;
  const canvas = document.createElement("canvas");
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#161128");
  bg.addColorStop(0.55, "#110d1e");
  bg.addColorStop(1, "#0f1424");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const topGrad = ctx.createLinearGradient(0, 0, W, 0);
  topGrad.addColorStop(0, "#ff3fa4");
  topGrad.addColorStop(0.5, "#a855f7");
  topGrad.addColorStop(1, "#38bdf8");
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, 4);

  const font = '"Microsoft YaHei", "Segoe UI", sans-serif';
  ctx.fillStyle = "#a99bc4";
  ctx.font = `500 15px ${font}`;
  ctx.fillText("紫卡分析", 32, 42);
  ctx.fillStyle = "#ffffff";
  ctx.font = `800 38px ${font}`;
  ctx.fillText(cardView.weapon_zh || cardView.riven_name || "紫卡", 32, 88);
  ctx.fillStyle = "#d0c7e3";
  ctx.font = `600 17px ${font}`;
  ctx.fillText($("card-subtitle").textContent, 32, 122);

  drawRoundedRect(ctx, W - 270, 26, 238, 76, 12);
  ctx.fillStyle = "rgba(15, 22, 38, 0.8)";
  ctx.fill();
  ctx.strokeStyle = "rgba(90, 116, 152, 0.45)";
  ctx.stroke();
  ctx.fillStyle = "#34e0f8";
  ctx.fillRect(W - 252, 42, 3.5, 44);
  ctx.fillStyle = "#e6f3fa";
  ctx.font = `700 17px ${font}`;
  ctx.fillText("紫卡鉴定台", W - 236, 61);
  ctx.fillStyle = "#b8cde0";
  ctx.font = `500 14px ${font}`;
  ctx.fillText($("card-badge-meta").textContent, W - 236, 84);

  const tx = 28, ty = headerH, tw = W - 56, th = tableHeadH + rowsH;
  drawRoundedRect(ctx, tx, ty, tw, th, 14);
  ctx.fillStyle = "rgba(22, 16, 40, 0.88)";
  ctx.fill();
  ctx.strokeStyle = "rgba(86, 65, 132, 0.55)";
  ctx.stroke();

  const cols = [tx + 24, tx + 275, tx + 425, tx + 685, tx + 810];
  ctx.fillStyle = "#8f83ad";
  ctx.font = `600 14px ${font}`;
  ctx.fillText("词条", cols[0], ty + 28);
  ctx.fillText("当前值", cols[1], ty + 28);
  ctx.fillText("参考区间", cols[2], ty + 28);
  ctx.textAlign = "center";
  ctx.fillText("位置", cols[3], ty + 28);
  ctx.fillText("偏差", cols[4], ty + 28);
  ctx.textAlign = "left";

  cardView.stats.forEach((stat, idx) => {
    const ry = ty + tableHeadH + idx * rowH;
    const isPlaceholder = isPendingStat(stat);
    const pos = isPlaceholder ? "待揭示" : stat.percentile != null ? positionLabel(stat.percentile) : "—";
    const theme = statTheme(stat, pos);
    const colors = {
      "theme-gold": { main: "#ffd84d", bar: "#facc15", pillBg: "rgba(112, 86, 18, 0.82)", pillTxt: "#ffe055" },
      "theme-cyan": { main: "#ffffff", bar: "#2dd4f7", pillBg: "rgba(24, 66, 102, 0.82)", pillTxt: "#4bd4ff" },
      "theme-pink": { main: "#ffffff", bar: "#f44b9a", pillBg: "rgba(102, 24, 74, 0.82)", pillTxt: "#ff69b4" },
      "theme-placeholder": { main: "#7ee7f8", bar: "#34d8f2", pillBg: "rgba(20, 62, 86, 0.6)", pillTxt: "#7ee7f8" },
    }[theme];

    drawRoundedRect(ctx, cols[0], ry + 18, 215, 38, 9);
    ctx.fillStyle = "rgba(44, 30, 74, 0.9)";
    ctx.fill();
    ctx.fillStyle = theme === "theme-gold" ? "#ffd84d" : "#ede6fa";
    ctx.font = `700 16px ${font}`;
    ctx.textAlign = "center";
    ctx.fillText(isPlaceholder ? (stat.positive ? "◆ 待定正面" : "◆ 待定负面") : stat.name || stat.raw_text || "未识别", cols[0] + 107.5, ry + 43);

    ctx.textAlign = "left";
    ctx.fillStyle = colors.main;
    ctx.font = `800 25px ${font}`;
    ctx.fillText(formatCurrentValue(stat), cols[1], ry + 46);

    if (!isPlaceholder && stat.min_val != null && stat.max_val != null) {
      ctx.fillStyle = "#9b91b8";
      ctx.font = `500 14px ${font}`;
      ctx.fillText(formatRangePair(stat), cols[2], ry + 28);
      const bx = cols[2], by = ry + 42, bw = 200, bh = 6;
      const pct = Math.max(0, Math.min(100, stat.unit === "faction_multiplier" && !stat.positive ? 100 - stat.percentile : stat.percentile));
      drawRoundedRect(ctx, bx, by, bw, bh, 3);
      ctx.fillStyle = "rgba(74, 58, 110, 0.7)";
      ctx.fill();
      drawRoundedRect(ctx, bx, by, (bw * pct) / 100, bh, 3);
      ctx.fillStyle = colors.bar;
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.fillRect(bx + bw / 2 - 0.75, by - 4, 1.5, bh + 8);
      ctx.beginPath();
      ctx.arc(bx + (bw * pct) / 100, by + bh / 2, 6, 0, Math.PI * 2);
      ctx.fillStyle = colors.bar;
      ctx.fill();
    }

    ctx.textAlign = "center";
    ctx.fillStyle = theme === "theme-gold" ? "#ffd84d" : "#bfb5d6";
    ctx.font = `700 16px ${font}`;
    ctx.fillText(pos, cols[3], ry + 43);

    drawRoundedRect(ctx, cols[4] - 44, ry + 19, 88, 36, 8);
    ctx.fillStyle = colors.pillBg;
    ctx.fill();
    ctx.fillStyle = colors.pillTxt;
    ctx.font = `700 15px ${font}`;
    ctx.fillText(isPlaceholder ? "待定" : stat.delta_pct != null ? fmtDelta(stat.delta_pct) : "—", cols[4], ry + 43);
    ctx.textAlign = "left";
  });

  ctx.fillStyle = "#9e93b8";
  ctx.font = `500 14px ${font}`;
  ctx.fillText($("card-summary").textContent, 32, H - 24);
  return canvas;
}

function cancelGrade() {
  clearTimeout(gradeTimer);
  gradeRequest?.abort();
  return ++gradeVersion;
}

function scheduleGrade() {
  const version = cancelGrade();
  gradeTimer = setTimeout(async () => {
    const stats = readStats();
    const disposition = numberField($("disposition"));
    if (stats.some(stat => !stat.placeholder && stat.value === null) || disposition === null || !$("disposition").validity.valid) {
      renderAnalysisCard({
        weapon_zh: $("weapon").value.trim(), weapon_en: $("card-weapon-en").textContent,
        riven_name: $("riven-name").value.trim(), category: $("category").value || null,
        polarity: $("polarity").value, rank: $("rank").value === "" ? null : Number($("rank").value),
        mr: $("mr").value === "" ? null : Number($("mr").value),
        rerolls: $("rerolls").value === "" ? null : Number($("rerolls").value),
        disposition: disposition || metadata.default_disposition, stats: [], warnings: ["请填写有效的倾向系数与词条数值。"],
      });
      return;
    }
    const rank = $("rank").value;
    const controller = new AbortController();
    gradeRequest = controller;
    try {
      const result = await request("/api/grade", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: $("category").value || null, rank: rank === "" ? null : Number(rank), disposition, stats }),
        signal: controller.signal,
      });
      if (version === gradeVersion) {
        renderAnalysisCard({
          ...result,
          weapon_zh: $("weapon").value.trim(), weapon_en: $("card-weapon-en").textContent,
          riven_name: $("riven-name").value.trim(), polarity: $("polarity").value,
          mr: $("mr").value === "" ? null : Number($("mr").value),
          rerolls: $("rerolls").value === "" ? null : Number($("rerolls").value),
        });
      }
    } catch (error) {
      if (version === gradeVersion && error.name !== "AbortError") message("评级失败 · " + error.message);
    }
  }, 200);
}

function displayCard(card) {
  cancelGrade();
  $("weapon").value = card.weapon_zh || "";
  $("riven-name").value = card.riven_name || "";
  $("category").value = card.category || "";
  $("polarity").value = card.polarity || "unknown";
  $("rank").value = card.rank ?? "";
  $("mr").value = card.mr ?? "";
  $("rerolls").value = card.rerolls ?? "";
  $("disposition").value = card.disposition.toFixed(2);
  $("stat-list").replaceChildren();
  card.stats.forEach(appendStat);
  toggleAdd();
  renderAnalysisCard(card);
}

function showPreview(url) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = url.startsWith("blob:") ? url : null;
  $("preview").src = url;
  $("preview").hidden = false;
  $("drop-copy").hidden = true;
  $("drop").setAttribute("aria-label", "更换截图");
}

async function makeThumbnail(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, 280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.72);
  } finally {
    bitmap.close();
  }
}

function saveHistory() {
  try { localStorage.setItem(STORAGE, JSON.stringify(history)); }
  catch { message("本次历史仅保留在当前页面，本地存储空间不足或不可用。"); }
  renderHistory();
}

function renderHistory() {
  const list = $("history-list");
  list.replaceChildren();
  $("clear").disabled = !history.length;
  if (!history.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "还没有识别记录。";
    list.append(empty);
  }
  history.forEach(entry => {
    const item = document.createElement("div");
    item.className = "history-entry";
    const open = document.createElement("button");
    open.className = "history-open";
    const picture = document.createElement("img");
    picture.alt = "";
    if (entry.thumbnail) { picture.src = entry.thumbnail; open.append(picture); }
    const content = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = entry.card.weapon_zh || "未确认武器";
    const date = document.createElement("small");
    date.textContent = new Date(entry.date).toLocaleString();
    const summary = document.createElement("small");
    summary.textContent = entry.card.stats.map(s => (isPendingStat(s) ? (s.positive ? "待定正面" : "待定负面") : [s.name, s.delta_pct != null ? fmtDelta(s.delta_pct) : ""].filter(Boolean).join(" "))).join(" · ");
    content.append(title, date, summary);
    open.append(content);
    open.type = "button";
    open.onclick = () => {
      recognition?.abort();
      if (entry.thumbnail) showPreview(entry.thumbnail);
      displayCard(entry.card);
      message("正在查看历史记录");
    };
    const remove = document.createElement("button");
    remove.className = "icon-button";
    remove.type = "button";
    remove.textContent = "×";
    remove.onclick = () => { history = history.filter(record => record !== entry); saveHistory(); };
    item.append(open, remove);
    list.append(item);
  });
}

async function recognize(file) {
  if (!file || !metadata) return;
  if ((file.type && !file.type.startsWith("image/")) || file.size > 20 * 1024 * 1024) {
    message("请选择不超过 20 MB 的图片。");
    return;
  }
  recognition?.abort();
  cancelGrade();
  const controller = new AbortController();
  recognition = controller;
  showPreview(URL.createObjectURL(file));
  message("正在识别截图…");
  const form = new FormData();
  form.set("file", file);
  form.set("disposition", $("disposition").validity.valid && $("disposition").value
    ? $("disposition").value : String(metadata.default_disposition));
  try {
    const card = await request("/api/recognize", { method: "POST", body: form, signal: controller.signal });
    if (controller.signal.aborted) return;
    displayCard(card);
    message(card.stats.length ? "识别完成 · 点「修正参数」可微调，或一键复制分析图" : "未找到词条 · 请换一张清晰的卡面截图或手动添加");
    if (!card.weapon && !card.stats.length) return;
    const thumbnail = await makeThumbnail(file).catch(() => "");
    if (controller.signal.aborted) return;
    history.unshift({ date: Date.now(), thumbnail, card: { ...card, raw_ocr: [] } });
    history = history.slice(0, 30);
    saveHistory();
  } catch (error) {
    if (!controller.signal.aborted) message("识别失败 · " + error.message);
  }
}

function updateCategory() {
  editRows().forEach(row => updateTagOptions(row, row.querySelector(".tag").value));
  scheduleGrade();
}

async function init() {
  $("add").disabled = true;
  $("clear").disabled = true;
  try { metadata = await request("/api/metadata"); }
  catch { message("无法读取本地游戏数据，请确认服务已启动。"); return; }
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE) || "[]");
    if (Array.isArray(stored)) history = stored.filter(entry => Array.isArray(entry?.card?.stats));
  } catch { message("无法读取本地历史。"); }

  $("category").replaceChildren(option("请选择", ""), ...Object.entries(metadata.categories).map(([id, name]) => option(name, id)));
  $("rank").replaceChildren(option("未知", ""), ...Array.from({ length: 9 }, (_, i) => option(String(i), String(i))));
  $("disposition").value = metadata.default_disposition.toFixed(2);
  $("weapon-list").replaceChildren(...metadata.weapons.flatMap(weapon => {
    const chinese = option(weapon.en, weapon.zh);
    const english = option(weapon.zh, weapon.en);
    return weapon.zh === weapon.en ? [chinese] : [chinese, english];
  }));
  $("weapon").addEventListener("change", () => {
    const search = $("weapon").value.trim().toLowerCase();
    const weapon = metadata.weapons.find(item => [item.zh, item.en, ...item.aliases].some(name => name.toLowerCase() === search));
    $("card-weapon-en").textContent = weapon?.en || "";
    if (weapon) { $("weapon").value = weapon.zh; $("category").value = weapon.category; }
    updateCategory();
  });
  $("category").addEventListener("change", updateCategory);
  ["rank", "polarity"].forEach(id => $(id).addEventListener("change", scheduleGrade));
  ["weapon", "riven-name", "mr", "rerolls", "disposition"].forEach(id => $(id).addEventListener("input", scheduleGrade));
  $("add").onclick = () => { appendStat(); scheduleGrade(); };
  $("toggle-editor").onclick = () => {
    const panel = $("editor-panel");
    const open = panel.hidden;
    panel.hidden = !open;
    $("toggle-editor").setAttribute("aria-expanded", String(open));
    $("toggle-editor").textContent = open ? "收起参数" : "修正参数";
  };
  $("copy-image").onclick = async () => {
    if (!lastCardView) return;
    exportAnalysisCanvas(lastCardView).toBlob(async blob => {
      if (!blob) return;
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        message("分析卡片图片已复制到剪贴板！");
      } catch {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `${lastCardView.weapon_zh || "riven"}-分析.png`;
        a.click();
        message("已自动下载 PNG。");
      }
    }, "image/png");
  };
  $("save-image").onclick = () => {
    if (!lastCardView) return;
    const a = document.createElement("a");
    a.href = exportAnalysisCanvas(lastCardView).toDataURL("image/png");
    a.download = `${lastCardView.weapon_zh || "riven"}-分析.png`;
    a.click();
    message("已保存分析图 PNG。");
  };
  $("clear").onclick = () => { if (!window.confirm("清空所有本地识别历史？")) return; history = []; saveHistory(); };
  $("upload-btn").onclick = () => $("file").click();
  $("drop").onclick = () => $("file").click();
  $("file").onchange = () => { recognize($("file").files[0]); $("file").value = ""; };
  $("drop").ondragover = event => { event.preventDefault(); $("drop").classList.add("dragging"); };
  $("drop").ondragleave = () => $("drop").classList.remove("dragging");
  $("drop").ondrop = event => { event.preventDefault(); $("drop").classList.remove("dragging"); recognize(event.dataTransfer.files[0]); };
  document.addEventListener("paste", event => {
    const image = [...(event.clipboardData?.files || [])].find(file => file.type.startsWith("image/"));
    if (image) { event.preventDefault(); recognize(image); }
  });
  toggleAdd();
  renderHistory();
}

init();
