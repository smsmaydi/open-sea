import * as THREE from 'three'
import { CLOUD_SHADOW_GLSL, cloudShadowUniforms } from './env'

export const curveUniforms = {
  uCurveOrigin: { value: new THREE.Vector2() },
  uCurve: { value: 0.00172 },
}

export function curveDrop(x: number, z: number, originX: number, originZ: number) {
  const dx = x - originX
  const dz = z - originZ
  return (dx * dx + dz * dz) * curveUniforms.uCurve.value
}

/** Instanced meshes place each copy with `instanceMatrix`, so the bend has to see that too. */
const CURVE_MODEL = `
mat4 curveModel = modelMatrix;
#ifdef USE_INSTANCING
curveModel = modelMatrix * instanceMatrix;
#endif
`

const CURVE_VERTEX = `
{
  ${CURVE_MODEL}
  vec4 curveWorld = curveModel * vec4(transformed, 1.0);
  vCloudXZ = curveWorld.xz;
  vec2 curveDelta = curveWorld.xz - uCurveOrigin;
  curveWorld.y -= dot(curveDelta, curveDelta) * uCurve;
  transformed = (inverse(curveModel) * curveWorld).xyz;
}
`

const CURVE_NORMAL = `
{
  ${CURVE_MODEL}
  vec3 curveBase = (curveModel * vec4(position, 1.0)).xyz;
  vec2 curveNd = curveBase.xz - uCurveOrigin;
  vec3 curveTilt = vec3(curveNd.x, 0.0, curveNd.y) * (2.0 * uCurve);
  objectNormal = normalize(objectNormal + inverse(mat3(curveModel)) * curveTilt);
}
`

export function applyCurve(material: THREE.Material) {
  if (material.userData.curve || material.userData.noCurve) return
  if (!(material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial || material instanceof THREE.LineBasicMaterial)) return
  material.userData.curve = true
  const previous = material.onBeforeCompile
  const previousKey = material.customProgramCacheKey.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    shader.uniforms.uCurveOrigin = curveUniforms.uCurveOrigin
    shader.uniforms.uCurve = curveUniforms.uCurve
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
      uniform vec2 uCurveOrigin;
      uniform float uCurve;
      varying vec2 vCloudXZ;`,
    )
    // Lit materials dim their direct sunlight under a passing cloud. Ambient light stays, so shade is soft.
    if (shader.fragmentShader.includes('#include <lights_fragment_end>')) {
      Object.assign(shader.uniforms, cloudShadowUniforms())
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>
        varying vec2 vCloudXZ;
        ${CLOUD_SHADOW_GLSL}`,
      )
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          float cloudLit = cloudLight(vCloudXZ);
          reflectedLight.directDiffuse *= cloudLit;
          reflectedLight.directSpecular *= cloudLit;
        }`,
      )
    }
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${CURVE_VERTEX}`)
    if (shader.vertexShader.includes('#include <beginnormal_vertex>')) {
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${CURVE_NORMAL}`)
    }
  }
  material.customProgramCacheKey = () => `${previousKey()}|curve2`
  // A material drawn once before this patch keeps its old program unless it is told to rebuild.
  material.needsUpdate = true
}

export function bendScene(scene: THREE.Object3D) {
  const skipped: THREE.Object3D[] = []
  scene.traverse((obj) => {
    if (obj.userData.noCurve) skipped.push(obj)
  })
  scene.traverse((obj) => {
    for (let parent: THREE.Object3D | null = obj; parent; parent = parent.parent) {
      if (skipped.includes(parent)) return
    }
    const drawable = obj as THREE.Mesh
    if (!drawable.isMesh && !(obj as THREE.Line).isLine) return
    const material = drawable.material
    const list = Array.isArray(material) ? material : [material]
    list.forEach((item) => applyCurve(item))
  })
}
