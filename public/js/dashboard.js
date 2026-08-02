// PinCloud - Dashboard client : onglets AJAX, panneau serveur, modals
// Fallback no-JS : les onglets et cartes sont de vrais liens, ce script ne fait
// qu'intercepter les clics quand il est chargé.

(function () {
    "use strict";

    try {
    const csrfToken = (document.querySelector('meta[name="csrf-token"]') || {}).content || "";

    // ---------- Traduction ----------
    // Cette interface est construite ici, en JavaScript : ses textes ne passent
    // donc pas par le t() du serveur. La page dépose leurs traductions dans un
    // bloc JSON (#dashboard-i18n) que l'on lit une fois. Clé absente ou bloc
    // manquant : on renvoie le texte français d'origine, comme le fait t()
    // côté serveur.
    const I18N = (function () {
        const el = document.getElementById("dashboard-i18n");
        if (!el) return {};
        try { return JSON.parse(el.textContent) || {}; }
        catch (e) { return {}; }
    })();
    function t(text) {
        return Object.prototype.hasOwnProperty.call(I18N, text) ? I18N[text] : text;
    }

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
            throw new Error((data && data.error) || t("Erreur ") + response.status);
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
        box.appendChild(h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant animate-pulse", text || t("Chargement...")));
        return box;
    }

    function errorBlock(message, retryFn) {
        const box = h("div", "bg-error-container text-on-error-container brutal-border brutal-shadow p-6 text-center");
        box.appendChild(h("p", "font-body-md text-body-md mb-4", message));
        if (retryFn) {
            const btn = h("button", "font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-surface text-on-surface neo-shadow-sm neo-hover transition-all", t("Réessayer"));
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

    // Partagés par l'onglet Factures : définis ici depuis la suppression du
    // panneau latéral, où ils vivaient auparavant.
    function detailRow(label, value) {
        const row = h("div", "flex justify-between border-b border-dashed border-on-surface pb-1 font-label-sm text-label-sm uppercase");
        row.appendChild(h("span", "text-on-surface-variant", label));
        row.appendChild(h("span", null, value || "—"));
        return row;
    }

    function sectionTitle(text) {
        return h("h4", "font-headline-md text-headline-md uppercase mb-3 mt-6", text);
    }


    // ---------- Onglet Factures ----------

    const invoicesContainer = document.querySelector('[data-tab-content="factures"]');

    function invoiceStatusBadge(status) {
        const map = {
            paid: [t("Payée"), "bg-secondary-container text-on-secondary-container"],
            cancelled: [t("Annulée"), "bg-surface-variant text-on-surface"],
        };
        const entry = map[status] || [t("Impayée"), "bg-error-container text-on-error-container"];
        return h("span", "inline-block border-border-width-thin border-on-surface px-2 py-1 font-label-sm text-label-sm uppercase " + entry[1], entry[0]);
    }

    async function loadInvoices() {
        clear(invoicesContainer);
        invoicesContainer.appendChild(loadingBlock(t("Chargement des factures...")));
        try {
            const data = await apiFetch("/api/invoices");
            clear(invoicesContainer);
            if (!data.invoices || data.invoices.length === 0) {
                invoicesContainer.appendChild(emptyBlock(t("Aucune facture"), t("Tu n'as pas encore de facture.")));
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
                labelWrap.appendChild(h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant", t("Émise le ") + formatDate(inv.created_at) + t(" · Échéance ") + formatDate(inv.due_date)));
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
        openModal(t("Facture ") + inv.invoice_number);

        const box = h("div", "space-y-2");
        box.appendChild(detailRow(t("Numéro"), inv.invoice_number));
        box.appendChild(detailRow(t("Montant"), parseFloat(inv.amount).toFixed(2) + " " + inv.currency));
        box.appendChild(detailRow(t("Émise le"), formatDate(inv.created_at)));
        box.appendChild(detailRow(t("Échéance"), formatDate(inv.due_date)));
        if (inv.paid_at) box.appendChild(detailRow(t("Payée le"), formatDate(inv.paid_at)));
        if (inv.description) box.appendChild(detailRow(t("Description"), inv.description));
        modalContent.appendChild(box);

        const statusWrap = h("div", "mt-4");
        statusWrap.appendChild(invoiceStatusBadge(inv.status));
        modalContent.appendChild(statusWrap);

        let items = inv.items;
        if (typeof items === "string") {
            try { items = JSON.parse(items); } catch (e) { items = []; }
        }
        if (Array.isArray(items) && items.length > 0) {
            modalContent.appendChild(sectionTitle(t("Détail")));
            const itemsList = h("div", "brutal-border bg-surface divide-y divide-dashed divide-on-surface");
            items.forEach(function (item) {
                const row = h("div", "flex justify-between px-3 py-2 font-label-sm text-label-sm uppercase");
                row.appendChild(h("span", null, item.name || item.description || t("Élément")));
                row.appendChild(h("span", null, item.price != null ? parseFloat(item.price).toFixed(2) + " " + inv.currency : ""));
                itemsList.appendChild(row);
            });
            modalContent.appendChild(itemsList);
        }

        const actions = h("div", "flex flex-wrap gap-2 mt-6");
        const pdfLink = h("a", "font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-primary text-on-primary neo-shadow-sm neo-hover transition-all flex items-center gap-2", t("Télécharger le PDF"));
        pdfLink.href = "/invoices/" + inv.id + "/pdf";
        pdfLink.appendChild(icon("download", "text-[18px]"));
        const pageLink = h("a", "font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-surface neo-shadow-sm neo-hover transition-all flex items-center gap-2", t("Page de la facture"));
        pageLink.href = "/invoices/" + inv.id;
        pageLink.appendChild(icon("open_in_new", "text-[18px]"));
        actions.appendChild(pdfLink);
        actions.appendChild(pageLink);
        modalContent.appendChild(actions);
    }

    // ---------- Onglet Support ----------

    const ticketsContainer = document.querySelector('[data-tab-content="support"]');

    const TICKET_STATUS = {
        open: [t("Ouvert"), "bg-error-container text-on-error-container"],
        in_progress: [t("En cours"), "bg-secondary-container text-on-secondary-container"],
        resolved: [t("Résolu"), "bg-primary-fixed text-on-primary-fixed-variant"],
        closed: [t("Fermé"), "bg-surface-variant text-on-surface"],
    };

    function ticketStatusBadge(status) {
        const entry = TICKET_STATUS[status] || [status, "bg-surface-variant text-on-surface"];
        return h("span", "inline-block border-border-width-thin border-on-surface px-2 py-1 font-label-sm text-label-sm uppercase " + entry[1], entry[0]);
    }

    async function loadTickets() {
        clear(ticketsContainer);
        ticketsContainer.appendChild(loadingBlock(t("Chargement des tickets...")));
        try {
            const data = await apiFetch("/api/tickets");
            clear(ticketsContainer);

            const header = h("div", "flex justify-between items-center mb-4");
            header.appendChild(h("h3", "font-headline-md text-headline-md uppercase", t("Mes tickets")));
            const newLink = h("a", "font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-primary text-on-primary neo-shadow-sm neo-hover transition-all flex items-center gap-2", t("Nouveau ticket"));
            newLink.href = "/support/new";
            newLink.appendChild(icon("add", "text-[18px]"));
            header.appendChild(newLink);
            ticketsContainer.appendChild(header);

            if (!data.tickets || data.tickets.length === 0) {
                ticketsContainer.appendChild(emptyBlock(t("Aucun ticket"), t("Tu n'as pas encore de ticket de support.")));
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
                    t("Mis à jour le ") + formatDate(ticket.updated_at) + " · " + ticket.message_count + t(" message(s)")));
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
        openModal(t("Ticket #") + ticketId);
        modalContent.appendChild(loadingBlock(t("Chargement de la conversation...")));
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
        meta.appendChild(h("span", "font-label-sm text-label-sm uppercase text-on-surface-variant", t("Priorité : ") + ticket.priority));
        modalContent.appendChild(meta);

        const conversation = h("div", "space-y-3 mb-4");
        (data.messages || []).forEach(function (msg) {
            const isStaff = msg.user_role === "admin" || msg.user_role === "staff";
            const bubble = h("div", "brutal-border p-3 " + (isStaff ? "bg-primary-fixed" : "bg-surface-container"));
            const metaLine = h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant mb-1",
                (msg.user_name || "?") + (isStaff ? t(" (équipe)") : "") + " · " + formatDate(msg.created_at));
            bubble.appendChild(metaLine);
            bubble.appendChild(h("p", "font-body-md text-body-md whitespace-pre-wrap", msg.message));
            conversation.appendChild(bubble);
        });
        modalContent.appendChild(conversation);

        if (ticket.status === "closed") {
            modalContent.appendChild(h("p", "font-label-sm text-label-sm uppercase text-on-surface-variant", t("Ce ticket est fermé.")));
            return;
        }

        // Formulaire de réponse
        const form = h("form", "flex flex-col gap-2");
        const textarea = h("textarea", "brutal-border bg-surface p-3 font-body-md text-body-md w-full");
        textarea.name = "message";
        textarea.rows = 3;
        textarea.required = true;
        textarea.placeholder = t("Ta réponse...");
        const submit = h("button", "self-end font-label-sm text-label-sm uppercase px-4 py-2 brutal-border bg-primary text-on-primary neo-shadow-sm neo-hover transition-all flex items-center gap-2", t("Envoyer"));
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
        { name: "phone", label: t("Téléphone"), required: true },
        { name: "address", label: t("Adresse"), required: true },
        { name: "city", label: t("Ville"), required: true },
        { name: "postal_code", label: t("Code postal"), required: true },
        { name: "country", label: t("Pays"), required: true },
        { name: "company", label: t("Société (optionnel)"), required: false },
        { name: "vat_number", label: t("N° TVA (optionnel)"), required: false },
    ];

    async function loadProfile() {
        clear(profileContainer);
        profileContainer.appendChild(loadingBlock(t("Chargement du profil...")));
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
        box.appendChild(h("h3", "font-headline-md text-headline-md uppercase mb-1", t("Mon profil")));
        box.appendChild(h("p", "font-body-md text-sm text-on-surface-variant mb-6", account.email + t(" · ces informations sont utilisées pour la facturation.")));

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
        const submit = h("button", "font-label-sm text-label-sm uppercase px-6 py-3 brutal-border bg-primary text-on-primary neo-shadow-sm neo-hover transition-all", t("Enregistrer"));
        submit.type = "submit";
        submitWrap.appendChild(submit);
        const fullPage = h("a", "font-label-sm text-label-sm uppercase text-on-surface-variant underline", t("Email et mot de passe"));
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
                feedback.textContent = result.message || t("Profil mis à jour.");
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
