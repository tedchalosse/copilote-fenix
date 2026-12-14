'use strict';

const CHECKLISTS = [
  { id: 'pmdg-before-taxi', name: '777 · Avant roulage', items: [
    { c: 'Flight instruments', r: 'Réglés et recoupés' },
    { c: 'Takeoff speeds', r: 'V1 et VR confirmés', check: ({ speeds }) => speeds ? true : null },
    { c: 'Flight controls', r: 'Libres et vérifiés' },
    { c: 'Flaps', r: 'Position de décollage vérifiée', check: ({ panel }) => panel ? panel.flaps > 0 : null }
  ] },
  { id: 'pmdg-before-takeoff', name: '777 · Avant décollage', items: [
    { c: 'Takeoff briefing', r: 'Terminé' },
    { c: 'Flaps and trim', r: 'Vérifiés selon le FMC' },
    { c: 'MCP and runway', r: 'Recoupés avec la clairance' }
  ] },
  { id: 'pmdg-descent', name: '777 · Descente', items: [
    { c: 'Arrival briefing', r: 'Terminé' },
    { c: 'Approach and landing data', r: 'Piste, minima et VREF vérifiés' },
    { c: 'Landing configuration plan', r: 'Volets et freinage prévus' }
  ] },
  { id: 'pmdg-landing', name: '777 · Avant atterrissage', items: [
    { c: 'Landing gear', r: 'Sorti, indications des trois trains vérifiées au tableau de bord' },
    { c: 'Speedbrake', r: 'Position confirmée' },
    { c: 'Landing flaps', r: 'Position prévue affichée' }
  ] }
];

class PmdgChecklists {
  constructor({ state, publish, announce }) {
    this.state = state;
    this.publish = publish;
    this.announce = announce;
  }

  start(id) {
    const definition = CHECKLISTS.find(list => list.id === id);
    if (!definition) return false;
    this.active = { definition, index: 0 };
    this.challenge();
    return true;
  }

  snapshot(done = false) {
    if (!this.active) return null;
    const { definition, index } = this.active;
    return {
      name: definition.name, index, done,
      items: definition.items.map(({ c, r, check }, i) => ({
        c, r, canCheck: !!check && check(this.state()) === true, result: i < index ? 'ok' : ''
      }))
    };
  }

  challenge() {
    const item = this.active.definition.items[this.active.index];
    this.announce(item.c + '?', item.r, 'checklist');
    this.publish(this.snapshot());
  }

  answer() {
    if (!this.active) return false;
    const { definition, index } = this.active;
    const item = definition.items[index];
    if (item.check?.(this.state()) === false) {
      this.announce('Verify ' + item.c, 'Configuration détectée à vérifier. Confirme à nouveau après correction.', 'warn');
      this.publish(this.snapshot());
      return false;
    }
    this.active.index++;
    if (this.active.index === definition.items.length) {
      this.announce('Checklist complete', definition.name + ' terminée.', 'info');
      this.publish(this.snapshot(true));
      this.active = null;
    } else this.challenge();
    return true;
  }

  stop() {
    if (!this.active) return;
    this.active = null;
    this.publish(null);
  }
}

module.exports = { PmdgChecklists, CHECKLISTS };
