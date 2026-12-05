export const FOG = {
  color: '#c5dff0',
  near: 55,
  far: 210,
}

export const TUNE = {
  maxSpeed: 13,
  reverseSpeed: 4.2,
  accel: 8,
  brake: 11,
  turnRate: 1.35,
  worldRadius: 108,
  triggerPadding: 9,
  collisionPadding: 1.6,
  focusDistance: 11,
  waveAmp: 1,
}

const reducedQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
let reduced = reducedQuery?.matches ?? false
reducedQuery?.addEventListener('change', (event) => {
  reduced = event.matches
})

/**
 * 1 for full swell, 0.2 when the visitor asked for reduced motion.
 * Cached, because the wave height is sampled dozens of times per frame.
 */
export function motionScale() {
  return reduced ? 0.2 : 1
}

/** Phone, tablet, or a desktop with a mouse. Chosen once, when the page loads. */
export type DeviceKind = 'phone' | 'tablet' | 'desktop'

export type Quality = {
  device: DeviceKind
  /** True when the primary pointer is a finger. Shows the on-screen stick and fire pad. */
  touch: boolean
  /** Shorthand for a phone. Narrow layout and a closer camera. */
  phone: boolean
  /** Canvas pixel ratio range. The adaptive monitor moves between these two. */
  dpr: [number, number]
  /** Shadow map edge length. */
  shadowMap: number
  /** Water grid divisions along one side. The swell formula itself does not change. */
  waterSegments: number
  /** Reflection target edge length. */
  waterTexture: number
  /**
   * How often the sea redraws its mirror, in frames. 0 turns it off.
   * The mirror is only 16% of the water color, so touch devices skip that second scene pass.
   */
  reflectEvery: number
  antialias: boolean
}

/**
 * Reads the device class from the pointer and the short side of the screen.
 * A landscape phone is still a phone, and an iPad is a tablet even though it is wider than 760px.
 */
export function readDevice(): { device: DeviceKind; touch: boolean } {
  const coarse = window.matchMedia('(pointer: coarse)').matches
  const hover = window.matchMedia('(hover: hover)').matches
  const short = Math.min(window.innerWidth, window.innerHeight)
  const touch = coarse && !hover
  if (touch && short < 600) return { device: 'phone', touch }
  if (touch) return { device: 'tablet', touch }
  if (window.innerWidth < 760) return { device: 'phone', touch }
  return { device: 'desktop', touch }
}

let cached: Quality | null = null

/** Desktop keeps a sharper buffer. Phones and tablets spend that cost on frame rate instead. */
export function readQuality(): Quality {
  if (cached) return cached
  const { device, touch } = readDevice()
  if (device === 'phone') {
    cached = {
      device,
      touch,
      phone: true,
      dpr: [0.85, 1.5],
      shadowMap: 1024,
      waterSegments: 80,
      waterTexture: 256,
      reflectEvery: 0,
      antialias: true,
    }
  } else if (device === 'tablet') {
    cached = {
      device,
      touch,
      phone: false,
      dpr: [0.9, 1.5],
      shadowMap: 1024,
      waterSegments: 96,
      waterTexture: 256,
      reflectEvery: 0,
      antialias: true,
    }
  } else {
    cached = {
      device,
      touch,
      phone: false,
      dpr: [1, 1.75],
      shadowMap: 2048,
      waterSegments: 128,
      waterTexture: 512,
      reflectEvery: 1,
      antialias: true,
    }
  }
  return cached
}
