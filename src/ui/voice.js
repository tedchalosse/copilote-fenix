'use strict';
// Reconnaissance hors ligne limitée aux ordres et aux réponses de checklist anglais.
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

  // Réponses autonomes et non ambiguës : la ligne active décide de leur validité.
  // Les commandes explicites (« gear up », « set standard ») restent des ordres distincts.
  const RESPONSES = new Set([
    'completed', 'complete', 'removed', 'on auto', 'on', 'auto', 'nav', 'navigation',
    'checked', 'set', 'set both', 'both set', 'closed', 'idle', 'as required', 'zero',
    'confirmed', 'config set', 'configuration set', 'takeoff no blue', 'take off no blue',
    'no blue', 'advised', 'ta ra', 't a r a', 'up', 'retracted', 'standard',
    'qnh set', 'q n h set', 'landing no blue', 'down', 'landing config', 'landing configuration',
    'armed', 'disarmed', 'start', 'started', 'off', 'confirm manually',
  ]);
  const grammar = JSON.stringify([...new Set([...Object.keys(PHRASES), ...RESPONSES]), '[unk]']);

  let model = null;
  let rec = null;
  let stream = null;
  let audioCtx = null;
  let node = null;
  let listeningUntil = 0;
  let continuous = false;
  let checklistToken = null;
  let speaking = false;
  let resumeAt = 0;
  const listening = () => !speaking && Date.now() >= resumeAt && (continuous || Date.now() < listeningUntil);

  // Supprimer l'ancien recognizer invalide ses résultats déjà en file d'attente et ses
  // hypothèses partielles. Le modèle reste chargé. Nouvelle instance lors de chaque
  // question de checklist, début de PTT ou reprise après synthèse vocale.
  function clearRecognizer() {
    const old = rec; rec = null;
    try { old?.remove(); } catch {}
  }
  function replaceRecognizer() {
    clearRecognizer();
    if (!audioCtx || !model || speaking) return;
    const capturedToken = checklistToken;
    const active = new model.KaldiRecognizer(audioCtx.sampleRate, grammar);
    rec = active;
    active.on('result', m => {
      if (rec !== active || !listening() || capturedToken !== checklistToken) return;
      handleText(m.result && m.result.text, capturedToken);
    });
  }
  function setChecklistContext(value) {
    const next = typeof value === 'string' && /^cl-\d+-\d+$/.test(value) ? value : null;
    if (next === checklistToken) return;
    checklistToken = next;
    replaceRecognizer();
  }
  function setSpeaking(v) {
    if (speaking === !!v) return;
    speaking = !!v;
    if (speaking) { clearRecognizer(); onListen(false); }
    else {
      // Queue audio and hardware playback can leave a short audible tail.
      resumeAt = Date.now() + 350;
      replaceRecognizer();
      setTimeout(() => { if (!speaking && Date.now() >= resumeAt) onListen(listening()); }, 375);
    }
  }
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
      replaceRecognizer();
      node.onaudioprocess = (e) => {
        if (rec && listening()) {
          try { rec.acceptWaveform(e.inputBuffer); } catch {}
        }
      };
      src.connect(node);
      node.connect(audioCtx.destination);
    }
  }

  function handleText(text, capturedToken) {
    const t = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!t || t === '[unk]') return;
    onHeard(t);
    const cmd = capturedToken && RESPONSES.has(t) ? `checklist response ${capturedToken} ${t}` : (t === 'check' || t === 'checked' ? null : PHRASES[t]);
    if (cmd) {
      onCommand(cmd, t);
      if (!continuous) { listeningUntil = 0; clearRecognizer(); onListen(false); }
    }
  }

  function listenFor(ms = 5000) {
    listeningUntil = Date.now() + ms;
    replaceRecognizer();
    onListen(listening());
    setTimeout(() => { if (Date.now() >= listeningUntil && !continuous) onListen(false); }, ms + 50);
  }

  function setContinuous(v) { continuous = !!v; replaceRecognizer(); onListen(listening()); }

  function stop() {
    continuous = false;
    listeningUntil = 0;
    clearRecognizer();
    try { if (node) node.disconnect(); } catch {}
    try { if (stream) stream.getTracks().forEach((t) => t.stop()); } catch {}
    try { if (audioCtx) audioCtx.close(); } catch {}
    stream = null; node = null; audioCtx = null; rec = null;
    onListen(false);
  }

  return { init, listenFor, setContinuous, setChecklistContext, setSpeaking, stop, PHRASES, RESPONSES, get ready() { return !!stream; } };
})();
