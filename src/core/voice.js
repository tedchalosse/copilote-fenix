'use strict';
// Voix du copilote : les mêmes voix Microsoft Azure que le logiciel ATC.
// La clé Azure est reprise des réglages de l'ATC installé sur ce PC (ou saisie dans les Réglages).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Voix proposées pour le copilote (annonces en anglais, comme dans un vrai cockpit).
// Les voix « Multilingual » françaises parlent anglais avec l'accent français.
const COPILOT_VOICES = [
  { id: 'fr-FR-RemyMultilingualNeural', label: 'Rémy (français, accent français)' },
  { id: 'fr-FR-VivienneMultilingualNeural', label: 'Vivienne (française, accent français)' },
  { id: 'en-GB-RyanNeural', label: 'Ryan (anglais britannique)' },
  { id: 'en-US-GuyNeural', label: 'Guy (anglais américain)' },
  { id: 'en-US-DavisNeural', label: 'Davis (anglais américain)' },
  { id: 'en-GB-SoniaNeural', label: 'Sonia (anglaise britannique)' },
];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function ssml(text, voice, rate) {
  const xmlLang = voice.slice(0, 5);
  const inner = `<prosody rate="${rate || '+6%'}">${esc(text)}</prosody>`;
  const body = /Multilingual/.test(voice) ? `<lang xml:lang="en-US">${inner}</lang>` : inner;
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${xmlLang}"><voice name="${voice}">${body}</voice></speak>`;
}

// Réglages de l'ATC (même utilisateur Windows) : %APPDATA%\ATC\reglages.json
function atcSettingsFile(appData) {
  return path.join(appData, 'ATC', 'reglages.json');
}

function readAtcKey(appData) {
  try {
    const s = JSON.parse(fs.readFileSync(atcSettingsFile(appData), 'utf8'));
    if (s && s.azureKey) return { key: String(s.azureKey), region: String(s.azureRegion || 'francecentral') };
  } catch (e) { /* ATC absent ou sans clé */ }
  return null;
}

class Voice {
  constructor(dir, opts) {
    this.dir = path.join(dir, 'voix-cache');
    this.fetch = (opts && opts.fetch) || globalThis.fetch;
    this.key = '';
    this.region = 'francecentral';
    this.source = '';
    this.error = '';
  }

  setKey(key, region, source) {
    this.key = String(key || '').trim();
    this.region = String(region || 'francecentral').trim().toLowerCase().replace(/\s+/g, '');
    this.source = this.key ? source || 'réglages' : '';
  }

  get ready() { return !!this.key; }

  async speak(text, voice, rate) {
    if (!this.key || !text) return null;
    const body = ssml(text, voice, rate);
    const id = crypto.createHash('sha1').update(body).digest('hex');
    const file = path.join(this.dir, id + '.mp3');
    try { return fs.readFileSync(file); } catch (e) { /* pas encore en cache */ }
    const r = await this.fetch(`https://${this.region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': this.key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'Copilote-LAT',
      },
      body,
    });
    if (!r.ok) {
      this.error = r.status === 401 ? 'Clé Azure refusée : vérifie la clé et la région.' : r.status === 429 ? 'Quota Azure atteint pour le moment.' : `Azure a répondu ${r.status}.`;
      throw new Error(this.error);
    }
    this.error = '';
    const buf = Buffer.from(await r.arrayBuffer());
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(file, buf);
      this.trim();
    } catch (e) { /* cache impossible */ }
    return buf;
  }

  trim() {
    try {
      const files = fs.readdirSync(this.dir).map((f) => ({ f, t: fs.statSync(path.join(this.dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const x of files.slice(400)) fs.unlinkSync(path.join(this.dir, x.f));
    } catch (e) { /* rien */ }
  }
}

module.exports = { Voice, COPILOT_VOICES, ssml, readAtcKey, atcSettingsFile };
