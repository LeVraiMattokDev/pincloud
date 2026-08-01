const PDFDocument = require("pdfkit");
const { query } = require("../config/database");
const { getCurrency } = require("./currency");

// Devise de repli du module PDF.
//
// Elle était codée en dur à « CHF » à trois endroits, alors que lib/currency.js
// retombe sur « EUR » et que la boutique tourne en EUR : le PDF contredisait le
// reste du projet. Le rendu est synchrone (pdfkit), on ne peut donc pas y faire
// un appel asynchrone ; on rafraîchit ce cache depuis les points d'entrée
// asynchrones du module, et il sert de repli aux rares cas où une facture
// n'aurait pas de devise (la colonne est pourtant NOT NULL DEFAULT).
let fallbackCurrency = "EUR";

async function refreshFallbackCurrency() {
    try {
        fallbackCurrency = (await getCurrency()) || "EUR";
    } catch (err) {
        // getCurrency avale déjà ses erreurs ; on garde la dernière valeur.
    }
    return fallbackCurrency;
}

// TVA. PinStudio n'est pas assujettie à la TVA : une facture ne doit alors
// mentionner ni taux, ni montant, ni numéro TVA. Les factures affichaient
// pourtant « TVA (7.7%) » calculée sur un numéro fictif « CHE-000.000.000 ».
//
// `VAT_NUMBER` vide = pas de TVA sur les factures. Le jour où l'entreprise
// franchit le seuil d'assujettissement (100 000 CHF de chiffre d'affaires),
// il suffit d'y mettre le vrai numéro : le bloc de totaux se remet tout seul
// à ventiler HT / TVA / TTC au taux ci-dessous.
//
// Taux normal suisse : 8.1 % depuis le 1er janvier 2024 (7.7 % auparavant).
const VAT_RATE = 0.081;
const VAT_RATE_LABEL = "8.1%";
const VAT_NUMBER = "";
const VAT_ENABLED = VAT_NUMBER.trim().length > 0;

// Informations société utilisées pour les variables {{company_*}}
const COMPANY = {
    name: "PinStudio",
    address: "PinStudio — Route de la Crête Blanche 28A, 3960 Sierre, Suisse — contact@mattok.ch",
    vat: VAT_NUMBER,
};

/**
 * Template HTML par défaut de la facture.
 * Variables disponibles : {{invoice_number}}, {{client_name}}, {{client_email}},
 * {{client_address}}, {{items_table}}, {{totals_table}}, {{vat_notice}}, {{total_ttc}},
 * {{status}}, {{due_date}}, {{created_at}}, {{company_name}}, {{company_address}}.
 * Héritées, conservées pour les templates personnalisés existants :
 * {{total_ht}}, {{vat_amount}}, {{vat_rate}}, {{company_vat}}. Sans
 * assujettissement elles valent respectivement le total, 0.00, 0% et une chaîne
 * vide — préfère {{totals_table}}, qui s'adapte tout seul.
 * Le renderer PDF comprend : div, p, h1-h3, span, strong/b, br, hr,
 * table/thead/tbody/tr/th/td et les styles inline courants
 * (color, background, font-size, font-weight, text-align, padding, border, width, margin-bottom).
 */
const DEFAULT_INVOICE_TEMPLATE = `<div style="background:#1b1b1b; padding:18px 22px;">
    <table>
        <tr>
            <td style="width:60%; padding:0;">
                <h1 style="color:#e9c400; font-size:24px;">{{company_name}}</h1>
                <p style="color:#ffffff; font-size:9px;">Hébergement suisse haute performance</p>
            </td>
            <td style="width:40%; padding:0; text-align:right;">
                <h2 style="color:#ffffff; font-size:20px;">FACTURE</h2>
                <p style="color:#e9c400; font-size:10px;">{{invoice_number}}</p>
            </td>
        </tr>
    </table>
</div>
<table>
    <tr>
        <td style="width:50%; padding:0 12px 0 0;">
            <p><strong>ÉMISSION</strong><br>{{created_at}}</p>
            <p><strong>ÉCHÉANCE</strong><br>{{due_date}}</p>
            <p><strong>STATUT</strong><br>{{status}}</p>
        </td>
        <td style="width:50%; padding:0;">
            <p><strong>FACTURÉ À</strong><br>{{client_name}}<br>{{client_email}}<br>{{client_address}}</p>
        </td>
    </tr>
</table>
{{items_table}}
{{totals_table}}
<hr>
<p style="color:#555555; font-size:8px; text-align:center;">{{company_address}}</p>
{{vat_notice}}
<p style="color:#555555; font-size:8px; text-align:center;">Merci pour ta confiance. Payable en ligne par carte depuis ton espace client, ou par virement avant la date d'échéance.</p>`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatMoney(value, currency) {
    const amount = parseFloat(value);
    const safeCurrency = String(currency || fallbackCurrency).replace(/[^A-Za-z]/g, "").slice(0, 3) || fallbackCurrency;
    return `${(Number.isFinite(amount) ? amount : 0).toFixed(2)} ${safeCurrency}`;
}

function formatDate(date) {
    if (!date) return "—";
    return new Date(date).toLocaleDateString("fr-CH");
}

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

// Échappe ET borne la longueur : le rendu pdfkit est synchrone, une chaîne
// démesurée (nom, adresse, libellé d'article) bloquerait la boucle d'événements.
function escapeBounded(value, maxLength = 200) {
    const text = String(value === undefined || value === null ? "" : value);
    return escapeHtml(text.length > maxLength ? `${text.slice(0, maxLength)}…` : text);
}

function decodeEntities(text) {
    return text
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

// ---------------------------------------------------------------------------
// Moteur de template (simple remplacement de {{variables}})
// ---------------------------------------------------------------------------

function renderTemplate(template, data) {
    return String(template).replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (match, key) => {
        const value = data[key.toLowerCase()];
        return value === undefined || value === null ? "" : String(value);
    });
}

function buildItemsTable(items, currency) {
    const header = `<tr>
        <th style="background:#1b1b1b; color:#ffffff; width:52%; text-align:left;">DESCRIPTION</th>
        <th style="background:#1b1b1b; color:#ffffff; width:12%; text-align:right;">QTÉ</th>
        <th style="background:#1b1b1b; color:#ffffff; width:18%; text-align:right;">PRIX</th>
        <th style="background:#1b1b1b; color:#ffffff; width:18%; text-align:right;">TOTAL</th>
    </tr>`;
    const rows = (items || []).map((item, index) => {
        const qty = Math.min(Math.max(parseInt(item.quantity, 10) || 1, 1), 100000);
        const price = parseFloat(item.price) || 0;
        const stripe = index % 2 === 1 ? ' style="background:#f3f3f3;"' : "";
        return `<tr${stripe}>
        <td>${escapeBounded(item.name || "Article", 300)}</td>
        <td style="text-align:right;">${qty}</td>
        <td style="text-align:right;">${formatMoney(price, currency)}</td>
        <td style="text-align:right;">${formatMoney(price * qty, currency)}</td>
    </tr>`;
    }).join("\n");
    return `<table style="border:1px solid #1b1b1b;">\n${header}\n${rows}\n</table>`;
}

// Bloc de totaux généré, pour la même raison que buildItemsTable : le nombre de
// lignes dépend de l'assujettissement à la TVA, ce qu'un template plat en
// {{variables}} ne peut pas exprimer.
//
// Non assujetti : une seule ligne « TOTAL ». Pas de « Total HT » — sans TVA il
// n'y a pas de hors-taxe, et l'écrire laisserait croire qu'une taxe s'ajoute.
function buildTotalsTable(totalTTC, currency) {
    const total = `<tr>
        <td style="width:70%; text-align:right; background:#e9c400; padding:6px 8px;"><strong>TOTAL</strong></td>
        <td style="width:30%; text-align:right; background:#e9c400; padding:6px 8px;"><strong>${formatMoney(totalTTC, currency)}</strong></td>
    </tr>`;

    if (!VAT_ENABLED) return `<table>\n${total}\n</table>`;

    const totalHT = totalTTC / (1 + VAT_RATE);
    return `<table>
    <tr>
        <td style="width:70%; text-align:right; padding:4px 8px;"><strong>Total HT</strong></td>
        <td style="width:30%; text-align:right; padding:4px 8px;">${formatMoney(totalHT, currency)}</td>
    </tr>
    <tr>
        <td style="text-align:right; padding:4px 8px;">TVA (${VAT_RATE_LABEL})</td>
        <td style="text-align:right; padding:4px 8px;">${formatMoney(totalTTC - totalHT, currency)}</td>
    </tr>
${total}
</table>`;
}

// Mention obligatoire quand on n'est pas assujetti : elle évite au client de
// chercher une ligne de TVA qui n'existe pas, et à son comptable de la déduire.
function buildVatNotice() {
    if (VAT_ENABLED) {
        return `<p style="color:#555555; font-size:8px; text-align:center;">N° TVA ${escapeHtml(VAT_NUMBER)}</p>`;
    }
    return `<p style="color:#555555; font-size:8px; text-align:center;">Non assujetti à la TVA — aucune TVA n'est facturée.</p>`;
}

/**
 * Construit les données du template à partir d'une facture, d'un client et des articles.
 * Toutes les valeurs sont échappées HTML sauf items_table (HTML généré en interne).
 */
function buildTemplateData(invoice, user, items = []) {
    const currency = invoice.currency || fallbackCurrency;
    const totalTTC = parseFloat(invoice.amount);
    // Sans assujettissement il n'y a pas de hors-taxe : le HT vaut le total et
    // la TVA vaut zéro. Ces deux variables ne servent plus qu'aux templates
    // personnalisés d'avant ce changement, pour qu'ils continuent de rendre des
    // montants cohérents au lieu d'une TVA inventée.
    const totalHT = VAT_ENABLED ? totalTTC / (1 + VAT_RATE) : totalTTC;
    const vatAmount = totalTTC - totalHT;
    const statusLabel = invoice.status === "paid" ? "Payée" : invoice.status === "cancelled" ? "Annulée" : "Non payée";

    const clientAddress = [
        user.company || null,
        user.address,
        [user.postal_code, user.city].filter(Boolean).join(" ") || null,
        user.country,
        user.vat_number ? `TVA : ${user.vat_number}` : null,
    ].filter(Boolean).map((line) => escapeBounded(line, 120)).join("<br>");

    return {
        invoice_number: escapeBounded(invoice.invoice_number || "", 60),
        client_name: escapeBounded(user.name || "", 120),
        client_email: escapeBounded(user.email || "", 120),
        client_address: clientAddress,
        items_table: buildItemsTable(items, currency),
        totals_table: buildTotalsTable(totalTTC, currency),
        vat_notice: buildVatNotice(),
        total_ht: formatMoney(totalHT, currency),
        vat_amount: formatMoney(vatAmount, currency),
        // Le taux était écrit en dur dans le libellé du template : au passage de
        // 7.7 % à 8.1 %, le montant aurait suivi la constante mais pas le texte
        // affiché à côté. La variable interdit qu'ils divergent.
        vat_rate: VAT_ENABLED ? VAT_RATE_LABEL : "0%",
        total_ttc: formatMoney(totalTTC, currency),
        status: statusLabel,
        due_date: formatDate(invoice.due_date),
        created_at: formatDate(invoice.created_at),
        company_name: escapeHtml(COMPANY.name),
        company_address: escapeHtml(COMPANY.address),
        company_vat: escapeHtml(COMPANY.vat),
    };
}

// ---------------------------------------------------------------------------
// Accès base de données
// ---------------------------------------------------------------------------

async function getInvoiceTemplate() {
    // Appelé aussi par l'aperçu admin, dont le rendu synchrone lit la devise
    // de repli : on la rafraîchit ici pour couvrir les deux chemins.
    await refreshFallbackCurrency();
    try {
        const result = await query("SELECT template_html FROM pdf_templates WHERE key = $1", ["invoice"]);
        if (result.rows[0] && result.rows[0].template_html) {
            return result.rows[0].template_html;
        }
    } catch (err) {
        // Table pdf_templates absente : on retombe sur le template par défaut
    }
    return DEFAULT_INVOICE_TEMPLATE;
}

async function saveInvoiceTemplate(templateHtml) {
    await query(
        `INSERT INTO pdf_templates (key, template_html, updated_at)
         VALUES ('invoice', $1, NOW())
         ON CONFLICT (key) DO UPDATE SET template_html = EXCLUDED.template_html, updated_at = NOW()`,
        [templateHtml]
    );
}

// ---------------------------------------------------------------------------
// Mini parseur HTML (sous-ensemble contrôlé, cf. DEFAULT_INVOICE_TEMPLATE)
// ---------------------------------------------------------------------------

function parseStyle(styleStr) {
    const style = {};
    if (!styleStr) return style;
    for (const decl of styleStr.split(";")) {
        const idx = decl.indexOf(":");
        if (idx === -1) continue;
        style[decl.slice(0, idx).trim().toLowerCase()] = decl.slice(idx + 1).trim();
    }
    return style;
}

function parseHtml(html) {
    const root = { tag: "root", style: {}, children: [] };
    const stack = [root];
    const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)\s*\/?>|([^<]+)/g;
    let m;
    while ((m = re.exec(html)) !== null) {
        if (m[4] !== undefined) {
            const text = decodeEntities(m[4]);
            if (text.trim() !== "") {
                stack[stack.length - 1].children.push({ tag: "#text", text, style: {}, children: [] });
            }
            continue;
        }
        const tag = m[2].toLowerCase();
        if (m[1] === "/") {
            for (let i = stack.length - 1; i > 0; i--) {
                if (stack[i].tag === tag) {
                    stack.length = i;
                    break;
                }
            }
            continue;
        }
        const attrs = m[3] || "";
        const styleMatch = /style\s*=\s*"([^"]*)"/.exec(attrs) || /style\s*=\s*'([^']*)'/.exec(attrs);
        const node = { tag, style: parseStyle(styleMatch ? styleMatch[1] : ""), children: [] };
        stack[stack.length - 1].children.push(node);
        if (tag !== "br" && tag !== "hr") {
            stack.push(node);
        }
    }
    return root;
}

// ---------------------------------------------------------------------------
// Renderer HTML -> pdfkit
// ---------------------------------------------------------------------------

const INLINE_TAGS = new Set(["#text", "span", "strong", "b", "em", "i", "u", "br"]);
const BASE_CTX = { color: "#1b1b1b", fontSize: 10, bold: false, align: "left" };
const TAG_TEXT_STYLES = {
    h1: { fontSize: 22, bold: true },
    h2: { fontSize: 16, bold: true },
    h3: { fontSize: 13, bold: true },
    th: { fontSize: 9, bold: true },
    td: { fontSize: 9 },
};

function textCtx(node, parentCtx) {
    const ctx = { ...parentCtx, ...(TAG_TEXT_STYLES[node.tag] || {}) };
    const st = node.style || {};
    if (st.color) ctx.color = st.color;
    if (st["font-size"]) {
        const size = parseFloat(st["font-size"]);
        if (size > 0) ctx.fontSize = size;
    }
    if (st["font-weight"]) ctx.bold = st["font-weight"] === "bold" || parseInt(st["font-weight"], 10) >= 600;
    if (st["text-align"]) ctx.align = st["text-align"];
    return ctx;
}

function parsePadding(value) {
    if (!value) return null;
    const parts = value.trim().split(/\s+/).map((v) => parseFloat(v) || 0);
    if (parts.length === 1) return [parts[0], parts[0], parts[0], parts[0]];
    if (parts.length === 2) return [parts[0], parts[1], parts[0], parts[1]];
    if (parts.length === 3) return [parts[0], parts[1], parts[2], parts[1]];
    return [parts[0], parts[1], parts[2], parts[3]];
}

function parseBorder(value) {
    if (!value || value === "none") return null;
    const m = /(\d+(?:\.\d+)?)px\s+solid\s+(#[0-9a-fA-F]{3,8})/.exec(value);
    if (!m) return null;
    return { width: parseFloat(m[1]), color: m[2] };
}

// Style de boîte propre au nœud (non hérité) : background, padding, border
function boxStyle(node) {
    const st = node.style || {};
    const defaultPadding = (node.tag === "td" || node.tag === "th") ? [5, 7, 5, 7] : [0, 0, 0, 0];
    return {
        background: st.background || st["background-color"] || null,
        padding: parsePadding(st.padding) || defaultPadding,
        border: parseBorder(st.border),
    };
}

function hasBlockChildren(node) {
    return node.children.some((child) => !INLINE_TAGS.has(child.tag));
}

function gapAfter(node) {
    const st = node.style || {};
    if (st["margin-bottom"]) {
        const v = parseFloat(st["margin-bottom"]);
        if (!isNaN(v)) return v;
    }
    if (node.tag === "table") return 12;
    if (node.tag === "hr") return 8;
    if (node.tag === "h1" || node.tag === "h2" || node.tag === "h3") return 4;
    return 8;
}

function collectRuns(node, ctx, runs) {
    if (node.tag === "#text") {
        runs.push({ text: node.text, color: ctx.color, fontSize: ctx.fontSize, bold: ctx.bold });
        return;
    }
    if (node.tag === "br") {
        runs.push({ text: "\n", color: ctx.color, fontSize: ctx.fontSize, bold: ctx.bold });
        return;
    }
    const childCtx = textCtx(node, ctx);
    for (const child of node.children) {
        collectRuns(child, childCtx, runs);
    }
}

function mergeRuns(runs) {
    const merged = [];
    for (const run of runs) {
        const last = merged[merged.length - 1];
        if (last && last.color === run.color && last.fontSize === run.fontSize && last.bold === run.bold) {
            last.text += run.text;
        } else {
            merged.push({ ...run });
        }
    }
    return merged.filter((run) => run.text !== "");
}

function measureInline(doc, runs, width) {
    const merged = mergeRuns(runs);
    if (merged.length === 0) return 0;
    const text = merged.map((run) => run.text).join("");
    const fontSize = Math.max(...merged.map((run) => run.fontSize));
    const bold = merged.some((run) => run.bold);
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(fontSize);
    return doc.heightOfString(text, { width, lineGap: 2 });
}

function renderInline(doc, runs, x, y, width, align) {
    const merged = mergeRuns(runs);
    merged.forEach((run, i) => {
        const opts = { width, align, lineGap: 2, continued: i < merged.length - 1 };
        doc.font(run.bold ? "Helvetica-Bold" : "Helvetica").fontSize(run.fontSize).fillColor(run.color);
        if (i === 0) doc.text(run.text, x, y, opts);
        else doc.text(run.text, opts);
    });
}

function tableRows(tableNode) {
    const rows = [];
    (function walk(node) {
        for (const child of node.children) {
            if (child.tag === "tr") rows.push(child);
            else walk(child);
        }
    })(tableNode);
    return rows;
}

function columnWidths(rows, tableWidth) {
    const firstRow = rows[0];
    if (!firstRow) return [];
    const cells = firstRow.children.filter((c) => c.tag === "td" || c.tag === "th");
    const widths = [];
    let remaining = tableWidth;
    let unspecified = 0;
    cells.forEach((cell, i) => {
        const w = cell.style.width;
        if (w && w.trim().endsWith("%")) {
            widths[i] = (parseFloat(w) / 100) * tableWidth;
            remaining -= widths[i];
        } else if (w && w.trim().endsWith("px")) {
            widths[i] = parseFloat(w);
            remaining -= widths[i];
        } else {
            widths[i] = null;
            unspecified++;
        }
    });
    if (unspecified > 0) {
        const each = Math.max(remaining, 0) / unspecified;
        for (let i = 0; i < widths.length; i++) {
            if (widths[i] === null) widths[i] = each;
        }
    }
    return widths;
}

function measureNode(doc, node, ctx, width) {
    if (node.tag === "hr") return 2;

    if (node.tag === "table") {
        const rows = tableRows(node);
        const widths = columnWidths(rows, width);
        let height = 0;
        for (const row of rows) {
            const cells = row.children.filter((c) => c.tag === "td" || c.tag === "th");
            let rowHeight = 0;
            cells.forEach((cell, i) => {
                rowHeight = Math.max(rowHeight, measureNode(doc, cell, ctx, widths[i] || width / Math.max(cells.length, 1)));
            });
            height += rowHeight;
        }
        return height;
    }

    // Conteneur (div, p, h1-h3, td, th, root...)
    const box = boxStyle(node);
    const innerWidth = Math.max(width - box.padding[1] - box.padding[3], 10);
    const ctx2 = textCtx(node, ctx);
    let contentHeight;
    if (node.tag === "#text" || !hasBlockChildren(node)) {
        const runs = [];
        collectRuns(node, ctx2, runs);
        contentHeight = measureInline(doc, runs, innerWidth);
    } else {
        contentHeight = 0;
        const blocks = node.children;
        blocks.forEach((child, i) => {
            contentHeight += measureNode(doc, child, ctx2, innerWidth);
            if (i < blocks.length - 1) contentHeight += gapAfter(child);
        });
    }
    return contentHeight + box.padding[0] + box.padding[2];
}

function renderNode(doc, node, ctx, x, y, width, bottomLimit) {
    if (node.tag === "hr") {
        const border = parseBorder(node.style.border) || { width: 1, color: "#1b1b1b" };
        doc.moveTo(x, y + 1).lineTo(x + width, y + 1).lineWidth(border.width).strokeColor(border.color).stroke();
        return 2;
    }

    if (node.tag === "table") {
        return renderTable(doc, node, ctx, x, y, width, bottomLimit);
    }

    const box = boxStyle(node);
    const height = measureNode(doc, node, ctx, width);
    if (box.background) {
        doc.rect(x, y, width, height).fill(box.background);
    }
    if (box.border) {
        doc.rect(x, y, width, height).lineWidth(box.border.width).strokeColor(box.border.color).stroke();
    }

    const innerX = x + box.padding[3];
    const innerWidth = Math.max(width - box.padding[1] - box.padding[3], 10);
    const ctx2 = textCtx(node, ctx);

    if (node.tag === "#text" || !hasBlockChildren(node)) {
        const runs = [];
        collectRuns(node, ctx2, runs);
        renderInline(doc, runs, innerX, y + box.padding[0], innerWidth, ctx2.align);
    } else {
        let cy = y + box.padding[0];
        const blocks = node.children;
        blocks.forEach((child, i) => {
            cy += renderNode(doc, child, ctx2, innerX, cy, innerWidth, bottomLimit);
            if (i < blocks.length - 1) cy += gapAfter(child);
        });
    }
    return height;
}

function renderTable(doc, tableNode, ctx, x, y, width, bottomLimit) {
    const rows = tableRows(tableNode);
    const widths = columnWidths(rows, width);
    const tableBorder = parseBorder(tableNode.style.border);
    let cy = y;

    for (const row of rows) {
        const cells = row.children.filter((c) => c.tag === "td" || c.tag === "th");
        let rowHeight = 0;
        cells.forEach((cell, i) => {
            rowHeight = Math.max(rowHeight, measureNode(doc, cell, ctx, widths[i] || width));
        });
        if (rowHeight === 0) continue;

        if (bottomLimit && cy + rowHeight > bottomLimit && cy > y) {
            doc.addPage();
            cy = doc.page.margins.top;
        }

        // Fond de ligne (zebra, etc.)
        const rowBackground = row.style.background || row.style["background-color"];
        if (rowBackground) {
            doc.rect(x, cy, width, rowHeight).fill(rowBackground);
        }

        let cellX = x;
        cells.forEach((cell, i) => {
            const cellWidth = widths[i] || width;
            const cellBox = boxStyle(cell);
            if (cellBox.background) {
                doc.rect(cellX, cy, cellWidth, rowHeight).fill(cellBox.background);
            }
            if (tableBorder) {
                doc.rect(cellX, cy, cellWidth, rowHeight).lineWidth(tableBorder.width).strokeColor(tableBorder.color).stroke();
            }
            // Le fond et la bordure de la cellule sont déjà dessinés sur toute la hauteur de ligne
            const stripped = { ...cell, style: { ...cell.style } };
            delete stripped.style.background;
            delete stripped.style["background-color"];
            delete stripped.style.border;
            renderNode(doc, stripped, ctx, cellX, cy, cellWidth, bottomLimit);
            cellX += cellWidth;
        });
        cy += rowHeight;
    }
    return cy - y;
}

/**
 * Rend du HTML (sous-ensemble supporté) en PDF.
 * @param {string} html
 * @returns {Promise<Buffer>} buffer PDF
 */
function renderHtmlToPdf(html) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: "A4", margin: 50 });
        const chunks = [];
        doc.on("data", (chunk) => chunks.push(chunk));
        doc.on("end", () => resolve(Buffer.concat(chunks)));
        doc.on("error", reject);

        const root = parseHtml(html);
        const left = doc.page.margins.left;
        const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
        const bottomLimit = () => doc.page.height - doc.page.margins.bottom;
        let y = doc.page.margins.top;

        const blocks = root.children;
        blocks.forEach((child, i) => {
            const height = measureNode(doc, child, BASE_CTX, width);
            if (height === 0) return;
            if (y + height > bottomLimit() && y > doc.page.margins.top) {
                doc.addPage();
                y = doc.page.margins.top;
            }
            y += renderNode(doc, child, BASE_CTX, left, y, width, bottomLimit());
            if (i < blocks.length - 1) y += gapAfter(child);
        });

        doc.end();
    });
}

// ---------------------------------------------------------------------------
// API publique
// ---------------------------------------------------------------------------

/**
 * Génère un PDF de facture à partir du template personnalisable (table pdf_templates).
 * @param {object} invoice - ligne de la table invoices (amount considéré TTC)
 * @param {object} user - ligne de la table users (client)
 * @param {Array} items - articles [{ name, price, quantity? }]
 * @returns {Promise<Buffer>} buffer PDF
 */
async function generateInvoicePdf(invoice, user, items = []) {
    // Point d'entrée asynchrone : on en profite pour rafraîchir la devise de
    // repli avant le rendu, qui est ensuite entièrement synchrone.
    await refreshFallbackCurrency();
    const template = await getInvoiceTemplate();
    const html = renderTemplate(template, buildTemplateData(invoice, user, items));
    return renderHtmlToPdf(html);
}

// Données d'exemple pour la prévisualisation admin
const SAMPLE_INVOICE = {
    invoice_number: "INV-2026-0001",
    amount: 35.0,
    // La prévisualisation admin doit montrer la devise réellement configurée,
    // pas une valeur d'exemple qui laisserait croire à une facture en CHF.
    get currency() { return fallbackCurrency; },
    status: "unpaid",
    due_date: new Date(Date.now() + 14 * 24 * 3600 * 1000),
    created_at: new Date(),
};
const SAMPLE_USER = {
    name: "Client Démo",
    email: "client@demo.ch",
    company: "Démo Sàrl",
    address: "Rue du Lac 42",
    postal_code: "1003",
    city: "Lausanne",
    country: "Suisse",
    vat_number: "CHE-123.456.789",
};
const SAMPLE_ITEMS = [
    { name: "Minecraft Pro — 1 mois", price: 30.0, quantity: 1 },
    { name: "Sauvegardes automatiques — 1 mois", price: 5.0, quantity: 1 },
];

/**
 * Rend le template avec des données d'exemple pour la prévisualisation navigateur.
 * @param {string} template
 * @returns {string} document HTML complet
 */
function buildInvoicePreviewHtml(template) {
    const body = renderTemplate(template, buildTemplateData(SAMPLE_INVOICE, SAMPLE_USER, SAMPLE_ITEMS));
    return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<style>
    body { font-family: Helvetica, Arial, sans-serif; color: #1b1b1b; font-size: 13px; margin: 24px; }
    h1, h2, h3, p { margin: 4px 0; }
    table { width: 100%; border-collapse: collapse; margin: 10px 0; }
    hr { border: none; border-top: 1px solid #1b1b1b; margin: 10px 0; }
</style>
</head>
<body>${body}</body>
</html>`;
}

module.exports = {
    generateInvoicePdf,
    getInvoiceTemplate,
    saveInvoiceTemplate,
    buildInvoicePreviewHtml,
    renderTemplate,
    buildTemplateData,
    renderHtmlToPdf,
    DEFAULT_INVOICE_TEMPLATE,
};
