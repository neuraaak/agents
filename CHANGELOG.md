# Changelog

Toutes les modifications notables de ce projet sont consignées ici.

Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/).

## [Unreleased]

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

[Unreleased]: https://github.com/neuraaak/agents/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/neuraaak/agents/releases/tag/v1.0.0
