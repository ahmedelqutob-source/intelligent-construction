import { useMemo, useRef, useState } from 'react';
import {
  Building2,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileUp,
  IdCard,
  Mail,
  MapPin,
  Network,
  Pencil,
  Phone,
  Plus,
  Search,
  ShieldCheck,
  Table2,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
  ZoomIn,
  ZoomOut,
  AlertTriangle,
  Sparkles,
} from 'lucide-react';
import type {
  OrgEntityGroup,
  OrgMemberStatus,
  PlatformState,
  ProjectOrgMember,
  ProposedOrgMember,
} from '../types/pmo.ts';
import { downloadApiBinaryFile } from '../utils/fileDownload.ts';
import { getContactInitials, readContactPhotoAsDataUrl } from '../utils/contactPhoto.ts';

export interface OrgMemberInputPayload {
  positionCode?: string;
  fullName: string;
  roleTitle: string;
  department: string;
  entityGroup: OrgEntityGroup;
  companyName: string;
  parentId?: string | null;
  email?: string;
  phone?: string;
  photoUrl?: string | null;
  photoDataUrl?: string;
  employmentNumber?: string;
  idNumber?: string;
  locationOrZone?: string;
  responsibilities?: string;
  approvalAuthority?: string;
  status: OrgMemberStatus;
}

export interface ParsedOrgUploadResponse {
  members: ProposedOrgMember[];
  warnings: string[];
  totalRowsRead: number;
  sourceType: 'Excel Import' | 'AI Extracted';
  sheetOrSourceName: string;
}

export interface ApplyOrgImportResponse {
  addedCount: number;
  updatedCount: number;
  totalCount: number;
  archivedKbDocId?: string;
}

interface ProjectOrganizationViewProps {
  state: PlatformState;
  onCreateMember: (payload: OrgMemberInputPayload) => Promise<ProjectOrgMember>;
  onUpdateMember: (id: string, payload: Partial<OrgMemberInputPayload>) => Promise<ProjectOrgMember>;
  onDeleteMember: (id: string) => Promise<void>;
  onParseUpload: (payload: { fileName: string; mimeType: string; dataUrl: string }) => Promise<ParsedOrgUploadResponse>;
  onApplyImport: (payload: {
    members: ProposedOrgMember[];
    mode: 'merge' | 'replace';
    sourceType: 'Excel Import' | 'AI Extracted';
    sourceFileName?: string;
    archiveToKb?: boolean;
    sourceFileDataUrl?: string;
    sourceFileMimeType?: string;
  }) => Promise<ApplyOrgImportResponse>;
  onSyncContacts: (memberIds?: string[]) => Promise<{ addedCount: number; totalContacts: number }>;
}

const ENTITY_GROUPS: OrgEntityGroup[] = [
  'Owner / Client',
  'PMO / PMC',
  'Design Consultant',
  'Supervision Consultant',
  'Main Contractor',
  'Subcontractor / Specialist',
  'Authority / Third Party',
];

const ENTITY_SHORT_LABEL: Record<OrgEntityGroup, string> = {
  'Owner / Client': 'Owner',
  'PMO / PMC': 'PMO / PMC',
  'Design Consultant': 'Design',
  'Supervision Consultant': 'Supervision',
  'Main Contractor': 'Main Contractor',
  'Subcontractor / Specialist': 'Subcontractor',
  'Authority / Third Party': 'Authority',
};

const ENTITY_ACCENT_TEXT: Record<OrgEntityGroup, string> = {
  'Owner / Client': 'text-indigo-700',
  'PMO / PMC': 'text-blue-700',
  'Design Consultant': 'text-violet-700',
  'Supervision Consultant': 'text-teal-700',
  'Main Contractor': 'text-amber-700',
  'Subcontractor / Specialist': 'text-slate-700',
  'Authority / Third Party': 'text-rose-700',
};

const STATUS_TEXT_CLASS: Record<OrgMemberStatus, string> = {
  Active: 'text-emerald-700',
  Mobilizing: 'text-amber-700',
  Vacant: 'text-rose-700',
};

interface OrgTreeNode {
  member: ProjectOrgMember;
  children: OrgTreeNode[];
  depth: number;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

function collectDescendantIds(members: ProjectOrgMember[], rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  const childrenByParent = new Map<string, string[]>();
  for (const m of members) {
    if (m.parentId) {
      const list = childrenByParent.get(m.parentId) ?? [];
      list.push(m.id);
      childrenByParent.set(m.parentId, list);
    }
  }
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!result.has(childId)) {
        result.add(childId);
        queue.push(childId);
      }
    }
  }
  return result;
}

function buildOrgForest(members: ProjectOrgMember[]): { roots: OrgTreeNode[]; maxDepth: number } {
  const byId = new Map(members.map((m) => [m.id, m]));
  const childrenMap = new Map<string | null, ProjectOrgMember[]>();

  for (const m of members) {
    const validParent = m.parentId && m.parentId !== m.id && byId.has(m.parentId) ? m.parentId : null;
    const list = childrenMap.get(validParent) ?? [];
    list.push(m);
    childrenMap.set(validParent, list);
  }

  let maxDepth = 0;
  const visited = new Set<string>();

  function buildNode(member: ProjectOrgMember, depth: number): OrgTreeNode {
    visited.add(member.id);
    if (depth > maxDepth) maxDepth = depth;
    const rawChildren = childrenMap.get(member.id) ?? [];
    const children: OrgTreeNode[] = [];
    for (const c of rawChildren) {
      if (!visited.has(c.id)) {
        children.push(buildNode(c, depth + 1));
      }
    }
    return { member, children, depth };
  }

  const roots: OrgTreeNode[] = [];
  for (const top of childrenMap.get(null) ?? []) {
    if (!visited.has(top.id)) {
      roots.push(buildNode(top, 1));
    }
  }
  // Safety net: any disconnected cyclic records still appear as roots
  for (const m of members) {
    if (!visited.has(m.id)) {
      roots.push(buildNode(m, 1));
    }
  }

  return { roots, maxDepth };
}

function getReportingChain(members: ProjectOrgMember[], memberId: string): ProjectOrgMember[] {
  const byId = new Map(members.map((m) => [m.id, m]));
  const chain: ProjectOrgMember[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(memberId);
  while (cursor && !seen.has(cursor.id)) {
    chain.unshift(cursor);
    seen.add(cursor.id);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return chain;
}

const EMPTY_FORM: OrgMemberInputPayload = {
  positionCode: '',
  fullName: '',
  roleTitle: '',
  department: '',
  entityGroup: 'PMO / PMC',
  companyName: '',
  parentId: null,
  email: '',
  phone: '',
  photoUrl: null,
  photoDataUrl: undefined,
  employmentNumber: '',
  idNumber: '',
  locationOrZone: '',
  responsibilities: '',
  approvalAuthority: '',
  status: 'Active',
};

export function ProjectOrganizationView({
  state,
  onCreateMember,
  onUpdateMember,
  onDeleteMember,
  onParseUpload,
  onApplyImport,
  onSyncContacts,
}: ProjectOrganizationViewProps) {
  const members = useMemo(() => state.organizationStructure ?? [], [state.organizationStructure]);
  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const authorizedEmails = useMemo(
    () => new Set((state.emailContacts ?? []).map((c) => c.email.trim().toLowerCase())),
    [state.emailContacts]
  );

  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');
  const [searchQuery, setSearchQuery] = useState('');
  const [entityFilter, setEntityFilter] = useState<'All' | OrgEntityGroup>('All');
  const [statusFilter, setStatusFilter] = useState<'All' | OrgMemberStatus>('All');
  const [selectedId, setSelectedId] = useState<string | null>(() => members[0]?.id ?? null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [zoomScale, setZoomScale] = useState<number>(1);

  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [syncingContacts, setSyncingContacts] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Manual Entry / Edit Modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [formState, setFormState] = useState<OrgMemberInputPayload>(EMPTY_FORM);
  const [savingMember, setSavingMember] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  // Upload / Import Modal state
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadStep, setUploadStep] = useState<'select' | 'preview'>('select');
  const [parsingUpload, setParsingUpload] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [uploadedFileDataUrl, setUploadedFileDataUrl] = useState('');
  const [uploadedFileMimeType, setUploadedFileMimeType] = useState('');
  const [parsedResult, setParsedResult] = useState<ParsedOrgUploadResponse | null>(null);
  const [draftProposed, setDraftProposed] = useState<ProposedOrgMember[]>([]);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [archiveToKb, setArchiveToKb] = useState(true);
  const [applyingImport, setApplyingImport] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveSelectedId = useMemo(() => {
    if (selectedId && memberById.has(selectedId)) return selectedId;
    return members[0]?.id ?? null;
  }, [selectedId, memberById, members]);

  const selectedMember = effectiveSelectedId ? memberById.get(effectiveSelectedId) ?? null : null;

  const { roots: fullForest, maxDepth } = useMemo(() => buildOrgForest(members), [members]);

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (entityFilter !== 'All' && m.entityGroup !== entityFilter) return false;
      if (statusFilter !== 'All' && m.status !== statusFilter) return false;
      if (!q) return true;
      return (
        m.fullName.toLowerCase().includes(q) ||
        m.roleTitle.toLowerCase().includes(q) ||
        m.companyName.toLowerCase().includes(q) ||
        m.department.toLowerCase().includes(q) ||
        (m.positionCode || '').toLowerCase().includes(q) ||
        (m.email || '').toLowerCase().includes(q) ||
        (m.employmentNumber || '').toLowerCase().includes(q) ||
        (m.idNumber || '').toLowerCase().includes(q) ||
        (m.locationOrZone || '').toLowerCase().includes(q)
      );
    });
  }, [members, searchQuery, entityFilter, statusFilter]);

  const matchedIdSet = useMemo(() => new Set(filteredMembers.map((m) => m.id)), [filteredMembers]);
  const hasActiveFilter = searchQuery.trim().length > 0 || entityFilter !== 'All' || statusFilter !== 'All';

  const stats = useMemo(() => {
    const active = members.filter((m) => m.status === 'Active').length;
    const vacant = members.filter((m) => m.status === 'Vacant').length;
    const mobilizing = members.filter((m) => m.status === 'Mobilizing').length;
    const entities = new Set(members.map((m) => m.entityGroup)).size;
    const unsyncedEmails = members.filter((m) => {
      const email = (m.email || '').trim().toLowerCase();
      return Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !authorizedEmails.has(email));
    }).length;
    return { total: members.length, active, vacant, mobilizing, entities, unsyncedEmails };
  }, [members, authorizedEmails]);

  const directReportsOfSelected = useMemo(() => {
    if (!selectedMember) return [];
    return members.filter((m) => m.parentId === selectedMember.id);
  }, [members, selectedMember]);

  const selectedChain = useMemo(() => {
    if (!selectedMember) return [];
    return getReportingChain(members, selectedMember.id);
  }, [members, selectedMember]);

  const disallowedParentIds = useMemo(() => {
    if (!editingMemberId) return new Set<string>();
    return collectDescendantIds(members, editingMemberId);
  }, [members, editingMemberId]);

  const openAddModal = (presetParentId?: string | null) => {
    const parent = presetParentId ? memberById.get(presetParentId) : null;
    setEditingMemberId(null);
    setFormState({
      ...EMPTY_FORM,
      parentId: parent ? parent.id : null,
      entityGroup: parent ? parent.entityGroup : 'PMO / PMC',
      companyName: parent ? parent.companyName : '',
    });
    setFormError(null);
    setEditorOpen(true);
  };

  const openEditModal = (member: ProjectOrgMember) => {
    setEditingMemberId(member.id);
    setFormState({
      positionCode: member.positionCode || '',
      fullName: member.fullName,
      roleTitle: member.roleTitle,
      department: member.department,
      entityGroup: member.entityGroup,
      companyName: member.companyName,
      parentId: member.parentId ?? null,
      email: member.email || '',
      phone: member.phone || '',
      photoUrl: member.photoUrl || null,
      photoDataUrl: undefined,
      employmentNumber: member.employmentNumber || '',
      idNumber: member.idNumber || '',
      locationOrZone: member.locationOrZone || '',
      responsibilities: member.responsibilities || '',
      approvalAuthority: member.approvalAuthority || '',
      status: member.status,
    });
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSelectPhotoFile = async (file: File) => {
    setFormError(null);
    try {
      const dataUrl = await readContactPhotoAsDataUrl(file);
      setFormState((s) => ({ ...s, photoDataUrl: dataUrl }));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to load contact photo.');
    }
  };

  const handleSaveMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formState.roleTitle.trim() && !formState.fullName.trim()) {
      setFormError('Enter at least a Role Title or Full Name.');
      return;
    }
    setSavingMember(true);
    setFormError(null);
    try {
      const payload: OrgMemberInputPayload = {
        ...formState,
        positionCode: formState.positionCode?.trim() || undefined,
        fullName: formState.fullName.trim() || `TBD — ${formState.roleTitle.trim()}`,
        roleTitle: formState.roleTitle.trim() || 'Project Team Member',
        department: formState.department.trim() || 'General PMO',
        companyName: formState.companyName.trim() || 'Project Organization',
        parentId: formState.parentId || null,
        email: formState.email?.trim() || undefined,
        phone: formState.phone?.trim() || undefined,
        photoUrl: formState.photoDataUrl ? undefined : formState.photoUrl,
        photoDataUrl: formState.photoDataUrl,
        employmentNumber: formState.employmentNumber?.trim() || '',
        idNumber: formState.idNumber?.trim() || '',
        locationOrZone: formState.locationOrZone?.trim() || undefined,
        responsibilities: formState.responsibilities?.trim() || undefined,
        approvalAuthority: formState.approvalAuthority?.trim() || undefined,
      };
      if (editingMemberId) {
        const updated = await onUpdateMember(editingMemberId, payload);
        setSelectedId(updated.id);
        setFeedback({ kind: 'success', message: `Updated position: ${updated.roleTitle} (${updated.fullName}).` });
      } else {
        const created = await onCreateMember(payload);
        setSelectedId(created.id);
        if (created.parentId) {
          setCollapsedIds((prev) => {
            const next = new Set(prev);
            next.delete(created.parentId!);
            return next;
          });
        }
        setFeedback({ kind: 'success', message: `Added position: ${created.roleTitle} (${created.fullName}).` });
      }
      setEditorOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save organization position.');
    } finally {
      setSavingMember(false);
    }
  };

  const handleConfirmDelete = async (id: string) => {
    setDeletingId(id);
    try {
      const target = memberById.get(id);
      await onDeleteMember(id);
      setPendingDeleteId(null);
      if (selectedId === id) {
        setSelectedId(target?.parentId ?? null);
      }
      setFeedback({
        kind: 'success',
        message: `Removed ${target ? `${target.roleTitle} (${target.fullName})` : 'position'}. Direct reports were reassigned upward.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to remove position.',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleDownloadExcel = async (includeCurrent: boolean) => {
    setExportingExcel(true);
    setFeedback(null);
    try {
      const safeCode = (state.projectCode || 'PMO').replace(/[^a-zA-Z0-9_-]+/g, '_');
      const query = includeCurrent ? 'encoding=base64&includeCurrent=1' : 'encoding=base64';
      const fallback = includeCurrent
        ? `${safeCode}_Organization_Structure.xlsx`
        : `${safeCode}_Organization_Template.xlsx`;
      const result = await downloadApiBinaryFile({
        url: `/api/organization/excel-template?${query}`,
        fallbackFileName: fallback,
        expectedMimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        requireZipSignature: true,
      });
      setFeedback({
        kind: 'success',
        message: includeCurrent
          ? `Exported current organization structure (${result.fileName}).`
          : `Downloaded Excel template (${result.fileName}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to download Excel workbook.',
      });
    } finally {
      setExportingExcel(false);
    }
  };

  const handleSyncEmails = async (memberIds?: string[]) => {
    setSyncingContacts(true);
    setFeedback(null);
    try {
      const res = await onSyncContacts(memberIds);
      setFeedback({
        kind: 'success',
        message:
          res.addedCount > 0
            ? `Synced ${res.addedCount} organization email${res.addedCount === 1 ? '' : 's'} into the Authorized Email Directory (${res.totalContacts} total).`
            : 'All organization members with valid emails are already in the Authorized Email Directory.',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to sync emails to directory.',
      });
    } finally {
      setSyncingContacts(false);
    }
  };

  const openUploadModal = () => {
    setUploadStep('select');
    setUploadError(null);
    setParsedResult(null);
    setDraftProposed([]);
    setUploadedFileName('');
    setUploadedFileDataUrl('');
    setUploadedFileMimeType('');
    setImportMode(members.length === 0 ? 'replace' : 'merge');
    setArchiveToKb(true);
    setUploadModalOpen(true);
  };

  const processSelectedFile = async (file: File) => {
    setParsingUpload(true);
    setUploadError(null);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setUploadedFileName(file.name);
      setUploadedFileDataUrl(dataUrl);
      setUploadedFileMimeType(file.type || 'application/octet-stream');
      const parsed = await onParseUpload({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataUrl,
      });
      setParsedResult(parsed);
      setDraftProposed(parsed.members);
      setUploadStep('preview');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to read the uploaded organization file.');
    } finally {
      setParsingUpload(false);
    }
  };

  const handleCommitImport = async () => {
    if (draftProposed.length === 0) {
      setUploadError('Keep at least one row to import.');
      return;
    }
    setApplyingImport(true);
    setUploadError(null);
    try {
      const result = await onApplyImport({
        members: draftProposed,
        mode: importMode,
        sourceType: parsedResult?.sourceType ?? 'Excel Import',
        sourceFileName: uploadedFileName || undefined,
        archiveToKb,
        sourceFileDataUrl: archiveToKb ? uploadedFileDataUrl : undefined,
        sourceFileMimeType: archiveToKb ? uploadedFileMimeType : undefined,
      });
      setUploadModalOpen(false);
      setCollapsedIds(new Set());
      setFeedback({
        kind: 'success',
        message: `Applied organization structure (${result.addedCount} added, ${result.updatedCount} updated · ${result.totalCount} total positions)${
          result.archivedKbDocId ? ` · Archived to KB ${result.archivedKbDocId}` : ''
        }.`,
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to apply imported organization structure.');
    } finally {
      setApplyingImport(false);
    }
  };

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const collapseAll = () => {
    const parentIds = new Set<string>();
    for (const m of members) {
      if (m.parentId) parentIds.add(m.parentId);
    }
    // Keep top roots expanded so level-2 reports remain visible, collapse deeper branches
    const toCollapse = new Set<string>();
    const rootIds = new Set(fullForest.map((r) => r.member.id));
    for (const pid of parentIds) {
      if (!rootIds.has(pid)) toCollapse.add(pid);
    }
    setCollapsedIds(toCollapse.size > 0 ? toCollapse : parentIds);
  };

  const expandAll = () => setCollapsedIds(new Set());

  const nodeContainsMatch = (node: OrgTreeNode): boolean => {
    if (!hasActiveFilter) return true;
    if (matchedIdSet.has(node.member.id)) return true;
    return node.children.some((c) => nodeContainsMatch(c));
  };

  const renderTreeNode = (node: OrgTreeNode) => {
    if (hasActiveFilter && !nodeContainsMatch(node)) return null;

    const { member, children } = node;
    const visibleChildren = hasActiveFilter ? children.filter((c) => nodeContainsMatch(c)) : children;
    const isCollapsed = !hasActiveFilter && collapsedIds.has(member.id);
    const isSelected = effectiveSelectedId === member.id;
    const isDirectMatch = !hasActiveFilter || matchedIdSet.has(member.id);

    return (
      <div key={member.id} className="flex flex-col items-center">
        {/* Node Card */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => setSelectedId(member.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setSelectedId(member.id);
            }
          }}
          className={`w-60 rounded-lg border bg-white text-left transition-colors cursor-pointer select-none ${
            isSelected
              ? 'border-blue-600 ring-2 ring-blue-600/15'
              : 'border-slate-200 hover:border-slate-300'
          } ${!isDirectMatch ? 'opacity-55' : ''}`}
        >
          <div className="px-3.5 py-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className={`font-medium truncate ${ENTITY_ACCENT_TEXT[member.entityGroup]}`}>
                {ENTITY_SHORT_LABEL[member.entityGroup]}
              </span>
              <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-slate-400">
                {member.positionCode && <span>{member.positionCode}</span>}
                <span className={`font-sans font-medium ${STATUS_TEXT_CLASS[member.status]}`}>
                  {member.status !== 'Active' ? member.status : ''}
                </span>
              </div>
            </div>

            <div className="flex items-start gap-2.5">
              {member.photoUrl ? (
                <img
                  src={member.photoUrl}
                  alt={member.fullName}
                  className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0 mt-0.5"
                />
              ) : (
                <div className="w-9 h-9 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-[11px] font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  {getContactInitials(member.fullName)}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-900 leading-snug line-clamp-2">
                  {member.roleTitle}
                </div>
                <div className="text-xs text-slate-600 truncate mt-0.5">{member.fullName}</div>
              </div>
            </div>

            <div className="text-[11px] text-slate-500 truncate pt-1 border-t border-slate-100">
              <span>{member.companyName}</span>
              <span className="mx-1 text-slate-300" aria-hidden="true">·</span>
              <span>{member.department}</span>
            </div>
            {(member.employmentNumber || member.idNumber) && (
              <div className="text-[11px] font-mono tabular-nums text-slate-500 truncate">
                {member.employmentNumber ? `Emp ${member.employmentNumber}` : ''}
                {member.employmentNumber && member.idNumber ? ' · ' : ''}
                {member.idNumber ? `ID ${member.idNumber}` : ''}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-1.5">
                {children.length > 0 ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleCollapse(member.id);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-slate-500 hover:text-blue-700"
                    title={isCollapsed ? 'Expand direct reports' : 'Collapse direct reports'}
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                    {children.length} {children.length === 1 ? 'report' : 'reports'}
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-400 font-mono">Leaf role</span>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openAddModal(member.id);
                  }}
                  title={`Add subordinate under ${member.roleTitle}`}
                  aria-label={`Add subordinate under ${member.roleTitle}`}
                  className="p-1 text-slate-400 hover:text-blue-700 hover:bg-slate-100 rounded"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openEditModal(member);
                  }}
                  title={`Edit ${member.roleTitle}`}
                  aria-label={`Edit ${member.roleTitle}`}
                  className="p-1 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Orthogonal Connectors + Children */}
        {visibleChildren.length > 0 && !isCollapsed && (
          <div className="flex flex-col items-center">
            <div className="w-px h-5 bg-slate-300" />
            <div className="flex items-start">
              {visibleChildren.map((child, idx) => {
                const isFirst = idx === 0;
                const isLast = idx === visibleChildren.length - 1;
                const isOnly = visibleChildren.length === 1;
                return (
                  <div key={child.member.id} className="flex flex-col items-center px-2.5 relative">
                    {/* Top horizontal bridge across sibling columns */}
                    {!isOnly && (
                      <div className="w-full flex h-px">
                        <div className={`flex-1 h-px ${isFirst ? 'bg-transparent' : 'bg-slate-300'}`} />
                        <div className={`flex-1 h-px ${isLast ? 'bg-transparent' : 'bg-slate-300'}`} />
                      </div>
                    )}
                    <div className="w-px h-5 bg-slate-300" />
                    {renderTreeNode(child)}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Page Header & Actions */}
      <section className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
            <span>{state.projectCode}</span>
            <span aria-hidden="true">·</span>
            <span>Governance Organogram</span>
            {state.organizationMeta?.sourceFileName && (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate max-w-xs">Source: {state.organizationMeta.sourceFileName}</span>
              </>
            )}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Project Organization Structure
          </h1>
          <p className="text-sm text-slate-600 max-w-2xl">
            Manage project reporting lines across Client, PMO, Consultants, Main Contractor, and Subcontractors.
            Upload an Excel/CSV roster or org-chart PDF/image, or maintain positions manually.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex bg-white border border-slate-300 rounded-md p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('chart')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
                viewMode === 'chart' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Network className="w-3.5 h-3.5" />
              Org Chart
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
                viewMode === 'table' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              Roster Table
            </button>
          </div>

          <button
            type="button"
            disabled={exportingExcel}
            onClick={() => void handleDownloadExcel(members.length > 0)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-slate-500" />
            {exportingExcel ? 'Preparing Excel...' : members.length > 0 ? 'Export Excel' : 'Excel Template'}
          </button>

          <button
            type="button"
            onClick={openUploadModal}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5 text-blue-700" />
            Upload Structure
          </button>

          <button
            type="button"
            onClick={() => openAddModal(null)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Position
          </button>
        </div>
      </section>

      {/* Feedback Notice */}
      {feedback && (
        <div
          className={`px-4 py-3 rounded-lg border text-xs flex items-center justify-between gap-4 ${
            feedback.kind === 'success'
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
              : 'bg-red-50/70 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {feedback.kind === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss message"
            className="p-1 text-slate-500 hover:text-slate-900 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* KPI Summary Strip */}
      <section className="bg-white border border-slate-200 rounded-lg px-6 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-6 flex-1">
          <div>
            <div className="text-[11px] text-slate-500">Total Positions</div>
            <div className="mt-0.5 text-xl font-semibold font-mono tabular-nums text-slate-900">
              {stats.total}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Active Staff</div>
            <div className="mt-0.5 text-xl font-semibold font-mono tabular-nums text-emerald-700">
              {stats.active}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Vacant / Mobilizing</div>
            <div className="mt-0.5 text-xl font-semibold font-mono tabular-nums text-amber-700">
              {stats.vacant + stats.mobilizing}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Entities Represented</div>
            <div className="mt-0.5 text-xl font-semibold font-mono tabular-nums text-slate-900">
              {stats.entities}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Hierarchy Depth</div>
            <div className="mt-0.5 text-xl font-semibold font-mono tabular-nums text-slate-900">
              {maxDepth} {maxDepth === 1 ? 'level' : 'levels'}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 border-t lg:border-t-0 lg:border-l border-slate-200 pt-3 lg:pt-0 lg:pl-5">
          <button
            type="button"
            disabled={syncingContacts || members.length === 0}
            onClick={() => void handleSyncEmails()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70 disabled:opacity-50 whitespace-nowrap"
          >
            <Mail className="w-3.5 h-3.5" />
            {syncingContacts
              ? 'Syncing Emails...'
              : stats.unsyncedEmails > 0
                ? `Sync ${stats.unsyncedEmails} Email${stats.unsyncedEmails === 1 ? '' : 's'} to Directory`
                : 'Email Directory Synced'}
          </button>
        </div>
      </section>

      {/* Empty State */}
      {members.length === 0 ? (
        <section className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-4">
          <div className="w-11 h-11 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto">
            <Users className="w-5 h-5 text-slate-600" />
          </div>
          <div className="space-y-1 max-w-lg mx-auto">
            <h2 className="text-base font-semibold text-slate-900">No Project Organization Structure Yet</h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Define who leads each discipline and contractor package so the PMO Digital Twin and AI agents can route
              approvals, RFIs, NCRs, and progress communications to the right roles.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => openAddModal(null)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add First Position
            </button>
            <button
              type="button"
              onClick={openUploadModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5 text-blue-700" />
              Upload Org Chart / Excel
            </button>
            <button
              type="button"
              disabled={exportingExcel}
              onClick={() => void handleDownloadExcel(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Download Excel Template
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* Filter & Search Bar */}
          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by role, name, code, company, department, or zone..."
                  aria-label="Search organization members"
                  className="w-full pl-9 pr-8 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Filter by status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'All' | OrgMemberStatus)}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                >
                  <option value="All">All Statuses</option>
                  <option value="Active">Active</option>
                  <option value="Vacant">Vacant</option>
                  <option value="Mobilizing">Mobilizing</option>
                </select>

                {viewMode === 'chart' && (
                  <>
                    <button
                      type="button"
                      onClick={expandAll}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                    >
                      Expand All
                    </button>
                    <button
                      type="button"
                      onClick={collapseAll}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                    >
                      Collapse Branches
                    </button>
                    <div className="inline-flex items-center border border-slate-300 rounded-md bg-white">
                      <button
                        type="button"
                        onClick={() => setZoomScale((z) => Math.max(0.7, Number((z - 0.15).toFixed(2))))}
                        aria-label="Zoom out"
                        className="p-1.5 text-slate-600 hover:text-slate-900 border-r border-slate-200"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setZoomScale(1)}
                        className="px-2 py-1 text-[11px] font-mono tabular-nums text-slate-700 hover:text-blue-700"
                      >
                        {Math.round(zoomScale * 100)}%
                      </button>
                      <button
                        type="button"
                        onClick={() => setZoomScale((z) => Math.min(1.2, Number((z + 0.15).toFixed(2))))}
                        aria-label="Zoom in"
                        className="p-1.5 text-slate-600 hover:text-slate-900 border-l border-slate-200"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Entity Group Filter Row */}
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setEntityFilter('All')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                  entityFilter === 'All'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                All Entities ({members.length})
              </button>
              {ENTITY_GROUPS.map((group) => {
                const count = members.filter((m) => m.entityGroup === group).length;
                if (count === 0 && entityFilter !== group) return null;
                return (
                  <button
                    key={group}
                    type="button"
                    onClick={() => setEntityFilter(group)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                      entityFilter === group
                        ? 'bg-blue-700 text-white border-blue-700'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {ENTITY_SHORT_LABEL[group]} ({count})
                  </button>
                );
              })}
            </div>
          </section>

          {/* Main Workspace: Chart + Detail Panel OR Roster Table */}
          {viewMode === 'chart' ? (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              {/* Interactive Hierarchy Canvas */}
              <section className="xl:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50/50">
                  <div className="text-xs font-medium text-slate-700">
                    Interactive Reporting Hierarchy
                    <span className="ml-2 text-slate-500 font-mono tabular-nums">
                      ({filteredMembers.length} of {members.length} shown)
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Click any role to inspect · Scroll horizontally for wide trees
                  </div>
                </div>

                <div className="overflow-auto p-6 min-h-[520px] max-h-[720px] bg-slate-50/40">
                  {filteredMembers.length === 0 ? (
                    <div className="py-16 text-center text-xs text-slate-500 space-y-2">
                      <div>No positions match the current search or filter criteria.</div>
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery('');
                          setEntityFilter('All');
                          setStatusFilter('All');
                        }}
                        className="text-blue-700 font-medium hover:underline"
                      >
                        Reset filters
                      </button>
                    </div>
                  ) : (
                    <div
                      className="inline-flex min-w-full justify-center items-start gap-8 origin-top-left transition-transform"
                      style={{
                        transform: zoomScale === 1 ? undefined : `scale(${zoomScale})`,
                        transformOrigin: 'top left',
                      }}
                    >
                      {fullForest.map((rootNode) => renderTreeNode(rootNode))}
                    </div>
                  )}
                </div>
              </section>

              {/* Right-Hand Position Details Inspector */}
              <aside className="xl:col-span-4 bg-white border border-slate-200 rounded-lg">
                {selectedMember ? (
                  <div className="divide-y divide-slate-200">
                    <div className="p-5 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          {selectedMember.photoUrl ? (
                            <img
                              src={selectedMember.photoUrl}
                              alt={selectedMember.fullName}
                              className="w-12 h-12 rounded-full object-cover border border-slate-200 shrink-0"
                            />
                          ) : (
                            <div className="w-12 h-12 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-xs font-semibold flex items-center justify-center shrink-0">
                              {getContactInitials(selectedMember.fullName)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className={`font-medium ${ENTITY_ACCENT_TEXT[selectedMember.entityGroup]}`}>
                                {selectedMember.entityGroup}
                              </span>
                              {selectedMember.positionCode && (
                                <>
                                  <span aria-hidden="true" className="text-slate-300">·</span>
                                  <span className="font-mono text-slate-500">{selectedMember.positionCode}</span>
                                </>
                              )}
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className={`font-medium ${STATUS_TEXT_CLASS[selectedMember.status]}`}>
                                {selectedMember.status}
                              </span>
                            </div>
                            <h2 className="mt-1 text-base font-semibold text-slate-900">
                              {selectedMember.roleTitle}
                            </h2>
                            <div className="text-sm text-slate-700 mt-0.5">{selectedMember.fullName}</div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => openEditModal(selectedMember)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 shrink-0"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </button>
                      </div>

                      {/* Reporting Breadcrumb */}
                      {selectedChain.length > 1 && (
                        <div className="text-[11px] text-slate-500 leading-relaxed pt-2 border-t border-slate-100">
                          <span className="font-medium text-slate-600 mr-1">Chain:</span>
                          {selectedChain.map((node, idx) => (
                            <span key={node.id}>
                              {idx > 0 && <span className="mx-1 text-slate-300">/</span>}
                              <button
                                type="button"
                                onClick={() => setSelectedId(node.id)}
                                className={
                                  node.id === selectedMember.id
                                    ? 'font-semibold text-slate-900'
                                    : 'text-blue-700 hover:underline'
                                }
                              >
                                {node.roleTitle}
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Metadata Details */}
                    <div className="p-5 space-y-3 text-xs">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <div className="text-[11px] text-slate-500">Company / Organization</div>
                          <div className="mt-0.5 font-medium text-slate-900 flex items-center gap-1.5">
                            <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">{selectedMember.companyName}</span>
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500">Department / Discipline</div>
                          <div className="mt-0.5 font-medium text-slate-900 truncate">
                            {selectedMember.department}
                          </div>
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-slate-500">Reports To</div>
                        {selectedMember.parentId && memberById.get(selectedMember.parentId) ? (
                          <button
                            type="button"
                            onClick={() => setSelectedId(selectedMember.parentId!)}
                            className="mt-0.5 font-medium text-blue-700 hover:underline text-left"
                          >
                            {memberById.get(selectedMember.parentId)!.roleTitle} —{' '}
                            {memberById.get(selectedMember.parentId)!.fullName}
                          </button>
                        ) : (
                          <div className="mt-0.5 text-slate-600">Top-Level Executive / Root Position</div>
                        )}
                      </div>

                      {(selectedMember.email ||
                        selectedMember.phone ||
                        selectedMember.locationOrZone ||
                        selectedMember.employmentNumber ||
                        selectedMember.idNumber) && (
                        <div className="space-y-2 pt-2 border-t border-slate-100">
                          {(selectedMember.employmentNumber || selectedMember.idNumber) && (
                            <div className="grid grid-cols-2 gap-3 pb-1">
                              <div>
                                <div className="text-[11px] text-slate-500 flex items-center gap-1">
                                  <IdCard className="w-3 h-3 text-slate-400" />
                                  Employment #
                                </div>
                                <div className="mt-0.5 font-mono tabular-nums text-slate-800">
                                  {selectedMember.employmentNumber || '—'}
                                </div>
                              </div>
                              <div>
                                <div className="text-[11px] text-slate-500 flex items-center gap-1">
                                  <IdCard className="w-3 h-3 text-slate-400" />
                                  ID Number
                                </div>
                                <div className="mt-0.5 font-mono tabular-nums text-slate-800">
                                  {selectedMember.idNumber || '—'}
                                </div>
                              </div>
                            </div>
                          )}
                          {selectedMember.email && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 text-slate-700 min-w-0 truncate">
                                <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                <span className="truncate font-mono text-[11px]">{selectedMember.email}</span>
                              </span>
                              {authorizedEmails.has(selectedMember.email.trim().toLowerCase()) ? (
                                <span className="text-[11px] font-medium text-emerald-700 shrink-0">
                                  In Directory
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={syncingContacts}
                                  onClick={() => void handleSyncEmails([selectedMember.id])}
                                  className="text-[11px] font-medium text-blue-700 hover:underline shrink-0"
                                >
                                  Add to Directory
                                </button>
                              )}
                            </div>
                          )}
                          {selectedMember.phone && (
                            <div className="flex items-center gap-1.5 text-slate-700 font-mono text-[11px]">
                              <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span>{selectedMember.phone}</span>
                            </div>
                          )}
                          {selectedMember.locationOrZone && (
                            <div className="flex items-center gap-1.5 text-slate-700">
                              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span>{selectedMember.locationOrZone}</span>
                            </div>
                          )}
                        </div>
                      )}

                      {selectedMember.approvalAuthority && (
                        <div className="pt-2 border-t border-slate-100">
                          <div className="text-[11px] text-slate-500 flex items-center gap-1">
                            <ShieldCheck className="w-3.5 h-3.5 text-blue-700" />
                            Approval / Signing Authority
                          </div>
                          <div className="mt-0.5 text-slate-800 font-medium">
                            {selectedMember.approvalAuthority}
                          </div>
                        </div>
                      )}

                      {selectedMember.responsibilities && (
                        <div className="pt-2 border-t border-slate-100">
                          <div className="text-[11px] text-slate-500">Key Responsibilities</div>
                          <p className="mt-0.5 text-slate-700 leading-relaxed">
                            {selectedMember.responsibilities}
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Direct Reports */}
                    <div className="p-5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-xs font-semibold text-slate-900">
                          Direct Reports ({directReportsOfSelected.length})
                        </div>
                        <button
                          type="button"
                          onClick={() => openAddModal(selectedMember.id)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          Add Direct Report
                        </button>
                      </div>

                      {directReportsOfSelected.length === 0 ? (
                        <div className="text-xs text-slate-500">
                          No direct subordinates assigned to this role.
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                          {directReportsOfSelected.map((rep) => (
                            <button
                              key={rep.id}
                              type="button"
                              onClick={() => setSelectedId(rep.id)}
                              className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-slate-900 truncate">
                                  {rep.roleTitle}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {rep.fullName} · {rep.companyName}
                                </div>
                              </div>
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Footer Actions */}
                    <div className="px-5 py-3.5 bg-slate-50/50 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-500 font-mono">
                        Source: {selectedMember.source || 'Manual'}
                      </span>
                      {pendingDeleteId === selectedMember.id ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={deletingId === selectedMember.id}
                            onClick={() => void handleConfirmDelete(selectedMember.id)}
                            className="px-2.5 py-1 text-xs font-medium text-white bg-red-600 rounded hover:bg-red-700 disabled:opacity-50"
                          >
                            {deletingId === selectedMember.id ? 'Removing...' : 'Confirm Remove'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDeleteId(null)}
                            className="px-2 py-1 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded hover:bg-slate-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPendingDeleteId(selectedMember.id)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-800"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove Position
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="p-6 text-xs text-slate-500">
                    Select any role on the chart to inspect details and reporting lines.
                  </div>
                )}
              </aside>
            </div>
          ) : (
            /* High-Density Roster Table View */
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-600">
                      <th className="py-3 px-4">Position &amp; Person</th>
                      <th className="py-3 px-4">Entity &amp; Company</th>
                      <th className="py-3 px-4">Department</th>
                      <th className="py-3 px-4">Reports To</th>
                      <th className="py-3 px-4">Emp # &amp; ID #</th>
                      <th className="py-3 px-4">Contact &amp; Zone</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {filteredMembers.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-slate-500">
                          No organization positions match the current filter.
                        </td>
                      </tr>
                    ) : (
                      filteredMembers.map((m) => {
                        const manager = m.parentId ? memberById.get(m.parentId) : null;
                        return (
                          <tr
                            key={m.id}
                            className={`hover:bg-slate-50/80 ${
                              effectiveSelectedId === m.id ? 'bg-blue-50/30' : ''
                            }`}
                          >
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2.5">
                                {m.photoUrl ? (
                                  <img
                                    src={m.photoUrl}
                                    alt={m.fullName}
                                    className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                                  />
                                ) : (
                                  <div className="w-8 h-8 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-semibold flex items-center justify-center shrink-0">
                                    {getContactInitials(m.fullName)}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <div className="font-semibold text-slate-900">{m.roleTitle}</div>
                                  <div className="text-slate-600 mt-0.5 flex items-center gap-1.5">
                                    <span>{m.fullName}</span>
                                    {m.positionCode && (
                                      <>
                                        <span className="text-slate-300" aria-hidden="true">·</span>
                                        <span className="font-mono text-[11px] text-slate-500">{m.positionCode}</span>
                                      </>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <div className={`font-medium ${ENTITY_ACCENT_TEXT[m.entityGroup]}`}>
                                {ENTITY_SHORT_LABEL[m.entityGroup]}
                              </div>
                              <div className="text-slate-600 mt-0.5">{m.companyName}</div>
                            </td>
                            <td className="py-3 px-4 text-slate-700">{m.department}</td>
                            <td className="py-3 px-4">
                              {manager ? (
                                <div>
                                  <div className="font-medium text-slate-800">{manager.roleTitle}</div>
                                  <div className="text-[11px] text-slate-500">{manager.fullName}</div>
                                </div>
                              ) : (
                                <span className="text-slate-400">Top-Level Root</span>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-[11px] text-slate-700 whitespace-nowrap">
                              {m.employmentNumber && <div>Emp: {m.employmentNumber}</div>}
                              {m.idNumber && <div className="text-slate-500">ID: {m.idNumber}</div>}
                              {!m.employmentNumber && !m.idNumber && <span className="text-slate-400 font-sans">—</span>}
                            </td>
                            <td className="py-3 px-4">
                              {m.email && <div className="font-mono text-[11px] text-slate-700">{m.email}</div>}
                              {m.phone && <div className="font-mono text-[11px] text-slate-500">{m.phone}</div>}
                              {m.locationOrZone && (
                                <div className="text-[11px] text-slate-500">{m.locationOrZone}</div>
                              )}
                              {!m.email && !m.phone && !m.locationOrZone && (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <span className={`font-medium whitespace-nowrap ${STATUS_TEXT_CLASS[m.status]}`}>
                                {m.status}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openAddModal(m.id)}
                                  title="Add direct report"
                                  className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-slate-100 rounded"
                                >
                                  <UserPlus className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditModal(m)}
                                  title="Edit position"
                                  className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                {pendingDeleteId === m.id ? (
                                  <button
                                    type="button"
                                    disabled={deletingId === m.id}
                                    onClick={() => void handleConfirmDelete(m.id)}
                                    className="px-2 py-1 text-[11px] font-medium text-white bg-red-600 rounded hover:bg-red-700"
                                  >
                                    Confirm
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setPendingDeleteId(m.id)}
                                    title="Remove position"
                                    className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {/* Manual Entry / Edit Position Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {editingMemberId ? 'Edit Organization Position' : 'Add Organization Position'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Manual data entry for project roles, reporting hierarchy, and approval authority.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                aria-label="Close modal"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveMember} className="overflow-y-auto p-6 space-y-4 text-xs">
              {formError && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-red-800 font-medium">
                  {formError}
                </div>
              )}

              {/* Optional Contact Photo + Employment # + ID # Row */}
              <div className="p-3.5 rounded-md border border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center gap-4">
                <div className="flex items-center gap-3 shrink-0">
                  {formState.photoDataUrl || formState.photoUrl ? (
                    <img
                      src={formState.photoDataUrl || formState.photoUrl || ''}
                      alt={formState.fullName || 'Contact photo'}
                      className="w-12 h-12 rounded-full object-cover border border-slate-300 bg-white"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-white border border-slate-300 text-slate-500 text-xs font-semibold flex items-center justify-center">
                      {getContactInitials(formState.fullName || formState.roleTitle)}
                    </div>
                  )}
                  <div className="space-y-1">
                    <div className="font-medium text-slate-700">Contact Photo (Optional)</div>
                    <div className="flex items-center gap-2">
                      <input
                        ref={photoInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleSelectPhotoFile(f);
                          e.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => photoInputRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                      >
                        <Camera className="w-3 h-3" />
                        {formState.photoDataUrl || formState.photoUrl ? 'Change Photo' : 'Upload Photo'}
                      </button>
                      {(formState.photoDataUrl || formState.photoUrl) && (
                        <button
                          type="button"
                          onClick={() => setFormState((s) => ({ ...s, photoDataUrl: undefined, photoUrl: '' }))}
                          className="text-[11px] font-medium text-red-700 hover:underline"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Employment Number (Optional)</label>
                    <input
                      type="text"
                      value={formState.employmentNumber || ''}
                      onChange={(e) => setFormState((s) => ({ ...s, employmentNumber: e.target.value }))}
                      placeholder="e.g. EMP-2041"
                      className="w-full px-3 py-1.5 font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">ID Number (Optional)</label>
                    <input
                      type="text"
                      value={formState.idNumber || ''}
                      onChange={(e) => setFormState((s) => ({ ...s, idNumber: e.target.value }))}
                      placeholder="National ID / Iqama / Passport"
                      className="w-full px-3 py-1.5 font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                <div className="sm:col-span-5">
                  <label className="block font-medium text-slate-700 mb-1">Role / Position Title *</label>
                  <input
                    type="text"
                    required
                    value={formState.roleTitle}
                    onChange={(e) => setFormState((s) => ({ ...s, roleTitle: e.target.value }))}
                    placeholder="e.g. Resident Engineer (Civil & Structural)"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label className="block font-medium text-slate-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    value={formState.fullName}
                    onChange={(e) => setFormState((s) => ({ ...s, fullName: e.target.value }))}
                    placeholder="Leave blank if Vacant / TBD"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-medium text-slate-700 mb-1">Code</label>
                  <input
                    type="text"
                    value={formState.positionCode || ''}
                    onChange={(e) => setFormState((s) => ({ ...s, positionCode: e.target.value }))}
                    placeholder="PMO-01"
                    className="w-full px-3 py-2 font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Reports To (Direct Manager)</label>
                  <select
                    value={formState.parentId || ''}
                    onChange={(e) => setFormState((s) => ({ ...s, parentId: e.target.value || null }))}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  >
                    <option value="">None — Top-Level Root Position</option>
                    {members
                      .filter((m) => !disallowedParentIds.has(m.id))
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.positionCode ? `[${m.positionCode}] ` : ''}
                          {m.roleTitle} — {m.fullName}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">Entity Group</label>
                  <select
                    value={formState.entityGroup}
                    onChange={(e) => setFormState((s) => ({ ...s, entityGroup: e.target.value as OrgEntityGroup }))}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  >
                    {ENTITY_GROUPS.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Company / Firm</label>
                  <input
                    type="text"
                    value={formState.companyName}
                    onChange={(e) => setFormState((s) => ({ ...s, companyName: e.target.value }))}
                    placeholder="e.g. Horizon PMO Consultants"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Department / Discipline</label>
                  <input
                    type="text"
                    value={formState.department}
                    onChange={(e) => setFormState((s) => ({ ...s, department: e.target.value }))}
                    placeholder="e.g. Project Controls, QA/QC, MEP"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Position Status</label>
                  <select
                    value={formState.status}
                    onChange={(e) => setFormState((s) => ({ ...s, status: e.target.value as OrgMemberStatus }))}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  >
                    <option value="Active">Active</option>
                    <option value="Vacant">Vacant</option>
                    <option value="Mobilizing">Mobilizing</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    value={formState.email || ''}
                    onChange={(e) => setFormState((s) => ({ ...s, email: e.target.value }))}
                    placeholder="name@company.com"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={formState.phone || ''}
                    onChange={(e) => setFormState((s) => ({ ...s, phone: e.target.value }))}
                    placeholder="+971 50 000 0000"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Site Zone / Office</label>
                  <input
                    type="text"
                    list="org-site-zones-list"
                    value={formState.locationOrZone || ''}
                    onChange={(e) => setFormState((s) => ({ ...s, locationOrZone: e.target.value }))}
                    placeholder="e.g. Site PMO Office / Tower A"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                  <datalist id="org-site-zones-list">
                    <option value="Project-Wide / Head Office" />
                    <option value="Site PMO Office" />
                    <option value="Site Compound" />
                    {state.siteLocations.map((loc) => (
                      <option key={loc.id} value={loc.name} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Approval / Signing Authority</label>
                <input
                  type="text"
                  value={formState.approvalAuthority || ''}
                  onChange={(e) => setFormState((s) => ({ ...s, approvalAuthority: e.target.value }))}
                  placeholder="e.g. WIR / MAR Sign-Off, VO Review up to $500K, Stop-Work Authority"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Responsibilities &amp; Scope</label>
                <textarea
                  rows={2}
                  value={formState.responsibilities || ''}
                  onChange={(e) => setFormState((s) => ({ ...s, responsibilities: e.target.value }))}
                  placeholder="Key governance duties, deliverables, or work packages owned by this role..."
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingMember}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                >
                  {savingMember ? 'Saving...' : editingMemberId ? 'Save Changes' : 'Add Position'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Upload Organization Structure Modal */}
      {uploadModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="bg-white border border-slate-200 rounded-lg max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Upload Project Organization Structure</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Import from Excel/CSV/JSON or let AI extract hierarchy boxes directly from a PDF or image org chart.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUploadModalOpen(false)}
                aria-label="Close upload modal"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto p-6 space-y-5 flex-1">
              {uploadError && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                  {uploadError}
                </div>
              )}

              {uploadStep === 'select' ? (
                <div className="space-y-5">
                  {/* Excel Template Callout */}
                  <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                        <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                        Standard Excel / CSV Roster Template
                      </div>
                      <p className="text-xs text-slate-600">
                        Includes Position Code, Role Title, Full Name, Reports To, Entity Group, Company, Department,
                        Email, Phone, Site Zone, Approval Authority, Responsibilities, and Status.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={exportingExcel}
                      onClick={() => void handleDownloadExcel(false)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 shrink-0 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-700" />
                      {exportingExcel ? 'Preparing...' : 'Download Excel Template'}
                    </button>
                  </div>

                  {/* Dropzone */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragActive(false);
                      const dropped = e.dataTransfer.files?.[0];
                      if (dropped) void processSelectedFile(dropped);
                    }}
                    className={`border-2 border-dashed rounded-lg p-8 text-center transition-colors ${
                      dragActive ? 'border-blue-600 bg-blue-50/40' : 'border-slate-300 bg-white'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".xlsx,.xlsm,.csv,.json,.pdf,.png,.jpg,.jpeg,.webp,.txt,.md"
                      className="hidden"
                      onChange={(e) => {
                        const selected = e.target.files?.[0];
                        if (selected) void processSelectedFile(selected);
                        e.target.value = '';
                      }}
                    />

                    <div className="w-11 h-11 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto mb-3">
                      <FileUp className="w-5 h-5 text-blue-700" />
                    </div>

                    <div className="text-sm font-semibold text-slate-900">
                      {parsingUpload ? 'Parsing & extracting organization hierarchy...' : 'Drop your org chart file here'}
                    </div>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      Supports Excel (<span className="font-mono">.xlsx</span>), CSV (<span className="font-mono">.csv</span>),
                      JSON, PDF organograms (<span className="font-mono">.pdf</span>), diagram screenshots (<span className="font-mono">.png/.jpg/.webp</span>),
                      or text rosters (<span className="font-mono">.txt/.md</span>).
                    </p>

                    <div className="mt-4">
                      <button
                        type="button"
                        disabled={parsingUpload}
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        {parsingUpload ? 'Reading File...' : 'Select File to Upload'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                /* Preview & Review Step */
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                        {parsedResult?.sourceType === 'AI Extracted' ? (
                          <Sparkles className="w-4 h-4 text-blue-700" />
                        ) : (
                          <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                        )}
                        <span>
                          {draftProposed.length} positions ready from {uploadedFileName}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Review or edit any row below before committing. Reporting lines are matched automatically by Code, Role Title, or Name.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setUploadStep('select')}
                      className="text-xs font-medium text-blue-700 hover:underline self-start sm:self-center whitespace-nowrap"
                    >
                      Choose Different File
                    </button>
                  </div>

                  {parsedResult && parsedResult.warnings.length > 0 && (
                    <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                      <div className="font-semibold">Import Notes</div>
                      {parsedResult.warnings.map((w, i) => (
                        <div key={i}>• {w}</div>
                      ))}
                    </div>
                  )}

                  {/* Editable Preview Table */}
                  <div className="border border-slate-200 rounded-md overflow-x-auto max-h-[340px]">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                        <tr>
                          <th className="py-2 px-2.5 w-24">Code</th>
                          <th className="py-2 px-2.5 min-w-[160px]">Role Title</th>
                          <th className="py-2 px-2.5 min-w-[140px]">Full Name</th>
                          <th className="py-2 px-2.5 min-w-[120px]">Reports To</th>
                          <th className="py-2 px-2.5 min-w-[130px]">Entity</th>
                          <th className="py-2 px-2.5 min-w-[130px]">Company</th>
                          <th className="py-2 px-2.5 min-w-[110px]">Department</th>
                          <th className="py-2 px-2.5 min-w-[105px]">Emp #</th>
                          <th className="py-2 px-2.5 min-w-[115px]">ID #</th>
                          <th className="py-2 px-2.5 w-10" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {draftProposed.map((row, idx) => (
                          <tr key={idx} className="bg-white">
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={row.positionCode || ''}
                                onChange={(e) =>
                                  setDraftProposed((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, positionCode: e.target.value } : r))
                                  )
                                }
                                className="w-full px-2 py-1 font-mono text-[11px] border border-slate-200 rounded"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={row.roleTitle}
                                onChange={(e) =>
                                  setDraftProposed((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, roleTitle: e.target.value } : r))
                                  )
                                }
                                className="w-full px-2 py-1 text-xs font-medium border border-slate-200 rounded"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={row.fullName}
                                onChange={(e) =>
                                  setDraftProposed((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, fullName: e.target.value } : r))
                                  )
                                }
                                className="w-full px-2 py-1 text-xs border border-slate-200 rounded"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={row.reportsToRef || ''}
                                placeholder="Root"
                                onChange={(e) =>
                                  setDraftProposed((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, reportsToRef: e.target.value } : r))
                                  )
                                }
                                className="w-full px-2 py-1 text-xs border border-slate-200 rounded"
                              />
                            </td>
                            <td className="p-1.5">
                              <select
                                value={row.entityGroup}
                                onChange={(e) =>
                                  setDraftProposed((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, entityGroup: e.target.value as OrgEntityGroup } : r
                                    )
                                  )
                                }
                                className="w-full px-1.5 py-1 text-xs border border-slate-200 rounded bg-white"
                              >
                                {ENTITY_GROUPS.map((g) => (
                                  <option key={g} value={g}>
                                    {ENTITY_SHORT_LABEL[g]}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={row.companyName}
                                onChange={(e) =>
                                  setDraftProposed((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, companyName: e.target.value } : r))
                                  )
                                }
                                className="w-full px-2 py-1 text-xs border border-slate-200 rounded"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={row.department}
                                onChange={(e) =>
                                  setDraftProposed((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, department: e.target.value } : r))
                                  )
                                }
                                className="w-full px-2 py-1 text-xs border border-slate-200 rounded"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={row.employmentNumber || ''}
                                placeholder="Optional"
                                onChange={(e) =>
                                  setDraftProposed((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, employmentNumber: e.target.value } : r))
                                  )
                                }
                                className="w-full px-2 py-1 font-mono text-[11px] border border-slate-200 rounded"
                              />
                            </td>
                            <td className="p-1.5">
                              <input
                                type="text"
                                value={row.idNumber || ''}
                                placeholder="Optional"
                                onChange={(e) =>
                                  setDraftProposed((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, idNumber: e.target.value } : r))
                                  )
                                }
                                className="w-full px-2 py-1 font-mono text-[11px] border border-slate-200 rounded"
                              />
                            </td>
                            <td className="p-1.5 text-center">
                              <button
                                type="button"
                                onClick={() => setDraftProposed((prev) => prev.filter((_, i) => i !== idx))}
                                title="Remove row"
                                className="p-1 text-slate-400 hover:text-red-700"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Import Mode & Archive Options */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                    <div className="p-3.5 rounded-md border border-slate-200 space-y-2 text-xs">
                      <div className="font-semibold text-slate-900">Import Strategy</div>
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="org-import-mode"
                          checked={importMode === 'merge'}
                          onChange={() => setImportMode('merge')}
                          className="mt-0.5"
                        />
                        <span>
                          <strong className="text-slate-800">Merge with existing</strong> — Update matching codes/emails
                          and add new roles.
                        </span>
                      </label>
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="org-import-mode"
                          checked={importMode === 'replace'}
                          onChange={() => setImportMode('replace')}
                          className="mt-0.5"
                        />
                        <span>
                          <strong className="text-slate-800">Replace entire structure</strong> — Clear current roles and
                          use this uploaded chart.
                        </span>
                      </label>
                    </div>

                    <div className="p-3.5 rounded-md border border-slate-200 space-y-2 text-xs">
                      <div className="font-semibold text-slate-900">Knowledge Base Governance</div>
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={archiveToKb}
                          onChange={(e) => setArchiveToKb(e.target.checked)}
                          className="mt-0.5"
                        />
                        <span>
                          Archive the uploaded file into <strong className="text-slate-800">KB Folder 01 (Contract &amp; Governance)</strong>{' '}
                          as the controlled project organogram record.
                        </span>
                      </label>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setUploadModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              {uploadStep === 'preview' && (
                <button
                  type="button"
                  disabled={applyingImport || draftProposed.length === 0}
                  onClick={() => void handleCommitImport()}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                >
                  {applyingImport
                    ? 'Applying Structure...'
                    : `Apply ${draftProposed.length} Position${draftProposed.length === 1 ? '' : 's'}`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
