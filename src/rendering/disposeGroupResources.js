// Use on procedural groups that own their assets. Sibling meshes can share
// geometry, materials, and textures, so release each resource once per group.
export function disposeGroupResources(group) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();

  group.traverse(({ geometry, material }) => {
    if (geometry) geometries.add(geometry);
    if (Array.isArray(material)) {
      for (const entry of material) materials.add(entry);
    } else if (material) {
      materials.add(material);
    }
  });

  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value?.isTexture) textures.add(value);
    }
    // Planet surfaces bind their map through a shader uniform.
    for (const { value } of Object.values(material.uniforms ?? {})) {
      if (value?.isTexture) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) texture.dispose();
  for (const geometry of geometries) geometry.dispose();
}
