import * as THREE from 'three'
import { curveUniforms } from './curve'
import type { Quality } from './settings'

/** Half the width of the square of sky that wraps around the camera, in metres. */
const SPAN = 260

const VERTEX = /* glsl */ `
uniform vec2 uCurveOrigin;
uniform float uCurve;
attribute vec3 aCenter;
attribute vec2 aSize;
attribute vec2 aCell;
attribute float aShade;
attribute float aAlpha;
varying vec2 vUv;
varying float vLocalY;
varying float vShade;
varying float vAlpha;
varying float vHaze;
void main() {
  // Clouds bend with the sea, so they climb over the horizon as you sail toward them.
  vec3 center = aCenter;
  vec2 bend = center.xz - uCurveOrigin;
  center.y -= dot(bend, bend) * uCurve;
  vec3 toCam = cameraPosition - center;
  // Upright billboards: they turn to face the camera but never tilt, so a cloud keeps a flat base.
  vec3 right = normalize(vec3(toCam.z, 0.0, -toCam.x));
  vec3 world = center + right * position.x * aSize.x + vec3(0.0, 1.0, 0.0) * position.y * aSize.y;
  vUv = aCell + (position.xy + 0.5) * 0.5;
  vLocalY = position.y + 0.5;
  vShade = aShade;
  vAlpha = aAlpha;
  vHaze = smoothstep(${(SPAN * 0.3).toFixed(1)}, ${(SPAN * 0.95).toFixed(1)}, length(toCam.xz));
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}
`

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uLit;
uniform vec3 uShadow;
uniform vec3 uHorizon;
varying vec2 vUv;
varying float vLocalY;
varying float vShade;
varying float vAlpha;
varying float vHaze;
void main() {
  vec4 tex = texture2D(uMap, vUv);
  float alpha = tex.a * vAlpha;
  if (alpha < 0.01) discard;
  // Bright tops, grey bellies: the texture's own shading plus where this puff sits in the cloud.
  float lit = clamp(tex.r * 0.8 + vLocalY * 0.25 + vShade * 0.3 - 0.22, 0.0, 1.0);
  vec3 color = mix(uShadow, uLit, lit);
  color = mix(color, uHorizon, vHaze * 0.75);
  gl_FragColor = vec4(color, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

type Formation = {
  x: number
  z: number
  y: number
  /** Formations with a rank below the sky cover are shown. */
  rank: number
  /** Puffs, as offsets from the formation center. */
  puffs: { dx: number; dy: number; dz: number; w: number; h: number; cell: number; shade: number }[]
}

function rngFrom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Four cumulus puffs on one 512px canvas, two by two.
 * Red is how sunlit the puff is, alpha is how thick it is.
 */
function makeAtlas() {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 512
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.Texture()
  const rng = rngFrom(91)
  for (let cell = 0; cell < 4; cell += 1) {
    const ox = (cell % 2) * 256
    const oy = Math.floor(cell / 2) * 256
    const blob = (x: number, y: number, r: number) => {
      const gradient = ctx.createRadialGradient(ox + x, oy + y - r * 0.35, r * 0.1, ox + x, oy + y, r)
      gradient.addColorStop(0, 'rgba(255,255,255,0.95)')
      gradient.addColorStop(0.55, 'rgba(214,214,214,0.8)')
      gradient.addColorStop(1, 'rgba(150,150,150,0)')
      ctx.fillStyle = gradient
      ctx.beginPath()
      ctx.arc(ox + x, oy + y, r, 0, Math.PI * 2)
      ctx.fill()
    }
    const base = 5 + Math.floor(rng() * 3)
    for (let i = 0; i < base; i += 1) blob(46 + (i / (base - 1)) * 164 + (rng() - 0.5) * 16, 180 + rng() * 14, 30 + rng() * 18)
    const top = 3 + Math.floor(rng() * 3)
    for (let i = 0; i < top; i += 1) blob(80 + rng() * 96, 120 + rng() * 34, 38 + rng() * 24)
    blob(110 + rng() * 36, 92 + rng() * 20, 30 + rng() * 14)
    // Flatten the base: clouds sit on a level where the air condenses.
    const cut = ctx.createLinearGradient(0, oy + 186, 0, oy + 228)
    cut.addColorStop(0, 'rgba(0,0,0,0)')
    cut.addColorStop(1, 'rgba(0,0,0,1)')
    ctx.globalCompositeOperation = 'destination-out'
    ctx.fillStyle = cut
    ctx.fillRect(ox, oy + 186, 256, 70)
    ctx.globalCompositeOperation = 'source-over'
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.NoColorSpace
  texture.generateMipmaps = true
  texture.minFilter = THREE.LinearMipmapLinearFilter
  return texture
}

/**
 * Billboard cumulus that drift with the wind and wrap around the camera.
 * The sky cover picks how many formations are out, so a squall fills the sky without new geometry.
 */
export class Clouds {
  readonly mesh: THREE.Mesh
  readonly uniforms = {
    uMap: { value: null as THREE.Texture | null },
    uLit: { value: new THREE.Color('#ffffff') },
    uShadow: { value: new THREE.Color('#a9b9c9') },
    uHorizon: { value: new THREE.Color('#c5dff0') },
    uCurveOrigin: curveUniforms.uCurveOrigin,
    uCurve: curveUniforms.uCurve,
  }
  private readonly formations: Formation[] = []
  private readonly order: { f: Formation; p: number; d: number }[] = []
  private readonly centers: Float32Array
  private readonly sizes: Float32Array
  private readonly cells: Float32Array
  private readonly shades: Float32Array
  private readonly alphas: Float32Array
  private readonly geometry: THREE.InstancedBufferGeometry

  constructor(quality: Quality) {
    const count = quality.phone ? 14 : quality.device === 'tablet' ? 18 : 24
    const puffs = quality.phone ? 5 : 7
    const rng = rngFrom(7)
    for (let i = 0; i < count; i += 1) {
      const wide = 34 + rng() * 34
      const list: Formation['puffs'] = []
      for (let p = 0; p < puffs; p += 1) {
        const along = p / (puffs - 1) - 0.5
        const middle = 1 - Math.abs(along) * 2
        list.push({
          dx: along * wide + (rng() - 0.5) * 6,
          dy: middle * (4 + rng() * 6) + rng() * 2,
          dz: (rng() - 0.5) * 14,
          w: 30 + rng() * 18 + middle * 14,
          h: 20 + rng() * 10 + middle * 14,
          cell: Math.floor(rng() * 4),
          shade: middle * 0.5 + rng() * 0.3,
        })
      }
      this.formations.push({
        x: (rng() * 2 - 1) * SPAN,
        z: (rng() * 2 - 1) * SPAN,
        // With the bend, a cloud this high shows above the horizon from roughly 110 to 210 m away.
        y: 36 + rng() * 14,
        rank: (i + rng()) / count,
        puffs: list,
      })
    }
    for (const f of this.formations) for (let p = 0; p < f.puffs.length; p += 1) this.order.push({ f, p, d: 0 })

    const total = this.order.length
    this.centers = new Float32Array(total * 3)
    this.sizes = new Float32Array(total * 2)
    this.cells = new Float32Array(total * 2)
    this.shades = new Float32Array(total)
    this.alphas = new Float32Array(total)

    const quad = new THREE.PlaneGeometry(1, 1)
    this.geometry = new THREE.InstancedBufferGeometry()
    this.geometry.index = quad.index
    this.geometry.setAttribute('position', quad.attributes.position)
    this.geometry.setAttribute('aCenter', new THREE.InstancedBufferAttribute(this.centers, 3).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aSize', new THREE.InstancedBufferAttribute(this.sizes, 2).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aCell', new THREE.InstancedBufferAttribute(this.cells, 2).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aShade', new THREE.InstancedBufferAttribute(this.shades, 1).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aAlpha', new THREE.InstancedBufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage))
    this.geometry.instanceCount = total

    this.uniforms.uMap.value = makeAtlas()
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: false,
    })
    this.mesh = new THREE.Mesh(this.geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 0
    this.mesh.userData.noCurve = true
  }

  /**
   * Drifts, wraps, fades, and sorts the puffs back to front.
   * @param dt - Seconds since the last frame.
   * @param camera - Camera position. The cloud field is centered on it.
   * @param windX - Drift in m/s.
   * @param windZ - Drift in m/s.
   * @param cover - 0 a few fair-weather clouds, 1 overcast.
   */
  update(dt: number, camera: THREE.Vector3, windX: number, windZ: number, cover: number) {
    const span2 = SPAN * 2
    for (const f of this.formations) {
      f.x += windX * dt
      f.z += windZ * dt
    }
    for (const item of this.order) {
      const f = item.f
      const puff = f.puffs[item.p]
      const fx = camera.x + ((((f.x - camera.x + SPAN) % span2) + span2) % span2) - SPAN
      const fz = camera.z + ((((f.z - camera.z + SPAN) % span2) + span2) % span2) - SPAN
      const dx = fx + puff.dx - camera.x
      const dz = fz + puff.dz - camera.z
      item.d = dx * dx + dz * dz
    }
    this.order.sort((a, b) => b.d - a.d)
    for (let i = 0; i < this.order.length; i += 1) {
      const { f, p, d } = this.order[i]
      const puff = f.puffs[p]
      const fx = camera.x + ((((f.x - camera.x + SPAN) % span2) + span2) % span2) - SPAN
      const fz = camera.z + ((((f.z - camera.z + SPAN) % span2) + span2) % span2) - SPAN
      // A storm also brings the base down a little, so the sky feels lower.
      const y = f.y - cover * 6 + puff.dy
      this.centers[i * 3] = fx + puff.dx
      this.centers[i * 3 + 1] = y
      this.centers[i * 3 + 2] = fz + puff.dz
      const grow = 1 + cover * 0.35
      this.sizes[i * 2] = puff.w * grow
      this.sizes[i * 2 + 1] = puff.h * grow
      this.cells[i * 2] = (puff.cell % 2) * 0.5
      this.cells[i * 2 + 1] = Math.floor(puff.cell / 2) === 0 ? 0.5 : 0
      this.shades[i] = puff.shade
      const shown = THREE.MathUtils.clamp((cover - f.rank) / 0.14, 0, 1)
      const dist = Math.sqrt(d)
      const edge = 1 - THREE.MathUtils.smoothstep(dist, SPAN * 0.78, SPAN * 0.98)
      this.alphas[i] = shown * edge
    }
    for (const name of ['aCenter', 'aSize', 'aCell', 'aShade', 'aAlpha']) this.geometry.attributes[name].needsUpdate = true
  }

  /**
   * @param lit - Sunlit tops.
   * @param shadow - Undersides.
   * @param horizon - Far clouds fade toward this.
   */
  setColors(lit: THREE.Color, shadow: THREE.Color, horizon: THREE.Color) {
    this.uniforms.uLit.value.copy(lit)
    this.uniforms.uShadow.value.copy(shadow)
    this.uniforms.uHorizon.value.copy(horizon)
  }
}
