import * as THREE from 'three'

/**
 * Values the sky, the weather, and every hand-written shader share.
 * The atmosphere writes them once per frame. Materials hold the same uniform objects, so nothing is copied.
 */
export const env = {
  /** Swell multiplier on top of reduced motion. 1 is calm, about 1.7 in a squall. */
  swell: { value: 1 },
  /**
   * Light on things that are not lit by the scene lights: foam, spray, rain, and fog banks.
   * White at noon, blue-grey at night.
   */
  tint: { value: new THREE.Color(1, 1, 1) },
  /** Tileable noise the cloud shadows are cut from. Set by the atmosphere. */
  cloudMap: { value: null as THREE.Texture | null },
  /** Wind drift of the shadow pattern, in texture units. */
  cloudOffset: { value: new THREE.Vector2() },
  /** 0 clear sky to 1 overcast. */
  cloudCover: { value: 0.35 },
  /** How dark a cloud shadow gets. 0 turns shadows off, for example at night. */
  cloudShade: { value: 0.32 },
  /** 0 dry to 1 heavy rain. The sea draws rain rings with it. */
  rain: { value: 0 },
}

/** World metres covered by one tile of the cloud shadow texture. */
export const CLOUD_TILE = 190

/** GLSL that turns a world XZ into 1 for sunlit and less under a cloud. */
export const CLOUD_SHADOW_GLSL = /* glsl */ `
uniform sampler2D uCloudMap;
uniform vec2 uCloudOffset;
uniform float uCloudCover;
uniform float uCloudShade;
float cloudLight(vec2 xz) {
  float n = texture2D(uCloudMap, xz / ${CLOUD_TILE.toFixed(1)} + uCloudOffset).r;
  float edge = 1.0 - uCloudCover;
  float shadow = smoothstep(edge - 0.08, edge + 0.12, n);
  return 1.0 - shadow * uCloudShade;
}
`

/** Uniforms for a material that includes `CLOUD_SHADOW_GLSL`. */
export function cloudShadowUniforms() {
  return {
    uCloudMap: env.cloudMap,
    uCloudOffset: env.cloudOffset,
    uCloudCover: env.cloudCover,
    uCloudShade: env.cloudShade,
  }
}

/**
 * Tileable fBm noise, drawn once on a canvas. Red holds the value.
 * @param size - Edge length in pixels.
 * @returns A repeating, linear data texture.
 */
export function makeCloudNoise(size = 256) {
  const data = new Uint8Array(size * size * 4)
  const lattice = (period: number, seed: number) => {
    const grid = new Float32Array(period * period)
    let state = seed
    for (let i = 0; i < grid.length; i += 1) {
      state = (state * 1664525 + 1013904223) >>> 0
      grid[i] = state / 4294967296
    }
    return (x: number, y: number) => {
      const xi = Math.floor(x)
      const yi = Math.floor(y)
      const fx = x - xi
      const fy = y - yi
      const ux = fx * fx * (3 - 2 * fx)
      const uy = fy * fy * (3 - 2 * fy)
      const at = (gx: number, gy: number) => grid[((gy % period) + period) % period * period + (((gx % period) + period) % period)]
      const a = at(xi, yi)
      const b = at(xi + 1, yi)
      const c = at(xi, yi + 1)
      const d = at(xi + 1, yi + 1)
      return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
    }
  }
  const octaves = [
    { period: 4, amp: 0.5, fn: lattice(4, 11) },
    { period: 8, amp: 0.27, fn: lattice(8, 23) },
    { period: 16, amp: 0.15, fn: lattice(16, 37) },
    { period: 32, amp: 0.08, fn: lattice(32, 51) },
  ]
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let value = 0
      for (const octave of octaves) value += octave.fn((x / size) * octave.period, (y / size) * octave.period) * octave.amp
      const byte = Math.round(Math.min(Math.max(value, 0), 1) * 255)
      const i = (y * size + x) * 4
      data[i] = byte
      data[i + 1] = byte
      data[i + 2] = byte
      data[i + 3] = 255
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return texture
}

env.cloudMap.value = makeCloudNoise()
