export type WorkspaceSection =
  | 'overview'
  | 'organization'
  | 'collection'
  | 'capture'
  | 'meetings'
  | 'knowledge'
  | 'agents'
  | 'reasoning'
  | 'control'
  | 'reports';

export type InputCategoryCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I';

export interface ProjectInputCategory {
  code: InputCategoryCode;
  name: string;
  description: string;
  subtypes: string[];
  dailyCount: number;
  totalCount: number;
  lastReceived: string;
}

export type SourceGroup = 'Structured Inputs' | 'Unstructured Inputs' | 'Project Systems';

export interface DataSourceConnector {
  id: string;
  name: string;
  group: SourceGroup;
  protocol: string;
  status: 'Connected' | 'Syncing' | 'Attention';
  recordsIngested: number;
  lastSync: string;
  mappedCategories: InputCategoryCode[];
}

export type KBFolderNumber =
  | '01' | '02' | '03' | '04' | '05' | '06' | '07' | '08' | '09' | '10'
  | '11' | '12' | '13' | '14' | '15' | '16' | '17' | '18' | '19' | '20' | '21' | '22';

export interface KBFolder {
  number: KBFolderNumber;
  name: string;
  description: string;
}

export type DocumentStatus =
  | 'Approved'
  | 'Rejected'
  | 'Under Review'
  | 'Flagged'
  | 'Issued'
  | 'Superseded'
  | 'Duplicate'
  | 'Open';

export interface KBDocument {
  id: string;
  folderNumber: KBFolderNumber;
  folderName: string;
  title: string;
  classification: string;
  metadataSummary: string;
  revision: string;
  discipline: string;
  contractor: string;
  area: string;
  date: string;
  status: DocumentStatus;
  sourceChannel: string;
  inputCategory: InputCategoryCode;
  linkedAgents: string[];
  excerpt: string;
  fileUrl?: string;
  fileName?: string;
  fileSizeBytes?: number;
  fileMimeType?: string;
  localRelativePath?: string;
  textPreview?: string;
  baseCaseStatus?: 'Active Base Case' | 'Indexed Archive';
  supersededById?: string;
  isDuplicate?: boolean;
  duplicateOfKbRef?: string;
  duplicateOfTitle?: string;
  duplicateReason?: string;
  contentHash?: string;
  progressReported?: boolean;
  progressReportedAt?: string;
  progressEmailStatus?: 'Sent' | 'Skipped' | 'Failed';
  progressEmailId?: string;
  approvedBy?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  reviewNote?: string;
}

export interface DuplicateCaptureRecord {
  id: string;
  title: string;
  area: string;
  locationId?: string;
  intakeKbRef: string;
  duplicateOfTitle: string;
  duplicateOfKbRef?: string;
  reason: string;
  imageUrl: string;
  capturedAt: string;
  ingestionBatchId: string;
}

export type AgentLayerName =
  | 'Executive Layer'
  | 'Project Controls Layer'
  | 'Engineering Layer'
  | 'Construction Layer'
  | 'Governance Layer'
  | 'Stakeholder Layer';

export interface PMOAgent {
  id: string;
  name: string;
  layer: AgentLayerName;
  roleSummary: string;
  monitors: string[];
  anomaliesDetected: number;
  actionsIssued: number;
  currentFocus: string;
  autonomyMode: 'Autonomous' | 'Supervised';
}

export type BaselineDomain =
  | 'Scope Baseline'
  | 'Cost Baseline'
  | 'Schedule Baseline'
  | 'Quality Baseline'
  | 'Safety Baseline'
  | 'Resource Baseline'
  | 'Communication Baseline';

export interface ProjectBaseline {
  id: string;
  domain: BaselineDomain;
  artifacts: string[];
  baselineMetricLabel: string;
  baselineValue: string;
  currentActual: string;
  varianceText: string;
  status: 'Nominal' | 'Warning' | 'Critical';
  ownerAgent: string;
}

export interface SiteLocation {
  id: string;
  name: string;
  sector: string;
  level: string;
  defaultDiscipline: string;
  defaultContractor: string;
  viewpointHint?: string;
  zoneCode?: string;
  linkedDesignDocIds?: string[];
  linkedScheduleWbsIds?: string[];
  linkedScheduleActivityCodes?: string[];
  source?: 'AI Suggested' | 'Manual' | 'System Seed' | 'Excel Import';
  rationale?: string;
}

export interface ProposedZoneLocation {
  tempId: string;
  zoneCode: string;
  name: string;
  sector: string;
  level: string;
  defaultDiscipline: string;
  defaultContractor: string;
  viewpointHint?: string;
  linkedDesignDocIds: string[];
  linkedScheduleWbsIds: string[];
  linkedScheduleActivityCodes: string[];
  rationale: string;
  confidence: 'High' | 'Medium' | 'Low';
}

export type ScopeConformanceStatus =
  | 'In Scope'
  | 'Partial / Deviation'
  | 'Out-of-Scope / Unapproved'
  | 'Insufficient Baseline';

export type ScheduleAlignmentStatus =
  | 'On Schedule'
  | 'Behind Schedule'
  | 'Ahead of Schedule'
  | 'Insufficient Schedule';

export type ProjectControlVerdict =
  | 'Under Control'
  | 'Watch / Minor Variance'
  | 'Out of Control';

export type MaterialComplianceVerdict =
  | 'Approved Material'
  | 'Unapproved / Deviation'
  | 'Comparison Not Applicable (Missing Approved Material List)';

export type BoqComparisonVerdict =
  | 'Within BOQ Quantities'
  | 'Variance / Exceeds BOQ'
  | 'Comparison Not Applicable (Missing Project BOQ)';

export interface MaterialRecognitionItem {
  materialName: string;
  category: string;
  estimatedQuantity: string;
  unit: string;
  boqItemRef?: string;
  boqAuthorizedQty?: string;
  boqVarianceSummary?: string;
  approvedSpecRef?: string;
  complianceStatus: MaterialComplianceVerdict;
  notes?: string;
}

export interface MaterialTakeoffAssessment {
  evaluatedAt: string;
  boqAvailable: boolean;
  approvedMaterialsAvailable: boolean;
  boqDocRefs: string[];
  approvedMaterialDocRefs: string[];
  boqComparisonStatus: BoqComparisonVerdict;
  materialComplianceStatus: MaterialComplianceVerdict;
  missingDataNotice?: string;
  summary: string;
  recognizedMaterials: MaterialRecognitionItem[];
}

export interface ScopeScheduleCrossCheck {
  evaluatedAt: string;
  locationId?: string;
  locationName: string;
  scopeConformance: ScopeConformanceStatus;
  scopeSummary: string;
  outOfScopeFindings?: string;
  scheduleAlignment: ScheduleAlignmentStatus;
  scheduleVarianceDays?: number | null;
  scheduleSummary: string;
  matchedDrawingRefs: string[];
  matchedActivityCodes: string[];
  matchedWbsNames: string[];
  recommendedAction?: string;
  controlStatus?: ProjectControlVerdict;
  controlRationale?: string;
  kbEvidenceRefs?: string[];
}

export interface SiteVisualEvidence {
  id: string;
  title: string;
  mediaKind: 'image' | 'video';
  captureType: 'Site Photo' | 'Drone Survey' | '360° Scan' | 'Site Video';
  imageUrl: string;
  videoUrl?: string;
  locationId?: string;
  viewpointTag?: string;
  area: string;
  discipline: string;
  contractor: string;
  capturedAt: string;
  kbRef: string;
  baseCaseStatus?: 'Active Base Case' | 'Indexed Archive' | 'Unmatched Angle';
  isBaselineCapture?: boolean;
  needsBaseCaseReview?: boolean;
  contentHash?: string;
  beforeImageUrl?: string;
  beforeKbRef?: string;
  pendingBaseCaseId?: string;
  changeDetectionSummary?: string;
  baseCaseMatchReason?: string;
  baseCaseMatchConfidence?: 'High' | 'Medium' | 'Low' | 'Manual';
  intakeKbRef?: string;
  ingestionBatchId?: string;
  reportId?: string;
  progressReported?: boolean;
  progressReportedAt?: string;
  progressEmailStatus?: 'Sent' | 'Skipped' | 'Failed';
  progressEmailId?: string;
  progressEmailRecipients?: string[];
  progressEmailNote?: string;
  crossCheck?: ScopeScheduleCrossCheck;
  materialTakeoff?: MaterialTakeoffAssessment;
  controlStatus?: ProjectControlVerdict;
  controlRationale?: string;
  agentEvaluations: {
    agentName: string;
    question: string;
    finding: string;
    severity: 'Nominal' | 'Warning' | 'Critical';
  }[];
}

export interface AgentWorkspaceRecord {
  id: string;
  code: string;
  title: string;
  category: string;
  areaOrRef: string;
  metricOrImpact: string;
  owner: string;
  date: string;
  status: 'Open' | 'Active' | 'Critical' | 'Warning' | 'Nominal' | 'Closed';
}

export interface AgentWorkspaceData {
  agentId: string;
  workspaceTitle: string;
  registerLabel: string;
  columns: [string, string, string, string, string, string];
  records: AgentWorkspaceRecord[];
}

export interface ReasoningStep {
  stepOrder: number;
  agentName: string;
  layer: AgentLayerName;
  triggerSignal: string;
  crossSourceEvidence: string[];
  assessment: string;
  severity: 'Nominal' | 'Warning' | 'Critical';
}

export interface AutonomousTask {
  id: string;
  title: string;
  assignedTo: string;
  createdByAgent: string;
  priority: 'Critical' | 'High' | 'Standard';
  dueDate: string;
  status: 'Open' | 'In Progress' | 'Resolved';
  sourceEventId: string;
}

export interface AutonomousNotification {
  id: string;
  recipient: string;
  channel: string;
  subject: string;
  summary: string;
  severity: 'Critical' | 'Warning' | 'Info';
  createdByAgent: string;
  timestamp: string;
  acknowledged: boolean;
}

export interface ClarificationRequest {
  id: string;
  targetParty: string;
  refCode: string;
  question: string;
  contractClauseRef: string;
  requestedByAgent: string;
  dueDate: string;
  status: 'Sent' | 'Response Received' | 'Overdue';
}

export interface RegisterUpdate {
  id: string;
  registerName: 'Risk Register' | 'Delay & EOT Register' | 'Cost & VO Register' | 'Quality NCR Register' | 'Safety Action Register';
  recordCode: string;
  changeSummary: string;
  impactQuantification: string;
  updatedByAgent: string;
  timestamp: string;
  approvalState: 'Auto-Logged' | 'PMO Verified' | 'Approved' | 'Rejected';
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
}

export type TransactionCategory =
  | 'Approval'
  | 'Rejection'
  | 'Document Upload'
  | 'Progress Collection'
  | 'AI Evaluation'
  | 'Governance Action'
  | 'Project Config'
  | 'Email Dispatch'
  | 'Meeting Action'
  | 'WhatsApp Action'
  | 'KB Mirror Sync';

export interface TransactionAuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  actorType: 'User' | 'AI Agent' | 'System';
  category: TransactionCategory;
  action: string;
  targetType: string;
  targetId: string;
  targetTitle: string;
  decision?: string;
  details: string;
}

export interface ReasoningChain {
  id: string;
  eventTitle: string;
  incomingSource: string;
  inputCategory: InputCategoryCode;
  contractor: string;
  area: string;
  timestamp: string;
  rawPayload: string;
  executiveSummary: string;
  steps: ReasoningStep[];
  createdTaskIds: string[];
  createdNotificationIds: string[];
  createdClarificationIds: string[];
  createdRegisterIds: string[];
  isLiveAI?: boolean;
  crossCheck?: ScopeScheduleCrossCheck;
  materialTakeoff?: MaterialTakeoffAssessment;
  controlStatus?: ProjectControlVerdict;
  controlRationale?: string;
  progressReported?: boolean;
  progressReportedAt?: string;
  progressEmailStatus?: 'Sent' | 'Skipped' | 'Failed';
  progressEmailId?: string;
}

export type ReportCadence = 'Daily' | 'Weekly' | 'Monthly' | 'Real-Time';

export interface ExecutiveReport {
  id: string;
  cadence: ReportCadence;
  reportType: string;
  title: string;
  generatedAt: string;
  generatedBy: string;
  headlineStatus: 'Nominal' | 'Watch' | 'Action Required';
  summary: string;
  metrics: { label: string; value: string; delta: string }[];
  highlights: string[];
  progressReported?: boolean;
  progressReportedAt?: string;
  progressEmailSent?: boolean;
  progressEmailId?: string;
  progressEmailSentAt?: string;
  progressEmailRecipients?: string[];
  progressEmailNote?: string;
}

export interface ProgressEmailDispatchResult {
  status: 'sent' | 'skipped' | 'failed' | 'already_reported';
  recipients: string[];
  emailRecordId?: string;
  reportId?: string;
  message: string;
  reportedAt?: string;
}

export interface EmailContact {
  id: string;
  name: string;
  email: string;
  role: string;
  canTriggerActions: boolean;
  photoUrl?: string;
  employmentNumber?: string;
  idNumber?: string;
  addedAt: string;
}

export interface EmailGatewayConfig {
  fromName: string;
  defaultRecipients: string;
  autoPollEnabled: boolean;
  pollIntervalSeconds: number;
  autoReasonOnInbound: boolean;
  autoReplyEnabled?: boolean;
  autoSendSiteProgressEmail?: boolean;
  progressReportRecipients?: string;
  reportedProgressKeys?: string[];
  lastPollAt?: string;
  lastPollSummary?: string;
  lastError?: string;
  clearedBeforeEpochMs?: number;
  clearedMessageIds?: string[];
}

export interface EmailGatewayRuntimeStatus {
  configured: boolean;
  maskedEmail: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  providerLabel: string;
  missingEnvVars: string[];
  config: EmailGatewayConfig;
}

export interface EmailAttachmentInsight {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'video' | 'audio' | 'document' | 'calendar' | 'other';
  fileUrl: string;
  kbDocId?: string;
  evidenceId?: string;
  summaryOrTranscript?: string;
}

export interface EmailMessageRecord {
  id: string;
  direction: 'inbound' | 'outbound';
  messageId: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string[];
  from: string;
  to: string[];
  subject: string;
  bodyPreview: string;
  bodyFull?: string;
  timestamp: string;
  status: 'Ingested' | 'Sent' | 'Failed';
  attachmentNames?: string[];
  attachmentInsights?: EmailAttachmentInsight[];
  kbDocId?: string;
  reasoningChainId?: string;
  linkedReportId?: string;
  linkedMeetingId?: string;
  repliedMessageId?: string;
  replyEmailId?: string;
  replySkippedReason?: string;
  executedActionsSummary?: string[];
  error?: string;
}

export type MeetingPlatform =
  | 'Zoom'
  | 'Microsoft Teams'
  | 'Google Meet'
  | 'Webex'
  | 'Jitsi / WebRTC'
  | 'Other';

export type MeetingBotStatus =
  | 'Scheduled'
  | 'Joining'
  | 'Waiting in Lobby'
  | 'Admitted & Recording'
  | 'Blocked (Login/CAPTCHA)'
  | 'Completed'
  | 'Failed'
  | 'Cancelled';

export interface MeetingTranscriptSegment {
  id: string;
  timestamp: string;
  chunkIndex: number;
  text: string;
  summaryNote?: string;
}

export type MeetingBrowserMode = 'headless' | 'desktop';

export interface MeetingBotSettings {
  browserMode: MeetingBrowserMode;
  usePersistentProfile: boolean;
  preferredBrowser: 'auto' | 'chrome' | 'msedge' | 'chromium';
}

export interface MeetingBrowserCapabilities {
  platform: string;
  supportsDesktopBrowser: boolean;
  profileDir: string;
  defaultMode: MeetingBrowserMode;
}

export interface MeetingSession {
  id: string;
  title: string;
  platform: MeetingPlatform;
  joinUrl: string;
  botDisplayName: string;
  browserMode?: MeetingBrowserMode;
  organizerEmail?: string;
  organizerName?: string;
  scheduledStart?: string;
  scheduledEnd?: string;
  startedAt?: string;
  endedAt?: string;
  status: MeetingBotStatus;
  statusDetail: string;
  source: 'Email Invite' | 'Manual Join';
  sourceEmailId?: string;
  emailThreadId?: string;
  emailMessageId?: string;
  lastSnapshotUrl?: string;
  lastSnapshotAt?: string;
  recordingAudioUrl?: string;
  transcriptSegments: MeetingTranscriptSegment[];
  momKbDocId?: string;
  momSummary?: string;
  createdTaskIds?: string[];
  reasoningChainId?: string;
  emailedMinutesRecordId?: string;
}

export interface ProjectSummary {
  id: string;
  projectName: string;
  projectCode: string;
  createdAt: string;
  updatedAt: string;
  isBlankWorkspace?: boolean;
  kbDocCount: number;
  locationCount: number;
}

export type OrgEntityGroup =
  | 'Owner / Client'
  | 'PMO / PMC'
  | 'Design Consultant'
  | 'Supervision Consultant'
  | 'Main Contractor'
  | 'Subcontractor / Specialist'
  | 'Authority / Third Party';

export type OrgMemberStatus = 'Active' | 'Vacant' | 'Mobilizing';

export interface ProjectOrgMember {
  id: string;
  positionCode?: string;
  fullName: string;
  roleTitle: string;
  department: string;
  entityGroup: OrgEntityGroup;
  companyName: string;
  parentId?: string | null;
  email?: string;
  phone?: string;
  photoUrl?: string;
  employmentNumber?: string;
  idNumber?: string;
  locationOrZone?: string;
  responsibilities?: string;
  approvalAuthority?: string;
  status: OrgMemberStatus;
  source?: 'Manual' | 'Excel Import' | 'AI Extracted' | 'Seed';
  updatedAt: string;
}

export interface ProposedOrgMember {
  positionCode?: string;
  fullName: string;
  roleTitle: string;
  department: string;
  entityGroup: OrgEntityGroup;
  companyName: string;
  reportsToRef?: string;
  email?: string;
  phone?: string;
  photoUrl?: string;
  employmentNumber?: string;
  idNumber?: string;
  locationOrZone?: string;
  responsibilities?: string;
  approvalAuthority?: string;
  status: OrgMemberStatus;
}

export interface ProjectOrganizationMeta {
  sourceFileName?: string;
  sourceKbDocId?: string;
  lastUpdatedAt?: string;
  notes?: string;
}

export interface PlatformState {
  projectId?: string;
  projectName: string;
  projectCode: string;
  timeZone?: string;
  timeZoneMode?: 'auto' | 'manual';
  gpuRuntimeLabel: string;
  inputCategories: ProjectInputCategory[];
  connectors: DataSourceConnector[];
  kbFolders: KBFolder[];
  kbDocuments: KBDocument[];
  agents: PMOAgent[];
  agentWorkspaces: AgentWorkspaceData[];
  baselines: ProjectBaseline[];
  siteLocations: SiteLocation[];
  siteEvidence: SiteVisualEvidence[];
  organizationStructure?: ProjectOrgMember[];
  organizationMeta?: ProjectOrganizationMeta;
  reasoningChains: ReasoningChain[];
  tasks: AutonomousTask[];
  notifications: AutonomousNotification[];
  clarifications: ClarificationRequest[];
  registerUpdates: RegisterUpdate[];
  reports: ExecutiveReport[];
  emailGateway?: EmailGatewayConfig;
  emailContacts?: EmailContact[];
  emailMessages?: EmailMessageRecord[];
  meetingSessions?: MeetingSession[];
  meetingBotSettings?: MeetingBotSettings;
  whatsappGateway?: WhatsAppGatewayConfig;
  whatsappContacts?: WhatsAppContact[];
  whatsappMessages?: WhatsAppMessageRecord[];
  localKbMirror?: LocalKbMirrorSettings;
  transactionLog?: TransactionAuditEntry[];
}

export interface LocalKbMirrorSettings {
  serverMirrorEnabled: boolean;
  folderSubpath: string;
  includeCompanionNotes: boolean;
  skipDuplicates: boolean;
  lastSyncedAt?: string;
  lastSyncedDocCount?: number;
  lastSyncedBinaryCount?: number;
  lastError?: string;
}

export interface LocalKbMirrorRuntimeStatus {
  platform: string;
  allowedRootDir: string;
  customRootConfigured: boolean;
  resolvedTargetDir: string;
  directoryExists: boolean;
  syncing: boolean;
  settings: LocalKbMirrorSettings;
}

export type WhatsAppConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'qr_ready'
  | 'connected'
  | 'reconnecting'
  | 'error';

export interface WhatsAppContact {
  id: string;
  name: string;
  phone: string;
  normalizedPhone: string;
  role: string;
  allowAutoReply: boolean;
  canTriggerActions: boolean;
  receiveAlerts: boolean;
  photoUrl?: string;
  employmentNumber?: string;
  idNumber?: string;
  addedAt: string;
}

export interface WhatsAppGatewayConfig {
  autoReplyEnabled: boolean;
  autoIngestToKb: boolean;
  ignoreGroupMessages: boolean;
  autoConnectOnBoot: boolean;
  ignoredUnauthorizedCount?: number;
  lastMessageAt?: string;
  lastError?: string;
}

export interface WhatsAppMessageRecord {
  id: string;
  waMessageId?: string;
  direction: 'inbound' | 'outbound';
  phone: string;
  normalizedPhone: string;
  contactName?: string;
  body: string;
  mediaKind?: 'image' | 'audio' | 'document';
  mediaUrl?: string;
  mediaFileName?: string;
  timestamp: string;
  status: 'Ingested' | 'Replied' | 'Sent' | 'Blocked (Unauthorized)' | 'Muted (Auto-Reply Off)' | 'Failed';
  kbDocId?: string;
  executedActionsSummary?: string[];
  error?: string;
}

export interface WhatsAppRuntimeStatus {
  status: WhatsAppConnectionStatus;
  connectedPhone: string | null;
  connectedName: string | null;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  hasSavedSession: boolean;
  lastError: string | null;
  config: WhatsAppGatewayConfig;
}

export interface ChatExecutedAction {
  tool: string;
  summary: string;
  agentId: string;
  agentName: string;
  recordCode?: string;
  targetSection: WorkspaceSection;
}

export interface AvailableScheduleDoc {
  id: string;
  title: string;
  fileName?: string;
  revision: string;
  date: string;
  status: DocumentStatus;
  baseCaseStatus?: 'Active Base Case' | 'Indexed Archive';
  hasBinaryXer: boolean;
  isActive: boolean;
}

export interface ActiveScheduleWbsNode {
  wbsId: string;
  parentWbsId: string;
  shortName: string;
  name: string;
  seqNum: number;
  level: number;
  isRoot: boolean;
  totalActivities: number;
  completedCount: number;
  inProgressCount: number;
  notStartedCount: number;
  criticalCount: number;
  milestoneCount: number;
  minFloatDays: number | null;
  startDate: string;
  finishDate: string;
  progressPct: number;
}

export interface ActiveScheduleActivity {
  id: string;
  code: string;
  name: string;
  wbsId: string;
  wbsName: string;
  status: 'Complete' | 'Active' | 'Not Started';
  taskType: 'Activity' | 'Start Milestone' | 'Finish Milestone' | 'LOE' | 'WBS Summary';
  isMilestone: boolean;
  isCritical: boolean;
  drivingPath: boolean;
  totalFloatDays: number | null;
  freeFloatDays: number | null;
  origDurationDays: number;
  remainDurationDays: number;
  pct: number;
  startDate: string;
  finishDate: string;
  baselineStart: string;
  baselineFinish: string;
  predCount: number;
  succCount: number;
  constraintType: string;
}

export interface ActiveScheduleSummary {
  isValidXer: boolean;
  projectCode?: string;
  projectTitle?: string;
  dataDate?: string;
  planStart?: string;
  forecastFinish?: string;
  mustFinishBy?: string;
  overallProgressPct?: number;
  totalActivities: number;
  completedCount: number;
  inProgressCount: number;
  notStartedCount: number;
  milestoneCount: number;
  criticalCount: number;
  negativeFloatCount: number;
  relationshipCount: number;
  totalPlannedCost?: number;
  totalActualCost?: number;
  totalRemainingCost?: number;
  summaryExcerpt: string;
  metadataSummary: string;
}

export interface ActiveScheduleResponse {
  availableScheduleDocs: AvailableScheduleDoc[];
  activeDoc: {
    id: string;
    title: string;
    fileName?: string;
    fileUrl?: string;
    revision: string;
    date: string;
    status: DocumentStatus;
    contractor: string;
    sourceChannel: string;
    baseCaseStatus?: 'Active Base Case' | 'Indexed Archive';
    excerpt?: string;
    metadataSummary?: string;
    textPreview?: string;
  } | null;
  hasParsedXer: boolean;
  summary: ActiveScheduleSummary | null;
  wbsNodes: ActiveScheduleWbsNode[];
  timelineBounds: {
    minDate: string;
    maxDate: string;
  };
  scheduleBaseline: ProjectBaseline | null;
  activities: {
    items: ActiveScheduleActivity[];
    totalMatched: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface ZoningGraphDataResponse {
  drawings: Array<{
    id: string;
    folderNumber: KBFolderNumber;
    title: string;
    fileName?: string;
    revision: string;
    discipline: string;
    area: string;
    status: DocumentStatus;
    fileUrl?: string;
  }>;
  locations: SiteLocation[];
  hasParsedXer: boolean;
  scheduleTitle: string;
  dataDate: string;
  totalScheduleActivities: number;
  wbsById: Record<
    string,
    {
      wbsId: string;
      shortName: string;
      name: string;
      totalActivities: number;
      criticalCount: number;
      startDate: string;
      finishDate: string;
    }
  >;
  activitiesByCode: Record<
    string,
    {
      id: string;
      code: string;
      name: string;
      wbsId: string;
      wbsName: string;
      status: string;
      isCritical: boolean;
      isMilestone: boolean;
      totalFloatDays: number | null;
      startDate: string;
      finishDate: string;
    }
  >;
  unlinkedSampleActivities: Array<{
    id: string;
    code: string;
    name: string;
    wbsId: string;
    wbsName: string;
    status: string;
    isCritical: boolean;
    isMilestone: boolean;
    totalFloatDays: number | null;
    startDate: string;
    finishDate: string;
  }>;
  evidenceCountByLocation: Record<string, number>;
}

