'use strict';
// Checklists normales A320 (version simplifiée). Le copilote lit la question, tu réponds.
// "check" : vérification automatique dans le simulateur quand c'est possible.

const CHECKLISTS = [
  {
    id: 'before-start',
    name: 'Before start',
    items: [
      { c: 'Cockpit preparation', r: 'Completed' },
      { c: 'Gear pins and covers', r: 'Removed' },
      { c: 'Signs', r: 'On / Auto', check: (v) => v.seatbelts },
      { c: 'ADIRS', r: 'NAV' },
      { c: 'Fuel quantity', r: 'Checked' },
      { c: 'T.O data', r: 'Set', check: (v) => v.v1 > 0 },
      { c: 'Baro ref', r: 'Set, both', check: (v) => v.qnh == null || v.qnhFo == null || (!v.baroStd && !v.baroStdFo && Math.abs(v.qnh - v.qnhFo) <= 1) },
      { c: 'Windows / doors', r: 'Closed' },
      { c: 'Beacon', r: 'On', check: (v) => v.beacon },
      { c: 'Thrust levers', r: 'Idle' },
      { c: 'Parking brake', r: 'Set', check: (v) => v.parkBrake },
    ],
  },
  {
    id: 'after-start',
    name: 'After start',
    items: [
      { c: 'Anti ice', r: 'As required' },
      { c: 'ECAM status', r: 'Checked' },
      { c: 'Pitch trim', r: 'Set' },
      { c: 'Rudder trim', r: 'Zero' },
    ],
  },
  {
    id: 'before-takeoff',
    name: 'Before takeoff',
    items: [
      { c: 'Flight controls', r: 'Checked' },
      { c: 'Flight instruments', r: 'Checked' },
      { c: 'Briefing', r: 'Confirmed' },
      { c: 'Flap setting', r: 'Config set', check: (v) => v.flaps >= 1 && v.flaps <= 3 },
      { c: 'V1, VR, V2', r: 'Checked', check: (v) => v.v1 > 0 },
      { c: 'ATC', r: 'Set' },
      { c: 'ECAM memo', r: 'Takeoff no blue' },
      { c: 'Takeoff runway', r: 'Confirmed' },
      { c: 'Cabin crew', r: 'Advised' },
      { c: 'TCAS', r: 'TA / RA' },
      { c: 'Engine mode selector', r: 'As required' },
      { c: 'Packs', r: 'As required' },
    ],
  },
  {
    id: 'after-takeoff',
    name: 'After takeoff / climb',
    items: [
      { c: 'Landing gear', r: 'Up', check: (v) => v.gear === 'up' },
      { c: 'Flaps', r: 'Retracted', check: (v) => v.flaps === 0 },
      { c: 'Packs', r: 'On' },
      { c: 'Baro ref', r: 'Standard', check: (v) => v.baroStd },
    ],
  },
  {
    id: 'approach',
    name: 'Approach',
    items: [
      { c: 'Briefing', r: 'Confirmed' },
      { c: 'ECAM status', r: 'Checked' },
      { c: 'Seat belts', r: 'On', check: (v) => v.seatbelts },
      { c: 'Baro ref', r: 'QNH set', check: (v) => !v.baroStd },
      { c: 'Minimum', r: 'Set' },
      { c: 'Engine mode selector', r: 'As required' },
    ],
  },
  {
    id: 'landing',
    name: 'Landing',
    items: [
      { c: 'ECAM memo', r: 'Landing no blue' },
      { c: 'Landing gear', r: 'Down', check: (v) => v.gear === 'down' },
      { c: 'Flaps', r: 'Landing config', check: (v) => v.flaps >= 3 },
      { c: 'Ground spoilers', r: 'Armed', check: (v) => v.spoilersArmed },
      { c: 'Autobrake', r: 'Set', check: (v) => !!v.autobrake },
    ],
  },
  {
    id: 'after-landing',
    name: 'After landing',
    items: [
      { c: 'Flaps', r: 'Retracted', check: (v) => v.flaps === 0 },
      { c: 'Ground spoilers', r: 'Disarmed', check: (v) => !v.spoilersArmed },
      { c: 'APU', r: 'Start' },
      { c: 'Radar', r: 'Off' },
      { c: 'Strobe', r: 'Auto', check: (v) => v.strobe === 'auto' || v.strobe === 'off' },
    ],
  },
  {
    id: 'parking',
    name: 'Parking',
    items: [
      { c: 'APU bleed', r: 'On' },
      { c: 'Engines', r: 'Off', check: (v) => v.enginesRunning === 0 },
      { c: 'Seat belts', r: 'Off', check: (v) => !v.seatbelts },
      { c: 'External lights', r: 'As required' },
      { c: 'Fuel pumps', r: 'Off' },
      { c: 'Parking brake and chocks', r: 'As required', check: (v) => v.parkBrake },
    ],
  },
];

module.exports = { CHECKLISTS };
