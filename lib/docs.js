// Base de connaissances publique.
//
// Le contenu vit ici, en dur, et non en base : ces articles décrivent
// l'interface du site, ils évoluent donc avec le code et doivent être relus
// en même temps que lui. Une table en base aurait laissé la documentation
// dériver silencieusement à chaque changement de libellé.
//
// Règle de rédaction : tout libellé cité entre guillemets doit exister
// EXACTEMENT dans l'interface. Un article qui invente un nom de bouton coûte
// plus cher que pas d'article du tout.

const UPDATED_AT = "1er août 2026";

// ---------------------- Fabriques de balisage ----------------------
//
// Les classes sont écrites en toutes lettres : Tailwind scanne lib/**/*.js et
// n'émet que ce qu'il trouve littéralement.

function section(titre, contenu) {
    return `<section>
        <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">${titre}</h2>
        ${contenu}
    </section>`;
}

function sousTitre(texte) {
    return `<h3 class="font-headline-sm text-headline-sm uppercase mt-6 mb-3">${texte}</h3>`;
}

function para(texte) {
    return `<p class="mb-4">${texte}</p>`;
}

// Encart neutre : une précision utile mais pas bloquante.
function info(contenu) {
    return `<div class="my-4 p-4 border-border-width-thin border-on-surface bg-surface-container-lowest font-body-md text-body-md">${contenu}</div>`;
}

// Encart d'avertissement : perte de données possible, action irréversible.
function alerte(contenu) {
    return `<div class="my-4 p-4 border-border-width-thick border-error bg-error-container text-on-error-container font-body-md text-body-md">${contenu}</div>`;
}

function etapes(items) {
    return `<ol class="list-decimal pl-6 space-y-2 mb-4">${items.map((item) => `<li>${item}</li>`).join("")}</ol>`;
}

function puces(items) {
    return `<ul class="list-disc pl-6 space-y-2 mb-4">${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
}

// Libellé repris tel quel de l'interface : bouton, onglet, champ.
function ui(label) {
    return `<span class="inline-block border-border-width-thin border-on-surface bg-surface-variant text-on-surface px-2 py-0.5 font-label-sm text-label-sm uppercase">${label}</span>`;
}

function chemin(texte) {
    return `<code class="font-mono text-on-surface break-words">${texte}</code>`;
}

function lien(href, texte) {
    return `<a href="${href}" class="text-primary font-bold hover:underline">${texte}</a>`;
}

function tableau(entetes, lignes) {
    return `<div class="my-4 overflow-x-auto">
        <table class="w-full border-collapse text-left">
            <thead>
                <tr class="border-b-border-width-thick border-on-surface font-label-sm text-label-sm uppercase text-on-surface-variant">
                    ${entetes.map((e) => `<th class="py-2 pr-4">${e}</th>`).join("")}
                </tr>
            </thead>
            <tbody class="font-body-md text-body-md">
                ${lignes.map((ligne) => `<tr class="border-b border-outline-variant">${ligne.map((cell) => `<td class="py-2 pr-4 align-top">${cell}</td>`).join("")}</tr>`).join("")}
            </tbody>
        </table>
    </div>`;
}

// ---------------------- Catégories ----------------------

const CATEGORIES = [
    {
        slug: "premiers-pas",
        label: "Premiers pas",
        icon: "rocket_launch",
        description: "Commander, trouver son adresse, allumer le serveur.",
    },
    {
        slug: "serveur",
        label: "Piloter le serveur",
        icon: "terminal",
        description: "Console, version du jeu, tâches planifiées.",
    },
    {
        slug: "fichiers",
        label: "Fichiers et contenus",
        icon: "folder",
        description: "Gestionnaire de fichiers, SFTP, plugins, mondes.",
    },
    {
        slug: "donnees",
        label: "Sauvegardes et données",
        icon: "database",
        description: "Sauvegarder, restaurer, bases MySQL.",
    },
    {
        slug: "acces",
        label: "Accès et partage",
        icon: "key",
        description: "Ouvrir son serveur à quelqu'un d'autre.",
    },
    {
        slug: "facturation",
        label: "Facturation",
        icon: "receipt_long",
        description: "Factures, échéances, renouvellement automatique.",
    },
    {
        slug: "depannage",
        label: "Dépannage",
        icon: "build",
        description: "Quand ça ne marche pas.",
    },
];

// ---------------------- Articles ----------------------

const ARTICLES = [
    // ================= PILOTER LE SERVEUR =================
    {
        slug: "api-et-jetons",
        category: "serveur",
        title: "Piloter tes serveurs par l'API (jetons)",
        summary: "Créer un jeton, l'utiliser en Bearer, lister tes serveurs et envoyer une action, sans navigateur.",
        keywords: ["api", "jeton", "token", "bearer", "script", "curl", "automatisation", "cli", "ligne de commande"],
        body: [
            section("À quoi ça sert", [
                para(`Un jeton d'API te laisse piloter tes serveurs depuis un script ou un terminal, sans passer par le site. Il s'authentifie comme toi et ne donne jamais plus de droits que ton compte : un collaborateur reste limité à ses permissions, une action réservée au propriétaire l'est aussi via l'API.`),
            ].join("")),
            section("Créer un jeton", [
                etapes([
                    `Va sur ${lien("/profile#api", "ton profil, section Jetons API")}.`,
                    "Donne-lui un nom (par exemple « script de sauvegarde ») et clique sur Créer un jeton.",
                    "Copie le jeton affiché immédiatement : il commence par " + chemin("pcl_") + " et n'est montré qu'une seule fois.",
                ]),
                alerte("Le jeton ne sera plus jamais réaffiché. Si tu le perds, révoque-le et crées-en un autre. Traite-le comme un mot de passe : ne le mets pas dans un dépôt public."),
            ].join("")),
            section("L'utiliser", [
                para(`Ajoute l'en-tête ${chemin("Authorization: Bearer &lt;ton-jeton&gt;")} à tes requêtes vers ${chemin("/api")}. Deux exemples :`),
                `<pre class="my-4 p-4 overflow-x-auto bg-surface-container-lowest border-border-width-thin border-on-surface font-mono text-body-md text-on-surface"># Lister tes serveurs
curl -H "Authorization: Bearer pcl_xxxxx" https://pincloud.ch/api/servers

# Redémarrer un serveur (remplace 42 par son id)
curl -X POST https://pincloud.ch/api/servers/42/power \\
  -H "Authorization: Bearer pcl_xxxxx" \\
  -H "Content-Type: application/json" \\
  -d '{"signal":"restart"}'</pre>`,
                para(`Les réponses sont en JSON. Points d'entrée disponibles : ${chemin("GET /api/servers")}, ${chemin("GET /api/servers/:id")}, ${chemin("POST /api/servers/:id/power")} (signal ${chemin("start")}/${chemin("stop")}/${chemin("restart")}/${chemin("kill")}), ${chemin("GET /api/servers/:id/files")}, ${chemin("GET /api/invoices")}, ${chemin("GET /api/tickets")}, ${chemin("GET /api/profile")}.`),
                info("Les requêtes par jeton ne sont pas soumises au jeton anti-CSRF du site : l'en-tête Authorization suffit."),
            ].join("")),
            section("Révoquer un jeton", [
                para(`Sur ${lien("/profile#api", "la même page")}, chaque jeton indique sa date de création et son dernier usage. Le bouton Révoquer le désactive immédiatement : tout script qui l'utilise cesse aussitôt de fonctionner. Révoque un jeton dès que tu ne t'en sers plus, ou au moindre doute qu'il ait fuité.`),
            ].join("")),
        ].join(""),
    },
    // ================= PREMIERS PAS =================
    {
        slug: "commander-un-serveur",
        category: "premiers-pas",
        title: "Commander et déployer un serveur",
        summary: "Le tunnel de commande étape par étape : offre, localisation, durée, options, code promo, paiement.",
        keywords: ["commande", "acheter", "configurer", "deployer", "offre", "prix", "promo", "panier"],
        body: [
            section("Avant de commencer", [
                para(`Il faut un compte PinCloud. En haut à droite du site, ${ui("Connexion")} si tu en as déjà un, ${ui("S'enregistrer")} sinon. Tu peux composer ta configuration sans être connecté, mais le paiement demandera un compte.`),
                para(`Tout se passe sur la page ${lien("/configurer", "Configurer")}.`),
            ].join("")),
            section("Les six étapes de la page Configurer", [
                para("La page est numérotée, dans cet ordre :"),
                etapes([
                    `<strong>${ui("1. Choisir une offre")}</strong> — les offres sont regroupées par catégorie (Minecraft, Discord, VPS…). Chaque carte affiche son prix mensuel et la liste de ce qui est inclus. La vignette ${ui("Populaire")} signale l'offre mise en avant.`,
                    `<strong>${ui("2. Choisir la localisation")}</strong> — seules les localisations ouvertes pour l'offre sélectionnée s'affichent. Changer d'offre au-dessus change donc la liste.`,
                    `<strong>${ui("3. Nom du serveur")}</strong> — c'est l'étiquette qui apparaîtra dans ton espace client. Elle n'a aucune conséquence technique et peut contenir des espaces. 100 caractères maximum.`,
                    `<strong>${ui("4. Durée")}</strong> — la durée d'abonnement. Les durées longues portent une réduction, affichée sur la vignette (par exemple <strong>-10 %</strong>) ; les autres indiquent ${ui("Sans réduction")}.`,
                    `<strong>${ui("5. Options supplémentaires")}</strong> — des curseurs pour ajouter de la RAM, du stockage, du CPU ou des slots de sauvegarde. Le prix par unité et le supplément mensuel s'affichent à droite du curseur.`,
                    `<strong>${ui("6. Code promo")}</strong> — saisis le code puis clique sur ${ui("Valider")}. La réduction n'apparaît dans le ${ui("Récapitulatif")} qu'une fois le code validé.`,
                ]),
                info(`Le bloc ${ui("Récapitulatif")}, à droite, se met à jour à chaque changement : offre, localisation, extras, durée, réductions, et ${ui("Total")} en bas.`),
            ].join("")),
            section("Renouvellement automatique et crédit", [
                para(`Deux cases se trouvent dans le récapitulatif, juste avant le total :`),
                puces([
                    `${ui("Renouveler automatiquement")} — visible seulement si tu es connecté. Ta carte est enregistrée pendant le paiement, puis débitée quelques jours avant chaque échéance. Résiliable à tout moment depuis la fiche du serveur.`,
                    `${ui("Utiliser mon crédit")} — visible seulement si tu as un solde de parrainage. Le crédit est déduit du montant à payer, dans la limite du total.`,
                ]),
            ].join("")),
            section("Payer et attendre le déploiement", [
                etapes([
                    `Clique sur ${ui("Déployer le serveur")}.`,
                    "Une facture est générée, puis tu es redirigé vers le paiement en ligne.",
                    `Une fois le paiement confirmé, le serveur apparaît dans ton ${lien("/dashboard", "espace client")}.`,
                ]),
                info(`Le déploiement n'est pas instantané. Tant que l'adresse n'est pas attribuée, la fiche affiche <em>En cours d'attribution</em> et le tableau de bord <em>adresse en attente</em>. Tu reçois un e-mail dès qu'elle est prête. Voir ${lien("/docs/trouver-adresse-de-connexion", "Trouver l'adresse de connexion")}.`),
            ].join("")),
        ].join(""),
    },
    {
        slug: "trouver-adresse-de-connexion",
        category: "premiers-pas",
        title: "Trouver l'adresse de connexion de ton serveur",
        summary: "Où lire l'adresse IP et le port, et comment les donner à tes joueurs.",
        keywords: ["ip", "adresse", "port", "connexion", "rejoindre", "multijoueur", "se connecter"],
        body: [
            section("Où la trouver", [
                etapes([
                    `Va dans ton ${lien("/dashboard", "espace client")}.`,
                    "Clique sur la carte du serveur concerné.",
                    `Sur la fiche du serveur, la carte ${ui("État")} affiche en premier ${ui("Adresse de connexion")}.`,
                ]),
                para(`Le bouton à droite de l'adresse la copie dans le presse-papier. Le tableau de bord en donne aussi un aperçu, sur la ligne ${ui("Adresse")} de chaque carte.`),
            ].join("")),
            section("À quoi elle ressemble", [
                para(`L'adresse se présente le plus souvent sous la forme ${chemin("192.0.2.10:25565")} — une adresse IP, deux-points, un port — mais elle peut aussi être un nom d'hôte, par exemple ${chemin("play.exemple.ch")}. Dans tous les cas, c'est la chaîne exacte affichée sur ta fiche que tu partages à tes joueurs, telle quelle.`),
                sousTitre("Minecraft Java"),
                etapes([
                    "Menu <strong>Multijoueur</strong>.",
                    "<strong>Ajouter un serveur</strong>.",
                    "Colle l'adresse complète dans <strong>Adresse du serveur</strong>.",
                ]),
                info(`Si le port est ${chemin("25565")} (le port par défaut de Minecraft), tu peux ne donner que l'adresse IP. Pour tout autre port, il est obligatoire.`),
                sousTitre("Minecraft Bedrock"),
                para("Adresse et port se saisissent dans deux champs séparés : mets ce qui précède les deux-points dans l'un, ce qui suit dans l'autre."),
            ].join("")),
            section("Elle affiche « En cours d'attribution »", [
                para("C'est normal juste après une commande : le panel n'a pas encore attribué d'adresse au serveur. Elle apparaît d'elle-même en quelques minutes, et tu reçois un e-mail à ce moment-là. Rien à faire de ton côté."),
                para(`Si plus d'une heure passe sans adresse, ${lien("/support/new", "ouvre un ticket")} en précisant le nom du serveur.`),
            ].join("")),
            section("Bon à savoir", [
                puces([
                    "Fie-toi toujours à l'adresse exacte affichée sur ta fiche serveur : c'est elle, et elle seule, que tes joueurs utilisent — qu'il s'agisse d'une IP avec un port ou d'un nom d'hôte.",
                    "L'adresse ne change pas d'elle-même. Elle peut changer après une migration décidée par l'équipe, et tu en es alors prévenu.",
                    `La carte ${ui("État")} indique aussi la ${ui("Localisation")} du serveur et rappelle que les ${ui("Données en Suisse")} y restent.`,
                ]),
            ].join("")),
        ].join(""),
    },
    {
        slug: "demarrer-arreter-redemarrer",
        category: "premiers-pas",
        title: "Démarrer, arrêter et redémarrer ton serveur",
        summary: "Les quatre boutons d'alimentation, ce qu'ils font vraiment, et lequel éviter.",
        keywords: ["demarrer", "arreter", "redemarrer", "start", "stop", "restart", "kill", "alimentation", "eteindre"],
        body: [
            section("Où sont les boutons", [
                para(`Sur la fiche du serveur, onglet ${ui("Console")} : les boutons d'alimentation sont juste au-dessus de la sortie de la console.`),
                info(`Si le panel d'hébergement est momentanément injoignable, l'onglet s'appelle ${ui("Actions")} et présente les mêmes boutons sous forme de grandes tuiles, avec les barres CPU, RAM et Disque.`),
            ].join("")),
            section("Les quatre boutons", [
                tableau(
                    ["Bouton", "Ce qu'il fait"],
                    [
                        [ui("Démarrer"), "Lance le serveur. La console affiche les lignes de démarrage au fur et à mesure."],
                        [ui("Redémarrer"), "Arrêt propre puis relance. C'est ce qu'il faut après avoir modifié un fichier de configuration ou ajouté un plugin."],
                        [ui("Arrêter"), "Arrêt propre : le jeu sauvegarde puis rend la main. C'est toujours le bon choix."],
                        [ui("Forcer l'arrêt"), "Tue le processus immédiatement, sans lui laisser le temps de sauvegarder."],
                    ]
                ),
                alerte(`${ui("Forcer l'arrêt")} demande une confirmation, et pour cause : le serveur est tué sans sauvegarder, des données de jeu peuvent être perdues. Ne l'utilise que si ${ui("Arrêter")} n'a rien donné après une bonne minute.`),
            ].join("")),
            section("Suivre l'état du serveur", [
                para("Un indicateur en haut de la fiche, sous le nom du serveur, donne l'état réel seconde par seconde. Il reste visible quel que soit l'onglet ouvert."),
                tableau(
                    ["Libellé", "Signification"],
                    [
                        [ui("En marche"), "Le serveur tourne, les joueurs peuvent se connecter."],
                        [ui("Démarrage"), "Le démarrage est en cours. Selon les plugins, cela peut prendre une à deux minutes."],
                        [ui("Hors ligne"), "Le serveur est arrêté."],
                        [ui("Arrêt en cours"), "Arrêt propre en cours."],
                        [ui("Installation"), "Le script d'installation est en train de tourner (première mise en route ou réinstallation)."],
                        [ui("En préparation"), "Le serveur vient d'être commandé et n'est pas encore provisionné."],
                        [ui("Suspendu"), `L'accès est coupé. Voir ${lien("/docs/serveur-suspendu-ou-expire", "Mon serveur est suspendu")}.`],
                    ]
                ),
            ].join("")),
            section("Automatiser un redémarrage", [
                para(`Un redémarrage quotidien fait beaucoup de bien à un serveur chargé de plugins. Il se programme dans l'onglet ${ui("Tâches")} : voir ${lien("/docs/taches-planifiees", "Programmer une tâche planifiée")}.`),
            ].join("")),
            section("Et les collaborateurs ?", [
                para(`Les actions d'alimentation font partie de ce qu'un collaborateur peut faire. Voir ${lien("/docs/ajouter-un-collaborateur", "Ajouter un collaborateur")}.`),
            ].join("")),
        ].join(""),
    },

    // ================= PILOTER LE SERVEUR =================
    {
        slug: "utiliser-la-console",
        category: "serveur",
        title: "Utiliser la console et envoyer des commandes",
        summary: "Lire les lignes du serveur en direct, envoyer une commande, comprendre les tuiles CPU / Mémoire / Disque / Réseau.",
        keywords: ["console", "commande", "logs", "terminal", "op", "whitelist", "say", "stop"],
        body: [
            section("Ouvrir la console", [
                para(`Fiche du serveur, onglet ${ui("Console")}. La connexion s'établit toute seule : la pastille passe de ${ui("Connexion…")} à l'état réel du serveur.`),
                info("La console est en direct. Changer d'onglet sur la fiche ne coupe pas la connexion et ne perd pas les lignes déjà reçues. Recharger la page, en revanche, repart d'un historique vide."),
            ].join("")),
            section("Envoyer une commande", [
                etapes([
                    `Clique dans le champ ${ui("Tape une commande puis Entrée…")}.`,
                    `Saisis la commande, puis appuie sur Entrée ou clique sur ${ui("Envoyer")}.`,
                ]),
                alerte("Les commandes ne sont acceptées que lorsque le serveur tourne. Tant qu'il est arrêté, le champ reste désactivé."),
                sousTitre("Écrire la commande au bon format"),
                para(`Depuis la console, tu es la console du serveur, pas un joueur : <strong>pas de barre oblique</strong> devant la commande. On écrit ${chemin("op Pseudo")}, pas <span class="font-mono">/op Pseudo</span>.`),
                tableau(
                    ["Commande", "Effet (Minecraft)"],
                    [
                        [chemin("op Pseudo"), "Donne les droits d'opérateur à un joueur."],
                        [chemin("whitelist add Pseudo"), "Ajoute un joueur à la liste blanche."],
                        [chemin("say Message"), "Envoie un message à tout le monde."],
                        [chemin("save-all"), "Force une sauvegarde du monde par le jeu."],
                        [chemin("stop"), `Arrête proprement le serveur. Équivaut au bouton ${ui("Arrêter")}.`],
                    ]
                ),
            ].join("")),
            section("Les tuiles de ressources", [
                para("Au-dessus de la sortie, quatre tuiles se rafraîchissent en direct :"),
                puces([
                    `${ui("CPU")} — la consommation processeur, rapportée à la limite de ton offre.`,
                    `${ui("Mémoire")} — la RAM utilisée sur la RAM allouée.`,
                    `${ui("Disque")} — l'espace occupé sur l'espace alloué.`,
                    `${ui("Réseau")} — le trafic entrant et sortant.`,
                ]),
                info(`Une tuile ${ui("Mémoire")} ou ${ui("Disque")} au maximum est une cause classique de plantage. Voir ${lien("/docs/serveur-ne-demarre-pas", "Mon serveur ne démarre pas")}.`),
            ].join("")),
            section("Lire une erreur", [
                para(`Quand quelque chose ne va pas, la ligne utile est presque toujours celle qui suit immédiatement ${chemin("ERROR")} ou ${chemin("Caused by:")}. C'est cette ligne qu'il faut copier dans un ticket, pas la capture d'écran de toute la console.`),
            ].join("")),
        ].join(""),
    },
    {
        slug: "changer-version-et-reinstaller",
        category: "serveur",
        title: "Changer la version ou le type de serveur",
        summary: "Modifier les variables de démarrage, passer de Vanilla à Paper, et pourquoi la réinstallation est obligatoire.",
        keywords: ["version", "reinstaller", "reinstallation", "egg", "paper", "spigot", "forge", "fabric", "vanilla", "jar", "variables", "demarrage"],
        body: [
            section("Où ça se passe", [
                para(`Fiche du serveur, onglet ${ui("Configuration")}. Il contient deux sections : ${ui("Configuration du serveur")} et ${ui("Changer d'egg / Réinstaller")}.`),
                info("Cet onglet est réservé au propriétaire du serveur. Un collaborateur ne le voit pas."),
            ].join("")),
            section("Modifier les variables de démarrage", [
                para(`La section ${ui("Configuration du serveur")} liste les réglages propres à ton type de serveur : version du jeu, nom du fichier ${chemin(".jar")}, options de la machine virtuelle Java, etc. Chaque champ porte une courte description sous lui.`),
                etapes([
                    "Modifie la ou les valeurs voulues.",
                    `Clique sur ${ui("Enregistrer la configuration")}.`,
                ]),
                puces([
                    `Certains champs sont grisés et portent la mention <em>Imposé par le type de serveur, non modifiable.</em> : ils sont figés par l'egg, tu ne peux pas y toucher.`,
                    "Le serveur continue de tourner avec sa configuration actuelle : enregistrer ne redémarre rien.",
                ]),
                alerte(`<strong>Enregistrer ne suffit pas.</strong> Un changement de version ou de variante ne prend effet qu'après une réinstallation. Sans elle, le serveur redémarrera exactement comme avant.`),
            ].join("")),
            section("Changer de type de serveur et réinstaller", [
                para(`La section ${ui("Changer d'egg / Réinstaller")} sert aux deux : basculer d'un type de serveur à un autre (par exemple de Vanilla à Paper) et rejouer le script d'installation.`),
                etapes([
                    `<strong>Fais d'abord une sauvegarde</strong> : onglet ${ui("Sauvegardes")}, bouton ${ui("Créer une sauvegarde")}, et attends qu'elle passe à l'état ${ui("Prête")}.`,
                    `Dans la liste ${ui("Type de serveur")}, choisis la variante voulue. Si tu ne changes pas de type, laisse la valeur affichée.`,
                    `Clique sur ${ui("Réinstaller")} et confirme.`,
                    `L'indicateur d'état passe à ${ui("Installation")}. Attends la fin avant de toucher aux fichiers.`,
                ]),
                alerte(`La réinstallation ne supprime pas tout, mais <strong>des pertes de données sont possibles</strong> : le script d'installation est rejoué et peut écraser les fichiers qu'il gère, notamment la configuration et les fichiers du jeu. La sauvegarde préalable n'est pas une formalité.`),
            ].join("")),
            section("Après la réinstallation", [
                puces([
                    `Vérifie tes plugins et mods : un ${chemin(".jar")} prévu pour une autre version ne se chargera pas. Voir ${lien("/docs/installer-un-plugin-ou-un-mod", "Installer un plugin ou un mod")}.`,
                    `Contrôle ${chemin("server.properties")} depuis le gestionnaire de fichiers : le script a pu le régénérer.`,
                    `Si le serveur refuse de démarrer, lis la console avant tout : ${lien("/docs/serveur-ne-demarre-pas", "Mon serveur ne démarre pas")}.`,
                ]),
            ].join("")),
        ].join(""),
    },
    {
        slug: "taches-planifiees",
        category: "serveur",
        title: "Programmer une tâche planifiée",
        summary: "Redémarrage nocturne, message périodique, commande automatique : la syntaxe cron et le formulaire, champ par champ.",
        keywords: ["tache", "planifiee", "cron", "redemarrage", "automatique", "schedule", "horaire", "nocturne"],
        body: [
            section("À quoi ça sert", [
                para(`L'onglet ${ui("Tâches")} de la fiche du serveur permet de déclencher une action à heure fixe : un redémarrage nocturne, un message d'avertissement avant maintenance, une commande de nettoyage périodique.`),
                info("Les tâches planifiées sont accessibles aux collaborateurs : planifier un redémarrage relève de la gestion courante du serveur."),
            ].join("")),
            section("Créer une tâche", [
                para(`Le formulaire ${ui("Nouvelle tâche")} est en bas de l'onglet.`),
                etapes([
                    `<strong>${ui("Nom")}</strong> — libre, pour t'y retrouver. Par exemple <em>Redémarrage nocturne</em>.`,
                    `<strong>${ui("Horaire (cron)")}</strong> — cinq champs : ${ui("Minute")}, ${ui("Heure")}, ${ui("Jour du mois")}, ${ui("Mois")}, ${ui("Jour semaine")}. Les valeurs par défaut (${chemin("0")}, ${chemin("4")}, ${chemin("*")}, ${chemin("*")}, ${chemin("*")}) signifient « tous les jours à 4 h 00 ».`,
                    `<strong>${ui("Action")}</strong> — au choix ${ui("Alimentation (démarrer, arrêter, redémarrer)")} ou ${ui("Commande console")}.`,
                    `<strong>${ui("Valeur")}</strong> — pour l'alimentation : ${chemin("start")}, ${chemin("stop")} ou ${chemin("restart")}. Pour une commande : ce que tu taperais dans la console, sans barre oblique.`,
                    `<strong>${ui("Exécuter seulement si le serveur tourne")}</strong> — coche-la pour qu'une tâche ne réveille pas un serveur volontairement éteint.`,
                    `Clique sur ${ui("Créer la tâche")}.`,
                ]),
            ].join("")),
            section("Comprendre les cinq champs cron", [
                para(`Le caractère ${chemin("*")} signifie « chaque ». Quelques exemples courants :`),
                tableau(
                    ["Minute", "Heure", "Jour du mois", "Mois", "Jour semaine", "Résultat"],
                    [
                        [chemin("0"), chemin("4"), chemin("*"), chemin("*"), chemin("*"), "Tous les jours à 4 h 00"],
                        [chemin("0"), chemin("*/6"), chemin("*"), chemin("*"), chemin("*"), "Toutes les 6 heures, à l'heure pile"],
                        [chemin("*/30"), chemin("*"), chemin("*"), chemin("*"), chemin("*"), "Toutes les 30 minutes"],
                        [chemin("30"), chemin("5"), chemin("*"), chemin("*"), chemin("1"), "Chaque lundi à 5 h 30"],
                        [chemin("0"), chemin("3"), chemin("1"), chemin("*"), chemin("*"), "Le 1er de chaque mois à 3 h 00"],
                    ]
                ),
            ].join("")),
            section("Gérer les tâches existantes", [
                para(`Chaque tâche de la liste affiche son état — ${ui("Active")} ou ${ui("En pause")} —, son horaire, ses actions et sa <em>Prochaine exécution</em>.`),
                puces([
                    `${ui("Mettre en pause")} suspend la tâche sans la supprimer. Le bouton devient alors ${ui("Activer")}.`,
                    `${ui("Supprimer")} l'efface définitivement, après confirmation.`,
                    `Une tâche sans action affiche <em>Aucune action — cette tâche ne fait rien.</em> : il faut la recréer avec une action.`,
                ]),
            ].join("")),
            section("Pas de sauvegarde en tâche planifiée", [
                alerte(`Il n'existe volontairement <strong>aucune action « sauvegarde »</strong> dans les tâches planifiées. Le rythme des sauvegardes automatiques est fixé par l'équipe PinCloud pour tout le monde. Pour une sauvegarde ponctuelle, passe par l'onglet ${ui("Sauvegardes")} et le bouton ${ui("Créer une sauvegarde")}. Voir ${lien("/docs/sauvegardes", "Sauvegarder et restaurer ton serveur")}.`),
            ].join("")),
            section("Exemple complet : redémarrage nocturne annoncé", [
                para("Deux tâches, pas une seule :"),
                etapes([
                    `Une tâche <em>Avertissement</em> : minute ${chemin("55")}, heure ${chemin("3")}, action ${ui("Commande console")}, valeur ${chemin("say Redemarrage dans 5 minutes")}.`,
                    `Une tâche <em>Redémarrage nocturne</em> : minute ${chemin("0")}, heure ${chemin("4")}, action ${ui("Alimentation (démarrer, arrêter, redémarrer)")}, valeur ${chemin("restart")}, case ${ui("Exécuter seulement si le serveur tourne")} cochée.`,
                ]),
            ].join("")),
        ].join(""),
    },

    // ================= FICHIERS =================
    {
        slug: "gestionnaire-de-fichiers",
        category: "fichiers",
        title: "Accéder aux fichiers de ton serveur",
        summary: "Naviguer, éditer, envoyer et supprimer des fichiers depuis le navigateur.",
        keywords: ["fichiers", "dossier", "editer", "envoyer", "upload", "telecharger", "supprimer", "properties"],
        body: [
            section("Ouvrir le gestionnaire de fichiers", [
                para(`Fiche du serveur, bouton ${ui("Fichiers")} en haut à droite. La page s'intitule <em>Gestionnaire de fichiers du serveur</em> et s'ouvre sur ${ui("Dossier : /")}, la racine du serveur.`),
                puces([
                    "Un clic sur un nom de dossier entre dedans.",
                    `Le lien ${ui("Dossier parent")} remonte d'un cran.`,
                    `Le tableau donne pour chaque entrée son ${ui("Nom")}, sa ${ui("Taille")} et sa date de modification (${ui("Modifié")}).`,
                ]),
                alerte("Arrête le serveur avant de modifier ou supprimer des fichiers de jeu, en particulier ceux du monde. Écrire dans un fichier que le serveur a ouvert le corrompt, et le jeu réécrira par-dessus tes modifications au prochain arrêt."),
            ].join("")),
            section("Éditer un fichier", [
                etapes([
                    `Clique sur ${ui("Éditer")} à droite de la ligne du fichier.`,
                    "Modifie le contenu dans la zone de texte.",
                    `Clique sur ${ui("Sauvegarder")}. Le bouton ${ui("Annuler")} revient au dossier sans rien écrire.`,
                ]),
                info(`Les fichiers que l'on édite le plus souvent sur un serveur Minecraft : ${chemin("server.properties")}, ${chemin("eula.txt")}, ${chemin("ops.json")}, ${chemin("whitelist.json")}, et les fichiers ${chemin(".yml")} dans ${chemin("plugins/")}.`),
            ].join("")),
            section("Envoyer un fichier depuis ton ordinateur", [
                para(`La zone ${ui("Envoyer un fichier")} accepte le glisser-déposer, ou la sélection classique suivie du bouton ${ui("Envoyer")}. La destination est le dossier affiché en haut de la page — vérifie-la avant d'envoyer.`),
                puces([
                    "<strong>512 Mo maximum par fichier.</strong> Au-delà, le fichier est refusé avant même d'être envoyé.",
                    "Tu peux sélectionner plusieurs fichiers d'un coup : ils partent l'un après l'autre, avec une barre de progression.",
                    "Les octets ne transitent pas par le site : ils vont directement au nœud d'hébergement.",
                ]),
                info(`Pour un fichier de plus de 512 Mo, ou pour transférer un dossier entier, utilise le ${lien("/docs/se-connecter-en-sftp", "SFTP")}.`),
            ].join("")),
            section("Télécharger un fichier depuis une URL", [
                para(`Le second formulaire en haut de page fait récupérer un fichier directement par le serveur, sans passer par ton ordinateur. Pratique pour un plugin de plusieurs centaines de méga-octets.`),
                etapes([
                    `Colle le lien direct dans le champ ${ui("https://...")}.`,
                    `Indique le nom du fichier de destination dans le champ ${ui("nom.ext")}, extension comprise.`,
                    `Clique sur ${ui("Télécharger")}.`,
                ]),
                puces([
                    "L'URL doit être un lien direct vers le fichier, pas une page de téléchargement intermédiaire.",
                    "Seules les adresses publiques sont acceptées : les adresses internes sont refusées pour des raisons de sécurité.",
                ]),
            ].join("")),
            section("Créer un dossier, supprimer un fichier", [
                puces([
                    `<strong>Créer un dossier</strong> : saisis son nom dans le champ ${ui("Nouveau dossier")} en haut de page puis clique sur ${ui("Créer")}. Il est créé dans le dossier courant.`,
                    `<strong>Supprimer</strong> : bouton ${ui("Supprimer")} à droite de la ligne, avec confirmation. C'est définitif — seule une sauvegarde permet de revenir en arrière.`,
                ]),
            ].join("")),
            section("Ce que le gestionnaire ne fait pas", [
                puces([
                    "<strong>Il ne décompresse pas les archives.</strong> Envoyer un fichier <span class=\"font-mono\">.zip</span> le dépose tel quel ; rien ne l'extrait.",
                    "Il ne renomme pas les fichiers.",
                    "Il ne déplace pas un fichier d'un dossier à un autre.",
                ]),
                info(`Pour ces trois opérations, passe par le ${lien("/docs/se-connecter-en-sftp", "SFTP")}, qui les gère toutes depuis ton client habituel.`),
            ].join("")),
        ].join(""),
    },
    {
        slug: "se-connecter-en-sftp",
        category: "fichiers",
        title: "Se connecter en SFTP",
        summary: "Récupérer hôte, port et utilisateur, générer un mot de passe, configurer FileZilla ou WinSCP.",
        keywords: ["sftp", "ftp", "filezilla", "winscp", "transfert", "mot de passe", "hote", "port"],
        body: [
            section("Pourquoi le SFTP", [
                para("Le gestionnaire de fichiers du site couvre le quotidien. Le SFTP prend le relais dès qu'il s'agit de gros volumes ou d'arborescences entières :"),
                puces([
                    "les fichiers de plus de 512 Mo ;",
                    "un dossier complet, comme un monde Minecraft ;",
                    "renommer, déplacer, décompresser ;",
                    "synchroniser un dossier local avec le serveur.",
                ]),
            ].join("")),
            section("Récupérer tes identifiants", [
                para(`Fiche du serveur, onglet ${ui("Accès")}, section ${ui("Accès SFTP")}. Trois cases y sont affichées :`),
                puces([
                    `${ui("Hôte")} — l'adresse du serveur SFTP. Elle n'est pas forcément la même que l'adresse de connexion au jeu.`,
                    `${ui("Port")} — presque toujours différent du port du jeu. Recopie-le tel quel.`,
                    `${ui("Utilisateur")} — ton identifiant, propre à ce serveur.`,
                ]),
                alerte(`L'accès SFTP est <strong>réservé au propriétaire</strong> du serveur : ce sont des identifiants personnels, ils ne peuvent pas être confiés à un collaborateur. Si quelqu'un doit toucher aux fichiers, ajoute-le comme ${lien("/docs/ajouter-un-collaborateur", "collaborateur")} et laisse-le utiliser le gestionnaire de fichiers.`),
            ].join("")),
            section("Obtenir le mot de passe", [
                para("PinCloud ne conserve pas ton mot de passe SFTP en clair : il ne peut donc pas t'être réaffiché, seulement remplacé."),
                etapes([
                    `Clique sur ${ui("Régénérer le mot de passe SFTP")} et confirme.`,
                    `Un encart ${ui("Nouveau mot de passe SFTP")} apparaît. <strong>Copie-le immédiatement</strong> : c'est la seule et unique fois qu'il s'affiche.`,
                ]),
                alerte("Régénérer coupe l'ancien mot de passe sur-le-champ. Tous les clients FTP et scripts qui l'utilisaient seront déconnectés tant qu'ils n'auront pas le nouveau."),
            ].join("")),
            section("Configurer ton client", [
                sousTitre("FileZilla"),
                etapes([
                    "<strong>Fichier</strong> puis <strong>Gestionnaire de sites</strong>, <strong>Nouveau site</strong>.",
                    `<strong>Protocole</strong> : <em>SFTP - SSH File Transfer Protocol</em>. Surtout pas <em>FTP</em>.`,
                    `<strong>Hôte</strong> et <strong>Port</strong> : les valeurs de l'onglet ${ui("Accès")}.`,
                    "<strong>Type d'authentification</strong> : <em>Normale</em>.",
                    "<strong>Utilisateur</strong> et <strong>Mot de passe</strong> : ceux que tu viens de relever.",
                    "<strong>Connexion</strong>. Accepte la clé d'hôte à la première connexion.",
                ]),
                sousTitre("WinSCP"),
                para("Même principe : protocole <em>SFTP</em>, puis nom d'hôte, numéro de port, nom d'utilisateur et mot de passe."),
                info("Tu arrives directement à la racine du serveur, celle que le gestionnaire de fichiers affiche sous <span class=\"font-mono\">/</span>."),
            ].join("")),
            section("Si la connexion échoue", [
                puces([
                    "<strong>Authentification refusée</strong> : le mot de passe a probablement été régénéré depuis. Régénère-en un et recopie-le.",
                    "<strong>Connexion refusée ou expirée</strong> : vérifie que tu utilises bien SFTP et non FTP, et que le port est celui de l'onglet, pas 21 ni 22 par défaut.",
                    `<strong>La section affiche « Les informations de connexion SFTP ne sont pas encore disponibles pour ce serveur. »</strong> : le serveur n'est pas encore complètement provisionné. Attends quelques minutes.`,
                ]),
            ].join("")),
        ].join(""),
    },
    {
        slug: "installer-un-plugin-ou-un-mod",
        category: "fichiers",
        title: "Installer un plugin ou un mod",
        summary: "Déposer un .jar dans le bon dossier, redémarrer, vérifier qu'il se charge — et quoi faire s'il casse tout.",
        keywords: ["plugin", "mod", "jar", "paper", "spigot", "bukkit", "forge", "fabric", "installer", "modpack"],
        body: [
            section("Vérifie d'abord ton type de serveur", [
                para("Un serveur Minecraft ne charge des extensions que si son logiciel le prévoit :"),
                tableau(
                    ["Ton serveur", "Extensions acceptées", "Dossier"],
                    [
                        ["Paper, Spigot, Bukkit, Purpur", "Plugins", chemin("plugins")],
                        ["Forge, Fabric, NeoForge", "Mods", chemin("mods")],
                        ["Vanilla", "Aucune", "—"],
                    ]
                ),
                info(`Si tu es en Vanilla et que tu veux des plugins, il faut changer de type de serveur : voir ${lien("/docs/changer-version-et-reinstaller", "Changer la version ou le type de serveur")}. Un mod Forge ne fonctionnera jamais sur un serveur Paper, et inversement.`),
            ].join("")),
            section("Installer le fichier", [
                etapes([
                    `Télécharge le ${chemin(".jar")} depuis le site officiel du plugin, en prenant bien la version qui correspond à celle de ton serveur.`,
                    `Sur la fiche du serveur, onglet ${ui("Console")}, clique sur ${ui("Arrêter")} et attends l'état ${ui("Hors ligne")}.`,
                    `Clique sur ${ui("Fichiers")} en haut de la fiche.`,
                    `Ouvre le dossier ${chemin("plugins")} (ou ${chemin("mods")}). S'il n'existe pas, crée-le : champ ${ui("Nouveau dossier")} puis bouton ${ui("Créer")}.`,
                    `Dépose le ${chemin(".jar")} dans la zone ${ui("Envoyer un fichier")} et clique sur ${ui("Envoyer")}. Pour un fichier volumineux avec un lien direct, utilise plutôt les champs ${ui("https://...")} et ${ui("nom.ext")} suivis de ${ui("Télécharger")}.`,
                    `Reviens sur la fiche du serveur et clique sur ${ui("Démarrer")}.`,
                    `Surveille la console : le plugin annonce son chargement (par exemple <em>Enabling MonPlugin v1.2</em>).`,
                ]),
                alerte("Ne renomme jamais un plugin en <span class=\"font-mono\">.jar.jar</span> ou sans extension : il sera ignoré en silence."),
            ].join("")),
            section("Configurer le plugin", [
                para(`La plupart des plugins créent leur configuration <strong>au premier démarrage</strong>, dans ${chemin("plugins/NomDuPlugin/config.yml")}. Il faut donc démarrer une première fois avant de pouvoir régler quoi que ce soit.`),
                etapes([
                    `${ui("Arrêter")} le serveur.`,
                    `${ui("Fichiers")}, puis ouvre ${chemin("plugins")} et le dossier du plugin.`,
                    `${ui("Éditer")} le fichier, modifie, puis ${ui("Sauvegarder")}.`,
                    `${ui("Démarrer")}.`,
                ]),
                info(`Les fichiers ${chemin(".yml")} sont sensibles à l'indentation : uniquement des espaces, jamais de tabulation. Une seule tabulation empêche le plugin — et parfois le serveur entier — de démarrer.`),
            ].join("")),
            section("Installer plusieurs mods (modpack)", [
                puces([
                    `Un modpack est un lot de ${chemin(".jar")} à déposer dans ${chemin("mods")}. Tous doivent viser la même version du jeu et le même chargeur (Forge ou Fabric).`,
                    `Les modpacks pèsent souvent plus que la limite d'envoi du navigateur : passe par le ${lien("/docs/se-connecter-en-sftp", "SFTP")}.`,
                    `Un modpack demande beaucoup de RAM. Surveille la tuile ${ui("Mémoire")} de la console et, au besoin, augmente la RAM depuis ${lien("/configurer", "la page Configurer")} ou par ticket.`,
                ]),
            ].join("")),
            section("Le serveur ne démarre plus après l'ajout", [
                etapes([
                    `Ouvre l'onglet ${ui("Console")} et cherche le nom du fichier fautif après ${chemin("ERROR")} ou ${chemin("Caused by:")}.`,
                    `${ui("Fichiers")}, dossier ${chemin("plugins")} ou ${chemin("mods")}, bouton ${ui("Supprimer")} sur ce fichier.`,
                    `${ui("Démarrer")}. Si le serveur repart, le coupable est identifié : cherche une version compatible.`,
                ]),
                para(`Le détail des autres causes est dans ${lien("/docs/serveur-ne-demarre-pas", "Mon serveur ne démarre pas")}.`),
            ].join("")),
        ].join(""),
    },
    {
        slug: "importer-un-monde",
        category: "fichiers",
        title: "Importer un monde Minecraft existant",
        summary: "Transférer un monde local ou venu d'un autre hébergeur sans le corrompre.",
        keywords: ["monde", "world", "importer", "migrer", "transferer", "map", "level-name", "nether", "end"],
        body: [
            section("Ce qu'il faut savoir avant", [
                alerte("Le gestionnaire de fichiers du site <strong>ne décompresse pas les archives</strong>. Envoyer un <span class=\"font-mono\">.zip</span> de ton monde ne servira à rien : il restera une archive. Pour un monde, passe par le SFTP."),
                para(`Un monde Minecraft Java, c'est en général trois dossiers à la racine du serveur : ${chemin("world")} (le monde principal), ${chemin("world_nether")} et ${chemin("world_the_end")}. Sur un serveur Paper ou Spigot, les trois sont bien séparés ; dans un monde issu du jeu solo, le Nether et l'End sont des sous-dossiers ${chemin("DIM-1")} et ${chemin("DIM1")} à l'intérieur du dossier du monde.`),
            ].join("")),
            section("Marche à suivre", [
                etapes([
                    `<strong>Arrête le serveur.</strong> Onglet ${ui("Console")}, bouton ${ui("Arrêter")}, jusqu'à l'état ${ui("Hors ligne")}. Copier un monde par-dessus un serveur qui tourne le corrompt.`,
                    `<strong>Fais une sauvegarde.</strong> Onglet ${ui("Sauvegardes")}, bouton ${ui("Créer une sauvegarde")}. Elle te permettra de revenir à l'état d'avant si l'import se passe mal.`,
                    `<strong>Prépare ton SFTP.</strong> Onglet ${ui("Accès")}, section ${ui("Accès SFTP")}. Relève ${ui("Hôte")}, ${ui("Port")}, ${ui("Utilisateur")} et régénère un mot de passe si nécessaire. Détail dans ${lien("/docs/se-connecter-en-sftp", "Se connecter en SFTP")}.`,
                    `<strong>Connecte-toi</strong> et place-toi à la racine ${chemin("/")}.`,
                    `<strong>Écarte l'ancien monde.</strong> Renomme ${chemin("world")} en ${chemin("world_ancien")} plutôt que de le supprimer : si l'import échoue, tu récupères l'existant.`,
                    `<strong>Envoie tes dossiers</strong> de monde à la racine. Si ton monde vient du jeu solo, envoie le dossier et renomme-le ${chemin("world")}.`,
                    `<strong>Vérifie ${chemin("server.properties")}.</strong> Depuis ${ui("Fichiers")}, bouton ${ui("Éditer")} : la ligne ${chemin("level-name=")} doit porter exactement le nom du dossier envoyé.`,
                    `<strong>Démarre</strong> et surveille la console pendant le chargement du monde.`,
                ]),
            ].join("")),
            section("Points de vigilance", [
                puces([
                    `<strong>Version du jeu.</strong> Un monde ouvert avec une version plus récente que celle du serveur ne se chargera pas. Aligne d'abord la version : ${lien("/docs/changer-version-et-reinstaller", "Changer la version ou le type de serveur")}. Un monde peut monter de version, jamais redescendre.`,
                    `<strong>Ordre des opérations.</strong> Si tu changes aussi de type de serveur, <strong>réinstalle d'abord</strong>, importe le monde ensuite : le script d'installation peut écraser ce que tu viens de déposer.`,
                    `<strong>Plugins liés au monde</strong> (protections de zones, économie) : leurs données vivent dans ${chemin("plugins/")}, pas dans le dossier du monde. Transfère aussi ces dossiers si tu veux les conserver.`,
                    `<strong>Fichier ${chemin("session.lock")}</strong> : présent dans le dossier du monde, il est régénéré au démarrage. Aucune importance.`,
                ]),
            ].join("")),
            section("Le monde ne se charge pas", [
                puces([
                    `Serveur qui démarre sur un monde vide : ${chemin("level-name")} ne correspond pas au nom du dossier, ou le dossier n'est pas à la racine.`,
                    `Erreur mentionnant ${chemin("level.dat")} : le transfert est incomplet ou le monde est corrompu. Renvoie le dossier entier.`,
                    `Le serveur refuse de démarrer : restaure la sauvegarde faite à l'étape 2 (onglet ${ui("Sauvegardes")}, bouton ${ui("Restaurer")}) et reprends à tête reposée.`,
                ]),
            ].join("")),
        ].join(""),
    },

    // ================= DONNÉES =================
    {
        slug: "sauvegardes",
        category: "donnees",
        title: "Sauvegarder et restaurer ton serveur",
        summary: "Sauvegardes manuelles, sauvegardes automatiques gérées par l'équipe, slots et rotation, restauration.",
        keywords: ["sauvegarde", "backup", "restaurer", "slot", "rotation", "automatique", "telecharger"],
        body: [
            section("L'onglet Sauvegardes", [
                para(`Fiche du serveur, onglet ${ui("Sauvegardes")}. En haut à droite, un compteur du type <em>2 / 3 slots</em> indique combien de sauvegardes tu conserves et combien ton offre en autorise.`),
                info(`Le nombre de slots dépend de ton offre. Il s'augmente à la commande, via l'option de sauvegardes supplémentaires de la page ${lien("/configurer", "Configurer")}, ou en ${lien("/support/new", "ouvrant un ticket")}.`),
            ].join("")),
            section("Créer une sauvegarde à la main", [
                etapes([
                    `Saisis un nom dans le champ ${ui("Nom (optionnel)")} — par exemple <em>avant migration 1.21</em>. Sans nom, la sauvegarde en reçoit un par défaut.`,
                    `Clique sur ${ui("Créer une sauvegarde")}.`,
                    `La ligne apparaît à l'état ${ui("En cours")}, puis passe à ${ui("Prête")}. Sur un gros monde, cela prend plusieurs minutes.`,
                ]),
                para(`Un état ${ui("Échouée")} signifie que le panel n'a pas pu terminer l'archive : réessaie, et si cela se reproduit, ${lien("/support/new", "ouvre un ticket")}.`),
            ].join("")),
            section("Les sauvegardes automatiques", [
                para("PinCloud crée des sauvegardes automatiques à intervalle régulier. Le rythme exact est rappelé par un bandeau en haut de l'onglet, du type <em>Une sauvegarde automatique est créée toutes les 24 heures.</em>"),
                puces([
                    "Leur nom commence par <em>Auto</em>, ce qui les distingue des tiennes.",
                    "Elles occupent les mêmes slots que les sauvegardes manuelles.",
                    "<strong>Quand tous les slots sont occupés, la plus ancienne est supprimée</strong> pour laisser la place à la nouvelle. C'est la rotation.",
                ]),
                alerte(`Conséquence directe : une sauvegarde manuelle à laquelle tu tiens peut disparaître d'elle-même. Si elle compte, <strong>télécharge-la</strong> sur ton ordinateur avec le bouton ${ui("Télécharger")}.`),
                info(`Le rythme des sauvegardes automatiques est fixé par l'équipe, pas par le client : c'est pourquoi il n'existe aucune action « sauvegarde » dans l'onglet ${ui("Tâches")}. Voir ${lien("/docs/taches-planifiees", "Programmer une tâche planifiée")}.`),
            ].join("")),
            section("Restaurer, télécharger, supprimer", [
                tableau(
                    ["Bouton", "Effet"],
                    [
                        [ui("Télécharger"), "Récupère l'archive sur ton ordinateur. Disponible seulement pour une sauvegarde à l'état « Prête »."],
                        [ui("Restaurer"), "Remplace le contenu actuel du serveur par celui de la sauvegarde. Confirmation demandée."],
                        [ui("Supprimer"), "Efface définitivement la sauvegarde et libère son slot. Réservé au propriétaire."],
                    ]
                ),
                alerte(`${ui("Restaurer")} écrase le contenu actuel du serveur. Tout ce qui a été fait depuis la sauvegarde est perdu. Arrête le serveur avant de restaurer, et crée une sauvegarde de l'état actuel si tu as le moindre doute.`),
            ].join("")),
            section("Quand sauvegarder à la main", [
                puces([
                    "Avant une réinstallation ou un changement de version.",
                    "Avant d'importer un monde.",
                    "Avant d'installer un modpack ou un gros plugin.",
                    "Avant une grosse commande de terraformation lancée depuis la console.",
                    "Avant de donner l'accès à quelqu'un pour la première fois.",
                ]),
            ].join("")),
            section("Et les collaborateurs ?", [
                para(`Un collaborateur peut créer, télécharger et restaurer une sauvegarde. Il ne peut pas en supprimer : le bouton ${ui("Supprimer")} ne s'affiche que pour le propriétaire.`),
            ].join("")),
        ].join(""),
    },
    {
        slug: "base-de-donnees-mysql",
        category: "donnees",
        title: "Créer une base de données MySQL",
        summary: "Créer la base, noter les identifiants affichés une seule fois, brancher un plugin dessus.",
        keywords: ["mysql", "base", "donnees", "database", "sql", "plugin", "identifiants", "mot de passe"],
        body: [
            section("À quoi ça sert", [
                para("Beaucoup de plugins savent stocker leurs données dans MySQL plutôt que dans des fichiers : permissions, économie, journalisation, statistiques. C'est plus rapide, plus fiable, et cela permet de partager les données entre plusieurs serveurs."),
                para(`Fiche du serveur, onglet ${ui("Bases de données")}.`),
                info("Cet onglet est réservé au propriétaire du serveur : le mot de passe d'une base donne un accès direct aux données, on ne l'expose pas aux collaborateurs."),
            ].join("")),
            section("Créer la base", [
                para(`Le formulaire ${ui("Nouvelle base")} est en bas de l'onglet.`),
                etapes([
                    `<strong>${ui("Nom")}</strong> — lettres, chiffres et tirets bas uniquement, 48 caractères maximum. Par exemple ${chemin("luckperms")}.`,
                    `<strong>${ui("Connexions autorisées depuis")}</strong> — laisse ${chemin("%")} pour autoriser toutes les provenances, ou saisis une adresse IPv4 précise pour restreindre.`,
                    `Clique sur ${ui("Créer la base")}.`,
                ]),
                para(`Un encart ${ui("Identifiants de la nouvelle base — note-les maintenant")} apparaît alors, avec quatre valeurs : <strong>Base</strong>, <strong>Utilisateur</strong>, <strong>Hôte</strong> et <strong>Mot de passe</strong>.`),
                alerte("<strong>Le mot de passe n'est affiché qu'à cet instant.</strong> PinCloud ne le conserve pas : il ne pourra jamais t'être réaffiché. Copie-le avant de quitter la page."),
            ].join("")),
            section("Brancher un plugin dessus", [
                para(`La plupart des plugins attendent les mêmes champs dans leur ${chemin("config.yml")} :`),
                tableau(
                    ["Champ du plugin", "Valeur à reporter"],
                    [
                        ["host / address", `la valeur <strong>Hôte</strong> de l'encart`],
                        ["port", `${chemin("3306")}, sauf indication contraire dans l'encart`],
                        ["database", "la valeur <strong>Base</strong>"],
                        ["username / user", "la valeur <strong>Utilisateur</strong>"],
                        ["password", "le mot de passe copié à la création"],
                    ]
                ),
                etapes([
                    `Arrête le serveur (onglet ${ui("Console")}, bouton ${ui("Arrêter")}).`,
                    `Ouvre ${ui("Fichiers")}, va dans ${chemin("plugins/NomDuPlugin/")} et clique sur ${ui("Éditer")}.`,
                    `Renseigne les champs, puis ${ui("Sauvegarder")}.`,
                    `${ui("Démarrer")} et vérifie dans la console que le plugin annonce une connexion réussie.`,
                ]),
            ].join("")),
            section("J'ai perdu le mot de passe", [
                para(`Il n'est pas récupérable, mais il est remplaçable. Sur la ligne de la base, clique sur ${ui("Nouveau mot de passe")} et confirme : un nouvel encart s'affiche avec le mot de passe généré.`),
                alerte(`Tes plugins ne pourront plus se connecter tant que tu n'auras pas reporté le nouveau mot de passe dans leur configuration. Fais-le dans la foulée, serveur arrêté.`),
            ].join("")),
            section("Supprimer une base", [
                para(`Bouton ${ui("Supprimer")} sur la ligne concernée, avec confirmation. <strong>Toutes ses données sont perdues définitivement</strong> — les sauvegardes du serveur de jeu ne couvrent pas le contenu des bases MySQL.`),
            ].join("")),
        ].join(""),
    },

    // ================= ACCÈS =================
    {
        slug: "ajouter-un-collaborateur",
        category: "acces",
        title: "Ajouter un collaborateur à ton serveur",
        summary: "Partager la gestion technique du serveur sans donner accès à ta facturation.",
        keywords: ["collaborateur", "partager", "acces", "equipe", "ami", "moderateur", "sous-utilisateur", "retirer"],
        body: [
            section("Le principe", [
                para("Un collaborateur partage l'accès <strong>technique</strong> à ton serveur. Il n'a jamais accès à ta facturation, ni à tes autres serveurs."),
                para(`Fiche du serveur, onglet ${ui("Accès")}, section ${ui("Collaborateurs")}. Réservé au propriétaire.`),
            ].join("")),
            section("Ajouter quelqu'un", [
                alerte("La personne doit <strong>déjà avoir un compte PinCloud</strong>. Si ce n'est pas le cas, demande-lui d'en créer un avant, puis ajoute l'adresse e-mail de ce compte."),
                etapes([
                    `Saisis son adresse dans le champ ${ui("email@exemple.ch")}.`,
                    `Clique sur ${ui("Ajouter")}.`,
                    `La personne apparaît dans le tableau, avec ${ui("Nom")}, ${ui("Email")} et ${ui("Ajouté le")}. Le serveur apparaît immédiatement dans son espace client.`,
                ]),
            ].join("")),
            section("Ce qu'un collaborateur peut faire", [
                tableau(
                    ["Il peut", "Il ne peut pas"],
                    [
                        [
                            `Utiliser la ${ui("Console")} et envoyer des commandes`,
                            "Voir ou payer les factures",
                        ],
                        [
                            "Démarrer, redémarrer, arrêter, forcer l'arrêt",
                            "Renouveler l'abonnement ou toucher au renouvellement automatique",
                        ],
                        [
                            `Utiliser le gestionnaire de ${ui("Fichiers")}`,
                            "Réinstaller ou changer le type de serveur",
                        ],
                        [
                            `Créer, télécharger et restaurer une sauvegarde depuis l'onglet ${ui("Sauvegardes")}`,
                            "Supprimer une sauvegarde",
                        ],
                        [
                            `Gérer les ${ui("Tâches")} planifiées`,
                            `Voir les ${ui("Bases de données")} et leurs identifiants`,
                        ],
                        [
                            "—",
                            `Ouvrir la section ${ui("Accès SFTP")} ou gérer les collaborateurs`,
                        ],
                    ]
                ),
                info(`Sur la fiche, un collaborateur voit un bandeau ${ui("Accès partagé")} qui lui rappelle ces limites. Les onglets auxquels il n'a pas droit ne s'affichent tout simplement pas.`),
            ].join("")),
            section("Retirer un collaborateur", [
                para(`Bouton ${ui("Retirer")} sur sa ligne, avec confirmation. L'accès est coupé immédiatement.`),
                alerte(`Si la personne avait relevé des identifiants — un mot de passe de base MySQL par exemple — la retirer ne les invalide pas. Régénère ce qui doit l'être : bouton ${ui("Nouveau mot de passe")} dans l'onglet ${ui("Bases de données")}, ${ui("Régénérer le mot de passe SFTP")} dans l'onglet ${ui("Accès")}.`),
            ].join("")),
        ].join(""),
    },

    // ================= FACTURATION =================
    {
        slug: "facturation-et-renouvellement",
        category: "facturation",
        title: "Comprendre la facturation et le renouvellement automatique",
        summary: "Où sont tes factures, comment renouveler à la main, et comment ne plus y penser.",
        keywords: ["facture", "paiement", "renouvellement", "automatique", "carte", "echeance", "abonnement", "pdf", "credit"],
        body: [
            section("Comment ça fonctionne", [
                para("Un serveur PinCloud est un abonnement à durée déterminée : tu paies une période d'avance (1, 3, 6 ou 12 mois selon ce que tu as choisi à la commande), et le serveur tourne jusqu'à son échéance. Chaque paiement donne lieu à une facture."),
            ].join("")),
            section("Retrouver tes factures", [
                para(`Page ${lien("/invoices", "Mes factures")}, accessible depuis le menu ${ui("Factures")}.`),
                puces([
                    `${ui("Payer")} — règle une facture impayée en ligne.`,
                    `${ui("PDF")} — télécharge la facture au format PDF, pour ta comptabilité.`,
                    `${ui("Détail")} — ouvre le détail ligne à ligne.`,
                ]),
                info(`Le bouton ${ui("Payer")} de la liste déduit d'abord ton crédit de parrainage s'il y en a un. Pour conserver ton crédit et payer entièrement par carte, passe par ${ui("Détail")}.`),
            ].join("")),
            section("Voir l'échéance d'un serveur", [
                para("Deux endroits sur la fiche du serveur :"),
                puces([
                    `la carte ${ui("État")}, ligne ${ui("Échéance")}, avec une pastille colorée qui indique le temps restant ;`,
                    `l'onglet ${ui("Abonnement")}, qui reprend ${ui("Échéance")}, ${ui("Temps restant")} et ${ui("Dernière facture")}.`,
                ]),
                para("La pastille passe au rouge quand l'échéance approche vraiment. Le tableau de bord affiche la même information sur chaque carte de serveur."),
            ].join("")),
            section("Renouveler à la main", [
                etapes([
                    `Fiche du serveur, onglet ${ui("Abonnement")}, section ${ui("Renouveler l'abonnement")}.`,
                    `Choisis une valeur dans la liste ${ui("Durée à ajouter")}. Les durées longues gardent leur réduction.`,
                    `Clique sur ${ui("Renouveler")}.`,
                    "Une facture est générée puis réglée en ligne.",
                ]),
                info("La durée choisie <strong>s'ajoute au temps restant</strong>, elle ne le remplace pas : renouveler en avance ne te fait rien perdre."),
            ].join("")),
            section("Le renouvellement automatique", [
                para(`Dans l'onglet ${ui("Abonnement")}, l'encart ${ui("Renouvellement automatique")} montre son état et le bouton qui va avec.`),
                sousTitre("L'activer"),
                etapes([
                    `Il faut d'abord une carte enregistrée. Va sur ${lien("/profile#paiement", "ton profil, section Moyen de paiement")} et clique sur ${ui("Enregistrer une carte")}.`,
                    `Reviens sur la fiche du serveur, onglet ${ui("Abonnement")}, et clique sur ${ui("Activer")}.`,
                ]),
                para(`L'encart indique alors que ta carte sera débitée quelques jours avant l'échéance. Tu peux revenir en arrière à tout moment avec ${ui("Désactiver")}.`),
                info(`Tu peux aussi cocher ${ui("Renouveler automatiquement")} directement à la commande, dans le récapitulatif de la page ${lien("/configurer", "Configurer")} : la carte est alors enregistrée pendant le paiement.`),
                sousTitre("Si un prélèvement échoue"),
                para(`L'encart affiche <em>Dernière tentative en échec</em> suivi du motif. Vérifie ta carte dans ${lien("/profile#paiement", "ton profil")}, puis renouvelle à la main pour éviter la suspension.`),
                para(`Sans carte enregistrée, l'encart t'invite simplement à en enregistrer une. Le renouvellement automatique est réservé au propriétaire du serveur : un collaborateur n'y a pas accès.`),
            ].join("")),
            section("Crédit de parrainage", [
                para(`Les codes de parrainage sont attribués par l'équipe. Si tu en as un, il apparaît sur la page ${lien("/parrainage", "Parrainage")} avec le crédit déjà gagné ; sinon, écris-nous pour en demander un. Le crédit gagné se dépense à la commande, en cochant ${ui("Utiliser mon crédit")} dans le récapitulatif, ou au paiement d'une facture.`),
            ].join("")),
            section("Et si je ne renouvelle pas ?", [
                para(`Le serveur est suspendu, puis supprimé. Le détail est dans ${lien("/docs/serveur-suspendu-ou-expire", "Mon serveur est suspendu ou mon abonnement a expiré")}.`),
            ].join("")),
        ].join(""),
    },
    {
        slug: "changer-d-offre",
        category: "facturation",
        title: "Passer à une offre supérieure ou inférieure",
        summary: "Plus de RAM sans perdre ton serveur, et ce que ça coûte exactement.",
        keywords: ["offre", "gamme", "upgrade", "downgrade", "ram", "monter", "descendre", "changer", "prorata", "ressources"],
        body: [
            section("Sans rien perdre", [
                para("Ta communauté grandit et le serveur sature ? Tu peux changer d'offre sans recréer quoi que ce soit : tu gardes ton serveur, ses fichiers, ses sauvegardes et son adresse de connexion. Seules les ressources allouées et le prix changent."),
                para("Le changement se fait entre offres d'une même catégorie. On ne passe pas d'un serveur Minecraft à un VPS : ce ne sont pas les mêmes machines."),
            ].join("")),
            section("Où ça se passe", [
                etapes([
                    "Ouvre la fiche de ton serveur depuis le tableau de bord.",
                    `Onglet ${ui("Abonnement")}, section ${ui("Changer d'offre")}.`,
                    "Chaque offre disponible affiche ses ressources, son prix mensuel et ce que le changement te coûte.",
                ]),
                info("La section n'apparaît que pour le propriétaire du serveur : un collaborateur peut tout piloter, mais pas modifier l'abonnement."),
            ].join("")),
            section("Monter en gamme", [
                para(`Les offres plus chères portent l'étiquette ${ui("Supérieure")}. Tu ne paies que la <strong>différence de prix sur les jours qu'il te reste</strong>, pas une nouvelle période : la période déjà réglée n'est pas perdue.`),
                para("Exemple : tu es à 15.00 par mois, tu passes à 30.00, et il te reste 20 jours. La différence est de 15.00 par mois, soit 10.00 pour 20 jours. C'est ce montant qui t'est facturé."),
                etapes([
                    `Clique sur ${ui("Passer à cette offre")}.`,
                    "Une facture est générée et tu es redirigé vers le paiement.",
                    "Dès qu'elle est réglée, les nouvelles ressources sont appliquées.",
                ]),
                info(`Ton échéance ne bouge pas. Monter en gamme ne rallonge pas l'abonnement, ça n'en change que le contenu.`),
                para(`Tant que la facture n'est pas payée, la section affiche ${ui("Changement en attente de paiement")}. Tu peux la régler plus tard, ou cliquer sur ${ui("Annuler la demande")} pour y renoncer — la facture est alors annulée elle aussi.`),
            ].join("")),
            section("Descendre en gamme", [
                para(`Les offres moins chères portent l'étiquette ${ui("Inférieure")}. Le changement est gratuit et immédiat : clique sur ${ui("Redescendre à cette offre")}.`),
                alerte("La période déjà réglée n'est ni remboursée ni transformée en crédit. Si tu as payé douze mois à 30.00 et que tu redescends à 15.00 au bout d'un mois, la différence sur les onze mois restants n'est pas récupérable. C'est ton <strong>prochain renouvellement</strong> qui passe au tarif inférieur."),
                para("Vérifie que ton serveur tourne correctement avec moins de ressources avant de redescendre : un serveur Minecraft à qui on retire de la RAM peut ne plus démarrer."),
            ].join("")),
            section("Une seule demande à la fois", [
                para("Tant qu'une montée en gamme attend son paiement, aucune autre demande n'est possible sur ce serveur. Règle la facture ou annule la demande pour en faire une autre."),
            ].join("")),
            section("Ce qui est conservé", [
                puces([
                    "tes fichiers, mondes et configurations ;",
                    "tes sauvegardes existantes ;",
                    "ton adresse de connexion et tes accès SFTP ;",
                    "les options supplémentaires que tu paies déjà, qui s'ajoutent aux ressources de la nouvelle offre.",
                ]),
                para(`Si le serveur tourne au moment du changement, redémarre-le depuis l'onglet ${ui("Console")} pour que les nouvelles ressources soient réellement prises en compte.`),
            ].join("")),
        ].join(""),
    },
    {
        slug: "serveur-suspendu-ou-expire",
        category: "facturation",
        title: "Mon serveur est suspendu ou mon abonnement a expiré",
        summary: "Ce que « Suspendu » veut dire, ce qu'il advient de tes données, et comment récupérer ton serveur.",
        keywords: ["suspendu", "suspension", "expire", "echu", "supprime", "reactiver", "impaye"],
        body: [
            section("Reconnaître la situation", [
                para(`Le serveur affiche l'état ${ui("Suspendu")} sur sa fiche et sur le tableau de bord. La console et les fichiers ne répondent plus, et les joueurs ne peuvent plus se connecter.`),
                para(`Si la cause est l'échéance, l'onglet ${ui("Abonnement")} porte un bandeau rouge : <em>Abonnement échu. Ce serveur est suspendu et sera supprimé définitivement si l'abonnement n'est pas renouvelé.</em>`),
            ].join("")),
            section("Les causes possibles", [
                puces([
                    "<strong>Abonnement échu</strong> — c'est de loin le cas le plus fréquent. Le renouvellement n'a pas été fait, ou le prélèvement automatique a échoué.",
                    "<strong>Facture impayée</strong> — une facture de renouvellement émise mais jamais réglée.",
                    "<strong>Décision de l'équipe</strong> — manquement aux conditions d'utilisation. Tu es alors prévenu par e-mail et par ticket.",
                ]),
            ].join("")),
            section("Réactiver un serveur échu", [
                etapes([
                    `Ouvre la fiche du serveur depuis ton ${lien("/dashboard", "espace client")}.`,
                    `Onglet ${ui("Abonnement")}, section ${ui("Renouveler l'abonnement")}.`,
                    `Choisis une ${ui("Durée à ajouter")} et clique sur ${ui("Renouveler")}.`,
                    "Règle la facture en ligne.",
                ]),
                para("Une fois le paiement confirmé, le serveur est réactivé automatiquement. Compte quelques minutes : c'est la confirmation de paiement de la banque qui fait foi, pas le retour sur le site."),
                info(`Si tu as payé et que le serveur est toujours ${ui("Suspendu")} après une dizaine de minutes, recharge la page. Si rien ne change, ${lien("/support/new", "ouvre un ticket")} en indiquant le numéro de facture.`),
            ].join("")),
            section("Mes données sont-elles perdues ?", [
                para("Pas immédiatement. Pendant la suspension, le serveur et ses données sont conservés : un renouvellement les retrouve intacts."),
                alerte(`Passé un certain délai après l'échéance, <strong>le serveur et toutes ses données sont supprimés définitivement</strong>. Cette suppression est irréversible : ni l'équipe ni les sauvegardes ne permettent de revenir en arrière. Les délais exacts figurent dans nos ${lien("/mentions-legales", "mentions légales")} et nos ${lien("/cgv", "conditions générales de vente")}.`),
                para(`Si tu ne comptes pas renouveler mais veux garder ton monde, télécharge une sauvegarde <strong>avant</strong> l'échéance : onglet ${ui("Sauvegardes")}, bouton ${ui("Télécharger")}. Voir ${lien("/docs/sauvegardes", "Sauvegarder et restaurer ton serveur")}.`),
            ].join("")),
            section("Éviter que cela se reproduise", [
                puces([
                    `Active le ${lien("/docs/facturation-et-renouvellement", "renouvellement automatique")}.`,
                    "Vérifie que la carte enregistrée n'est pas expirée.",
                    "Garde une adresse e-mail à jour dans ton profil : les rappels d'échéance y sont envoyés.",
                ]),
            ].join("")),
        ].join(""),
    },

    // ================= DÉPANNAGE =================
    {
        slug: "serveur-ne-demarre-pas",
        category: "depannage",
        title: "Mon serveur ne démarre pas",
        summary: "Les causes classiques dans l'ordre où il faut les vérifier, EULA en tête.",
        keywords: ["ne demarre pas", "crash", "erreur", "eula", "plantage", "outofmemory", "disque plein", "port"],
        body: [
            section("Commence toujours par la console", [
                para(`Fiche du serveur, onglet ${ui("Console")}, puis ${ui("Démarrer")}. Ne quitte pas la page : la réponse est presque toujours dans les lignes qui défilent, en particulier celle qui suit ${chemin("ERROR")} ou ${chemin("Caused by:")}.`),
                para("Les causes ci-dessous sont classées de la plus fréquente à la plus rare."),
            ].join("")),
            section("1. L'EULA de Minecraft n'est pas acceptée", [
                para(`Symptôme : la console affiche <em>You need to agree to the EULA in order to run the server</em>, puis le serveur s'arrête tout de suite.`),
                etapes([
                    `Bouton ${ui("Fichiers")}.`,
                    `À la racine, clique sur ${ui("Éditer")} en face de ${chemin("eula.txt")}.`,
                    `Remplace ${chemin("eula=false")} par ${chemin("eula=true")}.`,
                    `${ui("Sauvegarder")}, puis ${ui("Démarrer")}.`,
                ]),
            ].join("")),
            section("2. Un plugin ou un mod incompatible", [
                para("Symptôme : la console nomme un fichier juste avant l'erreur, ou signale une classe introuvable."),
                etapes([
                    `Note le nom du ${chemin(".jar")} cité.`,
                    `${ui("Fichiers")}, dossier ${chemin("plugins")} ou ${chemin("mods")}, bouton ${ui("Supprimer")} sur ce fichier.`,
                    `${ui("Démarrer")}.`,
                ]),
                para(`Si tu as ajouté plusieurs extensions d'un coup, retire-les toutes puis remets-les une par une avec un démarrage entre chaque. Voir ${lien("/docs/installer-un-plugin-ou-un-mod", "Installer un plugin ou un mod")}.`),
            ].join("")),
            section("3. Version incompatible", [
                para(`Symptôme : le monde ou les plugins visent une version différente de celle du serveur. Le message parle souvent de <em>world version</em> ou de format de données.`),
                para(`Onglet ${ui("Configuration")}, section ${ui("Configuration du serveur")} : contrôle la version et le nom du fichier ${chemin(".jar")}. Après correction, ${ui("Enregistrer la configuration")} <strong>puis réinstaller</strong> — sans réinstallation, rien ne change. Détail dans ${lien("/docs/changer-version-et-reinstaller", "Changer la version ou le type de serveur")}.`),
            ].join("")),
            section("4. Mémoire insuffisante", [
                para(`Symptôme : ${chemin("java.lang.OutOfMemoryError")}, ou un serveur qui s'arrête sans erreur claire en plein chargement du monde. La tuile ${ui("Mémoire")} de la console est au maximum.`),
                puces([
                    "Réduis le nombre de plugins ou de mods.",
                    `Baisse ${chemin("view-distance")} et ${chemin("simulation-distance")} dans ${chemin("server.properties")} — 6 à 8 suffisent largement.`,
                    `Augmente la RAM : reprends une offre supérieure ou l'option de RAM supplémentaire sur ${lien("/configurer", "la page Configurer")}, ou ${lien("/support/new", "ouvre un ticket")}.`,
                ]),
            ].join("")),
            section("5. Disque plein", [
                para(`Symptôme : erreurs d'écriture, ${chemin("No space left on device")}. La tuile ${ui("Disque")} de la console est au maximum.`),
                puces([
                    `Vide le dossier ${chemin("logs/")} : les vieux journaux compressés s'accumulent.`,
                    `Supprime les anciens mondes de test, les archives et les ${chemin(".jar")} inutilisés.`,
                    `Attention aux archives déposées par erreur dans le gestionnaire de ${ui("Fichiers")}.`,
                ]),
            ].join("")),
            section("6. Un fichier de configuration cassé", [
                para(`Symptôme : la console cite un fichier ${chemin(".yml")} et un numéro de ligne, souvent avec le mot ${chemin("YAMLException")} ou ${chemin("mapping values")}.`),
                puces([
                    `Ouvre le fichier avec ${ui("Éditer")}, va à la ligne indiquée, corrige, puis ${ui("Sauvegarder")}.`,
                    "Cause n°1 : une tabulation. Les fichiers YAML n'acceptent que des espaces.",
                    "En dernier recours, supprime le fichier : la plupart des plugins le régénèrent au démarrage suivant, avec les valeurs par défaut.",
                ]),
            ].join("")),
            section("7. Le serveur reste bloqué en « Arrêt en cours »", [
                para(`Un processus ne rend pas la main. Clique sur ${ui("Forcer l'arrêt")}, confirme, attends l'état ${ui("Hors ligne")}, puis ${ui("Démarrer")}.`),
            ].join("")),
            section("8. Le serveur est suspendu", [
                para(`L'état affiché est ${ui("Suspendu")} et non ${ui("Hors ligne")} : ce n'est pas un problème technique. Voir ${lien("/docs/serveur-suspendu-ou-expire", "Mon serveur est suspendu ou mon abonnement a expiré")}.`),
            ].join("")),
            section("Rien n'y fait", [
                para(`Deux recours, dans cet ordre :`),
                etapes([
                    `<strong>Restaurer une sauvegarde</strong> antérieure au problème : onglet ${ui("Sauvegardes")}, bouton ${ui("Restaurer")}.`,
                    `<strong>Réinstaller</strong>, après avoir créé une sauvegarde : onglet ${ui("Configuration")}, section ${ui("Changer d'egg / Réinstaller")}.`,
                ]),
                info(`Si tu ${lien("/support/new", "ouvres un ticket")}, joins : le nom du serveur, les trente dernières lignes de la console (en texte, pas en capture d'écran), ce que tu as changé juste avant, et ce que tu as déjà essayé. Avec ça, la réponse arrive du premier coup.`),
            ].join("")),
        ].join(""),
    },
    {
        slug: "console-ou-fichiers-indisponibles",
        category: "depannage",
        title: "La console, les fichiers ou les sauvegardes sont indisponibles",
        summary: "Ce que veulent dire les messages d'indisponibilité, et pourquoi ton serveur de jeu, lui, tourne peut-être très bien.",
        keywords: ["indisponible", "console", "erreur", "panel", "injoignable", "websocket", "statut", "connexion"],
        body: [
            section("Ces messages ne parlent pas de ton serveur de jeu", [
                para("Tu vois peut-être l'un de ces bandeaux sur la fiche du serveur :"),
                puces([
                    "<em>Le serveur n'a pas pu être contacté. Réessaie dans un instant.</em>",
                    "<em>La console n'a pas pu être initialisée</em>",
                    "<em>Sauvegardes indisponibles : …</em>",
                    "<em>Bases indisponibles : …</em>",
                    "<em>Tâches indisponibles : …</em>",
                    "<em>Erreur fichiers : …</em>",
                    "<em>Le gestionnaire de fichiers est momentanément indisponible.</em>",
                ]),
                info("Tous signalent la même chose : le panel d'hébergement n'a pas répondu à cette requête. <strong>Ton serveur de jeu, lui, continue le plus souvent de tourner normalement</strong> et tes joueurs ne voient rien. C'est l'outil de pilotage qui est momentanément indisponible, pas le service."),
            ].join("")),
            section("Ce qui reste utilisable", [
                para(`Quand la console n'est pas disponible, la fiche remplace l'onglet ${ui("Console")} par un onglet ${ui("Actions")} : tu y retrouves les quatre boutons d'alimentation — ${ui("Démarrer")}, ${ui("Redémarrer")}, ${ui("Arrêter")}, ${ui("Forcer l'arrêt")} — et les barres CPU, RAM et Disque.`),
                para(`Si c'est l'envoi de fichiers qui est indisponible, le bandeau le dit : <em>L'envoi de fichiers depuis ton ordinateur est momentanément indisponible. Le téléchargement depuis une URL et l'accès SFTP restent utilisables.</em> Le ${lien("/docs/se-connecter-en-sftp", "SFTP")} est alors ta meilleure porte d'entrée.`),
            ].join("")),
            section("Ce qu'il faut faire", [
                etapes([
                    "Recharge la page : beaucoup de ces erreurs sont ponctuelles.",
                    `Consulte la page ${lien("/status", "État des services")}. Si un incident est en cours, il y est publié et il n'y a rien à faire d'autre qu'attendre.`,
                    "Attends quelques minutes et réessaie.",
                ]),
            ].join("")),
            section("La console reste bloquée sur « Connexion… »", [
                para("La console utilise une connexion WebSocket directe entre ton navigateur et le nœud d'hébergement. Quand elle ne s'établit pas alors que le reste de la page fonctionne, la cause est presque toujours locale :"),
                puces([
                    "une extension de navigateur (bloqueur de publicité, VPN, antivirus web) qui bloque la connexion ;",
                    "un pare-feu d'entreprise ou d'école ;",
                    "un réseau qui filtre les WebSockets.",
                ]),
                para("À tester dans cet ordre : une fenêtre de navigation privée, un autre navigateur, un autre réseau (le partage de connexion du téléphone est un test rapide et fiable)."),
            ].join("")),
            section("Si ça persiste", [
                para(`Quand ${lien("/status", "État des services")} n'annonce aucun incident et que le problème dure au-delà de quelques minutes, ${lien("/support/new", "ouvre un ticket")} en indiquant : le nom du serveur, le message exact affiché, l'heure, et ce que tu as déjà testé.`),
            ].join("")),
        ].join(""),
    },
];

// ---------------------- Accès et recherche ----------------------

// Recherche insensible à la casse ET aux accents : « demarrer » doit trouver
// « Démarrer ». Sans cela, la moitié des requêtes tapées au clavier suisse
// romand ne renverraient rien.
function normalise(valeur) {
    return String(valeur === undefined || valeur === null ? "" : valeur)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
}

function texteBrut(html) {
    return String(html || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
}

// Index de recherche calculé une fois : le contenu est statique.
const INDEX = new Map(
    ARTICLES.map((article) => [
        article.slug,
        normalise([
            article.title,
            article.summary,
            (article.keywords || []).join(" "),
            texteBrut(article.body),
        ].join(" ")),
    ])
);

const CATEGORIES_PAR_SLUG = new Map(CATEGORIES.map((categorie) => [categorie.slug, categorie]));

function getCategories() {
    return CATEGORIES;
}

function getCategory(slug) {
    return CATEGORIES_PAR_SLUG.get(slug) || null;
}

function getArticles() {
    return ARTICLES;
}

function getArticle(slug) {
    return ARTICLES.find((article) => article.slug === slug) || null;
}

// Compte d'articles par catégorie, pour les pastilles des filtres. Le compte
// suit la recherche en cours : un filtre annoncé « 4 » qui n'affiche rien
// serait pire que pas de compte du tout.
function countByCategory(articles) {
    const counts = {};
    for (const categorie of CATEGORIES) counts[categorie.slug] = 0;
    for (const article of articles) {
        if (counts[article.category] !== undefined) counts[article.category] += 1;
    }
    return counts;
}

// Filtrage combiné catégorie + recherche. Tous les termes de la requête
// doivent apparaître (ET, pas OU) : « plugin monde » ne doit pas remonter tout
// ce qui parle de plugins.
function searchArticles({ category = "", search = "" } = {}) {
    const termes = normalise(search).split(/\s+/).filter(Boolean);
    return ARTICLES.filter((article) => {
        if (category && article.category !== category) return false;
        if (termes.length === 0) return true;
        const indexe = INDEX.get(article.slug) || "";
        return termes.every((terme) => indexe.includes(terme));
    });
}

// Regroupe une liste d'articles par catégorie, dans l'ordre des catégories.
// Les catégories sans résultat sont omises.
function groupByCategory(articles) {
    return CATEGORIES.map((categorie) => ({
        category: categorie,
        articles: articles.filter((article) => article.category === categorie.slug),
    })).filter((groupe) => groupe.articles.length > 0);
}

// Articles voisins, pour le pied d'un article. Même catégorie d'abord.
function getRelated(article, limit = 4) {
    if (!article) return [];
    return ARTICLES
        .filter((autre) => autre.slug !== article.slug && autre.category === article.category)
        .slice(0, limit);
}

module.exports = {
    UPDATED_AT,
    getCategories,
    getCategory,
    getArticles,
    getArticle,
    getRelated,
    searchArticles,
    groupByCategory,
    countByCategory,
};
