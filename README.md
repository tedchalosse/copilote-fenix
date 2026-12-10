# Copilote Fenix — version test

Copilote virtuel pour le **Fenix A320** dans **Microsoft Flight Simulator 2024** (PC).

## Ce qu'il fait

- **Annonces** : 100 kt, V1, Rotate, Positive climb, 1000 ft, Spoilers, Reverse green, Decel, 70 kt…
- **Gestes** : train, volets, spoilers, phares, consignes ceinture, altimètres STD / QNH, autobrake, APU.
- **Questions avec délai** : il demande (« Gear up? », « Flaps one? »…). Sans réponse, il le fait.
- **MCDU** : il lit le MCDU de droite (page F-PLN) pour le TOD, les paliers (S/C) et le point de décélération,
  et active la phase d'approche (PERF › ACTIVATE APPR PHASE › CONFIRM).
- **Checklists à deux voix** : il lit, tu réponds « Checked », il vérifie dans le simu quand c'est possible.
- **Mode ATC** : avec Beyond ATC (détecté tout seul), il ne monte jamais vers un palier sans ton feu vert.
- **Ordres** : boutons dans la fenêtre, ou à la voix en anglais (modèle hors ligne à télécharger une fois).
- **Vol de démonstration** : pour le voir travailler sans lancer le simulateur.

## Pour tester

1. Lance MSFS 2024 et le Fenix A320.
2. Lance Copilote Fenix : les pastilles en haut passent au vert (MSFS, interface Fenix, avion reconnu).
3. En cas de souci : Réglages › **Ouvrir le journal**, et envoie le fichier.

## Développement

```
npm install
npm start        # lance l'appli
npm test         # tests (lecture MCDU + vol complet accéléré)
npm run dist     # installateur Windows (sur Windows)
```

Le profil de l'avion (variables et valeurs des commandes) est dans `src/profiles/fenix-a320.json`.
