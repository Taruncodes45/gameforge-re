/**
 * GameForge 3D — "Byte Dragon" Procedural Mechanical Serpent Engine (Full State Machine)
 * Zero external dependencies:
 *  - Single unified animation state machine driven directly by app state (isValid, isUnlocked, isExploded, bytes)
 *  - 104 overlapping angular armor plates along an animated 3D spline (0x10..0x77)
 *  - Mechanical Head: articulated jaw, horns, CSAV crest (0x00), cursor-tracking eyes
 *  - Floating Orange Seed Crystal (0x08) + Tail Tip Purple Checksum Seal (0x78)
 *  - Lock (1.5s), Unlock + Roar + Helix (2s), Explode + Offset Labels (1s),
 *    Tamper + Thrash + Cracked Seal (persistent), Repair + Crystal Beam + Victory Spin (2s)
 */

(function () {
  "use strict";

  const REDUCED_MOTION =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const VERT_SHADER = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute vec2 aUv;
    uniform mat4 uProj;
    uniform mat4 uView;
    uniform mat4 uModel;
    varying vec3 vNorm;
    varying vec3 vWorldPos;
    varying vec2 vUv;
    void main() {
      vec4 wp = uModel * vec4(aPos, 1.0);
      vWorldPos = wp.xyz;
      vNorm = mat3(uModel) * aNorm;
      vUv = aUv;
      gl_Position = uProj * uView * wp;
    }
  `;

  const FRAG_SHADER = `
    precision mediump float;
    uniform vec3 uColor;
    uniform vec3 uCamPos;
    uniform float uAlpha;
    uniform float uMode; // 0=PBR dark metal, 1=unlit/emissive, 2=fresnel shield dome, 3=CSAV crest texture
    uniform float uEmissive;
    uniform sampler2D uTex;
    varying vec3 vNorm;
    varying vec3 vWorldPos;
    varying vec2 vUv;

    void main() {
      if (uMode > 0.5 && uMode < 1.5) {
        gl_FragColor = vec4(uColor, uAlpha);
        return;
      }

      vec3 N = normalize(vNorm);
      vec3 V = normalize(uCamPos - vWorldPos);
      vec3 L1 = normalize(vec3(3.6, 6.4, 4.4));
      vec3 L2 = normalize(vec3(-4.2, -1.4, -3.4));
      float ndotv = max(dot(N, V), 0.0);
      float fresnel = pow(1.0 - ndotv, 2.8);

      if (uMode > 1.5 && uMode < 2.5) {
        // Shield dome: subtle translucent force barrier with glowing Fresnel rim
        float edge = clamp(0.06 + fresnel * 0.62, 0.04, 0.72) * uAlpha;
        gl_FragColor = vec4(mix(uColor, vec3(1.0, 0.65, 0.55), fresnel * 0.5), edge);
        return;
      }

      vec3 baseCol = uColor;
      if (uMode > 2.5) {
        vec4 texel = texture2D(uTex, vUv);
        baseCol = mix(uColor, texel.rgb, texel.a);
      }

      float hemi = N.y * 0.5 + 0.5;
      vec3 ambient = mix(vec3(0.06, 0.07, 0.10), vec3(0.24, 0.29, 0.36), hemi);
      float diff1 = max(dot(N, L1), 0.0);
      float diff2 = max(dot(N, L2), 0.0) * 0.32;

      vec3 H1 = normalize(L1 + V);
      vec3 H2 = normalize(L2 + V);
      float specBroad = pow(max(dot(N, H1), 0.0), 16.0) * 0.26;
      float specSharp = pow(max(dot(N, H1), 0.0), 76.0) * 0.78 + pow(max(dot(N, H2), 0.0), 28.0) * 0.18;

      vec3 lit = baseCol * (ambient + uEmissive + diff1 * 0.75 + diff2)
               + mix(baseCol, vec3(1.0, 0.96, 0.92), 0.70) * (specBroad + specSharp)
               + mix(baseCol, vec3(0.95, 0.90, 0.82), 0.32) * (fresnel * 0.42);
      lit = lit / (vec3(1.0) + lit * 0.18);
      gl_FragColor = vec4(lit, uAlpha);
    }
  `;

  /* -------- Math & Matrix Utilities -------- */
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function mat4Mul(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] =
          a[0 * 4 + r] * b[c * 4 + 0] +
          a[1 * 4 + r] * b[c * 4 + 1] +
          a[2 * 4 + r] * b[c * 4 + 2] +
          a[3 * 4 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }

  function mat4Perspective(fovRad, aspect, near, far) {
    const f = 1.0 / Math.tan(fovRad / 2);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function vecNorm(v) {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }

  function vecCross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  }

  function mat4LookAt(eye, target, up) {
    const z = vecNorm([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
    const x = vecNorm(vecCross(up, z));
    const y = vecCross(z, x);
    return new Float32Array([
      x[0], y[0], z[0], 0,
      x[1], y[1], z[1], 0,
      x[2], y[2], z[2], 0,
      -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]),
      -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]),
      -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]),
      1,
    ]);
  }

  function mat4Model(tx, ty, tz, rx, ry, rz, sx, sy, sz) {
    const cx = Math.cos(rx), sxr = Math.sin(rx);
    const cy = Math.cos(ry), syr = Math.sin(ry);
    const cz = Math.cos(rz), szr = Math.sin(rz);

    const r00 = cz * cy;
    const r01 = cz * syr * sxr - szr * cx;
    const r02 = cz * syr * cx + szr * sxr;
    const r10 = szr * cy;
    const r11 = szr * syr * sxr + cz * cx;
    const r12 = szr * syr * cx - cz * sxr;
    const r20 = -syr;
    const r21 = cy * sxr;
    const r22 = cy * cx;

    return new Float32Array([
      r00 * sx, r10 * sx, r20 * sx, 0,
      r01 * sy, r11 * sy, r21 * sy, 0,
      r02 * sz, r12 * sz, r22 * sz, 0,
      tx, ty, tz, 1,
    ]);
  }

  function mat4FromBasis(pos, forward, upHint, sx, sy, sz) {
    const f = vecNorm(forward);
    let r = vecCross(upHint, f);
    if (Math.hypot(r[0], r[1], r[2]) < 0.001) {
      r = vecCross([0, 0, 1], f);
    }
    r = vecNorm(r);
    const u = vecNorm(vecCross(f, r));
    return new Float32Array([
      r[0] * sx, r[1] * sx, r[2] * sx, 0,
      u[0] * sy, u[1] * sy, u[2] * sy, 0,
      f[0] * sz, f[1] * sz, f[2] * sz, 0,
      pos[0], pos[1], pos[2], 1,
    ]);
  }

  function projectToScreen(wx, wy, wz, proj, view, width, height) {
    const vp = mat4Mul(proj, view);
    const cx = vp[0] * wx + vp[4] * wy + vp[8] * wz + vp[12];
    const cy = vp[1] * wx + vp[5] * wy + vp[9] * wz + vp[13];
    const cw = vp[3] * wx + vp[7] * wy + vp[11] * wz + vp[15];
    if (cw <= 0.001) return null;
    return [
      (cx / cw * 0.5 + 0.5) * width,
      (-cy / cw * 0.5 + 0.5) * height,
    ];
  }

  /* -------- Procedural Geometry Builders -------- */
  function buildBoxMesh() {
    const p = [
      [-0.5,-0.5, 0.5, 0,0,1, 0,1],[ 0.5,-0.5, 0.5, 0,0,1, 1,1],[ 0.5, 0.5, 0.5, 0,0,1, 1,0],[-0.5, 0.5, 0.5, 0,0,1, 0,0],
      [ 0.5,-0.5,-0.5, 0,0,-1, 0,0],[-0.5,-0.5,-0.5, 0,0,-1, 0,0],[-0.5, 0.5,-0.5, 0,0,-1, 0,0],[ 0.5, 0.5,-0.5, 0,0,-1, 0,0],
      [-0.5, 0.5, 0.5, 0,1,0, 0,1],[ 0.5, 0.5, 0.5, 0,1,0, 1,1],[ 0.5, 0.5,-0.5, 0,1,0, 1,0],[-0.5, 0.5,-0.5, 0,1,0, 0,0],
      [-0.5,-0.5,-0.5, 0,-1,0, 0,0],[ 0.5,-0.5,-0.5, 0,-1,0, 0,0],[ 0.5,-0.5, 0.5, 0,-1,0, 0,0],[-0.5,-0.5, 0.5, 0,-1,0, 0,0],
      [ 0.5,-0.5, 0.5, 1,0,0, 0,0],[ 0.5,-0.5,-0.5, 1,0,0, 0,0],[ 0.5, 0.5,-0.5, 1,0,0, 0,0],[ 0.5, 0.5, 0.5, 1,0,0, 0,0],
      [-0.5,-0.5,-0.5,-1,0,0, 0,0],[-0.5,-0.5, 0.5,-1,0,0, 0,0],[-0.5, 0.5, 0.5,-1,0,0, 0,0],[-0.5, 0.5,-0.5,-1,0,0, 0,0],
    ];
    const verts = [];
    const idx = [];
    for (let f = 0; f < 6; f++) {
      const b = f * 4;
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    p.forEach(v => verts.push(...v));
    return { verts: new Float32Array(verts), indices: new Uint16Array(idx) };
  }

  function buildArmorPlateMesh() {
    const v = [
      [ 0.00,  0.44,  0.55],
      [ 0.56,  0.14,  0.34],
      [ 0.44, -0.34,  0.28],
      [-0.44, -0.34,  0.28],
      [-0.56,  0.14,  0.34],
      [ 0.00,  0.56, -0.58],
      [ 0.42,  0.18, -0.55],
      [ 0.30, -0.30, -0.45],
      [-0.30, -0.30, -0.45],
      [-0.42,  0.18, -0.55],
    ];
    const tris = [
      [0, 4, 1], [1, 4, 3], [1, 3, 2],
      [5, 6, 9], [6, 7, 8], [6, 8, 9],
      [0, 1, 6], [0, 6, 5],
      [0, 5, 9], [0, 9, 4],
      [1, 2, 7], [1, 7, 6],
      [4, 9, 8], [4, 8, 3],
      [2, 3, 8], [2, 8, 7],
    ];
    const verts = [];
    const idx = [];
    let k = 0;
    for (const [ia, ib, ic] of tris) {
      const a = v[ia], b = v[ib], c = v[ic];
      const n = vecNorm(vecCross(
        [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
      ));
      verts.push(...a, ...n, 0, 0, ...b, ...n, 0, 0, ...c, ...n, 0, 0);
      idx.push(k, k + 1, k + 2);
      k += 3;
    }

    const edges = [
      [0,1],[1,2],[2,3],[3,4],[4,0],
      [5,6],[6,7],[7,8],[8,9],[9,5],
      [0,5],[1,6],[4,9],
    ];
    const wire = [];
    for (const [ea, eb] of edges) {
      wire.push(...v[ea], 0, 1, 0, 0, 0, ...v[eb], 0, 1, 0, 0, 0);
    }
    return {
      verts: new Float32Array(verts),
      indices: new Uint16Array(idx),
      wire: new Float32Array(wire),
    };
  }

  function buildOctaMesh() {
    const pts = [
      [0, 1.0, 0], [0, -1.0, 0],
      [0.72, 0, 0], [-0.72, 0, 0],
      [0, 0, 0.72], [0, 0, -0.72],
    ];
    const faces = [
      [0, 4, 2], [0, 3, 4], [0, 5, 3], [0, 2, 5],
      [1, 2, 4], [1, 4, 3], [1, 3, 5], [1, 5, 2],
    ];
    const verts = [];
    const idx = [];
    let k = 0;
    for (const [ia, ib, ic] of faces) {
      const a = pts[ia], b = pts[ib], c = pts[ic];
      const n = vecNorm(vecCross(
        [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
        [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
      ));
      verts.push(...a, ...n, 0, 0, ...b, ...n, 0, 0, ...c, ...n, 0, 0);
      idx.push(k, k + 1, k + 2);
      k += 3;
    }
    return { verts: new Float32Array(verts), indices: new Uint16Array(idx) };
  }

  function buildSphereMesh(latBands = 12, lonBands = 18) {
    const verts = [];
    const idx = [];
    for (let lat = 0; lat <= latBands; lat++) {
      const theta = (lat * Math.PI) / latBands;
      const st = Math.sin(theta), ct = Math.cos(theta);
      for (let lon = 0; lon <= lonBands; lon++) {
        const phi = (lon * 2 * Math.PI) / lonBands;
        const x = Math.cos(phi) * st;
        const y = ct;
        const z = Math.sin(phi) * st;
        verts.push(x, y, z, x, y, z, lon / lonBands, lat / latBands);
      }
    }
    for (let lat = 0; lat < latBands; lat++) {
      for (let lon = 0; lon < lonBands; lon++) {
        const a = lat * (lonBands + 1) + lon;
        const b = a + lonBands + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    return { verts: new Float32Array(verts), indices: new Uint16Array(idx) };
  }

  function buildTorusRingMesh(majorR = 1.0, minorR = 0.045, majSegs = 40, minSegs = 10) {
    const verts = [];
    const idx = [];
    for (let i = 0; i <= majSegs; i++) {
      const u = (i / majSegs) * Math.PI * 2;
      const cu = Math.cos(u), su = Math.sin(u);
      for (let j = 0; j <= minSegs; j++) {
        const v = (j / minSegs) * Math.PI * 2;
        const cv = Math.cos(v), sv = Math.sin(v);
        verts.push((majorR + minorR * cv) * cu, minorR * sv, (majorR + minorR * cv) * su, cv * cu, sv, cv * su, 0, 0);
      }
    }
    for (let i = 0; i < majSegs; i++) {
      for (let j = 0; j < minSegs; j++) {
        const a = i * (minSegs + 1) + j;
        const b = (i + 1) * (minSegs + 1) + j;
        const c = (i + 1) * (minSegs + 1) + (j + 1);
        const d = i * (minSegs + 1) + (j + 1);
        idx.push(a, b, d, b, c, d);
      }
    }
    return { verts: new Float32Array(verts), indices: new Uint16Array(idx) };
  }

  function buildFloorGrid() {
    const arr = [];
    const size = 6, step = 0.85;
    for (let i = -size; i <= size; i++) {
      const p = i * step;
      const lim = size * step;
      arr.push(p, 0, -lim, 0, 1, 0, 0, 0, p, 0, lim, 0, 1, 0, 0, 0);
      arr.push(-lim, 0, p, 0, 1, 0, 0, 0, lim, 0, p, 0, 1, 0, 0, 0);
    }
    return new Float32Array(arr);
  }

  function createCsavCrestTexture(gl) {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext("2d");

    ctx.fillStyle = "#181d26";
    ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = "#2dd4bf";
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, 240, 112);

    ctx.fillStyle = "#f2f7fa";
    ctx.font = "700 66px 'IBM Plex Mono', Consolas, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("CSAV", 128, 56);

    ctx.fillStyle = "#e59a3c";
    ctx.font = "600 22px 'IBM Plex Mono', Consolas, monospace";
    ctx.fillText("0x00", 128, 102);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  function compileShader(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(s));
    }
    return s;
  }

  function createProgram(gl) {
    const prog = gl.createProgram();
    gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, VERT_SHADER));
    gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SHADER));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog));
    }
    return {
      prog,
      aPos: gl.getAttribLocation(prog, "aPos"),
      aNorm: gl.getAttribLocation(prog, "aNorm"),
      aUv: gl.getAttribLocation(prog, "aUv"),
      uProj: gl.getUniformLocation(prog, "uProj"),
      uView: gl.getUniformLocation(prog, "uView"),
      uModel: gl.getUniformLocation(prog, "uModel"),
      uColor: gl.getUniformLocation(prog, "uColor"),
      uCamPos: gl.getUniformLocation(prog, "uCamPos"),
      uAlpha: gl.getUniformLocation(prog, "uAlpha"),
      uMode: gl.getUniformLocation(prog, "uMode"),
      uEmissive: gl.getUniformLocation(prog, "uEmissive"),
      uTex: gl.getUniformLocation(prog, "uTex"),
    };
  }

  function makeVbo(gl, floatArr) {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, floatArr, gl.STATIC_DRAW);
    return buf;
  }

  function makeIbo(gl, uint16Arr) {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, uint16Arr, gl.STATIC_DRAW);
    return buf;
  }

  function bindVertexLayout(gl, loc, vbo) {
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(loc.aPos);
    gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(loc.aNorm);
    gl.vertexAttribPointer(loc.aNorm, 3, gl.FLOAT, false, 32, 12);
    if (loc.aUv >= 0) {
      gl.enableVertexAttribArray(loc.aUv);
      gl.vertexAttribPointer(loc.aUv, 2, gl.FLOAT, false, 32, 24);
    }
  }

  /* =====================================================================
   * SINGLE UNIFIED BYTE DRAGON STATE MACHINE
   * ===================================================================== */
  const state = {
    // Authoritative app state (synced from index.html)
    isValid: true,
    isUnlocked: false,
    isExploded: false,
    relicCount: 2,
    tamperedOffsets: [0x30], // Offsets currently broken when !isValid
    rawBytes: new Uint8Array(128),
    decBytes: new Uint8Array(128),

    // Continuous smooth-blending animation variables
    coilMix: 0.0,        // 0 = tight locked coil, 1 = rising unlocked helix
    explodeMix: 0.0,     // 0 = intact body, 1 = plates exploded outward along spline
    domeMix: 1.0,        // 0 = open, 1 = shield dome closed
    tamperMix: 0.0,      // 0 = intact, 1 = glitched plate & cracked tail seal (persists while !isValid)
    colorVal: 0.0,       // Per-plate color mix lives via waveFront; 0=red, 1=teal

    // Wave transition (runs across t in [0..1])
    waveActive: false,
    waveDir: 1,          // +1 = head->tail (unlock), -1 = tail->head (lock)
    waveProgress: 0.0,   // 0..1
    waveDuration: 1.5,

    // Event one-shot envelopes (smoothly decay / advance)
    roarTimer: 0.0,      // 2.0s roar & uncoil envelope
    lockHeadSnap: 0.0,   // 1.5s head snap-down envelope
    thrashTimer: 0.0,    // Tamper thrash envelope
    shockwave: 0.0,      // Expanding red tamper shockwave
    repairTimer: 0.0,    // 2.0s repair crystal beam + victory spin
    victorySpin: 0.0,    // Accumulated victory rotation
    cameraShake: 0.0,

    // Particle systems
    shatterShards: [],   // Dome shatter fragments on unlock
    sparks: [],          // Forge sparks on repair
    plateFlash: new Float32Array(104), // Save Editor edit flash per plate

    // Camera & Framing (never overrides active user drag)
    userYaw: -0.25,
    userPitch: 0.30,
    userDist: 5.9,
    camOffsetYaw: 0.0,
    camOffsetPitch: 0.0,
    camOffsetDist: 0.0,
    frameYaw: 0.0,
    framePitch: 0.0,
    frameDist: 0.0,
    frameTimer: 0.0,

    dragging: false,
    lastX: 0,
    lastY: 0,
    mouseNormX: 0,
    mouseNormY: 0,
    mouseCanvasX: -1,
    mouseCanvasY: -1,
    hoveredPlateIdx: -1,
    onCubeHover: null,
    time: 0,
    lastPerf: 0,
    initialized: false,
  };

  function setCameraFraming(dyaw, dpitch, ddist, durationSec) {
    if (REDUCED_MOTION || state.dragging) return;
    state.frameYaw = dyaw;
    state.framePitch = dpitch;
    state.frameDist = ddist;
    state.frameTimer = durationSec;
  }

  function spawnDomeShatter() {
    if (REDUCED_MOTION) return;
    state.shatterShards = Array.from({ length: 24 }, (_, i) => {
      const theta = (i / 24) * Math.PI * 2;
      const phi = ((i % 4) - 1.5) * 0.45;
      const r = 1.65;
      const vx = Math.cos(theta) * Math.cos(phi) * 0.065;
      const vy = Math.sin(phi) * 0.05 + 0.02;
      const vz = Math.sin(theta) * Math.cos(phi) * 0.065;
      return {
        x: Math.cos(theta) * Math.cos(phi) * r,
        y: Math.sin(phi) * r,
        z: Math.sin(theta) * Math.cos(phi) * r,
        vx, vy, vz,
        rx: i * 0.4, ry: i * 0.7,
        life: 1.0,
      };
    });
  }

  function spawnRepairSparks(origin) {
    if (REDUCED_MOTION) return;
    const ox = origin ? origin[0] : 0;
    const oy = origin ? origin[1] : 0;
    const oz = origin ? origin[2] : 0;
    state.sparks = Array.from({ length: 38 }, (_, i) => {
      const a = (i / 38) * Math.PI * 2 + (i % 3) * 0.2;
      const spd = 0.038 + (i % 5) * 0.012;
      return {
        x: ox, y: oy, z: oz,
        vx: Math.cos(a) * spd,
        vy: 0.028 + (i % 4) * 0.014,
        vz: Math.sin(a) * spd,
        life: 1.0,
      };
    });
  }

  function sampleDragonSpline(t, time, coilMix, thrashAmt) {
    // Blend smoothly between Tight Coil (coilMix=0) and Rising Helix (coilMix=1)
    const breath = REDUCED_MOTION ? 0 : Math.sin(time * 1.45 - t * 3.8) * 0.045 * (1 - coilMix * 0.5);
    const thrashWave = (thrashAmt > 0.01 && !REDUCED_MOTION)
      ? Math.sin(time * 24 + t * 11.0) * 0.14 * thrashAmt
      : 0;

    // Tight coil: 2.65 turns around crystal; Rising helix: 1.85 turns ascending gracefully
    const turns = lerp(2.65, 1.85, coilMix);
    const angle = lerp(0.35, -0.35, coilMix) + t * Math.PI * 2 * turns + thrashWave * 0.6;
    const baseRadius = lerp(1.06 + Math.sin(t * Math.PI) * 0.30, 1.38 - t * 0.28, coilMix);
    const radius = baseRadius + breath + thrashWave;
    const yCoil = 0.68 - t * 2.02;
    const yHelix = 1.28 - t * 2.80 + Math.sin(t * Math.PI * 2) * 0.08;
    const y = lerp(yCoil, yHelix, coilMix) + (REDUCED_MOTION ? 0 : Math.sin(time * 1.45 + t * 2.0) * 0.025) + thrashWave * 0.4;

    return [Math.cos(angle) * radius, y, Math.sin(angle) * radius];
  }

  function initByteDragonWebGL() {
    const canvas = document.getElementById("canvas3d");
    const hud = document.getElementById("hud3d");
    const stage = document.getElementById("stage3d");
    if (!canvas || !hud || !stage) return;

    const gl = canvas.getContext("webgl", { antialias: true, alpha: true });
    if (!gl) return;

    const loc = createProgram(gl);
    const csavTex = createCsavCrestTexture(gl);
    const plate = buildArmorPlateMesh();
    const box = buildBoxMesh();
    const octa = buildOctaMesh();
    const sphere = buildSphereMesh(12, 18);
    const torus = buildTorusRingMesh(1.0, 0.045, 36, 10);
    const floorGrid = buildFloorGrid();

    const plateVbo = makeVbo(gl, plate.verts);
    const plateIbo = makeIbo(gl, plate.indices);
    const plateWireVbo = makeVbo(gl, plate.wire);
    const boxVbo = makeVbo(gl, box.verts);
    const boxIbo = makeIbo(gl, box.indices);
    const octaVbo = makeVbo(gl, octa.verts);
    const octaIbo = makeIbo(gl, octa.indices);
    const sphereVbo = makeVbo(gl, sphere.verts);
    const sphereIbo = makeIbo(gl, sphere.indices);
    const torusVbo = makeVbo(gl, torus.verts);
    const torusIbo = makeIbo(gl, torus.indices);
    const floorVbo = makeVbo(gl, floorGrid);

    const embers = Array.from({ length: 36 }, (_, i) => ({
      angle: (i / 36) * Math.PI * 2,
      radius: 1.45 + (i % 5) * 0.25,
      phase: (i * 0.31) % 1.0,
      speed: 0.18 + (i % 4) * 0.05,
    }));

    stage.addEventListener("pointerdown", (e) => {
      state.dragging = true;
      state.frameTimer = 0; // User drag immediately yields camera framing
      state.lastX = e.clientX;
      state.lastY = e.clientY;
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener("pointermove", (e) => {
      const rect = stage.getBoundingClientRect();
      state.mouseCanvasX = e.clientX - rect.left;
      state.mouseCanvasY = e.clientY - rect.top;
      state.mouseNormX = (state.mouseCanvasX / Math.max(1, rect.width) - 0.5) * 2;
      state.mouseNormY = (state.mouseCanvasY / Math.max(1, rect.height) - 0.5) * 2;
      if (!state.dragging) return;
      const dx = e.clientX - state.lastX;
      const dy = e.clientY - state.lastY;
      state.lastX = e.clientX;
      state.lastY = e.clientY;
      state.userYaw -= dx * 0.0085;
      state.userPitch = clamp(state.userPitch + dy * 0.0085, -0.65, 1.05);
    });
    stage.addEventListener("pointerup", () => { state.dragging = false; });
    stage.addEventListener("pointercancel", () => { state.dragging = false; });
    stage.addEventListener("pointerleave", () => {
      state.mouseCanvasX = -1;
      state.hoveredPlateIdx = -1;
    });
    stage.addEventListener("wheel", (e) => {
      e.preventDefault();
      state.userDist = clamp(state.userDist + e.deltaY * 0.004, 3.8, 9.2);
    }, { passive: false });

    function drawMesh(vbo, ibo, count, model, color, alpha = 1.0, mode = 0.0, emissive = 0.0) {
      bindVertexLayout(gl, loc, vbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.uniformMatrix4fv(loc.uModel, false, model);
      gl.uniform3f(loc.uColor, color[0], color[1], color[2]);
      gl.uniform1f(loc.uAlpha, alpha);
      gl.uniform1f(loc.uMode, mode);
      gl.uniform1f(loc.uEmissive, emissive);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
    }

    function plateTealFactor(t) {
      if (!state.waveActive) return state.isUnlocked ? 1.0 : 0.0;
      if (state.waveDir > 0) {
        // Unlock: red-to-teal wave runs head (t=0) -> tail (t=1)
        return clamp((state.waveProgress * 1.15 - t) * 7.0, 0.0, 1.0);
      }
      // Lock: teal-to-red wave runs tail (t=1) -> head (t=0)
      const front = 1.0 - state.waveProgress * 1.15;
      return clamp((front - t) * 7.0, 0.0, 1.0);
    }

    function drawDragonScene(proj, view, camPos, isReflection = false, rectW = 600, rectH = 540) {
      const alphaMul = isReflection ? 0.18 : 1.0;

      function adjustModel(m) {
        let out = m;
        if (state.victorySpin > 0.001) {
          out = mat4Mul(mat4Model(0, 0, 0, 0, state.victorySpin, 0, 1, 1, 1), out);
        }
        if (!isReflection) return out;
        const ref = new Float32Array(out);
        ref[1] = -ref[1];
        ref[5] = -ref[5];
        ref[9] = -ref[9];
        ref[13] = -3.90 - ref[13];
        return ref;
      }

      // 1. Center Orange Seed Crystal (XOR Seed 0x08)
      const crysY = REDUCED_MOTION ? 0.08 : 0.08 + Math.sin(state.time * 1.9) * 0.06;
      const crysSpin = REDUCED_MOTION ? 0.35 : state.time * 0.85;
      const crysGlow = state.repairTimer > 0 ? 0.85 : 0.52;
      drawMesh(octaVbo, octaIbo, octa.indices.length,
        adjustModel(mat4Model(0, crysY, 0, 0.1, crysSpin, 0, 0.36, 0.56, 0.36)),
        [1.0, 0.56, 0.12], 0.98 * alphaMul, 0.0, crysGlow);

      if (!isReflection) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        drawMesh(octaVbo, octaIbo, octa.indices.length,
          adjustModel(mat4Model(0, crysY, 0, 0.1, crysSpin, 0, 0.54, 0.80, 0.54)),
          [1.0, 0.50, 0.10], 0.24 + (state.repairTimer > 0 ? 0.22 : 0.0), 1.0, 0.0);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }

      // 2. 104 Overlapping Angular Armor Plates (0x10..0x77)
      let bestDist = 20;
      let hoveredIdx = -1;
      const thrashAmt = clamp(state.thrashTimer * 1.2 + state.tamperMix * 0.22, 0.0, 1.4);
      const explodedLabels = [];
      let primaryBrokenPos = [0, 0, 0];

      for (let i = 0; i < 104; i++) {
        const t = i / 103;
        const pBase = sampleDragonSpline(t, state.time, state.coilMix, thrashAmt);
        const pNext = sampleDragonSpline(Math.min(1.0, t + 0.012), state.time, state.coilMix, thrashAmt);
        const pPrev = sampleDragonSpline(Math.max(0.0, t - 0.012), state.time, state.coilMix, thrashAmt);
        const fwd = [pPrev[0] - pNext[0], pPrev[1] - pNext[1], pPrev[2] - pNext[2]];

        // Explode Layers: plates fly outward radially while keeping sequential spline order
        const radial = vecNorm([pBase[0], pBase[1] * 0.25, pBase[2]]);
        const expDist = state.explodeMix * 0.92;
        const off = 0x10 + i;
        const isTamperedPlate = state.tamperMix > 0.05 && state.tamperedOffsets.includes(off);
        const isPrimaryTamper = off === (state.tamperedOffsets[0] || 0x30);

        let gx = 0, gy = 0, gz = 0, gRot = 0;
        if (isTamperedPlate) {
          const j = (!REDUCED_MOTION) ? Math.sin(state.time * 30 + i) * 0.06 * state.tamperMix : 0;
          gx = radial[0] * 0.34 * state.tamperMix + j;
          gy = 0.20 * state.tamperMix + j * 0.6;
          gz = radial[2] * 0.34 * state.tamperMix + j;
          gRot = 0.55 * state.tamperMix;
        }

        const p = [
          pBase[0] + radial[0] * expDist + gx,
          pBase[1] + radial[1] * expDist + gy,
          pBase[2] + radial[2] * expDist + gz,
        ];
        if (isPrimaryTamper) primaryBrokenPos = p;

        // Color driven by authoritative byte buffer (raw when locked, decrypted when unlocked)
        const activeVal = state.isUnlocked ? state.decBytes[off] : state.rawBytes[off];
        const intensity = 0.28 + (activeVal / 255) * 0.72;
        const taper = 1.0 - t * 0.42;
        const s = 0.24 * taper;
        const flash = state.plateFlash[i];

        if (!isReflection && state.mouseCanvasX >= 0) {
          const sp = projectToScreen(p[0], p[1], p[2], proj, view, rectW, rectH);
          if (sp) {
            const d = Math.hypot(sp[0] - state.mouseCanvasX, sp[1] - state.mouseCanvasY);
            if (d < bestDist) {
              bestDist = d;
              hoveredIdx = i;
            }
          }
        }

        const isHovered = !isReflection && state.hoveredPlateIdx === i;
        let mPlate = mat4FromBasis(p, fwd, [0, 1, 0], s * 1.15, s * 0.85, s * 1.45);
        if (gRot !== 0) {
          mPlate = mat4Mul(mPlate, mat4Model(0, 0, 0, gRot, gRot * 0.7, gRot * 1.2, 1, 1, 1));
        }
        mPlate = adjustModel(mPlate);

        const bodyShade = 0.08 + (activeVal / 255) * 0.09 + flash * 0.35;
        drawMesh(plateVbo, plateIbo, plate.indices.length, mPlate,
          isHovered ? [0.26, 0.22, 0.14] : (isTamperedPlate ? [0.26, 0.07, 0.09] : [bodyShade, bodyShade + 0.02, bodyShade + 0.05]),
          0.98 * alphaMul, 0.0, isHovered || flash > 0.1 ? 0.35 : 0.03);

        // Emissive edge color: blends Locked Red <-> Unlocked Teal along wave, overridden by Edit Flash or Tamper Crack
        if (!isReflection) {
          const tealMix = plateTealFactor(t);
          let er = lerp(0.98, 0.16, tealMix) * intensity;
          let eg = lerp(0.20, 0.88, tealMix) * intensity;
          let eb = lerp(0.26, 0.82, tealMix) * intensity;

          if (isTamperedPlate) {
            const flicker = REDUCED_MOTION ? 1.0 : 0.6 + 0.4 * Math.sin(state.time * 28);
            er = 1.0 * flicker; eg = 0.14; eb = 0.20;
          } else if (flash > 0.05) {
            er = lerp(er, 1.0, flash);
            eg = lerp(eg, 0.88, flash);
            eb = lerp(eb, 0.38, flash);
          } else if (isHovered) {
            er = 1.0; eg = 0.85; eb = 0.32;
          }

          bindVertexLayout(gl, loc, plateWireVbo);
          gl.uniform1f(loc.uMode, 1.0);
          gl.uniformMatrix4fv(loc.uModel, false, mPlate);
          gl.uniform3f(loc.uColor, er, eg, eb);
          gl.uniform1f(loc.uAlpha, isHovered || isTamperedPlate || flash > 0.1 ? 1.0 : 0.50 + intensity * 0.46);
          gl.drawArrays(gl.LINES, 0, plate.wire.length / 8);

          if (state.explodeMix > 0.35 && (i % 8 === 0 || isHovered || isTamperedPlate)) {
            explodedLabels.push({ pos: p, offset: off, isTampered: isTamperedPlate });
          }
        }
      }

      if (!isReflection && hoveredIdx !== state.hoveredPlateIdx) {
        state.hoveredPlateIdx = hoveredIdx;
        if (state.onCubeHover) {
          if (hoveredIdx >= 0) {
            const off = 0x10 + hoveredIdx;
            const val = state.isUnlocked ? state.decBytes[off] : state.rawBytes[off];
            state.onCubeHover(off, val, !state.isUnlocked);
          } else {
            state.onCubeHover(null, null, !state.isUnlocked);
          }
        }
      }

      // 3. Mechanical Dragon Head (0x00)
      const neckPos = sampleDragonSpline(0.0, state.time, state.coilMix, thrashAmt);
      const camDir = vecNorm([camPos[0] - neckPos[0], (camPos[1] - neckPos[1]) * 0.35, camPos[2] - neckPos[2]]);
      // Head pitches down on Lock (lockHeadSnap) and rears up on Roar (roarTimer)
      const roarLift = state.roarTimer > 0 ? Math.sin(state.roarTimer * Math.PI) * 0.42 : 0;
      const snapDown = state.lockHeadSnap > 0 ? -Math.sin(state.lockHeadSnap * Math.PI) * 0.45 : -0.10 * (1 - state.coilMix);
      const headLook = vecNorm([
        camDir[0] + state.mouseNormX * 0.24,
        camDir[1] - state.mouseNormY * 0.16 + roarLift + snapDown,
        camDir[2],
      ]);
      const headBasis = mat4FromBasis(neckPos, headLook, [0, 1, 0], 1, 1, 1);

      function headPart(lx, ly, lz, rx, ry, rz, sx, sy, sz, vbo, ibo, count, col, mode = 0.0, emissive = 0.0) {
        const local = mat4Model(lx, ly, lz, rx, ry, rz, sx, sy, sz);
        drawMesh(vbo, ibo, count, adjustModel(mat4Mul(headBasis, local)), col, 0.98 * alphaMul, mode, emissive);
      }

      headPart(0, 0.08, 0.12, 0.12, 0, 0, 0.42, 0.24, 0.62, boxVbo, boxIbo, box.indices.length, [0.13, 0.16, 0.22], 0, 0.06);
      headPart(0, 0.05, 0.46, 0.08, 0, 0, 0.26, 0.16, 0.32, boxVbo, boxIbo, box.indices.length, [0.16, 0.19, 0.26], 0, 0.08);

      // Articulated Jaw: opens wide on Roar!
      const roarJaw = state.roarTimer > 0 ? Math.sin(state.roarTimer * Math.PI) * 0.56 : 0;
      const jawOpen = (REDUCED_MOTION ? 0.14 : 0.12 + Math.sin(state.time * 1.45) * 0.04) + roarJaw;
      headPart(0, -0.10 - jawOpen * 0.25, 0.24, jawOpen, 0, 0, 0.30, 0.11, 0.56, boxVbo, boxIbo, box.indices.length, [0.10, 0.12, 0.17], 0, 0.04);

      const throatCol = state.isUnlocked ? [0.20, 0.95, 0.84] : [1.0, 0.42, 0.14];
      headPart(0, -0.02, 0.20, 0, 0, 0, 0.16, 0.08 + roarJaw * 0.14, 0.24, octaVbo, octaIbo, octa.indices.length, throatCol, 0, 0.72 + roarJaw * 0.5);

      for (const side of [-1, 1]) {
        headPart(side * 0.22, 0.24, -0.26, -0.38, side * 0.28, side * -0.15, 0.09, 0.11, 0.68, boxVbo, boxIbo, box.indices.length, [0.22, 0.26, 0.34], 0, 0.12);
        headPart(side * 0.30, 0.34, -0.58, -0.22, side * 0.36, side * -0.20, 0.05, 0.06, 0.36, octaVbo, octaIbo, octa.indices.length, state.isUnlocked ? [0.22, 0.92, 0.82] : [0.95, 0.35, 0.22], 0, 0.48);
        headPart(side * 0.24, -0.02, -0.04, 0.0, side * 0.35, 0, 0.08, 0.10, 0.34, boxVbo, boxIbo, box.indices.length, [0.16, 0.20, 0.28], 0, 0.08);
      }

      // CSAV Crest (Header 0x00)
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, csavTex);
      gl.uniform1i(loc.uTex, 0);
      headPart(0, 0.25, 0.14, -0.32, 0, 0, 0.36, 0.18, 0.06, boxVbo, boxIbo, box.indices.length, [0.40, 0.46, 0.56], 3.0, 0.22);

      // Cursor-tracking Eyes
      const eyeTrackX = state.mouseNormX * 0.032;
      const eyeTrackY = -state.mouseNormY * 0.024;
      const eyeCol = state.isUnlocked ? [0.22, 0.96, 0.86] : [1.0, 0.32, 0.24];
      for (const side of [-1, 1]) {
        headPart(side * 0.18, 0.11, 0.30, 0, side * 0.22, 0, 0.08, 0.06, 0.10, boxVbo, boxIbo, box.indices.length, [0.05, 0.06, 0.08], 0, 0.0);
        headPart(side * 0.18 + eyeTrackX, 0.11 + eyeTrackY, 0.345, 0, 0, 0, 0.042, 0.042, 0.042, octaVbo, octaIbo, octa.indices.length, eyeCol, 1.0, 0.0);
      }

      // 4. Tail Tip: Purple Checksum Seal (0x78) — cracks & splits apart when tampered!
      const tailPos = sampleDragonSpline(1.0, state.time, state.coilMix, thrashAmt);
      const tailPrev = sampleDragonSpline(0.985, state.time, state.coilMix, thrashAmt);
      const tailFwd = [tailPos[0] - tailPrev[0], tailPos[1] - tailPrev[1], tailPos[2] - tailPrev[2]];
      const tailMat = adjustModel(mat4FromBasis(tailPos, tailFwd, [0, 1, 0], 1, 1, 1));
      const crack = state.tamperMix;
      const sealFlash = (crack > 0.1 && !REDUCED_MOTION) ? (0.5 + 0.5 * Math.sin(state.time * 14)) : crack;
      const sealCol = [lerp(0.66, 1.0, sealFlash), lerp(0.38, 0.18, sealFlash), lerp(0.98, 0.24, sealFlash)];

      // Split tail crystal into two halves when cracked
      for (const side of [-1, 1]) {
        const sep = side * crack * 0.18;
        drawMesh(octaVbo, octaIbo, octa.indices.length,
          mat4Mul(tailMat, mat4Model(sep, sep * 0.4, 0.14 + crack * 0.08, crack * 0.4 * side, 0, crack * 0.5 * side, 0.12, 0.18, 0.30)),
          sealCol, 0.98 * alphaMul, 0.0, 0.48 + sealFlash * 0.4);
      }
      // Split tail seal ring halves
      drawMesh(torusVbo, torusIbo, torus.indices.length,
        mat4Mul(tailMat, mat4Model(crack * 0.12, 0, 0.04, Math.PI / 2 + crack * 0.35, 0, crack * 0.3, 0.23 + crack * 0.08, 0.23, 0.23)),
        sealCol, 0.92 * alphaMul, 0.0, 0.38);

      // 5. Repair Crystal Beam (0x08 -> broken plate)
      if (!isReflection && state.repairTimer > 0.05) {
        const beamLife = clamp(state.repairTimer / 1.1, 0, 1);
        const start = [0, crysY, 0];
        const end = primaryBrokenPos;
        const delta = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
        const dist = Math.hypot(delta[0], delta[1], delta[2]) || 0.1;
        const mid = [(start[0] + end[0]) * 0.5, (start[1] + end[1]) * 0.5, (start[2] + end[2]) * 0.5];
        const beamMat = adjustModel(mat4FromBasis(mid, delta, [0, 1, 0], 0.055 * beamLife, 0.055 * beamLife, dist));
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        drawMesh(boxVbo, boxIbo, box.indices.length, beamMat, [1.0, 0.72, 0.24], 0.92 * beamLife, 1.0, 0.0);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }

      // 6. Shield Dome (closes smoothly when Locked; shatters outward on Unlock!)
      if (!isReflection && state.domeMix > 0.02) {
        gl.depthMask(false);
        drawMesh(sphereVbo, sphereIbo, sphere.indices.length,
          adjustModel(mat4Model(0, -0.25, 0, 0, state.time * 0.12, 0, 1.88, 1.65, 1.88)),
          [0.98, 0.24, 0.28], state.domeMix * 0.85, 2.0, 0.0);
        gl.depthMask(true);
      }

      if (!isReflection && state.shatterShards.length > 0) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        for (const sh of state.shatterShards) {
          drawMesh(octaVbo, octaIbo, octa.indices.length,
            mat4Model(sh.x, sh.y, sh.z, sh.rx, sh.ry, 0, 0.12 * sh.life, 0.16 * sh.life, 0.04),
            [0.98, 0.36, 0.34], sh.life * 0.9, 1.0, 0.0);
        }
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }

      // 7. Tamper Red Shockwave Ring
      if (!isReflection && state.shockwave > 0.02) {
        const prog = 1.0 - state.shockwave;
        const sr = 0.6 + prog * 2.5;
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        drawMesh(torusVbo, torusIbo, torus.indices.length,
          mat4Model(0, -0.35, 0, 0.1, state.time * 3, 0, sr, 0.6, sr),
          [1.0, 0.18, 0.24], state.shockwave * 0.92, 1.0, 0.0);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }

      // 8. Repair Sparks + Rising Forge Embers
      if (!isReflection) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        for (const sp of state.sparks) {
          drawMesh(octaVbo, octaIbo, octa.indices.length,
            mat4Model(sp.x, sp.y, sp.z, state.time * 5, state.time * 4, 0, 0.05, 0.09, 0.05),
            [1.0, 0.78, 0.28], sp.life, 1.0, 0.0);
        }
        for (const em of embers) {
          const cycle = (em.phase + (REDUCED_MOTION ? 0 : state.time * em.speed)) % 1.0;
          const a = em.angle + cycle * 1.2;
          const rad = em.radius * (1.0 - cycle * 0.18);
          const py = -1.6 + cycle * 3.1;
          const col = !state.isValid ? [1.0, 0.22, 0.28] : (state.isUnlocked ? [0.20, 0.88, 0.80] : [1.0, 0.56, 0.18]);
          drawMesh(octaVbo, octaIbo, octa.indices.length,
            mat4Model(Math.cos(a) * rad, py, Math.sin(a) * rad, state.time, a, 0, 0.036, 0.036, 0.036),
            col, Math.sin(cycle * Math.PI) * 0.70, 1.0, 0.0);
        }
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }

      return { neckPos, tailPos, midPos: sampleDragonSpline(0.45, state.time, state.coilMix, thrashAmt), explodedLabels };
    }

    function stepStateMachine(dt) {
      if (!REDUCED_MOTION) {
        state.time += dt;
        if (!state.dragging) state.userYaw += 0.0020;
      }

      // Smoothly blend core states (never snap!)
      const coilRate = state.isUnlocked ? dt / 1.15 : dt / 0.85;
      state.coilMix = lerp(state.coilMix, state.isUnlocked ? 1.0 : 0.0, clamp(coilRate * 2.2, 0.03, 0.25));
      state.explodeMix = lerp(state.explodeMix, state.isExploded ? 1.0 : 0.0, clamp(dt * 4.5, 0.05, 0.28));
      state.domeMix = lerp(state.domeMix, state.isUnlocked ? 0.0 : 0.58, clamp(dt * 3.2, 0.04, 0.22));
      state.tamperMix = lerp(state.tamperMix, state.isValid ? 0.0 : 1.0, clamp(dt * 5.0, 0.05, 0.25));

      // Color Wave
      if (state.waveActive) {
        state.waveProgress += dt / state.waveDuration;
        if (state.waveProgress >= 1.0) {
          state.waveProgress = 1.0;
          state.waveActive = false;
        }
      }

      // One-shot timers
      if (state.roarTimer > 0) state.roarTimer = Math.max(0, state.roarTimer - dt / 1.3);
      if (state.lockHeadSnap > 0) state.lockHeadSnap = Math.max(0, state.lockHeadSnap - dt / 1.1);
      if (state.thrashTimer > 0) state.thrashTimer = Math.max(0, state.thrashTimer - dt / 1.2);
      if (state.shockwave > 0) state.shockwave = Math.max(0, state.shockwave - dt / 0.85);
      if (state.cameraShake > 0) state.cameraShake = Math.max(0, state.cameraShake - dt / 0.9);
      if (state.repairTimer > 0) {
        state.repairTimer = Math.max(0, state.repairTimer - dt);
        const spinProg = 1.0 - state.repairTimer / 2.0;
        state.victorySpin = Math.sin(clamp(spinProg, 0, 1) * Math.PI * 0.5) * Math.PI * 2;
      } else {
        state.victorySpin = 0;
      }

      // Edit plate flashes
      for (let i = 0; i < 104; i++) {
        if (state.plateFlash[i] > 0) state.plateFlash[i] = Math.max(0, state.plateFlash[i] - dt * 1.4);
      }

      // Shatter shards & Repair sparks
      for (let i = state.shatterShards.length - 1; i >= 0; i--) {
        const sh = state.shatterShards[i];
        sh.x += sh.vx; sh.y += sh.vy; sh.z += sh.vz;
        sh.vy -= 0.0022;
        sh.rx += 0.08; sh.ry += 0.06;
        sh.life -= dt * 1.2;
        if (sh.life <= 0) state.shatterShards.splice(i, 1);
      }
      for (let i = state.sparks.length - 1; i >= 0; i--) {
        const sp = state.sparks[i];
        sp.x += sp.vx; sp.y += sp.vy; sp.z += sp.vz;
        sp.vy -= 0.0022;
        sp.life -= dt * 0.9;
        if (sp.life <= 0) state.sparks.splice(i, 1);
      }

      // Smooth Camera Framing + Return
      if (state.frameTimer > 0 && !state.dragging) {
        state.frameTimer = Math.max(0, state.frameTimer - dt);
        state.camOffsetYaw = lerp(state.camOffsetYaw, state.frameYaw, 0.08);
        state.camOffsetPitch = lerp(state.camOffsetPitch, state.framePitch, 0.08);
        state.camOffsetDist = lerp(state.camOffsetDist, state.frameDist, 0.08);
      } else {
        state.camOffsetYaw = lerp(state.camOffsetYaw, 0, 0.06);
        state.camOffsetPitch = lerp(state.camOffsetPitch, 0, 0.06);
        state.camOffsetDist = lerp(state.camOffsetDist, 0, 0.06);
      }
    }

    function frame(now) {
      const dt = state.lastPerf ? Math.min(0.05, (now - state.lastPerf) / 1000) : 0.016;
      state.lastPerf = now;
      stepStateMachine(dt);

      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const pw = Math.round(rect.width * dpr);
        const ph = Math.round(rect.height * dpr);
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw; canvas.height = ph;
          hud.width = pw; hud.height = ph;
        }

        gl.viewport(0, 0, pw, ph);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(loc.prog);

        const yaw = state.userYaw + state.camOffsetYaw;
        const pitch = clamp(state.userPitch + state.camOffsetPitch, -0.65, 1.15);
        const dist = clamp(state.userDist + state.camOffsetDist, 3.6, 9.6);
        const shakeX = (!REDUCED_MOTION && state.cameraShake > 0) ? Math.sin(state.time * 52) * 0.08 * state.cameraShake : 0;
        const shakeY = (!REDUCED_MOTION && state.cameraShake > 0) ? Math.cos(state.time * 47) * 0.07 * state.cameraShake : 0;

        const camX = Math.sin(yaw) * Math.cos(pitch) * dist + shakeX;
        const camY = Math.sin(pitch) * dist + 0.12 + shakeY;
        const camZ = Math.cos(yaw) * Math.cos(pitch) * dist;
        const proj = mat4Perspective((42 * Math.PI) / 180, rect.width / rect.height, 0.1, 40.0);
        const view = mat4LookAt([camX, camY, camZ], [shakeX * 0.5, -0.15 + shakeY * 0.5, 0], [0, 1, 0]);

        gl.uniformMatrix4fv(loc.uProj, false, proj);
        gl.uniformMatrix4fv(loc.uView, false, view);
        gl.uniform3f(loc.uCamPos, camX, camY, camZ);

        // Pass 1: Floor reflection
        drawDragonScene(proj, view, [camX, camY, camZ], true, rect.width, rect.height);

        // Pass 2: Reflective floor & grid
        drawMesh(boxVbo, boxIbo, box.indices.length,
          mat4Model(0, -1.96, 0, 0, 0, 0, 7.6, 0.02, 7.6),
          [0.04, 0.05, 0.08], 0.72, 0.0, 0.0);
        bindVertexLayout(gl, loc, floorVbo);
        gl.uniform1f(loc.uMode, 1.0);
        gl.uniformMatrix4fv(loc.uModel, false, mat4Model(0, -1.94, 0, 0, 0, 0, 1, 1, 1));
        gl.uniform3f(loc.uColor, 0.16, 0.46, 0.54);
        gl.uniform1f(loc.uAlpha, 0.18);
        gl.drawArrays(gl.LINES, 0, floorGrid.length / 8);

        // Pass 3: Main Byte Dragon
        const info = drawDragonScene(proj, view, [camX, camY, camZ], false, rect.width, rect.height);

        // Pass 4: HUD Leader Callouts + Exploded Plate Offset Labels
        const hctx = hud.getContext("2d");
        hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        hctx.clearRect(0, 0, rect.width, rect.height);
        hctx.font = "500 11px 'IBM Plex Mono', Consolas, monospace";

        if (state.explodeMix > 0.35 && info.explodedLabels.length > 0) {
          hctx.font = "600 10px 'IBM Plex Mono', Consolas, monospace";
          for (const lbl of info.explodedLabels) {
            const sp = projectToScreen(lbl.pos[0], lbl.pos[1], lbl.pos[2], proj, view, rect.width, rect.height);
            if (!sp) continue;
            const txt = "0x" + lbl.offset.toString(16).padStart(2, "0").toUpperCase();
            hctx.fillStyle = lbl.isTampered ? "rgba(248, 113, 113, 0.92)" : "rgba(12, 18, 28, 0.85)";
            hctx.fillRect(sp[0] - 16, sp[1] - 18, 32, 15);
            hctx.strokeStyle = lbl.isTampered ? "#f87171" : "#2dd4bf";
            hctx.strokeRect(sp[0] - 16, sp[1] - 18, 32, 15);
            hctx.fillStyle = "#eef4ff";
            hctx.fillText(txt, sp[0] - 13, sp[1] - 7);
          }
          hctx.font = "500 11px 'IBM Plex Mono', Consolas, monospace";
        }

        const callouts = [
          { pos: info.neckPos, side: -1, col: "#2dd4bf", text: "CSAV CREST (0x00)" },
          { pos: [0, 0.08, 0], side: 1, col: "#e59a3c", text: "SEED CRYSTAL (0x08)" },
          { pos: info.midPos, side: -1, col: state.isUnlocked ? "#34d399" : "#f87171", text: state.isUnlocked ? "HELIX UNLOCKED" : "COIL SHIELDED" },
          { pos: info.tailPos, side: 1, col: state.isValid ? "#a78bfa" : "#f87171", text: state.isValid ? "TAIL SEAL (0x78)" : "SEAL CRACKED" },
        ];

        for (const c of callouts) {
          const anchor = projectToScreen(c.pos[0], c.pos[1], c.pos[2], proj, view, rect.width, rect.height);
          if (!anchor) continue;
          const [ax, ay] = anchor;
          const tw = hctx.measureText(c.text).width + 14;
          const edgeX = c.side < 0 ? 14 : rect.width - tw - 14;
          const ly = clamp(ay, 26, rect.height - 34);

          hctx.beginPath();
          hctx.moveTo(ax, ay);
          hctx.lineTo(c.side < 0 ? edgeX + tw : edgeX, ly);
          hctx.strokeStyle = c.col;
          hctx.globalAlpha = 0.55;
          hctx.lineWidth = 1.15;
          hctx.stroke();

          hctx.beginPath();
          hctx.arc(ax, ay, 3, 0, Math.PI * 2);
          hctx.fillStyle = c.col;
          hctx.globalAlpha = 0.95;
          hctx.fill();

          hctx.globalAlpha = 1;
          hctx.fillStyle = "rgba(8, 10, 15, 0.88)";
          hctx.fillRect(edgeX, ly - 10, tw, 20);
          hctx.strokeStyle = c.col;
          hctx.strokeRect(edgeX, ly - 10, tw, 20);
          hctx.fillStyle = "#eef4ff";
          hctx.fillText(c.text, edgeX + 7, ly + 3.5);
        }
      }
      requestAnimationFrame(frame);
    }

    requestAnimationFrame(frame);
  }

  function initGameForgeRelic() {
    const canvas = document.getElementById("relic3d");
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { antialias: true, alpha: true });
    if (!gl) return;

    const loc = createProgram(gl);
    const octa = buildOctaMesh();
    const box = buildBoxMesh();
    const octaVbo = makeVbo(gl, octa.verts);
    const octaIbo = makeIbo(gl, octa.indices);
    const boxVbo = makeVbo(gl, box.verts);
    const boxIbo = makeIbo(gl, box.indices);

    function frame() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = 112, H = 112;
      if (canvas.width !== W * dpr) {
        canvas.width = W * dpr;
        canvas.height = H * dpr;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(loc.prog);

      const proj = mat4Perspective((42 * Math.PI) / 180, 1, 0.1, 20);
      const view = mat4LookAt([0, 0.72, 3.6], [0, 0, 0], [0, 1, 0]);
      gl.uniformMatrix4fv(loc.uProj, false, proj);
      gl.uniformMatrix4fv(loc.uView, false, view);
      gl.uniform3f(loc.uCamPos, 0, 0.72, 3.6);

      const gemCol = !state.isValid
        ? [0.96, 0.24, 0.37]
        : (state.relicCount >= 5 ? [0.90, 0.62, 0.22] : [0.18, 0.83, 0.75]);
      const spin = REDUCED_MOTION ? 0.5 : state.time * 1.1;
      const bob = REDUCED_MOTION ? 0 : Math.sin(state.time * 2) * 0.05;

      bindVertexLayout(gl, loc, octaVbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, octaIbo);
      gl.uniform1f(loc.uMode, 0.0);
      gl.uniform1f(loc.uEmissive, 0.25);
      gl.uniformMatrix4fv(loc.uModel, false, mat4Model(0, bob + 0.16, 0, 0.15, spin, 0, 0.36, 0.90, 0.16));
      gl.uniform3f(loc.uColor, gemCol[0], gemCol[1], gemCol[2]);
      gl.uniform1f(loc.uAlpha, 0.96);
      gl.drawElements(gl.TRIANGLES, octa.indices.length, gl.UNSIGNED_SHORT, 0);

      bindVertexLayout(gl, loc, boxVbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, boxIbo);
      gl.uniformMatrix4fv(loc.uModel, false, mat4Model(0, bob - 0.30, 0, 0.15, spin, 0, 0.84, 0.12, 0.18));
      gl.uniform3f(loc.uColor, 0.92, 0.68, 0.24);
      gl.uniform1f(loc.uAlpha, 0.96);
      gl.drawElements(gl.TRIANGLES, box.indices.length, gl.UNSIGNED_SHORT, 0);

      requestAnimationFrame(frame);
    }

    requestAnimationFrame(frame);
  }

  function initBackdropWebGL() {
    const canvas = document.getElementById("bg3d");
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { antialias: true, alpha: true });
    if (!gl) return;

    const loc = createProgram(gl);
    const octa = buildOctaMesh();
    const torus = buildTorusRingMesh(1.0, 0.016, 48, 8);
    const floor = buildFloorGrid();

    const octaVbo = makeVbo(gl, octa.verts);
    const octaIbo = makeIbo(gl, octa.indices);
    const torusVbo = makeVbo(gl, torus.verts);
    const torusIbo = makeIbo(gl, torus.indices);
    const floorVbo = makeVbo(gl, floor);

    const shards = Array.from({ length: 28 }, (_, i) => ({
      x: ((i * 73) % 100 - 50) * 0.24,
      y: ((i * 41) % 100 - 50) * 0.16,
      z: -4.0 - (i % 7) * 1.4,
      scale: 0.07 + (i % 4) * 0.04,
      speed: 0.3 + (i % 5) * 0.12,
      molten: i % 3 === 0,
    }));

    const SECTION_CAMERAS = {
      hero:         { cx: 0.0,  cy: 1.3,  cz: 6.8,  tx: 0.0,  ty: 0.0,  ringTilt: 0.50, align: 0.0 },
      studio:       { cx: -1.4, cy: 0.2,  cz: 4.9,  tx: 0.4,  ty: -0.4, ringTilt: 0.15, align: 0.25 },
      architecture: { cx: 1.6,  cy: -0.6, cz: 5.3,  tx: -0.2, ty: -0.8, ringTilt: 1.05, align: 1.0 },
      guidebook:    { cx: -0.8, cy: -1.2, cz: 6.2,  tx: 0.0,  ty: -1.2, ringTilt: -0.65, align: 0.4 },
    };
    let activeSection = "hero";
    const bgCam = { cx: 0, cy: 1.3, cz: 6.8, tx: 0, ty: 0, ringTilt: 0.5, align: 0 };

    window.__gameForgeSetSection = (id) => {
      if (SECTION_CAMERAS[id]) activeSection = id;
    };

    let mouseX = 0, mouseY = 0, curX = 0, curY = 0;
    window.addEventListener("pointermove", (e) => {
      mouseX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      mouseY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    });

    function frame() {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const pw = Math.round(window.innerWidth * dpr);
      const ph = Math.round(window.innerHeight * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }

      if (!REDUCED_MOTION) {
        curX += (mouseX - curX) * 0.05;
        curY += (mouseY - curY) * 0.05;
      }
      const targetCam = SECTION_CAMERAS[activeSection] || SECTION_CAMERAS.hero;
      bgCam.cx += (targetCam.cx - bgCam.cx) * 0.045;
      bgCam.cy += (targetCam.cy - bgCam.cy) * 0.045;
      bgCam.cz += (targetCam.cz - bgCam.cz) * 0.045;
      bgCam.tx += (targetCam.tx - bgCam.tx) * 0.045;
      bgCam.ty += (targetCam.ty - bgCam.ty) * 0.045;
      bgCam.ringTilt += (targetCam.ringTilt - bgCam.ringTilt) * 0.045;
      bgCam.align += (targetCam.align - bgCam.align) * 0.045;

      const scrollRatio = Math.min(1, window.scrollY / Math.max(1, document.body.scrollHeight - window.innerHeight));

      gl.viewport(0, 0, pw, ph);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(loc.prog);

      const camPos = [bgCam.cx + curX * 0.7, bgCam.cy - curY * 0.35, bgCam.cz];
      const proj = mat4Perspective((48 * Math.PI) / 180, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 45);
      const view = mat4LookAt(camPos, [bgCam.tx, bgCam.ty, -4.0], [0, 1, 0]);

      gl.uniformMatrix4fv(loc.uProj, false, proj);
      gl.uniformMatrix4fv(loc.uView, false, view);
      gl.uniform3f(loc.uCamPos, camPos[0], camPos[1], camPos[2]);

      bindVertexLayout(gl, loc, floorVbo);
      gl.uniform1f(loc.uMode, 1.0);
      gl.uniformMatrix4fv(loc.uModel, false, mat4Model(0, -3.5, -5.0, 0.08 + bgCam.ringTilt * 0.08, state.time * 0.02 + scrollRatio * 0.4, 0, 2.8, 1, 2.8));
      gl.uniform3f(loc.uColor, 0.16, 0.48, 0.56);
      gl.uniform1f(loc.uAlpha, 0.14);
      gl.drawArrays(gl.LINES, 0, floor.length / 8);

      bindVertexLayout(gl, loc, torusVbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, torusIbo);
      gl.uniform1f(loc.uMode, 0.0);
      gl.uniform1f(loc.uEmissive, 0.18);
      gl.uniformMatrix4fv(loc.uModel, false, mat4Model(3.4 - bgCam.cx * 0.4, 0.6 - scrollRatio * 2.0, -7.8, bgCam.ringTilt, state.time * 0.07, 0.2, 3.4, 3.4, 3.4));
      gl.uniform3f(loc.uColor, 0.18, 0.80, 0.74);
      gl.uniform1f(loc.uAlpha, 0.15);
      gl.drawElements(gl.TRIANGLES, torus.indices.length, gl.UNSIGNED_SHORT, 0);

      bindVertexLayout(gl, loc, octaVbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, octaIbo);
      gl.uniform1f(loc.uEmissive, 0.32);
      shards.forEach((s, idx) => {
        const gridX = ((idx % 6) - 2.5) * 1.65;
        const gridY = (Math.floor(idx / 6) - 2.5) * 0.95 - 0.6;
        const freeY = s.y + (REDUCED_MOTION ? 0 : Math.sin(state.time * s.speed + s.x) * 0.32);
        const px = s.x * (1 - bgCam.align) + gridX * bgCam.align;
        const py = freeY * (1 - bgCam.align) + gridY * bgCam.align;
        const pz = s.z * (1 - bgCam.align * 0.3) - 2.0 * bgCam.align;
        gl.uniformMatrix4fv(loc.uModel, false, mat4Model(px, py, pz, state.time * 0.4, state.time * s.speed, 0, s.scale, s.scale * 1.4, s.scale));
        if (s.molten) gl.uniform3f(loc.uColor, 0.90, 0.60, 0.24);
        else gl.uniform3f(loc.uColor, 0.18, 0.82, 0.76);
        gl.uniform1f(loc.uAlpha, 0.32);
        gl.drawElements(gl.TRIANGLES, octa.indices.length, gl.UNSIGNED_SHORT, 0);
      });

      requestAnimationFrame(frame);
    }

    requestAnimationFrame(frame);
  }

  /* -------- Public API Driven by Single App State -------- */
  const api = {
    init: function () {
      initBackdropWebGL();
      initByteDragonWebGL();
      initGameForgeRelic();
    },

    syncState: function (appState) {
      const nextValid = Boolean(appState.isValid);
      const nextUnlocked = Boolean(appState.isUnlocked);
      const nextExploded = Boolean(appState.isExploded);

      if (appState.rawBytes && appState.rawBytes.length === 128) {
        state.rawBytes = Uint8Array.from(appState.rawBytes);
      }
      if (appState.decBytes && appState.decBytes.length === 128) {
        state.decBytes = Uint8Array.from(appState.decBytes);
      }
      if (Array.isArray(appState.tamperedOffsets) && appState.tamperedOffsets.length > 0) {
        state.tamperedOffsets = appState.tamperedOffsets.slice();
      } else if (!nextValid) {
        state.tamperedOffsets = [0x30];
      }

      if (Array.isArray(appState.changedOffsets)) {
        for (const off of appState.changedOffsets) {
          if (off >= 0x10 && off < 0x78) {
            state.plateFlash[off - 0x10] = 1.0;
          }
        }
      }

      // Detect state transitions to fire smooth animations (skipped on very first initial load)
      if (state.initialized) {
        if (nextUnlocked !== state.isUnlocked) {
          state.waveActive = true;
          state.waveProgress = 0.0;
          if (nextUnlocked) {
            // 2. Unlock XOR Shield (2s): dome shatters, roar, uncoil rising helix, red->teal wave head->tail
            state.waveDir = 1;
            state.waveDuration = 2.0;
            state.roarTimer = 1.0;
            state.cameraShake = 1.0;
            spawnDomeShatter();
            setCameraFraming(0.32, -0.06, 0.75, 1.8);
          } else {
            // 1. Lock XOR Shield (1.5s): head snaps down, tight coil, teal->red wave tail->head, dome closes
            state.waveDir = -1;
            state.waveDuration = 1.5;
            state.lockHeadSnap = 1.0;
            setCameraFraming(-0.28, 0.14, -0.55, 1.4);
          }
        }

        if (nextExploded !== state.isExploded) {
          // 3. Explode Layers (1s): fly outward / snap back
          setCameraFraming(0.20, 0.12, nextExploded ? 1.45 : 0.0, 1.0);
        }

        if (state.isValid && !nextValid) {
          // 4. Simulate Tamper: plate glitches, red shockwave, thrash, cracked tail seal
          state.shockwave = 1.0;
          state.thrashTimer = 1.0;
          state.cameraShake = 0.75;
          setCameraFraming(0.45, -0.05, 0.35, 1.3);
        } else if (!state.isValid && nextValid) {
          // 5. Repair Checksums (2s): crystal fires beam at broken plate, sparks fly, seal reforms, victory spin
          state.repairTimer = 2.0;
          const brokenOff = state.tamperedOffsets[0] || 0x30;
          const brokenPos = sampleDragonSpline((brokenOff - 0x10) / 103, state.time, state.coilMix, 0);
          spawnRepairSparks(brokenPos);
          setCameraFraming(-0.35, 0.10, 0.65, 1.9);
        }
      } else {
        // Initial load: jump straight to steady pose without spurious transition burst
        state.coilMix = nextUnlocked ? 1.0 : 0.0;
        state.domeMix = nextUnlocked ? 0.0 : 0.58;
        state.explodeMix = nextExploded ? 1.0 : 0.0;
        state.tamperMix = nextValid ? 0.0 : 1.0;
        state.initialized = true;
      }

      state.isValid = nextValid;
      state.isUnlocked = nextUnlocked;
      state.isExploded = nextExploded;
      state.relicCount = Number(appState.relicCount) || 0;
    },

    onCubeHover: function (cb) {
      state.onCubeHover = cb;
    },

    setActiveSection: function (id) {
      if (window.__gameForgeSetSection) window.__gameForgeSetSection(id);
    },

    getDebugState: function () {
      return {
        isValid: state.isValid,
        isUnlocked: state.isUnlocked,
        isExploded: state.isExploded,
        coilMix: Number(state.coilMix.toFixed(3)),
        explodeMix: Number(state.explodeMix.toFixed(3)),
        domeMix: Number(state.domeMix.toFixed(3)),
        tamperMix: Number(state.tamperMix.toFixed(3)),
        waveActive: state.waveActive,
        waveDir: state.waveDir,
        roarTimer: Number(state.roarTimer.toFixed(3)),
        repairTimer: Number(state.repairTimer.toFixed(3)),
        shockwave: Number(state.shockwave.toFixed(3)),
        tamperedOffsets: state.tamperedOffsets.slice(),
      };
    },
  };

  window.GameForge3D = api;
  window.SaveForge3D = api;
})();
