'use strict';
// Une checklist n'agit jamais sur l'avion. Deux preuves sont distinguées : réponse pilote
// et mesure conforme. Une mesure absente n'est pas assimilée à un interrupteur sur OFF.
const { CHECKLISTS, responsesFor, normalize, evaluate } = require('./checklists');
const find = id => CHECKLISTS.find(d => d.id === id);
const token = cl => `cl-${cl.serial}-${cl.index}`;
function context(co, now) {
  const age = now - co.atcLatRecu;
  const st = co.atc === 'atclat' && Number.isFinite(age) && age >= 0 && age <= 2500 ? co.atcLat : null;
  return { paused: !!co.paused, phase: co.phase, landingFlaps: co.settings?.landingFlaps,
    landingAutobrake: co.settings?.autobrakeLanding, depQnh: st?.depQnh, arrQnh: st?.arrQnh };
}
const observe = (co, item, now = Date.now()) => evaluate(item, co.state, context(co, now), now);
function state(co) {
  const cl = co.checklist;
  if (!cl) return null;
  const def = find(cl.id);
  return { id: cl.id, name: cl.name, index: cl.index, token: cl.index < def.items.length ? token(cl) : null,
    items: def.items.map((it, i) => ({ c: it.c, r: it.r, result: cl.results[i]?.result || null,
      canCheck: !!it.check, response: cl.results[i]?.response || null,
      verification: cl.results[i]?.verification || null, detail: cl.results[i]?.detail || null,
      manualFallback: cl.results[i]?.manualFallback === true, answeredAt: cl.results[i]?.answeredAt || null })),
  };
}
function start(co, id) {
  const def = find(id);
  if (!def) return false;
  if (co.checklist) stop(co);
  co._checklistSerial = (co._checklistSerial || 0) + 1;
  co.checklist = { id, name: def.name, serial: co._checklistSerial, index: 0, results: def.items.map(() => null) };
  co.log(`Checklist ${def.name} : début`);
  co.say(`${def.name} checklist`, `Checklist ${def.name}`, 'info');
  return challenge(co);
}
function challenge(co) {
  const cl = co.checklist;
  if (!cl) return false;
  const def = find(cl.id), item = def.items[cl.index];
  if (!item) return false;
  const v = observe(co, item);
  // Manual fallback is offered only after a response and a fresh verification attempt failed.
  cl.results[cl.index] = { verification: v.status, detail: v.detail, result: null, manualFallback: false };
  co.say(`${item.c}?`, `Réponse attendue : ${item.r}${v.status === 'manual' ? ' (contrôle pilote)' : ''}`, 'checklist');
  co.emit('checklist', state(co));
  return true;
}
function answer(co, input = {}) {
  const cl = co.checklist;
  if (!cl) return false;
  // A token is required for every renderer answer; stale answers can't advance another line.
  if (!input || input.token !== token(cl)) return false;
  const def = find(cl.id), item = def.items[cl.index], prior = cl.results[cl.index];
  if (!item) return false;
  const voice = input.source === 'voice';
  const heard = voice ? normalize(input.response) : null;
  const manual = voice ? heard === 'confirm manually' : input.manual === true;
  if (voice && !manual && !responsesFor(item).includes(heard)) {
    // Avoid TTS loops if echo or a misrecognition reaches the backend. The challenge stays put.
    co.log(`Checklist ${def.name} / ${item.c} : réponse vocale non attendue « ${heard} »`);
    co.info(`Réponse non reconnue pour « ${item.c} » ; attendu : ${item.r}.`);
    return false;
  }
  if (manual && !prior?.manualFallback) {
    co.info('La confirmation manuelle est proposée uniquement si la vérification est indisponible.');
    return false;
  }
  const v = observe(co, item);
  if (v.status === 'mismatch') {
    // Never use a second click or a manual claim to mask actual contradictory simulator data.
    cl.results[cl.index] = { result: 'warn', verification: 'mismatch', detail: v.detail, manualFallback: false, blocked: true };
    co.log(`Checklist ${def.name} / ${item.c} : écart observé : ${v.detail}`);
    co.warn(`${item.c}, check ${item.r}.`, `${item.c} : ${v.detail}. Corrige puis réponds de nouveau.`);
    co.emit('checklist', state(co));
    return false;
  }
  if (v.status === 'unknown' && prior?.blocked && !v.partialMatch) {
    cl.results[cl.index] = { result: 'warn', verification: 'unknown', detail: `${v.detail} ; écart précédent non levé`, manualFallback: false, blocked: true };
    co.log(`Checklist ${def.name} / ${item.c} : écart précédent non levé par la mesure`);
    co.warn('Previous discrepancy not cleared.', `${item.c} : ${cl.results[cl.index].detail}. Reviens avec une mesure corrigée.`);
    co.emit('checklist', state(co));
    return false;
  }
  if (v.status === 'unknown' && !manual) {
    cl.results[cl.index] = { result: 'unknown', verification: 'unknown', detail: v.detail, manualFallback: true };
    co.log(`Checklist ${def.name} / ${item.c} : mesure non vérifiable : ${v.detail}`);
    co.say('Unable to verify. Confirm manually after checking.', `${v.detail}. Vérifie dans le cockpit, puis dis « Confirm manually » ou clique sur « Confirmer manuellement ».`, 'checklist');
    co.emit('checklist', state(co));
    return false;
  }
  // If a formerly unknown parameter is now readable, report the actual matching observation.
  const verified = v.status === 'verified';
  const response = voice ? heard : (manual ? 'confirm manually' : 'confirmation bouton');
  cl.results[cl.index] = { result: verified ? 'ok' : 'manual', verification: v.status, detail: v.detail,
    response, manualFallback: false, answeredAt: Date.now() };
  co.log(`Checklist ${def.name} / ${item.c} : ${verified ? 'mesure conforme' : 'confirmé par le pilote (non vérifié automatiquement)'} ; ${v.detail}`);
  cl.index++;
  if (cl.index < def.items.length) return challenge(co);
  const pub = state(co);
  const count = cl.results.filter(r => r.result === 'ok').length;
  co.say(`${def.name} checklist complete`, `Checklist ${def.name} terminée : ${count} mesure(s) conforme(s), ${cl.results.length - count} contrôle(s) pilote.`, 'info');
  co.emit('checklist', { ...pub, done: true });
  co.checklist = null;
  return true;
}
function stop(co) {
  if (!co.checklist) return false;
  co.log(`Checklist ${co.checklist.name} interrompue (ligne ${co.checklist.index + 1})`);
  co.checklist = null;
  co.emit('checklist', null);
  co.info('Checklist interrompue.');
  return true;
}
function command(co, c) {
  const m = /^checklist response (cl-\d+-\d+) (.+)$/.exec(c);
  if (!m) return c.startsWith('checklist response ') ? true : false;
  answer(co, { token: m[1], source: 'voice', response: m[2] });
  return true;
}
module.exports = { start, challenge, state, answer, stop, command };
