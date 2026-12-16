import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

const BG_HEX = 0x152932;
const WHITE_HEX = 0xffffff;
const ORANGE_HEX = 0xe8a020;

const ICON_COUNT = 290;
const WHITE_ICON_COUNT = 228;
const ORANGE_ICON_COUNT = ICON_COUNT - WHITE_ICON_COUNT;

const G_OUTER_RADIUS = 1.0;
const G_INNER_RADIUS = 0.625 * G_OUTER_RADIUS;
const G_ARC_DEG = 318;
const G_ARC_END_RAD = -(G_ARC_DEG * Math.PI) / 180;
const G_BAR_HEIGHT = 0.32 * G_OUTER_RADIUS;
const G_BAR_TOP = 0.0;
const G_BAR_BOTTOM = -G_BAR_HEIGHT;

const HARD_TIMEOUT_MS = 7000;
const ANIM_DURATION_S = 5.0;
const BASE_TIMELINE_S = 10.3;
const TIME_SCALE = BASE_TIMELINE_S / ANIM_DURATION_S;
const FADE_START_S = 4.65;
const FADE_DURATION_S = 0.35;
const TOTAL_END_S = ANIM_DURATION_S;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);
const easeInOutCubic = (t) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
const easeOutBack = (t, s = 1.70158) => {
  const x = clamp01(t) - 1;
  return 1 + (s + 1) * x * x * x + s * x * x;
};

// Deterministic pseudo-random helper so StrictMode remounts look identical
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Merge multiple flat ShapeGeometries into one single BufferGeometry
function mergeFlatGeometries(geometries) {
  const nonIndexed = geometries.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  for (const g of nonIndexed) {
    totalVerts += g.attributes.position.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;

  for (const g of nonIndexed) {
    const pos = g.attributes.position;
    const norm = g.attributes.normal;
    positions.set(pos.array, offset * 3);
    if (norm) {
      normals.set(norm.array, offset * 3);
    } else {
      for (let i = 0; i < pos.count; i++) {
        normals[(offset + i) * 3 + 2] = 1;
      }
    }
    offset += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return merged;
}

// Crisp shopping cart silhouette geometry for InstancedMesh
function createCartIconGeometry() {
  // Basket body + handle stem
  const basket = new THREE.Shape();
  basket.moveTo(-0.048, 0.032);
  basket.lineTo(-0.030, 0.032);
  basket.lineTo(-0.022, 0.015);
  basket.lineTo(0.044, 0.015);
  basket.lineTo(0.035, -0.020);
  basket.lineTo(-0.024, -0.020);
  basket.lineTo(-0.035, 0.023);
  basket.lineTo(-0.048, 0.023);
  basket.closePath();

  // Inner basket cutout for crisp icon silhouette
  const cutout = new THREE.Path();
  cutout.moveTo(-0.018, 0.007);
  cutout.lineTo(0.033, 0.007);
  cutout.lineTo(0.028, -0.012);
  cutout.lineTo(-0.017, -0.012);
  cutout.closePath();
  basket.holes.push(cutout);

  const wheelLeft = new THREE.Shape();
  wheelLeft.absarc(-0.016, -0.031, 0.0085, 0, Math.PI * 2, false);

  const wheelRight = new THREE.Shape();
  wheelRight.absarc(0.025, -0.031, 0.0085, 0, Math.PI * 2, false);

  return mergeFlatGeometries([
    new THREE.ShapeGeometry(basket),
    new THREE.ShapeGeometry(wheelLeft, 12),
    new THREE.ShapeGeometry(wheelRight, 12),
  ]);
}

function createGArcGeometry() {
  const shape = new THREE.Shape();
  // Clockwise from 3 o'clock (0 rad) for 318 degrees
  shape.absarc(0, 0, G_OUTER_RADIUS, 0, G_ARC_END_RAD, true);
  shape.lineTo(
    G_INNER_RADIUS * Math.cos(G_ARC_END_RAD),
    G_INNER_RADIUS * Math.sin(G_ARC_END_RAD)
  );
  shape.absarc(0, 0, G_INNER_RADIUS, G_ARC_END_RAD, 0, false);
  shape.closePath();

  const depth = 0.34;
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.02,
    bevelSegments: 3,
    curveSegments: 64,
  });
  geom.translate(0, 0, -depth / 2);
  return geom;
}

function createGBarGeometry() {
  const bar = new THREE.Shape();
  bar.moveTo(0, G_BAR_BOTTOM);
  bar.lineTo(G_OUTER_RADIUS, G_BAR_BOTTOM);
  bar.lineTo(G_OUTER_RADIUS, G_BAR_TOP);
  bar.lineTo(0, G_BAR_TOP);
  bar.closePath();

  const depth = 0.36;
  const geom = new THREE.ExtrudeGeometry(bar, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.02,
    bevelSegments: 3,
  });
  geom.translate(0, 0, -depth / 2);
  return geom;
}

function sampleTargetInGArc(rand) {
  // Uniform area sampling in annulus sector [0 .. -318 deg]
  const u = rand();
  const r = Math.sqrt(
    G_INNER_RADIUS * G_INNER_RADIUS +
      u * (G_OUTER_RADIUS * G_OUTER_RADIUS - G_INNER_RADIUS * G_INNER_RADIUS)
  );
  const theta = -rand() * ((G_ARC_DEG * Math.PI) / 180);
  return {
    x: r * Math.cos(theta),
    y: r * Math.sin(theta),
  };
}

function sampleTargetInGBar(rand) {
  return {
    x: lerp(0.05, G_OUTER_RADIUS - 0.04, rand()),
    y: lerp(G_BAR_BOTTOM + 0.03, G_BAR_TOP - 0.03, rand()),
  };
}

function measureTradersLayout(gPx) {
  let capRatio = 0.71;
  let widthToFontRatio = 3.55;

  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const probeSize = 100;
      ctx.font = `700 ${probeSize}px "Outfit", sans-serif`;
      const tMetrics = ctx.measureText('T');
      if (tMetrics.actualBoundingBoxAscent > 0) {
        capRatio = tMetrics.actualBoundingBoxAscent / probeSize;
      }
      const wMetrics = ctx.measureText('Traders');
      if (wMetrics.width > 0) {
        widthToFontRatio = wMetrics.width / probeSize;
      }
    }
  } catch {
    // Use fallback typography ratios if canvas text measurement is unavailable
  }

  const fontSize = gPx / capRatio;
  const tradersWidth = fontSize * widthToFontRatio;
  const gap = Math.max(4, gPx * 0.04);
  return { fontSize, tradersWidth, gap };
}

export default function IntroScreen({ onComplete }) {
  const containerRef = useRef(null);
  const tradersWrapRef = useRef(null);
  const tradersTextRef = useRef(null);
  const overlayRef = useRef(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const [tradersStyle, setTradersStyle] = useState({
    fontSize: 64,
    leftPx: 0,
    topPx: 0,
    heightPx: 80,
    widthPx: 220,
  });

  useEffect(() => {
    let cancelled = false;
    let rafId = 0;
    let completed = false;
    let hardTimeoutId = 0;

    const finishIntro = () => {
      if (completed || cancelled) return;
      completed = true;
      window.clearTimeout(hardTimeoutId);
      onCompleteRef.current?.();
    };

    hardTimeoutId = window.setTimeout(() => {
      finishIntro();
    }, HARD_TIMEOUT_MS);

    const container = containerRef.current;
    if (!container) {
      finishIntro();
      return () => window.clearTimeout(hardTimeoutId);
    }

    let renderer;
    let scene;
    let camera;
    const disposableGeometries = [];
    const disposableMaterials = [];

    try {
      const testCanvas = document.createElement('canvas');
      const gl =
        testCanvas.getContext('webgl2') ||
        testCanvas.getContext('webgl') ||
        testCanvas.getContext('experimental-webgl');
      if (!gl) {
        finishIntro();
        return () => window.clearTimeout(hardTimeoutId);
      }

      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false,
      });
      renderer.setClearColor(BG_HEX, 1);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';

      container.replaceChildren(renderer.domElement);

      scene = new THREE.Scene();
      scene.background = new THREE.Color(BG_HEX);

      const fovDeg = 40;
      const fovRad = (fovDeg * Math.PI) / 180;
      camera = new THREE.PerspectiveCamera(fovDeg, 1, 0.1, 100);

      // Lighting for 3D G phase (kept bright enough so front face stays crisp #ffffff / #e8a020)
      const ambientLight = new THREE.AmbientLight(0xffffff, 2.2);
      scene.add(ambientLight);

      const hemiLight = new THREE.HemisphereLight(0xffffff, 0x152932, 0.9);
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
      keyLight.position.set(2.8, 3.2, 5.2);
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0xe8a020, 0.75);
      rimLight.position.set(-3.2, -1.5, 2.5);
      scene.add(rimLight);

      // Root group scaled responsively so swarm, rings, and G fit every phone and desktop screen
      const rootGroup = new THREE.Group();
      scene.add(rootGroup);

      // InstancedMesh (~290 white & #e8a020 shopping cart icons)
      const cartGeom = createCartIconGeometry();
      const cartMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 1,
      });
      disposableGeometries.push(cartGeom);
      disposableMaterials.push(cartMat);

      const instancedCarts = new THREE.InstancedMesh(cartGeom, cartMat, ICON_COUNT);
      instancedCarts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      rootGroup.add(instancedCarts);

      // Solid 3D G (white arc + orange crossbar)
      const gGroup = new THREE.Group();
      gGroup.visible = false;
      rootGroup.add(gGroup);

      const gArcGeom = createGArcGeometry();
      const gArcMat = new THREE.MeshStandardMaterial({
        color: WHITE_HEX,
        roughness: 0.35,
        metalness: 0.08,
        emissive: 0x333333,
        emissiveIntensity: 0.35,
      });
      const gArcMesh = new THREE.Mesh(gArcGeom, gArcMat);
      gGroup.add(gArcMesh);

      const gBarGeom = createGBarGeometry();
      const gBarMat = new THREE.MeshStandardMaterial({
        color: ORANGE_HEX,
        roughness: 0.32,
        metalness: 0.1,
        emissive: 0x5c3a04,
        emissiveIntensity: 0.35,
      });
      const gBarMesh = new THREE.Mesh(gBarGeom, gBarMat);
      gBarMesh.position.z = 0.004;
      gGroup.add(gBarMesh);

      disposableGeometries.push(gArcGeom, gBarGeom);
      disposableMaterials.push(gArcMat, gBarMat);

      // Expanding orange rings (1 for first pop, 2 for second pop)
      const createPopRing = () => {
        const ringGeom = new THREE.RingGeometry(0.96, 1.045, 72);
        const ringMat = new THREE.MeshBasicMaterial({
          color: ORANGE_HEX,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0,
        });
        disposableGeometries.push(ringGeom);
        disposableMaterials.push(ringMat);
        const mesh = new THREE.Mesh(ringGeom, ringMat);
        mesh.visible = false;
        mesh.position.z = 0.25;
        rootGroup.add(mesh);
        return { mesh, mat: ringMat };
      };

      const ring1 = createPopRing();
      const ring2a = createPopRing();
      const ring2b = createPopRing();

      // Particle motion trajectories
      const rand = mulberry32(20261216);
      const particles = [];
      const cWhite = new THREE.Color(WHITE_HEX);
      const cOrange = new THREE.Color(ORANGE_HEX);

      for (let i = 0; i < ICON_COUNT; i++) {
        const isOrange = i >= WHITE_ICON_COUNT;
        const fromLeft = i % 2 === 0;
        const startX = (fromLeft ? -1 : 1) * lerp(4.8, 8.2, rand());
        const startY = lerp(-2.8, 2.8, rand());
        const startZ = lerp(-0.9, 0.9, rand());

        // Bunch coordinate near origin
        const bunchAngle = rand() * Math.PI * 2;
        const bunchRadius = Math.pow(rand(), 0.6) * 0.55;
        const bunchX = Math.cos(bunchAngle) * bunchRadius;
        const bunchY = Math.sin(bunchAngle) * bunchRadius;
        const bunchZ = lerp(-0.25, 0.25, rand());

        // Burst target radially outward (kept compact inside screen bounds)
        const burstAngle = bunchAngle + lerp(-0.35, 0.35, rand());
        const burstDist = lerp(1.35, 2.75, rand());
        const burstX = Math.cos(burstAngle) * burstDist;
        const burstY = Math.sin(burstAngle) * burstDist;
        const burstZ = lerp(-1.2, 1.2, rand());

        // Swirl target inside the G shape
        const gTarget = isOrange ? sampleTargetInGBar(rand) : sampleTargetInGArc(rand);

        particles.push({
          startX,
          startY,
          startZ,
          bunchX,
          bunchY,
          bunchZ,
          burstX,
          burstY,
          burstZ,
          targetX: gTarget.x,
          targetY: gTarget.y,
          swirlPhase: rand() * Math.PI * 2,
          swirlDir: i % 2 === 0 ? 1 : -1,
          rotStart: lerp(-Math.PI, Math.PI, rand()),
          rotSpeed: lerp(-2.5, 2.5, rand()),
          scale: lerp(0.85, 1.35, rand()),
          delay: rand() * 0.25,
        });

        instancedCarts.setColorAt(i, isOrange ? cOrange : cWhite);
      }
      if (instancedCarts.instanceColor) {
        instancedCarts.instanceColor.needsUpdate = true;
      }

      // Responsive layout metrics
      let layout = {
        pxPerUnit: 100,
        gTargetWorldX: -1.5,
        gPx: 200,
        wordmarkFontSize: 80,
        wordmarkLeftOffsetPx: 0,
        wordmarkTopPx: 0,
        tradersWidthPx: 260,
        gScaleWorld: 1,
      };

      const updateResponsiveLayout = () => {
        if (cancelled || !renderer) return;
        const w = container.clientWidth || window.innerWidth;
        const h = container.clientHeight || window.innerHeight;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();

        const camZ = 7.5;
        camera.position.set(0, 0, camZ);
        camera.lookAt(0, 0, 0);

        const worldHeight = 2 * camZ * Math.tan(fovRad / 2);
        const pxPerUnit = h / worldHeight;

        // Measure reference wordmark ratio (G + gap + "Traders") at 100px G height
        const refGPx = 100;
        const refMetrics = measureTradersLayout(refGPx);
        const totalWidthPerGPx = (refGPx + refMetrics.gap + refMetrics.tradersWidth) / refGPx;

        // Fit full GTraders lockup within 84% of viewport width and 24% of viewport height
        const maxGPxByWidth = (w * 0.84) / totalWidthPerGPx;
        const maxGPxByHeight = h * 0.24;
        const targetGPx = Math.max(28, Math.min(maxGPxByWidth, maxGPxByHeight, 145));

        // Account for G diameter (2.0) + bevelSize (0.02 * 2 = 0.04)
        const gVisualUnits = 2 * G_OUTER_RADIUS + 0.04;
        const worldScale = targetGPx / (gVisualUnits * pxPerUnit);
        rootGroup.scale.setScalar(worldScale);

        const gPx = targetGPx;
        const metrics = measureTradersLayout(gPx);
        const totalWordmarkWidth = gPx + metrics.gap + metrics.tradersWidth;

        // Centre of G in pixels relative to viewport centre
        const gCenterOffsetPx = -totalWordmarkWidth / 2 + gPx / 2;
        const gTargetWorldX = gCenterOffsetPx / (pxPerUnit * worldScale);

        // Traders left edge starts right after the G + gap
        const tradersLeftPx = w / 2 + gCenterOffsetPx + gPx / 2 + metrics.gap;
        const tradersTopPx = h / 2 - gPx / 2;

        layout = {
          pxPerUnit,
          gTargetWorldX,
          gPx,
          wordmarkFontSize: metrics.fontSize,
          wordmarkLeftOffsetPx: tradersLeftPx,
          wordmarkTopPx: tradersTopPx,
          tradersWidthPx: metrics.tradersWidth + 16,
          gScaleWorld: worldScale,
        };

        setTradersStyle({
          fontSize: metrics.fontSize,
          leftPx: tradersLeftPx,
          topPx: tradersTopPx,
          heightPx: gPx,
          widthPx: metrics.tradersWidth + 16,
        });
      };

      updateResponsiveLayout();
      window.addEventListener('resize', updateResponsiveLayout);
      window.visualViewport?.addEventListener('resize', updateResponsiveLayout);
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          if (!cancelled) updateResponsiveLayout();
        }).catch(() => {});
      }

      const handleContextLost = (e) => {
        e.preventDefault();
        finishIntro();
      };
      renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

      const dummy = new THREE.Object3D();
      const startTime = performance.now();

      const updateRing = (ring, active, progress, centerX, maxScale = 2.4) => {
        if (!active) {
          ring.mesh.visible = false;
          return;
        }
        const p = clamp01(progress);
        ring.mesh.visible = true;
        ring.mesh.position.x = centerX;
        const s = lerp(0.92, maxScale, easeOutCubic(p));
        ring.mesh.scale.set(s, s, 1);
        ring.mat.opacity = (1 - easeOutCubic(p)) * 0.92;
      };

      const animate = (now) => {
        if (cancelled || completed) return;

        const realElapsed = (now - startTime) / 1000;
        const elapsed = realElapsed * TIME_SCALE;

        // 0 - 4.5s: Cart swarm animation
        if (elapsed < 4.55) {
          instancedCarts.visible = true;
          // Fade carts rapidly as solid G snaps in at 4.1-4.5s
          cartMat.opacity = elapsed < 4.05 ? 1 : clamp01(1 - (elapsed - 4.05) / 0.45);

          for (let i = 0; i < ICON_COUNT; i++) {
            const p = particles[i];
            let x = 0;
            let y = 0;
            let z = 0;
            let rot = 0;
            let sc = p.scale;

            if (elapsed < 1.35) {
              // 0 - 1.35s: Fly in from left and right and bunch in the centre
              const t = easeInOutCubic((elapsed - p.delay * 0.5) / 1.15);
              x = lerp(p.startX, p.bunchX, t);
              y = lerp(p.startY, p.bunchY, t) + Math.sin(t * Math.PI) * 0.35 * p.swirlDir;
              z = lerp(p.startZ, p.bunchZ, t);
              rot = p.rotStart * (1 - t);
            } else if (elapsed < 2.6) {
              // 1.35 - 2.6s: Tight energetic pulse, then burst apart radially
              const burstT = easeOutCubic((elapsed - 1.55) / 1.05);
              x = lerp(p.bunchX, p.burstX, burstT);
              y = lerp(p.bunchY, p.burstY, burstT);
              z = lerp(p.bunchZ, p.burstZ, burstT);
              rot = p.rotSpeed * (elapsed - 1.35);
            } else {
              // 2.6 - 4.5s: Swirl inward into exact G arc + crossbar targets
              const swirlProgress = easeInOutCubic((elapsed - 2.6) / 1.55);
              const orbitRadius = (1 - swirlProgress) * 1.4;
              const swirlAngle = p.swirlPhase + swirlProgress * Math.PI * 1.75 * p.swirlDir;
              x = lerp(p.burstX, p.targetX, swirlProgress) + Math.cos(swirlAngle) * orbitRadius * (1 - swirlProgress);
              y = lerp(p.burstY, p.targetY, swirlProgress) + Math.sin(swirlAngle) * orbitRadius * (1 - swirlProgress);
              z = lerp(p.burstZ, 0, swirlProgress);
              rot = p.rotSpeed * (1 - swirlProgress);
              sc = p.scale * lerp(1, 0.85, swirlProgress);
            }

            dummy.position.set(x, y, z);
            dummy.rotation.set(0, 0, rot);
            dummy.scale.set(sc, sc, sc);
            dummy.updateMatrix();
            instancedCarts.setMatrixAt(i, dummy.matrix);
          }
          instancedCarts.instanceMatrix.needsUpdate = true;
        } else {
          instancedCarts.visible = false;
        }

        // Solid G visibility and transforms (4.05s -> end)
        let gCenterX = 0;
        if (elapsed >= 4.05) {
          gGroup.visible = true;

          // Scale pop 1 (4.05 - 4.55s) & Scale pop 2 (6.8 - 7.7s)
          let popScale = 1;
          if (elapsed < 4.55) {
            const p1 = (elapsed - 4.05) / 0.45;
            popScale = p1 < 1 ? lerp(0.72, 1, easeOutBack(p1, 2.2)) : 1;
          } else if (elapsed >= 6.8 && elapsed < 7.7) {
            const p2 = (elapsed - 6.8) / 0.9;
            popScale = 1 + Math.sin(Math.min(1, p2 * 1.35) * Math.PI) * 0.14;
          }

          // 3D depth reveal & 360-degree spin (4.4 - 6.6s)
          let depthScale = 0.04;
          let rotY = 0;
          if (elapsed >= 4.4) {
            const depthT = easeOutCubic((elapsed - 4.4) / 0.5);
            depthScale = lerp(0.04, 1, depthT);
          }
          if (elapsed >= 4.4 && elapsed <= 6.65) {
            const spinT = easeInOutCubic((elapsed - 4.4) / 2.2);
            rotY = spinT * Math.PI * 2;
          }

          // Slide left (7.6 - 8.8s)
          if (elapsed >= 7.6) {
            const slideT = easeInOutCubic((elapsed - 7.6) / 1.15);
            gCenterX = lerp(0, layout.gTargetWorldX, slideT);
          }

          gGroup.position.set(gCenterX, 0, 0);
          gGroup.rotation.set(0, rotY, 0);
          gGroup.scale.set(popScale, popScale, depthScale);

          // Bright front-facing sheen during flat phases, natural shading during 3D spin
          const spinLightFactor = elapsed >= 4.4 && elapsed <= 6.7 ? 1 : 0;
          gArcMat.emissiveIntensity = lerp(0.55, 0.22, spinLightFactor);
          gBarMat.emissiveIntensity = lerp(0.55, 0.22, spinLightFactor);
        } else {
          gGroup.visible = false;
        }

        // First pop orange ring (4.1 - 4.75s)
        updateRing(ring1, elapsed >= 4.1 && elapsed <= 4.75, (elapsed - 4.1) / 0.65, gCenterX, 2.25);

        // Second pop two concentric orange rings (6.8 - 7.7s)
        updateRing(ring2a, elapsed >= 6.8 && elapsed <= 7.65, (elapsed - 6.8) / 0.85, gCenterX, 2.5);
        updateRing(ring2b, elapsed >= 6.96 && elapsed <= 7.75, (elapsed - 6.96) / 0.79, gCenterX, 2.05);

        // "Traders" slide out from behind the G (7.65 - 8.8s)
        if (tradersWrapRef.current && tradersTextRef.current) {
          if (elapsed >= 7.65) {
            const revealT = easeInOutCubic((elapsed - 7.65) / 1.1);
            tradersWrapRef.current.style.opacity = revealT > 0.02 ? '1' : '0';
            const slidePct = (1 - revealT) * -105;
            tradersTextRef.current.style.transform = `translate3d(${slidePct}%, 0, 0)`;
          } else {
            tradersWrapRef.current.style.opacity = '0';
            tradersTextRef.current.style.transform = 'translate3d(-105%, 0, 0)';
          }
        }

        // Fade to shop (4.65 - 5.00s real time)
        if (overlayRef.current) {
          if (realElapsed >= FADE_START_S) {
            const fadeT = clamp01((realElapsed - FADE_START_S) / FADE_DURATION_S);
            overlayRef.current.style.opacity = String(1 - fadeT);
          } else {
            overlayRef.current.style.opacity = '1';
          }
        }

        renderer.render(scene, camera);

        if (realElapsed >= TOTAL_END_S) {
          finishIntro();
          return;
        }

        rafId = window.requestAnimationFrame(animate);
      };

      rafId = window.requestAnimationFrame(animate);

      return () => {
        cancelled = true;
        window.cancelAnimationFrame(rafId);
        window.clearTimeout(hardTimeoutId);
        window.removeEventListener('resize', updateResponsiveLayout);
        window.visualViewport?.removeEventListener('resize', updateResponsiveLayout);
        renderer?.domElement?.removeEventListener('webglcontextlost', handleContextLost);

        for (const g of disposableGeometries) g.dispose();
        for (const m of disposableMaterials) m.dispose();
        if (renderer) {
          renderer.dispose();
          if (renderer.domElement && renderer.domElement.parentNode === container) {
            container.removeChild(renderer.domElement);
          }
        }
      };
    } catch {
      finishIntro();
      return () => window.clearTimeout(hardTimeoutId);
    }
  }, []);

  return (
    <div
      ref={overlayRef}
      className="gtraders-intro-overlay"
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        backgroundColor: '#152932',
        overflow: 'hidden',
        pointerEvents: 'auto',
      }}
    >
      <div
        ref={containerRef}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
        }}
      />

      <div
        ref={tradersWrapRef}
        style={{
          position: 'absolute',
          left: `${tradersStyle.leftPx}px`,
          top: `${tradersStyle.topPx}px`,
          height: `${tradersStyle.heightPx}px`,
          width: `${tradersStyle.widthPx}px`,
          overflowX: 'hidden',
          overflowY: 'visible',
          pointerEvents: 'none',
          opacity: 0,
        }}
      >
        <svg
          ref={tradersTextRef}
          width={tradersStyle.widthPx}
          height={tradersStyle.heightPx}
          viewBox={`0 0 ${Math.max(1, tradersStyle.widthPx)} ${Math.max(1, tradersStyle.heightPx)}`}
          style={{
            display: 'block',
            overflow: 'visible',
            transform: 'translate3d(-105%, 0, 0)',
            willChange: 'transform',
          }}
        >
          <text
            x="0"
            y={tradersStyle.heightPx}
            dominantBaseline="alphabetic"
            fill="#e8a020"
            style={{
              fontFamily: "'Outfit', sans-serif",
              fontWeight: 700,
              fontSize: `${tradersStyle.fontSize}px`,
              letterSpacing: '0',
            }}
          >
            Traders
          </text>
        </svg>
      </div>
    </div>
  );
}
