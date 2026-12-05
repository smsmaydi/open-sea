import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { applyCurve } from './curve'
import type { Particles } from './Particles'
import { waveHeight } from './waves'

type Piece = {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  rx: number
  ry: number
  rz: number
  sx: number
  sy: number
  sz: number
  spin: number
  life: number
  max: number
  /** Wood floats once it lands in the sea. Stone sinks. */
  floats: boolean
  afloat: boolean
  color: THREE.Color
}

const WOOD = ['#8d5a32', '#a86c3d', '#6e4426', '#c08a55'].map((c) => new THREE.Color(c))
const LEAF = ['#2f8f4e', '#3d9c55', '#1f6d38'].map((c) => new THREE.Color(c))
const STONE = ['#6d6258', '#857a6e', '#5a5048'].map((c) => new THREE.Color(c))

const pick = <T,>(list: T[]) => list[Math.floor(Math.random() * list.length)]

/**
 * Splinters, leaves, and stone chips thrown up when a ball hits a palm or a rock.
 * One instanced box draws all of them. Wood that lands in the sea floats on the swell for a while.
 */
export class Debris {
  readonly mesh: THREE.InstancedMesh
  private readonly pieces: Piece[] = []
  private readonly matrix = new THREE.Matrix4()
  private readonly quat = new THREE.Quaternion()
  private readonly euler = new THREE.Euler()
  private readonly pos = new THREE.Vector3()
  private readonly scale = new THREE.Vector3()

  /**
   * @param capacity - Most pieces at once.
   * @param ground - Height of the land at a point, or 0 over the sea.
   */
  constructor(
    private readonly capacity: number,
    private readonly ground: (x: number, z: number) => number,
  ) {
    const material = new THREE.MeshStandardMaterial({ roughness: 0.85, flatShading: true })
    applyCurve(material)
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, capacity)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.setColorAt(0, new THREE.Color())
    this.mesh.count = 0
    this.mesh.frustumCulled = false
    this.mesh.castShadow = true
  }

  /**
   * @param kind - 'tree' throws splinters and leaves, 'rock' throws stone chips.
   * @param x - Hit point.
   * @param vx - Ball velocity, so debris carries on in the same direction.
   */
  burst(kind: 'tree' | 'rock', x: number, y: number, z: number, vx: number, vz: number, dust: Particles) {
    const len = Math.hypot(vx, vz) || 1
    const dx = vx / len
    const dz = vz / len
    const add = (count: number, make: () => Partial<Piece> & { color: THREE.Color }) => {
      for (let i = 0; i < count; i += 1) {
        if (this.pieces.length >= this.capacity) this.pieces.shift()
        const angle = Math.random() * Math.PI * 2
        const out = 1.5 + Math.random() * 3
        const base: Piece = {
          x: x + (Math.random() - 0.5) * 0.3,
          y: y + Math.random() * 0.4,
          z: z + (Math.random() - 0.5) * 0.3,
          vx: Math.cos(angle) * out + dx * 2.5,
          vy: 3 + Math.random() * 4,
          vz: Math.sin(angle) * out + dz * 2.5,
          rx: Math.random() * 6,
          ry: Math.random() * 6,
          rz: Math.random() * 6,
          sx: 0.1,
          sy: 0.1,
          sz: 0.1,
          spin: 4 + Math.random() * 8,
          life: 3.5 + Math.random() * 2,
          max: 5.5,
          floats: true,
          afloat: false,
          color: WOOD[0],
        }
        this.pieces.push({ ...base, ...make() })
      }
    }
    if (kind === 'tree') {
      add(9, () => ({ color: pick(WOOD), sx: 0.07, sy: 0.06, sz: 0.3 + Math.random() * 0.35 }))
      add(7, () => ({ color: pick(LEAF), sx: 0.26, sy: 0.02, sz: 0.16, vy: 4 + Math.random() * 4, spin: 3, floats: true }))
      dust.emit(x, y + 0.6, z, { count: 8, speed: 1.4, lift: 1.2, size: 0.5, grow: 1.6, life: 1.2, gravity: 0.6, drag: 2, color: '#b49a74', alpha: 0.5 })
    } else {
      add(10, () => {
        const size = 0.1 + Math.random() * 0.16
        return { color: pick(STONE), sx: size, sy: size * 0.8, sz: size * 1.1, floats: false, life: 2.5 + Math.random() }
      })
      dust.emit(x, y + 0.3, z, { count: 12, speed: 1.8, lift: 1.4, size: 0.55, grow: 1.9, life: 1.3, gravity: 0.5, drag: 2.2, color: '#a59a8c', alpha: 0.55 })
    }
  }

  update(dt: number, time: number) {
    for (let i = this.pieces.length - 1; i >= 0; i -= 1) {
      const p = this.pieces[i]
      p.life -= dt
      if (p.life <= 0) {
        this.pieces.splice(i, 1)
        continue
      }
      const land = this.ground(p.x, p.z)
      if (p.afloat) {
        // Bob on the swell and drift slowly.
        p.x += p.vx * dt
        p.z += p.vz * dt
        p.vx *= Math.exp(-0.8 * dt)
        p.vz *= Math.exp(-0.8 * dt)
        p.y = waveHeight(p.x, p.z, time) + 0.03
        p.rx += (0 - p.rx) * (1 - Math.exp(-2 * dt))
        p.rz += (0 - p.rz) * (1 - Math.exp(-2 * dt))
        continue
      }
      p.vy -= 11 * dt
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.z += p.vz * dt
      p.rx += p.spin * dt
      p.rz += p.spin * 0.7 * dt
      if (land > 0 && p.y < land) {
        // Bounce once or twice on the grass, then lie still.
        p.y = land
        p.vy = Math.abs(p.vy) > 1.2 ? -p.vy * 0.28 : 0
        p.vx *= 0.45
        p.vz *= 0.45
        p.spin *= 0.4
      } else if (land === 0 && p.y < waveHeight(p.x, p.z, time)) {
        if (p.floats) {
          p.afloat = true
          p.vx *= 0.2
          p.vz *= 0.2
          p.life = Math.max(p.life, 4)
        } else {
          p.life = 0
        }
      }
    }
    const count = Math.min(this.pieces.length, this.capacity)
    for (let i = 0; i < count; i += 1) {
      const p = this.pieces[i]
      const fade = Math.min(p.life / 0.6, 1)
      this.pos.set(p.x, p.y, p.z)
      this.quat.setFromEuler(this.euler.set(p.rx, p.ry, p.rz))
      this.scale.set(p.sx * fade, p.sy * fade, p.sz * fade)
      this.matrix.compose(this.pos, this.quat, this.scale)
      this.mesh.setMatrixAt(i, this.matrix)
      this.mesh.setColorAt(i, p.color)
    }
    this.mesh.count = count
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }
}

function fishGeometry() {
  const body = new THREE.SphereGeometry(0.1, 7, 5)
  body.scale(0.55, 1, 2.4)
  const tail = new THREE.ConeGeometry(0.09, 0.16, 3)
  tail.rotateX(-Math.PI / 2)
  tail.scale(0.35, 1, 1)
  tail.translate(0, 0, -0.3)
  const merged = mergeGeometries([body.toNonIndexed(), tail.toNonIndexed()])
  merged.computeVertexNormals()
  return merged
}

type Fish = { x: number; y: number; z: number; vx: number; vy: number; vz: number; delay: number; live: boolean; splashed: boolean }

/**
 * Small silver fish that leap out of the water away from a ball landing in the sea.
 */
export class FishSchool {
  readonly mesh: THREE.InstancedMesh
  private readonly fish: Fish[] = []
  private readonly matrix = new THREE.Matrix4()
  private readonly quat = new THREE.Quaternion()
  private readonly pos = new THREE.Vector3()
  private readonly scale = new THREE.Vector3(1, 1, 1)
  private readonly dir = new THREE.Vector3()
  private readonly forward = new THREE.Vector3(0, 0, 1)

  constructor(private readonly capacity: number) {
    const material = new THREE.MeshStandardMaterial({ color: '#c6d3dc', roughness: 0.28, metalness: 0.55 })
    applyCurve(material)
    this.mesh = new THREE.InstancedMesh(fishGeometry(), material, capacity)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.count = 0
    this.mesh.frustumCulled = false
  }

  /** A ball hit the water here. A handful of fish scatter outward. */
  scatter(x: number, z: number) {
    const count = 4 + Math.floor(Math.random() * 4)
    for (let i = 0; i < count; i += 1) {
      if (this.fish.filter((f) => f.live).length >= this.capacity) return
      const angle = Math.random() * Math.PI * 2
      const start = 0.6 + Math.random() * 1.2
      const out = 2.4 + Math.random() * 2
      this.fish.push({
        x: x + Math.cos(angle) * start,
        y: -0.2,
        z: z + Math.sin(angle) * start,
        vx: Math.cos(angle) * out,
        vy: 3.4 + Math.random() * 1.8,
        vz: Math.sin(angle) * out,
        delay: 0.12 + Math.random() * 0.45,
        live: true,
        splashed: false,
      })
    }
  }

  update(dt: number, time: number, spray: Particles) {
    let count = 0
    for (let i = this.fish.length - 1; i >= 0; i -= 1) {
      const f = this.fish[i]
      if (f.delay > 0) {
        f.delay -= dt
        continue
      }
      f.vy -= 11 * dt
      f.x += f.vx * dt
      f.y += f.vy * dt
      f.z += f.vz * dt
      const water = waveHeight(f.x, f.z, time)
      if (!f.splashed && f.y > water) {
        f.splashed = true
        f.y = Math.max(f.y, water)
        spray.emit(f.x, water + 0.05, f.z, { count: 4, speed: 0.9, lift: 1.6, size: 0.18, life: 0.5 })
      }
      if (f.vy < 0 && f.y < water - 0.3) {
        spray.emit(f.x, water + 0.05, f.z, { count: 4, speed: 0.8, lift: 1.4, size: 0.16, life: 0.45 })
        this.fish.splice(i, 1)
        continue
      }
      if (count >= this.capacity) continue
      this.pos.set(f.x, f.y, f.z)
      this.dir.set(f.vx, f.vy, f.vz).normalize()
      this.quat.setFromUnitVectors(this.forward, this.dir)
      this.matrix.compose(this.pos, this.quat, this.scale)
      this.mesh.setMatrixAt(count, this.matrix)
      count += 1
    }
    this.mesh.count = count
    this.mesh.instanceMatrix.needsUpdate = true
  }
}
