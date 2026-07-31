// PinCloud - Liste des serveurs du tableau de bord : recherche, tri, filtre
//
// La grille est rendue côté serveur et reste complète : ce script ne fait que
// masquer et réordonner des cartes déjà présentes. Aucune requête réseau, le
// filtrage est donc instantané.
//
// Fallback no-JS : les contrôles sont livrés avec la classe `hidden` et ne sont
// révélés qu'ici. Sans ce fichier, la page affiche simplement tous les serveurs,
// comme avant — plutôt qu'un champ de recherche qui ne chercherait rien.
//
// Volontairement séparé de dashboard.js, qui porte déjà les onglets AJAX, les
// modals et les formulaires du profil.

(function () {
    "use strict";

    try {
        const grid = document.querySelector("[data-server-grid]");
        if (!grid) return;

        const controls = document.querySelector("[data-server-filters]");
        const searchInput = document.querySelector("[data-server-search]");
        const statusSelect = document.querySelector("[data-server-status-filter]");
        const sortSelect = document.querySelector("[data-server-sort]");
        const resetBtn = document.querySelector("[data-server-reset]");
        const countEl = document.querySelector("[data-server-count]");
        const emptyEl = document.querySelector("[data-server-empty]");

        const cards = Array.prototype.slice.call(grid.querySelectorAll("[data-server-id]"));
        if (cards.length === 0) return;

        // Accents et casse ne doivent pas faire échouer une recherche : « ecu »
        // trouve « Écurie ».
        function fold(value) {
            let text = String(value || "").toLowerCase();
            if (text.normalize) text = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            return text;
        }

        function num(value) {
            const parsed = parseInt(value, 10);
            return Number.isFinite(parsed) ? parsed : null;
        }

        // Index calculé une fois : les cartes ne changent pas après le rendu.
        const entries = cards.map(function (card) {
            return {
                node: card,
                name: card.dataset.serverName || "",
                search: fold(card.dataset.serverName),
                status: card.dataset.serverStatus || "other",
                created: num(card.dataset.serverCreated),
                expiry: num(card.dataset.serverExpiry),
            };
        });

        const SORTS = {
            name: function (a, b) {
                return a.name.localeCompare(b.name, "fr", { sensitivity: "base" });
            },
            // Le plus récemment déployé d'abord : c'est celui qu'on vient de créer.
            created: function (a, b) {
                if (a.created === b.created) return SORTS.name(a, b);
                if (a.created === null) return 1;
                if (b.created === null) return -1;
                return b.created - a.created;
            },
            // L'échéance la plus proche d'abord : c'est celle qui réclame une
            // action. Les serveurs sans échéance n'en réclament aucune, ils
            // ferment la marche.
            expiry: function (a, b) {
                if (a.expiry === b.expiry) return SORTS.name(a, b);
                if (a.expiry === null) return 1;
                if (b.expiry === null) return -1;
                return a.expiry - b.expiry;
            },
        };

        function pluralize(count, word) {
            return count + " " + word + (count > 1 ? "s" : "");
        }

        function apply() {
            const needle = fold(searchInput ? searchInput.value.trim() : "");
            const status = statusSelect ? statusSelect.value : "all";
            const sortKey = sortSelect && SORTS[sortSelect.value] ? sortSelect.value : "name";

            let visible = 0;
            entries.forEach(function (entry) {
                const matchesName = !needle || entry.search.indexOf(needle) !== -1;
                const matchesStatus = status === "all" || entry.status === status;
                const shown = matchesName && matchesStatus;
                entry.node.classList.toggle("hidden", !shown);
                if (shown) visible++;
            });

            // Réordonne les noeuds existants : aucune carte n'est recréée, les
            // liens et leurs attributs restent intacts.
            const sorted = entries.slice().sort(SORTS[sortKey]);
            sorted.forEach(function (entry) {
                grid.appendChild(entry.node);
            });

            if (emptyEl) emptyEl.classList.toggle("hidden", visible !== 0);
            if (countEl) {
                countEl.textContent = visible === entries.length
                    ? pluralize(entries.length, "serveur")
                    : pluralize(visible, "serveur") + " sur " + entries.length;
            }
        }

        if (controls) controls.classList.remove("hidden");
        if (countEl) countEl.classList.remove("hidden");

        if (searchInput) searchInput.addEventListener("input", apply);
        if (statusSelect) statusSelect.addEventListener("change", apply);
        if (sortSelect) sortSelect.addEventListener("change", apply);
        if (resetBtn) {
            resetBtn.addEventListener("click", function () {
                if (searchInput) searchInput.value = "";
                if (statusSelect) statusSelect.value = "all";
                if (sortSelect) sortSelect.value = "name";
                apply();
                if (searchInput) searchInput.focus();
            });
        }

        apply();
    } catch (err) {
        console.error("Dashboard servers filter error:", err);
    }
})();
