'use strict';
// Les gestes du copilote sur l'avion, à partir du profil (fenix-a320.json).
// Écriture d'abord par l'interface du Fenix, sinon par SimConnect.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

class Aircraft {
  constructor({ profile, fenix, sim, log }) {
    this.profile = profile;
    this.fenix = fenix;
    this.sim = sim;
    this.log = log || (() => {});
    this.demo = null; // en mode démo, objet qui reçoit les écritures
  }

  ctl(key) {
    const c = this.profile.controls[key];
    if (!c) throw new Error(`commande inconnue dans le profil : ${key}`);
    return c;
  }

  // Interrupteurs du Fenix : écriture de la variable L: par SimConnect (méthode éprouvée),
  // sinon par l'interface du Fenix.
  async write(lvar, value) {
    if (this.demo) { this.demo.write(lvar, value); return true; }
    try {
      this.sim.writeLvar(lvar, value);
      return true;
    } catch (e) {
      try {
        await this.fenix.writeInt(lvar, value);
        return true;
      } catch (e2) {
        this.log(`Échec écriture ${lvar}=${value} (${e.message} / ${e2.message})`);
        return false;
      }
    }
  }

  async read(lvar) {
    if (this.demo) return this.demo.read(lvar);
    const v = this.sim.readLvar(lvar);
    if (v !== null) return v;
    try { return await this.fenix.readSwitch(lvar); } catch { return null; }
  }

  value(key, name) {
    const c = this.ctl(key);
    if (!(name in c.values)) throw new Error(`valeur ${name} inconnue pour ${key}`);
    return c.values[name];
  }

  async set(key, name) {
    const c = this.ctl(key);
    const v = this.value(key, name);
    const names = c.lvars || [c.lvar];
    let ok = true;
    for (const lv of names) ok = (await this.write(lv, v)) && ok;
    this.log(`Geste : ${key} → ${name} ${ok ? 'OK' : 'ÉCHEC'}`);
    return ok;
  }

  // Position absolue : ne rien écrire si le bouton est déjà en place, inconnu
  // ou si le contexte a changé. Vérifier la lecture après une seule tentative.
  async setVerified(key, name, valid = () => true) {
    const c = this.ctl(key), target = this.value(key, name);
    const names = c.lvars || [c.lvar], allowed = Object.values(c.values);
    if (!valid()) return false;
    this._verifiedSets = this._verifiedSets || new Map();
    if (this._verifiedSets.has(key)) return false; // aucun geste concurrent
    const token = {};
    this._verifiedSets.set(key, token);
    const read = async lv => { try { return await this.read(lv); } catch { return null; } };
    try {
      const current = await Promise.all(names.map(read));
      if (!valid() || current.some(v => !Number.isFinite(v) || !allowed.includes(v))) return false;
      for (let i=0; i<names.length; i++) {
        if (!valid()) return false;
        if (current[i] !== target && !await this.write(names[i], target)) return false;
      }
      for (let i=0; i<5 && valid(); i++) {
        if (i) await wait(250);
        if (!valid()) return false;
        const observed=await Promise.all(names.map(read));
        if (valid() && observed.every(v=>v===target)) {
          this.log('Geste vérifié : '+key+' → '+name);
          return true;
        }
      }
      return false;
    } finally { if (this._verifiedSets.get(key)===token) this._verifiedSets.delete(key); }
  }

  // Bouton-poussoir : relâché, puis appuyé 200 ms, puis relâché (sinon le Fenix ne voit pas l'appui).
  async pulse(key) {
    const c = this.ctl(key);
    await this.write(c.lvar, 0);
    await wait(200);
    const ok = await this.write(c.lvar, 1);
    await wait(200);
    await this.write(c.lvar, 0);
    this.log(`Geste : ${key} (appui) ${ok ? 'OK' : 'ÉCHEC'}`);
    return ok;
  }

  // Les boutons rotatifs du Fenix sont des compteurs de crans : on part TOUJOURS de la valeur
  // lue dans le simulateur (jamais de zéro) et on écrit directement le nouveau total.
  // Le simulateur n'est relu que toutes les 250 ms : on garde en mémoire ce qu'on vient d'écrire.
  _counterBase(lvar) {
    const mem = this._counters && this._counters[lvar];
    const simVal = this.demo ? this.demo.read(lvar) : this.sim.readLvar(lvar);
    if (mem && Date.now() - mem.t < 1500) return mem.v;
    return Number.isFinite(simVal) ? simVal : null;
  }

  async writeCounter(lvar, value) {
    this._counters = this._counters || {};
    this._counters[lvar] = { v: value, t: Date.now() };
    if (this.demo) { this.demo.write(lvar, value); return true; }
    // compteur : écriture par SimConnect (comme le fait le simulateur), sinon par l'interface Fenix
    try { this.sim.writeLvar(lvar, value); return true; } catch (e) { /* simulateur non relié */ }
    try { await this.fenix.writeInt(lvar, value); return true; } catch (e2) {
      this.log(`Échec écriture compteur ${lvar}=${value} (${e2.message})`);
      return false;
    }
  }

  async stepCounter(lvar, delta) {
    const base = this._counterBase(lvar);
    if (base === null) {
      this.log(`Compteur ${lvar} illisible dans le simulateur : geste annulé`);
      return false;
    }
    return this.writeCounter(lvar, base + delta);
  }

  // side : 'fo' = seulement l'altimètre du copilote (côté droit, EFIS 2), 'both' = les deux
  static sideFilter(side) { return side === 'fo' ? (lv) => /EFIS2/.test(lv) : side === 'cpt' ? (lv) => /EFIS1/.test(lv) : () => true; }

  async setBaroStd(std, side = 'both') {
    const c = this.ctl('baroStd');
    const f = Aircraft.sideFilter(side);
    let ok = true;
    for (const lv of c.counters.filter(f)) ok = (await this.stepCounter(lv, std ? c.std : c.qnh)) && ok;
    this.log(`Geste : altimètre${side === 'fo' ? ' copilote' : 's'} → ${std ? 'STD' : 'QNH'} ${ok ? 'OK' : 'ÉCHEC'}`);
    return ok;
  }

  // altimètre d'un côté tel qu'affiché : { std, hpa } (null si illisible)
  baroOf(side) {
    const n = side === 'fo' ? 2 : 1;
    const lv = (k) => { const x = this.demo ? this.demo.lv[k] : this.sim.readLvar(k); return Number.isFinite(Number(x)) && x !== null ? Number(x) : null; };
    const light = lv(`I_FCU_EFIS${n}_QNH`), hpa = lv(`N_FCU_EFIS${n}_BARO_HPA`);
    return { std: light === null ? null : light < 0.5, hpa: hpa === null ? null : Math.round(hpa) };
  }

  // À froid, zéro n'est pas une pression : il indique un affichage indisponible.
  static validHpa(hpa) { return Number.isFinite(hpa) && hpa >= 800 && hpa <= 1100; }

  qnhReady(side) {
    return (side === 'both' ? ['cpt', 'fo'] : [side]).every((seat) => {
      const shown = this.baroOf(seat);
      return shown.std !== null && Aircraft.validHpa(shown.hpa);
    });
  }

  async setQnh(hpa, side = 'both', valid = () => true) {
    const target = Math.round(hpa);
    if (!Aircraft.validHpa(target) || !this.qnhReady(side) || this._baroBusy || !valid()) return false;
    this._baroBusy = true;
    try {
      const enc = this.ctl('baroEncoder');
      for (const seat of side === 'both' ? ['cpt', 'fo'] : [side]) {
        const f = Aircraft.sideFilter(seat);
        const mode = enc.mode.find(f);
        const counter = enc.counters.find(f);
        if (!mode || !counter || !valid() || !(await this.write(mode, enc.hpa))) return false;
        if (!valid() || (this.baroOf(seat).std && !(await this.setBaroStd(false, seat)))) return false;
        if (!this.demo) await wait(600);
        for (let attempt = 0; attempt < 16; attempt++) {
          const shown = this.baroOf(seat);
          if (shown.std !== false || !Aircraft.validHpa(shown.hpa)) return false;
          if (shown.hpa === target) break;
          const clicks = Math.sign(target - shown.hpa) * Math.min(20, Math.abs(target - shown.hpa));
          this.log(`QNH ${seat} : affiché ${shown.hpa}, voulu ${target}, ${clicks} cran(s)`);
          if (!valid() || !(await this.stepCounter(counter, clicks))) return false;
          if (!this.demo) await wait(600);
          if (this.baroOf(seat).hpa !== shown.hpa + clicks) return false;
        }
        const shown = this.baroOf(seat);
        if (shown.std !== false || shown.hpa !== target) return false;
      }
      this.log(`Geste : QNH ${target} (${side}) OK`);
      return true;
    } finally { this._baroBusy = false; }
  }

  // L'appui sur un bouton d'autobrake déjà actif le désarme sur le Fenix.
  async setAutobrake(mode, valid = () => true) {
    if (!['LO','MED','MAX'].includes(mode) || this._autobrakeBusy || !valid()) return false;
    this._autobrakeBusy = true;
    try {
      const key = {LO:'autobrakeLo', MED:'autobrakeMed', MAX:'autobrakeMax'}[mode];
      const button = this.ctl(key).lvar;
      const readLamp = async () => {
        if (!this.demo && this.sim?.state && (!Number.isFinite(this.sim.state.t) || Date.now()-this.sim.state.t>1500)) return null;
        const n = await this.read('I_MIP_AUTOBRAKE_'+mode+'_L');
        return n === 0 || n === 1 ? n : null;
      };
      const before = await readLamp();
      if (!valid()) return false;
      if (before === 1) { this.log('Autobrake '+mode+' : déjà actif, aucun appui.'); return true; }
      if (before !== 0) { this.log('Autobrake '+mode+' : voyant illisible, aucun appui.'); return false; }
      if (!(await this.write(button,0))) return false;
      await wait(200);
      const immediate = await readLamp();
      if (!valid()) return false;
      if (immediate === 1) { this.log('Autobrake '+mode+' : activé entre-temps, aucun appui.'); return true; }
      if (immediate !== 0) { this.log('Autobrake '+mode+' : voyant perdu avant appui.'); return false; }
      if (!(await this.write(button,1))) { await this.write(button,0); return false; }
      await wait(200);
      if (!(await this.write(button,0))) return false;
      for(let n=0;n<6 && valid();n++) {
        if(!this.demo) await wait(250);
        if (!valid()) return false;
        if(await readLamp() === 1) { this.log('Autobrake '+mode+' : voyant confirmé.'); return true; }
      }
      this.log('Autobrake '+mode+' : voyant non confirmé après un seul appui.');
      return false;
    } finally { this._autobrakeBusy = false; }
  }

  // Fenix FCU APPR uses an incrementing counter: odd=pressed, even=released.
  // Never send a blind toggle and never retry the press if the lamp is unknown.
  async setFcuAppr(valid=()=>true) {
    if(this.demo||this._fcuApprBusy||!valid())return false;
    this._fcuApprBusy=true;
    const fresh=()=>{const p=this.sim?.appr;return p&&Number.isFinite(p.t)&&Date.now()-p.t>=0&&Date.now()-p.t<=1200?p:null;};
    try{
      const before=fresh();
      if(!before||before.locLamp!==1||before.apprLamp!==0||before.power!==1||
         !Number.isSafeInteger(before.counter)||before.counter<0||before.counter%2!==0||!valid())return false;
      // Copie les valeurs avant action : l'objet de télémétrie peut être actualisé en place.
      const n=before.counter, beforeT=before.t, lv='S_FCU_APPR';
      if(!(await this.writeCounter(lv,n+1)))return false;
      let released=false;
      for(let i=0;i<5;i++){
        await wait(250);
        const p=fresh();
        if(!p||p.t<=beforeT||p.counter===n)continue;
        if(p.counter===n+2){released=true;break;}
        if(p.counter!==n+1)break; // an external or pilot action intervened
        released=await this.writeCounter(lv,n+2);
        break;
      }
      if(!released){this.log('FCU APPR : relâchement non confirmé, aucun nouvel appui');return false;}
      let seen=0,last=null;
      for(let i=0;i<8;i++){
        await wait(250);
        const p=fresh();
        if(!p||p.t===last)continue;
        last=p.t;
        if(p.apprLamp===1&&p.counter===n+2){if(++seen>=2){this.log('FCU APPR : voyant confirmé après un seul appui.');return true;}}
        else seen=0;
        if(p.counter!==n+1&&p.counter!==n+2)break;
      }
      this.log('FCU APPR : voyant non confirmé après un seul appui.');
      return false;
    }finally{this._fcuApprBusy=false;}
  }

  async fcuAltitudeShown() {
    const n = await this.read(this.ctl('fcuAltitude').display);
    return Number.isInteger(n) && n >= 100 && n <= 49000 ? n : null;
  }

  async setFcuAltitude(feet, valid = () => true, onMismatch = () => {}) {
    if (!Number.isInteger(feet) || feet < 100 || feet > 49000 || feet % 100 !== 0 || this._fcuBusy || !valid()) return false;
    this._fcuBusy = true;
    try {
      const c = this.ctl('fcuAltitude');
      const deadline = Date.now() + 45000;
      const active = () => {
        const now = Date.now(), t = this.sim?.state?.t;
        return valid() && now < deadline && (Boolean(this.demo) || (Number.isFinite(t) && now - t <= 1500));
      };
      const mismatch = (shown) => {
        if (shown !== null && shown !== feet && valid()) onMismatch(shown);
        return false;
      };
      const turn = async (shown, step, scale, click, previousEncoder) => {
        const base = await this.read(c.encoder);
        if (!Number.isInteger(base) || (previousEncoder !== null && base !== previousEncoder) ||
            (await this.read(c.scale)) !== scale) return {};
        const before = await this.fcuAltitudeShown();
        if (before !== shown) return { observed: before };
        if (!active() || !(await this.writeCounter(c.encoder, base + click))) return {};
        const expected = shown + click * step;
        // En mode 1 000, un seul cran peut aussi rejoindre le millier voisin.
        const boundary = (click > 0 ? Math.ceil(shown / step) : Math.floor(shown / step)) * step;
        let observed = null;
        for (let poll = 0; poll < 6 && active(); poll++) {
          if (!this.demo) await wait(250);
          if (!active()) return {};
          observed = await this.fcuAltitudeShown();
          if (observed === null || observed === shown) continue;
          if (observed !== expected && (step !== 1000 || shown % 1000 === 0 || observed !== boundary)) break;
          const encoder = await this.read(c.encoder);
          if (encoder === base + click) return { observed, encoder };
          if (encoder !== base && Number.isInteger(encoder)) break;
        }
        this.log(`FCU (${step} ft) : départ ${shown}, affiché ${observed}, attendu ${expected}, cible ${feet} ; cran non confirmé.`);
        return { observed, stuckEncoder: observed === shown && await this.read(c.encoder) === base + click ? base + click : null };
      };

      let shown = await this.fcuAltitudeShown();
      let previousScale, previousEncoder = null;
      // Jusqu'à 48 crans de 1 000 ft et neuf crans fins peuvent être nécessaires.
      for (let attempt = 0; attempt < 60 && active() && shown !== null; attempt++) {
        if (shown === feet) return true;
        const remaining = feet - shown;
        const step = Math.abs(remaining) >= 1000 ? 1000 : 100;
        const scale = step === 1000 ? c.scale1000 : c.scale100;
        if (scale !== previousScale) {
          if ((await this.read(c.scale)) !== scale) {
            if (!active() || !(await this.write(c.scale, scale))) return false;
            if (!this.demo) await wait(350);
          }
          previousScale = scale;
        }
        const next = await turn(shown, step, scale, Math.sign(remaining), previousEncoder);
        if (!valid()) return false;
        if (next.encoder === undefined) {
          const coarseEncoder = next.stuckEncoder;
          if (attempt !== 0 || step !== 1000 || shown !== 100 || !Number.isInteger(coarseEncoder))
            return mismatch(next.observed ?? null);

          // Préserve le secours Test.16 : un seul cran de 100 ft à partir de 100.
          if ((await this.read(c.encoder)) !== coarseEncoder || (await this.fcuAltitudeShown()) !== 100 ||
              !active() || !(await this.write(c.scale, c.scale100))) return false;
          if (!this.demo) await wait(350);
          const fine = await turn(100, 100, c.scale100, 1, coarseEncoder);
          if (!valid()) return false;
          if (fine.encoder === undefined || fine.observed !== 200) return mismatch(fine.observed ?? null);
          previousScale = c.scale100;
          previousEncoder = fine.encoder;
          shown = 200;
          continue;
        }
        shown = next.observed;
        previousEncoder = next.encoder;
        if (shown === feet) return active();
      }
      return mismatch(shown);
    } finally {
      this._fcuBusy = false;
    }
  }

  // Bouton d'altitude du FCU poussé : descente (ou montée) gérée par l'avion.
  async pushAltitude() {
    const c = this.ctl('fcuAltitude');
    return this.stepCounter(c.knob, c.push);
  }

  async pullAltitude() {
    const c = this.ctl('fcuAltitude');
    return this.stepCounter(c.knob, c.pull);
  }

  // Code transpondeur affiché dans l'avion (lu dans le simulateur), ou null si inconnu.
  squawkShown() {
    if (this.demo) return Number.isFinite(this.demo.lv.N_FREQ_XPDR_SELECTED) ? String(this.demo.lv.N_FREQ_XPDR_SELECTED).padStart(4, '0') : null;
    const v = this.sim && this.sim.state ? this.sim.state.xpdr : undefined;
    if (!Number.isFinite(v) || v < 0) return null;
    const n = Math.round(v);
    // valeur en BCD (0x4743) ; certaines versions la donnent en décimal (4743)
    const bcd = n.toString(16).padStart(4, '0');
    return /^[0-7]{4}$/.test(bcd) ? bcd : String(n).padStart(4, '0');
  }
  squawkIs(code) {
    if (this.demo) return this.squawkShown() === code;
    const v = this.sim && this.sim.state ? this.sim.state.xpdr : undefined;
    if (!Number.isFinite(v)) return false;
    const n = Math.round(v);
    return n === parseInt(code, 16) || n === Number(code);
  }

  // Code transpondeur (ex. 4743) : comme un vrai copilote, on tape les 4 chiffres sur le clavier
  // du boîtier ATC du piédestal (S_PED_ATC_0 à 7) ; si le code n'apparaît pas, commande standard XPNDR_SET (BCD).
  async setSquawk(code) {
    const c = String(code || '').trim();
    if (!/^[0-7]{4}$/.test(c)) { this.log(`Transpondeur : code invalide « ${c} »`); return false; }
    if (this.demo) { this.demo.lv.N_FREQ_XPDR_SELECTED = Number(c); return true; }
    if (!this.sim.connected) { this.log('Transpondeur : simulateur non connecté'); return false; }
    for (const d of c) {
      const k = 'S_PED_ATC_' + d;
      try { await this.write(k, 1); await wait(120); await this.write(k, 0); await wait(250); } catch (e) { /* on passe à la commande standard */ }
    }
    await wait(900);
    let how = 'clavier';
    if (!this.squawkIs(c)) {
      how = 'commande standard';
      try { this.sim.sendEvent('XPNDR_SET', parseInt(c, 16)); } catch (e) { this.log('Transpondeur : ' + e.message); }
      await wait(900);
    }
    const ok = this.squawkIs(c);
    this.log(`Geste : transpondeur ${c} ${ok ? 'OK (' + how + ')' : `pas affiché (lu ${this.squawkShown() || 'rien'})`}`);
    return ok;
  }

  async mcduKey(key) {
    const name = `S_CDU${this.profile.mcduSide}_KEY_${key}`;
    if (this.demo) { this.demo.mcduKey(key); return true; }
    // touches du MCDU : par l'interface du Fenix (comme les logiciels qui pilotent déjà son MCDU)
    try {
      await this.fenix.writeInt(name, 1);
      await wait(60);
      await this.fenix.writeInt(name, 0);
      await wait(150);
      return true;
    } catch (e) {
      this.log(`MCDU : touche ${key} non envoyée (${e.message})`);
      return false;
    }
  }
}

module.exports = { Aircraft, wait };
