export type FeedbackCategory =
  | 'feature_request'
  | 'ui_ux'
  | 'missing_functionality'
  | 'bug'
  | 'performance'
  | 'android'
  | 'security'
  | 'calculation'
  | 'other';

export type FeedbackPriority = 'low' | 'medium' | 'high' | 'critical';

export type FeedbackStatus =
  | 'new'
  | 'under_review'
  | 'planned'
  | 'in_progress'
  | 'completed'
  | 'rejected';

export type FeedbackSource = 'web' | 'android';

export interface FeedbackAuditEntry {
  timestamp: string;
  actorId: string;
  actorName: string;
  action: string;
  fromStatus?: FeedbackStatus;
  toStatus?: FeedbackStatus;
  fromPriority?: FeedbackPriority;
  toPriority?: FeedbackPriority;
  note?: string;
}

export interface FeedbackAdditionalDetail {
  id: string;
  addedAt: string;
  message: string;
}

export type FeedbackDetailEntry = FeedbackAdditionalDetail;

export interface IImprovementRequest {
  id: string;
  requestNumber: string;
  userId: string;
  userDisplayName: string;
  title: string;
  description: string;
  originalMessage: string;
  category: FeedbackCategory;
  priority: FeedbackPriority;
  affectedModule: string;
  source: FeedbackSource;
  status: FeedbackStatus;
  adminNotes?: string;
  adminResponse?: string;
  supporterCount: number;
  supporterUserIds: string[];
  duplicateOfId?: string | null;
  additionalDetails?: FeedbackAdditionalDetail[];
  auditTrail: FeedbackAuditEntry[];
  encryptionKeyId?: string;
  encryptionVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ISupportMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  topic?: string;
  escalateToHuman?: boolean;
  aiUnavailable?: boolean;
}

export interface ISupportConversation {
  id: string;
  userId: string;
  messages: ISupportMessage[];
  expiresAt: string;
  encryptionKeyId?: string;
  encryptionVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface IAdminAuditLog {
  id: string;
  actorId: string;
  actorEmailMasked: string;
  action: string;
  targetType: string;
  targetId?: string;
  status: 'success' | 'denied' | 'error';
  summary: string;
  createdAt: string;
}

export interface IEmailOutboxRecord {
  id: string;
  eventKey: string;
  recipientMasked: string;
  subject: string;
  provider: 'gmail' | 'brevo';
  status: 'sent' | 'failed';
  messageId?: string;
  error?: string;
  createdAt: string;
}

export interface SuggestedFeedbackDraft {
  title: string;
  description: string;
  originalMessage: string;
  category: FeedbackCategory;
  priority: FeedbackPriority;
  affectedModule: string;
  isAmbiguous: boolean;
}

export interface DuplicateCandidateSummary {
  id: string;
  requestNumber: string;
  title: string;
  status: FeedbackStatus;
  category: FeedbackCategory;
  supporterCount: number;
  similarityScore: number;
}

export interface SupportChatResponse {
  success: boolean;
  reply: string;
  topic: string;
  groundedInDocs: boolean;
  escalateToHuman: boolean;
  aiUnavailable?: boolean;
  model: string;
  latencyMs: number;
  suggestionDraft: SuggestedFeedbackDraft | null;
  requiresConfirmation: boolean;
  duplicateCandidate: DuplicateCandidateSummary | null;
  conversation: ISupportMessage[];
}

export interface SupportStatusResponse {
  supportBotName: string;
  model: string;
  aiConfigured: boolean;
  supportNotificationConfigured: boolean;
  historyRetentionDays: number;
  disclaimer: string;
}

export interface AdminFeedbackMetrics {
  total: number;
  new: number;
  underReview: number;
  planned: number;
  inProgress: number;
  completed: number;
  rejected: number;
  bugs: number;
  features: number;
}
