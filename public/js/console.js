// PinCloud - Console temps réel (WebSocket Pterodactyl)
//
// Le navigateur ne reçoit jamais la clé API : il demande à PinCloud un jeton de
// courte durée propre au serveur, puis se connecte directement au panel.
// Pterodactyl signale l'expiration du jeton avant qu'elle survienne
// ("token expiring") : on en redemande un et on le renvoie sur la même
// connexion, sans coupure visible.

(function () {
    "use strict";

    const root = document.querySelector("[data-console]");
    if (!root) return;

    const serverId = root.dataset.serverId;
    const output = document.getElementById("console-output");
    const input = document.getElementById("console-input");
    const sendBtn = document.getElementById("console-send");
    const form = document.getElementById("console-form");
    const dot = document.getElementById("console-dot");
    const stateText = document.getElementById("console-state-text");
    // Indicateur d'état du serveur, unique sur la page et distinct de l'état de
    // la connexion : un flux coupé ne veut pas dire un serveur arrêté.
    const serverDot = document.getElementById("server-state-dot");
    const serverText = document.getElementById("server-state-text");

    const MAX_LINES = 500; // au-delà, le DOM devient lourd sur les serveurs bavards
    let socket = null;
    let closedByUs = false;
    let retryDelay = 1000;
    let running = false;
    // Distingue une coupure après une connexion réussie (on reconnecte) d'un
    // blocage qui n'a jamais abouti (on explique et on arrête).
    let everConnected = false;
    let failedAttempts = 0;

    // ---------------------- Affichage ----------------------

    function setState(label, color) {
        if (stateText) stateText.textContent = label;
        if (dot) dot.className = "w-3 h-3 " + color;
    }

    function write(text, tone) {
        if (!output) return;
        const atBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 40;

        const line = document.createElement("div");
        // textContent : la sortie du serveur de jeu est du contenu non fiable
        // (un joueur peut écrire ce qu'il veut dans le chat), jamais du HTML.
        line.textContent = text;
        if (tone === "system") line.className = "text-[#e9c400]";
        if (tone === "error") line.className = "text-[#ff8a80]";
        output.appendChild(line);

        while (output.childElementCount > MAX_LINES) output.removeChild(output.firstChild);
        // Ne force le défilement que si l'utilisateur suivait déjà le flux :
        // sinon on l'arrache à la ligne qu'il est en train de lire.
        if (atBottom) output.scrollTop = output.scrollHeight;
    }

    function setRunning(state) {
        running = state;
        const enabled = Boolean(socket && socket.readyState === WebSocket.OPEN && running);
        if (input) input.disabled = !enabled;
        if (sendBtn) sendBtn.disabled = !enabled;
    }

    function formatBytes(bytes) {
        if (!bytes && bytes !== 0) return "—";
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " Ko";
        if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(0) + " Mo";
        return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " Go";
    }

    function setStat(id, value) {
        const el = document.getElementById(id);
        if (el) el.textContent = value;
    }

    // Limites de l'offre, lues sur le conteneur des tuiles. Une limite absente
    // ou nulle signifie « sans limite » côté Pterodactyl : on n'affiche alors
    // que la valeur consommée.
    const statsBox = document.getElementById("console-stats");
    const limits = {
        memoryMb: statsBox ? parseInt(statsBox.dataset.limitMemory, 10) : NaN,
        diskMb: statsBox ? parseInt(statsBox.dataset.limitDisk, 10) : NaN,
        cpu: statsBox ? parseInt(statsBox.dataset.limitCpu, 10) : NaN,
    };

    function hasLimit(value) {
        return Number.isFinite(value) && value > 0;
    }

    // Mo -> même échelle que formatBytes, pour que « 512 Mo / 2.00 Go » reste lisible.
    function formatMb(mb) {
        return mb >= 1024 ? (mb / 1024).toFixed(2) + " Go" : mb + " Mo";
    }

    function withLimit(used, limitMb) {
        return hasLimit(limitMb) ? used + " / " + formatMb(limitMb) : used;
    }

    function applyStats(raw) {
        let stats;
        try {
            stats = typeof raw === "string" ? JSON.parse(raw) : raw;
        } catch (e) {
            return;
        }
        if (!stats) return;

        if (typeof stats.cpu_absolute === "number") {
            // cpu_limit est un pourcentage d'un cœur : 200 % = 2 cœurs alloués.
            setStat("stat-cpu", hasLimit(limits.cpu)
                ? stats.cpu_absolute.toFixed(1) + " % / " + limits.cpu + " %"
                : stats.cpu_absolute.toFixed(1) + " %");
        } else {
            setStat("stat-cpu", "—");
        }

        setStat("stat-ram", withLimit(formatBytes(stats.memory_bytes), limits.memoryMb));
        setStat("stat-disk", withLimit(formatBytes(stats.disk_bytes), limits.diskMb));

        const net = stats.network || {};
        setStat("stat-net", "↓ " + formatBytes(net.rx_bytes) + "  ↑ " + formatBytes(net.tx_bytes));
        if (stats.state) applyState(stats.state);
    }

    // Libellés traduits, déposés par la page dans #console-i18n (bloc JSON non
    // exécutable). Clé absente : repli sur le français source.
    const C_I18N = (function () {
        const el = document.getElementById("console-i18n");
        if (!el) return {};
        try { return JSON.parse(el.textContent) || {}; }
        catch (e) { return {}; }
    })();
    function t(text) {
        return Object.prototype.hasOwnProperty.call(C_I18N, text) ? C_I18N[text] : text;
    }

    const STATE_LABELS = {
        running: [t("En marche"), "bg-secondary-fixed-dim"],
        starting: [t("Démarrage"), "bg-primary"],
        stopping: [t("Arrêt en cours"), "bg-primary"],
        offline: [t("Hors ligne"), "bg-error"],
        installing: [t("Installation"), "bg-primary"],
    };

    // Met à jour le seul indicateur d'état de la page. Appelé sur chaque
    // événement « status » et sur chaque trame « stats » (une par seconde) :
    // l'affichage suit donc le serveur en continu, sans rechargement.
    function applyState(state) {
        const known = STATE_LABELS[state] || [state, "bg-outline"];
        if (serverText) serverText.textContent = known[0];
        if (serverDot) serverDot.className = "w-3 h-3 " + known[1];
        setRunning(state === "running");
    }

    // Le serveur n'est plus observable : on le dit plutôt que de laisser un
    // état figé passer pour une information à jour.
    function markStateUnknown() {
        if (serverText) serverText.textContent = "État inconnu";
        if (serverDot) serverDot.className = "w-3 h-3 bg-outline";
        setRunning(false);
    }

    // ---------------------- Connexion ----------------------

    async function fetchCredentials() {
        const res = await fetch("/servers/" + encodeURIComponent(serverId) + "/console-token", {
            headers: { accept: "application/json" },
        });
        if (!res.ok) {
            const body = await res.json().catch(function () { return {}; });
            throw new Error(body.error || "Console indisponible.");
        }
        return res.json();
    }

    function send(event, args) {
        if (!socket || socket.readyState !== WebSocket.OPEN) return;
        socket.send(JSON.stringify({ event: event, args: args || [null] }));
    }

    async function refreshToken() {
        try {
            const creds = await fetchCredentials();
            send("auth", [creds.token]);
        } catch (err) {
            write("Impossible de renouveler la session : " + err.message, "error");
        }
    }

    async function connect() {
        setState(t("Connexion…"), "bg-outline");
        let creds;
        try {
            creds = await fetchCredentials();
        } catch (err) {
            setState("Indisponible", "bg-error");
            markStateUnknown();
            write(err.message, "error");
            return; // inutile de réessayer en boucle si le serveur refuse
        }

        try {
            socket = new WebSocket(creds.socket);
        } catch (err) {
            setState("Indisponible", "bg-error");
            // SecurityError : le navigateur a refusé l'ouverture avant même de
            // tenter la connexion. Deux causes possibles, et le message brut
            // (« The operation is insecure ») ne permet pas de les distinguer.
            if (err.name === "SecurityError") {
                const insecure = creds.socket.indexOf("ws://") === 0 && window.location.protocol === "https:";
                write(
                    insecure
                        ? "Connexion refusée : le nœud expose la console en ws:// alors que le site est en https. Active le TLS sur le démon Wings."
                        : t("Connexion refusée par la politique de sécurité du navigateur. L'origine ") +
                          creds.socket.replace(/^(wss?:\/\/[^/]+).*$/, "$1") +
                          t(" n'est pas autorisée par la CSP."),
                    "error"
                );
            } else {
                write("Connexion impossible : " + err.message, "error");
            }
            return;
        }

        socket.addEventListener("open", function () {
            retryDelay = 1000;
            everConnected = true;
            send("auth", [creds.token]);
        });

        socket.addEventListener("message", function (raw) {
            let payload;
            try {
                payload = JSON.parse(raw.data);
            } catch (e) {
                return;
            }
            const args = payload.args || [];
            switch (payload.event) {
                case "auth success":
                    setState(t("Connectée"), "bg-secondary-fixed-dim");
                    // Rejoue l'historique récent puis demande l'état courant.
                    send("send logs");
                    send("send stats");
                    break;
                case "console output":
                case "install output":
                    // Retire les codes couleur ANSI, illisibles en texte brut.
                    write(String(args[0] || "").replace(/\[[0-9;]*m/g, ""));
                    break;
                case "status":
                    applyState(args[0]);
                    write("— " + args[0] + " —", "system");
                    break;
                case "stats":
                    applyStats(args[0]);
                    break;
                case "token expiring":
                    refreshToken();
                    break;
                case "token expired":
                    refreshToken();
                    break;
                case "daemon error":
                case "jwt error":
                    write(String(args[0] || t("Erreur du démon")), "error");
                    break;
            }
        });

        socket.addEventListener("close", function () {
            setRunning(false);
            if (closedByUs) return;
            failedAttempts++;

            // Jamais réussi à établir la connexion : ce n'est pas une coupure
            // passagère mais un blocage. Sans explication, l'utilisateur ne voit
            // qu'une boucle « Reconnexion… ». La cause la plus fréquente est le
            // contrôle d'origine de Wings, qui n'autorise par défaut que le
            // panel : le site doit figurer dans allowed_origins.
            if (!everConnected && failedAttempts === 2) {
                let host = creds.socket;
                try { host = new URL(creds.socket).host; } catch (e) { /* URL brute */ }
                write(t("Impossible d'établir la connexion avec ") + host + ".", "error");
                write(
                    t("Si le nœud est en ligne, vérifie que l'origine ") + window.location.origin +
                    " est autorisée par le démon Wings (allowed_origins dans sa configuration).",
                    "error"
                );
                setState(t("Bloquée"), "bg-error");
            }

            if (!everConnected && failedAttempts > 2) {
                // Inutile de marteler un nœud qui refuse la connexion.
                setState(t("Bloquée"), "bg-error");
                markStateUnknown();
                return;
            }

            setState(t("Reconnexion…"), "bg-outline");
            // Backoff exponentiel plafonné : un panel qui redémarre ne doit pas
            // être martelé par tous les onglets ouverts.
            window.setTimeout(connect, retryDelay);
            retryDelay = Math.min(retryDelay * 2, 30000);
        });

        socket.addEventListener("error", function () {
            setState(t("Erreur"), "bg-error");
        });
    }

    // ---------------------- Saisie ----------------------

    if (form) {
        form.addEventListener("submit", function (e) {
            e.preventDefault();
            const command = input.value.trim();
            if (!command) return;
            send("send command", [command]);
            write("> " + command, "system");
            input.value = "";
        });
    }

    window.addEventListener("beforeunload", function () {
        closedByUs = true;
        if (socket) socket.close();
    });

    setRunning(false);
    connect();
})();
