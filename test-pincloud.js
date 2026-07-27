// Test complet de PinCloud
// Usage: node test-pincloud.js

const http = require("http");
const querystring = require("querystring");

const BASE_URL = "http://localhost:3000";
let results = { passed: 0, failed: 0, tests: [] };

function request(path, method, data, cookies) {
    return new Promise((resolve, reject) => {
        const postData = data ? querystring.stringify(data) : "";
        const req = http.request(
            {
                hostname: "localhost",
                port: 3000,
                path,
                method,
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded",
                    Cookie: cookies || "",
                },
            },
            (res) => {
                let body = "";
                res.on("data", (chunk) => (body += chunk));
                res.on("end", () => {
                    const setCookie = res.headers["set-cookie"] || [];
                    resolve({
                        status: res.statusCode,
                        body,
                        cookies: setCookie.map((c) => c.split(";")[0]).join("; "),
                        finalUrl: res.headers.location,
                    });
                });
            }
        );
        req.on("error", reject);
        if (postData) req.write(postData);
        req.end();
    });
}

function getCsrf(html) {
    const match = html.match(/name="_csrf" value="([^"]+)"/);
    return match ? match[1] : null;
}

async function login(email, password) {
    const page = await request("/login", "GET");
    const csrf = getCsrf(page.body);
    const res = await request("/login", "POST", { _csrf: csrf, email, password }, page.cookies);
    return res.cookies || page.cookies;
}

async function test(name, fn) {
    try {
        await fn();
        results.passed++;
        results.tests.push({ name, status: "PASS" });
        console.log(`✓ ${name}`);
    } catch (e) {
        results.failed++;
        results.tests.push({ name, status: "FAIL", error: e.message });
        console.log(`✗ ${name}: ${e.message}`);
    }
}

async function assert(condition, message) {
    if (!condition) throw new Error(message);
}

(async () => {
    console.log("=== Tests PinCloud ===\n");

    // Public pages
    await test("Home page returns 200", async () => {
        const res = await request("/", "GET");
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.body.includes("PinCloud"), "Home page missing PinCloud");
    });

    await test("404 for unknown page", async () => {
        const res = await request("/page-inexistante", "GET");
        assert(res.status === 404, `Expected 404, got ${res.status}`);
    });

    await test("Login page returns 200", async () => {
        const res = await request("/login", "GET");
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.body.includes("Connexion"), "Login page missing title");
    });

    await test("Register page returns 200", async () => {
        const res = await request("/register", "GET");
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Legal pages return 200", async () => {
        for (const page of ["/mentions-legales", "/cgv", "/confidentialite"]) {
            const res = await request(page, "GET");
            assert(res.status === 200, `Expected 200 for ${page}, got ${res.status}`);
        }
    });

    await test("Configurer page returns 200", async () => {
        const res = await request("/configurer", "GET");
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.body.includes("Durée"), "Configurer missing duration section");
    });

    // Auth
    let clientCookies, adminCookies, staffCookies;

    await test("Client login works", async () => {
        clientCookies = await login("client@demo.ch", "DemoClient2026!");
        assert(clientCookies.includes("pincloud.sid"), "No session cookie");
    });

    await test("Admin login works", async () => {
        adminCookies = await login("admin@pincloud.ch", "PinCloud2026!");
        assert(adminCookies.includes("pincloud.sid"), "No session cookie");
    });

    await test("Staff login works", async () => {
        staffCookies = await login("staff@demo.ch", "Staff2026!");
        assert(staffCookies.includes("pincloud.sid"), "No session cookie");
    });

    // Client pages
    await test("Client dashboard returns 200", async () => {
        const res = await request("/dashboard", "GET", null, clientCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Client profile returns 200", async () => {
        const res = await request("/profile", "GET", null, clientCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.body.includes("Mon profil"), "Profile missing title");
    });

    await test("Client invoices returns 200", async () => {
        const res = await request("/invoices", "GET", null, clientCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Client support returns 200", async () => {
        const res = await request("/support", "GET", null, clientCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    // Admin pages
    await test("Admin dashboard returns 200", async () => {
        const res = await request("/admin", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin users returns 200", async () => {
        const res = await request("/admin/users", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin offers returns 200", async () => {
        const res = await request("/admin/offers", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin offer edit returns 200", async () => {
        const res = await request("/admin/offers/1/edit", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.body.includes("Eggs du serveur Pterodactyl"), "Offer edit missing eggs section");
    });

    await test("Admin categories returns 200", async () => {
        const res = await request("/admin/categories", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin locations returns 200", async () => {
        const res = await request("/admin/locations", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin invoices returns 200", async () => {
        const res = await request("/admin/invoices", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin promo codes returns 200", async () => {
        const res = await request("/admin/promo-codes", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin tickets returns 200", async () => {
        const res = await request("/admin/tickets", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin settings returns 200", async () => {
        const res = await request("/admin/settings", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin PDF template returns 200", async () => {
        const res = await request("/admin/pdf-template", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    await test("Admin content returns 200", async () => {
        const res = await request("/admin/content", "GET", null, adminCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    // Staff restrictions
    await test("Staff cannot access offers (403)", async () => {
        const res = await request("/admin/offers", "GET", null, staffCookies);
        assert(res.status === 403, `Expected 403, got ${res.status}`);
    });

    await test("Staff can access tickets (200)", async () => {
        const res = await request("/admin/tickets", "GET", null, staffCookies);
        assert(res.status === 200, `Expected 200, got ${res.status}`);
    });

    // Security
    await test("CSRF protection on POST", async () => {
        const res = await request("/deploy", "POST", { offer_slug: "test" }, clientCookies);
        assert(res.status === 403, `Expected 403, got ${res.status}`);
    });

    await test("Client cannot access admin (302 or 403)", async () => {
        const res = await request("/admin", "GET", null, clientCookies);
        assert(res.status === 302 || res.status === 403, `Expected 302 or 403, got ${res.status}`);
    });

    // Summary
    console.log(`\n=== Résultats ===`);
    console.log(`Réussis: ${results.passed}`);
    console.log(`Échoués: ${results.failed}`);
    console.log(`Total: ${results.passed + results.failed}`);

    if (results.failed > 0) {
        console.log("\nTests échoués:");
        results.tests.filter((t) => t.status === "FAIL").forEach((t) => console.log(`  - ${t.name}: ${t.error}`));
        process.exit(1);
    } else {
        console.log("\nTous les tests passent !");
        process.exit(0);
    }
})().catch((e) => {
    console.error("Fatal error:", e);
    process.exit(1);
});
