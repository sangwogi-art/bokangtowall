/**
 * RE-Wall Planner - Core Application Logic
 */

// --- State Management ---
const state = {
    currentStep: 1,
    ground: {
        baseX: 200000.0,
        baseY: 500000.0,
        diagX: 200140.0, // 200,000 + 140
        diagY: 500040.0, // 500,000 + 40
        xLength: 140, // m (Calculated: diagX - baseX)
        yWidth: 40, // m (Calculated: diagY - baseY)
        zStart: 100, // EL.m
        zEnd: 98, // EL.m
        layers: [
            { id: 1, name: '채움토 (Backfill)', thickness: 5.0, gamma: 19.0, phi: 32, c: 0 },
            { id: 2, name: '기초지반 (Foundation)', thickness: 3.0, gamma: 20.0, phi: 35, c: 5 }
        ],
        origin: '중부원점', // Coordinate Origin (BP/EP Reference)
        conditions: {
            chloride: '내륙',
            climate: '보통',
            deicing: '사용',
            seismic: 'Ⅰ구역'
        },
        soilConditions: {
            soilType: '사질토',
            backfill: '양질의토사',
            bedding: '미적용'
        }
    },
    slope: {
        startX: 0,
        endX: 140,
        startY: 10, // Plateau Y (start)
        endY: 10,   // Plateau Y (end)
        startZ: 110, // Plateau Elevation (start)
        endZ: 110,   // Plateau Elevation (end)
        // IP-based polyline points (BP, IP1..IPn, EP)
        points: [
            { id: 'BP', x: 0,   y: 10, z: 110, R: 0 },
            { id: 'EP', x: 140, y: 10, z: 110, R: 0 }
        ],
        cachedPath: [], // Built by updateCachedSlopePath()
        // VIP-based vertical alignment (종단선형) - independent from horizontal IPs
        vips: [
            { id: 'BP', sta: 0,   el: 110, L: 0 },
            { id: 'EP', sta: null, el: 110, L: 0 }  // sta=null → auto-calculated as total slope length
        ],
        stages: [
            { depth: 5, slope: 1.5, berm: 1.0 },
            { depth: 5, slope: 1.8, berm: 1.0 },
            { depth: 5, slope: 1.8, berm: 1.0 }
        ],
        surcharge: 0
    },
    alignment: {
        points: [],
        cachedPath: [],
        isPlanning: false
    },
    reWall: {
        blocks: [
            { id: 'B-500H-200', name: '500x200x430', b: 500, h: 200, d: 430 },
            { id: 'B-500H-250', name: '500x250x400', b: 500, h: 250, d: 400 },
            { id: 'B-600H-300', name: '600x300x500', b: 600, h: 300, d: 500 }
        ],
        selectedBlockIdx: 1, // Default: 500x250x400
        topLevelOffset: 1.2,
        frontSlope: 2, // %
        burialDepth: 0.6,
        foundationHeight: 0.3,
        foundationDepth: 0.8,
        plannedLines: { tow: [], gl: [], btm: [], fnd: [], reviews: [] },
        overrides: {},
        selectedSectionIdx: 0 // For Step 6 verification
    },
    visuals: {
        zScale: 10 // Vertical Exaggeration Factor
    }
};

window.state = state; // Make state globally accessible for geometry-core.js

// --- State Sync (BroadcastChannel) ---
const syncChannel = new BroadcastChannel('re_wall_sync');
function syncState() {
    syncChannel.postMessage(JSON.parse(JSON.stringify(state)));
}

// --- CSS Variables ---
const cssVars = {
    '--bg-white': '#ffffff',
    '--main-green': '#1F524B',
    '--sidebar-bg': 'rgba(31, 82, 75, 0.3)',
    '--viewer-bg': 'rgba(31, 82, 75, 0.05)',
    '--accent-orange': '#D05C26',
    '--text-main': '#1F524B',
    '--text-secondary': 'rgba(31, 82, 75, 0.8)',
    '--border': 'rgba(31, 82, 75, 0.2)',
    '--header-h': '60px',
    '--sidebar-w': '300px',
    '--font-main': "'Pretendard', sans-serif"
};

// --- DOM Elements ---
const confirmBtn = document.getElementById('confirm-btn');
const stepTitle = document.getElementById('step-title');
const stepDesc = document.getElementById('step-desc');
const inputContainer = document.getElementById('input-container');
const planCanvas = document.getElementById('plan-canvas');
const profileCanvas = document.getElementById('profile-canvas');
const profileLabel = document.getElementById('profile-label');
const view3DContainer = document.getElementById('view-3d-container');
const toggle3DBtn = document.getElementById('toggle-3d');
const close3DBtn = document.getElementById('close-3d');

// Risk Bar Elements
const sumLen = document.getElementById('sum-len');
const sumHeight = document.getElementById('sum-height');
const sumStatus = document.getElementById('sum-status');
const detailContainer = document.getElementById('detail-container');

// --- Helpers ---

function initSplitter() {
    const resizer = document.getElementById('view-resizer');
    const container = document.getElementById('canvas-container');
    const sections = container.querySelectorAll('.view-section');
    const topSection = sections[0];
    const bottomSection = sections[1];

    let isDragging = false;

    resizer.addEventListener('mousedown', (e) => {
        isDragging = true;
        document.body.style.cursor = 'row-resize';
        e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
        if (!isDragging) return;

        const containerRect = container.getBoundingClientRect();
        const offsetY = e.clientY - containerRect.top;
        
        // Calculate percentages
        let topRatio = (offsetY / containerRect.height) * 100;
        
        // Constrain between 10% and 90%
        topRatio = Math.max(15, Math.min(85, topRatio));
        const bottomRatio = 100 - topRatio;

        topSection.style.flex = `${topRatio} 1 0%`;
        bottomSection.style.flex = `${bottomRatio} 1 0%`;
        
        syncState(); // Sync state on resize
    });

    window.addEventListener('mouseup', () => {
        if (isDragging) {
            isDragging = false;
            document.body.style.cursor = 'default';
            // redraw if needed, though SVGs in viewBox should scale automatically
            draw(); 
        }
    });
}

// --- Initialization ---
function init() {
    renderStep();
    setupEventListeners();
    profileLabel.textContent = "종단면도 (Profile View)";
    
    initSplitter();

    // Build initial slope cached path
    updateCachedSlopePath();

    // Initial Draw (Fix for empty screen on load)
    setTimeout(() => {
        draw();
    }, 100);
}

// --- Event Listeners ---
function setupEventListeners() {
    document.querySelectorAll('.step').forEach(step => {
        step.addEventListener('click', () => {
            state.currentStep = parseInt(step.dataset.step);
            renderStep();
            draw();
            syncState(); // Sync on step change
        });
    });

    toggle3DBtn.addEventListener('click', () => {
        // Toggle Overlay (Keep it for compatibility if needed, but primary is popup)
        // view3DContainer.classList.toggle('hidden');
        
        // Popup Window
        const popup = window.open('viewer.html', 'REWall3DViewer', 'width=1200,height=800,menubar=no,toolbar=no,location=no,status=no');
        if (popup) {
            popup.focus();
            // Initial sync
            setTimeout(() => syncState(), 500);
        } else {
            alert('팝업이 차단되었습니다. 팝업 허용이 필요합니다.');
        }
    });

    close3DBtn.addEventListener('click', () => {
        console.log("3D View closing...");
        view3DContainer.classList.add('hidden');
    });

    // Close Section Modal Button
    const closeSectionBtn = document.getElementById('close-section');
    if (closeSectionBtn) {
        closeSectionBtn.addEventListener('click', () => {
            const modal = document.getElementById('section-modal');
            if (modal) modal.classList.add('hidden');
        });
    }

    // Save Button (Local persistence)
    const saveBtn = document.getElementById('save-btn');
    if (saveBtn) {
        saveBtn.addEventListener('click', () => {
            try {
                localStorage.setItem('re_wall_planner_state', JSON.stringify(state));
                alert('현재 보강토 옹벽 설계 데이터가 브라우저에 임시 저장되었습니다.');
            } catch (e) {
                console.error("Save error:", e);
                alert('저장 중 오류가 발생했습니다.');
            }
        });
    }

    // Header Export Button
    const headerExportBtn = document.getElementById('export-header-btn');
    if (headerExportBtn) {
        headerExportBtn.addEventListener('click', () => {
            if (state.currentStep < 4) {
                alert("옹벽 계획이 완료된 후(4단계 이상) 보고서를 출력할 수 있습니다.");
                return;
            }
            generateDesignReport();
        });
    }

    // --- Interactive EL Editor for Step 3 Profile View ---
    profileCanvas.addEventListener('click', (e) => {
        if (state.currentStep !== 3) return;
        
        let target = e.target;
        // Search up the DOM tree in case they clicked inside the rect
        if (!target.dataset || target.dataset.isInteractive !== "true") {
            target = target.closest('[data-is-interactive="true"]');
        }
        
        if (target && target.dataset && target.dataset.isInteractive === "true") {
            const type = target.dataset.type;
            const idx = parseInt(target.dataset.idx);
            const val = parseFloat(target.dataset.val);

            // Remove existing overlay if any
            const existing = document.getElementById('el-edit-overlay');
            if (existing) existing.remove();

            // Create input overlay
            const ov = document.createElement('div');
            ov.id = 'el-edit-overlay';
            ov.style.cssText = `
                position: fixed;
                top: ${e.clientY - 20}px;
                left: ${e.clientX}px;
                background: white;
                border: 2px solid var(--accent-orange);
                border-radius: 6px;
                padding: 6px;
                box-shadow: 0 4px 12px rgba(0,0,0,0.25);
                z-index: 1000;
                display: flex;
                gap: 5px;
                animation: popIn 0.2s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
            `;

            // Setup keyframe animation dynamically if needed
            if (!document.getElementById('el-popin-styles')) {
                const style = document.createElement('style');
                style.id = 'el-popin-styles';
                style.textContent = `
                    @keyframes popIn { 
                        from { transform: scale(0.8) translateY(10px); opacity: 0; } 
                        to { transform: scale(1) translateY(0); opacity: 1; } 
                    }
                `;
                document.head.appendChild(style);
            }

            const inp = document.createElement('input');
            inp.type = 'number';
            inp.step = '0.01';
            inp.value = val.toFixed(2);
            inp.style.cssText = "width: 75px; border: 1px solid #ddd; border-radius:4px; padding: 4px; font-weight: 700; font-size: 13px; text-align: center; outline: none; transition: border-color 0.2s;";
            inp.onfocus = () => { inp.style.borderColor = "var(--accent-orange)"; };
            inp.onblur = () => { inp.style.borderColor = "#ddd"; };
            
            const btn = document.createElement('button');
            btn.textContent = '적용';
            btn.style.cssText = "background: var(--accent-orange); color: white; border: none; padding: 4px 8px; border-radius: 4px; cursor: pointer; font-weight: 600; font-size: 12px; transition: background 0.2s;";
            btn.onmouseenter = () => { btn.style.background = "#b94d1d"; };
            btn.onmouseleave = () => { btn.style.background = "var(--accent-orange)"; };

            const applyVal = () => {
                const newVal = parseFloat(inp.value);
                if (!isNaN(newVal)) {
                    if (!state.reWall.overrides) state.reWall.overrides = {};
                    if (!state.reWall.overrides[idx]) state.reWall.overrides[idx] = {};
                    
                    state.reWall.overrides[idx][type] = newVal;
                    
                    updateSectionalPlanning();
                    draw();
                    syncState();
                }
                ov.remove();
            };

            const cancelVal = () => { ov.remove(); };

            btn.onclick = applyVal;
            inp.onkeydown = (ev) => { 
                if (ev.key === 'Enter') applyVal(); 
                if (ev.key === 'Escape') cancelVal();
            };

            // Click outside to close
            const outsideClick = (ev) => {
                if (!ov.contains(ev.target) && ev.target !== target) {
                    cancelVal();
                    document.removeEventListener('mousedown', outsideClick);
                }
            };
            setTimeout(() => { document.addEventListener('mousedown', outsideClick); }, 10);

            ov.appendChild(inp);
            ov.appendChild(btn);
            document.body.appendChild(ov);

            inp.focus();
            inp.select();
        }
    });
}

// --- Step Rendering ---
function renderStep() {
    // Update Stepper UI
    document.querySelectorAll('.step').forEach(s => {
        const stepNum = parseInt(s.dataset.step);
        s.classList.toggle('active', stepNum === state.currentStep);
    });

    // Update Sidebar
    inputContainer.innerHTML = '';
    switch (state.currentStep) {
        case 1: // Ground Planning
            renderGroundInputs();
            break;
        case 2: // Slope Planning
            renderSlopeInputs();
            break;
        case 3: // Alignment Planning
            renderAlignmentInputs();
            break;
        case 4: // RE-Wall Planning
            renderREWallInputs();
            break;
        case 5: // Reinforcement Planning
            renderReinforcementInputs();
            break;
        case 6: // Final Confirmation
            renderConfirmationInputs();
            break;
    }

    // Step-specific Canvas Labels
    const planLbl = document.getElementById('plan-label');
    const profLbl = document.getElementById('profile-label');
    if (state.currentStep === 6) {
        planLbl.textContent = "보강토옹벽 전개도 (전체 연장)";
        profLbl.textContent = "검토단면 상세 (Cross-Section)";
    } else {
        planLbl.textContent = "평면도 (Plan View)";
        profLbl.textContent = "종단면도 (Profile View)";
    }

    // --- Persistent Ghost Image & Legacy Overlay Cleanup ---
    // This is vital to remove artifacts that might linger from previous sessions or bad state
    const cleanupGhostElements = () => {
        document.querySelectorAll('.view-section img, .view-section iframe, [id*="reference-overlay"]').forEach(el => el.remove());
        const legacyOverlay = document.getElementById('reference-image-overlay');
        if (legacyOverlay) legacyOverlay.remove();
    };
    cleanupGhostElements();

    // Toggle Unified Reference Area
    const refArea = document.getElementById('sidebar-ref-area');
    if (refArea) {
        const refImg = document.getElementById('ref-image-src');
        const refTitle = document.getElementById('ref-image-title');
        const refFooter = document.getElementById('ref-image-footer');
        
        if (state.currentStep === 3) {
            refArea.style.display = 'block';
            refImg.src = '선형단면_1.jpg';
            refTitle.textContent = '표준 선형단면 기준 (Type-A)';
            refFooter.innerHTML = '* 옹벽상단 Offset: 1.2m<br>* 근입 깊이(D): 0.6m | 기초 높이(H): 0.3m';
        } else if (state.currentStep === 4) {
            refArea.style.display = 'block';
            refImg.src = '보강토단면_1.png';
            refTitle.textContent = '보강토 표준단면 기준';
            refFooter.innerHTML = '* 전면 경사: 1.0% 기준<br>* 보강재 간격: 0.25 / 0.75 / 0.5m';
        } else {
            refArea.style.display = 'none';
        }
    }
}

function renderReinforcementInputs() {
    const rw = state.reWall;
    const container = document.createElement('div');
    container.className = 'layer-card glass-panel';
    container.style.padding = '1.25rem 0.6rem';
    container.style.marginBottom = '1.2rem';

    // 1. Header & Description
    container.innerHTML = `
        <h4 style="margin-bottom:12px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px;">보강재 재료</h4>
        <div style="font-size:0.85rem; color:var(--text-main); line-height:1.6; margin-bottom:1.5rem; padding:10px; background:rgba(255,158,11,0.05); border-radius:4px; border-left:3px solid var(--accent-orange);">
            <div style="display:flex; justify-content:space-between; margin-bottom:4px;"><span>보강재 종류 :</span> <b style="color:var(--accent-orange);">지오그리드(Giogrid)</b></div>
            <div style="display:flex; justify-content:space-between;"><span>보강재 재료 :</span> <b>폴리에스테르(Polyester)</b></div>
        </div>

        <h4 style="margin-bottom:16px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px;">보강재 계획</h4>
        <div style="margin-bottom:1.5rem; background:rgba(255,255,255,0.03); border:1px solid var(--border); border-radius:8px; overflow:hidden;">
            <div style="background:rgba(255,255,255,0.05); padding:8px 12px; font-size:0.75rem; font-weight:700; color:var(--text-main); border-bottom:1px solid var(--border);">
                [KDS 11 80 10 기준] 보강재 설치 간격
            </div>
            <table style="width:100%; border-collapse: collapse; font-size:0.85rem; text-align:center;">
                <thead>
                    <tr style="background:rgba(255,255,255,0.02); color:var(--accent-orange); border-bottom:1px solid var(--border);">
                        <th style="padding:8px; font-weight:700; border-right:1px solid var(--border);">구분</th>
                        <th style="padding:8px; font-weight:700; border-right:1px solid var(--border);">설치 간격 (수직)</th>
                        <th style="padding:8px; font-weight:700;">비고</th>
                    </tr>
                </thead>
                <tbody style="color:var(--text-main);">
                    <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
                        <td style="padding:8px; border-right:1px solid var(--border); background:rgba(255,158,11,0.03);">최상단 구간</td>
                        <td style="padding:8px; border-right:1px solid var(--border); font-weight:800; color:var(--accent-orange);">0.5m 이내</td>
                        <td style="padding:8px;">-</td>
                    </tr>
                    <tr>
                        <td style="padding:8px; border-right:1px solid var(--border);">그 외 구간</td>
                        <td style="padding:8px; border-right:1px solid var(--border); font-weight:800; color:var(--accent-orange);">0.8m 이내</td>
                        <td style="padding:8px;">-</td>
                    </tr>
                </tbody>
            </table>
        </div>
        <div id="reinforcement-table-container"></div>
    `;

    // 2. Table Construction
    const tableContainer = container.querySelector('#reinforcement-table-container');
    let tableHtml = `
        <table class="input-table" style="width:100%; border-collapse: collapse; margin-top:10px; border-radius:8px; overflow:hidden; border:1px solid var(--border);">
            <thead>
                <tr style="background:var(--main-green); color:white;">
                    <th style="padding:10px 4px; font-size:0.85rem; border:none; font-weight:700;">구간</th>
                    <th style="padding:10px 4px; font-size:0.85rem; border:none; font-weight:700;">벽고(H)</th>
                    <th style="padding:10px 4px; font-size:0.85rem; border:none; font-weight:700;">길이(L)</th>
                    <th style="padding:10px 4px; font-size:0.85rem; border:none; font-weight:700;">층수</th>
                </tr>
            </thead>
            <tbody style="background:white;">
    `;

    if (rw.reinforcements && rw.reinforcements.length > 0) {
        rw.reinforcements.forEach((iv, i) => {
            // Section Identity Row
            tableHtml += `
                <tr style="border-bottom: 1px solid var(--border); font-size: 0.85rem;">
                    <td style="padding:10px 4px; text-align:center; font-weight:700; color:var(--accent-orange); background:rgba(31, 82, 75, 0.05); border-right:1px solid var(--border);">${i+1}구간</td>
                    <td style="padding:10px 4px; text-align:center; font-weight:800; color:var(--accent-orange);">${iv.maxH.toFixed(2)}m</td>
                    <td style="padding:10px 4px; text-align:center; font-weight:600; color:#333;">${iv.grids[0].L.toFixed(2)}m</td>
                    <td style="padding:10px 4px; text-align:center; font-weight:800; color:var(--main-green);">${iv.grids.length}층</td>
                </tr>
            `;
        });
    } else {
        tableHtml += `<tr><td colspan="4" style="padding:30px; text-align:center; opacity:0.6; font-size:0.85rem; color:#666;">보강재 계획 데이터가 없습니다.</td></tr>`;
    }

    tableHtml += `</tbody></table>`;
    tableContainer.innerHTML = tableHtml;

    inputContainer.appendChild(container);
}

function renderConfirmationInputs() {
    const rw = state.reWall;
    const container = document.createElement('div');
    container.className = 'layer-card glass-panel';
    container.style.padding = '1.25rem 0.6rem';
    container.style.marginBottom = '1.2rem';

    const lines = rw.plannedLines;
    const totalLen = lines.tow.length > 0 ? lines.tow[lines.tow.length-1].s : 0;
    
    // Calculate Grid Quantities
    let totalGridLen = 0;
    if (rw.reinforcements) {
        rw.reinforcements.forEach(iv => {
            const dist = (lines.tow[iv.endIdx].s - lines.tow[iv.startIdx].s);
            iv.grids.forEach(g => {
                totalGridLen += dist; // linear meters per layer
            });
            
            // Add extra top grid segments (0.5m rule)
            if (iv.extraTopGrids) {
                iv.extraTopGrids.forEach(seg => {
                    const segDist = (lines.tow[seg.endIdx].s - lines.tow[seg.startIdx].s);
                    totalGridLen += segDist;
                });
            }
        });
    }

    const block = rw.blocks[rw.selectedBlockIdx];
    const bW = block.b / 1000, bH = block.h / 1000;
    let totalBlocks = 0;
    lines.tow.forEach((pt, i) => {
        const h = pt.z - lines.btm[i].z;
        totalBlocks += Math.round(h / bH);
    });

    // Detailed Summary Item List (Table structure)
    let reviewHtml = `
        <button id="run-msew-btn" class="premium-btn" style="width: 100%; margin-bottom: 12px; background: #3b82f6; border: none; padding: 10px; font-weight: 700; color: white; border-radius: 6px; box-shadow: 0 2px 4px rgba(59,130,246,0.3); cursor: pointer;">MSEW 실행</button>
        <table style="width: 100%; border-collapse: collapse; text-align: center; font-size: 0.85rem;">
            <thead>
                <tr style="border-bottom: 1px solid rgba(255,255,255,0.2); color: var(--text-main);">
                    <th style="padding: 8px 4px; font-weight: 600;">위치</th>
                    <th style="padding: 8px 4px; font-weight: 600;">검토결과</th>
                    <th style="padding: 8px 4px; font-weight: 600;">계산서</th>
                </tr>
            </thead>
            <tbody>
    `;
    
    // Sort reviews by station (STA) for display
    const sortedReviews = [...lines.reviews].sort((a, b) => a.s - b.s);
    
    sortedReviews.forEach((rv, idx) => {
        const isSelected = rw.selectedSectionIdx === rv.idx;
        const bg = isSelected ? 'var(--accent-orange)' : 'transparent';
        const color = isSelected ? '#ffffff' : 'var(--text-main)';
        
        // Data attributes for mock simulation
        const isMax = rv.type === 'MAX';
        const isDependent = rv.type === 'BP' || rv.type === 'EP';

        reviewHtml += `
            <tr class="section-row" data-idx="${rv.idx}" data-type="${rv.type}" data-max="${isMax}" data-dependent="${isDependent}" onclick="handleSectionSelect(${rv.idx})" style="cursor: pointer; background: ${bg}; color: ${color}; border-bottom: 1px solid rgba(0,0,0,0.05); transition: background 0.2s;">
                <td style="padding: 8px 4px; font-weight: 600;">Sta. ${rv.s.toFixed(1)}</td>
                <td class="res-col" style="padding: 8px 4px; font-weight: 800; font-size: 1.05rem;">-</td>
                <td class="rep-col" style="padding: 8px 4px;">-</td>
            </tr>
        `;
    });
    reviewHtml += `
            </tbody>
        </table>
    `;

    container.innerHTML = `
        <h4 style="margin-bottom:16px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px;">보강토옹벽 계획 결과</h4>
        
        <div style="font-size:0.85rem; background:rgba(255,255,255,0.05); padding:12px; border-radius:8px; margin-bottom:1rem; line-height:1.7; border: 1px solid var(--border);">

            <div style="display:flex; justify-content:space-between; margin-bottom:4px; color:var(--text-main); font-weight:600;"><span>총 연장 (L):</span> <b>${totalLen.toFixed(1)}m</b></div>
            <div style="display:flex; justify-content:space-between; margin-bottom:4px; color:var(--text-main); font-weight:600;"><span>최대 벽고 (H):</span> <b>${lines.maxHeight.toFixed(2)}m</b></div>
            <div style="display:flex; justify-content:space-between; margin-bottom:4px; color:var(--text-main); font-weight:600;"><span>추정 블록 수량:</span> <b>${totalBlocks.toLocaleString()}개</b></div>
            <div style="display:flex; justify-content:space-between; color:var(--text-main); font-weight:600;"><span>보강재 총 연장:</span> <b>${totalGridLen.toFixed(1)}m</b></div>
        </div>

        <h4 style="margin-bottom:16px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px; margin-top:1.5rem;">검토단면 상세</h4>
        <div style="background:rgba(255,255,255,0.05); padding:16px; border-radius:8px; margin-bottom:1.2rem; border: 1px solid var(--border);">
            ${reviewHtml}
        </div>

        <button id="export-final-btn" class="premium-btn" style="width:100%; border-radius:8px; height:46px; font-size:1rem; box-shadow: 0 4px 12px rgba(208, 92, 38, 0.4);">📄 설계도서 출력</button>
    `;

    // Internal Global for section selection (used by clicking on the profile canvas or buttons)
    window.handleSectionSelect = (idx) => {
        rw.selectedSectionIdx = idx;
        
        // Update button UI state manually for table rows
        document.querySelectorAll('.section-row').forEach(row => {
            if (parseInt(row.dataset.idx) === idx) {
                row.style.background = 'var(--accent-orange)';
                row.style.color = '#ffffff';
            } else {
                row.style.background = 'transparent';
                row.style.color = 'var(--text-main)';
            }
        });
        
        draw();
        syncState(); // Sync on section selection
    };

    // Global handler for the calculation report icon
    window.handleViewCalculation = (event, idx) => {
        event.stopPropagation(); // Prevent row selection
        const s = state.reWall.plannedLines.reviews.find(r => r.idx === idx);
        const staStr = s ? `Sta. ${s.s.toFixed(1)}` : `Section ${idx}`;
        
        // Open the PDF in a centered popup window
        const width = 1000;
        const height = 800;
        const left = (window.screen.width / 2) - (width / 2);
        const top = (window.screen.height / 2) - (height / 2);
        const popup = window.open('계산서.pdf', 'CalculationReport', 
            `width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes,status=yes`);
        
        if (popup) popup.focus();

        // Show a quick visual notification
        const toast = document.createElement('div');
        toast.style.cssText = "position:fixed; top:20px; left:50%; transform:translateX(-50%); background:var(--accent-orange); color:white; padding:12px 24px; border-radius:8px; z-index:9999; font-weight:800; box-shadow:0 10px 25px rgba(0,0,0,0.3); border:1.5px solid rgba(255,255,255,0.3); display:flex; align-items:center; gap:10px; animation: slideDown 0.4s ease-out;";
        toast.innerHTML = `<span>📄</span> ${staStr} 계산서를 열었습니다.`;
        document.body.appendChild(toast);
        
        // CSS Animation for toast
        if(!document.getElementById('toast-styles')) {
            const style = document.createElement('style');
            style.id = 'toast-styles';
            style.textContent = `
                @keyframes slideDown { from { top: -50px; opacity: 0; } to { top: 20px; opacity: 1; } }
                @keyframes fadeOut { from { opacity: 1; } to { opacity: 0; } }
            `;
            document.head.appendChild(style);
        }

        setTimeout(() => {
            toast.style.animation = "fadeOut 0.5s ease-forward";
            setTimeout(() => toast.remove(), 500);
        }, 2000);
    };

    inputContainer.appendChild(container);



    container.querySelector('#export-final-btn').onclick = () => {
        generateDesignReport();
    };

    // Event listener for MSEW mock execution after modal render
    setTimeout(() => {
        const runBtn = document.getElementById('run-msew-btn');
        if (runBtn) {
            runBtn.onclick = () => {
                const loader = document.getElementById('global-loader');
                if (loader) loader.classList.remove('hidden');

                setTimeout(() => {
                    const rows = document.querySelectorAll('.section-row');
                    rows.forEach(row => {
                        const isDependent = row.dataset.dependent === 'true';
                        const isMax = row.dataset.max === 'true';
                        const resCol = row.querySelector('.res-col');
                        const repCol = row.querySelector('.rep-col');
                        
                        if (isDependent) {
                            resCol.textContent = '-';
                            resCol.style.color = 'inherit';
                            resCol.style.fontSize = '1.05rem';
                            repCol.textContent = '-';
                        } else {
                            if (isMax) {
                                resCol.textContent = 'N.G';
                                resCol.style.color = '#ef4444'; // Red for N.G
                                resCol.style.fontSize = '1.05rem';
                            } else {
                                resCol.textContent = 'O.K';
                                resCol.style.color = '#3b82f6'; // Blue for O.K (Changed from Green)
                                resCol.style.fontSize = '1.05rem';
                            }
                            const sIdx = row.dataset.idx;
                            repCol.innerHTML = `<span style="font-size: 1.1rem; cursor:pointer;" title="계산서 보기" onclick="handleViewCalculation(event, ${sIdx})">📄</span>`;
                        }
                    });
                    if (loader) loader.classList.add('hidden');
                }, 5000);
            };
        }
    }, 0);
}

// --- Input Generators ---
function createInput(label, value, unit, onChange) {
    const group = document.createElement('div');
    group.className = 'input-group';
    group.innerHTML = `<label style="font-weight:600; color:var(--text-main); font-size:0.85rem; margin-bottom:6px; display:block;">${label} (${unit})</label>`;
    const input = document.createElement('input');
    input.type = 'number';
    input.step = '0.1';
    input.value = value;
    input.addEventListener('input', (e) => {
        onChange(parseFloat(e.target.value));
        draw(); 
        syncState(); // Sync on input
    });
    group.appendChild(input);
    return group;
}

function renderGroundInputs() {
    const container = document.createElement('div');
    container.className = 'layer-card glass-panel';
    container.style.padding = '1.25rem 0.6rem';
    container.style.marginBottom = '1.2rem';
    container.innerHTML = `<h4 style="margin-bottom:16px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px;">좌표기준점 (GRS80)</h4>`;

    const g = state.ground;

    // origin selection (radio buttons from previous turn)
    const originDiv = document.createElement('div');
    originDiv.className = 'origin-selector';
    originDiv.style.cssText = "display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; padding: 10px; background: rgba(255,255,255,0.05); border-radius: 4px; border: 1px solid var(--border);";
    originDiv.innerHTML = ['서부원점', '중부원점', '동부원점', '동해원점'].map(origin => `
        <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 0.8rem; font-weight: 600; color: var(--text-main);">
            <input type="radio" name="origin-select" value="${origin}" ${g.origin === origin ? 'checked' : ''}>
            ${origin}
        </label>
    `).join('');
    container.appendChild(originDiv);

    // 4x3 Table Implementation (Transposed to 3 columns, 4 rows)
    const table = document.createElement('table');
    table.className = 'input-table';
    table.style.width = '100%';
    table.innerHTML = `
        <thead>
            <tr>
                <th>구분</th>
                <th>기준점</th>
                <th>대각점</th>
            </tr>
        </thead>
        <tbody>
            <tr>
                <td>X좌표 (m)</td>
                <td><input type="number" id="baseX" value="${g.baseX.toFixed(4)}" step="0.0001"></td>
                <td><input type="number" id="diagX" value="${g.diagX.toFixed(4)}" step="0.0001"></td>
            </tr>
            <tr>
                <td>Y좌표 (m)</td>
                <td><input type="number" id="baseY" value="${g.baseY.toFixed(4)}" step="0.0001"></td>
                <td><input type="number" id="diagY" value="${g.diagY.toFixed(4)}" step="0.0001"></td>
            </tr>
            <tr>
                <td>지반고 (m)</td>
                <td><input type="number" id="zStart" value="${g.zStart.toFixed(4)}" step="0.1"></td>
                <td><input type="number" id="zEnd" value="${g.zEnd.toFixed(4)}" step="0.1"></td>
            </tr>
        </tbody>
    `;

    const syncGround = () => {
        g.baseX = parseFloat(table.querySelector('#baseX').value);
        g.baseY = parseFloat(table.querySelector('#baseY').value);
        g.diagX = parseFloat(table.querySelector('#diagX').value);
        g.diagY = parseFloat(table.querySelector('#diagY').value);
        g.zStart = parseFloat(table.querySelector('#zStart').value);
        g.zEnd = parseFloat(table.querySelector('#zEnd').value);

        // SYNC: Calculate relative dimensions for the internal model
        g.xLength = Math.max(1, g.diagX - g.baseX);
        g.yWidth = Math.max(1, g.diagY - g.baseY);
        
        // SYNC: Ensure slope boundaries match ground length (legacy)
        state.slope.endX = g.xLength;

        // SYNC: Update slope points EP x to match new xLength
        const spts = state.slope.points;
        if (spts && spts.length >= 2) {
            const ep = spts[spts.length - 1];
            if (ep.id === 'EP') ep.x = g.xLength;
            // Also update BP x
            if (spts[0].id === 'BP') spts[0].x = 0;
        }

        draw();
        syncState();
    };

    table.querySelectorAll('input').forEach(input => {
        input.addEventListener('input', syncGround);
    });

    container.appendChild(table);
    inputContainer.appendChild(container);

    // 2. Ground Conditions (지반조건)
    const condContainer = document.createElement('div');
    condContainer.className = 'layer-card glass-panel';
    condContainer.style.padding = '1.25rem 0.6rem';
    condContainer.style.marginBottom = '1.2rem';
    
    const conds = [
        { key: 'chloride', label: '해수염화물', options: ['내륙', '해안'] },
        { key: 'climate', label: '기후', options: ['한랭', '보통'] },
        { key: 'deicing', label: '제빙화학제', options: ['사용', '미사용'] },
        { key: 'seismic', label: '지진조건', options: ['Ⅰ구역', 'Ⅱ구역'] }
    ];

    let condHtml = `<h4 style="margin-bottom:14px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px;">지역조건</h4>
                    <div style="display: flex; flex-direction: column; gap: 10px;">`;
    
    conds.forEach(c => {
        condHtml += `
            <div style="display: flex; align-items: center; justify-content: flex-start; gap: 20px; padding: 4px 8px; background: rgba(255,255,255,0.03); border-radius: 4px;">
                <span style="width: 80px; font-size: 0.85rem; font-weight: 700; color: var(--text-main);">${c.label}</span>
                <div style="display: flex; gap: 16px;">
                    ${c.options.map(opt => `
                        <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 0.8rem; font-weight: 600; color: #333;">
                            <input type="radio" name="${c.key}-select" value="${opt}" ${g.conditions[c.key] === opt ? 'checked' : ''}>
                            ${opt}
                        </label>
                    `).join('')}
                </div>
            </div>
        `;
    });
    condHtml += `</div>`;
    condContainer.innerHTML = condHtml;

    // Listeners for conditions
    condContainer.querySelectorAll('input[type="radio"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            const key = e.target.name.split('-')[0];
            g.conditions[key] = e.target.value;
            syncState();
        });
    });

    inputContainer.appendChild(condContainer);

    // 3. Ground Type & Material (지반조건)
    const soilContainer = document.createElement('div');
    soilContainer.className = 'layer-card glass-panel';
    soilContainer.style.padding = '1.25rem 0.6rem';
    soilContainer.style.marginBottom = '1.2rem';
    
    const soilConds = [
        { key: 'soilType', label: '지반종류', options: ['사질토', '풍화암', '연암'] },
        { key: 'backfill', label: '뒤채움재', options: ['양질의토사', 'SB-1'] },
        { key: 'bedding', label: '잡석깔기', options: ['미적용', '적용'] }
    ];

    let soilHtml = `<h4 style="margin-bottom:14px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px;">지반조건</h4>
                    <div style="display: flex; flex-direction: column; gap: 10px;">`;
    
    soilConds.forEach(c => {
        soilHtml += `
            <div style="display: flex; align-items: center; justify-content: flex-start; gap: 20px; padding: 4px 8px; background: rgba(255,255,255,0.03); border-radius: 4px;">
                <span style="width: 80px; font-size: 0.85rem; font-weight: 700; color: var(--text-main);">${c.label}</span>
                <div style="display: flex; flex-wrap: wrap; gap: 12px;">
                    ${c.options.map(opt => `
                        <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 0.8rem; font-weight: 600; color: #333;">
                            <input type="radio" name="${c.key}-select" value="${opt}" ${g.soilConditions[c.key] === opt ? 'checked' : ''}>
                            ${opt}
                        </label>
                    `).join('')}
                </div>
            </div>
        `;
    });
    soilHtml += `</div>`;
    soilContainer.innerHTML = soilHtml;

    // Listeners for soil conditions
    soilContainer.querySelectorAll('input[type="radio"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            const key = e.target.name.split('-')[0];
            g.soilConditions[key] = e.target.value;
            syncState();
        });
    });

    inputContainer.appendChild(soilContainer);

    // View Settings (Scale)
    const scaleContainer = document.createElement('div');
    scaleContainer.className = 'layer-card glass-panel';
    scaleContainer.style.padding = '1.25rem 0.6rem';
    scaleContainer.innerHTML = `<h4 style="margin-bottom:16px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px;">종단면도 Z축 Scale</h4>`;

    scaleContainer.appendChild(createInput('Z축 수직 배율 (V.Scale)', state.visuals.zScale, '배', (val) => {
        state.visuals.zScale = val;
        if (typeof fastDraw === 'function') fastDraw();
    }));

    inputContainer.appendChild(scaleContainer);

    // Origin selector listeners
    container.querySelectorAll('input[name="origin-select"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            g.origin = e.target.value;
            syncState();
        });
    });
}

function renderSlopeInputs() {
    const g = state.ground;
    const s = state.slope;

    // --- Init guard: ensure slope.points exists ---
    if (!s.points || s.points.length < 2) {
        s.points = [
            { id: 'BP', x: s.startX, y: s.startY, R: 0 },
            { id: 'EP', x: s.endX,   y: s.endY,   R: 0 }
        ];
    }
    // Remove legacy z from IP points (z now managed by VIPs)
    s.points.forEach(p => { delete p.z; });

    // --- Init guard: ensure slope.vips exists ---
    if (!s.vips || s.vips.length < 2) {
        s.vips = [
            { id: 'BP', sta: 0,    el: s.startZ || 110, L: 0 },
            { id: 'EP', sta: null, el: s.endZ   || 110, L: 0 }
        ];
    }

    // --- Shared helpers ---
    const syncSlopeLegacy = () => {
        const bp = s.points[0];
        const ep = s.points[s.points.length - 1];
        s.startX = bp.x; s.startY = bp.y;
        s.endX   = ep.x; s.endY   = ep.y;
        s.startZ = s.vips[0].el;
        s.endZ   = s.vips[s.vips.length - 1].el;
    };

    const renumberIPs = () => {
        let n = 1;
        s.points.forEach(p => { if (p.id !== 'BP' && p.id !== 'EP') p.id = `IP${n++}`; });
    };

    const renumberVIPs = () => {
        let n = 1;
        s.vips.forEach(v => { if (v.id !== 'BP' && v.id !== 'EP') v.id = `VIP${n++}`; });
    };

    // Compute resolved EP station for display
    const getEPSta = () => {
        updateCachedSlopePath();
        return getSlopeLength();
    };

    // =====================================================================
    // CARD 1: 비탈면 평면선형 (Horizontal Alignment)
    // =====================================================================
    const planCard = document.createElement('div');
    planCard.className = 'layer-card glass-panel';
    planCard.style.cssText = 'padding:1.25rem 0.6rem 0.4rem 0.6rem; margin-bottom:1.2rem;';

    // Header row: title + IP追加 button
    const planHeader = document.createElement('div');
    planHeader.style.cssText = 'display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; border-bottom:1px solid var(--border); padding-bottom:12px;';
    planHeader.innerHTML = `
        <h4 style="color:var(--accent-orange); font-size:1.05rem; font-weight:800; margin:0;">비탈면 평면선형</h4>
        <button id="slope-add-ip-btn" class="premium-btn" style="padding:0 14px; font-size:12px; font-weight:600; color:#fff; height:32px; display:flex; align-items:center; border-radius:6px; background:var(--accent-orange); border:none; cursor:pointer;">+ IP 추가</button>
    `;
    planCard.appendChild(planHeader);

    // Build table (no EL row)
    const buildPlanTable = () => {
        const pts = s.points;
        let hdr    = `<th style="width:60px;min-width:60px;position:sticky;left:0;z-index:2;">구분</th>`;
        let xRow   = `<td style="position:sticky;left:0;z-index:2;">X (m)</td>`;
        let yRow   = `<td style="position:sticky;left:0;z-index:2;">Y (m)</td>`;
        let rRow   = `<td style="position:sticky;left:0;z-index:2;">R (m)</td>`;
        let delRow = `<td style="position:sticky;left:0;z-index:2;border:none !important;background:transparent !important;outline:none !important;"></td>`;

        pts.forEach((p, idx) => {
            const isBound = (p.id === 'BP' || p.id === 'EP');
            const absX = (g.baseX + p.x).toFixed(1);
            const absY = (g.baseY + p.y).toFixed(1);
            const R    = (p.R || 0);

            hdr    += `<th style="width:70px;min-width:70px;">${p.id}</th>`;
            xRow   += `<td><input type="number" data-tbl="plan" data-idx="${idx}" data-prop="x" value="${absX}" step="1.0"></td>`;
            yRow   += `<td><input type="number" data-tbl="plan" data-idx="${idx}" data-prop="y" value="${absY}" step="1.0"></td>`;
            rRow   += `<td><input type="number" data-tbl="plan" data-idx="${idx}" data-prop="R" value="${R.toFixed(0)}" step="5" ${isBound ? 'disabled style="opacity:0.3;"' : ''}></td>`;
            if (isBound) {
                delRow += `<td style="border:1px solid transparent !important;background:transparent !important;outline:none !important;"></td>`;
            } else {
                delRow += `<td style="padding:2px;text-align:center;"><button class="slope-del-ip-btn" data-delidx="${idx}" style="width:100%;height:26px;border:none;background:#ef4444;color:#fff;border-radius:4px;font-size:10px;font-weight:600;cursor:pointer;">삭제</button></td>`;
            }
        });

        const tbl = document.createElement('table');
        tbl.className = 'input-table';
        tbl.style.cssText = 'border-collapse:collapse;table-layout:fixed;width:100%;';
        tbl.innerHTML = `<thead><tr>${hdr}</tr></thead><tbody><tr>${xRow}</tr><tr>${yRow}</tr><tr>${rRow}</tr><tr>${delRow}</tr></tbody>`;
        return tbl;
    };

    let planScrollWrap = document.createElement('div');
    planScrollWrap.style.cssText = 'overflow-x:auto;width:100%;border:1px solid var(--border);border-radius:4px;margin-top:4px;';
    let planTable = buildPlanTable();
    planScrollWrap.appendChild(planTable);
    planCard.appendChild(planScrollWrap);

    // Plan table events (delegated refresh pattern)
    const attachPlanEvents = (tbl) => {
        tbl.querySelectorAll('input').forEach(input => {
            input.addEventListener('input', (e) => {
                const idx  = parseInt(e.target.dataset.idx);
                const prop = e.target.dataset.prop;
                const val  = parseFloat(e.target.value);
                if (isNaN(val)) return;
                if (prop === 'x') s.points[idx].x = val - g.baseX;
                else if (prop === 'y') s.points[idx].y = val - g.baseY;
                else s.points[idx][prop] = val;

                const bp = s.points.shift();
                const ep = s.points.pop();
                s.points.sort((a,b) => a.x - b.x);
                s.points.unshift(bp); s.points.push(ep);

                syncSlopeLegacy();
                updateCachedSlopePath();
                // Update EP sta in VIP table
                s.vips[s.vips.length - 1].sta = getEPSta();
                draw();
                syncState();
            });
        });

        tbl.querySelectorAll('.slope-del-ip-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const delIdx = parseInt(e.target.dataset.delidx);
                if (delIdx <= 0 || delIdx >= s.points.length - 1) return;
                s.points.splice(delIdx, 1);
                renumberIPs();
                syncSlopeLegacy();
                updateCachedSlopePath();
                s.vips[s.vips.length - 1].sta = getEPSta();
                renderStep(); draw(); syncState();
            });
        });
    };
    attachPlanEvents(planTable);

    planCard.querySelector('#slope-add-ip-btn').addEventListener('click', () => {
        const ep     = s.points[s.points.length - 1];
        const prevPt = s.points[s.points.length - 2];
        const newIP  = { id: 'IP_', x: (prevPt.x + ep.x) / 2, y: (prevPt.y + ep.y) / 2, R: 0 };
        s.points.splice(s.points.length - 1, 0, newIP);
        renumberIPs();
        syncSlopeLegacy();
        updateCachedSlopePath();
        s.vips[s.vips.length - 1].sta = getEPSta();
        renderStep(); draw(); syncState();
    });

    inputContainer.appendChild(planCard);

    // =====================================================================
    // CARD 2: 비탈면 종단선형 (Vertical Alignment — VIP based)
    // =====================================================================
    const vipCard = document.createElement('div');
    vipCard.className = 'layer-card glass-panel';
    vipCard.style.cssText = 'padding:1.25rem 0.6rem 0.4rem 0.6rem; margin-bottom:1.2rem;';

    const vipHeader = document.createElement('div');
    vipHeader.style.cssText = 'display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; border-bottom:1px solid var(--border); padding-bottom:12px;';
    vipHeader.innerHTML = `
        <h4 style="color:var(--accent-orange); font-size:1.05rem; font-weight:800; margin:0;">비탈면 종단선형</h4>
        <button id="slope-add-vip-btn" class="premium-btn" style="padding:0 14px; font-size:12px; font-weight:600; color:#fff; height:32px; display:flex; align-items:center; border-radius:6px; background:var(--main-green); border:none; cursor:pointer;">+ VIP 추가</button>
    `;
    vipCard.appendChild(vipHeader);

    // Resolve EP sta
    updateCachedSlopePath();
    s.vips[s.vips.length - 1].sta = getEPSta();

    const buildVIPTable = () => {
        const vips   = s.vips;
        const epSta  = vips[vips.length - 1].sta || getEPSta();

        let hdr    = `<th style="width:60px;min-width:60px;position:sticky;left:0;z-index:2;">구분</th>`;
        let staRow = `<td style="position:sticky;left:0;z-index:2;">STA. (m)</td>`;
        let elRow  = `<td style="position:sticky;left:0;z-index:2;">EL. (m)</td>`;
        let lRow   = `<td style="position:sticky;left:0;z-index:2;">L (m)</td>`;
        let delRow = `<td style="position:sticky;left:0;z-index:2;border:none !important;background:transparent !important;outline:none !important;"></td>`;

        vips.forEach((v, idx) => {
            const isBound = (v.id === 'BP' || v.id === 'EP');
            const staDis  = isBound ? (v.id === 'BP' ? '0.0' : epSta.toFixed(1)) : (v.sta || 0).toFixed(1);

            hdr    += `<th style="width:80px;min-width:80px;">${v.id}</th>`;
            // STA: read-only display
            staRow += `<td><input type="number" data-tbl="vip" data-idx="${idx}" data-prop="sta" value="${staDis}" step="1.0" ${isBound ? 'disabled style="opacity:0.4;"' : ''}></td>`;
            elRow  += `<td><input type="number" data-tbl="vip" data-idx="${idx}" data-prop="el" value="${(v.el || 110).toFixed(1)}" step="0.5"></td>`;
            lRow   += `<td><input type="number" data-tbl="vip" data-idx="${idx}" data-prop="L" value="${(v.L || 0).toFixed(0)}" step="5" ${isBound ? 'disabled style="opacity:0.3;"' : ''}></td>`;
            if (isBound) {
                delRow += `<td style="border:1px solid transparent !important;background:transparent !important;outline:none !important;"></td>`;
            } else {
                delRow += `<td style="padding:2px;text-align:center;"><button class="vip-del-btn" data-delidx="${idx}" style="width:100%;height:26px;border:none;background:#ef4444;color:#fff;border-radius:4px;font-size:10px;font-weight:600;cursor:pointer;">삭제</button></td>`;
            }
        });

        const tbl = document.createElement('table');
        tbl.className = 'input-table';
        tbl.style.cssText = 'border-collapse:collapse;table-layout:fixed;width:100%;';
        tbl.innerHTML = `<thead><tr>${hdr}</tr></thead><tbody><tr>${staRow}</tr><tr>${elRow}</tr><tr>${lRow}</tr><tr>${delRow}</tr></tbody>`;
        return tbl;
    };

    let vipScrollWrap = document.createElement('div');
    vipScrollWrap.style.cssText = 'overflow-x:auto;width:100%;border:1px solid var(--border);border-radius:4px;margin-top:4px;';
    let vipTable = buildVIPTable();
    vipScrollWrap.appendChild(vipTable);
    vipCard.appendChild(vipScrollWrap);

    const attachVIPEvents = (tbl) => {
        tbl.querySelectorAll('input').forEach(input => {
            input.addEventListener('input', (e) => {
                const idx  = parseInt(e.target.dataset.idx);
                const prop = e.target.dataset.prop;
                const val  = parseFloat(e.target.value);
                if (isNaN(val)) return;
                s.vips[idx][prop] = val;
                syncSlopeLegacy();
                draw(); syncState();
            });
        });

        tbl.querySelectorAll('.vip-del-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const delIdx = parseInt(e.target.dataset.delidx);
                if (delIdx <= 0 || delIdx >= s.vips.length - 1) return;
                s.vips.splice(delIdx, 1);
                renumberVIPs();
                syncSlopeLegacy();
                renderStep(); draw(); syncState();
            });
        });
    };
    attachVIPEvents(vipTable);

    vipCard.querySelector('#slope-add-vip-btn').addEventListener('click', () => {
        const lastVIP = s.vips[s.vips.length - 2]; // Last before EP
        const epVIP   = s.vips[s.vips.length - 1];
        const epSta   = epVIP.sta || getEPSta();
        const newSta  = ((lastVIP.sta || 0) + epSta) / 2;
        const newEl   = ((lastVIP.el || 110) + (epVIP.el || 110)) / 2;
        const newVIP  = { id: 'VIP_', sta: newSta, el: newEl, L: 0 };
        s.vips.splice(s.vips.length - 1, 0, newVIP);
        renumberVIPs();
        syncSlopeLegacy();
        renderStep(); draw(); syncState();
    });

    inputContainer.appendChild(vipCard);

    // Ensure cachedPath is built on step render
    updateCachedSlopePath();

    // --- Slope Cross-Section (사면 경사) ---
    const geomContainer = document.createElement('div');
    geomContainer.className = 'layer-card glass-panel';
    geomContainer.style.padding = '1.25rem 0.6rem';
    geomContainer.innerHTML = `<h4 style="margin-bottom:16px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px;">사면 경사</h4>`;

    // Create Geometry Table
    const gTable = document.createElement('table');
    gTable.className = 'input-table';
    gTable.innerHTML = `
        <thead>
            <tr>
                <th>구분</th>
                <th>1단</th>
                <th>2단</th>
                <th>3단이상</th>
            </tr>
        </thead>
        <tbody>
            <tr>
                <td>높이 (m)</td>
                <td><input type="number" id="slope-d1" value="${state.slope.stages[0].depth}" step="0.5"></td>
                <td><input type="number" id="slope-d2" value="${state.slope.stages[1].depth}" step="0.5"></td>
                <td><input type="number" id="slope-d3" value="${state.slope.stages[2].depth}" step="0.5"></td>
            </tr>
            <tr>
                <td>경사 (1:n)</td>
                <td><input type="number" id="slope-s1" value="${state.slope.stages[0].slope}" step="0.1"></td>
                <td><input type="number" id="slope-s2" value="${state.slope.stages[1].slope}" step="0.1"></td>
                <td><input type="number" id="slope-s3" value="${state.slope.stages[2].slope}" step="0.1"></td>
            </tr>
            <tr>
                <td>소단폭 (m)</td>
                <td><input type="number" id="slope-b1" value="${state.slope.stages[0].berm}" step="0.5"></td>
                <td><input type="number" id="slope-b2" value="${state.slope.stages[1].berm}" step="0.5"></td>
                <td><input type="number" id="slope-b3" value="${state.slope.stages[2].berm}" step="0.5"></td>
            </tr>
        </tbody>
    `;

    // Add Event Listeners for gTable
    gTable.querySelector('#slope-d1').addEventListener('input', (e) => { state.slope.stages[0].depth = parseFloat(e.target.value); draw(); syncState(); });
    gTable.querySelector('#slope-d2').addEventListener('input', (e) => { state.slope.stages[1].depth = parseFloat(e.target.value); draw(); syncState(); });
    gTable.querySelector('#slope-d3').addEventListener('input', (e) => { state.slope.stages[2].depth = parseFloat(e.target.value); draw(); syncState(); });
    gTable.querySelector('#slope-s1').addEventListener('input', (e) => { state.slope.stages[0].slope = parseFloat(e.target.value); draw(); syncState(); });
    gTable.querySelector('#slope-s2').addEventListener('input', (e) => { state.slope.stages[1].slope = parseFloat(e.target.value); draw(); syncState(); });
    gTable.querySelector('#slope-s3').addEventListener('input', (e) => { state.slope.stages[2].slope = parseFloat(e.target.value); draw(); syncState(); });
    gTable.querySelector('#slope-b1').addEventListener('input', (e) => { state.slope.stages[0].berm = parseFloat(e.target.value); draw(); syncState(); });
    gTable.querySelector('#slope-b2').addEventListener('input', (e) => { state.slope.stages[1].berm = parseFloat(e.target.value); draw(); syncState(); });
    gTable.querySelector('#slope-b3').addEventListener('input', (e) => { state.slope.stages[2].berm = parseFloat(e.target.value); draw(); syncState(); });

    geomContainer.appendChild(gTable);
    inputContainer.appendChild(geomContainer);
}


function renderAlignmentInputs() {
    const container = document.createElement('div');
    container.className = 'layer-card glass-panel';
    container.style.padding = '1.25rem 0.6rem';
    container.style.marginBottom = '1.2rem';

    const pts = state.alignment.points;

    container.innerHTML = `
        <div style="margin-bottom:16px; border-bottom:1px solid var(--border); padding-bottom:12px;">
            <h4 style="color:var(--accent-orange); font-size:1.05rem; font-weight:800; margin:0 0 10px 0;">옹벽 평면선형</h4>
            <div style="display:flex; gap:8px;">
                <button id="reset-alignment-btn" class="premium-btn" style="padding:0 18px; font-size:12.5px; font-weight:500; color:#fff; white-space:nowrap; height:36px; display:flex; align-items:center; border-radius:6px; background:var(--accent-orange); border:none;">초기화</button>
            </div>
        </div>
    `;

    if (pts.length === 0) {
        const helpBox = document.createElement('div');
        helpBox.className = 'help-box';
        helpBox.style.cssText = "background:rgba(208, 92, 38, 0.1); color:var(--accent-orange); font-weight:600; border:1px dashed var(--accent-orange);";
        helpBox.innerHTML = `CAD 모드 활성화: 평면도(오른쪽)를 클릭하여 시작점(BP)을 지정하세요.<br><br>* 클릭: 선형 생성<br>* 우클릭: 종료`;
        container.appendChild(helpBox);
    } else {
        const table = document.createElement('table');
        table.className = 'input-table';
        
        let headerRow = `<th style="position:sticky; left:0; z-index:2;">구분</th>`;
        let xRow = `<td style="position:sticky; left:0; z-index:2;">X좌표 (m)</td>`;
        let yRow = `<td style="position:sticky; left:0; z-index:2;">Y좌표 (m)</td>`;
        let rRow = `<td style="position:sticky; left:0; z-index:2;">반경 (m)</td>`;

        pts.forEach((p, idx) => {
            const isBound = (p.id === 'BP' || p.id === 'EP');
            headerRow += `<th style="min-width:70px;">${p.id}</th>`;
            xRow += `<td><input type="number" data-idx="${idx}" data-prop="x" value="${p.x.toFixed(1)}" step="1.0"></td>`;
            yRow += `<td><input type="number" data-idx="${idx}" data-prop="y" value="${p.y.toFixed(1)}" step="1.0"></td>`;
            rRow += `<td><input type="number" data-idx="${idx}" data-prop="R" value="${p.R.toFixed(0)}" step="5" ${isBound ? 'disabled style="opacity:0.3;"' : ''}></td>`;
        });

        table.innerHTML = `<thead><tr>${headerRow}</tr></thead><tbody><tr>${xRow}</tr><tr>${yRow}</tr><tr>${rRow}</tr></tbody>`;
        table.style.cssText = 'border-collapse: collapse; table-layout: fixed; width: auto; margin-bottom: 0;';

        const scrollWrapper = document.createElement('div');
        scrollWrapper.style.cssText = 'overflow-x: auto; width: 100%; border: 1px solid var(--border); border-radius: 4px; background: #fff; margin-top:10px;';
        scrollWrapper.appendChild(table);
        container.appendChild(scrollWrapper);

        table.querySelectorAll('input').forEach(input => {
            input.addEventListener('input', (e) => {
                const idx = parseInt(e.target.dataset.idx);
                const prop = e.target.dataset.prop;
                state.alignment.points[idx][prop] = parseFloat(e.target.value);
                state.reWall.overrides = {};
                updateCachedWallPath();
                draw();
                syncState(); // Sync on alignment table input
            });
        });
    }

    inputContainer.appendChild(container);



    document.getElementById('reset-alignment-btn').addEventListener('click', () => {
        state.alignment.points = [];
        state.alignment.isPlanning = false;
        state.reWall.overrides = {};
        updateCachedWallPath();
        renderStep(); draw();
        syncState(); // Sync on alignment reset
    });

    updateCachedWallPath();

    setupPlanInteractions(); 
}

function setupPlanInteractions() {
    const planCanvas = document.getElementById('plan-canvas');
    planCanvas.style.cursor = 'crosshair';

    if (!planCanvas.dataset.listener) {
        planCanvas.addEventListener('click', handlePlanClick);
        planCanvas.addEventListener('contextmenu', handlePlanRightClick);
        planCanvas.dataset.listener = "true";
    }
}

function handlePlanClick(e) {
    if (state.currentStep !== 3) return;
    
    const ptSvg = planCanvas.createSVGPoint();
    ptSvg.x = e.clientX;
    ptSvg.y = e.clientY;
    const svgPoint = ptSvg.matrixTransform(planCanvas.getScreenCTM().inverse());

    const svgWidth = 800;
    const svgHeight = 300;
    const padding = 50;
    const unit = Math.min((svgWidth - padding * 2) / state.ground.xLength, (svgHeight - padding * 2) / state.ground.yWidth);

    const offsetX = (svgWidth - state.ground.xLength * unit) / 2;
    const offsetY = (svgHeight - state.ground.yWidth * unit) / 2;

    const xM = (svgPoint.x - offsetX) / unit;
    const yM = (svgPoint.y - offsetY) / unit;

    const pts = state.alignment.points;
    
    if (pts.length > 0 && !state.alignment.isPlanning) {
        // Alignment is already completed (EP set). 
        // User must click 'Reset' to start over.
        return;
    }

    if (!state.alignment.isPlanning) {
        // Start New Planning (BP)
        state.alignment.points = [{ id: 'BP', x: xM, y: yM, R: 0, z: 110 }];
        state.alignment.isPlanning = true;
    } else {
        // Add IP
        pts.push({ id: `IP${pts.length}`, x: xM, y: yM, R: 10, z: 110 });
    }
    state.reWall.overrides = {};
    updateCachedWallPath();
    renderStep();
    draw();
    syncState();
}

function handlePlanRightClick(e) {
    if (state.currentStep !== 3) return;
    e.preventDefault();
    
    const pts = state.alignment.points;
    if (pts.length < 2) return;

    // Last point becomes EP
    pts[pts.length - 1].id = 'EP';
    pts[pts.length - 1].R = 0;
    state.alignment.isPlanning = false;

    updateCachedWallPath();
    renderStep();
    draw();
    syncState();
}

// --- Sectional Planning (Final Phase) ---
function updateSectionalPlanning() {
    const rw = state.reWall;
    const path = getFullWallPath();
    if (path.length < 2) {
        rw.plannedLines = { tow: [], gl: [], btm: [], fnd: [], reviews: [] };
        return;
    }

    const block = rw.blocks[rw.selectedBlockIdx];
    const bW = block.b / 1000; // m
    const bH = block.h / 1000; // m

    // 1. Initial Smooth Sampling
    let totalLen = 0;
    const stations = [{ s: 0, p: path[0] }];
    for (let i = 1; i < path.length; i++) {
        const d = Math.sqrt((path[i].x - path[i-1].x)**2 + (path[i].y - path[i-1].y)**2);
        totalLen += d;
        stations.push({ s: totalLen, p: path[i] });
    }

    const getPointAtS = (s) => {
        const segIdx = stations.findIndex(st => st.s >= s - 0.001);
        if (segIdx <= 0) return path[0];
        const prev = stations[segIdx-1], next = stations[segIdx];
        const r = (s - prev.s) / (next.s - prev.s || 1);
        return { x: prev.p.x + r*(next.p.x-prev.p.x), y: prev.p.y + r*(next.p.y-prev.p.y) };
    };

    const numBlocksFinal = Math.floor(totalLen / bW);
    const wallLen = numBlocksFinal * bW;

    const halfBW = bW / 2;
    const tow_raw = [], gl_raw = [], btm_raw = [];
    let curS = 0;
    while (curS <= wallLen + 0.001) {
        const p = getPointAtS(curS);
        const gZ = getGroundZ(p.x, p.y), tZ = getSlopeZ(p.x, p.y - rw.topLevelOffset);
        tow_raw.push({ s: curS, z: tZ });
        gl_raw.push({ s: curS, z: gZ });
        btm_raw.push({ s: curS, z: gZ - rw.burialDepth });
        if (curS >= wallLen) break;
        curS = Math.min(wallLen, curS + halfBW);
    }

    // 2. Identify Review Indices (Pre-pass for MAX height)
    const reviews = [];
    const epIdx = tow_raw.length - 1;
    reviews.push({ type:'BP', idx: 0, s: 0, label: '시작단면' });
    if (epIdx > 0) reviews.push({ type:'EP', idx: epIdx, s: tow_raw[epIdx].s, label: '종점단면' });

    for (let s = 20; s < wallLen; s += 20) {
        let bestIdx = -1, minD = 1e6;
        tow_raw.forEach((pt, i) => { if(Math.abs(pt.s - s) < minD) { minD = Math.abs(pt.s - s); bestIdx = i; }});
        if (bestIdx > 0 && bestIdx < epIdx && !reviews.find(r => r.idx === bestIdx)) {
            reviews.push({ type:'STA', idx: bestIdx, s: tow_raw[bestIdx].s, label: '' }); // Label empty as requested
        }
    }

    // Preliminary Max Height finding (before stepping) to include as Review Section
    let tempMaxH = -1, tempMaxIdx = -1;
    for (let i = 0; i < tow_raw.length; i++) {
        const h = tow_raw[i].z - btm_raw[i].z;
        if (h > tempMaxH) { tempMaxH = h; tempMaxIdx = i; }
    }
    if (tempMaxIdx !== -1 && !reviews.some(r => r.idx === tempMaxIdx)) {
        reviews.push({ type:'MAX', idx: tempMaxIdx, s: tow_raw[tempMaxIdx].s, label: `최대높이 단면` });
    }

    // --- INTERPOLATE USER OVERRIDES (Step 3 Editable ELs) ---
    if (rw.overrides) {
        // Prepare list of ordered anchor points from reviews
        const revSet = reviews.slice().sort((a, b) => a.idx - b.idx);
        for (let k = 0; k < revSet.length - 1; k++) {
            const startRv = revSet[k];
            const endRv = revSet[k+1];
            
            // Get effective values: either user override or calculated raw value
            const startTowZ = (rw.overrides[startRv.idx] && rw.overrides[startRv.idx].tow !== undefined) ? rw.overrides[startRv.idx].tow : tow_raw[startRv.idx].z;
            const endTowZ = (rw.overrides[endRv.idx] && rw.overrides[endRv.idx].tow !== undefined) ? rw.overrides[endRv.idx].tow : tow_raw[endRv.idx].z;
            
            // Note: btm_raw stores Top of Foundation (Wall Bottom).
            const getBtmVal = (rvIdx) => {
                if (rw.overrides[rvIdx] && rw.overrides[rvIdx].btm !== undefined) {
                    return rw.overrides[rvIdx].btm;
                }
                return btm_raw[rvIdx].z;
            };

            const startBtmZ = getBtmVal(startRv.idx);
            const endBtmZ = getBtmVal(endRv.idx);

            // Interpolate values linearly over the section
            for (let i = startRv.idx; i <= endRv.idx; i++) {
                const ratio = (endRv.idx === startRv.idx) ? 0 : (i - startRv.idx) / (endRv.idx - startRv.idx);
                tow_raw[i].z = startTowZ + ratio * (endTowZ - startTowZ);
                btm_raw[i].z = startBtmZ + ratio * (endBtmZ - startBtmZ);
            }
        }
    }
    // -----------

    // 3. Step 4: Wall Bottom Planning (Interval-Based Level Planning)
    const plannedBtm = new Array(btm_raw.length);
    const revIndices = [...new Set(reviews.map(r => r.idx))].sort((a, b) => a - b);
    
    // Helper to find absolute minimum EL_bottom in an index range (Ensures strict burial depth)
    const getMinTarget = (fromIdx, toIdx) => {
        let mZ = 1e6;
        for (let i = fromIdx; i < Math.min(toIdx, btm_raw.length); i++) {
            if (btm_raw[i].z < mZ) mZ = btm_raw[i].z;
        }
        return mZ;
    };

    let minZGlobal = 1e6, minIdxGlobal = 0;
    btm_raw.forEach((p, i) => { if (p.z < minZGlobal) { minZGlobal = p.z; minIdxGlobal = i; }});

    // Find interval containing the global minimum point
    let k0 = 0;
    while(k0 < revIndices.length - 1 && revIndices[k0 + 1] <= minIdxGlobal) k0++;

    const startIdx0 = revIndices[k0], endIdx0 = (k0 < revIndices.length - 1) ? revIndices[k0 + 1] : btm_raw.length;
    // Initial level for the anchor interval must be <= its minimum target
    let lvlAnchor = getMinTarget(startIdx0, endIdx0);
    for (let i = startIdx0; i < endIdx0; i++) plannedBtm[i] = lvlAnchor;

    // Forward propagation from anchor
    let lvlF = lvlAnchor;
    for (let k = k0 + 1; k < revIndices.length; k++) {
        const idx = revIndices[k];
        const nextIdx = (k < revIndices.length - 1) ? revIndices[k + 1] : btm_raw.length;
        const targetMin = getMinTarget(idx, nextIdx);
        
        // ΔEL = EL_bottom_min - lvlF
        const diff = targetMin - lvlF;
        
        if (diff >= bH) {
            // Can step up safely
            lvlF += Math.floor(diff / bH) * bH;
        } else if (diff < 0) {
            // MUST step down to satisfy burial depth
            lvlF -= Math.ceil(Math.abs(diff) / bH) * bH;
        }
        
        for (let i = idx; i < nextIdx; i++) plannedBtm[i] = lvlF;
    }

    // Backward propagation from anchor
    let lvlB = lvlAnchor;
    for (let k = k0 - 1; k >= 0; k--) {
        const idx = revIndices[k];
        const nextIdx = revIndices[k + 1];
        const targetMin = getMinTarget(idx, nextIdx);
        
        const diff = targetMin - lvlB;
        if (diff >= bH) {
            lvlB += Math.floor(diff / bH) * bH;
        } else if (diff < 0) {
            lvlB -= Math.ceil(Math.abs(diff) / bH) * bH;
        }
        
        for (let i = idx; i < nextIdx; i++) plannedBtm[i] = lvlB;
    }

    // Edge case: Handle points before first review
    if (revIndices[0] > 0) {
        const firstSegLvl = plannedBtm[revIndices[0]];
        for (let i = 0; i < revIndices[0]; i++) plannedBtm[i] = firstSegLvl;
    }

    // Final Clamping Safety Pass: Ensure no point exceeds btm_raw (Strict Burial Depth)
    for (let i = 0; i < plannedBtm.length; i++) {
        if (plannedBtm[i] > btm_raw[i].z + 0.001) {
            plannedBtm[i] = btm_raw[i].z; // Fallback clamping
        }
    }

    // 4. Step 5: Wall Top Planning (Multiples of bH, checking block width)
    const plannedTop = new Array(tow_raw.length);
    for (let i = 0; i < tow_raw.length; i++) {
        const baseBtm = plannedBtm[i];
        let reqH = tow_raw[i].z - baseBtm;
        if (i < tow_raw.length - 1) {
            reqH = Math.max(reqH, tow_raw[i+1].z - baseBtm);
        }
        const numCourses = Math.ceil(reqH / bH);
        plannedTop[i] = baseBtm + numCourses * bH;
    }

    // 5. Finalize Results
    const tow = [], btm = [], fnd = [], gl = [], targetTow = [], targetBtm = [], targetFnd = [], slopeIntersect = [], slopeStart = [];
    let finalMaxH = 0;
    for (let i = 0; i < tow_raw.length; i++) {
        const s = tow_raw[i].s;
        const p = getPointAtS(s);
        const data = { s, x: p.x, y: p.y };
        tow.push({ ...data, z: plannedTop[i] });
        btm.push({ ...data, z: plannedBtm[i] });
        fnd.push({ ...data, z: plannedBtm[i] - rw.foundationHeight });
        gl.push({ ...data, z: gl_raw[i].z });
        targetTow.push({ ...data, z: tow_raw[i].z });
        targetBtm.push({ ...data, z: btm_raw[i].z });
        targetFnd.push({ ...data, z: btm_raw[i].z - rw.foundationHeight });
        slopeIntersect.push({ ...data, z: getSlopeZ(p.x, p.y) });
        
        // Plateau Edge (Slope Start) elevation at this X - use getSlopeAt for multi-IP support
        const { z: alignZ } = getSlopeAt(p.x);
        slopeStart.push({ ...data, z: alignZ });

        finalMaxH = Math.max(finalMaxH, plannedTop[i] - plannedBtm[i]);
    }
    rw.plannedLines = { tow, gl, btm, fnd, targetTow, targetBtm, targetFnd, slopeIntersect, slopeStart, reviews, maxHeight: finalMaxH };
    updateReinforcementPlanning(); // Auto-calculate grids
}

function updateReinforcementPlanning() {
    const rw = state.reWall;
    const lines = rw.plannedLines;
    if (!lines || !lines.tow) return;

    const bH = rw.blocks[rw.selectedBlockIdx].h / 1000;
    
    // Helper: calculate grid elevations for a given height H
    const calcElevations = (H) => {
        const tol = 0.005; // 5mm tolerance for uniqueness
        const totalH = Math.round(H / bH) * bH;
        if (totalH < 0.75 - tol) return []; // Too low
        
        // Rules: Btm 0.25, Top 0.5, Mid 0.75
        let elevs = [0.25];
        const topZ = totalH - 0.5;

        // Add middle layers from 0.25 upwards in 0.75 increments
        let curr = 0.25;
        while (curr + 0.75 < topZ - tol) {
            curr += 0.75;
            elevs.push(curr);
        }

        // Always add Top layer if it's at least one block height above current
        if (topZ > curr + bH - tol) {
            elevs.push(topZ);
        }

        // Final sanitation: unique values within tolerance
        return elevs.filter((v, i) => elevs.findIndex(x => Math.abs(x - v) < tol) === i).sort((a, b) => a - b);
    };

    // Calculate per interval based on BP, 20m increments, MAX section, and EP
    const revIndices = [...new Set(lines.reviews.map(rv => rv.idx))].sort((a, b) => a - b);
    const reinforcements = [];

    for (let k = 0; k < revIndices.length - 1; k++) {
        const idx1 = revIndices[k], idx2 = revIndices[k+1];
        
        // Step 7/8 Core Logic: Use the higher of the TWO boundary sections
        const hStart = lines.tow[idx1].z - lines.btm[idx1].z;
        const hEnd = lines.tow[idx2].z - lines.btm[idx2].z;
        const maxH = Math.max(hStart, hEnd);

        const elevs = calcElevations(maxH);
        const L = maxH * 0.7;

        const intervalGrids = elevs.map(elev => {
            const h = maxH - elev; 
            let type = "6t";
            if (h >= 1.0 && h < 2.5) type = "8t";
            else if (h >= 2.5 && h < 4.0) type = "10t";
            else if (h >= 4.0) type = "15t";
            return { zRel: elev, L, type };
        });

        const extraTopGrids = [];
        const baseZ_iv = lines.btm[idx1].z;
        
        let startSeg = -1;
        for (let i = idx1; i <= idx2; i++) {
            // Find the highest standard grid that is actually visible at this station i
            let highestVisibleZRel = -1;
            intervalGrids.forEach(g => {
                const absGridZ = baseZ_iv + g.zRel;
                // Standard drawing logic uses tow[i].z > absGridZ + 0.01
                if (lines.tow[i].z > absGridZ + 0.01) {
                    if (g.zRel > highestVisibleZRel) highestVisibleZRel = g.zRel;
                }
            });

            const currentH = lines.tow[i].z - lines.btm[i].z;
            const refZ = highestVisibleZRel === -1 ? lines.btm[i].z : (baseZ_iv + highestVisibleZRel);
            const gap = lines.tow[i].z - refZ;
            
            // Rule: Gap from TOW to highest visible geogrid (or foundation) must be <= 0.5m
            if (gap > 0.5 + 0.001) {
                if (startSeg === -1) startSeg = i;
            } else {
                if (startSeg !== -1) {
                    extraTopGrids.push({ startIdx: startSeg, endIdx: i - 1 });
                    startSeg = -1;
                }
            }
        }
        if (startSeg !== -1) extraTopGrids.push({ startIdx: startSeg, endIdx: idx2 });

        // Step 6 Highlight: Store which boundary was the reference (highest)
        const refIdx = hStart >= hEnd ? idx1 : idx2;

        reinforcements.push({
            startIdx: idx1,
            endIdx: idx2,
            maxH,
            refIdx, // Reference Section Index
            grids: intervalGrids,
            extraTopGrids: extraTopGrids // Stores segments needing an extra layer at tow[i].z - bH
        });
    }

    rw.reinforcements = reinforcements;
}

function renderREWallInputs() {
    const container = document.createElement('div');
    container.className = 'layer-card glass-panel';
    container.style.padding = '1.25rem 0.6rem';
    container.style.marginBottom = '1.2rem';

    const rw = state.reWall;

    container.innerHTML = `
        <h4 style="margin-bottom:16px; color:var(--accent-orange); font-size:1.05rem; font-weight:800; border-bottom:1px solid var(--border); padding-bottom:8px;">보강토 단면 입력</h4>
        
        <div class="input-group">
            <label style="font-weight:600; color:var(--text-main); font-size:0.85rem; margin-bottom:6px; display:block;">보강블록 종류 (W x H x D)</label>
            <select id="block-select" style="width:100%; padding:8px; background:white; color:black; border-radius:4px; border:1px solid var(--border); font-size:0.9rem; font-weight:500;">
                ${rw.blocks.map((b, i) => `<option value="${i}" ${i === rw.selectedBlockIdx ? 'selected' : ''}>${b.name} mm</option>`).join('')}
            </select>
        </div>

        <div class="input-group">
            <label style="font-weight:600; color:var(--text-main); font-size:0.85rem; margin-bottom:6px; display:block;">옹벽상단 Level Offset</label>
            <div style="display:flex; align-items:center; background:white; border:1px solid var(--border); border-radius:4px; overflow:hidden;">
                <input type="number" id="top-level-offset" value="${rw.topLevelOffset}" step="0.1" style="flex:1; border:none; padding:8px; font-size:0.9rem; font-weight:600; color:#000;">
                <span style="padding:0 12px; font-size:11px; color:#666; background:#f8fafc; height:100%; display:flex; align-items:center; border-left:1px solid var(--border);">m</span>
            </div>
        </div>

        <div class="input-group">
            <label style="font-weight:600; color:var(--text-main); font-size:0.85rem; margin-bottom:6px; display:block;">옹벽 전면 경사</label>
            <div style="display:flex; align-items:center; background:white; border:1px solid var(--border); border-radius:4px; overflow:hidden;">
                <input type="number" id="front-slope" value="${rw.frontSlope}" step="0.1" style="flex:1; border:none; padding:8px; font-size:0.9rem; font-weight:600; color:#000;">
                <span style="padding:0 12px; font-size:11px; color:#666; background:#f8fafc; height:100%; display:flex; align-items:center; border-left:1px solid var(--border);">%</span>
            </div>
        </div>

        <div class="input-group">
            <label style="font-weight:600; color:var(--text-main); font-size:0.85rem; margin-bottom:6px; display:block;">벽체 근입깊이 (D)</label>
            <div style="display:flex; align-items:center; background:white; border:1px solid var(--border); border-radius:4px; overflow:hidden;">
                <input type="number" id="burial-depth" value="${rw.burialDepth}" step="0.1" style="flex:1; border:none; padding:8px; font-size:0.9rem; font-weight:600; color:#000;">
                <span style="padding:0 12px; font-size:11px; color:#666; background:#f8fafc; height:100%; display:flex; align-items:center; border-left:1px solid var(--border);">m</span>
            </div>
        </div>

        <div class="input-group">
            <label style="font-weight:600; color:var(--text-main); font-size:0.85rem; margin-bottom:6px; display:block;">기초콘크리트 높이 (H)</label>
            <div style="display:flex; align-items:center; background:white; border:1px solid var(--border); border-radius:4px; overflow:hidden;">
                <input type="number" id="foundation-height" value="${rw.foundationHeight}" step="0.1" style="flex:1; border:none; padding:8px; font-size:0.9rem; font-weight:600; color:#000;">
                <span style="padding:0 12px; font-size:11px; color:#666; background:#f8fafc; height:100%; display:flex; align-items:center; border-left:1px solid var(--border);">m</span>
            </div>
        </div>

        <div class="input-group" style="margin-bottom:0;">
            <label style="font-weight:600; color:var(--text-main); font-size:0.85rem; margin-bottom:6px; display:block;">기초콘크리트 깊이 (W)</label>
            <div style="display:flex; align-items:center; background:white; border:1px solid var(--border); border-radius:4px; overflow:hidden;">
                <input type="number" id="foundation-depth" value="${rw.foundationDepth}" step="0.1" style="flex:1; border:none; padding:8px; font-size:0.9rem; font-weight:600; color:#000;">
                <span style="padding:0 12px; font-size:11px; color:#666; background:#f8fafc; height:100%; display:flex; align-items:center; border-left:1px solid var(--border);">m</span>
            </div>
        </div>
    `;

    inputContainer.appendChild(container);

    // Event Listeners
    container.querySelector('#block-select').addEventListener('change', (e) => {
        rw.selectedBlockIdx = parseInt(e.target.value);
        updateSectionalPlanning();
        draw();
    });

    container.querySelector('#top-level-offset').addEventListener('input', (e) => {
        rw.topLevelOffset = parseFloat(e.target.value) || 0;
        updateSectionalPlanning();
        draw();
    });

    container.querySelector('#front-slope').addEventListener('input', (e) => {
        rw.frontSlope = parseFloat(e.target.value) || 0;
        updateSectionalPlanning();
        draw();
    });

    container.querySelector('#burial-depth').addEventListener('input', (e) => {
        rw.burialDepth = parseFloat(e.target.value) || 0;
        updateSectionalPlanning();
        draw();
    });

    container.querySelector('#foundation-height').addEventListener('input', (e) => {
        rw.foundationHeight = parseFloat(e.target.value) || 0;
        updateSectionalPlanning();
        draw();
    });

    container.querySelector('#foundation-depth').addEventListener('input', (e) => {
        rw.foundationDepth = parseFloat(e.target.value) || 0;
        updateSectionalPlanning();
        draw();
    });

    // Initial Plan Calculation
    updateSectionalPlanning();
}


// --- Visualization (SVG Drawing) ---

function draw() {
    // Top-level View Setup (Plan/Profile Labels)
    const pLbl = document.getElementById('plan-label');
    const prLbl = document.getElementById('profile-label');
    const sidebar = document.querySelector('.sidebar-inputs');
    const contentGrid = document.querySelector('.content-grid');

    if (state.currentStep === 6) {
        // Special Layout for Step 6: Top -> Development, Bottom -> Cross Section Detail
        if (pLbl) pLbl.textContent = "보강토 옹벽 전개도 (Wall Development Profile)";
        if (prLbl) prLbl.textContent = ""; // Hidden as requested
        
        // Force high-contrast background for Step 6 technical views
        planCanvas.parentElement.style.background = "#ffffff";
        profileCanvas.parentElement.style.background = "#ffffff";
        planCanvas.parentElement.style.borderRadius = "8px";
        profileCanvas.parentElement.style.borderRadius = "8px";

        // Keep sidebar visible in Step 6 to allow section selection and report export
        if (sidebar) sidebar.style.display = 'flex';
        if (contentGrid) contentGrid.style.gridTemplateColumns = 'var(--sidebar-w) 1fr';

        drawWallDevelopment(planCanvas, 800, 300, 60);
        
        // Correct order: (targetCanvas, sourceData, isCompact)
        drawWallSection(profileCanvas, state.reWall.selectedSectionIdx, true);
    } else {
        // Reset Styles for Steps 1-4
        if (pLbl) pLbl.textContent = "평면도 (Plan View)";
        if (prLbl) prLbl.textContent = "종단면도 (Profile View)";
        
        planCanvas.parentElement.style.background = "";
        profileCanvas.parentElement.style.background = "";

        // Hide Grid Edit Panel if coming back from Step 6
        const gridEditPanel = document.getElementById('grid-edit-panel');
        if (gridEditPanel) gridEditPanel.style.display = 'none';

        if (sidebar) sidebar.style.display = 'flex';
        if (contentGrid) contentGrid.style.gridTemplateColumns = 'var(--sidebar-w) 1fr';
        
        // Step 3+ Special: Ensure White Background for Profile only as it contains critical verification/planning data
        if (state.currentStep >= 3 && profileCanvas.parentElement) {
            profileCanvas.parentElement.style.background = "#ffffff";
            profileCanvas.parentElement.style.borderRadius = "8px";
        }

        drawPlan();
        drawProfile();
    }
    if (window.updateTerrain3D) window.updateTerrain3D();
}


// Fast redraw for 2D views only (Instant feedback)
function fastDraw() {
    updateSummaryBar();
    drawPlan();
    drawProfile();
}

function updateSummaryBar() {
    if (!sumLen) return;

    // 1. Calculate Length
    const length = state.alignment.endX - state.alignment.startX;
    sumLen.textContent = `${length.toFixed(1)}m`;

    // 2. Calculate Max Height (Approx at x=50, wall line y=41)
    const gZ = getGroundZ(50, 41);
    const wallZ = state.alignment.plannedZ;
    const height = Math.max(0, wallZ - gZ);
    sumHeight.textContent = `${height.toFixed(1)}m`;

    // 3. Status logic
    if (state.currentStep >= 3) {
        sumStatus.textContent = "STABLE";
        sumStatus.style.color = "#10b981"; // Success Green
    } else {
        sumStatus.textContent = "PLANNING";
        sumStatus.style.color = "var(--accent-orange)";
    }
}

function drawPlan() {
    planCanvas.innerHTML = '';
    const width = 800;
    const height = 300;
    const padding = 50;

    // 1. Calculate a single unit (px/m) for 1:1 aspect ratio
    const availableX = width - padding * 2;
    const availableY = height - padding * 2;

    const xUnit = availableX / state.ground.xLength;
    const yUnit = availableY / state.ground.yWidth;

    // Choose the smaller unit to fit everything while maintaining aspect ratio
    const unit = Math.min(xUnit, yUnit);

    // Calculate offsets to center the site
    const offsetX = (width - state.ground.xLength * unit) / 2;
    const offsetY = (height - state.ground.yWidth * unit) / 2;

    // 2. Draw Site boundary (Base)
    const siteRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    siteRect.setAttribute("x", offsetX);
    siteRect.setAttribute("y", offsetY);
    siteRect.setAttribute("width", state.ground.xLength * unit);
    siteRect.setAttribute("height", state.ground.yWidth * unit);
    siteRect.setAttribute("fill", "rgba(16, 185, 129, 0.05)");
    siteRect.setAttribute("stroke", "rgba(255,255,255,0.1)");
    planCanvas.appendChild(siteRect);

    // 3. Add X-Station Grids & Labels
    for (let x = 0; x <= state.ground.xLength; x += 20) {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        const pxX = offsetX + x * unit;
        line.setAttribute("x1", pxX);
        line.setAttribute("y1", offsetY - 5);
        line.setAttribute("x2", pxX);
        line.setAttribute("y2", offsetY + state.ground.yWidth * unit + 5);
        line.setAttribute("stroke", "rgba(255,255,255,0.1)");
        planCanvas.appendChild(line);

        const lbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        lbl.setAttribute("x", pxX);
        lbl.setAttribute("y", offsetY - 10);
        lbl.setAttribute("fill", "#666");
        lbl.setAttribute("font-size", "7px");
        lbl.setAttribute("text-anchor", "middle");
        lbl.textContent = (state.ground.baseX + x).toFixed(0);
        planCanvas.appendChild(lbl);
    }

    // 3b. Add Y-Station Grids & Labels
    for (let y = 0; y <= state.ground.yWidth; y += 10) {
        const pxY = offsetY + y * unit;
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        line.setAttribute("x1", offsetX - 5);
        line.setAttribute("y1", pxY);
        line.setAttribute("x2", offsetX + state.ground.xLength * unit + 5);
        line.setAttribute("y2", pxY);
        line.setAttribute("stroke", "rgba(255,255,255,0.1)");
        planCanvas.appendChild(line);

        const lbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        lbl.setAttribute("x", offsetX - 10);
        lbl.setAttribute("y", pxY + 3);
        lbl.setAttribute("fill", "#666");
        lbl.setAttribute("font-size", "7px");
        lbl.setAttribute("text-anchor", "end");
        lbl.textContent = (state.ground.baseY + y).toFixed(0);
        planCanvas.appendChild(lbl);
    }

    // --- Global Coordinate Marker (Step 1 Special) ---
    if (state.currentStep === 1) {
        const drawCornerLabel = (px, py, text, anchor) => {
            // 1. Draw Point Marker
            const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
            circle.setAttribute("cx", px);
            circle.setAttribute("cy", py + (py < offsetY ? 20 : -20)); // Adjust to match siteRect corners correctly
            
            // Correction: Actually use exact corner coords for circles
            const actualY = (py < offsetY) ? offsetY : offsetY + state.ground.yWidth * unit;
            circle.setAttribute("cx", px);
            circle.setAttribute("cy", actualY);
            circle.setAttribute("r", "4");
            circle.setAttribute("fill", "var(--accent-orange)");
            circle.setAttribute("stroke", "#ffffff");
            circle.setAttribute("stroke-width", "2px");
            planCanvas.appendChild(circle);

            // 2. Draw Text Label
            const txt = document.createElementNS("http://www.w3.org/2000/svg", "text");
            txt.setAttribute("x", px);
            txt.setAttribute("y", py);
            txt.setAttribute("fill", "var(--accent-orange)");
            txt.setAttribute("font-size", "10px");
            txt.setAttribute("font-weight", "900");
            txt.setAttribute("text-anchor", anchor);
            txt.setAttribute("stroke", "#ffffff");
            txt.setAttribute("stroke-width", "3px");
            txt.setAttribute("paint-order", "stroke");
            txt.textContent = text;
            planCanvas.appendChild(txt);
        };

        const g = state.ground;
        // Base Point (Top-Left)
        drawCornerLabel(offsetX, offsetY - 25, `기준점(BP): X=${g.baseX.toFixed(4)}, Y=${g.baseY.toFixed(4)}`, "start");
        // Diagonal Point (Bottom-Right)
        drawCornerLabel(offsetX + g.xLength * unit, offsetY + g.yWidth * unit + 25, `대각점(DP): X=${g.diagX.toFixed(4)}, Y=${g.diagY.toFixed(4)}`, "end");
    }

    // 3c. Interactive Guide Overlay (Step 3 Only - Initial State)
    if (state.currentStep === 3 && state.alignment.points.length === 0) {
        const guideGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
        
        const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        rect.setAttribute("x", width / 2 - 80);
        rect.setAttribute("y", height / 2 - 20);
        rect.setAttribute("width", "160");
        rect.setAttribute("height", "40");
        rect.setAttribute("fill", "rgba(15, 23, 42, 0.9)"); // Darker for better contrast
        rect.setAttribute("rx", "20");
        guideGroup.appendChild(rect);

        const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
        text.setAttribute("x", width / 2);
        text.setAttribute("y", height / 2 + 5);
        text.setAttribute("fill", "#ffffff"); // Pure white confirmed
        text.setAttribute("font-size", "14.5px");
        text.setAttribute("font-weight", "800"); // Slightly bolder
        text.setAttribute("text-anchor", "middle");
        text.textContent = "클릭 : 선형 생성";
        guideGroup.appendChild(text);

        planCanvas.appendChild(guideGroup);
    }

    // 4. Step II Overlay: Slope Alignment & Footprint
    if (state.currentStep >= 2) {
        const unit = Math.min((width - padding * 2) / state.ground.xLength, (height - padding * 2) / state.ground.yWidth);
        const offsetX = (width - state.ground.xLength * unit) / 2;
        const offsetY = (height - state.ground.yWidth * unit) / 2;

        // 4a. Draw Shaded Footprint (Embankment Area)
        let footprintPath = "";
        const stations = [];
        
        // Adaptive Sampling: Include regular intervals + exact wall vertices for a sharp "knife-cut" look
        const xCoords = [];
        for (let x = 0; x <= state.ground.xLength; x += 2) xCoords.push(x);
        
        if (state.currentStep >= 3) {
            const wallPath = getFullWallPath();
            wallPath.forEach(p => {
                if (p.x >= 0 && p.x <= state.ground.xLength) xCoords.push(p.x);
            });
        }
        // Add exact slope IP coordinates for sharp corners in hatches
        state.slope.points.forEach(p => {
            if (p.x >= 0 && p.x <= state.ground.xLength) xCoords.push(p.x);
        });
        
        // Sort and unique
        const uniqueX = [...new Set(xCoords)].sort((a,b) => a - b);

        for (const x of uniqueX) {
            // FIX: Use getSlopeAt to support multi-IP alignment for shading boundaries
            const { y: alignY } = getSlopeAt(x);
            const daylightY = getDaylightY(x);
            stations.push({ x, alignY, daylightY });
        }

        // Build Polygon: All alignY points then all daylightY points in reverse
        let d = `M ${offsetX + stations[0].x * unit} ${offsetY + stations[0].alignY * unit}`;
        for (let i = 1; i < stations.length; i++) {
            d += ` L ${offsetX + stations[i].x * unit} ${offsetY + stations[i].alignY * unit}`;
        }
        for (let i = stations.length - 1; i >= 0; i--) {
            d += ` L ${offsetX + stations[i].x * unit} ${offsetY + stations[i].daylightY * unit}`;
        }
        d += " Z";

        const fillArea = document.createElementNS("http://www.w3.org/2000/svg", "path");
        fillArea.setAttribute("d", d);
        fillArea.setAttribute("fill", "rgba(208, 92, 38, 0.45)"); // More intense contrast for Slope
        fillArea.setAttribute("stroke", "none");
        planCanvas.appendChild(fillArea);

        // 4b. Draw Level Area (Left of Alignment)
        let levelD = `M ${offsetX} ${offsetY} L ${offsetX + state.ground.xLength * unit} ${offsetY}`;
        for (let i = stations.length - 1; i >= 0; i--) {
            const x = stations[i].x;
            const wall = (state.currentStep >= 3) ? getWallAt(x) : null;
            const endY = wall ? Math.min(stations[i].alignY, wall.y) : stations[i].alignY;
            levelD += ` L ${offsetX + x * unit} ${offsetY + endY * unit}`;
        }
        levelD += " Z";
        const levelArea = document.createElementNS("http://www.w3.org/2000/svg", "path");
        levelArea.setAttribute("d", levelD);
        levelArea.setAttribute("fill", "rgba(208, 92, 38, 0.25)"); // 30% more intense than original for Level area 
        levelArea.setAttribute("stroke", "none");
        planCanvas.appendChild(levelArea);

        // 4c. Draw Slope Alignment Polyline (IP-based multi-point)
        const spts = state.slope.points;
        if (spts && spts.length >= 2) {
            // Draw slope alignment using cachedPath (with R curves) for smooth rendering
            const slopeCached = state.slope.cachedPath && state.slope.cachedPath.length >= 2 ? state.slope.cachedPath : spts;
            let slopeAlignD = `M ${offsetX + slopeCached[0].x * unit} ${offsetY + slopeCached[0].y * unit}`;
            for (let i = 1; i < slopeCached.length; i++) {
                slopeAlignD += ` L ${offsetX + slopeCached[i].x * unit} ${offsetY + slopeCached[i].y * unit}`;
            }
            const slopeAlignLine = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            slopeAlignLine.setAttribute('d', slopeAlignD);
            slopeAlignLine.setAttribute('stroke', '#f43f5e');
            slopeAlignLine.setAttribute('stroke-width', '2');
            slopeAlignLine.setAttribute('stroke-dasharray', '4,2');
            slopeAlignLine.setAttribute('fill', 'none');
            planCanvas.appendChild(slopeAlignLine);

            // Draw IP node markers & labels (from raw points, not cached)
            spts.forEach(p => {
                const spx = offsetX + p.x * unit;
                const spy = offsetY + p.y * unit;
                const sc = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
                sc.setAttribute('cx', spx); sc.setAttribute('cy', spy);
                sc.setAttribute('r', p.id === 'BP' || p.id === 'EP' ? '4' : '3');
                sc.setAttribute('fill', p.id === 'BP' || p.id === 'EP' ? '#f43f5e' : 'white');
                sc.setAttribute('stroke', '#f43f5e'); sc.setAttribute('stroke-width', '1.5');
                planCanvas.appendChild(sc);

                const sl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
                sl.setAttribute('x', spx + (p.id === 'EP' ? -8 : 8)); 
                sl.setAttribute('y', spy - 8);
                sl.setAttribute('fill', '#f43f5e'); 
                sl.setAttribute('font-size', '11');
                sl.setAttribute('font-weight', '700');
                if (p.id === 'EP') sl.setAttribute('text-anchor', 'end');
                sl.textContent = p.id;
                planCanvas.appendChild(sl);
            });
        } else {
            // Legacy single line fallback
            const startX = offsetX + state.slope.startX * unit;
            const startY = offsetY + state.slope.startY * unit;
            const endX   = offsetX + state.slope.endX * unit;
            const endY   = offsetY + state.slope.endY * unit;
            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            line.setAttribute('x1', startX); line.setAttribute('y1', startY);
            line.setAttribute('x2', endX); line.setAttribute('y2', endY);
            line.setAttribute('stroke', '#f43f5e');
            line.setAttribute('stroke-width', '2');
            line.setAttribute('stroke-dasharray', '4,2');
            planCanvas.appendChild(line);
        }
        // Keep startX/startY for label (use first point)
        const startX = offsetX + (spts && spts.length > 0 ? spts[0].x : state.slope.startX) * unit;
        const startY = offsetY + (spts && spts.length > 0 ? spts[0].y : state.slope.startY) * unit;

        // 4c. Draw Wall Alignment Line (Step 3+)
        if (state.currentStep >= 3) {
            const path = getFullWallPath();
            if (path.length > 1) {
                let wallD = `M ${offsetX + path[0].x * unit} ${offsetY + path[0].y * unit}`;
                for (let i = 1; i < path.length; i++) {
                    const p = path[i];
                    wallD += ` L ${offsetX + p.x * unit} ${offsetY + p.y * unit}`;
                }

                const wallLine = document.createElementNS("http://www.w3.org/2000/svg", "path");
                wallLine.setAttribute("d", wallD);
                wallLine.setAttribute("stroke", "#ef4444"); // Signal Red
                wallLine.setAttribute("stroke-width", "2");
                wallLine.setAttribute("fill", "none");
                wallLine.setAttribute("stroke-linejoin", "round");
                planCanvas.appendChild(wallLine);

                // Original design Nodes (IPs) & Labels
                state.alignment.points.forEach(p => {
                    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
                    const px = offsetX + p.x * unit;
                    const py = offsetY + p.y * unit;
                    c.setAttribute("cx", px);
                    c.setAttribute("cy", py);
                    c.setAttribute("r", "2.5");
                    c.setAttribute("fill", p.id === 'BP' || p.id === 'EP' ? "#ef4444" : "white");
                    c.setAttribute("stroke", "#ef4444");
                    c.setAttribute("stroke-width", "1");
                    planCanvas.appendChild(c);

                    const lbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
                    lbl.setAttribute("x", px + 8);
                    lbl.setAttribute("y", py - 8);
                    lbl.setAttribute("fill", "#ef4444");
                    lbl.setAttribute("font-size", "8.8");
                    lbl.setAttribute("font-weight", "700");
                    lbl.style.paintOrder = "stroke";
                    lbl.style.stroke = "white";
                    lbl.style.strokeWidth = "3px";
                    lbl.textContent = p.id;
                    planCanvas.appendChild(lbl);
                });

                // --- NEW: Draw RE Blocks & Geogrids (Step 4+) ---
                if (state.currentStep >= 4 && state.reWall.plannedLines && state.reWall.plannedLines.tow) {
                    const rw = state.reWall;
                    const tow = rw.plannedLines.tow;
                    const block = rw.blocks[rw.selectedBlockIdx];
                    const bD = block.d / 1000; // block depth in meters

                    // Draw each block segment
                    for (let i = 0; i < tow.length - 2; i += 2) {
                        const p1 = tow[i];
                        const p2 = tow[i + 2];

                        const dx = p2.x - p1.x;
                        const dy = p2.y - p1.y;
                        const L_seg = Math.sqrt(dx * dx + dy * dy);
                        if (L_seg < 0.001) continue;

                        const nx = dy / L_seg;
                        const ny = -dx / L_seg;

                        // --- 1. Draw Geogrids (Step 5+) ---
                        if (state.currentStep >= 5 && rw.reinforcements) {
                            // Find the reinforcement section for this segment
                            const iv = rw.reinforcements.find(sec => i >= sec.startIdx && i < sec.endIdx);
                            if (iv && iv.grids && iv.grids.length > 0) {
                                const gridL = iv.grids[0].L; // Total length from wall face

                                // Geogrid corners: from back of block (bD) to full length (gridL)
                                const g1 = { x: p1.x + nx * bD, y: p1.y + ny * bD };
                                const g2 = { x: p2.x + nx * bD, y: p2.y + ny * bD };
                                const g3 = { x: p2.x + nx * gridL, y: p2.y + ny * gridL };
                                const g4 = { x: p1.x + nx * gridL, y: p1.y + ny * gridL };

                                const gPts = [g1, g2, g3, g4].map(p => 
                                    `${offsetX + p.x * unit},${offsetY + p.y * unit}`
                                ).join(' ');

                                const gColor = state.currentStep >= 5 ? "#2563eb" : "#ef4444";
                                const gFill = state.currentStep >= 5 ? "rgba(37, 99, 235, 0.08)" : "rgba(239, 68, 68, 0.08)";
                                const gPoly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
                                gPoly.setAttribute("points", gPts);
                                gPoly.setAttribute("fill", gFill);
                                gPoly.setAttribute("stroke", gColor);
                                gPoly.setAttribute("stroke-width", "0.4");
                                gPoly.setAttribute("stroke-dasharray", "3,2");
                                planCanvas.appendChild(gPoly);
                            }
                        }

                        // --- 2. Draw RE Block ---
                        const c1 = { x: p1.x, y: p1.y };
                        const c2 = { x: p2.x, y: p2.y };
                        const c3 = { x: p2.x + nx * bD, y: p2.y + ny * bD };
                        const c4 = { x: p1.x + nx * bD, y: p1.y + ny * bD };

                        const ptsStr = [c1, c2, c3, c4].map(p => 
                            `${offsetX + p.x * unit},${offsetY + p.y * unit}`
                        ).join(' ');

                        const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
                        poly.setAttribute("points", ptsStr);
                        poly.setAttribute("fill", "#e2e8f0");
                        poly.setAttribute("stroke", "#475569");
                        poly.setAttribute("stroke-width", "0.5");
                        planCanvas.appendChild(poly);
                    }
                }
            }
        }

        // 4c. Draw Daylight Line (Toe of slope)
        let daylightD = `M ${offsetX + stations[0].x * unit} ${offsetY + stations[0].daylightY * unit}`;
        for (let i = 1; i < stations.length; i++) {
            daylightD += ` L ${offsetX + stations[i].x * unit} ${offsetY + stations[i].daylightY * unit}`;
        }
        const daylightLine = document.createElementNS("http://www.w3.org/2000/svg", "path");
        daylightLine.setAttribute("d", daylightD);
        daylightLine.setAttribute("stroke", "rgba(31, 82, 75, 0.4)");
        daylightLine.setAttribute("stroke-width", "1");
        daylightLine.setAttribute("fill", "none");
        planCanvas.appendChild(daylightLine);

        // 4d. Draw Berm Lines (소단)
        const s = state.slope;
        if (s.stages.length > 0) {
            const bermPaths = s.stages.map(() => ({ startD: "", endD: "" }));

            for (let i = 0; i < stations.length; i++) {
                const x = stations[i].x;
                const alignY = stations[i].alignY;
                const daylightY = stations[i].daylightY;
                const prefix = i === 0 ? "M" : "L";

                let cumulativeY = alignY;
                s.stages.forEach((stage, sIdx) => {
                    const stageH = stage.depth * stage.slope;
                    const bStartY = cumulativeY + stageH;
                    const bEndY = bStartY + stage.berm;

                    // Clipping logic: only draw if it hasn't daylighted yet
                    const finalBStartY = Math.min(daylightY, bStartY);
                    const finalBEndY = Math.min(daylightY, bEndY);

                    bermPaths[sIdx].startD += ` ${prefix} ${offsetX + x * unit} ${offsetY + finalBStartY * unit}`;
                    bermPaths[sIdx].endD += ` ${prefix} ${offsetX + x * unit} ${offsetY + finalBEndY * unit}`;

                    cumulativeY += stageH + stage.berm;
                });
            }

            // Render all collected berm paths
            bermPaths.forEach(bp => {
                [bp.startD, bp.endD].forEach(d => {
                    if (!d) return;
                    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
                    line.setAttribute("d", d);
                    line.setAttribute("stroke", "rgba(31, 82, 75, 0.3)");
                    line.setAttribute("stroke-width", "1");
                    line.setAttribute("stroke-dasharray", "2,2");
                    line.setAttribute("fill", "none");
                    planCanvas.appendChild(line);
                });
            });
        }

        // const lbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        // lbl.setAttribute("x", startX + 5);
        // lbl.setAttribute("y", startY - 10);
        // lbl.setAttribute("fill", "#1F524B");
        // lbl.setAttribute("font-size", "8");
        // lbl.textContent = `비탈면 시작점 (EL.${state.slope.startZ} ~ ${state.slope.endZ})`;
        // planCanvas.appendChild(lbl);
    }

}

function drawProfile() {
    profileCanvas.innerHTML = '';
    const width = 800;
    const height = 300;
    const padding = 60;

    // Use Longitudinal Profile for Step 1 & 2 to show the fill volume over time
    if (state.currentStep <= 2) {
        drawLongitudinalProfile(profileCanvas, width, height, padding);
    } else {
        // Step 3+: Show Wall Development
        drawWallDevelopment(profileCanvas, width, height, padding);
    }
}

function drawLongitudinalProfile(canvas, width, height, padding) {
    const xUnit = (width - padding * 2) / state.ground.xLength;
    const zUnit = state.visuals.zScale;
    const profileX = padding;
    const profileY = height - 50; // Shift down to provide more room at the top

    // 1. Draw Original Ground (Always)
    const startZ = state.ground.zStart;
    const endZ = state.ground.zEnd;

    const groundStartY = profileY - (startZ - 90) * zUnit;
    const groundEndY = profileY - (endZ - 90) * zUnit;

    const groundPath = `M ${profileX} ${groundStartY} L ${profileX + state.ground.xLength * xUnit} ${groundEndY} L ${profileX + state.ground.xLength * xUnit} ${height} L ${profileX} ${height} Z`;
    const groundArea = document.createElementNS("http://www.w3.org/2000/svg", "path");
    groundArea.setAttribute("d", groundPath);
    groundArea.setAttribute("fill", "rgba(31, 82, 75, 0.1)");
    canvas.appendChild(groundArea);

    const profileGroundPath = `M ${profileX} ${groundStartY} L ${profileX + state.ground.xLength * xUnit} ${groundEndY}`;
    const surfaceLine = document.createElementNS("http://www.w3.org/2000/svg", "path");
    surfaceLine.setAttribute("d", profileGroundPath);
    surfaceLine.setAttribute("stroke", "#1F524B");
    surfaceLine.setAttribute("stroke-width", "2");
    surfaceLine.setAttribute("fill", "none");
    canvas.appendChild(surfaceLine);

    // 2. Draw Fill Area & Slope Line (Only for Phase 2+)
    if (state.currentStep >= 2) {
        let fillPoints = [];
        const step = 2;
        for (let x = 0; x <= state.ground.xLength; x += step) {
            // Use getSlopeAt for multi-IP support
            const { y: alignY, z: slopeZ } = getSlopeAt(x);
            const groundZ = getGroundZ(x, alignY); // Profile along the alignment
            fillPoints.push({ x: profileX + x * xUnit, yG: profileY - (groundZ - 90) * zUnit, yS: profileY - (slopeZ - 90) * zUnit });
        }

        // Fill polygon (ground line forward, then slope line backward)
        let fillD = `M ${fillPoints[0].x} ${fillPoints[0].yG}`;
        for (let p of fillPoints) fillD += ` L ${p.x} ${p.yG}`;
        for (let i = fillPoints.length - 1; i >= 0; i--) fillD += ` L ${fillPoints[i].x} ${fillPoints[i].yS}`;
        fillD += ' Z';
        const fillArea = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        fillArea.setAttribute('d', fillD);
        fillArea.setAttribute('fill', 'rgba(208, 92, 38, 0.45)');
        canvas.appendChild(fillArea);

        // Slope polyline — sample across all x positions using getSlopeAt (VIP-driven z)
        const xSampleStep = Math.max(0.5, state.ground.xLength / 200);
        let slopeD = '';
        for (let x = 0; x <= state.ground.xLength; x += xSampleStep) {
            const { z: sz } = getSlopeAt(x);
            const sx = profileX + x * xUnit;
            const sy = profileY - (sz - 90) * zUnit;
            slopeD += (slopeD === '' ? `M ${sx} ${sy}` : ` L ${sx} ${sy}`);
        }
        // Final point at exact EP
        const { z: epZ } = getSlopeAt(state.ground.xLength);
        slopeD += ` L ${profileX + state.ground.xLength * xUnit} ${profileY - (epZ - 90) * zUnit}`;

        const slopeLine = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        slopeLine.setAttribute('d', slopeD);
        slopeLine.setAttribute('stroke', '#f43f5e');
        slopeLine.setAttribute('stroke-width', '2');
        slopeLine.setAttribute('stroke-dasharray', '4,2');
        slopeLine.setAttribute('fill', 'none');
        canvas.appendChild(slopeLine);

        // Draw VIP markers from state.slope.vips (BP, VIPn, EP)
        const totalLen = getSlopeLength();
        const vips = (state.slope.vips || []).map(v => ({
            ...v,
            sta: (v.sta === null || v.id === 'EP') ? totalLen : (v.sta || 0)
        }));

        // Convert STA → approx x (find x where getSlopeSta(x) ≈ sta)
        // Simple approach: iterate x, accumulate length
        let staAcc = 0;
        const path2 = state.slope.cachedPath && state.slope.cachedPath.length >= 2 ? state.slope.cachedPath : state.slope.points;
        const staToX = (targetSta) => {
            if (targetSta <= 0) return path2[0].x;
            let acc = 0;
            for (let i = 0; i < path2.length - 1; i++) {
                const p1 = path2[i], p2 = path2[i+1];
                const seg = Math.sqrt((p2.x-p1.x)**2 + (p2.y-p1.y)**2);
                if (acc + seg >= targetSta) {
                    const ratio = (targetSta - acc) / seg;
                    return p1.x + ratio * (p2.x - p1.x);
                }
                acc += seg;
            }
            return path2[path2.length - 1].x;
        };

        vips.forEach((v) => {
            const vx = staToX(v.sta);
            const vz = getSlopeZProfile(v.sta);
            const sx = profileX + vx * xUnit;
            const sy = profileY - (vz - 90) * zUnit;
            const isBound = (v.id === 'BP' || v.id === 'EP');

            if (isBound) {
                const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
                circle.setAttribute('cx', sx); circle.setAttribute('cy', sy);
                circle.setAttribute('r', '4');
                circle.setAttribute('fill', '#f43f5e');
                circle.setAttribute('stroke', '#f43f5e'); circle.setAttribute('stroke-width', '1.5');
                canvas.appendChild(circle);
            } else {
                // VIP: draw a small diamond
                const d = 5;
                const diamond = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
                diamond.setAttribute('points', `${sx},${sy-d} ${sx+d},${sy} ${sx},${sy+d} ${sx-d},${sy}`);
                diamond.setAttribute('fill', 'white');
                diamond.setAttribute('stroke', '#f43f5e'); diamond.setAttribute('stroke-width', '1.5');
                canvas.appendChild(diamond);
            }

            const lbl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
            lbl.setAttribute('x', sx + (v.id === 'EP' ? -8 : 8));
            lbl.setAttribute('y', sy - 8);
            lbl.setAttribute('fill', '#f43f5e');
            lbl.setAttribute('font-size', '11');
            lbl.setAttribute('font-weight', '700');
            if (v.id === 'EP') lbl.setAttribute('text-anchor', 'end');
            lbl.textContent = v.id;
            canvas.appendChild(lbl);
        });
    }

    // 3. Labels
    const labelStart = document.createElementNS("http://www.w3.org/2000/svg", "text");
    labelStart.setAttribute("x", profileX - 45);
    labelStart.setAttribute("y", groundStartY + 5);
    labelStart.setAttribute("fill", "#1F524B");
    labelStart.setAttribute("font-size", "8");
    labelStart.textContent = `EL.${startZ}m`;
    canvas.appendChild(labelStart);

    const labelEnd = document.createElementNS("http://www.w3.org/2000/svg", "text");
    labelEnd.setAttribute("x", profileX + state.ground.xLength * xUnit + 10);
    labelEnd.setAttribute("y", groundEndY + 5);
    labelEnd.setAttribute("fill", "#1F524B");
    labelEnd.setAttribute("font-size", "8");
    labelEnd.textContent = `EL.${endZ}m`;
    canvas.appendChild(labelEnd);
}

function drawWallDevelopment(canvas, width, height, padding) {
    if (!canvas) return;
    canvas.innerHTML = '';
    const rw = state.reWall;
    const lines = rw.plannedLines;
    
    // Fallback to Step 3 behavior if no planned lines exist
    if (!lines || !lines.tow || lines.tow.length < 2) {
        const path = getFullWallPath();
        if (path.length < 2) return;
        // ... (Basic drawing logic for Step 3 if needed, but we'll aim to use updateSectionalPlanning for both)
        updateSectionalPlanning(); 
    }

    const { tow, gl, btm, fnd, targetTow, targetBtm, targetFnd, slopeIntersect, reviews } = rw.plannedLines;
    if (tow.length < 2) return;

    // Data-Integrity Guard: Ensure reinforcements exist if we are in Step 5+
    if (state.currentStep >= 5 && (!rw.reinforcements || rw.reinforcements.length === 0)) {
        updateReinforcementPlanning(); 
    }

    const totalLen = tow[tow.length - 1].s;
    
    // 1. Calculate Elevation Range for Scaling
    let minZ = Infinity, maxZ = -Infinity;
    tow.forEach((p, i) => {
        minZ = Math.min(minZ, p.z, gl[i].z, btm[i].z, fnd[i].z, targetTow[i].z, slopeIntersect[i].z);
        maxZ = Math.max(maxZ, p.z, gl[i].z, btm[i].z, fnd[i].z, targetTow[i].z, slopeIntersect[i].z);
    });

    const zRange = maxZ - minZ;
    const baseZ = minZ - 2; 
    const zScale = state.visuals.zScale;
    const profileY = height - 40;
    const profileX = padding;
    const sUnit = (width - padding * 2) / totalLen;

    const block = rw.blocks[rw.selectedBlockIdx];
    const bH = block.h / 1000, bW = block.b / 1000;

    // --- Helpers Defined Upfront (Fixes ReferenceErrors) ---
    const getPath = (pts) => {
        if (!pts || pts.length === 0) return "";
        let d = `M ${profileX + pts[0].s * sUnit} ${profileY - (pts[0].z - baseZ) * zScale}`;
        for (let i = 1; i < pts.length; i++) {
            const px_curr = profileX + pts[i].s * sUnit;
            const py_prev = profileY - (pts[i-1].z - baseZ) * zScale;
            const py_curr = profileY - (pts[i].z - baseZ) * zScale;
            d += ` L ${px_curr} ${py_prev} L ${px_curr} ${py_curr}`;
        }
        return d;
    };

    const btmPathRev = (pts) => {
        let d = "";
        for (let i = pts.length - 1; i >= 0; i--) {
            const px_curr = profileX + pts[i].s * sUnit;
            const py_curr = profileY - (pts[i].z - baseZ) * zScale;
            const px_prev = (i > 0) ? profileX + pts[i-1].s * sUnit : px_curr;
            d += ` L ${px_curr} ${py_curr} L ${px_prev} ${py_curr}`;
        }
        return d;
    };

    const sectionColors = ["#2563eb", "#10b981", "#ef4444", "#8b5cf6", "#f59e0b", "#06b6d4"];
    const getSectColor = (idx) => {
        if (state.currentStep !== 6) return null;
        const sIdx = (reviews || []).findIndex(r => r.idx === idx);
        return sIdx !== -1 ? sectionColors[sIdx % sectionColors.length] : null;
    };

    const drawLine = (pts, color, width, dash = "") => {
        const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
        p.setAttribute("d", getPath(pts));
        p.setAttribute("stroke", color);
        p.setAttribute("stroke-width", width);
        p.setAttribute("fill", "none");
        if (dash) p.setAttribute("stroke-dasharray", dash);
        canvas.appendChild(p);
    };

    const getSmoothPath = (pts) => {
        if (!pts || pts.length === 0) return "";
        let d = `M ${profileX + pts[0].s * sUnit} ${profileY - (pts[0].z - baseZ) * zScale}`;
        for (let i = 1; i < pts.length; i++) {
            d += ` L ${profileX + pts[i].s * sUnit} ${profileY - (pts[i].z - baseZ) * zScale}`;
        }
        return d;
    };

    // g. Ground Hatch (Fill below GL)
    let gHatchD = `M ${profileX} ${profileY}`;
    gl.forEach((p, i) => {
        const px = profileX + p.s * sUnit;
        const py = profileY - (p.z - baseZ) * zScale;
        gHatchD += ` L ${px} ${py}`;
    });
    gHatchD += ` L ${profileX + totalLen * sUnit} ${profileY} Z`;
    const gHatch = document.createElementNS("http://www.w3.org/2000/svg", "path");
    gHatch.setAttribute("d", gHatchD);
    gHatch.setAttribute("fill", "rgba(16, 185, 129, 0.05)");
    canvas.appendChild(gHatch);

    // a. Wall Face Fill (TOW to BTM) - Only Step 4+
    if (state.currentStep >= 4) {
        let faceD = getPath(tow);
        faceD += btmPathRev(btm);
        faceD += " Z";
        const face = document.createElementNS("http://www.w3.org/2000/svg", "path");
        face.setAttribute("d", faceD);
        face.setAttribute("fill", "rgba(239, 68, 68, 0.08)");
        canvas.appendChild(face);
    }

    // b. Foundation Concrete Fill (BTM to FND) - Only Step 4+
    if (state.currentStep >= 4) {
        let fndFillD = getPath(btm);
        fndFillD += btmPathRev(fnd);
        fndFillD += " Z";
        const fndFill = document.createElementNS("http://www.w3.org/2000/svg", "path");
        fndFill.setAttribute("d", fndFillD);
        fndFill.setAttribute("fill", "rgba(100, 116, 139, 0.2)");
        canvas.appendChild(fndFill);
    }

    // c. Block Grid Overlay (Detailed Staggered Grid) - Only Step 4+
    if (state.currentStep >= 4) {
        for (let i = 0; i < btm.length; i++) {
            const s = btm[i].s;
            const px = profileX + btm[i].s * sUnit;
            const pyT = profileY - (tow[i].z - baseZ) * zScale;
            const numCourses = Math.round((tow[i].z - btm[i].z) / bH);

            for (let c = 0; c < numCourses; c++) {
                const courseZ = btm[i].z + c * bH;
                const nextCourseZ = btm[i].z + (c + 1) * bH;
                const nextCourseY = profileY - (nextCourseZ - baseZ) * zScale;

                // 1. Horizontal course lines
                if (i < btm.length - 1) {
                    const nextPx = profileX + btm[i+1].s * sUnit;
                    const hLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
                    hLine.setAttribute("x1", px); hLine.setAttribute("y1", nextCourseY);
                    hLine.setAttribute("x2", nextPx); hLine.setAttribute("y2", nextCourseY);
                    hLine.setAttribute("stroke", "rgba(0,0,0,0.2)");
                    hLine.setAttribute("stroke-width", "0.5");
                    canvas.appendChild(hLine);
                }

                // 2. Vertical joint lines (STAGGERED)
                let drawJoint = false;
                const offset = (c % 2 === 0) ? 0 : bW / 2;
                const distFromStart = btm[i].s - 0;
                if (Math.abs((distFromStart - offset) % bW) < 0.01) drawJoint = true;
                if (i === 0 || i === btm.length - 1) drawJoint = true;

                if (drawJoint) {
                    const courseY = profileY - (courseZ - baseZ) * zScale;
                    const vLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
                    vLine.setAttribute("x1", px); vLine.setAttribute("y1", courseY);
                    vLine.setAttribute("x2", px); vLine.setAttribute("y2", nextCourseY);
                    vLine.setAttribute("stroke", "rgba(0,0,0,0.35)");
                    vLine.setAttribute("stroke-width", "0.5");
                    canvas.appendChild(vLine);
                }
            }
        }
    }

    // d. Reinforcements (Geogrids) - Only Step 5+
    if (state.currentStep >= 5 && rw.reinforcements) {
        rw.reinforcements.forEach(iv => {
            const startS = tow[iv.startIdx].s;
            const endS = tow[iv.endIdx].s;
            const x1 = profileX + startS * sUnit;
            const x2 = profileX + endS * sUnit;
            
            iv.grids.forEach(grid => {
                const baseZ_iv = btm[iv.startIdx].z;
                const gz = baseZ_iv + grid.zRel;
                const gy = profileY - (gz - baseZ) * zScale;
                
                // Draw only where wall exists at this height
                for (let i = iv.startIdx; i < iv.endIdx; i++) {
                    if (tow[i].z > gz + 0.01 && tow[i+1].z > gz + 0.01) {
                        const segX1 = profileX + tow[i].s * sUnit;
                        const segX2 = profileX + tow[i+1].s * sUnit;
                        const gLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
                        const gColor = getSectColor(iv.refIdx) || (state.currentStep >= 5 ? "#2563eb" : "#ef4444");
                        gLine.setAttribute("x1", segX1); gLine.setAttribute("y1", gy);
                        gLine.setAttribute("x2", segX2); gLine.setAttribute("y2", gy);
                        gLine.setAttribute("stroke", gColor);
                        gLine.setAttribute("stroke-width", "1.8"); // Thickened for Step 5 focus
                        gLine.setAttribute("stroke-dasharray", "4,2");
                        gLine.setAttribute("opacity", "0.9"); // Increased prominence
                        canvas.appendChild(gLine);
                    }
                }
            });

            // --- 2. Extra Top Grids (0.5m Rule) ---
            if (iv.extraTopGrids) {
                iv.extraTopGrids.forEach(seg => {
                    for (let j = seg.startIdx; j <= seg.endIdx; j++) {
                        if (j >= tow.length - 1) continue;
                        
                        // Elevation: One block height below current Top of Wall
                        const gz = tow[j].z - bH;
                        const gy = profileY - (gz - baseZ) * zScale;
                        
                        const segX1 = profileX + tow[j].s * sUnit;
                        const segX2 = profileX + tow[j+1].s * sUnit;
                        const gLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
                        const gColor = getSectColor(iv.refIdx) || (state.currentStep >= 5 ? "#2563eb" : "#ef4444");
                        gLine.setAttribute("x1", segX1); gLine.setAttribute("y1", gy);
                        gLine.setAttribute("x2", segX2); gLine.setAttribute("y2", gy);
                        gLine.setAttribute("stroke", gColor);
                        gLine.setAttribute("stroke-width", "1.8");
                        gLine.setAttribute("stroke-dasharray", "4,2");
                        gLine.setAttribute("opacity", "0.9"); 
                        canvas.appendChild(gLine);
                    }
                });
            }
        });
    }

    // e. Draw Main Lines
    // Slope Intersection (Point 1) - Intersection of wall face and slope
    if (state.currentStep < 4) {
        const siLine = document.createElementNS("http://www.w3.org/2000/svg", "path");
        siLine.setAttribute("d", getSmoothPath(slopeIntersect));
        siLine.setAttribute("stroke", "#f59e0b"); // Orange/Amber
        siLine.setAttribute("stroke-width", "2");
        siLine.setAttribute("stroke-dasharray", "4,2");
        siLine.setAttribute("fill", "none");
        siLine.setAttribute("opacity", "0.9");
        canvas.appendChild(siLine);

        // Label: 선형과 비탈면이 만나는 점 (Intersection point)
        if (slopeIntersect && slopeIntersect.length > 0) {
            const lp = slopeIntersect[0];
            const siText = document.createElementNS("http://www.w3.org/2000/svg", "text");
            siText.setAttribute("x", profileX - 10);
            siText.setAttribute("y", profileY - (lp.z - baseZ) * zScale + 5);
            siText.setAttribute("fill", "#f59e0b");
            siText.setAttribute("font-size", "10");
            siText.setAttribute("font-weight", "800");
            siText.setAttribute("text-anchor", "end");
            siText.style.paintOrder = "stroke";
            siText.style.stroke = "white";
            siText.style.strokeWidth = "3px";
            siText.textContent = "선형과 비탈면이 만나는 점";
            canvas.appendChild(siText);

            // Add small markers at start and end
            [slopeIntersect[0], slopeIntersect[slopeIntersect.length-1]].forEach(p => {
                const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
                dot.setAttribute("cx", profileX + p.s * sUnit);
                dot.setAttribute("cy", profileY - (p.z - baseZ) * zScale);
                dot.setAttribute("r", "3");
                dot.setAttribute("fill", "#f59e0b");
                dot.setAttribute("stroke", "white");
                dot.setAttribute("stroke-width", "1");
                canvas.appendChild(dot);
            });
        }
    }

    // Slope Start (Plateau Edge) - Top of Embankment
    const ssLine = document.createElementNS("http://www.w3.org/2000/svg", "path");
    ssLine.setAttribute("d", getSmoothPath(state.reWall.plannedLines.slopeStart));
    ssLine.setAttribute("stroke", "#ef4444"); // Red (Modified from Blue)
    ssLine.setAttribute("stroke-width", "1.1");
    ssLine.setAttribute("stroke-dasharray", "5,2");
    ssLine.setAttribute("fill", "none");
    ssLine.setAttribute("opacity", "0.6");
    canvas.appendChild(ssLine);

    // Label: 비탈면 시작점
    if (state.reWall.plannedLines.slopeStart && state.reWall.plannedLines.slopeStart.length > 0) {
        const lp = state.reWall.plannedLines.slopeStart[0];
        const ssText = document.createElementNS("http://www.w3.org/2000/svg", "text");
        ssText.setAttribute("x", profileX - 10);
        ssText.setAttribute("y", profileY - (lp.z - baseZ) * zScale);
        ssText.setAttribute("fill", "#ef4444");
        ssText.setAttribute("font-size", "10");
        ssText.setAttribute("font-weight", "800");
        ssText.setAttribute("text-anchor", "end");
        ssText.style.paintOrder = "stroke";
        ssText.style.stroke = "white";
        ssText.style.strokeWidth = "3px";
        ssText.textContent = "비탈면 시작점";
        canvas.appendChild(ssText);
    }

    drawLine(gl, "#1F524B", "2.5"); // Ground Line (Dark Green & Thickened for visibility)
    
    // Ground Line Label (Moved to Center per user request)
    if (gl && gl.length > 0 && state.currentStep < 4) {
        const midIdx = Math.floor(gl.length / 2);
        const lp = gl[midIdx];
        const gText = document.createElementNS("http://www.w3.org/2000/svg", "text");
        gText.setAttribute("x", profileX + (totalLen / 2) * sUnit);
        gText.setAttribute("y", profileY - (lp.z - baseZ) * zScale - 8);
        gText.setAttribute("fill", "#1F524B");
        gText.setAttribute("font-size", "10");
        gText.setAttribute("font-weight", "800");
        gText.setAttribute("text-anchor", "middle");
        gText.style.paintOrder = "stroke";
        gText.style.stroke = "white";
        gText.style.strokeWidth = "3px";
        gText.textContent = "지반선";
        canvas.appendChild(gText);
    }

    if (state.currentStep <= 4) {
        // Step 3: Draw Smooth Design Intent (Target Lines)
        const tFndPath = getSmoothPath(targetFnd);
        const tBtmPath = getSmoothPath(targetBtm);
        const tTowPath = getSmoothPath(targetTow);
        
        const fLine = document.createElementNS("http://www.w3.org/2000/svg", "path");
        fLine.setAttribute("d", tFndPath);
        fLine.setAttribute("stroke", "#666666"); // Lighter for foundation
        fLine.setAttribute("stroke-width", "0.6");
        fLine.setAttribute("fill", "none");
        canvas.appendChild(fLine);

        const bLine = document.createElementNS("http://www.w3.org/2000/svg", "path");
        bLine.setAttribute("d", tBtmPath);
        bLine.setAttribute("stroke", "#000000"); // Solid black for Wall Bottom
        bLine.setAttribute("stroke-width", "1.0");
        bLine.setAttribute("fill", "none");
        canvas.appendChild(bLine);

        const twLine = document.createElementNS("http://www.w3.org/2000/svg", "path");
        twLine.setAttribute("d", tTowPath);
        twLine.setAttribute("stroke", "#ef4444");
        twLine.setAttribute("stroke-width", "1.2");
        twLine.setAttribute("fill", "none");
        canvas.appendChild(twLine);

        // Labels for Smooth Lines (Step 3 Legend at Start)
        const ptTow = targetTow[0]; 
        const ptBtm = targetBtm[0];
        const ptFnd = targetFnd[0];

        const towLbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        towLbl.setAttribute("x", profileX - 10);
        towLbl.setAttribute("y", profileY - (ptTow.z - baseZ) * zScale);
        towLbl.setAttribute("fill", "#ef4444");
        towLbl.setAttribute("font-size", "10");
        towLbl.setAttribute("font-weight", "800");
        towLbl.setAttribute("text-anchor", "end");
        towLbl.style.paintOrder = "stroke";
        towLbl.style.stroke = "white";
        towLbl.style.strokeWidth = "3px";
        towLbl.textContent = "벽체상단 선";
        canvas.appendChild(towLbl);

        const btmLbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        btmLbl.setAttribute("x", profileX - 10);
        btmLbl.setAttribute("y", profileY - (ptBtm.z - baseZ) * zScale);
        btmLbl.setAttribute("fill", "#000000");
        btmLbl.setAttribute("font-size", "10");
        btmLbl.setAttribute("font-weight", "800");
        btmLbl.setAttribute("text-anchor", "end");
        btmLbl.style.paintOrder = "stroke";
        btmLbl.style.stroke = "white";
        btmLbl.style.strokeWidth = "3px";
        btmLbl.textContent = "벽체하단 선";
        canvas.appendChild(btmLbl);

        if (state.currentStep < 4) {
            const fndLbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
            fndLbl.setAttribute("x", profileX - 10);
            fndLbl.setAttribute("y", profileY - (ptFnd.z - baseZ) * zScale + 10);
            fndLbl.setAttribute("fill", "#666666");
            fndLbl.setAttribute("font-size", "10");
            fndLbl.setAttribute("font-weight", "800");
            fndLbl.setAttribute("text-anchor", "end");
            fndLbl.style.paintOrder = "stroke";
            fndLbl.style.stroke = "white";
            fndLbl.style.strokeWidth = "3px";
            fndLbl.textContent = "기초콘크리트 하단선";
            canvas.appendChild(fndLbl);
        }
    }
    
    if (state.currentStep >= 4) {
        // Step 4+: Draw Stepped Construction Lines (Discretized vs Blocks)
        drawLine(fnd, "#000000", "0.8"); // Foundation Concrete Line
        drawLine(tow, "#ef4444", "1.2"); // Top of Wall Line
        drawLine(btm, "#475569", "1.0"); // Wall Bottom (Block Base)

        // Labels for Stepped Lines
        const midIdx = Math.floor(tow.length * 0.75);
        const ptTow = tow[midIdx];
        const ptFnd = fnd[midIdx];

        const towLbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        towLbl.setAttribute("x", profileX + ptTow.s * sUnit);
        towLbl.setAttribute("y", profileY - (ptTow.z - baseZ) * zScale - 8);
        towLbl.setAttribute("fill", "#ef4444");
        towLbl.setAttribute("font-size", "10");
        towLbl.setAttribute("font-weight", "800");
        towLbl.style.paintOrder = "stroke";
        towLbl.style.stroke = "white";
        towLbl.style.strokeWidth = "3px";
        towLbl.textContent = "벽체상단 계획선";
        canvas.appendChild(towLbl);

        const fndLbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        fndLbl.setAttribute("x", profileX + ptFnd.s * sUnit);
        fndLbl.setAttribute("y", profileY - (ptFnd.z - baseZ) * zScale + 14);
        fndLbl.setAttribute("fill", "#475569");
        fndLbl.setAttribute("font-size", "10");
        fndLbl.setAttribute("font-weight", "800");
        fndLbl.style.paintOrder = "stroke";
        fndLbl.style.stroke = "white";
        fndLbl.style.strokeWidth = "3px";
        fndLbl.textContent = "벽체하단 계획선";
        canvas.appendChild(fndLbl);
    }

    // --- Dimension Lines (Longitudinal) ---
    const dimColor = (state.currentStep === 6) ? "#000000" : "#f59e0b";

    // 1. Total Length Dimension (Step 6 only)
    if (state.currentStep === 6) {
        const xStart = profileX;
        const xEnd = profileX + totalLen * sUnit;
        const yPosTotal = 25; // Lowered from 15

        const totalLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
        totalLine.setAttribute("x1", xStart); totalLine.setAttribute("y1", yPosTotal);
        totalLine.setAttribute("x2", xEnd); totalLine.setAttribute("y2", yPosTotal);
        totalLine.setAttribute("stroke", dimColor);
        totalLine.setAttribute("stroke-width", "1"); // Changed to 1
        canvas.appendChild(totalLine);

        [xStart, xEnd].forEach(tx => {
            const tick = document.createElementNS("http://www.w3.org/2000/svg", "line");
            tick.setAttribute("x1", tx); tick.setAttribute("y1", yPosTotal - 6);
            tick.setAttribute("x2", tx); tick.setAttribute("y2", yPosTotal + 6);
            tick.setAttribute("stroke", dimColor);
            tick.setAttribute("stroke-width", "1"); // Changed to 1
            canvas.appendChild(tick);
        });

        const totalLbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
        totalLbl.setAttribute("x", profileX + (totalLen / 2) * sUnit);
        totalLbl.setAttribute("y", yPosTotal - 8);
        totalLbl.setAttribute("fill", dimColor);
        totalLbl.setAttribute("font-size", "9.5"); // Changed to 9.5 to match interval
        totalLbl.setAttribute("font-weight", "700"); // Changed to 700
        totalLbl.setAttribute("text-anchor", "middle");
        totalLbl.textContent = `총 연장 L = ${totalLen.toFixed(1)}m`;
        canvas.appendChild(totalLbl);
    }

    // 2. Interval Dimensions
    if (state.currentStep >= 5 && rw.reinforcements) {
        rw.reinforcements.forEach((iv, i) => {
            const dist = (tow[iv.endIdx].s - tow[iv.startIdx].s);
            const xStart = profileX + tow[iv.startIdx].s * sUnit;
            const xEnd = profileX + tow[iv.endIdx].s * sUnit;
            const xMid = (xStart + xEnd) / 2;
            const yPos = 55; // Lowered from 38

            // 1. Horizontal DIM Line
            const dLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
            dLine.setAttribute("x1", xStart + 2); dLine.setAttribute("y1", yPos);
            dLine.setAttribute("x2", xEnd - 2); dLine.setAttribute("y2", yPos);
            dLine.setAttribute("stroke", dimColor);
            dLine.setAttribute("stroke-width", "1");
            canvas.appendChild(dLine);

            // 2. Terminal Ticks
            [xStart, xEnd].forEach(tx => {
                const tick = document.createElementNS("http://www.w3.org/2000/svg", "line");
                tick.setAttribute("x1", tx); tick.setAttribute("y1", yPos - 4);
                tick.setAttribute("x2", tx); tick.setAttribute("y2", yPos + 4);
                tick.setAttribute("stroke", dimColor);
                tick.setAttribute("stroke-width", "1");
                canvas.appendChild(tick);
            });

            // 3. Interval Labels (Split Top/Bottom)
            const sLblTop = document.createElementNS("http://www.w3.org/2000/svg", "text");
            sLblTop.setAttribute("x", xMid);
            sLblTop.setAttribute("y", yPos - 6);
            sLblTop.setAttribute("fill", dimColor);
            sLblTop.setAttribute("font-size", "9.5");
            sLblTop.setAttribute("font-weight", "700");
            sLblTop.setAttribute("text-anchor", "middle");
            sLblTop.textContent = `${dist.toFixed(1)}m`;
            canvas.appendChild(sLblTop);

            const sLblBtm = document.createElementNS("http://www.w3.org/2000/svg", "text");
            sLblBtm.setAttribute("x", xMid);
            sLblBtm.setAttribute("y", yPos + 12);
            sLblBtm.setAttribute("fill", dimColor);
            sLblBtm.setAttribute("font-size", "8.5");
            sLblBtm.setAttribute("font-weight", "500");
            sLblBtm.setAttribute("text-anchor", "middle");
            sLblBtm.textContent = `(제 ${i+1} 구간)`;
            canvas.appendChild(sLblBtm);
        });
    }

    // 3. Review Sections & Labels - Step 3+
    if (state.currentStep >= 3) {
        reviews.forEach(rv => {
            // Hide 'MAX' highlight specifically in Step 3 as requested previously
            if (state.currentStep === 3 && rv.type === 'MAX') return;

            const isApplied = (state.currentStep === 6 && rw.reinforcements) ? rw.reinforcements.some(iv => iv.refIdx === rv.idx) : false;
            const isSelected = (state.currentStep === 6 && rw.selectedSectionIdx === rv.idx);
            const isHighlighted = (rv.type === 'MAX' || isApplied || isSelected);
            const mainColor = isSelected ? "var(--accent-orange)" : (getSectColor(rv.idx) || (isHighlighted ? "#f59e0b" : "#666"));

            const pt = tow[rv.idx];
            const ssPt = rw.plannedLines.slopeStart[rv.idx]; // Get the corresponding Slope Start elevation
            const px = profileX + pt.s * sUnit;
            const pyT = profileY - (pt.z - baseZ) * zScale;
            // Calculate top position based on Slope Start elevation + 15px padding
            const pySS = ssPt ? (profileY - (ssPt.z - baseZ) * zScale - 15) : (pyT - 15);

            // Vertical Line
            const vLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
            vLine.setAttribute("x1", px); vLine.setAttribute("y1", pySS);
            vLine.setAttribute("x2", px); vLine.setAttribute("y2", profileY + 20);
            vLine.setAttribute("stroke", mainColor);
            vLine.setAttribute("stroke-width", isSelected ? "3.5" : (isHighlighted ? "2.5" : "1.0"));
            vLine.setAttribute("stroke-dasharray", (isSelected || isHighlighted) ? "" : "4,2");
            if (isSelected) {
                vLine.setAttribute("filter", "drop-shadow(0 0 2px rgba(208, 92, 38, 0.5))");
            }
            canvas.appendChild(vLine);

            // Label
            const lbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
            lbl.setAttribute("x", px);
            lbl.setAttribute("y", pyT - 20);
            lbl.setAttribute("fill", mainColor);
            lbl.setAttribute("font-size", "10");
            lbl.setAttribute("text-anchor", "middle");
            lbl.setAttribute("font-weight", "700");
            lbl.textContent = rv.label;
            canvas.appendChild(lbl);

            // Station Label at Bottom
            const staRemainder = (rv.s % 1000).toFixed(1).padStart(5, '0');
            const staLbl = document.createElementNS("http://www.w3.org/2000/svg", "text");
            staLbl.setAttribute("x", px);
            staLbl.setAttribute("y", profileY + 25);
            staLbl.setAttribute("fill", "#666");
            staLbl.setAttribute("font-size", "8.5");
            staLbl.setAttribute("text-anchor", "middle");
            staLbl.textContent = `0+${staRemainder}`;
            canvas.appendChild(staLbl);

            // --- Data Label Helper ---
            const drawDataLabel = (x, y, text, color, anchor = "start", offset = 5, isEditable = false) => {
                const finalX = x + offset;
                const displayColor = isEditable ? "#000000" : color;
                const fontWeight = isEditable ? "900" : "700";
                const fontSize = isEditable ? "10" : "9";

                const txt = document.createElementNS("http://www.w3.org/2000/svg", "text");
                txt.setAttribute("x", finalX);
                txt.setAttribute("y", y);
                txt.setAttribute("fill", displayColor);
                txt.setAttribute("font-size", fontSize);
                txt.setAttribute("font-weight", fontWeight);
                txt.setAttribute("text-anchor", anchor);
                txt.style.paintOrder = "stroke";
                txt.style.stroke = "white";
                txt.style.strokeWidth = "2.5px";
                txt.style.cursor = isEditable ? "pointer" : "default";

                if (isEditable) {
                    txt.dataset.isInteractive = "true";
                } else {
                    txt.style.pointerEvents = "none";
                }

                if (text.startsWith("EL.")) {
                    const prefix = "EL.";
                    const value = text.substring(3);
                    
                    const span1 = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
                    span1.textContent = prefix;
                    txt.appendChild(span1);

                    const span2 = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
                    span2.setAttribute("fill", "#ef4444"); // Red for numeric part
                    span2.textContent = value;
                    txt.appendChild(span2);
                } else {
                    txt.textContent = text;
                }
                canvas.appendChild(txt);
            };

            // --- Step 3: Draw Design Height/EL (Smooth) ---
            if (state.currentStep === 3) {
                const ptTow = targetTow[rv.idx];
                const ptBtm = targetBtm[rv.idx];
                const ptFnd = targetFnd[rv.idx];
                const h = ptTow.z - ptBtm.z;

                const pyT_smooth = profileY - (ptTow.z - baseZ) * zScale;
                const pyB_smooth = profileY - (ptBtm.z - baseZ) * zScale;
                const pyF_smooth = profileY - (ptFnd.z - baseZ) * zScale;

                // Markers (Design)
                const drawPointMarker = (x, y, color) => {
                    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
                    c.setAttribute("cx", x); c.setAttribute("cy", y);
                    c.setAttribute("r", "3");
                    c.setAttribute("fill", color);
                    c.setAttribute("stroke", "white"); c.setAttribute("stroke-width", "1.5");
                    canvas.appendChild(c);
                };
                drawPointMarker(px, pyT_smooth, "#ef4444");
                drawPointMarker(px, pyB_smooth, "#000000");

                drawDataLabel(px, pyT_smooth - 5, `EL.${ptTow.z.toFixed(2)}`, "#ef4444", "start", 5, true);
                drawDataLabel(px, pyB_smooth + 3, `EL.${ptBtm.z.toFixed(2)}`, "#000000", "start", 5, true);
                drawDataLabel(px, (pyT_smooth + pyB_smooth) / 2, `H=${h.toFixed(2)}m`, "#1F524B", "start", 5, false);

                const addInteraction = (y, type, val) => {
                    const txtHover = document.createElementNS("http://www.w3.org/2000/svg", "rect");
                    txtHover.setAttribute("x", px - 35);
                    txtHover.setAttribute("y", y - 12);
                    txtHover.setAttribute("width", "70");
                    txtHover.setAttribute("height", "24");
                    txtHover.setAttribute("fill", "transparent");
                    txtHover.style.cursor = "pointer";
                    txtHover.dataset.isInteractive = "true";
                    txtHover.dataset.type = type;
                    txtHover.dataset.idx = rv.idx;
                    txtHover.dataset.val = val;
                    txtHover.setAttribute("class", "hover-box");
                    const titleHover = document.createElementNS("http://www.w3.org/2000/svg", "title");
                    titleHover.textContent = "클릭하여 고도(EL) 값 변경";
                    txtHover.appendChild(titleHover);
                    canvas.appendChild(txtHover);
                };
                addInteraction(pyT_smooth - 5, "tow", ptTow.z);
                addInteraction(pyB_smooth + 3, "btm", ptBtm.z);
            }

            // --- Step 4+: Draw Planning Height (H) Labels at Review Sections ---
            if (state.currentStep >= 4) {
                const ptT = tow[rv.idx];
                const ptB = btm[rv.idx];
                const hPlan = ptT.z - ptB.z;
                const pyTP = profileY - (ptT.z - baseZ) * zScale;
                const pyBP = profileY - (ptB.z - baseZ) * zScale;

                // Center point for H label
                drawDataLabel(px, (pyTP + pyBP) / 2, `H=${hPlan.toFixed(2)}m`, "#1F524B", "start", 5, false);
            }
        });
    }

    // Datum Line
    const datum = document.createElementNS("http://www.w3.org/2000/svg", "line");
    datum.setAttribute("x1", profileX); datum.setAttribute("y1", profileY);
    datum.setAttribute("x2", width - padding); datum.setAttribute("y2", profileY);
    datum.setAttribute("stroke", "rgba(0,0,0,0.2)");
    canvas.appendChild(datum);

    // 4. Top Title & Global Info (Visible in Steps 3-4)
    if (state.currentStep < 5) {
        const title = document.createElementNS("http://www.w3.org/2000/svg", "text");
        title.setAttribute("x", padding); 
        title.setAttribute("y", 20); // Above total length line
        title.setAttribute("fill", "#ffffff"); 
        title.setAttribute("font-size", "11"); 
        title.setAttribute("font-weight", "800");
        title.textContent = `보강토 옹벽 계획면 종단면도 (L = ${totalLen.toFixed(1)}m)`;
        canvas.appendChild(title);
    }
}

function drawReviewProfile() {
    const canvas = document.getElementById('profile-canvas');
    if(!canvas) return;
    canvas.innerHTML = '';
    const rw = state.reWall;
    const totalLen = rw.profile.totalLen || 0;
    const { tow, btm, stations } = rw.plannedLines;
    const width = 1000, height = 300, padding = 40;
    const profileX = padding, profileY = height - padding;
    const sUnit = (width - padding * 2) / Math.max(1, stations[stations.length - 1]);
    const zMin = Math.min(...btm.map(p => p.z)) - 1;
    const zMax = Math.max(...tow.map(p => p.z)) + 1;
    const zScale = (height - padding * 2) / Math.max(1, zMax - zMin);

    let groundD = `M ${profileX} ${profileY}`;
    btm.forEach(p => { groundD += ` L ${profileX + p.s * sUnit} ${profileY - (p.z - zMin) * zScale}`; });
    groundD += ` L ${profileX + stations[stations.length - 1] * sUnit} ${profileY} Z`;
    const gPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
    gPath.setAttribute("d", groundD);
    gPath.setAttribute("fill", "rgba(31, 82, 75, 0.05)");
    canvas.appendChild(gPath);

    let wallD = `M ${profileX + btm[0].s * sUnit} ${profileY - (btm[0].z - zMin) * zScale}`;
    btm.forEach(p => { wallD += ` L ${profileX + p.s * sUnit} ${profileY - (p.z - zMin) * zScale}`; });
    for(let i=tow.length-1; i>=0; i--) { wallD += ` L ${profileX + tow[i].s * sUnit} ${profileY - (tow[i].z - zMin) * zScale}`; }
    wallD += " Z";
    const wPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
    wPath.setAttribute("d", wallD);
    wPath.setAttribute("fill", "rgba(31, 82, 75, 0.15)");
    wPath.setAttribute("stroke", "var(--main-green)");
    wPath.setAttribute("stroke-width", "1.5");
    canvas.appendChild(wPath);

    const rvSelected = rw.plannedLines.reviews[state.reWall.selectedSectionIdx || 0];
    if (rvSelected) {
        const rx = profileX + rvSelected.s * sUnit;
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        line.setAttribute("x1", rx); line.setAttribute("y1", 0);
        line.setAttribute("x2", rx); line.setAttribute("y2", height);
        line.setAttribute("stroke", "var(--accent-orange)");
        line.setAttribute("stroke-width", "2");
        line.setAttribute("stroke-dasharray", "4,2");
        canvas.appendChild(line);
    }

    const title = document.createElementNS("http://www.w3.org/2000/svg", "text");
    title.setAttribute("x", padding); title.setAttribute("y", 25);
    title.setAttribute("fill", "#000"); title.setAttribute("font-size", "12"); title.setAttribute("font-weight", "bold");
    title.textContent = `[결과 확인] 보강토 옹벽 전개도 (L = ${totalLen.toFixed(1)}m)`;
    canvas.appendChild(title);
}

function drawWallSection(target, source, isCompact = false) {
    const canvas = (typeof target === 'string') ? document.getElementById(target) : target;
    if (!canvas) return;
    
    // 1. Data Normalization
    const rw = state.reWall;
    if (!rw) return;

    let sec;
    if (typeof source === 'number') {
        const idx = source;
        sec = {
            idx: idx,
            topEl: rw.plannedLines.tow[idx].z,
            baseEl: rw.plannedLines.btm[idx].z,
            groundEl: rw.plannedLines.gl[idx].z,
            s: rw.plannedLines.tow[idx].s,
            label: rw.plannedLines.reviews.find(r => r.idx === idx)?.label || `Section Sta. ${rw.plannedLines.tow[idx].s.toFixed(1)}`
        };
    } else {
        sec = source;
    }
    if (!sec) return;

    canvas.innerHTML = '';
    
    // 2. SVG Setup & Patterns (defs)
    const ns = "http://www.w3.org/2000/svg";
    const defs = document.createElementNS(ns, "defs");
    
    // Ground Hatch Pattern
    const pattern = document.createElementNS(ns, "pattern");
    pattern.setAttribute("id", "ground-hatch");
    pattern.setAttribute("patternUnits", "userSpaceOnUse");
    pattern.setAttribute("width", "10");
    pattern.setAttribute("height", "10");
    pattern.setAttribute("patternTransform", "rotate(45)");
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", "0"); line.setAttribute("y1", "0");
    line.setAttribute("x2", "0"); line.setAttribute("y2", "10");
    line.setAttribute("stroke", "rgba(31, 82, 75, 0.15)");
    line.setAttribute("stroke-width", "1");
    pattern.appendChild(line);
    defs.appendChild(pattern);

    // Dimension Arrowhead
    const marker = document.createElementNS(ns, "marker");
    marker.setAttribute("id", "arrowhead");
    marker.setAttribute("viewBox", "0 0 10 10");
    marker.setAttribute("refX", "5");
    marker.setAttribute("refY", "5");
    marker.setAttribute("markerWidth", "6");
    marker.setAttribute("markerHeight", "6");
    marker.setAttribute("orient", "auto-start-reverse");
    const markerPath = document.createElementNS(ns, "path");
    markerPath.setAttribute("d", "M 0 0 L 10 5 L 0 10 z");
    markerPath.setAttribute("fill", "#666");
    marker.appendChild(markerPath);
    defs.appendChild(marker);
    
    canvas.appendChild(defs);

    // 3. Scaling & Layout (Responsive to canvas size)
    const block = rw.blocks[rw.selectedBlockIdx] || { d: 500, h: 250 };
    const bH = block.h / 1000, bD = block.d / 1000;
    const tZ = sec.topEl, bZ = sec.baseEl, gZ = sec.groundEl;
    const wallH = tZ - bZ;
    
    // Get actual dimensions if available, fallback to viewBox
    const width = canvas.viewBox.baseVal.width || canvas.clientWidth || 800;
    const height = canvas.viewBox.baseVal.height || canvas.clientHeight || 300;
    
    const scale = (isCompact ? (height / 5) : (height / 4)) * 0.35; // Further reduced by 30%
    const centerX = 280; // Moved further to the right as requested
    const centerY = height - (isCompact ? 8 : 16); // Lowered even more
    const baseElevation = bZ - 1.0; 
    
    const u2p = (v) => v * scale;
    const p2h = (z) => centerY - u2p(z - baseElevation);

    // 4. Draw Ground & Slope Rendering (Hatching + Surface)
    const batter = (rw.frontSlope || 2) / 100;
    const numCourses = Math.round(wallH / bH);
    const totalBatterX = numCourses * bH * batter;

    // --- NEW: Perpendicular Slope Correction & Benched Rendering ---
    const slp = state.slope;
    const stages = slp.stages || [];
    const plateauW = rw.topLevelOffset || 1.2;

    // 1. Calculate Wall Tangent & Normal at Station (Using tow data)
    const towArr = rw.plannedLines.tow;
    const curPt = towArr[sec.idx];
    const prevPt = towArr[Math.max(0, sec.idx - 1)];
    const nextPt = towArr[Math.min(towArr.length - 1, sec.idx + 1)];
    
    // Tangent vector (dx, dy)
    const tDx = nextPt.x - prevPt.x;
    const tDy = nextPt.y - prevPt.y;
    const tMag = Math.sqrt(tDx * tDx + tDy * tDy);
    
    let skewFactor = 1.0;
    if (tMag > 0.001) {
        // Normal vector is perpendicular to tangent: (-tDy, tDx)
        // Skew is the inverse of the Y-component of the normalized normal
        // cosAlpha = Normal.y / |Normal| = tDx / tMag
        const cosAlpha = Math.abs(tDx / tMag);
        skewFactor = 1.0 / Math.max(0.1, cosAlpha); // Cap at 10x for stability
    }

    // 2. Interpolate target slope elevation
    const slpXDist = slp.endX - slp.startX;
    const xRatioS = (Math.abs(slpXDist) < 0.01) ? 0 : Math.max(0, Math.min(1, (sec.s - slp.startX) / slpXDist));
    const slopeZ = slp.startZ + xRatioS * (slp.endZ - slp.startZ);

    let vTarget = Math.abs(tZ - slopeZ);
    const isUpward = slopeZ > tZ;
    const sign = isUpward ? 1 : -1;

    let currentX = plateauW;
    let currentZ = tZ;
    let accumulatedV = 0;
    
    let pathD = `M ${centerX} ${p2h(tZ)} L ${centerX + u2p(plateauW)} ${p2h(tZ)}`;
    
    for (let i = 0; i < stages.length && accumulatedV < vTarget - 0.01; i++) {
        const stage = stages[i];
        const sH = Math.min(stage.depth, vTarget - accumulatedV);
        const appliedSlope = stage.slope * skewFactor; // Corrected Slope
        const sW = sH * appliedSlope;
        
        // 1. Draw Slope Segment
        currentX += sW;
        currentZ += sH * sign;
        pathD += ` L ${centerX + u2p(currentX)} ${p2h(currentZ)}`;
        
        // 2. Label Gradient "1 : x.x"
        if (sH > 0.5) {
            const labelX = centerX + u2p(currentX - sW * 0.5);
            const labelY = p2h(currentZ - (sH * sign * 0.5)) - 8;
            const sTxt = document.createElementNS(ns, "text");
            sTxt.setAttribute("x", labelX); sTxt.setAttribute("y", labelY);
            sTxt.setAttribute("fill", "#D05C26"); sTxt.setAttribute("font-size", "10"); sTxt.setAttribute("font-weight", "800");
            sTxt.setAttribute("text-anchor", "middle");
            sTxt.textContent = `1 : ${appliedSlope.toFixed(2)}`;
            canvas.appendChild(sTxt);
        }

        accumulatedV += sH;

        // 3. Draw Berm (Horizontal)
        if (accumulatedV < vTarget - 0.01 && stage.berm > 0) {
            currentX += stage.berm;
            pathD += ` L ${centerX + u2p(currentX)} ${p2h(currentZ)}`;
        }
    }

    const surfacePath = document.createElementNS(ns, "path");
    surfacePath.setAttribute("d", pathD);
    surfacePath.setAttribute("stroke", "#475569");
    surfacePath.setAttribute("stroke-width", "1"); // Thinner line
    surfacePath.setAttribute("fill", "none");
    canvas.appendChild(surfacePath);
    
    // Backfill Area (Polygon with hatch)
    const bfPts = [
        `${centerX + u2p(bD)},${p2h(tZ)}`,
        `${centerX + u2p(bD + 4.0)},${p2h(tZ)}`, 
        `${centerX + u2p(bD + 4.0)},${p2h(bZ - 0.5)}`,
        `${centerX + u2p(totalBatterX + bD)},${p2h(bZ - 0.5)}`,
        `${centerX + u2p(totalBatterX + bD)},${p2h(bZ)}`
    ].join(' ');
    const bfArea = document.createElementNS(ns, "polygon");
    bfArea.setAttribute("points", bfPts);
    bfArea.setAttribute("fill", "url(#ground-hatch)");
    canvas.appendChild(bfArea);

    // 5. Draw Foundation Concrete
    const fH = rw.foundationHeight || 0.3, fD = rw.foundationDepth || 0.8;
    const fX = centerX + u2p(totalBatterX + bD/2 - fD/2);
    const fY = p2h(bZ);
    const fRect = document.createElementNS(ns, "rect");
    fRect.setAttribute("x", fX); fRect.setAttribute("y", fY);
    fRect.setAttribute("width", u2p(fD)); fRect.setAttribute("height", u2p(fH));
    fRect.setAttribute("fill", "#cbd5e1"); fRect.setAttribute("stroke", "#64748b");
    fRect.setAttribute("stroke-width", "1");
    canvas.appendChild(fRect);

    // 6. Draw RE Blocks (Stacked with Batter)
    for (let i = 0; i < numCourses; i++) {
        const courseBZ = bZ + i * bH;
        const currentBatterX = (numCourses - 1 - i) * bH * batter;
        
        const rect = document.createElementNS(ns, "rect");
        rect.setAttribute("x", centerX + u2p(currentBatterX));
        rect.setAttribute("y", p2h(courseBZ + bH));
        rect.setAttribute("width", u2p(bD));
        rect.setAttribute("height", u2p(bH));
        rect.setAttribute("fill", "#e2e8f0");
        rect.setAttribute("stroke", "#475569");
        rect.setAttribute("stroke-width", "0.6");
        canvas.appendChild(rect);
    }

    // 7. Draw Geogrids
    if (rw.reinforcements) {
        const iv = rw.reinforcements.find(iv => sec.idx >= iv.startIdx && sec.idx <= iv.endIdx);
        if (iv) {
            iv.grids.forEach(grid => {
                const gz = bZ + grid.zRel;
                if (gz > tZ + 0.01) return;
                
                const gridBatterX = (numCourses - 1 - Math.round(grid.zRel / bH)) * bH * batter;
                const gxStart = centerX + u2p(gridBatterX + bD);
                const gxEnd = gxStart + u2p(grid.L - bD);
                const gy = p2h(gz);

                const gLine = document.createElementNS(ns, "line");
                gLine.setAttribute("x1", gxStart); gLine.setAttribute("y1", gy);
                gLine.setAttribute("x2", gxEnd); gLine.setAttribute("y2", gy);
                gLine.setAttribute("stroke", "#2563eb");
                gLine.setAttribute("stroke-width", "1.5");
                gLine.setAttribute("stroke-dasharray", "4,2");
                canvas.appendChild(gLine);

                // Grid Label
                const gTxt = document.createElementNS(ns, "text");
                gTxt.setAttribute("x", gxEnd + 5); gTxt.setAttribute("y", gy + 3);
                gTxt.setAttribute("fill", "#2563eb"); gTxt.setAttribute("font-size", "9"); gTxt.setAttribute("font-weight", "600");
                gTxt.textContent = `${grid.type} (L=${grid.L.toFixed(1)}m)`;
                canvas.appendChild(gTxt);
            });
        }
    }

    // 8. Draw Ground Surface Lines
    const glLine = document.createElementNS(ns, "line");
    glLine.setAttribute("x1", centerX - 50); glLine.setAttribute("y1", p2h(gZ));
    glLine.setAttribute("x2", centerX + u2p(numCourses * bH * batter)); glLine.setAttribute("y2", p2h(gZ));
    glLine.setAttribute("stroke", "#10b981"); glLine.setAttribute("stroke-width", "2");
    canvas.appendChild(glLine);

    // 9. Dimension Lines & EL Markers
    const drawDim = (x, y1, y2, label, offset = -35, xLeads = []) => {
        // Vertical dimension line
        const line = document.createElementNS(ns, "line");
        line.setAttribute("x1", x + offset); line.setAttribute("y1", y1);
        line.setAttribute("x2", x + offset); line.setAttribute("y2", y2);
        line.setAttribute("stroke", "#666"); line.setAttribute("stroke-width", "0.8");
        line.setAttribute("marker-start", "url(#arrowhead)"); line.setAttribute("marker-end", "url(#arrowhead)");
        canvas.appendChild(line);

        // Horizontal Leader Lines
        if (xLeads.length === 2) {
            const l1 = document.createElementNS(ns, "line");
            l1.setAttribute("x1", xLeads[0]); l1.setAttribute("y1", y1);
            l1.setAttribute("x2", x + offset - 5); l1.setAttribute("y2", y1);
            l1.setAttribute("stroke", "#999"); l1.setAttribute("stroke-width", "0.5");
            canvas.appendChild(l1);

            const l2 = document.createElementNS(ns, "line");
            l2.setAttribute("x1", xLeads[1]); l2.setAttribute("y1", y2);
            l2.setAttribute("x2", x + offset - 5); l2.setAttribute("y2", y2);
            l2.setAttribute("stroke", "#999"); l2.setAttribute("stroke-width", "0.5");
            canvas.appendChild(l2);
        }

        const txt = document.createElementNS(ns, "text");
        txt.setAttribute("x", x + offset - 8); txt.setAttribute("y", (y1+y2)/2);
        txt.setAttribute("fill", "#444"); txt.setAttribute("font-size", "10"); txt.setAttribute("font-weight", "bold");
        txt.setAttribute("transform", `rotate(-90, ${x + offset - 8}, ${(y1+y2)/2})`);
        txt.setAttribute("text-anchor", "middle");
        txt.textContent = label;
        canvas.appendChild(txt);
    };

    const drawEL = (x, y, label, val) => {
        const group = document.createElementNS(ns, "g");
        const tri = document.createElementNS(ns, "path");
        tri.setAttribute("d", "M -5 -10 L 5 -10 L 0 0 z"); // Tip at (0,0) instead of (0,5)
        tri.setAttribute("fill", "white"); tri.setAttribute("stroke", "#333"); tri.setAttribute("stroke-width", "0.8");
        
        const txt = document.createElementNS(ns, "text");
        txt.setAttribute("x", 8); txt.setAttribute("y", -2); // Adjusted for tip at origin
        txt.setAttribute("fill", "#333"); txt.setAttribute("font-size", "9"); txt.setAttribute("font-weight", "700");
        txt.textContent = `EL.${val.toFixed(2)}`; // Label removed as requested
        
        group.setAttribute("transform", `translate(${x}, ${y})`);
        group.appendChild(tri);
        group.appendChild(txt);
        canvas.appendChild(group);
    };

    // Height Dim with Leader Lines
    drawDim(centerX, p2h(tZ), p2h(bZ), `H=${wallH.toFixed(2)}m`, -40, [centerX, centerX + u2p(totalBatterX)]);

    // EL Markers (On Face)
    drawEL(centerX, p2h(tZ), "", tZ);
    drawEL(centerX + u2p(totalBatterX), p2h(bZ), "", bZ);
    drawEL(centerX - 40, p2h(gZ), "", gZ); // Simplified
    
    
    // S.E (Slope End) Level & Line
    if (typeof currentX !== 'undefined' && typeof currentZ !== 'undefined') {
        const seX = centerX + u2p(currentX);
        const seY = p2h(currentZ);
        
        // Slope End Level Line
        const seLine = document.createElementNS(ns, "line");
        seLine.setAttribute("x1", seX); seLine.setAttribute("y1", seY);
        seLine.setAttribute("x2", seX + 30); seLine.setAttribute("y2", seY);
        seLine.setAttribute("stroke", "#475569");
        seLine.setAttribute("stroke-width", "0.8");
        seLine.setAttribute("stroke-dasharray", "4,2");
        canvas.appendChild(seLine);
        
        drawEL(seX, seY, "", currentZ); // Simplified
    }
    
    // Title (Sta. Info)
    const title = document.createElementNS(ns, "text");
    title.setAttribute("x", 15); title.setAttribute("y", 20); // Moved to top-left corner
    title.setAttribute("fill", "#111"); title.setAttribute("font-size", "11"); title.setAttribute("font-weight", "800");
    title.textContent = `Sta. 0+${sec.s.toFixed(1).padStart(5, '0')} (${sec.label})`;
    canvas.appendChild(title);
    // Trigger Grid Edit Table Rendering for Step 6 Main View
    if (state.currentStep === 6 && canvas.id === 'profile-canvas') {
        const panel = document.getElementById('grid-edit-panel');
        if (panel) {
            panel.style.display = 'block';
            renderGridEditTable(sec);
        }
    } else if (canvas.id === 'profile-canvas') {
        const panel = document.getElementById('grid-edit-panel');
        if (panel) panel.style.display = 'none';
    }
}

function renderGridEditTable(sec) {
    const panel = document.getElementById('grid-edit-panel');
    if (!panel) return;
    
    const rw = state.reWall;
    let iv = null;
    let ivIndex = -1;
    
    const lines = rw.plannedLines;
    const wallH = lines.tow[sec.idx].z - lines.btm[sec.idx].z;

    if (rw.reinforcements) {
        const matchingIntervals = rw.reinforcements.filter(i => sec.idx >= i.startIdx && sec.idx <= i.endIdx);
        
        if (matchingIntervals.length > 0) {
            let bestIv = null;
            // Prioritize an interval where this section is the governing (taller) boundary
            for (let m of matchingIntervals) {
                const hStart = lines.tow[m.startIdx].z - lines.btm[m.startIdx].z;
                const hEnd = lines.tow[m.endIdx].z - lines.btm[m.endIdx].z;
                
                if (sec.idx === m.startIdx && hStart >= hEnd) {
                    bestIv = m; break;
                }
                if (sec.idx === m.endIdx && hEnd >= hStart) {
                    bestIv = m; break;
                }
            }
            // If it governs none, pick the first one (it will get natively blocked below)
            iv = bestIv || matchingIntervals[0];
        }
    }
    const block = rw.blocks[rw.selectedBlockIdx] || { h: 500 };
    const bH = block.h / 1000;
    const numCourses = Math.round(wallH / bH);

    let isLowerBoundary = false;
    let causeText = "설계 불가 또는 보강재 미배정 단면";
    let blockTitle = "🚫 보강토옹벽 미적용 구간";

    if (iv) {
        const hStart = lines.tow[iv.startIdx].z - lines.btm[iv.startIdx].z;
        const hEnd = lines.tow[iv.endIdx].z - lines.btm[iv.endIdx].z;

        // Apply to any review section that acts as a lower, dependent boundary
        if (sec.idx === iv.startIdx && hStart < hEnd) {
            isLowerBoundary = true;
            blockTitle = "🔒 종속 단면 (비활성화)";
            causeText = "다음 단면의 높이가 더 높거나 같아 <b>해당 단면에서 보강재가 일괄 제어</b>됩니다.<br>제어 단면을 선택하여 수정해주세요.";
        } else if (sec.idx === iv.endIdx && hEnd < hStart) {
            isLowerBoundary = true;
            blockTitle = "🔒 종속 단면 (비활성화)";
            causeText = "이전 단면의 높이가 더 높거나 같아 <b>해당 단면에서 보강재가 일괄 제어</b>됩니다.<br>제어 단면을 선택하여 수정해주세요.";
        }
    }

    // Wall Not Applied Condition (Too low, slope intersects below base, or no reinforcement assigned, or it's a lower dependent boundary)
    if (numCourses <= 0 || !iv || isLowerBoundary) {
        panel.innerHTML = `
            <div style="font-size:14px; font-weight:700; margin-bottom:10px; color:#ef4444; border-bottom:1px solid var(--border); padding-bottom:5px;">
                보강재 상세 설정 (Sta. ${sec.s.toFixed(1)})
            </div>
            <div style="position: relative;">
                <table style="width: 100%; border-collapse: collapse; font-size: 11px; text-align: center; color: #94a3b8; filter: grayscale(100%); opacity: 0.5;">
                    <thead>
                        <tr style="background: rgba(0,0,0,0.05); border-bottom: 1px solid var(--border);">
                            <th style="padding: 6px 2px; width: 10%;">층</th>
                            <th style="padding: 6px 2px; width: 26%;">설치심도(m)</th>
                            <th style="padding: 6px 2px; width: 26%;">길이(m)</th>
                            <th style="padding: 6px 2px; width: 26%;">종류</th>
                            <th style="padding: 6px 0; width: 12%;"></th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr><td colspan="5" style="padding:15px; text-align:center;">-</td></tr>
                        <tr><td colspan="5" style="padding:15px; text-align:center;">-</td></tr>
                        <tr><td colspan="5" style="padding:15px; text-align:center;">-</td></tr>
                    </tbody>
                </table>
                <div style="position:absolute; top:0; left:0; width:100%; height:100%; z-index:10; display:flex; flex-direction:column; justify-content:center; align-items:center; background: rgba(255,255,255,0.6); backdrop-filter: blur(1px);">
                    <div style="background:#ef4444; color:white; padding:8px 12px; border-radius:4px; font-weight:700; font-size:12px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); margin-bottom: 6px;">
                        ${blockTitle}
                    </div>
                    <div style="color: #333; font-size: 11px; font-weight:600; text-align:center; background: rgba(255,255,255,0.9); padding: 4px 8px; border-radius: 4px; box-shadow: 0 2px 4px rgba(0,0,0,0.05); max-width: 90%;">
                        ${causeText}
                    </div>
                </div>
            </div>`;
        return;
    }

    let html = `
        <div style="font-size:14px; font-weight:700; margin-bottom:10px; color:var(--accent-orange); border-bottom:1px solid var(--border); padding-bottom:5px;">
            보강재 상세 설정 (Sta. ${sec.s.toFixed(1)})
        </div>
        <table style="width: 100%; border-collapse: collapse; font-size: 11px; text-align: center; color: var(--text-color);">
            <thead>
                <tr style="background: rgba(0,0,0,0.05); border-bottom: 1px solid var(--border);">
                    <th style="padding: 6px 2px; width: 10%;">층</th>
                    <th style="padding: 6px 2px; width: 26%;" title="옹벽 상단(T.O.W) 기준 깊이">설치심도(m)</th>
                    <th style="padding: 6px 2px; width: 26%;">길이(m)</th>
                    <th style="padding: 6px 2px; width: 26%;">종류</th>
                    <th style="padding: 6px 0; width: 12%;"></th>
                </tr>
            </thead>
            <tbody>
    `;

    // Assure base sorting bottom-up once
    iv.grids.sort((a,b) => a.zRel - b.zRel);

    // Sort grids top-down for intuitive UI experience
    const displayGrids = iv.grids.map(g => ({ grid: g })).sort((a,b) => (wallH - a.grid.zRel) - (wallH - b.grid.zRel));

    let floorNum = 1;

    displayGrids.forEach((item, idx) => {
        const grid = item.grid;
        const zTopDown = wallH - grid.zRel;
        
        // Hide grids that belong to taller sections in this interval and are "in the air" locally
        if (zTopDown < -0.01) return;

        // Apply engineering rule: Top grid must start with 6t, and depths < 1.0m should be 6t
        if (floorNum === 1 || zTopDown < 1.0) {
            grid.type = '6t';
        }

        html += `
            <tr style="border-bottom: 1px solid rgba(0,0,0,0.05);">
                <td style="padding: 5px 2px; font-weight:600;">${floorNum}</td>
                <td style="padding: 5px 2px;">
                    <input type="number" step="${bH}" value="${zTopDown.toFixed(2)}" data-idx="${idx}" class="grid-edit-zrel" style="width:100%; box-sizing:border-box; padding:3px; border:1px solid #ccc; border-radius:3px;">
                </td>
                <td style="padding: 5px 2px;">
                    <input type="number" step="0.1" value="${grid.L.toFixed(1)}" data-idx="${idx}" class="grid-edit-l" style="width:100%; box-sizing:border-box; padding:3px; border:1px solid #ccc; border-radius:3px;">
                </td>
                <td style="padding: 5px 2px;">
                    <select data-idx="${idx}" class="grid-edit-type" style="width:100%; box-sizing:border-box; padding:3px; border:1px solid #ccc; border-radius:3px;">
                        <option value="6t" ${grid.type==='6t'?'selected':''}>6t</option>
                        <option value="8t" ${grid.type==='8t'?'selected':''}>8t</option>
                        <option value="10t" ${grid.type==='10t'?'selected':''}>10t</option>
                        <option value="15t" ${grid.type==='15t'?'selected':''}>15t</option>
                    </select>
                </td>
                <td style="padding: 5px 0;">
                    <button class="grid-delete-btn" data-idx="${idx}" style="background:#ef4444; color:white; border:none; padding:3px 5px; border-radius:3px; cursor:pointer;" title="삭제">✕</button>
                </td>
            </tr>
        `;
        floorNum++;
    });

    html += `
            </tbody>
        </table>
        <div style="margin-top:10px;">
            <button id="grid-add-btn" style="width:100%; padding:6px; background:var(--accent-orange); color:white; border:none; border-radius:4px; font-weight:600; cursor:pointer;">+ 보강재 층 추가</button>
        </div>
        <div style="margin-top:15px; font-size:10px; color:#64748b; line-height:1.4;">
            * <b>설치심도(Depth)</b>: 옹벽 최상단(T.O.W) 기준 하향(-) 수직 거리<br>
            * 값을 수정한 뒤 빈 곳을 클릭(포커스 해제)하면 도면에 즉시 반영됩니다.<br>
            * 본 구간 전체에 일괄 적용됩니다.
        </div>
    `;
    
    panel.innerHTML = html;

    // Attach Event Listeners
    const updateGridData = () => {
        iv.grids.sort((a,b) => a.zRel - b.zRel);
        draw();
    };

    panel.querySelectorAll('.grid-edit-zrel').forEach(inp => {
        inp.addEventListener('change', (e) => {
            const idx = parseInt(e.target.dataset.idx);
            let zTopDown = parseFloat(e.target.value);
            if (!isNaN(zTopDown)) {
                displayGrids[idx].grid.zRel = wallH - zTopDown;
            }
            updateGridData();
        });
    });

    panel.querySelectorAll('.grid-edit-l').forEach(inp => {
        inp.addEventListener('change', (e) => {
            const idx = parseInt(e.target.dataset.idx);
            displayGrids[idx].grid.L = parseFloat(e.target.value) || displayGrids[idx].grid.L;
            updateGridData();
        });
    });

    panel.querySelectorAll('.grid-edit-type').forEach(sel => {
        sel.addEventListener('change', (e) => {
            const idx = parseInt(e.target.dataset.idx);
            displayGrids[idx].grid.type = e.target.value;
            updateGridData();
        });
    });

    panel.querySelectorAll('.grid-delete-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.target.dataset.idx);
            const gridToDelete = displayGrids[idx].grid;
            iv.grids = iv.grids.filter(g => g !== gridToDelete);
            updateGridData();
        });
    });

    const addBtn = panel.querySelector('#grid-add-btn');
    if (addBtn) {
        addBtn.addEventListener('click', () => {
            // Predict next height
            let nextZ = 0.5;
            if (iv.grids.length > 0) {
                const maxZ = Math.max(...iv.grids.map(g => g.zRel));
                nextZ = maxZ + 0.5;
            }
            iv.grids.push({
                zRel: nextZ,
                L: iv.grids.length > 0 ? iv.grids[iv.grids.length-1].L : 5.0,
                type: '6t'
            });
            updateGridData();
        });
    }
}

    // Launch
    init();

    // Expose
    window.state = state;

    function generateDesignReport() {
    const rw = state.reWall;
    const lines = rw.plannedLines;
    if (!lines || !lines.tow || lines.tow.length === 0) return;

    const overlay = document.getElementById('report-overlay');
    const content = document.getElementById('report-content');
    
    const totalLen = lines.tow[lines.tow.length - 1].s;
    const maxH = lines.maxHeight;
    const block = rw.blocks[rw.selectedBlockIdx];
    
    // Calculate Block Count
    let totalBlocks = 0;
    lines.tow.forEach((pt, i) => {
        totalBlocks += Math.round((pt.z - lines.btm[i].z) / (block.h / 1000));
    });

    // Calculate Grid per Type
    const gridStats = { "6t": 0, "8t": 0, "10t": 0, "15t": 0 };
    if (rw.reinforcements) {
        rw.reinforcements.forEach(iv => {
            const dist = (lines.tow[iv.endIdx].s - lines.tow[iv.startIdx].s);
            iv.grids.forEach(g => {
                gridStats[g.type] += (dist * 1.0);
            });
            
            // Include extra top grids (0.5m rule) in 6t category
            if (iv.extraTopGrids) {
                iv.extraTopGrids.forEach(seg => {
                    const segDist = (lines.tow[seg.endIdx].s - lines.tow[seg.startIdx].s);
                    gridStats["6t"] += segDist;
                });
            }
        });
    }

    // Capture Section SVG
    const sectionCanvas = document.getElementById('section-canvas');
    // Ensure we have a representative section drawn (MAX if available)
    const maxSection = lines.reviews.find(r => r.type === 'MAX') || lines.reviews[0];
    drawWallSection(sectionCanvas, maxSection.idx, false);
    const svgClone = sectionCanvas.cloneNode(true);
    svgClone.setAttribute("width", "400");
    svgClone.setAttribute("height", "500");
    const svgHtml = new XMLSerializer().serializeToString(svgClone);

    const now = new Date();
    const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;

    content.innerHTML = `
        <div class="report-header">
            <div>
                <h1>보강토옹벽 설계 성과서</h1>
                <p style="margin-top:5px; font-weight:600; color:#475569;">RE-Wall Planner | Automatic Design System</p>
            </div>
            <div class="report-meta">
                보고서 번호: REW-${now.getTime().toString().slice(-6)}<br>
                작성일자: ${dateStr}
            </div>
        </div>

        <div class="report-section">
            <h2>1. 프로젝트 개요</h2>
            <table class="report-table">
                <tr><th>공사명</th><td>보강토옹벽 신축공사 (Sample Project)</td></tr>
                <tr><th>계획 연장</th><td>L = ${totalLen.toFixed(1)} m</td></tr>
                <tr><th>최대 벽고</th><td>H_max = ${maxH.toFixed(2)} m</td></tr>
                <tr><th>적용 블록</th><td>${block.name} (W x H x D)</td></tr>
            </table>
        </div>

        <div class="report-section">
            <div class="report-grid">
                <div>
                    <h2>2. 표준 단면도</h2>
                    <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:20px; display:flex; justify-content:center;">
                        ${svgHtml}
                    </div>
                </div>
                <div>
                    <h2>3. 산출 수량 집계 (총괄)</h2>
                    <table class="report-table">
                        <tr><th>전면 블록</th><td>${totalBlocks.toLocaleString()} 개</td></tr>
                        <tr><th>기초 콘크리트</th><td>${(totalLen * rw.foundationDepth * rw.foundationHeight).toFixed(2)} m³</td></tr>
                        <tr><th>보강재 (6t)</th><td>${gridStats["6t"].toFixed(1)} m</td></tr>
                        <tr><th>보강재 (8t)</th><td>${gridStats["8t"].toFixed(1)} m</td></tr>
                        <tr><th>보강재 (10t)</th><td>${gridStats["10t"].toFixed(1)} m</td></tr>
                        <tr><th>보강재 (15t)</th><td>${gridStats["15t"].toFixed(1)} m</td></tr>
                    </table>
                    <div style="font-size:0.8rem; color:#666; margin-top:10px;">
                        * 블록 수량은 단위 연장당 벽고를 기준으로 산출된 추정치입니다.<br>
                        * 보강재 연장은 겹침 및 정착 여유를 제외한 순수 설계 연장입니다.
                    </div>
                </div>
            </div>
        </div>

        <div class="report-section">
            <h2>4. 검토 단면 리스트</h2>
            <table class="report-table" style="font-size:0.9rem;">
                <thead style="background:#f1f5f9;">
                    <tr>
                        <th style="width:25%;">구분</th>
                        <th style="width:25%;">스테이션 (Sta.)</th>
                        <th style="width:25%;">벽체 높이 (H)</th>
                        <th style="width:25%;">보강재 층수</th>
                    </tr>
                </thead>
                <tbody>
                    ${lines.reviews.map(rv => {
                        const h = lines.tow[rv.idx].z - lines.btm[rv.idx].z;
                        const ivIdx = rw.reinforcements.findIndex(i => rv.idx >= i.startIdx && rv.idx <= i.endIdx);
                        const iv = ivIdx !== -1 ? rw.reinforcements[ivIdx] : null;
                        return `<tr>
                            <td>${rv.label}</td>
                            <td>0+${rv.s.toFixed(1).padStart(5, '0')}</td>
                            <td>${h.toFixed(2)} m</td>
                            <td>${iv ? iv.grids.length : 0} 층</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>

        <div class="report-footer">
            본 보고서는 RE-Wall Planner 설계 시스템에 의해 자동 생성되었습니다.
        </div>
    `;

    overlay.classList.add('visible');
}
