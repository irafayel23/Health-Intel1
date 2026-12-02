'use strict';

require('../config/security-config').loadEnvironment();
const mysql = require('mysql2/promise');
const { migrateForecastPopulation } = require('../services/forecast-preparedness');

async function run() {
    const host = process.env.DB_HOST || 'localhost';
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw Error('Local database required.');
    const db = await mysql.createConnection({
        host, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME || 'health_intel'
    });
    try {
        await migrateForecastPopulation(db);
        console.log('Local forecast population table is ready.');
    } finally {
        await db.end();
    }
}
run().catch(error => {
    console.error('Local forecast population migration failed:', error.code || error.message);
    process.exitCode = 1;
});
