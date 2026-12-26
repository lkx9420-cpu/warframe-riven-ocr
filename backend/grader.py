from .data_loader import STATS_BY_TAG
from .models import GradeRequest, GradeResult, StatGrade

COMBINATIONS = {
    (2, 0): (0.99, 0),
    (2, 1): (1.2375, 0.495),
    (3, 0): (0.75, 0),
    (3, 1): (0.9375, 0.75),
}
TIERS = ((8, "S+"), (5, "S"), (2, "A"), (-2, "B"), (-5.5, "C"), (-8, "D"))


def grade_card(card: GradeRequest) -> GradeResult:
    warnings = []
    positive_count = sum(stat.positive for stat in card.stats)
    combo = COMBINATIONS.get((positive_count, len(card.stats) - positive_count))
    if card.category is None:
        warnings.append("未能自动识别武器大类，请在「修正参数」中选择武器或大类。")
    if card.rank is None:
        warnings.append("未能识别紫卡等级，请在「修正参数」中确认等级。")
    if combo is None:
        warnings.append("评级需要 2 或 3 条正面词条，以及至多 1 条负面词条。")
    labels = STATS_BY_TAG.get(card.category, {})
    results = []
    for stat in card.stats:
        result = StatGrade(**stat.model_dump())
        results.append(result)
        if stat.placeholder or stat.tag in ("__pending_curse__", "__pending_buff__"):
            result.placeholder = True
            result.name = "待定正面词条（拼接预览）" if stat.positive else "待定负面词条（拼接预览）"
            continue
        definition = labels.get(stat.tag)
        if definition is None:
            result.warning = "请确认该词条及武器大类。"
            continue
        result.name, result.unit = definition["zh"], definition["unit"]
        allowed = definition["can_be_buff" if stat.positive else "can_be_curse"]
        if not allowed:
            result.warning = f"{result.name}不支持当前正负属性。"
            continue
        faction = result.unit == "faction_multiplier"
        direction = 1 if stat.positive else -1
        display_sign = -direction if definition["invert_sign"] else direction
        effective = (stat.value - 1) * 100 * direction if faction else stat.value * display_sign
        if effective < 0:
            result.warning = "数值符号与正负属性不一致。"
            continue
        result.effective_val = effective
        if card.rank is None:
            continue
        if card.rank < 8:
            result.projected_max_val = effective * 9 / (card.rank + 1)
        if combo is None:
            continue
        mid = definition["base_r8"] * card.disposition * combo[not stat.positive] * (card.rank + 1) / 9
        low, high = mid * 0.9, mid * 1.1
        result.delta_pct = (effective / mid - 1) * 100
        result.percentile = (effective - low) / (high - low) * 100
        quality = round(direction * result.delta_pct, 10)
        result.grade = next((tier for threshold, tier in TIERS if quality >= threshold), "F")
        tolerance = 0.6 if faction else 0
        result.out_of_range = effective < low * 0.985 - tolerance or effective > high * 1.015 + tolerance
        if result.out_of_range:
            result.warning = "超出理论区间，请核对识别数值、等级与倾向。"
        if faction:
            result.min_val, result.max_val = sorted((1 + direction * low / 100, 1 + direction * high / 100))
            result.mid = 1 + direction * mid / 100
        else:
            result.min_val, result.mid, result.max_val = low, mid, high
    return GradeResult(**card.model_dump(exclude={"stats"}), stats=results, warnings=warnings)
