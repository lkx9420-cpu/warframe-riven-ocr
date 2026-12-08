"use strict";

const $ = id => document.getElementById(id);
const STORAGE = "warframe-riven-history-v1";
const units = {percent: "%", meters: "米", seconds: "秒", flat: "", faction_multiplier: "×"};
let metadata;
let history = [];
let recognition;
let gradeRequest;
let gradeTimer;
let previewUrl;
let gradeVersion = 0;

function option(text, value) {
  return new Option(text, value);
}

function message(text) {
  $("status").textContent = text;
}

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "请检查输入后重试。");
  return data;
}

function numberField(input) {
  return Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null;
}

function definitions() {
  return metadata.stats[$("category").value] || [];
}

function rows() {
  return [...$("stat-list").querySelectorAll(".stat")];
}

function readStats() {
  return rows().map(row => ({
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
  if (tag === "__pending_curse__") {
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

function toggleAdd() {
  $("add").disabled = !metadata || rows().length >= 12;
  const empty = $("stat-list").querySelector(".empty");
  if (rows().length) {
    empty?.remove();
  } else if (!empty) {
    const paragraph = document.createElement("p");
    paragraph.className = "empty";
    paragraph.textContent = "上传截图后自动填入词条，也可手动添加。";
    $("stat-list").append(paragraph);
  }
}

function appendStat(stat = {tag: "", positive: true, value: null}) {
  const row = $("stat-template").content.firstElementChild.cloneNode(true);
  const isPlaceholder = !!(stat.placeholder || stat.tag === "__pending_curse__");
  row.dataset.rawText = stat.raw_text || "";
  row.dataset.placeholder = String(isPlaceholder);
  updateTagOptions(row, stat.tag);
  row.querySelector(".positive").value = String(stat.positive);
  row.querySelector(".value").value = isPlaceholder ? "" : (stat.value ?? "");
  row.querySelector(".value").placeholder = isPlaceholder ? "待揭示" : "数值";
  row.querySelector(".value").disabled = isPlaceholder;
  row.querySelector(".tag").addEventListener("change", () => {
    const nowPlaceholder = row.querySelector(".tag").value === "__pending_curse__";
    row.dataset.placeholder = String(nowPlaceholder);
    row.querySelector(".value").disabled = nowPlaceholder;
    row.querySelector(".value").placeholder = nowPlaceholder ? "待揭示" : "数值";
    updateUnit(row);
  });
  row.querySelector(".positive").addEventListener("change", () => {
    const input = row.querySelector(".value");
    const stat = definitions().find(item => item.tag === row.querySelector(".tag").value);
    const value = numberField(input);
    if (!stat || value === null) return;
    const positive = row.querySelector(".positive").value === "true";
    input.value = stat.unit === "faction_multiplier"
      ? Number((1 + (positive ? 1 : -1) * Math.abs(value - 1)).toFixed(8))
      : (positive !== stat.invert_sign ? 1 : -1) * Math.abs(value);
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

function formatNumber(value, unit) {
  if (unit === "faction_multiplier") return "×" + value.toFixed(2);
  return Number(value.toFixed(2)).toString() + (units[unit] || "");
}

function renderGrade(result, recognitionWarnings = []) {
  const warnings = [...new Set([...recognitionWarnings, ...result.warnings])];
  $("warnings").textContent = warnings.join("\n");
  $("warnings").hidden = !warnings.length;
  rows().forEach((row, index) => {
    const stat = result.stats[index];
    const rating = row.querySelector(".rating");
    rating.hidden = !stat?.grade;
    row.classList.toggle("has-warning", !!stat?.warning);
    const warning = row.querySelector(".stat-warning");
    warning.hidden = !stat?.warning;
    warning.textContent = stat?.warning || "";
    const projection = row.querySelector(".projected");
    projection.hidden = stat?.projected_max_val == null;
    if (!projection.hidden) {
      const definition = definitions().find(item => item.tag === stat.tag);
      const sign = stat.positive !== definition.invert_sign ? 1 : -1;
      const value = stat.unit === "faction_multiplier"
        ? 1 + sign * stat.projected_max_val / 100 : sign * stat.projected_max_val;
      const prefix = value > 0 && stat.unit !== "faction_multiplier" ? "+" : "";
      projection.textContent = "满级预计 " + prefix + formatNumber(value, stat.unit);
    }
    if (rating.hidden) return;
    const displayPercentile = stat.unit === "faction_multiplier" && !stat.positive
      ? 100 - stat.percentile : stat.percentile;
    const track = row.querySelector(".track");
    track.querySelector(".marker").style.left = Math.max(0, Math.min(100, displayPercentile)) + "%";
    const bounds = [stat.min_val, stat.mid, stat.max_val].map(value => formatNumber(value, stat.unit));
    [".low", ".mid", ".high"].forEach((selector, i) => row.querySelector(selector).textContent = bounds[i]);
    track.setAttribute("aria-label", "理论下限 " + bounds[0] + "，中值 " + bounds[1] + "，上限 " + bounds[2]);
    row.querySelector(".delta").textContent = (stat.delta_pct >= 0 ? "+" : "") + stat.delta_pct.toFixed(1) + "%";
    row.querySelector(".delta").title = "相对理论中值偏差";
    row.querySelector(".tier").textContent = stat.grade;
    row.querySelector(".tier").dataset.grade = stat.grade;
  });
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
    if (stats.some(stat => stat.value === null) || disposition === null || !$("disposition").validity.valid) {
      renderGrade({stats: [], warnings: ["请填写有效的倾向系数与词条数值。"]});
      return;
    }
    const rank = $("rank").value;
    const controller = new AbortController();
    gradeRequest = controller;
    try {
      const result = await request("/api/grade", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({category: $("category").value || null, rank: rank === "" ? null : Number(rank),
          disposition, stats}),
        signal: controller.signal,
      });
      if (version === gradeVersion) renderGrade(result);
    } catch (error) {
      if (version === gradeVersion && error.name !== "AbortError") message("评级失败 · " + error.message);
    }
  }, 200);
}

function displayCard(card) {
  cancelGrade();
  $("weapon").value = card.weapon_zh || "";
  $("weapon-en").textContent = card.weapon_en || "";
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
  renderGrade(card);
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
    return canvas.toDataURL("image/jpeg", .72);
  } finally {
    bitmap.close();
  }
}

function saveHistory() {
  try {
    localStorage.setItem(STORAGE, JSON.stringify(history));
  } catch {
    message("本次历史仅保留在当前页面，本地存储空间不足或不可用。");
  }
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
    if (entry.thumbnail) {
      picture.src = entry.thumbnail;
      open.append(picture);
    }
    const content = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = entry.card.weapon_zh || "未确认武器";
    const date = document.createElement("small");
    date.textContent = new Date(entry.date).toLocaleString();
    const summary = document.createElement("small");
    summary.textContent = entry.card.stats.map(s => [s.name, s.grade].filter(Boolean).join(" ")).join(" · ");
    content.append(title, date, summary);
    open.append(content);
    open.type = "button";
    open.onclick = () => {
      recognition?.abort();
      if (entry.thumbnail) showPreview(entry.thumbnail);
      else {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = null;
        $("preview").hidden = true;
        $("preview").removeAttribute("src");
        $("drop-copy").hidden = false;
        $("drop").removeAttribute("aria-label");
      }
      displayCard(entry.card);
      message("正在查看历史记录");
    };
    const remove = document.createElement("button");
    remove.className = "icon-button";
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", "删除 " + title.textContent + " 的记录");
    remove.onclick = () => {
      history = history.filter(record => record !== entry);
      saveHistory();
    };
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
    const card = await request("/api/recognize", {method: "POST", body: form, signal: controller.signal});
    if (controller.signal.aborted) return;
    displayCard(card);
    message(card.stats.length ? "识别完成 · 可在右侧修正结果" : "未找到词条 · 请换一张清晰的卡面截图或手动添加");
    if (!card.weapon && !card.stats.length) return;
    const thumbnail = await makeThumbnail(file).catch(() => "");
    if (controller.signal.aborted) return;
    history.unshift({date: Date.now(), thumbnail, card: {...card, raw_ocr: []}});
    history = history.slice(0, 30);
    saveHistory();
  } catch (error) {
    if (!controller.signal.aborted) message("识别失败 · " + error.message);
  }
}

function updateCategory() {
  rows().forEach(row => updateTagOptions(row, row.querySelector(".tag").value));
  scheduleGrade();
}

async function init() {
  $("add").disabled = true;
  $("clear").disabled = true;
  try {
    metadata = await request("/api/metadata");
  } catch {
    message("无法读取本地游戏数据，请确认服务已启动。");
    return;
  }
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE) || "[]");
    if (Array.isArray(stored)) history = stored.filter(entry => Array.isArray(entry?.card?.stats));
  } catch {
    message("无法读取本地历史。");
  }
  $("category").replaceChildren(option("请选择", ""), ...Object.entries(metadata.categories).map(([id, name]) => option(name, id)));
  $("rank").replaceChildren(option("未知", ""), ...Array.from({length: 9}, (_, i) => option(String(i), String(i))));
  $("disposition").value = metadata.default_disposition.toFixed(2);
  $("weapon-list").replaceChildren(...metadata.weapons.flatMap(weapon => {
    const chinese = option(weapon.en, weapon.zh);
    const english = option(weapon.zh, weapon.en);
    return weapon.zh === weapon.en ? [chinese] : [chinese, english];
  }));
  $("weapon").addEventListener("change", () => {
    const search = $("weapon").value.trim().toLowerCase();
    const weapon = metadata.weapons.find(item => [item.zh, item.en, ...item.aliases].some(name => name.toLowerCase() === search));
    $("weapon-en").textContent = weapon?.en || "";
    if (weapon) {
      $("weapon").value = weapon.zh;
      $("category").value = weapon.category;
    }
    updateCategory();
  });
  $("category").addEventListener("change", updateCategory);
  ["rank", "polarity"].forEach(id => $(id).addEventListener("change", scheduleGrade));
  ["weapon", "riven-name", "mr", "rerolls", "disposition"].forEach(id => $(id).addEventListener("input", scheduleGrade));
  $("add").onclick = () => { appendStat(); scheduleGrade(); };
  $("clear").onclick = () => {
    if (!window.confirm("清空所有本地识别历史？")) return;
    history = [];
    saveHistory();
  };
  $("drop").onclick = () => $("file").click();
  $("file").onchange = () => {
    recognize($("file").files[0]);
    $("file").value = "";
  };
  $("drop").ondragover = event => { event.preventDefault(); $("drop").classList.add("dragging"); };
  $("drop").ondragleave = () => $("drop").classList.remove("dragging");
  $("drop").ondrop = event => {
    event.preventDefault();
    $("drop").classList.remove("dragging");
    recognize(event.dataTransfer.files[0]);
  };
  document.addEventListener("paste", event => {
    const image = [...(event.clipboardData?.files || [])].find(file => file.type.startsWith("image/"));
    if (image) { event.preventDefault(); recognize(image); }
  });
  toggleAdd();
  renderHistory();
}

init();
