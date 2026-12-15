// Pure Canvas 2D port of backend/card_detector.py and backend/vision_features.py

function createCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

export function cropCanvas(source, x, y, w, h) {
  const sx = Math.max(0, Math.round(x));
  const sy = Math.max(0, Math.round(y));
  const sw = Math.max(1, Math.min(source.width - sx, Math.round(w)));
  const sh = Math.max(1, Math.min(source.height - sy, Math.round(h)));
  const out = createCanvas(sw, sh);
  out.getContext("2d").drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
  return out;
}

function rgbToHsvOpenCV(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 30;
    if (h < 0) h += 180;
  }
  const s = max === 0 ? 0 : (d * 255) / max;
  return [h, s, max];
}

function connectedComponents(mask, width, height) {
  const labels = new Int32Array(width * height);
  const boxes = [];
  const queue = new Int32Array(width * height);
  let nextLabel = 1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!mask[idx] || labels[idx]) continue;
      const label = nextLabel++;
      let head = 0;
      let tail = 0;
      queue[tail++] = idx;
      labels[idx] = label;
      let minX = x, maxX = x, minY = y, maxY = y, area = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % width;
        const cy = (cur - cx) / width;
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        // 8-connectivity matches cv2.connectedComponentsWithStats default
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= width) continue;
            const nIdx = ny * width + nx;
            if (mask[nIdx] && !labels[nIdx]) {
              labels[nIdx] = label;
              queue[tail++] = nIdx;
            }
          }
        }
      }
      boxes.push({ label, x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, area });
    }
  }
  return { labels, boxes };
}

function dilateAndErodeClose(mask, width, height, radius) {
  const tmp = new Uint8Array(width * height);
  const dilated = new Uint8Array(width * height);
  // Separable box dilation
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = 0; x < Math.min(width, radius + 1); x++) sum += mask[row + x];
    for (let x = 0; x < width; x++) {
      if (sum > 0) tmp[row + x] = 1;
      const removeX = x - radius;
      const addX = x + radius + 1;
      if (removeX >= 0) sum -= mask[row + removeX];
      if (addX < width) sum += mask[row + addX];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = 0; y < Math.min(height, radius + 1); y++) sum += tmp[y * width + x];
    for (let y = 0; y < height; y++) {
      if (sum > 0) dilated[y * width + x] = 1;
      const removeY = y - radius;
      const addY = y + radius + 1;
      if (removeY >= 0) sum -= tmp[removeY * width + x];
      if (addY < height) sum += tmp[addY * width + x];
    }
  }
  return dilated;
}

export function detectCard(sourceCanvas) {
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  const ratio = width / height;
  if (ratio >= 0.60 && ratio <= 0.88) {
    return sourceCanvas;
  }

  // Downsample large screenshots for fast purple-frame detection
  const scale = Math.min(1, 640 / Math.max(width, height));
  const dw = Math.max(1, Math.round(width * scale));
  const dh = Math.max(1, Math.round(height * scale));
  const small = createCanvas(dw, dh);
  const sctx = small.getContext("2d", { willReadFrequently: true });
  sctx.drawImage(sourceCanvas, 0, 0, dw, dh);
  const data = sctx.getImageData(0, 0, dw, dh).data;

  const purple = new Uint8Array(dw * dh);
  const valMap = new Uint8Array(dw * dh);
  for (let i = 0; i < dw * dh; i++) {
    const [h, s, v] = rgbToHsvOpenCV(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    valMap[i] = v;
    if (h >= 116 && h <= 169 && s >= 25 && v >= 45) purple[i] = 1;
  }

  const radius = Math.max(2, Math.round(dh * 0.008));
  const joined = dilateAndErodeClose(purple, dw, dh, radius);
  const { boxes } = connectedComponents(joined, dw, dh);

  let best = null;
  for (const b of boxes) {
    if (b.h < Math.max(40, dh * 0.24)) continue;
    const br = b.w / b.h;
    if (br < 0.53 || br > 0.90) continue;
    const py1 = b.y + Math.round(0.51 * b.h);
    const py2 = Math.min(dh, b.y + Math.round(0.82 * b.h));
    const px1 = b.x + Math.floor(b.w / 5);
    const px2 = Math.min(dw, b.x + Math.floor((4 * b.w) / 5));
    let darkCount = 0;
    let total = 0;
    for (let y = py1; y < py2; y++) {
      for (let x = px1; x < px2; x++) {
        total++;
        if (valMap[y * dw + x] < 90) darkCount++;
      }
    }
    const dark = total ? darkCount / total : 0;
    if (dark < 0.35) continue;
    const score = dark * Math.sqrt(b.w * b.h);
    if (!best || score > best.score) best = { score, ...b };
  }

  if (!best) return sourceCanvas;
  const x = best.x / scale;
  const y = best.y / scale;
  const w = best.w / scale;
  const h = best.h / scale;
  const pad = h * 0.025;
  return cropCanvas(sourceCanvas, x - pad, y - pad, w + 2 * pad, h + 2 * pad);
}

function gaussian1D(src, width, height, sigmaX, sigmaY) {
  const rx = Math.max(1, Math.ceil(sigmaX * 3));
  const kx = new Float32Array(2 * rx + 1);
  let sx = 0;
  for (let i = -rx; i <= rx; i++) {
    kx[i + rx] = Math.exp(-(i * i) / (2 * sigmaX * sigmaX));
    sx += kx[i + rx];
  }
  for (let i = 0; i < kx.length; i++) kx[i] /= sx;

  const ry = Math.max(1, Math.ceil(sigmaY * 3));
  const ky = new Float32Array(2 * ry + 1);
  let sy = 0;
  for (let i = -ry; i <= ry; i++) {
    ky[i + ry] = Math.exp(-(i * i) / (2 * sigmaY * sigmaY));
    sy += ky[i + ry];
  }
  for (let i = 0; i < ky.length; i++) ky[i] /= sy;

  const tmp = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -rx; k <= rx; k++) {
        const cx = Math.max(0, Math.min(width - 1, x + k));
        acc += src[row + cx] * kx[k + rx];
      }
      tmp[row + x] = acc;
    }
  }

  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -ry; k <= ry; k++) {
        const cy = Math.max(0, Math.min(height - 1, y + k));
        acc += tmp[cy * width + x] * ky[k + ry];
      }
      out[y * width + x] = acc;
    }
  }
  return out;
}

export function countRankDots(cardCanvas) {
  const w = cardCanvas.width;
  const h = cardCanvas.height;
  const bar = cropCanvas(cardCanvas, w * 0.24, h * 0.89, w * 0.52, h * 0.107);
  const bw = bar.width;
  const bh = bar.height;
  const data = bar.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, bw, bh).data;

  const cyan = new Float32Array(bw * bh);
  let maxCyan = 0;
  for (let i = 0; i < bw * bh; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const c = Math.max(0, Math.min(b, g) - r);
    cyan[i] = c;
    if (c > maxCyan) maxCyan = c;
  }

  const spacing = w * 0.041;
  const smooth = gaussian1D(cyan, bw, bh, Math.max(1, spacing * 0.22), 1);
  const bg = gaussian1D(smooth, bw, bh, Math.max(2, spacing * 0.60), 1);

  let best = [];
  for (let y = 0; y < bh; y++) {
    const rowOff = y * bw;
    let rowMax = -Infinity;
    const row = new Float32Array(bw);
    for (let x = 0; x < bw; x++) {
      const v = smooth[rowOff + x] - bg[rowOff + x];
      row[x] = v;
      if (v > rowMax) rowMax = v;
    }
    const prominence = Math.max(2.0, rowMax * 0.27);
    const candidates = [];
    for (let x = 1; x < bw - 1; x++) {
      if (row[x] > row[x - 1] && row[x] >= row[x + 1] && row[x] >= prominence) {
        candidates.push(x);
      }
    }
    for (let i = 0; i < candidates.length; i++) {
      const group = [candidates[i]];
      for (let j = i + 1; j < candidates.length; j++) {
        const dist = candidates[j] - group[group.length - 1];
        if (dist >= spacing * 0.65 && dist <= spacing * 1.35) {
          group.push(candidates[j]);
        } else if (dist > spacing * 1.35) {
          break;
        }
      }
      if (group.length > best.length && group.length <= 8) {
        best = group;
      }
    }
  }

  if (best.length) return best.length;
  return maxCyan >= 12 ? 0 : null;
}

export function resolveRank(dots, capacity, confidence = 1.0) {
  if (capacity == null) return dots;
  const inferred = capacity - 10;
  if (dots != null && (dots === inferred || confidence < 0.70)) {
    return dots;
  }
  return inferred;
}

function hasInteriorHole(shape, w, h) {
  // Flood-fill 0-pixels starting from the border; any remaining 0-pixel is an interior hole.
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;

  const pushIfZero = (x, y) => {
    const idx = y * w + x;
    if (!shape[idx] && !visited[idx]) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };
  for (let x = 0; x < w; x++) {
    pushIfZero(x, 0);
    pushIfZero(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    pushIfZero(0, y);
    pushIfZero(w - 1, y);
  }
  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % w;
    const cy = (cur - cx) / w;
    if (cx > 0) pushIfZero(cx - 1, cy);
    if (cx + 1 < w) pushIfZero(cx + 1, cy);
    if (cy > 0) pushIfZero(cx, cy - 1);
    if (cy + 1 < h) pushIfZero(cx, cy + 1);
  }
  let holePixels = 0;
  for (let i = 0; i < w * h; i++) {
    if (!shape[i] && !visited[i]) holePixels++;
  }
  return holePixels >= 0.018 * w * h;
}

export function detectPolarity(cardCanvas, capacityLine = null) {
  if (capacityLine) {
    const capTxt = String(capacityLine.text || "").trim();
    if (/^\d{2}\s*[一\-—–_]$/.test(capTxt)) return "naramon";
  }
  const width = cardCanvas.width;
  const height = cardCanvas.height;
  let left = Math.round(width * 0.827);
  let right = Math.round(width * 0.95);
  let top = Math.round(height * 0.063);
  let bottom = Math.round(height * 0.15);

  if (capacityLine) {
    const xs = capacityLine.box.map(p => p[0]);
    const ys = capacityLine.box.map(p => p[1]);
    const xMin = Math.min(...xs), xMax = Math.max(...xs);
    const yMid = ys.reduce((a, b) => a + b, 0) / ys.length;
    const lh = Math.max(...ys) - Math.min(...ys);
    top = Math.max(0, Math.round(yMid - lh * 0.50));
    bottom = Math.min(height, Math.round(yMid + lh * 0.50));
    const split = /^\d+$/.test(capacityLine.text.trim())
      ? xMax
      : xMin + 0.60 * (xMax - xMin);
    left = Math.max(0, Math.round(split - width * 0.012));
    right = Math.min(width, Math.round(split + width * 0.12));
  }

  if (right <= left || bottom <= top) return "unknown";
  const roi = cropCanvas(cardCanvas, left, top, right - left, bottom - top);
  const rw = roi.width, rh = roi.height;
  const data = roi.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, rw, rh).data;

  const mask = new Uint8Array(rw * rh);
  for (let i = 0; i < rw * rh; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    if (b >= 85 && r >= 59 && b - g >= 23) mask[i] = 1;
  }

  const { labels, boxes } = connectedComponents(mask, rw, rh);
  const candidates = boxes.filter(
    b =>
      b.w >= width * 0.015 &&
      b.w <= width * 0.075 &&
      b.h >= height * 0.004 &&
      b.h <= height * 0.055 &&
      b.x + b.w < rw
  );
  if (!candidates.length) return "unknown";
  candidates.sort((a, b) => b.area - a.area);
  const best = candidates[0];
  if (best.w / best.h >= 2.4) return "naramon";

  const shape = new Uint8Array(best.w * best.h);
  let sumShape = 0;
  for (let sy = 0; sy < best.h; sy++) {
    for (let sx = 0; sx < best.w; sx++) {
      if (labels[(best.y + sy) * rw + (best.x + sx)] === best.label) {
        shape[sy * best.w + sx] = 1;
        sumShape++;
      }
    }
  }
  if (hasInteriorHole(shape, best.w, best.h)) return "vazarin";

  const yUp = Math.max(0, Math.floor(best.h / 5));
  const yLow = Math.min(best.h - 1, Math.floor((4 * best.h) / 5));
  const upper = [], lower = [];
  for (let x = 0; x < best.w; x++) {
    if (shape[yUp * best.w + x]) upper.push(x);
    if (shape[yLow * best.w + x]) lower.push(x);
  }
  const shapeMean = sumShape / (best.w * best.h);
  if (upper.length && lower.length) {
    const upperMean = upper.reduce((a, b) => a + b, 0) / upper.length;
    const lowerMean = lower.reduce((a, b) => a + b, 0) / lower.length;
    if (lowerMean - upperMean > 0.23 * best.w && shapeMean > 0.49) return "vazarin";
    if (lower.length < 0.75 * upper.length && shapeMean < 0.65) return "madurai";
  }
  return "unknown";
}
