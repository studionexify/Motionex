# Modeller parity plan (reference spec: studio spec, 2026-12-05)

Goal: bring Modeller's existing families up to the reference spec, in Modeller's own design and wording.
Decided 2026-12-13: Modeller keeps only Vase, Bowl & tray, Coasters and Keychains. Pendant and Table shade are removed from its family list (the lamp code stays for Studio), so the lamp rows below (Parts tab, connector on the lamp, stands) are parked.
Decided 2026-12-05: extend existing families (no separate section); add G-code and Slicer steps to Modeller.

Legend: **Have** = present in the code · **Partial** = present with gaps · **Missing** = to build.
Where "Have" depends on Modeller's `M` gates in `studio.ts`, that is noted.

## 1. Shell

| Spec item | State | Where / gap |
|---|---|---|
| Undo / redo, every change a step | Have | `studio.ts` history |
| Project name | Have | `.mxs-name` |
| Surprise me | Have | `design.ts surprise()` |
| Reject variation ("not for me") + reject list | Missing | add reject list to `surprise()` |
| Open / download project .json | Have | `designFile` (Modeller) |
| Import STL as fixed mesh, scale / orient | Missing | Studio has mesh import in engine; not in Modeller |
| Theme toggle | Have | settings pop |
| Export STL / 3MF / OBJ / PLY / AMF / STEP | Have | Modeller export dialog (more than spec) |
| Steps Design / G-code / Slicer | Have | phase 1; hidden for coasters and keychains (flat plates, no nozzle path) |
| Family rail | Partial | Vase, Bowl & tray, Coasters, Keychains shown; Pendant + Table shade hidden in Modeller (`studio.ts:131`, `141`); Sconce, Modular, Wall panel, Floor lamp missing |
| Part chips (multi-part pieces) | Partial | `d.part` piece / stand only; no chip row with show / hide / colour / remove |
| Startup piece varies | Missing | |

## 2–3. Families and Shape tab

| Spec item | State | Gap |
|---|---|---|
| Profile editor: pen points, curve / straight per segment | Have | phase 2: `ProfilePoint.k`; All curve / All straight reset it. Freehand Draw + push brush still missing |
| Point r · h fields, + point, remove, reset, expand | Partial | check expand |
| Shift multi-select move / tilt | Missing | |
| Side outlines: vase 18, pendant 21, table 9 | Partial | phase 2: vase 20, pendant 22 (own silhouettes for the spec's names). Still missing: Open sphere, Ball, Round dome as separate presets, and the table-lamp base set (Totem, Tripod, Block, Cushion foot, Trapezoid foot: phase 4) |
| Smoothing 0–1 (0.8) | Have | |
| Top view: Round, Faceted, Square, Petal, Star, Fluted, Flower, Teeth | Have | `SECTIONS` |
| Top view: Drop | Have | phase 2, rounded tip so CAD builds it |
| Top view: Drawn (draw / pen / SVG) | Missing | |
| Sides 3–60, lobe depth 0.05–0.5 | Have | |
| Height 30–300, Max Ø 30–260 | Have | floor lamp 1000 comes with that family |
| Wall as loops × line (1–6) | Have | phase 2: 'Wall lines' row writes `wall = n × line width` |
| Open bottom | Have | |
| Closed top (vases) | Deferred | real cap: touches mesh, CAD, slicer and overhang; separate change |
| Narrow at top −0.6…0.6 | Have | |
| Twist 0–360, shape Even / S / Back and forth | Have | `twistShape` linear / s / wave |
| Widen bore at bottom 0–80 | Deferred | lamp-base socket feature: phase 4 |
| Tilt wall −0.5…0.6 | Deferred | spec gives only a range, not what it does |
| Floor thickness | Have | `floorThickness` (0.6 mm … 30 % of height) |
| Wall profile along the height | Have | beyond spec |
| Lamp length + Calculate (modular) | Missing | with Modular |

## 4. Relief tab

| Spec item | State | Gap |
|---|---|---|
| Height band start / end / transition | Have | `relief.start/end/transition` |
| Mesh-only reliefs | Have | phase 3: vase family offers every relief; outside `VASE_RELIEFS` it exports mesh formats only, STEP off with a note |
| Per-variant default count / depth | Partial | defaults exist in mm; spec gives depth as fraction 0–0.35 → map to mm |
| Vertical: Ribbed, Grooves, Fins | Have | |
| Vertical: Grid, Bark | Have | library `waffle`, `bark` |
| Rings with profile (wave / half-round / step / V) + rhythm | Partial | phase 3: half-round, stepped, V as own reliefs (Sculpted forms); no rhythm control |
| Wave rings, Serpentine ribs, Rings × ribs | Have | phase 3: `wavering`, `ringsribs`; library `serpent` |
| Waves: Wavy, Guilloche, Vertical waves | Have | |
| Bubbles, Bumps | Have | |
| Lobes, Alternating bulges | Have | phase 3, mesh only |
| Cushion, Puffed | Have | phase 3, mesh only |
| Pyramid | Have | |
| Triangle, Lattice, Cubes | Have | library `triangles`, `geolattice`, `cubes` |
| Hexagon, Voronoi | Have | `hexcells`, `voronoi` |
| Gyroid, Sunflower, Pine cone | Have | library `gyroid`, `pinecone`; Sunflower dropped: its spiral lattice exported 300 MB |
| Origami, Crumpled, Chiseled, Low poly | Have | phase 3, mesh only |
| Hammered, Sand | Have | |
| Openwork (through holes): Stepped checker, Basket, Open diamonds | Deferred | needs through-holes in vase walls (mesh, slicer, overhang); separate change |
| Add texture (image) | Have | `kind: 'image'` (Modeller allows SVG / DXF only) |
| Smooth inner wall | Have | `relief.side` |
| Thin fillets (direction, count, depth) over any relief | Deferred | second relief layer; touches `cellRows` key and CAD gate |
| Pattern library (70+ cultural patterns) | Have | beyond spec |

## 5. Parts tab (lamps)

| Spec item | State | Gap |
|---|---|---|
| Socket E27 / E14 holder, bore | Have | `fitting.ts` holders from the Lumonex catalogue |
| LED kit seat, LED tube Ø | Have | phase 4: seat kind `led`, tube Ø + clearance, round so mesh, CAD and slicer reuse `seatOf` |
| Cord type, cord slot + lock, exit trim | Partial | cord hole and M10 grip exist; slot + lock + trim are asymmetric: needs a decision (see below) |
| Fit: Collar / Bayonet / Thread / Press-fit, pins, shoulder, clearance | Partial | phase 4: exact B-rep plug + socket pair in `src/cad/fitCad.ts`, opened from Lamp fitting → Connector test piece (STEP / STL / 3MF, assembled ⇄ exploded); geometry tested for fit (`tests/cad/fit.test.ts`). On the lamp (shade on stand): Collar and Press-fit joints, shoulder angle 20–70° (support note above 45°). NOT on the lamp: bayonet and thread (pins, slots and helix are not revolved: the shade's mesh, exact CAD and slicer would all need asymmetric features), auto Ø, skirt, female/male ends, connection-to-piece styles, lock clearance. | shade-on-stand has a 3 mm spigot (`STAND_SPIGOT`). `interlock.ts` is multi-material layer interlock, not a joint: no reuse. Bayonet and thread are asymmetric |
| Bayonet test piece | Have | Connector test piece dialog: Ø 40–120, pins 2–8, projection 2–8, height 8–30, turn 10–45, clearance 0.1–0.8 |
| Feet / tripod styles | Have | `stand.ts` (14 stand types, beyond spec) |
| Pendant top bore with E27 / E14 shortcuts | Have | Lamp holder select + `Fitting.hole` override |
| Ceiling rose | Missing | |
| Inner pot / self-watering | Missing | |
| Diffuser | Missing | |
| Cage lattice deform | Missing | |
| Maker's mark (SVG) under base | Missing | |

Phase 4 audit (2026-12-06): round seat items ride `seatOf` everywhere; asymmetric ones (cord slot, bayonet lugs, thread, rose screw holes) break the revolved assumption in slicer and exact CAD, and separate printed parts (diffuser, rose, pot, test piece) need `d.part`-style plumbing. Widen bore is covered for seats by `Fitting.hole`; a bottom bore on vases is not.

## 6. Appearance

| Spec item | State | Gap |
|---|---|---|
| Colour | Have | palette + regions (beyond spec) |
| Finish Ceramic / Matte / Brass / Glass, scene light | Missing | viewport materials |
| High-res PNG render | Missing | |

## 7. Accessories (Bowl & tray / Coasters families)

| Spec item | State | Gap |
|---|---|---|
| Coasters + holder | Have | `coaster.ts` (case; add Center pin / open holder modes) |
| Plate with top relief | Partial | coaster plate = flat plate; add plate mode with Max Ø, rim |
| Single tray: floor plan, compartments, notch | Missing | |
| Multi-cup pen holder | Missing | |
| Wavy sheet soap dish | Missing | |

## 8. New families

Sconce, Modular, Wall panel, Floor lamp: **Missing** entirely.

## 9. G-code step (= Studio "Motion" step)

| Spec item | State | Gap |
|---|---|---|
| Path effects on the outer wall only | Have | Motionex motions + zones (`generator.ts`), far beyond spec |
| Lace cell effect | Have | `plugins/motionex/lace` |
| Layer height, line width, spiral / normal | Have | `SliceSettings` |
| Variable layer height | Missing | check engine `layers.ts` |
| Wall loops, bottom / top shells | Have | `innerWalls`, `baseLayers`, `topLayers` |
| Double wavy wall, infill rings | Missing | |
| Path preview, layer scrubber, simulate | Have | layer bar + `physics.ts` sim |

## 10. Slicer step (= Studio "Slice" step)

| Spec item | State | Gap |
|---|---|---|
| Printers | Partial | 4 machines + profiles from `src/profiles/printers`; spec lists 37 |
| Filaments PETG opaque / translucent / PLA | Partial | check |
| Nozzles 0.4–3.0 + recommended recipe | Partial | `nozzleLimits()` gives layer / line defaults |
| Temps, fan, speeds, first layer, Z hop, M82 / M83, start / end G-code | Have | `SliceSettings` |
| Result card: layers, time, filament, cost | Partial | no cost |
| .gcode | Have | |
| .gcode.3mf (Bambu) | Missing | |

## 11–13. Viewport, stats, warnings

| Spec item | State | Gap |
|---|---|---|
| Orbit, fit, view cube | Have | |
| Cut / section plane | Missing | |
| Bulb in view | Have | `fitting.showBulb` |
| Assembled ⇄ exploded | Missing | |
| Stats card | Have | Modeller status bar pills |
| Warnings: overhang, too tall, tip-over, thin wall, relief thins wall, too fine, layer > 0.85 nozzle, PLA near bulb | Partial | overhang, deep relief, narrow; others missing |

## Phases (each merges and works on its own)

1. **G-code + Slicer steps in Modeller**, Pendant and Table shade families shown. Reuse only.
2. Shape parity: wall loops, closed top, widen bore, tilt wall, ranges, missing outlines, Drop top view.
3. Relief parity: missing variants, rings profile / rhythm, thin fillets, openwork.
4. Parts: fits (collar / bayonet / thread / press-fit), LED seat, cord slot, diffuser, ceiling rose, mark.
5. Accessories modes; then Sconce, Modular, Wall panel, Floor lamp.
6. Appearance finishes, PNG render, section plane, exploded view, warnings engine, .gcode.3mf, printer list.
