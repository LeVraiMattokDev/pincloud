# Graph Report - .  (2026-08-02)

## Corpus Check
- 169 files · ~204,987 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 1350 nodes · 2442 edges · 93 communities (82 shown, 11 thin omitted)
- Extraction: 84% EXTRACTED · 16% INFERRED · 0% AMBIGUOUS · INFERRED: 389 edges (avg confidence: 0.62)
- Token cost: 547,656 input · 0 output

## Community Hubs (Navigation)
- Pterodactyl API Client
- Admin Routes
- Shared View Partials
- Client Routes
- API Tokens & Public API
- Admin Options & Promo Codes
- Invoice PDF Generation
- Client Configurator & Dashboard Views
- Database Migration Schemas
- Automatic Backups & Settings
- Internationalization & Auth Routes
- Admin CMS & Email Templates
- Runtime Dependencies
- Documentation Engine
- Express Server Bootstrap
- Discord Notifications & Monitoring
- Transactional Mailer
- Dashboard Frontend Script
- Billing & Invoice Library
- Subscription Auto-Renewal
- Deployment & Offer Change
- Two-Factor Authentication
- Maintenance & Mail Notifications
- Ticket Helpers
- Global Frontend Scripts
- Stripe Webhooks & Payment Methods
- Server Access & Collaborators
- Offer Change Logic
- Email & Reset Token Verification
- NPM Scripts
- Server Console WebSocket
- Schema Verification Script
- Referral Credits
- Currency Formatting & Public Pages
- CSS Coverage Check
- Database Pool & Seeding
- Support Ticket Routes
- Form Pattern Check
- UX Feedback Findings
- Local Embedded Postgres
- Production Deployment Docs
- Stripe Payment Docs
- Dev Dependencies & Tailwind
- Package Metadata
- Integration Test Suite
- CI Pipeline Gates
- Project Overview & Style
- Server Expiry Lifecycle
- Auth Middleware
- EJS Compilation Check
- Brand Identity Inconsistency
- Activity Log
- Accounts & Security Checklist
- Offer Catalog Configuration
- Content Blocks Library
- Migration Runner
- Package Keywords
- Country Flag SVGs
- CSRF Middleware
- Brand Logo Imagery
- Dashboard Server Cards
- Postgres Dev Launcher
- Login & Password Recovery Views
- Email Templates Table
- Stripe Event Idempotency
- Invoice Numbering Fix
- Settings Validation
- Invoice URL Helpers
- Offer Body Parsing
- Database Backup Script
- Offer Options Table
- Offer Options Variant
- Offer Options Slider Table

## God Nodes (most connected - your core abstractions)
1. `ensureConfig()` - 52 edges
2. `isConfigured()` - 52 edges
3. `handleError()` - 49 edges
4. `clientApi()` - 35 edges
5. `getCurrency()` - 19 edges
6. `appClient()` - 18 edges
7. `getBaseUrl()` - 17 edges
8. `assertNumericId()` - 17 edges
9. `scripts` - 17 edges
10. `Admin Layout (sidebar + mobile menu shell)` - 17 edges

## Surprising Connections (you probably didn't know these)
- `Comptes par défaut admin / client` --semantically_similar_to--> `Comptes de démonstration (admin, staff, client)`  [INFERRED] [semantically similar]
  README.md → docs/comptes.md
- `Intégration Pterodactyl` --semantically_similar_to--> `Configuration Pterodactyl (API application, nest/egg/location)`  [INFERRED] [semantically similar]
  README.md → docs/deploiement.md
- `Page /status : composants « Non configuré » masqués` --semantically_similar_to--> `Étape : vérifier les motifs de validation des formulaires (scripts/check-form-patterns.js)`  [INFERRED] [semantically similar]
  FEEDBACK-UX.md → .github/workflows/ci.yml
- `Mesures de sécurité (bcrypt 12, CSRF, Helmet, rate-limit, SQL paramétré)` --semantically_similar_to--> `Checklist de sécurité avant ouverture`  [INFERRED] [semantically similar]
  README.md → docs/deploiement.md
- `Étapes vides du configurateur (localisation unique, options supplémentaires)` --conceptually_related_to--> `Catégories et locations (/admin/categories, /admin/locations)`  [INFERRED]
  FEEDBACK-UX.md → docs/personnalisation.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Chaîne du cycle de vie des échéances serveur (migration, tâche de maintenance, réglages, renouvellement, retour UX)** — readme_server_expiry_lifecycle, readme_maintenance_task, readme_expiry_migration, readme_renewal_flow, docs_deploiement_expiry_settings, feedback_ux_data_deletion_policy, feedback_ux_off_by_one_daysleft [INFERRED 0.85]
- **Durcissement de la mise en production (secret de session, comptes de démo, cookies Secure, proxy de confiance, checklist)** — docs_deploiement_env_vars, docs_deploiement_security_checklist, docs_comptes_seed_hardening, readme_security_measures, _github_workflows_ci_weak_session_secrets, docs_deploiement_nginx_reverse_proxy [INFERRED 0.85]
- **Portes de vérification statique de la CI (syntaxe, gabarits EJS, CSS à jour, couverture CSS, motifs de formulaires)** — _github_workflows_ci_check_views, _github_workflows_ci_css_freshness_gate, _github_workflows_ci_check_css, _github_workflows_ci_check_form_patterns, _github_workflows_ci_test_suite_step [EXTRACTED 1.00]
- **Reference-data CRUD pattern (list + form + POST /delete with CSRF)** — views_admin_categories, views_admin_category_form, views_admin_locations, views_admin_location_form, views_admin_offers, views_admin_offer_form [INFERRED 0.85]
- **Admin invoice lifecycle (create, list/filter, inspect, mark paid/cancel, PDF)** — views_admin_invoice_form, views_admin_invoices, views_admin_invoice, views_admin_invoice_status_badge, views_admin_invoices_inline_mark_paid [EXTRACTED 1.00]
- **Admin-vs-staff role gating across nav and landing page** — views_admin_layout, views_admin_layout_role_based_nav, views_admin_dashboard, views_admin_dashboard_admin_only_shortcuts, views_admin_offers, views_admin_content, views_admin_emails [EXTRACTED 1.00]
- **Server expiry lifecycle (policy, per-server date, list badge)** — views_admin_settings_expiry_policy, views_admin_server_detail_expiry_controls, views_admin_server_detail_expiryinput, views_admin_servers_expiry_badge [INFERRED 0.85]
- **Referral reward to credit balance flow** — views_admin_promo_code_form_referral, views_admin_promo_code_form_reward_basis, views_admin_promo_codes_view, views_admin_user_form_credit_adjustment [INFERRED 0.85]
- **Support ticket triage and reply flow** — views_admin_tickets_view, views_admin_tickets_waiting_on_us, views_admin_tickets_buildurl, views_admin_ticket_view, views_admin_ticket_ticketui, views_admin_ticket_internal_note [INFERRED 0.85]
- **Flux crédit de parrainage : gain, affichage et imputation** — views_parrainage_page, views_parrainage_code_state, views_configurer_credit_checkbox, views_invoice_credit_checkbox, views_invoices_one_click_pay [INFERRED 0.85]
- **Dégradation gracieuse sans JavaScript (filtres en URL, contrôles révélés par script)** — views_dashboard_server_filters, views_docs_index_buildurl, views_invoices_buildurl, views_files_page [INFERRED 0.85]
- **Parcours d'authentification (connexion, 2FA, réinitialisation)** — views_login_page, views_login_2fa_page, views_forgot_password_page [EXTRACTED 1.00]
- **Secrets rendered exactly once and never re-displayed** — views_profile_recovery_codes, views_profile_api_tokens, views_server_sftp, views_server_databases [INFERRED 0.85]
- **Owner-only server surfaces hidden from collaborators** — views_server_permission_gating, views_server_tabs, views_server_sftp, views_server_databases, views_server_subscription, views_server_collaborators [EXTRACTED 1.00]
- **Locale selection and rendering flow (switcher, cookie/session, html lang, translated title, JS labels)** — views_partials_nav_language_switcher, views_partials_head_title_translation, views_partials_head_app_i18n, views_register_language_select, views_server_console_i18n [INFERRED 0.85]
- **Rabbit and cloud motifs fused into one transparent brand mark** — public_images_logo_pincloud_brand_logo, public_images_logo_rabbit_motif, public_images_logo_cloud_motif, public_images_logo_transparent_asset [INFERRED 0.85]

## Communities (93 total, 11 thin omitted)

### Community 0 - "Pterodactyl API Client"
Cohesion: 0.10
Nodes (76): appClient(), assertCronField(), assertNumericId(), assertPublicUrl(), assertUuid(), axios, buildEnvironment(), clientApi() (+68 more)

### Community 1 - "Admin Routes"
Cohesion: 0.03
Nodes (41): activity, { applyPaidOfferChange }, bcrypt, { body, param, validationResult }, BOOLEAN_SETTINGS, categoryTextValidators, CURRENCY_SETTINGS, { deployServer, buildDeploymentInvoice, extrasFromInvoice, withMonthlyTotals } (+33 more)

### Community 2 - "Shared View Partials"
Cohesion: 0.05
Nodes (61): Centralised flash markup (was duplicated in 18 views), Flash message partial, Footer partial, app-i18n JSON label block, Compiled Tailwind CSS instead of CDN, Head partial, Pre-render theme bootstrap script, Route title translated at render root (+53 more)

### Community 3 - "Client Routes"
Cohesion: 0.04
Nodes (48): accessLib, activity, apitokens, backupLimiter, bcrypt, { body, param, validationResult }, { buildDeploymentInvoice, buildRenewalInvoice, fulfillPendingDeployment, computeExtraResources }, CLIENT_INVOICE_VIEWS (+40 more)

### Community 4 - "API Tokens & Public API"
Cohesion: 0.06
Nodes (37): createToken(), crypto, hashToken(), { query }, resolveToken(), getInvoicesByUser(), clearDeletionWarning(), expiryState() (+29 more)

### Community 5 - "Admin Options & Promo Codes"
Cohesion: 0.06
Nodes (45): Resource unit label sync script (option form), Admin option form (create/edit resource option), Resource unit text derivation (options list), Admin options list, Sandboxed srcdoc invoice preview, Invoice template placeholder vocabulary, Admin PDF invoice template editor, Referral (parrainage) ownership of a promo code (+37 more)

### Community 6 - "Invoice PDF Generation"
Cohesion: 0.11
Nodes (43): BASE_CTX, boxStyle(), buildInvoicePreviewHtml(), buildItemsTable(), buildTemplateData(), buildTotalsTable(), buildVatNotice(), collectRuns() (+35 more)

### Community 7 - "Client Configurator & Dashboard Views"
Cohesion: 0.05
Nodes (44): Renouvellement automatique (opt-in au déploiement), Case « Utiliser mon crédit » (déploiement), Passerelle i18n par balises meta, optionUnitLabel (configurer.ejs), optionUnitShort (configurer.ejs), Récapitulatif de commande (colonne droite), Configurateur de serveur (configurer.ejs), Modale générique #app-modal (factures, tickets) (+36 more)

### Community 8 - "Database Migration Schemas"
Cohesion: 0.07
Nodes (30): activity_log, api_tokens, auto_renewal_attempts, email_verification_tokens, app_errors, health_checks, status_incidents, server_offer_changes (+22 more)

### Community 9 - "Automatic Backups & Settings"
Cohesion: 0.10
Nodes (34): backupServer(), getIntervalHours(), { getSetting }, isAutomatic(), lastAutomaticBackupTime(), oldestDeletable(), ptero, { query } (+26 more)

### Community 10 - "Internationalization & Auth Routes"
Cohesion: 0.07
Nodes (32): dictionaries, fs, isSupported(), loadDictionaries(), loadLocale(), localeMiddleware(), LOCALES_DIR, path (+24 more)

### Community 11 - "Admin CMS & Email Templates"
Cohesion: 0.10
Nodes (38): Admin Categories list, Admin Category create/edit form, Admin site content editor (CMS blocks), Bilingual content with French as source of truth, English optional, Content block section key namespaces (home.*, configurer.*, global.*), Admin Dashboard (stats + shortcuts), Admin-only body shortcuts mirror sidebar gating (staff gets 403), MRR / users / servers / offers stats tiles (+30 more)

### Community 12 - "Runtime Dependencies"
Cohesion: 0.06
Nodes (35): axios, bcryptjs, connect-pg-simple, dotenv, ejs, ejs-mate, express, express-rate-limit (+27 more)

### Community 13 - "Documentation Engine"
Cohesion: 0.07
Nodes (19): ARTICLES, ARTICLES_EN, CATEGORIES, CATEGORIES_EN, CATEGORIES_PAR_SLUG, countByCategory(), dataset(), DATASETS (+11 more)

### Community 14 - "Express Server Bootstrap"
Cohesion: 0.06
Nodes (33): adminRoutes, apiLimiter, apiRoutes, app, authLimiter, authRoutes, { checkUnpaidInvoices, checkExpiredServers }, clientRoutes (+25 more)

### Community 15 - "Discord Notifications & Monitoring"
Cohesion: 0.11
Nodes (22): axios, isConfigured(), notifyError(), notifyTicketClosed(), notifyTicketCreated(), notifyTicketReplied(), notifyTicketUpdated(), sanitize() (+14 more)

### Community 16 - "Transactional Mailer"
Cohesion: 0.11
Nodes (25): buildTransport(), COMMON_VARS, config, DEFAULT_TEMPLATES, DEFAULT_TEMPLATES_BY_LOCALE, DEFAULT_TEMPLATES_EN, ensureConfig(), ensureTemplates() (+17 more)

### Community 17 - "Dashboard Frontend Script"
Cohesion: 0.27
Nodes (25): apiFetch(), apiPost(), clear(), detailRow(), emptyBlock(), errorBlock(), formatDate(), h() (+17 more)

### Community 18 - "Billing & Invoice Library"
Cohesion: 0.14
Nodes (23): addDays(), createInvoice(), formatAmount(), formatDate(), formatDay(), generateInvoiceNumber(), { getCurrency }, { getSetting } (+15 more)

### Community 19 - "Subscription Auto-Renewal"
Cohesion: 0.15
Nodes (22): acquireServerRenewalLock(), { buildRenewalInvoice }, claimAttempt(), { createInvoice, getBaseUrl, sendMailSafe, fireAndForget, markInvoicePaid, cancelInvoice }, findRenewableServers(), getLeadDays(), getPaymentMethodOf(), { getSetting } (+14 more)

### Community 20 - "Deployment & Offer Change"
Cohesion: 0.16
Nodes (21): claimPendingDeployment(), getActivePromoCode(), getInvoiceByServerId(), incrementPromoUsage(), restorePendingDeployment(), setInvoiceServer(), bcrypt, buildDeploymentInvoice() (+13 more)

### Community 21 - "Two-Factor Authentication"
Cohesion: 0.16
Nodes (16): RFC-6238, { authenticator }, beginSetup(), confirmSetup(), consumeRecoveryCode(), crypto, decryptSecret(), encryptionKey() (+8 more)

### Community 22 - "Maintenance & Mail Notifications"
Cohesion: 0.22
Nodes (18): cancelInvoice(), getBaseUrl(), notifyInvoice(), sendMailSafe(), notifyServerDeployed(), refreshPendingAddresses(), checkExpiredServers(), checkUnpaidInvoices() (+10 more)

### Community 23 - "Ticket Helpers"
Cohesion: 0.11
Nodes (9): ACTIVE_STATUSES, ARCHIVED_STATUSES, isStaffRole(), PRIORITY_CLASSES, PRIORITY_LABELS, PRIORITY_RANK, STAFF_ROLES, STATUS_CLASSES (+1 more)

### Community 24 - "Global Frontend Scripts"
Cohesion: 0.21
Nodes (16): applyPlanStyles(), basculer(), buildDialog(), closeDialog(), estSombre(), openDialog(), optionUnitLabel(), rafraichirBoutons() (+8 more)

### Community 25 - "Stripe Webhooks & Payment Methods"
Cohesion: 0.14
Nodes (17): savePaymentMethod(), claimStripeEvent(), getInvoiceById(), releaseStripeEvent(), getOwnInvoice(), { applyPaidOfferChange }, express, { fulfillPendingDeployment } (+9 more)

### Community 26 - "Server Access & Collaborators"
Cohesion: 0.18
Nodes (14): addCollaborator(), COLLAB_PERMISSION_LABELS, COLLAB_PERMISSIONS, getServerAccess(), isOwner(), listCollaborators(), listUserServers(), normalizeEmail() (+6 more)

### Community 27 - "Offer Change Logic"
Cohesion: 0.18
Nodes (16): activity, applyChange(), applyPaidOfferChange(), cancelPendingChange(), { computeExtraResources, extrasFromInvoice }, { getCurrency }, { getInvoiceByServerId, createInvoice }, getOfferBySlug() (+8 more)

### Community 28 - "Email & Reset Token Verification"
Cohesion: 0.19
Nodes (13): consumeResetToken(), consumeToken(), consumeVerificationToken(), createResetToken(), createToken(), createVerificationToken(), crypto, generateToken() (+5 more)

### Community 29 - "NPM Scripts"
Cohesion: 0.12
Nodes (17): scripts, build:css, db:init, db:seed, db:setup, db:setup:local, db:start, dev (+9 more)

### Community 30 - "Server Console WebSocket"
Cohesion: 0.28
Nodes (16): applyState(), applyStats(), connect(), fetchCredentials(), formatBytes(), formatMb(), hasLimit(), markStateUnknown() (+8 more)

### Community 31 - "Schema Verification Script"
Cohesion: 0.16
Nodes (15): collectExpectations(), cols(), compare(), DB_DIR, DELETE_ACTION, fs, { MIGRATIONS }, parseReference() (+7 more)

### Community 32 - "Referral Credits"
Cohesion: 0.18
Nodes (13): adminAdjust(), applyCreditToInvoice(), computeReward(), { getCurrency }, grantReferralCredit(), listOwnedCodes(), listTransactions(), paidValueFromItems() (+5 more)

### Community 33 - "Currency Formatting & Public Pages"
Cohesion: 0.15
Nodes (13): getBalance(), formatPrice(), formatPriceAuto(), { getSetting }, getStatusSummary(), express, { formatPriceAuto, getCurrency }, { getAllContent } (+5 more)

### Community 34 - "CSS Coverage Check"
Cohesion: 0.13
Nodes (12): css, CSS_FILE, fs, IGNORED, missing, OWN_CSS, ownClasses, ownCss (+4 more)

### Community 35 - "Database Pool & Seeding"
Cohesion: 0.18
Nodes (9): isLocal, { Pool }, fs, path, { pool }, sql, bcrypt, { DEFAULT_INVOICE_TEMPLATE } (+1 more)

### Community 36 - "Support Ticket Routes"
Cohesion: 0.17
Nodes (11): { body, param, validationResult }, discord, express, { getBaseUrl, sendMailSafe, fireAndForget }, messageLimiter, { query }, rateLimit, { requireAuth } (+3 more)

### Community 37 - "Form Pattern Check"
Cohesion: 0.17
Nodes (8): db, ejs, frag, fs, i, it, { JSDOM }, r

### Community 38 - "UX Feedback Findings"
Cohesion: 0.20
Nodes (10): Étape : vérifier les motifs de validation des formulaires (scripts/check-form-patterns.js), Bouton « Fermer le ticket » pour le propriétaire, Étapes vides du configurateur (localisation unique, options supplémentaires), Écartés : artefacts du test local (Pterodactyl/Stripe non branchés), Navigation incohérente (barre latérale dashboard vs menu du haut), Campagne de retours UX à 3 personas, Persona Léa — débutante non technique, Doc « Trouver l'adresse » : IP:port ou nom d'hôte (+2 more)

### Community 39 - "Local Embedded Postgres"
Cohesion: 0.28
Nodes (7): DATA_DIR, main(), waitForPostgres(), DATA_DIR, setup(), embedded-postgres, embedded-postgres

### Community 40 - "Production Deployment Docs"
Cohesion: 0.33
Nodes (9): Variables d'environnement de production (.env), Reverse proxy nginx pour le HTTPS, Guide de déploiement en production, Unité systemd pincloud.service (alternative à PM2), Démarrage automatique au boot (pm2 startup / pm2 save), ecosystem.config.js (configuration PM2), Déploiement avec PM2, Index de la documentation PinCloud (+1 more)

### Community 41 - "Stripe Payment Docs"
Cohesion: 0.22
Nodes (9): Template PDF des factures (/admin/pdf-template), Logs PM2 et rotation (pm2-logrotate), Tarifs Stripe (2,9 % + 0,30, devise du compte), Configuration Stripe pour PinCloud, Filet de sécurité : /invoices/:id/success marque aussi la facture payée, Test de paiement (CLI Stripe, carte 4242...), Webhook /webhooks/stripe (checkout.session.completed), Un seul rail de paiement (Stripe) vs promesse de virement (+1 more)

### Community 42 - "Dev Dependencies & Tailwind"
Cohesion: 0.22
Nodes (9): jsdom, devDependencies, jsdom, tailwindcss, @tailwindcss/container-queries, @tailwindcss/forms, tailwindcss, @tailwindcss/container-queries (+1 more)

### Community 43 - "Package Metadata"
Cohesion: 0.22
Nodes (8): author, description, engines, node, license, main, name, version

### Community 44 - "Integration Test Suite"
Cohesion: 0.28
Nodes (6): getCsrf(), http, login(), querystring, request(), results

### Community 45 - "CI Pipeline Gates"
Cohesion: 0.29
Nodes (8): Étape : vérifier que le CSS couvre les classes utilisées (scripts/check-css.js), Étape : vérifier la compilation des gabarits EJS (scripts/check-views.js), Workflow CI GitHub Actions, Service Postgres 16 avec healthcheck pg_isready, Boucle d'attente de disponibilité du serveur (curl 30 s), Étape : lancer test-pincloud.js (29 tests), Refus de démarrage sur SESSION_SECRET faible (WEAK_SESSION_SECRETS), Comptes par défaut admin / client

### Community 46 - "Project Overview & Style"
Cohesion: 0.25
Nodes (8): Garde-fou : CSS Tailwind compilé à jour, Style néo-brutaliste (bordures épaisses, ombres dures, polices), Mise à jour par git pull + pm2 reload (sans coupure), Cartographie des pages (public / client / admin), Manques « pro » : API client, journal d'audit, permissions granulaires, Panel admin (role = 'admin'), Migration automatique servers.expires_at (lib/migrate.js), PinCloud — hébergeur suisse néo-brutaliste

### Community 47 - "Server Expiry Lifecycle"
Cohesion: 0.36
Nodes (8): Réglages de fin d'abonnement (EXPIRY_SUSPEND_GRACE_DAYS, EXPIRY_DELETE_AFTER_DAYS, EXPIRY_DELETE_WARN_DAYS), Politique de suppression des données (suspension, J+7, avertissement J-3), Manque : résiliation / suppression de serveur en self-service, Bug off-by-one jours restants (humanizeDuration vs daysLeft), Persona Marco — administrateur système exigeant, Changement de gamme (montée au prorata, descente immédiate), Tâche de maintenance (au démarrage puis toutes les 6 h), Cycle de vie des échéances serveur (expires_at)

### Community 48 - "Auth Middleware"
Cohesion: 0.25
Nodes (7): { query }, requireAdmin(), requireAuth(), requireGuest(), requireStaffOrAdmin(), setUser(), ticketsLib

### Community 49 - "EJS Compilation Check"
Cohesion: 0.25
Nodes (6): ejs, failures, files, fs, path, VIEWS_DIR

### Community 50 - "Brand Identity Inconsistency"
Cohesion: 0.33
Nodes (7): Constantes COMPANY et VAT_RATE (lib/pdf.js), Blocs de contenu éditables (table content_blocks, /admin/content), Cohérence du libellé sur le crédit client, Incohérence d'identité (PinCloud / PinStudio / Mathys Cerdeira / mattok.ch), Le marketing survend (équipe 7j/7, centaines de communautés, promesses invérifiables), Persona Sam — prospect prudent, PinStudio — Mathys Cerdeira (propriétaire)

### Community 51 - "Activity Log"
Cohesion: 0.33
Nodes (4): ACTION_LABELS, ipFrom(), log(), { query }

### Community 52 - "Accounts & Security Checklist"
Cohesion: 0.40
Nodes (6): Réinitialisation d'urgence par hash bcrypt en SQL, Comptes de démonstration (admin, staff, client), Procédures de changement de mot de passe (profil, admin, base), Durcissement du seed en production, Checklist de sécurité avant ouverture, Mesures de sécurité (bcrypt 12, CSRF, Helmet, rate-limit, SQL paramétré)

### Community 53 - "Offer Catalog Configuration"
Cohesion: 0.47
Nodes (6): Configuration Pterodactyl (API application, nest/egg/location), Catégories et locations (/admin/categories, /admin/locations), Guide de personnalisation de la marque, Gestion des offres (/admin/offers), Clés API Stripe (publiable / secrète, test / live), Intégration Pterodactyl

### Community 54 - "Content Blocks Library"
Cohesion: 0.47
Nodes (5): getAllContent(), getContentBlocks(), getContentValue(), pick(), { query }

### Community 55 - "Migration Runner"
Cohesion: 0.33
Nodes (5): fs, MIGRATIONS, path, { query }, runMigrations()

### Community 56 - "Package Keywords"
Cohesion: 0.33
Nodes (6): keywords, admin, dashboard, hosting, switzerland, vps

### Community 57 - "Country Flag SVGs"
Cohesion: 0.50
Nodes (4): EMOJI_TO_CODE, escapeAttr(), FLAGS, flagSvg()

### Community 58 - "CSRF Middleware"
Cohesion: 0.60
Nodes (4): crypto, csrfProtection(), generateToken(), safeCompare()

### Community 59 - "Brand Logo Imagery"
Cohesion: 0.60
Nodes (5): Cloud Motif (pale blue cloud forming rabbit body), PinCloud Brand Logo (rabbit-cloud mark), Rabbit Motif (brown/white lop-eared rabbit), Transparent-background PNG web asset, Visual identity: cloud-hosting brand expressed as a friendly animal mascot

### Community 60 - "Dashboard Server Cards"
Cohesion: 0.60
Nodes (3): apply(), fold(), pluralize()

### Community 63 - "Login & Password Recovery Views"
Cohesion: 0.67
Nodes (3): Mot de passe oublié (forgot-password.ejs), Vérification 2FA (login-2fa.ejs), Connexion (login.ejs)

## Ambiguous Edges - Review These
- `embedded-postgres pour le développement local` → `Écartés : artefacts du test local (Pterodactyl/Stripe non branchés)`  [AMBIGUOUS]
  FEEDBACK-UX.md · relation: conceptually_related_to
- `Billed duration derived from 'offer' line items (total is not monthly)` → `Admin Invoice creation form`  [AMBIGUOUS]
  views/admin/invoice-form.ejs · relation: conceptually_related_to
- `Table statusColors / statusLabels des cartes serveur` → `Section souveraineté suisse / localisations`  [AMBIGUOUS]
  views/dashboard.ejs · relation: conceptually_related_to
- `API tokens section` → `Server detail page`  [AMBIGUOUS]
  views/profile.ejs · relation: conceptually_related_to

## Knowledge Gaps
- **428 isolated node(s):** `isLocal`, `email_templates`, `health_checks`, `stripe_events`, `DATA_DIR` (+423 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **11 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **What is the exact relationship between `embedded-postgres pour le développement local` and `Écartés : artefacts du test local (Pterodactyl/Stripe non branchés)`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **What is the exact relationship between `Billed duration derived from 'offer' line items (total is not monthly)` and `Admin Invoice creation form`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **What is the exact relationship between `Table statusColors / statusLabels des cartes serveur` and `Section souveraineté suisse / localisations`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **What is the exact relationship between `API tokens section` and `Server detail page`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **Why does `{ Pool }` connect `Database Pool & Seeding` to `Referral Credits`, `Admin Routes`, `Express Server Bootstrap`, `Billing & Invoice Library`, `Subscription Auto-Renewal`, `Two-Factor Authentication`, `Maintenance & Mail Notifications`, `Offer Change Logic`, `Email & Reset Token Verification`, `Schema Verification Script`?**
  _High betweenness centrality (0.008) - this node is a cross-community bridge._
- **Why does `getSettings()` connect `Automatic Backups & Settings` to `Transactional Mailer`, `Pterodactyl API Client`, `Admin Routes`?**
  _High betweenness centrality (0.004) - this node is a cross-community bridge._
- **Why does `getSetting()` connect `Automatic Backups & Settings` to `Referral Credits`, `Currency Formatting & Public Pages`, `Client Routes`, `API Tokens & Public API`, `Internationalization & Auth Routes`, `Billing & Invoice Library`, `Subscription Auto-Renewal`, `Maintenance & Mail Notifications`?**
  _High betweenness centrality (0.004) - this node is a cross-community bridge._