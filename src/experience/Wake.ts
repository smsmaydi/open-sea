import * as THREE from 'three'
import { curveUniforms } from './curve'
import { env } from './env'
import { WAVE_GLSL, swellAmp } from './waves'

/** Most points one trail keeps. Each point is two vertices across the trail. */
const MAX_POINTS = 72

/** Kelvin angle: every ship wake opens at about 19.5° to each side, whatever the speed. */
const KELVIN_SPREAD = Math.tan(THREE.MathUtils.degToRad(19.47))

type TrailStyle = {
  /** Seconds a point stays on the water. */
  life: number
  /** Meters the ship must travel before a new point is laid. */
  step: number
  /** Width of the trail right where it leaves the hull. */
  baseWidth: number
  /** How fast each side moves outward, in meters per second, for each m/s of ship speed. */
  spread: number
  /** Fragment code that sets `foam` (0..1) from vSide, vAge, vWorld, and uTime. */
  foam: string
  /** Peak opacity. */
  opacity: number
}

type Point = {
  x: number
  z: number
  /** Unit vector to the ship's right when the point was laid. The trail widens along it. */
  rx: number
  rz: number
  born: number
  /** 0..1 from the ship speed at that moment. A slow ship leaves a faint wake. */
  strength: number
  speed: number
}

/** Value noise and a few octaves of it. The foam is pinned to world space, so it stays on the water as the ship moves away. */
const NOISE_GLSL = /* glsl */ `
float wakeHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float wakeNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(wakeHash(i), wakeHash(i + vec2(1.0, 0.0)), u.x),
    mix(wakeHash(i + vec2(0.0, 1.0)), wakeHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float wakeFbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += wakeNoise(p) * amp;
    p = p * 2.03 + vec2(17.1, 9.7);
    amp *= 0.5;
  }
  return sum;
}
`

const VERTEX = /* glsl */ `
uniform float uTime;
uniform float uAmp;
uniform vec2 uCurveOrigin;
uniform float uCurve;
attribute float aSide;
attribute float aAge;
attribute float aStrength;
attribute float aHalf;
varying float vSide;
varying float vHalf;
varying float vAge;
varying float vStrength;
varying vec2 vWorld;
${WAVE_GLSL}
void main() {
  vec3 world = position;
  world.y = getWave(world.xz) + 0.07;
  vec2 delta = world.xz - uCurveOrigin;
  world.y -= dot(delta, delta) * uCurve;
  vSide = aSide;
  vAge = aAge;
  vStrength = aStrength;
  vHalf = aHalf;
  vWorld = position.xz;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`

function fragment(foam: string) {
  return /* glsl */ `
uniform float uTime;
uniform float uOpacity;
uniform vec3 uColor;
uniform vec3 uTint;
varying float vSide;
varying float vAge;
varying float vStrength;
varying float vHalf;
varying vec2 vWorld;
${NOISE_GLSL}
void main() {
  float foam = 0.0;
  ${foam}
  // Fade in over the first moment so the trail does not start with a hard edge at the hull.
  float head = smoothstep(0.0, 0.05, vAge);
  float fade = (1.0 - vAge) * (1.0 - vAge);
  float alpha = foam * fade * head * vStrength * uOpacity;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(uColor * uTint, alpha);
}
`
}

/**
 * The churned water right behind the stern: wide, broken foam that spreads and thins out.
 */
const WASH: TrailStyle = {
  life: 3.2,
  step: 0.45,
  baseWidth: 1.7,
  spread: 0.06,
  opacity: 0.72,
  foam: /* glsl */ `
    float coarse = wakeFbm(vWorld * 0.9 + vec2(uTime * 0.05, -uTime * 0.04));
    float fine = wakeFbm(vWorld * 3.1 - vec2(uTime * 0.14, uTime * 0.1));
    float n = coarse * 0.55 + fine * 0.6;
    // Ragged sides: the noise pushes the edge in and out, so the band never looks ruled.
    float edge = 1.0 - smoothstep(0.25, 0.95, abs(vSide) + (coarse - 0.5) * 0.7);
    // Fresh churn right behind the stern is dense. As it ages, only the brightest clumps survive.
    float cut = 0.45 + vAge * 0.4;
    foam = smoothstep(cut, cut + 0.12, n) * edge;
    // A faint milky tint around the clumps, like aerated water.
    foam += smoothstep(cut - 0.1, cut, n) * edge * 0.12;
  `,
}

/**
 * The two Kelvin arms from the bow: thin, ragged lines that open in a V and fade.
 */
const KELVIN: TrailStyle = {
  life: 3.8,
  step: 0.6,
  baseWidth: 2.2,
  spread: KELVIN_SPREAD,
  opacity: 0.62,
  foam: /* glsl */ `
    // Meters inside the outer edge, so the crest stays a thin line however wide the V has opened.
    float d = (1.0 - abs(vSide)) * vHalf;
    float crest = smoothstep(0.0, 0.12, d) * (1.0 - smoothstep(0.25, 0.7, d));
    // A few softer echoes just inside the leading crest.
    float echo = sin(d * 5.5) * 0.5 + 0.5;
    float ripples = echo * (1.0 - smoothstep(0.6, 3.2, d)) * smoothstep(0.7, 1.0, d) * 0.22;
    float n = wakeFbm(vWorld * 1.7 + vec2(uTime * 0.1, uTime * 0.07));
    float breakup = smoothstep(0.38, 0.62, n + 0.12 - vAge * 0.22);
    foam = (crest + ripples) * breakup;
  `,
}

/**
 * One ribbon of points laid on the water behind a moving point on the hull.
 * The newest point follows the emitter every frame. Older points stay where they were laid and widen with age.
 */
class Trail {
  readonly mesh: THREE.Mesh
  private readonly points: Point[] = []
  private readonly positions = new Float32Array(MAX_POINTS * 2 * 3)
  private readonly ages = new Float32Array(MAX_POINTS * 2)
  private readonly strengths = new Float32Array(MAX_POINTS * 2)
  private readonly halves = new Float32Array(MAX_POINTS * 2)
  private readonly geometry = new THREE.BufferGeometry()
  private readonly material: THREE.ShaderMaterial

  constructor(private readonly style: TrailStyle) {
    const sides = new Float32Array(MAX_POINTS * 2)
    for (let i = 0; i < MAX_POINTS; i += 1) {
      sides[i * 2] = -1
      sides[i * 2 + 1] = 1
    }
    const index: number[] = []
    for (let i = 0; i < MAX_POINTS - 1; i += 1) {
      const a = i * 2
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    }
    this.geometry.setIndex(index)
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aSide', new THREE.BufferAttribute(sides, 1))
    this.geometry.setAttribute('aAge', new THREE.BufferAttribute(this.ages, 1).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aStrength', new THREE.BufferAttribute(this.strengths, 1).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aHalf', new THREE.BufferAttribute(this.halves, 1).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setDrawRange(0, 0)

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uAmp: { value: swellAmp() },
        uTint: env.tint,
        uOpacity: { value: style.opacity },
        uColor: { value: new THREE.Color('#f4fbff') },
        uCurveOrigin: curveUniforms.uCurveOrigin,
        uCurve: curveUniforms.uCurve,
      },
      vertexShader: VERTEX,
      fragmentShader: fragment(style.foam),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    })
    this.mesh = new THREE.Mesh(this.geometry, this.material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 2
    this.mesh.userData.noCurve = true
  }

  clear() {
    this.points.length = 0
    this.geometry.setDrawRange(0, 0)
  }

  /**
   * @param x - Emitter world X.
   * @param z - Emitter world Z.
   * @param rx - Ship right vector X.
   * @param rz - Ship right vector Z.
   * @param speed - Ship speed in m/s. Reversing leaves almost nothing.
   * @param maxSpeed - Speed that gives a full-strength wake.
   * @param time - Seconds.
   */
  update(x: number, z: number, rx: number, rz: number, speed: number, maxSpeed: number, time: number) {
    const forward = Math.max(speed, 0)
    const strength = THREE.MathUtils.smoothstep(forward, 0.8, maxSpeed * 0.55)
    const head = this.points[0]
    const anchor = this.points[1]
    if (!head || !anchor || Math.hypot(head.x - anchor.x, head.z - anchor.z) >= this.style.step) {
      // The live head becomes a fixed point, and a new live head starts at the emitter.
      this.points.unshift({ x, z, rx, rz, born: time, strength, speed: forward })
      if (this.points.length > MAX_POINTS) this.points.length = MAX_POINTS
    } else {
      head.x = x
      head.z = z
      head.rx = rx
      head.rz = rz
      head.born = time
      head.strength = strength
      head.speed = forward
    }

    const life = this.style.life
    while (this.points.length && time - this.points[this.points.length - 1].born > life) this.points.pop()

    const count = this.points.length
    for (let i = 0; i < count; i += 1) {
      const point = this.points[i]
      const age = time - point.born
      const half = this.style.baseWidth / 2 + this.style.spread * point.speed * age
      const v = i * 6
      this.positions[v] = point.x - point.rx * half
      this.positions[v + 1] = 0
      this.positions[v + 2] = point.z - point.rz * half
      this.positions[v + 3] = point.x + point.rx * half
      this.positions[v + 4] = 0
      this.positions[v + 5] = point.z + point.rz * half
      const t = Math.min(age / life, 1)
      this.ages[i * 2] = t
      this.ages[i * 2 + 1] = t
      this.strengths[i * 2] = point.strength
      this.strengths[i * 2 + 1] = point.strength
      this.halves[i * 2] = half
      this.halves[i * 2 + 1] = half
    }
    this.geometry.setDrawRange(0, Math.max(count - 1, 0) * 6)
    this.geometry.attributes.position.needsUpdate = true
    this.geometry.attributes.aAge.needsUpdate = true
    this.geometry.attributes.aStrength.needsUpdate = true
    this.geometry.attributes.aHalf.needsUpdate = true
    this.material.uniforms.uTime.value = time
    this.material.uniforms.uAmp.value = swellAmp()
  }
}

/**
 * The ship's wake: a foamy wash from the stern and the Kelvin V from the bow.
 * Both ride the same swell as the sea, and the foam is drawn in the shader, not from sprites.
 */
export class Wake {
  readonly group = new THREE.Group()
  private readonly wash = new Trail(WASH)
  private readonly kelvin = new Trail(KELVIN)

  constructor() {
    this.group.add(this.kelvin.mesh, this.wash.mesh)
  }

  clear() {
    this.wash.clear()
    this.kelvin.clear()
  }

  /**
   * @param x - Ship world X.
   * @param z - Ship world Z.
   * @param yaw - Heading. 0 faces +Z.
   * @param speed - m/s, negative when reversing.
   * @param maxSpeed - Top speed.
   * @param time - Seconds.
   */
  update(x: number, z: number, yaw: number, speed: number, maxSpeed: number, time: number) {
    const fx = Math.sin(yaw)
    const fz = Math.cos(yaw)
    const rx = Math.cos(yaw)
    const rz = -Math.sin(yaw)
    this.wash.update(x - fx * 3.2, z - fz * 3.2, rx, rz, speed, maxSpeed, time)
    this.kelvin.update(x + fx * 2.9, z + fz * 2.9, rx, rz, speed, maxSpeed, time)
  }
}
