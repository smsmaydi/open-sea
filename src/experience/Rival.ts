import * as THREE from 'three'
import { applyCurve } from './curve'
import type { OpenWater } from './Fauna'
import { loadGltf } from './kit'
import type { Particles } from './Particles'
import type { Ship } from './Ship'
import { Wake } from './Wake'
import { waveHeight } from './waves'

const SPEED = 6.5
/** Sideways distance the rival keeps from the player as it passes. */
const PASS = 20
/** Metres the rival sails before and after it is abeam of the player. */
const LEG = 45
/** Muzzles along one side, in hull space. They match the galleon the player sails. */
const GUNS = [-1.71, -1.2, -0.7, -0.15]

type Ball = { mesh: THREE.Mesh; from: THREE.Vector3; to: THREE.Vector3; t: number; span: number; live: boolean }

/** A black flag with a white skull and crossed bones, drawn on a canvas. */
function flagTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 84
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#111317'
    ctx.fillRect(0, 0, 128, 84)
    ctx.strokeStyle = '#e9e4d8'
    ctx.fillStyle = '#e9e4d8'
    ctx.lineWidth = 7
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(38, 70)
    ctx.lineTo(90, 26)
    ctx.moveTo(38, 26)
    ctx.lineTo(90, 70)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(64, 36, 17, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillRect(55, 44, 18, 12)
    ctx.fillStyle = '#111317'
    ctx.beginPath()
    ctx.arc(57, 35, 4.5, 0, Math.PI * 2)
    ctx.arc(71, 35, 4.5, 0, Math.PI * 2)
    ctx.fill()
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/**
 * A dark-hulled pirate ship that sails past the player, fires a ripple of warning shots that fall short, and sails on.
 * It is only for show: its balls never reach the player and nothing it does can be hit.
 */
export class Rival {
  readonly group = new THREE.Group()
  readonly wake = new Wake()
  private readonly hull = new THREE.Group()
  private readonly flag: THREE.Mesh
  private readonly balls: Ball[] = []
  private active = false
  /** Flat world position of the hull. */
  readonly position = new THREE.Vector3()
  private yaw = 0
  private fired = false
  private queue: { delay: number; gun: number }[] = []
  private fireSide: 1 | -1 = 1
  private age = 0
  private ready = false
  /** Set when it first comes in sight and when it fires. The world reads and clears them. */
  sighted = false
  firing = false
  /** Guns that went off this frame, with how far they are from the player, for sound. */
  readonly shots: number[] = []

  constructor() {
    this.group.add(this.hull)
    this.group.visible = false
    this.flag = new THREE.Mesh(
      new THREE.PlaneGeometry(1.2, 0.8, 6, 1),
      new THREE.MeshStandardMaterial({ map: flagTexture(), side: THREE.DoubleSide, roughness: 0.9 }),
    )
    applyCurve(this.flag.material as THREE.Material)
    this.flag.position.set(0, 5.55, -0.6)
    this.hull.add(this.flag)
    const ballGeo = new THREE.SphereGeometry(0.16, 8, 6)
    const ballMat = new THREE.MeshStandardMaterial({ color: '#2c3036', roughness: 0.7, metalness: 0.4 })
    applyCurve(ballMat)
    for (let i = 0; i < GUNS.length; i += 1) {
      const mesh = new THREE.Mesh(ballGeo, ballMat)
      mesh.visible = false
      this.group.add(mesh)
      this.balls.push({ mesh, from: new THREE.Vector3(), to: new THREE.Vector3(), t: 0, span: 1, live: false })
    }

    void loadGltf('Ship_Large').then((gltf) => {
      const model = gltf.scene.clone(true)
      const scale = 0.48
      const centerX = (-9.517061233520508 + 5.915895462036133) / 2
      model.scale.setScalar(scale)
      model.rotation.y = Math.PI / 2
      model.position.set(0, 0.32, centerX * scale)
      const tinted = new Map<THREE.Material, THREE.Material>()
      model.traverse((obj) => {
        const mesh = obj as THREE.Mesh
        if (!mesh.isMesh) return
        mesh.castShadow = true
        mesh.receiveShadow = false
        const source = mesh.material as THREE.MeshStandardMaterial
        let copy = tinted.get(source) as THREE.MeshStandardMaterial | undefined
        if (!copy) {
          copy = source.clone()
          // A tarred, weathered hull and dark canvas, so it never reads as the player's ship.
          copy.color.set('#5f5a63')
          delete copy.userData.curve
          applyCurve(copy)
          tinted.set(source, copy)
        }
        mesh.material = copy
      })
      this.hull.add(model)
      this.ready = true
    })
  }

  get busy() {
    return this.active
  }

  /**
   * Plans a pass down the player's side, on a line that stays clear of every island.
   * @returns True when it set sail.
   */
  spawn(ship: Ship, open: OpenWater) {
    if (this.active || !this.ready) return false
    // Try passes from every direction and keep the clear one whose start is most nearly ahead of the player.
    const shipFx = Math.sin(ship.yaw)
    const shipFz = Math.cos(ship.yaw)
    let best: { x: number; z: number; yaw: number; score: number } | null = null
    for (let step = 0; step < 32; step += 1) {
      const heading = (step / 32) * Math.PI * 2
      const fx = Math.sin(heading)
      const fz = Math.cos(heading)
      for (const side of [1, -1] as const) {
        const sx = ship.position.x + fx * LEG + fz * side * PASS
        const sz = ship.position.z + fz * LEG - fx * side * PASS
        const dx = sx - ship.position.x
        const dz = sz - ship.position.z
        const score = (dx * shipFx + dz * shipFz) / Math.hypot(dx, dz)
        if (best && score <= best.score) continue
        let clear = true
        for (let d = 0; d <= LEG * 2 && clear; d += 4) clear = open(sx - fx * d, sz - fz * d, 3)
        if (clear) best = { x: sx, z: sz, yaw: heading + Math.PI, score }
      }
    }
    if (best) {
      this.position.set(best.x, 0, best.z)
      this.yaw = best.yaw
      this.active = true
      this.fired = false
      this.queue = []
      this.age = 0
      this.sighted = true
      this.wake.clear()
      this.group.visible = true
      return true
    }
    return false
  }

  update(dt: number, time: number, ship: Ship, spray: Particles, smoke: Particles, onSplash: (x: number, z: number) => void) {
    this.shots.length = 0
    this.updateBalls(dt, time, spray, onSplash)
    if (!this.active) {
      this.wake.update(this.position.x, this.position.z, this.yaw, 0, 13, time)
      return
    }
    this.age += dt
    const fx = Math.sin(this.yaw)
    const fz = Math.cos(this.yaw)
    this.position.x += fx * SPEED * dt
    this.position.z += fz * SPEED * dt
    const x = this.position.x
    const z = this.position.z
    const y = waveHeight(x, z, time)
    const bow = waveHeight(x + fx * 3, z + fz * 3, time)
    const stern = waveHeight(x - fx * 3, z - fz * 3, time)
    this.hull.position.set(x, y + 0.12, z)
    this.hull.rotation.set(THREE.MathUtils.clamp((bow - stern) * 0.28, -0.18, 0.18), this.yaw, Math.sin(time * 0.7) * 0.03, 'YXZ')
    this.flag.rotation.y = Math.sin(time * 3.1) * 0.25
    this.wake.update(x, z, this.yaw, SPEED, 13, time)

    // Abeam of the player: fire the side that faces it.
    const dx = ship.position.x - x
    const dz = ship.position.z - z
    const along = dx * fx + dz * fz
    const distance = Math.hypot(dx, dz)
    if (!this.fired && along < 6 && distance < PASS + 18) {
      this.fired = true
      this.firing = true
      const rx = Math.cos(this.yaw)
      const rz = -Math.sin(this.yaw)
      this.fireSide = dx * rx + dz * rz > 0 ? 1 : -1
      GUNS.forEach((_, gun) => this.queue.push({ delay: gun * 0.16 + Math.random() * 0.05, gun }))
    }
    for (let i = this.queue.length - 1; i >= 0; i -= 1) {
      const item = this.queue[i]
      item.delay -= dt
      if (item.delay > 0) continue
      this.queue.splice(i, 1)
      this.fireGun(item.gun, ship, spray, smoke)
    }

    // Gone once it is well astern of the player, where the camera does not look.
    if (this.age > 6 && along < -LEG) {
      this.active = false
      this.group.visible = false
    }
  }

  private fireGun(gun: number, ship: Ship, spray: Particles, smoke: Particles) {
    this.hull.updateWorldMatrix(true, false)
    const muzzle = new THREE.Vector3(this.fireSide * 1.25, 0.42, GUNS[gun]).applyMatrix4(this.hull.matrixWorld)
    const rx = Math.cos(this.yaw) * this.fireSide
    const rz = -Math.sin(this.yaw) * this.fireSide
    spray.emit(muzzle.x + rx * 0.4, muzzle.y, muzzle.z + rz * 0.4, {
      count: 6,
      speed: 2,
      lift: 0.3,
      size: 0.9,
      grow: 0.3,
      life: 0.22,
      gravity: 0,
      color: '#ffb35c',
      alpha: 1,
      dirX: rx,
      dirZ: rz,
      lean: 1,
    })
    smoke.emit(muzzle.x + rx * 0.8, muzzle.y + 0.1, muzzle.z + rz * 0.8, {
      count: 7,
      speed: 2.6,
      spread: 0.5,
      lift: 0.6,
      size: 1.1,
      grow: 4.2,
      life: 3.2,
      gravity: -0.25,
      drag: 1.6,
      color: '#c9cdd1',
      alpha: 0.6,
      dirX: rx,
      dirZ: rz,
      lean: 0.9,
      windX: 1,
      floor: -10,
    })
    // Warning shots: they fall well short of the player.
    const dx = ship.position.x - muzzle.x
    const dz = ship.position.z - muzzle.z
    const reach = Math.hypot(dx, dz)
    const fall = reach * (0.42 + Math.random() * 0.18)
    const ball = this.balls[gun]
    ball.from.copy(muzzle)
    ball.to.set(muzzle.x + (dx / reach) * fall + (Math.random() - 0.5) * 3, 0, muzzle.z + (dz / reach) * fall + (Math.random() - 0.5) * 3)
    ball.t = 0
    ball.span = 0.6 + fall / 30
    ball.live = true
    ball.mesh.visible = true
    this.shots.push(reach)
  }

  private updateBalls(dt: number, time: number, spray: Particles, onSplash: (x: number, z: number) => void) {
    for (const ball of this.balls) {
      if (!ball.live) continue
      ball.t += dt / ball.span
      const t = Math.min(ball.t, 1)
      ball.mesh.position.lerpVectors(ball.from, ball.to, t)
      ball.mesh.position.y += Math.sin(t * Math.PI) * (2.5 + ball.span * 2.5) - t * 0.3
      if (ball.t >= 1) {
        ball.live = false
        ball.mesh.visible = false
        const water = waveHeight(ball.to.x, ball.to.z, time)
        spray.emit(ball.to.x, water + 0.1, ball.to.z, { count: 22, speed: 1.8, lift: 6.5, spread: 0.45, size: 0.45, grow: 0.8, life: 1.2 })
        onSplash(ball.to.x, ball.to.z)
      }
    }
  }
}
