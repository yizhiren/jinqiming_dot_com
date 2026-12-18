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

export interface ProfileConfig {
  site: {
    domain: string;
    title: string;
    description: string;
    subtitle: string;
    notice?: string;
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
    model: string;
    retrievalMs: number;
    memories: RetrievedMemory[];
  };
}
