'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env.local'), quiet: true });
require('dotenv').config({ path: path.resolve(__dirname, '../backend/.env'), quiet: true });
const { connectDatabase } = require('../backend/lib/database-connection');

async function main() {
    const migrations = [
        '028_chat_attachments.sql',
        '029_chat_attachment_atomic_put.sql',
    ];
    if (!process.argv.includes('--apply')) {
        console.log('Migraciones 028 y 029 preparadas: almacenamiento privado y cuotas atómicas de adjuntos. Usa --apply para aplicarlas.');
        return;
    }
    const database = await connectDatabase();
    if (!database) throw new Error('Se requiere una conexión PostgreSQL administrativa para aplicar las migraciones 028 y 029.');
    try {
        for (const migration of migrations) {
            const sql = await fs.readFile(path.resolve(__dirname, '../backend/db/migrations', migration), 'utf8');
            await database.query(sql);
            console.log(`Migración ${migration.slice(0, 3)} aplicada.`);
        }
    } finally {
        await database.end();
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
