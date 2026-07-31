// Configuration Tailwind, reprise à l'identique de ce qui était déclaré en
// ligne dans views/partials/head.ejs pour le CDN.
//
// Le CDN compilait le CSS dans le navigateur à chaque chargement de page :
// avertissement en console, dépendance à un tiers pour l'affichage, et un
// éclair de contenu non stylé le temps du calcul. Le CSS est désormais compilé
// une fois, à la construction.
//
// `content` doit couvrir TOUT ce qui contient des noms de classes, y compris
// les scripts : public/js/console.js compose « "w-3 h-3 " + color » où color
// est un littéral comme "bg-primary". Le scanner lit ces fichiers comme du
// texte, il trouve donc ces chaînes — à condition qu'elles y soient écrites
// en toutes lettres, ce qui est le cas.

module.exports = {
    darkMode: "class",
    content: [
        "./views/**/*.ejs",
        "./public/js/**/*.js",
        // Les routes composent quelques classes d'état (libellés de tickets,
        // statuts de serveurs) sous forme de chaînes complètes.
        "./lib/**/*.js",
        "./routes/**/*.js",
    ],
    // Filet pour les classes qui n'apparaissent nulle part en toutes lettres.
    // À garder court : chaque entrée est du CSS émis quoi qu'il arrive.
    safelist: [
        // Pastilles d'état de la console, assemblées par concaténation.
        "bg-primary", "bg-outline", "bg-error", "bg-secondary",
        "bg-secondary-container", "bg-error-container", "bg-surface-variant",
    ],
    theme: {
        extend: {
            colors: {
                "background": "#f9f9f9",
                "on-surface": "#1b1b1b",
                "inverse-surface": "#303030",
                "secondary-fixed-dim": "#e9c400",
                "secondary": "#705d00",
                "surface-tint": "#124af0",
                "inverse-on-surface": "#f1f1f1",
                "on-tertiary-fixed-variant": "#812800",
                "primary": "#0040e0",
                "on-primary": "#ffffff",
                "on-tertiary": "#ffffff",
                "primary-container": "#2e5bff",
                "secondary-fixed": "#ffe170",
                "on-primary-fixed-variant": "#0035be",
                "surface-container-highest": "#e2e2e2",
                "tertiary-fixed-dim": "#ffb59b",
                "on-primary-fixed": "#001356",
                "outline": "#747688",
                "surface": "#f9f9f9",
                "surface-container-high": "#e8e8e8",
                "on-secondary-container": "#6f5c00",
                "on-error": "#ffffff",
                "surface-container-low": "#f3f3f3",
                "error-container": "#ffdad6",
                "surface-variant": "#e2e2e2",
                "surface-container-lowest": "#ffffff",
                "secondary-container": "#fdd400",
                "primary-fixed-dim": "#b8c3ff",
                "outline-variant": "#c4c5d9",
                "on-background": "#1b1b1b",
                "on-tertiary-container": "#ffece6",
                "on-secondary": "#ffffff",
                "inverse-primary": "#b8c3ff",
                "on-tertiary-fixed": "#380d00",
                "surface-container": "#eeeeee",
                "on-secondary-fixed-variant": "#544600",
                "error": "#ba1a1a",
                "on-error-container": "#93000a",
                "tertiary-container": "#c24100",
                "primary-fixed": "#dde1ff",
                "surface-bright": "#f9f9f9",
                "on-primary-container": "#efefff",
                "on-surface-variant": "#434656",
                "surface-dim": "#dadada",
                "on-secondary-fixed": "#221b00",
                "tertiary-fixed": "#ffdbcf",
                "tertiary": "#993100",
            },
            borderRadius: {
                "DEFAULT": "0.25rem",
                "lg": "0.5rem",
                "xl": "0.75rem",
                "full": "9999px",
            },
            spacing: {
                "gutter": "24px",
                "margin-mobile": "16px",
                "border-width-thick": "4px",
                "unit": "4px",
                "margin-desktop": "48px",
                "border-width-thin": "2px",
            },
            // Les vues utilisent `border-border-width-thick` partout, mais
            // Tailwind ne dérive PAS borderWidth de spacing : ces classes
            // n'ont jamais rien produit, même du temps du CDN, et les bordures
            // correspondantes ne s'affichaient tout simplement pas. Même
            // famille de bug que les alias brutal-* absents du CSS.
            borderWidth: {
                "border-width-thin": "2px",
                "border-width-thick": "4px",
            },
            fontFamily: {
                "body-lg": ["Archivo Narrow", "sans-serif"],
                "body-md": ["Archivo Narrow", "sans-serif"],
                "headline-lg-mobile": ["Bricolage Grotesque", "sans-serif"],
                "headline-lg": ["Bricolage Grotesque", "sans-serif"],
                "headline-md": ["Bricolage Grotesque", "sans-serif"],
                "label-sm": ["Space Mono", "monospace"],
                // headline-sm : utilisé par les sous-titres de section
                // (server-detail, configurer) mais jamais déclaré. Ces titres
                // héritaient donc de la police du corps de page.
                "headline-sm": ["Bricolage Grotesque", "sans-serif"],
                "headline-xl": ["Bricolage Grotesque", "sans-serif"],
            },
            fontSize: {
                "body-lg": ["18px", { lineHeight: "1.6", fontWeight: "500" }],
                "body-md": ["16px", { lineHeight: "1.5", fontWeight: "400" }],
                "headline-lg-mobile": ["32px", { lineHeight: "1.2", fontWeight: "800" }],
                "headline-lg": ["40px", { lineHeight: "1.2", letterSpacing: "-0.01em", fontWeight: "800" }],
                "headline-md": ["24px", { lineHeight: "1.3", fontWeight: "700" }],
                "label-sm": ["13px", { lineHeight: "1", fontWeight: "700" }],
                "headline-sm": ["20px", { lineHeight: "1.3", fontWeight: "700" }],
                "headline-xl": ["64px", { lineHeight: "1.1", letterSpacing: "-0.02em", fontWeight: "800" }],
            },
        },
    },
    plugins: [
        require("@tailwindcss/forms"),
        require("@tailwindcss/container-queries"),
    ],
};
