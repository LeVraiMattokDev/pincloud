const express = require("express");
const { query } = require("../config/database");
const { getAllContent } = require("../lib/content");

const router = express.Router();

// GET /
router.get("/", async (req, res, next) => {
    try {
        const [content, offersResult] = await Promise.all([
            getAllContent(),
            query(`
                SELECT o.*, c.name AS category_name, c.slug AS category_slug
                FROM offers o
                JOIN categories c ON c.id = o.category_id
                WHERE o.active = true AND c.active = true
                ORDER BY o.order_index, o.id
            `),
        ]);

        res.render("index", {
            title: "PinCloud - Hébergement Suisse Haute Performance",
            content,
            offers: offersResult.rows,
        });
    } catch (err) {
        next(err);
    }
});

// GET /configurer
router.get("/configurer", async (req, res, next) => {
    try {
        const [content, categoriesResult, offersResult, locationsResult, periodsResult] = await Promise.all([
            getAllContent(),
            query("SELECT * FROM categories WHERE active = true ORDER BY order_index, name"),
            query(`
                SELECT o.*, c.name AS category_name, c.slug AS category_slug
                FROM offers o
                JOIN categories c ON c.id = o.category_id
                WHERE o.active = true AND c.active = true
                ORDER BY o.order_index, o.id
            `),
            query(`
                SELECT ol.offer_id, l.id, l.code, l.name, l.flag, l.pterodactyl_location_id
                FROM offer_locations ol
                JOIN locations l ON l.id = ol.location_id
                WHERE l.active = true
                ORDER BY l.order_index, l.name
            `),
            query("SELECT * FROM billing_periods WHERE active = true ORDER BY order_index, months"),
        ]);

        // Build catalogue: categories with their offers and locations per offer
        const offersByCategory = {};
        for (const offer of offersResult.rows) {
            if (!offersByCategory[offer.category_id]) {
                offersByCategory[offer.category_id] = [];
            }
            offer.locations = [];
            offersByCategory[offer.category_id].push(offer);
        }

        const offerLocations = {};
        for (const row of locationsResult.rows) {
            if (!offerLocations[row.offer_id]) {
                offerLocations[row.offer_id] = [];
            }
            offerLocations[row.offer_id].push({
                id: row.id,
                code: row.code,
                name: row.name,
                flag: row.flag,
                pterodactyl_location_id: row.pterodactyl_location_id,
            });
        }

        for (const categoryId in offersByCategory) {
            for (const offer of offersByCategory[categoryId]) {
                offer.locations = offerLocations[offer.id] || [];
            }
        }

        const categories = categoriesResult.rows.map((category) => ({
            ...category,
            offers: offersByCategory[category.id] || [],
        }));

        res.render("configurer", {
            title: "PinCloud - Configurer mon serveur",
            content,
            categories,
            billingPeriods: periodsResult.rows,
        });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
