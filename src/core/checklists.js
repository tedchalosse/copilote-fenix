'use strict';
// Checklists simplifiées pour le Fenix dans MSFS uniquement. Les vérifications portent sur
// les paramètres réellement disponibles, jamais sur une interprétation d'un booléen absent.
const result = (status, detail) => ({ status, detail });
const verified = detail => result('verified', detail);
const mismatch = detail => result('mismatch', detail);
const unknown = (detail, partialMatch = false) => ({ ...result('unknown', detail), partialMatch });
const raw = (s, n) => Number.isFinite(s?.lv?.[n]) ? s.lv[n] : null;
const bit = (s, n) => [0, 1].includes(raw(s, n)) ? raw(s, n) : null;
const fmt = n => n === null ? 'indisponible' : String(n);
const bool = (key, wanted, label) => (s) => {
  const n = bit(s, key);
  return n === null ? unknown(`${label} : lecture indisponible`) : n !== wanted
    ? mismatch(`${label} : ${n ? 'ON' : 'OFF'}, ${wanted ? 'ON' : 'OFF'} attendu`)
    : verified(`${label} ${n ? 'ON' : 'OFF'}`);
};
const parkingBrake = s => typeof s.parkBrake !== 'boolean' ? unknown('Frein de parking : lecture indisponible')
  : s.parkBrake ? verified('Frein de parking serré') : mismatch('Frein de parking desserré');
function speeds(s) {
  const n = ['V1', 'VR', 'V2'].map(k => raw(s, 'N_MISC_PERF_TO_' + k));
  const text = `V1/VR/V2 : ${n.map(fmt).join('/')} kt`;
  if (n.some(v => v === 0)) return mismatch(`${text} ; une vitesse est non renseignée`);
  if (n.some(v => v === null || v < 60 || v > 300)) return unknown(`${text} ; lecture incomplète ou invraisemblable`);
  return n[0] <= n[1] && n[1] <= n[2] ? verified(`${text} ; valeurs présentes et ordonnées (calcul de performance à vérifier par le pilote)`)
    : mismatch(`${text} ; ordre incohérent`);
}
function baro(s, ctx, kind) {
  const a = bit(s, 'I_FCU_EFIS1_QNH'), b = bit(s, 'I_FCU_EFIS2_QNH');
  const expected = kind === 'std' ? 0 : 1;
  if ([a, b].some(v => v !== null && v !== expected)) return mismatch(`Altimètre : ${kind === 'std' ? 'STD' : 'QNH'} non affiché des deux côtés`);
  if (a === null || b === null) return unknown('Mode des deux altimètres non disponible');
  if (kind === 'std') return verified('STD affiché des deux côtés');
  const q = raw(s, 'N_FCU_EFIS1_BARO_HPA'), fo = raw(s, 'N_FCU_EFIS2_BARO_HPA');
  if (![q, fo].every(v => v !== null && v > 900 && v < 1100)) return unknown('QNH des deux altimètres indisponible ou invraisemblable');
  if (Math.abs(q - fo) > 1) return mismatch(`QNH différent : CDB ${q} / OPL ${fo}`);
  const target = kind === 'departure' ? ctx.depQnh : ctx.arrQnh;
  if (!Number.isFinite(target) || target <= 900 || target >= 1100) return unknown(`Les QNH concordent (${q}/${fo}), mais le QNH prévu n’est pas confirmé`);
  if (Math.abs(q - target) > 1 || Math.abs(fo - target) > 1) return mismatch(`QNH CDB/OPL ${q}/${fo} ; ATC ${target} attendu`);
  return verified(`QNH des deux côtés conforme au QNH ATC ${target}`);
}
function gear(s, wanted) {
  const lever = bit(s, 'S_MIP_GEAR');
  const pos = Number.isFinite(s.gearPos) && s.gearPos >= 0 && s.gearPos <= 1 ? s.gearPos : null;
  if (lever !== null && lever !== wanted) return mismatch(`Levier de train ${lever ? 'DOWN' : 'UP'}`);
  if (pos !== null && (wanted ? pos < 0.99 : pos > 0.01)) return mismatch(`Train avant : ${Math.round(pos * 100)} % de sortie`);
  if (lever === null || pos === null) return unknown('Lecture du levier ou de la position du train avant indisponible');
  return unknown(`Levier et train avant ${wanted ? 'sortis' : 'rentrés'} confirmés ; contrôler les autres trains visuellement`, true);
}
function flaps(s, wanted) {
  const v = raw(s, 'S_FC_FLAPS');
  if (![0, 1, 2, 3, 4].includes(v)) return unknown('Sélecteur de volets indisponible');
  const name = v === 4 ? 'FULL' : String(v);
  if (!wanted.length) return unknown(`Sélecteur ${name}, configuration prévue inconnue`);
  return wanted.includes(v) ? verified(`Sélecteur de volets ${name} (performances à vérifier par le pilote)`)
    : mismatch(`Sélecteur ${name}, ${wanted.map(x => x === 4 ? 'FULL' : x).join('/')} attendu`);
}
function spoilers(s, armed) {
  const v = raw(s, 'A_FC_SPEEDBRAKE');
  if (![0, 1].includes(v)) return unknown('Position armée/rentrée du sélecteur spoilers indisponible');
  return v === (armed ? 0 : 1) ? verified(`Sélecteur spoilers ${armed ? 'armé' : 'rentré'}`)
    : mismatch(`Sélecteur spoilers ${armed ? 'non armé' : 'encore armé'}`);
}
function autobrake(s, ctx) {
  const lamps = ['LO','MED','MAX'].map(k => bit(s, `I_MIP_AUTOBRAKE_${k}_L`));
  if (lamps.some(v => v === null)) return unknown('Lecture incomplète des voyants autobrake');
  const modes = ['LO','MED','MAX'].filter((_, i) => lamps[i] === 1);
  if (modes.length > 1) return mismatch(`Voyants autobrake contradictoires : ${modes.join('/')}`);
  const actual = modes[0] || 'OFF', target = ctx.landingAutobrake;
  if (!['LO','MED','OFF'].includes(target)) return unknown(`Autobrake ${actual}, consigne d’atterrissage non confirmée`);
  return actual === target ? verified(`Voyant autobrake : ${actual}`) : mismatch(`Autobrake ${actual}, ${target} attendu`);
}
function apu(s) {
  const master = bit(s, 'S_OH_ELEC_APU_MASTER'), avail = bit(s, 'I_OH_ELEC_APU_START_U');
  if (master === 0) return mismatch('APU master sur OFF');
  if (master === 1 && avail === 1) return verified('APU master ON, voyant AVAIL');
  return unknown('Démarrage APU non confirmé ; vérifier le master/START/AVAIL', master === 1);
}
function enginesOff(s) {
  const flags = [s.eng1, s.eng2];
  if (flags.some(v => v === 1 || v === true)) return mismatch('Au moins un moteur tourne');
  if (!flags.every(v => v === 0 || v === false)) return unknown('Lecture combustion des deux moteurs indisponible');
  return verified('Combustion des deux moteurs à zéro');
}
function strobe(s) {
  const v = raw(s, 'S_OH_EXT_LT_STROBE');
  return ![0,1,2].includes(v) ? unknown('Sélecteur strobe indisponible') : v === 1 ? verified('Strobe AUTO')
    : mismatch(`Strobe ${v === 0 ? 'OFF' : 'ON'}, AUTO attendu`);
}
const CHECKLISTS = [
  { id: 'before-start', name: 'Before start', items: [
    { c: 'Cockpit preparation', r: 'Completed', aliases: ['complete'] },
    { c: 'Gear pins and covers', r: 'Removed' },
    { c: 'Signs', r: 'On / Auto', aliases: ['on', 'auto', 'on auto'], check: bool('S_OH_SIGNS', 1, 'Ceintures') },
    { c: 'ADIRS', r: 'NAV', aliases: ['nav', 'navigation'] },
    { c: 'Fuel quantity', r: 'Checked' },
    { c: 'T.O data', r: 'Set', check: speeds },
    { c: 'Baro ref', r: 'Set, both', aliases: ['set both', 'both set'], check: (s, c) => baro(s, c, 'departure') },
    { c: 'Windows / doors', r: 'Closed' },
    { c: 'Beacon', r: 'On', check: bool('S_OH_EXT_LT_BEACON', 1, 'Beacon') },
    { c: 'Thrust levers', r: 'Idle' },
    { c: 'Parking brake', r: 'Set', check: parkingBrake },
  ]},
  { id: 'after-start', name: 'After start', items: [
    { c: 'Anti ice', r: 'As required' }, { c: 'ECAM status', r: 'Checked' },
    { c: 'Pitch trim', r: 'Set' }, { c: 'Rudder trim', r: 'Zero' },
  ]},
  { id: 'before-takeoff', name: 'Before takeoff', items: [
    { c: 'Flight controls', r: 'Checked' }, { c: 'Flight instruments', r: 'Checked' },
    { c: 'Briefing', r: 'Confirmed' },
    { c: 'Flap setting', r: 'Config set', aliases: ['configuration set'], check: s => {
      const n = raw(s, 'S_FC_FLAPS');
      if (![0,1,2,3,4].includes(n)) return unknown('Sélecteur de volets indisponible');
      if (![1,2,3].includes(n)) return mismatch(`Sélecteur volets ${n === 4 ? 'FULL' : n} ; 1/2/3 attendu`);
      return unknown(`Sélecteur sur ${n}, mais configuration calculée PERF de ce décollage à vérifier`, true);
    }},
    { c: 'V1, VR, V2', r: 'Checked', check: speeds },
    { c: 'ATC', r: 'Set' }, { c: 'ECAM memo', r: 'Takeoff no blue', aliases: ['take off no blue', 'no blue'] },
    { c: 'Takeoff runway', r: 'Confirmed' }, { c: 'Cabin crew', r: 'Advised' },
    { c: 'TCAS', r: 'TA / RA', aliases: ['t a r a', 'ta ra'] },
    { c: 'Engine mode selector', r: 'As required' }, { c: 'Packs', r: 'As required' },
  ]},
  { id: 'after-takeoff', name: 'After takeoff / climb', items: [
    { c: 'Landing gear', r: 'Up', check: s => gear(s, 0) },
    { c: 'Flaps', r: 'Retracted', check: s => flaps(s, [0]) },
    { c: 'Packs', r: 'On' }, { c: 'Baro ref', r: 'Standard', check: (s, c) => baro(s, c, 'std') },
  ]},
  { id: 'approach', name: 'Approach', items: [
    { c: 'Briefing', r: 'Confirmed' }, { c: 'ECAM status', r: 'Checked' },
    { c: 'Seat belts', r: 'On', check: bool('S_OH_SIGNS', 1, 'Ceintures') },
    { c: 'Baro ref', r: 'QNH set', aliases: ['q n h set'], check: (s, c) => baro(s, c, 'arrival') },
    { c: 'Minimum', r: 'Set' }, { c: 'Engine mode selector', r: 'As required' },
  ]},
  { id: 'landing', name: 'Landing', items: [
    { c: 'ECAM memo', r: 'Landing no blue', aliases: ['no blue'] },
    { c: 'Landing gear', r: 'Down', check: s => gear(s, 1) },
    { c: 'Flaps', r: 'Landing config', aliases: ['landing configuration'], check: (s, c) => flaps(s, c.landingFlaps === 'FULL' ? [4] : c.landingFlaps === '3' ? [3] : []) },
    { c: 'Ground spoilers', r: 'Armed', check: s => spoilers(s, true) },
    { c: 'Autobrake', r: 'As required', aliases: ['set'], check: autobrake },
  ]},
  { id: 'after-landing', name: 'After landing', items: [
    { c: 'Flaps', r: 'Retracted', check: s => flaps(s, [0]) },
    { c: 'Ground spoilers', r: 'Disarmed', check: s => spoilers(s, false) },
    { c: 'APU', r: 'Start', aliases: ['started'], check: apu }, { c: 'Radar', r: 'Off' },
    { c: 'Strobe', r: 'Auto', check: strobe },
  ]},
  { id: 'parking', name: 'Parking', items: [
    { c: 'APU bleed', r: 'On', check: bool('S_OH_PNEUMATIC_APU_BLEED', 1, 'APU bleed') },
    { c: 'Engines', r: 'Off', check: enginesOff }, { c: 'Seat belts', r: 'Off', check: bool('S_OH_SIGNS', 0, 'Ceintures') },
    { c: 'External lights', r: 'As required' }, { c: 'Fuel pumps', r: 'Off' },
    { c: 'Parking brake and chocks', r: 'As required', check: s => unknown(`Frein de parking ${s.parkBrake === true ? 'serré' : s.parkBrake === false ? 'desserré' : 'non confirmé'} ; cales à vérifier`) },
  ]},
];
const normalize = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const responsesFor = item => Array.from(new Set([normalize(item.r), ...(item.aliases || []).map(normalize)].filter(Boolean)));
function evaluate(item, state, ctx = {}, now = Date.now()) {
  if (!item?.check) return result('manual', 'Contrôle visuel ou opérationnel par le pilote');
  if (ctx.paused || !ctx.phase || !state || !Number.isFinite(state.t) || now - state.t < 0 || now - state.t > 1500)
    return unknown('Télémétrie Fenix indisponible, périmée ou non stabilisée');
  try {
    const r = item.check(state, ctx);
    return r && ['verified','mismatch','unknown'].includes(r.status) ? r : unknown('Lecture non interprétable');
  } catch { return unknown('Impossible de lire ce paramètre'); }
}
module.exports = { CHECKLISTS, normalize, responsesFor, evaluate };
