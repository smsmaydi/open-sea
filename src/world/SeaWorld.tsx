import { useFrame, useThree } from '@react-three/fiber'
import {
  BallCollider,
  ConvexHullCollider,
  CuboidCollider,
  CylinderCollider,
  Physics,
  RigidBody,
  type CollisionEnterPayload,
  type RapierRigidBody,
} from '@react-three/rapier'
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import type { CrewLine, Hour, IslandContent, UiCopy } from '../data/content'
import { islands } from '../data/content'
import type { SeaAudio } from '../audio/sounds'
import { Atmosphere } from '../experience/Atmosphere'
import { applyCurve, bendScene, curveDrop, curveUniforms } from '../experience/curve'
import { Debris, FishSchool } from '../experience/Debris'
import { Dressing } from '../experience/Dressing'
import { env } from '../experience/env'
import { Dolphins, Gulls, Whale, type OpenWater } from '../experience/Fauna'
import { Kraken } from '../experience/Kraken'
import { Particles } from '../experience/Particles'
import { Rival } from '../experience/Rival'
import { Input } from '../experience/Input'
import { Island, type WorldProp } from '../experience/Island'
import { Ocean } from '../experience/Ocean'
import { FOG, motionScale, readQuality } from '../experience/settings'
import { AIM_MAX, AIM_MIN, Ship, clampAim, sampleArc } from '../experience/Ship'
import { waveHeight } from '../experience/waves'
import type { AimState, RadarMark } from '../ui/Hud'

/**
 * What the page can ask the world to do.
 * Every fire call is ignored while the battery it needs is still loading.
 */
export type SeaHandle = {
  /** Space or a tap on the fire pad: aims at the nearest standing palm or rock, or fires both sides off the beam. */
  quickFire: () => void
  /**
   * Fires from the touch aim pad.
   * @param x - Pad X in -1..1, right is positive.
   * @param y - Pad Y in -1..1, up the screen is positive.
   */
  stickFire: (x: number, y: number) => void
  enter: () => void
  leave: () => void
  /** @param id - Island to jump to and open. */
  travel: (id: string) => void
  /** Runs the clock on to the next part of the day. @returns The hour it is heading to. */
  advanceHour: () => Hour
}

type SeaWorldProps = {
  /** English or German copy. Changing locale refreshes the wooden signs. */
  copy: UiCopy
  /** Hour the sky starts at. After that the clock runs by itself and reports through `onHour`. */
  hour: Hour
  /** Id of the island being read, or null while the ship is sailing. */
  focusedId: string | null
  /** False while the intro card covers the sea. Keys and clicks do nothing until then. */
  playing: boolean
  /** @param id - Island to focus, or null to sail away. */
  onFocused: (id: string | null) => void
  /** @param text - Toast such as the world-edge warning. */
  onFlash: (text: string) => void
  /** Minimap redraw, about 15 times a second. */
  onRadar: (shipX: number, shipZ: number, yaw: number, marks: RadarMark[], activeId: string | null) => void
  /** @param x - Crosshair left, in canvas pixels. @param y - Crosshair top. @param state - How to draw it. */
  onAim: (x: number, y: number, state: AimState) => void
  /** @param port - Port battery, 0 empty to 1 loaded. @param starboard - Starboard battery. */
  onReload: (port: number, starboard: number) => void
  /** @param island - Island close enough to enter, or null. */
  onNear: (island: IslandContent | null) => void
  /** @param hour - The part of the day the clock has just reached. */
  onHour: (hour: Hour) => void
  /**
   * A crew shout above the ship.
   * @param text - The line, or null when the bubble should go.
   * @param x - Masthead left offset in canvas pixels.
   * @param y - Masthead top offset in canvas pixels.
   */
  onCallout: (text: string | null, x: number, y: number) => void
  /** Howler clips for the cannon, the splash, the impact, and the tree break. */
  audio: SeaAudio
  /** Keyboard and touch sail input. */
  input: Input
}

/** A cannonball Rapier is currently simulating. `id` lets a hit remove the right one. */
type LiveShot = {
  id: number
  position: [number, number, number]
  velocity: [number, number, number]
}

/** A hit waiting until the next frame, so physics is not changed in the middle of a step. */
type PendingHit = {
  kind: string
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
}

/** How a shattered ball behaves on the surface it struck. */
type BreakSurface = {
  keep: number
  drag: number
  lift: number
  scatter: number
  life: number
}

/** One dark chip left after a ball breaks. It is not a physics body, so it cannot bounce. */
type Shard = {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  drag: number
  floor: number
  life: number
  max: number
  sx: number
  sy: number
  sz: number
}

const BREAK: Record<string, BreakSurface> = {
  sea: { keep: 0.14, drag: 3.4, lift: -2.4, scatter: 0.85, life: 0.4 },
  island: { keep: 0.05, drag: 11, lift: 0.28, scatter: 0.55, life: 0.3 },
  rock: { keep: 0.03, drag: 14, lift: 0.12, scatter: 0.35, life: 0.24 },
  tree: { keep: 0.08, drag: 8, lift: 0.45, scatter: 0.7, life: 0.32 },
}

/** Points along the dotted flight preview. */
const ARC_POINTS = 28
/** Balls still flying after this many seconds are removed, in case one slipped past every collider. */
const SHOT_LIFE = 6
/** A quick shot only locks on when the trained point lands this close to the target. */
const LOCK_RANGE = 2.6

const AIM_READY = new THREE.Color('#fff6e0')
const AIM_LOADING = new THREE.Color('#9aa7b0')

/**
 * The landing ring and the dotted flight arc that show where a broadside will fall.
 * Both bend with the horizon like the rest of the scene.
 */
function createAimPreview() {
  const group = new THREE.Group()
  group.visible = false
  group.renderOrder = 3
  const ringMat = new THREE.MeshBasicMaterial({ color: AIM_READY, transparent: true, opacity: 0.85, depthWrite: false })
  applyCurve(ringMat)
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.05, 1.3, 40), ringMat)
  ring.rotation.x = -Math.PI / 2
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.2, 16), ringMat)
  dot.rotation.x = -Math.PI / 2
  const marker = new THREE.Group()
  marker.add(ring, dot)
  const arcGeo = new THREE.BufferGeometry()
  const arcPositions = new Float32Array(ARC_POINTS * 3)
  arcGeo.setAttribute('position', new THREE.BufferAttribute(arcPositions, 3))
  const arcMat = new THREE.LineDashedMaterial({
    color: AIM_READY,
    transparent: true,
    opacity: 0.7,
    dashSize: 0.45,
    gapSize: 0.35,
    depthWrite: false,
  })
  applyCurve(arcMat)
  const arc = new THREE.Line(arcGeo, arcMat)
  arc.frustumCulled = false
  group.add(marker, arc)
  return { group, marker, ring, ringMat, arc, arcMat, arcPositions, from: new THREE.Vector3(), dir: new THREE.Vector3() }
}

/**
 * Builds the ship, sea, islands, and loose props once.
 * Props are detached here so each one can get its own Rapier body.
 * @returns The objects the scene mounts. `colliders` are the arcade hull colliders, not Rapier.
 */
function createWorld(hour: Hour) {
  const quality = readQuality()
  const ship = new Ship()
  const dressing = new Dressing()
  const ocean = new Ocean()
  const worldIslands = islands.map((data) => new Island(data))
  const props = worldIslands.flatMap((island) => island.collectProps())
  ocean.setShores([
    ...worldIslands.map((island) => ({
      x: island.data.position[0],
      z: island.data.position[1],
      radius: island.data.radius,
    })),
    ...dressing.shores,
  ])
  const colliders = [
    ...worldIslands.map((island) => ({
      x: island.data.position[0],
      z: island.data.position[1],
      radius: island.collisionRadius,
      shore: (angle: number) => island.shoreAt(angle),
    })),
    ...dressing.colliders,
  ]
  const marks: RadarMark[] = worldIslands.map((island) => ({
    id: island.data.id,
    x: island.data.position[0],
    z: island.data.position[1],
    accent: island.data.accent,
  }))
  const shores = [
    ...worldIslands.map((island) => ({ x: island.data.position[0], z: island.data.position[1], radius: island.data.radius })),
    ...dressing.shores,
  ]
  /** True when a point is open sea, at least `margin` metres from every island and rock. */
  const open: OpenWater = (x, z, margin) => shores.every((shore) => Math.hypot(x - shore.x, z - shore.z) > shore.radius + margin)
  return {
    ship,
    dressing,
    ocean,
    worldIslands,
    props,
    colliders,
    marks,
    aim: createAimPreview(),
    open,
    atmosphere: new Atmosphere(quality, hour),
    spray: new Particles(quality.phone ? 420 : 800),
    glows: new Particles(24, true),
    gulls: new Gulls(quality.phone ? 5 : 6),
    dolphins: new Dolphins(),
    whale: new Whale(),
    kraken: new Kraken(),
    rival: new Rival(),
    debris: new Debris(quality.phone ? 60 : 110, (x, z) => groundAt(worldIslands, x, z)),
    fish: new FishSchool(24),
  }
}

/** Seconds until each sight first shows up. After that each one picks its own gap. */
const FIRST_SIGHTS = { dolphins: 28, rival: 55, whale: 85, kraken: 135 }

/** Ship lantern above the stern rail, in hull space. */
const STERN_LANTERN = new THREE.Vector3(0, 2.35, -3.55)
const LANTERN_GLOW = new THREE.Color('#ffb860')

/** Height of the grass on every island. */
const GRASS = 0.96

/**
 * @param list - All islands.
 * @param x - World X.
 * @param z - World Z.
 * @returns The grass height when the point is on an island, else 0 for the sea.
 */
function groundAt(list: Island[], x: number, z: number) {
  for (const island of list) {
    const dx = x - island.group.position.x
    const dz = z - island.group.position.z
    if (dx * dx + dz * dz < (island.data.radius * 0.9) ** 2) return GRASS
  }
  return 0
}

/**
 * Reads the kind stored on a Rapier body or on its Three.js object.
 * @param payload - The contact Rapier just reported.
 * @returns 'shot', 'sea', 'island', 'tree', 'rock', or undefined.
 */
function otherKind(payload: CollisionEnterPayload) {
  const body = payload.other.rigidBody as { userData?: { kind?: string } } | undefined
  if (body?.userData?.kind) return body.userData.kind
  const objectData = payload.other.rigidBodyObject?.userData as { kind?: string } | undefined
  return objectData?.kind
}

/**
 * The sailing world. Rapier moves cannonballs, topples trees, and slides rocks.
 * The ship itself stays an arcade hull so its own guns cannot collide with it.
 */
export const SeaWorld = forwardRef<SeaHandle, SeaWorldProps>(function SeaWorld(props, ref) {
  const { hour, focusedId } = props
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera
  const scene = useThree((state) => state.scene)
  const gl = useThree((state) => state.gl)
  // The start hour only matters once. Later changes come from the atmosphere itself.
  const world = useMemo(() => createWorld(hour), [])
  const quality = useMemo(readQuality, [])
  const propsRef = useRef(props)
  propsRef.current = props
  const focusedRef = useRef(focusedId)
  focusedRef.current = focusedId
  const nearestRef = useRef<Island | null>(null)
  const [shots, setShots] = useState<LiveShot[]>([])
  const shotId = useRef(1)
  const shotBorn = useRef(new Map<number, number>())
  const hits = useRef(new Map<number, PendingHit>())
  const shards = useRef<Shard[]>([])
  const sun = useRef<THREE.DirectionalLight>(null)
  const hemi = useRef<THREE.HemisphereLight>(null)
  const ambient = useRef<THREE.AmbientLight>(null)
  const lantern = useRef<THREE.PointLight>(null)
  const fog = useMemo(() => new THREE.Fog(FOG.color, FOG.near, FOG.far), [])
  const background = useMemo(() => new THREE.Color(FOG.color), [])
  const sights = useRef({ ...FIRST_SIGHTS })
  const now = useRef(0)
  const crew = useRef({ text: null as string | null, until: 0, quiet: 0, last: {} as Partial<Record<CrewLine, number>>, landId: '' })
  const envScratch = useMemo(
    () => ({
      forward: new THREE.Vector3(),
      size: new THREE.Vector2(),
      point: new THREE.Vector3(),
      right: new THREE.Vector3(),
      page: '',
      pageAt: 0,
      /** Viewport height over 2·tan(fov/2): turns metres into point-sprite pixels. */
      pixel: 600,
    }),
    [],
  )
  const snapped = useRef(false)
  /** `mouse` is false for touch and pen, so a tap does not lean the camera or draw the crosshair. */
  const pointer = useRef({ x: 0, y: 0, inside: false, mouse: false })
  const rect = useRef({ left: 0, top: 0, width: 1, height: 1 })
  /** Share of the canvas width the island panel covers on the right, in landscape. Mirrors the stylesheet. */
  const panelFrac = useRef(0)
  const kick = useRef(0)
  /** 0..1, eases up while a thumb is on the aim pad so the camera can rise and show both sides. */
  const aimMix = useRef(0)
  /** Last touch aim point on the water. The camera slides toward it while aiming. */
  const aimFocus = useRef({ x: 0, z: 0, valid: false })
  const clock = useRef({ radar: 0, port: -1, star: -1, aim: '' as string })
  const aimScratch = useMemo(
    () => ({
      ray: new THREE.Raycaster(),
      ndc: new THREE.Vector2(),
      plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
      hit: new THREE.Vector3(),
      forward: new THREE.Vector3(),
    }),
    [],
  )
  const look = useRef({
    yaw: 0,
    pitch: 0,
    targetYaw: 0,
    targetPitch: 0,
  })
  const cam = useMemo(
    () => ({
      followPos: new THREE.Vector3(),
      followLook: new THREE.Vector3(),
      focusPos: new THREE.Vector3(),
      focusLook: new THREE.Vector3(),
      desiredPos: new THREE.Vector3(),
      desiredLook: new THREE.Vector3(),
      camPos: new THREE.Vector3(0, 8, 18),
      camLook: new THREE.Vector3(),
      lookPoint: new THREE.Vector3(),
      approach: new THREE.Vector3(),
      side: new THREE.Vector3(),
      focusMix: 0,
    }),
    [],
  )

  /**
   * Records a cannonball contact. A tree hit replaces a ground or water hit from the same ball.
   * @param id - Shot id.
   * @param kind - What the ball touched.
   */
  const noteHit = useCallback((id: number, kind: string, x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    const prev = hits.current.get(id)
    if (!prev || (prev.kind !== 'tree' && kind === 'tree')) hits.current.set(id, { kind, x, y, z, vx, vy, vz })
  }, [])

  /**
   * Puts a crew line in the speech bubble, unless someone spoke a moment ago or this line was heard recently.
   * @param line - Which moment.
   * @param cooldown - Seconds before the same line may be shouted again.
   */
  const say = useCallback((line: CrewLine, cooldown = 45) => {
    const c = crew.current
    const time = now.current
    const current = propsRef.current
    if (focusedRef.current || !current.playing || time < c.quiet) return
    if (time - (c.last[line] ?? -1e9) < cooldown) return
    const options = current.copy.crew[line]
    const text = options[Math.floor(Math.random() * options.length)]
    c.text = text
    c.until = time + 2.9
    c.quiet = time + 4.5
    c.last[line] = time
    current.audio.playVoice(text)
  }, [])

  /**
   * Sound, a short camera kick, and a buzz on phones that support it.
   * @param single - True for one aimed ball. It gets one shot sound and a lighter kick.
   */
  const announceVolley = useCallback(
    (single = false) => {
      if (single) propsRef.current.audio.playCannon()
      else propsRef.current.audio.playVolley()
      kick.current = single ? 0.55 : 1
      if (quality.touch) navigator.vibrate?.(single ? 12 : 18)
      world.gulls.scare()
      if (!single) say('fire', 14)
    },
    [quality.touch, say, world],
  )

  /**
   * Fires the side that faces a world point.
   * @returns True when a battery fired.
   */
  const fireAt = useCallback(
    (x: number, z: number, y = groundAt(world.worldIslands, x, z)) => {
      if (focusedRef.current || !propsRef.current.playing) return false
      const side = world.ship.aim(x, z, y)
      if (side === null) return false
      announceVolley(true)
      return true
    },
    [announceVolley, world],
  )

  const quickFire = useCallback(() => {
    if (focusedRef.current || !propsRef.current.playing) return
    const { ship } = world
    let best: WorldProp | null = null
    let bestDistance = Infinity
    for (const prop of world.props) {
      if (prop.down) continue
      const dx = prop.position[0] - ship.position.x
      const dz = prop.position[2] - ship.position.z
      const distance = Math.hypot(dx, dz)
      if (distance > AIM_MAX + 1.5 || distance < AIM_MIN - 1 || distance >= bestDistance) continue
      const trained = clampAim(ship.position.x, ship.position.z, ship.yaw, prop.position[0], prop.position[2])
      if (trained.side === null || ship.readiness(trained.side) < 1) continue
      if (Math.hypot(trained.x - prop.position[0], trained.z - prop.position[2]) > LOCK_RANGE) continue
      best = prop
      bestDistance = distance
    }
    if (best) {
      fireAt(best.position[0], best.position[2], best.position[1] + (best.kind === 'tree' ? 1.7 : 0.45))
      return
    }
    if (ship.fire() > 0) announceVolley()
  }, [announceVolley, fireAt, world])

  const stickFire = useCallback(
    (x: number, y: number) => {
      const target = stickTarget(x, y)
      if (target) fireAt(target.x, target.z)
    },
    // stickTarget only reads refs and the camera, so the first render's copy stays valid.
    [fireAt],
  )

  const enter = useCallback(() => {
    if (focusedRef.current) return
    const nearest = nearestRef.current
    if (nearest) propsRef.current.onFocused(nearest.data.id)
    else propsRef.current.onFlash(propsRef.current.copy.approach)
  }, [])

  const leave = useCallback(() => {
    propsRef.current.onFocused(null)
  }, [])

  const travel = useCallback(
    (id: string) => {
      const island = world.worldIslands.find((item) => item.data.id === id)
      if (!island) return
      const spot = island.anchorage()
      world.ship.placeAt(spot.x, spot.z, spot.yaw)
      snapped.current = false
      propsRef.current.onFocused(id)
    },
    [world],
  )

  const advanceHour = useCallback(() => world.atmosphere.advanceHour(), [world])

  useImperativeHandle(ref, () => ({ quickFire, stickFire, enter, leave, travel, advanceHour }), [
    quickFire,
    stickFire,
    enter,
    leave,
    travel,
    advanceHour,
  ])

  useEffect(() => {
    bendScene(scene)
    gl.domElement.id = 'scene'
    if (import.meta.env.DEV) {
      ;(window as unknown as { __sea?: typeof world }).__sea = world
      ;(window as unknown as { __camera?: THREE.Camera }).__camera = camera
    }
  }, [scene, gl, world, camera])

  useEffect(() => {
    for (const island of world.worldIslands) island.refreshSign()
  }, [props.copy.locale, world])

  /** Layout reads are kept out of the frame loop. The rect is refreshed only when the canvas changes size. */
  useEffect(() => {
    const view = gl.domElement
    const measure = () => {
      const box = view.getBoundingClientRect()
      rect.current = { left: box.left, top: box.top, width: Math.max(box.width, 1), height: Math.max(box.height, 1) }
      const w = rect.current.width
      const h = rect.current.height
      const shortLandscape = h <= 500 && w > h
      const panel = w <= h ? 0 : shortLandscape ? Math.min(400, w * 0.56) + 12 : Math.min(440, w - 32) + 22
      panelFrac.current = panel / w
      const portrait = box.height > box.width
      camera.fov = portrait ? 58 : quality.phone ? 54 : 50
      camera.aspect = rect.current.width / rect.current.height
      camera.updateProjectionMatrix()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    window.addEventListener('orientationchange', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('orientationchange', measure)
    }
  }, [camera, gl, quality.phone])

  /**
   * Casts a page point onto the sea plane.
   * A ray that misses the plane, because the point is above the horizon, falls back to a point ahead.
   * @returns The world point, or null when the point is outside the canvas.
   */
  const pointOnSea = useCallback(
    (clientX: number, clientY: number) => {
      const box = rect.current
      const x = clientX - box.left
      const y = clientY - box.top
      if (x < 0 || y < 0 || x > box.width || y > box.height) return null
      const scratch = aimScratch
      scratch.ndc.set((x / box.width) * 2 - 1, -(y / box.height) * 2 + 1)
      scratch.ray.setFromCamera(scratch.ndc, camera)
      scratch.plane.constant = 0
      if (scratch.ray.ray.intersectPlane(scratch.plane, scratch.hit)) {
        // A point on an island is read again on the grass, so the ring sits where the pointer is.
        const ground = groundAt(world.worldIslands, scratch.hit.x, scratch.hit.z)
        if (ground > 0) {
          scratch.plane.constant = -ground
          scratch.ray.ray.intersectPlane(scratch.plane, scratch.hit)
          scratch.plane.constant = 0
        }
        return scratch.hit
      }
      const dir = scratch.ray.ray.direction
      const flat = Math.hypot(dir.x, dir.z)
      if (flat < 0.0001) return null
      scratch.hit.set(camera.position.x + (dir.x / flat) * 36, 0, camera.position.z + (dir.z / flat) * 36)
      return scratch.hit
    },
    [aimScratch, camera, world],
  )

  /**
   * Turns the touch pad into a point on the water. Up on the pad is away from the camera.
   * The pad length sets the range between the closest and the farthest shot.
   */
  function stickTarget(x: number, y: number) {
    const mag = Math.hypot(x, y)
    if (mag < 0.2) return null
    const forward = aimScratch.forward
    camera.getWorldDirection(forward)
    forward.y = 0
    if (forward.lengthSq() < 1e-6) forward.set(Math.sin(world.ship.yaw), 0, Math.cos(world.ship.yaw))
    forward.normalize()
    const rx = -forward.z
    const rz = forward.x
    const nx = x / mag
    const ny = y / mag
    const range = AIM_MIN + Math.min((mag - 0.2) / 0.8, 1) * (AIM_MAX - AIM_MIN)
    const ship = world.ship.position
    return {
      x: ship.x + (forward.x * ny + rx * nx) * range,
      z: ship.z + (forward.z * ny + rz * nx) * range,
    }
  }

  useEffect(() => {
    const view = gl.domElement
    const track = (event: PointerEvent) => {
      pointer.current.x = event.clientX
      pointer.current.y = event.clientY
      pointer.current.inside = true
      pointer.current.mouse = event.pointerType === 'mouse'
    }
    const onDown = (event: PointerEvent) => {
      track(event)
      if (event.button !== 0) return
      const hit = pointOnSea(event.clientX, event.clientY)
      if (hit) fireAt(hit.x, hit.z)
    }
    const onLeave = () => {
      pointer.current.inside = false
    }
    const onMenu = (event: Event) => event.preventDefault()
    view.addEventListener('pointerdown', onDown)
    view.addEventListener('pointermove', track)
    view.addEventListener('pointerleave', onLeave)
    view.addEventListener('contextmenu', onMenu)
    return () => {
      view.removeEventListener('pointerdown', onDown)
      view.removeEventListener('pointermove', track)
      view.removeEventListener('pointerleave', onLeave)
      view.removeEventListener('contextmenu', onMenu)
    }
  }, [fireAt, gl, pointOnSea])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!propsRef.current.playing) return
      const target = event.target
      const onControl = target instanceof Element && Boolean(target.closest('button, a, input, textarea, [role="dialog"]'))
      if (event.code.startsWith('Arrow') && !onControl) event.preventDefault()
      if (event.code === 'Space' && !onControl) {
        event.preventDefault()
        if (!event.repeat) quickFire()
      }
      if (event.repeat) return
      if (event.code === 'Enter' && !onControl) {
        event.preventDefault()
        enter()
      }
      if (event.code === 'Escape') leave()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [quickFire, enter, leave])

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.05)
    const time = state.clock.elapsedTime
    now.current = time
    const current = propsRef.current
    const { ship, dressing, ocean, worldIslands, colliders } = world

    const spawned = ship.takeSpawns()
    if (spawned.length) {
      const next = spawned.map((shot) => {
        const id = shotId.current++
        shotBorn.current.set(id, time)
        return {
          id,
          position: [shot.position.x, shot.position.y, shot.position.z] as [number, number, number],
          velocity: [shot.velocity.x, shot.velocity.y, shot.velocity.z] as [number, number, number],
        }
      })
      setShots((list) => [...list, ...next])
    }

    let expired: number[] | null = null
    for (const [id, born] of shotBorn.current) {
      if (time - born > SHOT_LIFE) (expired ??= []).push(id)
    }

    if (hits.current.size || expired) {
      const batch = [...hits.current]
      hits.current.clear()
      for (const [, hit] of batch) {
        shatter(shards.current, hit)
        if (hit.kind === 'sea') {
          current.audio.playSplash()
          ship.splash(hit.x, hit.z, time)
          const water = waveHeight(hit.x, hit.z, time)
          world.spray.emit(hit.x, water + 0.05, hit.z, { count: 18, speed: 1.6, lift: 6, spread: 0.4, size: 0.4, grow: 0.7, life: 1.1 })
          if (Math.random() < 0.75) world.fish.scatter(hit.x, hit.z)
        } else if (hit.kind === 'tree') {
          current.audio.playExplosion()
          world.debris.burst('tree', hit.x, hit.y, hit.z, hit.vx, hit.vz, world.spray)
        } else if (hit.kind === 'rock') {
          current.audio.playImpact()
          world.debris.burst('rock', hit.x, hit.y, hit.z, hit.vx, hit.vz, world.spray)
        } else {
          current.audio.playImpact()
          world.spray.emit(hit.x, hit.y + 0.1, hit.z, { count: 10, speed: 1.4, lift: 1.6, size: 0.45, grow: 1.4, life: 1, gravity: 1.5, drag: 2, color: '#9c8566', alpha: 0.55 })
        }
      }
      const gone = new Set([...batch.map(([id]) => id), ...(expired ?? [])])
      for (const id of gone) shotBorn.current.delete(id)
      setShots((list) => list.filter((shot) => !gone.has(shot.id)))
    }

    const locked = focusedRef.current !== null || !current.playing
    ship.update(dt, time, locked ? 0 : current.input.forward, locked ? 0 : current.input.turn, focusedRef.current !== null, colliders, () => {
      current.onFlash(current.copy.edge)
    })

    let nearest: Island | null = null
    let nearestDistance = Infinity
    let focused: Island | null = null
    for (const island of worldIslands) {
      if (island.data.id === focusedRef.current) focused = island
      const distance = Math.hypot(ship.position.x - island.group.position.x, ship.position.z - island.group.position.z)
      if (distance < island.triggerRadius && distance < nearestDistance) {
        nearest = island
        nearestDistance = distance
      }
    }
    nearestRef.current = nearest

    for (const island of worldIslands) {
      let proximity = 0
      if (focused === island) proximity = 1
      else if (nearest === island) {
        const span = Math.max(island.triggerRadius - island.collisionRadius, 0.001)
        proximity = 1 - THREE.MathUtils.clamp((nearestDistance - island.collisionRadius) / span, 0, 1)
      }
      island.update(dt, time, proximity)
    }

    ocean.update(time)
    dressing.update(time)

    updateCamera(dt, time, !snapped.current)
    snapped.current = true
    updateEnvironment(dt, time)
    updateLife(dt, time, focused !== null || !current.playing)
    current.onNear(focused ? null : (nearest?.data ?? null))
    const landId = nearest?.data.id ?? ''
    if (landId && landId !== crew.current.landId && !focused) say('land', 25)
    crew.current.landId = landId
    updateCallout(time)

    const tick = clock.current
    if (time - tick.radar > 1 / 15) {
      tick.radar = time
      current.onRadar(ship.position.x, ship.position.z, ship.yaw, world.marks, focused?.data.id ?? nearest?.data.id ?? null)
    }
    const port = Math.round(ship.readiness(-1) * 40) / 40
    const star = Math.round(ship.readiness(1) * 40) / 40
    if (port !== tick.port || star !== tick.star) {
      tick.port = port
      tick.star = star
      current.onReload(port, star)
    }

    updateAim(time, focused !== null || !current.playing)
  })

  /**
   * Copies the sky, the weather, and the hour onto the lights, the fog, the sea, and the lanterns.
   * @param dt - Seconds since the last frame.
   * @param time - Seconds since load.
   */
  function updateEnvironment(dt: number, time: number) {
    const { atmosphere, ship, ocean } = world
    const scratch = envScratch
    camera.getWorldDirection(scratch.forward)
    atmosphere.update(dt, time, camera.position, scratch.forward, ship.position.x, ship.position.z)
    const s = atmosphere.state
    fog.color.copy(s.fogColor)
    fog.near = s.fogNear
    fog.far = s.fogFar
    background.copy(s.fogColor)
    if (hemi.current) {
      hemi.current.color.copy(s.hemiSky)
      hemi.current.groundColor.copy(s.hemiGround)
      hemi.current.intensity = s.hemi
    }
    if (ambient.current) {
      ambient.current.color.copy(s.ambientColor)
      ambient.current.intensity = s.ambient
    }
    if (sun.current) {
      // Never let the light skim the water: below about 9 m the shadows stretch across the whole map.
      const lift = Math.max(s.lightDir.y, 0.16)
      sun.current.position.set(ship.position.x + s.lightDir.x * 62, lift * 62, ship.position.z + s.lightDir.z * 62)
      sun.current.target.position.set(ship.position.x, 0, ship.position.z)
      sun.current.target.updateMatrixWorld()
      sun.current.color.copy(s.lightColor)
      sun.current.intensity = s.light
    }
    ocean.setSun(s.lightDir, s.glint)
    ocean.setMood(s.water, s.waterSky)
    ocean.setFoam(s.foam)
    gl.toneMappingExposure = s.exposure
    if (time - scratch.pageAt > 0.5) {
      scratch.pageAt = time
      const page = `#${s.page.getHexString()}`
      if (page !== scratch.page) {
        scratch.page = page
        document.body.style.background = page
      }
    }

    // Lanterns: each island's by its sign, and one over the stern.
    const glows = world.glows
    for (const island of world.worldIslands) {
      island.setNight(s.night)
      if (s.night > 0.02) glows.glow(island.lantern.x, island.lantern.y, island.lantern.z, 2.6, LANTERN_GLOW, s.night * 0.85)
    }
    ship.body.updateWorldMatrix(true, false)
    scratch.point.copy(STERN_LANTERN).applyMatrix4(ship.body.matrixWorld)
    if (s.night > 0.02) glows.glow(scratch.point.x, scratch.point.y, scratch.point.z, 3, LANTERN_GLOW, s.night * 0.9)
    if (lantern.current) {
      lantern.current.position.copy(scratch.point)
      lantern.current.intensity = s.night * 7
    }
    gl.getDrawingBufferSize(scratch.size)
    scratch.pixel = scratch.size.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2))
    glows.setPixel(scratch.pixel)
    glows.flush()

    const audio = propsRef.current.audio
    audio.setRain(env.rain.value)
    const events = atmosphere.drain()
    if (!events) return
    for (const event of events) {
      if (event.kind === 'hour') propsRef.current.onHour(event.hour)
      else if (event.kind === 'nightfall') say('lanterns')
      else if (event.kind === 'squall') say('squall')
      else if (event.kind === 'rainbow') say('rainbow')
      else if (event.kind === 'lightning') audio.playThunder(event.distance)
      else if (event.kind === 'fog') {
        say('fog', 30)
        audio.playFoghorn()
      }
    }
  }

  /**
   * Gulls, dolphins, the whale, the kraken, the rival ship, debris, and leaping fish.
   * Big sights take turns, so the visitor sees one at a time.
   * @param dt - Seconds since the last frame.
   * @param time - Seconds since load.
   * @param paused - True while an island is open or the intro is up. Nothing new shows up then.
   */
  function updateLife(dt: number, time: number, paused: boolean) {
    const { ship, gulls, dolphins, whale, kraken, rival, spray, debris, fish, open, atmosphere } = world
    const audio = propsRef.current.audio
    const scratch = envScratch
    const away = (x: number, z: number) => Math.hypot(x - ship.position.x, z - ship.position.z)

    if (!paused) {
      const due = sights.current
      due.dolphins -= dt
      due.whale -= dt
      due.kraken -= dt
      due.rival -= dt
      const big = whale.busy || kraken.busy || rival.busy
      if (due.dolphins <= 0) {
        if (!kraken.busy && Math.abs(ship.speed) > 3 && dolphins.spawn(ship, open)) {
          due.dolphins = 70 + Math.random() * 45
          say('dolphins', 60)
        } else due.dolphins = 6
      }
      if (due.rival <= 0) due.rival = !big && rival.spawn(ship, open) ? 170 + Math.random() * 80 : 12
      if (due.whale <= 0) due.whale = !big && whale.spawn(ship, open) ? 110 + Math.random() * 60 : 10
      if (due.kraken <= 0) {
        const calm = atmosphere.state.storm < 0.3 && atmosphere.state.fogBank < 0.1
        due.kraken = !big && calm && kraken.spawn(camera.position, scratch.forward, open) ? 220 + Math.random() * 90 : 14
      }
    }

    gulls.update(dt, time, ship)
    if (gulls.landed) {
      gulls.landed = false
      audio.playGull()
      say('gull', 120)
    }
    dolphins.update(dt, time, ship, spray, open)
    const blow = whale.update(dt, time, spray)
    if (blow) audio.playSpout(Math.min(1, 30 / Math.max(away(whale.group.position.x, whale.group.position.z), 1)))
    if (whale.blew) {
      whale.blew = false
      say('whale', 60)
    }
    const thrash = kraken.update(dt, time, camera.position, spray)
    if (kraken.rose) {
      kraken.rose = false
      audio.playGroan(0.9)
      say('kraken', 60)
    }
    if (thrash >= 1) {
      kraken.slammed = false
      audio.playSoftSplash(0.45)
      audio.playGroan(0.5)
    }
    rival.update(dt, time, ship, spray, spray, (x, z) => {
      ship.splash(x, z, time)
      audio.playSoftSplash(0.55)
    })
    if (rival.sighted) {
      rival.sighted = false
      say('sail', 60)
    }
    if (rival.firing) {
      rival.firing = false
      window.setTimeout(() => say('warning', 60), 900)
    }
    if (rival.shots.length) {
      scratch.right.set(1, 0, 0).applyQuaternion(camera.quaternion)
      for (const distance of rival.shots) {
        const toRival = scratch.point.set(rival.position.x - camera.position.x, 0, rival.position.z - camera.position.z).normalize()
        audio.playDistantCannon(distance, toRival.dot(scratch.right))
      }
    }
    debris.update(dt, time)
    fish.update(dt, time, spray)
    spray.update(dt, scratch.pixel)
  }

  /**
   * Keeps the crew bubble over the masthead and takes it down when the line is done.
   * @param time - Seconds since load.
   */
  function updateCallout(time: number) {
    const c = crew.current
    const current = propsRef.current
    if (!c.text) return
    if (time > c.until || focusedRef.current) {
      c.text = null
      current.onCallout(null, 0, 0)
      return
    }
    const ship = world.ship
    const point = envScratch.point.set(ship.position.x, ship.body.position.y + 5.9, ship.position.z)
    point.y -= curveDrop(point.x, point.z, camera.position.x, camera.position.z)
    point.project(camera)
    const box = rect.current
    current.onCallout(c.text, ((point.x + 1) / 2) * box.width, ((1 - point.y) / 2) * box.height)
  }

  /**
   * Places the landing ring, the flight arc, and the HTML crosshair.
   * Mouse: the pointer is the target. Touch: the aim pad, while a thumb is on it.
   * @param time - Seconds, for the swell under the ring.
   * @param hidden - True while an island is open or the intro is up.
   */
  function updateAim(time: number, hidden: boolean) {
    const preview = world.aim
    const mouse = pointer.current
    const stick = propsRef.current.input.aim
    const tick = clock.current
    let target: { x: number; z: number } | null = null
    if (!hidden && stick.active) target = stickTarget(stick.x, stick.y)
    else if (!hidden && mouse.mouse && mouse.inside) {
      const hit = pointOnSea(mouse.x, mouse.y)
      if (hit) target = { x: hit.x, z: hit.z }
    }
    const ship = world.ship
    const trained = target ? clampAim(ship.position.x, ship.position.z, ship.yaw, target.x, target.z) : null
    const side = trained?.side ?? null
    if (stick.active && trained) {
      aimFocus.current.x = trained.x
      aimFocus.current.z = trained.z
      aimFocus.current.valid = true
    }
    const ready = side !== null && ship.readiness(side) >= 1

    let state: AimState = 'off'
    if (!hidden && mouse.mouse && mouse.inside && !stick.active) state = side === null ? 'blocked' : ready ? 'ready' : 'loading'
    const box = rect.current
    const key = state === 'off' ? 'off' : `${state}|${Math.round(mouse.x)}|${Math.round(mouse.y)}`
    if (key !== tick.aim) {
      tick.aim = key
      propsRef.current.onAim(mouse.x - box.left, mouse.y - box.top, state)
    }

    if (!trained || side === null) {
      preview.group.visible = false
      return
    }
    preview.group.visible = true
    const ground = groundAt(world.worldIslands, trained.x, trained.z)
    const swell = ground > 0 ? ground : waveHeight(trained.x, trained.z, time)
    preview.marker.position.set(trained.x, swell + 0.12, trained.z)
    const pulse = ready ? 1 + Math.sin(time * 6) * 0.06 : 0.78
    preview.marker.scale.setScalar(pulse)
    preview.ringMat.color.copy(ready ? AIM_READY : AIM_LOADING)
    preview.ringMat.opacity = ready ? 0.9 : 0.55
    preview.arcMat.color.copy(ready ? AIM_READY : AIM_LOADING)
    preview.arcMat.opacity = ready ? 0.75 : 0.35
    ship.batteryPoint(side, preview.from)
    sampleArc(preview.from, trained.x, trained.z, preview.arcPositions, preview.dir, ground)
    preview.arcPositions[preview.arcPositions.length - 2] = swell + 0.1
    const geometry = preview.arc.geometry
    geometry.attributes.position.needsUpdate = true
    preview.arc.computeLineDistances()
  }

  /**
   * Stays behind the ship and leans toward the mouse once it leaves the middle of the screen.
   * Touch never leans the camera, so a tap to fire does not swing the view.
   * @param dt - Frame delta in seconds.
   * @param time - Seconds, for the recoil shake.
   * @param snap - True on the first frame, so the camera does not ease in from the origin.
   */
  function updateCamera(dt: number, time: number, snap: boolean) {
    const state = look.current
    const mouse = pointer.current
    const box = rect.current
    const followMouse = mouse.mouse && mouse.inside && !focusedRef.current && propsRef.current.playing
    if (followMouse) {
      const nx = ((mouse.x - box.left) / box.width) * 2 - 1
      const ny = ((mouse.y - box.top) / box.height) * 2 - 1
      const dead = 0.22
      const yawN = Math.abs(nx) <= dead ? 0 : (Math.sign(nx) * (Math.abs(nx) - dead)) / (1 - dead)
      const pitchN = Math.abs(ny) <= dead ? 0 : (Math.sign(ny) * (Math.abs(ny) - dead)) / (1 - dead)
      state.targetYaw = THREE.MathUtils.clamp(yawN * 1.15, -1.2, 1.2)
      state.targetPitch = THREE.MathUtils.clamp(-pitchN * 0.5, -0.14, 0.62)
    } else {
      state.targetYaw = 0
      state.targetPitch = 0
    }
    const blend = 1 - Math.exp(-6.2 * dt)
    state.yaw += (state.targetYaw - state.yaw) * blend
    state.pitch += (state.targetPitch - state.pitch) * blend

    const narrow = quality.phone
    const portrait = box.height > box.width
    const aiming = propsRef.current.input.aim.active && !focusedRef.current
    aimMix.current += ((aiming ? 1 : 0) - aimMix.current) * (1 - Math.exp(-(aiming ? 5 : 2.5) * dt))
    const rise = aimMix.current * (portrait ? 1 : 0.55)
    const distance = (portrait ? 12.4 : narrow ? 11.6 : 13.2) + rise * 10
    const height = (portrait ? 7.6 : narrow ? 6.6 : 6.3) + rise * 17
    const lookAhead = portrait ? 2.2 : narrow ? 2.6 : 4.4
    const lookHeight = portrait ? 2.4 : narrow ? 2.4 : 2.1
    const yaw = world.ship.yaw
    const fx = Math.sin(yaw)
    const fz = Math.cos(yaw)
    const ship = world.ship.position
    cam.followPos.set(ship.x - fx * distance, height, ship.z - fz * distance)
    cam.followLook.set(ship.x + fx * lookAhead, lookHeight, ship.z + fz * lookAhead)
    if (aimFocus.current.valid && aimMix.current > 0.001) {
      // Slide the whole view toward the middle of ship and target, so the ring stays on a narrow screen.
      const pull = aimMix.current * (portrait ? 1 : 0.45)
      const sx = ((aimFocus.current.x + ship.x) / 2 - cam.followLook.x) * pull
      const sz = ((aimFocus.current.z + ship.z) / 2 - cam.followLook.z) * pull
      cam.followPos.x += sx
      cam.followPos.z += sz
      cam.followLook.x += sx
      cam.followLook.z += sz
    }

    if (state.yaw * state.yaw + state.pitch * state.pitch > 1e-6) {
      const ox = cam.followPos.x - cam.followLook.x
      const oy = cam.followPos.y - cam.followLook.y
      const oz = cam.followPos.z - cam.followLook.z
      const cos = Math.cos(state.yaw)
      const sin = Math.sin(state.yaw)
      const rx = ox * cos - oz * sin
      const rz = ox * sin + oz * cos
      const horiz = Math.hypot(rx, rz)
      const elev = Math.atan2(oy, horiz) + state.pitch
      const len = Math.hypot(horiz, oy)
      const ny = Math.sin(elev) * len
      const nh = Math.cos(elev) * len
      const scale = horiz > 0.0001 ? nh / horiz : 0
      cam.followPos.set(cam.followLook.x + rx * scale, cam.followLook.y + ny, cam.followLook.z + rz * scale)
    }

    const focused = world.worldIslands.find((island) => island.data.id === focusedRef.current)
    if (focused) {
      cam.approach.set(ship.x - focused.group.position.x, 0, ship.z - focused.group.position.z)
      if (cam.approach.lengthSq() < 0.001) cam.approach.set(0, 0, 1)
      cam.approach.normalize()
      cam.side.set(cam.approach.z, 0, -cam.approach.x)
      if (portrait) {
        // The panel is a bottom sheet here, so the island sits in the upper half of the screen.
        cam.focusPos.copy(focused.group.position).addScaledVector(cam.approach, focused.data.radius + 16)
        cam.focusPos.y = 15
        cam.focusLook.copy(focused.group.position).addScaledVector(cam.approach, 4)
        cam.focusLook.y = -2.5
      } else {
        // The panel sits on the right. Aim the camera past the island so it lands in the middle of the free space.
        const back = focused.data.radius + (narrow ? 11 : 13)
        cam.focusPos.copy(focused.group.position).addScaledVector(cam.approach, back)
        cam.focusPos.y = narrow ? 9.5 : 8.5
        const reach = Math.hypot(back, cam.focusPos.y - 1.6)
        const halfWidth = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect * reach
        const freeCenter = (1 - panelFrac.current) / 2
        const shift = (0.5 - freeCenter) * 2 * halfWidth
        cam.focusLook.copy(focused.group.position).addScaledVector(cam.side, shift)
        cam.focusLook.y = 1.6
      }
    }

    const targetMix = focused ? 1 : 0
    cam.focusMix = snap ? targetMix : cam.focusMix + (targetMix - cam.focusMix) * (1 - Math.exp(-3.1 * dt))
    const ease = cam.focusMix * cam.focusMix * (3 - 2 * cam.focusMix)
    cam.desiredPos.lerpVectors(cam.followPos, cam.focusPos, ease)
    cam.desiredLook.lerpVectors(cam.followLook, cam.focusLook, ease)
    const k = snap ? 1 : 1 - Math.exp(-4.4 * dt)
    if (snap) {
      cam.camPos.copy(cam.desiredPos)
      cam.camLook.copy(cam.desiredLook)
    } else {
      cam.camPos.lerp(cam.desiredPos, k)
      cam.camLook.lerp(cam.desiredLook, k)
    }
    camera.position.copy(cam.camPos)
    kick.current = Math.max(kick.current - dt * 4.5, 0)
    if (kick.current > 0) {
      const shake = kick.current * kick.current * 0.09 * motionScale()
      camera.position.x += Math.sin(time * 71) * shake
      camera.position.y += Math.sin(time * 53 + 1.3) * shake
    }
    cam.lookPoint.copy(cam.camLook)
    cam.lookPoint.y -= curveDrop(cam.lookPoint.x, cam.lookPoint.z, cam.camPos.x, cam.camPos.z)
    camera.lookAt(cam.lookPoint)
    curveUniforms.uCurveOrigin.value.set(cam.camPos.x, cam.camPos.z)
  }

  return (
    <>
      <primitive attach="background" object={background} />
      <primitive attach="fog" object={fog} />
      <hemisphereLight ref={hemi} color="#d5e7ff" groundColor="#8d6d49" intensity={0.78} />
      <ambientLight ref={ambient} color="#fff6ea" intensity={0.32} />
      {quality.phone ? null : <pointLight ref={lantern} color="#ffb04a" intensity={0} distance={16} decay={1.4} />}
      <directionalLight
        ref={sun}
        color="#fff1d4"
        intensity={2.55}
        castShadow
        shadow-mapSize-width={quality.shadowMap}
        shadow-mapSize-height={quality.shadowMap}
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
        shadow-camera-left={-48}
        shadow-camera-right={48}
        shadow-camera-top={48}
        shadow-camera-bottom={-48}
        shadow-camera-near={1}
        shadow-camera-far={140}
      />
      <primitive object={world.atmosphere.group} />
      <primitive object={world.gulls.group} />
      <primitive object={world.dolphins.group} />
      <primitive object={world.whale.group} />
      <primitive object={world.kraken.group} />
      <primitive object={world.kraken.water} />
      <primitive object={world.rival.group} />
      <primitive object={world.rival.wake.group} />
      <primitive object={world.debris.mesh} />
      <primitive object={world.fish.mesh} />
      <primitive object={world.spray.points} />
      <primitive object={world.glows.points} />
      <primitive object={world.aim.group} />
      <Physics gravity={[0, -11, 0]} colliders={false}>
        <primitive object={world.ocean.mesh} />
        <primitive object={world.ship.group} />
        <primitive object={world.ship.effects} />
        <primitive object={world.dressing.root} />
        {world.worldIslands.map((island) => (
          <IslandBody key={island.data.id} island={island} />
        ))}
        {world.props.map((prop) =>
          prop.kind === 'tree' ? <TreeBody key={prop.id} prop={prop} /> : <RockBody key={prop.id} prop={prop} />,
        )}
        {shots.map((shot) => (
          <CannonBall key={shot.id} shot={shot} onHit={noteHit} />
        ))}
        <Fragments shards={shards} />
        <SeaFloor />
      </Physics>
    </>
  )
})

/** The flat body every ball that misses land falls onto. */
const SeaFloor = memo(function SeaFloor() {
  return (
    <RigidBody type="fixed" position={[0, -0.35, 0]} colliders={false} userData={{ kind: 'sea' }}>
      <CuboidCollider args={[420, 0.4, 420]} />
    </RigidBody>
  )
})

/**
 * Island mesh plus a fixed cylinder the cannonballs can strike.
 * Memoised, so a new cannonball does not re-render every island.
 */
const IslandBody = memo(function IslandBody({ island }: { island: Island }) {
  // The ball collider follows the shoreline's outer hull, so a shot into a cove still splashes.
  const hull = useMemo(() => {
    const out: number[] = []
    for (const point of island.shorePoints) {
      out.push(point.x, -0.15, point.y, point.x, 0.95, point.y)
    }
    return new Float32Array(out)
  }, [island])
  return (
    <>
      <primitive object={island.group} />
      <RigidBody
        type="fixed"
        colliders={false}
        position={[island.data.position[0], 0, island.data.position[1]]}
        userData={{ kind: 'island' }}
      >
        <ConvexHullCollider args={[hull]} friction={0.95} restitution={0} />
      </RigidBody>
    </>
  )
})

/**
 * A palm that stays planted until a cannonball touches it.
 * `live` switches the Rapier prop to dynamic. A later render must not put it back to fixed,
 * or the topple is wiped out.
 */
const TreeBody = memo(function TreeBody({ prop }: { prop: WorldProp }) {
  const body = useRef<RapierRigidBody>(null)
  const push = useRef(new THREE.Vector3(1, 0, 0))
  const started = useRef(false)
  const sensed = useRef(false)
  const done = useRef(false)
  /** False until a shot hits. Then the body is allowed to rotate. */
  const [live, setLive] = useState(false)
  /** True once the crown is down and the trunk should stay there. */
  const [resting, setResting] = useState(false)

  useFrame(() => {
    const api = body.current
    if (!api || !live || done.current) return
    if (api.bodyType() !== 0) return
    if (!started.current) {
      started.current = true
      api.setAdditionalMassProperties(12, { x: 0, y: 0.15, z: 0 }, { x: 6, y: 0.4, z: 6 }, { x: 0, y: 0, z: 0, w: 1 }, true)
      const dir = push.current
      api.applyTorqueImpulse({ x: dir.z * 16, y: 0, z: -dir.x * 16 }, true)
      return
    }
    if (!sensed.current) {
      sensed.current = true
      api.collider(0).setSensor(true)
    }
    const rot = api.rotation()
    const upY = 1 - 2 * (rot.x * rot.x + rot.z * rot.z)
    if (upY < 0.28) {
      api.setAngvel({ x: 0, y: 0, z: 0 }, true)
      done.current = true
      setResting(true)
      return
    }
    if (upY > 0.45) {
      const dir = push.current
      api.applyTorqueImpulse({ x: dir.z * 0.35, y: 0, z: -dir.x * 0.35 }, true)
    }
  })

  return (
    <RigidBody
      ref={body}
      type={live ? 'dynamic' : 'fixed'}
      colliders={false}
      canSleep={false}
      gravityScale={0}
      lockTranslations
      lockRotations={resting}
      angularDamping={live ? 0.55 : 0}
      position={prop.position}
      rotation={prop.rotation}
      userData={{ kind: 'tree' }}
      onCollisionEnter={(payload) => {
        if (live || otherKind(payload) !== 'shot') return
        const vel = payload.other.rigidBody?.linvel()
        push.current.set(vel?.x ?? 1, 0, vel?.z ?? 0)
        if (push.current.lengthSq() < 0.0001) push.current.set(1, 0, 0)
        push.current.normalize()
        prop.down = true
        setLive(true)
      }}
    >
      <CylinderCollider args={[1.35, 0.9]} position={[0, 1.95, 0]} friction={0.6} restitution={0} />
      <primitive object={prop.object} />
    </RigidBody>
  )
})

/**
 * A rock that stays put until a direct hit, then slides a short way and stops.
 * `live` is what Rapier reads, so a re-render keeps the rock dynamic.
 */
const RockBody = memo(function RockBody({ prop }: { prop: WorldProp }) {
  const body = useRef<RapierRigidBody>(null)
  const push = useRef(new THREE.Vector3(1, 0, 0))
  const pushed = useRef(false)
  /** False until a cannonball hits this stone. */
  const [live, setLive] = useState(false)
  const radius = Math.min(Math.max(prop.radius * 0.8, 0.34), 0.62)
  const bodyY = Math.max(prop.position[1], 0.95 + radius)
  const sink = prop.position[1] - bodyY

  useFrame(() => {
    const api = body.current
    if (!api || !live || pushed.current || api.bodyType() !== 0) return
    pushed.current = true
    const dir = push.current
    api.applyImpulse({ x: dir.x * 2.2, y: 0.08, z: dir.z * 2.2 }, true)
  })

  return (
    <RigidBody
      ref={body}
      type={live ? 'dynamic' : 'fixed'}
      colliders={false}
      linearDamping={7.5}
      angularDamping={8}
      position={[prop.position[0], bodyY, prop.position[2]]}
      rotation={prop.rotation}
      userData={{ kind: 'rock' }}
      onCollisionEnter={(payload) => {
        if (live || otherKind(payload) !== 'shot') return
        const vel = payload.other.rigidBody?.linvel()
        push.current.set(vel?.x ?? 1, 0, vel?.z ?? 0)
        if (push.current.lengthSq() < 0.0001) push.current.set(1, 0, 0)
        push.current.normalize()
        prop.down = true
        setLive(true)
      }}
    >
      <CylinderCollider args={[1.15, radius]} position={[0, 0.2, 0]} friction={1.25} restitution={0} />
      <primitive object={prop.object} position={[0, sink, 0]} />
    </RigidBody>
  )
})

/**
 * Breaks a ball into a few chips. Water lets them sink. Ground, rock, and wood stop them almost at once.
 * @param list - Live chips. The fragment view reads this every frame.
 * @param hit - Surface and the ball's velocity at the moment of contact.
 */
function shatter(list: Shard[], hit: PendingHit) {
  const surface = BREAK[hit.kind] ?? BREAK.island
  const floor = hit.kind === 'sea' ? -0.55 : hit.y - 0.04
  const count = list.length > 120 ? 3 : 6
  for (let i = 0; i < count; i += 1) {
    list.push({
      x: hit.x + (Math.random() - 0.5) * 0.12,
      y: hit.y + Math.random() * 0.06,
      z: hit.z + (Math.random() - 0.5) * 0.12,
      vx: hit.vx * surface.keep + (Math.random() - 0.5) * surface.scatter,
      vy: Math.min(hit.vy, 0) * surface.keep + surface.lift * (0.45 + Math.random() * 0.55),
      vz: hit.vz * surface.keep + (Math.random() - 0.5) * surface.scatter,
      drag: surface.drag,
      floor,
      life: surface.life * (0.75 + Math.random() * 0.4),
      max: surface.life,
      sx: 0.45 + Math.random() * 0.7,
      sy: 0.28 + Math.random() * 0.45,
      sz: 0.35 + Math.random() * 0.6,
    })
  }
}

/** One box and one material shared by every chip and every ball, so a broadside compiles nothing new. */
const shared = {
  chipGeo: null as THREE.BoxGeometry | null,
  chipMat: null as THREE.MeshStandardMaterial | null,
  ballGeo: null as THREE.SphereGeometry | null,
  ballMat: null as THREE.MeshStandardMaterial | null,
}

function chipAssets() {
  if (!shared.chipGeo || !shared.chipMat) {
    shared.chipGeo = new THREE.BoxGeometry(0.12, 0.12, 0.12)
    shared.chipMat = new THREE.MeshStandardMaterial({ color: '#3a3e44', roughness: 0.84, metalness: 0.28 })
    applyCurve(shared.chipMat)
  }
  return { geo: shared.chipGeo, mat: shared.chipMat }
}

function ballAssets() {
  if (!shared.ballGeo || !shared.ballMat) {
    shared.ballGeo = new THREE.SphereGeometry(0.15, 10, 8)
    shared.ballMat = new THREE.MeshStandardMaterial({ color: '#2c3036', roughness: 0.74, metalness: 0.46 })
    applyCurve(shared.ballMat)
  }
  return { geo: shared.ballGeo, mat: shared.ballMat }
}

/**
 * Dark chips from a broken ball. They slow down on the surface and never rebound.
 * @param shards - Shared list filled when a shot connects.
 */
function Fragments({ shards }: { shards: { current: Shard[] } }) {
  const group = useRef<THREE.Group>(null)
  const { geo, mat } = useMemo(chipAssets, [])
  const meshes = useRef<THREE.Mesh[]>([])

  useFrame((_, rawDt) => {
    const root = group.current
    if (!root) return
    const list = shards.current
    if (!list.length && !meshes.current.some((mesh) => mesh.visible)) return
    const step = Math.min(rawDt, 0.05)
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const shard = list[i]
      shard.life -= step
      if (shard.life <= 0) {
        list[i] = list[list.length - 1]
        list.pop()
        continue
      }
      const damp = Math.exp(-shard.drag * step)
      shard.vx *= damp
      shard.vz *= damp
      shard.vy = shard.vy * damp - 11 * step
      shard.x += shard.vx * step
      shard.y += shard.vy * step
      shard.z += shard.vz * step
      if (shard.y < shard.floor) {
        shard.y = shard.floor
        if (shard.vy < 0) shard.vy = 0
        shard.vx *= 0.35
        shard.vz *= 0.35
      }
    }
    while (meshes.current.length < list.length) {
      const mesh = new THREE.Mesh(geo, mat)
      root.add(mesh)
      meshes.current.push(mesh)
    }
    for (let i = 0; i < meshes.current.length; i += 1) {
      const mesh = meshes.current[i]
      const shard = list[i]
      mesh.visible = Boolean(shard)
      if (!shard) continue
      mesh.position.set(shard.x, shard.y, shard.z)
      const fade = Math.max(shard.life / shard.max, 0)
      const scale = 0.55 + fade * 0.45
      mesh.scale.set(shard.sx * scale, shard.sy * scale, shard.sz * scale)
      mesh.rotation.x += step * 5
      mesh.rotation.y += step * 3.4
    }
  })

  return <group ref={group} />
}

/**
 * One cannonball. The first solid contact hides it and breaks it apart.
 * Restitution stays at zero so Rapier cannot kick it back up like a game ball.
 * @param shot - Start position and muzzle velocity.
 * @param onHit - Receives the shot id, the other body's kind, the contact point, and the incoming velocity.
 */
const CannonBall = memo(function CannonBall({
  shot,
  onHit,
}: {
  shot: LiveShot
  onHit: (id: number, kind: string, x: number, y: number, z: number, vx: number, vy: number, vz: number) => void
}) {
  const body = useRef<RapierRigidBody>(null)
  const mesh = useRef<THREE.Mesh>(null)
  const spent = useRef(false)
  const { geo, mat } = useMemo(ballAssets, [])
  return (
    <RigidBody
      ref={body}
      type="dynamic"
      colliders={false}
      ccd
      canSleep={false}
      position={shot.position}
      linearVelocity={shot.velocity}
      userData={{ kind: 'shot' }}
      onCollisionEnter={(payload) => {
        if (spent.current) return
        const kind = otherKind(payload)
        if (!kind || kind === 'shot') return
        spent.current = true
        const api = body.current
        const vel = api?.linvel()
        api?.setLinvel({ x: 0, y: 0, z: 0 }, true)
        api?.setAngvel({ x: 0, y: 0, z: 0 }, true)
        if (mesh.current) mesh.current.visible = false
        const at = api?.translation()
        onHit(
          shot.id,
          kind,
          at?.x ?? shot.position[0],
          at?.y ?? shot.position[1],
          at?.z ?? shot.position[2],
          vel?.x ?? shot.velocity[0],
          vel?.y ?? shot.velocity[1],
          vel?.z ?? shot.velocity[2],
        )
      }}
    >
      <BallCollider args={[0.15]} friction={1} restitution={0} />
      <mesh ref={mesh} castShadow geometry={geo} material={mat} />
    </RigidBody>
  )
})
