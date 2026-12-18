import dotenv from 'dotenv';
import { createApp } from './app.js';
import { loadAppConfig, loadProfile } from './config.js';
import { syncRecordEmbeddings } from './embeddings.js';
import { KnowledgeEngine } from './rag.js';
import { startSiteFactSync } from './siteFacts.js';

dotenv.config();

const config = loadAppConfig();
const { profile, source: profileSource } = loadProfile(
  config.instanceDir,
  config.templatesDir
);
const knowledge = new KnowledgeEngine(config, profile.site.domain);
const app = createApp({ config, profile, profileSource, knowledge });

let embeddingChain = Promise.resolve();
const scheduleEmbeddingSync = () => {
  embeddingChain = embeddingChain.then(async () => {
    const vectors = await syncRecordEmbeddings({
      records: knowledge.getRecords(),
      baseUrl: config.embedding.baseUrl,
      model: config.embedding.model,
      apiKey: config.embedding.apiKey,
      cacheDir: config.cacheDir,
    });
    const count = Object.keys(vectors).length;
    if (count > 0) {
      knowledge.setCachedEmbeddings(vectors);
      console.log(
        `[${profile.site.domain}] vector index ready: ${count}/${knowledge.getRecords().length} (${config.embedding.model})`
      );
    }
  });
};

app.listen(config.port, config.host, () => {
  const stats = knowledge.getStats();
  const mode = config.llm.apiKey ? 'live' : 'demo';
  console.log(
    `[${profile.site.domain}] listening on http://${config.host}:${config.port} | mode=${mode} | model=${config.llm.model} | profile=${profileSource} | memories=${stats.memoryCounts.total} (${stats.knowledgeSource})`
  );

  scheduleEmbeddingSync();
  startSiteFactSync({
    ...config.factSites,
    cacheDir: config.cacheDir,
    onSynced: (facts) => {
      knowledge.setExternalFacts(facts);
      console.log(
        `[${profile.site.domain}] synced ${facts.length} site facts from ${config.factSites.urls.join(', ')}`
      );
      scheduleEmbeddingSync();
    },
  });
});
