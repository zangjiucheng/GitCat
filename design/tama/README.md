# Tama figurine

The model follows the greeting portrait in `design/assets/optimized/tama_hero.webp`. The sweater, boots and base complete the figure below the crop.

Run `blender --background --python design/tama/model.py` with Blender 4.5 or run the script in Python 3.11 with `bpy==4.5.3`. The app build needs neither. The script creates an editable scene and PNG preview in `output/tama-3d/` and updates the two bundled assets in `src/tama/`.

The WebGL renderer reads only this GLB layout. It uses one indexed glTF primitive with a 20-byte stride, float positions, quantized normals and linear vertex colors with baked ambient occlusion. The WebP is a still render for small icons and the no-WebGL fallback. Run `pnpm exec playwright test e2e/tama-model.spec.ts` to check the renderer and skin switching.
