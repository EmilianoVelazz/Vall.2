'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
require('dotenv').config({ path: path.resolve(__dirname, '../backend/.env'), quiet: true });
require('../backend/lib/tls-trust').configureSystemTrust();
const { GeminiProvider } = require('../backend/ai/providers/gemini-provider');
const { hybridSearch } = require('../backend/ai/vector-knowledge');
const { createServerClient } = require('../backend/lib/supabase-connection');

async function main() {
    const client = createServerClient();
    const table = await client.from('orion_knowledge_vectors').select('*', { count: 'exact', head: true });
    assert(!table.error && Number.isInteger(table.count), 'El índice debe responder con un conteo válido.');
    const query = 'transmisión del costo de maíz y soya a la ración porcina';
    const semantic = process.argv.includes('--semantic');
    const embedding = semantic ? await new GeminiProvider().embed({ text: query, taskType: 'RETRIEVAL_QUERY', outputDimensionality: 768 }) : null;
    if (semantic) assert.equal(embedding?.length, 768, 'El proveedor debe generar un vector válido.');
    const result = await hybridSearch(query, { queryEmbedding: embedding, limit: 5, allowRemote: true, domain: 'both' });
    assert(result.results.length > 0 && /^supabase_/.test(result.strategy), 'La consulta debe usar el almacén compartido.');
    if (semantic) assert(result.strategy === 'supabase_pgvector_rrf' && result.vectorMatches > 0, 'Debe haber coincidencias vectoriales reales.');
    const base = process.env.SUPABASE_URL.replace(/\/$/, '');
    const anonymous = await fetch(base + '/rest/v1/orion_knowledge_vectors?select=doc_key&limit=0', { signal: AbortSignal.timeout(10000) });
    assert([401, 403].includes(anonymous.status));
    const report = { checkedAt: new Date().toISOString(), connected: true, documents: table.count,
        semantic, queryDimensions: embedding?.length || 0, strategy: result.strategy, matches: result.results.length,
        vectorMatches: result.vectorMatches, anonymousDenied: true, privateUserDataSelected: false };
    const folder = path.resolve(__dirname, '../output/ml-validation-20261203');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'vector-restored.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
}
main().catch(error => { console.error('Validación del conocimiento compartido:', error.code || error.name); process.exitCode = 1; });
