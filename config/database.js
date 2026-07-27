require("dotenv").config();
const { Pool } = require("pg");

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === "production" && !process.env.DATABASE_URL.includes("localhost")
        ? { rejectUnauthorized: false }
        : false,
});

pool.on("error", (err) => {
    console.error("Unexpected PostgreSQL error", err);
    process.exit(-1);
});

module.exports = {
    pool,
    query: (text, params) => pool.query(text, params),
};
