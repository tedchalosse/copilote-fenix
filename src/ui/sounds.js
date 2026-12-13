'use strict';
// Petits sons type cockpit, fabriqués à la volée (aucun fichier audio, aucune voix de synthèse).
window.CopiloteSounds = (() => {
  let ctx = null;
  const ac = () => (ctx = ctx || new AudioContext());

  function tone(freq, start, dur, gain = 0.18, type = 'sine') {
    const c = ac();
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, c.currentTime + start);
    g.gain.linearRampToValueAtTime(gain, c.currentTime + start + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + start + dur);
    o.connect(g).connect(window.OutputVolume.output(c));
    o.start(c.currentTime + start);
    o.stop(c.currentTime + start + dur + 0.05);
  }

  return {
    play(kind) {
      try {
        if (kind === 'callout') { tone(880, 0, 0.35); tone(660, 0.18, 0.45); }
        else if (kind === 'question') { tone(1046, 0, 0.5, 0.2); }
        else if (kind === 'warn') { tone(740, 0, 0.12, 0.2, 'triangle'); tone(740, 0.16, 0.12, 0.2, 'triangle'); tone(740, 0.32, 0.12, 0.2, 'triangle'); }
        else if (kind === 'checklist') { tone(1200, 0, 0.08, 0.12, 'square'); }
        else if (kind === 'listen') { tone(600, 0, 0.1, 0.12); tone(900, 0.1, 0.12, 0.12); }
      } catch (e) { /* audio indisponible */ }
    },
  };
})();
