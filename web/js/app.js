import { CATEGORIES, DEFAULT_DISPOSITION, gradeCard } from "./grader.js";
import { createParser } from "./parser.js";
import { countRankDots, detectCard, detectPolarity, resolveRank } from "./vision.js";
import { initOcrEngine, readCardCanvas } from "./ocr.js";

const $ = id => document.getElementById(id);
const STORAGE = "warframe-riven-history-v1";
const units = { percent: "%", meters: "米", seconds: "秒", flat: "", faction_multiplier: "×" };

let metadata = null;
let statsByTag = {};
let parser = null;
let history = [];
let previewUrl = null;
let recognizeRunId = 0;

function option(text, value) {
  return new Option(text, value);
}

function message(text) {
  $("status").textContent = text;
}

function numberField(input) {
  return Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null;
}

function definitions() {
  return (metadata && metadata.stats[$("category").value]) || [];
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
  select.replaceChildren(
    option(row.dataset.rawText || "请选择词条", ""),
    ...definitions().map(stat => option(stat.zh, stat.tag))
  );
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

function appendStat(stat = { tag: "", positive: true, value: null }) {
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
    const def = definitions().find(item => item.tag === row.querySelector(".tag").value);
    const value = numberField(input);
    if (!def || value === null) return;
    const positive = row.querySelector(".positive").value === "true";
    input.value = def.unit === "faction_multiplier"
      ? Number((1 + (positive ? 1 : -1) * Math.abs(value - 1)).toFixed(8))
      : (positive !== def.invert_sign ? 1 : -1) * Math.abs(value);
  });
  row.addEventListener("input", runGradeNow);
  row.addEventListener("change", runGradeNow);
  row.querySelector(".remove").addEventListener("click", () => {
    row.remove();
    toggleAdd();
    runGradeNow();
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
        ? 1 + (sign * stat.projected_max_val) / 100
        : sign * stat.projected_max_val;
      const prefix = value > 0 && stat.unit !== "faction_multiplier" ? "+" : "";
      projection.textContent = "满级预计 " + prefix + formatNumber(value, stat.unit);
    }
    if (rating.hidden) return;
    const displayPercentile =
      stat.unit === "faction_multiplier" && !stat.positive ? 100 - stat.percentile : stat.percentile;
    const track = row.querySelector(".track");
    track.querySelector(".marker").style.left = Math.max(0, Math.min(100, displayPercentile)) + "%";
    const bounds = [stat.min_val, stat.mid, stat.max_val].map(value => formatNumber(value, stat.unit));
    [".low", ".mid", ".high"].forEach((selector, i) => (row.querySelector(selector).textContent = bounds[i]));
    track.setAttribute("aria-label", `理论下限 ${bounds[0]}，中值 ${bounds[1]}，上限 ${bounds[2]}`);
    row.querySelector(".delta").textContent = (stat.delta_pct >= 0 ? "+" : "") + stat.delta_pct.toFixed(1) + "%";
    row.querySelector(".delta").title = "相对理论中值偏差";
    row.querySelector(".tier").textContent = stat.grade;
    row.querySelector(".tier").dataset.grade = stat.grade;
  });
}

function runGradeNow() {
  if (!metadata) return;
  const stats = readStats();
  const disposition = numberField($("disposition"));
  if (stats.some(stat => !stat.placeholder && stat.value === null) || disposition === null || !$("disposition").validity.valid) {
    renderGrade({ stats: [], warnings: ["请填写有效的倾向系数与词条数值。"] });
    return;
  }
  const rank = $("rank").value;
  const result = gradeCard(
    {
      category: $("category").value || null,
      rank: rank === "" ? null : Number(rank),
      disposition,
      stats,
    },
    statsByTag
  );
  renderGrade(result);
}

function displayCard(card) {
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

async function fileToCanvas(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    return canvas;
  } finally {
    bitmap.close();
  }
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
      recognizeRunId++;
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
  const runId = ++recognizeRunId;
  showPreview(URL.createObjectURL(file));

  try {
    const engine = await initOcrEngine(statusText => {
      if (runId === recognizeRunId) message(statusText);
    });
    if (runId !== recognizeRunId) return;

    message("正在浏览器本地识别截图…");
    const sourceCanvas = await fileToCanvas(file);
    const cardCanvas = detectCard(sourceCanvas);
    const rawOcr = await readCardCanvas(cardCanvas, engine);
    if (runId !== recognizeRunId) return;

    const parsed = parser.parseCard(rawOcr, cardCanvas.width, cardCanvas.height);
    const dots = countRankDots(cardCanvas);
    const capConf = parsed.capacityLine ? parsed.capacityLine.confidence : 0;
    const rank = resolveRank(dots, parsed.capacity, capConf);
    const polarity = detectPolarity(cardCanvas, parsed.capacityLine);

    const disposition =
      $("disposition").validity.valid && $("disposition").value
        ? Number($("disposition").value)
        : DEFAULT_DISPOSITION;

    const graded = gradeCard(
      { category: parsed.category, rank, disposition, stats: parsed.stats },
      statsByTag
    );

    const card = {
      ...graded,
      weapon: parsed.weapon,
      weapon_zh: parsed.weapon_zh,
      weapon_en: parsed.weapon_en,
      weapon_match_confidence: parsed.weapon_match_confidence,
      riven_name: parsed.riven_name,
      polarity,
      capacity: parsed.capacity,
      mr: parsed.mr,
      rerolls: parsed.rerolls,
      raw_ocr: rawOcr,
    };

    displayCard(card);
    $("engine-badge").textContent = "浏览器本地识别 · 已就绪";
    message(
      card.stats.length
        ? "识别完成 · 可在右侧修正结果"
        : "未找到词条 · 请换一张清晰的卡面截图或手动添加"
    );
    if (!card.weapon && !card.stats.length) return;
    const thumbnail = await makeThumbnail(file).catch(() => "");
    if (runId !== recognizeRunId) return;
    history.unshift({ date: Date.now(), thumbnail, card: { ...card, raw_ocr: [] } });
    history = history.slice(0, 30);
    saveHistory();
  } catch (error) {
    if (runId === recognizeRunId) {
      console.error(error);
      message("识别失败 · " + (error?.message || String(error)));
    }
  }
}

function updateCategory() {
  rows().forEach(row => updateTagOptions(row, row.querySelector(".tag").value));
  runGradeNow();
}

async function init() {
  $("add").disabled = true;
  $("clear").disabled = true;
  try {
    const [statsData, weaponsData] = await Promise.all([
      fetch("./data/riven_stats.json").then(r => {
        if (!r.ok) throw new Error("riven_stats.json 加载失败");
        return r.json();
      }),
      fetch("./data/weapons.json").then(r => {
        if (!r.ok) throw new Error("weapons.json 加载失败");
        return r.json();
      }),
    ]);

    metadata = {
      categories: CATEGORIES,
      stats: statsData,
      weapons: weaponsData,
      default_disposition: DEFAULT_DISPOSITION,
    };
    statsByTag = {};
    for (const [cat, items] of Object.entries(statsData)) {
      statsByTag[cat] = Object.fromEntries(items.map(s => [s.tag, s]));
    }
    parser = createParser(statsData, weaponsData);
  } catch (err) {
    console.error(err);
    message("无法读取离线游戏词库文件。");
    return;
  }

  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE) || "[]");
    if (Array.isArray(stored)) history = stored.filter(entry => Array.isArray(entry?.card?.stats));
  } catch {
    message("无法读取本地历史。");
  }

  $("category").replaceChildren(
    option("请选择", ""),
    ...Object.entries(metadata.categories).map(([id, name]) => option(name, id))
  );
  $("rank").replaceChildren(
    option("未知", ""),
    ...Array.from({ length: 9 }, (_, i) => option(String(i), String(i)))
  );
  $("disposition").value = metadata.default_disposition.toFixed(2);
  $("weapon-list").replaceChildren(
    ...metadata.weapons.flatMap(weapon => {
      const chinese = option(weapon.en, weapon.zh);
      const english = option(weapon.zh, weapon.en);
      return weapon.zh === weapon.en ? [chinese] : [chinese, english];
    })
  );

  $("weapon").addEventListener("change", () => {
    const search = $("weapon").value.trim().toLowerCase();
    const weapon = metadata.weapons.find(item =>
      [item.zh, item.en, ...(item.aliases || [])].some(name => name.toLowerCase() === search)
    );
    $("weapon-en").textContent = weapon?.en || "";
    if (weapon) {
      $("weapon").value = weapon.zh;
      $("category").value = weapon.category;
    }
    updateCategory();
  });
  $("category").addEventListener("change", updateCategory);
  ["rank", "polarity"].forEach(id => $(id).addEventListener("change", runGradeNow));
  ["weapon", "riven-name", "mr", "rerolls", "disposition"].forEach(id =>
    $(id).addEventListener("input", runGradeNow)
  );
  $("add").onclick = () => {
    appendStat();
    runGradeNow();
  };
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
  $("drop").ondragover = event => {
    event.preventDefault();
    $("drop").classList.add("dragging");
  };
  $("drop").ondragleave = () => $("drop").classList.remove("dragging");
  $("drop").ondrop = event => {
    event.preventDefault();
    $("drop").classList.remove("dragging");
    recognize(event.dataTransfer.files[0]);
  };
  document.addEventListener("paste", event => {
    const image = [...(event.clipboardData?.files || [])].find(file => file.type.startsWith("image/"));
    if (image) {
      event.preventDefault();
      recognize(image);
    }
  });

  toggleAdd();
  renderHistory();

  // Warm OCR engine in background so the first paste is instant.
  initOcrEngine(statusText => {
    if (!recognizeRunId) $("engine-badge").textContent = statusText;
  })
    .then(() => {
      $("engine-badge").textContent = "浏览器本地识别 · 已就绪";
    })
    .catch(err => {
      console.error(err);
      $("engine-badge").textContent = "模型预热失败（上传时重试）";
    });
}

init();
