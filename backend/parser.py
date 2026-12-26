"""Convert positioned OCR lines to editable card data."""

import re
import unicodedata
from difflib import SequenceMatcher

from .data_loader import STATS, WEAPONS
from .models import OCRLine, StatInput

VALUE = re.compile(r"(?P<sign>[x+\-])\s*(?P<number>[0-9]+(?:\s*[.,]\s*[0-9]+)?)\s*(?P<unit>[%秒米]?)", re.I)
PENDING_CURSE = re.compile(r"^[◆♦◇●○•\s]*(?:[?？]\s*){2,}[◆♦◇●○•\s]*$")
MR = re.compile(r"(?:段[位立]|MR)\s*[:：]?\s*(\d+)", re.I)
CAPACITY = re.compile(r"^(1[0-8])(?:\s*[^\d]*)?$")
OCR_REPLACEMENTS = str.maketrans({"×": "x", "−": "-", "–": "-", "幾": "几", "觸": "触"})


def normalize(text):
    return unicodedata.normalize("NFKC", text).translate(OCR_REPLACEMENTS)


def compact(text):
    return re.sub(r"[^\w]", "", normalize(text).lower(), flags=re.UNICODE)


WEAPON_NAMES = sorted(
    ((compact(name), weapon) for weapon in WEAPONS for name in {weapon.zh, weapon.en, *weapon.aliases}),
    key=lambda pair: (-len(pair[0]), pair[0]),
)


OOV_WEAPON_PREFIXES = (
    (re.compile(r"^冰[淞松]"), "冰凇"),
    (re.compile(r"^天.?刀"), "天薙刀"),
    (re.compile(r"^菲德(?!菈)"), "菲德菈"),
    (re.compile(r"^破损.?杖"), "破损珽杖"),
    (re.compile(r"^.?首骨妖"), "蝰首骨妖"),
    (re.compile(r"^双子.?蛇"), "双子蝰蛇"),
    (re.compile(r"^.?沫者"), "啐沫者"),
    (re.compile(r"^横.?重炮"), "横痃重炮"),
)

MELEE_ONLY_TAGS = {
    tag for tag in (s["tag"] for s in STATS.get("melee", ()))
    if all(tag not in {s["tag"] for s in STATS.get(cat, ())} for cat in ("rifle", "shotgun", "pistol", "kitgun", "archgun"))
}


def match_weapon(title):
    clean = compact(title)
    for name, weapon in WEAPON_NAMES:
        if clean.startswith(name):
            return weapon, 1.0, len(name)
    for pattern, canonical in OOV_WEAPON_PREFIXES:
        m = pattern.match(clean)
        if m:
            for name, weapon in WEAPON_NAMES:
                if name == canonical:
                    return weapon, 0.95, m.end()
    best = (None, 0.0, 0)
    ambiguous = False
    for name, weapon in WEAPON_NAMES:
        if len(name) < 3:
            continue
        for cand_len in (len(name), len(name) - 1):
            if cand_len < 2 or len(clean) < cand_len:
                continue
            score = SequenceMatcher(None, name, clean[:cand_len], autojunk=False).ratio()
            if score >= 0.75 and score > best[1]:
                best, ambiguous = (weapon, score, cand_len), False
            elif score == best[1] and best[0] is not None and weapon != best[0]:
                ambiguous = True
    return (None, 0.0, 0) if ambiguous else best


def stat_names(category):
    definitions = STATS[category] if category else [s for values in STATS.values() for s in values]
    return {compact(name): stat for stat in definitions for name in [stat["zh"], *stat["aliases"], stat["en"]]}


def parse_stat(text, names):
    text = normalize(text)
    match = VALUE.search(text)
    if not match:
        return None
    name = compact(text[match.end():]) or compact(text[:match.start()])
    if not name:
        return None
    sign = match["sign"].lower()
    candidates = {
        key: stat for key, stat in names.items()
        if (stat["unit"] == "faction_multiplier") == (sign == "x")
    }
    definition = candidates.get(name)
    if not definition:
        # Icons can produce extra OCR characters. Prefer the longest complete name.
        leading = [(len(key), key) for key in candidates if key in name and 0 < len(name)-len(key) <= 2]
        if leading:
            definition = candidates[max(leading)[1]]
        else:
            scores = sorted(
                (SequenceMatcher(None, key, name).ratio(), key) for key in candidates
            )
            if scores and scores[-1][0] >= 0.75:
                if len(scores) == 1 or scores[-1][0] > scores[-2][0]:
                    definition = candidates[scores[-1][1]]
    value = float(re.sub(r"\s+", "", match["number"]).replace(",", "."))
    if sign == "x":
        positive = value >= 1
    else:
        positive = (sign == "+") != bool(definition and definition["invert_sign"])
        if sign == "-":
            value = -value
    return StatInput(tag=definition["tag"] if definition else "", value=value, positive=positive, raw_text=text)


def cluster_rows(lines):
    rows = []
    for line in sorted(lines, key=lambda line: line.y):
        if rows and abs(rows[-1][0].y - line.y) <= 0.4 * min(rows[-1][0].height, line.height):
            rows[-1].append(line)
        else:
            rows.append([line])
    return [sorted(row, key=lambda line: line.x) for row in rows]


def parse_card(lines: list[OCRLine], width: int, height: int):
    rows = cluster_rows(lines)
    capacity = next(
        (int(match[1]) for row in rows for line in row
         if line.y < height * .25 and line.x > width * .55
         if (match := CAPACITY.fullmatch(normalize(line.text).strip()))),
        None,
    )
    body = [(row, " ".join(normalize(line.text) for line in row))
            for row in rows if row[0].y >= height * .35]
    footer = next(((row, text, match) for row, text in body
                   if row[0].y >= height * .68 and (match := MR.search(text))), None)
    mr = int(footer[2][1]) if footer else None
    rerolls = None
    if footer:
        after_mr = footer[1][footer[2].end():]
        reroll_match = re.search(r"\d+", after_mr)
        if reroll_match:
            rerolls = int(reroll_match[0])

    text_rows = [text for row, text in body if (row[0].y < footer[0][0].y if footer else row[0].y < height * .88)]
    first_stat = next((i for i, text in enumerate(text_rows) if VALUE.search(text)), len(text_rows))
    title_rows = text_rows[:first_stat][-2:]
    title = "".join(title_rows)
    weapon, confidence, prefix_length = match_weapon(title)
    if weapon:
        category = weapon.category
        prefix = next((i for i in range(1, len(title) + 1) if len(compact(title[:i])) >= prefix_length), len(title))
        title = f"{weapon.zh} {title[prefix:].strip()}".strip()
    else:
        category = None
    stat_rows = []
    for text in text_rows[first_stat:]:
        if VALUE.search(text) or PENDING_CURSE.fullmatch(text.strip()):
            stat_rows.append(text)
        elif stat_rows:
            stat_rows[-1] += " " + text
    names = stat_names(category)
    parsed_items = [
        None if PENDING_CURSE.fullmatch(text.strip()) else parse_stat(text, names)
        for text in stat_rows
    ]
    real_stats = [item for item in parsed_items if item is not None]
    has_real_neg = any(not s.positive for s in real_stats)
    real_pos_count = sum(1 for s in real_stats if s.positive)
    stats = []
    for idx, (text, item) in enumerate(zip(stat_rows, parsed_items)):
        if PENDING_CURSE.fullmatch(text.strip()):
            is_pos = has_real_neg or idx < len(stat_rows) - 1 or real_pos_count < 2
            tag = "__pending_buff__" if is_pos else "__pending_curse__"
            stats.append(StatInput(tag=tag, value=0.0, positive=is_pos, raw_text=text, placeholder=True))
        elif item is not None:
            stats.append(item)
    if category is None and any(s.tag in MELEE_ONLY_TAGS for s in stats):
        category = "melee"
    return dict(
        capacity=capacity, mr=mr, rerolls=rerolls, riven_name=title, weapon=weapon,
        weapon_zh=weapon.zh if weapon else None, weapon_en=weapon.en if weapon else None,
        weapon_match_confidence=confidence, category=category, stats=stats,
    )
