# Politique de sécurité

## Signaler une vulnérabilité

Ne publiez pas de vulnérabilité dans une issue publique.

Utilisez le signalement privé de GitHub (Private Vulnerability Reporting) :
onglet **Security** du dépôt, puis **Report a vulnerability**. Le rapport
reste visible uniquement du mainteneur jusqu'à sa résolution.

Merci d'indiquer :

- le fichier concerné (installeur, template, rule) ;
- les étapes pour reproduire ;
- l'impact estimé.

## Périmètre

Ce dépôt contient uniquement des instructions personnelles génériques et les
scripts qui les installent. Aucune règle professionnelle ou interne n'est
versionnée ici : elles vivent hors du dépôt, via la variable
`AI_INTERNAL_RULES` (voir `rules/common/internal-context.md`).
