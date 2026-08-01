// Base de connaissances publique.
//
// Volontairement sans authentification : la moitié des questions arrivent
// avant même la création du compte, et un support qui répond à un ticket doit
// pouvoir coller un lien qui s'ouvre chez n'importe qui.
//
// Les filtres vivent dans l'URL (?categorie=…&q=…) et non dans du JavaScript :
// une recherche reste partageable, indexable, et fonctionne sans script.

const express = require("express");
const docs = require("../lib/docs");

const router = express.Router();

// Borne la recherche : la chaîne est réaffichée dans le champ et dans les
// liens de filtre, inutile d'y laisser passer un roman.
const MAX_SEARCH_LENGTH = 100;

function readParam(value, maxLength) {
    if (typeof value !== "string") return "";
    return value.trim().slice(0, maxLength);
}

// GET /docs
router.get("/", (req, res) => {
    const search = readParam(req.query.q, MAX_SEARCH_LENGTH);
    const requestedCategory = readParam(req.query.categorie, 60);
    // Une catégorie inconnue est ignorée plutôt que de produire une page vide :
    // un lien mal recopié doit retomber sur la liste complète.
    const categorySlug = docs.getCategory(requestedCategory) ? requestedCategory : "";

    // Les compteurs suivent la recherche en cours, pas le catalogue entier :
    // un onglet annonçant « 4 » qui n'afficherait rien serait un mensonge.
    const matchingSearch = docs.searchArticles({ search });
    const articles = categorySlug
        ? matchingSearch.filter((article) => article.category === categorySlug)
        : matchingSearch;

    res.render("docs/index", {
        title: "PinCloud - Documentation",
        categories: docs.getCategories(),
        counts: docs.countByCategory(matchingSearch),
        totalCount: matchingSearch.length,
        groups: docs.groupByCategory(articles),
        articles,
        categorySlug,
        search,
        updatedAt: docs.UPDATED_AT,
    });
});

// GET /docs/:slug
router.get("/:slug", (req, res, next) => {
    const article = docs.getArticle(readParam(req.params.slug, 120));
    // next() : le gabarit 404 de l'application fait le reste, plutôt qu'une
    // page d'erreur propre à la documentation qui divergerait avec le temps.
    if (!article) return next();

    res.render("docs/article", {
        title: `PinCloud - ${article.title}`,
        article,
        category: docs.getCategory(article.category),
        related: docs.getRelated(article),
        updatedAt: docs.UPDATED_AT,
    });
});

module.exports = router;
