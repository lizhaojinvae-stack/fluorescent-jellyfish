import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.165.0/build/three.module.js";

const canvas = document.getElementById("scene");
const video = document.getElementById("camera");
const statusText = document.getElementById("statusText");
const statusDot = document.getElementById("statusDot");
const cameraButton = document.getElementById("cameraButton");

const TAU = Math.PI * 2;
const pointer = {
  active: false,
  x: 0,
  y: 0,
  px: 0,
  py: 0,
  vx: 0,
  vy: 0,
  age: 999,
  world: new THREE.Vector3(),
};

let width = 1;
let height = 1;
let cameraReady = false;
let handLandmarks = [];
let flowKicks = [];
let jellies = [];
let particles;
let bubbles;
let cameraPlane;
let videoTexture;
let lastTime = performance.now();

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: "high-performance",
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.14;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x02111f);
scene.fog = new THREE.FogExp2(0x031526, 0.034);

const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 140);
camera.position.set(0, 0, 22);

const root = new THREE.Group();
const waterGroup = new THREE.Group();
const jellyGroup = new THREE.Group();
const particleGroup = new THREE.Group();
const rippleGroup = new THREE.Group();
scene.add(root, waterGroup, jellyGroup, particleGroup, rippleGroup);

const ambient = new THREE.HemisphereLight(0x78dfff, 0x00101d, 1.4);
scene.add(ambient);

const keyLight = new THREE.PointLight(0x75fff4, 6.5, 48);
keyLight.position.set(-7, 6, 8);
scene.add(keyLight);

const deepLight = new THREE.PointLight(0x5b66ff, 4, 42);
deepLight.position.set(8, -4, -10);
scene.add(deepLight);

const bgMaterial = new THREE.ShaderMaterial({
  depthWrite: false,
  depthTest: false,
  uniforms: {
    uTime: { value: 0 },
    uAspect: { value: 1 },
    uHand: { value: new THREE.Vector3(100, 100, 0) },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `,
  fragmentShader: `
    precision highp float;
    varying vec2 vUv;
    uniform float uTime;
    uniform float uAspect;
    uniform vec3 uHand;

    float band(vec2 uv, float offset, float speed, float scale) {
      float y = uv.y * scale + sin(uv.x * 13.0 + uTime * speed) * 0.12 + offset;
      return smoothstep(0.035, 0.0, abs(fract(y) - 0.5));
    }

    void main() {
      vec2 uv = vUv;
      vec3 top = vec3(0.015, 0.16, 0.26);
      vec3 mid = vec3(0.012, 0.08, 0.16);
      vec3 low = vec3(0.004, 0.014, 0.04);
      vec3 col = mix(low, mid, smoothstep(0.0, 0.72, uv.y));
      col = mix(col, top, smoothstep(0.58, 1.0, uv.y));

      float shafts = pow(max(0.0, sin((uv.x + 0.08) * 10.5 + uTime * 0.12)), 20.0);
      shafts += pow(max(0.0, sin((uv.x - 0.32) * 8.5 - uTime * 0.08)), 18.0);
      col += vec3(0.03, 0.18, 0.2) * shafts * smoothstep(1.05, 0.1, uv.y);

      float caustics = band(uv, 0.18, 0.18, 8.0) * 0.08;
      caustics += band(uv.yx, 0.46, -0.13, 7.0) * 0.055;

      vec2 hp = (uHand.xy + 1.0) * 0.5;
      hp.y = 1.0 - hp.y;
      float handWake = exp(-dot((uv - hp) * vec2(uAspect, 1.0), (uv - hp) * vec2(uAspect, 1.0)) * 17.0) * uHand.z;
      col += vec3(0.02, 0.22, 0.26) * (caustics + handWake * 0.22);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});

const bgMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMaterial);
bgMesh.renderOrder = -10;
scene.add(bgMesh);

function setStatus(text, state = "idle") {
  statusText.textContent = text;
  statusDot.className = `status-dot ${state === "ready" ? "ready" : state === "warn" ? "warn" : ""}`;
}

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function flowAt(x, y, z, t) {
  let fx =
    Math.sin(y * 0.55 + z * 0.16 + t * 0.32) * 0.18 +
    Math.cos((x + y) * 0.28 + t * 0.21) * 0.12;
  let fy =
    Math.cos(x * 0.42 - z * 0.21 - t * 0.26) * 0.07 +
    Math.sin((x - y) * 0.33 + t * 0.19) * 0.04;

  for (const kick of flowKicks) {
    const dx = x - kick.world.x;
    const dy = y - kick.world.y;
    const dz = z - kick.world.z;
    const force = Math.exp(-(dx * dx + dy * dy + dz * dz * 0.3) / kick.radius) * kick.life;
    fx += kick.vx * force * 0.012;
    fy += kick.vy * force * -0.012;
  }

  return { x: fx, y: fy };
}

function screenToWorld(x, y, z = 0) {
  const ndc = new THREE.Vector3((x / width) * 2 - 1, -(y / height) * 2 + 1, 0.5);
  ndc.unproject(camera);
  const dir = ndc.sub(camera.position).normalize();
  const distance = (z - camera.position.z) / dir.z;
  return camera.position.clone().add(dir.multiplyScalar(distance));
}

function createWaterLayer(depth, scale, opacity, speed, hue) {
  const geometry = new THREE.PlaneGeometry(72, 42, 96, 44);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: opacity },
      uSpeed: { value: speed },
      uHue: { value: new THREE.Color(hue) },
      uHand: { value: new THREE.Vector4(100, 100, 0, 0) },
    },
    vertexShader: `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uSpeed;
      uniform vec4 uHand;
      void main() {
        vUv = uv;
        vec3 p = position;
        float w1 = sin(p.x * 0.42 + uTime * uSpeed) * 0.18;
        float w2 = sin((p.x + p.y) * 0.26 - uTime * uSpeed * 0.78) * 0.12;
        float d = distance(p.xy, uHand.xy);
        float wake = exp(-d * d * 0.045) * uHand.z;
        p.x += w1 + wake * uHand.w * 0.06;
        p.y += w2 - wake * abs(uHand.w) * 0.025;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      precision highp float;
      varying vec2 vUv;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uSpeed;
      uniform vec3 uHue;
      uniform vec4 uHand;

      float ridge(float v, float width) {
        return smoothstep(width, 0.0, abs(fract(v) - 0.5));
      }

      void main() {
        vec2 uv = vUv;
        float slowSheet = ridge(uv.y * 9.5 + sin(uv.x * 9.0 + uTime * uSpeed) * 0.22, 0.028);
        float undertow = ridge(uv.y * 15.0 + sin(uv.x * 15.0 - uTime * uSpeed * 0.55) * 0.16, 0.018);
        float crossing = ridge((uv.x * 0.55 + uv.y) * 7.0 - uTime * uSpeed * 0.35, 0.014);
        float a = slowSheet * 0.82 + undertow * 0.48 + crossing * 0.16;
        float wake = exp(-distance(uv, uHand.xy) * 8.0) * uHand.z;
        float alpha = (a * 0.75 + wake * 0.55) * uOpacity;
        gl_FragColor = vec4(uHue, alpha);
      }
    `,
  });
  const layer = new THREE.Mesh(geometry, material);
  layer.position.z = depth;
  layer.scale.setScalar(scale);
  layer.userData.material = material;
  waterGroup.add(layer);
}

function createBellGeometry(radius = 1, height = 0.78, radial = 72, rings = 22) {
  const vertices = [];
  const indices = [];
  for (let r = 0; r <= rings; r++) {
    const v = r / rings;
    const theta = v * Math.PI * 0.56;
    const baseRadius = Math.sin(theta) * radius * (1 - v * 0.08);
    const y = Math.cos(theta) * height - height * 0.42 - v * 0.08;
    for (let s = 0; s <= radial; s++) {
      const u = s / radial;
      const angle = u * TAU;
      const scallop = 1 + Math.sin(angle * 12) * 0.018 * v * v;
      const ripple = Math.sin(v * 16 + angle * 5) * 0.012 * v;
      vertices.push(
        Math.cos(angle) * (baseRadius + ripple) * scallop,
        y + Math.sin(angle * 9) * 0.012 * v * v,
        Math.sin(angle) * (baseRadius + ripple) * scallop * 0.9,
      );
    }
  }

  const row = radial + 1;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < radial; s++) {
      const a = r * row + s;
      const b = a + row;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function makeCurveLine(points, color, opacity, linewidth = 1) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const material = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const line = new THREE.Line(geometry, material);
  line.userData.baseOpacity = opacity;
  line.userData.linewidth = linewidth;
  return line;
}

function createJellyfish(index) {
  const group = new THREE.Group();
  const hue = [0x66fff1, 0x8fe7ff, 0xff72f7, 0xb8fff2][index % 4];
  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: hue,
    emissive: hue,
    emissiveIntensity: 0.78,
    roughness: 0.36,
    metalness: 0.02,
    transparent: true,
    opacity: 0.42,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const innerMaterial = new THREE.MeshStandardMaterial({
    color: 0xd8ffff,
    emissive: hue,
    emissiveIntensity: 1.5,
    transparent: true,
    opacity: 0.18,
    roughness: 0.5,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const scale = rand(1.15, 1.95);
  const bell = new THREE.Mesh(createBellGeometry(1.08, 0.82), bodyMaterial);
  bell.scale.set(scale * 1.28, scale * 0.92, scale * 1.1);
  group.add(bell);

  const inner = new THREE.Mesh(new THREE.SphereGeometry(0.48, 32, 18), innerMaterial);
  inner.scale.set(scale * 0.86, scale * 0.55, scale * 0.72);
  inner.position.y = scale * 0.02;
  group.add(inner);

  const glow = new THREE.PointLight(hue, 3.5, 10);
  glow.position.set(0, 0.05, 0);
  group.add(glow);

  const ribs = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    const points = [];
    for (let s = 0; s < 10; s++) {
      const k = s / 9;
      points.push(
        new THREE.Vector3(
          Math.cos(a) * k * scale * 1.24,
          (0.44 - k * 0.75) * scale,
          Math.sin(a) * k * scale * 1.05,
        ),
      );
    }
    const rib = makeCurveLine(points, 0xd9ffff, 0.24);
    group.add(rib);
    ribs.push(rib);
  }

  const tentacles = [];
  const tentacleCount = 17;
  for (let i = 0; i < tentacleCount; i++) {
    const a = (i / tentacleCount) * TAU + rand(-0.08, 0.08);
    const anchorRadius = scale * rand(0.18, 0.95);
    const len = scale * rand(3.2, 6.6);
    const points = Array.from({ length: 15 }, (_, s) => {
      const k = s / 14;
      return new THREE.Vector3(
        Math.cos(a) * anchorRadius + Math.sin(k * 6) * 0.04,
        -scale * 0.36 - len * k,
        Math.sin(a) * anchorRadius + Math.cos(k * 5) * 0.04,
      );
    });
    const line = makeCurveLine(points, hue, i % 3 === 0 ? 0.5 : 0.28);
    line.userData = {
      anchorAngle: a,
      anchorRadius,
      len,
      phase: rand(0, TAU),
      sway: rand(0.18, 0.42),
      baseOpacity: line.userData.baseOpacity,
    };
    group.add(line);
    tentacles.push(line);
  }

  const oralArms = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + 0.18;
    const points = Array.from({ length: 14 }, (_, s) => {
      const k = s / 13;
      return new THREE.Vector3(
        Math.cos(a) * scale * 0.28 + Math.sin(k * 5 + a) * scale * 0.12,
        -scale * 0.1 - k * scale * 2.25,
        Math.sin(a) * scale * 0.22 + Math.cos(k * 4 + a) * scale * 0.1,
      );
    });
    const arm = makeCurveLine(points, 0xeaffff, 0.34);
    arm.userData = { anchorAngle: a, phase: rand(0, TAU), baseOpacity: 0.34 };
    group.add(arm);
    oralArms.push(arm);
  }

  group.position.set(rand(-12, 12), rand(-5.2, 4.8), rand(-14, 3));
  group.rotation.set(rand(-0.14, 0.14), rand(0, TAU), rand(-0.08, 0.08));
  group.userData = {
    phase: rand(0, TAU),
    speed: rand(0.65, 1.1),
    scale,
    velocity: new THREE.Vector3(rand(-0.08, 0.08), rand(-0.018, 0.045), rand(-0.018, 0.018)),
    fear: 0,
    baseY: group.position.y,
    bell,
    inner,
    glow,
    ribs,
    tentacles,
    oralArms,
  };
  jellyGroup.add(group);
  return group;
}

function createParticles() {
  const count = 460;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const color = new THREE.Color();

  for (let i = 0; i < count; i++) {
    positions[i * 3] = rand(-24, 24);
    positions[i * 3 + 1] = rand(-13, 13);
    positions[i * 3 + 2] = rand(-28, 12);
    color.setHSL(rand(0.46, 0.58), 0.95, rand(0.58, 0.86));
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
    sizes[i] = rand(0.035, 0.13);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute("size", new THREE.BufferAttribute(sizes, 1));

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexColors: true,
    uniforms: { uTime: { value: 0 } },
    vertexShader: `
      attribute float size;
      varying vec3 vColor;
      void main() {
        vColor = color;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = size * (360.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      precision highp float;
      varying vec3 vColor;
      void main() {
        vec2 p = gl_PointCoord - 0.5;
        float d = length(p);
        float a = smoothstep(0.5, 0.0, d);
        gl_FragColor = vec4(vColor, a * 0.62);
      }
    `,
  });
  particles = new THREE.Points(geometry, material);
  particleGroup.add(particles);
}

function createBubbles() {
  const bubbleGroup = new THREE.Group();
  const ringGeo = new THREE.RingGeometry(0.035, 0.042, 18);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xb8fbff,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  for (let i = 0; i < 72; i++) {
    const bubble = new THREE.Mesh(ringGeo, mat.clone());
    bubble.position.set(rand(-22, 22), rand(-14, 13), rand(-24, 8));
    const s = rand(0.75, 3.2);
    bubble.scale.setScalar(s);
    bubble.userData = {
      speed: rand(0.18, 0.62),
      wobble: rand(0, TAU),
      opacity: rand(0.08, 0.26),
    };
    bubbleGroup.add(bubble);
  }
  bubbles = bubbleGroup;
  particleGroup.add(bubbles);
}

function setupCameraPlane() {
  videoTexture = new THREE.VideoTexture(video);
  videoTexture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uMap: { value: videoTexture },
      uOpacity: { value: 0 },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = vec2(1.0 - uv.x, uv.y);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      precision highp float;
      varying vec2 vUv;
      uniform sampler2D uMap;
      uniform float uOpacity;
      uniform float uTime;
      void main() {
        vec2 uv = vUv;
        uv.x += sin(uv.y * 18.0 + uTime * 0.8) * 0.006;
        uv.y += sin(uv.x * 14.0 - uTime * 0.55) * 0.004;
        vec4 tex = texture2D(uMap, uv);
        float luminance = dot(tex.rgb, vec3(0.299, 0.587, 0.114));
        vec3 waterTint = vec3(luminance * 0.18, tex.g * 0.28 + luminance * 0.12, tex.b * 0.45 + 0.08);
        float alpha = smoothstep(0.12, 0.86, luminance) * uOpacity;
        gl_FragColor = vec4(waterTint, alpha);
      }
    `,
  });
  cameraPlane = new THREE.Mesh(new THREE.PlaneGeometry(42, 24), material);
  cameraPlane.position.z = -7;
  cameraPlane.renderOrder = -2;
  scene.add(cameraPlane);
}

function createRipple() {
  const geometry = new THREE.RingGeometry(0.5, 0.54, 96);
  const material = new THREE.MeshBasicMaterial({
    color: 0x8ffcff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(geometry, material);
  ring.userData = { age: 999, maxAge: 1.1 };
  rippleGroup.add(ring);
  return ring;
}

const ripples = Array.from({ length: 6 }, createRipple);
let rippleIndex = 0;

function triggerRipple(world, strength) {
  if (strength < 0.45) return;
  const ring = ripples[rippleIndex % ripples.length];
  rippleIndex += 1;
  ring.position.copy(world);
  ring.position.z += 0.15;
  ring.scale.setScalar(0.2);
  ring.material.opacity = clamp(strength * 0.18, 0.08, 0.36);
  ring.userData.age = 0;
  ring.userData.strength = strength;
}

function addFlowKick() {
  if (!pointer.active) return;
  const speed = Math.hypot(pointer.vx, pointer.vy);
  if (speed < 0.8) return;
  flowKicks.push({
    world: pointer.world.clone(),
    vx: clamp(pointer.vx / width, -0.08, 0.08),
    vy: clamp(pointer.vy / height, -0.08, 0.08),
    radius: 16 + speed * 0.08,
    life: 1,
  });
  if (flowKicks.length > 18) flowKicks.shift();
  triggerRipple(pointer.world, speed / 22);
}

function updatePointerFromHands() {
  if (!handLandmarks.length) {
    return;
  }

  const ids = [4, 8, 12, 16, 20];
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (const hand of handLandmarks) {
    for (const id of ids) {
      sx += (1 - hand[id].x) * width;
      sy += hand[id].y * height;
      count += 1;
    }
  }

  const nx = sx / count;
  const ny = sy / count;
  updatePointer(nx, ny);
}

function updatePointer(x, y) {
  if (!pointer.active) {
    pointer.px = x;
    pointer.py = y;
  }
  pointer.vx = x - pointer.px;
  pointer.vy = y - pointer.py;
  pointer.px = x;
  pointer.py = y;
  pointer.x = x;
  pointer.y = y;
  pointer.world.copy(screenToWorld(x, y, 0));
  pointer.active = true;
  pointer.age = 0;
  addFlowKick();
}

function updateWater(time) {
  const handUv = pointer.active
    ? new THREE.Vector4(pointer.x / width, 1 - pointer.y / height, clamp(Math.hypot(pointer.vx, pointer.vy) / 42, 0, 1), pointer.vx)
    : new THREE.Vector4(100, 100, 0, 0);
  for (const layer of waterGroup.children) {
    layer.userData.material.uniforms.uTime.value = time;
    layer.userData.material.uniforms.uHand.value.copy(handUv);
  }
  bgMaterial.uniforms.uTime.value = time;
  bgMaterial.uniforms.uHand.value.set(
    pointer.active ? (pointer.x / width) * 2 - 1 : 100,
    pointer.active ? (pointer.y / height) * 2 - 1 : 100,
    pointer.active ? clamp(Math.hypot(pointer.vx, pointer.vy) / 34, 0, 1) : 0,
  );
  if (cameraPlane) {
    cameraPlane.material.uniforms.uTime.value = time;
    cameraPlane.material.uniforms.uOpacity.value = cameraReady ? 0.34 : 0;
  }
}

function updateParticles(time, dt) {
  const positions = particles.geometry.attributes.position;
  for (let i = 0; i < positions.count; i++) {
    let x = positions.getX(i);
    let y = positions.getY(i);
    let z = positions.getZ(i);
    const f = flowAt(x, y, z, time);
    x += f.x * dt * 0.5;
    y += f.y * dt * 0.45;
    z += Math.sin(time * 0.35 + i) * dt * 0.02;

    if (x > 25) x = -25;
    if (x < -25) x = 25;
    if (y > 14) y = -14;
    if (y < -14) y = 14;
    if (z > 13) z = -29;
    if (z < -30) z = 12;

    positions.setXYZ(i, x, y, z);
  }
  positions.needsUpdate = true;
  particles.material.uniforms.uTime.value = time;

  for (const bubble of bubbles.children) {
    const f = flowAt(bubble.position.x, bubble.position.y, bubble.position.z, time);
    bubble.position.y += bubble.userData.speed * dt;
    bubble.position.x += (Math.sin(time * 1.4 + bubble.userData.wobble) * 0.12 + f.x * 0.7) * dt;
    bubble.position.z += Math.cos(time + bubble.userData.wobble) * 0.025 * dt;
    bubble.lookAt(camera.position);
    bubble.material.opacity = bubble.userData.opacity * (0.72 + Math.sin(time * 2 + bubble.userData.wobble) * 0.18);
    if (bubble.position.y > 14) {
      bubble.position.set(rand(-22, 22), -14, rand(-24, 8));
    }
  }
}

function updateTentacle(line, jelly, time, fear, isArm = false) {
  const data = line.userData;
  const pos = line.geometry.attributes.position;
  const count = pos.count;
  const pulse = Math.sin(time * 2.5 * jelly.userData.speed + jelly.userData.phase);
  const sway = data.sway ?? 0.28;
  for (let i = 0; i < count; i++) {
    const k = i / (count - 1);
    const curl = Math.sin(time * (1.6 + sway) + data.phase + k * 6.2) * k * k;
    const curl2 = Math.cos(time * 1.15 + data.phase + k * 4.3) * k;
    const radius = isArm ? jelly.userData.scale * (0.23 + k * 0.08) : data.anchorRadius * (1 - k * 0.1);
    const len = isArm ? jelly.userData.scale * 2.25 : data.len * (1 - fear * 0.18);
    const a = data.anchorAngle + curl * 0.16 + fear * 0.12;
    pos.setXYZ(
      i,
      Math.cos(a) * radius + curl * (isArm ? 0.34 : 0.72),
      -jelly.userData.scale * (isArm ? 0.12 : 0.36) - len * k + pulse * 0.12 * k,
      Math.sin(a) * radius + curl2 * (isArm ? 0.24 : 0.52),
    );
  }
  pos.needsUpdate = true;
  line.material.opacity = data.baseOpacity * (1 + fear * 0.65);
}

function updateJellies(time, dt) {
  for (const jelly of jellies) {
    const data = jelly.userData;
    const flow = flowAt(jelly.position.x, jelly.position.y, jelly.position.z, time);
    data.velocity.x += flow.x * dt * 0.018;
    data.velocity.y += (flow.y + Math.sin(time * 1.3 * data.speed + data.phase) * 0.018) * dt * 0.012;
    data.velocity.z += Math.cos(time * 0.8 + data.phase) * dt * 0.004;

    if (pointer.active) {
      const dist = jelly.position.distanceTo(pointer.world);
      const range = 3.2 + data.scale * 1.4;
      if (dist < range) {
        const away = jelly.position.clone().sub(pointer.world).normalize();
        const force = (1 - dist / range) * dt * 2.8;
        data.velocity.addScaledVector(away, force);
        data.velocity.x += pointer.vx * dt * 0.002;
        data.velocity.y -= pointer.vy * dt * 0.002;
        data.fear = Math.min(1, data.fear + 0.12);
      }
    }

    data.fear *= 0.965;
    data.velocity.multiplyScalar(0.982);
    jelly.position.addScaledVector(data.velocity, dt);
    jelly.position.y += Math.sin(time * data.speed + data.phase) * dt * 0.035;
    jelly.rotation.y += dt * (0.05 + data.fear * 0.18);
    jelly.rotation.x = Math.sin(time * 0.45 + data.phase) * 0.08;
    jelly.rotation.z = Math.cos(time * 0.38 + data.phase) * 0.05;

    if (jelly.position.x > 17) jelly.position.x = -17;
    if (jelly.position.x < -17) jelly.position.x = 17;
    if (jelly.position.y > 9) jelly.position.y = -8;
    if (jelly.position.y < -9) jelly.position.y = 8;
    if (jelly.position.z > 7) jelly.position.z = -18;
    if (jelly.position.z < -22) jelly.position.z = 6;

    const pulse = 1 + Math.sin(time * 2.5 * data.speed + data.phase) * 0.065 + data.fear * 0.09;
    data.bell.scale.set(data.scale * 1.28 * pulse, data.scale * 0.92 * (1 - data.fear * 0.07), data.scale * 1.1 * pulse);
    data.inner.scale.set(data.scale * 0.86 * pulse, data.scale * 0.55, data.scale * 0.72 * pulse);
    data.glow.intensity = 3.5 + data.fear * 4.2 + Math.sin(time * 2.5 + data.phase) * 0.8;

    for (const tentacle of data.tentacles) updateTentacle(tentacle, jelly, time, data.fear);
    for (const arm of data.oralArms) updateTentacle(arm, jelly, time, data.fear, true);
  }
}

function updateRipples(dt) {
  for (const ring of ripples) {
    ring.userData.age += dt;
    const k = ring.userData.age / ring.userData.maxAge;
    if (k >= 1) {
      ring.material.opacity = 0;
      continue;
    }
    const scale = 0.3 + k * (2.7 + ring.userData.strength * 1.4);
    ring.scale.set(scale, scale, scale);
    ring.lookAt(camera.position);
    ring.material.opacity = (1 - k) * 0.34 * ring.userData.strength;
  }
}

function resize() {
  width = window.innerWidth;
  height = window.innerHeight;
  renderer.setSize(width, height, false);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  bgMaterial.uniforms.uAspect.value = camera.aspect;
}

async function startCamera() {
  cameraButton.disabled = true;
  setStatus("正在请求摄像头权限", "idle");

  try {
    if (!window.Hands || !window.Camera) {
      throw new Error("手势库还没有加载完成，请稍后再试");
    }

    const hands = new Hands({
      locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
    });
    hands.setOptions({
      maxNumHands: 2,
      modelComplexity: 1,
      minDetectionConfidence: 0.62,
      minTrackingConfidence: 0.58,
    });
    hands.onResults((results) => {
      handLandmarks = results.multiHandLandmarks || [];
      if (handLandmarks.length) {
        setStatus("已捕捉到手势，水体和水母正在响应", "ready");
      } else if (cameraReady) {
        setStatus("摄像头已融入水体，伸手即可互动", "ready");
      }
    });

    const mediaPipeCamera = new Camera(video, {
      width: 1280,
      height: 720,
      onFrame: async () => {
        await hands.send({ image: video });
      },
    });

    await mediaPipeCamera.start();
    cameraReady = true;
    cameraButton.textContent = "摄像头运行中";
    setStatus("摄像头已融入水体，伸手即可互动", "ready");
  } catch (error) {
    cameraButton.disabled = false;
    cameraButton.textContent = "重试摄像头";
    setStatus(`摄像头未开启：${error.message}`, "warn");
  }
}

function useMouseAsHand(event) {
  const rect = canvas.getBoundingClientRect();
  updatePointer(event.clientX - rect.left, event.clientY - rect.top);
}

function animate(now) {
  const dt = Math.min((now - lastTime) / 1000, 0.04);
  const time = now / 1000;
  lastTime = now;

  updatePointerFromHands();
  pointer.age += dt;
  if (pointer.age > 1.2 && !handLandmarks.length) pointer.active = false;
  flowKicks = flowKicks.filter((kick) => {
    kick.life *= 0.94;
    return kick.life > 0.03;
  });

  updateWater(time);
  updateParticles(time, dt);
  updateJellies(time, dt);
  updateRipples(dt);

  camera.position.x = Math.sin(time * 0.11) * 0.32;
  camera.position.y = Math.cos(time * 0.13) * 0.18;
  camera.lookAt(0, 0, -3);

  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}

function init() {
  createWaterLayer(-4, 1.0, 0.12, 0.62, 0x66ffff);
  createWaterLayer(-10, 1.14, 0.085, 0.43, 0x2ab8ff);
  createWaterLayer(-18, 1.34, 0.062, 0.29, 0xa1fff1);
  createParticles();
  createBubbles();
  setupCameraPlane();
  jellies = Array.from({ length: 5 }, (_, i) => createJellyfish(i));
  resize();
  requestAnimationFrame(animate);
  startCamera();
}

window.addEventListener("resize", resize);
canvas.addEventListener("pointermove", useMouseAsHand);
canvas.addEventListener("pointerdown", useMouseAsHand);
cameraButton.addEventListener("click", startCamera);

init();
