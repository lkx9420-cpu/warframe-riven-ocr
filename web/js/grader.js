export const DEFAULT_DISPOSITION = 1.20;

export const CATEGORIES = {
  rifle: "步枪",
  shotgun: "霰弹枪",
  pistol: "手枪",
  melee: "近战",
  kitgun: "组合枪",
  zaw: "组合近战 (Zaw)",
  archgun: "Archwing 枪械",
};

const COMBINATIONS = {
  "2,0": [0.99, 0],
  "2,1": [1.2375, 0.495],
  "3,0": [0.75, 0],
  "3,1": [0.9375, 0.75],
};

const TIERS = [
  [8, "S+"],
  [5, "S"],
  [2, "A"],
  [-2, "B"],
  [-5.5, "C"],
  [-8, "D"],
];

export function gradeCard(card, statsByTag) {
  const warnings = [];
  const positiveCount = card.stats.filter(s => s.positive).length;
  const negativeCount = card.stats.length - positiveCount;
  const combo = COMBINATIONS[`${positiveCount},${negativeCount}`] || null;

  if (card.category == null) {
    warnings.push("未能自动识别武器大类，请在「修正参数」中选择武器或大类。");
  }
  if (card.rank == null) {
    warnings.push("未能识别紫卡等级，请在「修正参数」中确认等级。");
  }
  if (combo === null) {
    warnings.push("评级需要 2 或 3 条正面词条，以及至多 1 条负面词条。");
  }

  const labels = (card.category && statsByTag[card.category]) || {};
  const results = [];

  for (const stat of card.stats) {
    const result = {
      tag: stat.tag || "",
      value: stat.value,
      positive: !!stat.positive,
      raw_text: stat.raw_text || null,
      placeholder: !!(stat.placeholder || stat.tag === "__pending_curse__" || stat.tag === "__pending_buff__"),
      name: null,
      unit: null,
      effective_val: null,
      min_val: null,
      mid: null,
      max_val: null,
      delta_pct: null,
      percentile: null,
      grade: null,
      out_of_range: false,
      projected_max_val: null,
      warning: null,
    };
    results.push(result);

    if (result.placeholder) {
      result.name = stat.positive ? "待定正面词条（拼接预览）" : "待定负面词条（拼接预览）";
      continue;
    }

    const definition = labels[stat.tag];
    if (!definition) {
      result.warning = "请确认该词条及武器大类。";
      continue;
    }

    result.name = definition.zh;
    result.unit = definition.unit;
    const allowed = stat.positive ? definition.can_be_buff : definition.can_be_curse;
    if (!allowed) {
      result.warning = `${result.name}不支持当前正负属性。`;
      continue;
    }

    const faction = result.unit === "faction_multiplier";
    const direction = stat.positive ? 1 : -1;
    const displaySign = definition.invert_sign ? -direction : direction;
    const effective = faction
      ? (stat.value - 1) * 100 * direction
      : stat.value * displaySign;

    if (!Number.isFinite(effective) || effective < 0) {
      result.warning = "数值符号与正负属性不一致。";
      continue;
    }
    result.effective_val = effective;

    if (card.rank == null) continue;
    if (card.rank < 8) {
      result.projected_max_val = (effective * 9) / (card.rank + 1);
    }
    if (combo === null) continue;

    const mult = stat.positive ? combo[0] : combo[1];
    const mid = (definition.base_r8 * card.disposition * mult * (card.rank + 1)) / 9;
    const low = mid * 0.9;
    const high = mid * 1.1;

    result.delta_pct = (effective / mid - 1) * 100;
    result.percentile = ((effective - low) / (high - low)) * 100;
    const quality = Number((direction * result.delta_pct).toFixed(10));
    const matchedTier = TIERS.find(([threshold]) => quality >= threshold);
    result.grade = matchedTier ? matchedTier[1] : "F";

    const tolerance = faction ? 0.6 : 0;
    result.out_of_range =
      effective < low * 0.985 - tolerance || effective > high * 1.015 + tolerance;
    if (result.out_of_range) {
      result.warning = "超出理论区间，请核对识别数值、等级与倾向。";
    }

    if (faction) {
      const a = 1 + (direction * low) / 100;
      const b = 1 + (direction * high) / 100;
      result.min_val = Math.min(a, b);
      result.max_val = Math.max(a, b);
      result.mid = 1 + (direction * mid) / 100;
    } else {
      result.min_val = low;
      result.mid = mid;
      result.max_val = high;
    }
  }

  return {
    category: card.category,
    rank: card.rank,
    disposition: card.disposition,
    stats: results,
    warnings,
  };
}
