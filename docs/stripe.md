# Configuration Stripe pour PinCloud

Guide complet pour connecter Stripe à PinCloud et accepter les paiements en ligne.

---

## 1. Créer un compte Stripe

1. Va sur [stripe.com](https://stripe.com) et crée un compte.
2. Active le **mode Test** (toggle en haut à droite) pour les premiers tests.

## 2. Récupérer les clés API

Dans le dashboard Stripe :

1. **Développeurs** → **Clés API**.
2. Tu vois deux clés :
   - **Clé publiable** : commence par `pk_test_...` (test) ou `pk_live_...` (prod).
   - **Clé secrète** : commence par `sk_test_...` (test) ou `sk_live_...` (prod). Clique sur « Afficher » pour la voir.

**Ne partage jamais la clé secrète publiquement.** Elle donne accès à tous les paiements.

## 3. Configurer dans PinCloud

Deux options :

### Option A : Via l'admin (recommandé)

1. Connecte-toi en admin.
2. Va sur **`/admin/settings`**.
3. Remplis les champs Stripe :
   - **Clé publique Stripe** : `pk_test_...`
   - **Clé secrète Stripe** : `sk_test_...`
   - **Secret webhook Stripe** : (voir étape 4)
   - **Devise Stripe** : `chf` (ou `eur`, `usd`)

### Option B : Via `.env`

```env
STRIPE_PUBLISHABLE_KEY=pk_test_...
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_CURRENCY=chf
```

## 4. Configurer le webhook

Le webhook permet à Stripe de notifier PinCloud quand un paiement est confirmé.

### En local (développement)

Installe la CLI Stripe :

```bash
# Télécharge depuis https://stripe.com/docs/stripe-cli
stripe login
stripe listen --forward-to localhost:3000/webhooks/stripe
```

La CLI affiche un secret webhook : `whsec_...`. Copie-le dans `STRIPE_WEBHOOK_SECRET`.

### En production

1. Dans le dashboard Stripe : **Développeurs** → **Webhooks** → **Ajouter un endpoint**.
2. URL de l'endpoint : `https://ton-domaine.ch/webhooks/stripe`.
3. Événements à écouter : sélectionne **`checkout.session.completed`**.
4. Clique sur « Ajouter l'endpoint ».
5. Dans la page de l'endpoint, clique sur « Afficher » sous **Secret de signature** : copie le `whsec_...` dans `STRIPE_WEBHOOK_SECRET`.

## 5. Tester un paiement

### Avec la CLI Stripe

```bash
# Terminal 1 : écoute les webhooks
stripe listen --forward-to localhost:3000/webhooks/stripe

# Terminal 2 : déclenche un événement test
stripe trigger checkout.session.completed
```

### Avec une carte de test

1. Crée une facture dans PinCloud (ou utilise une facture existante).
2. Clique sur **Payer par carte**.
3. Utilise une carte de test Stripe :
   - **Numéro** : `4242 4242 4242 4242`
   - **Date** : n'importe quelle date future
   - **CVC** : n'importe quel 3 chiffres
   - **Code postal** : n'importe lequel
4. Valide : tu es redirigé vers la page de succès et la facture est marquée comme payée.

## 6. Passer en production

Quand tout fonctionne en mode test :

1. Dans le dashboard Stripe, désactive le **mode Test**.
2. Récupère les clés **live** (`pk_live_...` et `sk_live_...`).
3. Mets-les dans `/admin/settings` ou `.env`.
4. Crée un webhook production (étape 4) avec l'URL de ton domaine.
5. Teste avec une vraie carte (ou demande à Stripe de tester en mode live).

## 7. Tarifs Stripe

Stripe prélève des frais sur chaque transaction :
- **2,9 % + 0,30** par transaction (tarif standard). Les frais sont prélevés dans la devise de ton compte Stripe, qui dépend du pays de l'entreprise — pas de la devise d'affichage de la boutique.
- Pas de frais mensuels, pas de frais d'installation.

## Dépannage

### Le webhook ne fonctionne pas

- Vérifie que l'URL est exactement `https://ton-domaine.ch/webhooks/stripe`.
- Vérifie que le secret webhook est correct (`whsec_...`).
- Vérifie les logs : `pm2 logs pincloud`.
- Teste avec la CLI Stripe : `stripe listen --forward-to localhost:3000/webhooks/stripe`.

### La facture n'est pas marquée comme payée

- Vérifie que le webhook reçoit bien l'événement `checkout.session.completed`.
- Vérifie les logs du serveur.
- La page de succès (`/invoices/:id/success`) marque aussi la facture comme payée si le webhook est en retard.

### Erreur "Stripe is not configured"

- Vérifie que `STRIPE_SECRET_KEY` est défini dans `/admin/settings` ou `.env`.
- Redémarre le serveur : `pm2 restart pincloud`.
