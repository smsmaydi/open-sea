import * as THREE from 'three'
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js'
import { curveDrop, curveUniforms } from './curve'
import { env } from './env'
import { loadGltf } from './kit'
import type { OpenWater } from './Fauna'
import type { Particles } from './Particles'
import { WAVE_GLSL, swellAmp, waveHeight } from './waves'

/** Seconds from the first ripple to the last tentacle going under. */
const SHOW = 27

type Arm = {
  root: THREE.Group
  mixer: THREE.AnimationMixer
  idle: THREE.AnimationAction
  strike: THREE.AnimationAction | null
  delay: number
  height: number
  surfaced: boolean
  nextStrike: number
  striking: number
}

const ease = (t: number) => t * t * (3 - 2 * t)

/**
 * A kraken far off the bow. It only shows itself: tentacles rise from a dark swirl, thrash, and sink again.
 * The tentacles are skinned, so the horizon bend is applied to the whole group instead of in the shader.
 */
export class Kraken {
  readonly group = new THREE.Group()
  private readonly body = new THREE.Group()
  private readonly arms: Arm[] = []
  private readonly swirl: THREE.Mesh
  private readonly swirlUniforms = {
    uTime: { value: 0 },
    uAmp: { value: 1 },
    uAlpha: { value: 0 },
    uCenter: { value: new THREE.Vector2() },
    uTint: env.tint,
    uCurveOrigin: curveUniforms.uCurveOrigin,
    uCurve: curveUniforms.uCurve,
  }
  private readonly hump: THREE.Group
  private t = -1
  private ready = false
  private readonly center = new THREE.Vector3()
  private readonly normal = new THREE.Vector3()
  private readonly tilt = new THREE.Quaternion()
  private readonly up = new THREE.Vector3(0, 1, 0)
  /** Set when the first tentacle breaks the surface. */
  rose = false
  /** Set when a tentacle slams down. */
  slammed = false

  constructor() {
    this.group.userData.noCurve = true
    this.group.visible = false
    this.group.add(this.body)

    const geometry = new THREE.CircleGeometry(18, 48)
    geometry.rotateX(-Math.PI / 2)
    this.swirl = new THREE.Mesh(
      geometry,
      new THREE.ShaderMaterial({
        uniforms: this.swirlUniforms,
        vertexShader: /* glsl */ `
          uniform float uTime;
          uniform float uAmp;
          uniform vec2 uCurveOrigin;
          uniform float uCurve;
          varying vec2 vLocal;
          ${WAVE_GLSL}
          void main() {
            vec4 world = modelMatrix * vec4(position, 1.0);
            vLocal = position.xz;
            world.y = getWave(world.xz) + 0.09;
            vec2 delta = world.xz - uCurveOrigin;
            world.y -= dot(delta, delta) * uCurve;
            gl_Position = projectionMatrix * viewMatrix * world;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uAlpha;
          uniform vec3 uTint;
          varying vec2 vLocal;
          void main() {
            float r = length(vLocal) / 18.0;
            float a = atan(vLocal.y, vLocal.x);
            // A dark well with foam arms winding into it.
            float spiral = sin(a * 3.0 + r * 16.0 - uTime * 2.2);
            float foam = smoothstep(0.55, 0.95, spiral) * smoothstep(1.0, 0.35, r) * smoothstep(0.05, 0.3, r);
            float dark = smoothstep(1.0, 0.2, r) * 0.55;
            vec3 color = mix(vec3(0.0, 0.05, 0.08), vec3(0.9, 0.96, 1.0) * uTint, foam);
            float alpha = max(dark, foam * 0.85) * uAlpha;
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(color, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    )
    this.swirl.frustumCulled = false
    this.swirl.renderOrder = 2
    this.swirl.userData.noCurve = true
    this.swirl.visible = false

    // The crown of the head with two pale eyes, just breaking the surface.
    this.hump = new THREE.Group()
    const skin = new THREE.MeshStandardMaterial({ color: '#5a2f3c', roughness: 0.55, flatShading: true })
    const dome = new THREE.Mesh(new THREE.SphereGeometry(3.4, 14, 10), skin)
    dome.scale.set(1.25, 0.8, 1)
    const eyeMat = new THREE.MeshStandardMaterial({ color: '#f5e27a', emissive: '#f2c53d', emissiveIntensity: 0.9 })
    const pupilMat = new THREE.MeshBasicMaterial({ color: '#120a08' })
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 8), eyeMat)
      eye.position.set(side * 1.5, 1.05, 2.75)
      const pupil = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.6, 0.1), pupilMat)
      pupil.position.set(0, 0, 0.5)
      eye.add(pupil)
      dome.add(eye)
    }
    this.hump.add(dome)
    this.body.add(this.hump)

    void loadGltf('Characters_Tentacle').then((gltf) => {
      const clips = gltf.animations
      const idle = clips.find((clip) => clip.name === 'Tentacle_Idle') ?? clips[0]
      const strikes = clips.filter((clip) => clip.name !== idle?.name)
      // A deeper, wetter red than the kit's toy pink. Only the kraken uses this file, so the source is tinted once.
      gltf.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh
        if (mesh.isMesh) (mesh.material as THREE.MeshStandardMaterial).color?.set('#b4687e')
      })
      const count = 6
      for (let i = 0; i < count; i += 1) {
        const model = cloneSkinned(gltf.scene)
        model.traverse((obj) => {
          const mesh = obj as THREE.SkinnedMesh
          if (!mesh.isMesh) return
          mesh.frustumCulled = false
          mesh.castShadow = false
          mesh.receiveShadow = false
        })
        const root = new THREE.Group()
        const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.5
        const reach = 6 + Math.random() * 4
        root.position.set(Math.sin(angle) * reach, 0, Math.cos(angle) * reach)
        root.rotation.y = angle + Math.PI + (Math.random() - 0.5) * 0.8
        const scale = 0.5 + Math.random() * 0.25
        model.scale.setScalar(scale)
        root.add(model)
        this.body.add(root)
        const mixer = new THREE.AnimationMixer(model)
        const action = mixer.clipAction(idle)
        action.timeScale = 0.55 + Math.random() * 0.4
        action.time = Math.random() * idle.duration
        action.play()
        const strikeClip = strikes.length ? strikes[i % strikes.length] : null
        this.arms.push({
          root,
          mixer,
          idle: action,
          strike: strikeClip ? mixer.clipAction(strikeClip) : null,
          delay: Math.random() * 2.2,
          height: 19.7 * scale,
          surfaced: false,
          nextStrike: 6 + Math.random() * 10,
          striking: 0,
        })
      }
      this.ready = true
    })
  }

  get busy() {
    return this.t >= 0
  }

  /**
   * Picks open water far ahead of the camera.
   * @param camera - Viewer.
   * @param forward - Camera look direction.
   * @param open - Rejects spots near islands.
   * @returns True when it appeared.
   */
  spawn(camera: THREE.Vector3, forward: THREE.Vector3, open: OpenWater) {
    if (this.busy || !this.ready) return false
    const heading = Math.atan2(forward.x, forward.z)
    for (let attempt = 0; attempt < 16; attempt += 1) {
      // Inside the view: a narrow portrait screen only shows about 25° either side.
      const angle = heading + (Math.random() - 0.5) * 0.6
      const distance = 56 + Math.random() * 34
      const x = camera.x + Math.sin(angle) * distance
      const z = camera.z + Math.cos(angle) * distance
      if (!open(x, z, 13) || Math.hypot(x, z) > 150) continue
      // No island in the line of sight, or nobody sees it.
      let seen = true
      for (let k = 0.3; k < 0.95 && seen; k += 0.15) seen = open(camera.x + (x - camera.x) * k, camera.z + (z - camera.z) * k, 1)
      if (!seen) continue
      this.center.set(x, 0, z)
      this.t = 0
      this.group.visible = true
      this.swirl.visible = true
      this.rose = false
      // Face the viewer, so the eyes look at the ship.
      this.body.rotation.y = Math.atan2(camera.x - x, camera.z - z)
      for (const arm of this.arms) {
        arm.surfaced = false
        arm.nextStrike = 6 + Math.random() * 10
        arm.striking = 0
        arm.delay = Math.random() * 2.2
      }
      return true
    }
    return false
  }

  /** The swirl lives in world space with the sea, not under the tilted group. */
  get water() {
    return this.swirl
  }

  /**
   * @returns Loudness of a slam or a surfacing this frame, 0 when quiet.
   */
  update(dt: number, time: number, camera: THREE.Vector3, spray: Particles) {
    if (this.t < 0) return 0
    this.t += dt
    const t = this.t
    let noise = 0
    if (t > SHOW) {
      this.t = -1
      this.group.visible = false
      this.swirl.visible = false
      return 0
    }
    const water = waveHeight(this.center.x, this.center.z, time)
    // Hand-placed bend: drop the whole group by the curve at its center, and tilt it with the surface.
    const drop = curveDrop(this.center.x, this.center.z, camera.x, camera.z)
    this.group.position.set(this.center.x, water - drop, this.center.z)
    const k = 2 * curveUniforms.uCurve.value
    this.normal.set((this.center.x - camera.x) * k, 1, (this.center.z - camera.z) * k).normalize()
    this.tilt.setFromUnitVectors(this.up, this.normal)
    this.group.quaternion.copy(this.tilt)

    this.swirl.position.set(this.center.x, 0, this.center.z)
    this.swirlUniforms.uTime.value = time
    this.swirlUniforms.uAmp.value = swellAmp()
    this.swirlUniforms.uAlpha.value = Math.min(t / 3, 1) * (1 - THREE.MathUtils.smoothstep(t, SHOW - 4, SHOW))

    const sink = THREE.MathUtils.smoothstep(t, SHOW - 6.5, SHOW - 1)
    const humpRise = ease(THREE.MathUtils.clamp((t - 2.5) / 3, 0, 1)) * (1 - sink)
    this.hump.position.y = THREE.MathUtils.lerp(-4.5, -1.1, humpRise) + Math.sin(time * 0.9) * 0.15

    for (const arm of this.arms) {
      const rise = ease(THREE.MathUtils.clamp((t - 1.5 - arm.delay) / 3.2, 0, 1)) * (1 - sink)
      arm.root.position.y = -arm.height * 0.98 + rise * arm.height * 0.86 + Math.sin(time * 1.3 + arm.delay) * 0.2
      arm.root.visible = rise > 0.001
      const surfaced = rise > 0.05
      if (surfaced !== arm.surfaced) {
        arm.surfaced = surfaced
        arm.root.updateWorldMatrix(true, false)
        const at = new THREE.Vector3().setFromMatrixPosition(arm.root.matrixWorld)
        spray.emit(at.x, water + 0.2, at.z, { count: 26, speed: 3.2, lift: 6, size: 0.8, grow: 1.6, life: 1.4 })
        noise = Math.max(noise, 0.6)
        if (surfaced) this.rose = true
      }
      arm.nextStrike -= dt
      if (arm.strike && rise > 0.95 && arm.nextStrike <= 0 && arm.striking <= 0) {
        arm.nextStrike = 7 + Math.random() * 8
        arm.striking = arm.strike.getClip().duration / 0.8
        arm.strike.reset()
        arm.strike.timeScale = 0.8
        arm.strike.setLoop(THREE.LoopOnce, 1)
        arm.strike.clampWhenFinished = false
        arm.idle.crossFadeTo(arm.strike, 0.35, false)
        arm.strike.play()
      }
      if (arm.striking > 0) {
        const before = arm.striking
        arm.striking -= dt
        const total = arm.strike ? arm.strike.getClip().duration / 0.8 : 1
        // The slam lands about halfway through the strike clip.
        if (before > total * 0.5 && arm.striking <= total * 0.5) {
          arm.root.updateWorldMatrix(true, false)
          const at = new THREE.Vector3(0, 0, arm.height * 0.45).applyMatrix4(arm.root.matrixWorld)
          spray.emit(at.x, water + 0.3, at.z, { count: 40, speed: 4.5, lift: 8, size: 1, grow: 2.2, life: 1.6 })
          this.slammed = true
          noise = 1
        }
        if (arm.striking <= 0 && arm.strike) {
          arm.idle.reset().play()
          arm.strike.crossFadeTo(arm.idle, 0.5, false)
        }
      }
      arm.mixer.update(dt)
    }
    return noise
  }
}
