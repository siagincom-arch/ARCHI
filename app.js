// ═══ Archi Element Counter — Improved Auto-Detection ═══

const App = (() => {
    // ── State ──
    let elements = [];
    let nextId = 1;
    let image = null;
    let canvas, ctx;
    let scale = 1, offsetX = 0, offsetY = 0;
    let isPanning = false, panStartX = 0, panStartY = 0;
    let imgW = 0, imgH = 0;

    // ── Detection State ──
    let detectedGroups = [];
    let showDetection = false;
    let minArea = 100;
    let maxAreaRatio = 0.15;
    let sizeTolerance = 0.15;
    let erosionRadius = 1;     // morphological erosion to break thin lines
    let invertBinary = false;   // invert for light-on-dark drawings

    const TYPES = {
        wall:   { label: 'Стена',     emoji: '🧱' },
        beam:   { label: 'Балка',     emoji: '📏' },
        column: { label: 'Колонна',   emoji: '🏛️' },
        lintel: { label: 'Перемычка', emoji: '🔗' },
        other:  { label: 'Другое',    emoji: '📦' }
    };

    const GROUP_COLORS = [
        '#7c3aed','#f472b6','#4ade80','#f59e0b','#38bdf8',
        '#ef4444','#a78bfa','#34d399','#fb923c','#818cf8',
        '#f87171','#2dd4bf','#c084fc','#fcd34d','#67e8f9',
        '#fb7185','#86efac','#fde68a'
    ];

    // ── Init ──
    function init() {
        canvas = document.getElementById('mainCanvas');
        ctx = canvas.getContext('2d');
        setupCanvas();
        setupDragDrop();
        setupCanvasEvents();
        window.addEventListener('resize', () => { setupCanvas(); draw(); });
    }

    function setupCanvas() {
        const rect = canvas.parentElement.getBoundingClientRect();
        canvas.width = rect.width * devicePixelRatio;
        canvas.height = rect.height * devicePixelRatio;
        canvas.style.width = rect.width + 'px';
        canvas.style.height = rect.height + 'px';
        ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    }

    // ── Drag & Drop ──
    function setupDragDrop() {
        const dropZone = document.getElementById('dropZone');
        const fileInput = document.getElementById('fileInput');
        ['dragenter','dragover'].forEach(ev => {
            dropZone.addEventListener(ev, e => { e.preventDefault(); dropZone.classList.add('dragover'); });
        });
        ['dragleave','drop'].forEach(ev => {
            dropZone.addEventListener(ev, e => { e.preventDefault(); dropZone.classList.remove('dragover'); });
        });
        dropZone.addEventListener('drop', e => {
            const file = e.dataTransfer.files[0];
            if (file && file.type.startsWith('image/')) loadImage(file);
        });
        fileInput.addEventListener('change', e => {
            if (e.target.files[0]) loadImage(e.target.files[0]);
        });
    }

    function loadImage(file) {
        const reader = new FileReader();
        reader.onload = e => {
            const img = new Image();
            img.onload = () => {
                image = img;
                imgW = img.width;
                imgH = img.height;
                document.getElementById('dropZone').classList.add('hidden');
                detectedGroups = [];
                showDetection = false;
                elements = [];
                nextId = 1;
                renderGroupList();
                renderSummary();
                fitImage();
                draw();
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }

    function fitImage() {
        const cw = canvas.width / devicePixelRatio;
        const ch = canvas.height / devicePixelRatio;
        scale = Math.min(cw / imgW, ch / imgH) * 0.9;
        offsetX = (cw - imgW * scale) / 2;
        offsetY = (ch - imgH * scale) / 2;
        updateZoomLabel();
    }

    // ── Canvas Events ──
    function setupCanvasEvents() {
        canvas.addEventListener('mousedown', onMouseDown);
        canvas.addEventListener('mousemove', onMouseMove);
        canvas.addEventListener('mouseup', onMouseUp);
        canvas.addEventListener('wheel', onWheel, { passive: false });
        canvas.addEventListener('contextmenu', e => e.preventDefault());
    }

    function onMouseDown(e) {
        if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) {
            isPanning = true;
            panStartX = e.clientX - offsetX;
            panStartY = e.clientY - offsetY;
            canvas.style.cursor = 'grabbing';
            e.preventDefault();
        }
    }

    function onMouseMove(e) {
        if (isPanning) {
            offsetX = e.clientX - panStartX;
            offsetY = e.clientY - panStartY;
            draw();
        }
    }

    function onMouseUp() {
        if (isPanning) {
            isPanning = false;
            canvas.style.cursor = 'default';
        }
    }

    function onWheel(e) {
        e.preventDefault();
        if (!image) return;
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const delta = e.deltaY > 0 ? 0.9 : 1.1;
        const newScale = Math.min(Math.max(scale * delta, 0.05), 20);
        offsetX = mx - (mx - offsetX) * (newScale / scale);
        offsetY = my - (my - offsetY) * (newScale / scale);
        scale = newScale;
        draw();
        updateZoomLabel();
    }

    // ── Drawing ──
    function draw() {
        const cw = canvas.width / devicePixelRatio;
        const ch = canvas.height / devicePixelRatio;
        ctx.clearRect(0, 0, cw, ch);
        if (!image) return;

        ctx.save();
        ctx.translate(offsetX, offsetY);
        ctx.scale(scale, scale);
        ctx.drawImage(image, 0, 0, imgW, imgH);

        // Draw detected groups
        if (showDetection && detectedGroups.length > 0) {
            detectedGroups.forEach(group => {
                if (!group.visible) return;
                const color = group.color;

                group.boxes.forEach((box, bi) => {
                    // Rectangle outline
                    ctx.strokeStyle = color;
                    ctx.lineWidth = Math.max(2, 3 / scale);
                    ctx.setLineDash([]);
                    ctx.strokeRect(box.x, box.y, box.w, box.h);

                    // Semi-transparent fill
                    const r = parseInt(color.slice(1,3),16);
                    const g = parseInt(color.slice(3,5),16);
                    const b = parseInt(color.slice(5,7),16);
                    ctx.fillStyle = `rgba(${r},${g},${b},0.12)`;
                    ctx.fillRect(box.x, box.y, box.w, box.h);

                    // Number label
                    const fontSize = Math.max(10, 14 / scale);
                    ctx.font = `bold ${fontSize}px Inter, sans-serif`;
                    const label = String(bi + 1);
                    const tw = ctx.measureText(label).width;
                    const pad = 3 / scale;

                    ctx.fillStyle = color;
                    ctx.beginPath();
                    const rx = box.x, ry = box.y - fontSize - pad * 2;
                    const rw = tw + pad * 4, rh = fontSize + pad * 2;
                    ctx.roundRect(rx, Math.max(0, ry), rw, rh, 3 / scale);
                    ctx.fill();

                    ctx.fillStyle = '#fff';
                    ctx.fillText(label, rx + pad * 2, Math.max(fontSize, box.y - pad));
                });
            });
        }

        ctx.restore();
    }

    // ══════════════════════════════════════════
    // ── IMPROVED AUTO-DETECTION ENGINE ──
    // ══════════════════════════════════════════

    function runAutoDetect() {
        if (!image) {
            showToast('Сначала загрузите чертёж');
            return;
        }

        showProgress(true, 0);
        detectedGroups = [];
        showDetection = false;

        // Read current settings
        erosionRadius = parseInt(document.getElementById('erosionSlider')?.value || 1);
        invertBinary = document.getElementById('invertCheck')?.checked || false;

        setTimeout(() => {
            try {
                const result = detectContours();
                detectedGroups = result;
                showDetection = true;
                draw();
                renderGroupList();
                showProgress(false);

                if (detectedGroups.length === 0) {
                    showToast('Элементы не найдены. Попробуйте изменить настройки (эрозия, инверсия, мин. площадь).');
                } else {
                    const totalElements = detectedGroups.reduce((s, g) => s + g.count, 0);
                    showToast(`Найдено ${totalElements} элементов в ${detectedGroups.length} группах`);
                }
            } catch (err) {
                console.error('Detection error:', err);
                showProgress(false);
                showToast('Ошибка при анализе: ' + err.message);
            }
        }, 50);
    }

    function detectContours() {
        // 1. Get pixel data
        const offCanvas = document.createElement('canvas');
        offCanvas.width = imgW;
        offCanvas.height = imgH;
        const offCtx = offCanvas.getContext('2d');
        offCtx.drawImage(image, 0, 0);
        const imageData = offCtx.getImageData(0, 0, imgW, imgH);
        const data = imageData.data;
        const W = imgW, H = imgH;

        showProgress(true, 5);

        // 2. Grayscale
        const gray = new Uint8Array(W * H);
        for (let i = 0; i < W * H; i++) {
            const off = i * 4;
            gray[i] = Math.round(data[off] * 0.299 + data[off+1] * 0.587 + data[off+2] * 0.114);
        }

        showProgress(true, 10);

        // 3. Adaptive threshold (block-based for better local contrast)
        const binary = adaptiveThreshold(gray, W, H);

        showProgress(true, 25);

        // 4. Optionally invert
        if (invertBinary) {
            for (let i = 0; i < W * H; i++) binary[i] = binary[i] ? 0 : 1;
        }

        // 5. Morphological erosion to break thin connecting lines
        let processed = binary;
        if (erosionRadius > 0) {
            processed = erode(binary, W, H, erosionRadius);
            showProgress(true, 35);
            // Then dilate back to restore element sizes (opening operation)
            processed = dilate(processed, W, H, erosionRadius);
        }

        showProgress(true, 45);

        // 6. Connected component labeling
        const { labels, count } = connectedComponents(processed, W, H);

        showProgress(true, 60);

        // 7. Bounding boxes
        const components = {};
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const lbl = labels[y * W + x];
                if (lbl === 0) continue;
                if (!components[lbl]) {
                    components[lbl] = { minX: x, minY: y, maxX: x, maxY: y, area: 0 };
                }
                const c = components[lbl];
                if (x < c.minX) c.minX = x;
                if (y < c.minY) c.minY = y;
                if (x > c.maxX) c.maxX = x;
                if (y > c.maxY) c.maxY = y;
                c.area++;
            }
        }

        showProgress(true, 75);

        // 8. Filter
        const maxArea = W * H * maxAreaRatio;
        const allBoxes = [];

        for (const lbl in components) {
            const c = components[lbl];
            const bw = c.maxX - c.minX + 1;
            const bh = c.maxY - c.minY + 1;
            
            if (c.area < minArea) continue;
            if (c.area > maxArea) continue;
            if (bw < 4 || bh < 4) continue;

            // Skip very elongated shapes (lines)
            const aspect = Math.max(bw, bh) / Math.min(bw, bh);
            if (aspect > 15) continue;

            // Fill ratio: how much of the bounding box is filled
            const fillRatio = c.area / (bw * bh);
            // Skip very sparse components (noise)
            if (fillRatio < 0.05) continue;

            allBoxes.push({ x: c.minX, y: c.minY, w: bw, h: bh, area: c.area, fill: fillRatio });
        }

        showProgress(true, 85);

        // 9. Group by similar size
        const groups = [];
        const assigned = new Set();
        allBoxes.sort((a, b) => a.w * a.h - b.w * b.h);

        for (let i = 0; i < allBoxes.length; i++) {
            if (assigned.has(i)) continue;
            const group = { boxes: [allBoxes[i]] };
            assigned.add(i);

            for (let j = i + 1; j < allBoxes.length; j++) {
                if (assigned.has(j)) continue;
                if (sizesMatch(allBoxes[i], allBoxes[j], sizeTolerance)) {
                    group.boxes.push(allBoxes[j]);
                    assigned.add(j);
                }
            }

            // Include even single-element groups now (user requested finding ALL elements)
            const avgW = Math.round(group.boxes.reduce((s, b) => s + b.w, 0) / group.boxes.length);
            const avgH = Math.round(group.boxes.reduce((s, b) => s + b.h, 0) / group.boxes.length);
            groups.push({
                id: groups.length + 1,
                color: GROUP_COLORS[groups.length % GROUP_COLORS.length],
                boxes: group.boxes,
                pixW: avgW,
                pixH: avgH,
                count: group.boxes.length,
                type: 'other',
                width: 0,
                height: 0,
                visible: true
            });
        }

        // Sort: groups with more elements first
        groups.sort((a, b) => b.count - a.count);
        groups.forEach((g, i) => {
            g.id = i + 1;
            g.color = GROUP_COLORS[i % GROUP_COLORS.length];
        });

        showProgress(true, 100);
        return groups;
    }

    // ── Adaptive Threshold (local mean) ──
    function adaptiveThreshold(gray, W, H) {
        const blockSize = Math.max(15, Math.round(Math.min(W, H) / 40) | 1);
        const C = 8; // constant subtracted from mean
        const binary = new Uint8Array(W * H);

        // Build integral image for fast mean
        const integral = new Float64Array((W + 1) * (H + 1));
        for (let y = 0; y < H; y++) {
            let rowSum = 0;
            for (let x = 0; x < W; x++) {
                rowSum += gray[y * W + x];
                integral[(y + 1) * (W + 1) + (x + 1)] = rowSum + integral[y * (W + 1) + (x + 1)];
            }
        }

        const half = blockSize >> 1;
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const y1 = Math.max(0, y - half);
                const y2 = Math.min(H - 1, y + half);
                const x1 = Math.max(0, x - half);
                const x2 = Math.min(W - 1, x + half);
                const area = (y2 - y1 + 1) * (x2 - x1 + 1);

                const sum = integral[(y2 + 1) * (W + 1) + (x2 + 1)]
                          - integral[y1 * (W + 1) + (x2 + 1)]
                          - integral[(y2 + 1) * (W + 1) + x1]
                          + integral[y1 * (W + 1) + x1];
                const localMean = sum / area;

                binary[y * W + x] = gray[y * W + x] < (localMean - C) ? 1 : 0;
            }
        }
        return binary;
    }

    // ── Morphological Operations ──
    function erode(binary, W, H, radius) {
        const out = new Uint8Array(W * H);
        for (let y = radius; y < H - radius; y++) {
            for (let x = radius; x < W - radius; x++) {
                let allSet = true;
                outer:
                for (let dy = -radius; dy <= radius; dy++) {
                    for (let dx = -radius; dx <= radius; dx++) {
                        if (binary[(y + dy) * W + (x + dx)] === 0) {
                            allSet = false;
                            break outer;
                        }
                    }
                }
                out[y * W + x] = allSet ? 1 : 0;
            }
        }
        return out;
    }

    function dilate(binary, W, H, radius) {
        const out = new Uint8Array(W * H);
        for (let y = radius; y < H - radius; y++) {
            for (let x = radius; x < W - radius; x++) {
                let anySet = false;
                outer:
                for (let dy = -radius; dy <= radius; dy++) {
                    for (let dx = -radius; dx <= radius; dx++) {
                        if (binary[(y + dy) * W + (x + dx)] === 1) {
                            anySet = true;
                            break outer;
                        }
                    }
                }
                out[y * W + x] = anySet ? 1 : 0;
            }
        }
        return out;
    }

    // ── Connected Components (Union-Find) ──
    function connectedComponents(binary, W, H) {
        const labels = new Int32Array(W * H);
        let nextLabel = 1;
        const parent = [0];

        function find(x) {
            while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
            return x;
        }
        function unite(a, b) {
            a = find(a); b = find(b);
            if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
        }

        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const idx = y * W + x;
                if (binary[idx] === 0) continue;

                const left = x > 0 ? labels[idx - 1] : 0;
                const up = y > 0 ? labels[idx - W] : 0;

                if (left === 0 && up === 0) {
                    labels[idx] = nextLabel;
                    parent.push(nextLabel);
                    nextLabel++;
                } else if (left !== 0 && up === 0) {
                    labels[idx] = left;
                } else if (left === 0 && up !== 0) {
                    labels[idx] = up;
                } else {
                    labels[idx] = Math.min(left, up);
                    if (left !== up) unite(left, up);
                }
            }
        }

        for (let i = 0; i < W * H; i++) {
            if (labels[i] > 0) labels[i] = find(labels[i]);
        }

        return { labels, count: nextLabel - 1 };
    }

    function sizesMatch(a, b, tol) {
        const wR = Math.abs(a.w - b.w) / Math.max(a.w, b.w);
        const hR = Math.abs(a.h - b.h) / Math.max(a.h, b.h);
        const wR2 = Math.abs(a.w - b.h) / Math.max(a.w, b.h);
        const hR2 = Math.abs(a.h - b.w) / Math.max(a.h, b.w);
        return (wR <= tol && hR <= tol) || (wR2 <= tol && hR2 <= tol);
    }

    // ── Progress & Toast ──
    function showProgress(show, pct) {
        const el = document.getElementById('searchProgress');
        if (show) {
            el.classList.add('visible');
            el.querySelector('.progress-fill').style.width = (pct || 0) + '%';
            el.querySelector('.progress-text').textContent = 'Анализ чертежа... ' + (pct || 0) + '%';
        } else {
            el.classList.remove('visible');
        }
    }

    function showToast(msg) {
        const t = document.getElementById('toast');
        t.textContent = msg;
        t.classList.add('visible');
        setTimeout(() => t.classList.remove('visible'), 5000);
    }

    // ── Group List ──
    function renderGroupList() {
        const list = document.getElementById('elementList');
        const countBadge = document.getElementById('countBadge');

        if (detectedGroups.length === 0) {
            countBadge.textContent = '0';
            list.innerHTML = `
                <div class="empty-state">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="3" y1="9" x2="21" y2="9"/></svg>
                    <p>Загрузите чертёж и нажмите<br>«Автоопределение»</p>
                </div>`;
            return;
        }

        const totalElements = detectedGroups.reduce((s, g) => s + g.count, 0);
        countBadge.textContent = totalElements;

        list.innerHTML = detectedGroups.map(g => `
            <div class="group-card" data-group="${g.id}">
                <div class="group-header">
                    <div class="group-color" style="background:${g.color}"></div>
                    <div class="group-info">
                        <div class="group-title">Группа ${g.id} <span style="font-weight:400;color:var(--text-sec);font-size:11px">${g.count > 1 ? '(одинаковые)' : '(уникальный)'}</span></div>
                        <div class="group-dims">${g.pixW} × ${g.pixH} px — ${g.count} шт.</div>
                    </div>
                    <div class="group-count">${g.count}</div>
                    <button class="group-toggle ${g.visible ? 'on' : ''}" onclick="App.toggleGroupVisibility(${g.id})" title="Показать/скрыть">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            ${g.visible 
                                ? '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>'
                                : '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><line x1="1" y1="1" x2="23" y2="23"/>'}
                        </svg>
                    </button>
                </div>
                <div class="group-actions">
                    <button class="btn btn-sm" onclick="App.openGroupModal(${g.id})">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                        Задать размеры
                    </button>
                    ${g.width > 0 ? `<span class="group-assigned">${TYPES[g.type].emoji} ${g.width}×${g.height} см</span>` : ''}
                </div>
            </div>
        `).join('');
    }

    function toggleGroupVisibility(groupId) {
        const g = detectedGroups.find(g => g.id === groupId);
        if (g) { g.visible = !g.visible; draw(); renderGroupList(); }
    }

    // ── Modal ──
    let currentGroupId = null;

    function openGroupModal(groupId) {
        currentGroupId = groupId;
        const g = detectedGroups.find(g => g.id === groupId);
        if (!g) return;

        document.getElementById('modalTitle').textContent = `Группа ${g.id} — ${g.count} элементов`;
        document.getElementById('matchCountInfo').style.display = 'flex';
        document.getElementById('matchCount').textContent = g.count;
        document.getElementById('groupPixSize').textContent = `${g.pixW} × ${g.pixH} px`;

        document.querySelectorAll('.type-option').forEach(btn => btn.classList.remove('selected'));
        document.querySelector(`.type-option[data-type="${g.type || 'other'}"]`).classList.add('selected');
        document.getElementById('inputWidth').value = g.width || '';
        document.getElementById('inputHeight').value = g.height || '';

        document.getElementById('modalOverlay').classList.add('active');
        setTimeout(() => document.getElementById('inputWidth').focus(), 100);
    }

    function closeModal() {
        document.getElementById('modalOverlay').classList.remove('active');
        currentGroupId = null;
    }

    function selectType(btn) {
        document.querySelectorAll('.type-option').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
    }

    function confirmElement() {
        const type = document.querySelector('.type-option.selected')?.dataset.type || 'other';
        const w = parseFloat(document.getElementById('inputWidth').value);
        const h = parseFloat(document.getElementById('inputHeight').value);

        if (!w || w <= 0) {
            document.getElementById('inputWidth').style.borderColor = '#ef4444';
            setTimeout(() => document.getElementById('inputWidth').style.borderColor = '', 800);
            return;
        }
        if (!h || h <= 0) {
            document.getElementById('inputHeight').style.borderColor = '#ef4444';
            setTimeout(() => document.getElementById('inputHeight').style.borderColor = '', 800);
            return;
        }

        if (currentGroupId !== null) {
            const g = detectedGroups.find(g => g.id === currentGroupId);
            if (g) {
                g.type = type;
                g.width = w;
                g.height = h;
                showToast(`Группа ${g.id}: ${TYPES[type].emoji} ${w}×${h} см — ${g.count} шт.`);
            }
        }

        closeModal();
        renderGroupList();
        renderSummary();
    }

    // ── Summary Table ──
    function renderSummary() {
        const tbody = document.getElementById('summaryBody');
        const assigned = detectedGroups.filter(g => g.width > 0);

        if (assigned.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--text-sec);padding:20px">Задайте размеры найденным группам</td></tr>';
            return;
        }

        let totalCount = 0;
        tbody.innerHTML = assigned.map(g => {
            const t = TYPES[g.type];
            totalCount += g.count;
            return `<tr>
                <td><span style="color:${g.color};margin-right:4px">●</span> ${t.emoji} ${t.label}</td>
                <td>${g.width}</td>
                <td>${g.height}</td>
                <td class="count-cell">${g.count}</td>
            </tr>`;
        }).join('');

        tbody.innerHTML += `<tr style="border-top:2px solid var(--border)">
            <td style="font-weight:700">Итого</td><td></td><td></td>
            <td class="count-cell" style="font-size:14px">${totalCount}</td>
        </tr>`;
    }

    function clearAll() {
        if (detectedGroups.length === 0) return;
        if (!confirm('Очистить все данные?')) return;
        detectedGroups = [];
        showDetection = false;
        elements = [];
        nextId = 1;
        renderGroupList();
        renderSummary();
        draw();
    }

    // ── Export ──
    function exportExcel() {
        const assigned = detectedGroups.filter(g => g.width > 0);
        if (assigned.length === 0) {
            showToast('Сначала назначьте размеры хотя бы одной группе');
            return;
        }

        const data = assigned.map((g, i) => ({
            '№': i + 1,
            'Тип': TYPES[g.type].label,
            'Ширина (см)': g.width,
            'Высота (см)': g.height,
            'Количество': g.count
        }));

        const total = assigned.reduce((s, g) => s + g.count, 0);
        data.push({ '№': '', 'Тип': 'ИТОГО', 'Ширина (см)': '', 'Высота (см)': '', 'Количество': total });

        const ws = XLSX.utils.json_to_sheet(data);
        ws['!cols'] = [{ wch: 5 }, { wch: 15 }, { wch: 14 }, { wch: 14 }, { wch: 12 }];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Элементы');
        XLSX.writeFile(wb, 'archi_elements.xlsx');
    }

    // ── Zoom ──
    function zoomIn() {
        if (!image) return;
        const cw = canvas.width / devicePixelRatio / 2;
        const ch = canvas.height / devicePixelRatio / 2;
        const ns = Math.min(scale * 1.2, 20);
        offsetX = cw - (cw - offsetX) * (ns / scale);
        offsetY = ch - (ch - offsetY) * (ns / scale);
        scale = ns; draw(); updateZoomLabel();
    }

    function zoomOut() {
        if (!image) return;
        const cw = canvas.width / devicePixelRatio / 2;
        const ch = canvas.height / devicePixelRatio / 2;
        const ns = Math.max(scale * 0.8, 0.05);
        offsetX = cw - (cw - offsetX) * (ns / scale);
        offsetY = ch - (ch - offsetY) * (ns / scale);
        scale = ns; draw(); updateZoomLabel();
    }

    function zoomFit() { if (!image) return; fitImage(); draw(); }

    function updateZoomLabel() {
        const el = document.getElementById('zoomLevel');
        if (el) el.textContent = Math.round(scale * 100) + '%';
    }

    function loadNewImage() { document.getElementById('fileInput').click(); }

    // ── Settings ──
    function setMinArea(val) { minArea = parseInt(val); document.getElementById('minAreaValue').textContent = val + ' px²'; }
    function setTolerance(val) { sizeTolerance = parseFloat(val); document.getElementById('tolValue').textContent = Math.round(val * 100) + '%'; }
    function setErosion(val) { erosionRadius = parseInt(val); document.getElementById('erosionValue').textContent = val + ' px'; }

    return {
        init, closeModal, selectType, confirmElement, clearAll,
        exportExcel, zoomIn, zoomOut, zoomFit, loadNewImage,
        runAutoDetect, toggleGroupVisibility, openGroupModal,
        setMinArea, setTolerance, setErosion
    };
})();

document.addEventListener('DOMContentLoaded', App.init);
