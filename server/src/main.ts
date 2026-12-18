import dotenv from 'dotenv';
import { AnalyticsStore } from './analytics.js';
import { createApp } from './app.js';
import { loadAppConfig, loadProfile } from './config.js';
import { syncRecordEmbeddings } from './embeddings.js';
import { KnowledgeEngine } from './rag.js';
import { createSiteFactSyncer } from './siteFacts.js';

dotenv.config();

const config = loadAppConfig();
const { profile, source: profileSource } = loadProfile(
  config.instanceDir,
  config.templatesDir
);
const knowledge = new KnowledgeEngine(config, profile.site.domain);
const analytics = new AnalyticsStore(config.cacheDir);

let embeddingChain: Promise<void> = Promise.resolve();
const scheduleEmbeddingSync = (): Promise<void> => {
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
  return embeddingChain;
};

const syncer = createSiteFactSyncer({
  ...config.factSites,
  cacheDir: config.cacheDir,
  onSynced: (facts) => {
    knowledge.setExternalFacts(facts);
    console.log(
      `[${profile.site.domain}] synced ${facts.length} site facts from ${config.factSites.urls.join(', ')}`
    );
    void scheduleEmbeddingSync();
  },
});

const app = createApp({
  config,
  profile,
  profileSource,
  knowledge,
  analytics,
  getSourceStats: () => syncer.getSourceStats(),
  triggerSync: async () => {
    const facts = await syncer.syncNow();
    await scheduleEmbeddingSync();
    return facts.length;
  },
});

app.listen(config.port, config.host, () => {
  const stats = knowledge.getStats();
  const mode = config.llm.apiKey ? 'live' : 'demo';
  console.log(
    `[${profile.site.domain}] listening on http://${config.host}:${config.port} | mode=${mode} | model=${config.llm.model} | profile=${profileSource} | memories=${stats.memoryCounts.total} (${stats.knowledgeSource})`
  );
  void scheduleEmbeddingSync();
});
