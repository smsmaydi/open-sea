import * as THREE from 'three'
import { curveDrop, curveUniforms } from './curve'
import { env } from './env'
import type { Quality } from './settings'

/** Size of the box of rain that travels with the camera, in metres. */
const RAIN_BOX = new THREE.Vector3(46, 28, 46)

/**
 * Rain streaks. Each drop falls on the GPU and wraps inside a box around the camera, so nothing is moved on the CPU.
 */
export class Rain {
  readonly mesh: THREE.LineSegments
  private readonly uniforms = {
    uCenter: { value: new THREE.Vector3() },
    uTime: { value: 0 },
    uFall: { value: new THREE.Vector3(1.5, -24, 0.5) },
    uBox: { value: RAIN_BOX.clone() },
    uRain: env.rain,
    uTint: env.tint,
  }

  constructor(quality: Quality) {
    const count = quality.phone ? 900 : quality.device === 'tablet' ? 1300 : 2200
    const base = new Float32Array(count * 6)
    const ends = new Float32Array(count * 2)
    for (let i = 0; i < count; i += 1) {
      const x = Math.random()
      const y = Math.random()
      const z = Math.random()
      base.set([x, y, z, x, y, z], i * 6)
      ends[i * 2] = 0
      ends[i * 2 + 1] = 1
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(base, 3))
    geometry.setAttribute('aEnd', new THREE.BufferAttribute(ends, 1))
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        uniform vec3 uCenter;
        uniform float uTime;
        uniform vec3 uFall;
        uniform vec3 uBox;
        attribute float aEnd;
        varying float vFade;
        void main() {
          vec3 corner = uCenter - uBox * 0.5;
          vec3 p = position * uBox + uFall * uTime * (0.8 + position.x * 0.4);
          p = mod(p - corner, uBox) + corner;
          // The streak is the distance a drop falls in about 1/20 s.
          p += uFall * 0.05 * aEnd;
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float depth = -mv.z;
          vFade = smoothstep(0.5, 3.0, depth) * (1.0 - smoothstep(14.0, 23.0, depth));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uRain;
        uniform vec3 uTint;
        varying float vFade;
        void main() {
          float alpha = uRain * 0.42 * vFade;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(vec3(0.78, 0.84, 0.9) * uTint, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      fog: false,
    })
    this.mesh = new THREE.LineSegments(geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 4
    this.mesh.userData.noCurve = true
  }

  /**
   * @param camera - The box follows this.
   * @param time - Seconds.
   * @param windX - Sideways drift, m/s.
   * @param windZ - Sideways drift, m/s.
   */
  update(camera: THREE.Vector3, time: number, windX: number, windZ: number) {
    this.mesh.visible = env.rain.value > 0.01
    this.uniforms.uCenter.value.set(camera.x, camera.y - 2, camera.z)
    this.uniforms.uTime.value = time
    this.uniforms.uFall.value.set(windX * 1.6, -24, windZ * 1.6)
  }
}

/**
 * A lightning bolt far out at sea: a jagged ribbon with a branch or two, shown for a few frames.
 */
export class Bolt {
  readonly mesh: THREE.Mesh
  private readonly material: THREE.MeshBasicMaterial
  private life = 0

  constructor() {
    this.material = new THREE.MeshBasicMaterial({
      color: '#eef3ff',
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.mesh.userData.noCurve = true
  }

  /**
   * Builds a new bolt that hits the sea at a point.
   * @param x - World X where it lands.
   * @param z - World Z where it lands.
   * @param camera - Viewer, so the ribbon faces it and lands on the bent horizon.
   */
  strike(x: number, z: number, camera: THREE.Vector3) {
    const ground = -curveDrop(x, z, camera.x, camera.z)
    const toCam = new THREE.Vector3(camera.x - x, 0, camera.z - z).normalize()
    const side = new THREE.Vector3(toCam.z, 0, -toCam.x)
    const vertices: number[] = []
    const ribbon = (points: THREE.Vector3[], width: number) => {
      for (let i = 0; i < points.length - 1; i += 1) {
        const a = points[i]
        const b = points[i + 1]
        const wa = width * (1 - (i / points.length) * 0.4)
        const wb = width * (1 - ((i + 1) / points.length) * 0.4)
        vertices.push(
          a.x - side.x * wa, a.y, a.z - side.z * wa,
          a.x + side.x * wa, a.y, a.z + side.z * wa,
          b.x + side.x * wb, b.y, b.z + side.z * wb,
          a.x - side.x * wa, a.y, a.z - side.z * wa,
          b.x + side.x * wb, b.y, b.z + side.z * wb,
          b.x - side.x * wb, b.y, b.z - side.z * wb,
        )
      }
    }
    const top = 95
    const trunk: THREE.Vector3[] = []
    let px = x + (Math.random() - 0.5) * 20
    let pz = z + (Math.random() - 0.5) * 20
    const steps = 16
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps
      trunk.push(new THREE.Vector3(px, ground + top * (1 - t), pz))
      px += side.x * (Math.random() - 0.5) * 9 + (x - px) * 0.18
      pz += side.z * (Math.random() - 0.5) * 9 + (z - pz) * 0.18
    }
    trunk[trunk.length - 1].set(x, ground, z)
    ribbon(trunk, 0.55)
    for (let b = 0; b < 2; b += 1) {
      const from = trunk[3 + Math.floor(Math.random() * 6)]
      const branch = [from.clone()]
      const dir = Math.random() < 0.5 ? -1 : 1
      for (let i = 1; i < 6; i += 1) {
        const last = branch[i - 1]
        branch.push(new THREE.Vector3(last.x + side.x * dir * (3 + Math.random() * 4), last.y - 5 - Math.random() * 4, last.z + side.z * dir * (3 + Math.random() * 4)))
      }
      ribbon(branch, 0.3)
    }
    this.mesh.geometry.dispose()
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
    this.mesh.geometry = geometry
    this.mesh.visible = true
    this.life = 0.42
  }

  /** @returns The flash strength this frame, 0..1. */
  update(dt: number) {
    if (this.life <= 0) {
      this.mesh.visible = false
      return 0
    }
    this.life -= dt
    // Two flickers, like a real return stroke.
    const t = 0.42 - this.life
    const flicker = t < 0.08 ? 1 : t < 0.14 ? 0.25 : t < 0.22 ? 0.9 : Math.max(0, 1 - (t - 0.22) / 0.2)
    this.material.opacity = flicker
    if (this.life <= 0) this.mesh.visible = false
    return flicker
  }
}

/**
 * A rainbow opposite the sun. It hangs at a fixed distance from the camera, as a real one seems to.
 */
export class Rainbow {
  readonly mesh: THREE.Mesh
  private readonly uniforms = { uAlpha: { value: 0 }, uInner: { value: 176 }, uOuter: { value: 194 } }

  constructor() {
    const geometry = new THREE.RingGeometry(176, 194, 96, 1, 0, Math.PI)
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vLocal;
        void main() {
          vLocal = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uAlpha;
        uniform float uInner;
        uniform float uOuter;
        varying vec2 vLocal;
        void main() {
          float t = (length(vLocal) - uInner) / (uOuter - uInner);
          float hue = (1.0 - t) * 0.78;
          vec3 color = clamp(abs(fract(hue + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
          float band = pow(sin(clamp(t, 0.0, 1.0) * 3.14159), 1.4);
          // The feet fade into the haze over the sea.
          float feet = smoothstep(112.0, 150.0, vLocal.y);
          float alpha = band * feet * uAlpha * 0.32;
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(color, alpha);
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    })
    this.mesh = new THREE.Mesh(geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = -1
    this.mesh.userData.noCurve = true
  }

  /**
   * @param camera - Viewer.
   * @param sun - Direction toward the sun.
   * @param alpha - 0 hidden to 1 full.
   */
  update(camera: THREE.Vector3, sun: THREE.Vector3, alpha: number) {
    this.uniforms.uAlpha.value = alpha
    this.mesh.visible = alpha > 0.01
    if (!this.mesh.visible) return
    const ax = -sun.x
    const az = -sun.z
    const len = Math.hypot(ax, az) || 1
    const distance = 260
    // Only the crown of the bow fits in the strip of sky the camera sees, so the center sits far below.
    this.mesh.position.set(camera.x + (ax / len) * distance, camera.y - 176, camera.z + (az / len) * distance)
    this.mesh.rotation.set(0, Math.atan2(-ax, -az), 0)
  }
}

type Bank = { x: number; z: number; radius: number; phase: number }

/** Out past the islands, so the CV stays in clear air and fog is something you find by exploring. */
const BANKS: Bank[] = [
  { x: -88, z: 12, radius: 17, phase: 0 },
  { x: 86, z: 42, radius: 16, phase: 2.1 },
  { x: 38, z: -88, radius: 16, phase: 4.2 },
]

/**
 * Low fog banks lying on the water in a few places. Sailing into one closes the scene fog around the ship.
 */
export class FogBanks {
  readonly mesh: THREE.Mesh
  private readonly uniforms = {
    uColor: { value: new THREE.Color('#e3edf3') },
    uTint: env.tint,
    uCurveOrigin: curveUniforms.uCurveOrigin,
    uCurve: curveUniforms.uCurve,
    uMap: { value: null as THREE.Texture | null },
    uAlpha: { value: 1 },
  }
  private readonly centers: Float32Array
  private readonly offsets: { bank: number; dx: number; dz: number; y: number; w: number; h: number }[] = []
  private readonly geometry: THREE.InstancedBufferGeometry
  private readonly live = BANKS.map((bank) => ({ ...bank }))

  constructor(quality: Quality) {
    const per = quality.phone ? 9 : 15
    for (let b = 0; b < BANKS.length; b += 1) {
      const radius = BANKS[b].radius
      for (let i = 0; i < per; i += 1) {
        const angle = Math.random() * Math.PI * 2
        const dist = Math.sqrt(Math.random()) * radius
        this.offsets.push({
          bank: b,
          dx: Math.cos(angle) * dist,
          dz: Math.sin(angle) * dist,
          y: 1.2 + Math.random() * 2.4,
          w: 14 + Math.random() * 10,
          h: 6 + Math.random() * 4,
        })
      }
    }
    const total = this.offsets.length
    this.centers = new Float32Array(total * 3)
    const sizes = new Float32Array(total * 2)
    this.offsets.forEach((o, i) => sizes.set([o.w, o.h], i * 2))
    const quad = new THREE.PlaneGeometry(1, 1)
    this.geometry = new THREE.InstancedBufferGeometry()
    this.geometry.index = quad.index
    this.geometry.setAttribute('position', quad.attributes.position)
    this.geometry.setAttribute('aCenter', new THREE.InstancedBufferAttribute(this.centers, 3).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 2))
    this.geometry.instanceCount = total
    this.uniforms.uMap.value = softDisc()
    const material = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
      vertexShader: /* glsl */ `
        uniform vec2 uCurveOrigin;
        uniform float uCurve;
        attribute vec3 aCenter;
        attribute vec2 aSize;
        varying vec2 vUv;
        varying float vNear;
        #include <fog_pars_vertex>
        void main() {
          vec3 center = aCenter;
          vec2 delta = center.xz - uCurveOrigin;
          center.y -= dot(delta, delta) * uCurve;
          vec3 toCam = cameraPosition - center;
          vec3 right = normalize(vec3(toCam.z, 0.0, -toCam.x));
          vec3 world = center + right * position.x * aSize.x + vec3(0.0, position.y * aSize.y, 0.0);
          vUv = position.xy + 0.5;
          // Fade a puff as the camera reaches it, so you never see the flat card from inside.
          vNear = smoothstep(aSize.x * 0.25, aSize.x * 0.8, length(toCam));
          vec4 mvPosition = viewMatrix * vec4(world, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform vec3 uColor;
        uniform vec3 uTint;
        uniform float uAlpha;
        varying vec2 vUv;
        varying float vNear;
        #include <fog_pars_fragment>
        void main() {
          float a = texture2D(uMap, vUv).a;
          // Thin at the waterline, so the card's lower edge does not cut a line into the sea.
          a *= smoothstep(0.0, 0.35, vUv.y);
          a *= 0.42 * vNear * uAlpha;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uColor * uTint, a);
          #include <fog_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      fog: true,
    })
    Object.assign(material.uniforms, this.uniforms)
    this.mesh = new THREE.Mesh(this.geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 3
    this.mesh.userData.noCurve = true
  }

  /**
   * Drifts the banks and reports how deep the ship is inside one.
   * @param time - Seconds.
   * @param shipX - Ship world X.
   * @param shipZ - Ship world Z.
   * @param color - Fog color for this hour.
   * @returns 0 in clear air to 1 in the middle of a bank.
   */
  update(time: number, shipX: number, shipZ: number, color: THREE.Color) {
    this.uniforms.uColor.value.copy(color)
    let inside = 0
    this.live.forEach((bank, i) => {
      const base = BANKS[i]
      bank.x = base.x + Math.sin(time * 0.02 + base.phase) * 9
      bank.z = base.z + Math.cos(time * 0.017 + base.phase) * 9
      const d = Math.hypot(shipX - bank.x, shipZ - bank.z)
      inside = Math.max(inside, 1 - THREE.MathUtils.smoothstep(d, bank.radius * 0.45, bank.radius * 1.15))
    })
    this.offsets.forEach((o, i) => {
      const bank = this.live[o.bank]
      this.centers[i * 3] = bank.x + o.dx + Math.sin(time * 0.1 + i) * 1.5
      this.centers[i * 3 + 1] = o.y
      this.centers[i * 3 + 2] = bank.z + o.dz + Math.cos(time * 0.08 + i) * 1.5
    })
    this.geometry.attributes.aCenter.needsUpdate = true
    return inside
  }
}

/** A round, soft alpha puff for fog cards. */
function softDisc() {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (ctx) {
    const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 62)
    gradient.addColorStop(0, 'rgba(255,255,255,1)')
    gradient.addColorStop(0.5, 'rgba(255,255,255,0.55)')
    gradient.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 128, 128)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.NoColorSpace
  return texture
}
