'use strict';
// Lecture des services GSX Pro (variables L: publiées par GSX).
// États : 0 inconnu, 1 disponible, 2 indisponible, 3 ignoré, 4 demandé, 5 en cours, 6 terminé, 7 en fin.

const GSX_VARS = {
  couatl: 'FSDT_GSX_COUATL_STARTED',
  refueling: 'FSDT_GSX_REFUELING_STATE',
  catering: 'FSDT_GSX_CATERING_STATE',
  boarding: 'FSDT_GSX_BOARDING_STATE',
  departure: 'FSDT_GSX_DEPARTURE_STATE',
  deboarding: 'FSDT_GSX_DEBOARDING_STATE',
  pushStatus: 'FSDT_GSX_PUSHBACK_STATUS', // 0 = pas de tracteur, > 0 = tracteur attelé / repoussage en cours
};

const STATE_FR = { 0: '—', 1: 'Disponible', 2: 'Indisponible', 3: 'Ignoré', 4: 'Demandé', 5: 'En cours', 6: 'Terminé', 7: 'Se termine' };
const SERVICE_FR = { refueling: 'Avitaillement', catering: 'Catering', boarding: 'Embarquement', departure: 'Repoussage', deboarding: 'Débarquement' };

function readGsx(lv) {
  const g = {};
  for (const [k, name] of Object.entries(GSX_VARS)) {
    const v = lv ? lv[name] : null;
    g[k] = Number.isFinite(v) ? Math.round(v) : 0;
  }
  g.active = g.couatl > 0 || ['refueling', 'catering', 'boarding', 'departure', 'deboarding'].some((k) => g[k] >= 4);
  return g;
}

module.exports = { GSX_VARS, STATE_FR, SERVICE_FR, readGsx };
