# 🦊 Team Manager eSport

*[English version](README.en.md)*

**Team Manager eSport** (« tme. ») est l'application gratuite des équipes amateurs de League of Legends : joueurs, capitaines et coachs y trouvent les stats de chacun, les pools de champions de la semaine, le planning, la discussion et le vocal, la préparation de draft, les fiches du coach, des mini-jeux d'entraînement et un overlay facultatif en jeu.

- Site et téléchargement : **https://toka120.github.io/fire-team-lol/** ([English](https://toka120.github.io/fire-team-lol/en/))
- [Conditions d'utilisation](https://toka120.github.io/fire-team-lol/conditions.html) · [Politique de confidentialité](https://toka120.github.io/fire-team-lol/confidentialite.html)
- Gratuit, sans publicité, sans compte ni mot de passe. Windows 10 et 11, avec une version navigateur et téléphone.
- En français et en anglais (Paramètres › Langue · Language). Les traductions se trouvent dans [`tools/i18n`](tools/i18n/LISEZ-MOI.md).

FIRE reste le nom de l'équipe et de la structure qui a vu naître l'app (équipes FIRE et MEJAÏ CLICK).

## Les applications

| App | Rôle | Téléchargement |
|---|---|---|
| **Team Manager eSport Launcher** | Installe, met à jour et lance les trois apps | [FIRE-Launcher-Setup.exe](https://github.com/Toka120/fire-team-lol/releases/download/launcher/FIRE-Launcher-Setup.exe) (aussi sur le Microsoft Store) |
| **Team Manager eSport** | L'app de l'équipe | Par le launcher, ou [installeur seul](https://github.com/Toka120/fire-team-lol/releases/latest/download/FIRE-LoL-Setup.exe) / [version portable](https://github.com/Toka120/fire-team-lol/releases/latest/download/FIRE-LoL-Portable.exe) |
| **TMe Kiting** | Entraînement à l'attaque-déplacement, à l'esquive et au Flash | Par le launcher |
| **TMe Listen** | Apprendre à reconnaître les sons du jeu | Par le launcher |
| **Version navigateur et téléphone** | Une grande partie de l'app, sans installation | [Navigateur](https://toka120.github.io/fire-team-lol/app/m/?pc) · [Téléphone](https://toka120.github.io/fire-team-lol/m/) |

Windows peut afficher « Windows a protégé votre ordinateur » (application non signée) : clique sur **Informations complémentaires** puis **Exécuter quand même**.

## Pour commencer

1. Installe le launcher, puis **Team Manager eSport** depuis le launcher.
2. Au premier lancement, entre le **code** donné par le staff de ton équipe (code d'équipe, de remplaçant, de chef d'équipe ou de coach). Sans code, la version de base reste utilisable ; une clé Premium, offerte par le créateur, en débloque une partie.
3. Les stats, les fiches et les nouveautés se mettent à jour à chaque ouverture, et les apps se mettent à jour toutes seules.

## Les fonctions

- **Stats et progression** : win rate, parties classées jour par jour, champions, points forts et points à travailler, lus sur [dpm.lol](https://dpm.lol) (bientôt sur l'API Riot Games).
- **POOL** : chaque semaine, le coach fixe les champions obligatoires et un objectif de parties ; chaque joueur tient sa tierlist et ses envies (« Ce que j'aime jouer »).
- **Planning** : disponibilités, entraînements, scrims, réservations de coaching.
- **Discussion, forum, boîte à idées, vocal et partage d'écran** entre membres.
- **Draft** : compositions, matchups, et pendant la sélection des champions, import des runes recommandées.
- **Coaching** : fiches et messages du coach (rédaction possible par IA avec la clé du coach), guides « Lanes et principes », parcours et quiz.
- **Overlay en jeu** (rubrique du menu ; facultatif, transparent, déplaçable) : runes pendant la draft et le chargement, build complet en partie avec les % de choix et de victoire, tableau des joueurs de la partie (Alt+Maj+S). Raccourcis : Alt+Maj+O (mode clic), Alt+Maj+H (masquer).
- **Clips**, **profil et boutique** (apparences débloquées avec des Braises gagnées en jouant, rien à acheter), **mini-jeux**.

## Règles Riot Games

Team Manager eSport respecte les [règles des développeurs de Riot Games](https://developer.riotgames.com/policies/general) :

- aucune fonction payante, aucun jeu d'argent ; les Braises ne s'achètent pas et ne se convertissent pas en argent ;
- Riot ID (nom#tag) partout, aucune estimation de MMR ou d'ELO, aucun joueur caché identifié ;
- l'overlay ne révèle aucun joueur pendant la sélection des champions et n'affiche aucun minuteur (sorts, jungle, ultimes) ni alerte de pic de puissance ; il ne lit jamais la mémoire du jeu et ne modifie aucun fichier ;
- l'API du client League (LCU) est utilisée en local, en lecture seule, sauf à la demande du joueur (import d'une page de runes, regarder la partie d'un coéquipier) ;
- les images des champions, objets et sorts sont chargées depuis Data Dragon, le service officiel de Riot Games ;
- la future clé de l'API Riot Games restera sur un serveur relais : elle ne sera jamais intégrée aux applications.

## Données et sécurité

Le détail est dans la [politique de confidentialité](https://toka120.github.io/fire-team-lol/confidentialite.html). En résumé :

- les contenus privés des équipes (fiches, planning, pools, discussion, clips partagés, rapports de bug) sont chiffrés en AES-256-GCM avec une clé tirée du code de l'équipe, dans le dépôt de données `Toka120/fire-lol-data` et le dossier [`coach/`](coach) ;
- les codes ne sont jamais stockés : seules leurs empreintes scrypt sont publiées ;
- les clés du coach (IA, GitHub) restent sur son ordinateur, chiffrées par Windows ;
- le vocal passe de PC à PC et n'est jamais enregistré.

## Pour le créateur et les développeurs

### Publication

L'app est compilée par GitHub Actions à chaque modification du dossier `app/` et publiée dans les Releases sous la version de `app/package.json`. Le launcher est compilé depuis `launcher/` (release `launcher`), TMe Kiting et TMe Listen depuis `apps/` (release `apps`, manifeste `launcher/apps.json` mis à jour automatiquement). La version téléphone et navigateur se construit avec `cd web && node build.mjs`.

### Numérotation des versions

Règle fixée par le créateur, pour toujours (app et launcher) : le dernier chiffre va de 1 à 99, puis le chiffre du milieu augmente et le dernier repart à 0.
Exemple : 2.0.98 → 2.0.99 → **2.1.0** → 2.1.1 … 2.1.99 → **2.2.0**. Jamais de 2.x.100.
(Exception historique : 2.0.100 et 2.0.101 sont sorties avant cette règle ; la suivante est 2.1.0.)

### Configuration de l'équipe

Tout est dans [`joueurs.json`](joueurs.json), relu par l'application à chaque lancement :
- `objectif` : date de début (`debut`) et nombre de games (`games`) sur le pool ;
- `joueurs` : rôle, pseudo, lien dpm.lol (`slug`) et champions du pool (`pool_ids`, noms dpm.lol sans espace, ex. `MissFortune`) ;
- `code_scrypt` et `coach_scrypt` : les empreintes (scrypt) du code d'équipe et du code coach ; les codes eux-mêmes ne sont jamais stockés ici ;
- `fiches_salt` : sert à tirer la clé de chiffrement des fiches du coach (le changer rend les anciennes fiches illisibles) ;
- `derniere_version` : affiche un bandeau « nouvelle version » dans les applications plus anciennes.

Le contenu des « Lanes et principes » est dans [`guides.json`](guides.json), généré par `python3 tools/build_guides.py` à partir de `tools/contenu.py` et `tools/schemas.py`.

### Contenu du dépôt

| Fichier ou dossier | Rôle |
|---|---|
| `index.html`, `en/` | Le site (français et anglais), publié avec GitHub Pages |
| `conditions.html`, `terms.html` | Conditions d'utilisation (français, anglais) |
| `confidentialite.html`, `privacy.html` | Politique de confidentialité (français, anglais) |
| `legal.css` | Style commun du site et des pages légales |
| `app/` | L'application Windows (Electron) ; `app/overlay/` pour l'overlay en jeu |
| `launcher/` | Team Manager eSport Launcher |
| `apps/` | TMe Kiting et TMe Listen |
| `web/`, `app/m/`, `m/` | Version navigateur et téléphone |
| `joueurs.json`, `guides.json`, `patchnotes.json` | Configuration, guides et notes de version lus par l'app |
| `coach/` | Fiches et accès chiffrés de l'équipe |
| `tools/` | Générateurs de contenu (guides, schémas, puzzles) |
| `Installer FIRE LoL.bat` / `installer-windows.ps1` | Ancien lanceur : le raccourci ouvre maintenant la page de téléchargement |
| `Desinstaller FIRE LoL.bat` / `desinstaller-windows.ps1` | Retire le raccourci de l'ancien lanceur |

## Contact

Dans l'app : **Paramètres › Signaler un bug**. En ligne : l'onglet [Issues](https://github.com/Toka120/fire-team-lol/issues) de ce dépôt.

---

*Team Manager eSport isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.*
