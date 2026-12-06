# Changelog

Toutes les modifications notables de ce projet sont consignées ici.

Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/).

## [Unreleased]

### Modifié

- Dépôt renommé de `neuraaak/.agents` en `neuraaak/agents`. Le dossier
  d'installation local reste `~/.agents`.

### Ajouté

- `.gitattributes` : fins de ligne normalisées (`* text=auto`, LF pour
  `*.sh`, CRLF pour `*.ps1` et `*.cmd`).
- `.editorconfig` commun.
- `.gitignore` : `.env`, `*.local.*`, `.claude/settings.local.json`.
- CI GitHub Actions : tests de l'installeur, ShellCheck, markdownlint et
  vérification des `{{INCLUDE:}}` des templates.
- Dependabot pour les GitHub Actions.
- `SECURITY.md` et ce `CHANGELOG.md`.
- README : badges et section « Add a rule ».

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
