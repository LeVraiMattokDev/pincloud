// Compile tous les gabarits EJS sans les rendre.
//
// Une erreur de syntaxe dans un .ejs ne se voit qu'au moment où quelqu'un
// visite la page : un délimiteur non fermé dans une vue rarement consultée
// pouvait partir en production sans que rien ne le signale. Ce contrôle coûte
// une seconde et attrape la classe entière.
//
// Il ne remplace pas un rendu réel : les erreurs de variable manquante
// n'apparaissent qu'à l'exécution. C'est un filet, pas une preuve.

const fs = require("fs");
const path = require("path");
const ejs = require("ejs");

const VIEWS_DIR = path.join(__dirname, "..", "views");

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(full);
        return entry.isFile() && entry.name.endsWith(".ejs") ? [full] : [];
    });
}

const files = walk(VIEWS_DIR).sort();
const failures = [];

for (const file of files) {
    const relative = path.relative(path.join(__dirname, ".."), file);
    try {
        ejs.compile(fs.readFileSync(file, "utf-8"), { filename: file });
    } catch (err) {
        failures.push({ relative, message: String(err.message).split("\n")[0] });
    }
}

if (failures.length > 0) {
    console.error(`\n${failures.length} gabarit(s) ne compilent pas :\n`);
    failures.forEach((f) => console.error(`  ${f.relative}\n    ${f.message}`));
    process.exit(1);
}

console.log(`${files.length} gabarits EJS compilent.`);
