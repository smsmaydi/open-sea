import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { applyCurve } from './curve'
import { TUNE } from './settings'
import { waveHeight } from './waves'

const FLASH_HOT = new THREE.Color('#ffb15a')
const FLASH_SMOKE = new THREE.Color('#d5e0e6')

/** Port and starboard each cover 90°. The bow quarter and the stern stay silent. */
const ARC = Math.PI / 2
/** Closest the crosshair sits to the hull. Stops a click on the deck from dropping a ball at the keel. */
const AIM_MIN = 7
/** Farthest a trained shot is allowed to reach. */
const AIM_MAX = 26
/** Matches the Rapier gravity in the sailing scene. */
const GRAVITY = 11
/** Seconds one battery needs before it can fire again. Port and starboard reload on their own. */
export const RELOAD = 1.15
/** Seconds one side needs after a single aimed shot. */
export const SHOT_RELOAD = 0.6
/** Seconds between two guns of one ripple broadside. */
const RIPPLE = 0.055
/** Straight-out range used by the full broadside and the quick shot when nothing is in sight. */
const BEAM_RANGE = 16

export { AIM_MIN, AIM_MAX }

/** A target pulled onto one battery. `side` is 1 starboard, -1 port, or null when the bow cannot fire. */
export type TrainedAim = {
  side: 1 | -1 | null
  x: number
  z: number
}

/**
 * Limits a world target to the port or starboard quarter.
 * The forward quarter returns a null side. A point astern is pulled to the rear edge of the nearer broadside.
 * @param shipX - Ship world X.
 * @param shipZ - Ship world Z.
 * @param yaw - Ship heading. 0 faces +Z.
 * @param targetX - Desired world X.
 * @param targetZ - Desired world Z.
 * @returns The battery that fires and the world point the balls are sent toward.
 */
export function clampAim(shipX: number, shipZ: number, yaw: number, targetX: number, targetZ: number): TrainedAim {
  const dx = targetX - shipX
  const dz = targetZ - shipZ
  const dist = Math.hypot(dx, dz) || 1
  const worldYaw = Math.atan2(dx, dz)
  const bearing = Math.atan2(Math.sin(worldYaw - yaw), Math.cos(worldYaw - yaw))
  const trained = nearestTrain(bearing)
  const range = THREE.MathUtils.clamp(dist, AIM_MIN, AIM_MAX)
  const aimYaw = yaw + trained.angle
  return {
    side: trained.side,
    x: shipX + Math.sin(aimYaw) * range,
    z: shipZ + Math.cos(aimYaw) * range,
  }
}

/**
 * Speed and loft so a ball leaves `from` and meets the sea near the aim point.
 * A short aim stays low. A long aim gets a higher, slower arc. The hull keeps a minimum range.
 * @param from - Muzzle position in world space.
 * @param aimX - World X the ball should fall toward.
 * @param aimZ - World Z the ball should fall toward.
 * @param dir - Reused horizontal direction. The returned velocity is a new vector.
 * @param aimY - Height the ball should arrive at. 0 is the sea, about 1 is island ground.
 */
export function launchVelocity(from: THREE.Vector3, aimX: number, aimZ: number, dir: THREE.Vector3, aimY = 0) {
  const dx = aimX - from.x
  const dz = aimZ - from.z
  const flat = Math.hypot(dx, dz)
  if (flat > 0.001) dir.set(dx / flat, 0, dz / flat)
  else if (dir.lengthSq() < 0.0001) dir.set(1, 0, 0)
  const range = THREE.MathUtils.clamp(flat || AIM_MIN, 4.5, AIM_MAX)
  const span = THREE.MathUtils.clamp((range - AIM_MIN) / (AIM_MAX - AIM_MIN), 0, 1)
  const flight = 0.58 + span * 0.72
  const y0 = Math.max(from.y, 0.15)
  const speed = range / flight
  const vy = 0.5 * GRAVITY * flight + (aimY - y0) / flight
  return new THREE.Vector3(dir.x * speed, vy, dir.z * speed)
}

/**
 * Samples the flight of a ball for the aim preview. Uses the same launch rule as a real shot.
 * @param from - Start point, usually the middle of the firing side.
 * @param aimX - World X the ball falls toward.
 * @param aimZ - World Z the ball falls toward.
 * @param out - x, y, z triples are written here. Its length decides how many points are sampled.
 * @param dir - Scratch vector.
 */
export function sampleArc(from: THREE.Vector3, aimX: number, aimZ: number, out: Float32Array, dir: THREE.Vector3, aimY = 0) {
  const velocity = launchVelocity(from, aimX, aimZ, dir, aimY)
  const count = out.length / 3
  const flatSpeed = Math.hypot(velocity.x, velocity.z) || 1
  const flight = Math.hypot(aimX - from.x, aimZ - from.z) / flatSpeed
  for (let i = 0; i < count; i += 1) {
    const t = (i / (count - 1)) * flight
    out[i * 3] = from.x + velocity.x * t
    out[i * 3 + 1] = from.y + velocity.y * t - 0.5 * GRAVITY * t * t
    out[i * 3 + 2] = from.z + velocity.z * t
  }
}

/**
 * Picks the 90° broadside that faces a bearing.
 * Forward (-45° to 45°) cannot fire. A point astern snaps to the nearer rear edge.
 * @param delta - Radians from the ship's forward, wrapped to -PI..PI.
 * @returns Which battery fires, and the clamped bearing.
 */
function nearestTrain(delta: number): { side: 1 | -1 | null; angle: number } {
  if (delta >= -ARC / 2 && delta <= ARC / 2) return { side: null, angle: delta }
  const bands: { side: 1 | -1; min: number; max: number }[] = [
    { side: 1, min: ARC / 2, max: ARC / 2 + ARC },
    { side: -1, min: -(ARC / 2 + ARC), max: -ARC / 2 },
  ]
  for (const band of bands) {
    if (delta >= band.min && delta <= band.max) return { side: band.side, angle: delta }
  }
  let best: { side: 1 | -1; angle: number } = { side: 1, angle: ARC / 2 + ARC }
  let bestGap = Infinity
  for (const band of bands) {
    for (const edge of [band.min, band.max]) {
      const gap = Math.abs(Math.atan2(Math.sin(delta - edge), Math.cos(delta - edge)))
      if (gap < bestGap) {
        bestGap = gap
        best = { side: band.side, angle: edge }
      }
    }
  }
  return best
}

export type Collider = {
  x: number
  z: number
  /** Round hit size. Used when `shore` is missing. */
  radius: number
  /**
   * Real waterline of an island in one direction, atan2(dx, dz) from its center.
   * The hull then stops at the coast itself instead of at a wide circle.
   */
  shore?: (angle: number) => number
}

/** Half the beam plus a little water, kept when the ship lies alongside a shore. */
const HULL_SIDE = 1.5
/** Extra room the bow or stern needs over the side, since the hull is longer than it is wide. */
const HULL_END = 1.9

type WakeItem = {
  mesh: THREE.Mesh
  life: number
}

type ShotSpawn = {
  position: THREE.Vector3
  velocity: THREE.Vector3
}

export type { ShotSpawn }

/** One gun of a ripple broadside, waiting for its turn. The target is in world space. */
type QueuedGun = {
  muzzle: THREE.Object3D
  delay: number
  x: number
  y: number
  z: number
}

type Puff = {
  mesh: THREE.Mesh
  life: number
}

type Splash = {
  mesh: THREE.Mesh
  life: number
}

/**
 * Builds the galleon, sails it with arcade controls, and reports cannon spawns.
 * Rapier owns the cannonballs after they leave the muzzle.
 */

export class Ship {
  /** Hull, masts, and everything that sails with the ship. */
  readonly group = new THREE.Group()
  /** Wake ribbons live here, in world space, so they do not inherit the hull turn. */
  readonly effects = new THREE.Group()
  /** Flat world position used by sailing and the minimap. */
  readonly position = new THREE.Vector3()
  /** Heading in radians. 0 looks toward +Z. The ship starts facing -Z. */
  yaw = Math.PI
  /** Meters per second. Negative means the ship is reversing. */
  speed = 0

  private readonly body = new THREE.Group()
  private readonly wake: WakeItem[] = []
  private wakeClock = 0
  private wakeSide = 0
  private edgeLatched = false
  private readonly sternLocal = new THREE.Vector3()
  private readonly sternWorld = new THREE.Vector3()
  private readonly shotDir = new THREE.Vector3()
  private readonly muzzles: THREE.Object3D[] = []
  private readonly flashes: Puff[] = []
  private readonly splashes: Splash[] = []
  /** Seconds left before each battery is loaded. Key 1 is starboard, -1 is port. */
  private readonly reload: Record<1 | -1, number> = { 1: 0, [-1]: 0 } as Record<1 | -1, number>
  /** Length of the reload each side is in, so the HUD ring fills at the right speed. */
  private readonly reloadSpan: Record<1 | -1, number> = { 1: RELOAD, [-1]: RELOAD } as Record<1 | -1, number>
  private readonly gunScratch = new THREE.Vector3()
  private readonly queue: QueuedGun[] = []
  private readonly ready: ShotSpawn[] = []
  private recoil = 0
  /** Heel from the last broadside. Positive leans to port. */
  private heel = 0

  constructor() {
    this.group.add(this.body)
    this.placeGuns()
    this.loadHull()
    this.createWake()
    this.createBroadside()
    this.position.set(0, 0, 4)
    this.syncHull(0)
  }

  /**
   * Loads the kit galleon and turns its bow onto local +Z.
   */
  private loadHull() {
    const loader = new GLTFLoader()
    loader.load('/models/Ship_Large.gltf', (gltf) => {
      const hull = gltf.scene
      const scale = 0.46
      const centerX = (-9.517061233520508 + 5.915895462036133) / 2
      hull.scale.setScalar(scale)
      hull.rotation.y = Math.PI / 2
      hull.position.set(0, 0.32, centerX * scale)
      hull.traverse((obj) => {
        const mesh = obj as THREE.Mesh
        if (!mesh.isMesh) return
        mesh.castShadow = true
        mesh.receiveShadow = true
        const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        list.forEach((material) => applyCurve(material))
      })
      this.body.add(hull)
    })
  }

  /**
   * Muzzles sit on the cannon mouths baked into the hull.
   * Four along each gun deck, plus the quarterdeck gun and the forward gun. The bow has none.
   */
  private placeGuns() {
    const along = [-1.71, -1.2, -0.7, -0.15]
    for (const side of [1, -1] as const) {
      for (const z of along) {
        const muzzle = new THREE.Object3D()
        muzzle.position.set(side * 1.2, 0.4, z)
        muzzle.userData.side = side
        this.body.add(muzzle)
        this.muzzles.push(muzzle)
      }
      const upper = [
        { y: 1.16, z: -2.67, x: 1.3 },
        { y: 1.02, z: 1.34, x: 1.26 },
      ]
      for (const gun of upper) {
        const muzzle = new THREE.Object3D()
        muzzle.position.set(side * gun.x, gun.y, gun.z)
        muzzle.userData.side = side
        this.body.add(muzzle)
        this.muzzles.push(muzzle)
      }
    }
  }


  private createWake() {
    const geometry = new THREE.PlaneGeometry(1.15, 2.1)
    for (let i = 0; i < 20; i += 1) {
      const material = new THREE.MeshBasicMaterial({
        color: '#e7f7ff',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.rotation.order = 'YXZ'
      mesh.visible = false
      mesh.renderOrder = 2
      this.effects.add(mesh)
      this.wake.push({ mesh, life: 0 })
    }
  }

  private syncHull(time: number) {
    const x = this.position.x
    const z = this.position.z
    const y = waveHeight(x, z, time)
    const sample = 1.35
    const fx = Math.sin(this.yaw)
    const fz = Math.cos(this.yaw)
    const rx = Math.cos(this.yaw)
    const rz = -Math.sin(this.yaw)
    const bow = waveHeight(x + fx * 3.2, z + fz * 3.2, time)
    const stern = waveHeight(x - fx * 3.2, z - fz * 3.2, time)
    const left = waveHeight(x - rx * sample, z - rz * sample, time)
    const right = waveHeight(x + rx * sample, z + rz * sample, time)

    this.body.position.set(x, y + 0.12 + Math.sin(this.recoil * Math.PI) * 0.05, z)
    this.body.rotation.y = this.yaw
    this.body.rotation.x = THREE.MathUtils.clamp((bow - stern) * 0.28, -0.18, 0.18)
    this.body.rotation.z = THREE.MathUtils.clamp((right - left) * 0.35, -0.22, 0.22) + this.heel
  }

  private collide(colliders: Collider[]) {
    for (const collider of colliders) {
      const dx = this.position.x - collider.x
      const dz = this.position.z - collider.z
      const dist = Math.hypot(dx, dz)
      if (dist < 0.0001) continue
      const nx = dx / dist
      const nz = dz / dist
      let min = collider.radius
      if (collider.shore) {
        // How much of the hull length points at the island: 1 bow or stern on, 0 alongside.
        const facing = Math.abs(Math.sin(this.yaw) * nx + Math.cos(this.yaw) * nz)
        min = collider.shore(Math.atan2(dx, dz)) + HULL_SIDE + HULL_END * facing
      }
      if (dist >= min) continue
      this.position.x = collider.x + nx * min
      this.position.z = collider.z + nz * min
      const forwardDot = Math.sin(this.yaw) * nx + Math.cos(this.yaw) * nz
      if (forwardDot < 0.2 && this.speed > 0) this.speed = 0
      if (forwardDot > -0.2 && this.speed < 0) this.speed = 0
    }
  }

  private spawnWake(time: number) {
    const item = this.wake.find((wake) => wake.life <= 0)
    if (!item) return
    this.wakeSide = 1 - this.wakeSide
    const side = this.wakeSide === 0 ? 0.75 : -0.75
    this.sternLocal.set(side > 0 ? 0.95 : -0.95, 0.2, -3.35)
    this.body.updateMatrixWorld()
    this.sternWorld.copy(this.sternLocal).applyMatrix4(this.body.matrixWorld)
    item.life = 1
    item.mesh.visible = true
    item.mesh.position.copy(this.sternWorld)
    item.mesh.position.y = waveHeight(this.sternWorld.x, this.sternWorld.z, time) + 0.08
    item.mesh.rotation.set(-Math.PI / 2, this.yaw, 0)
    item.mesh.scale.set(0.7 + Math.abs(this.speed) * 0.03, 1, 1)
  }

  private updateWake(dt: number, time: number) {
    for (const item of this.wake) {
      if (item.life <= 0) continue
      item.life -= dt * 0.55
      const material = item.mesh.material as THREE.MeshBasicMaterial
      material.opacity = Math.max(item.life, 0) * 0.32
      item.mesh.scale.x += dt * 0.45
      item.mesh.position.y = waveHeight(item.mesh.position.x, item.mesh.position.z, time) + 0.07
      if (item.life <= 0) {
        item.mesh.visible = false
        material.opacity = 0
      }
    }
  }

  update(
    dt: number,
    time: number,
    forward: number,
    turn: number,
    locked: boolean,
    colliders: Collider[],
    onEdge: () => void,
  ) {
    if (locked) {
      this.speed += (0 - this.speed) * (1 - Math.exp(-4 * dt))
    } else {
      if (forward > 0) this.speed += TUNE.accel * forward * dt
      else if (forward < 0) this.speed += TUNE.brake * forward * dt
      else this.speed *= Math.exp(-1.15 * dt)
      this.speed = THREE.MathUtils.clamp(this.speed, -TUNE.reverseSpeed, TUNE.maxSpeed)

      const turnStrength = 0.32 + Math.min(Math.abs(this.speed) / TUNE.maxSpeed, 1) * 0.85
      const steer = this.speed < 0 ? -turn : turn
      this.yaw -= steer * TUNE.turnRate * turnStrength * dt

      this.position.x += Math.sin(this.yaw) * this.speed * dt
      this.position.z += Math.cos(this.yaw) * this.speed * dt
    }

    this.collide(colliders)

    const distance = Math.hypot(this.position.x, this.position.z)
    if (distance > TUNE.worldRadius) {
      this.position.multiplyScalar(TUNE.worldRadius / distance)
      const outward = Math.sin(this.yaw) * (this.position.x / distance) + Math.cos(this.yaw) * (this.position.z / distance)
      if (outward > 0 && this.speed > 0) this.speed = 0
      if (!this.edgeLatched) {
        this.edgeLatched = true
        onEdge()
      }
    } else if (distance < TUNE.worldRadius - 8) {
      this.edgeLatched = false
    }

    this.syncHull(time)

    if (!locked && this.speed > 1.4) {
      this.wakeClock += dt
      if (this.wakeClock > 0.07) {
        this.wakeClock = 0
        this.spawnWake(time)
      }
    }
    this.updateWake(dt, time)
    this.updateBroadside(dt, time)
  }

  /**
   * Moves the ship at once, for the logbook jump.
   * @param x - World X.
   * @param z - World Z.
   * @param yaw - Heading. 0 faces +Z.
   */
  placeAt(x: number, z: number, yaw: number) {
    this.position.set(x, 0, z)
    this.yaw = yaw
    this.speed = 0
    for (const item of this.wake) {
      item.life = 0
      item.mesh.visible = false
    }
  }

  /**
   * 0 right after a battery fired, 1 when it is loaded again.
   * @param side - 1 starboard, -1 port.
   */
  readiness(side: 1 | -1) {
    return 1 - this.reload[side] / this.reloadSpan[side]
  }

  /** Middle of one gun deck in world space, where the aim preview arc starts. */
  batteryPoint(side: 1 | -1, out: THREE.Vector3) {
    this.body.updateWorldMatrix(true, false)
    return out.set(side * 1.25, 0.55, -0.7).applyMatrix4(this.body.matrixWorld)
  }

  /**
   * Fires one ball from the gun on the facing side that sits closest to the point.
   * It lands on the point itself: no spread and no jitter.
   * @param targetX - World X to aim at.
   * @param targetZ - World Z to aim at.
   * @param targetY - Height the balls should arrive at. 0 is the sea.
   * @returns The side that fired, or null when the bow faces the point or that side is still loading.
   */
  aim(targetX: number, targetZ: number, targetY = 0): 1 | -1 | null {
    const trained = clampAim(this.position.x, this.position.z, this.yaw, targetX, targetZ)
    if (trained.side === null || this.reload[trained.side] > 0) return null
    const moved = Math.hypot(trained.x - targetX, trained.z - targetZ) > 0.5
    this.single(trained.side, trained.x, trained.z, moved ? 0 : targetY)
    return trained.side
  }

  /**
   * Fires every loaded battery straight off the beam.
   * @returns How many sides fired. 0 while both are loading.
   */
  fire(): number {
    let fired = 0
    for (const side of [1, -1] as const) {
      if (this.reload[side] > 0) continue
      const yaw = this.yaw + side * (Math.PI / 2)
      this.volley(side, this.position.x + Math.sin(yaw) * BEAM_RANGE, this.position.z + Math.cos(yaw) * BEAM_RANGE)
      fired += 1
    }
    return fired
  }

  /** Spawns that left a muzzle since the last call. The caller hands them to Rapier. */
  takeSpawns(): ShotSpawn[] {
    if (!this.ready.length) return []
    return this.ready.splice(0)
  }

  /**
   * Queues every gun on one side. Each gun aims at the target shifted along the hull by its own place on the deck.
   * @param side - Battery.
   * @param x - World X of the centre of the fall.
   * @param z - World Z of the centre of the fall.
   */
  private single(side: 1 | -1, x: number, z: number, y: number) {
    this.reload[side] = SHOT_RELOAD
    this.reloadSpan[side] = SHOT_RELOAD
    this.recoil = 0.5
    this.heel = side * 0.02
    this.body.updateWorldMatrix(true, true)
    let best: THREE.Object3D | null = null
    let bestDistance = Infinity
    for (const muzzle of this.muzzles) {
      if ((muzzle.userData.side as number) !== side) continue
      muzzle.getWorldPosition(this.gunScratch)
      const distance = Math.hypot(this.gunScratch.x - x, this.gunScratch.z - z)
      if (distance < bestDistance) {
        best = muzzle
        bestDistance = distance
      }
    }
    if (best) this.queue.push({ muzzle: best, delay: 0, x, y, z })
  }

  private volley(side: 1 | -1, x: number, z: number, y = 0) {
    this.reload[side] = RELOAD
    this.reloadSpan[side] = RELOAD
    this.recoil = 1
    this.heel = side * 0.05
    const fx = Math.sin(this.yaw)
    const fz = Math.cos(this.yaw)
    const reach = Math.hypot(x - this.position.x, z - this.position.z)
    const spread = 0.55 + (reach / AIM_MAX) * 0.35
    const guns = this.muzzles
      .filter((muzzle) => (muzzle.userData.side as number) === side)
      .sort((a, b) => b.position.z - a.position.z)
    guns.forEach((muzzle, index) => {
      const along = muzzle.position.z * spread
      const jitter = (Math.random() - 0.5) * 0.5
      this.queue.push({
        muzzle,
        delay: index * RIPPLE + Math.random() * 0.02,
        x: x + fx * along + fz * jitter,
        y,
        z: z + fz * along - fx * jitter,
      })
    })
  }

  /** Shows a white ring where a ball meets the water. */
  splash(x: number, z: number, time: number) {
    const splash = this.splashes.find((item) => item.life <= 0)
    if (!splash) return
    splash.life = 1
    splash.mesh.visible = true
    splash.mesh.position.set(x, waveHeight(x, z, time) + 0.08, z)
    splash.mesh.scale.setScalar(0.35)
    const material = splash.mesh.material as THREE.MeshBasicMaterial
    material.opacity = 0.55
  }

  private createBroadside() {
    const flashGeo = new THREE.SphereGeometry(0.16, 6, 5)
    for (const muzzle of this.muzzles) {
      const material = new THREE.MeshBasicMaterial({
        color: '#ffb15a',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      })
      const mesh = new THREE.Mesh(flashGeo, material)
      mesh.visible = false
      mesh.position.set(Math.sign(muzzle.userData.side as number) * 0.05, 0, 0)
      muzzle.add(mesh)
      this.flashes.push({ mesh, life: 0 })
    }

    const splashGeo = new THREE.CircleGeometry(0.5, 16)
    for (let i = 0; i < 12; i += 1) {
      const material = new THREE.MeshBasicMaterial({
        color: '#f4fbff',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(splashGeo, material)
      mesh.rotation.x = -Math.PI / 2
      mesh.visible = false
      this.effects.add(mesh)
      this.splashes.push({ mesh, life: 0 })
    }
  }

  /**
   * Sends one ball from a muzzle toward a point on the sea.
   * @param muzzle - Gun that is firing.
   * @param aimX - World X inside the trained arc.
   * @param aimZ - World Z inside the trained arc.
   * @returns The spawn for Rapier.
   */
  private spawnToward(muzzle: THREE.Object3D, aimX: number, aimZ: number, aimY = 0): ShotSpawn {
    this.flashMuzzle(muzzle)
    const position = new THREE.Vector3()
    muzzle.getWorldPosition(position)
    const velocity = launchVelocity(position, aimX, aimZ, this.shotDir, aimY)
    position.addScaledVector(this.shotDir, 0.35)
    return { position, velocity }
  }

  /** @param muzzle - Gun whose flash mesh should pop. */
  private flashMuzzle(muzzle: THREE.Object3D) {
    const flash = this.flashes.find((item) => item.mesh.parent === muzzle)
    if (!flash) return
    flash.life = 1
    flash.mesh.visible = true
    flash.mesh.scale.setScalar(0.45)
    const material = flash.mesh.material as THREE.MeshBasicMaterial
    material.opacity = 0.95
    material.color.set('#ffb15a')
  }

  private updateBroadside(dt: number, time: number) {
    this.reload[1] = Math.max(this.reload[1] - dt, 0)
    this.reload[-1] = Math.max(this.reload[-1] - dt, 0)
    this.recoil = Math.max(this.recoil - dt * 2.4, 0)
    this.heel *= Math.exp(-3.2 * dt)

    if (this.queue.length) {
      this.body.updateWorldMatrix(true, true)
      for (let i = this.queue.length - 1; i >= 0; i -= 1) {
        const gun = this.queue[i]
        gun.delay -= dt
        if (gun.delay > 0) continue
        this.queue.splice(i, 1)
        this.ready.push(this.spawnToward(gun.muzzle, gun.x, gun.z, gun.y))
      }
    }

    for (const flash of this.flashes) {
      if (flash.life <= 0) continue
      flash.life -= dt * 3.1
      const material = flash.mesh.material as THREE.MeshBasicMaterial
      const left = Math.max(flash.life, 0)
      material.opacity = left * 0.9
      material.color.copy(FLASH_HOT).lerp(FLASH_SMOKE, 1 - left)
      flash.mesh.scale.setScalar(0.45 + (1 - left) * 1.7)
      if (flash.life <= 0) flash.mesh.visible = false
    }

    for (const splash of this.splashes) {
      if (splash.life <= 0) continue
      splash.life -= dt * 1.15
      const material = splash.mesh.material as THREE.MeshBasicMaterial
      material.opacity = Math.max(splash.life, 0) * 0.5
      const grown = 1 - Math.max(splash.life, 0)
      splash.mesh.scale.setScalar(0.35 + grown * 2.4)
      splash.mesh.position.y = waveHeight(splash.mesh.position.x, splash.mesh.position.z, time) + 0.07
      if (splash.life <= 0) splash.mesh.visible = false
    }
  }
}
