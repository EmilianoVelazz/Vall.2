'use strict';
if (process.argv.includes('--offline')) process.env.NODE_ENV = 'test';
require('dotenv').config({ path: require('node:path').resolve(__dirname, '../backend/.env'), quiet: true });
require('dotenv').config({ path: require('node:path').resolve(__dirname, '../.env.local'), quiet: true });
require('../backend/lib/tls-trust').configureSystemTrust();

const { GeminiProvider } = require('../backend/ai/providers/gemini-provider');
const { buildDefaultKnowledgeCorpus, indexKnowledgeDocuments, getVectorIndexStats } = require('../backend/ai/vector-knowledge');

async function main() {
    const offlineOnly = process.argv.includes('--offline');
    const localOnly = process.argv.includes('--local-only');
    if (localOnly) process.env.VALL_ML_LOCAL_ONLY = 'true';
    const provider = !offlineOnly && !process.argv.includes('--reuse-embeddings') && process.env.GEMINI_API_KEY ? new GeminiProvider() : null;
    const corpus = buildDefaultKnowledgeCorpus();
    const result = await indexKnowledgeDocuments(corpus, {
        provider,
        persistSupabase: !offlineOnly && !localOnly,
        replaceExisting: process.argv.includes('--rebuild'),
        onProgress: localOnly ? state => { if (state.indexedCount % 20 === 0) console.log('[local knowledge]',JSON.stringify(state)); } : null,
        generateEmbeddings: Boolean(provider),
        requireRemote: process.argv.includes('--require-remote'),
    });
    const stats = getVectorIndexStats();
    console.log(JSON.stringify({ success: true, offlineOnly, localOnly, ...result, stats }, null, 2));
}

main().catch(error => {
    console.error('Error indexando conocimiento vectorial:', error?.message || error);
    process.exitCode = 1;
});
