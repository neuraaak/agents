# Changelog

Toutes les modifications notables de ce projet sont consignées ici.

Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/).

## [Unreleased]

## [1.2.0] - 2026-12-08

### Ajouté

- Mémoire SQLite locale avec recherche textuelle, portées globale/projet,
  identifiants stables, mises à jour par révision et statut `outdated`.
- Outil JavaScript sans dépendance externe pour importer les fiches sans
  perte, maintenir leur miroir Markdown et sauvegarder la base.
- Repli vers le Markdown sans Node compatible, puis lecture de la mémoire
  native du harness en dernier recours.

### Modifié

- Limites appliquées aux résultats consultés plutôt qu'au volume stocké.
- Tests de la mémoire exécutés dans la CI avec Node 24.

### Corrigé

- Erreurs de synchronisation isolées par fiche ; les écritures sans rapport
  restent possibles et les fiches en conflit restent protégées.
- Frontmatter avec descriptions préfixées par des crochets et listes YAML
  de tags ; exclusion limitée aux dossiers de sauvegarde datés.
- Recherche par préfixes, lectures sans modification de la base et maintien
  de l'identité connue d'un projet dont le remote est absent.
- Identifiants écrits dans le miroir dès le premier import d'une fiche.

## [1.1.0] - 2026-12-08

### Ajouté

- Suggestion de suivi durable via un TODO concis relié aux issues de la
  forge, avec détection des doublons et priorité aux connecteurs disponibles.
- Mémorisation des refus explicites de ce workflow avec leur périmètre,
  pour éviter les sollicitations répétées.

### Modifié

- Validation adaptée aux risques du changement, fondée sur les commandes
  existantes et leur portée réelle, sans affaiblir les contrôles pour passer.
- Vérification ciblée des affirmations documentaires contre le code ou la
  configuration concernés.

## [1.0.0] - 2026-12-06

Première version taguée.

### Modifié

- Dépôt renommé de `neuraaak/.agents` en `neuraaak/agents`. Le dossier
  d'installation local reste `~/.agents`.
- Workflow de CI renommé en `01-ci.yml`, réutilisable (`workflow_call`),
  actions épinglées par SHA.

### Ajouté

- `.gitattributes` : fins de ligne normalisées (`* text=auto`, LF pour
  `*.sh`, CRLF pour `*.ps1` et `*.cmd`).
- `.editorconfig` commun.
- `.gitignore` : `.env`, `*.local.*`, `.claude/settings.local.json`.
- CI GitHub Actions : tests de l'installeur, ShellCheck, markdownlint et
  vérification des `{{INCLUDE:}}` des templates.
- Dependabot pour les GitHub Actions.
- `SECURITY.md` et ce `CHANGELOG.md`.
- README : badges et sections « Add a rule » et « Release ».
- Fichier `VERSION`, source unique de la version, vérifié en semver par la
  CI, et `scripts/bump-version.sh` pour le modifier.
- Workflow `02-tag-sync.yml` : au merge sur `main`, CI en garde puis tag
  annoté `vX.Y.Z` et GitHub Release dont les notes sont générées par
  git-cliff (`cliff.toml`).

## Historique antérieur

Résumé de l'historique git avant ce changelog :

- Regroupement de skills, rules et réglages Claude dans un seul dépôt.
- Réorganisation des rules en `rules/common/` avec un `rules/index.md`.
- Centralisation des rules pour tous les agents : templates par
  fournisseur et installeurs `install-config.{sh,ps1,cmd}` avec `--verify`
  et suite de tests.
- Système de mémoire partagée `memory/`, local à la machine.
- Les skills ne sont plus suivis dans git.
- Nouvelles rules : sécurité, honnêteté directe, commits, hygiène du
  contexte, bornes de la mémoire.

[Unreleased]: https://github.com/neuraaak/agents/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/neuraaak/agents/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/neuraaak/agents/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/neuraaak/agents/releases/tag/v1.0.0
