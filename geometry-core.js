/**
 * RE-Wall Planner - Core Geometry Calculations
 * Shared between main application and 3D popup viewer.
 */

function getGroundZ(x, y) {
    if (!window.state || !window.state.ground) return 0;
    const g = window.state.ground;
    const xRatio = x / g.xLength;
    return g.zStart + xRatio * (g.zEnd - g.zStart);
}

/**
 * Calculate total 2D plan length of the slope alignment (horizontal distance BP→EP).
 * Used by VIP sta auto-calculation.
 */
function getSlopeLength() {
    if (!window.state || !window.state.slope) return 0;
    const path = window.state.slope.cachedPath;
    const pts   = window.state.slope.points;
    const use   = (path && path.length >= 2) ? path : pts;
    if (!use || use.length < 2) return 0;
    let len = 0;
    for (let i = 0; i < use.length - 1; i++) {
        const dx = use[i+1].x - use[i].x;
        const dy = use[i+1].y - use[i].y;
        len += Math.sqrt(dx*dx + dy*dy);
    }
    return len;
}

/**
 * Project a point (px, py) onto a polyline path.
 * Returns station (s), perpendicular distance (dist), side, and the unit normal at that station.
 */
function projectToPath(px, py, path) {
    if (!path || path.length < 2) return { s: 0, dist: 0, side: 1, normal: { x: 0, y: 1 } };
    
    let minDist = Infinity;
    let result = { s: 0, dist: 0, side: 1, normal: { x: 0, y: 1 } };
    let accumulatedS = 0;

    for (let i = 0; i < path.length - 1; i++) {
        const p1 = path[i], p2 = path[i+1];
        const dx = p2.x - p1.x, dy = p2.y - p1.y;
        const L2 = dx*dx + dy*dy;
        const segLen = Math.sqrt(L2);
        if (segLen < 0.001) continue;

        const t = ((px - p1.x) * dx + (py - p1.y) * dy) / L2;
        const actualT = Math.max(0, Math.min(1, t));
        const projX = p1.x + actualT * dx;
        const projY = p1.y + actualT * dy;
        const d2 = (px - projX)**2 + (py - projY)**2;
        const d = Math.sqrt(d2);

        if (d < minDist) {
            minDist = d;
            const cross = (px - p1.x) * dy - (py - p1.y) * dx;
            result = {
                s: accumulatedS + actualT * segLen,
                dist: d,
                side: cross >= 0 ? 1 : -1,
                normal: { x: -dy / segLen, y: dx / segLen }
            };
        }
        accumulatedS += segLen;
    }
    
    // BP/EP Extension check (Projected stationing for clipping)
    const pBP = path[0], pBP2 = path[1];
    const bpDir = { x: pBP2.x - pBP.x, y: pBP2.y - pBP.y };
    const bpLen = Math.sqrt(bpDir.x**2 + bpDir.y**2);
    const bpDot = (px - pBP.x) * bpDir.x + (py - pBP.y) * bpDir.y;
    if (bpDot < 0) {
        result.s = bpDot / bpLen; // Negative station
        result.dist = Math.sqrt((px - pBP.x)**2 + (py - pBP.y)**2);
    }
    
    const pEP = path[path.length-1], pEP1 = path[path.length-2];
    const epDir = { x: pEP.x - pEP1.x, y: pEP.y - pEP1.y };
    const epLen = Math.sqrt(epDir.x**2 + epDir.y**2);
    const epDot = (px - pEP.x) * epDir.x + (py - pEP.y) * epDir.y;
    if (epDot > 0) {
        result.s = accumulatedS + (epDot / epLen); // Beyond total station
        result.dist = Math.sqrt((px - pEP.x)**2 + (py - pEP.y)**2);
    }

    return result;
}

/**
 * Get the horizontal station (STA.) from start of slope alignment for a given plan (x, y) position.
 */
function getSlopeSta(x, y) {
    if (!window.state || !window.state.slope) return 0;
    const path = window.state.slope.cachedPath || window.state.slope.points;
    if (!path || path.length < 2) return 0;
    
    if (y === undefined) {
        // Fallback for legacy calls or 2D profile view where Y isn't provided
        // Use X-projection relative to BP-EP vector for stability in 2D
        const p1 = path[0], p2 = path[path.length-1];
        const dx = p2.x - p1.x;
        if (Math.abs(dx) < 0.001) return 0;
        const totalLen = getSlopeLength();
        return Math.max(0, Math.min(totalLen, ((x - p1.x) / dx) * totalLen));
    }
    
    return projectToPath(x, y, path).s;
}

/**
 * Compute the vertical alignment elevation at a given station (STA.) using
 * the VIP parabolic curve method (2차 포물선 종단 곡선).
 * @param {number} sta - Distance from BP along slope alignment
 * @returns {number} EL (elevation) at that station
 */
function getSlopeZProfile(sta) {
    if (!window.state || !window.state.slope) return 110;
    const s = window.state.slope;
    if (!s.vips || s.vips.length < 2) return s.startZ || 110;

    // Resolve EP station
    const totalLen = getSlopeLength();
    const vips = s.vips.map(v => ({
        ...v,
        sta: (v.sta === null || v.id === 'EP') ? totalLen : v.sta
    }));

    // Clamp sta
    const bpSta = vips[0].sta;
    const epSta = vips[vips.length - 1].sta;
    if (sta <= bpSta) return vips[0].el;
    if (sta >= epSta) return vips[vips.length - 1].el;

    // Step 1: Compute tangent grades between consecutive VIPs
    // grades[i] = slope from vips[i] to vips[i+1]
    const grades = [];
    for (let i = 0; i < vips.length - 1; i++) {
        const dSta = vips[i + 1].sta - vips[i].sta;
        grades.push(dSta > 0.0001 ? (vips[i + 1].el - vips[i].el) / dSta : 0);
    }

    // Step 2: Check if sta falls within any VIP's parabolic curve zone
    // Only interior VIPs (not BP/EP) can have L > 0
    for (let i = 1; i < vips.length - 1; i++) {
        const vip = vips[i];
        const L = vip.L || 0;
        if (L <= 0) continue;

        const vpcSta = vip.sta - L / 2;
        const vptSta = vip.sta + L / 2;

        if (sta >= vpcSta && sta <= vptSta) {
            // Incoming grade (segment before VIP)
            const g1 = grades[i - 1];
            // Outgoing grade (segment after VIP)
            const g2 = grades[i];

            // Elevation at VPC using incoming tangent line
            const yVPC = vip.el - g1 * (L / 2);
            const x = sta - vpcSta;
            return yVPC + g1 * x + ((g2 - g1) / (2 * L)) * x * x;
        }
    }

    // Step 3: Not in any curve zone → use tangent line interpolation
    for (let i = 0; i < vips.length - 1; i++) {
        if (sta >= vips[i].sta && sta <= vips[i + 1].sta) {
            return vips[i].el + grades[i] * (sta - vips[i].sta);
        }
    }

    return vips[vips.length - 1].el;
}


/**
 * Get the slope alignment elevation and Y at a given X position (Legacy 2D support)
 * or provide full station/elevation based on X, Y.
 */
function getSlopeAt(x, y) {
    if (!window.state || !window.state.slope) return { x: 0, y: 0, z: 0 };
    const s = window.state.slope;
    const path = s.cachedPath || s.points;
    if (!path || path.length < 2) return { x: 0, y: 0, z: 110 };

    if (y !== undefined) {
        const proj = projectToPath(x, y, path);
        const z = getSlopeZProfile(proj.s);
        return { s: proj.s, dist: proj.dist, side: proj.side, z };
    }

    // Baseline fallback for 2D profile drawing
    const sta = getSlopeSta(x);
    const z = getSlopeZProfile(sta);
    
    // Find approximate Y along path at this station for 2D logic
    let totalS = 0;
    for (let i = 0; i < path.length - 1; i++) {
        const p1 = path[i], p2 = path[i+1];
        const segLen = Math.sqrt((p2.x-p1.x)**2 + (p2.y-p1.y)**2);
        if (sta >= totalS && sta <= totalS + segLen + 0.001) {
            const r = (sta - totalS) / (segLen || 1);
            return { y: p1.y + r*(p2.y-p1.y), z };
        }
        totalS += segLen;
    }
    return { y: path[path.length-1].y, z };
}


/**
 * Core algorithm for 3D Embankment Generation:
 * Calculates Z at (x, y) strictly based on the transverse section (normal) of the slope alignment.
 */
function getSlopeZ(x, y) {
    if (!window.state || !window.state.slope) return 0;
    const s = window.state.slope;
    const path = s.cachedPath || s.points;
    if (!path || path.length < 2) return 0;

    const proj = projectToPath(x, y, path);
    const alignZ = getSlopeZProfile(proj.s);

    // In this app, Y increases downwards, so if dx > 0 and dy = 0, a point with y > alignY has negative cross product.
    // Thus, Embankment is side < 0, Plateau is side > 0.
    if (proj.side > 0) return alignZ;

    let currentOffset = 0; // Cumulative distance from alignment
    let currentZ = alignZ;
    const stages = s.stages;

    for (let i = 0; i < stages.length; i++) {
        const stage = stages[i];
        const stageWidth = stage.depth * stage.slope;

        if (proj.dist <= currentOffset + stageWidth) {
            const ratio = (proj.dist - currentOffset) / stageWidth;
            return currentZ - stage.depth * ratio;
        }

        currentOffset += stageWidth;
        currentZ -= stage.depth;

        if (stage.berm > 0) {
            if (proj.dist <= currentOffset + stage.berm) {
                return currentZ;
            }
            currentOffset += stage.berm;
        }
    }

    const lastStage = stages[stages.length - 1];
    const overshoot = proj.dist - currentOffset;
    return currentZ - (overshoot / lastStage.slope);
}


/**
 * Compute polyline path with circular curve interpolation at IP points.
 * Unified calculation engine for both slope and wall alignments.
 * @param {Array<{x: number, y: number, z: number, R?: number, actualR?: number}>} pts
 * @returns {Array<{x: number, y: number, z: number}>}
 */
function computePolylineWithArcs(pts) {
    if (!pts || pts.length < 2) return [];

    let fullPath = [];

    for (let i = 0; i < pts.length - 1; i++) {
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[i + 2];

        if (p2 && p2.R > 0 && p3) {
            const v1 = { x: p1.x - p2.x, y: p1.y - p2.y };
            const v2 = { x: p3.x - p2.x, y: p3.y - p2.y };
            const d1 = Math.sqrt(v1.x ** 2 + v1.y ** 2);
            const d2 = Math.sqrt(v2.x ** 2 + v2.y ** 2);
            if (d1 < 0.001 || d2 < 0.001) {
                if (i === 0) fullPath.push({ x: p1.x, y: p1.y, z: p1.z || 0 });
                fullPath.push({ x: p2.x, y: p2.y, z: p2.z || 0 });
                continue;
            }

            const nv1 = { x: v1.x / d1, y: v1.y / d1 };
            const nv2 = { x: v2.x / d2, y: v2.y / d2 };

            const cosTheta = nv1.x * nv2.x + nv1.y * nv2.y;
            const theta = Math.acos(Math.max(-1, Math.min(1, cosTheta)));
            const delta = Math.PI - theta;

            if (delta < 0.001) {
                if (i === 0) fullPath.push({ x: p1.x, y: p1.y, z: p1.z || 0 });
                fullPath.push({ x: p2.x, y: p2.y, z: p2.z || 0 });
                continue;
            }

            let TL = p2.R * Math.tan(delta / 2);
            const maxTL = Math.min(d1, d2) * 0.45;
            let actualR;
            if (TL > maxTL) {
                TL = maxTL;
                actualR = TL / Math.tan(delta / 2);
            } else {
                actualR = p2.R;
            }
            p2.actualR = actualR;

            const PC = { x: p2.x + nv1.x * TL, y: p2.y + nv1.y * TL };
            const PT = { x: p2.x + nv2.x * TL, y: p2.y + nv2.y * TL };

            const pcZRatio = (d1 - TL) / d1;
            const p1z = p1.z || 0, p2z = p2.z || 0, p3z = p3.z || 0;
            const pcZ = p1z + (p2z - p1z) * pcZRatio;

            if (i === 0) fullPath.push({ x: p1.x, y: p1.y, z: p1z });
            fullPath.push({ x: PC.x, y: PC.y, z: pcZ });

            const bisector = { x: nv1.x + nv2.x, y: nv1.y + nv2.y };
            const dBisector = Math.sqrt(bisector.x ** 2 + bisector.y ** 2);
            if (dBisector < 0.001) {
                fullPath.push({ x: PT.x, y: PT.y, z: p2z });
                continue;
            }
            const nBisector = { x: bisector.x / dBisector, y: bisector.y / dBisector };
            const distCenter = actualR / Math.cos(delta / 2);
            const Center = { x: p2.x + nBisector.x * distCenter, y: p2.y + nBisector.y * distCenter };

            const startAng = Math.atan2(PC.y - Center.y, PC.x - Center.x);
            const endAng = Math.atan2(PT.y - Center.y, PT.x - Center.x);

            let diff = endAng - startAng;
            while (diff < -Math.PI) diff += Math.PI * 2;
            while (diff > Math.PI) diff -= Math.PI * 2;

            const ptZRatio = TL / d2;
            const ptZ = p2z + (p3z - p2z) * ptZRatio;

            const segments = 20;
            for (let j = 1; j <= segments; j++) {
                const t = j / segments;
                const ang = startAng + diff * t;
                fullPath.push({
                    x: Center.x + Math.cos(ang) * actualR,
                    y: Center.y + Math.sin(ang) * actualR,
                    z: pcZ + (ptZ - pcZ) * t
                });
            }
        } else if (!p2.R || p2.R === 0 || !p3) {
            if (i === 0) fullPath.push({ x: p1.x, y: p1.y, z: p1.z || 0 });
            fullPath.push({ x: p2.x, y: p2.y, z: p2.z || 0 });
        }
    }

    return fullPath;
}

function updateCachedSlopePath() {
    if (!window.state || !window.state.slope) return;
    const s = window.state.slope;
    s.cachedPath = computePolylineWithArcs(s.points);
}

function updateCachedWallPath() {
    if (!window.state || !window.state.alignment) return;
    window.state.alignment.cachedPath = computePolylineWithArcs(window.state.alignment.points);
    if (typeof updateSectionalPlanning === 'function') {
        updateSectionalPlanning();
    }
}

function getFullWallPath() {
    return (window.state && window.state.alignment) ? window.state.alignment.cachedPath : [];
}

function getWallAt(x_query) {
    if (!window.state || !window.state.alignment) return null;
    const path = window.state.alignment.cachedPath;
    if (path.length < 2) return null;

    let hits = [];
    for (let i = 0; i < path.length - 1; i++) {
        const p1 = path[i];
        const p2 = path[i+1];
        const minX = Math.min(p1.x, p2.x);
        const maxX = Math.max(p1.x, p2.x);
        
        if (x_query >= minX - 0.001 && x_query <= maxX + 0.001) {
            // Check for vertical segments to avoid NaN
            if (Math.abs(p2.x - p1.x) < 0.0001) {
                hits.push({ y: Math.min(p1.y, p2.y), z: Math.max(p1.z, p2.z) }); 
            } else {
                const ratio = (x_query - p1.x) / (p2.x - p1.x);
                hits.push({
                    y: p1.y + ratio * (p2.y - p1.y),
                    z: p1.z + ratio * (p2.z - p1.z)
                });
            }
        }
    }

    if (hits.length === 0) return null;
    // Return the hit with minimum Y (closest to slope alignment/plateau)
    return hits.sort((a, b) => a.y - b.y)[0];
}

function getPlannedZ(x, y) {
    const gZ = getGroundZ(x, y);
    const sZ = getSlopeZ(x, y);

    if (!window.state || window.state.currentStep <= 1) return gZ;
    if (window.state.currentStep === 2) return Math.max(gZ, sZ);

    const checkWall = window.state.currentStep >= 3;
    const wall = checkWall ? getWallAt(x) : null;

    if (checkWall && wall) {
        // Behind the wall (Plateau/Fill side)
        if (y < wall.y - 0.001) {
            return Math.max(gZ, sZ);
        } else {
            // In front of the wall (Natural Ground side)
            return gZ;
        }
    }

    return Math.max(gZ, sZ);
}

function getDaylightY(x) {
    if (!window.state) return 0;
    const { y: alignY } = getSlopeAt(x);

    const checkWall = window.state.currentStep >= 3;
    const wall = checkWall ? getWallAt(x) : null;

    const step = 0.5;
    for (let y = alignY; y <= window.state.ground.yWidth; y += step) {
        const sZ = getSlopeZ(x, y);
        const gZ = getGroundZ(x, y);
        if (sZ <= gZ) return y;

        if (checkWall && wall) {
            if (y >= wall.y - 0.001) return wall.y;
        }
    }
    return window.state.ground.yWidth;
}
