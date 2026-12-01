// Main menu controller: a two-screen game menu over a static starfield backdrop.
//
//   ┌ root ───────────┐   Play     ┌ preflight ─────────────────┐
//   │ DRIFT           │ ────────▶  │ DRIFT                      │
//   │ ─ Play          │            │ Sector   ‹ Aurelia Orbit › │
//   │   Settings      │ ◀────────  │ Ship     ‹ WING-60 ›       │
//   │   Developer     │  Esc/Back  │ [ Launch ]  Back           │
//   └─────────────────┘            └────────────────────────────┘
//
// Keyboard: ↑/↓ move the selection, ←/→ cycle a selector row, Enter activates, Esc goes back.
// Hovering an item selects it (focus follows the mouse) so mouse and keyboard share one highlight.

const SCREEN_ROOT = 'root';
const SCREEN_PREFLIGHT = 'preflight';

const STEP_PREV = -1;
const STEP_NEXT = 1;

// Starfield density/appearance; seeded so the sky doesn't reshuffle on every resize
const STARS_PER_MEGAPIXEL = 240;
const STAR_SEED = 1337;
const BRIGHT_STAR_CHANCE = 0.035;

const SHIP_STATS = [
  ['speed', 'Speed'],
  ['agility', 'Agility'],
  ['stability', 'Stability']
];

// Small deterministic PRNG (mulberry32) for the starfield
function seededRandom(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function createMainMenu({
  root,
  maps,
  ships,
  getState,
  onSelectMap,
  onSelectShip,
  onLaunch,
  onSettings,
  onDeveloper,
  isBlocked = () => false
}) {
  const screens = {
    [SCREEN_ROOT]: root.querySelector('[data-screen="root"]'),
    [SCREEN_PREFLIGHT]: root.querySelector('[data-screen="preflight"]')
  };
  const starsCanvas = root.querySelector('.menu-stars');
  const mapNameEl = root.querySelector('#menu-map-name');
  const mapPipsEl = root.querySelector('#menu-map-pips');
  const shipNameEl = root.querySelector('#menu-ship-name');
  const shipClassEl = root.querySelector('#menu-ship-class');
  const shipPipsEl = root.querySelector('#menu-ship-pips');
  const shipStatsEl = root.querySelector('#menu-ship-stats');

  let activeScreen = SCREEN_ROOT;

  // ---------- Rendering ----------
  function renderPips(el, count, activeIdx) {
    if (el.childElementCount !== count) {
      el.innerHTML = '<i></i>'.repeat(count);
    }
    [...el.children].forEach((pip, idx) => pip.classList.toggle('on', idx === activeIdx));
  }

  function render() {
    const { mapIndex, shipId } = getState();
    const map = maps[mapIndex];
    const shipIdx = Math.max(
      0,
      ships.findIndex((s) => s.id === shipId)
    );
    const ship = ships[shipIdx];

    // Raw (undesaturated) sector colour drives the planet rim + selection markers
    root.style.setProperty('--sector-color', map.accent);

    mapNameEl.textContent = map.name;
    renderPips(mapPipsEl, maps.length, mapIndex);

    shipNameEl.textContent = ship.callsign;
    shipClassEl.textContent = ship.name;
    renderPips(shipPipsEl, ships.length, shipIdx);

    shipStatsEl.innerHTML = SHIP_STATS.map(
      ([key, label]) => `
        <div class="ship-stat">
          <span>${label}</span>
          <div class="ship-stat-bar"><div style="width:${ship.stats[key]}%"></div></div>
        </div>`
    ).join('');
  }

  // Replays a short slide on the value so cycling feels physical (direction-aware)
  function animateValue(el, step) {
    el.classList.remove('slide-next', 'slide-prev');
    void el.offsetWidth; // restart the CSS animation
    el.classList.add(step > 0 ? 'slide-next' : 'slide-prev');
  }

  function stepSelector(kind, step) {
    const { mapIndex, shipId } = getState();
    if (kind === 'map') {
      onSelectMap((mapIndex + step + maps.length) % maps.length);
      animateValue(mapNameEl, step);
    } else {
      const idx = ships.findIndex((s) => s.id === shipId);
      onSelectShip(ships[(idx + step + ships.length) % ships.length].id);
      animateValue(shipNameEl, step);
    }
    render();
  }

  // ---------- Screens & focus ----------
  function items() {
    return [...screens[activeScreen].querySelectorAll('.menu-item')];
  }

  // Selection is a class rather than :focus so it stays visible even while the window is unfocused
  function markSelected(el) {
    root.querySelectorAll('.menu-item.is-selected').forEach((item) => {
      if (item !== el) item.classList.remove('is-selected');
    });
    el?.classList.add('is-selected');
  }

  function focusItem(el) {
    if (!el) return;
    markSelected(el);
    el.focus({ preventScroll: true });
  }

  function setScreen(name, focusSelector) {
    activeScreen = name;
    for (const [key, el] of Object.entries(screens)) {
      el.classList.toggle('is-active', key === name);
    }
    focusItem(focusSelector ? screens[name].querySelector(focusSelector) : items()[0]);
  }

  function moveSelection(delta) {
    const list = items();
    const idx = list.findIndex((el) => el.classList.contains('is-selected'));
    const next = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
    focusItem(list[next]);
  }

  // ---------- Actions ----------
  const actions = {
    play: () => setScreen(SCREEN_PREFLIGHT, '[data-action="launch"]'),
    settings: () => onSettings(),
    developer: () => onDeveloper(),
    launch: () => onLaunch(),
    back: () => setScreen(SCREEN_ROOT, '[data-action="play"]')
  };

  root.addEventListener('click', (e) => {
    const arrow = e.target.closest('[data-step]');
    if (arrow) {
      const selector = arrow.closest('[data-selector]');
      stepSelector(selector.dataset.selector, Number(arrow.dataset.step));
      focusItem(selector);
      return;
    }
    const value = e.target.closest('.selector-value');
    if (value) {
      const selector = value.closest('[data-selector]');
      stepSelector(selector.dataset.selector, STEP_NEXT);
      focusItem(selector);
      return;
    }
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) actions[actionEl.dataset.action]?.();
  });

  // Focus follows the mouse so there is only ever one highlighted item
  root.addEventListener('mouseover', (e) => {
    const item = e.target.closest('.menu-item');
    if (item && !item.classList.contains('is-selected') && screens[activeScreen].contains(item)) {
      focusItem(item);
    }
  });

  // Keep the highlight in sync when focus moves by Tab
  root.addEventListener('focusin', (e) => {
    const item = e.target.closest('.menu-item');
    if (item) markSelected(item);
  });

  window.addEventListener('keydown', (e) => {
    if (root.classList.contains('hidden') || isBlocked()) return;

    // Act on the highlighted item even if real focus was lost (e.g. clicking empty space)
    const focused = root.querySelector('.menu-item.is-selected') || document.activeElement;
    const selector = focused?.closest?.('[data-selector]');
    const inActionRow = focused?.closest?.('.menu-actions');

    switch (e.code) {
      case 'ArrowDown':
        moveSelection(STEP_NEXT);
        break;
      case 'ArrowUp':
        moveSelection(STEP_PREV);
        break;
      case 'ArrowLeft':
      case 'ArrowRight': {
        const step = e.code === 'ArrowLeft' ? STEP_PREV : STEP_NEXT;
        if (selector) stepSelector(selector.dataset.selector, step);
        else if (inActionRow) moveSelection(step);
        else return;
        break;
      }
      case 'Enter':
        if (selector) {
          stepSelector(selector.dataset.selector, STEP_NEXT);
        } else if (focused !== document.activeElement && focused?.dataset.action) {
          // Real focus was lost, so the browser won't fire its native Enter→click
          actions[focused.dataset.action]?.();
        } else {
          return;
        }
        break;
      case 'Escape':
        if (activeScreen !== SCREEN_PREFLIGHT) return;
        actions.back();
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  // ---------- Starfield ----------
  function drawStars() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    starsCanvas.width = Math.round(w * dpr);
    starsCanvas.height = Math.round(h * dpr);
    const ctx = starsCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const rand = seededRandom(STAR_SEED);
    const count = Math.round(((w * h) / 1e6) * STARS_PER_MEGAPIXEL);
    for (let i = 0; i < count; i++) {
      const x = rand() * w;
      const y = rand() * h;
      const bright = rand() < BRIGHT_STAR_CHANCE;
      const r = bright ? 0.9 + rand() * 0.6 : 0.25 + rand() * 0.6;
      const a = bright ? 0.75 + rand() * 0.25 : 0.15 + rand() * 0.45;
      // Slight warm/cool variation so the field doesn't read as flat white noise
      const warm = rand();
      ctx.fillStyle = `rgba(${215 + warm * 40}, ${215 + warm * 15}, ${255 - warm * 30}, ${a})`;
      if (bright) {
        ctx.shadowColor = 'rgba(220, 225, 255, 0.8)';
        ctx.shadowBlur = 6;
      } else {
        ctx.shadowBlur = 0;
      }
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  let resizeQueued = false;
  window.addEventListener('resize', () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => {
      resizeQueued = false;
      drawStars();
    });
  });

  drawStars();
  render();

  return {
    render,
    // Called whenever the menu is (re)entered: always land on the root screen with Play selected
    show() {
      render();
      setScreen(SCREEN_ROOT);
    }
  };
}
