let scene, camera, renderer, controls;
let terrainGround, terrainFill, alignmentGroup;
let isInitialized = false;

function initThreeViewer(containerId) {
    const container = document.getElementById(containerId);
    if (!container || isInitialized) return;

    // 1. Scene & Camera
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f172a); 
    
    alignmentGroup = new THREE.Group();
    scene.add(alignmentGroup);

    camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 2000);
    camera.position.set(120, 100, 120);

    // 2. Renderer
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(renderer.domElement);

    // 3. Controls
    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    // 4. Lights
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.7);
    scene.add(ambientLight);
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
    dirLight.position.set(50, 100, 50);
    scene.add(dirLight);

    // 5. Grid
    const gridHelper = new THREE.GridHelper(500, 50, 0x334155, 0x1e293b);
    scene.add(gridHelper);

    isInitialized = true;
    animate();

    window.addEventListener('resize', () => {
        if (!container) return;
        camera.aspect = container.clientWidth / container.clientHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(container.clientWidth, container.clientHeight);
    });
}

function updateTerrain3D() {
    if (!isInitialized) return;
    const st = window.state;
    if (!st || !st.ground) return;

    // 1. Cleanup Scene
    const disposeMaterial = (m) => {
        if (!m) return;
        if (m.map) m.map.dispose();
        if (m.alphaMap) m.alphaMap.dispose();
        m.dispose();
    };

    if (terrainGround) { 
        scene.remove(terrainGround); 
        if (terrainGround.geometry) terrainGround.geometry.dispose(); 
        if (terrainGround.material) disposeMaterial(terrainGround.material);
        terrainGround = null;
    }
    if (terrainFill) { 
        scene.remove(terrainFill); 
        if (terrainFill.geometry) terrainFill.geometry.dispose(); 
        if (terrainFill.material) disposeMaterial(terrainFill.material);
        terrainFill = null;
    }
    
    const disposeObj = (obj) => {
        if (obj.children) {
            obj.children.forEach(child => disposeObj(child));
        }
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
            if (Array.isArray(obj.material)) obj.material.forEach(m => disposeMaterial(m));
            else disposeMaterial(obj.material);
        }
    };

    while(alignmentGroup.children.length > 0){ 
        const obj = alignmentGroup.children[0];
        disposeObj(obj);
        alignmentGroup.remove(obj); 
    }

    const { xLength, yWidth } = st.ground;
    const baseZ = 80;

    if (controls) controls.target.set(0, 20, 0);

    // 2. Base Ground
    const geoG = new THREE.PlaneGeometry(xLength, yWidth, 60, 40);
    geoG.rotateX(-Math.PI / 2);
    const posG = geoG.attributes.position;
    for (let i = 0; i < posG.count; i++) {
        const x = posG.getX(i) + xLength / 2, y = posG.getZ(i) + yWidth / 2;
        posG.setY(i, getGroundZ(x, y) - baseZ);
    }
    geoG.computeVertexNormals();
    terrainGround = new THREE.Mesh(geoG, new THREE.MeshStandardMaterial({ color: 0x1F524B, side: THREE.DoubleSide }));
    scene.add(terrainGround);

    // 3. Embankment Fill (HIGH-PRECISION DYNAMIC ALPHA MAPPING)
    if (st.currentStep >= 2) {
        // 3a. Generate Calibrated Alpha Map (2048x2048) for Professional Precision
        const res = 2048;
        const canvas = document.createElement('canvas');
        canvas.width = res; canvas.height = res;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'black'; ctx.fillRect(0, 0, res, res);
        
        const imageData = ctx.getImageData(0, 0, res, res);
        const data = imageData.data;
        const path = window.getFullWallPath ? window.getFullWallPath() : [];

        for (let j = 0; j < res; j++) {
            const y = (j / (res - 1)) * yWidth; 
            for (let i = 0; i < res; i++) {
                const x = (i / (res - 1)) * xLength;
                const sZ = getSlopeZ(x, y), gZ = getGroundZ(x, y);
                
                // Visibility: Only if Above-Ground
                if (sZ <= gZ + 0.1) continue;

                let alpha = 255;
                if (st.currentStep >= 3 && path.length > 1) {
                    const sPath = st.slope.cachedPath || st.slope.points;
                    const proj = projectToPath(x, y, sPath);
                    const sTotal = getSlopeLength();

                    // 1. Outside slope bounds check
                    if (proj.s < -0.01 || proj.s > sTotal + 0.01) {
                        alpha = 0;
                    } else if (proj.side > 0) {
                        // Plateau section (LEVEL) is preserved (side > 0)
                        alpha = 255; 
                    } else {
                        // Downward Slope Section (side < 0)
                        let wallSignedLAtStation = -1e6; // Initialize very negative
                        let foundWall = false;

                        for (let k = 0; k < path.length - 1; k++) {
                            const w1 = path[k], w2 = path[k+1];
                            const pW1 = projectToPath(w1.x, w1.y, sPath);
                            const pW2 = projectToPath(w2.x, w2.y, sPath);

                            const sMin = Math.min(pW1.s, pW2.s), sMax = Math.max(pW1.s, pW2.s);
                            if (proj.s >= sMin - 0.1 && proj.s <= sMax + 0.1) {
                                const ratio = (Math.abs(sMax - sMin) < 0.001) ? 0.5 : (proj.s - sMin) / (sMax - sMin);
                                const l1 = pW1.dist * pW1.side;
                                const l2 = pW2.dist * pW2.side;
                                const lInterp = (pW1.s <= pW2.s) 
                                    ? l1 + ratio * (l2 - l1)
                                    : l2 + ratio * (l1 - l2);
                                
                                // We take the closest negative wall
                                if (lInterp > wallSignedLAtStation) {
                                    wallSignedLAtStation = lInterp;
                                    foundWall = true;
                                }
                            }
                        }

                        // If no wall exists at this station, the slope naturally daylights to the ground without being cut by any wall.
                        if (foundWall) {
                            const pixelSignedL = proj.dist * proj.side; // Both are negative
                            // if pixel is more negative than wall, it is "outside" past the wall
                            if (pixelSignedL < wallSignedLAtStation) {
                                alpha = 0; // Absolute cut for opaque cutout material
                            }
                        }
                    }
                }

                // Write RGB channels for CanvasTexture (Three.js alphaMap uses grayscale intensity)
                const idx = (j * res + i) * 4;
                if (alpha === 0) {
                    data[idx] = 0; data[idx+1] = 0; data[idx+2] = 0; data[idx+3] = 255;
                } else {
                    data[idx] = 255; data[idx+1] = 255; data[idx+2] = 255; data[idx+3] = 255;
                }
            }
        }
        ctx.putImageData(imageData, 0, 0);
        const alphaTex = new THREE.CanvasTexture(canvas);
        alphaTex.magFilter = THREE.LinearFilter;
        alphaTex.minFilter = THREE.LinearFilter;
        alphaTex.wrapS = THREE.ClampToEdgeWrapping;
        alphaTex.wrapT = THREE.ClampToEdgeWrapping;

        // 3b. High-Density Plane for 3D Shape (DENSITY INCREASED for smoothness)
        const nx = 300, ny = 150;
        const geoF = new THREE.PlaneGeometry(xLength, yWidth, nx, ny);
        geoF.rotateX(-Math.PI / 2);
        const posF = geoF.attributes.position;
        for (let i = 0; i < posF.count; i++) {
            const px = posF.getX(i) + xLength / 2, py = posF.getZ(i) + yWidth / 2;
            const sZ = getSlopeZ(px, py), gZ = getGroundZ(px, py);
            
            // ELEVATION INTEGRITY: Keep full Design height (no snapping)
            // The Alpha Map handles the sharp vertical cut at the wall face.
            const finalZ = Math.max(sZ, gZ);
            
            posF.setY(i, finalZ - baseZ + 0.15); 
        }
        const matF = new THREE.MeshStandardMaterial({ 
            color: 0xD05C26, 
            side: THREE.DoubleSide,
            alphaMap: alphaTex,
            transparent: false, // Changed: Disable transparency sorting
            alphaTest: 0.5      // Hard cut logic to fix Z-fighting and ensure perfect mesh cutoff
        });
        terrainFill = new THREE.Mesh(geoF, matF);
        scene.add(terrainFill);
    }

    // 4. Wall & Foundation Structure
    if (st.currentStep >= 3) {
        const rw = st.reWall;
        const lines = rw.plannedLines;
        
        // Use planned lines if in Step 4, otherwise fallback to simple path
        let tow = lines.tow, fnd = lines.fnd, btm = lines.btm;
        
        if (!tow || tow.length < 2) {
            // Minimal fallback for Step 3
            const pth = window.getFullWallPath ? window.getFullWallPath() : [];
            let sAcc = 0;
            tow = pth.map((p, i) => {
                if (i > 0) {
                    const d = Math.sqrt((p.x-pth[i-1].x)**2 + (p.y-pth[i-1].y)**2);
                    sAcc += d;
                }
                return { s: sAcc, x: p.x, y: p.y, z: p.z };
            });
            btm = tow.map(p => ({ ...p, z: getGroundZ(p.x, p.y) }));
            fnd = btm.map(p => ({ ...p, z: p.z - 0.3 }));
        }

        const totalLen = tow[tow.length - 1].s;
        const thick = rw.blocks[rw.selectedBlockIdx].d / 1000;
        const bH = rw.blocks[rw.selectedBlockIdx].h / 1000;

        // Smooth interpolation for X, Y (path)
        const getInterpPos = (s, arr) => {
            const idx = arr.findIndex(p => p.s >= s - 0.001);
            if (idx <= 0) return arr[0];
            if (idx >= arr.length) return arr[arr.length-1];
            const p1 = arr[idx-1], p2 = arr[idx];
            const r = (s - p1.s) / (p2.s - p1.s || 1);
            return { x: p1.x + r*(p2.x-p1.x), y: p1.y + r*(p2.y-p1.y) };
        };

        // Stepped lookup for Z (planning)
        const getSteppedZ = (s, arr) => {
            let best = arr[0];
            for (let i = 0; i < arr.length; i++) {
                if (arr[i].s <= s + 0.001) best = arr[i];
                else break;
            }
            return best.z;
        };

        // --- C. Wall Planning Plane (Only for Step 3) ---
        if (st.currentStep === 3) {
            const planPos = [], planIdx = [];
            for (let i = 0; i < tow.length - 1; i++) {
                const p1 = tow[i], p2 = tow[i+1];
                const b1 = btm[i], b2 = btm[i+1];
                
                const curV = planPos.length / 3;
                planPos.push(
                    p1.x - xLength/2, p1.z - baseZ, p1.y - yWidth/2, // Top 1
                    b1.x - xLength/2, b1.z - baseZ, b1.y - yWidth/2, // Bot 1
                    p2.x - xLength/2, p2.z - baseZ, p2.y - yWidth/2, // Top 2
                    b2.x - xLength/2, b2.z - baseZ, b2.y - yWidth/2  // Bot 2
                );
                planIdx.push(curV+0, curV+1, curV+2, curV+1, curV+3, curV+2);
            }
            const planGeo = new THREE.BufferGeometry();
            planGeo.setAttribute('position', new THREE.Float32BufferAttribute(planPos, 3));
            planGeo.setIndex(planIdx); planGeo.computeVertexNormals();
            const planMat = new THREE.MeshStandardMaterial({ 
                color: 0x334155, 
                transparent: true, 
                opacity: 0.5, 
                side: THREE.DoubleSide
            });
            alignmentGroup.add(new THREE.Mesh(planGeo, planMat));
        }

        if (st.currentStep >= 4) {
            const bodyGeo = new THREE.BufferGeometry(), capGeo = new THREE.BufferGeometry(), fndGeo = new THREE.BufferGeometry();
            const bPos = [], bIdx = [], cPos = [], cIdx = [], fPos = [], fIdx = [];
            
            const bW = rw.blocks[rw.selectedBlockIdx].b / 1000;
            const fndThick = rw.foundationDepth || 0.8;
            const fndHeight = rw.foundationHeight || 0.3;
            const slope = (rw.frontSlope || 0) / 100;

        const addBox = (s1, s2, zBot, zTop, targetPos, targetIdx) => {
            const p1 = getInterpPos(s1, tow), p2 = getInterpPos(s2, tow);
            
            // Normals: Flipped to point BACKWARDS into the embankment
            const dx = p2.x - p1.x, dy = p2.y - p1.y, l = Math.sqrt(dx*dx + dy*dy) || 1;
            const nx = dy/l, nz = -dx/l;

            const xLP1 = p1.x - xLength/2, xLP2 = p2.x - xLength/2;
            const yLP1 = p1.y - yWidth/2, yLP2 = p2.y - yWidth/2;
            
// ... (rest of addBox)
            
            const elevT1 = zTop - baseZ, elevB1 = zBot - baseZ;
            const elevT2 = zTop - baseZ, elevB2 = zBot - baseZ;
            
            const shiftT1 = 0, shiftB1 = (elevT1 - elevB1) * slope;
            const shiftT2 = 0, shiftB2 = (elevT2 - elevB2) * slope;

            const startIdx = targetPos.length / 3;

            // Vertices (8 per box)
            targetPos.push(
                xLP1 + nx*shiftT1, elevT1, yLP1 + nz*shiftT1, // 0
                xLP1 + nx*shiftB1, elevB1, yLP1 + nz*shiftB1, // 1
                xLP2 + nx*shiftT2, elevT2, yLP2 + nz*shiftT2, // 2
                xLP2 + nx*shiftB2, elevB2, yLP2 + nz*shiftB2, // 3
                xLP1 + nx*(thick+shiftT1), elevT1, yLP1 + nz*(thick+shiftT1), // 4
                xLP1 + nx*(thick+shiftB1), elevB1, yLP1 + nz*(thick+shiftB1), // 5
                xLP2 + nx*(thick+shiftT2), elevT2, yLP2 + nz*(thick+shiftT2), // 6
                xLP2 + nx*(thick+shiftB2), elevB2, yLP2 + nz*(thick+shiftB2)  // 7
            );

            const v = startIdx;
            targetIdx.push(
                v+0,v+1,v+2, v+1,v+3,v+2, // Front
                v+4,v+6,v+5, v+5,v+6,v+7, // Back
                v+0,v+2,v+4, v+2,v+6,v+4, // Top
                v+1,v+5,v+3, v+3,v+5,v+7, // Bot
                v+0,v+4,v+1, v+1,v+4,v+5, // Left side
                v+2,v+3,v+6, v+3,v+7,v+6  // Right side
            );
        };

        const stepStations = (lines.reviews || []).map(rv => tow[rv.idx].s).sort((a, b) => a - b);

        const tryAddBlock = (sStart, sEnd, zOff, targetPos, targetIdx) => {
            const midS = (sStart + sEnd) / 2;
            const pBtmZ = getSteppedZ(midS, btm);
            const pTowZ = getSteppedZ(midS, tow);
            const courseBot = pBtmZ + zOff;
            const courseTop = courseBot + bH;
            if (courseBot < pTowZ - 0.01) {
                addBox(sStart, sEnd, courseBot, courseTop, targetPos, targetIdx);
                return true;
            }
            return false;
        };

        // A. Wall & Cap Staggered Blocks
        const maxCourses = Math.ceil((lines.maxHeight || 0) / bH) + 5;
        for (let c = 0; c < maxCourses; c++) {
            const zOff = c * bH;
            let activeAnywhere = false;
            const stagger = (c % 2 === 1) ? bW / 2 : 0;

            for (let s = -stagger; s < totalLen; s += bW) {
                const s1 = Math.max(0, s), s2 = Math.min(totalLen, s + bW);
                if (s2 <= s1 + 0.001) continue;

                // Check if this block straddles a step station
                const splitS = stepStations.find(st => st > s1 + 0.005 && st < s2 - 0.005);
                
                if (splitS) {
                    const a1 = tryAddBlock(s1, splitS, zOff, bPos, bIdx);
                    const a2 = tryAddBlock(splitS, s2, zOff, bPos, bIdx);
                    if (a1 || a2) activeAnywhere = true;
                } else {
                    if (tryAddBlock(s1, s2, zOff, bPos, bIdx)) activeAnywhere = true;
                }
            }
            if (!activeAnywhere && c > 0) break;
        }

        // Dedicated Cap Loop (Non-staggered, 1 course on top)
        for (let s = 0; s < totalLen; s += bW) {
            const s1 = s, s2 = Math.min(totalLen, s + bW);
            const midS = (s1 + s2) / 2;
            const pTowZ = getSteppedZ(midS, tow);
            
            let capH = 0.1;
            if (bH === 0.25) capH = 0.125;
            
            addBox(s1, s2, pTowZ, pTowZ + capH, cPos, cIdx);
        }

        // B. Stepped Foundation
        // Foundation follows the BTM line steps exactly.
        for (let i = 0; i < btm.length - 1; i++) {
            const s1 = btm[i].s, s2 = btm[i+1].s;
            const zBot = btm[i].z; // Horizontal segment
            
            const p1 = getInterpPos(s1, btm), p2 = getInterpPos(s2, btm);
            const f1Z = getSteppedZ(s1, fnd);
            const dx = p2.x - p1.x, dy = p2.y - p1.y, l = Math.sqrt(dx*dx + dy*dy) || 1;
            const nx = -dy/l, nz = dx/l;
            
            const xLP1 = p1.x - xLength/2, xLP2 = p2.x - xLength/2;
            const yLP1 = p1.y - yWidth/2, yLP2 = p2.y - yWidth/2;
            const elevT = zBot - baseZ, elevB = f1Z - baseZ;

            const off = (fndThick - thick) / 2;
            const oOut = thick + off, oIn = -off;
            const v = fPos.length / 3;

            fPos.push(
                xLP1 + nx*oIn, elevT, yLP1 + nz*oIn, xLP1 + nx*oIn, elevB, yLP1 + nz*oIn,
                xLP2 + nx*oIn, elevT, yLP2 + nz*oIn, xLP2 + nx*oIn, elevB, yLP2 + nz*oIn,
                xLP1 + nx*oOut, elevT, yLP1 + nz*oOut, xLP1 + nx*oOut, elevB, yLP1 + nz*oOut,
                xLP2 + nx*oOut, elevT, yLP2 + nz*oOut, xLP2 + nx*oOut, elevB, yLP2 + nz*oOut
            );
            fIdx.push(
                v+0,v+1,v+2, v+1,v+3,v+2, // In side
                v+4,v+6,v+5, v+5,v+6,v+7, // Out side
                v+0,v+2,v+4, v+2,v+6,v+4, // Top
                v+1,v+5,v+3, v+3,v+5,v+7, // Bot
                v+0,v+4,v+1, v+1,v+4,v+5, // Start cap
                v+2,v+3,v+6, v+3,v+7,v+6  // End cap
            );

            // Vertical Step Connector for Foundation (if next segment has different Z)
            if (i < btm.length - 2 && Math.abs(btm[i+1].z - btm[i].z) > 0.01) {
                // Add a vertical box or just rely on continuous segments?
                // For "uniform" look, we add a vertical face.
                // Simple: the next segment will start at btm[i+1].z.
                // We add a "Step" box
                const zStep1 = btm[i].z, zStep2 = btm[i+1].z;
                // ... logic for vertical face already implied if boxes share edges.
            }
        }

        bodyGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
        bodyGeo.setIndex(bIdx); bodyGeo.computeVertexNormals();
        alignmentGroup.add(new THREE.Mesh(bodyGeo, new THREE.MeshStandardMaterial({ color: 0xd1d5db }))); 

        capGeo.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
        capGeo.setIndex(cIdx); capGeo.computeVertexNormals();
        alignmentGroup.add(new THREE.Mesh(capGeo, new THREE.MeshStandardMaterial({ color: 0xef4444 })));

        fndGeo.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
        fndGeo.setIndex(fIdx); fndGeo.computeVertexNormals();
        alignmentGroup.add(new THREE.Mesh(fndGeo, new THREE.MeshStandardMaterial({ color: 0x64748b })));
        }

        // G. Reinforcements (Geogrids)
        if (st.currentStep >= 5) {
            const gridGroup = new THREE.Group();
            if (rw.reinforcements) {
            rw.reinforcements.forEach(iv => {
                const colorMap = { "6t": 0x10b981, "8t": 0xf59e0b, "10t": 0xef4444, "15t": 0x8b5cf6 };
                iv.grids.forEach(grid => {
                    const gPos = [], gIdx = [];
                    const elev = btm[iv.startIdx].z + grid.zRel - baseZ + 0.005;
                    
                    for (let i = iv.startIdx; i < iv.endIdx; i++) {
                        const s1 = tow[i].s, s2 = tow[i+1].s;
                        const zTop1 = tow[i].z, zTop2 = tow[i+1].z;
                        
                        // Only add segment if wall exists at this elevation
                        if (zTop1 < elev + baseZ - 0.05 || zTop2 < elev + baseZ - 0.05) continue;

                        const p1 = getInterpPos(s1, tow), p2 = getInterpPos(s2, tow);
                        const dx = p2.x - p1.x, dy = p2.y - p1.y, l = Math.sqrt(dx*dx + dy*dy) || 1;
                        const nx = dy/l, nz = -dx/l; // Flipped normal
                        
                        const curIdx = gPos.length / 3;
                        const L = grid.L;
                        const xLP1 = p1.x - xLength/2, xLP2 = p2.x - xLength/2;
                        const yLP1 = p1.y - yWidth/2, yLP2 = p2.y - yWidth/2;

                        // Inner edge (back of block)
                        gPos.push(xLP1 + nx*thick, elev, yLP1 + nz*thick);
                        gPos.push(xLP2 + nx*thick, elev, yLP2 + nz*thick);
                        // Outer edge (end of grid)
                        gPos.push(xLP1 + nx*(thick + L), elev, yLP1 + nz*(thick + L));
                        gPos.push(xLP2 + nx*(thick + L), elev, yLP2 + nz*(thick + L));

                        gIdx.push(curIdx+0, curIdx+2, curIdx+1, curIdx+1, curIdx+2, curIdx+3);
                    }
                    const gGeo = new THREE.BufferGeometry();
                    gGeo.setAttribute('position', new THREE.Float32BufferAttribute(gPos, 3));
                    gGeo.setIndex(gIdx); gGeo.computeVertexNormals();
                    const mat = new THREE.MeshStandardMaterial({ 
                        color: colorMap[grid.type] || 0x2563eb, 
                        transparent: true, 
                        opacity: 0.7, // Increased from 0.4
                        side: THREE.DoubleSide,
                        emissive: colorMap[grid.type] || 0x2563eb,
                        emissiveIntensity: 0.2
                    });
                    gridGroup.add(new THREE.Mesh(gGeo, mat));
                });
            });
            }
            alignmentGroup.add(gridGroup);
        }

        // H. Reinforced Earth Body (Structural Backfill Volume)
        if (st.currentStep >= 5) {
            const reBodyGroup = new THREE.Group();
            if (rw.reinforcements) {
            rw.reinforcements.forEach(iv => {
                if (iv.grids.length === 0) return;
                const gridL = iv.grids[0].L;
                const bodyL = gridL + 0.5;

                const vPos = [], vIdx = [];
                for (let i = iv.startIdx; i < iv.endIdx; i++) {
                    const s1 = tow[i].s, s2 = tow[i+1].s;
                    const p1 = getInterpPos(s1, tow), p2 = getInterpPos(s2, tow);
                    
                    const dx = p2.x - p1.x, dy = p2.y - p1.y, l = Math.sqrt(dx*dx + dy*dy) || 1;
                    const nx = dy/l, nz = -dx/l; // Backwards Normal

                    const xLP1 = p1.x - xLength/2, xLP2 = p2.x - xLength/2;
                    const yLP1 = p1.y - yWidth/2, yLP2 = p2.y - yWidth/2;

                    const zB1 = btm[i].z - baseZ, zT1 = tow[i].z - baseZ;
                    const zB2 = btm[i+1].z - baseZ, zT2 = tow[i+1].z - baseZ;

                    // Each segment is a 6-face volume (8 vertices)
                    const v = vPos.length / 3;
                    
                    // Front Face (at back of blocks)
                    vPos.push(xLP1 + nx*thick, zT1, yLP1 + nz*thick); // 0
                    vPos.push(xLP1 + nx*thick, zB1, yLP1 + nz*thick); // 1
                    vPos.push(xLP2 + nx*thick, zT2, yLP2 + nz*thick); // 2
                    vPos.push(xLP2 + nx*thick, zB2, yLP2 + nz*thick); // 3
                    
                    // Back Face (at end of RE Body)
                    vPos.push(xLP1 + nx*(thick + bodyL), zT1, yLP1 + nz*(thick + bodyL)); // 4
                    vPos.push(xLP1 + nx*(thick + bodyL), zB1, yLP1 + nz*(thick + bodyL)); // 5
                    vPos.push(xLP2 + nx*(thick + bodyL), zT2, yLP2 + nz*(thick + bodyL)); // 6
                    vPos.push(xLP2 + nx*(thick + bodyL), zB2, yLP2 + nz*(thick + bodyL)); // 7

                    vIdx.push(
                        v+0,v+1,v+2, v+1,v+3,v+2, // Front
                        v+4,v+6,v+5, v+5,v+6,v+7, // Back
                        v+0,v+2,v+4, v+2,v+6,v+4, // Top
                        v+1,v+5,v+3, v+3,v+5,v+7, // Bottom
                        v+0,v+4,v+1, v+1,v+4,v+5, // Left
                        v+2,v+3,v+6, v+3,v+7,v+6  // Right
                    );
                }
                const bGeo = new THREE.BufferGeometry();
                bGeo.setAttribute('position', new THREE.Float32BufferAttribute(vPos, 3));
                bGeo.setIndex(vIdx); bGeo.computeVertexNormals();
                const bMat = new THREE.MeshStandardMaterial({ 
                    color: 0xd4a373, 
                    transparent: true, 
                    opacity: 0.1, // Reduced slightly to make grids stand out more
                    side: THREE.DoubleSide
                });
                reBodyGroup.add(new THREE.Mesh(bGeo, bMat));
            });
            }
            alignmentGroup.add(reBodyGroup);
        }

        // Review Section Markers
        if (st.currentStep >= 6 && lines.reviews) {
            lines.reviews.forEach(rv => {
                const pt = tow[rv.idx];
                const x = pt.x - xLength / 2, z = pt.y - yWidth / 2, y = pt.z - baseZ;
                const m = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 15, 8), 
                                        new THREE.MeshStandardMaterial({ color: rv.type === 'MAX' ? 0xf59e0b : 0xffffff, transparent: true, opacity: 0.5 }));
                m.position.set(x, y + 7.5, z);
                alignmentGroup.add(m);
            });
        }
    }
}

function animate() {
    requestAnimationFrame(animate);
    if (controls) controls.update();
    if (renderer) renderer.render(scene, camera);
}

window.initThreeViewer = initThreeViewer;
window.updateTerrain3D = updateTerrain3D;

// --- State Sync for Pop-out Mode ---
const syncChannel = new BroadcastChannel('re_wall_sync');
syncChannel.onmessage = (event) => {
    console.log("3D Viewer: Received Sync Data");
    window.state = event.data;
    
    if (isInitialized) {
        // Redraw with new state
        updateTerrain3D();
    } else {
        // First initialization if needed
        initThreeViewer('three-canvas');
        updateTerrain3D();
    }
};
