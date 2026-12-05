import * as THREE from 'three'
import { applyCurve } from './curve'
import type { Particles } from './Particles'
import type { Ship } from './Ship'
import { waveHeight } from './waves'

function mat(color: string, flat = true) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.7, flatShading: flat })
  applyCurve(material)
  return material
}

const ease = (t: number) => t * t * (3 - 2 * t)

/** Says whether a point of open sea is clear of every island and rock, with some room to spare. */
export type OpenWater = (x: number, z: number, margin: number) => boolean

// ---------------------------------------------------------------------------
// Gulls
// ---------------------------------------------------------------------------

type GullState = 'circle' | 'land' | 'perch' | 'leave'

type Gull = {
  group: THREE.Group
  wings: { pivot: THREE.Group; outer: THREE.Group; side: 1 | -1 }[]
  head: THREE.Mesh
  angle: number
  radius: number
  speed: number
  height: number
  state: GullState
  t: number
  perch: number
  stay: number
  from: THREE.Vector3
  last: THREE.Vector3
  yawOffset: number
}

/** Spots on the hull where a gull can stand, in hull space. Bow is +Z. */
const PERCHES = [
  new THREE.Vector3(0.78, 1.78, -3.05),
  new THREE.Vector3(-0.62, 1.36, 2.45),
  new THREE.Vector3(0.05, 4.98, -0.62),
]

function buildGull() {
  const white = mat('#f4f6f7')
  const grey = mat('#a8b3ba')
  const dark = mat('#2b3136')
  const beak = mat('#f0b93c')
  const group = new THREE.Group()
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 6), white)
  body.scale.set(1, 0.85, 2.3)
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.1, 7, 5), white)
  head.position.set(0, 0.1, 0.32)
  const bill = new THREE.Mesh(new THREE.ConeGeometry(0.028, 0.13, 4), beak)
  bill.rotation.x = Math.PI / 2
  bill.position.set(0, -0.01, 0.12)
  head.add(bill)
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.02, 0.18), grey)
  tail.position.set(0, 0.02, -0.38)
  group.add(body, head, tail)
  const wings: Gull['wings'] = []
  for (const side of [1, -1] as const) {
    const pivot = new THREE.Group()
    pivot.position.set(side * 0.1, 0.07, 0.04)
    const inner = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.02, 0.22), grey)
    inner.position.x = side * 0.22
    const outer = new THREE.Group()
    outer.position.x = side * 0.44
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.016, 0.17), grey)
    tip.position.x = side * 0.18
    const black = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.018, 0.14), dark)
    black.position.x = side * 0.38
    outer.add(tip, black)
    pivot.add(inner, outer)
    group.add(pivot)
    wings.push({ pivot, outer, side })
  }
  return { group, wings, head }
}

/**
 * Gulls that circle the ship and now and then land on the rail or the masthead.
 * A broadside sends every perched gull back into the air.
 */
export class Gulls {
  readonly group = new THREE.Group()
  private readonly gulls: Gull[] = []
  private landIn = 18
  private readonly scratch = new THREE.Vector3()
  private readonly perchWorld = new THREE.Vector3()
  private readonly yawQ = new THREE.Quaternion()
  private readonly up = new THREE.Vector3(0, 1, 0)
  /** Set when a gull touches down. The world reads and clears it. */
  landed = false

  constructor(count: number) {
    for (let i = 0; i < count; i += 1) {
      const { group, wings, head } = buildGull()
      group.scale.setScalar(1.25)
      this.group.add(group)
      this.gulls.push({
        group,
        wings,
        head,
        angle: (i / count) * Math.PI * 2,
        radius: 20 + i * 8,
        speed: 0.2 + i * 0.03,
        height: 12 + (i % 3) * 2.5,
        state: 'circle',
        t: 0,
        perch: -1,
        stay: 0,
        from: new THREE.Vector3(),
        last: new THREE.Vector3(),
        yawOffset: 0,
      })
    }
  }

  /** A broadside. Every gull on the ship takes off at once. */
  scare() {
    for (const gull of this.gulls) {
      if (gull.state === 'perch' || gull.state === 'land') this.takeOff(gull)
    }
  }

  private takeOff(gull: Gull) {
    gull.from.copy(gull.group.position)
    gull.state = 'leave'
    gull.t = 0
    gull.perch = -1
  }

  private circlePoint(gull: Gull, ship: Ship, time: number, out: THREE.Vector3) {
    return out.set(
      ship.position.x + Math.cos(gull.angle) * gull.radius,
      gull.height + Math.sin(time * 1.6 + gull.angle) * 0.35,
      ship.position.z + Math.sin(gull.angle) * gull.radius * 0.72,
    )
  }

  update(dt: number, time: number, ship: Ship) {
    this.landIn -= dt
    if (this.landIn <= 0) {
      this.landIn = 22 + Math.random() * 22
      const taken = new Set(this.gulls.map((g) => g.perch))
      const free = PERCHES.map((_, i) => i).filter((i) => !taken.has(i))
      const flyer = this.gulls.find((g) => g.state === 'circle')
      if (free.length && flyer) {
        flyer.perch = free[Math.floor(Math.random() * free.length)]
        flyer.state = 'land'
        flyer.t = 0
        flyer.from.copy(flyer.group.position)
        flyer.yawOffset = (Math.random() - 0.5) * 1.6
        flyer.stay = 16 + Math.random() * 20
      }
    }
    ship.body.updateWorldMatrix(true, false)
    for (const gull of this.gulls) {
      gull.angle += dt * gull.speed
      gull.last.copy(gull.group.position)
      let flap = 1
      if (gull.state === 'circle') {
        this.circlePoint(gull, ship, time, gull.group.position)
      } else if (gull.state === 'land') {
        gull.t = Math.min(gull.t + dt / 3.2, 1)
        this.perchWorld.copy(PERCHES[gull.perch]).applyMatrix4(ship.body.matrixWorld)
        const k = ease(gull.t)
        gull.group.position.copy(gull.from).lerp(this.perchWorld, k)
        gull.group.position.y += Math.sin(gull.t * Math.PI) * 1.4
        flap = 1 - k * 0.6
        if (gull.t >= 1) {
          gull.state = 'perch'
          this.landed = true
        }
      } else if (gull.state === 'perch') {
        this.perchWorld.copy(PERCHES[gull.perch]).applyMatrix4(ship.body.matrixWorld)
        gull.group.position.copy(this.perchWorld)
        gull.stay -= dt
        // A fast ship blows it off the rail.
        if (gull.stay <= 0 || Math.abs(ship.speed) > 11.5) this.takeOff(gull)
      } else {
        gull.t = Math.min(gull.t + dt / 2.6, 1)
        this.circlePoint(gull, ship, time, this.scratch)
        gull.group.position.copy(gull.from).lerp(this.scratch, ease(gull.t))
        gull.group.position.y += Math.sin(gull.t * Math.PI) * 2.5
        if (gull.t >= 1) gull.state = 'circle'
      }

      if (gull.state === 'perch') {
        // Stand with the ship, looking around now and then.
        this.yawQ.setFromAxisAngle(this.up, gull.yawOffset)
        gull.group.quaternion.copy(ship.body.quaternion).multiply(this.yawQ)
        gull.head.rotation.y = Math.sin(time * 0.9 + gull.angle * 3) > 0.7 ? 0.6 : Math.sin(time * 0.4 + gull.angle) * 0.25
        for (const wing of gull.wings) {
          wing.pivot.rotation.set(0, wing.side * 1.42, wing.side * -0.12)
          wing.outer.rotation.set(0, wing.side * 0.25, 0)
        }
        continue
      }
      gull.head.rotation.y = 0
      const vx = gull.group.position.x - gull.last.x
      const vz = gull.group.position.z - gull.last.z
      if (vx * vx + vz * vz > 1e-6) {
        const yaw = Math.atan2(vx, vz)
        gull.group.rotation.set(0, yaw, 0)
        // Bank into the circle.
        gull.group.rotateZ(gull.state === 'circle' ? -0.3 : 0)
      }
      const beat = Math.sin(time * 6.5 + gull.angle * 5)
      // Glide most of the time, flap in bursts.
      const flapping = gull.state === 'circle' ? THREE.MathUtils.smoothstep(Math.sin(time * 0.7 + gull.angle * 2), 0.2, 0.6) : 1
      const lift = (0.15 + beat * 0.55 * flapping) * flap
      for (const wing of gull.wings) {
        wing.pivot.rotation.set(0, 0, wing.side * lift)
        wing.outer.rotation.set(0, 0, wing.side * (lift * 0.6 - 0.12))
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Dolphins
// ---------------------------------------------------------------------------

function dolphinGeometry() {
  const profile = [
    [0, -1.12],
    [0.05, -1.05],
    [0.12, -0.78],
    [0.22, -0.32],
    [0.27, 0.08],
    [0.24, 0.45],
    [0.15, 0.78],
    [0.075, 0.95],
    [0.06, 1.08],
    [0, 1.16],
  ].map(([r, y]) => new THREE.Vector2(r, y))
  const body = new THREE.LatheGeometry(profile, 9)
  body.rotateX(Math.PI / 2)
  body.scale(1, 0.85, 1)
  return body
}

type Dolphin = {
  group: THREE.Group
  lat: number
  fwd: number
  period: number
  offset: number
  height: number
  wasUp: boolean
}

/**
 * A pod that rides alongside the bow for a while, leaping in turn, then peels away.
 */
export class Dolphins {
  readonly group = new THREE.Group()
  private readonly pod: Dolphin[] = []
  private active = false
  private left = 0
  private side: 1 | -1 = 1
  private readonly center = new THREE.Vector3()
  private heading = 0
  private leaving = 0

  constructor() {
    const skin = mat('#647887', false)
    const fin = mat('#55687a')
    const geometry = dolphinGeometry()
    const dorsal = new THREE.ConeGeometry(0.16, 0.36, 3)
    const fluke = new THREE.BoxGeometry(0.62, 0.03, 0.2)
    const flipper = new THREE.BoxGeometry(0.34, 0.025, 0.12)
    for (let i = 0; i < 4; i += 1) {
      const group = new THREE.Group()
      const body = new THREE.Mesh(geometry, skin)
      const top = new THREE.Mesh(dorsal, fin)
      top.position.set(0, 0.27, -0.12)
      top.rotation.x = -0.5
      top.scale.set(0.4, 1, 1)
      const tail = new THREE.Mesh(fluke, fin)
      tail.position.set(0, 0, -1.12)
      const flipL = new THREE.Mesh(flipper, fin)
      flipL.position.set(0.24, -0.1, 0.35)
      flipL.rotation.set(0, -0.5, -0.4)
      const flipR = flipL.clone()
      flipR.position.x = -0.24
      flipR.rotation.set(0, 0.5, 0.4)
      group.add(body, top, tail, flipL, flipR)
      group.visible = false
      this.group.add(group)
      this.pod.push({
        group,
        lat: (i % 2 ? 1 : -1) * (0.6 + i * 0.5),
        fwd: (i - 1.5) * 1.6,
        period: 2.3 + Math.random() * 1.1,
        offset: Math.random() * 3,
        height: 1.4 + Math.random() * 0.6,
        wasUp: false,
      })
    }
  }

  get busy() {
    return this.active
  }

  /**
   * @param ship - The pod forms up off its bow.
   * @param open - Checks the water ahead is clear.
   * @returns True when the pod appeared.
   */
  spawn(ship: Ship, open: OpenWater) {
    if (this.active) return false
    const fx = Math.sin(ship.yaw)
    const fz = Math.cos(ship.yaw)
    // Try a random side first, then the other one, so a single island off one bow does not cancel the pod.
    const order: (1 | -1)[] = Math.random() < 0.5 ? [1, -1] : [-1, 1]
    let x = 0
    let z = 0
    let found = false
    for (const side of order) {
      x = ship.position.x + fx * 10 + fz * side * 7
      z = ship.position.z + fz * 10 - fx * side * 7
      if (!open(x, z, 6)) continue
      this.side = side
      found = true
      break
    }
    if (!found) return false
    this.center.set(x, 0, z)
    this.heading = ship.yaw
    this.active = true
    this.left = 22
    this.leaving = 0
    for (const d of this.pod) d.group.visible = true
    return true
  }

  update(dt: number, time: number, ship: Ship, spray: Particles, open: OpenWater) {
    if (!this.active) return
    this.left -= dt
    const fx = Math.sin(ship.yaw)
    const fz = Math.cos(ship.yaw)
    if (this.left > 0 && Math.abs(ship.speed) > 1.5) {
      // Ride the bow wave: hold a station just ahead and off to one side.
      const tx = ship.position.x + fx * 9 + fz * this.side * 6.5
      const tz = ship.position.z + fz * 9 - fx * this.side * 6.5
      const k = 1 - Math.exp(-dt * 1.6)
      this.center.x += (tx - this.center.x) * k
      this.center.z += (tz - this.center.z) * k
      this.heading = ship.yaw
    } else {
      // Peel away and dive.
      this.leaving += dt
      const away = this.heading + this.side * 0.5
      this.center.x += Math.sin(away) * 8 * dt
      this.center.z += Math.cos(away) * 8 * dt
      if (this.leaving > 7) {
        this.active = false
        for (const d of this.pod) d.group.visible = false
        return
      }
    }
    const safe = open(this.center.x, this.center.z, 2)
    const hx = Math.sin(this.heading)
    const hz = Math.cos(this.heading)
    for (const d of this.pod) {
      const x = this.center.x + hz * d.lat + hx * d.fwd
      const z = this.center.z - hx * d.lat + hz * d.fwd
      const phase = ((time + d.offset) / d.period) % 1
      const leap = 0.42
      const water = waveHeight(x, z, time)
      let y = water - 1.4
      let pitch = 0
      const canLeap = safe && this.leaving < 3
      if (canLeap && phase < leap) {
        const u = phase / leap
        y = water - 0.75 + d.height * Math.sin(u * Math.PI)
        pitch = Math.atan2(d.height * Math.PI * Math.cos(u * Math.PI), 9 * leap * d.period)
      }
      const up = y > water - 0.2
      if (up !== d.wasUp) {
        spray.emit(x + hx * 0.6, water + 0.05, z + hz * 0.6, { count: 10, speed: 1.6, lift: 2.6, size: 0.3, life: 0.8 })
      }
      d.wasUp = up
      d.group.position.set(x, y, z)
      d.group.rotation.set(-pitch, this.heading, 0, 'YXZ')
    }
  }
}

// ---------------------------------------------------------------------------
// Whale
// ---------------------------------------------------------------------------

function whaleGeometry() {
  const profile = [
    [0, -5.4],
    [0.35, -5.0],
    [0.7, -3.6],
    [1.25, -1.6],
    [1.55, 0.4],
    [1.5, 2.2],
    [1.2, 3.8],
    [0.7, 4.9],
    [0, 5.4],
  ].map(([r, y]) => new THREE.Vector2(r, y))
  const body = new THREE.LatheGeometry(profile, 12)
  body.rotateX(Math.PI / 2)
  body.scale(1, 0.78, 1)
  return body
}

function flukeGeometry() {
  const shape = new THREE.Shape()
  shape.moveTo(0, 0)
  shape.quadraticCurveTo(0.9, -0.3, 2.0, -0.9)
  shape.quadraticCurveTo(1.4, -1.25, 0.25, -1.0)
  shape.lineTo(0, -1.25)
  shape.lineTo(-0.25, -1.0)
  shape.quadraticCurveTo(-1.4, -1.25, -2.0, -0.9)
  shape.quadraticCurveTo(-0.9, -0.3, 0, 0)
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.14, bevelEnabled: false })
  geometry.translate(0, 0, -0.07)
  // Lay it flat, trailing behind the tail stock.
  geometry.rotateX(Math.PI / 2)
  return geometry
}

/**
 * A whale that surfaces at a distance, blows, rolls along, and dives with its flukes up.
 */
export class Whale {
  readonly group = new THREE.Group()
  private readonly tail = new THREE.Group()
  private t = -1
  private heading = 0
  private blown = 0
  /** Set at the first blow. The world reads it to call it out. */
  blew = false

  constructor() {
    const skin = mat('#3b4954')
    const body = new THREE.Mesh(whaleGeometry(), skin)
    const fluke = new THREE.Mesh(flukeGeometry(), skin)
    this.tail.position.set(0, 0, -5.1)
    this.tail.add(fluke)
    const fin = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.7, 3), skin)
    fin.position.set(0, 1.15, -2.6)
    fin.rotation.x = -0.6
    fin.scale.set(0.5, 1, 1)
    this.group.add(body, this.tail, fin)
    this.group.scale.setScalar(1.25)
    this.group.visible = false
  }

  get busy() {
    return this.t >= 0
  }

  spawn(ship: Ship, open: OpenWater) {
    if (this.busy) return false
    const fx = Math.sin(ship.yaw)
    const fz = Math.cos(ship.yaw)
    for (let attempt = 0; attempt < 10; attempt += 1) {
      // Ahead and a little to one side, so it is in view even on a narrow phone screen.
      const side = Math.random() < 0.5 ? 1 : -1
      // The bent sea hides anything low past about 60 m from the camera, so the whale comes fairly close.
      const ahead = 20 + Math.random() * 10
      const out = 9 + Math.random() * 6
      const x = ship.position.x + fx * ahead + fz * side * out
      const z = ship.position.z + fz * ahead - fx * side * out
      if (!open(x, z, 9) || !open(x + fx * 10, z + fz * 10, 6)) continue
      // Nothing between the ship and the whale, so the blow is not hidden behind a rock.
      let seen = true
      for (let k = 0.2; k < 0.95 && seen; k += 0.15) seen = open(ship.position.x + (x - ship.position.x) * k, ship.position.z + (z - ship.position.z) * k, 2)
      if (!seen) continue
      this.group.position.set(x, -6, z)
      // Crossing the bow at an angle shows the whole length of the back.
      this.heading = ship.yaw + side * (1.1 + Math.random() * 0.5)
      this.t = 0
      this.blown = 0
      this.group.visible = true
      return true
    }
    return false
  }

  /** @returns Distance-scaled loudness of a blow this frame, or 0. */
  update(dt: number, time: number, spray: Particles) {
    if (this.t < 0) return 0
    this.t += dt
    const t = this.t
    const g = this.group
    let blow = 0
    g.position.x += Math.sin(this.heading) * 2.4 * dt
    g.position.z += Math.cos(this.heading) * 2.4 * dt
    const water = waveHeight(g.position.x, g.position.z, time)
    let depth: number
    let dive: number
    let flukeLift = 0
    if (t < 2.6) {
      depth = THREE.MathUtils.lerp(-4.2, -0.6, ease(t / 2.6))
      dive = -0.08
    } else if (t < 8.5) {
      depth = -0.6 + Math.sin(t * 1.1) * 0.1
      dive = Math.sin(t * 0.8) * 0.03
    } else if (t < 12.5) {
      // Arch over: the head goes down and the tail stock rolls up out of the water.
      const u = ease((t - 8.5) / 4)
      depth = THREE.MathUtils.lerp(-0.6, -3.0, u)
      dive = THREE.MathUtils.lerp(0, 0.75, u)
      flukeLift = u
    } else if (t < 17) {
      const u = ease((t - 12.5) / 4.5)
      depth = THREE.MathUtils.lerp(-3.0, -13, u)
      dive = THREE.MathUtils.lerp(0.75, 1.05, u)
      flukeLift = 1 - u * 0.4
    } else {
      this.t = -1
      g.visible = false
      return 0
    }
    g.position.y = water + depth
    g.rotation.set(dive, this.heading, 0, 'YXZ')
    // The flukes lift as it dives, so they stand up out of the water for a moment.
    this.tail.rotation.x = flukeLift * 0.85

    const blowAt = [2.8, 6.4]
    for (let i = 0; i < blowAt.length; i += 1) {
      if (this.blown === i && t >= blowAt[i]) {
        this.blown += 1
        if (i === 0) this.blew = true
        blow = 1
      }
    }
    if (blow || (t > 2.8 && t < 3.4) || (t > 6.4 && t < 7)) {
      // The blowhole sits a little forward of center on top of the head.
      const hx = g.position.x + Math.sin(this.heading) * 2.6
      const hz = g.position.z + Math.cos(this.heading) * 2.6
      spray.emit(hx, water + 0.4, hz, {
        count: 5,
        speed: 0.9,
        spread: 0.35,
        lift: 8.5,
        size: 0.55,
        grow: 2.2,
        life: 1.7,
        gravity: 3.5,
        drag: 0.9,
        alpha: 0.65,
        windX: 1.2,
      })
    }
    if (t > 10.8 && t < 13 && Math.random() < dt * 14) {
      // Water running off the flukes.
      this.tail.updateWorldMatrix(true, false)
      const tip = new THREE.Vector3(0, 0, -0.8).applyMatrix4(this.tail.matrixWorld)
      spray.emit(tip.x + (Math.random() - 0.5) * 3, tip.y, tip.z, { count: 2, speed: 0.4, lift: 0.4, size: 0.22, life: 0.9 })
    }
    return blow
  }
}
