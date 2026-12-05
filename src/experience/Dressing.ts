import * as THREE from 'three'
import { lit, mats } from './materials'
import { coastShape, makeCoast } from './coast'
import { loadKit } from './kit'
import type { Collider } from './Ship'
import type { Shore } from './Ocean'
import { waveHeight } from './waves'

const ROCKS: Shore[] = [
  { x: 16, z: 8, radius: 1.7 },
  { x: -18, z: 12, radius: 1.5 },
  { x: 14, z: -18, radius: 1.4 },
  { x: -16, z: -14, radius: 1.8 },
  { x: 0, z: 20, radius: 1.3 },
  { x: 28, z: -6, radius: 1.2 },
]

const FAR: Shore[] = [
  { x: 120, z: -30, radius: 11 },
  { x: -130, z: 20, radius: 13 },
  { x: 30, z: 140, radius: 10 },
  { x: -40, z: -145, radius: 12 },
  { x: 150, z: 80, radius: 9 },
]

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

export class Dressing {
  /** Rocks, the buoy, and far scenery. The sky and the weather live in the atmosphere. */
  readonly root = new THREE.Group()
  readonly colliders: Collider[]
  readonly shores: Shore[]
  private readonly buoy: THREE.Group

  constructor() {
    this.buoy = this.makeBuoy()
    this.buoy.position.set(12, 0, 6)
    this.root.add(this.buoy)

    this.colliders = []
    this.shores = []

    ROCKS.forEach((rock, index) => {
      this.root.add(this.makeRocks(rock, index + 3))
      this.colliders.push({ x: rock.x, z: rock.z, radius: rock.radius + 1.1 })
      this.shores.push(rock)
    })

    FAR.forEach((island, index) => {
      this.root.add(this.makeFarIsland(island, index + 11))
      this.shores.push(island)
    })
  }

  private makeBuoy() {
    const group = new THREE.Group()
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.48, 8, 6), lit('#c0392b', { roughness: 0.55 }))
    body.scale.y = 0.82
    body.castShadow = true
    const belt = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.07, 6, 12), mats.white)
    belt.rotation.x = Math.PI / 2
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.9, 5), mats.woodDark)
    pole.position.y = 0.7
    const flag = new THREE.Mesh(
      new THREE.PlaneGeometry(0.34, 0.22),
      new THREE.MeshStandardMaterial({ color: '#e0b15a', side: THREE.DoubleSide }),
    )
    flag.position.set(0.18, 1.05, 0)
    group.add(body, belt, pole, flag)
    return group
  }

  private makeRocks(rock: Shore, seed: number) {
    const group = new THREE.Group()
    group.position.set(rock.x, 0, rock.z)
    const rng = rngFrom(seed)
    const material = lit('#6d6258', { roughness: 0.95 })
    const count = 2 + Math.floor(rng() * 2)
    for (let i = 0; i < count; i += 1) {
      const mesh = new THREE.Mesh(new THREE.DodecahedronGeometry(rock.radius * (0.45 + rng() * 0.35), 0), material)
      mesh.position.set((rng() - 0.5) * rock.radius, 0.15, (rng() - 0.5) * rock.radius)
      mesh.rotation.set(rng(), rng(), rng())
      mesh.castShadow = true
      mesh.receiveShadow = true
      group.add(mesh)
    }
    return group
  }

  private makeFarIsland(island: Shore, seed: number) {
    const group = new THREE.Group()
    group.position.set(island.x, 0, island.z)
    const rng = rngFrom(seed)
    const coast = makeCoast(island.radius, seed + 19, 28)
    const rock = new THREE.Mesh(this.farSlab(coast.points, 1, 2.1), lit('#7b6a58'))
    rock.position.y = -1.35
    const sand = new THREE.Mesh(this.farSlab(coast.points, 0.88, 0.28), lit('#e4d0a4'))
    sand.position.y = 0.62
    const grass = new THREE.Mesh(new THREE.ShapeGeometry(coastShape(coast.points, 0.66)), lit('#5d9a48'))
    grass.geometry.rotateX(-Math.PI / 2)
    grass.position.y = 0.94
    group.add(rock, sand, grass)

    const palms = ['Environment_PalmTree_1', 'Environment_PalmTree_2', 'Environment_PalmTree_3']
    const count = 1 + Math.floor(rng() * 2)
    for (let i = 0; i < count; i += 1) {
      const angle = rng() * Math.PI * 2
      const dist = coast.radiusAt(angle) * (0.25 + rng() * 0.35)
      const palm = new THREE.Group()
      palm.position.set(Math.sin(angle) * dist, 0.94, Math.cos(angle) * dist)
      palm.rotation.y = rng() * Math.PI * 2
      loadKit(palms[i % palms.length], palm)
      group.add(palm)
    }
    const cliff = new THREE.Group()
    cliff.position.y = 0.4
    cliff.scale.setScalar(0.5)
    cliff.rotation.y = rng() * Math.PI * 2
    loadKit(`Environment_Cliff${1 + (seed % 4)}`, cliff)
    group.add(cliff)
    return group
  }

  /**
   * Extrudes a distant island outline.
   * @param points - Local XZ shore.
   * @param scale - Inset factor.
   * @param depth - Slab thickness before it is laid flat.
   * @returns Geometry with the top facing up.
   */
  private farSlab(points: THREE.Vector2[], scale: number, depth: number) {
    const geometry = new THREE.ExtrudeGeometry(coastShape(points, scale), {
      depth,
      bevelEnabled: true,
      bevelThickness: 0.1,
      bevelSize: 0.2,
      bevelSegments: 1,
      steps: 1,
    })
    geometry.rotateX(-Math.PI / 2)
    geometry.computeVertexNormals()
    return geometry
  }

  update(time: number) {
    this.buoy.position.y = waveHeight(this.buoy.position.x, this.buoy.position.z, time) + 0.2
    this.buoy.rotation.z = Math.sin(time * 0.8) * 0.08
    this.buoy.rotation.x = Math.cos(time * 0.7) * 0.05
  }
}
