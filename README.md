# DRIFT — Frontier Space Flight

**[Play Live on GitHub Pages](https://akurilin.github.io/spaceships/)** · **[Jump Straight to Flight](https://akurilin.github.io/spaceships/?mode=flight&map=aurelia-orbit&ship=wing60)** · **[Open Ship View](https://akurilin.github.io/spaceships/?mode=shipview)** · **[Objects & Debris](https://akurilin.github.io/spaceships/?mode=dev&view=objects)** · **[Planets & Moons](https://akurilin.github.io/spaceships/?mode=dev&view=planets)**

![WASP-04 flying through Solar Forge](docs/screenshots/hero-solar-forge.png)

**DRIFT** is a browser-based, third-person 6-DOF space flight experience built with [Three.js](https://threejs.org/) and [Vite](https://vite.dev/). Every spacecraft, hull panel seam, normal/roughness map, nebula skybox, seamless 3D planet and moon, asteroid field, gothic-industrial debris model, and derelict megastructure is generated procedurally in WebGL—no external 3D models or texture packs required.

Pilot three distinct frontier craft across four sprawling orbital sectors, or open the **Developer** menu to fly freely through Unreal Engine–style inspection arenas for ships, in-game debris & megastructures, planets & moons, and asteroid LODs.

---

## Gallery

### Aurelia Orbit — Colossal Low-Orbit Rim
![WING-60 skimming the sunlit exosphere of Aurelia Prime](docs/screenshots/sector-aurelia-orbit.png)

### Ochre Drift — Shattered Orbital Foundry
![WING-60 flying through Ochre Drift](docs/screenshots/sector-ochre-drift.png)

### Viridian Grave — Emerald Salvage Belt
![CRESCENT-77 flying through Viridian Grave](docs/screenshots/sector-viridian-grave.png)

### Ship View — Unreal-Style Spacecraft Inspection Arena
![Ship View overview showing all three ships on the prototyping grid](docs/screenshots/ship-view-arena.png)

![Close-up of WING-60 Valkyrie Interceptor in Ship View](docs/screenshots/ship-closeup-wing60.png)

### Developer Visualizers — Objects, Planets & Asteroids
![In-Game Objects & Debris visualizer showing all 20 gothic debris models and 2 megastructures](docs/screenshots/dev-objects-debris.png)

![Planets & Moons visualizer showing all 8 seamless 3D celestial bodies](docs/screenshots/dev-planets-moons.png)

![Asteroids & LOD visualizer showing 3 procedural variants across LOD0–LOD2 and 4 sector mineral palettes](docs/screenshots/dev-asteroids-lod.png)

---

## Features

- **Three Procedurally Built Spacecraft** — Detailed PBR hulls with clearcoat paint, normal/roughness/metalness maps, cockpit interiors, real-time self-shadowing, multi-layer volumetric thruster plumes, directional shield impacts, and world-space engine contrails.
- **Four Atmospheric Frontier Sectors** — *Aurelia Orbit* (colossal world-space atmospheric planet), *Ochre Drift*, *Solar Forge*, and *Viridian Grave*, each with custom shader nebulae, seamless 3D cubemap-baked planets and cratered moons, 3-tier LOD asteroid fields with BVH collision, **20 gothic-industrial debris models**, tumbling derelict ring gates, colossal spinal hulks, and dynamic directional lighting + PMREM reflections.
- **Weighted 6-DOF Space Flight** — Momentum-based pitch/yaw/roll with cosmetic turn banking, lateral strafe, persistent throttle, afterburner boost, smooth mouse-wheel camera zoom, and full mobile/touch controls.
- **Developer Menu & Object Visualizers** — Open-development hub accessible from the main menu and in-flight HUD with four Unreal Engine–style test arenas (**Ship View**, **In-Game Objects & Debris**, **Planets & Moons**, and **Asteroids & LODs**), wireframe toggles, Studio vs. Gothic lighting, quick-jump presets, and click-to-capture ghost camera free-look.
- **Stateless URL Routing** — Jump directly into any mode, visualizer, map, ship, setting, or exact camera pose via query parameters—ideal for sharing views or automated testing.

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
- `/?mode=shipview` — Open the Ship View test arena overview
- `/?mode=dev&view=objects` — Open the In-Game Objects & Debris visualizer (20 debris + 2 megastructures)
- `/?mode=dev&view=planets` — Open the Planets & Moons visualizer (all 8 seamless 3D celestial bodies)
- `/?mode=dev&view=asteroids` — Open the Asteroids & LODs visualizer
- `/?mode=shipview&ship=wing60&rotate=0&rotY=2.45&engines=boost&hud=0` — Deterministic HUD-less model shot

Supported parameters: `mode` (`menu`, `flight`, `shipview`, `dev`, `objects`, `planets`, `asteroids`), `view` (`ships`, `objects`, `planets`, `asteroids`), `map` (`aurelia-orbit`, `ochre-drift`, `solar-forge`, `viridian-graveyard`), `ship` (`wing60`, `wasp04`, `crescent77`, `all`), `invertY`, `sensitivity`, `fov`, `pad` (`auto`, `on`, `off`), `audio`, `bloom`, `grade`, `shadows`, `perf`, `hud`, `merge`, `bake`, `rotate`, `rotSpeed`, `rotY`, `ghostSpeed`, `lighting` (`studio`, `gothic`), `engines` (`off`, `idle`, `boost`), `cam=x,y,z`, and `look=x,y,z`.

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
