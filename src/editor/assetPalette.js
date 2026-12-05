import { DEBRIS_CATALOG } from '../world/debrisCatalog.js';
import { ENTITY_COLORS } from './siteViewport3d.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const CORE_GROUPS = [
  {
    title: 'Structures',
    items: [
      { kind: 'gate', label: 'Dead Ring Gate', sub: 'Transit aperture', swatch: ENTITY_COLORS.gate, icon: '◎' },
      { kind: 'derelict', label: 'Derelict Station', sub: 'Spinal hulk', swatch: ENTITY_COLORS.derelict, icon: '▮' }
    ]
  },
  {
    title: 'Asteroids',
    items: [
      { kind: 'asteroid', variant: 0, label: 'Cratered Monolith', sub: 'Rock V0', swatch: ENTITY_COLORS.asteroid, icon: '◆' },
      { kind: 'asteroid', variant: 1, label: 'Jagged Ridge', sub: 'Rock V1', swatch: ENTITY_COLORS.asteroid, icon: '▲' },
      { kind: 'asteroid', variant: 2, label: 'Flat Slab', sub: 'Rock V2', swatch: ENTITY_COLORS.asteroid, icon: '▬' }
    ]
  },
  {
    title: 'Beacons & FX',
    items: [
      { kind: 'warpBeacon', label: 'Warp Beacon', sub: 'Nav jump point', swatch: ENTITY_COLORS.warpBeacon, icon: '◈' },
      { kind: 'beacon', label: 'Story Beacon', sub: 'Objective marker', swatch: ENTITY_COLORS.beacon, icon: '★' },
      { kind: 'cloud', label: 'Volumetric Cloud', sub: 'Nebula volume', swatch: ENTITY_COLORS.cloud, icon: '☁' }
    ]
  }
];

const DEBRIS_CATEGORY_LABELS = {
  hull: 'Hull',
  propulsion: 'Engine',
  station: 'Station',
  battlefield: 'Tactical'
};

/**
 * Self-contained left-side Drag-and-Drop Asset Collection Palette for the 3D Site Editor.
 * Supports both dragging any item onto the 3D viewport (Y=0 plane) and clicking to quick-spawn.
 */
export function createAssetPalette({ container, onQuickPlace } = {}) {
  const el = document.createElement('aside');
  el.className = 'le-palette';
  el.setAttribute('aria-label', 'Asset Collection Palette');

  el.innerHTML = `
    <div class="le-palette-head">
      <div class="le-sec-head">
        <h3 class="le-sec-title">Assets</h3>
        <span class="le-sec-badge">DRAG TO 3D</span>
      </div>
      <input class="le-input le-palette-search" type="search" placeholder="Filter assets..." data-palette-search />
    </div>
    <div class="le-palette-scroll" data-palette-list></div>
  `;

  container.prepend(el);

  const searchInput = el.querySelector('[data-palette-search]');
  const listEl = el.querySelector('[data-palette-list]');

  let query = '';

  function buildItemHtml(item) {
    const payload = JSON.stringify({
      kind: item.kind,
      variant: item.variant,
      debrisId: item.debrisId
    });
    return `
      <div
        class="le-asset-card"
        draggable="true"
        data-asset-payload="${escapeHtml(payload)}"
        title="Drag onto 3D viewport or click to place"
      >
        <span class="le-asset-icon" style="color:${item.swatch};border-color:${item.swatch}44">${item.icon}</span>
        <span class="le-asset-meta">
          <span class="le-asset-name">${escapeHtml(item.label)}</span>
          <span class="le-asset-sub">${escapeHtml(item.sub)}</span>
        </span>
      </div>
    `;
  }

  function render() {
    const q = query.trim().toLowerCase();
    let html = '';

    for (const grp of CORE_GROUPS) {
      const matched = grp.items.filter(
        (it) => !q || it.label.toLowerCase().includes(q) || it.sub.toLowerCase().includes(q) || grp.title.toLowerCase().includes(q)
      );
      if (!matched.length) continue;
      html += `
        <div class="le-palette-group">
          <div class="le-palette-group-title">${escapeHtml(grp.title)}</div>
          <div class="le-palette-grid">${matched.map(buildItemHtml).join('')}</div>
        </div>
      `;
    }

    const debrisItems = DEBRIS_CATALOG.map((d) => ({
      kind: 'debris',
      debrisId: d.id,
      label: d.name,
      sub: DEBRIS_CATEGORY_LABELS[d.category] || d.category || 'Debris',
      swatch: ENTITY_COLORS.debris,
      icon: '⬡'
    })).filter(
      (it) => !q || it.label.toLowerCase().includes(q) || it.sub.toLowerCase().includes(q) || it.debrisId.includes(q) || 'debris'.includes(q)
    );

    if (debrisItems.length) {
      html += `
        <div class="le-palette-group">
          <div class="le-palette-group-title">Debris Kit (${debrisItems.length})</div>
          <div class="le-palette-grid">${debrisItems.map(buildItemHtml).join('')}</div>
        </div>
      `;
    }

    if (!html) {
      html = `<div class="le-palette-empty">No matching assets</div>`;
    }
    listEl.innerHTML = html;
  }

  searchInput.addEventListener('input', (e) => {
    query = e.target.value || '';
    render();
  });

  listEl.addEventListener('dragstart', (e) => {
    const card = e.target.closest('[data-asset-payload]');
    if (!card) return;
    const raw = card.dataset.assetPayload;
    e.dataTransfer.setData('application/x-drift-asset', raw);
    e.dataTransfer.setData('text/plain', card.querySelector('.le-asset-name')?.textContent || 'Asset');
    e.dataTransfer.effectAllowed = 'copy';
    card.classList.add('is-dragging');
  });

  listEl.addEventListener('dragend', (e) => {
    const card = e.target.closest('[data-asset-payload]');
    if (card) card.classList.remove('is-dragging');
  });

  listEl.addEventListener('click', (e) => {
    const card = e.target.closest('[data-asset-payload]');
    if (!card) return;
    try {
      const payload = JSON.parse(card.dataset.assetPayload);
      onQuickPlace?.(payload);
    } catch {
      // ignore
    }
  });

  render();

  return {
    setVisible(on) {
      el.classList.toggle('is-visible', Boolean(on));
    },
    dispose() {
      el.remove();
    }
  };
}
