// ═══ Archi Element Counter — Web Worker + Calibration ═══

const App = (() => {
    // ── State ──
    let image = null;
    let canvas, ctx;
    let scale = 1, offsetX = 0, offsetY = 0;
    let isPanning = false, panStartX = 0, panStartY = 0;
    let imgW = 0, imgH = 0;

    // ── Detection State ──
    let detectedGroups = [];
    let showDetection = false;
    let minArea = 50;
    let maxAreaRatio = 0.05;
    let sizeTolerance = 0.15;
    let erosionRadius = 1;
    let invertBinary = false;
    let isDetecting = false;

    // ── Calibration State ──
    let pxPerCm = 0;       // 0 = not calibrated
    let calibMode = false;
    let calibPoints = [];   // [{x, y}, {x, y}] in image coords

    // ── Worker ──
    let worker = null;
    let workerReady = false;

    const TYPES = {
        wall: { label: 'Стена', emoji: '🧱' },
        beam: { label: 'Балка', emoji: '📏' },
        column: { label: 'Колонна', emoji: '🏛️' },
        lintel: { label: 'Перемычка', emoji: '🔗' },
        other: { label: 'Другое', emoji: '📦' }
    };

    const GROUP_COLORS = [
        '#7c3aed', '#f472b6', '#4ade80', '#f59e0b', '#38bdf8',
        '#ef4444', '#a78bfa', '#34d399', '#fb923c', '#818cf8',
        '#f87171', '#2dd4bf', '#c084fc', '#fcd34d', '#67e8f9',
        '#fb7185', '#86efac', '#fde68a'
    ];

    // ── Init ──
    function init() {
        canvas = document.getElementById('mainCanvas');
        ctx = canvas.getContext('2d');
        setupCanvas();
        setupDragDrop();
        setupCanvasEvents();
        initWorker();
        window.addEventListener('resize', () => { setupCanvas(); draw(); });
    }

    function initWorker() {
        worker = new Worker('detection-worker.js?v=' + Date.now());
        worker.onmessage = onWorkerMessage;
        worker.onerror = (err) => {
            console.error('Worker error:', err);
            showToast('Ошибка Worker: ' + err.message);
            isDetecting = false;
            showProgress(false);
        };
    }

    function onWorkerMessage(e) {
        const { type, pct, groups, message } = e.data;

        switch (type) {
            case 'cv-ready':
                workerReady = true;
                document.getElementById('opencvLoading').style.display = 'none';
                console.log('OpenCV.js ready in Worker');
                break;

            case 'progress':
                showProgress(true, pct);
                break;

            case 'result':
                isDetecting = false;
                // Enrich raw groups with UI fields
                detectedGroups = groups.map((g, i) => ({
                    ...g,
                    id: i + 1,
                    color: GROUP_COLORS[i % GROUP_COLORS.length],
                    type: 'other',
                    width: 0,
                    height: 0,
                    visible: true
                }));
                showDetection = true;
                draw();
                renderGroupList();
                showProgress(false);

                if (detectedGroups.length === 0) {
                    showToast('Прямоугольники не найдены. Попробуйте изменить настройки.');
                } else {
                    const total = detectedGroups.reduce((s, g) => s + g.count, 0);
                    showToast(`Найдено ${total} прямоугольников в ${detectedGroups.length} группах`);
                }
                break;

            case 'error':
                isDetecting = false;
                showProgress(false);
                showToast('Ошибка при анализе: ' + message);
                break;

            case 'point-analysis':
                console.log('[ANALYSIS]', message);
                break;
        }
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
        ['dragenter', 'dragover'].forEach(ev => {
            dropZone.addEventListener(ev, e => { e.preventDefault(); dropZone.classList.add('dragover'); });
        });
        ['dragleave', 'drop'].forEach(ev => {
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
                pxPerCm = 0;
                calibPoints = [];
                updateCalibStatus();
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
        // DEBUG: double-click to analyze pixel at that location
        canvas.addEventListener('dblclick', (e) => {
            if (!image || !workerReady) return;
            const pt = screenToImage(e);
            const ix = Math.round(pt.x);
            const iy = Math.round(pt.y);
            if (ix >= 0 && ix < imgW && iy >= 0 && iy < imgH) {
                console.log('[CLICK] Image coords: (' + ix + ', ' + iy + ')');
                // Get image data and send to worker for analysis
                const tmpCanvas = document.createElement('canvas');
                tmpCanvas.width = imgW;
                tmpCanvas.height = imgH;
                const tmpCtx = tmpCanvas.getContext('2d');
                tmpCtx.drawImage(image, 0, 0);
                const imageData = tmpCtx.getImageData(0, 0, imgW, imgH);
                worker.postMessage({ type: 'analyze-point', payload: { imageData, imgW, imgH, px: ix, py: iy } });
            }
        });
    }

    function screenToImage(e) {
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        return {
            x: (sx - offsetX) / scale,
            y: (sy - offsetY) / scale
        };
    }

    function onMouseDown(e) {
        // Calibration mode — left click places points
        if (calibMode && e.button === 0 && !e.altKey) {
            const pt = screenToImage(e);
            if (pt.x >= 0 && pt.x <= imgW && pt.y >= 0 && pt.y <= imgH) {
                calibPoints.push(pt);
                draw();
                if (calibPoints.length === 2) {
                    calibMode = false;
                    canvas.style.cursor = 'crosshair';
                    promptCalibDistance();
                }
            }
            e.preventDefault();
            return;
        }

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
        // Live calibration line preview
        if (calibMode && calibPoints.length === 1) {
            draw();
            const pt = screenToImage(e);
            drawCalibLine(calibPoints[0], pt, true);
        }
    }

    function onMouseUp() {
        if (isPanning) {
            isPanning = false;
            canvas.style.cursor = calibMode ? 'crosshair' : 'default';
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

        if (showDetection && detectedGroups.length > 0) {
            detectedGroups.forEach(group => {
                if (!group.visible) return;
                const color = group.color;

                group.boxes.forEach((box, bi) => {
                    ctx.strokeStyle = color;
                    ctx.lineWidth = Math.max(2, 3 / scale);
                    ctx.setLineDash([]);
                    ctx.strokeRect(box.x, box.y, box.w, box.h);

                    const r = parseInt(color.slice(1, 3), 16);
                    const g = parseInt(color.slice(3, 5), 16);
                    const b = parseInt(color.slice(5, 7), 16);
                    ctx.fillStyle = `rgba(${r},${g},${b},0.12)`;
                    ctx.fillRect(box.x, box.y, box.w, box.h);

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

        // Draw calibration points/line
        if (calibPoints.length > 0) {
            drawCalibLine(calibPoints[0], calibPoints[1] || calibPoints[0], false);
        }

        ctx.restore();
    }

    function drawCalibLine(p1, p2, isPreview) {
        // Draw in image coordinate space (already transformed)
        const lw = Math.max(2, 3 / scale);
        ctx.strokeStyle = isPreview ? 'rgba(251,191,36,0.6)' : '#fbbf24';
        ctx.lineWidth = lw;
        ctx.setLineDash([6 / scale, 4 / scale]);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Endpoints
        const r = Math.max(4, 6 / scale);
        [p1, p2].forEach(p => {
            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fillStyle = '#fbbf24';
            ctx.fill();
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = Math.max(1, 2 / scale);
            ctx.stroke();
        });

        // Length label
        if (pxPerCm > 0 && !isPreview) {
            const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
            const cmVal = (dist / pxPerCm).toFixed(1);
            const midX = (p1.x + p2.x) / 2;
            const midY = (p1.y + p2.y) / 2;
            const fontSize = Math.max(12, 16 / scale);
            ctx.font = `bold ${fontSize}px Inter, sans-serif`;
            const text = `${cmVal} см`;
            const tw = ctx.measureText(text).width;
            const pad = 4 / scale;
            ctx.fillStyle = 'rgba(0,0,0,0.7)';
            ctx.beginPath();
            ctx.roundRect(midX - tw / 2 - pad, midY - fontSize / 2 - pad, tw + pad * 2, fontSize + pad * 2, 4 / scale);
            ctx.fill();
            ctx.fillStyle = '#fbbf24';
            ctx.fillText(text, midX - tw / 2, midY + fontSize / 3);
        }
    }

    // ══════════════════════════════════════
    // ── DETECTION (via Web Worker) ──
    // ══════════════════════════════════════

    function runAutoDetect() {
        if (!image) {
            showToast('Сначала загрузите чертёж');
            return;
        }

        if (!workerReady) {
            showToast('OpenCV.js ещё загружается, подождите...');
            return;
        }

        if (isDetecting) {
            cancelDetection();
            return;
        }

        isDetecting = true;
        showProgress(true, 0);
        detectedGroups = [];
        showDetection = false;

        erosionRadius = parseInt(document.getElementById('erosionSlider')?.value || 1);
        invertBinary = document.getElementById('invertCheck')?.checked || false;

        // Get image data to send to worker
        const offCanvas = document.createElement('canvas');
        offCanvas.width = imgW;
        offCanvas.height = imgH;
        const offCtx = offCanvas.getContext('2d');
        offCtx.drawImage(image, 0, 0);
        const imageData = offCtx.getImageData(0, 0, imgW, imgH);

        worker.postMessage({
            type: 'detect',
            payload: {
                imageData,
                imgW,
                imgH,
                minArea,
                maxAreaRatio,
                sizeTolerance,
                erosionRadius,
                invertBinary
            }
        });
    }

    function cancelDetection() {
        if (!isDetecting) return;
        // Terminate and recreate worker
        worker.terminate();
        initWorker();
        isDetecting = false;
        showProgress(false);
        showToast('Анализ отменён');
    }

    // ══════════════════════════════════
    // ── CALIBRATION ──
    // ══════════════════════════════════

    function startCalibration() {
        if (!image) {
            showToast('Сначала загрузите чертёж');
            return;
        }
        calibMode = true;
        calibPoints = [];
        pxPerCm = 0;
        canvas.style.cursor = 'crosshair';
        updateCalibStatus();
        draw();
        showToast('Кликните на две точки с известным расстоянием');
    }

    function cancelCalibration() {
        calibMode = false;
        calibPoints = [];
        canvas.style.cursor = 'default';
        updateCalibStatus();
        draw();
    }

    function promptCalibDistance() {
        const dist = Math.hypot(
            calibPoints[1].x - calibPoints[0].x,
            calibPoints[1].y - calibPoints[0].y
        );

        // Show calibration modal
        const modal = document.getElementById('calibModal');
        document.getElementById('calibPixDist').textContent = Math.round(dist) + ' px';
        document.getElementById('calibInput').value = '';
        modal.classList.add('active');
        setTimeout(() => document.getElementById('calibInput').focus(), 100);
    }

    function confirmCalibration() {
        const val = parseFloat(document.getElementById('calibInput').value);
        if (!val || val <= 0) {
            document.getElementById('calibInput').style.borderColor = '#ef4444';
            setTimeout(() => document.getElementById('calibInput').style.borderColor = '', 800);
            return;
        }

        const dist = Math.hypot(
            calibPoints[1].x - calibPoints[0].x,
            calibPoints[1].y - calibPoints[0].y
        );
        pxPerCm = dist / val;
        document.getElementById('calibModal').classList.remove('active');
        updateCalibStatus();
        draw();
        showToast(`Масштаб: ${pxPerCm.toFixed(1)} px/см — размеры будут рассчитаны автоматически`);
    }

    function closeCalibModal() {
        document.getElementById('calibModal').classList.remove('active');
        calibPoints = [];
        updateCalibStatus();
        draw();
    }

    function updateCalibStatus() {
        const el = document.getElementById('calibStatus');
        if (!el) return;
        if (pxPerCm > 0) {
            el.textContent = `${pxPerCm.toFixed(1)} px/см`;
            el.classList.add('calibrated');
        } else if (calibMode) {
            el.textContent = `${calibPoints.length}/2 точек`;
            el.classList.remove('calibrated');
        } else {
            el.textContent = 'не задан';
            el.classList.remove('calibrated');
        }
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
                        <div class="group-dims">${g.pixW} × ${g.pixH} px${pxPerCm > 0 ? ` ≈ ${(g.pixW / pxPerCm).toFixed(1)}×${(g.pixH / pxPerCm).toFixed(1)} см` : ''} — ${g.count} шт.</div>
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

        // Auto-fill dimensions from calibration if available
        if (pxPerCm > 0 && g.width === 0) {
            document.getElementById('inputWidth').value = (g.pixW / pxPerCm).toFixed(1);
            document.getElementById('inputHeight').value = (g.pixH / pxPerCm).toFixed(1);
        } else {
            document.getElementById('inputWidth').value = g.width || '';
            document.getElementById('inputHeight').value = g.height || '';
        }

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
        if (detectedGroups.length === 0 && pxPerCm === 0) return;
        if (!confirm('Очистить все данные?')) return;
        detectedGroups = [];
        showDetection = false;
        pxPerCm = 0;
        calibPoints = [];
        calibMode = false;
        updateCalibStatus();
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
        setMinArea, setTolerance, setErosion,
        startCalibration, cancelCalibration, confirmCalibration, closeCalibModal
    };
})();

document.addEventListener('DOMContentLoaded', App.init);
