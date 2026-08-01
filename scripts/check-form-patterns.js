// Valide les attributs `pattern` comme le ferait un navigateur.
// Les vérifications précédentes passaient par fetch, qui ignore totalement la
// validation HTML côté client : un formulaire pouvait être « vert » côté
// serveur et refuser toute saisie dans un vrai navigateur.
const { JSDOM } = require("jsdom");
const ejs = require("ejs");
const fs = require("fs");
const P = require("path").join(__dirname, "..") + "/";

let ok = 0, ko = 0;
const c = (n, v, x = "") => { v ? (ok++, console.log("  ok   " + n)) : (ko++, console.log("  FAIL " + n + (x ? " :: " + x : ""))); };
const champ = (html) => new JSDOM("<form>" + html + "</form>").window.document.querySelector("input");
const extraire = (fichier, ancre) => {
    const s = fs.readFileSync(P + fichier, "utf8");
    const d = s.indexOf(ancre);
    return s.slice(d, s.indexOf(">", s.indexOf("class=", d)) + 1);
};

console.log("=== login-2fa : code à 6 chiffres ===");
const frag = extraire("views/login-2fa.ejs", '<input type="text" id="token"');
const i = champ(ejs.render(frag, { useRecovery: false }));
c("motif lu correctement", i.getAttribute("pattern") === "[0-9]{6}", JSON.stringify(i.getAttribute("pattern")));
i.value = "123456"; c("« 123456 » accepté", i.checkValidity(), i.validationMessage);
i.value = "000000"; c("« 000000 » accepté", i.checkValidity(), i.validationMessage);
i.value = "12345";  c("5 chiffres refusés", !i.checkValidity());
i.value = "abcdef"; c("lettres refusées", !i.checkValidity());

console.log("=== login-2fa : code de secours ===");
const r = champ(ejs.render(frag, { useRecovery: true }));
c("aucun motif imposé", !r.getAttribute("pattern"), String(r.getAttribute("pattern")));
r.value = "A2B3C-D4E5F"; c("code de secours accepté", r.checkValidity(), r.validationMessage);
c("longueur max 11", r.getAttribute("maxlength") === "11");

console.log("=== profil : activation du 2FA ===");
const it = champ(extraire("views/profile.ejs", '<input type="text" id="totp-token"'));
it.value = "654321"; c("code accepté", it.checkValidity(), it.validationMessage);
it.value = "65432";  c("5 chiffres refusés", !it.checkValidity());

console.log("=== fiche serveur : nom de base de données ===");
const db = champ(extraire("views/server.ejs", '<input type="text" id="db-name"'));
db.value = "plugins";     c("« plugins » accepté", db.checkValidity(), db.validationMessage);
db.value = "luck_perms";  c("tiret bas accepté", db.checkValidity());
db.value = "mon-plugin";  c("tiret refusé, comme côté serveur", !db.checkValidity());

console.log("\n===== " + ok + " ok / " + ko + " echecs =====");
process.exit(ko ? 1 : 0);
