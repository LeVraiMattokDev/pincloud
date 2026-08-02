// ============================================================================
// Socle d'internationalisation (FR / EN)
// ============================================================================
//
// CONTRAT POUR LES TRADUCTEURS (à lire avant de traduire un gabarit)
// -----------------------------------------------------------------
// Dans les vues EJS, tout texte visible s'écrit :
//
//     <%= t("Texte français source") %>          (texte échappé, cas normal)
//     <%- t("Texte avec <strong>HTML</strong>") %> (HTML non échappé)
//
// La CLÉ du dictionnaire EST le texte français source, mot pour mot (accents,
// ponctuation, majuscules compris). Il n'y a pas de clés techniques du type
// « nav.home » : on traduit le français directement. Cela garde les gabarits
// lisibles et évite un fichier de clés à maintenir en parallèle.
//
// Pour AJOUTER une traduction :
//   1. Repère la chaîne française dans le gabarit et enveloppe-la de t("…").
//   2. Ouvre (ou crée) un fichier JSON sous locales/en/ — par thème, par
//      exemple locales/en/nav.json, locales/en/home.json… Un seul objet plat :
//          { "Texte français source": "English text" }
//   3. Ajoute une entrée dont la clé est EXACTEMENT la chaîne française passée
//      à t(), et la valeur la traduction anglaise.
//   4. Redémarre le serveur (les dictionnaires sont chargés au démarrage).
//
// Tous les fichiers .json de locales/en/ sont fusionnés en une seule table au
// démarrage. En cas de clé dupliquée entre deux fichiers, le dernier chargé
// l'emporte (ordre alphabétique des noms de fichiers) — évite de définir la
// même clé à deux endroits.
//
// DÉGRADATION GRACIEUSE : si une clé n'a pas de traduction anglaise, t()
// renvoie le texte français d'origine. Une clé manquante n'affiche donc JAMAIS
// de code technique ni de blanc — au pire, la chaîne reste en français. On peut
// donc traduire progressivement, gabarit par gabarit, sans rien casser.
//
// En français (locale 'fr'), t() renvoie toujours le texte tel quel : la source
// est déjà la langue de référence, aucun dictionnaire n'est consulté.
// ============================================================================

const fs = require("fs");
const path = require("path");

const SUPPORTED_LOCALES = ["fr", "en"];
const DEFAULT_LOCALE = "fr";

// Répertoire des dictionnaires anglais. Un dossier par langue traduite ; le
// français n'a pas de dossier, il est la source.
const LOCALES_DIR = path.join(__dirname, "..", "locales");

// Table de traduction fusionnée { "source française": "English text" }, par
// locale. Seul 'en' est peuplé ; 'fr' reste vide (pas de traduction à faire).
const dictionaries = { en: {} };

// Charge et fusionne tous les .json d'un dossier de langue. Tolérant : un
// fichier illisible ou mal formé est signalé et ignoré, il ne doit jamais
// empêcher le démarrage du serveur ni casser les autres dictionnaires.
function loadLocale(locale) {
    const dir = path.join(LOCALES_DIR, locale);
    const merged = {};
    let files;
    try {
        files = fs.readdirSync(dir);
    } catch (err) {
        // Dossier absent : aucune traduction pour cette langue, dégradation
        // gracieuse (tout restera en français).
        return merged;
    }

    for (const file of files.sort()) {
        if (!file.endsWith(".json")) continue;
        const full = path.join(dir, file);
        try {
            const parsed = JSON.parse(fs.readFileSync(full, "utf-8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                Object.assign(merged, parsed);
            } else {
                console.error(`[i18n] ${path.join(locale, file)} ignoré : le contenu n'est pas un objet JSON plat.`);
            }
        } catch (err) {
            console.error(`[i18n] ${path.join(locale, file)} illisible et ignoré :`, err.message);
        }
    }
    return merged;
}

// Charge tous les dictionnaires en mémoire. Appelé au chargement du module, et
// réutilisable dans les tests pour recharger après modification des fichiers.
function loadDictionaries() {
    dictionaries.en = loadLocale("en");
    return dictionaries;
}

loadDictionaries();

function isSupported(locale) {
    return SUPPORTED_LOCALES.includes(locale);
}

// Traduit une chaîne source française vers `locale`.
//   - locale 'fr' (ou inconnue) : renvoie le texte tel quel.
//   - locale 'en' : renvoie la traduction si elle existe, SINON le texte
//     français d'origine (dégradation gracieuse).
function translate(locale, text) {
    if (locale !== "en") return text;
    if (text == null) return text;
    const hit = dictionaries.en[String(text)];
    return hit === undefined ? text : hit;
}

// Lecture manuelle d'un cookie : express-session ne peuple pas req.cookies et le
// projet n'embarque pas cookie-parser. On lit donc l'en-tête brut, ce qui suffit
// pour un simple cookie `locale`.
function readCookie(req, name) {
    const header = req && req.headers && req.headers.cookie;
    if (!header) return null;
    for (const part of header.split(";")) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        if (part.slice(0, idx).trim() === name) {
            try {
                return decodeURIComponent(part.slice(idx + 1).trim());
            } catch (err) {
                return null;
            }
        }
    }
    return null;
}

// Résout la locale effective d'une requête, dans l'ordre imposé :
//   1. utilisateur connecté (users.language, exposé par setUser)
//   2. req.session.locale
//   3. cookie « locale »
//   4. défaut 'fr'
function resolveLocale(req, res) {
    const user = res && res.locals && res.locals.user;
    if (user && isSupported(user.language)) return user.language;
    if (req && req.session && isSupported(req.session.locale)) return req.session.locale;

    const cookieLocale = readCookie(req, "locale");
    if (isSupported(cookieLocale)) return cookieLocale;

    return DEFAULT_LOCALE;
}

// Middleware Express : à monter APRÈS la session et setUser (il lit
// res.locals.user.language). Pose res.locals.locale et res.locals.t pour que la
// traduction soit disponible dans TOUS les rendus EJS, y compris les partials.
function localeMiddleware(req, res, next) {
    const locale = resolveLocale(req, res);
    res.locals.locale = locale;
    res.locals.t = (text) => translate(locale, text);
    next();
}

module.exports = {
    SUPPORTED_LOCALES,
    DEFAULT_LOCALE,
    isSupported,
    translate,
    resolveLocale,
    localeMiddleware,
    loadDictionaries,
};
