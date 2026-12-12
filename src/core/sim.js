'use strict';
// Connexion à MSFS 2024 par SimConnect : lecture de l'état de l'avion et des variables L: du Fenix,
// écriture d'une variable L: (solution de secours si l'interface du Fenix ne répond pas).

const { EventEmitter } = require('events');
const {
  open, Protocol, SimConnectConstants, SimConnectDataType, SimConnectPeriod, RawBuffer, EventFlag,
} = require('node-simconnect');

// Variables standard du simulateur, dans cet ordre exact.
const SIMVARS = [
  ['ias', 'AIRSPEED INDICATED', 'knots'],
  ['alt', 'INDICATED ALTITUDE', 'feet'],
  ['agl', 'PLANE ALT ABOVE GROUND', 'feet'],
  ['vs', 'VERTICAL SPEED', 'feet per minute'],
  ['onGround', 'SIM ON GROUND', 'bool'],
  ['gs', 'GROUND VELOCITY', 'knots'],
  ['eng1', 'GENERAL ENG COMBUSTION:1', 'bool'],
  ['eng2', 'GENERAL ENG COMBUSTION:2', 'bool'],
  ['n1_1', 'TURB ENG N1:1', 'percent'],
  ['n1_2', 'TURB ENG N1:2', 'percent'],
  ['zulu', 'ZULU TIME', 'seconds'],
  ['slp', 'SEA LEVEL PRESSURE', 'millibars'],
  ['parkBrake', 'BRAKE PARKING POSITION', 'bool'],
  ['gearPos', 'GEAR CENTER POSITION', 'percent over 100'],
  ['rev1', 'TURB ENG REVERSE NOZZLE PERCENT:1', 'percent'],
  ['spoilers', 'SPOILERS LEFT POSITION', 'percent over 100'],
  ['accel', 'ACCELERATION BODY Z', 'feet per second squared'],
  ['xpdr', 'TRANSPONDER CODE:1', 'Bco16'],
];

const DEF_STATE = 1;
const DEF_TITLE = 2;
const REQ_STATE = 1;
const REQ_TITLE = 2;
let nextTempDef = 100;

class Sim extends EventEmitter {
  constructor(log) {
    super();
    this.log = log || (() => {});
    this.handle = null;
    this.connected = false;
    this.lvars = [];
    this.state = {};
    this.title = '';
    this._timer = null;
    this._retry = null;
    this._stopped = false;
    this._writeDefs = new Map();
    this._events = new Map();
  }

  setLvars(names) {
    this.lvars = Array.from(new Set(names));
  }

  start() {
    this._stopped = false;
    this._connect();
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._retry);
    clearInterval(this._timer);
    try { if (this.handle) this.handle.close(); } catch {}
  }

  async _connect() {
    if (this._stopped) return;
    try {
      // délai maximum : sinon une connexion bloquée (simu en chargement) ne serait jamais relancée
      const { recvOpen, handle } = await Promise.race([
        open('Copilote Fenix', Protocol.KittyHawk),
        new Promise((_, rej) => setTimeout(() => rej(new Error('pas de réponse du simulateur')), 15000)),
      ]);
      this.handle = handle;
      this.log(`SimConnect connecté : ${recvOpen.applicationName}`);
      this._define();
      handle.on('simObjectData', (d) => this._onData(d));
      // exceptions : pendant le chargement (menu du simu, avion pas encore là), MSFS refuse les demandes ; on le note une fois
      this._exc = 0; this._excAt = 0;
      handle.on('exception', (e) => {
        this._exc++;
        if (Date.now() - this._excAt > 60000) { this._excAt = Date.now(); this.log(`SimConnect : demande refusée (exception ${e.exception}, normal pendant le chargement du simu)`); }
      });
      this._lastData = Date.now();
      const down = (why) => {
        if (this.handle !== handle) return;
        this.log('SimConnect déconnecté' + (why ? ' : ' + why : '') + ' — nouvel essai toutes les 5 s');
        try { handle.close(); } catch {}
        this.handle = null;
        clearInterval(this._timer);
        this._setConnected(false);
        this._scheduleRetry();
      };
      handle.on('quit', () => down('simulateur fermé'));
      handle.on('close', () => down('liaison fermée'));
      handle.on('error', (e) => down(e && e.message));
      this._down = down;
      this._setConnected(true);
      this._timer = setInterval(() => this._request(), 250);
    } catch (e) {
      this._setConnected(false);
      this._scheduleRetry();
    }
  }

  _scheduleRetry() {
    if (this._stopped) return;
    clearTimeout(this._retry);
    this._retry = setTimeout(() => this._connect(), 5000);
  }

  _setConnected(v) {
    if (this.connected !== v) {
      this.connected = v;
      this.emit('connection', v);
    }
  }

  _define() {
    const h = this.handle;
    for (const [, name, unit] of SIMVARS) {
      h.addToDataDefinition(DEF_STATE, name, unit, SimConnectDataType.FLOAT64);
    }
    for (const lv of this.lvars) {
      h.addToDataDefinition(DEF_STATE, `L:${lv}`, 'number', SimConnectDataType.FLOAT64);
    }
    h.addToDataDefinition(DEF_TITLE, 'TITLE', null, SimConnectDataType.STRING256);
    this._titleCounter = 0;
    this._events = new Map(); // à refaire après chaque reconnexion
    this._writeDefs = new Map(); // idem pour les écritures de variables L:
  }

  _request() {
    if (!this.handle) return;
    // surveillance : plus aucune donnée depuis 20 s alors que l'avion répondait → on relance la connexion
    if (this._gotData && Date.now() - this._lastData > 20000 && this._down) { this._gotData = false; this._down('plus de données depuis 20 s'); return; }
    try {
      this.handle.requestDataOnSimObject(REQ_STATE, DEF_STATE, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.ONCE);
      if (this._titleCounter++ % 20 === 0) {
        this.handle.requestDataOnSimObject(REQ_TITLE, DEF_TITLE, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.ONCE);
      }
    } catch (e) {
      this.log('SimConnect : demande refusée ' + e.message);
    }
  }

  _onData(d) {
    if (d.requestID === REQ_TITLE) {
      this.title = d.data.readString256();
      return;
    }
    if (d.requestID !== REQ_STATE) return;
    this._lastData = Date.now(); this._gotData = true;
    const s = {};
    for (const [key] of SIMVARS) s[key] = d.data.readFloat64();
    s.lv = {};
    for (const lv of this.lvars) s.lv[lv] = d.data.readFloat64();
    s.onGround = s.onGround > 0.5;
    s.parkBrake = s.parkBrake > 0.5;
    s.enginesRunning = (s.eng1 > 0.5 ? 1 : 0) + (s.eng2 > 0.5 ? 1 : 0);
    s.title = this.title;
    s.t = Date.now();
    this.state = s;
    this.emit('state', s);
  }

  /** Écrit une variable L: par SimConnect (définition de données dédiée). */
  writeLvar(name, value) {
    if (!this.handle) throw new Error('simulateur non connecté');
    let def = this._writeDefs.get(name);
    if (!def) {
      def = nextTempDef++;
      this.handle.addToDataDefinition(def, `L:${name}`, 'number', SimConnectDataType.FLOAT64);
      this._writeDefs.set(name, def);
    }
    const buf = new RawBuffer(8);
    buf.writeFloat64(value);
    this.handle.setDataOnSimObject(def, SimConnectConstants.OBJECT_ID_USER, { buffer: buf, arrayCount: 0, tagged: false });
  }

  // Événement standard du simulateur (ex. XPNDR_SET pour le code transpondeur, en BCD).
  sendEvent(name, value) {
    if (!this.handle) throw new Error('simulateur non connecté');
    let id = this._events.get(name);
    if (id === undefined) {
      id = 500 + this._events.size;
      this.handle.mapClientEventToSimEvent(id, name);
      this._events.set(name, id);
    }
    this.handle.transmitClientEvent(SimConnectConstants.OBJECT_ID_USER, id, value, 1, EventFlag.EVENT_FLAG_GROUPID_IS_PRIORITY);
  }

  readLvar(name) {
    const v = this.state.lv ? this.state.lv[name] : undefined;
    return Number.isFinite(v) ? v : null;
  }
}

module.exports = { Sim, SIMVARS };
