export type DataSource = 'instance' | 'template';

export interface ProfileLink {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  url: string;
  icon: 'book' | 'github' | 'sparkles' | 'globe' | 'terminal';
  status: 'live' | 'building';
  badge?: string;
  command?: string;
}

export interface StarterPrompt {
  label: string;
  prompt: string;
}

export interface ProfileChatConfig {
  welcomeHeading: string;
  welcomeIntro: string;
  inputPlaceholder: string;
}

export interface PersonaModeOption {
  id: string;
  label: string;
  description?: string;
  chat?: Partial<ProfileChatConfig>;
  starterPrompts?: StarterPrompt[];
}

export interface ProfileFooterConfig {
  copyright?: string;
  icp?: string;
  icpUrl?: string;
  police?: string;
  policeUrl?: string;
  showStats?: boolean;
}

export interface ProfileConfig {
  site: {
    domain: string;
    title: string;
    description: string;
    subtitle: string;
    notice?: string;
    openSourceUrl?: string;
    openSourceLabel?: string;
    footer?: ProfileFooterConfig;
  };
  identity: {
    name: string;
    handle: string;
    monogram: string;
    roles: string[];
    bio: string;
    location: string;
    statusText: string;
  };
  chat: ProfileChatConfig;
  links: ProfileLink[];
  starterPrompts: StarterPrompt[];
}

export interface RuntimeStatus {
  mode: 'live' | 'demo';
  providerName: string;
  model: string;
  personaVersion: string;
  profileSource: DataSource;
  knowledgeSource: DataSource;
  memoryCounts: {
    total: number;
    facts: number;
    styles: number;
    embedded: number;
    siteFacts: number;
  };
}

export interface PublicSiteStats {
  totalPv: number;
  totalUv: number;
  todayPv: number;
  todayUv: number;
  totalChats: number;
}

export interface SiteSourceStatus {
  url: string;
  count: number;
  updatedAt: string | null;
}

export interface ChatAuditEntry {
  id: string;
  timestamp: string;
  visitorId: string;
  mode?: string;
  question: string;
  hitCount: number;
  topTopics: string[];
  retrievalMs: number;
  totalMs: number;
  status: 'ok' | 'error';
}

export interface DailyTrendPoint {
  date: string;
  pv: number;
  uv: number;
  chats: number;
  rateLimited: number;
}

export interface AdminOverviewData {
  runtime: RuntimeStatus;
  analytics: {
    summary: PublicSiteStats & {
      todayChats: number;
      totalRateLimited: number;
      todayRateLimited: number;
      dailyGlobalMax: number;
    };
    trend7d: DailyTrendPoint[];
    recentChats: ChatAuditEntry[];
  } | null;
  sources: SiteSourceStatus[];
  system: {
    uptimeSec: number;
    rssMb: number;
    heapUsedMb: number;
    embeddingModel: string;
    rateLimit: {
      windowMs: number;
      maxRequests: number;
      dailyIpMax: number;
      dailyGlobalMax: number;
    };
  };
}

export interface RetrievedMemory {
  id: string;
  type: 'fact' | 'style';
  topic: string;
  score: number;
  preview: string;
}

export interface UIMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  streaming?: boolean;
  error?: boolean;
  meta?: {
    mode: 'live' | 'demo';
    personaMode?: string;
    model: string;
    retrievalMs: number;
    memories: RetrievedMemory[];
  };
}
