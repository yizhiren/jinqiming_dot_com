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

export type ModeBackend = 'primary' | 'lora';

export interface PersonaModeOption {
  id: string;
  label: string;
  description?: string;
  chat?: Partial<ProfileChatConfig>;
  starterPrompts?: StarterPrompt[];
}

export interface PersonaModeConfig extends PersonaModeOption {
  backend?: ModeBackend;
  voiceStyle?: string[];
  catchphrases?: string[];
}

export interface PersonaConfig {
  version: string;
  name: string;
  identitySummary: string;
  defaultMode?: string;
  modes?: PersonaModeConfig[];
  voiceStyle: string[];
  catchphrases: string[];
  systemPromptTemplate: string;
}

export interface MemoryRecord {
  id: string;
  type: 'fact' | 'style';
  mode?: string;
  topic: string;
  tags?: string[];
  content?: string;
  userPrompt?: string;
  assistantReply?: string;
  timestamp?: string;
  embedding?: number[];
}

export interface RetrievedMemory {
  id: string;
  type: 'fact' | 'style';
  topic: string;
  score: number;
  preview: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface SiteSourceStatus {
  url: string;
  count: number;
  updatedAt: string | null;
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
