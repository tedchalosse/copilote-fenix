'use strict';

const { ClientDataPeriod, ClientDataRequestFlag } = require('node-simconnect');

// PMDG 777X SDK. Offsets refer to its 684-byte Windows data area (MSVC alignment).
const OFFSETS = {
  landing: 109, turnoff: 116, taxi: 118, altitude: 316, heading: 314, flaps: 421,
  v1: 547, vr: 548, v2: 549, vref: 557, cruise: 558, tod: 568, destination: 572
};
const DATA = { name: 'PMDG_777X_Data', id: 60, size: 684 };
const CDU = { name: 'PMDG_777X_CDU_1', id: 61, size: 1009 };
const CONTROL = { name: 'PMDG_777X_Control', id: 62, size: 8 };
const FLAPS = [0, 1, 5, 15, 20, 25, 30];
const FRESH_MS = 4000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const LIGHTS = {
  taxi: { label: 'Feu de roulage', ids: [69753] },
  turnoff: { label: 'Feux de virage', ids: [69751, 69752] },
  landing: { label: 'Feux d’atterrissage', ids: [69654, 69656, 69655] }
};

function readData(bytes) {
  if (bytes.length !== DATA.size) return null;
  const speed = key => bytes[OFFSETS[key]] >= 80 && bytes[OFFSETS[key]] <= 250 ? bytes[OFFSETS[key]] : null;
  const distance = key => {
    const nm = bytes.readFloatLE(OFFSETS[key]);
    return Number.isFinite(nm) && nm >= 0 && nm <= 15000 ? nm : null;
  };
  const lights = (key, n) => [...bytes.subarray(OFFSETS[key], OFFSETS[key] + n)].map(v => v <= 1 ? !!v : null);
  const altitude = bytes.readUInt16LE(OFFSETS.altitude);
  const heading = bytes.readUInt16LE(OFFSETS.heading);
  if (altitude > 60000 || heading > 360 || bytes[OFFSETS.flaps] >= FLAPS.length) return null;
  return {
    altitude, heading, flaps: FLAPS[bytes[OFFSETS.flaps]],
    landing: lights('landing', 3), turnoff: lights('turnoff', 2), taxi: lights('taxi', 1),
    v1: speed('v1'), vr: speed('vr'), v2: speed('v2'), vref: speed('vref'),
    cruise: bytes.readUInt16LE(OFFSETS.cruise) || null, tod: distance('tod'), destination: distance('destination')
  };
}

function readCdu(bytes) {
  if (bytes.length !== CDU.size || bytes[1008] !== 1) return null;
  return Array.from({ length: 14 }, (_, row) => (
    Array.from({ length: 24 }, (_, col) => {
      const offset = (col * 14 + row) * 3;
      const symbol = bytes[offset];
      if (bytes[offset + 2] & 4) return ' ';
      if (symbol === 0xa1) return '←';
      if (symbol === 0xa2) return '→';
      return symbol >= 32 && symbol <= 126 ? String.fromCharCode(symbol) : ' ';
    }).join('')
  ));
}

class PmdgSdk {
  constructor({ sim, selected, log }) {
    this.sim = sim;
    this.selected = selected;
    this.log = log;
    this.session = null;
  }

  update() {
    const handle = this.sim.handle;
    if (!this.selected() || !handle) { this.reset(); return; }
    if (this.session?.handle === handle) return;
    this.reset();
    const session = { handle, active: true };
    session.receive = packet => this.receive(session, packet);
    this.session = session;
    handle.on('clientData', session.receive);
    try {
      // Client data mappings last for the SimConnect connection.
      if (this.configured !== handle) {
        for (const area of [DATA, CDU, CONTROL]) {
          handle.mapClientDataNameToID(area.name, area.id);
          handle.addToClientDataDefinition(area.id, 0, area.size);
        }
        this.configured = handle;
      }
      for (const area of [DATA, CDU]) {
        handle.requestClientData(area.id, area.id, area.id, ClientDataPeriod.SECOND, ClientDataRequestFlag.CLIENT_DATA_REQUEST_FLAG_DEFAULT);
      }
    } catch (error) {
      this.log('SDK PMDG 777 : ' + error.message);
    }
  }

  reset() {
    const session = this.session;
    if (!session) return;
    this.session = null;
    session.active = false;
    session.handle.removeListener('clientData', session.receive);
    if (session.handle !== this.sim.handle) return;
    for (const area of [DATA, CDU]) {
      try { session.handle.requestClientData(area.id, area.id, area.id, ClientDataPeriod.NEVER, ClientDataRequestFlag.CLIENT_DATA_REQUEST_FLAG_DEFAULT); }
      catch { /* La liaison est peut-être déjà fermée. */ }
    }
  }

  receive(session, packet) {
    if (!session.active || !this.selected() || session.handle !== this.sim.handle) return;
    const { requestID, data } = packet;
    try {
      if (requestID === DATA.id) {
        const panel = readData(data.readBytes(DATA.size));
        if (panel) { session.panel = panel; session.panelAt = Date.now(); }
      }
      if (requestID === CDU.id) {
        session.cdu = readCdu(data.readBytes(CDU.size));
        session.cduAt = Date.now();
      }
    } catch { /* Trame incomplète. */ }
  }

  get panel() {
    const session = this.session;
    return session && Date.now() - session.panelAt < FRESH_MS ? session.panel : null;
  }

  snapshot() {
    const session = this.session;
    return { panel: this.panel, cdu: session && Date.now() - session.cduAt < FRESH_MS ? session.cdu : null };
  }

  async command(key, value) {
    if (this.busy) return { ok: false, error: 'Attends la confirmation de la commande précédente.' };
    const session = this.session, panel = this.panel, state = this.sim.state;
    const current = () => this.session === session && this.selected() && !!this.panel &&
      session.handle === this.sim.handle && Date.now() - this.sim.state.t < 2000;
    if (!session || !panel || !current()) return { ok: false, error: 'Données PMDG indisponibles. Vérifie la diffusion SDK.' };

    let label, requested, actions, confirmed;
    if (Object.hasOwn(LIGHTS, key) && typeof value === 'boolean') {
      const light = LIGHTS[key];
      label = light.label;
      requested = value ? 'ON' : 'OFF';
      actions = light.ids.filter((id, i) => panel[key][i] !== value).map(id => () => this.sim.sendEvent('#' + id, Number(value)));
      confirmed = () => this.panel[key].every(v => v === value);
    } else if (key === 'gear' && (value === 'up' || value === 'down')) {
      if (state.onGround || (value === 'up' && (state.agl < 30 || state.vs <= 0))) {
        return { ok: false, error: 'Le train se commande en vol, avec un vario positif pour le rentrer.' };
      }
      label = 'Position du train avant';
      requested = value === 'up' ? 'rentré' : 'sorti';
      actions = [() => this.sim.sendEvent(value === 'up' ? 'GEAR_UP' : 'GEAR_DOWN', 0)];
      confirmed = () => Number.isFinite(this.sim.state.gearPos) &&
        (value === 'up' ? this.sim.state.gearPos <= 0.02 : this.sim.state.gearPos >= 0.98);
    } else if (key === 'flaps' && FLAPS.includes(value)) {
      label = 'Volets';
      requested = String(value);
      actions = [() => this.sim.sendEvent('#' + (74703 + FLAPS.indexOf(value)), 0)];
      confirmed = () => this.panel.flaps === value;
    } else if ((key === 'altitude' && Number.isInteger(value) && value >= 0 && value <= 45000 && value % 100 === 0) ||
               (key === 'heading' && Number.isInteger(value) && value >= 0 && value <= 359)) {
      label = key === 'altitude' ? 'Altitude MCP' : 'Cap ou route MCP';
      requested = key === 'altitude' ? value + ' ft' : value + '°';
      actions = [() => {
        const buffer = Buffer.alloc(CONTROL.size);
        buffer.writeUInt32LE(key === 'altitude' ? 84137 : 84136, 0);
        buffer.writeUInt32LE(value, 4);
        session.handle.setClientData(CONTROL.id, CONTROL.id, 0, 0, CONTROL.size, buffer);
      }];
      confirmed = () => key === 'heading' ? this.panel.heading % 360 === value : this.panel.altitude === value;
    } else return { ok: false, error: 'Commande ou valeur PMDG invalide.' };

    this.busy = true;
    try {
      if (!confirmed()) {
        for (const send of actions) {
          if (!current()) return { ok: false, error: 'Commande interrompue, vérifie le cockpit.' };
          send();
        }
      }
      const deadline = Date.now() + (key === 'gear' ? 15000 : 4000);
      while (current()) {
        if (confirmed()) return { ok: true, text: label + ' · ' + requested + ' confirmé.' };
        if (Date.now() >= deadline) break;
        await sleep(200);
      }
      return { ok: false, error: label + ' · résultat non confirmé, vérifie le cockpit.' };
    } catch (error) {
      this.log('Commande PMDG : ' + error.message);
      return { ok: false, error: 'La commande n’a pas pu être confirmée.' };
    } finally { this.busy = false; }
  }
}

module.exports = { PmdgSdk, readData, readCdu, FLAPS };
