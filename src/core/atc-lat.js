'use strict';
// Liaison avec le logiciel ATC (Les Ailes Tricolores) lancé sur le même PC.
// On lit chaque seconde ce que le contrôle a autorisé, et on peut lui faire une demande.

const http = require('http');
const { EventEmitter } = require('events');

const PORT = 47820;

function call(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
      host: '127.0.0.1', port: PORT, path, method, timeout: 1500,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
    }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { txt += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, json: JSON.parse(txt || '{}') }); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data || undefined);
  });
}

class AtcLat extends EventEmitter {
  constructor(log) {
    super();
    this.log = log || (() => {});
    this.connected = false;
    this.state = null;
    this.timer = null;
    this.generation = 0;
    this.polling = false;
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.poll(), 1000);
    this.poll();
  }

  stop() { clearInterval(this.timer); this.timer = null; this.generation++; this.polling = false; }

  async poll() {
    if (this.polling) return;
    this.polling = true;
    const generation = this.generation;
    try {
      const r = await call('GET', '/copilote/etat');
      if (generation !== this.generation) return;
      if (r.code !== 200 || r.json.app !== 'ATC') throw new Error('réponse inattendue');
      this.setConnected(true);
      this.state = r.json;
      this.emit('state', r.json);
    } catch (e) {
      if (generation === this.generation) this.setConnected(false);
    } finally {
      if (generation === this.generation) this.polling = false;
    }
  }

  setConnected(v) {
    if (this.connected === v) return;
    this.connected = v;
    if (!v) this.state = null;
    this.log(`ATC Les Ailes Tricolores ${v ? 'relié' : 'non relié'}`);
    this.emit('connection', v);
  }

  async request(kind, fl) {
    try {
      const r = await call('POST', '/copilote/demande', { kind, fl });
      return r.code === 200;
    } catch (e) {
      this.log('ATC : demande impossible ' + e.message);
      return false;
    }
  }
}

module.exports = { AtcLat, PORT };
