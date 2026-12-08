from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class Card:
    image: np.ndarray

    def region(self, left, top, right, bottom):
        height, width = self.image.shape[:2]
        return self.image[round(height * top):round(height * bottom),
                          round(width * left):round(width * right)]

    @property
    def capacity(self):
        return self.region(.65, .035, .94, .19)

    @property
    def text(self):
        return self.region(.06, .43, .94, .83)

    @property
    def footer(self):
        return self.region(.10, .79, .90, .93)

    @property
    def rank_bar(self):
        return self.region(.24, .89, .76, .997)


def detect_card(image):
    height, width = image.shape[:2]
    if .60 <= width / height <= .88:
        return Card(image)

    # Close breaks in the purple frame at screenshot scale.
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
    purple = cv2.inRange(hsv, (116, 25, 45), (169, 255, 255))
    close = max(3, round(height * .012))
    joined = cv2.morphologyEx(purple, cv2.MORPH_CLOSE, np.ones((close, close), np.uint8))
    contours, _ = cv2.findContours(joined, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    best = None
    for contour in contours:
        x, y, w, h = cv2.boundingRect(contour)
        if h < max(140, height * .24) or not .53 <= w / h <= .90:
            continue
        panel = hsv[y + round(.51 * h):y + round(.82 * h), x + w // 5:x + 4 * w // 5]
        dark = np.mean(panel[:, :, 2] < 90)
        if dark < .35:
            continue
        score = dark * np.sqrt(w * h)
        if best is None or score > best[0]:
            best = score, x, y, w, h
    if best is None:
        return Card(image)
    _, x, y, w, h = best
    pad = round(h * .025)
    return Card(image[max(0, y-pad):y+h+pad, max(0, x-pad):x+w+pad])
