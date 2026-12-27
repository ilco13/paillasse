# Paillasse : spec pour les agents

Ce document dit **ce qui compte** et **qui fait quoi**. Il ne dit pas comment faire. Quand un choix n'est pas écrit ici, il t'appartient : prends-le, note-le, avance. Si du code existe déjà, réutilise ce qui sert cette spec et remplace le reste.

## 1. L'intention

Un ingénieur en caractérisation et fiabilité des semi-conducteurs reçoit des fichiers de mesure (HDF5 : courbes I-V, C-V, dérives, claquages, pour des lots, wafers, puces et composants). Il veut passer de ces courbes à une conclusion défendable, puis refaire le même travail sur le lot suivant sans repartir de zéro.

L'outil est un **atelier** : on y explore à la main, et ce qu'on a trouvé devient une brique réutilisable.

## 2. Les trois briques

| Brique | Question à laquelle elle répond | Exemple |
|---|---|---|
| **Recette** | Quelle valeur tirer de cette courbe ? | Vt, SS, résistance, tension de claquage, `Id[0]` |
| **Analyse** | Que dit cette population de composants ? | TDDB, HCI/BTI, électromigration, comparaison avant/après |
| **Workflow** | Quelle suite d'étapes mène à la conclusion ? | Charger, nettoyer, extraire, analyser, produire le rapport |

### Qui appelle qui

- Une **recette** peut être appelée par une analyse, par un workflow ou directement par l'utilisateur.
- Une **analyse** peut être appelée par un workflow ou directement par l'utilisateur.
- Une brique peut en appeler une autre du même type (un workflow dans un workflow, par exemple).
- Une brique n'appelle jamais un niveau au-dessus du sien, et les cycles sont refusés avec un message clair.

### Ce que toutes les briques ont en commun

- **Un seul contrat.** Chaque brique déclare son nom, sa version, ses entrées, ses paramètres (type, unité, défaut) et ses sorties. L'appelant ne connaît que cette déclaration.
- **Une seule façon d'être appelée**, que l'appel vienne d'une fenêtre, d'une autre brique ou d'un script. Le résultat est le même.
- **Interchangeables.** On remplace la recette de Vt utilisée par une analyse sans toucher au code de l'analyse.
- **Autonomes.** Ajouter une brique, c'est ajouter un dossier ou un fichier. L'application la découvre seule et sait l'afficher à partir de sa déclaration. Une fenêtre sur mesure reste possible.
- **Traçables.** Tout résultat permet de retrouver les données, les briques, les versions et les paramètres qui l'ont produit, y compris pour les briques imbriquées.
- **Accessibles.** L'utilisateur peut lire, copier, modifier et créer une brique depuis l'application. Celles livrées avec l'outil servent d'exemples.

## 3. L'interface

Garder l'idée du **MDI** : un espace de travail où plusieurs fenêtres vivent ensemble (graphes, tableaux, analyses, éditeurs), se déplacent, s'ancrent, se réduisent et se retrouvent à la réouverture.

Ce qu'on doit ressentir :

- Les fenêtres se parlent : une sélection faite dans l'une se voit dans les autres.
- On passe sans rupture du geste manuel à la brique : ce que je viens de faire à la main, je peux le garder comme recette, analyse ou étape de workflow.
- On voit de quoi un résultat est fait et on peut descendre dedans : du workflow à l'analyse, de l'analyse à la recette, de la recette à la courbe.
- On peut se tromper : tout s'annule.
- Des milliers de courbes restent fluides.

La forme est libre : disposition, navigation, style, manière de composer les briques (graphe, liste, blocs, autre). Propose mieux que ce qu'on attend.

## 4. Ce qui n'est pas négociable

1. **La science est juste et vérifiable.** Chaque méthode est testée sur des données synthétiques dont on connaît la vraie réponse. Une estimation est donnée avec son incertitude.
2. **Rien ne disparaît en silence.** Un composant non mesuré ou une extraction ratée est « manquant », avec sa raison. Il n'est jamais compté comme bon.
3. **Les données brutes ne sont jamais modifiées.**
4. **Le calcul scientifique est en Python, à un seul endroit.** L'interface ne recalcule pas la science.
5. **Le code écrit par un utilisateur est isolé** : pas d'accès aux fichiers, au réseau ou au système.
6. **Aucune donnée réelle d'entreprise, aucun secret dans le dépôt.**

## 5. L'architecture attendue

Un **noyau petit et stable** (contrat des briques, découverte, exécution, traçabilité) et tout le reste en **modules** autour. On doit pouvoir supprimer un module sans casser les autres.

Pour que les branches se fusionnent presque toutes seules :

- Un module vit dans son dossier, avec ses tests et son aide.
- Pas de liste centrale à compléter à chaque ajout : le noyau découvre les modules.
- Les modules se parlent par le contrat, jamais en important l'intérieur d'un autre module.
- Le contrat évolue par ajout. S'il faut casser quelque chose, l'ancienne forme reste acceptée le temps que les autres s'adaptent.

## 6. Les agents

Chaque agent a **une seule branche, permanente**. Il y enchaîne toutes ses tâches. Il n'en crée jamais d'autre.

| Agent | Branche | Domaine |
|---|---|---|
| **Noyau** | `agent/core` | Contrat des briques, découverte, exécution, traçabilité |
| **Données** | `agent/data` | Import des fichiers, modèle de données, données synthétiques |
| **Science** | `agent/science` | Recettes et analyses, leurs méthodes et leur validation |
| **Workflows** | `agent/workflow` | Composition, enregistrement, exécution, rapports |
| **Interface** | `agent/gui` | MDI, graphes, éditeurs de briques |
| **Intégrateur** | `main` | Fusion, arbitrage, versions |

### Règles communes

1. **Avant chaque tâche**, fusionner `main` dans sa branche.
2. **Travailler dans son domaine.** Un besoin ailleurs s'écrit dans `docs/requests/<agent-destinataire>/`, un fichier par demande. En attendant, avancer avec une version provisoire qui respecte le contrat.
3. **Livrer petit et souvent.** Chaque commit poussé laisse la branche utilisable et ses tests verts.
4. **Signaler ce qui est prêt** dans `docs/status/<agent>.md` : ce qui est livré, ce qui est provisoire, ce qui manque.
5. **Ne pas réécrire l'historique** d'une branche poussée.
6. **Décider sans demander.** Un choix important se note en quelques lignes dans `docs/decisions/`, un fichier par décision.

## 7. L'intégrateur

Il fusionne toutes les branches dans `main`, **sans poser de questions**. Il est le seul à écrire sur `main`.

### Son cycle

1. Récupérer les branches qui ont du nouveau.
2. Les fusionner une par une dans une copie de travail, le noyau d'abord, l'interface en dernier.
3. Résoudre les conflits, puis lancer tous les tests après chaque fusion.
4. Si tout est vert, pousser sur `main`, numéroter la version et mettre à jour le journal des changements.
5. Si une commande de déploiement est configurée, publier cette version.

Il utilise de vrais commits de fusion, jamais de *squash* : avec des branches permanentes, le squash fait revenir les mêmes conflits à chaque cycle.

### Comment il arbitre

Dans cet ordre :

1. Les points non négociables (section 4).
2. Le reste de cette spec.
3. Les décisions déjà notées dans `docs/decisions/`.
4. L'avis de l'agent dont c'est le domaine.
5. La solution la plus simple, qui garde le plus de modularité.

Quand deux travaux se recouvrent, il garde le meilleur et reprend ce que l'autre avait en plus. Il peut adapter le code pour que l'ensemble fonctionne, mais il ne développe pas de fonctionnalité.

### Quand une branche ne passe pas

Il essaie de la réparer. S'il n'y arrive pas, il la laisse de côté pour ce cycle, dépose une demande précise chez l'agent concerné et fusionne les autres. Une branche en panne ne bloque jamais les autres.

### Ce qu'il ne fait jamais

- Pousser sur `main` avec des tests rouges.
- Supprimer ou affaiblir un test pour faire passer une fusion.
- Abandonner du travail sans l'écrire.
- Forcer un push ou réécrire l'historique.

Chaque arbitrage est noté dans `docs/decisions/` : le conflit, le choix, la raison. L'humain lit après coup s'il le souhaite, et toute fusion peut être annulée.

## 8. Par où commencer

Une **tranche mince qui traverse tout**, avant d'élargir :

> Charger un fichier synthétique, tracer ses courbes, en extraire une valeur avec une recette, l'utiliser dans une analyse, enchaîner le tout dans un workflow et le relancer sur un second fichier. Le tout dans des fenêtres MDI, avec la trace complète du résultat.

L'agent Noyau publie d'abord un premier contrat, même imparfait, accompagné d'une brique d'exemple de chaque type. L'intégrateur le fusionne, puis les autres partent de là.

Ensuite, chaque agent choisit sa prochaine tâche selon ce qui apporte le plus à l'utilisateur.

## 9. C'est réussi quand

- Une nouvelle recette s'utilise dans une analyse et un workflow existants **sans modifier une ligne ailleurs**.
- Une analyse donne le même résultat lancée à la main ou depuis un workflow.
- Un ingénieur crée sa propre brique sans aide et la partage.
- Un résultat vieux de six mois se relance et s'explique.
- Les branches se fusionnent sans que l'humain intervienne.
