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

  async write(lvar, value) {
    if (this.demo) { this.demo.write(lvar, value); return true; }
    try {
      await this.fenix.writeInt(lvar, value);
      return true;
    } catch (e) {
      try {
        this.sim.writeLvar(lvar, value);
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

  async pulse(key) {
    const c = this.ctl(key);
    const ok = await this.write(c.lvar, 1);
    await wait(150);
    await this.write(c.lvar, 0);
    this.log(`Geste : ${key} (appui) ${ok ? 'OK' : 'ÉCHEC'}`);
    return ok;
  }

  async stepCounter(lvar, delta) {
    const cur = await this.read(lvar);
    const base = Number.isFinite(cur) ? cur : 0;
    return this.write(lvar, base + delta);
  }

  async setBaroStd(std) {
    const c = this.ctl('baroStd');
    let ok = true;
    for (const lv of c.counters) ok = (await this.stepCounter(lv, std ? c.std : c.qnh)) && ok;
    this.log(`Geste : altimètres → ${std ? 'STD' : 'QNH'} ${ok ? 'OK' : 'ÉCHEC'}`);
    return ok;
  }

  async setQnh(hpa) {
    const target = Math.round(hpa);
    const enc = this.ctl('baroEncoder');
    for (const m of enc.mode) await this.write(m, enc.hpa);
    await this.setBaroStd(false);
    await wait(300);
    const cur = await this.read(enc.display);
    if (!Number.isFinite(cur) || cur < 900 || cur > 1100) {
      this.log(`QNH : lecture de l'affichage impossible (${cur}), réglage abandonné`);
      return false;
    }
    let delta = target - Math.round(cur);
    const dir = Math.sign(delta);
    let guard = 0;
    while (delta !== 0 && guard++ < 120) {
      for (const lv of enc.counters) await this.stepCounter(lv, dir);
      delta -= dir;
      await wait(40);
    }
    await wait(300);
    const after = await this.read(enc.display);
    const ok = Number.isFinite(after) && Math.abs(after - target) < 1;
    this.log(`Geste : QNH ${target} ${ok ? 'OK' : `à vérifier (affiché ${after})`}`);
    return ok;
  }

  async setFcuAltitude(feet) {
    const c = this.ctl('fcuAltitude');
    const cur = await this.read(c.display);
    if (!Number.isFinite(cur)) {
      this.log('FCU : altitude affichée illisible');
      return false;
    }
    const diff = feet - cur;
    if (diff === 0) return true;
    const big = diff % 1000 === 0;
    await this.write(c.scale, big ? c.scale1000 : c.scale100);
    await wait(100);
    const step = big ? 1000 : 100;
    let clicks = Math.round(diff / step);
    const dir = Math.sign(clicks);
    let guard = 0;
    while (clicks !== 0 && guard++ < 500) {
      await this.stepCounter(c.encoder, dir);
      clicks -= dir;
      await wait(35);
    }
    await this.write(c.scale, c.scale100);
    await wait(300);
    const after = await this.read(c.display);
    const ok = Number.isFinite(after) && Math.abs(after - feet) < 50;
    this.log(`Geste : FCU altitude ${feet} ${ok ? 'OK' : `à vérifier (affiché ${after})`}`);
    return ok;
  }

  async pullAltitude() {
    const c = this.ctl('fcuAltitude');
    return this.stepCounter(c.knob, c.pull);
  }

  async mcduKey(key) {
    const name = `S_CDU${this.profile.mcduSide}_KEY_${key}`;
    if (this.demo) { this.demo.mcduKey(key); return true; }
    const ok = await this.write(name, 1);
    await wait(80);
    await this.write(name, 0);
    await wait(120);
    return ok;
  }
}

module.exports = { Aircraft, wait };
