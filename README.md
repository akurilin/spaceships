# DRIFT — Frontier Space Flight

**[Play Live on GitHub Pages](https://akurilin.github.io/spaceships/)** · **[Jump Straight to Flight](https://akurilin.github.io/spaceships/?mode=flight&map=aurelia-orbit&ship=wing60)** · **[Fly Ember Veil](https://akurilin.github.io/spaceships/?mode=flight&map=ember-veil&ship=wing60)** · **[Open Ship View](https://akurilin.github.io/spaceships/?mode=shipview)** · **[Planets & Black Hole](https://akurilin.github.io/spaceships/?mode=dev&view=planets)** · **[Volumetric Clouds](https://akurilin.github.io/spaceships/?mode=dev&view=nebulae)**

![WING-60 approaching the sunlit volumetric cloud ridge and hidden raider outpost of The Ember Shroud](docs/screenshots/hero-ember-shroud.png)

**DRIFT** is a browser-based, third-person 6-DOF space flight experience built with [Three.js](https://threejs.org/) and [Vite](https://vite.dev/). Every spacecraft, hull panel seam, normal/roughness map, raymarched volumetric cloud bank, nebula skybox, seamless 3D planet and moon, gravitational-lensing black hole, asteroid field, gothic-industrial debris model, and derelict megastructure is generated procedurally in WebGL—no external 3D models or texture packs required.

Pilot three distinct frontier craft across five sprawling orbital sectors with multi-site beacon warp jumps, or open the **Developer** menu and **3D Level Editor** to inspect ships, debris & megastructures, celestial shaders, asteroid LODs, and volumetric nebulae.

---

## Gallery

### The Ember Shroud — Beneath Thalassa's Rings
![WING-60 sweeping past backlit storm clouds and the hidden raider outpost beneath Thalassa's massive turbulent rings](docs/screenshots/sector-thalassa-rings.png)

### Ember Veil — Sunset Cloudflight Nebula
![WING-60 banking over backlit raymarched sunset cloud canyons toward a distant transit ring](docs/screenshots/sector-ember-veil.png)

### Aurelia Orbit — Relay Helios-4 & Vespera Ambush Wake
![WING-60 skimming the sunlit Rayleigh exosphere of Aurelia Prime past the shattered Relay Helios-4 wreckage](docs/screenshots/sector-aurelia-orbit.png)

![WASP-04 threading the shadowed asteroid canyon and Re-Aligned Slingshot Ring above Vespera's terminator](docs/screenshots/sector-vespera-canyon.png)

### Solar Forge — Eclipsed Red Corona
![WASP-04 cutting past Pyreia's glowing dust rings and scorched monoliths toward an eclipsed crimson star](docs/screenshots/hero-solar-forge.png)

### Ochre Drift — Shattered Orbital Foundry
![WING-60 banking through nested gothic ring gates toward Ochre Drift's sunlit amber giant](docs/screenshots/sector-ochre-drift.png)

### Viridian Grave — Emerald Salvage Belt
![CRESCENT-77 gliding through jade nebula mist past sunlit cathedral-hull ribs and a ringed emerald giant](docs/screenshots/sector-viridian-grave.png)

### Celestial Shaders & Volumetric Nebulae
![Camera-facing gravitational-lensing Black Hole and procedural Jupiter turbulent-band shader](docs/screenshots/dev-black-hole.png)

![Ridged-FBM emissive volumetric nebula filaments swirling around an embedded star](docs/screenshots/dev-emissive-nebula.png)

![Planets & Moons visualizer showing all 11 procedural celestial bodies including Thalassa, Jupiter Shader, and Black Hole](docs/screenshots/dev-planets-moons.png)

### 3D Site Level Editor & Developer Visualizers
![Standalone Unreal-style 3D Site Level Editor with transform gizmos, asset palette, and live 3D peek](docs/screenshots/dev-level-editor.png)

![Ship View overview showing all three ships boosting on the prototyping grid](docs/screenshots/ship-view-arena.png)

![Close-up of WING-60 Valkyrie Interceptor in Ship View](docs/screenshots/ship-closeup-wing60.png)

![In-Game Objects & Debris visualizer showing all 20 gothic debris models and 2 megastructures](docs/screenshots/dev-objects-debris.png)

![Asteroids & LOD visualizer showing 3 procedural variants across LOD0–LOD2 and 4 sector mineral palettes](docs/screenshots/dev-asteroids-lod.png)

---

## Features

- **Three Procedurally Built Spacecraft** — Detailed PBR hulls with clearcoat paint, normal/roughness/metalness maps, cockpit interiors, real-time self-shadowing, multi-layer volumetric thruster plumes, directional shield impacts, and world-space engine contrails.
- **Five Atmospheric Frontier Sectors** — *Aurelia Orbit* (3-beat multi-site vertical slice spanning colossal atmospheric planet Aurelia Prime, Vespera's terminator canyon, and The Ember Shroud beneath Thalassa's rings), *Ember Veil* (raymarched sunset cloudflight nebula), *Ochre Drift*, *Solar Forge*, and *Viridian Grave*, featuring raymarched volumetric clouds, seamless 3D cubemap-baked & turbulent gas-giant planets, 3-tier LOD asteroid fields with BVH collision, **20 gothic-industrial debris models**, tumbling derelict ring gates, colossal spinal hulks, and dynamic directional lighting + PMREM reflections.
- **Weighted 6-DOF Space Flight & Beacon Warp** — Momentum-based pitch/yaw/roll with cosmetic turn banking, lateral strafe, persistent throttle, afterburner boost, `Alt/Option` free-look camera orbit, `F`-key autopilot warp jumps between orbital sites, planetary collision avoidance autopilot, and full mobile/touch landscape controls.
- **3D Level Editor & Developer Visualizers** — Built-in Unreal Engine–style 3D site level editor with transform gizmos, asset palette, and live 3D peek, plus five inspection arenas (**Ship View**, **In-Game Objects & Debris**, **Planets & Moons + Black Hole**, **Asteroids & LODs**, and **Volumetric Nebulae**).
- **Stateless URL Routing** — Jump directly into any mode, site, visualizer, editor, map, ship, setting, or exact camera pose via query parameters—ideal for sharing views or automated testing.

---

## The Fleet

| Callsign | Class | Profile |
| :--- | :--- | :--- |
| **WING-60** | *Valkyrie Interceptor* | Balanced swept-wing striker with quad outboard booster nacelles and solar-gold drive. |
| **WASP-04** | *Hazard Lance* | High-velocity striped needle scout with forward sensor spear and cyan ion thrust. |
| **CRESCENT-77** | *Scythe Recon* | High-agility asymmetric crescent explorer with exposed turbine rings and plasma beam. |

---

## Controls

### Flight Mode

| Input | Action |
| :--- | :--- |
| **Click viewport + Mouse** | Virtual-stick steering (press `Esc` to release) |
| **Arrow Keys** | Pitch & yaw steering |
| **W / S** | Throttle up / down (persistent lever) |
| **X** | All stop (cut throttle) |
| **A / D** | Lateral strafe |
| **Q / E** | Roll counter-clockwise / clockwise |
| **Mouse Wheel** | Zoom chase camera closer / further from ship |
| **Touch / Mobile** | Landscape only. On-screen analog stick + Slow / Boost / Warp (hold) + hold Roll Left / Roll Right; top-right pause button opens the menu |

### Developer Visualizers (Ghost Camera)

| Input | Action |
| :--- | :--- |
| **Click viewport + Mouse** | Free-look pointer lock (press `Esc` to release) |
| **W / A / S / D** or **Arrows** | Free-fly forward, back, and strafe |
| **E / Space** · **Q / C / Ctrl** | Float up / down |
| **Middle Mouse Drag** (unlocked) | Pan across the current view plane (Unreal Editor style) |
| **Mouse Wheel** | Smooth zoom closer / further along view axis |
| **Shift** · **Alt** | Fast sprint (`2.4x`) · Precision macro speed (`0.28x`) |
| **- / =** | Decrease / increase base fly speed |
| **0** · **1–8** · **[ / ]** | Overview · Quick-focus preset · Step previous / next asset |
| **R** · **T** · **F** | Toggle Y-axis spin · Toggle Studio / Gothic lighting · Toggle Wireframe |

---

## Direct URL Parameters

Every setting can be passed directly in the URL with zero implicit state:

- `/?mode=flight&map=aurelia-orbit&ship=wing60` — Launch straight into low-orbit flight
- `/?mode=flight&map=aurelia-orbit&site=shroud-outpost` — Jump straight to The Ember Shroud beneath Thalassa's rings
- `/?mode=flight&map=ember-veil&ship=wing60` — Fly across Ember Veil's backlit sunset cloud canyons
- `/?mode=flight&map=aurelia-orbit&site=helios-4-wreck&editor=1` — Open the 3D Site Level Editor directly on Relay Helios-4
- `/?mode=shipview` — Open the Ship View test arena overview
- `/?mode=dev&view=objects` — Open the In-Game Objects & Debris visualizer (20 debris + 2 megastructures)
- `/?mode=dev&view=planets` — Open the Planets & Moons visualizer (all 11 procedural bodies including Thalassa, Jupiter Shader & Black Hole)
- `/?mode=dev&view=nebulae` — Open the Volumetric Clouds & Nebulae test arena
- `/?mode=dev&view=asteroids` — Open the Asteroids & LODs visualizer
- `/?mode=shipview&ship=wing60&rotate=0&rotY=2.45&engines=boost&hud=0` — Deterministic HUD-less model shot

Supported parameters: `mode` (`menu`, `flight`, `shipview`, `dev`, `objects`, `planets`, `asteroids`, `nebulae`), `view` (`ships`, `objects`, `planets`, `asteroids`, `nebulae`), `map` (`aurelia-orbit`, `ochre-drift`, `solar-forge`, `viridian-graveyard`, `ember-veil`), `site`, `editor`, `ship` (`wing60`, `wasp04`, `crescent77`, `all`), `invertY`, `sensitivity`, `fov`, `warp`, `pad` (`auto`, `on`, `off`), `audio`, `bloom`, `grade`, `shadows`, `perf`, `hud`, `merge`, `bake`, `rotate`, `rotSpeed`, `rotY`, `ghostSpeed`, `lighting` (`studio`, `gothic`), `engines` (`off`, `idle`, `boost`), `cam=x,y,z`, and `look=x,y,z`.

---

## Running Locally

```bash
npm install
npm run dev
```

To create a production build in `dist/`:

```bash
npm run build
npm run preview
```
