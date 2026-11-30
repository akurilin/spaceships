# DRIFT — Frontier Space Flight

**[Play Live on GitHub Pages](https://akurilin.github.io/spaceships/)** · **[Jump Straight to Flight](https://akurilin.github.io/spaceships/?mode=flight&map=solar-forge&ship=wasp04)** · **[Open Ship View Arena](https://akurilin.github.io/spaceships/?mode=shipview)**

![WASP-04 flying through Solar Forge](docs/screenshots/hero-solar-forge.png)

**DRIFT** is a browser-based, third-person 6-DOF space flight experience built with [Three.js](https://threejs.org/) and [Vite](https://vite.dev/). Every spacecraft, hull panel seam, normal/roughness map, nebula skybox, planet, asteroid field, and derelict megastructure is generated procedurally in WebGL—no external 3D models or texture packs required.

Pilot three distinct frontier craft across sprawling derelict orbital sectors, or drop into the Unreal Engine–style **Ship View** test arena to inspect every ship up close with a fast ghost camera.

---

## Gallery

### Ochre Drift — Shattered Orbital Foundry
![WING-60 flying through Ochre Drift](docs/screenshots/sector-ochre-drift.png)

### Viridian Grave — Emerald Salvage Belt
![CRESCENT-77 flying through Viridian Grave](docs/screenshots/sector-viridian-grave.png)

### Ship View — Unreal-Style Model Inspection Arena
![Ship View overview showing all three ships on the prototyping grid](docs/screenshots/ship-view-arena.png)

![Close-up of WING-60 Valkyrie Interceptor in Ship View](docs/screenshots/ship-closeup-wing60.png)

---

## Features

- **Three Procedurally Built Spacecraft** — Detailed PBR hulls with clearcoat paint, normal/roughness/metalness maps, cockpit interiors, real-time self-shadowing, multi-layer volumetric thruster plumes, and world-space engine contrails.
- **Three Atmospheric Frontier Sectors** — *Ochre Drift*, *Solar Forge*, and *Viridian Grave*, each with custom shader nebulae, ringed planets, moons, 3-tier LOD asteroid fields, tumbling derelict ring gates, and dynamic directional lighting + PMREM reflections.
- **Weighted 6-DOF Space Flight** — Momentum-based pitch/yaw/roll with cosmetic turn banking, lateral strafe, persistent throttle, afterburner boost, smooth mouse-wheel camera zoom, and full mobile/touch controls.
- **Ship View Test Arena** — Neutral studio lighting, procedural 10m/1m Unreal-style prototyping grid, rotating display bays for all ships simultaneously, Studio vs. Gothic lighting toggle, and a fast spectator ghost camera with Unreal Editor–style middle-mouse panning.
- **Stateless URL Routing** — Jump directly into any mode, map, ship, setting, or exact camera pose via query parameters—ideal for sharing views or automated testing.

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
| **Touch / Mobile** | On-screen analog stick + Boost / Slow / Roll buttons |

### Ship View (Ghost Camera)

| Input | Action |
| :--- | :--- |
| **W / A / S / D** or **Arrows** | Free-fly forward, back, and strafe |
| **E / Space** · **Q / C / Ctrl** | Float up / down |
| **Left or Right Drag** (or **L**) | Free-look (or toggle pointer lock) |
| **Middle Mouse Drag** | Pan across the current view plane (Unreal Editor style) |
| **Mouse Wheel** | Smooth zoom closer / further along view axis |
| **Shift** · **Alt** | Fast sprint (`2.4x`) · Precision macro speed (`0.28x`) |
| **1 / 2 / 3** · **0** | Glide to Bay 1–3 · Overview of all ships |
| **R** · **T** | Toggle Y-axis rotation · Toggle Studio / Gothic lighting |

---

## Direct URL Parameters

Every setting can be passed directly in the URL with zero implicit state:

- `/?mode=flight&map=solar-forge&ship=wasp04` — Launch straight into flight
- `/?mode=shipview` — Open the Ship View test arena overview
- `/?mode=shipview&ship=wing60&rotate=0&rotY=2.45&engines=boost&hud=0` — Deterministic HUD-less model shot
- `/?mode=flight&map=viridian-graveyard&ship=crescent77&invertY=1&perf=1` — Launch with custom controls and performance HUD

Supported parameters: `mode` (`menu`, `flight`, `shipview`), `map` (`ochre-drift`, `solar-forge`, `viridian-graveyard`), `ship` (`wing60`, `wasp04`, `crescent77`, `all`), `invertY`, `sensitivity`, `fov`, `pad` (`auto`, `on`, `off`), `audio`, `bloom`, `grade`, `shadows`, `perf`, `hud`, `rotate`, `rotSpeed`, `rotY`, `ghostSpeed`, `lighting` (`studio`, `gothic`), `engines` (`off`, `idle`, `boost`), `cam=x,y,z`, and `look=x,y,z`.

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
