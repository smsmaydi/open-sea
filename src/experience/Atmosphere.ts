import * as THREE from 'three'
import type { Hour } from '../data/content'
import { Clouds } from './Clouds'
import { env } from './env'
import type { Quality } from './settings'
import { HORIZON_DIP, Sky } from './Sky'
import { Bolt, FogBanks, Rain, Rainbow } from './Weather'

/** One full day, night, and morning, in seconds. */
const CYCLE = 720

/** Seconds a time-of-day skip takes, so the visitor sees the sun go down instead of a cut. */
const SKIP_SECONDS = 2.4

type Palette = {
  top: string
  mid: string
  horizon: string
  fogNear: number
  fogFar: number
  hemiSky: string
  hemiGround: string
  hemi: number
  ambientColor: string
  ambient: number
  lightColor: string
  light: number
  sunColor: string
  sun: [number, number, number]
  water: string
  waterSky: string
  exposure: number
  stars: number
  moon: number
  night: number
  cloudLit: string
  cloudShadow: string
  tint: string
  page: string
  bank: string
}

const DAY: Palette = {
  top: '#2f7ed4',
  mid: '#79c0ea',
  horizon: '#c5dff0',
  fogNear: 55,
  fogFar: 210,
  hemiSky: '#d5e7ff',
  hemiGround: '#8d6d49',
  hemi: 0.78,
  ambientColor: '#fff6ea',
  ambient: 0.32,
  lightColor: '#fff1d4',
  light: 2.55,
  sunColor: '#fff4d2',
  sun: [170, 190, 80],
  water: '#0e4a6e',
  waterSky: '#9cc8e4',
  exposure: 1.08,
  stars: 0,
  moon: 0,
  night: 0,
  cloudLit: '#ffffff',
  cloudShadow: '#a7b6c6',
  tint: '#ffffff',
  page: '#d4e5f2',
  bank: '#e8f0f5',
}

const DUSK: Palette = {
  top: '#31457f',
  mid: '#f2a56e',
  horizon: '#f3c4a2',
  fogNear: 46,
  fogFar: 168,
  hemiSky: '#ffd2b0',
  hemiGround: '#8a6248',
  hemi: 0.86,
  ambientColor: '#ffe0c4',
  ambient: 0.62,
  lightColor: '#ffc08a',
  light: 2.15,
  sunColor: '#ffb067',
  sun: [250, 42, 80],
  water: '#1a4564',
  waterSky: '#e9b495',
  exposure: 1.04,
  stars: 0.05,
  moon: 0.2,
  night: 0.25,
  cloudLit: '#ffcfa4',
  cloudShadow: '#8f6f88',
  tint: '#ffe8d8',
  page: '#e7c3a4',
  bank: '#f2d6c4',
}

const NIGHT: Palette = {
  top: '#040a1c',
  mid: '#112347',
  horizon: '#22375c',
  fogNear: 42,
  fogFar: 175,
  hemiSky: '#6f88c4',
  hemiGround: '#1c2336',
  hemi: 0.72,
  ambientColor: '#8394c8',
  ambient: 0.5,
  lightColor: '#a9c0ff',
  light: 0.95,
  sunColor: '#ff9a5a',
  sun: [250, -160, 80],
  water: '#061b32',
  waterSky: '#2a4068',
  exposure: 1.0,
  stars: 1,
  moon: 1,
  night: 1,
  cloudLit: '#4b5b80',
  cloudShadow: '#1c253c',
  tint: '#8b9bc6',
  page: '#141d31',
  bank: '#5a6a8a',
}

const DAWN: Palette = {
  top: '#3b5c9f',
  mid: '#f0b6a0',
  horizon: '#f5d1c0',
  fogNear: 48,
  fogFar: 182,
  hemiSky: '#ffd8c8',
  hemiGround: '#7a6458',
  hemi: 0.8,
  ambientColor: '#ffe4d6',
  ambient: 0.52,
  lightColor: '#ffc6a0',
  light: 1.9,
  sunColor: '#ffc28a',
  sun: [-250, 40, -60],
  water: '#1a4868',
  waterSky: '#e8c0b4',
  exposure: 1.05,
  stars: 0.12,
  moon: 0.25,
  night: 0.3,
  cloudLit: '#ffd8c6',
  cloudShadow: '#8e7f9c',
  tint: '#fff0e8',
  page: '#ecd2c4',
  bank: '#f5e2d8',
}

/** Where each palette holds on the clock. Between two keys the colors blend. */
const KEYS: { t: number; p: Palette }[] = [
  { t: 0, p: DAY },
  { t: 0.45, p: DAY },
  { t: 0.53, p: DUSK },
  { t: 0.6, p: NIGHT },
  { t: 0.78, p: NIGHT },
  { t: 0.86, p: DAWN },
  { t: 0.93, p: DAY },
  { t: 1, p: DAY },
]

/** Clock values the hour button jumps to. */
const ANCHOR: Record<Hour, number> = { day: 0.02, dusk: 0.53, night: 0.63, dawn: 0.86 }
const NEXT: Record<Hour, Hour> = { day: 'dusk', dusk: 'night', night: 'dawn', dawn: 'day' }

function hourAt(clock: number): Hour {
  if (clock >= 0.49 && clock < 0.565) return 'dusk'
  if (clock >= 0.565 && clock < 0.82) return 'night'
  if (clock >= 0.82 && clock < 0.93) return 'dawn'
  return 'day'
}

type Stage = 'clear' | 'gather' | 'storm' | 'clearing'

/** Things the world may want to call out or play a sound for. */
export type AtmosphereEvent =
  | { kind: 'squall' }
  | { kind: 'rainbow' }
  | { kind: 'nightfall' }
  | { kind: 'fog' }
  | { kind: 'lightning'; distance: number }
  | { kind: 'hour'; hour: Hour }

/** Where the moonlight comes from. High, so night shadows stay short. */
const MOON = new THREE.Vector3(-0.5, 0.62, -0.6).normalize()
/** Where the moon is drawn: low over the bow at the start, where the sailing camera can see it. */
const MOON_SKY = new THREE.Vector3(-0.42, 0.05 - HORIZON_DIP, -0.9).normalize()

/** Pre-parsed colors, so the frame loop never reads a hex string. */
type Parsed = { [K in keyof Palette]: Palette[K] extends string ? THREE.Color : Palette[K] }

function parse(p: Palette): Parsed {
  const out = {} as Record<string, unknown>
  for (const [key, value] of Object.entries(p)) {
    out[key] = typeof value === 'string' ? new THREE.Color(value) : Array.isArray(value) ? [...value] : value
  }
  return out as Parsed
}

const PARSED = new Map<Palette, Parsed>(KEYS.map((key) => [key.p, parse(key.p)]))

/**
 * Time of day, weather, clouds, rain, lightning, rainbows, and fog banks.
 * It writes a plain state object each frame. The world copies that onto the lights, the fog, and the sea.
 */
export class Atmosphere {
  readonly group = new THREE.Group()
  readonly sky = new Sky()
  readonly clouds: Clouds
  readonly rain: Rain
  readonly bolt = new Bolt()
  readonly rainbow = new Rainbow()
  readonly banks: FogBanks

  /** Everything the world needs this frame. Colors are linear. */
  readonly state = {
    fogColor: new THREE.Color(),
    fogNear: 55,
    fogFar: 210,
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    hemi: 0.8,
    ambientColor: new THREE.Color(),
    ambient: 0.3,
    lightColor: new THREE.Color(),
    light: 2.5,
    /** Unit vector toward the sun by day, the moon by night. */
    lightDir: new THREE.Vector3(),
    sunDir: new THREE.Vector3(),
    water: new THREE.Color(),
    waterSky: new THREE.Color(),
    foam: new THREE.Color(),
    glint: new THREE.Color(),
    exposure: 1.08,
    page: new THREE.Color(),
    /** 0 by day, 1 at full night. Lanterns follow this. */
    night: 0,
    /** 0 calm to 1 at the height of a squall. */
    storm: 0,
    /** 0..1 lightning flash this frame. */
    flash: 0,
    /** 0..1 depth inside a fog bank. */
    fogBank: 0,
    windX: 1.6,
    windZ: 0.5,
  }

  hour: Hour
  private clock: number
  private skipTo: number | null = null
  private skipRate = 0
  private stage: Stage = 'clear'
  private stageLeft = 75
  private weather = 0
  private rainbowLeft = 0
  private rainbowAlpha = 0
  private lightningIn = 5
  private fogLatched = false
  private squallSaid = false
  private readonly events: AtmosphereEvent[] = []
  private readonly mix: Parsed
  private windAngle = 0.3
  private readonly scratch = { bank: new THREE.Color(), lit: new THREE.Color(), shade: new THREE.Color() }

  constructor(quality: Quality, start: Hour) {
    this.clouds = new Clouds(quality)
    this.rain = new Rain(quality)
    this.banks = new FogBanks(quality)
    this.hour = start
    this.clock = ANCHOR[start]
    this.mix = parse(DAY)
    this.group.add(this.sky.mesh, this.clouds.mesh, this.rain.mesh, this.bolt.mesh, this.rainbow.mesh, this.banks.mesh)
  }

  /**
   * Moves the clock on to the next part of the day over a couple of seconds.
   * @returns The hour it is heading to.
   */
  advanceHour() {
    const base = this.skipTo ?? this.clock
    const next = NEXT[hourAt(base)]
    const target = ANCHOR[next]
    const ahead = (((target - this.clock) % 1) + 1) % 1
    this.skipTo = target
    this.skipRate = Math.max(ahead, 0.01) / SKIP_SECONDS
    return next
  }

  /** Test hook: jumps straight to a weather stage. */
  force(stage: Stage) {
    this.stage = stage
    this.stageLeft = stage === 'storm' ? 45 : 25
    if (stage === 'storm') this.weather = Math.max(this.weather, 0.75)
  }

  /** Events since the last call. */
  drain() {
    if (!this.events.length) return null
    const list = this.events.slice()
    this.events.length = 0
    return list
  }

  /**
   * @param dt - Seconds since the last frame.
   * @param time - Seconds since load.
   * @param camera - Camera world position.
   * @param forward - Camera look direction. Lightning is placed where it can be seen.
   * @param shipX - Ship world X, for the fog banks.
   * @param shipZ - Ship world Z.
   */
  update(dt: number, time: number, camera: THREE.Vector3, forward: THREE.Vector3, shipX: number, shipZ: number) {
    this.tickClock(dt)
    this.tickWeather(dt, camera, forward)
    const s = this.state
    this.blendPalette()
    const p = this.mix
    const storm = THREE.MathUtils.smoothstep(this.weather, 0, 1)
    s.storm = storm

    // Sun and moon.
    s.sunDir.set(p.sun[0], p.sun[1], p.sun[2]).normalize()
    const sunUp = THREE.MathUtils.smoothstep(s.sunDir.y, -0.03, 0.1)
    s.lightDir.copy(MOON).lerp(s.sunDir, sunUp).normalize()

    // Storm: greyer, darker, closer fog, weaker sun.
    const grey = storm * 0.85
    const sky = this.sky.uniforms
    stormy(sky.uTop.value.copy(p.top), grey, 0.35 * storm)
    stormy(sky.uMid.value.copy(p.mid), grey, 0.25 * storm)
    stormy(s.fogColor.copy(p.horizon), grey, 0.22 * storm)
    s.fogNear = p.fogNear * (1 - 0.55 * storm)
    s.fogFar = p.fogFar * (1 - 0.42 * storm)

    // Inside a fog bank the world closes in to a few dozen metres.
    const bank = this.banks.update(time, shipX, shipZ, stormy(this.scratch.bank.copy(p.bank), grey, 0.2 * storm))
    s.fogBank = bank
    s.fogNear = THREE.MathUtils.lerp(s.fogNear, 2, bank)
    s.fogFar = THREE.MathUtils.lerp(s.fogFar, 58, bank)
    s.fogColor.lerp(this.scratch.bank, bank * 0.8)
    if (bank > 0.35 && !this.fogLatched) {
      this.fogLatched = true
      this.events.push({ kind: 'fog' })
    } else if (bank < 0.05) this.fogLatched = false

    sky.uHorizon.value.copy(s.fogColor)
    // The disc is drawn lower than the light comes from, so a setting sun sits on the visible horizon.
    sky.uSunDir.value.set(s.sunDir.x, s.sunDir.y * 0.35 - HORIZON_DIP + 0.02, s.sunDir.z).normalize()
    sky.uSunColor.value.copy(p.sunColor)
    sky.uSunAlpha.value = (1 - storm) * (1 - bank * 0.7)
    sky.uMoonDir.value.copy(MOON_SKY)
    sky.uMoonAlpha.value = p.moon * (1 - storm) * (1 - bank * 0.7)
    sky.uStars.value = p.stars * (1 - storm)
    sky.uTime.value = time

    const flash = this.bolt.update(dt)
    s.flash = flash
    sky.uFlash.value = flash * 0.55

    s.hemiSky.copy(p.hemiSky)
    s.hemiGround.copy(p.hemiGround)
    s.hemi = p.hemi * (1 - storm * 0.15) + flash * 1.2
    stormy(s.ambientColor.copy(p.ambientColor), grey * 0.6, 0)
    s.ambient = p.ambient * (1 + storm * 0.35) + flash * 1.5
    stormy(s.lightColor.copy(p.lightColor), grey * 0.5, 0)
    s.light = p.light * (1 - 0.62 * storm) * (1 - bank * 0.45)
    stormy(s.water.copy(p.water), grey * 0.5, 0.15 * storm)
    stormy(s.waterSky.copy(p.waterSky), grey, 0.25 * storm)
    s.glint.copy(s.lightColor).multiplyScalar((s.light / 2.55) * (1 - storm * 0.6))
    s.exposure = p.exposure - storm * 0.06
    stormy(s.page.copy(p.page), grey, 0.2 * storm)
    s.night = THREE.MathUtils.smoothstep(p.night + storm * 0.25, 0.15, 0.85)
    env.tint.value.copy(p.tint).multiplyScalar(1 - storm * 0.25)
    s.foam.set('#d5ece8').multiply(env.tint.value)

    // Clouds and their shadows.
    this.windAngle += dt * 0.004
    const wind = 1.4 + storm * 4.5
    s.windX = Math.cos(this.windAngle) * wind
    s.windZ = Math.sin(this.windAngle) * wind
    const cover = 0.58 + storm * 0.42
    this.clouds.update(dt, camera, s.windX, s.windZ, cover)
    const lit = stormy(this.scratch.lit.copy(p.cloudLit), grey, 0.55 * storm)
    const shade = stormy(this.scratch.shade.copy(p.cloudShadow), grey, 0.62 * storm)
    this.clouds.setColors(lit, shade, s.fogColor)
    env.cloudCover.value = 0.28 + storm * 0.6
    env.cloudShade.value = 0.34 * sunUp * (1 - storm * 0.55)
    env.cloudOffset.value.x += (s.windX * dt) / 190
    env.cloudOffset.value.y += (s.windZ * dt) / 190
    env.swell.value = 1 + storm * 0.75
    env.rain.value = THREE.MathUtils.smoothstep(this.weather, 0.55, 0.95)

    this.rain.update(camera, time, s.windX, s.windZ)
    this.sky.follow(camera.x, camera.z)

    // A rainbow needs the sun behind you and rain in front, so only by day after a squall.
    const wantBow = this.rainbowLeft > 0 && sunUp > 0.6 && s.sunDir.y < 0.75 ? 1 : 0
    this.rainbowAlpha += (wantBow - this.rainbowAlpha) * (1 - Math.exp(-dt / 3))
    this.rainbow.update(camera, s.sunDir, this.rainbowAlpha * (1 - storm))
  }

  private tickClock(dt: number) {
    const before = hourAt(this.clock)
    if (this.skipTo !== null) {
      const ahead = (((this.skipTo - this.clock) % 1) + 1) % 1
      const step = Math.min(ahead, this.skipRate * dt)
      this.clock = (this.clock + step) % 1
      if (ahead - step < 1e-4) {
        this.clock = this.skipTo
        this.skipTo = null
      }
    } else {
      this.clock = (this.clock + dt / CYCLE) % 1
    }
    const after = hourAt(this.clock)
    if (after !== before) {
      this.hour = after
      this.events.push({ kind: 'hour', hour: after })
      if (after === 'night') this.events.push({ kind: 'nightfall' })
    }
  }

  private tickWeather(dt: number, camera: THREE.Vector3, forward: THREE.Vector3) {
    this.stageLeft -= dt
    if (this.stageLeft <= 0) {
      if (this.stage === 'clear') {
        this.stage = 'gather'
        this.stageLeft = 22
      } else if (this.stage === 'gather') {
        this.stage = 'storm'
        this.stageLeft = 40 + Math.random() * 15
      } else if (this.stage === 'storm') {
        this.stage = 'clearing'
        this.stageLeft = 26
        this.rainbowLeft = 48
      } else {
        this.stage = 'clear'
        this.stageLeft = 110 + Math.random() * 70
      }
    }
    const target = this.stage === 'gather' ? 0.62 : this.stage === 'storm' ? 1 : 0
    this.weather += (target - this.weather) * (1 - Math.exp(-dt / 7))
    if (this.rainbowLeft > 0) this.rainbowLeft -= dt

    if (env.rain.value > 0.3 && !this.squallSaid) {
      this.squallSaid = true
      this.events.push({ kind: 'squall' })
    }
    if (this.stage === 'clear') this.squallSaid = false
    if (this.rainbowLeft > 30 && this.rainbowAlpha > 0.5) {
      this.rainbowLeft = Math.min(this.rainbowLeft, 30)
      this.events.push({ kind: 'rainbow' })
    }

    if (this.stage === 'storm' && this.weather > 0.8) {
      this.lightningIn -= dt
      if (this.lightningIn <= 0) {
        this.lightningIn = 4 + Math.random() * 8
        const heading = Math.atan2(forward.x, forward.z) + (Math.random() - 0.5) * 1.6
        const distance = 120 + Math.random() * 90
        this.bolt.strike(camera.x + Math.sin(heading) * distance, camera.z + Math.cos(heading) * distance, camera)
        this.events.push({ kind: 'lightning', distance })
      }
    }
  }

  /** Blends the two palettes on either side of the clock into `this.mix`. */
  private blendPalette() {
    let i = 0
    while (i < KEYS.length - 2 && KEYS[i + 1].t <= this.clock) i += 1
    const a = KEYS[i]
    const b = KEYS[i + 1]
    const span = Math.max(b.t - a.t, 1e-6)
    const raw = THREE.MathUtils.clamp((this.clock - a.t) / span, 0, 1)
    const k = raw * raw * (3 - 2 * raw)
    const pa = PARSED.get(a.p) as Parsed
    const pb = PARSED.get(b.p) as Parsed
    const out = this.mix as unknown as Record<string, unknown>
    for (const key of Object.keys(pa) as (keyof Parsed)[]) {
      const va = pa[key] as unknown
      const vb = pb[key] as unknown
      if (va instanceof THREE.Color) (out[key] as THREE.Color).copy(va).lerp(vb as THREE.Color, k)
      else if (Array.isArray(va)) {
        const arr = out[key] as number[]
        const vbArr = vb as number[]
        for (let j = 0; j < 3; j += 1) arr[j] = va[j] + (vbArr[j] - va[j]) * k
      } else out[key] = (va as number) + ((vb as number) - (va as number)) * k
    }
  }
}

/**
 * Pulls a color toward a cool grey of the same brightness, then darkens it.
 * @param color - Changed in place.
 * @param grey - 0 keeps the color, 1 is fully grey.
 * @param darken - 0 keeps the brightness, 1 is black.
 * @returns The same color, for chaining.
 */
function stormy(color: THREE.Color, grey: number, darken: number) {
  const lum = color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722
  color.r += (lum * 0.92 - color.r) * grey
  color.g += (lum * 0.97 - color.g) * grey
  color.b += (lum * 1.05 - color.b) * grey
  return color.multiplyScalar(1 - darken)
}
