import './pauseMenu.css';

/**
 * Minimal PC Escape Pause Menu for flight mode.
 * Houses the actions previously shown in the top button bar on desktop,
 * keeping the active flight viewport completely uncluttered.
 */
export function createPauseMenu({
  onResume,
  onNextSector,
  onToggleInvert,
  onToggleAudio,
  onToggleLabels,
  onToggleHud,
  onOpenEditor,
  onOpenSettings,
  onOpenDeveloper,
  onReturnMenu
}) {
  const backdropEl = document.createElement('div');
  backdropEl.className = 'pm-backdrop';
  backdropEl.setAttribute('role', 'dialog');
  backdropEl.setAttribute('aria-modal', 'true');
  backdropEl.setAttribute('aria-label', 'Flight Menu');
  backdropEl.innerHTML = `
    <div class="pm-panel">
      <div class="pm-head">
        <span class="pm-eyebrow">WING-60 // AURELIA ORBIT</span>
        <h2 class="pm-title">PAUSED</h2>
      </div>

      <nav class="pm-nav">
        <button class="pm-item is-primary" type="button" data-pm="resume">
          <span>Resume</span>
          <span class="pm-item-meta">ESC</span>
        </button>
        <button class="pm-item" type="button" data-pm="sector">
          <span>Sector</span>
          <span class="pm-item-meta"><span class="sector-dot" data-pm-dot></span><span data-pm-sector>Aurelia Orbit</span></span>
        </button>
        <button class="pm-item" type="button" data-pm="invert">
          <span>Pitch</span>
          <span class="pm-item-meta" data-pm-invert>Normal</span>
        </button>
        <button class="pm-item" type="button" data-pm="audio">
          <span>Audio</span>
          <span class="pm-item-meta" data-pm-audio>Off</span>
        </button>
        <button class="pm-item" type="button" data-pm="labels">
          <span>Object Info</span>
          <span class="pm-item-meta" data-pm-labels>On · I</span>
        </button>
        <button class="pm-item" type="button" data-pm="hud">
          <span>HUD Overlay</span>
          <span class="pm-item-meta" data-pm-hud>On · U</span>
        </button>
        <div class="pm-divider"></div>
        <button class="pm-item" type="button" data-pm="editor">
          <span>2D Level Editor</span>
          <span class="pm-item-meta">M</span>
        </button>
        <button class="pm-item" type="button" data-pm="settings"><span>Settings</span></button>
        <button class="pm-item" type="button" data-pm="developer"><span>Developer</span></button>
        <button class="pm-item is-danger" type="button" data-pm="menu"><span>Main Menu</span></button>
      </nav>

      <div class="pm-controls" aria-label="Controls">
        <span><kbd>W/S</kbd>Boost / Brake</span>
        <span><kbd>X</kbd>All Stop</span>
        <span><kbd>Q/E</kbd>Roll</span>
        <span><kbd>F</kbd>Interact / Warp</span>
        <span><kbd>TAB</kbd>Cycle Beacon</span>
        <span><kbd>ALT</kbd>Free Look</span>
        <span><kbd>M</kbd>Level Editor</span>
        <span><kbd>I</kbd>Toggle Info</span>
        <span><kbd>U</kbd>Screenshot Mode</span>
        <span><kbd>P</kbd>Freeze Frame</span>
      </div>
    </div>
  `;
  document.body.appendChild(backdropEl);

  const eyebrowEl = backdropEl.querySelector('.pm-eyebrow');
  const dotEl = backdropEl.querySelector('[data-pm-dot]');
  const sectorEl = backdropEl.querySelector('[data-pm-sector]');
  const invertEl = backdropEl.querySelector('[data-pm-invert]');
  const audioEl = backdropEl.querySelector('[data-pm-audio]');
  const labelsEl = backdropEl.querySelector('[data-pm-labels]');
  const hudEl = backdropEl.querySelector('[data-pm-hud]');

  let open = false;

  const actions = {
    resume: () => {
      close();
      onResume?.();
    },
    sector: () => onNextSector?.(),
    invert: () => onToggleInvert?.(),
    audio: () => onToggleAudio?.(),
    labels: () => onToggleLabels?.(),
    hud: () => onToggleHud?.(),
    editor: () => {
      close();
      onOpenEditor?.();
    },
    settings: () => {
      close();
      onOpenSettings?.();
    },
    developer: () => {
      close();
      onOpenDeveloper?.();
    },
    menu: () => {
      close();
      onReturnMenu?.();
    }
  };

  backdropEl.addEventListener('click', (e) => {
    if (e.target === backdropEl) {
      close();
      return;
    }
    const btn = e.target.closest('[data-pm]');
    if (btn) actions[btn.dataset.pm]?.();
  });

  function show() {
    open = true;
    backdropEl.classList.add('is-open');
  }

  function close() {
    open = false;
    backdropEl.classList.remove('is-open');
  }

  function sync({ callsign, sector, invertY, audioOn, labelsOn, hudOn }) {
    if (callsign && sector) {
      eyebrowEl.textContent = `${callsign} // ${sector.name.toUpperCase()}`;
    }
    if (sector) {
      sectorEl.textContent = sector.name;
      dotEl.style.background = sector.accent;
    }
    invertEl.textContent = invertY ? 'Inverted' : 'Normal';
    audioEl.textContent = audioOn ? 'On' : 'Off';
    labelsEl.textContent = labelsOn ? 'On · I' : 'Off · I';
    hudEl.textContent = hudOn ? 'On · U' : 'Hidden · U';
  }

  function dispose() {
    backdropEl.remove();
  }

  return {
    open: show,
    close,
    isOpen: () => open,
    sync,
    dispose
  };
}
