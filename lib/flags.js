// Drapeaux en SVG inline.
//
// Les drapeaux emoji (🇨🇭, 🇫🇷, 🇩🇪 : des « regional indicator symbols ») ne
// s'affichent PAS sur Windows, qui ne fournit pas de glyphes pour eux — le
// client voit deux lettres dans un carré. On rend donc un petit SVG, identique
// sur tous les systèmes.
//
// La source de vérité reste la colonne locations.flag (un emoji). `flagSvg()`
// convertit cet emoji — ou un code pays — en SVG. Un drapeau inconnu est
// renvoyé tel quel (repli gracieux) : un flag personnalisé saisi en admin
// continue de s'afficher sans casser.

function escapeAttr(value) {
    return String(value).replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Contenu interne de chaque drapeau (viewBox 0 0 3 2), plus un libellé.
const FLAGS = {
    ch: {
        label: "Suisse",
        // Carré rouge à croix blanche, centré dans le rapport 3:2.
        svg: '<rect width="3" height="2" fill="#d52b1e"/><rect x="1.25" y="0.45" width="0.5" height="1.1" fill="#fff"/><rect x="0.95" y="0.75" width="1.1" height="0.5" fill="#fff"/>',
    },
    fr: {
        label: "France",
        svg: '<rect width="1" height="2" fill="#0055a4"/><rect x="1" width="1" height="2" fill="#fff"/><rect x="2" width="1" height="2" fill="#ef4135"/>',
    },
    gb: {
        label: "Royaume-Uni",
        // Union Jack simplifié : croix blanche et rouge sur fond bleu.
        svg: '<rect width="3" height="2" fill="#012169"/><path d="M0,0 L3,2 M3,0 L0,2" stroke="#fff" stroke-width="0.4"/><path d="M0,0 L3,2 M3,0 L0,2" stroke="#c8102e" stroke-width="0.24"/><path d="M1.5,0 V2 M0,1 H3" stroke="#fff" stroke-width="0.66"/><path d="M1.5,0 V2 M0,1 H3" stroke="#c8102e" stroke-width="0.4"/>',
    },
    de: {
        label: "Allemagne",
        svg: '<rect width="3" height="0.667" y="0" fill="#000"/><rect width="3" height="0.667" y="0.667" fill="#dd0000"/><rect width="3" height="0.666" y="1.334" fill="#ffce00"/>',
    },
};

// Emoji drapeau → code pays. Couvre ce que la base et l'accueil utilisent.
const EMOJI_TO_CODE = {
    "🇨🇭": "ch",
    "🇫🇷": "fr",
    "🇩🇪": "de",
};

// Rend un drapeau. `value` peut être l'emoji stocké en base ou un code pays
// ('ch'). `className` s'ajoute au SVG pour la taille (défaut : hauteur du texte).
function flagSvg(value, className = "") {
    if (!value) return "";
    const raw = String(value).trim();
    const code = FLAGS[raw.toLowerCase()] ? raw.toLowerCase() : EMOJI_TO_CODE[raw];
    const flag = code ? FLAGS[code] : null;

    // Inconnu : on renvoie la valeur d'origine échappée (un flag admin custom,
    // un autre emoji…) plutôt que rien.
    if (!flag) return escapeAttr(raw);

    const cls = ("inline-block align-[-0.1em] " + className).trim();
    // width auto / height 1em : le drapeau suit la taille du texte voisin.
    // Bordure fine pour rester visible sur fond clair comme sombre.
    return `<svg class="${escapeAttr(cls)}" viewBox="0 0 3 2" role="img" aria-label="${escapeAttr(flag.label)}" ` +
        `style="height:1em;width:1.5em;border:1px solid rgba(0,0,0,0.15);border-radius:2px;vertical-align:-0.15em;">${flag.svg}</svg>`;
}

module.exports = { flagSvg };
