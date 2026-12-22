'use strict';
// Interface locale du Fenix A320 (service de données sur 127.0.0.1:8083, GraphQL).
// - écriture d'un interrupteur : mutation writeInt sur "system.switches.<NOM>"
// - lecture ponctuelle : query dataRef
// - écrans des MCDU : abonnement graphql-transport-ws sur aircraft.mcdu1.display / mcdu2.display

const http = require('http');
const { EventEmitter } = require('events');
const WebSocket = require('ws');

const HOST = '127.0.0.1';
const PORT = 8083;
const PATH = '/graphql';

function post(body, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(
      { host: HOST, port: PORT, path: PATH, method: 'POST', timeout: timeoutMs,
        headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } },
      (res) => {
        let chunks = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (chunks += c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`HTTP ${res.statusCode}`));
            return;
          }
          try {
            const json = JSON.parse(chunks);
            if (json.errors && json.errors.length) reject(new Error(json.errors[0].message || 'GraphQL'));
            else resolve(json.data);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

class FenixApi extends EventEmitter {
  constructor(log) {
    super();
    this.log = log || (() => {});
    this.ws = null;
    this.connected = false;
    this.screens = { 1: null, 2: null };
    this._retry = null;
    this._stopped = false;
  }

  static switchRef(name) {
    return name.includes('.') ? name : `system.switches.${name}`;
  }

  async writeInt(name, value) {
    const query = 'mutation ($name: String!, $value: Int!) { dataRef { writeInt(name: $name, value: $value) } }';
    await post({ query, variables: { name: FenixApi.switchRef(name), value: Math.round(value) } });
    return true;
  }

  async read(names) {
    const list = Array.isArray(names) ? names : [names];
    const parts = list.map((n, i) => `r${i}: dataRef(name: ${JSON.stringify(n)}) { value }`).join(' ');
    const data = await post({ query: `query { dataRef { ${parts} } }` });
    const out = {};
    list.forEach((n, i) => {
      const v = data && data.dataRef && data.dataRef[`r${i}`];
      out[n] = v ? v.value : undefined;
    });
    return Array.isArray(names) ? out : out[list[0]];
  }

  async readSwitch(name) {
    const v = await this.read(FenixApi.switchRef(name));
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  async ping() {
    try {
      await post({ query: 'query { settings { softwareVersion } }' }, 1500);
      return true;
    } catch {
      return false;
    }
  }

  /** Abonnement aux deux écrans MCDU. Se reconnecte tout seul. */
  start() {
    if(this.ws&&!this._stopped)return;
    this._stopped = false;
    this._connect();
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._retry);
    const ws=this.ws;this.ws=null;this.screens={1:null,2:null};this._setConnected(false);
    if(ws)ws.terminate();
  }

  _setConnected(v) {
    if (this.connected !== v) {
      this.connected = v;
      this.emit('connection', v);
    }
  }

  _connect() {
    if (this._stopped||this.ws) return;
    let ws;
    try {
      ws = new WebSocket(`ws://${HOST}:${PORT}${PATH}`, 'graphql-transport-ws');
    } catch (e) {
      this._scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.on('open', () => {
      if(this._stopped||this.ws!==ws)return;
      ws.send(JSON.stringify({ type: 'connection_init' }));
    });
    ws.on('message', (raw) => {
      if(this._stopped||this.ws!==ws)return;
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === 'connection_ack') {
        this._setConnected(true);
        ws.send(JSON.stringify({
          id: '1',
          type: 'subscribe',
          payload: {
            query: 'subscription ($names: [String!]!) { dataRefs(names: $names) { name value } }',
            variables: { names: ['aircraft.mcdu1.display', 'aircraft.mcdu2.display'] },
          },
        }));
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      } else if (msg.type === 'next') {
        const ref = msg.payload && msg.payload.data && msg.payload.data.dataRefs;
        const items = Array.isArray(ref) ? ref : ref ? [ref] : [];
        for (const it of items) {
          const side = it.name === 'aircraft.mcdu1.display' ? 1 : it.name === 'aircraft.mcdu2.display' ? 2 : 0;
          if (side) {
            this.screens[side] = typeof it.value === 'string' ? it.value : String(it.value || '');
            this.emit('screen', side, this.screens[side]);
          }
        }
      } else if (msg.type === 'error') {
        this.log('Fenix : erreur d\'abonnement MCDU ' + JSON.stringify(msg.payload).slice(0, 200));
      }
    });
    const onDown = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.screens = { 1: null, 2: null };
      this._setConnected(false);
      this._scheduleRetry();
    };
    ws.on('close', onDown);
    ws.on('error', () => { try { ws.terminate(); } catch {} onDown(); });
  }

  _scheduleRetry() {
    if (this._stopped) return;
    clearTimeout(this._retry);
    this._retry = setTimeout(() => this._connect(), 4000);
  }
}

module.exports = { FenixApi };
