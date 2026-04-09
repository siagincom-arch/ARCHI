// ═══ Archi — OpenCV Detection Web Worker ═══
// Detects small rectangular openings in hatched walls
// Calibrated: targets are ~6x13px, area~58, fill~0.74

importScripts('https://docs.opencv.org/4.9.0/opencv.js');

let cvReady = false;

if (typeof Module !== 'undefined') {
    Module.onRuntimeInitialized = () => { cvReady = true; postMessage({ type: 'cv-ready' }); };
} else {
    self.Module = { onRuntimeInitialized() { cvReady = true; postMessage({ type: 'cv-ready' }); } };
}

self.onmessage = function (e) {
    const { type, payload } = e.data;
    if (type === 'detect') {
        if (!cvReady) {
            postMessage({ type: 'error', message: 'OpenCV ещё не загружен' });
            return;
        }
        try {
            const result = detectRectangles(payload);
            postMessage({ type: 'result', groups: result });
        } catch (err) {
            postMessage({ type: 'error', message: err.message });
        }
    } else if (type === 'analyze-point') {
        if (!cvReady) return;
        try {
            analyzePoint(payload);
        } catch (err) {
            postMessage({ type: 'point-analysis', message: 'Error: ' + err.message });
        }
    }
};

function analyzePoint(params) {
    const { imageData, imgW, imgH, px, py } = params;
    const src = cv.matFromImageData(imageData);
    const gray = new cv.Mat();
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    const R = 20;
    let info = `\n=== POINT ANALYSIS at (${px}, ${py}) ===\n`;
    const grayVal = gray.ucharAt(py, px);
    info += `Gray value: ${grayVal}\n`;
    let sum = 0, cnt = 0, darkCnt = 0;
    for (let dy = -R; dy <= R; dy += 2) {
        for (let dx = -R; dx <= R; dx += 2) {
            const x = px + dx, y = py + dy;
            if (x >= 0 && x < imgW && y >= 0 && y < imgH) {
                const v = gray.ucharAt(y, x);
                sum += v; cnt++;
                if (v < 128) darkCnt++;
            }
        }
    }
    info += `Region avg brightness: ${(sum / cnt).toFixed(1)}, dark pixels: ${darkCnt}/${cnt} (${(darkCnt / cnt * 100).toFixed(0)}%)\n`;
    const binary = new cv.Mat();
    cv.threshold(gray, binary, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);
    const binVal = binary.ucharAt(py, px);
    info += `After Otsu threshold: ${binVal > 0 ? 'DARK(ink)' : 'LIGHT(paper)'}\n`;
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    cv.findContours(binary, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    let nearestDist = Infinity, nearestIdx = -1;
    let containIdx = -1;
    for (let i = 0; i < contours.size(); i++) {
        const br = cv.boundingRect(contours.get(i));
        if (px >= br.x && px < br.x + br.width && py >= br.y && py < br.y + br.height) {
            const area = cv.contourArea(contours.get(i));
            if (area > 10) containIdx = i;
        }
        const cx = br.x + br.width / 2, cy = br.y + br.height / 2;
        const d = Math.sqrt((px - cx) ** 2 + (py - cy) ** 2);
        if (d < nearestDist) { nearestDist = d; nearestIdx = i; }
    }
    if (containIdx >= 0) {
        const c = contours.get(containIdx), br = cv.boundingRect(c), area = cv.contourArea(c);
        const a = new cv.Mat(); cv.approxPolyDP(c, a, 0.04 * cv.arcLength(c, true), true);
        info += `CONTAINING contour: pos=(${br.x},${br.y}) size=${br.width}x${br.height} area=${area.toFixed(0)} vertices=${a.rows}\n`;
        a.delete();
    }
    if (nearestIdx >= 0) {
        const c = contours.get(nearestIdx), br = cv.boundingRect(c), area = cv.contourArea(c);
        const a = new cv.Mat(); cv.approxPolyDP(c, a, 0.04 * cv.arcLength(c, true), true);
        info += `NEAREST contour (dist=${nearestDist.toFixed(0)}): pos=(${br.x},${br.y}) size=${br.width}x${br.height} area=${area.toFixed(0)} vertices=${a.rows}\n`;
        a.delete();
    }
    info += `\nSmall contours near click (within ${R * 2}px):\n`;
    let nearbyCount = 0;
    for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i), br = cv.boundingRect(c);
        const cx = br.x + br.width / 2, cy = br.y + br.height / 2;
        const d = Math.sqrt((px - cx) ** 2 + (py - cy) ** 2);
        if (d < R * 2) {
            const area = cv.contourArea(c);
            if (area > 5 && area < 5000) {
                const a = new cv.Mat(); cv.approxPolyDP(c, a, 0.04 * cv.arcLength(c, true), true);
                const fill = area / (br.width * br.height);
                info += `  [${i}] pos=(${br.x},${br.y}) size=${br.width}x${br.height} area=${area.toFixed(0)} fill=${fill.toFixed(2)} verts=${a.rows}\n`;
                a.delete(); nearbyCount++;
            }
        }
        c.delete();
    }
    info += `Total nearby: ${nearbyCount}\n`;
    contours.delete(); hierarchy.delete(); binary.delete(); gray.delete(); src.delete();
    console.log(info);
    postMessage({ type: 'point-analysis', message: info });
}

function progress(pct) {
    postMessage({ type: 'progress', pct });
}

// ══════════════════════════════════════════════════════
// MAIN DETECTION — Calibrated for ~6x13px opening marks
// ══════════════════════════════════════════════════════
function detectRectangles(params) {
    const { imageData, imgW, imgH, minArea, maxAreaRatio, sizeTolerance, erosionRadius } = params;

    const src = cv.matFromImageData(imageData);
    const gray = new cv.Mat();

    progress(5);

    try {
        cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
        progress(10);

        // ── Step 1: Build wall mask (hatched areas = white) ──
        const wallMask = buildWallMask(gray, imgW, imgH);
        progress(25);

        // ── Step 2: Find small contours (single Otsu pass) ──
        const allBoxes = [];

        const binaryOtsu = new cv.Mat();
        cv.threshold(gray, binaryOtsu, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);
        const boxes1 = findSmallRects(binaryOtsu, wallMask, imgW, imgH);
        binaryOtsu.delete();
        allBoxes.push(...boxes1);
        console.log('[DEBUG] Otsu pass: ' + boxes1.length);

        wallMask.delete();
        progress(75);

        // ── Step 3: Remove overlaps and group ──
        const filtered = removeOverlapping(allBoxes);
        console.log('[DEBUG] After dedup: ' + filtered.length);
        progress(90);

        const groups = groupBySize(filtered, sizeTolerance);
        progress(100);

        return groups;

    } finally {
        src.delete();
        gray.delete();
    }
}

// ══════════════════════════════════════════════════════
// Find small rectangular contours in a binary image
// Calibrated: targets ~6x13px, fill~0.74
// ══════════════════════════════════════════════════════
function findSmallRects(binary, wallMask, imgW, imgH) {
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    cv.findContours(binary, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

    const maxDim = 80;    // Larger openings can be ~54px (was 40)
    const minDim = 3;
    const minFill = 0.55; // KEY: separates targets (0.74+) from hatching (0.34)
    const maxContourArea = 2000;
    const minContourArea = 15;
    const boxes = [];

    for (let i = 0; i < contours.size(); i++) {
        const contour = contours.get(i);
        const area = cv.contourArea(contour);

        if (area < minContourArea || area > maxContourArea) {
            contour.delete();
            continue;
        }

        const br = cv.boundingRect(contour);
        if (br.width < minDim || br.height < minDim || br.width > maxDim || br.height > maxDim) {
            contour.delete();
            continue;
        }

        const brArea = br.width * br.height;
        const fillRatio = area / brArea;

        if (fillRatio < minFill) {
            contour.delete();
            continue;
        }

        const approx = new cv.Mat();
        cv.approxPolyDP(contour, approx, 0.04 * cv.arcLength(contour, true), true);
        const nv = approx.rows;
        approx.delete();
        contour.delete();

        // Allow 2+ vertices (long line segments at openings have verts=2)
        if (nv < 2 || nv > 12) continue;

        // Must be inside wall area
        const wallOvl = getWallOverlap(br, wallMask);
        if (wallOvl < 0.50) continue;

        // Allow higher aspect for long opening boundaries
        const aspect = Math.max(br.width, br.height) / Math.min(br.width, br.height);
        if (aspect > 12) continue;

        boxes.push({
            x: br.x, y: br.y, w: br.width, h: br.height,
            area: area, fill: fillRatio
        });
    }

    contours.delete();
    hierarchy.delete();
    return boxes;
}

// ══════════════════════════════════════════════════════
// WALL MASK: fill hatching → solid
// ══════════════════════════════════════════════════════
function buildWallMask(gray, imgW, imgH) {
    const binary = new cv.Mat();
    cv.threshold(gray, binary, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);

    const dim = Math.min(imgW, imgH);
    const closeSize = Math.max(15, Math.round(dim / 50));
    const closeSizeOdd = closeSize % 2 === 0 ? closeSize + 1 : closeSize;
    console.log('[DEBUG] buildWallMask: closeSize=' + closeSizeOdd);

    const closeKernel = cv.getStructuringElement(cv.MORPH_RECT,
        new cv.Size(closeSizeOdd, closeSizeOdd));
    const closed = new cv.Mat();
    cv.morphologyEx(binary, closed, cv.MORPH_CLOSE, closeKernel);
    closeKernel.delete();
    binary.delete();

    // Dilate to expand walls slightly
    const dilateKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    const result = new cv.Mat();
    cv.dilate(closed, result, dilateKernel);
    dilateKernel.delete();
    closed.delete();

    let wc = 0;
    for (let y = 0; y < imgH; y += Math.max(1, Math.floor(imgH / 50))) {
        for (let x = 0; x < imgW; x += Math.max(1, Math.floor(imgW / 50))) {
            if (result.ucharAt(y, x) > 0) wc++;
        }
    }
    console.log('[DEBUG] Wall mask coverage: ' + wc + ' sample pixels');

    return result;
}

// ══════════════════════════════════════════════════════
// Wall overlap — what fraction of the box is in wall mask
// ══════════════════════════════════════════════════════
function getWallOverlap(br, wallMask) {
    const rows = wallMask.rows;
    const cols = wallMask.cols;
    let hits = 0, total = 0;

    // Sample the rectangle area
    const stepsX = Math.min(br.width, 10);
    const stepsY = Math.min(br.height, 10);
    for (let sy = 0; sy <= stepsY; sy++) {
        for (let sx = 0; sx <= stepsX; sx++) {
            const px = Math.round(br.x + br.width * sx / stepsX);
            const py = Math.round(br.y + br.height * sy / stepsY);
            if (px >= 0 && px < cols && py >= 0 && py < rows) {
                total++;
                if (wallMask.ucharAt(py, px) > 0) hits++;
            }
        }
    }
    return total > 0 ? hits / total : 0;
}

// ══════════════════════════════════════════════════════
// Check that center of bounding rect has bright pixels (opening interior)
// ══════════════════════════════════════════════════════
function hasBrightCenter(br, gray) {
    const rows = gray.rows;
    const cols = gray.cols;
    // Check center 50% of the rectangle
    const mx = Math.max(2, Math.round(br.width * 0.25));
    const my = Math.max(2, Math.round(br.height * 0.25));
    const x1 = Math.max(0, br.x + mx);
    const y1 = Math.max(0, br.y + my);
    const x2 = Math.min(cols - 1, br.x + br.width - mx);
    const y2 = Math.min(rows - 1, br.y + br.height - my);
    if (x2 <= x1 || y2 <= y1) return true; // Too small to check

    let bright = 0, total = 0;
    for (let y = y1; y <= y2; y++) {
        for (let x = x1; x <= x2; x++) {
            total++;
            if (gray.ucharAt(y, x) > 160) bright++;
        }
    }
    // At least 25% bright pixels in center = has open space
    return total > 0 && (bright / total) >= 0.25;
}

// ══════════════════════════════════════════════════════
// Remove overlapping boxes
// ══════════════════════════════════════════════════════
function removeOverlapping(boxes) {
    if (boxes.length === 0) return [];
    const sorted = boxes.map((b, i) => ({ ...b, idx: i }));
    sorted.sort((a, b) => b.area - a.area);
    const result = [];
    const skip = new Set();
    for (let i = 0; i < sorted.length; i++) {
        if (skip.has(i)) continue;
        for (let j = i + 1; j < sorted.length; j++) {
            if (skip.has(j)) continue;
            const a = sorted[i], b = sorted[j];
            const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
            const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
            if (x2 > x1 && y2 > y1) {
                const intersection = (x2 - x1) * (y2 - y1);
                const smallerArea = Math.min(a.w * a.h, b.w * b.h);
                if (intersection / smallerArea > 0.4) skip.add(j);
            }
        }
        result.push(sorted[i]);
    }
    return result;
}

// ══════════════════════════════════════════════════════
// Group by similar size
// ══════════════════════════════════════════════════════
function groupBySize(boxes, sizeTolerance) {
    const groups = [];
    const assigned = new Set();
    boxes.sort((a, b) => a.w * a.h - b.w * b.h);
    for (let i = 0; i < boxes.length; i++) {
        if (assigned.has(i)) continue;
        const group = { boxes: [boxes[i]] };
        assigned.add(i);
        for (let j = i + 1; j < boxes.length; j++) {
            if (assigned.has(j)) continue;
            if (sizesMatch(boxes[i], boxes[j], sizeTolerance)) {
                group.boxes.push(boxes[j]);
                assigned.add(j);
            }
        }
        const avgW = Math.round(group.boxes.reduce((s, b) => s + b.w, 0) / group.boxes.length);
        const avgH = Math.round(group.boxes.reduce((s, b) => s + b.h, 0) / group.boxes.length);
        groups.push({ pixW: avgW, pixH: avgH, boxes: group.boxes, count: group.boxes.length });
    }
    groups.sort((a, b) => b.count - a.count);
    return groups;
}

function sizesMatch(a, b, tol) {
    const wR = Math.abs(a.w - b.w) / Math.max(a.w, b.w);
    const hR = Math.abs(a.h - b.h) / Math.max(a.h, b.h);
    const wR2 = Math.abs(a.w - b.h) / Math.max(a.w, b.h);
    const hR2 = Math.abs(a.h - b.w) / Math.max(a.h, b.w);
    return (wR <= tol && hR <= tol) || (wR2 <= tol && hR2 <= tol);
}
