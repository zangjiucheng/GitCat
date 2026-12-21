# Tama 3D

## Art direction and audit

The reference for the silhouette, collar, cable sweater, fringe, tail and greeting is [the original greeting](../assets/optimized/tama_hero.webp). Its eyes are closed. [Thinking](../assets/optimized/tama_thinking.webp) supplies the open eye shape and [curious](../assets/optimized/tama_curious.webp) supplies the magnifier. These are waist-up drawings. The back, skirt and boots in the small walking view are inferred.

| Area | First revision | Second revision |
| --- | --- | --- |
| Topology | One indexed GLB primitive with 24,323 vertices and 47,638 triangles. | One primitive with 26,607 vertices and 52,582 triangles. Retains the two sparse position and normal targets for elbow bend and lift. |
| Face | The lowest four chin rings receded behind the neck, leaving a flat edge. | The jaw projects forward and tapers below the cheeks. Face rings now have 72 samples each, up from 64, with additional rings below the cheeks. Only the mouth line moves with the smile. The eye design and blush are unchanged. |
| Hair and ears | Straight centre fringe, isolated diamond glints and narrow ears. | Overlapping curved tips, a temple underlayer, wider ears with tufts, a continuous crown highlight and three diffuse tones. A short-range baked occlusion pass separates overlapping locks. |
| Sweater | Separate intersecting stitches showed dark flecks at oblique angles. | Tested 60% shallower stitches and retained them in Blender. The live mesh keeps broad fabric folds and uses a line pattern attached to the resting sleeve coordinates. This removes the overlapping surfaces. |
| Accessories | The tail ended in a cylinder with a separate cap. The pendant rested against the sweater. | Interleaved cream tips, a tufted silhouette and a smaller suspended medallion with a longer loop. |
| Lighting | Warm diffuse shading and baked vertex occlusion. | Same light direction and projection. A soft distance mask follows the fringe and cheek locks in head space. It approximates a face shadow without a shadow map or eye-socket darkening. Warm brown contours use a separate inverted hull pass. |

## Third revision

Use the open eyes in Thinking for the front comparison and the closed eyes in the greeting for the smile. Align the midpoint between the eyes, remove the model’s 2.3° roll and scale the hair at the eye line to 236 pixels. This excludes the outside flicks, ears and cowlick. The table uses approximate manual image measurements, with about 2–4 pixels of uncertainty. The jaw samples are horizontal spans at fixed distances below the aligned eye line.

| Landmark | Drawing | Second | Third |
| --- | ---: | ---: | ---: |
| Height from crown to chin | 227 | 218 | 227 |
| Face visible at eye level | 138 | 132 | 139 |
| Eye width × height | 43 × 31 | 42 × 27 | 45 × 31 |
| Eye centres | 78 | 75 | 79 |
| Eye line to chin | 83 | 87 | 83 |
| Mouth to chin | 34 | 39 | 34 |
| Jaw at +60 | 92 | 112 | 96 |
| Jaw at +75 | 38 | 66 | 40 |
| Side hair at +55 | 266 | 255 | 269 |
| Shoulder span / head width | 112% | 111% | 109% |

A 12% shorter lower face and 10% narrower shoulders made the chin too short and the sleeves merge into the body. Keep most of the height, taper the last rings and narrow the waist instead. The iris patches keep their shape during blinks. The moving lashes define a clipping boundary. The left hand uses the existing raised grip with an independent index finger correction for Thinking. The drawing has the tail on the other side in that pose.

The app uses custom WebGL 2 shaders. Blender converts sRGB paint to linear vertex colours and bakes short-range occlusion. The app encodes those colours into sRGB once, then evaluates the illustrated ramps in display space. No image textures, exposure adjustment, tone mapping or post-processing run in the app. The hair highlights are tapered strokes in rest coordinates. The face uses flattened shading normals and a distance mask under the fringe. Knit lines follow the rest pose and vary between columns. The still WebP uses Cycles, AgX and studio lights, so its colours, eyes, highlights and knit pattern differ from the real-time version.

The mesh has 28,693 vertices, 56,722 triangles and two sparse position and normal targets on 2,524 vertices. Facial features remain independent surfaces animated by the shader. There are no bones or facial shape keys. A general GLB viewer shows the neutral mesh without the live materials.

### Limits and source work

Only front drawings exist. The side view still shows separate eye layers, overlapping locks and a rounded tail, and the back and lower body are inferred. For a closer profile, use a drawn turnaround to rebuild Cheeks, Sclera and Eyeliner with fitted lid loops and blink keys. Sculpt a continuous Hair cap beneath the Layer, Fringe and Ringlet meshes and paint individual lock masks in UV space for finer variation. For an exact cheek gesture, rebuild Palm, Finger and Thumb with knuckle loops and a separate hand pose. Preserve Lift and Elbow vertex order or rebuild their sparse deltas after retopology. The sweater would benefit from a hand-drawn knit atlas across Sweater and Sleeve with an explicit underarm seam.

## Fourth revision

The comparison baseline includes the hand correction. The left hand curls around the shaft using a sparse `Grip` target on 350 vertices. The prop follows three palm positions in `gripSockets` through the same lift, elbow and gait transforms as the fingers. The original `Lift` and `Elbow` targets each affect 2,524 vertices. The geometry pass after this correction keeps the live renderer, material rules, lighting and camera unchanged.

- The face uses denser cross sections through the brow, nose, lips and chin. Shallow curved eye surfaces and lashes follow the cheek. The fringe follows the brow and the temple locks pull away from the jaw.
- Layered curves around the crown and nape vary in depth, length and curl. The ears taper from recessed roots and have a concave inner surface.
- The neck flares under the jaw. The sweater follows 15 ribcage, waist and hip sections with independent front and back depths. Additional fabric ease bridges the waist. A shallow tension arc gives way to vertical folds above the ribbed hem. This is a single garment surface with an implicit body, without cloth simulation or a hidden torso mesh.
- The curved tail leaves the rear pelvis and clears the hair in profile. At oblique angles the tail can project over the shoulder. Sampled triangle tests excluded the attachment and found no contact with the sweater, sleeves, hands or hair. These samples do not cover every possible pose.

The exported primitive has 34,935 vertices and 69,126 triangles. For a continuous profile at close range, obtain side and rear drawings and retopologize Cheeks and Neck in Blender with connected jaw loops. Recess Sclera and connect Eyeliner to lid loops with corrective blink keys. Fit Layer, Cascade and Nape to scalp guides and add corrective shapes for shoulder contact during head turns. Join Sweater and Sleeve at the armhole and add a shoulder lift corrective. The current separate surfaces can overlap at the jaw, hair and shoulder. Rebuild the three sparse targets and palm positions if vertex order changes.

### Local inspection

After each export, run `node design/tama/inspector.mjs v4` from the repository root. To compare against an earlier export, run the same command with `v3` while the earlier GLB and its matching `parts.json` are still present. The script copies each pair to `output/tama-3d/preview/iv/`. Regenerate the inspector after adding comparison sheets to refresh its links. The range table, diagnostic shader overrides and viewer stay outside the application build.

Serve `output/tama-3d/preview` locally with `python3 -m http.server 4178 --bind 127.0.0.1 --directory output/tama-3d/preview`. Open `/iv/?v=both&a=90&part=sweater&m=1` for matched clay profiles or `/iv/?v=v4&a=45&part=hair` for the shaded head. The garment preset includes sleeves. Toggle the hands and sleeves off to inspect the torso alone. Each preset fixes its orthographic scale across angles and versions. Clay and silhouette modes suppress outlines and fabric linework. For a PNG sheet, `await window.sheet("torso", "v4", 1, 300, [0,45,60,90])` returns base64 data. Use mode 0 for live shading and 2 for silhouettes.

## Rebuild and verify

Run `blender --background --python design/tama/model.py` with Blender 4.5 or use Python 3.11 with `bpy==4.5.3`. This generates an editable scene and PNG in `output/tama-3d/` and replaces the GLB and WebP in `src/tama/`. Pass `--mesh-only` to the Python script for a quick GLB export during fitting. Run the full generator again to refresh the Blender scene and fallback. The app build uses the bundled files directly.

The renderer reads a 20-byte vertex stride with float positions, quantized normals and linear vertex colours. Byte 15 stores the joint in the low nibble and material mask in the high nibble. The opaque sleeve material uses vertex alpha for the coordinate along the sleeve. Keep the exporter and renderer synchronized. Sparse targets are expanded once on load.

A new pose uses two indexed draws against the same buffers. The colour pass draws the whole mesh. The front-face-culled outline pass uses the first `outlineCount` indices (161,088 in revision four), skipping facial marks, stitches and lens details. Its offset is measured in pixels on the 390 × 500 surface. The two portraits share cached breath samples at the default angle. Background windows pause ambient timers. Reduced motion disables automatic visits, breathing, blinking and interpolation.

For a matched comparison, capture 390 × 500 portraits at 0°, 36°, 90° and the default −8°. Keep the 4.92-unit orthographic height and centre at 2.25. Compare idle, wave and closed-eye smile at −8° and Thinking at 0°. Repeat with the hull pass disabled and then with neutral grey diffuse shading, no outlines and no fabric pattern. At 1280 × 720, inspect the 78 × 100 corner portrait and the 190 × 244 detail view. Run `pnpm exec playwright test e2e/tama-model.spec.ts` to exercise draw counts, state changes, gallery controls, graph visits and fallbacks.
