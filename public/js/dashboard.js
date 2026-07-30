// PinCloud - Dashboard client : onglets AJAX, panneau serveur, modals
// Fallback no-JS : les onglets et cartes sont de vrais liens, ce script ne fait
// qu'intercepter les clics quand il est chargé.

(function () {
    "use strict";

    try {
    const csrfToken = (document.querySelector('meta[name="csrf-token"]') || {}).content || "";

    // ---------- Helpers DOM ----------

    function h(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = text;
        return node;
    }

    function icon(name, className) {
        const span = h("span", "material-symbols-outlined" + (className ? " " + className : ""), name);
        return span;
    }

    function clear(node) {
        while (node.firstChild) node.removeChild(node.firstChild);
    }

    function formatDate(value) {
        if (!value) return "—";
        const d = new Date(value);
        return isNaN(d) ? "—" : d.toLocaleDateString("fr-CH");
    }

    function formatUptime(ms) {
        if (!ms) return "0 min";
        const totalMin = Math.floor(ms / 60000);
        const hours = Math.floor(totalMin / 60);
        const mins = totalMin % 60;
        return hours > 0 ? hours + " h " + mins + " min" : mins + " min";
    }

    async function apiFetch(url, options) {
        const opts = options || {};
        opts.headers = Object.assign(
            { "Accept": "application/json", "X-CSRF-Token": csrfToken },
            opts.headers || {}
        );
        const response = await fetch(url, opts);
        let data = null;
        try {
            data = await response.json();
        } catch (e) {
            /* réponse non JSON */
        }
        if (!response.ok) {
            throw new Error((data && data.error) || "Erreur " + response.status);
        }
        return data;
    }

    async function apiPost(url, body) {
        return apiFetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(Object.assign({ _csrf: csrfToken }, body || {})),
        });
    }

    function loadingBlock(text) {
        const box = h("div", "bg-surface brutal-border brutal-shadow p-8 text-center");
        box.appendChild(h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant animate-pulse", text || "Chargement..."));
        return box;
    }

    function errorBlock(message, retryFn) {
        const box = h("div", "bg-error-container text-on-error-container brutal-border brutal-shadow p-6 text-center");
        box.appendChild(h("p", "font-body-md text-body-md mb-4", message));
        if (retryFn) {
            const btn = h("button", "font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-surface text-on-surface neo-shadow-sm neo-hover transition-all", "Réessayer");
            btn.type = "button";
            btn.addEventListener("click", retryFn);
            box.appendChild(btn);
        }
        return box;
    }

    function emptyBlock(title, text) {
        const box = h("div", "bg-surface brutal-border brutal-shadow p-8 text-center");
        box.appendChild(h("h3", "font-headline-md text-headline-md uppercase mb-4", title));
        box.appendChild(h("p", "font-body-md text-body-md text-on-surface-variant", text));
        return box;
    }

    // ---------- Onglets ----------

    const TAB_IDS = ["serveurs", "factures", "support", "profil"];
    const tabLinks = Array.prototype.slice.call(document.querySelectorAll(".dash-tab[data-tab]"));
    const panels = Array.prototype.slice.call(document.querySelectorAll("[data-tab-panel]"));

    const ACTIVE_CLASSES = ["dash-tab-active"];
    const loaded = { serveurs: true, factures: false, support: false, profil: false };

    function setPanelVisibility(activeTab) {
        panels.forEach(function (panel) {
            if (panel.dataset.tabPanel === activeTab) {
                panel.classList.remove("hidden");
            } else {
                panel.classList.add("hidden");
            }
        });
    }

    function markActiveTab(activeTab) {
        tabLinks.forEach(function (link) {
            if (link.dataset.tab === activeTab) {
                link.classList.add.apply(link.classList, ACTIVE_CLASSES);
            } else {
                link.classList.remove.apply(link.classList, ACTIVE_CLASSES);
            }
        });
    }

    function switchTab(tab, pushState) {
        if (TAB_IDS.indexOf(tab) === -1) tab = "serveurs";
        setPanelVisibility(tab);
        markActiveTab(tab);
        if (!loaded[tab]) {
            loaded[tab] = true;
            if (tab === "factures") loadInvoices();
            if (tab === "support") loadTickets();
            if (tab === "profil") loadProfile();
        }
        if (pushState !== false && window.history && history.replaceState) {
            history.replaceState(null, "", tab === "serveurs" ? "/dashboard" : "/dashboard#" + tab);
        }
    }

    tabLinks.forEach(function (link) {
        link.addEventListener("click", function (event) {
            event.preventDefault();
            try {
                switchTab(link.dataset.tab);
                // Referme le menu mobile si ouvert
                const mobileMenu = document.getElementById("mobile-menu");
                if (mobileMenu && mobileMenu.classList.contains("open-menu")) {
                    mobileMenu.classList.remove("open-menu");
                    mobileMenu.classList.add("hidden-menu");
                    const menuIcon = document.getElementById("menu-icon");
                    if (menuIcon) menuIcon.textContent = "menu";
                }
            } catch (err) {
                console.error("Tab switch error:", err);
                // Fallback: navigate to the link's href
                window.location.href = link.href;
            }
        });
    });

    // Sans JS, tous les panneaux restent visibles (fallback) : on ne masque qu'ici.
    const initialTab = (window.location.hash || "").replace("#", "");
    switchTab(TAB_IDS.indexOf(initialTab) !== -1 ? initialTab : "serveurs", false);

    // ---------- Modal générique ----------

    const modal = document.getElementById("app-modal");
    const modalTitle = document.getElementById("app-modal-title");
    const modalContent = document.getElementById("app-modal-content");

    function openModal(title) {
        modalTitle.textContent = title;
        clear(modalContent);
        modal.classList.remove("hidden");
        modal.classList.add("flex");
    }

    function closeModal() {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }

    document.getElementById("app-modal-close").addEventListener("click", closeModal);
    document.getElementById("app-modal-overlay").addEventListener("click", closeModal);

    // ---------- Panneau latéral serveur ----------

    const drawer = document.getElementById("server-drawer");
    const drawerOverlay = document.getElementById("drawer-overlay");
    const drawerTitle = document.getElementById("server-drawer-title");
    const drawerContent = document.getElementById("server-drawer-content");
    let currentServerId = null;

    function openDrawer(serverId) {
        currentServerId = serverId;
        drawerTitle.textContent = "Chargement...";
        clear(drawerContent);
        drawerContent.appendChild(loadingBlock("Chargement du serveur..."));
        drawerOverlay.classList.remove("hidden");
        drawer.classList.remove("translate-x-full");
        drawer.classList.add("drawer-open");
        drawer.setAttribute("aria-hidden", "false");
        loadServerDetail(serverId);
    }

    function closeDrawer() {
        currentServerId = null;
        drawerOverlay.classList.add("hidden");
        drawer.classList.add("translate-x-full");
        drawer.classList.remove("drawer-open");
        drawer.setAttribute("aria-hidden", "true");
    }

    document.getElementById("server-drawer-close").addEventListener("click", closeDrawer);
    drawerOverlay.addEventListener("click", closeDrawer);

    document.addEventListener("keydown", function (event) {
        if (event.key === "Escape") {
            closeModal();
            closeDrawer();
        }
    });

    // Cartes serveur : clic -> panneau latéral (fallback : lien /servers/:id)
    Array.prototype.slice.call(document.querySelectorAll(".server-card[data-server-id]")).forEach(function (card) {
        card.addEventListener("click", function (event) {
            event.preventDefault();
            openDrawer(card.dataset.serverId);
        });
    });

    // ---------- Détail serveur ----------

    function detailRow(label, value) {
        const row = h("div", "flex justify-between border-b border-dashed border-on-surface pb-1 font-label-sm text-label-sm uppercase");
        row.appendChild(h("span", "text-on-surface-variant", label));
        row.appendChild(h("span", null, value || "—"));
        return row;
    }

    function sectionTitle(text) {
        return h("h4", "font-headline-md text-headline-md uppercase mb-3 mt-6", text);
    }

    // Couleur du bloc "Abonnement" selon l'urgence du renouvellement
    const EXPIRY_CLASSES = {
        expired: "bg-error-container text-on-error-container",
        critical: "bg-error-container text-on-error-container",
        soon: "bg-primary text-on-primary",
        ok: "bg-secondary-container text-on-secondary-container",
        none: "bg-surface-container text-on-surface",
    };

    const POWER_ACTIONS = [
        { signal: "start", label: "Démarrer", icon: "play_arrow", cls: "bg-primary text-on-primary" },
        { signal: "stop", label: "Arrêter", icon: "stop", cls: "bg-secondary-container text-on-secondary-container" },
        { signal: "restart", label: "Redémarrer", icon: "restart_alt", cls: "bg-surface text-on-surface" },
        { signal: "kill", label: "Kill", icon: "power_off", cls: "bg-error text-on-error" },
    ];

    async function loadServerDetail(serverId) {
        try {
            const data = await apiFetch("/api/servers/" + serverId);
            if (currentServerId !== String(serverId) && currentServerId !== serverId) return;
            renderServerDetail(data);
        } catch (err) {
            clear(drawerContent);
            drawerContent.appendChild(errorBlock(err.message, function () { loadServerDetail(serverId); }));
        }
    }

    function renderServerDetail(data) {
        const server = data.server;
        drawerTitle.textContent = server.name;
        clear(drawerContent);

        // Message d'état (feedback des actions)
        const feedback = h("div", "hidden mb-4 p-3 brutal-border font-label-sm text-label-sm uppercase");
        drawerContent.appendChild(feedback);

        function showFeedback(message, isError) {
            feedback.textContent = message;
            feedback.classList.remove("hidden", "bg-error-container", "text-on-error-container", "bg-secondary-container", "text-on-secondary-container");
            feedback.classList.add(isError ? "bg-error-container" : "bg-secondary-container", isError ? "text-on-error-container" : "text-on-secondary-container");
        }

        // État Pterodactyl
        const stateBox = h("div", "brutal-border brutal-shadow p-4 bg-surface-container");
        const stateLine = h("div", "flex items-center gap-3");
        const dot = h("span", "inline-block w-4 h-4 rounded-full brutal-border " + (
            data.pteroStatus && data.pteroStatus.current_state === "running" ? "bg-primary" : "bg-error"
        ));
        stateLine.appendChild(dot);
        stateLine.appendChild(h("span", "font-headline-md text-headline-md uppercase",
            data.pteroStatus && data.pteroStatus.current_state ? data.pteroStatus.current_state : (server.status || "inconnu")));
        stateBox.appendChild(stateLine);

        if (data.pteroStatus && data.pteroStatus.resources) {
            const res = data.pteroStatus.resources;
            const grid = h("div", "grid grid-cols-2 gap-3 mt-4 font-label-sm text-label-sm uppercase");
            [
                ["CPU", (res.cpu_absolute ? res.cpu_absolute.toFixed(1) : "0") + " %"],
                ["RAM", res.memory_bytes ? (res.memory_bytes / 1024 / 1024).toFixed(0) + " Mo" : "0 Mo"],
                ["Disque", res.disk_bytes ? (res.disk_bytes / 1024 / 1024).toFixed(0) + " Mo" : "0 Mo"],
                ["Uptime", formatUptime(res.uptime)],
            ].forEach(function (pair) {
                const cell = h("div", "brutal-border bg-surface p-2");
                cell.appendChild(h("p", "text-on-surface-variant", pair[0]));
                cell.appendChild(h("p", "text-primary text-base", pair[1]));
                grid.appendChild(cell);
            });
            stateBox.appendChild(grid);
        } else if (data.pteroError) {
            stateBox.appendChild(h("p", "mt-2 font-body-md text-sm text-on-surface-variant", "État temps réel indisponible : " + data.pteroError));
        }
        drawerContent.appendChild(stateBox);

        // Actions power
        drawerContent.appendChild(sectionTitle("Actions"));
        const powerGrid = h("div", "grid grid-cols-2 gap-2");
        POWER_ACTIONS.forEach(function (action) {
            const btn = h("button", "font-label-sm text-label-sm uppercase px-3 py-2 brutal-border neo-shadow-sm neo-hover transition-all flex items-center justify-center gap-2 " + action.cls);
            btn.type = "button";
            btn.appendChild(icon(action.icon, "text-[18px]"));
            btn.appendChild(document.createTextNode(action.label));
            btn.addEventListener("click", async function () {
                btn.disabled = true;
                btn.classList.add("opacity-75");
                try {
                    const result = await apiPost("/api/servers/" + server.id + "/power", { signal: action.signal });
                    showFeedback(result.message || "Action envoyée.", false);
                    setTimeout(function () { loadServerDetail(server.id); }, 2000);
                } catch (err) {
                    showFeedback(err.message, true);
                } finally {
                    btn.disabled = false;
                    btn.classList.remove("opacity-75");
                }
            });
            powerGrid.appendChild(btn);
        });
        drawerContent.appendChild(powerGrid);

        // Abonnement : échéance et temps restant
        const expiry = server.expiry || { hasExpiry: false, level: "none", label: "Sans échéance", dateLabel: "—" };
        drawerContent.appendChild(sectionTitle("Abonnement"));
        const expiryBox = h("div", "brutal-border brutal-shadow p-4 " + (EXPIRY_CLASSES[expiry.level] || EXPIRY_CLASSES.none));
        expiryBox.appendChild(h("p", "font-label-sm text-label-sm uppercase opacity-80", "Échéance"));
        expiryBox.appendChild(h("p", "font-headline-md text-headline-md uppercase", expiry.hasExpiry ? expiry.dateLabel : "Illimitée"));
        expiryBox.appendChild(h("p", "font-label-sm text-label-sm uppercase mt-1", expiry.label));
        if (expiry.hasExpiry) {
            const renewLink = h("a", "inline-flex items-center gap-2 mt-3 font-label-sm text-label-sm uppercase px-3 py-2 brutal-border bg-surface text-on-surface neo-shadow-sm neo-hover transition-all", "Renouveler");
            renewLink.href = "/servers/" + server.id;
            renewLink.appendChild(icon("autorenew", "text-[18px]"));
            expiryBox.appendChild(renewLink);
        }
        drawerContent.appendChild(expiryBox);

        // Infos
        drawerContent.appendChild(sectionTitle("Informations"));
        const infos = h("div", "space-y-2 brutal-border brutal-shadow p-4 bg-surface");
        infos.appendChild(detailRow("Localisation", (server.location_flag ? server.location_flag + " " : "") + (server.location_name || "—")));
        infos.appendChild(detailRow("Adresse", server.ip_address));
        infos.appendChild(detailRow("Offre", server.offer_slug));
        infos.appendChild(detailRow("Statut", server.status));
        infos.appendChild(detailRow("Déployé le", formatDate(server.created_at)));
        infos.appendChild(detailRow("Expire le", expiry.hasExpiry ? expiry.dateLabel : "—"));
        if (data.invoice) {
            infos.appendChild(detailRow("Facture", data.invoice.invoice_number + " (" + (data.invoice.status === "paid" ? "payée" : data.invoice.status === "cancelled" ? "annulée" : "impayée") + ")"));
        }
        drawerContent.appendChild(infos);

        // Changement d'egg
        if (data.eggs && data.eggs.length > 0) {
            drawerContent.appendChild(sectionTitle("Changer d'egg"));
            const eggBox = h("div", "brutal-border brutal-shadow p-4 bg-surface");
            eggBox.appendChild(h("p", "font-body-md text-sm text-on-surface-variant mb-3", "La réinstallation efface toutes les données du serveur."));
            const eggForm = h("div", "flex flex-col sm:flex-row gap-2");
            const select = h("select", "flex-1 brutal-border bg-surface px-3 py-2 font-label-sm text-label-sm uppercase");
            data.eggs.forEach(function (egg) {
                const option = h("option", null, egg.name);
                option.value = egg.pterodactyl_egg_id;
                select.appendChild(option);
            });
            const eggBtn = h("button", "font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-error text-on-error neo-shadow-sm neo-hover transition-all", "Réinstaller");
            eggBtn.type = "button";
            eggBtn.addEventListener("click", async function () {
                if (!window.confirm("Réinstaller le serveur avec cet egg ? Toutes les données seront effacées.")) return;
                eggBtn.disabled = true;
                eggBtn.classList.add("opacity-75");
                try {
                    const result = await apiPost("/api/servers/" + server.id + "/reinstall", { egg_id: parseInt(select.value, 10) });
                    showFeedback(result.message || "Réinstallation lancée.", false);
                } catch (err) {
                    showFeedback(err.message, true);
                } finally {
                    eggBtn.disabled = false;
                    eggBtn.classList.remove("opacity-75");
                }
            });
            eggForm.appendChild(select);
            eggForm.appendChild(eggBtn);
            eggBox.appendChild(eggForm);
            drawerContent.appendChild(eggBox);
        }

        // Fichiers
        drawerContent.appendChild(sectionTitle("Fichiers"));
        const filesBox = h("div", "brutal-border brutal-shadow p-4 bg-surface");
        drawerContent.appendChild(filesBox);
        loadFiles(server.id, "/", filesBox);

        // Liens utiles
        const links = h("div", "flex flex-wrap gap-2 mt-6");
        const pageLink = h("a", "font-label-sm text-label-sm uppercase px-3 py-2 brutal-border bg-surface neo-shadow-sm neo-hover transition-all flex items-center gap-2", "Page complète");
        pageLink.href = "/servers/" + server.id;
        pageLink.appendChild(icon("open_in_new", "text-[18px]"));
        const filesLink = h("a", "font-label-sm text-label-sm uppercase px-3 py-2 brutal-border bg-surface neo-shadow-sm neo-hover transition-all flex items-center gap-2", "Gestionnaire de fichiers");
        filesLink.href = "/servers/" + server.id + "/files";
        filesLink.appendChild(icon("folder_open", "text-[18px]"));
        links.appendChild(pageLink);
        links.appendChild(filesLink);
        if (data.panelUrl) {
            const panelLink = h("a", "font-label-sm text-label-sm uppercase px-3 py-2 brutal-border bg-primary text-on-primary neo-shadow-sm neo-hover transition-all flex items-center gap-2", "Panel Pterodactyl");
            panelLink.href = data.panelUrl;
            panelLink.target = "_blank";
            panelLink.rel = "noopener";
            panelLink.appendChild(icon("open_in_new", "text-[18px]"));
            links.appendChild(panelLink);
        }
        drawerContent.appendChild(links);
    }

    // ---------- Navigateur de fichiers (dans le panneau) ----------

    function joinPath(dir, name) {
        return (dir === "/" ? "" : dir) + "/" + name;
    }

    function parentPath(dir) {
        if (dir === "/" || dir === "") return "/";
        const parts = dir.split("/").filter(Boolean);
        parts.pop();
        return parts.length === 0 ? "/" : "/" + parts.join("/");
    }

    async function loadFiles(serverId, dir, container) {
        clear(container);
        container.appendChild(h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant animate-pulse", "Chargement des fichiers..."));
        try {
            const data = await apiFetch("/api/servers/" + serverId + "/files?dir=" + encodeURIComponent(dir));
            clear(container);

            // Fil d'Ariane + bouton retour
            const nav = h("div", "flex items-center gap-2 mb-3");
            if (dir !== "/") {
                const up = h("button", "brutal-border bg-surface p-1 neo-shadow-sm neo-hover transition-all");
                up.type = "button";
                up.setAttribute("aria-label", "Dossier parent");
                up.appendChild(icon("arrow_upward", "block text-[18px]"));
                up.addEventListener("click", function () { loadFiles(serverId, parentPath(dir), container); });
                nav.appendChild(up);
            }
            nav.appendChild(h("span", "font-label-sm text-label-sm uppercase text-on-surface-variant truncate", dir));
            container.appendChild(nav);

            if (!data.files || data.files.length === 0) {
                container.appendChild(h("p", "font-body-md text-sm text-on-surface-variant", "Dossier vide."));
                return;
            }

            const list = h("ul", "divide-y divide-dashed divide-on-surface brutal-border bg-surface");
            data.files.forEach(function (file) {
                const li = h("li", "flex items-center justify-between gap-2 px-3 py-2");
                const left = h("span", "flex items-center gap-2 truncate");
                left.appendChild(icon(file.is_file ? "description" : "folder", "text-[18px] text-primary"));
                left.appendChild(h("span", "font-label-sm text-label-sm truncate", file.name));
                li.appendChild(left);

                if (file.is_file) {
                    const size = h("span", "font-label-sm text-label-sm text-on-surface-variant",
                        file.size != null ? (file.size / 1024).toFixed(1) + " Ko" : "");
                    li.appendChild(size);
                } else {
                    const openBtn = h("button", "brutal-border bg-surface p-1 neo-shadow-sm neo-hover transition-all");
                    openBtn.type = "button";
                    openBtn.setAttribute("aria-label", "Ouvrir " + file.name);
                    openBtn.appendChild(icon("chevron_right", "block text-[18px]"));
                    openBtn.addEventListener("click", function () { loadFiles(serverId, joinPath(dir, file.name), container); });
                    li.appendChild(openBtn);
                }
                list.appendChild(li);
            });
            container.appendChild(list);
        } catch (err) {
            clear(container);
            container.appendChild(errorBlock(err.message, function () { loadFiles(serverId, dir, container); }));
        }
    }

    // ---------- Onglet Factures ----------

    const invoicesContainer = document.querySelector('[data-tab-content="factures"]');

    function invoiceStatusBadge(status) {
        const map = {
            paid: ["Payée", "bg-secondary-container text-on-secondary-container"],
            cancelled: ["Annulée", "bg-surface-variant text-on-surface"],
        };
        const entry = map[status] || ["Impayée", "bg-error-container text-on-error-container"];
        return h("span", "inline-block border-border-width-thin border-on-surface px-2 py-1 font-label-sm text-label-sm uppercase " + entry[1], entry[0]);
    }

    async function loadInvoices() {
        clear(invoicesContainer);
        invoicesContainer.appendChild(loadingBlock("Chargement des factures..."));
        try {
            const data = await apiFetch("/api/invoices");
            clear(invoicesContainer);
            if (!data.invoices || data.invoices.length === 0) {
                invoicesContainer.appendChild(emptyBlock("Aucune facture", "Tu n'as pas encore de facture."));
                return;
            }
            const list = h("div", "space-y-3");
            data.invoices.forEach(function (inv) {
                const btn = h("button", "w-full text-left bg-surface brutal-border brutal-shadow p-4 neo-hover transition-all flex flex-col md:flex-row md:items-center justify-between gap-3");
                btn.type = "button";
                const left = h("div", "flex items-center gap-4");
                left.appendChild(icon("receipt_long", "text-[28px] text-primary"));
                const labelWrap = h("div");
                labelWrap.appendChild(h("p", "font-headline-md text-headline-md uppercase", inv.invoice_number));
                labelWrap.appendChild(h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant", "Émise le " + formatDate(inv.created_at) + " · Échéance " + formatDate(inv.due_date)));
                left.appendChild(labelWrap);
                btn.appendChild(left);
                const right = h("div", "flex items-center gap-3");
                right.appendChild(h("span", "font-headline-md text-headline-md", parseFloat(inv.amount).toFixed(2) + " " + inv.currency));
                right.appendChild(invoiceStatusBadge(inv.status));
                btn.appendChild(right);
                btn.addEventListener("click", function () { openInvoiceModal(inv); });
                list.appendChild(btn);
            });
            invoicesContainer.appendChild(list);
        } catch (err) {
            clear(invoicesContainer);
            invoicesContainer.appendChild(errorBlock(err.message, loadInvoices));
        }
    }

    function openInvoiceModal(inv) {
        openModal("Facture " + inv.invoice_number);

        const box = h("div", "space-y-2");
        box.appendChild(detailRow("Numéro", inv.invoice_number));
        box.appendChild(detailRow("Montant", parseFloat(inv.amount).toFixed(2) + " " + inv.currency));
        box.appendChild(detailRow("Émise le", formatDate(inv.created_at)));
        box.appendChild(detailRow("Échéance", formatDate(inv.due_date)));
        if (inv.paid_at) box.appendChild(detailRow("Payée le", formatDate(inv.paid_at)));
        if (inv.description) box.appendChild(detailRow("Description", inv.description));
        modalContent.appendChild(box);

        const statusWrap = h("div", "mt-4");
        statusWrap.appendChild(invoiceStatusBadge(inv.status));
        modalContent.appendChild(statusWrap);

        let items = inv.items;
        if (typeof items === "string") {
            try { items = JSON.parse(items); } catch (e) { items = []; }
        }
        if (Array.isArray(items) && items.length > 0) {
            modalContent.appendChild(sectionTitle("Détail"));
            const itemsList = h("div", "brutal-border bg-surface divide-y divide-dashed divide-on-surface");
            items.forEach(function (item) {
                const row = h("div", "flex justify-between px-3 py-2 font-label-sm text-label-sm uppercase");
                row.appendChild(h("span", null, item.name || item.description || "Élément"));
                row.appendChild(h("span", null, item.price != null ? parseFloat(item.price).toFixed(2) + " " + inv.currency : ""));
                itemsList.appendChild(row);
            });
            modalContent.appendChild(itemsList);
        }

        const actions = h("div", "flex flex-wrap gap-2 mt-6");
        const pdfLink = h("a", "font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-primary text-on-primary neo-shadow-sm neo-hover transition-all flex items-center gap-2", "Télécharger le PDF");
        pdfLink.href = "/invoices/" + inv.id + "/pdf";
        pdfLink.appendChild(icon("download", "text-[18px]"));
        const pageLink = h("a", "font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-surface neo-shadow-sm neo-hover transition-all flex items-center gap-2", "Page de la facture");
        pageLink.href = "/invoices/" + inv.id;
        pageLink.appendChild(icon("open_in_new", "text-[18px]"));
        actions.appendChild(pdfLink);
        actions.appendChild(pageLink);
        modalContent.appendChild(actions);
    }

    // ---------- Onglet Support ----------

    const ticketsContainer = document.querySelector('[data-tab-content="support"]');

    const TICKET_STATUS = {
        open: ["Ouvert", "bg-error-container text-on-error-container"],
        in_progress: ["En cours", "bg-secondary-container text-on-secondary-container"],
        resolved: ["Résolu", "bg-primary-fixed text-on-primary-fixed-variant"],
        closed: ["Fermé", "bg-surface-variant text-on-surface"],
    };

    function ticketStatusBadge(status) {
        const entry = TICKET_STATUS[status] || [status, "bg-surface-variant text-on-surface"];
        return h("span", "inline-block border-border-width-thin border-on-surface px-2 py-1 font-label-sm text-label-sm uppercase " + entry[1], entry[0]);
    }

    async function loadTickets() {
        clear(ticketsContainer);
        ticketsContainer.appendChild(loadingBlock("Chargement des tickets..."));
        try {
            const data = await apiFetch("/api/tickets");
            clear(ticketsContainer);

            const header = h("div", "flex justify-between items-center mb-4");
            header.appendChild(h("h3", "font-headline-md text-headline-md uppercase", "Mes tickets"));
            const newLink = h("a", "font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-primary text-on-primary neo-shadow-sm neo-hover transition-all flex items-center gap-2", "Nouveau ticket");
            newLink.href = "/support/new";
            newLink.appendChild(icon("add", "text-[18px]"));
            header.appendChild(newLink);
            ticketsContainer.appendChild(header);

            if (!data.tickets || data.tickets.length === 0) {
                ticketsContainer.appendChild(emptyBlock("Aucun ticket", "Tu n'as pas encore de ticket de support."));
                return;
            }

            const list = h("div", "space-y-3");
            data.tickets.forEach(function (ticket) {
                const btn = h("button", "w-full text-left bg-surface brutal-border brutal-shadow p-4 neo-hover transition-all flex flex-col md:flex-row md:items-center justify-between gap-3");
                btn.type = "button";
                const left = h("div", "flex items-center gap-4");
                left.appendChild(icon("support_agent", "text-[28px] text-primary"));
                const labelWrap = h("div");
                labelWrap.appendChild(h("p", "font-headline-md text-headline-md uppercase", "#" + ticket.id + " · " + ticket.subject));
                labelWrap.appendChild(h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant",
                    "Mis à jour le " + formatDate(ticket.updated_at) + " · " + ticket.message_count + " message(s)"));
                left.appendChild(labelWrap);
                btn.appendChild(left);
                btn.appendChild(ticketStatusBadge(ticket.status));
                btn.addEventListener("click", function () { openTicketModal(ticket.id); });
                list.appendChild(btn);
            });
            ticketsContainer.appendChild(list);
        } catch (err) {
            clear(ticketsContainer);
            ticketsContainer.appendChild(errorBlock(err.message, loadTickets));
        }
    }

    async function openTicketModal(ticketId) {
        openModal("Ticket #" + ticketId);
        modalContent.appendChild(loadingBlock("Chargement de la conversation..."));
        try {
            const data = await apiFetch("/api/tickets/" + ticketId);
            renderTicketModal(data);
        } catch (err) {
            clear(modalContent);
            modalContent.appendChild(errorBlock(err.message, function () { openTicketModal(ticketId); }));
        }
    }

    function renderTicketModal(data) {
        const ticket = data.ticket;
        modalTitle.textContent = "#" + ticket.id + " · " + ticket.subject;
        clear(modalContent);

        const meta = h("div", "flex flex-wrap items-center gap-3 mb-4");
        meta.appendChild(ticketStatusBadge(ticket.status));
        meta.appendChild(h("span", "font-label-sm text-label-sm uppercase text-on-surface-variant", "Priorité : " + ticket.priority));
        modalContent.appendChild(meta);

        const conversation = h("div", "space-y-3 mb-4");
        (data.messages || []).forEach(function (msg) {
            const isStaff = msg.user_role === "admin" || msg.user_role === "staff";
            const bubble = h("div", "brutal-border p-3 " + (isStaff ? "bg-primary-fixed" : "bg-surface-container"));
            const metaLine = h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant mb-1",
                (msg.user_name || "?") + (isStaff ? " (équipe)" : "") + " · " + formatDate(msg.created_at));
            bubble.appendChild(metaLine);
            bubble.appendChild(h("p", "font-body-md text-body-md whitespace-pre-wrap", msg.message));
            conversation.appendChild(bubble);
        });
        modalContent.appendChild(conversation);

        if (ticket.status === "closed") {
            modalContent.appendChild(h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant", "Ce ticket est fermé."));
            return;
        }

        // Formulaire de réponse
        const form = h("form", "flex flex-col gap-2");
        const textarea = h("textarea", "brutal-border bg-surface p-3 font-body-md text-body-md w-full");
        textarea.name = "message";
        textarea.rows = 3;
        textarea.required = true;
        textarea.placeholder = "Ta réponse...";
        const submit = h("button", "self-end font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-primary text-on-primary neo-shadow-sm neo-hover transition-all flex items-center gap-2", "Envoyer");
        submit.type = "submit";
        submit.appendChild(icon("send", "text-[18px]"));
        form.appendChild(textarea);
        form.appendChild(submit);
        form.addEventListener("submit", async function (event) {
            event.preventDefault();
            submit.disabled = true;
            submit.classList.add("opacity-75");
            try {
                await apiPost("/api/tickets/" + ticket.id + "/messages", { message: textarea.value });
                openTicketModal(ticket.id); // recharge la conversation
                loaded.support = true;
                loadTickets(); // met à jour le compteur/statut en arrière-plan
            } catch (err) {
                window.alert(err.message);
            } finally {
                submit.disabled = false;
                submit.classList.remove("opacity-75");
            }
        });
        modalContent.appendChild(form);
    }

    // ---------- Onglet Profil ----------

    const profileContainer = document.querySelector('[data-tab-content="profil"]');

    const PROFILE_FIELDS = [
        { name: "phone", label: "Téléphone", required: true },
        { name: "address", label: "Adresse", required: true },
        { name: "city", label: "Ville", required: true },
        { name: "postal_code", label: "Code postal", required: true },
        { name: "country", label: "Pays", required: true },
        { name: "company", label: "Société (optionnel)", required: false },
        { name: "vat_number", label: "N° TVA (optionnel)", required: false },
    ];

    async function loadProfile() {
        clear(profileContainer);
        profileContainer.appendChild(loadingBlock("Chargement du profil..."));
        try {
            const data = await apiFetch("/api/profile");
            renderProfileForm(data.account);
        } catch (err) {
            clear(profileContainer);
            profileContainer.appendChild(errorBlock(err.message, loadProfile));
        }
    }

    function renderProfileForm(account) {
        clear(profileContainer);

        const box = h("div", "bg-surface brutal-border brutal-shadow p-6 max-w-2xl");
        box.appendChild(h("h3", "font-headline-md text-headline-md uppercase mb-1", "Mon profil"));
        box.appendChild(h("p", "font-body-md text-sm text-on-surface-variant mb-6", account.email + " · ces informations sont utilisées pour la facturation."));

        const feedback = h("div", "hidden mb-4 p-3 brutal-border font-label-sm text-label-sm uppercase");
        box.appendChild(feedback);

        const form = h("form", "grid grid-cols-1 md:grid-cols-2 gap-4");
        PROFILE_FIELDS.forEach(function (field) {
            const wrap = h("div", field.name === "address" ? "md:col-span-2" : "");
            wrap.appendChild(h("label", "block font-label-sm text-label-sm uppercase text-on-surface-variant mb-1", field.label));
            const input = h("input", "w-full brutal-border bg-surface px-3 py-2 font-body-md text-body-md");
            input.type = "text";
            input.name = field.name;
            input.value = account[field.name] || "";
            if (field.required) input.required = true;
            wrap.appendChild(input);
            form.appendChild(wrap);
        });

        const submitWrap = h("div", "md:col-span-2 flex flex-wrap items-center gap-4 mt-2");
        const submit = h("button", "font-label-sm text-label-sm uppercase px-6 py-3 brutal-border bg-primary text-on-primary neo-shadow-sm neo-hover transition-all", "Enregistrer");
        submit.type = "submit";
        submitWrap.appendChild(submit);
        const fullPage = h("a", "font-label-sm text-label-sm uppercase text-on-surface-variant underline", "Email et mot de passe");
        fullPage.href = "/profile";
        submitWrap.appendChild(fullPage);
        form.appendChild(submitWrap);

        form.addEventListener("submit", async function (event) {
            event.preventDefault();
            submit.disabled = true;
            submit.classList.add("opacity-75");
            const body = {};
            PROFILE_FIELDS.forEach(function (field) {
                body[field.name] = form.elements[field.name].value;
            });
            try {
                const result = await apiPost("/profile", body);
                feedback.textContent = result.message || "Profil mis à jour.";
                feedback.classList.remove("hidden", "bg-error-container", "text-on-error-container");
                feedback.classList.add("bg-secondary-container", "text-on-secondary-container");
            } catch (err) {
                feedback.textContent = err.message;
                feedback.classList.remove("hidden", "bg-secondary-container", "text-on-secondary-container");
                feedback.classList.add("bg-error-container", "text-on-error-container");
            } finally {
                submit.disabled = false;
                submit.classList.remove("opacity-75");
            }
        });

        box.appendChild(form);
        profileContainer.appendChild(box);
    }
    } catch (err) {
        console.error("Dashboard JS error:", err);
    }
})();
