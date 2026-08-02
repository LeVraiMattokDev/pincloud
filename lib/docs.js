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

// ---------------------- Catégories (anglais) ----------------------
//
// Traductions anglaises des catégories. Mêmes slugs et mêmes icônes que la
// version française : seuls le libellé et la description changent.

const CATEGORIES_EN = [
    {
        slug: "premiers-pas",
        label: "Getting started",
        icon: "rocket_launch",
        description: "Order, find your address, start your server.",
    },
    {
        slug: "serveur",
        label: "Manage your server",
        icon: "terminal",
        description: "Console, game version, scheduled tasks.",
    },
    {
        slug: "fichiers",
        label: "Files and content",
        icon: "folder",
        description: "File manager, SFTP, plugins, worlds.",
    },
    {
        slug: "donnees",
        label: "Backups and data",
        icon: "database",
        description: "Back up, restore, MySQL databases.",
    },
    {
        slug: "acces",
        label: "Access and sharing",
        icon: "key",
        description: "Open your server to someone else.",
    },
    {
        slug: "facturation",
        label: "Billing",
        icon: "receipt_long",
        description: "Invoices, expiry dates, automatic renewal.",
    },
    {
        slug: "depannage",
        label: "Troubleshooting",
        icon: "build",
        description: "When things go wrong.",
    },
];

// ---------------------- Articles (anglais) ----------------------
//
// Traductions anglaises des articles. Mêmes slugs et mêmes catégories que la
// version française : l'URL /docs/:slug est identique quelle que soit la langue,
// seul le contenu servi change selon res.locals.locale.

const ARTICLES_EN = [
{
    slug: "commander-un-serveur",
    category: "premiers-pas",
    title: "Order and deploy a server",
    summary: "The order flow step by step: plan, location, duration, options, promo code, payment.",
    keywords: ["order", "buy", "configure", "deploy", "plan", "price", "promo", "cart"],
    body: [
        section("Before you start", [
            para(`You need a PinCloud account. At the top right of the site, ${ui("Log in")} if you already have one, ${ui("Sign up")} otherwise. You can build your configuration without being logged in, but payment will require an account.`),
            para(`Everything happens on the ${lien("/configurer", "Configure")} page.`),
        ].join("")),
        section("The six steps of the Configure page", [
            para("The page is numbered, in this order:"),
            etapes([
                `<strong>${ui("1. Choose a plan")}</strong> — plans are grouped by category (Minecraft, Discord, VPS…). Each card shows its monthly price and the list of what's included. The ${ui("Popular")} badge marks the featured plan.`,
                `<strong>${ui("2. Choose the location")}</strong> — only the locations available for the selected plan are shown. Changing the plan above therefore changes the list.`,
                `<strong>${ui("3. Server name")}</strong> — this is the label that will appear in your client area. It has no technical impact and may contain spaces. 100 characters maximum.`,
                `<strong>${ui("4. Duration")}</strong> — the subscription length. Longer durations carry a discount, shown on the badge (for example <strong>-10%</strong>); the others read ${ui("No discount")}.`,
                `<strong>${ui("5. Extra options")}</strong> — sliders to add RAM, storage, CPU or backup slots. The per-unit price and the monthly surcharge appear to the right of the slider.`,
                `<strong>${ui("6. Promo code")}</strong> — enter the code then click ${ui("Apply")}. The discount only appears in the ${ui("Summary")} once the code has been applied.`,
            ]),
            info(`The ${ui("Summary")} block on the right updates with every change: plan, location, extras, duration, discounts, and ${ui("Total")} at the bottom.`),
        ].join("")),
        section("Automatic renewal and credit", [
            para(`Two checkboxes sit in the summary, just before the total:`),
            puces([
                `${ui("Renew automatically")} — visible only if you are logged in. Your card is saved during payment, then charged a few days before each expiry. Cancellable at any time from the server page.`,
                `${ui("Use my credit")} — visible only if you have a referral balance. The credit is deducted from the amount due, up to the total.`,
            ]),
        ].join("")),
        section("Pay and wait for deployment", [
            etapes([
                `Click ${ui("Deploy the server")}.`,
                "An invoice is generated, then you are redirected to online payment.",
                `Once payment is confirmed, the server appears in your ${lien("/dashboard", "client area")}.`,
            ]),
            info(`Deployment is not instant. Until the address is assigned, the server page shows <em>Being assigned</em> and the dashboard shows <em>address pending</em>. You receive an email as soon as it's ready. See ${lien("/docs/trouver-adresse-de-connexion", "Find your server's connection address")}.`),
        ].join("")),
    ].join(""),
},
{
    slug: "trouver-adresse-de-connexion",
    category: "premiers-pas",
    title: "Find your server's connection address",
    summary: "Where to read the IP address and port, and how to give them to your players.",
    keywords: ["ip", "address", "port", "connection", "join", "multiplayer", "connect"],
    body: [
        section("Where to find it", [
            etapes([
                `Go to your ${lien("/dashboard", "client area")}.`,
                "Click the card of the server in question.",
                `On the server page, the ${ui("Status")} card shows the ${ui("Connection address")} first.`,
            ]),
            para(`The button to the right of the address copies it to the clipboard. The dashboard also gives a preview, on the ${ui("Address")} line of each card.`),
        ].join("")),
        section("What it looks like", [
            para(`The address most often takes the form ${chemin("192.0.2.10:25565")} — an IP address, a colon, a port — but it can also be a hostname, for example ${chemin("play.exemple.ch")}. In every case, it's the exact string shown on your server page that you share with your players, as is.`),
            sousTitre("Minecraft Java"),
            etapes([
                "<strong>Multiplayer</strong> menu.",
                "<strong>Add Server</strong>.",
                "Paste the full address into <strong>Server Address</strong>.",
            ]),
            info(`If the port is ${chemin("25565")} (Minecraft's default port), you can give just the IP address. For any other port, it is required.`),
            sousTitre("Minecraft Bedrock"),
            para("Address and port are entered in two separate fields: put what precedes the colon in one, what follows it in the other."),
        ].join("")),
        section("It shows \"Being assigned\"", [
            para("This is normal right after an order: the panel has not yet assigned an address to the server. It appears on its own within a few minutes, and you receive an email at that point. Nothing to do on your end."),
            para(`If more than an hour passes without an address, ${lien("/support/new", "open a ticket")} stating the server name.`),
        ].join("")),
        section("Good to know", [
            puces([
                "Always rely on the exact address shown on your server page: it, and it alone, is what your players use — whether it's an IP with a port or a hostname.",
                "The address does not change on its own. It may change after a migration decided by the team, and you are notified when it does.",
                `The ${ui("Status")} card also shows the server's ${ui("Location")} and reminds you that ${ui("Data in Switzerland")} stays there.`,
            ]),
        ].join("")),
    ].join(""),
},
{
    slug: "demarrer-arreter-redemarrer",
    category: "premiers-pas",
    title: "Start, stop and restart your server",
    summary: "The four power buttons, what they really do, and which one to avoid.",
    keywords: ["start", "stop", "restart", "kill", "power", "shut down", "reboot", "turn off"],
    body: [
        section("Where the buttons are", [
            para(`On the server page, ${ui("Console")} tab: the power buttons are just above the console output.`),
            info(`If the hosting panel is momentarily unreachable, the tab is called ${ui("Actions")} and presents the same buttons as large tiles, with the CPU, RAM and Disk bars.`),
        ].join("")),
        section("The four buttons", [
            tableau(
                ["Button", "What it does"],
                [
                    [ui("Start"), "Launches the server. The console shows the startup lines as they come."],
                    [ui("Restart"), "Clean shutdown then relaunch. This is what you want after editing a configuration file or adding a plugin."],
                    [ui("Stop"), "Clean shutdown: the game saves then hands back control. It's always the right choice."],
                    [ui("Force stop"), "Kills the process immediately, without giving it time to save."],
                ]
            ),
            alerte(`${ui("Force stop")} asks for confirmation, and for good reason: the server is killed without saving, and game data can be lost. Only use it if ${ui("Stop")} produced nothing after a good minute.`),
        ].join("")),
        section("Tracking the server's status", [
            para("An indicator at the top of the page, below the server name, gives the real status second by second. It stays visible whatever tab is open."),
            tableau(
                ["Label", "Meaning"],
                [
                    [ui("Running"), "The server is up, players can connect."],
                    [ui("Starting"), "Startup is in progress. Depending on the plugins, this can take one to two minutes."],
                    [ui("Offline"), "The server is stopped."],
                    [ui("Stopping"), "Clean shutdown in progress."],
                    [ui("Installing"), "The install script is running (first startup or reinstall)."],
                    [ui("Provisioning"), "The server has just been ordered and is not yet provisioned."],
                    [ui("Suspended"), `Access is cut off. See ${lien("/docs/serveur-suspendu-ou-expire", "My server is suspended or my subscription has expired")}.`],
                ]
            ),
        ].join("")),
        section("Automating a restart", [
            para(`A daily restart does a lot of good to a plugin-heavy server. It's scheduled in the ${ui("Schedules")} tab: see ${lien("/docs/taches-planifiees", "Set up a scheduled task")}.`),
        ].join("")),
        section("What about collaborators?", [
            para(`Power actions are part of what a collaborator can do. See ${lien("/docs/ajouter-un-collaborateur", "Add a collaborator")}.`),
        ].join("")),
    ].join(""),
},
{
    slug: "api-et-jetons",
    category: "serveur",
    title: "Control your servers via the API (tokens)",
    summary: "Create a token, use it as a Bearer, list your servers and send an action, without a browser.",
    keywords: ["api", "token", "bearer", "script", "curl", "automation", "cli", "command line"],
    body: [
        section("What it's for", [
            para(`An API token lets you control your servers from a script or a terminal, without going through the website. It authenticates as you and never grants more rights than your account: a collaborator stays limited to their permissions, and an action reserved for the owner stays reserved via the API too.`),
        ].join("")),
        section("Create a token", [
            etapes([
                `Go to ${lien("/profile#api", "your profile, API tokens section")}.`,
                "Give it a name (for example “backup script”) and click Create a token.",
                "Copy the token shown immediately: it starts with " + chemin("pcl_") + " and is only shown once.",
            ]),
            alerte("The token will never be shown again. If you lose it, revoke it and create another one. Treat it like a password: don't put it in a public repository."),
        ].join("")),
        section("Using it", [
            para(`Add the ${chemin("Authorization: Bearer &lt;your-token&gt;")} header to your requests to ${chemin("/api")}. Two examples:`),
            `<pre class="my-4 p-4 overflow-x-auto bg-surface-container-lowest border-border-width-thin border-on-surface font-mono text-body-md text-on-surface"># List your servers
curl -H "Authorization: Bearer pcl_xxxxx" https://pincloud.ch/api/servers

# Restart a server (replace 42 with its id)
curl -X POST https://pincloud.ch/api/servers/42/power \\
  -H "Authorization: Bearer pcl_xxxxx" \\
  -H "Content-Type: application/json" \\
  -d '{"signal":"restart"}'</pre>`,
            para(`Responses are in JSON. Available endpoints: ${chemin("GET /api/servers")}, ${chemin("GET /api/servers/:id")}, ${chemin("POST /api/servers/:id/power")} (signal ${chemin("start")}/${chemin("stop")}/${chemin("restart")}/${chemin("kill")}), ${chemin("GET /api/servers/:id/files")}, ${chemin("GET /api/invoices")}, ${chemin("GET /api/tickets")}, ${chemin("GET /api/profile")}.`),
            info("Token requests are not subject to the site's anti-CSRF token: the Authorization header is enough."),
        ].join("")),
        section("Revoke a token", [
            para(`On ${lien("/profile#api", "the same page")}, each token shows its creation date and last use. The Revoke button disables it immediately: any script using it stops working right away. Revoke a token as soon as you no longer use it, or at the slightest doubt that it has leaked.`),
        ].join("")),
    ].join(""),
},
{
    slug: "utiliser-la-console",
    category: "serveur",
    title: "Use the console and send commands",
    summary: "Read the server's lines live, send a command, understand the CPU / Memory / Disk / Network tiles.",
    keywords: ["console", "command", "logs", "terminal", "op", "whitelist", "say", "stop"],
    body: [
        section("Open the console", [
            para(`Server page, ${ui("Console")} tab. The connection establishes on its own: the badge goes from ${ui("Connecting…")} to the server's real state.`),
            info("The console is live. Switching tabs on the page doesn't cut the connection and doesn't lose the lines already received. Reloading the page, on the other hand, starts from an empty history."),
        ].join("")),
        section("Send a command", [
            etapes([
                `Click in the ${ui("Type a command then Enter…")} field.`,
                `Type the command, then press Enter or click ${ui("Send")}.`,
            ]),
            alerte("Commands are only accepted while the server is running. As long as it is stopped, the field stays disabled."),
            sousTitre("Write the command in the right format"),
            para(`From the console, you are the server console, not a player: <strong>no slash</strong> in front of the command. You write ${chemin("op Pseudo")}, not <span class="font-mono">/op Pseudo</span>.`),
            tableau(
                ["Command", "Effect (Minecraft)"],
                [
                    [chemin("op Pseudo"), "Grants operator rights to a player."],
                    [chemin("whitelist add Pseudo"), "Adds a player to the whitelist."],
                    [chemin("say Message"), "Sends a message to everyone."],
                    [chemin("save-all"), "Forces the game to save the world."],
                    [chemin("stop"), `Stops the server cleanly. Equivalent to the ${ui("Stop")} button.`],
                ]
            ),
        ].join("")),
        section("The resource tiles", [
            para("Above the output, four tiles refresh live:"),
            puces([
                `${ui("CPU")} — processor usage, relative to your plan's limit.`,
                `${ui("Memory")} — RAM used out of allocated RAM.`,
                `${ui("Disk")} — space used out of allocated space.`,
                `${ui("Network")} — incoming and outgoing traffic.`,
            ]),
            info(`A ${ui("Memory")} or ${ui("Disk")} tile at its maximum is a classic cause of crashes. See ${lien("/docs/serveur-ne-demarre-pas", "My server won't start")}.`),
        ].join("")),
        section("Read an error", [
            para(`When something goes wrong, the useful line is almost always the one immediately after ${chemin("ERROR")} or ${chemin("Caused by:")}. That's the line to copy into a ticket, not a screenshot of the whole console.`),
        ].join("")),
    ].join(""),
},
{
    slug: "changer-version-et-reinstaller",
    category: "serveur",
    title: "Change the version or type of server",
    summary: "Edit the startup variables, switch from Vanilla to Paper, and why reinstalling is mandatory.",
    keywords: ["version", "reinstall", "reinstallation", "egg", "paper", "spigot", "forge", "fabric", "vanilla", "jar", "variables", "startup"],
    body: [
        section("Where it happens", [
            para(`Server page, ${ui("Configuration")} tab. It contains two sections: ${ui("Server configuration")} and ${ui("Change egg / Reinstall")}.`),
            info("This tab is reserved for the server owner. A collaborator doesn't see it."),
        ].join("")),
        section("Edit the startup variables", [
            para(`The ${ui("Server configuration")} section lists the settings specific to your server type: game version, name of the ${chemin(".jar")} file, Java virtual machine options, and so on. Each field has a short description below it.`),
            etapes([
                "Edit the value or values you want.",
                `Click ${ui("Save the configuration")}.`,
            ]),
            puces([
                `Some fields are greyed out and carry the note <em>Imposed by the server type, not editable.</em>: they are locked by the egg, you can't touch them.`,
                "The server keeps running with its current configuration: saving doesn't restart anything.",
            ]),
            alerte(`<strong>Saving is not enough.</strong> A change of version or variant only takes effect after a reinstall. Without it, the server will restart exactly as before.`),
        ].join("")),
        section("Change the server type and reinstall", [
            para(`The ${ui("Change egg / Reinstall")} section serves both purposes: switching from one server type to another (for example from Vanilla to Paper) and replaying the installation script.`),
            etapes([
                `<strong>Make a backup first</strong>: ${ui("Backups")} tab, ${ui("Create a backup")} button, and wait for it to reach the ${ui("Ready")} state.`,
                `In the ${ui("Server type")} list, choose the variant you want. If you're not changing type, leave the displayed value.`,
                `Click ${ui("Reinstall")} and confirm.`,
                `The status indicator switches to ${ui("Installing")}. Wait for it to finish before touching the files.`,
            ]),
            alerte(`Reinstalling doesn't delete everything, but <strong>data loss is possible</strong>: the installation script is replayed and can overwrite the files it manages, notably the configuration and the game files. The prior backup is not a mere formality.`),
        ].join("")),
        section("After the reinstall", [
            puces([
                `Check your plugins and mods: a ${chemin(".jar")} built for another version won't load. See ${lien("/docs/installer-un-plugin-ou-un-mod", "Install a plugin or a mod")}.`,
                `Check ${chemin("server.properties")} from the file manager: the script may have regenerated it.`,
                `If the server refuses to start, read the console first: ${lien("/docs/serveur-ne-demarre-pas", "My server won't start")}.`,
            ]),
        ].join("")),
    ].join(""),
},
{
    slug: "taches-planifiees",
    category: "serveur",
    title: "Set up a scheduled task",
    summary: "Nightly restart, periodic message, automatic command: the cron syntax and the form, field by field.",
    keywords: ["task", "scheduled", "cron", "restart", "automatic", "schedule", "timing", "nightly"],
    body: [
        section("What it's for", [
            para(`The ${ui("Schedules")} tab on the server page lets you trigger an action at a fixed time: a nightly restart, a warning message before maintenance, a periodic cleanup command.`),
            info("Scheduled tasks are available to collaborators: scheduling a restart is part of the day-to-day management of the server."),
        ].join("")),
        section("Create a schedule", [
            para(`The ${ui("New schedule")} form is at the bottom of the tab.`),
            etapes([
                `<strong>${ui("Name")}</strong> — free text, to find your way around. For example <em>Nightly restart</em>.`,
                `<strong>${ui("Schedule (cron)")}</strong> — five fields: ${ui("Minute")}, ${ui("Hour")}, ${ui("Day of month")}, ${ui("Month")}, ${ui("Day of week")}. The default values (${chemin("0")}, ${chemin("4")}, ${chemin("*")}, ${chemin("*")}, ${chemin("*")}) mean “every day at 4:00”.`,
                `<strong>${ui("Action")}</strong> — either ${ui("Power (start, stop, restart)")} or ${ui("Console command")}.`,
                `<strong>${ui("Value")}</strong> — for power: ${chemin("start")}, ${chemin("stop")} or ${chemin("restart")}. For a command: what you would type in the console, without a slash.`,
                `<strong>${ui("Run only if the server is running")}</strong> — check it so that a task doesn't wake up a server you deliberately turned off.`,
                `Click ${ui("Create the schedule")}.`,
            ]),
        ].join("")),
        section("Understand the five cron fields", [
            para(`The ${chemin("*")} character means “every”. A few common examples:`),
            tableau(
                ["Minute", "Hour", "Day of month", "Month", "Day of week", "Result"],
                [
                    [chemin("0"), chemin("4"), chemin("*"), chemin("*"), chemin("*"), "Every day at 4:00"],
                    [chemin("0"), chemin("*/6"), chemin("*"), chemin("*"), chemin("*"), "Every 6 hours, on the hour"],
                    [chemin("*/30"), chemin("*"), chemin("*"), chemin("*"), chemin("*"), "Every 30 minutes"],
                    [chemin("30"), chemin("5"), chemin("*"), chemin("*"), chemin("1"), "Every Monday at 5:30"],
                    [chemin("0"), chemin("3"), chemin("1"), chemin("*"), chemin("*"), "The 1st of each month at 3:00"],
                ]
            ),
        ].join("")),
        section("Manage existing schedules", [
            para(`Each schedule in the list shows its state — ${ui("Active")} or ${ui("Paused")} —, its timing, its actions and its <em>Next run</em>.`),
            puces([
                `${ui("Pause")} suspends the task without deleting it. The button then becomes ${ui("Enable")}.`,
                `${ui("Delete")} removes it permanently, after confirmation.`,
                `A task with no action shows <em>No action — this schedule does nothing.</em>: you need to recreate it with an action.`,
            ]),
        ].join("")),
        section("No backup as a scheduled task", [
            alerte(`There is deliberately <strong>no “backup” action</strong> in scheduled tasks. The pace of automatic backups is set by the PinCloud team for everyone. For a one-off backup, use the ${ui("Backups")} tab and the ${ui("Create a backup")} button. See ${lien("/docs/sauvegardes", "Back up and restore your server")}.`),
        ].join("")),
        section("Full example: announced nightly restart", [
            para("Two tasks, not just one:"),
            etapes([
                `A <em>Warning</em> task: minute ${chemin("55")}, hour ${chemin("3")}, action ${ui("Console command")}, value ${chemin("say Redemarrage dans 5 minutes")}.`,
                `A <em>Nightly restart</em> task: minute ${chemin("0")}, hour ${chemin("4")}, action ${ui("Power (start, stop, restart)")}, value ${chemin("restart")}, ${ui("Run only if the server is running")} box checked.`,
            ]),
        ].join("")),
    ].join(""),
},
{
    slug: "gestionnaire-de-fichiers",
    category: "fichiers",
    title: "Access your server's files",
    summary: "Browse, edit, upload and delete files straight from your browser.",
    keywords: ["files", "folder", "edit", "upload", "download", "delete", "properties"],
    body: [
        section("Opening the file manager", [
            para(`From the server page, click ${ui("Files")} in the top right. The page is titled <em>Server file manager</em> and opens on ${ui("Folder: /")}, the root of your server.`),
            puces([
                "Clicking a folder's name enters it.",
                `The ${ui("Parent folder")} link goes up one level.`,
                `For each entry, the table shows its ${ui("Name")}, its ${ui("Size")} and its modification date (${ui("Modified")}).`,
            ]),
            alerte("Stop the server before editing or deleting game files, especially the world's. Writing to a file the server has open corrupts it, and the game will overwrite your changes the next time it shuts down."),
        ].join("")),
        section("Editing a file", [
            etapes([
                `Click ${ui("Edit")} to the right of the file's row.`,
                "Change the contents in the text area.",
                `Click ${ui("Save")}. The ${ui("Cancel")} button returns to the folder without writing anything.`,
            ]),
            info(`The files most commonly edited on a Minecraft server: ${chemin("server.properties")}, ${chemin("eula.txt")}, ${chemin("ops.json")}, ${chemin("whitelist.json")}, and the ${chemin(".yml")} files in ${chemin("plugins/")}.`),
        ].join("")),
        section("Uploading a file from your computer", [
            para(`The ${ui("Upload a file")} area accepts drag-and-drop, or the usual file selection followed by the ${ui("Upload")} button. The destination is the folder shown at the top of the page — check it before uploading.`),
            puces([
                "<strong>512 MB maximum per file.</strong> Beyond that, the file is rejected before it is even uploaded.",
                "You can select several files at once: they are sent one after another, with a progress bar.",
                "The bytes do not pass through the website: they go straight to the hosting node.",
            ]),
            info(`For a file larger than 512 MB, or to transfer a whole folder, use ${lien("/docs/se-connecter-en-sftp", "SFTP")}.`),
        ].join("")),
        section("Downloading a file from a URL", [
            para(`The second form at the top of the page has the server fetch a file directly, without going through your computer. Handy for a plugin of several hundred megabytes.`),
            etapes([
                `Paste the direct link into the ${ui("https://...")} field.`,
                `Enter the destination file name in the ${ui("name.ext")} field, extension included.`,
                `Click ${ui("Download")}.`,
            ]),
            puces([
                "The URL must be a direct link to the file, not an intermediate download page.",
                "Only public addresses are accepted: internal addresses are refused for security reasons.",
            ]),
        ].join("")),
        section("Creating a folder, deleting a file", [
            puces([
                `<strong>Create a folder</strong>: type its name in the ${ui("New folder")} field at the top of the page, then click ${ui("Create")}. It is created in the current folder.`,
                `<strong>Delete</strong>: the ${ui("Delete")} button to the right of the row, with a confirmation. This is permanent — only a backup can undo it.`,
            ]),
        ].join("")),
        section("What the file manager does not do", [
            puces([
                "<strong>It does not unpack archives.</strong> Uploading a <span class=\"font-mono\">.zip</span> file drops it as-is; nothing extracts it.",
                "It does not rename files.",
                "It does not move a file from one folder to another.",
            ]),
            info(`For these three operations, use ${lien("/docs/se-connecter-en-sftp", "SFTP")}, which handles them all from your usual client.`),
        ].join("")),
    ].join(""),
},
{
    slug: "se-connecter-en-sftp",
    category: "fichiers",
    title: "Connect over SFTP",
    summary: "Retrieve host, port and user, generate a password, set up FileZilla or WinSCP.",
    keywords: ["sftp", "ftp", "filezilla", "winscp", "transfer", "password", "host", "port"],
    body: [
        section("Why SFTP", [
            para("The website's file manager covers everyday tasks. SFTP takes over as soon as large volumes or whole directory trees are involved:"),
            puces([
                "files larger than 512 MB;",
                "a complete folder, such as a Minecraft world;",
                "renaming, moving, unpacking;",
                "syncing a local folder with the server.",
            ]),
        ].join("")),
        section("Retrieving your credentials", [
            para(`From the server page, ${ui("Access")} tab, ${ui("SFTP access")} section. Three fields are shown there:`),
            puces([
                `${ui("Host")} — the address of the SFTP server. It is not necessarily the same as the game connection address.`,
                `${ui("Port")} — almost always different from the game port. Copy it exactly as shown.`,
                `${ui("User")} — your login, specific to this server.`,
            ]),
            alerte(`SFTP access is <strong>reserved for the server's owner</strong>: these are personal credentials, they cannot be handed to a collaborator. If someone else needs to work on the files, add them as a ${lien("/docs/ajouter-un-collaborateur", "collaborator")} and let them use the file manager.`),
        ].join("")),
        section("Getting the password", [
            para("PinCloud does not keep your SFTP password in clear text: it therefore cannot be shown to you again, only replaced."),
            etapes([
                `Click ${ui("Regenerate SFTP password")} and confirm.`,
                `A ${ui("New SFTP password")} box appears. <strong>Copy it immediately</strong>: this is the one and only time it is displayed.`,
            ]),
            alerte("Regenerating cuts off the old password at once. Every FTP client and script that was using it will be disconnected until they have the new one."),
        ].join("")),
        section("Setting up your client", [
            sousTitre("FileZilla"),
            etapes([
                "<strong>File</strong>, then <strong>Site Manager</strong>, <strong>New site</strong>.",
                `<strong>Protocol</strong>: <em>SFTP - SSH File Transfer Protocol</em>. Never <em>FTP</em>.`,
                `<strong>Host</strong> and <strong>Port</strong>: the values from the ${ui("Access")} tab.`,
                "<strong>Logon type</strong>: <em>Normal</em>.",
                "<strong>User</strong> and <strong>Password</strong>: the ones you just noted.",
                "<strong>Connect</strong>. Accept the host key on the first connection.",
            ]),
            sousTitre("WinSCP"),
            para("Same principle: <em>SFTP</em> protocol, then host name, port number, user name and password."),
            info("You land straight at the root of the server, the one the file manager shows under <span class=\"font-mono\">/</span>."),
        ].join("")),
        section("If the connection fails", [
            puces([
                "<strong>Authentication refused</strong>: the password has probably been regenerated since. Regenerate one and copy it again.",
                "<strong>Connection refused or timed out</strong>: check that you are using SFTP and not FTP, and that the port is the one from the tab, not the default 21 or 22.",
                `<strong>The section shows “SFTP connection details are not yet available for this server.”</strong>: the server is not fully provisioned yet. Wait a few minutes.`,
            ]),
        ].join("")),
    ].join(""),
},
{
    slug: "installer-un-plugin-ou-un-mod",
    category: "fichiers",
    title: "Install a plugin or a mod",
    summary: "Drop a .jar into the right folder, restart, check that it loads — and what to do if it breaks everything.",
    keywords: ["plugin", "mod", "jar", "paper", "spigot", "bukkit", "forge", "fabric", "install", "modpack"],
    body: [
        section("First check your server type", [
            para("A Minecraft server only loads extensions if its software is designed for them:"),
            tableau(
                ["Your server", "Extensions accepted", "Folder"],
                [
                    ["Paper, Spigot, Bukkit, Purpur", "Plugins", chemin("plugins")],
                    ["Forge, Fabric, NeoForge", "Mods", chemin("mods")],
                    ["Vanilla", "None", "—"],
                ]
            ),
            info(`If you are on Vanilla and want plugins, you need to change your server type: see ${lien("/docs/changer-version-et-reinstaller", "Change the version or type of server")}. A Forge mod will never work on a Paper server, and vice versa.`),
        ].join("")),
        section("Installing the file", [
            etapes([
                `Download the ${chemin(".jar")} from the plugin's official site, making sure to pick the version that matches your server's.`,
                `On the server page, ${ui("Console")} tab, click ${ui("Stop")} and wait for the ${ui("Offline")} state.`,
                `Click ${ui("Files")} at the top of the page.`,
                `Open the ${chemin("plugins")} folder (or ${chemin("mods")}). If it does not exist, create it: the ${ui("New folder")} field, then the ${ui("Create")} button.`,
                `Drop the ${chemin(".jar")} into the ${ui("Upload a file")} area and click ${ui("Upload")}. For a large file with a direct link, use the ${ui("https://...")} and ${ui("name.ext")} fields instead, followed by ${ui("Download")}.`,
                `Go back to the server page and click ${ui("Start")}.`,
                `Watch the console: the plugin announces that it is loading (for example <em>Enabling MyPlugin v1.2</em>).`,
            ]),
            alerte("Never rename a plugin to <span class=\"font-mono\">.jar.jar</span> or without an extension: it will be silently ignored."),
        ].join("")),
        section("Configuring the plugin", [
            para(`Most plugins create their configuration <strong>on their first start</strong>, in ${chemin("plugins/NomDuPlugin/config.yml")}. You therefore need to start once before you can adjust anything.`),
            etapes([
                `${ui("Stop")} the server.`,
                `${ui("Files")}, then open ${chemin("plugins")} and the plugin's folder.`,
                `${ui("Edit")} the file, make your changes, then ${ui("Save")}.`,
                `${ui("Start")}.`,
            ]),
            info(`${chemin(".yml")} files are sensitive to indentation: spaces only, never tabs. A single tab prevents the plugin — and sometimes the whole server — from starting.`),
        ].join("")),
        section("Installing several mods (a modpack)", [
            puces([
                `A modpack is a set of ${chemin(".jar")} files to drop into ${chemin("mods")}. They must all target the same game version and the same loader (Forge or Fabric).`,
                `Modpacks are often heavier than the browser's upload limit: use ${lien("/docs/se-connecter-en-sftp", "SFTP")}.`,
                `A modpack demands a lot of RAM. Keep an eye on the console's ${ui("Memory")} tile and, if needed, increase the RAM from ${lien("/configurer", "the Configure page")} or via a ticket.`,
            ]),
        ].join("")),
        section("The server no longer starts after the addition", [
            etapes([
                `Open the ${ui("Console")} tab and look for the name of the offending file after ${chemin("ERROR")} or ${chemin("Caused by:")}.`,
                `${ui("Files")}, ${chemin("plugins")} or ${chemin("mods")} folder, the ${ui("Delete")} button on that file.`,
                `${ui("Start")}. If the server comes back, the culprit is identified: look for a compatible version.`,
            ]),
            para(`The other causes are detailed in ${lien("/docs/serveur-ne-demarre-pas", "My server won't start")}.`),
        ].join("")),
    ].join(""),
},
{
    slug: "importer-un-monde",
    category: "fichiers",
    title: "Import an existing Minecraft world",
    summary: "Transfer a local world or one from another host without corrupting it.",
    keywords: ["world", "import", "migrate", "transfer", "map", "level-name", "nether", "end"],
    body: [
        section("What to know beforehand", [
            alerte("The website's file manager <strong>does not unpack archives</strong>. Uploading a <span class=\"font-mono\">.zip</span> of your world will achieve nothing: it will stay an archive. For a world, use SFTP."),
            para(`A Minecraft Java world is generally three folders at the root of the server: ${chemin("world")} (the main world), ${chemin("world_nether")} and ${chemin("world_the_end")}. On a Paper or Spigot server the three are kept separate; in a world from singleplayer, the Nether and the End are ${chemin("DIM-1")} and ${chemin("DIM1")} subfolders inside the world folder.`),
        ].join("")),
        section("Step by step", [
            etapes([
                `<strong>Stop the server.</strong> ${ui("Console")} tab, ${ui("Stop")} button, until the ${ui("Offline")} state. Copying a world over a running server corrupts it.`,
                `<strong>Make a backup.</strong> ${ui("Backups")} tab, ${ui("Create a backup")} button. It lets you go back to the previous state if the import goes wrong.`,
                `<strong>Prepare your SFTP.</strong> ${ui("Access")} tab, ${ui("SFTP access")} section. Note the ${ui("Host")}, ${ui("Port")}, ${ui("User")} and regenerate a password if needed. Details in ${lien("/docs/se-connecter-en-sftp", "Connect over SFTP")}.`,
                `<strong>Connect</strong> and go to the root ${chemin("/")}.`,
                `<strong>Set the old world aside.</strong> Rename ${chemin("world")} to ${chemin("world_ancien")} rather than deleting it: if the import fails, you get the existing one back.`,
                `<strong>Upload your world folders</strong> to the root. If your world comes from singleplayer, upload the folder and rename it ${chemin("world")}.`,
                `<strong>Check ${chemin("server.properties")}.</strong> From ${ui("Files")}, the ${ui("Edit")} button: the ${chemin("level-name=")} line must carry the exact name of the folder you uploaded.`,
                `<strong>Start</strong> and watch the console while the world loads.`,
            ]),
        ].join("")),
        section("Things to watch out for", [
            puces([
                `<strong>Game version.</strong> A world opened with a version newer than the server's will not load. Align the version first: ${lien("/docs/changer-version-et-reinstaller", "Change the version or type of server")}. A world can move up in version, never back down.`,
                `<strong>Order of operations.</strong> If you are also changing your server type, <strong>reinstall first</strong>, then import the world: the install script may overwrite what you just uploaded.`,
                `<strong>World-linked plugins</strong> (area protections, economy): their data lives in ${chemin("plugins/")}, not in the world folder. Transfer those folders too if you want to keep them.`,
                `<strong>The ${chemin("session.lock")} file</strong>: found in the world folder, it is regenerated at startup. Of no importance.`,
            ]),
        ].join("")),
        section("The world does not load", [
            puces([
                `Server starting on an empty world: ${chemin("level-name")} does not match the folder name, or the folder is not at the root.`,
                `An error mentioning ${chemin("level.dat")}: the transfer is incomplete or the world is corrupted. Re-upload the whole folder.`,
                `The server refuses to start: restore the backup made at step 2 (${ui("Backups")} tab, ${ui("Restore")} button) and start fresh.`,
            ]),
        ].join("")),
    ].join(""),
},
{
    slug: "sauvegardes",
    category: "donnees",
    title: `Back up and restore your server`,
    summary: `Manual backups, automatic backups managed by the team, slots and rotation, restoring.`,
    keywords: ["backup", "restore", "slot", "rotation", "automatic", "download", "snapshot"],
    body: [
        section("The Backups tab", [
            para(`Server page, ${ui("Backups")} tab. In the top right, a counter such as <em>2 / 3 slots</em> shows how many backups you keep and how many your plan allows.`),
            info(`The number of slots depends on your plan. You can increase it when ordering, through the extra backups option on the ${lien("/configurer", "Configure")} page, or by ${lien("/support/new", "opening a ticket")}.`),
        ].join("")),
        section("Creating a backup manually", [
            etapes([
                `Enter a name in the ${ui("Name (optional)")} field — for example <em>before 1.21 migration</em>. Without a name, the backup is given a default one.`,
                `Click ${ui("Create a backup")}.`,
                `The row appears with the ${ui("In progress")} status, then switches to ${ui("Ready")}. On a large world, this takes several minutes.`,
            ]),
            para(`A ${ui("Failed")} status means the panel could not finish the archive: try again, and if it happens repeatedly, ${lien("/support/new", "open a ticket")}.`),
        ].join("")),
        section("Automatic backups", [
            para("PinCloud creates automatic backups at regular intervals. The exact rhythm is shown by a banner at the top of the tab, such as <em>An automatic backup is created every 24 hours.</em>"),
            puces([
                "Their name starts with <em>Auto</em>, which sets them apart from yours.",
                "They occupy the same slots as manual backups.",
                "<strong>When every slot is taken, the oldest one is deleted</strong> to make room for the new one. This is the rotation.",
            ]),
            alerte(`A direct consequence: a manual backup you care about may disappear on its own. If it matters, <strong>download it</strong> to your computer with the ${ui("Download")} button.`),
            info(`The rhythm of automatic backups is set by the team, not by the customer: that is why there is no "backup" action in the ${ui("Schedules")} tab. See ${lien("/docs/taches-planifiees", "Set up a scheduled task")}.`),
        ].join("")),
        section("Restore, download, delete", [
            tableau(
                ["Button", "Effect"],
                [
                    [ui("Download"), "Retrieves the archive onto your computer. Available only for a backup in the \"Ready\" state."],
                    [ui("Restore"), "Replaces the server's current contents with those of the backup. Confirmation required."],
                    [ui("Delete"), "Permanently erases the backup and frees its slot. Owner only."],
                ]
            ),
            alerte(`${ui("Restore")} overwrites the server's current contents. Everything done since the backup is lost. Stop the server before restoring, and create a backup of the current state if you have the slightest doubt.`),
        ].join("")),
        section("When to back up manually", [
            puces([
                "Before a reinstall or a version change.",
                "Before importing a world.",
                "Before installing a modpack or a large plugin.",
                "Before a big terraforming command launched from the console.",
                "Before giving someone access for the first time.",
            ]),
        ].join("")),
        section("What about collaborators?", [
            para(`A collaborator can create, download and restore a backup. They cannot delete one: the ${ui("Delete")} button is shown only to the owner.`),
        ].join("")),
    ].join(""),
},
{
    slug: "base-de-donnees-mysql",
    category: "donnees",
    title: `Create a MySQL database`,
    summary: `Create the database, note down the credentials shown only once, connect a plugin to it.`,
    keywords: ["mysql", "database", "data", "sql", "plugin", "credentials", "password"],
    body: [
        section("What it is for", [
            para("Many plugins can store their data in MySQL rather than in files: permissions, economy, logging, statistics. It is faster, more reliable, and it lets you share data across several servers."),
            para(`Server page, ${ui("Databases")} tab.`),
            info("This tab is reserved for the server owner: a database password gives direct access to the data, so it is not exposed to collaborators."),
        ].join("")),
        section("Create the database", [
            para(`The ${ui("New database")} form is at the bottom of the tab.`),
            etapes([
                `<strong>${ui("Name")}</strong> — letters, digits and underscores only, 48 characters maximum. For example ${chemin("luckperms")}.`,
                `<strong>${ui("Connections allowed from")}</strong> — leave ${chemin("%")} to allow all origins, or enter a specific IPv4 address to restrict.`,
                `Click ${ui("Create the database")}.`,
            ]),
            para(`A ${ui("New database credentials — note them now")} box then appears, with four values: <strong>Database</strong>, <strong>User</strong>, <strong>Host</strong> and <strong>Password</strong>.`),
            alerte("<strong>The password is shown only at this moment.</strong> PinCloud does not keep it: it can never be shown to you again. Copy it before leaving the page."),
        ].join("")),
        section("Connecting a plugin to it", [
            para(`Most plugins expect the same fields in their ${chemin("config.yml")}:`),
            tableau(
                ["Plugin field", "Value to enter"],
                [
                    ["host / address", `the <strong>Host</strong> value from the box`],
                    ["port", `${chemin("3306")}, unless the box says otherwise`],
                    ["database", "the <strong>Database</strong> value"],
                    ["username / user", "the <strong>User</strong> value"],
                    ["password", "the password copied at creation"],
                ]
            ),
            etapes([
                `Stop the server (${ui("Console")} tab, ${ui("Stop")} button).`,
                `Open ${ui("Files")}, go to ${chemin("plugins/NomDuPlugin/")} and click ${ui("Edit")}.`,
                `Fill in the fields, then ${ui("Save")}.`,
                `${ui("Start")} and check in the console that the plugin reports a successful connection.`,
            ]),
        ].join("")),
        section("I lost the password", [
            para(`It cannot be recovered, but it can be replaced. On the database's row, click ${ui("New password")} and confirm: a new box appears with the generated password.`),
            alerte(`Your plugins will no longer be able to connect until you enter the new password in their configuration. Do it right away, with the server stopped.`),
        ].join("")),
        section("Delete a database", [
            para(`${ui("Delete")} button on the relevant row, with confirmation. <strong>All of its data is lost permanently</strong> — the game server backups do not cover the contents of MySQL databases.`),
        ].join("")),
    ].join(""),
},
{
    slug: "ajouter-un-collaborateur",
    category: "acces",
    title: `Add a collaborator to your server`,
    summary: `Share the technical management of the server without giving access to your billing.`,
    keywords: ["collaborator", "share", "access", "team", "friend", "moderator", "sub-user", "remove"],
    body: [
        section("The principle", [
            para("A collaborator shares <strong>technical</strong> access to your server. They never have access to your billing, nor to your other servers."),
            para(`Server page, ${ui("Access")} tab, ${ui("Collaborators")} section. Owner only.`),
        ].join("")),
        section("Adding someone", [
            alerte("The person must <strong>already have a PinCloud account</strong>. If not, ask them to create one first, then add that account's email address."),
            etapes([
                `Enter their address in the ${ui("email@example.ch")} field.`,
                `Click ${ui("Add")}.`,
                `The person appears in the table, with ${ui("Name")}, ${ui("Email")} and ${ui("Added on")}. The server appears immediately in their client area.`,
            ]),
        ].join("")),
        section("What a collaborator can do", [
            tableau(
                ["They can", "They cannot"],
                [
                    [
                        `Use the ${ui("Console")} and send commands`,
                        "View or pay invoices",
                    ],
                    [
                        "Start, restart, stop, force stop",
                        "Renew the subscription or touch automatic renewal",
                    ],
                    [
                        `Use the ${ui("Files")} manager`,
                        "Reinstall or change the server type",
                    ],
                    [
                        `Create, download and restore a backup from the ${ui("Backups")} tab`,
                        "Delete a backup",
                    ],
                    [
                        `Manage scheduled ${ui("Schedules")}`,
                        `View the ${ui("Databases")} and their credentials`,
                    ],
                    [
                        "—",
                        `Open the ${ui("SFTP access")} section or manage collaborators`,
                    ],
                ]
            ),
            info(`On the server page, a collaborator sees a ${ui("Shared access")} banner reminding them of these limits. The tabs they are not entitled to simply do not appear.`),
        ].join("")),
        section("Removing a collaborator", [
            para(`${ui("Remove")} button on their row, with confirmation. Access is cut off immediately.`),
            alerte(`If the person had noted down credentials — a MySQL database password, for example — removing them does not invalidate those credentials. Regenerate whatever needs it: the ${ui("New password")} button in the ${ui("Databases")} tab, ${ui("Regenerate SFTP password")} in the ${ui("Access")} tab.`),
        ].join("")),
    ].join(""),
},
{
    slug: "facturation-et-renouvellement",
    category: "facturation",
    title: "Understand billing and automatic renewal",
    summary: "Where your invoices are, how to renew manually, and how to stop thinking about it.",
    keywords: ["invoice", "payment", "renewal", "automatic", "card", "expiry", "subscription", "pdf", "credit"],
    body: [
        section("How it works", [
            para("A PinCloud server is a fixed-term subscription: you pay for a period in advance (1, 3, 6 or 12 months, depending on what you chose when ordering), and the server runs until it expires. Each payment produces an invoice."),
        ].join("")),
        section("Find your invoices", [
            para(`The ${lien("/invoices", "My invoices")} page, reachable from the ${ui("Invoices")} menu.`),
            puces([
                `${ui("Pay")} — settle an unpaid invoice online.`,
                `${ui("PDF")} — download the invoice as a PDF, for your accounting.`,
                `${ui("Details")} — open the line-by-line breakdown.`,
            ]),
            info(`The ${ui("Pay")} button in the list first deducts your referral credit, if you have any. To keep your credit and pay entirely by card, go through ${ui("Details")}.`),
        ].join("")),
        section("See when a server expires", [
            para("Two places on the server page:"),
            puces([
                `the ${ui("Status")} card, ${ui("Expiry")} line, with a coloured dot indicating the time remaining;`,
                `the ${ui("Subscription")} tab, which shows ${ui("Expiry")}, ${ui("Time remaining")} and ${ui("Last invoice")}.`,
            ]),
            para("The dot turns red when the expiry date is genuinely close. The dashboard shows the same information on each server card."),
        ].join("")),
        section("Renew manually", [
            etapes([
                `Server page, ${ui("Subscription")} tab, ${ui("Renew the subscription")} section.`,
                `Pick a value from the ${ui("Duration to add")} list. Long durations keep their discount.`,
                `Click ${ui("Renew")}.`,
                "An invoice is generated and then paid online.",
            ]),
            info("The chosen duration <strong>is added to the time remaining</strong>, it does not replace it: renewing early costs you nothing."),
        ].join("")),
        section("Automatic renewal", [
            para(`In the ${ui("Subscription")} tab, the ${ui("Automatic renewal")} box shows its status and the matching button.`),
            sousTitre("Enabling it"),
            etapes([
                `You first need a saved card. Go to ${lien("/profile#paiement", "your profile, Payment method section")} and click ${ui("Save a card")}.`,
                `Come back to the server page, ${ui("Subscription")} tab, and click ${ui("Enable")}.`,
            ]),
            para(`The box then indicates that your card will be charged a few days before the expiry date. You can reverse this at any time with ${ui("Disable")}.`),
            info(`You can also tick ${ui("Renew automatically")} directly when ordering, in the summary on the ${lien("/configurer", "the Configure page")}: the card is then saved during payment.`),
            sousTitre("If a charge fails"),
            para(`The box shows <em>Last attempt failed</em> followed by the reason. Check your card in ${lien("/profile#paiement", "your profile")}, then renew manually to avoid suspension.`),
            para(`Without a saved card, the box simply invites you to save one. Automatic renewal is reserved for the server owner: a collaborator cannot access it.`),
        ].join("")),
        section("Referral credit", [
            para(`Referral codes are assigned by the team. If you have one, it appears on the ${lien("/parrainage", "Referrals")} page along with the credit already earned; otherwise, write to us to request one. The credit you earn is spent when ordering, by ticking ${ui("Use my credit")} in the summary, or when paying an invoice.`),
        ].join("")),
        section("What if I don't renew?", [
            para(`The server is suspended, then deleted. The details are in ${lien("/docs/serveur-suspendu-ou-expire", "My server is suspended or my subscription has expired")}.`),
        ].join("")),
    ].join(""),
},
{
    slug: "changer-d-offre",
    category: "facturation",
    title: "Upgrade or downgrade your plan",
    summary: "More RAM without losing your server, and exactly what it costs.",
    keywords: ["plan", "range", "upgrade", "downgrade", "ram", "move up", "move down", "change", "proration", "resources"],
    body: [
        section("Without losing anything", [
            para("Your community is growing and the server is maxing out? You can change plan without recreating anything: you keep your server, its files, its backups and its connection address. Only the allocated resources and the price change."),
            para("The change happens between plans in the same category. You cannot move from a Minecraft server to a VPS: these are not the same machines."),
        ].join("")),
        section("Where it happens", [
            etapes([
                "Open your server page from the dashboard.",
                `${ui("Subscription")} tab, ${ui("Change plan")} section.`,
                "Each available plan shows its resources, its monthly price and what the change will cost you.",
            ]),
            info("The section only appears for the server owner: a collaborator can control everything, but cannot modify the subscription."),
        ].join("")),
        section("Upgrading", [
            para(`More expensive plans carry the ${ui("Higher")} label. You only pay the <strong>price difference for the days you have left</strong>, not a new period: the period already paid for is not lost.`),
            para("Example: you are on 15.00 per month, you switch to 30.00, and you have 20 days left. The difference is 15.00 per month, i.e. 10.00 for 20 days. That is the amount you are charged."),
            etapes([
                `Click ${ui("Switch to this plan")}.`,
                "An invoice is generated and you are redirected to payment.",
                "As soon as it is settled, the new resources are applied.",
            ]),
            info(`Your expiry date does not move. Upgrading does not extend the subscription, it only changes what it contains.`),
            para(`As long as the invoice is unpaid, the section shows ${ui("Change awaiting payment")}. You can settle it later, or click ${ui("Cancel the request")} to give up on it — the invoice is then cancelled too.`),
        ].join("")),
        section("Downgrading", [
            para(`Cheaper plans carry the ${ui("Lower")} label. The change is free and immediate: click ${ui("Downgrade to this plan")}.`),
            alerte("The period already paid for is neither refunded nor turned into credit. If you paid for twelve months at 30.00 and downgrade to 15.00 after one month, the difference over the remaining eleven months cannot be recovered. It is your <strong>next renewal</strong> that moves to the lower rate."),
            para("Check that your server runs correctly with fewer resources before downgrading: a Minecraft server that loses RAM may no longer start."),
        ].join("")),
        section("One request at a time", [
            para("As long as an upgrade is awaiting payment, no other request is possible on that server. Settle the invoice or cancel the request to make another."),
        ].join("")),
        section("What is kept", [
            puces([
                "your files, worlds and configurations;",
                "your existing backups;",
                "your connection address and your SFTP access;",
                "the additional options you already pay for, which are added to the resources of the new plan.",
            ]),
            para(`If the server is running at the time of the change, restart it from the ${ui("Console")} tab so that the new resources are actually taken into account.`),
        ].join("")),
    ].join(""),
},
{
    slug: "serveur-suspendu-ou-expire",
    category: "facturation",
    title: "My server is suspended or my subscription has expired",
    summary: "What \"Suspended\" means, what happens to your data, and how to recover your server.",
    keywords: ["suspended", "suspension", "expired", "lapsed", "deleted", "reactivate", "unpaid"],
    body: [
        section("Recognising the situation", [
            para(`The server shows the ${ui("Suspended")} status on its page and on the dashboard. The console and files no longer respond, and players can no longer connect.`),
            para(`If the cause is expiry, the ${ui("Subscription")} tab carries a red banner: <em>Subscription expired. This server is suspended and will be permanently deleted if the subscription is not renewed.</em>`),
        ].join("")),
        section("The possible causes", [
            puces([
                "<strong>Subscription expired</strong> — by far the most common case. The renewal was not done, or the automatic charge failed.",
                "<strong>Unpaid invoice</strong> — a renewal invoice issued but never settled.",
                "<strong>Team decision</strong> — a breach of the terms of use. You are then notified by e-mail and by ticket.",
            ]),
        ].join("")),
        section("Reactivating an expired server", [
            etapes([
                `Open the server page from your ${lien("/dashboard", "client area")}.`,
                `${ui("Subscription")} tab, ${ui("Renew the subscription")} section.`,
                `Pick a ${ui("Duration to add")} and click ${ui("Renew")}.`,
                "Settle the invoice online.",
            ]),
            para("Once the payment is confirmed, the server is reactivated automatically. Allow a few minutes: it is the bank's payment confirmation that counts, not the return to the site."),
            info(`If you have paid and the server is still ${ui("Suspended")} after about ten minutes, reload the page. If nothing changes, ${lien("/support/new", "open a ticket")} quoting the invoice number.`),
        ].join("")),
        section("Is my data lost?", [
            para("Not immediately. During suspension, the server and its data are kept: a renewal restores them intact."),
            alerte(`After a certain period following expiry, <strong>the server and all its data are permanently deleted</strong>. This deletion is irreversible: neither the team nor the backups can undo it. The exact time limits are set out in our ${lien("/mentions-legales", "legal notice")} and our ${lien("/cgv", "terms of sale")}.`),
            para(`If you don't plan to renew but want to keep your world, download a backup <strong>before</strong> expiry: ${ui("Backups")} tab, ${ui("Download")} button. See ${lien("/docs/sauvegardes", "Back up and restore your server")}.`),
        ].join("")),
        section("Preventing it from happening again", [
            puces([
                `Enable ${lien("/docs/facturation-et-renouvellement", "Understand billing and automatic renewal")}.`,
                "Check that the saved card has not expired.",
                "Keep an up-to-date e-mail address in your profile: expiry reminders are sent there.",
            ]),
        ].join("")),
    ].join(""),
},
{
    slug: "serveur-ne-demarre-pas",
    category: "depannage",
    title: "My server won't start",
    summary: "The classic causes in the order you should check them, EULA first.",
    keywords: ["won't start", "crash", "error", "eula", "failure", "outofmemory", "disk full", "port"],
    body: [
        section("Always start with the console", [
            para(`Server page, ${ui("Console")} tab, then ${ui("Start")}. Don't leave the page: the answer is almost always in the lines scrolling past, in particular the one following ${chemin("ERROR")} or ${chemin("Caused by:")}.`),
            para("The causes below are ranked from the most frequent to the rarest."),
        ].join("")),
        section("1. The Minecraft EULA has not been accepted", [
            para(`Symptom: the console shows <em>You need to agree to the EULA in order to run the server</em>, then the server stops right away.`),
            etapes([
                `${ui("Files")} button.`,
                `At the root, click ${ui("Edit")} next to ${chemin("eula.txt")}.`,
                `Replace ${chemin("eula=false")} with ${chemin("eula=true")}.`,
                `${ui("Save")}, then ${ui("Start")}.`,
            ]),
        ].join("")),
        section("2. An incompatible plugin or mod", [
            para("Symptom: the console names a file just before the error, or reports a class it cannot find."),
            etapes([
                `Note the name of the ${chemin(".jar")} mentioned.`,
                `${ui("Files")}, ${chemin("plugins")} or ${chemin("mods")} folder, ${ui("Delete")} button on that file.`,
                `${ui("Start")}.`,
            ]),
            para(`If you added several extensions at once, remove them all then put them back one by one with a start between each. See ${lien("/docs/installer-un-plugin-ou-un-mod", "Install a plugin or a mod")}.`),
        ].join("")),
        section("3. Incompatible version", [
            para(`Symptom: the world or the plugins target a different version from the server's. The message often mentions <em>world version</em> or a data format.`),
            para(`${ui("Configuration")} tab, ${ui("Server configuration")} section: check the version and the ${chemin(".jar")} filename. After fixing it, ${ui("Save the configuration")} <strong>then reinstall</strong> — without a reinstall, nothing changes. Details in ${lien("/docs/changer-version-et-reinstaller", "Change the version or type of server")}.`),
        ].join("")),
        section("4. Insufficient memory", [
            para(`Symptom: ${chemin("java.lang.OutOfMemoryError")}, or a server that stops with no clear error in the middle of loading the world. The console's ${ui("Memory")} tile is maxed out.`),
            puces([
                "Reduce the number of plugins or mods.",
                `Lower ${chemin("view-distance")} and ${chemin("simulation-distance")} in ${chemin("server.properties")} — 6 to 8 is more than enough.`,
                `Add RAM: take a higher plan or the extra-RAM option on ${lien("/configurer", "the Configure page")}, or ${lien("/support/new", "open a ticket")}.`,
            ]),
        ].join("")),
        section("5. Disk full", [
            para(`Symptom: write errors, ${chemin("No space left on device")}. The console's ${ui("Disk")} tile is maxed out.`),
            puces([
                `Empty the ${chemin("logs/")} folder: old compressed logs pile up.`,
                `Delete old test worlds, archives and unused ${chemin(".jar")} files.`,
                `Watch out for archives dropped by mistake into the ${ui("Files")} manager.`,
            ]),
        ].join("")),
        section("6. A broken configuration file", [
            para(`Symptom: the console cites a ${chemin(".yml")} file and a line number, often with the word ${chemin("YAMLException")} or ${chemin("mapping values")}.`),
            puces([
                `Open the file with ${ui("Edit")}, go to the indicated line, fix it, then ${ui("Save")}.`,
                "Cause number one: a tab. YAML files accept only spaces.",
                "As a last resort, delete the file: most plugins regenerate it on the next start, with the default values.",
            ]),
        ].join("")),
        section("7. The server stays stuck on \"Stopping\"", [
            para(`A process won't hand back control. Click ${ui("Force stop")}, confirm, wait for the ${ui("Offline")} status, then ${ui("Start")}.`),
        ].join("")),
        section("8. The server is suspended", [
            para(`The displayed status is ${ui("Suspended")} and not ${ui("Offline")}: this is not a technical problem. See ${lien("/docs/serveur-suspendu-ou-expire", "My server is suspended or my subscription has expired")}.`),
        ].join("")),
        section("Nothing works", [
            para(`Two recourses, in this order:`),
            etapes([
                `<strong>Restore a backup</strong> from before the problem: ${ui("Backups")} tab, ${ui("Restore")} button.`,
                `<strong>Reinstall</strong>, after creating a backup: ${ui("Configuration")} tab, ${ui("Change egg / Reinstall")} section.`,
            ]),
            info(`If you ${lien("/support/new", "open a ticket")}, include: the server name, the last thirty lines of the console (as text, not a screenshot), what you changed just before, and what you have already tried. With that, the answer comes on the first try.`),
        ].join("")),
    ].join(""),
},
{
    slug: "console-ou-fichiers-indisponibles",
    category: "depannage",
    title: "The console, files or backups are unavailable",
    summary: "What the unavailability messages mean, and why your game server itself may well be running just fine.",
    keywords: ["unavailable", "console", "error", "panel", "unreachable", "websocket", "status", "connection"],
    body: [
        section("These messages are not about your game server", [
            para("You may see one of these banners on the server page:"),
            puces([
                "<em>The server could not be reached. Try again in a moment.</em>",
                "<em>The console could not be initialised</em>",
                "<em>Backups unavailable: …</em>",
                "<em>Databases unavailable: …</em>",
                "<em>Tasks unavailable: …</em>",
                "<em>Files error: …</em>",
                "<em>The file manager is temporarily unavailable.</em>",
            ]),
            info("They all signal the same thing: the hosting panel did not respond to this request. <strong>Your game server itself most often keeps running normally</strong> and your players notice nothing. It is the control tool that is temporarily unavailable, not the service."),
        ].join("")),
        section("What remains usable", [
            para(`When the console is unavailable, the page replaces the ${ui("Console")} tab with an ${ui("Actions")} tab: there you find the four power buttons — ${ui("Start")}, ${ui("Restart")}, ${ui("Stop")}, ${ui("Force stop")} — and the CPU, RAM and Disk bars.`),
            para(`If it is file uploading that is unavailable, the banner says so: <em>Uploading files from your computer is temporarily unavailable. Downloading from a URL and SFTP access remain usable.</em> ${lien("/docs/se-connecter-en-sftp", "Connect over SFTP")} is then your best way in.`),
        ].join("")),
        section("What to do", [
            etapes([
                "Reload the page: many of these errors are one-off.",
                `Check the ${lien("/status", "Service status")} page. If an incident is underway, it is published there and there is nothing to do but wait.`,
                "Wait a few minutes and try again.",
            ]),
        ].join("")),
        section("The console stays stuck on \"Connecting…\"", [
            para("The console uses a direct WebSocket connection between your browser and the hosting node. When it fails to establish while the rest of the page works, the cause is almost always local:"),
            puces([
                "a browser extension (ad blocker, VPN, web antivirus) blocking the connection;",
                "a company or school firewall;",
                "a network that filters WebSockets.",
            ]),
            para("Test in this order: a private browsing window, another browser, another network (your phone's tethering is a quick and reliable test)."),
        ].join("")),
        section("If it persists", [
            para(`When ${lien("/status", "Service status")} announces no incident and the problem lasts beyond a few minutes, ${lien("/support/new", "open a ticket")} stating: the server name, the exact message displayed, the time, and what you have already tested.`),
        ].join("")),
    ].join(""),
}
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

// Jeux de données par langue. 'fr' est la source, 'en' la traduction. Une
// langue inconnue retombe sur le français (dégradation gracieuse), cohérent
// avec lib/i18n.js.
const DATASETS = {
    fr: { articles: ARTICLES, categories: CATEGORIES },
    en: { articles: ARTICLES_EN, categories: CATEGORIES_EN },
};

function dataset(locale) {
    return DATASETS[locale] || DATASETS.fr;
}

// Index de recherche calculé une fois par langue : le contenu est statique.
const INDEX = {};
const CATEGORIES_PAR_SLUG = {};
for (const [loc, data] of Object.entries(DATASETS)) {
    INDEX[loc] = new Map(
        data.articles.map((article) => [
            article.slug,
            normalise([
                article.title,
                article.summary,
                (article.keywords || []).join(" "),
                texteBrut(article.body),
            ].join(" ")),
        ])
    );
    CATEGORIES_PAR_SLUG[loc] = new Map(data.categories.map((categorie) => [categorie.slug, categorie]));
}

function getCategories(locale = "fr") {
    return dataset(locale).categories;
}

function getCategory(slug, locale = "fr") {
    const map = CATEGORIES_PAR_SLUG[locale] || CATEGORIES_PAR_SLUG.fr;
    return map.get(slug) || null;
}

function getArticles(locale = "fr") {
    return dataset(locale).articles;
}

function getArticle(slug, locale = "fr") {
    return dataset(locale).articles.find((article) => article.slug === slug) || null;
}

// Compte d'articles par catégorie, pour les pastilles des filtres. Le compte
// suit la recherche en cours : un filtre annoncé « 4 » qui n'afficherait rien
// serait pire que pas de compte du tout.
function countByCategory(articles, locale = "fr") {
    const counts = {};
    for (const categorie of dataset(locale).categories) counts[categorie.slug] = 0;
    for (const article of articles) {
        if (counts[article.category] !== undefined) counts[article.category] += 1;
    }
    return counts;
}

// Filtrage combiné catégorie + recherche. Tous les termes de la requête
// doivent apparaître (ET, pas OU) : « plugin monde » ne doit pas remonter tout
// ce qui parle de plugins.
function searchArticles({ category = "", search = "", locale = "fr" } = {}) {
    const termes = normalise(search).split(/\s+/).filter(Boolean);
    const index = INDEX[locale] || INDEX.fr;
    return dataset(locale).articles.filter((article) => {
        if (category && article.category !== category) return false;
        if (termes.length === 0) return true;
        const indexe = index.get(article.slug) || "";
        return termes.every((terme) => indexe.includes(terme));
    });
}

// Regroupe une liste d'articles par catégorie, dans l'ordre des catégories.
// Les catégories sans résultat sont omises.
function groupByCategory(articles, locale = "fr") {
    return dataset(locale).categories.map((categorie) => ({
        category: categorie,
        articles: articles.filter((article) => article.category === categorie.slug),
    })).filter((groupe) => groupe.articles.length > 0);
}

// Articles voisins, pour le pied d'un article. Même catégorie d'abord.
function getRelated(article, locale = "fr", limit = 4) {
    if (!article) return [];
    return dataset(locale).articles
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
