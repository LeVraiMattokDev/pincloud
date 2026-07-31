// PinCloud - Onglets de la fiche serveur
//
// La fiche empilait toutes ses sections les unes sous les autres. Elles sont
// désormais regroupées en onglets (Console, Sauvegardes, Configuration, Accès,
// Abonnement), à la manière du panel Pterodactyl.
//
// Deux règles gouvernent ce fichier :
//
//  1. On ne retire JAMAIS un panneau du DOM. La console (`[data-console]`)
//     porte une WebSocket ouverte par console.js au chargement, ainsi que
//     l'historique des lignes déjà reçues. Détacher puis rattacher le noeud
//     couperait la connexion et effacerait la sortie. Changer d'onglet ne fait
//     donc qu'ajouter ou retirer la classe `hidden`.
//
//  2. Fallback no-JS : le HTML servi ne masque rien. Si ce script ne se charge
//     pas, tous les panneaux restent visibles et la page reste une longue page
//     parfaitement utilisable — les onglets sont de vrais liens d'ancre qui y
//     font défiler. C'est ici, et seulement ici, que le masquage commence.
//
// Aucun attribut d'événement en ligne : la CSP interdit script-src-attr.

(function () {
    "use strict";

    try {
        const tablist = document.querySelector("[data-server-tablist]");
        if (!tablist) return;

        const tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"][data-tab]'));
        if (tabs.length === 0) return;

        const panels = Array.prototype.slice.call(document.querySelectorAll("[data-tab-panel]"));
        if (panels.length === 0) return;

        const ACTIVE_CLASS = "server-tab-active";
        const tabIds = tabs.map(function (tab) { return tab.dataset.tab; });

        // Ancre -> onglet. La table est construite depuis le DOM : la vue reste
        // la seule à décider quelle section vit dans quel onglet. Les
        // redirections des routes (#sauvegardes, #sftp, #collaborateurs,
        // #demarrage) tombent ainsi toujours sur le bon onglet, même si le
        // découpage change.
        const anchorToTab = {};
        tabs.forEach(function (tab) {
            const id = tab.dataset.tab;
            anchorToTab[id] = id;
            (tab.dataset.anchors || "").split(/\s+/).forEach(function (anchor) {
                if (anchor) anchorToTab[anchor] = id;
            });
        });

        let current = null;

        function activate(tabId, options) {
            const opts = options || {};
            if (tabIds.indexOf(tabId) === -1) tabId = tabIds[0];

            panels.forEach(function (panel) {
                // classList uniquement : le panneau — et la console qu'il
                // contient — reste en place dans le document.
                panel.classList.toggle("hidden", panel.dataset.tabPanel !== tabId);
            });

            tabs.forEach(function (tab) {
                const selected = tab.dataset.tab === tabId;
                tab.setAttribute("aria-selected", selected ? "true" : "false");
                // Roving tabindex : un seul onglet dans l'ordre de tabulation,
                // les flèches parcourent les autres (motif ARIA « tabs »).
                tab.setAttribute("tabindex", selected ? "0" : "-1");
                tab.classList.toggle(ACTIVE_CLASS, selected);
            });

            current = tabId;

            if (opts.focus) {
                const active = tabs[tabIds.indexOf(tabId)];
                if (active) active.focus();
            }

            // L'ancre reste celle de la section (les routes y redirigent) :
            // replaceState plutôt que location.hash, qui provoquerait un saut.
            if (opts.hash && window.history && history.replaceState) {
                try {
                    history.replaceState(null, "", "#" + opts.hash);
                } catch (e) {
                    /* contexte sans historique (fichier local, iframe sandbox) */
                }
            }

            if (opts.scrollTo) {
                const target = document.getElementById(opts.scrollTo);
                if (target && target.scrollIntoView) target.scrollIntoView({ block: "start" });
            }
        }

        // ---------------------- Souris ----------------------
        // Écouteur délégué sur la barre : un seul abonnement, et les onglets
        // restent de simples liens dans le HTML servi.
        tablist.addEventListener("click", function (event) {
            const tab = event.target.closest ? event.target.closest('[role="tab"][data-tab]') : null;
            if (!tab || !tablist.contains(tab)) return;
            event.preventDefault();
            const anchor = (tab.getAttribute("href") || "").replace(/^#/, "") || tab.dataset.tab;
            activate(tab.dataset.tab, { hash: anchor });
        });

        // ---------------------- Clavier ----------------------
        // Flèches gauche/droite pour parcourir, Début/Fin pour les extrémités.
        // Espace active l'onglet focalisé (un lien ne le fait pas nativement) ;
        // Entrée passe par l'événement click ci-dessus.
        const KEY_STEP = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

        tablist.addEventListener("keydown", function (event) {
            const tab = event.target.closest ? event.target.closest('[role="tab"][data-tab]') : null;
            if (!tab || !tablist.contains(tab)) return;

            const index = tabIds.indexOf(tab.dataset.tab);
            if (index === -1) return;

            let next = -1;
            if (Object.prototype.hasOwnProperty.call(KEY_STEP, event.key)) {
                next = (index + KEY_STEP[event.key] + tabIds.length) % tabIds.length;
            } else if (event.key === "Home") {
                next = 0;
            } else if (event.key === "End") {
                next = tabIds.length - 1;
            } else if (event.key === " " || event.key === "Spacebar") {
                event.preventDefault();
                const anchor = (tab.getAttribute("href") || "").replace(/^#/, "") || tab.dataset.tab;
                activate(tab.dataset.tab, { hash: anchor });
                return;
            } else {
                return;
            }

            event.preventDefault();
            const target = tabs[next];
            const anchor = (target.getAttribute("href") || "").replace(/^#/, "") || target.dataset.tab;
            activate(target.dataset.tab, { focus: true, hash: anchor });
        });

        // ---------------------- Ancre d'arrivée ----------------------

        function tabFromHash(hash) {
            const anchor = (hash || "").replace(/^#/, "");
            if (!anchor) return null;
            return Object.prototype.hasOwnProperty.call(anchorToTab, anchor) ? anchorToTab[anchor] : null;
        }

        const initialAnchor = (window.location.hash || "").replace(/^#/, "");
        const initialTab = tabFromHash(window.location.hash);

        // Premier masquage. Sans ancre connue, on ouvre le premier onglet.
        activate(initialTab || tabIds[0], {
            // Le navigateur a déjà tenté de rejoindre l'ancre alors que tout
            // était visible : une fois les autres panneaux masqués, la position
            // n'est plus la bonne, on y revient.
            scrollTo: initialTab ? initialAnchor : null,
        });

        // Une ancre peut aussi arriver en cours de vie de la page (lien interne,
        // bouton Précédent).
        window.addEventListener("hashchange", function () {
            const anchor = (window.location.hash || "").replace(/^#/, "");
            const tab = tabFromHash(window.location.hash);
            if (tab && tab !== current) activate(tab, { scrollTo: anchor });
        });
    } catch (err) {
        // Un onglet cassé ne doit pas emporter la console avec lui.
        console.error("Server tabs error:", err);
    }
})();
