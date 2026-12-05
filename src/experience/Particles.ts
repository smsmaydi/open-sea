import * as THREE from 'three'
import { curveUniforms } from './curve'
import { env } from './env'

const VERTEX = /* glsl */ `
uniform vec2 uCurveOrigin;
uniform float uCurve;
uniform float uPixel;
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
varying vec3 vColor;
varying float vAlpha;
#include <fog_pars_vertex>
void main() {
  vec3 world = position;
  vec2 delta = world.xz - uCurveOrigin;
  world.y -= dot(delta, delta) * uCurve;
  vec4 mvPosition = viewMatrix * vec4(world, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = aSize * uPixel / max(-mvPosition.z, 0.1);
  vColor = aColor;
  vAlpha = aAlpha;
  #include <fog_vertex>
}
`

const FRAGMENT = /* glsl */ `
uniform vec3 uTint;
uniform float uGlow;
varying vec3 vColor;
varying float vAlpha;
#include <fog_pars_fragment>
void main() {
  float d = length(gl_PointCoord - 0.5);
  float soft = uGlow > 0.5 ? pow(max(1.0 - d * 2.0, 0.0), 2.2) : smoothstep(0.5, 0.18, d);
  float alpha = soft * vAlpha;
  if (alpha < 0.01) discard;
  vec3 color = uGlow > 0.5 ? vColor : vColor * uTint;
  gl_FragColor = vec4(color, alpha);
  #ifdef USE_FOG
    float fogF = smoothstep(fogNear, fogFar, vFogDepth);
    // An additive glow cannot be mixed toward the fog color, or far lights would turn into bright fog.
    if (uGlow > 0.5) gl_FragColor.a *= 1.0 - fogF * 0.8;
    else gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogF);
  #endif
}
`

/** Options for one burst. Anything left out takes the water-spray default. */
export type Burst = {
  count: number
  /** Metres per second outward. */
  speed?: number
  /** Extra metres per second upward. */
  lift?: number
  /** 0 straight up, 1 a full hemisphere. */
  spread?: number
  /** Start and end diameter in metres. */
  size?: number
  grow?: number
  life?: number
  gravity?: number
  /** Per-second velocity loss. Smoke uses a lot, spray almost none. */
  drag?: number
  color?: THREE.ColorRepresentation
  alpha?: number
  /** Drift added to every particle, such as the wind on smoke. */
  windX?: number
  windZ?: number
  /** Horizontal direction the burst leans toward, with `lean` from 0 to 1. */
  dirX?: number
  dirZ?: number
  lean?: number
  /** Particles under this height die, so spray vanishes into the sea. */
  floor?: number
}

type Particle = {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  life: number
  max: number
  size: number
  grow: number
  gravity: number
  drag: number
  alpha: number
  floor: number
  wx: number
  wz: number
  r: number
  g: number
  b: number
  /** True for a glow: no fade in or out. */
  steady: boolean
}

/**
 * Pooled point sprites for sea spray, whale spouts, gun smoke, and dust.
 * They ride the horizon bend and the scene fog, and dim with the light at night.
 */
export class Particles {
  readonly points: THREE.Points
  private readonly pool: Particle[] = []
  private readonly live: Particle[] = []
  private readonly positions: Float32Array
  private readonly colors: Float32Array
  private readonly sizes: Float32Array
  private readonly alphas: Float32Array
  private readonly geometry = new THREE.BufferGeometry()
  private readonly material: THREE.ShaderMaterial
  private readonly scratch = new THREE.Color()

  /**
   * @param capacity - Most particles alive at once. Extra bursts are trimmed.
   * @param glow - True for additive, self-lit glows such as lantern light.
   */
  constructor(
    private readonly capacity: number,
    glow = false,
  ) {
    this.positions = new Float32Array(capacity * 3)
    this.colors = new Float32Array(capacity * 3)
    this.sizes = new Float32Array(capacity)
    this.alphas = new Float32Array(capacity)
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setDrawRange(0, 0)
    this.material = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { uPixel: { value: 600 }, uGlow: { value: glow ? 1 : 0 } },
      ]),
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
      blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending,
    })
    // Shared objects, so the bend and the light stay in step with the rest of the scene.
    this.material.uniforms.uCurveOrigin = curveUniforms.uCurveOrigin
    this.material.uniforms.uCurve = curveUniforms.uCurve
    this.material.uniforms.uTint = env.tint
    this.points = new THREE.Points(this.geometry, this.material)
    this.points.frustumCulled = false
    this.points.renderOrder = 3
    this.points.userData.noCurve = true
    for (let i = 0; i < capacity; i += 1) {
      this.pool.push({
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, size: 0, grow: 0, gravity: 0,
        drag: 0, alpha: 1, floor: -1, wx: 0, wz: 0, r: 1, g: 1, b: 1, steady: false,
      })
    }
  }

  /**
   * Emits a burst at one point.
   * @param x - World X.
   * @param y - World Y.
   * @param z - World Z.
   * @param burst - Shape of the burst.
   */
  emit(x: number, y: number, z: number, burst: Burst) {
    const speed = burst.speed ?? 2.4
    const lift = burst.lift ?? 3.2
    const spread = burst.spread ?? 0.7
    const lean = burst.lean ?? 0
    this.scratch.set(burst.color ?? '#f2f8fb')
    for (let i = 0; i < burst.count; i += 1) {
      const p = this.pool.pop()
      if (!p) return
      const angle = Math.random() * Math.PI * 2
      const out = speed * (0.35 + Math.random() * 0.65)
      p.x = x + (Math.random() - 0.5) * 0.2
      p.y = y
      p.z = z + (Math.random() - 0.5) * 0.2
      p.vx = Math.cos(angle) * out * spread + (burst.dirX ?? 0) * lean * speed
      p.vz = Math.sin(angle) * out * spread + (burst.dirZ ?? 0) * lean * speed
      p.vy = lift * (0.55 + Math.random() * 0.45)
      p.max = (burst.life ?? 1.1) * (0.7 + Math.random() * 0.5)
      p.life = p.max
      p.size = (burst.size ?? 0.35) * (0.7 + Math.random() * 0.6)
      p.grow = burst.grow ?? p.size
      p.gravity = burst.gravity ?? 9.8
      p.drag = burst.drag ?? 0.4
      p.alpha = burst.alpha ?? 0.85
      p.floor = burst.floor ?? -0.6
      p.wx = burst.windX ?? 0
      p.wz = burst.windZ ?? 0
      p.r = this.scratch.r
      p.g = this.scratch.g
      p.b = this.scratch.b
      p.steady = false
      this.live.push(p)
    }
  }

  /**
   * Places a fixed glow for this frame only. Glow sets call `clear()` first, then one `glow()` per light.
   */
  glow(x: number, y: number, z: number, size: number, color: THREE.Color, alpha: number) {
    const p = this.pool.pop()
    if (!p) return
    p.x = x
    p.y = y
    p.z = z
    p.vx = 0
    p.vy = 0
    p.vz = 0
    p.life = 1e-4
    p.max = 1
    p.size = size
    p.grow = size
    p.gravity = 0
    p.drag = 0
    p.alpha = alpha
    p.floor = -1e9
    p.wx = 0
    p.wz = 0
    p.r = color.r
    p.g = color.g
    p.b = color.b
    p.steady = true
    this.live.push(p)
  }

  /** Writes every live particle without moving it. Used by glow sets. */
  flush() {
    this.write()
    for (const p of this.live) this.pool.push(p)
    this.live.length = 0
  }

  /**
   * @param dt - Seconds since the last frame.
   * @param pixel - Viewport height over 2·tan(fov/2), so sizes are in metres.
   */
  update(dt: number, pixel: number) {
    this.material.uniforms.uPixel.value = pixel
    for (let i = this.live.length - 1; i >= 0; i -= 1) {
      const p = this.live[i]
      p.life -= dt
      const damp = Math.exp(-p.drag * dt)
      p.vx = p.vx * damp + p.wx * (1 - damp)
      p.vz = p.vz * damp + p.wz * (1 - damp)
      p.vy = p.vy * damp - p.gravity * dt
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.z += p.vz * dt
      if (p.life <= 0 || p.y < p.floor) {
        this.live[i] = this.live[this.live.length - 1]
        this.live.pop()
        this.pool.push(p)
      }
    }
    this.write()
  }

  setPixel(pixel: number) {
    this.material.uniforms.uPixel.value = pixel
  }

  /** Live particle count, for tests. */
  get count() {
    return this.live.length
  }

  private write() {
    const count = Math.min(this.live.length, this.capacity)
    for (let i = 0; i < count; i += 1) {
      const p = this.live[i]
      const t = 1 - Math.max(p.life, 0) / p.max
      this.positions[i * 3] = p.x
      this.positions[i * 3 + 1] = p.y
      this.positions[i * 3 + 2] = p.z
      this.colors[i * 3] = p.r
      this.colors[i * 3 + 1] = p.g
      this.colors[i * 3 + 2] = p.b
      this.sizes[i] = p.size + (p.grow - p.size) * t
      // Quick fade in, slow fade out.
      this.alphas[i] = p.steady ? p.alpha : p.alpha * Math.min(t * 8, 1) * (1 - t * t)
    }
    this.geometry.setDrawRange(0, count)
    for (const name of ['position', 'aColor', 'aSize', 'aAlpha']) this.geometry.attributes[name].needsUpdate = true
  }
}
