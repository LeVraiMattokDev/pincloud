# Retours utilisateurs — campagne de 3 personas

Trois profils ont utilisé le site sur des comptes réels (un serveur chacun, situations distinctes), en local. Pterodactyl et Stripe n'étant pas branchés en local, la console, les fichiers, les sauvegardes et le paiement réel n'ont pas été jugés — les retours portent sur les parcours, les textes, la clarté et la confiance.

- **Léa** — débutante non technique, petit serveur Minecraft entre amis.
- **Marco** — administrateur système expérimenté, exigeant, gros réseau, une facture impayée.
- **Sam** — prospect prudent qui évalue avant de s'engager, échéance proche + crédit de parrainage.

---

## Ce qui ressort comme solide (à garder)

- **Suppression des données claire et honnête** (CGV art. 3 bis, mentions légales, `/docs/serveur-suspendu-ou-expire`) : suspension à l'échéance, suppression à J+7, avertissement 3 jours avant, confirmation après. Cohérent sur trois pages. Sam : « exactement la question qui m'angoissait, la réponse est nette. »
- **Changement de gamme** (montée au prorata / descente immédiate) jugé « exemplaire » par Marco, transparent sur le montant et l'échéance.
- **Renouvellement** qui ajoute au temps restant, renouvellement auto verrouillé sans carte, facture PDF propre (TVA correcte), liste de factures avec filtres/tri/recherche.
- **Réassurance** : données en Suisse, avertissement avant réinstallation, mot de passe SFTP non conservé, périmètre collaborateur explicite, 2FA propre.
- **Documentation** `/docs` jugée complète et bien écrite pour le grand public par les trois.

---

## Corrigé dans la foulée (voir commit)

| # | Retour | Qui | Correctif |
|---|--------|-----|-----------|
| 1 | Off-by-one : la carte affiche « 39 jours restants », le prorata parle de « 40 jours ». | Marco | Unification du calcul (`humanizeDuration` alignée sur `daysLeft`, base `ceil`). |
| 2 | `/status` : bandeau « Tous les systèmes opérationnels » **et** composants « Non configuré » juste en dessous. | Léa, Sam | Les composants non configurés ne sont plus listés sur la page publique (ils ne sont pas en panne, juste non monitorés). |
| 3 | Crédit : `/invoices` dit « déduit **automatiquement** », `/configurer` dit « cocher Utiliser mon crédit ». Contradiction sur l'argent du client. | Sam | Libellé `/invoices` corrigé pour dire la vérité (appliqué au paiement, conservable via « Détail »). |
| 4 | Au moment de renouveler, le crédit disponible n'est rappelé nulle part. | Sam | La carte de renouvellement mentionne le crédit quand il y en a. |
| 5 | Le client ne peut pas **fermer son propre ticket** (seulement « Répondre »). | Léa | Bouton « Fermer le ticket » ajouté pour le propriétaire. |
| 6 | Doc « Trouver l'adresse » : décrit `192.0.2.10:25565` et « pas de nom de domaine », alors que l'adresse réelle peut être un nom d'hôte (`play.x.ch`). | Léa | Doc corrigée : l'adresse peut être une IP:port **ou** un nom d'hôte ; se fier à ce qui est affiché sur la fiche. |

---

## Signalé — décisions produit à trancher (non implémenté)

Ces points sont réels mais engagent un choix (fonctionnalité lourde, ou éditorial). Je ne les code pas sans ton accord.

### Manques fonctionnels (Marco, admin exigeant)
- **Aucune résiliation / suppression de serveur en self-service.** Pour se débarrasser d'un serveur, il faut couper le renouvellement auto et attendre l'expiration. Un bouton « résilier / supprimer maintenant » (avec confirmation forte, c'est destructif) est un basique attendu. **À concevoir soigneusement** (confirmation, effacement des données, factures en cours).
- **Un seul rail de paiement (Stripe).** Le PDF annonce « payable par virement » mais aucun IBAN/référence n'est exposé dans le panel. Soit afficher les coordonnées bancaires, soit cesser de promettre le virement.
- **Pas d'API/token client**, pas de **journal d'audit** (qui a redémarré/réinstallé/changé l'offre), **collaborateurs tout-ou-rien** (pas de permissions granulaires). Attendu d'un panel « pro ».
- Réinstallation en impasse hors-ligne (liste d'eggs vide) — artefact du mode dégradé local.

### Confiance & discours commercial (Sam, prospect ; Léa)
- **Incohérence d'identité** : le site est « PinCloud », le footer « PinStudio », les CGV « PinStudio entreprise individuelle » de Mathys Cerdeira, le contact `contact@mattok.ch`. Quatre noms — « avec qui je signe ? ». À clarifier au moins une fois.
- **Le marketing survend** : « équipe disponible 7j/7 », « sans sous-traitance », « des centaines de communautés » — face à une entreprise individuelle. Aucun **délai de réponse** support annoncé. Caler le discours sur la réalité (une personne, un délai honnête) renforcerait la confiance au lieu de la fragiliser.
- **Promesses invérifiables** : « prêt en moins de 60 secondes », « bande passante illimitée », « protection DDoS » — sans page qui les étaye.
- « quelques jours avant l'échéance » (débit auto) : donner le nombre exact.

### Ergonomie (Léa, débutante)
- **Ton de l'accueil trop technique** (« Performance brute », « puissance sans limite ») pour une utilisatrice qui veut jouer avec 4 amis. Une accroche plus accueillante en complément.
- **Navigation qui change** entre le tableau de bord (barre latérale « Espace client ») et le reste (menu du haut). Sentiment de « sortir » de son espace.
- Avec une seule localisation (Sierre), l'étape « Choisir la localisation » de `/configurer` n'offre aucun choix réel — à revoir quand France/Allemagne ouvriront, ou à transformer en simple information d'ici là.
- Étape « Options supplémentaires » vide : afficher « aucune option pour cette offre » plutôt qu'un blanc.

---

## Écarté — artefacts du test local (pas de vrai bug)

- Crédit « sans mouvement » dans l'historique (Sam) : le crédit a été posé directement en base pour le test, sans transaction de parrainage. En production, le crédit vient d'une transaction enregistrée.
- Console / Fichiers / Sauvegardes indisponibles, réinstallation en impasse : Pterodactyl non branché en local.
- Les « 4 cartes Sierre » (Léa) : le HTML en génère 4 (une par offre) mais 3 sont masquées par CSS/JS ; en navigateur, une seule s'affiche.
- Doc « onglet Console » pour démarrer/arrêter (Léa) : correct pour un serveur **provisionné** (l'onglet s'appelle alors « Console »). Léa voyait « Actions » car son serveur n'est pas provisionné en local — la doc est juste en production, non modifiée.
