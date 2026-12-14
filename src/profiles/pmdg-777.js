'use strict';

// Le profil PMDG lit uniquement la télémétrie standard du simulateur.
const match = (title) => /\bpmdg\b/i.test(title) && /\b777(?:\b|f\b)/i.test(title);

class Pmdg777 {
  constructor(announce) {
    this.announce = announce;
    this.reset();
  }

  reset() {
    this.prev = null;
    this.phase = null;
    this.readyAt = null;
    this.speeds = null;
    this.fmcSpeeds = null;
    this.takeoffArmed = false;
    this.departing = false;
    this.landing = false;
    this.lowAgl = null;
    this.called = new Set();
  }

  setSpeeds(v1, vr) {
    if (this.prev?.onGround !== true || this.prev.gs > 25) return { ok: false, error: 'Saisis les vitesses au sol, avant le décollage.' };
    if (!Number.isInteger(v1) || !Number.isInteger(vr) || v1 < 80 || vr < v1 || vr > 220) {
      return { ok: false, error: 'Entre V1 et VR en nœuds, avec 80 ≤ V1 ≤ VR ≤ 220.' };
    }
    this.speeds = { v1, vr };
    return { ok: true, speeds: this.speeds };
  }

  setFmcSpeeds(panel) {
    const { v1, vr } = panel || {};
    this.fmcSpeeds = Number.isInteger(v1) && Number.isInteger(vr) && v1 >= 80 && vr >= v1 && vr <= 220 ? { v1, vr } : null;
  }

  get takeoffSpeeds() { return this.speeds || this.fmcSpeeds; }

  call(key, en, fr) {
    if (this.called.has(key)) return;
    this.called.add(key);
    this.announce(en, fr);
  }

  update(s) {
    if (typeof s.onGround !== 'boolean' || ![s.t, s.ias, s.gs, s.agl, s.alt, s.vs].every(Number.isFinite) || s.agl < -10) {
      this.prev = null;
      this.readyAt = null;
      return this.phase;
    }
    const last = this.prev;
    if (last && s.t === last.t) return this.phase;
    if (last && (s.t < last.t || s.t - last.t > 2500 || Math.abs(s.alt - last.alt) > 800 || Math.abs(s.agl - last.agl) > 800)) this.reset();
    const prev = this.prev;
    this.prev = s;
    this.readyAt ??= s.t + 2000;
    if (s.t < this.readyAt || !prev) return this.phase;

    if (s.onGround) {
      if (!prev.onGround && prev.agl < 100 && this.phase) {
        this.landing = true;
        this.departing = false;
        this.takeoffArmed = false;
        this.speeds = null;
      }
      if (this.landing && s.gs > 30) {
        if (prev.ias > 80 && s.ias <= 80) this.call('landing80', 'Eighty knots', '80 nœuds à l’atterrissage');
        return this.phase = 'LANDING';
      }
      if (s.gs < 25 && s.ias < 55 && this.departing) {
        this.departing = false;
        for (const key of ['takeoff80', 'v1', 'vr', 'positive']) this.called.delete(key);
      }
      if (s.gs < 25 && s.ias < 55 && this.landing) {
        this.called.clear();
        this.lowAgl = null;
        this.landing = false;
        this.phase = 'TAXI_IN';
      }
      if (s.gs < 25 && s.ias < 55) this.takeoffArmed = true;
      if (this.takeoffArmed && s.gs >= 45 && s.ias >= 55 && s.gs > prev.gs) this.departing = true;
      if (this.departing) {
        if (s.ias >= 80) this.call('takeoff80', 'Eighty knots', '80 nœuds au décollage');
        const speeds = this.takeoffSpeeds;
        if (speeds && s.ias >= speeds.v1) this.call('v1', 'V one', 'V1');
        if (speeds && s.ias >= speeds.vr) this.call('vr', 'Rotate', 'Rotation');
        return this.phase = 'TAKEOFF';
      }
      return this.phase = s.gs < 3 ? 'PARKED' : this.phase === 'TAXI_IN' ? 'TAXI_IN' : 'TAXI_OUT';
    }

    if (this.departing && s.agl >= 30 && s.vs >= 300) {
      this.call('positive', 'Positive rate', 'Vario positif');
      this.departing = false;
      this.takeoffArmed = false;
    }

    if (this.lowAgl !== null && s.agl > this.lowAgl + 350 && s.vs >= 500) {
      this.called.delete('appr1000');
      this.called.delete('appr500');
      this.lowAgl = null;
    }
    if (s.agl < 1800 && s.vs < -150) {
      this.lowAgl = Math.min(this.lowAgl ?? Infinity, s.agl);
      if (!prev.onGround && prev.agl > 1000 && s.agl <= 1000) this.call('appr1000', 'One thousand', '1 000 pieds');
      if (!prev.onGround && prev.agl > 500 && s.agl <= 500) this.call('appr500', 'Five hundred', '500 pieds');
      return this.phase = 'APPROACH';
    }
    if (s.vs > 250) return this.phase = 'CLIMB';
    if (s.vs < -250) return this.phase = 'DESCENT';
    return this.phase = s.agl > 3000 ? 'CRUISE' : this.phase || 'CLIMB';
  }
}

module.exports = { Pmdg777, match };
