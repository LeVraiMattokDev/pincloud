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
                // Chaque couleur pointe vers une variable CSS définie dans
                // src/theme.css. La forme « rgb(... / <alpha-value>) » est ce qui
                // permet à Tailwind de conserver les modificateurs d'opacité
                // (bg-on-surface/50 est utilisé par le tableau de bord).
                "background": "rgb(var(--background) / <alpha-value>)",
                "on-surface": "rgb(var(--on-surface) / <alpha-value>)",
                "inverse-surface": "rgb(var(--inverse-surface) / <alpha-value>)",
                "secondary-fixed-dim": "rgb(var(--secondary-fixed-dim) / <alpha-value>)",
                "secondary": "rgb(var(--secondary) / <alpha-value>)",
                "surface-tint": "rgb(var(--surface-tint) / <alpha-value>)",
                "inverse-on-surface": "rgb(var(--inverse-on-surface) / <alpha-value>)",
                "on-tertiary-fixed-variant": "rgb(var(--on-tertiary-fixed-variant) / <alpha-value>)",
                "primary": "rgb(var(--primary) / <alpha-value>)",
                "on-primary": "rgb(var(--on-primary) / <alpha-value>)",
                "on-tertiary": "rgb(var(--on-tertiary) / <alpha-value>)",
                "primary-container": "rgb(var(--primary-container) / <alpha-value>)",
                "secondary-fixed": "rgb(var(--secondary-fixed) / <alpha-value>)",
                "on-primary-fixed-variant": "rgb(var(--on-primary-fixed-variant) / <alpha-value>)",
                "surface-container-highest": "rgb(var(--surface-container-highest) / <alpha-value>)",
                "tertiary-fixed-dim": "rgb(var(--tertiary-fixed-dim) / <alpha-value>)",
                "on-primary-fixed": "rgb(var(--on-primary-fixed) / <alpha-value>)",
                "outline": "rgb(var(--outline) / <alpha-value>)",
                "surface": "rgb(var(--surface) / <alpha-value>)",
                "surface-container-high": "rgb(var(--surface-container-high) / <alpha-value>)",
                "on-secondary-container": "rgb(var(--on-secondary-container) / <alpha-value>)",
                "on-error": "rgb(var(--on-error) / <alpha-value>)",
                "surface-container-low": "rgb(var(--surface-container-low) / <alpha-value>)",
                "error-container": "rgb(var(--error-container) / <alpha-value>)",
                "surface-variant": "rgb(var(--surface-variant) / <alpha-value>)",
                "surface-container-lowest": "rgb(var(--surface-container-lowest) / <alpha-value>)",
                "secondary-container": "rgb(var(--secondary-container) / <alpha-value>)",
                "primary-fixed-dim": "rgb(var(--primary-fixed-dim) / <alpha-value>)",
                "outline-variant": "rgb(var(--outline-variant) / <alpha-value>)",
                "on-background": "rgb(var(--on-background) / <alpha-value>)",
                "on-tertiary-container": "rgb(var(--on-tertiary-container) / <alpha-value>)",
                "on-secondary": "rgb(var(--on-secondary) / <alpha-value>)",
                "inverse-primary": "rgb(var(--inverse-primary) / <alpha-value>)",
                "on-tertiary-fixed": "rgb(var(--on-tertiary-fixed) / <alpha-value>)",
                "surface-container": "rgb(var(--surface-container) / <alpha-value>)",
                "on-secondary-fixed-variant": "rgb(var(--on-secondary-fixed-variant) / <alpha-value>)",
                "error": "rgb(var(--error) / <alpha-value>)",
                "on-error-container": "rgb(var(--on-error-container) / <alpha-value>)",
                "tertiary-container": "rgb(var(--tertiary-container) / <alpha-value>)",
                "primary-fixed": "rgb(var(--primary-fixed) / <alpha-value>)",
                "surface-bright": "rgb(var(--surface-bright) / <alpha-value>)",
                "on-primary-container": "rgb(var(--on-primary-container) / <alpha-value>)",
                "on-surface-variant": "rgb(var(--on-surface-variant) / <alpha-value>)",
                "surface-dim": "rgb(var(--surface-dim) / <alpha-value>)",
                "on-secondary-fixed": "rgb(var(--on-secondary-fixed) / <alpha-value>)",
                "tertiary-fixed": "rgb(var(--tertiary-fixed) / <alpha-value>)",
                "tertiary": "rgb(var(--tertiary) / <alpha-value>)",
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
            // Les bordures ne doivent PAS reprendre la couleur du texte.
            // « border-on-surface » est utilisé sur presque chaque élément :
            // avec un texte quasi blanc, tous les contours devenaient blancs et
            // le mode sombre virait au tapage. On lui donne sa propre variable,
            // sans toucher une seule vue.
            borderColor: {
                "on-surface": "rgb(var(--border-strong) / <alpha-value>)",
            },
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
