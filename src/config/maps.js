import { hydrateMapData } from './mapSchema.js';
import aurelia from './maps/aurelia-orbit.json' with { type: 'json' };
import ochre from './maps/ochre-drift.json' with { type: 'json' };
import solar from './maps/solar-forge.json' with { type: 'json' };
import viridian from './maps/viridian-graveyard.json' with { type: 'json' };
import ember from './maps/ember-veil.json' with { type: 'json' };

// Menu order also determines the default map and next-sector navigation.
export const MAPS = [aurelia, ochre, solar, viridian, ember].map((raw) =>
  hydrateMapData(raw, { sourceFile: `src/config/maps/${raw.id}.json` })
);
