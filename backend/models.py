from typing import Literal

from pydantic import BaseModel, Field

Category = Literal["rifle", "shotgun", "pistol", "melee", "kitgun", "zaw", "archgun"]
Polarity = Literal["vazarin", "madurai", "naramon", "unknown"]
Unit = Literal["percent", "faction_multiplier", "meters", "seconds", "flat"]
DEFAULT_DISPOSITION = 1.20


class OCRLine(BaseModel):
    text: str
    confidence: float
    box: list[tuple[float, float]]

    @property
    def x(self):
        return sum(p[0] for p in self.box) / len(self.box)

    @property
    def y(self):
        return sum(p[1] for p in self.box) / len(self.box)

    @property
    def height(self):
        ys = [p[1] for p in self.box]
        return max(ys) - min(ys)


class Weapon(BaseModel):
    zh: str
    en: str
    category: Category
    aliases: list[str]


class StatInput(BaseModel):
    tag: str
    value: float = Field(allow_inf_nan=False)
    positive: bool
    raw_text: str | None = None
    placeholder: bool = False


class GradeRequest(BaseModel):
    category: Category | None
    rank: int | None = Field(ge=0, le=8)
    disposition: float = Field(default=DEFAULT_DISPOSITION, gt=0, le=100)
    stats: list[StatInput] = Field(max_length=12)


class StatGrade(StatInput):
    name: str | None = None
    unit: Unit | None = None
    effective_val: float | None = None
    min_val: float | None = None
    mid: float | None = None
    max_val: float | None = None
    delta_pct: float | None = None
    percentile: float | None = None
    grade: str | None = None
    out_of_range: bool = False
    projected_max_val: float | None = None
    warning: str | None = None


class GradeResult(BaseModel):
    category: Category | None
    rank: int | None
    disposition: float
    stats: list[StatGrade]
    warnings: list[str]


class Recognition(GradeResult):
    weapon: Weapon | None
    weapon_zh: str | None
    weapon_en: str | None
    weapon_match_confidence: float
    riven_name: str
    polarity: Polarity
    capacity: int | None
    mr: int | None
    rerolls: int | None
    raw_ocr: list[OCRLine]
