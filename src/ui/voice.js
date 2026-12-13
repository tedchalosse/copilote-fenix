'use strict';
// Reconnaissance vocale hors ligne (Vosk, modèle anglais) limitée aux ordres du copilote.
window.CopiloteVoice = (() => {
  // phrase prononcée → ordre envoyé au copilote
  const PHRASES = {
    'gear up': 'gear up', 'gear down': 'gear down',
    'flaps zero': 'flaps 0', 'flaps one': 'flaps 1', 'flaps two': 'flaps 2', 'flaps three': 'flaps 3', 'flaps full': 'flaps full',
    'arm spoilers': 'spoilers arm', 'spoilers arm': 'spoilers arm', 'disarm spoilers': 'spoilers disarm',
    'landing lights on': 'landing lights on', 'landing lights off': 'landing lights off',
    'seat belts on': 'seatbelts on', 'seat belts off': 'seatbelts off',
    'set standard': 'set standard', 'standard': 'set standard', 'set q n h': 'set qnh',
    'a p u start': 'apu start', 'start a p u': 'apu start', 'a p u off': 'apu off',
    'auto brake low': 'autobrake low', 'auto brake medium': 'autobrake medium', 'auto brake max': 'autobrake max',
    'activate approach phase': 'activate approach phase',
    'check approach performance': 'check perf appr',
    'taxi clearance received': 'taxi clearance received',
    'after start flow': 'after start flow', 'line up flow': 'line up flow',
    'after landing flow': 'after landing flow', 'shutdown flow': 'shutdown flow',
    'before start checklist': 'checklist before start', 'after start checklist': 'checklist after start',
    'before take off checklist': 'checklist before takeoff', 'after take off checklist': 'checklist after takeoff',
    'approach checklist': 'checklist approach', 'landing checklist': 'checklist landing',
    'after landing checklist': 'checklist after landing', 'parking checklist': 'checklist parking',
    'checked': 'checked', 'check': 'checked', 'yes': 'yes', 'affirm': 'yes', 'go ahead': 'yes',
    'no': 'no', 'negative': 'no', 'standby': 'no',
  };

  let model = null;
  let rec = null;
  let stream = null;
  let audioCtx = null;
  let node = null;
  let listeningUntil = 0;
  let continuous = false;
  let onCommand = () => {};
  let onHeard = () => {};
  let onListen = () => {};

  async function init(url, handlers) {
    onCommand = handlers.onCommand || onCommand;
    onHeard = handlers.onHeard || onHeard;
    onListen = handlers.onListen || onListen;
    if (!window.Vosk) throw new Error('module vocal absent');
    if (!model) model = await window.Vosk.createModel(url);
    if (!stream) {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      audioCtx = new AudioContext();
      const src = audioCtx.createMediaStreamSource(stream);
      node = audioCtx.createScriptProcessor(4096, 1, 1);
      rec = new model.KaldiRecognizer(audioCtx.sampleRate, JSON.stringify([...Object.keys(PHRASES), '[unk]']));
      rec.on('result', (m) => handleText(m.result && m.result.text));
      node.onaudioprocess = (e) => {
        if (continuous || Date.now() < listeningUntil) {
          try { rec.acceptWaveform(e.inputBuffer); } catch {}
        }
      };
      src.connect(node);
      node.connect(audioCtx.destination);
    }
  }

  function handleText(text) {
    const t = String(text || '').trim();
    if (!t || t === '[unk]') return;
    onHeard(t);
    const cmd = PHRASES[t];
    if (cmd) {
      onCommand(cmd, t);
      if (!continuous) { listeningUntil = 0; onListen(false); }
    }
  }

  function listenFor(ms = 5000) {
    listeningUntil = Date.now() + ms;
    onListen(true);
    setTimeout(() => { if (Date.now() >= listeningUntil && !continuous) onListen(false); }, ms + 50);
  }

  function setContinuous(v) { continuous = !!v; onListen(continuous); }

  function stop() {
    continuous = false;
    listeningUntil = 0;
    try { if (node) node.disconnect(); } catch {}
    try { if (stream) stream.getTracks().forEach((t) => t.stop()); } catch {}
    try { if (audioCtx) audioCtx.close(); } catch {}
    stream = null; node = null; audioCtx = null; rec = null;
    onListen(false);
  }

  return { init, listenFor, setContinuous, stop, PHRASES, get ready() { return !!stream; } };
})();
