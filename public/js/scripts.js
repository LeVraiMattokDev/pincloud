// PinCloud - Common Frontend Scripts

(function () {
    "use strict";

    // Mobile menu toggle
    const menuBtn = document.getElementById("mobile-menu-btn");
    const mobileMenu = document.getElementById("mobile-menu");
    const menuIcon = document.getElementById("menu-icon");

    if (menuBtn && mobileMenu) {
        mobileMenu.classList.add("hidden-menu");

        menuBtn.addEventListener("click", function () {
            const isOpen = mobileMenu.classList.contains("open-menu");
            if (isOpen) {
                mobileMenu.classList.remove("open-menu");
                mobileMenu.classList.add("hidden-menu");
                if (menuIcon) menuIcon.textContent = "menu";
            } else {
                mobileMenu.classList.remove("hidden-menu");
                mobileMenu.classList.add("open-menu");
                if (menuIcon) menuIcon.textContent = "close";
            }
        });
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
            extrasList.push(name + " (" + (price > 0 ? "+" : "") + price.toFixed(2) + " CHF)");
        });

        const locationEl = document.querySelector("input[name='location_id']:checked");
        const locationName = locationEl ? locationEl.dataset.label : "—";

        const durationEl = document.querySelector("input[name='months']:checked");
        const months = durationEl ? parseInt(durationEl.dataset.months || "1", 10) : 1;
        const discountPercent = durationEl ? parseFloat(durationEl.dataset.discount || "0") : 0;
        const durationName = durationEl ? durationEl.dataset.name : "1 mois";

        const monthlyTotal = planPrice + extrasTotal;
        const gross = monthlyTotal * months;
        const discountAmount = Math.round(gross * discountPercent) / 100;
        const total = gross - discountAmount;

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
        if (summaryPlanPrice) summaryPlanPrice.textContent = planPrice.toFixed(2) + " CHF/mois";
        if (summaryLocation) summaryLocation.textContent = locationName;
        if (summaryExtras)
            summaryExtras.textContent =
                extrasList.length > 0 ? extrasList.join(", ") : "Aucun extra sélectionné";
        if (summaryExtrasPrice) summaryExtrasPrice.textContent = extrasTotal.toFixed(2) + " CHF/mois";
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
        if (summaryDiscount) summaryDiscount.textContent = "-" + discountAmount.toFixed(2) + " CHF";
        if (summaryTotal) summaryTotal.textContent = total.toFixed(2) + " CHF";
    }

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

    // Simulate console typing effect on dashboard
    const consoleContainer = document.getElementById("console-output");
    if (consoleContainer) {
        const lines = [
            { text: "Connexion établie. Dernière connexion : Mar 25 Juil 14:42:11 2026 depuis 185.x.x.x", color: "text-secondary-fixed" },
            { text: "root@swiss-node-04:~# systemctl status pincloud-daemon", color: "" },
            { text: "● pincloud-daemon.service - PinCloud Node Agent\n   Loaded: loaded (/etc/systemd/system/pincloud-daemon.service; enabled)\n   Active: active (running) depuis Mar 2026-07-25 13:00:08 UTC; 1h 42min", color: "text-primary-fixed" },
            { text: "root@swiss-node-04:~# tail -f /var/log/pincloud/agent.log", color: "" },
            { text: "[INFO] 14:42:12 Sync terminé — 0 tâches en attente", color: "opacity-75" },
            { text: "[INFO] 14:42:15 Métriques envoyées vers Zurich (ZRH1)", color: "opacity-75" },
        ];

        let index = 0;
        function typeLine() {
            if (index >= lines.length) return;
            const line = lines[index];
            const p = document.createElement("p");
            if (line.color) p.className = line.color;
            p.textContent = line.text;
            consoleContainer.appendChild(p);
            consoleContainer.scrollTop = consoleContainer.scrollHeight;
            index++;
            setTimeout(typeLine, 800);
        }
        // Delay slightly to let DOM settle
        setTimeout(typeLine, 600);
    }
})();
