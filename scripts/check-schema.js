#!/usr/bin/env node
//
// Compare ce que les migrations de db/ DÉCLARENT avec ce que la base CONTIENT
// réellement, et sort en code 1 au moindre écart. Destiné à la CI.
//
//   node scripts/check-schema.js
//   node scripts/check-schema.js --verbose   (liste aussi les vérifications OK)
//
// Pourquoi ce script existe
// -------------------------
// `CREATE TABLE IF NOT EXISTS` est un no-op sur une table déjà présente. Si une
// version ultérieure du fichier ajoute une colonne, une clé étrangère ou une
// contrainte UNIQUE au CREATE TABLE, les bases où la table existait déjà ne les
// recevront JAMAIS : la migration décrit un schéma vers lequel elle ne converge
// pas. Le cas s'est produit sur server_collaborators, dont les deux REFERENCES
// n'existaient pas en base — supprimer un serveur laissait des collaborateurs
// orphelins.
//
// Le script relit donc les migrations comme une déclaration d'intention et
// vérifie chaque point contre pg_constraint / pg_index / information_schema.
//
// Ce qu'il vérifie
// ----------------
//   - CREATE TABLE IF NOT EXISTS : existence de la table, de chaque colonne,
//     NOT NULL déclaré, PRIMARY KEY, UNIQUE (colonne ou table), REFERENCES
//     (table cible + action ON DELETE), présence d'un CHECK sur la colonne.
//   - ALTER TABLE ... ADD COLUMN IF NOT EXISTS : colonne, NOT NULL, REFERENCES.
//   - ALTER TABLE ... ADD CONSTRAINT <nom> : la contrainte nommée existe.
//   - CREATE [UNIQUE] INDEX IF NOT EXISTS <nom> : l'index existe, avec la bonne
//     unicité.
//
// Ce qu'il NE vérifie PAS (limites assumées)
// ------------------------------------------
//   - Les types de colonnes et les DEFAULT : la correspondance déclaré/réel
//     (SERIAL -> integer, DECIMAL -> numeric, TIMESTAMP -> timestamp without
//     time zone...) produit surtout du faux positif. Un écart de type ne casse
//     pas l'intégrité comme le fait une clé étrangère absente.
//   - Le CONTENU des expressions CHECK : on vérifie qu'un CHECK porte bien sur
//     la colonne, pas que la liste de valeurs autorisées soit identique.
//   - Les colonnes exactes des index nommés : on vérifie le nom et l'unicité.
//     Un index recréé sous le même nom sur d'autres colonnes passerait.
//   - Les objets créés hors migrations enregistrées (db/init.sql, fichiers de
//     db/ absents de lib/migrate.js) : hors périmètre, volontairement.
//   - Le sens inverse : une contrainte présente en base mais non déclarée n'est
//     pas signalée. Le script cherche ce qui manque, pas ce qui est en trop.

require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { pool } = require("../config/database");
const { MIGRATIONS } = require("../lib/migrate");

const DB_DIR = path.join(__dirname, "..", "db");
const VERBOSE = process.argv.includes("--verbose");

// --- Lecture des migrations --------------------------------------------------

// Les commentaires `--` masqueraient de fausses déclarations (les fichiers en
// sont pleins) : on les retire avant toute analyse.
function stripComments(sql) {
    return sql.replace(/--[^\n]*/g, "");
}

// Extrait le contenu d'une parenthèse ouverte à l'index `open`, en tenant
// compte de l'imbrication et des chaînes littérales.
function readBalanced(sql, open) {
    let depth = 0;
    let inString = false;
    for (let i = open; i < sql.length; i++) {
        const ch = sql[i];
        if (inString) {
            if (ch === "'") inString = false;
            continue;
        }
        if (ch === "'") inString = true;
        else if (ch === "(") depth++;
        else if (ch === ")") {
            depth--;
            if (depth === 0) return sql.slice(open + 1, i);
        }
    }
    return null;
}

// Découpe la liste de définitions d'un CREATE TABLE sur les virgules de premier
// niveau : `CHECK (x IN ('a', 'b'))` doit rester d'un seul tenant.
function splitTopLevel(body) {
    const parts = [];
    let depth = 0;
    let inString = false;
    let start = 0;
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (inString) {
            if (ch === "'") inString = false;
            continue;
        }
        if (ch === "'") inString = true;
        else if (ch === "(") depth++;
        else if (ch === ")") depth--;
        else if (ch === "," && depth === 0) {
            parts.push(body.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(body.slice(start));
    return parts.map((p) => p.trim()).filter(Boolean);
}

const ON_DELETE_RE = /REFERENCES\s+([a-z_][a-z0-9_]*)\s*\(\s*([a-z_][a-z0-9_]*)\s*\)(?:\s+ON\s+DELETE\s+(CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT|NO\s+ACTION))?/i;

function parseReference(text) {
    const m = text.match(ON_DELETE_RE);
    if (!m) return null;
    const action = (m[3] || "NO ACTION").toUpperCase().replace(/\s+/g, " ");
    return { table: m[1].toLowerCase(), column: m[2].toLowerCase(), onDelete: action };
}

const COLUMN_KEYWORDS = /^(PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT|EXCLUDE|LIKE)\b/i;

// Retourne la liste des attentes déclarées par toutes les migrations.
function collectExpectations() {
    const expectations = [];
    const add = (e) => expectations.push(e);

    for (const file of MIGRATIONS) {
        const raw = fs.readFileSync(path.join(DB_DIR, file), "utf-8");
        const sql = stripComments(raw);

        // --- CREATE TABLE IF NOT EXISTS ---
        const tableRe = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-z_][a-z0-9_]*)\s*\(/gi;
        let m;
        while ((m = tableRe.exec(sql)) !== null) {
            const table = m[1].toLowerCase();
            const body = readBalanced(sql, tableRe.lastIndex - 1);
            if (body === null) continue;

            add({ file, kind: "table", table });

            for (const item of splitTopLevel(body)) {
                const tableLevel = COLUMN_KEYWORDS.test(item);

                if (tableLevel) {
                    let t;
                    if ((t = item.match(/^UNIQUE\s*\(([^)]*)\)/i))) {
                        add({ file, kind: "unique", table, columns: cols(t[1]) });
                    } else if ((t = item.match(/^PRIMARY\s+KEY\s*\(([^)]*)\)/i))) {
                        add({ file, kind: "primary", table, columns: cols(t[1]) });
                    } else if ((t = item.match(/^FOREIGN\s+KEY\s*\(([^)]*)\)/i))) {
                        const ref = parseReference(item);
                        if (ref) add({ file, kind: "fk", table, columns: cols(t[1]), ref });
                    }
                    continue;
                }

                const column = item.split(/\s+/)[0].toLowerCase();
                add({
                    file,
                    kind: "column",
                    table,
                    column,
                    notNull: /\bNOT\s+NULL\b/i.test(item) || /\bPRIMARY\s+KEY\b/i.test(item),
                });
                if (/\bPRIMARY\s+KEY\b/i.test(item)) {
                    add({ file, kind: "primary", table, columns: [column] });
                }
                // `UNIQUE` isolé : ni `NOT NULL UNIQUE` accidentel ni un mot
                // apparaissant dans un CHECK ne sont concernés ici.
                if (/\bUNIQUE\b/i.test(item)) {
                    add({ file, kind: "unique", table, columns: [column] });
                }
                if (/\bCHECK\s*\(/i.test(item)) {
                    add({ file, kind: "check", table, column });
                }
                const ref = parseReference(item);
                if (ref) add({ file, kind: "fk", table, columns: [column], ref });
            }
        }

        // --- ALTER TABLE ... ADD COLUMN IF NOT EXISTS ---
        const colRe = /ALTER\s+TABLE\s+([a-z_][a-z0-9_]*)\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+([a-z_][a-z0-9_]*)([^;]*)/gi;
        while ((m = colRe.exec(sql)) !== null) {
            const table = m[1].toLowerCase();
            const column = m[2].toLowerCase();
            const rest = m[3];
            add({ file, kind: "column", table, column, notNull: /\bNOT\s+NULL\b/i.test(rest) });
            const ref = parseReference(rest);
            if (ref) add({ file, kind: "fk", table, columns: [column], ref });
        }

        // --- ALTER TABLE ... ADD CONSTRAINT <nom> (souvent dans un bloc DO) ---
        const consRe = /ALTER\s+TABLE\s+([a-z_][a-z0-9_]*)\s+ADD\s+CONSTRAINT\s+([a-z_][a-z0-9_]*)/gi;
        while ((m = consRe.exec(sql)) !== null) {
            add({ file, kind: "constraint", table: m[1].toLowerCase(), name: m[2].toLowerCase() });
        }

        // --- CREATE [UNIQUE] INDEX IF NOT EXISTS ---
        const idxRe = /CREATE\s+(UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+([a-z_][a-z0-9_]*)\s+ON\s+([a-z_][a-z0-9_]*)/gi;
        while ((m = idxRe.exec(sql)) !== null) {
            add({
                file,
                kind: "index",
                table: m[3].toLowerCase(),
                name: m[2].toLowerCase(),
                unique: Boolean(m[1]),
            });
        }
    }
    return expectations;
}

function cols(list) {
    return list.split(",").map((c) => c.trim().toLowerCase()).filter(Boolean);
}

// --- Lecture de l'état réel de la base ---------------------------------------

const DELETE_ACTION = { a: "NO ACTION", r: "RESTRICT", c: "CASCADE", n: "SET NULL", d: "SET DEFAULT" };

async function readDatabase() {
    const columns = new Map(); // "table.column" -> { nullable }
    const constraints = []; // { table, name, type, columns, refTable, onDelete }
    const indexes = []; // { table, name, unique, columns }

    const c = await pool.query(`
        SELECT table_name, column_name, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
    `);
    for (const r of c.rows) {
        columns.set(`${r.table_name}.${r.column_name}`, { nullable: r.is_nullable === "YES" });
    }

    const k = await pool.query(`
        SELECT t.relname AS tbl, c.conname, c.contype, c.confdeltype,
               ft.relname AS ftbl,
               ARRAY(
                   SELECT a.attname::text
                   FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
                   ORDER BY u.ord
               ) AS cols
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        LEFT JOIN pg_class ft ON ft.oid = c.confrelid
        WHERE n.nspname = 'public'
    `);
    for (const r of k.rows) {
        constraints.push({
            table: r.tbl,
            name: r.conname,
            type: r.contype,
            columns: r.cols || [],
            refTable: r.ftbl,
            onDelete: DELETE_ACTION[r.confdeltype] || null,
        });
    }

    const i = await pool.query(`
        SELECT t.relname AS tbl, i.relname AS idx, x.indisunique, x.indpred IS NOT NULL AS partial,
               ARRAY(
                   SELECT a.attname::text
                   FROM unnest(x.indkey) WITH ORDINALITY AS u(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = u.attnum
                   ORDER BY u.ord
               ) AS cols
        FROM pg_index x
        JOIN pg_class i ON i.oid = x.indexrelid
        JOIN pg_class t ON t.oid = x.indrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
    `);
    for (const r of i.rows) {
        indexes.push({
            table: r.tbl,
            name: r.idx,
            unique: r.indisunique,
            partial: r.partial,
            columns: r.cols || [],
        });
    }

    return { columns, constraints, indexes };
}

// --- Comparaison --------------------------------------------------------------

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

function compare(expectations, db) {
    const issues = [];
    const ok = [];
    const tables = new Set([...db.columns.keys()].map((key) => key.split(".")[0]));
    const missingTables = new Set();

    const fail = (e, message) => issues.push({ file: e.file, table: e.table, message });
    const pass = (e, message) => ok.push({ file: e.file, message });

    for (const e of expectations) {
        if (e.kind === "table") {
            if (!tables.has(e.table)) {
                missingTables.add(e.table);
                fail(e, `table ${e.table} absente`);
            } else {
                pass(e, `table ${e.table}`);
            }
            continue;
        }
        // Inutile de détailler les colonnes d'une table qui n'existe pas.
        if (missingTables.has(e.table)) continue;

        switch (e.kind) {
            case "column": {
                const col = db.columns.get(`${e.table}.${e.column}`);
                if (!col) fail(e, `colonne ${e.table}.${e.column} absente`);
                else if (e.notNull && col.nullable) fail(e, `colonne ${e.table}.${e.column} déclarée NOT NULL mais nullable en base`);
                else pass(e, `colonne ${e.table}.${e.column}`);
                break;
            }
            case "fk": {
                const found = db.constraints.find(
                    (c) => c.type === "f" && c.table === e.table && sameSet(c.columns, e.columns),
                );
                if (!found) {
                    fail(e, `clé étrangère absente : ${e.table}(${e.columns.join(", ")}) -> ${e.ref.table}(${e.ref.column}) ON DELETE ${e.ref.onDelete}`);
                } else if (found.refTable !== e.ref.table) {
                    fail(e, `clé étrangère ${found.name} pointe sur ${found.refTable}, ${e.ref.table} déclaré`);
                } else if (found.onDelete !== e.ref.onDelete) {
                    fail(e, `clé étrangère ${found.name} : ON DELETE ${found.onDelete} en base, ${e.ref.onDelete} déclaré`);
                } else {
                    pass(e, `fk ${found.name}`);
                }
                break;
            }
            case "unique": {
                const byConstraint = db.constraints.some(
                    (c) => (c.type === "u" || c.type === "p") && c.table === e.table && sameSet(c.columns, e.columns),
                );
                const byIndex = db.indexes.some(
                    (i) => i.unique && !i.partial && i.table === e.table && sameSet(i.columns, e.columns),
                );
                if (!byConstraint && !byIndex) fail(e, `unicité absente sur ${e.table}(${e.columns.join(", ")})`);
                else pass(e, `unique ${e.table}(${e.columns.join(", ")})`);
                break;
            }
            case "primary": {
                const found = db.constraints.some(
                    (c) => c.type === "p" && c.table === e.table && sameSet(c.columns, e.columns),
                );
                if (!found) fail(e, `clé primaire absente sur ${e.table}(${e.columns.join(", ")})`);
                else pass(e, `pk ${e.table}(${e.columns.join(", ")})`);
                break;
            }
            case "check": {
                const found = db.constraints.some(
                    (c) => c.type === "c" && c.table === e.table && c.columns.includes(e.column),
                );
                if (!found) fail(e, `contrainte CHECK absente sur ${e.table}.${e.column}`);
                else pass(e, `check ${e.table}.${e.column}`);
                break;
            }
            case "constraint": {
                const found = db.constraints.some((c) => c.table === e.table && c.name === e.name);
                if (!found) fail(e, `contrainte ${e.name} absente sur ${e.table}`);
                else pass(e, `contrainte ${e.name}`);
                break;
            }
            case "index": {
                const found = db.indexes.find((i) => i.table === e.table && i.name === e.name);
                if (!found) fail(e, `index ${e.name} absent sur ${e.table}`);
                else if (found.unique !== e.unique) {
                    fail(e, `index ${e.name} : ${found.unique ? "UNIQUE" : "non unique"} en base, ${e.unique ? "UNIQUE" : "non unique"} déclaré`);
                } else {
                    pass(e, `index ${e.name}`);
                }
                break;
            }
        }
    }

    return { issues, ok };
}

// --- Point d'entrée ------------------------------------------------------------

(async () => {
    const expectations = collectExpectations();
    const db = await readDatabase();
    const { issues, ok } = compare(expectations, db);
    await pool.end();

    if (VERBOSE) {
        for (const o of ok) console.log(`  ok   ${o.file} — ${o.message}`);
    }

    console.log(`${MIGRATIONS.length} migrations lues, ${expectations.length} déclarations vérifiées.`);

    if (issues.length === 0) {
        console.log("Le schéma en base correspond à ce que les migrations déclarent.");
        process.exit(0);
    }

    console.error(`\n${issues.length} écart(s) entre les migrations et la base :\n`);
    let currentFile = null;
    for (const issue of issues) {
        if (issue.file !== currentFile) {
            currentFile = issue.file;
            console.error(`  db/${currentFile}`);
        }
        console.error(`    - ${issue.message}`);
    }
    console.error("\nUne migration décrit un schéma vers lequel elle ne converge pas.");
    console.error("Ajoute le rattrapage idempotent manquant (DO $$ ... IF NOT EXISTS ... $$).");
    process.exit(1);
})().catch((err) => {
    console.error("check-schema a échoué :", err);
    process.exit(1);
});
