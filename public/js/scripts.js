// PinCloud - Common Frontend Scripts

(function () {
    "use strict";

    // Devise d'affichage (fournie par le serveur via <meta name="pincloud-currency">)
    // Libellés traduits construits côté navigateur : la page dépose leurs
    // traductions dans #app-i18n. Clé absente : on renvoie le français source,
    // comme le t() du serveur.
    const APP_I18N = (function () {
        const el = document.getElementById("app-i18n");
        if (!el) return {};
        try { return JSON.parse(el.textContent) || {}; }
        catch (e) { return {}; }
    })();
    function t(text) {
        return Object.prototype.hasOwnProperty.call(APP_I18N, text) ? APP_I18N[text] : text;
    }

    const currencyMeta = document.querySelector('meta[name="pincloud-currency"]');
    const CURRENCY = (currencyMeta && currencyMeta.content) || "EUR";

    // Libellés traduits du récapitulatif : posés par la page (balises meta), pour
    // que le texte régénéré ici suive la langue choisie. Repli sur le français,
    // qui reste la langue par défaut du site.
    function i18nMeta(name, fallback) {
        const el = document.querySelector('meta[name="pincloud-i18n-' + name + '"]');
        return (el && el.content) || fallback;
    }
    const L = {
        perMonth: i18nMeta("per-month", "/mois"),
        noExtra: i18nMeta("no-extra", "Aucun extra sélectionné"),
        ram: i18nMeta("ram", "Go RAM"),
        storage: i18nMeta("storage", "Go stockage"),
        month: i18nMeta("month", "1 mois"),
    };

    // Code promo validé côté serveur ({ code, discount_type, discount_value }).
    // Purement indicatif : buildDeploymentInvoice revalide et recalcule tout au
    // moment du paiement.
    // Déclaré ici, en tête : updateSummary() le lit et est appelée dès
    // l'initialisation (applyPlanStyles), donc avant la section « code promo ».
    // Un `let` déclaré plus bas serait en zone morte temporelle à cet instant et
    // ferait échouer tout le script.
    let appliedPromo = null;

    // Mobile menu toggle
    const menuBtn = document.getElementById("mobile-menu-btn");
    const mobileMenu = document.getElementById("mobile-menu");
    const menuIcon = document.getElementById("menu-icon");

    if (menuBtn && mobileMenu) {
        mobileMenu.classList.add("hidden-menu");

        function setMenuOpen(open) {
            mobileMenu.classList.toggle("open-menu", open);
            mobileMenu.classList.toggle("hidden-menu", !open);
            if (menuIcon) menuIcon.textContent = open ? "close" : "menu";
            // Annonce l'état aux lecteurs d'écran et libelle l'action à venir.
            menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
            menuBtn.setAttribute("aria-label", open ? t("Fermer le menu") : t("Ouvrir le menu"));
        }

        menuBtn.addEventListener("click", function () {
            setMenuOpen(!mobileMenu.classList.contains("open-menu"));
        });

        // Échap ferme le menu et rend le focus au bouton.
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && mobileMenu.classList.contains("open-menu")) {
                setMenuOpen(false);
                menuBtn.focus();
            }
        });
    }

    // Fermeture des messages flash. Le message reste tant qu'il n'est pas fermé :
    // une disparition automatique ferait rater l'information à qui lit lentement
    // ou utilise un lecteur d'écran.
    document.addEventListener("click", function (e) {
        const close = e.target.closest ? e.target.closest(".js-flash-close") : null;
        if (!close) return;
        const flash = close.closest(".js-flash");
        if (flash) flash.remove();
    });

    // Libellé d'unité d'un slider d'option (RAM/stockage en Go)
    function optionUnitLabel(type, v) {
        switch (type) {
            case "ram": return L.ram;
            case "storage": return L.storage;
            case "cpu": return "% CPU";
            case "backup": return v > 1 ? t("backups") : t("backup");
            default: return v > 1 ? t("unités") : t("unité");
        }
    }

    // Met à jour la valeur et le prix affichés d'un slider d'option
    function updateSliderDisplay(slider) {
        const value = parseInt(slider.value, 10) || 0;
        const pricePerUnit = parseFloat(slider.dataset.pricePerUnit || "0");
        const price = Math.round(value * pricePerUnit * 100) / 100;
        const valueEl = document.getElementById("option-value-" + slider.dataset.optionId);
        const priceEl = document.getElementById("option-price-" + slider.dataset.optionId);
        if (valueEl) valueEl.textContent = "+" + value + " " + optionUnitLabel(slider.dataset.resourceType, value);
        if (priceEl) priceEl.textContent = price.toFixed(2) + " " + CURRENCY + L.perMonth;
    }

    // Plan selection on config page
    const planRadios = document.querySelectorAll("input[name='offer_slug']");

    function updateLocationOptions() {
        const selectedPlan = document.querySelector("[data-plan] input[name='offer_slug']:checked");
        if (!selectedPlan) return;

        const offerSlug = selectedPlan.closest("[data-plan]").dataset.offerSlug;
        const allOptions = document.querySelectorAll(".location-option");
        let firstVisibleInput = null;

        allOptions.forEach(function (option) {
            const input = option.querySelector("input[name='location_id']");
            if (option.dataset.offerSlug === offerSlug) {
                option.classList.remove("hidden");
                if (!firstVisibleInput) {
                    firstVisibleInput = input;
                }
            } else {
                option.classList.add("hidden");
                if (input) input.checked = false;
            }
        });

        if (firstVisibleInput) {
            const alreadyChecked = document.querySelector(".location-option:not(.hidden) input[name='location_id']:checked");
            if (!alreadyChecked) {
                firstVisibleInput.checked = true;
            }
        }

        // Options supplémentaires (sliders) : n'afficher que celles de la
        // catégorie de l'offre sélectionnée ; les sliders masqués sont remis
        // à leur minimum.
        const categoryId = selectedPlan.closest("[data-plan]").dataset.categoryId;
        document.querySelectorAll(".offer-option").forEach(function (option) {
            const slider = option.querySelector("[data-extra-slider]");
            if (option.dataset.categoryId === categoryId) {
                option.classList.remove("hidden");
            } else {
                option.classList.add("hidden");
                if (slider) {
                    slider.value = slider.min;
                    updateSliderDisplay(slider);
                }
            }
        });
    }

    function applyPlanStyles() {
        document.querySelectorAll("[data-plan]").forEach(function (plan) {
            const radio = plan.querySelector("input[name='offer_slug']");
            const isSelected = radio && radio.checked;

            if (isSelected) {
                plan.className =
                    "relative block bg-primary border-border-width-thick border-on-surface p-5 md:p-6 neo-shadow-lg neo-hover-lg cursor-pointer text-on-primary transform md:-translate-y-2 transition-all selected-plan";
                plan.querySelectorAll(".plan-price-suffix, .plan-category").forEach(function (el) {
                    el.classList.remove("text-on-surface-variant");
                    el.classList.add("text-on-primary-container");
                });
                plan.querySelectorAll(".plan-check").forEach(function (el) {
                    el.classList.remove("text-primary");
                    el.classList.add("text-secondary-container");
                });
            } else {
                plan.className =
                    "relative block bg-surface border-border-width-thin border-on-surface p-5 md:p-6 neo-shadow neo-hover cursor-pointer group transition-all";
                plan.querySelectorAll(".plan-price-suffix, .plan-category").forEach(function (el) {
                    el.classList.remove("text-on-primary-container");
                    el.classList.add("text-on-surface-variant");
                });
                plan.querySelectorAll(".plan-check").forEach(function (el) {
                    el.classList.remove("text-secondary-container");
                    el.classList.add("text-primary");
                });
            }
        });
        updateLocationOptions();
        updateSummary();
    }

    if (planRadios.length > 0) {
        planRadios.forEach(function (radio) {
            radio.addEventListener("change", applyPlanStyles);
        });
        applyPlanStyles();
    }

    // Extras update summary on config page
    const extras = document.querySelectorAll("[data-extra]");
    if (extras.length > 0) {
        extras.forEach(function (extra) {
            extra.addEventListener("change", updateSummary);
        });
        updateSummary();
    }

    // Sliders d'options : valeur et prix mis à jour en temps réel
    const optionSliders = document.querySelectorAll("[data-extra-slider]");
    if (optionSliders.length > 0) {
        optionSliders.forEach(function (slider) {
            slider.addEventListener("input", function () {
                updateSliderDisplay(slider);
                updateSummary();
            });
            updateSliderDisplay(slider);
        });
    }

    function updateSummary() {
        const plan = document.querySelector(".selected-plan");
        if (!plan) return;

        const planPrice = parseFloat(plan.dataset.price || "0");
        const planName = plan.dataset.name || "";
        const planSpecs = plan.dataset.specs || "";

        let extrasTotal = 0;
        const extrasList = [];
        document.querySelectorAll("[data-extra]:checked").forEach(function (el) {
            const price = parseFloat(el.dataset.price || "0");
            const name = el.dataset.name || "";
            extrasTotal += price;
            extrasList.push(name + " (" + (price > 0 ? "+" : "") + price.toFixed(2) + " " + CURRENCY + ")");
        });

        // Sliders d'options visibles : prix = valeur × prix par unité
        document.querySelectorAll("[data-extra-slider]").forEach(function (el) {
            const wrapper = el.closest(".offer-option");
            if (wrapper && wrapper.classList.contains("hidden")) return;
            const value = parseInt(el.value, 10) || 0;
            if (value <= 0) return;
            const price = Math.round(value * parseFloat(el.dataset.pricePerUnit || "0") * 100) / 100;
            if (price <= 0) return;
            const name = el.dataset.name || "";
            extrasTotal += price;
            extrasList.push(
                name + " +" + value + " " + optionUnitLabel(el.dataset.resourceType, value) +
                " (+" + price.toFixed(2) + " " + CURRENCY + ")"
            );
        });

        const locationEl = document.querySelector("input[name='location_id']:checked");
        const locationName = locationEl ? locationEl.dataset.label : "—";

        const durationEl = document.querySelector("input[name='months']:checked");
        const months = durationEl ? parseInt(durationEl.dataset.months || "1", 10) : 1;
        const discountPercent = durationEl ? parseFloat(durationEl.dataset.discount || "0") : 0;
        const durationName = durationEl ? durationEl.dataset.name : L.month;

        const monthlyTotal = planPrice + extrasTotal;
        const gross = monthlyTotal * months;
        const discountAmount = Math.round(gross * discountPercent) / 100;
        let total = Math.round((gross - discountAmount) * 100) / 100;

        // Même règle que buildDeploymentInvoice côté serveur : la remise promo
        // s'applique après la remise durée et est plafonnée au total restant.
        let promoDiscount = 0;
        if (appliedPromo) {
            promoDiscount = appliedPromo.discount_type === "percent"
                ? (total * appliedPromo.discount_value) / 100
                : appliedPromo.discount_value;
            promoDiscount = Math.min(Math.round(promoDiscount * 100) / 100, total);
            total = Math.round((total - promoDiscount) * 100) / 100;
        }

        const summaryPlanName = document.getElementById("summary-plan-name");
        const summaryPlanSpecs = document.getElementById("summary-plan-specs");
        const summaryPlanPrice = document.getElementById("summary-plan-price");
        const summaryLocation = document.getElementById("summary-location");
        const summaryExtras = document.getElementById("summary-extras");
        const summaryExtrasPrice = document.getElementById("summary-extras-price");
        const summaryDuration = document.getElementById("summary-duration");
        const summaryDiscountRow = document.getElementById("summary-discount-row");
        const summaryDiscount = document.getElementById("summary-discount");
        const summaryTotal = document.getElementById("summary-total");

        if (summaryPlanName) summaryPlanName.textContent = planName;
        if (summaryPlanSpecs) summaryPlanSpecs.textContent = planSpecs;
        if (summaryPlanPrice) summaryPlanPrice.textContent = planPrice.toFixed(2) + " " + CURRENCY + L.perMonth;

        // Features de l'offre
        const summaryPlanFeatures = document.getElementById("summary-plan-features");
        if (summaryPlanFeatures) {
            const features = (plan.dataset.features || "").split("|").filter(Boolean);
            summaryPlanFeatures.textContent = "";
            if (features.length > 0) {
                // Construction par nœuds DOM : le libellé d'une feature vient de
                // la base (éditable en admin) et ne doit jamais être interprété
                // comme du HTML.
                const heading = document.createElement("div");
                heading.className = "font-label-sm text-label-sm uppercase text-on-surface-variant mb-2";
                heading.textContent = "Inclus dans l'offre :";
                summaryPlanFeatures.appendChild(heading);

                const ul = document.createElement("ul");
                ul.className = "space-y-1";
                features.forEach(function (f) {
                    const li = document.createElement("li");
                    li.className = "flex items-center gap-2 font-body-md text-body-md";
                    const check = document.createElement("span");
                    check.className = "material-symbols-outlined text-primary text-[16px]";
                    check.textContent = "check_circle";
                    li.appendChild(check);
                    li.appendChild(document.createTextNode(f));
                    ul.appendChild(li);
                });
                summaryPlanFeatures.appendChild(ul);
                summaryPlanFeatures.classList.remove("hidden");
            } else {
                summaryPlanFeatures.classList.add("hidden");
            }
        }
        if (summaryLocation) summaryLocation.textContent = locationName;
        if (summaryExtras)
            summaryExtras.textContent =
                extrasList.length > 0 ? extrasList.join(", ") : L.noExtra;
        if (summaryExtrasPrice) summaryExtrasPrice.textContent = extrasTotal.toFixed(2) + " " + CURRENCY + L.perMonth;
        if (summaryDuration) summaryDuration.textContent = durationName;
        if (summaryDiscountRow) {
            if (discountAmount > 0) {
                summaryDiscountRow.classList.remove("hidden");
                summaryDiscountRow.classList.add("flex");
            } else {
                summaryDiscountRow.classList.add("hidden");
                summaryDiscountRow.classList.remove("flex");
            }
        }
        if (summaryDiscount) summaryDiscount.textContent = "-" + discountAmount.toFixed(2) + " " + CURRENCY;

        const summaryPromoRow = document.getElementById("summary-promo-row");
        const summaryPromoCode = document.getElementById("summary-promo-code");
        const summaryPromoDiscount = document.getElementById("summary-promo-discount");
        if (summaryPromoRow) {
            if (appliedPromo && promoDiscount > 0) {
                summaryPromoRow.classList.remove("hidden");
                summaryPromoRow.classList.add("flex");
            } else {
                summaryPromoRow.classList.add("hidden");
                summaryPromoRow.classList.remove("flex");
            }
        }
        // textContent : le libellé du code vient de la base, jamais interprété comme du HTML.
        if (summaryPromoCode) summaryPromoCode.textContent = appliedPromo ? "(" + appliedPromo.code + ")" : "";
        if (summaryPromoDiscount) summaryPromoDiscount.textContent = "-" + promoDiscount.toFixed(2) + " " + CURRENCY;

        if (summaryTotal) summaryTotal.textContent = total.toFixed(2) + " " + CURRENCY;
    }

    // ---------------------- VALIDATION DU CODE PROMO ----------------------
    const promoInput = document.getElementById("promo-code");
    const promoBtn = document.getElementById("promo-apply");
    const promoStatus = document.getElementById("promo-status");

    function showPromoStatus(message, ok) {
        if (!promoStatus) return;
        promoStatus.textContent = message;
        promoStatus.classList.remove("text-secondary", "text-error");
        if (!message) {
            promoStatus.classList.add("hidden");
            return;
        }
        promoStatus.classList.remove("hidden");
        promoStatus.classList.add(ok ? "text-secondary" : "text-error");
    }

    function selectedOfferSlug() {
        const radio = document.querySelector("input[name='offer_slug']:checked");
        return radio ? radio.value : "";
    }

    function validatePromo(silent) {
        if (!promoInput) return;
        const code = promoInput.value.trim();

        if (!code) {
            appliedPromo = null;
            showPromoStatus("", true);
            updateSummary();
            return;
        }

        const csrfEl = document.querySelector("input[name='_csrf']");
        if (promoBtn) {
            promoBtn.disabled = true;
            promoBtn.textContent = "…";
        }

        fetch("/promo/validate", {
            method: "POST",
            headers: {
                "content-type": "application/json",
                // Accept JSON : le middleware CSRF répond alors en JSON plutôt
                // qu'avec une page d'erreur HTML.
                accept: "application/json",
                "x-csrf-token": csrfEl ? csrfEl.value : "",
            },
            body: JSON.stringify({ code: code, offer_slug: selectedOfferSlug() }),
        })
            .then(function (res) { return res.json(); })
            .then(function (data) {
                if (data && data.valid) {
                    appliedPromo = data;
                    showPromoStatus(t("Code « ") + data.code + t(" » appliqué."), true);
                } else {
                    appliedPromo = null;
                    showPromoStatus(
                        silent
                            ? t("Le code promo n'est pas applicable à cette offre.")
                            : (data && data.message) || t("Code promo invalide."),
                        false
                    );
                }
            })
            .catch(function () {
                appliedPromo = null;
                showPromoStatus(t("Vérification impossible. Réessaie."), false);
            })
            .then(function () {
                if (promoBtn) {
                    promoBtn.disabled = false;
                    promoBtn.textContent = "Valider";
                }
                updateSummary();
            });
    }

    if (promoBtn) {
        promoBtn.addEventListener("click", function () { validatePromo(false); });
    }
    if (promoInput) {
        // Entrée dans le champ promo : on valide le code au lieu de soumettre le
        // formulaire, qui déclencherait un déploiement.
        promoInput.addEventListener("keydown", function (e) {
            if (e.key === "Enter") {
                e.preventDefault();
                validatePromo(false);
            }
        });
        // Le code saisi ne correspond plus à celui appliqué : on retire la remise
        // pour ne pas afficher un total qui ne sera pas celui facturé.
        promoInput.addEventListener("input", function () {
            if (appliedPromo && promoInput.value.trim().toUpperCase() !== appliedPromo.code.toUpperCase()) {
                appliedPromo = null;
                showPromoStatus("", true);
                updateSummary();
            }
        });
    }

    // Changer d'offre peut rendre le code inapplicable (applicable_offer_slug) :
    // on revalide silencieusement plutôt que de laisser une remise erronée.
    document.querySelectorAll("input[name='offer_slug']").forEach(function (radio) {
        radio.addEventListener("change", function () {
            if (appliedPromo) validatePromo(true);
        });
    });

    const locationInputs = document.querySelectorAll("input[name='location_id']");
    locationInputs.forEach(function (input) {
        input.addEventListener("change", updateSummary);
    });

    const durationInputs = document.querySelectorAll("input[name='months']");
    durationInputs.forEach(function (input) {
        input.addEventListener("change", updateSummary);
    });

    // Deploy button visual feedback
    const deployForm = document.getElementById("deploy-form");
    const deployBtn = document.getElementById("deploy-btn");
    if (deployForm && deployBtn) {
        deployForm.addEventListener("submit", function () {
            deployBtn.innerHTML =
                '<span class="material-symbols-outlined animate-spin">refresh</span> Déploiement...';
            deployBtn.disabled = true;
            deployBtn.classList.add("opacity-75");
        });
    }

    // ---------------------- CONFIRMATION ----------------------
    // Remplace les confirm() natifs : le dialogue système est hors charte,
    // tronque les messages longs sur mobile et ne dit pas de quel site il vient.
    // Les formulaires portent maintenant data-confirm="..." au lieu d'un
    // onsubmit inline, ce qui permet aussi de passer scriptSrcAttr à 'none'.
    let dialog = null;
    let pending = null;

    function buildDialog() {
        if (dialog) return dialog;

        const overlay = document.createElement("div");
        overlay.className = "fixed inset-0 z-[100] hidden items-center justify-center p-margin-mobile";
        overlay.style.backgroundColor = "rgba(27, 27, 27, 0.6)";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        overlay.setAttribute("aria-labelledby", "confirm-title");
        overlay.setAttribute("aria-describedby", "confirm-message");

        const panel = document.createElement("div");
        panel.className = "bg-surface brutal-border-thick neo-shadow-lg w-full max-w-md p-6";

        const title = document.createElement("h2");
        title.id = "confirm-title";
        title.className = "font-headline-md text-headline-md uppercase mb-3";
        title.textContent = "Confirmation";

        const message = document.createElement("p");
        message.id = "confirm-message";
        message.className = "font-body-md text-body-md text-on-surface-variant mb-6";

        const actions = document.createElement("div");
        actions.className = "flex flex-col-reverse sm:flex-row sm:justify-end gap-3";

        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "font-label-sm text-label-sm uppercase px-6 py-3 bg-surface text-on-surface brutal-border brutal-shadow-sm brutal-button-hover";
        cancel.textContent = t("Annuler");

        const accept = document.createElement("button");
        accept.type = "button";
        accept.className = "font-label-sm text-label-sm uppercase px-6 py-3 border-border-width-thick border-on-surface neo-shadow neo-hover neo-active transition-all";
        accept.textContent = t("Confirmer");

        actions.appendChild(cancel);
        actions.appendChild(accept);
        panel.appendChild(title);
        panel.appendChild(message);
        panel.appendChild(actions);
        overlay.appendChild(panel);
        document.body.appendChild(overlay);

        cancel.addEventListener("click", closeDialog);
        accept.addEventListener("click", function () {
            const run = pending && pending.onAccept;
            closeDialog();
            if (run) run();
        });
        // Clic sur le fond (pas sur le panneau) : équivaut à annuler.
        overlay.addEventListener("click", function (e) {
            if (e.target === overlay) closeDialog();
        });

        dialog = { overlay: overlay, message: message, cancel: cancel, accept: accept };
        return dialog;
    }

    function closeDialog() {
        if (!dialog) return;
        dialog.overlay.classList.add("hidden");
        dialog.overlay.classList.remove("flex");
        document.body.style.overflow = "";
        const trigger = pending && pending.trigger;
        pending = null;
        // Rend le focus à l'élément qui a ouvert le dialogue.
        if (trigger && typeof trigger.focus === "function") trigger.focus();
    }

    function openDialog(text, variant, onAccept, trigger) {
        const d = buildDialog();
        d.message.textContent = text;
        d.accept.className =
            "font-label-sm text-label-sm uppercase px-6 py-3 border-border-width-thick border-on-surface neo-shadow neo-hover neo-active transition-all " +
            (variant === "primary" ? "bg-primary text-on-primary" : "bg-error text-on-error");
        d.overlay.classList.remove("hidden");
        d.overlay.classList.add("flex");
        // Empêche le défilement de l'arrière-plan pendant que le dialogue est ouvert.
        document.body.style.overflow = "hidden";
        pending = { onAccept: onAccept, trigger: trigger };
        d.accept.focus();
    }

    // Échap ferme, Tab reste enfermé entre les deux boutons.
    document.addEventListener("keydown", function (e) {
        if (!pending || !dialog) return;
        if (e.key === "Escape") {
            e.preventDefault();
            closeDialog();
            return;
        }
        if (e.key !== "Tab") return;
        e.preventDefault();
        const active = document.activeElement;
        (active === dialog.accept ? dialog.cancel : dialog.accept).focus();
    });

    // Interception en phase de capture : le dialogue doit passer avant tout
    // autre gestionnaire de soumission (feedback du bouton de déploiement, etc.).
    document.addEventListener("submit", function (e) {
        const form = e.target;
        if (!form || !form.hasAttribute || !form.hasAttribute("data-confirm")) return;

        // Deuxième passage, après confirmation : on laisse partir.
        if (form.dataset.confirmed === "true") {
            delete form.dataset.confirmed;
            return;
        }

        e.preventDefault();
        e.stopPropagation();

        // {champ} est remplacé par la valeur du champ correspondant du
        // formulaire (nom de fichier, etc.). Injecté via textContent, donc
        // jamais interprété comme du HTML.
        const text = (form.dataset.confirm || "").replace(/\{(\w+)\}/g, function (match, name) {
            const field = form.elements[name];
            return field && typeof field.value === "string" ? field.value : "";
        });

        const submitter = e.submitter;
        openDialog(text, form.dataset.confirmVariant, function () {
            form.dataset.confirmed = "true";
            if (typeof form.requestSubmit === "function") form.requestSubmit(submitter);
            else form.submit();
        }, submitter || document.activeElement);
    }, true);

})();

// ---------------------------------------------------------------------------
// Bascule de thème clair / sombre
// ---------------------------------------------------------------------------
//
// L'application du thème se fait dans partials/head.ejs, avant le premier
// rendu, pour éviter l'éclair clair. Ce bloc ne gère que la bascule manuelle
// et la mise à jour des boutons.
(function () {
    "use strict";

    const STORAGE_KEY = "pincloud-theme";
    const root = document.documentElement;

    function estSombre() {
        return root.classList.contains("dark");
    }

    // Reflète l'état sur tous les boutons : il y en a un en bureau et un en
    // mobile, ils doivent rester d'accord.
    function rafraichirBoutons() {
        const sombre = estSombre();
        document.querySelectorAll("[data-theme-toggle]").forEach(function (bouton) {
            bouton.setAttribute("aria-pressed", sombre ? "true" : "false");
            const icone = bouton.querySelector("[data-theme-icon]");
            if (icone) icone.textContent = sombre ? "light_mode" : "dark_mode";
            const libelle = bouton.querySelector("[data-theme-label]");
            if (libelle) libelle.textContent = sombre ? t("Thème clair") : t("Thème sombre");
        });
    }

    function basculer() {
        const sombre = !estSombre();
        root.classList.toggle("dark", sombre);
        try {
            // Le choix explicite prime ensuite sur la préférence système.
            localStorage.setItem(STORAGE_KEY, sombre ? "dark" : "light");
        } catch (e) {
            // Stockage indisponible : la bascule vaut pour la page en cours.
        }
        rafraichirBoutons();
    }

    // Délégué : les boutons existent dès le rendu, mais la délégation évite
    // d'avoir à ré-attacher si un fragment est réinjecté.
    document.addEventListener("click", function (e) {
        const bouton = e.target.closest("[data-theme-toggle]");
        if (!bouton) return;
        e.preventDefault();
        basculer();
    });

    // Suit la préférence système tant que l'utilisateur n'a rien choisi.
    try {
        const media = window.matchMedia("(prefers-color-scheme: dark)");
        const onChange = function (event) {
            if (localStorage.getItem(STORAGE_KEY)) return;
            root.classList.toggle("dark", event.matches);
            rafraichirBoutons();
        };
        if (media.addEventListener) media.addEventListener("change", onChange);
        else if (media.addListener) media.addListener(onChange);
    } catch (e) {
        // matchMedia absent : rien à suivre.
    }

    rafraichirBoutons();
})();

// ---------------------------------------------------------------------------
// Copie en un clic (adresse de connexion, identifiants)
// ---------------------------------------------------------------------------
//
// Délégué : les boutons portent data-copy avec la valeur à copier. Aucun
// gestionnaire inline, scriptSrcAttr reste à 'none'.
(function () {
    "use strict";

    async function copier(texte) {
        // navigator.clipboard exige un contexte sécurisé (https ou localhost).
        // En http, on retombe sur la vieille méthode plutôt que d'échouer en
        // silence — un hébergeur peut être consulté depuis un réseau interne.
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(texte);
            return true;
        }
        const zone = document.createElement("textarea");
        zone.value = texte;
        zone.setAttribute("readonly", "");
        zone.style.position = "fixed";
        zone.style.opacity = "0";
        document.body.appendChild(zone);
        zone.select();
        let ok = false;
        try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
        document.body.removeChild(zone);
        return ok;
    }

    document.addEventListener("click", async function (e) {
        const bouton = e.target.closest("[data-copy]");
        if (!bouton) return;
        e.preventDefault();

        const valeur = bouton.getAttribute("data-copy") || "";
        if (!valeur) return;

        const icone = bouton.querySelector(".material-symbols-outlined");
        const ancienne = icone ? icone.textContent : null;
        const reussi = await copier(valeur);

        // Retour visuel bref : sans lui, rien ne dit que le clic a fait
        // quelque chose, et l'utilisateur reclique.
        if (icone) {
            icone.textContent = reussi ? "check" : "close";
            setTimeout(function () { icone.textContent = ancienne; }, 1500);
        }
    });
})();
