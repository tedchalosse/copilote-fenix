'use strict';
// Réglage de sortie de cette application uniquement. Le micro garde son propre circuit.
window.OutputVolume = (() => {
  const slider = document.getElementById('outputVolume');
  const label = document.getElementById('outputValue');
  const button = document.getElementById('outputMute');
  const key = 'output-v1-' + document.title;
  let volume = 100, muted = false, master = null, speech = null;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Number.isInteger(saved?.volume) && saved.volume > 0 && saved.volume <= 100) {
      volume = saved.volume;
      muted = saved.muted === true;
    }
  } catch { /* Stockage indisponible ou réglage invalide */ }
  function apply(save) {
    const value = muted ? 0 : volume;
    slider.value = String(value);
    slider.setAttribute('aria-valuetext', value + ' %');
    label.textContent = value + ' %';
    button.setAttribute('aria-pressed', String(muted));
    button.title = muted ? 'Rétablir le son à ' + volume + ' %' : 'Couper le son';
    if (speech) speech.volume = value / 100;
    if (master) master.gain.value = value / 100;
    if (save) {
      try { localStorage.setItem(key, JSON.stringify({volume, muted})); } catch { /* Le réglage reste actif. */ }
    }
  }
  slider.addEventListener('input', () => {
    muted = Number(slider.value) === 0;
    if (!muted) volume = Number(slider.value);
    apply(true);
  });
  button.addEventListener('click', () => { muted = !muted; apply(true); });
  apply(false);
  return {
    output(ctx) {
      if (!master || master.context !== ctx) {
        master = ctx.createGain();
        apply(false);
        master.connect(ctx.destination);
      }
      return master;
    },
    attach(audio) { speech = audio; apply(false); },
    detach(audio) { if (speech === audio) speech = null; }
  };
})();
