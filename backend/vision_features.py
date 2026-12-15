import cv2
import numpy as np


def count_rank_dots(card):
    bar = card.rank_bar.astype(np.float32)
    b, g, r = cv2.split(bar)
    cyan = np.maximum(0, np.minimum(b, g) - r)
    spacing = card.image.shape[1] * .041
    smooth = cv2.GaussianBlur(cyan, (0, 0), max(1, spacing * .22), sigmaY=1)
    background = cv2.GaussianBlur(smooth, (0, 0), max(2, spacing * .60), sigmaY=1)
    signal = smooth - background
    best = []
    for row in signal:
        prominence = max(2.0, float(row.max()) * .27)
        candidates = np.where((row[1:-1] > row[:-2]) & (row[1:-1] >= row[2:]) & (row[1:-1] >= prominence))[0] + 1
        for index, start in enumerate(candidates):
            group = [start]
            for peak in candidates[index + 1:]:
                distance = peak - group[-1]
                if spacing * .65 <= distance <= spacing * 1.35:
                    group.append(peak)
                elif distance > spacing * 1.35:
                    break
            if len(best) < len(group) <= 8:
                best = group
    if best:
        return len(best)
    return 0 if cyan.max() >= 12 else None


def resolve_rank(dots, capacity, confidence=1.0):
    if capacity is None:
        return dots
    inferred = capacity - 10
    if dots is not None and (dots == inferred or confidence < .70):
        return dots
    # The capacity digits can recover faded or partly hidden blue lights.
    return inferred


def detect_polarity(card, capacity_line=None):
    if capacity_line:
        cap_txt = capacity_line.text.strip()
        if len(cap_txt) >= 3 and cap_txt[:2].isdigit() and cap_txt[2:].strip() in ("一", "-", "—", "–", "_"):
            return "naramon"
    image = card.image
    height, width = image.shape[:2]
    left, right = round(width * .827), round(width * .95)
    top, bottom = round(height * .063), round(height * .15)
    if capacity_line:
        top = max(0, round(capacity_line.y - capacity_line.height * .50))
        bottom = min(height, round(capacity_line.y + capacity_line.height * .50))
        x_min, x_max = min(p[0] for p in capacity_line.box), max(p[0] for p in capacity_line.box)
        split = x_max if capacity_line.text.strip().isdigit() else x_min + .60 * (x_max - x_min)
        left = max(0, round(split - width * .012))
        right = min(width, round(split + width * .12))
    roi = image[top:bottom, left:right]
    if not roi.size:
        return "unknown"
    b, g, r = cv2.split(roi.astype(np.int16))
    mask = ((b >= 85) & (r >= 59) & (b - g >= 23)).astype(np.uint8)
    count, labels, boxes, _ = cv2.connectedComponentsWithStats(mask)
    candidates = [
        (area, i, x, y, w, h) for i, (x, y, w, h, area) in enumerate(boxes) if i
        and width * .015 <= w <= width * .075 and height * .004 <= h <= height * .055
        and x + w < roi.shape[1]
    ]
    if not candidates:
        return "unknown"
    _, index, x, y, w, h = max(candidates)
    if w / h >= 2.4:
        return "naramon"
    shape = (labels[y:y+h, x:x+w] == index).astype(np.uint8)
    contours, hierarchy = cv2.findContours(shape, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if hierarchy is not None and any(
        parent >= 0 and cv2.contourArea(contour) >= .018 * w * h
        for contour, (_, _, _, parent) in zip(contours, hierarchy[0])
    ):
        return "vazarin"
    upper = np.flatnonzero(shape[max(0, h // 5)])
    lower = np.flatnonzero(shape[min(h - 1, 4 * h // 5)])
    if len(upper) and len(lower):
        if lower.mean() - upper.mean() > .23 * w and shape.mean() > .49:
            return "vazarin"
        if len(lower) < .75 * len(upper) and shape.mean() < .65:
            return "madurai"
    return "unknown"
