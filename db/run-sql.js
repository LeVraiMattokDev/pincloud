require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { pool } = require("../config/database");

const file = process.argv[2];
if (!file) {
    console.error("Usage: node db/run-sql.js <file.sql>");
    process.exit(1);
}

const sql = fs.readFileSync(path.resolve(file), "utf-8");

pool.query(sql)
    .then(() => {
        console.log(`Executed ${file}`);
        process.exit(0);
    })
    .catch((err) => {
        console.error("Error executing SQL", err);
        process.exit(1);
    });
