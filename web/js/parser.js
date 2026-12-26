const VALUE = /(?<sign>[x+\-])\s*(?<number>[0-9]+(?:\s*[.,]\s*[0-9]+)?)\s*(?<unit>[%秒米]?)/i;
const PENDING_CURSE = /^[◆♦◇●○•\s]*(?:[?？]\s*){2,}[◆♦◇●○•\s]*$/;
const MR = /(?:段[位立]|MR)\s*[:：]?\s*(\d+)/i;
const CAPACITY = /^(1[0-8])(?:\s*[^\d]*)?$/;

const OCR_MAP = { "×": "x", "−": "-", "–": "-", "幾": "几", "觸": "触" };

export function normalize(text) {
  return String(text || "")
    .normalize("NFKC")
    .replace(/[×−–幾觸]/g, ch => OCR_MAP[ch] || ch);
}

export function compact(text) {
  return normalize(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]/gu, "");
}

// Equivalent of Python difflib.SequenceMatcher.ratio() using LCS/matching blocks.
function similarityRatio(a, b) {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  function matchCount(s1, a1, a2, s2, b1, b2) {
    let bestLen = 0;
    let bestI = a1;
    let bestJ = b1;
    const prev = new Int32Array(b2 - b1 + 1);
    const curr = new Int32Array(b2 - b1 + 1);
    for (let i = a1; i < a2; i++) {
      curr.fill(0);
      for (let j = b1; j < b2; j++) {
        if (s1[i] === s2[j]) {
          const len = (j > b1 ? prev[j - b1 - 1] : 0) + 1;
          curr[j - b1] = len;
          if (len > bestLen) {
            bestLen = len;
            bestI = i - len + 1;
            bestJ = j - len + 1;
          }
        }
      }
      prev.set(curr);
    }
    if (!bestLen) return 0;
    let total = bestLen;
    if (bestI > a1 && bestJ > b1) total += matchCount(s1, a1, bestI, s2, b1, bestJ);
    if (bestI + bestLen < a2 && bestJ + bestLen < b2) {
      total += matchCount(s1, bestI + bestLen, a2, s2, bestJ + bestLen, b2);
    }
    return total;
  }
  const matches = matchCount(a, 0, a.length, b, 0, b.length);
  return (2 * matches) / (a.length + b.length);
}

const OOV_WEAPON_PREFIXES = [
  [/^冰[淞松]/, "冰凇"],
  [/^天.?刀/, "天薙刀"],
  [/^菲德(?!菈)/, "菲德菈"],
  [/^破损.?杖/, "破损珽杖"],
  [/^.?首骨妖/, "蝰首骨妖"],
  [/^双子.?蛇/, "双子蝰蛇"],
  [/^.?沫者/, "啐沫者"],
  [/^横.?重炮/, "横痃重炮"],
];

export function createParser(statsData, weaponsData) {
  const gunTags = new Set(
    ["rifle", "shotgun", "pistol", "kitgun", "archgun"].flatMap(cat => (statsData[cat] || []).map(s => s.tag))
  );
  const meleeOnlyTags = new Set(
    (statsData.melee || []).map(s => s.tag).filter(tag => !gunTags.has(tag))
  );

  const weaponPairs = [];
  for (const weapon of weaponsData) {
    const names = new Set([weapon.zh, weapon.en, ...(weapon.aliases || [])]);
    for (const name of names) {
      const key = compact(name);
      if (key) weaponPairs.push([key, weapon]);
    }
  }
  weaponPairs.sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));

  function matchWeapon(title) {
    const clean = compact(title);
    for (const [name, weapon] of weaponPairs) {
      if (clean.startsWith(name)) {
        return [weapon, 1.0, name.length];
      }
    }
    for (const [pattern, canonical] of OOV_WEAPON_PREFIXES) {
      const m = pattern.exec(clean);
      if (m) {
        const hit = weaponPairs.find(([name]) => name === canonical);
        if (hit) return [hit[1], 0.95, m[0].length];
      }
    }
    let best = [null, 0.0, 0];
    let ambiguous = false;
    for (const [name, weapon] of weaponPairs) {
      if (name.length < 3) continue;
      for (const candLen of [name.length, name.length - 1]) {
        if (candLen < 2 || clean.length < candLen) continue;
        const score = similarityRatio(name, clean.slice(0, candLen));
        if (score >= 0.75 && score > best[1]) {
          best = [weapon, score, candLen];
          ambiguous = false;
        } else if (score === best[1] && best[0] && weapon !== best[0]) {
          ambiguous = true;
        }
      }
    }
    return ambiguous ? [null, 0.0, 0] : best;
  }

  function statNames(category) {
    const defs = category
      ? statsData[category] || []
      : Object.values(statsData).flat();
    const map = {};
    for (const stat of defs) {
      for (const name of [stat.zh, ...(stat.aliases || []), stat.en]) {
        const key = compact(name);
        if (key && !map[key]) map[key] = stat;
      }
    }
    return map;
  }

  function parseStat(rawText, names) {
    const text = normalize(rawText);
    const match = VALUE.exec(text);
    if (!match || !match.groups) return null;
    const after = text.slice(match.index + match[0].length);
    const before = text.slice(0, match.index);
    const name = compact(after) || compact(before);
    if (!name) return null;

    const sign = match.groups.sign.toLowerCase();
    const candidates = {};
    for (const [key, stat] of Object.entries(names)) {
      if ((stat.unit === "faction_multiplier") === (sign === "x")) {
        candidates[key] = stat;
      }
    }

    let definition = candidates[name] || null;
    if (!definition) {
      const leading = Object.keys(candidates)
        .filter(key => name.includes(key) && name.length - key.length > 0 && name.length - key.length <= 2)
        .sort((a, b) => b.length - a.length);
      if (leading.length) {
        definition = candidates[leading[0]];
      } else {
        const scores = Object.keys(candidates)
          .map(key => [similarityRatio(key, name), key])
          .sort((a, b) => a[0] - b[0]);
        if (scores.length && scores[scores.length - 1][0] >= 0.75) {
          if (scores.length === 1 || scores[scores.length - 1][0] > scores[scores.length - 2][0]) {
            definition = candidates[scores[scores.length - 1][1]];
          }
        }
      }
    }

    let value = parseFloat(match.groups.number.replace(/\s+/g, "").replace(",", "."));
    let positive;
    if (sign === "x") {
      positive = value >= 1;
    } else {
      positive = (sign === "+") !== Boolean(definition && definition.invert_sign);
      if (sign === "-") value = -value;
    }

    return {
      tag: definition ? definition.tag : "",
      value,
      positive,
      raw_text: text,
      placeholder: false,
    };
  }

  function lineMetrics(line) {
    const xs = line.box.map(p => p[0]);
    const ys = line.box.map(p => p[1]);
    return {
      ...line,
      x: xs.reduce((a, b) => a + b, 0) / xs.length,
      y: ys.reduce((a, b) => a + b, 0) / ys.length,
      height: Math.max(...ys) - Math.min(...ys),
    };
  }

  function clusterRows(lines) {
    const enriched = lines.map(lineMetrics).sort((a, b) => a.y - b.y);
    const rows = [];
    for (const line of enriched) {
      if (
        rows.length &&
        Math.abs(rows[rows.length - 1][0].y - line.y) <=
          0.4 * Math.min(rows[rows.length - 1][0].height, line.height)
      ) {
        rows[rows.length - 1].push(line);
      } else {
        rows.push([line]);
      }
    }
    return rows.map(row => row.sort((a, b) => a.x - b.x));
  }

  function parseCard(rawLines, width, height) {
    const rows = clusterRows(rawLines);
    let capacity = null;
    let capacityLine = null;
    for (const row of rows) {
      for (const line of row) {
        if (line.y < height * 0.25 && line.x > width * 0.55) {
          const m = CAPACITY.exec(normalize(line.text).trim());
          if (m) {
            capacity = parseInt(m[1], 10);
            capacityLine = line;
            break;
          }
        }
      }
      if (capacity !== null) break;
    }

    const body = rows
      .filter(row => row[0].y >= height * 0.35)
      .map(row => [row, row.map(l => normalize(l.text)).join(" ")]);

    let footer = null;
    for (const [row, text] of body) {
      if (row[0].y >= height * 0.68) {
        const m = MR.exec(text);
        if (m) {
          footer = [row, text, m];
          break;
        }
      }
    }

    const mr = footer ? parseInt(footer[2][1], 10) : null;
    let rerolls = null;
    if (footer) {
      const afterMr = footer[1].slice(footer[2].index + footer[2][0].length);
      const rm = /\d+/.exec(afterMr);
      if (rm) rerolls = parseInt(rm[0], 10);
    }

    const textRows = body
      .filter(([row]) => (footer ? row[0].y < footer[0][0].y : row[0].y < height * 0.88))
      .map(([, text]) => text);

    let firstStat = textRows.findIndex(text => VALUE.test(text));
    if (firstStat === -1) firstStat = textRows.length;

    const titleRows = textRows.slice(0, firstStat).slice(-2);
    let title = titleRows.join("");
    const [weapon, confidence, prefixLength] = matchWeapon(title);
    let category = null;
    if (weapon) {
      category = weapon.category;
      let prefix = title.length;
      for (let i = 1; i <= title.length; i++) {
        if (compact(title.slice(0, i)).length >= prefixLength) {
          prefix = i;
          break;
        }
      }
      title = `${weapon.zh} ${title.slice(prefix).trim()}`.trim();
    }

    const statRows = [];
    for (const text of textRows.slice(firstStat)) {
      if (VALUE.test(text) || PENDING_CURSE.test(text.trim())) {
        statRows.push(text);
      } else if (statRows.length) {
        statRows[statRows.length - 1] += " " + text;
      }
    }

    const names = statNames(category);
    const parsedItems = statRows.map(text =>
      PENDING_CURSE.test(text.trim()) ? null : parseStat(text, names)
    );
    const realStats = parsedItems.filter(Boolean);
    const hasRealNeg = realStats.some(s => !s.positive);
    const realPosCount = realStats.filter(s => s.positive).length;
    const stats = [];
    statRows.forEach((text, idx) => {
      if (PENDING_CURSE.test(text.trim())) {
        const isPos = hasRealNeg || idx < statRows.length - 1 || realPosCount < 2;
        stats.push({
          tag: isPos ? "__pending_buff__" : "__pending_curse__",
          value: 0.0,
          positive: isPos,
          raw_text: text,
          placeholder: true,
        });
      } else if (parsedItems[idx]) {
        stats.push(parsedItems[idx]);
      }
    });
    if (category === null && stats.some(s => meleeOnlyTags.has(s.tag))) {
      category = "melee";
    }

    return {
      capacity,
      capacityLine,
      mr,
      rerolls,
      riven_name: title,
      weapon,
      weapon_zh: weapon ? weapon.zh : null,
      weapon_en: weapon ? weapon.en : null,
      weapon_match_confidence: confidence,
      category,
      stats,
    };
  }

  return { parseCard, parseStat, matchWeapon };
}
