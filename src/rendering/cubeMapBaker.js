import * as THREE from 'three';

const FACE_BASIS_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Shared GLSL snippet mapping cubemap face index (0..5) + fullscreen UV (0..1)
 * directly to the exact OpenGL/WebGL samplerCube 3D lookup direction.
 *
 * Because we render directly into each face of a WebGLCubeRenderTarget using this exact
 * inverse of the OpenGL cubemap face table, sampling with textureCube(cube, dir) matches
 * the original procedural direction vector 1-to-1 with zero flips or seams.
 */
export const CUBE_FACE_DIR_GLSL = /* glsl */ `
  uniform int uFace;
  vec3 cubeFaceDir(vec2 uv, int face) {
    float u = uv.x * 2.0 - 1.0;
    float v = uv.y * 2.0 - 1.0;
    if (face == 0) return normalize(vec3( 1.0, -v, -u)); // +X
    if (face == 1) return normalize(vec3(-1.0, -v,  u)); // -X
    if (face == 2) return normalize(vec3( u,  1.0,  v)); // +Y
    if (face == 3) return normalize(vec3( u, -1.0, -v)); // -Y
    if (face == 4) return normalize(vec3( u, -v,  1.0)); // +Z
    return normalize(vec3(-u, -v, -1.0));                // -Z
  }
`;

// Reusable offscreen quad/camera for baking (zero per-bake scene overhead)
let sharedBakeScene = null;
let sharedBakeCam = null;
let sharedBakeQuad = null;

function ensureBakeRig() {
  if (!sharedBakeScene) {
    sharedBakeScene = new THREE.Scene();
    sharedBakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const geo = new THREE.PlaneGeometry(2, 2);
    sharedBakeQuad = new THREE.Mesh(geo, null);
    sharedBakeQuad.frustumCulled = false;
    sharedBakeScene.add(sharedBakeQuad);
  }
}

/**
 * Checks whether the current WebGL context can render into RGBA16F (HalfFloat) targets.
 */
export function supportsHalfFloatRenderTarget(renderer) {
  if (!renderer) return false;
  const gl = renderer.getContext();
  if (renderer.capabilities.isWebGL2) {
    return Boolean(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  }
  return Boolean(gl.getExtension('EXT_color_buffer_half_float'));
}

/**
 * Bakes a direction-based procedural fragment shader into all 6 faces of a
 * THREE.WebGLCubeRenderTarget on the GPU.
 *
 * The supplied `fragmentShader` should include `CUBE_FACE_DIR_GLSL` (or declare
 * `uniform int uFace; varying vec2 vUv;`) and compute `vec3 dir = cubeFaceDir(vUv, uFace);`.
 */
export function bakeShaderToCubeRenderTarget(
  renderer,
  {
    size = 512,
    type = THREE.UnsignedByteType,
    generateMipmaps = true,
    minFilter = generateMipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
    magFilter = THREE.LinearFilter,
    fragmentShader,
    uniforms = {},
    existingTarget = null
  }
) {
  ensureBakeRig();

  const resolvedType =
    type === THREE.HalfFloatType && !supportsHalfFloatRenderTarget(renderer)
      ? THREE.UnsignedByteType
      : type;

  let target = existingTarget;
  if (!target || target.width !== size || target.texture.type !== resolvedType) {
    if (target) target.dispose();
    target = new THREE.WebGLCubeRenderTarget(size, {
      type: resolvedType,
      format: THREE.RGBAFormat,
      generateMipmaps,
      minFilter,
      magFilter,
      depthBuffer: false,
      stencilBuffer: false
    });
  }

  const faceUniform = { value: 0 };
  const bakeMat = new THREE.ShaderMaterial({
    vertexShader: FACE_BASIS_VERTEX,
    fragmentShader,
    uniforms: {
      ...uniforms,
      uFace: faceUniform
    },
    depthTest: false,
    depthWrite: false
  });
  sharedBakeQuad.material = bakeMat;

  // Save renderer state so baking never disturbs post-processing or main rendering
  const prevTarget = renderer.getRenderTarget();
  const prevFace = renderer.getActiveCubeFace();
  const prevMip = renderer.getActiveMipmapLevel();
  const prevAutoClear = renderer.autoClear;
  const prevXr = renderer.xr.enabled;

  renderer.autoClear = false;
  renderer.xr.enabled = false;

  const wantMips = target.texture.generateMipmaps;
  target.texture.generateMipmaps = false;

  for (let face = 0; face < 6; face++) {
    faceUniform.value = face;
    if (face === 5) {
      // Three.js generates cubemap mipmaps on the final face render
      target.texture.generateMipmaps = wantMips;
    }
    renderer.setRenderTarget(target, face, 0);
    renderer.render(sharedBakeScene, sharedBakeCam);
  }

  renderer.setRenderTarget(prevTarget, prevFace, prevMip);
  renderer.autoClear = prevAutoClear;
  renderer.xr.enabled = prevXr;

  sharedBakeQuad.material = null;
  bakeMat.dispose();

  return target;
}
