# Copilote Fenix — version test

Copilote virtuel pour **Microsoft Flight Simulator 2024** (PC) : profil Fenix A320 complet et iniBuilds A350-900 V2 expérimental. Le profil actif est détecté automatiquement.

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

1. Lance MSFS 2024 avec le Fenix A320 ou l’iniBuilds A350-900 V2.
2. Lance le Copilote : le profil détecté et les indicateurs propres à l’avion s’affichent. Si l’A350 est candidat, confirme la V2 ; le profil expérimental n’effectue aucune action automatique en vol.
3. En cas de souci : Réglages › **Ouvrir le journal**, et envoie le fichier.

## Développement

```
npm install
npm start        # lance l'appli
npm test         # tests (lecture MCDU + vol complet accéléré)
npm run dist     # installateur Windows (sur Windows)
```

Le profil de l'avion (variables et valeurs des commandes) est dans `src/profiles/fenix-a320.json`.

## Test.22 (simulation uniquement)

- Checklists à réponses attendues : mesures conformes, écarts et confirmations manuelles distincts. Aucune action sur l’avion par la checklist ; si la lecture est impossible, vérifier soi-même puis confirmer explicitement. Les réponses vocales anglaises utilisent le modèle Vosk existant et l’écoute est suspendue pendant la propre voix du copilote.
- Surveillance d’approche : indications disponibles à 1000/500 ft et nouveaux écarts persistants ; critères partiels, jamais une certification d’approche stabilisée. La vitesse n’est comparée que si VAPP récente lue sur PERF APPR, LOC/GS seulement si les indications et la piste ATC concordent. Aucune commande automatique de remise de gaz.
- Rotations et changements de piste : anciennes questions invalidées ; gestes vérifiés et sans répétition si la position est déjà correcte.
- LAT Charts : dans LAT Charts 0.4, exporter le plan LAT JSON puis l’importer dans le copilote. Comparaison des affectations ATC LAT sur le même trajet ; l’identité exacte OFP et le type d’approche ne sont pas prouvés par le fichier. Toute nouvelle rotation nécessite un nouvel export.
- Débrief local (12 rapports réels / 300 événements maximum par vol), vols de démonstration séparés, données jamais envoyées.

Les essais unitaires et d’interface simulent les données ; l’essai sur le Fenix réel dans MSFS reste nécessaire.

### Voix naturelle locale (version test.26)

Dans Réglages → Voix et sons, choisir Kokoro, puis installer explicitement le pack officiel (environ 128 Mo téléchargés). Les voix anglaises George et Emma sont calculées sur le CPU du PC et fonctionnent ensuite sans Internet, clé API ou abonnement. Azure demeure le moteur par défaut des installations existantes, et le mode local ne bascule jamais automatiquement sur Azure. L'installateur du Copilote ne contient pas les binaires ni le modèle tiers : ils sont téléchargés, vérifiés et installés séparément. Consulter [la notice des composants tiers](src/core/local-voice-notice.txt), qui décrit notamment les licences Kokoro Apache-2.0 et eSpeak NG GPL-3.0 ou ultérieure.

La première préparation prend du temps selon le processeur. Les annonces courtes fixes sont pré-calculées lorsque possible et mises en cache ; les annonces dynamiques ne sont pas conservées sur disque et les annonces sonores périmées sont abandonnées, sans modifier la logique de vol ni les délais de décision du pilote.

### Profil iniBuilds A350-900 V2 (Test.27, lecture seule)

Le Copilote propose un profil d’observation indépendant : indications standard SimConnect vérifiées quant à leur fraîcheur, annonces et phases fondées sur ces mesures, suggestions manuelles de checklist. Un titre qui mentionne A350-900 peut être un candidat ; confirmer iniBuilds et la version V2 dans iniManager si nécessaire. A350-1000, ULR, variante V1 explicitement indiquée et titres contradictoires sont exclus. Aucune commande, LVAR, MCDU, FMS, TOD, V1/VR, APPR ou action automatique n’est proposée sur l’A350. Le profil Fenix, ses réglages d’automatisation et sa préférence voix/sons restent séparés. Le profil consultatif conserve sa préférence voix/sons dans un fichier local distinct ; le pack vocal Kokoro peut servir aux deux profils sans réinstallation. Le diagnostic JSON local exporte des indications standard et les capacités de l’API sans clés, position GPS ni chemins personnels. Validation MSFS avec l’A350 V2 à réaliser.

### Test.28 : manipulations A350 expérimentales au parking

La liste LVAR V2 constructeur n’est pas encore publiée ; les mappings V1 ou Fenix ne sont jamais réutilisés. [Réponse iniBuilds](https://forum.inibuilds.com/topic/43420-updated-lvar-list/).

- Au parking (avion arrêté, moteurs coupés, frein serré confirmé par MSFS), confirmer la version V2 puis choisir **Activer le test NAV au parking**. Le seul geste candidat est NAV ON/OFF standard [SDK MSFS](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/key-events/aircraft-electrical-events/).
- Tester un changement depuis l’état opposé : le circuit NAV doit exister, les deux indications MSFS concorder et deux lectures fraîches après envoi confirmer la cible. Confirmer visuellement le sélecteur ET l’effet externe ; un retour MSFS seul n’est pas une preuve du cockpit iniBuilds. Le test doit être qualifié dans la session courante.
- Après qualification de NAV ON, **Préparation au parking · une fois** applique ce seul feu si nécessaire. Pour limiter les répétitions : au plus deux envois ON et un OFF dans la session d’identité, toujours à partir d’une transition confirmée. Désactivation automatique sur déplacement, perte d’identité, pause, défaut de retour et délai. STOP désactive seulement les futurs gestes, sans annuler les gestes déjà transmis.
- **Relevé manuel** : arrêter le test NAV, choisir un système et capturer avant/après une action effectuée manuellement au parking, si possible dans cette situation. Exporter le diagnostic JSON local ; les différences d’indications génériques et noms InputEvents ne constituent pas une preuve de mapping V2. Aucun accès aux données personnelles, aucune transmission Internet.

Aucun train, volet, FCU, APPR, APU, MCDU ou action en vol automatique n’est activé pour l’A350. Le profil Fenix et ses automations restent distincts. Validation réelle sur MSFS A350 V2 requise.

### Test.29 : accueil multi-profils

Lance MSFS 2024 avec un avion compatible. Sans avion chargé, l’accueil affiche les profils pris en charge ; la lecture MCDU et les commandes Fenix sont réservées au profil Fenix actif ou à sa démo. L’A350 V2 conserve strictement ses fonctionnalités expérimentales Test.28. Aucun changement de geste, de profil, d’installateur ou de canal de mise à jour.

### Test.30 : préparation et surveillance consultatives (simulation)

- **En vol → Briefing SimBrief · Surveillance LAT** : saisir ton alias Navigraph ou identifiant SimBrief puis importer explicitement le dernier OFP. Aucun polling SimBrief, aucune conservation de l'alias ; le JSON SimBrief compatible est aussi importable localement hors ligne. Un OFP doit préciser un type avion, un indicatif, les deux aéroports et une date de génération de moins de 12 h ; une date future est refusée. Les pistes et l'altitude initiale ne sont affichées que si fournies. [Documentation officielle SimBrief](https://forum.navigraph.com/t/fetching-a-users-latest-ofp-data/5297).
- Cocher la lecture à l'import ou demander une lecture lorsque la voix configurée est disponible ; le pack Kokoro fonctionne hors ligne avec le fichier JSON. Azure conserve ses paramètres et son éventuel quota. Le texte est anglais pour les voix locales existantes. Pour préserver toutes les annonces en vol et le moteur Fenix, lire **avant de connecter MSFS**, sans activité ATC. La voix locale lit de courts segments successifs afin de respecter la limite du moteur existant ; le texte complet reste disponible en simulateur. Une lecture maximum par OFP dans la session ; une synthèse devenue obsolète est ignorée. Si non disponible, le texte du briefing reste lisible.
- **Surveillance** : opt-in, confirmer le vol actuellement piloté et l'usage de LAT ATC seul. Comparaison exacte indicatif, départ, arrivée, horodatage OFP, rotation ATC, identité et trames de simulation fraîches. Désactivation si changement, pause, identité/connexion perdue ou autre contrôleur détecté. Ne jamais interpréter une attente, une descente à discrétion, un FL sans indication d'altitude pression, une affectation remplacée ou une ambiguïté. Rappels visuels prudents après observations distinctes persistantes (extension indiquée du train central en montée après clairance initiale ; altitude indiquée inférieure à une clairance explicite d'altitude en descente, calage QNH non vérifié). Un rappel par clairance, aucun collationnement, commande, réglage ou requête ATC supplémentaire ; une absence de rappel n'est jamais une certification.
- **PMDG 777-300ER** : reconnaissance du titre MSFS contenant constructeur et modèle précis (B77W/777-300ER), autres 777 et titres contradictoires exclus. [Produit PMDG](https://pmdg.com/pmdg-777-300er-for-msfs-2020-2024/). Indications du [SDK MSFS](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simvars/simulation-variables/) seulement : IAS/GS, altitude/vitesse verticale, sol et indication du train central ; aucune correspondance SDK PMDG propriétaire ni FMS/MCP/EICAS vérifiée. Aucune commande, checklist automatique ou prise de contrôle ; le profil Fenix et ses canaux de commande restent séparés.
- **iniBuilds A350-900 V2** : conserver les tests de parking Test.28 et le relevé générique avant/après ; aucune nouvelle écriture. [Le Community Manager iniBuilds indiquait le 20 décembre qu'il demanderait une liste LVAR V2 actualisée](https://forum.inibuilds.com/topic/43420-updated-lvar-list/). Aucune interface FMS/TOD V2 corroborée : le relevé manuel au parking permet de déclarer si le TOD est visible et, uniquement s'il est affiché, sa distance facultative. Ce relevé est explicitement déclaré par le pilote, sans mesure automatique, aucune estimation ajoutée ni commande de descente. L'export diagnostic local le distingue des données génériques. Aucune lecture de données FMS non confirmée.
- Les fichiers du moteur, des contrôles et des profils existants restent identiques. Les validations automatisées ne remplacent pas un vol d'essai avec chaque avion dans MSFS.


### Test.32 — iFly 737 MAX 8 (MSFS 2024, lecture seule)

- Détection du titre SimConnect **iFly + MAX 8/B38M**, trame fraîche et identité non ambiguë. Asobo, PMDG, autres MAX/737 et titres contradictoires exclus ; la présence de SP1 n'est pas prouvée par TITLE.
- Phase observée (IAS, GS, altitude, AGL, vitesse verticale, sol et indications moteurs/train) et annonces consultatives issues de transitions corroborées. Aucune action sur le simulateur, aucune annonce automatique V1/Rotate. Vérifications manuelles propres au MAX, pas de checklist cochée automatiquement.
- [SDK iFly v1.5 officiel (MSFS 2020/2024)](https://www.flight1.com/products.asp?pid=iflymax8&vid=flt1sf) : document *Software Development Kit.pdf*, archive [MSFS_MAX8_SDK_v1.5.zip](https://files.100megabyte.com/ifly/MSFS_MAX8_SDK_v1.5.zip), SHA256 `a46e5cb843d2d8ba791af4b58d2b545f46ee18d437a5bb0f0a99d21656bf6c55`. V1/VR/V2, flaps départ/arrivée et VREF déclarés par les six LVAR documentées lecture seule ; les valeurs négatives/absentes ou les triplets incohérents restent non renseignés. Les valeurs sont brutes et leurs unités/échelle doivent être confirmées sur SP1 : aucune vitesse calculée ou déclaration de performance vérifiée. Le SDK et ses binaires ne sont pas inclus ; uniquement les noms documentés via [SimConnect AddToDataDefinition](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/api-reference/events-and-data/simconnect_addtodatadefinition/), avec titre de même réponse et époque, lecture limitée au profil exact, deux échantillons distincts concordants et contrôle du délai. L'index de poignée de volets est une indication SimConnect générique, pas l'angle réel ou un réglage FMC.
- CG, trim de décollage calculé, SEL TEMP, MCP/FMC/TOD et commandes : non vérifiés. Aucun accès à la mémoire native ou aux messages SDK. Voix et sons iFly stockés séparément ; aucune commande Fenix/A350/PMDG n'est réutilisée. Les capacités et la signification des valeurs doivent être validées dans MSFS 2024 avec l'iFly SP1 installé.
