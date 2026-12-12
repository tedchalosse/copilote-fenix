'use strict';
// Vol de démonstration accéléré (~6 minutes) : pour voir le copilote travailler sans le simulateur.
// Il imite le simulateur (état de l'avion) et le Fenix (variables, écrans du MCDU).

const { EventEmitter } = require('events');

const pad2 = (n) => String(n).padStart(2, '0');
const hhmm = (sec) => { const m = Math.floor(((sec % 86400) + 86400) % 86400 / 60); return pad2(Math.floor(m / 60)) + pad2(m % 60); };

class DemoFlight extends EventEmitter {
  constructor() {
    super();
    this.mcduEnabled = true;
    this.speed = 2;
    this.timer = null;
    this.reset();
  }

  reset() {
    this.t = 0;
    this.zulu = 13 * 3600;
    this.lv = {
      S_MIP_GEAR: 1, S_FC_FLAPS: 0, A_FC_SPEEDBRAKE: 1, S_OH_EXT_LT_LANDING_L: 0, S_OH_EXT_LT_LANDING_R: 0,
      S_OH_EXT_LT_NOSE: 0, S_OH_EXT_LT_RWY_TURNOFF: 0, S_OH_EXT_LT_STROBE: 0, S_OH_EXT_LT_BEACON: 1,
      S_OH_SIGNS: 0, S_OH_ELEC_APU_MASTER: 0, S_OH_PNEUMATIC_APU_BLEED: 0, I_OH_ELEC_APU_START_U: 0,
      S_FCU_EFIS1_BARO_STD: 0, I_FCU_EFIS1_QNH: 1, N_FCU_EFIS1_BARO_HPA: 1018, I_FCU_EFIS2_QNH: 1, N_FCU_EFIS2_BARO_HPA: 1018, N_FCU_ALTITUDE: 36000,
      S_FCU_ALTITUDE_SCALE: 0, I_MIP_AUTOBRAKE_LO_L: 0, I_MIP_AUTOBRAKE_MED_L: 0, I_MIP_AUTOBRAKE_MAX_L: 0,
      N_MISC_PERF_TO_V1: 142, N_MISC_PERF_TO_VR: 146, N_MISC_PERF_TO_V2: 151,
      FSDT_GSX_COUATL_STARTED: 1, FSDT_GSX_REFUELING_STATE: 5, FSDT_GSX_CATERING_STATE: 1, FSDT_GSX_BOARDING_STATE: 1,
      FSDT_GSX_DEPARTURE_STATE: 1, FSDT_GSX_DEBOARDING_STATE: 1,
      E_FCU_EFIS1_BARO: 0, E_FCU_EFIS2_BARO: 0, E_FCU_ALTITUDE: 0, S_FCU_ALTITUDE: 0, S_FCU_EFIS2_BARO_STD: 0,
    };
    this.s = { ias: 0, alt: 120, agl: 0, vs: 0, onGround: true, gs: 0, eng1: 0, eng2: 0, n1_1: 0, n1_2: 0, parkBrake: true, gearPos: 1, rev1: 0, spoilers: 0, accel: 0, slp: 1013 };
    this.page = 'MENU';
    this.scroll = 0;
    // Comme dans le vrai MCDU, les points calculés existent dès le départ.
    this.sc = { time: this.zulu + 17 * 60 };
    this.td = this.zulu + 26 * 60;
    this.decel = null;
    this.stage = 'parked';
    this.cruiseAlt = 34000;
  }

  start() {
    this.stop();
    this.reset();
    this.timer = setInterval(() => this._tick(0.25 * this.speed), 250);
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  // --- côté "Fenix" ---
  write(name, value) {
    if (name === 'S_FCU_EFIS1_BARO_STD') {
      const d = value - (this.lv[name] || 0);
      this.lv.I_FCU_EFIS1_QNH = d > 0 ? 0 : 1;
    }
    if (name === 'E_FCU_EFIS1_BARO') this.lv.N_FCU_EFIS1_BARO_HPA += value - (this.lv[name] || 0);
    if (name === 'S_FCU_EFIS2_BARO_STD') {
      const d = value - (this.lv[name] || 0);
      this.lv.I_FCU_EFIS2_QNH = d > 0 ? 0 : 1;
      // démo : le « commandant » règle son côté juste après
      setTimeout(() => { this.lv.I_FCU_EFIS1_QNH = this.lv.I_FCU_EFIS2_QNH; }, 1500);
    }
    if (name === 'E_FCU_EFIS2_BARO') {
      this.lv.N_FCU_EFIS2_BARO_HPA += value - (this.lv[name] || 0);
      setTimeout(() => { this.lv.N_FCU_EFIS1_BARO_HPA = this.lv.N_FCU_EFIS2_BARO_HPA; }, 1500);
    }
    if (name === 'E_FCU_ALTITUDE') {
      const step = this.lv.S_FCU_ALTITUDE_SCALE === 1 ? 1000 : 100;
      this.lv.N_FCU_ALTITUDE += (value - (this.lv[name] || 0)) * step;
    }
    if (name === 'S_FCU_ALTITUDE' && value > (this.lv[name] || 0)) this.targetAlt = this.lv.N_FCU_ALTITUDE;
    if (name === 'S_MIP_AUTOBRAKE_LO' && value) { this.lv.I_MIP_AUTOBRAKE_LO_L = 1; this.lv.I_MIP_AUTOBRAKE_MED_L = 0; this.lv.I_MIP_AUTOBRAKE_MAX_L = 0; }
    if (name === 'S_MIP_AUTOBRAKE_MED' && value) { this.lv.I_MIP_AUTOBRAKE_LO_L = 0; this.lv.I_MIP_AUTOBRAKE_MED_L = 1; this.lv.I_MIP_AUTOBRAKE_MAX_L = 0; }
    if (name === 'S_MIP_AUTOBRAKE_MAX' && value) { this.lv.I_MIP_AUTOBRAKE_LO_L = 0; this.lv.I_MIP_AUTOBRAKE_MED_L = 0; this.lv.I_MIP_AUTOBRAKE_MAX_L = 1; }
    if (name === 'S_OH_ELEC_APU_MASTER') this.lv.I_OH_ELEC_APU_START_U = value ? this.lv.I_OH_ELEC_APU_START_U : 0;
    if (name === 'S_OH_ELEC_APU_START' && value) setTimeout(() => { this.lv.I_OH_ELEC_APU_START_U = 1; }, 4000);
    this.lv[name] = value;
  }

  read(name) { return name in this.lv ? this.lv[name] : null; }

  mcduKey(key) {
    if (this.arrowsReversed && /^ARROW_(UP|DOWN)$/.test(key)) key = key === 'ARROW_UP' ? 'ARROW_DOWN' : 'ARROW_UP';
    if (key === 'FPLN') { this.page = 'FPLN'; this.scroll = 0; }
    else if (key === 'PERF') this.page = 'PERF';
    else if (key === 'ARROW_UP' && this.page === 'FPLN') this.scroll = Math.min(this.scroll + 1, 6);
    else if (key === 'ARROW_DOWN' && this.page === 'FPLN') this.scroll = Math.max(this.scroll - 1, 0);
    else if (key === 'LSK6L' && this.page === 'PERF') this.page = 'PERF_CONFIRM';
    else if (key === 'LSK6L' && this.page === 'PERF_CONFIRM') { this.page = 'PERF_APPR'; }
    else if (key === 'LSK6R' && this.page === 'PERF') this.page = 'PERF_APPR'; // NEXT PHASE (démo : directement APPR)
    this._emitScreen();
  }

  _emitScreen() {
    setTimeout(() => this.emit('screen', 2, this._screenXml()), 120);
  }

  _screenXml() {
    const L = (s) => `<line>${s}</line>`;
    if (this.page === 'FPLN') {
      const rows = [];
      rows.push(['ATN', this.zulu + 300, '330/FL340']);
      if (this.sc) rows.push(['(S/C)', this.sc.time, '.78/FL340']);
      rows.push(['DJL', this.zulu + 900, '.78/FL360']);
      if (this.td && !(this.tdNeedsScroll && this.scroll < 1)) rows.push(['(T/D)', this.td, '.78/FL360']);
      rows.push(['MTL', (this.td || this.zulu) + 600, '300/FL250']);
      rows.push(['GIPNO', (this.td || this.zulu) + 1000, '280/FL140']);
      if (this.decel) rows.push(['(DECEL)', this.decel, '250/ 6000']);
      rows.push(['NICE1', (this.decel || this.zulu) + 400, '180/ 3000']);
      const shown = rows.slice(this.scroll, this.scroll + 5);
      const lines = [];
      shown.forEach(([n, t, a]) => {
        lines.push('s' + ' '.repeat(24));
        lines.push(`g${n.padEnd(8)}w${hhmm(t)}  ${a}`.padEnd(26));
      });
      while (lines.length < 12) lines.push(' '.repeat(24));
      return `<display><title>s FROM          lwAFR7712</title>${lines.map(L).join('')}<scratchpad></scratchpad></display>`;
    }
    if (this.page === 'PERF') {
      const lines = Array(12).fill(' '.repeat(24));
      lines[0] = 's       CRZ             ';
      lines[10] = 's ACTIVATE              ';
      lines[11] = 'c←APPR PHASE           ';
      return `<display><title>          CRZ           </title>${lines.map(L).join('')}<scratchpad></scratchpad></display>`;
    }
    if (this.page === 'PERF_CONFIRM') {
      const lines = Array(12).fill(' '.repeat(24));
      lines[10] = 's ACTIVATE              ';
      lines[11] = 'a*CONFIRM APPR         ';
      return `<display><title>          CRZ           </title>${lines.map(L).join('')}<scratchpad></scratchpad></display>`;
    }
    if (this.page === 'PERF_APPR') {
      const lines = Array(12).fill(' '.repeat(24));
      lines[0] = 's QNH   FLP RETR   FINAL';
      // valeurs « saisies par le pilote » dans la démo
      lines[1] = 'c1018    wF=146    gILS26L';
      lines[2] = 's TEMP   SLT RETR    BARO';
      lines[3] = 'c9°      wS=184     c[    ]';
      lines[4] = 's MAG WIND  CLEAN   RADIO';
      lines[5] = 'c250°/012  wO=207     c200';
      return `<display><title>         APPR           </title>${lines.map(L).join('')}<scratchpad></scratchpad></display>`;
    }
    return '<display><title>       MCDU MENU        </title><scratchpad></scratchpad></display>';
  }

  // --- côté "simulateur" ---
  _tick(dt) {
    this.t += dt;
    this.zulu += dt * 4;
    const s = this.s;
    const lv = this.lv;
    const approach = (v, target, rate) => (v < target ? Math.min(target, v + rate * dt) : Math.max(target, v - rate * dt));
    switch (this.stage) {
      case 'parked': {
        // Services GSX simulés : avitaillement, embarquement, repoussage.
        const t = this.t;
        if (t > 4) lv.FSDT_GSX_REFUELING_STATE = 6;
        if (t > 5 && t <= 14) lv.FSDT_GSX_BOARDING_STATE = 5;
        if (t > 14) lv.FSDT_GSX_BOARDING_STATE = 6;
        if (t > 18 && t <= 20) lv.FSDT_GSX_DEPARTURE_STATE = 4;
        if (t > 20 && t <= 30) { lv.FSDT_GSX_DEPARTURE_STATE = 5; s.parkBrake = false; s.gs = 3.5; }
        if (t > 24) { s.eng1 = 1; s.eng2 = 1; s.n1_1 = s.n1_2 = 20; }
        if (t > 30) { lv.FSDT_GSX_DEPARTURE_STATE = 6; s.gs = 0; }
        if (t > 34) { this.stage = 'taxi'; this.t0 = this.t; }
        break;
      }
      case 'taxi':
        s.gs = approach(s.gs, 15, 5);
        if (this.t - this.t0 > 22) { this.stage = 'roll'; }
        break;
      case 'roll':
        s.n1_1 = s.n1_2 = 85;
        s.ias = approach(s.ias, 175, 7);
        s.gs = s.ias;
        if (s.ias >= 150) { s.onGround = false; this.stage = 'climb'; }
        break;
      case 'climb': {
        s.vs = s.agl < 1500 ? 2000 : 2600;
        const fts = s.agl < 3000 ? 70 : 450;
        s.alt += fts * dt; s.agl += fts * dt;
        if (lv.S_MIP_GEAR === 0) s.gearPos = 0;
        s.ias = approach(s.ias, s.alt < 10000 ? 250 : 290, s.ias < 200 ? 3 : 6);
        s.gs = s.ias + s.alt / 200;
        if (s.alt >= this.cruiseAlt) {
          s.alt = this.cruiseAlt; s.vs = 0; this.stage = 'cruise'; this.t0 = this.t;
          this.targetAlt = this.cruiseAlt;
        }
        break;
      }
      case 'cruise':
        if (this.targetAlt && this.targetAlt > s.alt) { s.vs = 1000; s.alt = Math.min(this.targetAlt, s.alt + 120 * dt); } else s.vs = 0;
        if (this.sc && this.zulu > this.sc.time + 60) this.sc = null;
        if (this.zulu >= this.td + 20) { this.stage = 'descent'; this.decel = this.zulu + 14 * 60; }
        break;
      case 'descent': {
        s.vs = -2500;
        const fts = s.alt > 12000 ? 420 : 150;
        s.alt -= fts * dt; s.agl = Math.max(0, s.alt - 50);
        s.ias = approach(s.ias, s.alt > 10000 ? 290 : s.agl > 6000 ? 250 : 220, 4);
        s.gs = s.ias;
        if (s.agl <= 6500) this.stage = 'approach';
        break;
      }
      case 'approach': {
        s.vs = -800;
        s.agl = Math.max(0, s.agl - 22 * dt); s.alt = s.agl + 50;
        const fl = lv.S_FC_FLAPS;
        const target = fl === 0 ? 205 : fl === 1 ? 185 : fl === 2 ? 170 : fl === 3 ? 150 : 138;
        s.ias = approach(s.ias, target, 4);
        s.gs = s.ias;
        s.gearPos = lv.S_MIP_GEAR;
        if (s.agl <= 0) { s.onGround = true; s.vs = 0; s.spoilers = lv.A_FC_SPEEDBRAKE === 0 ? 1 : 0; this.stage = 'rollout'; }
        break;
      }
      case 'rollout':
        s.rev1 = s.ias > 80 ? 60 : 0;
        s.accel = s.ias > 40 ? -7 : 0;
        s.ias = approach(s.ias, 0, 9); s.gs = s.ias;
        if (s.ias < 20) { this.stage = 'taxiin'; this.t0 = this.t; s.spoilers = 0; }
        break;
      case 'taxiin':
        s.gs = 12; s.ias = 0;
        if (this.t - this.t0 > 40) { s.gs = 0; s.parkBrake = true; s.eng1 = s.eng2 = 0; s.n1_1 = s.n1_2 = 0; this.stage = 'deboard'; this.t0 = this.t; }
        break;
      case 'deboard':
        if (this.t - this.t0 > 6) lv.FSDT_GSX_DEBOARDING_STATE = 5;
        if (this.t - this.t0 > 18) lv.FSDT_GSX_DEBOARDING_STATE = 6;
        if (this.t - this.t0 > 24) this.stage = 'done';
        break;
      default:
        break;
    }
    const state = {
      ...s,
      zulu: this.zulu,
      enginesRunning: (s.eng1 ? 1 : 0) + (s.eng2 ? 1 : 0),
      lv: { ...lv },
      title: 'FenixA320 démo',
      t: Date.now(),
      demoStage: this.stage,
    };
    this.emit('state', state);
    if (this.stage === 'done') { this.emit('finished'); this.stop(); }
  }
}

module.exports = { DemoFlight };
