# Personnalisation de PinCloud

Ce guide explique comment adapter le site à ta marque : textes, images, couleurs,
offres, catégories, locations et factures PDF.

---

## 1. Modifier les textes du site

### Via le panel admin (recommandé)

1. Connecte-toi en admin et va sur **`/admin/content`**.
2. Tu y trouves tous les blocs de contenu éditables (titres du hero, descriptions,
   CTA, sections de la page d'accueil, textes du configurateur, pied de page...).
3. Modifie les valeurs puis clique sur **Enregistrer**. Le changement est immédiat,
   sans redémarrage.

Les blocs ont trois types :

- **text** : texte court sur une ligne (titres, boutons).
- **textarea** : texte long multi-lignes (descriptions).
- **html** : contenu HTML interprété tel quel (ex. `home.hero.title` qui contient
  des `<br/>`). Attention : le HTML n'est **pas échappé** pour ce type, n'y mets
  que du contenu de confiance.

### Directement en base de données

Les blocs sont stockés dans la table `content_blocks` :

```sql
-- Voir tous les blocs
SELECT key, value, label, type FROM content_blocks ORDER BY key;

-- Modifier un bloc
UPDATE content_blocks SET value = 'Mon nouveau titre', updated_at = NOW()
WHERE key = 'home.hero.title';
```

Les clés suivent la logique `page.section.element` (ex. `home.features.1.title`,
`configurer.extras.backups.label`).

---

## 2. Modifier les images

Le design néo-brutaliste de PinCloud utilise surtout des **icônes Material Symbols**
( chargées via Google Fonts ) plutôt que des images. Deux options :

### Ajouter tes propres images

1. Dépose tes fichiers dans **`public/images/`** (ex. `public/images/logo.png`).
2. Elles sont servies automatiquement sous `/images/...` :
   ```html
   <img src="/images/logo.png" alt="Logo">
   ```
3. Référence-les dans les vues EJS concernées (`views/index.ejs`,
   `views/partials/nav.ejs`, `views/partials/footer.ejs`...) ou dans un bloc de
   contenu de type **html** via `/admin/content`.

### Changer les icônes

Les icônes sont des noms Material Symbols, éditables dans `/admin/content`
(ex. la clé `home.features.1.icon` contient `bolt`, `dns`, `shield`...).
La liste complète des noms : https://fonts.google.com/icons

---

## 3. Modifier les couleurs et le style

Toute la charte graphique est centralisée dans la **configuration Tailwind inline**
du fichier **`views/partials/head.ejs`** (bloc `<script id="tailwind-config">`).

### Couleurs principales

| Clé Tailwind | Rôle | Valeur par défaut |
|---|---|---|
| `primary` / `primary-container` | Bleu principal (boutons, liens actifs) | `#0040e0` / `#2e5bff` |
| `secondary-container` / `secondary-fixed-dim` | Jaune néo-brutaliste (accents) | `#fdd400` / `#e9c400` |
| `tertiary` / `tertiary-container` | Orange (accents secondaires) | `#993100` / `#c24100` |
| `on-surface` | Noir du texte et des bordures épaisses | `#1b1b1b` |
| `surface` / `background` | Fond de page | `#f9f9f9` |
| `error` / `error-container` | Messages d'erreur | `#ba1a1a` / `#ffdad6` |

Modifie les codes hexadécimaux dans `views/partials/head.ejs`, sauvegarde :
le serveur se recharge tout seul en mode `dev` (`node --watch`), sinon redémarre-le.

### Le style néo-brutaliste

Il repose sur trois ingrédients définis dans **`public/css/styles.css`** et dans la
config Tailwind :

- **Bordures épaisses** : classes `border-border-width-thick` (4px) et
  `border-border-width-thin` (2px).
- **Ombres dures** : classes `neo-shadow` / `brutal-shadow` (ombre noire décalée,
  sans flou) avec effets `neo-hover` / `neo-active`.
- **Polices** : Bricolage Grotesque (titres), Archivo Narrow (texte),
  Space Mono (labels) — chargées dans `head.ejs` via Google Fonts.

> Garde ces conventions si tu ajoutes des éléments : bordures noires épaisses,
> ombre dure, coins presque pas arrondis, textes en majuscules pour les titres.

---

## 4. Modifier les offres

Via **`/admin/offers`** :

- **Créer** : bouton « Nouvelle offre ». Renseigne le slug (identifiant unique,
  ex. `minecraft-pro`), le nom, la catégorie, le prix mensuel, les caractéristiques
  (vCPU, RAM, stockage...), les **locations disponibles** (cases à cocher) et les
  **eggs Pterodactyl** associés.
- **Modifier** : clique sur une offre. Le slug n'est pas modifiable après création
  (il est référencé par les serveurs et codes promo existants).
- **Masquer sans supprimer** : décoche **Active** — l'offre disparaît du site sans
  casser les serveurs déjà déployés.
- Les **features** (liste à puces) s'écrivent une par ligne.
- Les champs Pterodactyl (nest, egg, location, RAM en Mo, limites CPU/disque...)
  surchargent les valeurs par défaut définies dans `/admin/settings`.

---

## 5. Modifier les catégories et les locations

### Catégories (`/admin/categories`)

Les catégories regroupent les offres sur la page d'accueil et le configurateur
(ex. « Minecraft », « VPS », « Bots Discord »). Création, édition (nom,
description, icône, ordre d'affichage, actif/inactif) et suppression.

> ⚠️ Supprimer une catégorie supprime aussi ses offres (cascade). Préfère
> « inactif » si des serveurs l'utilisent encore.

### Locations (`/admin/locations`)

Les locations sont les emplacements physiques proposés aux clients
(ex. Zurich, Genève) avec leur drapeau (emoji) et l'**ID de location Pterodactyl**
correspondant. Après avoir créé une location, pense à la rattacher aux offres
concernées dans `/admin/offers` (cases « Locations »).

---

## 6. Modifier le template PDF des factures

Via **`/admin/pdf-template`** :

1. Édite le HTML du template dans la zone de texte.
2. Utilise **Prévisualiser** pour voir le rendu avec des données d'exemple
   sans enregistrer.
3. Clique sur **Enregistrer** pour l'appliquer à tous les futurs PDF.

### Variables disponibles

`{{invoice_number}}`, `{{client_name}}`, `{{client_email}}`, `{{client_address}}`,
`{{items_table}}`, `{{total_ht}}`, `{{vat_amount}}`, `{{total_ttc}}`, `{{status}}`,
`{{due_date}}`, `{{created_at}}`, `{{company_name}}`, `{{company_address}}`,
`{{company_vat}}`.

### Limites du moteur

Le renderer PDF comprend uniquement : `div`, `p`, `h1`-`h3`, `span`, `strong`/`b`,
`br`, `hr`, `table`/`thead`/`tbody`/`tr`/`th`/`td` et les styles inline courants
(`color`, `background`, `font-size`, `font-weight`, `text-align`, `padding`,
`border`, `width`, `margin-bottom`). Pas de CSS externe, pas d'images.

### Infos société et TVA

Les variables `{{company_*}}` et le taux de TVA (7.7 %) sont définis en haut du
fichier **`lib/pdf.js`** (constantes `COMPANY` et `VAT_RATE`). Modifie-les pour
mettre tes vraies coordonnées de société.

Actuellement configuré pour : PinStudio — Suisse — contact@mattok.ch.
