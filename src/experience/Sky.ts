import * as THREE from 'three'

const VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 world = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`

/**
 * How far below eye level the sea's horizon sits, as a sine. The horizon bend drops it about 12°.
 * The gradient, the stars, and the low sun and moon are placed against that line.
 */
export const HORIZON_DIP = 0.16

const FRAGMENT = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uMid;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunAlpha;
uniform vec3 uMoonDir;
uniform float uMoonAlpha;
uniform float uStars;
uniform float uFlash;
uniform float uTime;
varying vec3 vDir;

float skyHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 dir = normalize(vDir);
  // The bent sea meets the sky well below eye level, so the gradient starts from there, not from y = 0.
  float h = dir.y + ${HORIZON_DIP.toFixed(2)};
  vec3 color;
  if (h > 0.1) color = mix(uMid, uTop, clamp((h - 0.1) / 0.4, 0.0, 1.0));
  else if (h > 0.0) color = mix(uHorizon, uMid, smoothstep(0.0, 0.1, h));
  else color = uHorizon;

  // The sun: a hard disc, a soft halo, and a wide warm glow that tints the sky around it.
  float sunCos = dot(dir, uSunDir);
  float disc = smoothstep(0.99905, 0.99935, sunCos);
  float halo = pow(max(sunCos, 0.0), 900.0) * 0.6 + pow(max(sunCos, 0.0), 60.0) * 0.22;
  color += uSunColor * (disc * 1.6 + halo) * uSunAlpha;

  // The moon: a pale disc with a few darker seas.
  float moonCos = dot(dir, uMoonDir);
  float moonDisc = smoothstep(0.99935, 0.99958, moonCos);
  vec3 moonSide = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
  vec3 moonUp = cross(moonSide, uMoonDir);
  vec2 moonUv = vec2(dot(dir, moonSide), dot(dir, moonUp)) * 34.0;
  float seas = smoothstep(0.35, 0.65, skyHash(floor(vec3(moonUv * 4.0, 1.0))) ) * 0.18;
  float moonGlow = pow(max(moonCos, 0.0), 400.0) * 0.35 + pow(max(moonCos, 0.0), 30.0) * 0.08;
  color += vec3(0.86, 0.9, 1.0) * (moonDisc * (1.0 - seas) * 1.25 + moonGlow) * uMoonAlpha;

  // Stars: one candidate per cell of a fine grid on the sphere, most cells stay dark.
  if (uStars > 0.01 && h > 0.0) {
    vec3 cell = floor(dir * 180.0);
    float pick = skyHash(cell);
    if (pick > 0.985) {
      vec3 center = (cell + 0.5) / 180.0;
      float d = length(dir - normalize(center)) * 180.0;
      float twinkle = 0.65 + 0.35 * sin(uTime * (1.5 + pick * 4.0) + pick * 40.0);
      float star = smoothstep(0.5, 0.0, d) * twinkle * (pick - 0.985) / 0.015;
      color += vec3(star) * uStars * smoothstep(0.0, 0.25, h);
    }
  }

  color += vec3(0.75, 0.8, 1.0) * uFlash;
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

/**
 * The sky dome. Gradient, sun, moon, and stars are drawn in one shader, so changing the hour costs nothing.
 * The dome follows the camera and ignores fog and the horizon bend.
 */
export class Sky {
  readonly mesh: THREE.Mesh
  readonly uniforms = {
    uTop: { value: new THREE.Color('#2f7ed4') },
    uMid: { value: new THREE.Color('#79c0ea') },
    uHorizon: { value: new THREE.Color('#c5dff0') },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color('#fff4d2') },
    uSunAlpha: { value: 1 },
    uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
    uMoonAlpha: { value: 0 },
    uStars: { value: 0 },
    uFlash: { value: 0 },
    uTime: { value: 0 },
  }

  constructor() {
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    })
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(520, 48, 24), material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = -1
    this.mesh.userData.noCurve = true
  }

  follow(x: number, z: number) {
    this.mesh.position.set(x, 0, z)
  }
}
