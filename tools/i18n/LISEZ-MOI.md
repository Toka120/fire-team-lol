# Traductions de Team Manager eSport

Le code de l'app est écrit en français. Les autres langues sont des dictionnaires « texte français → traduction »,
appliqués à l'affichage par `app/renderer/i18n.js`.

## Fichiers

- `extract.mjs` : relève les textes d'interface dans le code (chaînes, modèles avec variables `{0}`, concaténations).
- `source.tsv` : la liste à traduire, une ligne par texte : `id`, `exact` ou `tpl`, fichier:ligne, texte français.
- `en/*.tsv` : les traductions anglaises, par lots : `id|traduction` ; un texte absent reste tel quel.
- `build.py` : assemble les lots en `app/renderer/i18n/<langue>.js`.

## Glossaire anglais

| Français | English |
|---|---|
| Braises | Embers |
| code d'équipe / de coach / de chef d'équipe / de remplaçant | team / coach / captain / substitute code |
| fiche (du coach) | note |
| Parole du coach | Coach's corner |
| Planning | Schedule |
| Discussion | Chat |
| Vocal | Voice |
| Boutique | Shop |
| Récompenses | Rewards |
| Formules Basique / Classique / Premium Joueur / Équipe / Élite | Basic / Classic / Premium Player / Team / Elite plans |
| Ce que j'aime jouer (envies) | What I like to play (preferences) |
| Nashor / Héraut / Larves du Néant | Baron / Herald / Voidgrubs |
| sbires, PV, sort d'invocateur, objet | minions, HP, summoner spell, item |
| Fer, Bronze, Argent, Or, Platine, Émeraude, Diamant, Maître, Grand Maître | Iron, Bronze, Silver, Gold, Platinum, Emerald, Diamond, Master, Grandmaster |

On tutoie en français : en anglais, on écrit « you », ton direct et simple.

## Ajouter une langue

1. Copier le dossier `en/` vers `<code>/` et traduire la colonne de droite.
2. `python3 tools/i18n/build.py <code>`.
3. Ajouter la langue à `LANGS` dans `app/renderer/i18n.js` et une balise `<script src="i18n/<code>.js">` dans `app/renderer/index.html`.

## Après une modification du code

Relancer l'extraction (voir l'en-tête de `build.py`), traduire les nouvelles lignes, reconstruire.
