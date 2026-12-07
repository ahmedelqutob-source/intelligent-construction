import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Link2,
  MapPin,
  Plus,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import type {
  DuplicateCaptureRecord,
  ExecutiveReport,
  PlatformState,
  ProgressEmailDispatchResult,
  SiteLocation,
  SiteVisualEvidence,
} from '../types/pmo.ts';
import { MaterialTakeoffPanel } from './MaterialTakeoffPanel.tsx';
import { InlineProgressBar } from './OperationProgressBar.tsx';
import { finishOperation, startOperation, updateOperation } from '../utils/operationProgress.ts';
import { downloadApiBinaryFile } from '../utils/fileDownload.ts';

export interface VisualQueueItemPayload {
  title: string;
  locationId: string;
  viewpointTag?: string;
  area: string;
  discipline: string;
  contractor: string;
  captureType: 'Site Photo' | 'Drone Survey' | '360° Scan' | 'Site Video';
  fieldNote: string;
  mediaKind?: 'image' | 'video';
  mediaDataUrl?: string;
  keyframeDataUrl?: string;
  sessionRole?: 'auto' | 'unique' | 'duplicate';
  duplicateOfIndex?: number;
  duplicateOfTitle?: string;
  duplicateReason?: string;
  partLabel?: string;
}

interface SiteCaptureViewProps {
  mode?: 'pmo' | 'field';
  initialLocationId?: string;
  state: PlatformState;
  onIngestVisualBatch: (payload: {
    items: VisualQueueItemPayload[];
    uploadMode?: 'base_case' | 'change_detection';
    matchingMode?: 'auto' | 'manual';
    baseCaseEvidenceId?: string;
    defaultLocationId?: string;
    captureSource?: string;
  }) => Promise<{
    batchId: string;
    evidenceList: SiteVisualEvidence[];
    ignoredDuplicates?: DuplicateCaptureRecord[];
    report?: ExecutiveReport;
    emailDispatch?: ProgressEmailDispatchResult;
    warnings?: string[];
  }>;
  onCheckSessionDuplicates?: (payload: {
    items: {
      title: string;
      locationId: string;
      viewpointTag?: string;
      area: string;
      mediaDataUrl?: string;
      keyframeDataUrl?: string;
    }[];
    defaultLocationId?: string;
  }) => Promise<{
    items: {
      index: number;
      isDuplicate: boolean;
      duplicateOfIndex?: number;
      duplicateOfExistingKbRef?: string;
      duplicateOfExistingTitle?: string;
      partLabel: string;
      reason: string;
    }[];
  }>;
  onAnalyzeVisual: (evidenceId: string, note: string) => Promise<void>;
  onPromoteBaseCase?: (evidenceId: string) => Promise<void>;
  onCleanDuplicates?: (includeVisualAi?: boolean) => Promise<{
    duplicatesFound: number;
    cleanedEvidenceCount: number;
    cleanedKbCount: number;
  }>;
  onCreateLocation: (payload: {
    name: string;
    sector: string;
    level: string;
    defaultDiscipline: string;
    defaultContractor: string;
    viewpointHint?: string;
  }) => Promise<SiteLocation>;
  onDeleteLocation?: (locationId: string) => Promise<void>;
  onSuggestLocation: (payload: {
    mediaDataUrl?: string;
    keyframeDataUrl?: string;
    fileName?: string;
  }) => Promise<{
    locationId: string;
    locationName: string;
    confidence: string;
    reason: string;
  }>;
  onOpenZoningModal?: (mode: 'suggest' | 'manual' | 'excel', editingLocation?: SiteLocation | null) => void;
  onNavigateReports?: () => void;
  onEnterFieldMode?: (locationId?: string) => void;
  onExitFieldMode?: () => void;
}

interface QueuedMediaFile {
  localId: string;
  file: File;
  title: string;
  locationId: string;
  captureType: 'Site Photo' | 'Drone Survey' | '360° Scan' | 'Site Video';
  fieldNote: string;
  isVideo: boolean;
  previewDataUrl: string;
  keyframeDataUrl?: string;
  sessionStatus: 'unchecked' | 'unique' | 'duplicate';
  partLabel?: string;
  duplicateOfLocalId?: string;
  duplicateReason?: string;
}

const STANDARD_DISCIPLINES = [
  'Structural Steel',
  'Civil & Earthworks',
  'Mechanical / MEP',
  'Façade & Glazing',
  'Fire Protection & Life Safety',
  'Electrical & ELV',
  'Architecture & Finishes',
  'Multi-Discipline',
];

const STANDARD_CONTRACTORS = [
  'Helios Façade & Steel',
  'Apex Civil & Structural',
  'Vanguard MEP Systems',
  'Aegis Fire & MEP',
  'Meridian General Contracting',
  'Project Team',
];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

function compressImageToDataUrl(file: File, maxDim = 1024, quality = 0.8): Promise<string> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          readFileAsDataUrl(file).then(resolve, reject);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', quality);
        URL.revokeObjectURL(objectUrl);
        resolve(compressed);
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err instanceof Error ? err : new Error('Failed to process image.'));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Selected file could not be decoded as an image.'));
    };
    img.src = objectUrl;
  });
}

function extractVideoKeyframe(file: File): Promise<string | undefined> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.src = objectUrl;

    const cleanup = () => URL.revokeObjectURL(objectUrl);

    video.onloadeddata = () => {
      video.currentTime = Math.min(0.5, video.duration ? video.duration / 3 : 0);
    };
    video.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(960, video.videoWidth || 640);
        canvas.height = Math.round((canvas.width / (video.videoWidth || 640)) * (video.videoHeight || 360));
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          cleanup();
          resolve(dataUrl);
          return;
        }
      } catch {
        // Ignore frame capture errors
      }
      cleanup();
      resolve(undefined);
    };
    video.onerror = () => {
      cleanup();
      resolve(undefined);
    };
  });
}

export function SiteCaptureView({
  mode = 'pmo',
  initialLocationId,
  state,
  onIngestVisualBatch,
  onCheckSessionDuplicates,
  onAnalyzeVisual,
  onPromoteBaseCase,
  onCleanDuplicates,
  onCreateLocation,
  onDeleteLocation,
  onSuggestLocation,
  onOpenZoningModal,
  onNavigateReports,
  onEnterFieldMode,
  onExitFieldMode,
}: SiteCaptureViewProps) {
  const isField = mode === 'field';
  const locations = state.siteLocations ?? [];
  const [downloadingReportPdf, setDownloadingReportPdf] = useState(false);
  const [cleaningDuplicates, setCleaningDuplicates] = useState(false);
  const [cleanResultBanner, setCleanResultBanner] = useState<{ kind: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [promotingId, setPromotingId] = useState<string | null>(null);

  const initialMatchedLocation = useMemo(() => {
    if (initialLocationId) {
      const found = locations.find((l) => l.id === initialLocationId);
      if (found) return found;
    }
    return locations[0];
  }, [initialLocationId, locations]);

  // Controlled Indexing Form State
  const [selectedLocationId, setSelectedLocationId] = useState<string>(initialMatchedLocation?.id ?? '');
  const [discipline, setDiscipline] = useState<string>(initialMatchedLocation?.defaultDiscipline ?? STANDARD_DISCIPLINES[0]);
  const [contractor, setContractor] = useState<string>(initialMatchedLocation?.defaultContractor ?? STANDARD_CONTRACTORS[0]);
  const [viewpointTag, setViewpointTag] = useState('');
  const [defaultNote, setDefaultNote] = useState('');
  const [uploadMode, setUploadMode] = useState<'change_detection' | 'base_case'>('change_detection');
  const [manualCompareEnabled, setManualCompareEnabled] = useState(false);
  const [selectedBaseCaseId, setSelectedBaseCaseId] = useState<string>('');

  // Queue & File inputs
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [queuedFiles, setQueuedFiles] = useState<QueuedMediaFile[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ label: string; detail?: string; percent?: number } | null>(null);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [suggestingLocation, setSuggestingLocation] = useState(false);
  const [aiSuggestionNote, setAiSuggestionNote] = useState<string | null>(null);
  const [lastIngestionResult, setLastIngestionResult] = useState<{
    batchId: string;
    evidenceList: SiteVisualEvidence[];
    ignoredDuplicates?: DuplicateCaptureRecord[];
    report?: ExecutiveReport;
    emailDispatch?: ProgressEmailDispatchResult;
    warnings?: string[];
  } | null>(null);

  // Live Link & Location Manager State (PMO mode)
  const [linkScopeLocationId, setLinkScopeLocationId] = useState<string>('all');
  const [copiedLink, setCopiedLink] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [showQrModal, setShowQrModal] = useState(false);
  const [showLocationManager, setShowLocationManager] = useState(false);
  const [newLocName, setNewLocName] = useState('');
  const [newLocSector, setNewLocSector] = useState('');
  const [newLocLevel, setNewLocLevel] = useState('');
  const [newLocDiscipline, setNewLocDiscipline] = useState(STANDARD_DISCIPLINES[0]);
  const [newLocContractor, setNewLocContractor] = useState(STANDARD_CONTRACTORS[0]);
  const [newLocHint, setNewLocHint] = useState('');
  const [creatingLocation, setCreatingLocation] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);

  // Gallery & 7-Agent Inspector State (PMO mode)
  const [galleryLocationFilter, setGalleryLocationFilter] = useState<string>('all');
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string>(state.siteEvidence[0]?.id ?? '');
  const [inspectorNote, setInspectorNote] = useState('');
  const [analyzingVisual, setAnalyzingVisual] = useState(false);
  const [visualError, setVisualError] = useState<string | null>(null);

  // Keep selected location synced if URL param or locations list updates
  useEffect(() => {
    if (initialLocationId && locations.some((l) => l.id === initialLocationId)) {
      const target = locations.find((l) => l.id === initialLocationId)!;
      setSelectedLocationId(target.id);
      setDiscipline(target.defaultDiscipline);
      setContractor(target.defaultContractor);
    } else if (!selectedLocationId && locations[0]) {
      setSelectedLocationId(locations[0].id);
      setDiscipline(locations[0].defaultDiscipline);
      setContractor(locations[0].defaultContractor);
    }
  }, [initialLocationId, locations, selectedLocationId]);

  const selectedLocation = locations.find((l) => l.id === selectedLocationId) ?? locations[0];

  const handleSelectSessionLocation = (locId: string) => {
    setSelectedLocationId(locId);
    setAiSuggestionNote(null);
    const loc = locations.find((l) => l.id === locId);
    if (loc) {
      setDiscipline(loc.defaultDiscipline);
      setContractor(loc.defaultContractor);
      setQueuedFiles((prev) =>
        prev.map((q) =>
          q.locationId === selectedLocationId || !q.locationId
            ? { ...q, locationId: loc.id, sessionStatus: 'unchecked', duplicateOfLocalId: undefined, duplicateReason: undefined }
            : q
        )
      );
    }
  };

  const activeBaseCases = state.siteEvidence.filter((e) => e.baseCaseStatus === 'Active Base Case');
  const locationActiveBaseCases = selectedLocation
    ? activeBaseCases.filter(
        (e) =>
          e.locationId === selectedLocation.id ||
          e.area.trim().toLowerCase() === selectedLocation.name.toLowerCase()
      )
    : activeBaseCases;

  const sortedManualBaseCases = useMemo(() => {
    if (!selectedLocation) return activeBaseCases;
    return [
      ...locationActiveBaseCases,
      ...activeBaseCases.filter((bc) => !locationActiveBaseCases.some((lc) => lc.id === bc.id)),
    ];
  }, [activeBaseCases, locationActiveBaseCases, selectedLocation]);

  const effectiveManualBaseCase =
    sortedManualBaseCases.find((e) => e.id === selectedBaseCaseId) ?? sortedManualBaseCases[0];

  const liveCollectionUrl = useMemo(() => {
    if (typeof window === 'undefined') return '?field-capture=1';
    const base = `${window.location.origin}/?field-capture=1`;
    return linkScopeLocationId !== 'all' ? `${base}&location=${encodeURIComponent(linkScopeLocationId)}` : base;
  }, [linkScopeLocationId]);

  const scopedLinkLocation =
    linkScopeLocationId !== 'all' ? locations.find((l) => l.id === linkScopeLocationId) : undefined;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(liveCollectionUrl, {
      width: 480,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [liveCollectionUrl]);

  const handleDownloadQrPoster = () => {
    if (!qrDataUrl) return;
    const zoneLabel = scopedLinkLocation ? scopedLinkLocation.name : 'All Site Locations';
    const slug = (scopedLinkLocation?.id || 'all-zones').replace(/[^a-z0-9-]+/gi, '-').toLowerCase();

    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 740;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const a = document.createElement('a');
      a.href = qrDataUrl;
      a.download = `pmo-site-capture-qr-${slug}.png`;
      a.click();
      return;
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.strokeRect(16, 16, canvas.width - 32, canvas.height - 32);

    ctx.fillStyle = '#1d4ed8';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`PMO-DIGITAL TWIN · ${state.projectCode}`, canvas.width / 2, 58);

    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(state.projectName.slice(0, 44), canvas.width / 2, 90);

    ctx.fillStyle = '#334155';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText(`Zone: ${zoneLabel.slice(0, 46)}`, canvas.width / 2, 122);

    const qrImg = new Image();
    qrImg.onload = () => {
      ctx.drawImage(qrImg, 90, 148, 420, 420);

      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 16px sans-serif';
      ctx.fillText('Scan with mobile or tablet camera to upload site photos', canvas.width / 2, 608);

      ctx.fillStyle = '#64748b';
      ctx.font = '12px monospace';
      ctx.fillText(liveCollectionUrl.slice(0, 74), canvas.width / 2, 640);

      ctx.fillStyle = '#64748b';
      ctx.font = '13px sans-serif';
      ctx.fillText('Auto-syncs to KB Folder 22, Scope Base Case (21) & All Agent Workspaces', canvas.width / 2, 676);

      const outUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = outUrl;
      a.download = `pmo-site-capture-qr-${slug}.png`;
      a.click();
    };
    qrImg.src = qrDataUrl;
  };

  const handleCopyLiveLink = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(liveCollectionUrl);
      }
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2400);
    } catch {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2400);
    }
  };

  const appendSelectedFiles = async (fileList: FileList | File[] | null) => {
    setUploadError(null);
    if (!fileList) return;
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const added: QueuedMediaFile[] = [];
    const errors: string[] = [];

    for (const file of files) {
      if (queuedFiles.length + added.length >= 12) {
        errors.push('Maximum 12 site captures can be queued per batch.');
        break;
      }
      const isImg = file.type.startsWith('image/');
      const isVid = file.type.startsWith('video/');
      if (!isImg && !isVid) {
        errors.push(`${file.name}: unsupported format (use .jpg, .png, .webp, .mp4, .webm, .mov).`);
        continue;
      }
      if (file.size > 20 * 1024 * 1024) {
        errors.push(`${file.name}: exceeds 20 MB limit.`);
        continue;
      }
      try {
        const previewDataUrl = isImg ? await compressImageToDataUrl(file) : await readFileAsDataUrl(file);
        const keyframeDataUrl = isVid ? await extractVideoKeyframe(file) : undefined;
        added.push({
          localId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          title: file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') || file.name,
          locationId: selectedLocation?.id ?? '',
          captureType: isVid ? 'Site Video' : 'Site Photo',
          fieldNote: '',
          isVideo: isVid,
          previewDataUrl,
          keyframeDataUrl,
          sessionStatus: 'unchecked',
        });
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : 'failed to decode file'}`);
      }
    }

    if (added.length > 0) {
      setQueuedFiles((prev) => [
        ...prev.map((q) => ({ ...q, sessionStatus: 'unchecked' as const, duplicateOfLocalId: undefined, duplicateReason: undefined })),
        ...added,
      ]);
    }
    if (errors.length > 0) {
      setUploadError(errors.join(' '));
    }
  };

  const handleRemoveQueuedFile = (localId: string) => {
    setQueuedFiles((prev) =>
      prev
        .filter((item) => item.localId !== localId)
        .map((item) =>
          item.duplicateOfLocalId === localId
            ? { ...item, sessionStatus: 'unchecked', duplicateOfLocalId: undefined, duplicateReason: undefined }
            : item
        )
    );
  };

  const handleToggleQueuedDuplicate = (localId: string) => {
    setQueuedFiles((prev) => {
      const targetIndex = prev.findIndex((item) => item.localId === localId);
      if (targetIndex === -1) return prev;
      const target = prev[targetIndex];
      const fallbackPrimary = prev.find(
        (item) => item.localId !== localId && item.locationId === target.locationId && item.sessionStatus !== 'duplicate'
      ) ?? prev.find((item) => item.localId !== localId && item.sessionStatus !== 'duplicate');

      if (target.sessionStatus === 'duplicate') {
        return prev.map((item) =>
          item.localId === localId
            ? {
                ...item,
                sessionStatus: 'unique',
                duplicateOfLocalId: undefined,
                duplicateReason: undefined,
                partLabel: item.partLabel || item.title,
              }
            : item
        );
      }

      if (!fallbackPrimary) return prev;
      return prev.map((item) =>
        item.localId === localId
          ? {
              ...item,
              sessionStatus: 'duplicate',
              duplicateOfLocalId: fallbackPrimary.localId,
              duplicateReason: `Marked manually as duplicate of "${fallbackPrimary.title}".`,
            }
          : item
      );
    });
  };

  const handleScanSessionDuplicates = async () => {
    if (!onCheckSessionDuplicates || queuedFiles.length < 1) return;
    setCheckingDuplicates(true);
    setUploadError(null);
    try {
      const payloadItems = queuedFiles.map((q) => {
        const itemLoc = locations.find((l) => l.id === q.locationId) ?? selectedLocation;
        return {
          title: q.title.trim() || q.file.name,
          locationId: itemLoc?.id ?? '',
          viewpointTag: viewpointTag.trim() || undefined,
          area: itemLoc?.name ?? '',
          mediaDataUrl: q.isVideo ? undefined : q.previewDataUrl,
          keyframeDataUrl: q.keyframeDataUrl,
        };
      });
      const res = await onCheckSessionDuplicates({
        items: payloadItems,
        defaultLocationId: selectedLocation?.id,
      });
      setQueuedFiles((prev) =>
        prev.map((q, idx) => {
          const decision = res.items.find((d) => d.index === idx);
          if (!decision) return q;
          const matchedPrimary =
            decision.isDuplicate && decision.duplicateOfIndex !== undefined
              ? prev[decision.duplicateOfIndex]
              : undefined;
          const existingSuffix =
            decision.isDuplicate && decision.duplicateOfExistingKbRef
              ? ` (Matches existing ${decision.duplicateOfExistingKbRef}${decision.duplicateOfExistingTitle ? `: ${decision.duplicateOfExistingTitle}` : ''})`
              : '';
          return {
            ...q,
            sessionStatus: decision.isDuplicate ? 'duplicate' : 'unique',
            partLabel: decision.partLabel || q.partLabel,
            duplicateOfLocalId: matchedPrimary?.localId,
            duplicateReason: `${decision.reason || ''}${existingSuffix}`.trim(),
          };
        })
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to scan session for duplicates.');
    } finally {
      setCheckingDuplicates(false);
    }
  };

  const handleAiSuggestLocation = async () => {
    const first = queuedFiles[0];
    if (!first) return;
    const imagePayload = first.isVideo ? first.keyframeDataUrl : first.previewDataUrl;
    if (!imagePayload) {
      setUploadError('Attach a photo (or playable video frame) first to suggest a location.');
      return;
    }
    setSuggestingLocation(true);
    setUploadError(null);
    try {
      const suggestion = await onSuggestLocation({
        mediaDataUrl: first.isVideo ? undefined : first.previewDataUrl,
        keyframeDataUrl: first.isVideo ? first.keyframeDataUrl : undefined,
        fileName: first.file.name,
      });
      handleSelectSessionLocation(suggestion.locationId);
      setQueuedFiles((prev) =>
        prev.map((q) => ({ ...q, locationId: suggestion.locationId, sessionStatus: 'unchecked', duplicateOfLocalId: undefined }))
      );
      setAiSuggestionNote(`AI matched "${suggestion.locationName}" (${suggestion.confidence}): ${suggestion.reason}`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to suggest location.');
    } finally {
      setSuggestingLocation(false);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLocation) {
      setUploadError('Please select a Site Location from the dropdown first.');
      return;
    }
    if (queuedFiles.length === 0) {
      setUploadError('Take or select at least one site photo or video first.');
      return;
    }
    setUploading(true);
    setUploadError(null);
    const totalCount = queuedFiles.length;
    setUploadProgress({
      label: `Preparing ${totalCount} site capture${totalCount > 1 ? 's' : ''}...`,
      percent: 10,
    });
    const opId = startOperation(
      `Uploading & analyzing ${totalCount} site capture${totalCount > 1 ? 's' : ''}...`,
      { percent: 10, group: 'site-capture' }
    );

    try {
      const items: VisualQueueItemPayload[] = [];
      for (let i = 0; i < queuedFiles.length; i++) {
        const q = queuedFiles[i];
        const prepPct = Math.min(42, Math.round(10 + ((i + 1) / Math.max(1, totalCount)) * 32));
        const detail = `Preparing item ${i + 1} of ${totalCount}: ${q.title.trim() || q.file.name}`;
        setUploadProgress({
          label: 'Preparing site media for AI analysis',
          detail,
          percent: prepPct,
        });
        updateOperation(opId, { detail, percent: prepPct });

        const itemLoc = locations.find((l) => l.id === q.locationId) ?? selectedLocation;
        const keyframeDataUrl = q.keyframeDataUrl ?? (q.isVideo ? await extractVideoKeyframe(q.file) : undefined);
        const includeVideoBinary = !q.isVideo || q.file.size <= 1.5 * 1024 * 1024;
        const dupTargetIndex = q.duplicateOfLocalId
          ? queuedFiles.findIndex((cand) => cand.localId === q.duplicateOfLocalId)
          : -1;
        const dupTargetItem = dupTargetIndex >= 0 ? queuedFiles[dupTargetIndex] : undefined;

        items.push({
          title: q.title.trim() || q.file.name,
          locationId: itemLoc.id,
          viewpointTag: viewpointTag.trim() || undefined,
          area: itemLoc.name,
          discipline: discipline.trim() || itemLoc.defaultDiscipline,
          contractor: contractor.trim() || itemLoc.defaultContractor,
          captureType: q.captureType,
          fieldNote: (q.fieldNote || defaultNote).trim(),
          mediaKind: q.isVideo ? 'video' : 'image',
          mediaDataUrl: includeVideoBinary ? q.previewDataUrl : undefined,
          keyframeDataUrl,
          sessionRole:
            q.sessionStatus === 'duplicate' ? 'duplicate' : q.sessionStatus === 'unique' ? 'unique' : 'auto',
          duplicateOfIndex: dupTargetIndex >= 0 ? dupTargetIndex : undefined,
          duplicateOfTitle: dupTargetItem?.title,
          duplicateReason: q.duplicateReason,
          partLabel: q.partLabel,
        });
      }

      const useManual = uploadMode === 'change_detection' && manualCompareEnabled && Boolean(effectiveManualBaseCase);
      const analyzeLabel =
        uploadMode === 'base_case'
          ? 'Storing Base Cases in Folder 21 & updating workspaces...'
          : 'Matching Base Case, running AI inspection & generating report...';
      setUploadProgress({
        label: analyzeLabel,
        detail: `${totalCount} item${totalCount > 1 ? 's' : ''} · ${selectedLocation.name}`,
        percent: 58,
      });
      updateOperation(opId, {
        label: analyzeLabel,
        detail: `${totalCount} item${totalCount > 1 ? 's' : ''} · ${selectedLocation.name}`,
        percent: undefined, // smoothly climb from here while server AI runs
      });

      const result = await onIngestVisualBatch({
        items,
        uploadMode,
        matchingMode: useManual ? 'manual' : 'auto',
        baseCaseEvidenceId: useManual ? effectiveManualBaseCase?.id : undefined,
        defaultLocationId: selectedLocation.id,
        captureSource: isField ? 'Live Field Collection Link' : 'Site Capture Workspace',
      });

      setLastIngestionResult(result);
      if (result.evidenceList[0]) {
        setSelectedEvidenceId(result.evidenceList[0].id);
      }
      setVisualError(result.warnings && result.warnings.length > 0 ? result.warnings.join(' ') : null);
      setQueuedFiles([]);
      setDefaultNote('');
      setViewpointTag('');
      setAiSuggestionNote(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Site photo ingestion failed.');
    } finally {
      finishOperation(opId);
      setUploading(false);
      setUploadProgress(null);
    }
  };

  const handleCreateLocationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLocName.trim()) {
      setLocationError('Enter a location / zone name.');
      return;
    }
    setCreatingLocation(true);
    setLocationError(null);
    try {
      const created = await onCreateLocation({
        name: newLocName.trim(),
        sector: newLocSector.trim() || 'General Sector',
        level: newLocLevel.trim() || 'All Levels',
        defaultDiscipline: newLocDiscipline,
        defaultContractor: newLocContractor,
        viewpointHint: newLocHint.trim() || undefined,
      });
      setNewLocName('');
      setNewLocSector('');
      setNewLocLevel('');
      setNewLocHint('');
      handleSelectSessionLocation(created.id);
    } catch (err) {
      setLocationError(err instanceof Error ? err.message : 'Failed to add site location.');
    } finally {
      setCreatingLocation(false);
    }
  };

  const handleDownloadIngestionReport = async (report: ExecutiveReport) => {
    setDownloadingReportPdf(true);
    setUploadError(null);
    try {
      await downloadApiBinaryFile({
        url: `/api/reports/${encodeURIComponent(report.id)}/pdf?encoding=base64`,
        fallbackFileName: `${report.id.toLowerCase()}.pdf`,
        expectedMimeType: 'application/pdf',
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to download PDF report.');
    } finally {
      setDownloadingReportPdf(false);
    }
  };

  const handleRunDuplicateCleanup = async () => {
    if (!onCleanDuplicates) return;
    setCleaningDuplicates(true);
    setCleanResultBanner(null);
    try {
      const outcome = await onCleanDuplicates(false);
      if (outcome.duplicatesFound === 0) {
        setCleanResultBanner({
          kind: 'info',
          text: 'Duplicate scan complete — no duplicate photos or Knowledge Base files found.',
        });
      } else {
        setCleanResultBanner({
          kind: 'success',
          text: `Quarantined ${outcome.duplicatesFound} duplicate item(s) to Folder 22 (${outcome.cleanedEvidenceCount} site capture${outcome.cleanedEvidenceCount === 1 ? '' : 's'}, ${outcome.cleanedKbCount} KB document${outcome.cleanedKbCount === 1 ? '' : 's'}).`,
        });
      }
    } catch (err) {
      setCleanResultBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to scan for duplicates.',
      });
    } finally {
      setCleaningDuplicates(false);
    }
  };

  const handlePromoteSelectedToBaseCase = async (evidenceId: string) => {
    if (!onPromoteBaseCase) return;
    setPromotingId(evidenceId);
    setVisualError(null);
    try {
      await onPromoteBaseCase(evidenceId);
    } catch (err) {
      setVisualError(err instanceof Error ? err.message : 'Unable to promote capture to Base Case.');
    } finally {
      setPromotingId(null);
    }
  };

  const filteredGalleryEvidence = useMemo(() => {
    if (galleryLocationFilter === 'all') return state.siteEvidence;
    const loc = locations.find((l) => l.id === galleryLocationFilter);
    return state.siteEvidence.filter(
      (ev) =>
        ev.locationId === galleryLocationFilter ||
        (loc && ev.area.trim().toLowerCase() === loc.name.toLowerCase())
    );
  }, [galleryLocationFilter, locations, state.siteEvidence]);

  const selectedEvidence =
    state.siteEvidence.find((e) => e.id === selectedEvidenceId) ??
    filteredGalleryEvidence[0] ??
    state.siteEvidence[0];

  const handleVisualAnalyze = async () => {
    if (!selectedEvidence) return;
    setAnalyzingVisual(true);
    setVisualError(null);
    try {
      await onAnalyzeVisual(selectedEvidence.id, inspectorNote);
      setInspectorNote('');
    } catch (err) {
      setVisualError(err instanceof Error ? err.message : 'Unable to evaluate visual evidence.');
    } finally {
      setAnalyzingVisual(false);
    }
  };

  const disciplineOptions = Array.from(
    new Set([
      ...STANDARD_DISCIPLINES,
      ...locations.map((l) => l.defaultDiscipline).filter(Boolean),
      discipline,
    ].filter(Boolean))
  );

  const contractorOptions = Array.from(
    new Set([
      ...STANDARD_CONTRACTORS,
      ...locations.map((l) => l.defaultContractor).filter(Boolean),
      contractor,
    ].filter(Boolean))
  );

  // ============================================================================
  // RENDER: LIVE FIELD COLLECTION LINK MODE (Mobile / Tablet / Direct Engineer Link)
  // ============================================================================
  if (isField) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
        {/* Compact Sticky Top Bar (<= 56px) */}
        <header className="h-14 sticky top-0 z-30 bg-white border-b border-slate-200 px-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-mono text-blue-700 truncate">
              Live Field Collection · {state.projectCode}
            </div>
            <div className="text-sm font-semibold text-slate-900 truncate">{state.projectName}</div>
          </div>
          {onExitFieldMode && (
            <button
              type="button"
              onClick={onExitFieldMode}
              className="inline-flex items-center gap-1.5 px-3 min-h-[36px] text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              PMO App
            </button>
          )}
        </header>

        <main className="flex-1 w-full max-w-2xl mx-auto px-4 pt-4 pb-28 space-y-4">
          {lastIngestionResult ? (
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200">
                <div>
                  <div className="text-xs font-mono text-emerald-700 font-semibold">
                    Session Uploaded · {lastIngestionResult.batchId}
                  </div>
                  <h1 className="text-base font-semibold text-slate-900 mt-1">
                    {lastIngestionResult.report?.title ?? `${lastIngestionResult.evidenceList.length} Site Capture(s) Synced`}
                  </h1>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Logged to KB Folder 22 &amp; Folder 21 · All 8 agent workspaces updated on PMO Digital Twin
                  </p>
                </div>
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              </div>

              {lastIngestionResult.emailDispatch && (
                <div
                  className={`p-3 rounded-md border text-xs ${
                    lastIngestionResult.emailDispatch.status === 'sent'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : lastIngestionResult.emailDispatch.status === 'failed'
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  <div className="font-semibold">
                    {lastIngestionResult.emailDispatch.status === 'sent'
                      ? 'Progress Reported · Approved Recipients Emailed'
                      : lastIngestionResult.emailDispatch.status === 'already_reported'
                        ? 'Progress Already Reported · Duplicate Email Skipped'
                        : lastIngestionResult.emailDispatch.status === 'failed'
                          ? 'Progress Flagged as Reported · Email Delivery Warning'
                          : 'Progress Flagged as Reported · Email Skipped'}
                  </div>
                  <div className="mt-0.5 text-[11px]">{lastIngestionResult.emailDispatch.message}</div>
                </div>
              )}

              {lastIngestionResult.report && (
                <>
                  <div className="grid grid-cols-2 gap-3 pb-3 border-b border-slate-200">
                    {lastIngestionResult.report.metrics.map((m) => (
                      <div key={m.label} className="p-2.5 bg-slate-50 rounded-md border border-slate-200">
                        <div className="text-[11px] text-slate-500">{m.label}</div>
                        <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                          {m.value}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-500">{m.delta}</div>
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-slate-700 leading-relaxed">{lastIngestionResult.report.summary}</p>
                  <ul className="space-y-1.5 pt-2 border-t border-slate-100">
                    {lastIngestionResult.report.highlights.map((h, i) => (
                      <li key={i} className="text-xs text-slate-700 flex items-start gap-2">
                        <span className="font-mono text-slate-400 tabular-nums shrink-0">0{i + 1}.</span>
                        <span>{h}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              <div className="pt-2 border-t border-slate-200 space-y-2">
                <div className="text-xs font-semibold text-slate-900">
                  Ingested Distinct Location Parts ({lastIngestionResult.evidenceList.length})
                </div>
                <div className="divide-y divide-slate-200">
                  {lastIngestionResult.evidenceList.map((ev) => (
                    <div key={ev.id} className="py-2 text-xs">
                      <div className="font-medium text-slate-900">
                        {ev.title} · <span className="text-blue-700">{ev.area}</span>
                        {ev.viewpointTag ? <span className="text-slate-500"> · {ev.viewpointTag}</span> : null}
                      </div>
                      <div className="text-[11px] text-slate-600 mt-0.5">
                        {ev.beforeKbRef
                          ? `Matched ${ev.beforeKbRef} (${ev.baseCaseMatchConfidence || 'Auto'}) -> Active ${ev.kbRef}`
                          : `Stored as new Base Case ${ev.kbRef}`}
                      </div>
                      {ev.crossCheck && (
                        <div className="text-[11px] mt-1 text-slate-700 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span
                            className={`font-semibold ${
                              ev.crossCheck.scopeConformance === 'Out-of-Scope / Unapproved'
                                ? 'text-red-700'
                                : ev.crossCheck.scopeConformance === 'Partial / Deviation'
                                  ? 'text-amber-700'
                                  : ev.crossCheck.scopeConformance === 'In Scope'
                                    ? 'text-emerald-700'
                                    : 'text-slate-600'
                            }`}
                          >
                            {ev.crossCheck.scopeConformance}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span
                            className={`font-semibold tabular-nums ${
                              ev.crossCheck.scheduleAlignment === 'Behind Schedule'
                                ? 'text-red-700'
                                : ev.crossCheck.scheduleAlignment === 'Ahead of Schedule'
                                  ? 'text-blue-700'
                                  : ev.crossCheck.scheduleAlignment === 'On Schedule'
                                    ? 'text-emerald-700'
                                    : 'text-slate-600'
                            }`}
                          >
                            {ev.crossCheck.scheduleAlignment}
                            {typeof ev.crossCheck.scheduleVarianceDays === 'number' && ev.crossCheck.scheduleVarianceDays !== 0
                              ? ` (${ev.crossCheck.scheduleVarianceDays > 0 ? `+${ev.crossCheck.scheduleVarianceDays}` : ev.crossCheck.scheduleVarianceDays}d)`
                              : ''}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {lastIngestionResult.ignoredDuplicates && lastIngestionResult.ignoredDuplicates.length > 0 && (
                <div className="pt-2 border-t border-slate-200 space-y-2">
                  <div className="text-xs font-semibold text-slate-800">
                    Duplicate Captures Saved to KB Folder 22 &amp; Ignored ({lastIngestionResult.ignoredDuplicates.length})
                  </div>
                  <div className="divide-y divide-slate-200 rounded-md border border-slate-200 bg-slate-50 px-3">
                    {lastIngestionResult.ignoredDuplicates.map((dup) => (
                      <div key={dup.id} className="py-2 flex items-start gap-2.5 text-xs">
                        <img
                          src={dup.imageUrl}
                          alt={dup.title}
                          className="w-11 h-11 rounded object-cover border border-slate-200 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-slate-800 truncate">
                            {dup.title} · <span className="font-mono text-slate-500">{dup.intakeKbRef}</span>
                          </div>
                          <div className="text-[11px] text-slate-600 mt-0.5">
                            Ignored duplicate of <span className="font-medium">{dup.duplicateOfTitle}</span>
                            {dup.duplicateOfKbRef ? ` (${dup.duplicateOfKbRef})` : ''} — {dup.reason}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setLastIngestionResult(null)}
                  className="flex-1 min-h-[44px] px-4 py-2 text-sm font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
                >
                  Start Next Location Session
                </button>
                {lastIngestionResult.report && (
                  <button
                    type="button"
                    disabled={downloadingReportPdf}
                    onClick={() => void handleDownloadIngestionReport(lastIngestionResult.report!)}
                    className="min-h-[44px] px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-4 h-4" />
                    {downloadingReportPdf ? 'Generating PDF...' : 'Download PDF Report'}
                  </button>
                )}
              </div>
            </section>
          ) : (
            <form id="field-capture-form" onSubmit={handleUploadSubmit} className="space-y-4">
              {/* Step 1: Controlled Site Location Dropdown */}
              <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="field-location-select" className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <MapPin className="w-4 h-4 text-blue-700" />
                    1. Site Location (Required Dropdown)
                  </label>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    {locationActiveBaseCases.length} active Base Case{locationActiveBaseCases.length === 1 ? '' : 's'}
                  </span>
                </div>

                <select
                  id="field-location-select"
                  value={selectedLocationId}
                  onChange={(e) => handleSelectSessionLocation(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm font-medium text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                >
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name} ({loc.sector} · {loc.level})
                    </option>
                  ))}
                </select>

                {selectedLocation && (
                  <div className="text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {selectedLocation.sector} · {selectedLocation.level}
                      {selectedLocation.viewpointHint ? ` · ${selectedLocation.viewpointHint}` : ''}
                    </span>
                    <span className={locationActiveBaseCases.length > 0 ? 'text-emerald-700 font-medium' : 'text-blue-700 font-medium'}>
                      {locationActiveBaseCases.length > 0
                        ? 'Auto-compares vs Zone Base Case'
                        : 'No Base Case yet · Stores Base Case'}
                    </span>
                  </div>
                )}

                {aiSuggestionNote && (
                  <div className="p-2 rounded bg-blue-50 border border-blue-200 text-xs text-blue-900">
                    {aiSuggestionNote}
                  </div>
                )}
              </section>

              {/* Step 2: Camera & Gallery Upload Buttons */}
              <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <Camera className="w-4 h-4 text-blue-700" />
                    2. Capture or Upload Session Photos
                  </div>
                  {queuedFiles.length > 0 && (
                    <button
                      type="button"
                      disabled={suggestingLocation}
                      onClick={handleAiSuggestLocation}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {suggestingLocation ? 'Detecting...' : 'AI Suggest Location'}
                    </button>
                  )}
                </div>

                <input
                  ref={cameraInputRef}
                  id="field-camera-input"
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => appendSelectedFiles(e.target.files)}
                  className="sr-only"
                />
                <input
                  ref={fileInputRef}
                  id="field-gallery-input"
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
                  onChange={(e) => appendSelectedFiles(e.target.files)}
                  className="sr-only"
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label
                    htmlFor="field-camera-input"
                    className="min-h-[48px] px-4 py-2.5 rounded-md bg-blue-50 border border-blue-200 text-blue-800 text-sm font-medium flex items-center justify-center gap-2 cursor-pointer active:bg-blue-100"
                  >
                    <Camera className="w-4 h-4 shrink-0" />
                    <span>Take Live Photo</span>
                  </label>
                  <label
                    htmlFor="field-gallery-input"
                    className="min-h-[48px] px-4 py-2.5 rounded-md bg-white border border-slate-300 text-slate-800 text-sm font-medium flex items-center justify-center gap-2 cursor-pointer active:bg-slate-50"
                  >
                    <Upload className="w-4 h-4 shrink-0" />
                    <span>Select Batch (Up to 12)</span>
                  </label>
                </div>

                {queuedFiles.length > 0 && (
                  <div className="pt-2 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-mono tabular-nums font-semibold text-slate-800">
                        {queuedFiles.length} queued ·{' '}
                        {queuedFiles.filter((q) => q.sessionStatus !== 'duplicate').length > 1
                          ? 'Consolidated Report'
                          : 'Findings Report'}
                        {queuedFiles.some((q) => q.sessionStatus === 'duplicate')
                          ? ` · ${queuedFiles.filter((q) => q.sessionStatus === 'duplicate').length} duplicate (ignored)`
                          : ''}
                      </span>
                      <div className="flex items-center gap-2">
                        {queuedFiles.length >= 1 && onCheckSessionDuplicates && (
                          <button
                            type="button"
                            disabled={checkingDuplicates}
                            onClick={handleScanSessionDuplicates}
                            className="inline-flex items-center gap-1 px-2.5 min-h-[34px] text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100/70 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            {checkingDuplicates ? 'Checking Duplicates...' : 'Check Duplicates'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setQueuedFiles([])}
                          className="text-slate-500 hover:text-red-700 font-medium min-h-[34px] px-2"
                        >
                          Clear All
                        </button>
                      </div>
                    </div>
                    <div className="space-y-2.5">
                      {queuedFiles.map((q) => {
                        const isDup = q.sessionStatus === 'duplicate';
                        const isUnique = q.sessionStatus === 'unique';
                        return (
                          <div
                            key={q.localId}
                            className={`p-2.5 rounded-md border flex items-start gap-3 ${
                              isDup
                                ? 'bg-amber-50/50 border-amber-300'
                                : 'bg-slate-50 border-slate-200'
                            }`}
                          >
                            {q.isVideo ? (
                              <video src={q.previewDataUrl} className="w-16 h-16 rounded object-cover bg-slate-950 shrink-0" />
                            ) : (
                              <img src={q.previewDataUrl} alt={q.title} className="w-16 h-16 rounded object-cover border border-slate-200 shrink-0" />
                            )}
                            <div className="flex-1 min-w-0 space-y-1.5">
                              <input
                                type="text"
                                value={q.title}
                                onChange={(e) =>
                                  setQueuedFiles((prev) =>
                                    prev.map((item) => (item.localId === q.localId ? { ...item, title: e.target.value } : item))
                                  )
                                }
                                placeholder="Capture title"
                                className="w-full min-h-[38px] px-2.5 py-1 text-base sm:text-xs bg-white border border-slate-300 rounded"
                              />
                              <select
                                aria-label={`Location for ${q.title}`}
                                value={q.locationId}
                                onChange={(e) =>
                                  setQueuedFiles((prev) =>
                                    prev.map((item) =>
                                      item.localId === q.localId
                                        ? { ...item, locationId: e.target.value, sessionStatus: 'unchecked', duplicateOfLocalId: undefined }
                                        : { ...item, sessionStatus: 'unchecked', duplicateOfLocalId: undefined }
                                    )
                                  )
                                }
                                className="w-full min-h-[38px] px-2 py-1 text-base sm:text-xs bg-white border border-slate-200 rounded"
                              >
                                {locations.map((loc) => (
                                  <option key={loc.id} value={loc.id}>
                                    {loc.name}
                                  </option>
                                ))}
                              </select>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-0.5">
                                <span className={isDup ? 'text-amber-800 font-medium' : isUnique ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
                                  {isDup
                                    ? `Duplicate (Ignored · Folder 22 audit)${q.duplicateReason ? ` — ${q.duplicateReason}` : ''}`
                                    : isUnique
                                      ? `Distinct Part${q.partLabel ? `: ${q.partLabel}` : ''}`
                                      : 'Auto-differentiated before ingestion'}
                                </span>
                                {queuedFiles.length >= 2 && (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleQueuedDuplicate(q.localId)}
                                    className="text-blue-700 hover:text-blue-800 font-medium whitespace-nowrap"
                                  >
                                    {isDup ? 'Keep Separate Part' : 'Mark Duplicate'}
                                  </button>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label={`Remove ${q.file.name}`}
                              onClick={() => handleRemoveQueuedFile(q.localId)}
                              className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-red-600 shrink-0"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>

              {/* Step 3: Indexing Metadata & Intent */}
              <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                <div className="text-xs font-semibold text-slate-900">3. Indexing Form &amp; Intent</div>

                <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setUploadMode('change_detection')}
                    className={`min-h-[40px] px-2 py-1.5 text-xs font-medium rounded-md transition-colors ${
                      uploadMode === 'change_detection' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Progress Update
                  </button>
                  <button
                    type="button"
                    onClick={() => setUploadMode('base_case')}
                    className={`min-h-[40px] px-2 py-1.5 text-xs font-medium rounded-md transition-colors ${
                      uploadMode === 'base_case' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    New Base Case
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="field-discipline-select" className="block text-xs font-medium text-slate-700 mb-1">
                      Discipline
                    </label>
                    <select
                      id="field-discipline-select"
                      value={discipline}
                      onChange={(e) => setDiscipline(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 text-base sm:text-xs bg-white border border-slate-300 rounded-md"
                    >
                      {disciplineOptions.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="field-contractor-select" className="block text-xs font-medium text-slate-700 mb-1">
                      Contractor
                    </label>
                    <select
                      id="field-contractor-select"
                      value={contractor}
                      onChange={(e) => setContractor(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 text-base sm:text-xs bg-white border border-slate-300 rounded-md"
                    >
                      {contractorOptions.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="field-viewpoint-input" className="block text-xs font-medium text-slate-700 mb-1">
                    Viewpoint / Camera Tag (Optional)
                  </label>
                  <input
                    id="field-viewpoint-input"
                    type="text"
                    value={viewpointTag}
                    onChange={(e) => setViewpointTag(e.target.value)}
                    placeholder={selectedLocation?.viewpointHint || 'e.g. North Corner / Column Grid B4'}
                    className="w-full min-h-[44px] px-3 py-2 text-base sm:text-xs bg-white border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label htmlFor="field-note-input" className="block text-xs font-medium text-slate-700 mb-1">
                    Engineer Note (Optional)
                  </label>
                  <input
                    id="field-note-input"
                    type="text"
                    value={defaultNote}
                    onChange={(e) => setDefaultNote(e.target.value)}
                    placeholder="Observations, crew activity, safety or snag note"
                    className="w-full min-h-[44px] px-3 py-2 text-base sm:text-xs bg-white border border-slate-300 rounded-md"
                  />
                </div>
              </section>

              {uploading && uploadProgress && (
                <InlineProgressBar
                  label={uploadProgress.label}
                  detail={uploadProgress.detail}
                  percent={uploadProgress.percent}
                />
              )}

              {uploadError && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">{uploadError}</div>
              )}
            </form>
          )}
        </main>

        {/* Sticky Bottom CTA Bar in thumb zone when uploading */}
        {!lastIngestionResult && (
          <footer className="fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 px-4 py-3">
            <div className="max-w-2xl mx-auto">
              <button
                type="submit"
                form="field-capture-form"
                disabled={uploading || queuedFiles.length === 0 || !selectedLocation}
                className="w-full min-h-[48px] px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 flex items-center justify-center gap-2 transition-colors"
              >
                <Upload className="w-4 h-4 shrink-0" />
                {uploading
                  ? `Analyzing & Updating PMO (${queuedFiles.length})...`
                  : queuedFiles.length > 1
                    ? `Upload ${queuedFiles.length} Photos · Update PMO & Report`
                    : queuedFiles.length === 1
                      ? 'Upload Photo · Match Base Case & Report'
                      : 'Select Site Photos to Upload'}
              </button>
            </div>
          </footer>
        )}
      </div>
    );
  }

  // ============================================================================
  // RENDER: DESKTOP PMO WORKSPACE MODE (`mode === 'pmo'`)
  // ============================================================================
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="text-xs font-mono text-blue-700">Site Visual Intelligence · Controlled Indexing</div>
          <h1 className="text-xl font-semibold text-slate-900 mt-0.5">
            Site Capture, Base Case Change Detection &amp; Live Field Link
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {onOpenZoningModal && (
            <button
              type="button"
              onClick={() => onOpenZoningModal('suggest')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Project Zoning
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowLocationManager((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
          >
            <MapPin className="w-3.5 h-3.5 text-blue-700" />
            Manage Locations ({locations.length})
          </button>
          {onEnterFieldMode && (
            <button
              type="button"
              onClick={() => onEnterFieldMode(linkScopeLocationId !== 'all' ? linkScopeLocationId : selectedLocationId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70 whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open Live Field View
            </button>
          )}
        </div>
      </div>

      {/* Always-Active Live Field Collection Link + QR Code Bar */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-5">
          <div className="space-y-2 flex-1 min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
              <Link2 className="w-4 h-4 text-blue-700" />
              <span>Permanent Live Site Engineer Collection Link &amp; QR Code</span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-normal text-emerald-700">Always Active</span>
            </div>
            <p className="text-xs text-slate-600 max-w-2xl">
              Share this permanent link or printable QR code with site engineers for mobile, tablet, or field laptop upload right after finishing a photo session. Every upload syncs automatically to KB Folder 22, Folder 21, and all 8 agent workspaces.
            </p>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
              <select
                aria-label="Pre-select location for live link"
                value={linkScopeLocationId}
                onChange={(e) => setLinkScopeLocationId(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-md text-slate-800"
              >
                <option value="all">All Site Locations (Engineer Picks)</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    Pre-select: {loc.name}
                  </option>
                ))}
              </select>
              <div className="flex items-center border border-slate-300 rounded-md bg-slate-50 px-2.5 py-1.5 gap-2 flex-1 min-w-0 max-w-xl">
                <input
                  type="text"
                  readOnly
                  value={liveCollectionUrl}
                  aria-label="Permanent live collection link"
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                  className="w-full text-[11px] font-mono text-slate-700 bg-transparent focus:outline-none truncate"
                />
                <button
                  type="button"
                  onClick={handleCopyLiveLink}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-blue-700 rounded hover:bg-blue-800 whitespace-nowrap shrink-0"
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedLink ? 'Copied' : 'Copy Link'}
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3.5 pt-3 xl:pt-0 xl:pl-5 border-t xl:border-t-0 xl:border-l border-slate-200 shrink-0">
            <button
              type="button"
              onClick={() => setShowQrModal(true)}
              title="Enlarge QR Code"
              className="w-20 h-20 rounded-md border border-slate-300 bg-white p-1 hover:border-blue-600 transition-colors shrink-0 flex items-center justify-center"
            >
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR code for ${scopedLinkLocation ? scopedLinkLocation.name : 'Live Field Collection'}`}
                  className="w-full h-full object-contain"
                />
              ) : (
                <QrCode className="w-8 h-8 text-slate-400" />
              )}
            </button>
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-900">
                {scopedLinkLocation ? scopedLinkLocation.name : 'All Site Locations'}
              </div>
              <div className="text-[11px] text-slate-500">Scan to open Field Capture</div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowQrModal(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 whitespace-nowrap"
                >
                  <QrCode className="w-3.5 h-3.5 text-blue-700" />
                  Enlarge QR
                </button>
                <button
                  type="button"
                  disabled={!qrDataUrl}
                  onClick={handleDownloadQrPoster}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100/70 disabled:opacity-50 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Save QR Card
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Expandable Master Project Location Directory Manager */}
      {showLocationManager && (
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-3 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Master Project Location Directory &amp; Zoning Distribution
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Standardized site zones linked to design drawings and P6 schedule activities, selectable across site capture dropdowns and QR links.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onOpenZoningModal && (
                <>
                  <button
                    type="button"
                    onClick={() => onOpenZoningModal('suggest')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Suggest Zoning from Drawings &amp; .XER
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenZoningModal('excel')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 whitespace-nowrap shrink-0"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                    Import Excel
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenZoningModal('manual')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Manual Zone with Links
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setShowLocationManager(false)}
                aria-label="Close location directory"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2 px-3">Location / Zone Name</th>
                  <th className="py-2 px-3">Sector / Level</th>
                  <th className="py-2 px-3">Discipline / Contractor</th>
                  <th className="py-2 px-3">Linked Design &amp; Schedule</th>
                  <th className="py-2 px-3 text-right">Base Cases</th>
                  <th className="py-2 px-3 text-right">Link / Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {locations.map((loc) => {
                  const baseCount = activeBaseCases.filter(
                    (bc) => bc.locationId === loc.id || bc.area.toLowerCase() === loc.name.toLowerCase()
                  ).length;
                  const designCount = loc.linkedDesignDocIds?.length || 0;
                  const wbsCount = loc.linkedScheduleWbsIds?.length || 0;
                  const actCount = loc.linkedScheduleActivityCodes?.length || 0;
                  return (
                    <tr key={loc.id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-3 font-medium text-slate-900">
                        <div className="flex items-center gap-2">
                          {loc.zoneCode && (
                            <span className="font-mono text-[11px] text-blue-700">{loc.zoneCode}</span>
                          )}
                          <span>{loc.name}</span>
                        </div>
                        {loc.viewpointHint && <div className="text-[11px] text-slate-500">{loc.viewpointHint}</div>}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">
                        <div>{loc.sector}</div>
                        <div className="text-[11px] text-slate-500">{loc.level}</div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">
                        <div>{loc.defaultDiscipline}</div>
                        <div className="text-[11px] text-slate-500">{loc.defaultContractor}</div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 font-mono text-[11px]">
                        <div>
                          {designCount} Drawings · {wbsCount} WBS · {actCount} Tasks
                        </div>
                        {actCount > 0 && (
                          <div className="text-slate-500 truncate max-w-[220px]">
                            {loc.linkedScheduleActivityCodes!.slice(0, 4).join(', ')}
                            {actCount > 4 ? ` +${actCount - 4}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900">{baseCount}</td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          {onOpenZoningModal && (
                            <button
                              type="button"
                              onClick={() => onOpenZoningModal('manual', loc)}
                              className="text-blue-700 hover:text-blue-800 font-medium whitespace-nowrap"
                            >
                              Edit Links
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setLinkScopeLocationId(loc.id);
                              setShowQrModal(true);
                            }}
                            title={`Open QR code for ${loc.name}`}
                            className="inline-flex items-center gap-1 text-slate-700 hover:text-blue-700 font-medium whitespace-nowrap"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            QR
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setLinkScopeLocationId(loc.id);
                              handleSelectSessionLocation(loc.id);
                            }}
                            className="text-slate-700 hover:text-blue-700 font-medium whitespace-nowrap"
                          >
                            Use Zone
                          </button>
                          {onDeleteLocation && locations.length > 1 && (
                            <button
                              type="button"
                              aria-label={`Remove ${loc.name}`}
                              onClick={() => onDeleteLocation(loc.id)}
                              className="p-1 text-slate-400 hover:text-red-700"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <form onSubmit={handleCreateLocationSubmit} className="pt-4 border-t border-slate-200 space-y-3">
            <div className="text-xs font-semibold text-slate-900">Add Canonical Site Location</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <input
                type="text"
                required
                value={newLocName}
                onChange={(e) => setNewLocName(e.target.value)}
                placeholder="Location Name (e.g. West Pier Slab L2)"
                className="lg:col-span-2 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              />
              <input
                type="text"
                value={newLocSector}
                onChange={(e) => setNewLocSector(e.target.value)}
                placeholder="Sector (e.g. Terminal West)"
                className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              />
              <input
                type="text"
                value={newLocLevel}
                onChange={(e) => setNewLocLevel(e.target.value)}
                placeholder="Level (e.g. Level 02)"
                className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              />
              <select
                value={newLocDiscipline}
                onChange={(e) => setNewLocDiscipline(e.target.value)}
                className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              >
                {STANDARD_DISCIPLINES.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <select
                value={newLocContractor}
                onChange={(e) => setNewLocContractor(e.target.value)}
                className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              >
                {STANDARD_CONTRACTORS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <input
                type="text"
                value={newLocHint}
                onChange={(e) => setNewLocHint(e.target.value)}
                placeholder="Optional viewpoint hint (e.g. Column Grids W1–W6)"
                className="flex-1 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                disabled={creatingLocation}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                {creatingLocation ? 'Adding...' : 'Add Location to Dropdown'}
              </button>
            </div>
            {locationError && <div className="text-xs text-red-700">{locationError}</div>}
          </form>
        </section>
      )}

      {/* Main Indexing Form + Multi-File Dropzone */}
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div>
            <div className="flex items-center gap-2">
              <Upload className="w-4 h-4 text-blue-700" />
              <h2 className="text-base font-semibold text-slate-900">
                Site Capture Indexing Form &amp; Scope Base Case Comparison
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              {uploadMode === 'base_case'
                ? 'Collects existing-condition captures directly into KB Folder 21 (Scope Base Case) for the selected Location.'
                : 'Select a Site Location from the controlled dropdown and upload 1–12 photos. Files intake into KB Folder 22, compare against that Location’s active Base Case in Folder 21, update all agent workspaces, and generate a report.'}
            </p>
          </div>
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start shrink-0">
            <button
              type="button"
              onClick={() => setUploadMode('change_detection')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                uploadMode === 'change_detection' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Progress Update (Auto-Match)
            </button>
            <button
              type="button"
              onClick={() => setUploadMode('base_case')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                uploadMode === 'base_case' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Collect Initial Base Case (Folder 21)
            </button>
          </div>
        </div>

        <form onSubmit={handleUploadSubmit} className="mt-5 space-y-5">
          {/* Controlled Indexing Form Row */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="pmo-location-select" className="text-xs font-semibold text-slate-800">
                  Site Location (Required)
                </label>
                <span className="text-[11px] font-mono tabular-nums text-blue-700">
                  {locationActiveBaseCases.length} Base Case{locationActiveBaseCases.length === 1 ? '' : 's'}
                </span>
              </div>
              <select
                id="pmo-location-select"
                required
                value={selectedLocationId}
                onChange={(e) => handleSelectSessionLocation(e.target.value)}
                className="w-full px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              >
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pmo-discipline-select" className="block text-xs font-medium text-slate-700 mb-1">
                Discipline (Auto-Defaulted)
              </label>
              <select
                id="pmo-discipline-select"
                value={discipline}
                onChange={(e) => setDiscipline(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                {disciplineOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pmo-contractor-select" className="block text-xs font-medium text-slate-700 mb-1">
                Contractor (Auto-Defaulted)
              </label>
              <select
                id="pmo-contractor-select"
                value={contractor}
                onChange={(e) => setContractor(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                {contractorOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pmo-viewpoint-input" className="block text-xs font-medium text-slate-700 mb-1">
                Viewpoint / Camera Tag (Optional)
              </label>
              <input
                id="pmo-viewpoint-input"
                type="text"
                value={viewpointTag}
                onChange={(e) => setViewpointTag(e.target.value)}
                placeholder={selectedLocation?.viewpointHint || 'e.g. Grid E4 West Elevation'}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              />
            </div>
          </div>

          {selectedLocation && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md bg-slate-50 border border-slate-200 text-xs">
              <div className="text-slate-600">
                <span className="font-medium text-slate-800">{selectedLocation.name}</span>
                <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                <span>{selectedLocation.sector}</span>
                <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                <span>{selectedLocation.level}</span>
              </div>
              <div className="flex items-center gap-3">
                <span className={locationActiveBaseCases.length > 0 ? 'text-emerald-700 font-medium' : 'text-blue-700 font-medium'}>
                  {locationActiveBaseCases.length > 0
                    ? `Scope Agent will match against ${locationActiveBaseCases.length} active Base Case(s) in this Location`
                    : 'No Base Case in Folder 21 for this Location yet — upload will establish initial Base Case'}
                </span>
                {queuedFiles.length > 0 && (
                  <button
                    type="button"
                    disabled={suggestingLocation}
                    onClick={handleAiSuggestLocation}
                    className="inline-flex items-center gap-1 font-medium text-blue-700 hover:text-blue-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {suggestingLocation ? 'Detecting...' : 'AI Suggest Location'}
                  </button>
                )}
              </div>
            </div>
          )}

          {aiSuggestionNote && (
            <div className="p-2.5 rounded-md bg-blue-50 border border-blue-200 text-xs text-blue-900">
              {aiSuggestionNote}
            </div>
          )}

          {/* Drag & Drop Multi-File Zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isDragOver) setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={async (e) => {
              e.preventDefault();
              setIsDragOver(false);
              await appendSelectedFiles(e.dataTransfer.files);
            }}
            className={`border-2 border-dashed rounded-lg p-5 transition-colors ${
              isDragOver ? 'border-blue-700 bg-blue-50/40' : 'border-slate-300 hover:border-slate-400'
            }`}
          >
            <input
              ref={fileInputRef}
              id="pmo-site-media-upload"
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
              onChange={(e) => appendSelectedFiles(e.target.files)}
              className="sr-only"
            />
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="flex items-center gap-1.5 text-slate-400 mt-0.5 shrink-0">
                  <ImageIcon className="w-5 h-5" />
                  <Video className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs font-semibold text-slate-900">
                    Drag &amp; drop or select 1 or multiple site photos / videos (up to 12 per batch)
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Supports .jpg, .png, .webp, .mp4, .webm, .mov · Single image outputs a Findings Report; 2+ images output one Consolidated Batch Report after updating all agent workspaces.
                  </div>
                </div>
              </div>
              <label
                htmlFor="pmo-site-media-upload"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70 cursor-pointer shrink-0 self-start sm:self-auto"
              >
                <Upload className="w-3.5 h-3.5" />
                Select Site Photos
              </label>
            </div>

            {queuedFiles.length > 0 && (
              <div className="mt-4 pt-4 border-t border-slate-200 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800 font-mono tabular-nums">
                    {queuedFiles.length} {queuedFiles.length === 1 ? 'capture' : 'captures'} queued ·{' '}
                    {queuedFiles.filter((q) => q.sessionStatus !== 'duplicate').length > 1
                      ? 'Consolidated Batch Report'
                      : 'Findings Report'}
                    {queuedFiles.some((q) => q.sessionStatus === 'duplicate')
                      ? ` · ${queuedFiles.filter((q) => q.sessionStatus === 'duplicate').length} duplicate (ignored)`
                      : ''}
                  </span>
                  <div className="flex items-center gap-3">
                    {queuedFiles.length >= 1 && onCheckSessionDuplicates && (
                      <button
                        type="button"
                        disabled={checkingDuplicates}
                        onClick={handleScanSessionDuplicates}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100/70 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {checkingDuplicates
                          ? 'Checking Project & Session Duplicates...'
                          : queuedFiles.length > 1
                            ? 'Differentiate Parts & Duplicates'
                            : 'Check Project Duplicates'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setQueuedFiles([]);
                        if (fileInputRef.current) fileInputRef.current.value = '';
                      }}
                      className="text-slate-500 hover:text-red-700 font-medium"
                    >
                      Clear Queue
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {queuedFiles.map((q) => {
                    const isDup = q.sessionStatus === 'duplicate';
                    const isUnique = q.sessionStatus === 'unique';
                    return (
                      <div
                        key={q.localId}
                        className={`flex items-start gap-3 p-2.5 rounded-md border ${
                          isDup ? 'bg-amber-50/50 border-amber-300' : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        {q.isVideo ? (
                          <video src={q.previewDataUrl} className="w-20 h-16 rounded object-cover bg-slate-950 shrink-0" />
                        ) : (
                          <img
                            src={q.previewDataUrl}
                            alt={q.title}
                            className="w-20 h-16 rounded object-cover border border-slate-200 shrink-0"
                          />
                        )}
                        <div className="flex-1 min-w-0 space-y-1.5">
                          <input
                            type="text"
                            value={q.title}
                            onChange={(e) =>
                              setQueuedFiles((prev) =>
                                prev.map((item) => (item.localId === q.localId ? { ...item, title: e.target.value } : item))
                              )
                            }
                            placeholder="Capture title"
                            className="w-full px-2 py-1 text-xs font-medium bg-white border border-slate-300 rounded"
                          />
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              aria-label={`Override location for ${q.title}`}
                              value={q.locationId}
                              onChange={(e) =>
                                setQueuedFiles((prev) =>
                                  prev.map((item) =>
                                    item.localId === q.localId
                                      ? { ...item, locationId: e.target.value, sessionStatus: 'unchecked', duplicateOfLocalId: undefined }
                                      : { ...item, sessionStatus: 'unchecked', duplicateOfLocalId: undefined }
                                  )
                                )
                              }
                              className="px-2 py-1 text-[11px] bg-white border border-slate-200 rounded"
                            >
                              {locations.map((loc) => (
                                <option key={loc.id} value={loc.id}>
                                  {loc.name}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={q.fieldNote}
                              onChange={(e) =>
                                setQueuedFiles((prev) =>
                                  prev.map((item) =>
                                    item.localId === q.localId ? { ...item, fieldNote: e.target.value } : item
                                  )
                                )
                              }
                              placeholder="Photo note (Optional)"
                              className="px-2 py-1 text-[11px] bg-white border border-slate-200 rounded"
                            />
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span
                              className={
                                isDup
                                  ? 'text-amber-800 font-medium'
                                  : isUnique
                                    ? 'text-emerald-700 font-medium'
                                    : 'text-slate-500'
                              }
                            >
                              {isDup
                                ? `Duplicate (Ignored · Folder 22)${q.duplicateReason ? ` — ${q.duplicateReason}` : ''}`
                                : isUnique
                                  ? `Distinct Part${q.partLabel ? `: ${q.partLabel}` : ''}`
                                  : 'Auto-checks parts & duplicates before ingest'}
                            </span>
                            {queuedFiles.length >= 2 && (
                              <button
                                type="button"
                                onClick={() => handleToggleQueuedDuplicate(q.localId)}
                                className="text-blue-700 hover:text-blue-800 font-medium whitespace-nowrap"
                              >
                                {isDup ? 'Keep Separate Part' : 'Mark Duplicate'}
                              </button>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove ${q.file.name}`}
                          onClick={() => handleRemoveQueuedFile(q.localId)}
                          className="p-1 text-slate-400 hover:text-red-600 shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Batch Note & Optional Manual Before/After Side-by-Side */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
            <div className="lg:col-span-6">
              <label htmlFor="pmo-batch-note" className="block text-xs font-medium text-slate-700 mb-1">
                Session Field Note (Optional)
              </label>
              <input
                id="pmo-batch-note"
                type="text"
                value={defaultNote}
                onChange={(e) => setDefaultNote(e.target.value)}
                placeholder="e.g. Afternoon inspection round after truss bolting sign-off"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              />
            </div>

            {uploadMode === 'change_detection' && activeBaseCases.length > 0 && (
              <div className="lg:col-span-6 pb-1.5">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={manualCompareEnabled}
                    onChange={(e) => setManualCompareEnabled(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                  />
                  <span>
                    Optional: Manually pick Before &amp; After Base Case side-by-side
                  </span>
                </label>
              </div>
            )}
          </div>

          {uploadMode === 'change_detection' && manualCompareEnabled && effectiveManualBaseCase && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
              <div className="lg:col-span-7">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Selected Project Base Case (&quot;Before&quot; in Folder 21)
                </label>
                <select
                  value={effectiveManualBaseCase.id}
                  onChange={(e) => setSelectedBaseCaseId(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                >
                  {sortedManualBaseCases.map((bc) => (
                    <option key={bc.id} value={bc.id}>
                      {bc.kbRef} · {bc.area} · {bc.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-5 grid grid-cols-2 gap-2.5">
                <div>
                  <div className="text-[11px] font-mono text-slate-500 mb-1 truncate">
                    BEFORE · {effectiveManualBaseCase.kbRef}
                  </div>
                  <img
                    src={effectiveManualBaseCase.imageUrl}
                    alt={effectiveManualBaseCase.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-20 rounded object-cover border border-slate-200"
                  />
                </div>
                <div>
                  <div className="text-[11px] font-mono text-blue-700 mb-1 truncate">AFTER · NEW UPLOAD</div>
                  {queuedFiles[0] ? (
                    <img
                      src={queuedFiles[0].previewDataUrl}
                      alt={queuedFiles[0].title}
                      className="w-full h-20 rounded object-cover border border-slate-200"
                    />
                  ) : (
                    <div className="w-full h-20 rounded border border-dashed border-slate-300 bg-white flex items-center justify-center text-[11px] text-slate-400 text-center px-2">
                      Select photo
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {uploading && uploadProgress && (
            <InlineProgressBar
              label={uploadProgress.label}
              detail={uploadProgress.detail}
              percent={uploadProgress.percent}
            />
          )}

          {uploadError && (
            <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">{uploadError}</div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-[11px] text-slate-500">
              {uploadMode === 'base_case'
                ? 'Stores baselines in KB Folder 21 · Updates agent workspaces'
                : manualCompareEnabled
                  ? 'Manual Base Case paired · Updates Folder 21/22, all agent workspaces & generates report'
                  : 'Location-scoped AI matching against Folder 21 · Updates all agent workspaces & generates report'}
            </span>
            <button
              type="submit"
              disabled={uploading || queuedFiles.length === 0 || !selectedLocation}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              {uploading
                ? queuedFiles.length > 1
                  ? `Matching Base Cases, Updating Workspaces & Consolidating Report (${queuedFiles.length})...`
                  : 'Auto-Matching Base Case, Updating Workspaces & Generating Report...'
                : uploadMode === 'base_case'
                  ? `Collect & Store ${queuedFiles.length || ''} Project Base Case${queuedFiles.length > 1 ? 's' : ''} (Folder 21)`
                  : queuedFiles.length > 1
                    ? `Ingest ${queuedFiles.length} Site Captures & Generate Consolidated Report`
                    : 'Ingest Site Capture, Match Base Case & Report Findings'}
            </button>
          </div>
        </form>
      </section>

      {/* Latest Ingestion / Consolidated Batch Report Panel */}
      {lastIngestionResult && (
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-slate-200">
            <div>
              <div className="text-xs font-mono text-blue-700">
                {lastIngestionResult.batchId} · KB Folder 22 (Site Engineer Uploads) → Folder 21 (Scope Base Case)
              </div>
              <h2 className="text-base font-semibold text-slate-900 mt-0.5">
                {lastIngestionResult.report
                  ? lastIngestionResult.report.title
                  : `${lastIngestionResult.evidenceList.length} Site Capture(s) Ingested`}
              </h2>
              {lastIngestionResult.report && (
                <div className="text-xs text-slate-500 mt-0.5">
                  {lastIngestionResult.report.reportType} · {lastIngestionResult.report.generatedAt}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {lastIngestionResult.report && (
                <button
                  type="button"
                  disabled={downloadingReportPdf}
                  onClick={() => void handleDownloadIngestionReport(lastIngestionResult.report!)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  {downloadingReportPdf ? 'Generating PDF...' : 'Download PDF Report'}
                </button>
              )}
              {onNavigateReports && (
                <button
                  type="button"
                  onClick={onNavigateReports}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Open in Executive Reports
                </button>
              )}
            </div>
          </div>

          {lastIngestionResult.emailDispatch && (
            <div
              className={`p-3 rounded-md border text-xs flex items-start gap-2.5 ${
                lastIngestionResult.emailDispatch.status === 'sent'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : lastIngestionResult.emailDispatch.status === 'failed'
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-semibold">
                  {lastIngestionResult.emailDispatch.status === 'sent'
                    ? 'Progress Reported · Approved Recipients Emailed'
                    : lastIngestionResult.emailDispatch.status === 'already_reported'
                      ? 'Progress Already Reported · Duplicate Email Skipped'
                      : lastIngestionResult.emailDispatch.status === 'failed'
                        ? 'Progress Flagged as Reported · Email Delivery Warning'
                        : 'Progress Flagged as Reported · Email Skipped'}
                </div>
                <div className="mt-0.5 text-[11px]">{lastIngestionResult.emailDispatch.message}</div>
              </div>
            </div>
          )}

          {lastIngestionResult.report && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-4 border-b border-slate-200">
                {lastIngestionResult.report.metrics.map((m) => (
                  <div key={m.label}>
                    <div className="text-xs text-slate-500">{m.label}</div>
                    <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-0.5">{m.value}</div>
                    <div className="text-xs font-mono tabular-nums text-slate-500">{m.delta}</div>
                  </div>
                ))}
              </div>
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-900">Executive Summary</div>
                <p className="text-xs text-slate-700 leading-relaxed">{lastIngestionResult.report.summary}</p>
              </div>
              <ul className="space-y-1.5 pt-2 border-t border-slate-100">
                {lastIngestionResult.report.highlights.map((h, idx) => (
                  <li key={idx} className="text-xs text-slate-700 flex items-start gap-2">
                    <span className="font-mono text-slate-400 tabular-nums shrink-0">0{idx + 1}.</span>
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          <div className="pt-3 border-t border-slate-200 space-y-2">
            <div className="text-xs font-semibold text-slate-900">
              Processed Captures &amp; Base Case Matching ({lastIngestionResult.evidenceList.length})
            </div>
            <div className="divide-y divide-slate-200">
              {lastIngestionResult.evidenceList.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => setSelectedEvidenceId(ev.id)}
                  className="w-full py-2.5 text-left flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50 px-2 rounded transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 truncate">
                      {ev.title} · <span className="font-mono text-slate-500">{ev.area}</span>
                      {ev.viewpointTag ? <span className="text-slate-500"> · {ev.viewpointTag}</span> : null}
                    </div>
                    <div className="text-[11px] text-slate-600 mt-0.5">
                      {ev.beforeKbRef
                        ? `Matched Base Case ${ev.beforeKbRef} (${ev.baseCaseMatchConfidence || 'Auto'}) · ${ev.baseCaseMatchReason || ev.changeDetectionSummary || ''}`
                        : `New Base Case stored (${ev.kbRef}) · ${ev.baseCaseMatchReason || ''}`}
                    </div>
                    {ev.crossCheck && (
                      <div className="text-[11px] mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600">
                        <span
                          className={`font-semibold ${
                            ev.crossCheck.scopeConformance === 'Out-of-Scope / Unapproved'
                              ? 'text-red-700'
                              : ev.crossCheck.scopeConformance === 'Partial / Deviation'
                                ? 'text-amber-700'
                                : ev.crossCheck.scopeConformance === 'In Scope'
                                  ? 'text-emerald-700'
                                  : 'text-slate-600'
                          }`}
                        >
                          {ev.crossCheck.scopeConformance}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span
                          className={`font-semibold tabular-nums ${
                            ev.crossCheck.scheduleAlignment === 'Behind Schedule'
                              ? 'text-red-700'
                              : ev.crossCheck.scheduleAlignment === 'Ahead of Schedule'
                                ? 'text-blue-700'
                                : ev.crossCheck.scheduleAlignment === 'On Schedule'
                                  ? 'text-emerald-700'
                                  : 'text-slate-600'
                          }`}
                        >
                          {ev.crossCheck.scheduleAlignment}
                          {typeof ev.crossCheck.scheduleVarianceDays === 'number' && ev.crossCheck.scheduleVarianceDays !== 0
                            ? ` (${ev.crossCheck.scheduleVarianceDays > 0 ? `+${ev.crossCheck.scheduleVarianceDays}` : ev.crossCheck.scheduleVarianceDays}d)`
                            : ''}
                        </span>
                        {ev.crossCheck.matchedDrawingRefs.length > 0 && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="font-mono text-slate-500">
                              Drawings: {ev.crossCheck.matchedDrawingRefs.slice(0, 2).join(', ')}
                            </span>
                          </>
                        )}
                        {ev.crossCheck.matchedActivityCodes.length > 0 && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="font-mono text-slate-500">
                              Schedule: {ev.crossCheck.matchedActivityCodes.slice(0, 3).join(', ')}
                            </span>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-blue-700 shrink-0 tabular-nums">
                    {ev.intakeKbRef ? `${ev.intakeKbRef} → ` : ''}
                    {ev.kbRef}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {lastIngestionResult.ignoredDuplicates && lastIngestionResult.ignoredDuplicates.length > 0 && (
            <div className="pt-3 border-t border-slate-200 space-y-2">
              <div className="text-xs font-semibold text-slate-800">
                Ignored Duplicate Session Captures — Saved to KB Folder 22 Only ({lastIngestionResult.ignoredDuplicates.length})
              </div>
              <div className="divide-y divide-slate-200 rounded-md border border-slate-200 bg-slate-50 px-3">
                {lastIngestionResult.ignoredDuplicates.map((dup) => (
                  <div key={dup.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={dup.imageUrl}
                        alt={dup.title}
                        className="w-12 h-10 rounded object-cover border border-slate-200 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">
                          {dup.title} · <span className="font-mono text-slate-500">{dup.area}</span>
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5">
                          Duplicate of <span className="font-medium">{dup.duplicateOfTitle}</span>
                          {dup.duplicateOfKbRef ? ` (${dup.duplicateOfKbRef})` : ''} · {dup.reason}
                        </div>
                      </div>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 shrink-0">
                      {dup.intakeKbRef} · Ignored
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Gallery Filter Bar & Visual Capture Gallery */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-sm font-semibold text-slate-900">
            Site Visual History &amp; Active Base Cases ({filteredGalleryEvidence.length})
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onCleanDuplicates && (
              <button
                type="button"
                disabled={cleaningDuplicates}
                onClick={() => void handleRunDuplicateCleanup()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-blue-700 ${cleaningDuplicates ? 'animate-spin' : ''}`} />
                {cleaningDuplicates ? 'Scanning Project...' : 'Scan & Clean Duplicates'}
              </button>
            )}
            <label htmlFor="gallery-location-filter" className="text-xs text-slate-500 whitespace-nowrap">
              Filter by Location:
            </label>
            <select
              id="gallery-location-filter"
              value={galleryLocationFilter}
              onChange={(e) => setGalleryLocationFilter(e.target.value)}
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="all">All Site Locations</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {cleanResultBanner && (
          <div
            className={`p-3 rounded-md border text-xs flex items-center justify-between gap-3 ${
              cleanResultBanner.kind === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : cleanResultBanner.kind === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            <span>{cleanResultBanner.text}</span>
            <button
              type="button"
              onClick={() => setCleanResultBanner(null)}
              className="text-slate-500 hover:text-slate-800 shrink-0"
              aria-label="Dismiss duplicate scan banner"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {filteredGalleryEvidence.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSelectedEvidenceId(item.id);
                setVisualError(null);
              }}
              className={`text-left bg-white border rounded-lg overflow-hidden transition-colors ${
                selectedEvidence?.id === item.id ? 'border-blue-700 ring-1 ring-blue-700/20' : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="relative h-44 bg-slate-100">
                {item.mediaKind === 'video' && item.videoUrl ? (
                  <video src={item.videoUrl} poster={item.imageUrl} muted className="w-full h-full object-cover" />
                ) : (
                  <img
                    src={item.imageUrl}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                )}
              </div>
              <div className="p-4">
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 gap-2">
                  <span className="truncate">
                    {item.captureType} · {item.kbRef}
                  </span>
                  <span
                    className={`shrink-0 ${
                      item.baseCaseStatus === 'Active Base Case'
                        ? 'text-blue-700 font-semibold'
                        : item.baseCaseStatus === 'Unmatched Angle' || item.needsBaseCaseReview
                          ? 'text-amber-700 font-semibold'
                          : 'text-slate-400'
                    }`}
                  >
                    {item.baseCaseStatus === 'Active Base Case'
                      ? 'Active Base Case'
                      : item.baseCaseStatus === 'Unmatched Angle' || item.needsBaseCaseReview
                        ? 'Unmatched Angle'
                        : item.capturedAt}
                  </span>
                </div>
                <div className="text-sm font-semibold text-slate-900 mt-1 line-clamp-1">{item.title}</div>
                <div className="text-xs text-slate-500 mt-0.5 truncate">
                  {item.area}
                  {item.viewpointTag ? ` · ${item.viewpointTag}` : ''} · {item.contractor}
                </div>
                {item.crossCheck && (
                  <div className="mt-1.5 text-[11px] font-medium truncate">
                    <span
                      className={
                        item.crossCheck.scopeConformance === 'Out-of-Scope / Unapproved'
                          ? 'text-red-700'
                          : item.crossCheck.scopeConformance === 'Partial / Deviation'
                            ? 'text-amber-700'
                            : item.crossCheck.scopeConformance === 'In Scope'
                              ? 'text-emerald-700'
                              : 'text-slate-500'
                      }
                    >
                      {item.crossCheck.scopeConformance}
                    </span>
                    <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                    <span
                      className={`tabular-nums ${
                        item.crossCheck.scheduleAlignment === 'Behind Schedule'
                          ? 'text-red-700'
                          : item.crossCheck.scheduleAlignment === 'Ahead of Schedule'
                            ? 'text-blue-700'
                            : item.crossCheck.scheduleAlignment === 'On Schedule'
                              ? 'text-emerald-700'
                              : 'text-slate-500'
                      }`}
                    >
                      {item.crossCheck.scheduleAlignment}
                      {typeof item.crossCheck.scheduleVarianceDays === 'number' && item.crossCheck.scheduleVarianceDays !== 0
                        ? ` (${item.crossCheck.scheduleVarianceDays > 0 ? `+${item.crossCheck.scheduleVarianceDays}` : item.crossCheck.scheduleVarianceDays}d)`
                        : ''}
                    </span>
                  </div>
                )}
                {item.controlStatus && (
                  <div
                    className={`mt-1.5 text-[11px] font-semibold truncate ${
                      item.controlStatus === 'Out of Control'
                        ? 'text-red-700'
                        : item.controlStatus === 'Watch / Minor Variance'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                    }`}
                  >
                    Control: {item.controlStatus}
                    {item.materialTakeoff && item.materialTakeoff.recognizedMaterials.length > 0
                      ? ` · ${item.materialTakeoff.recognizedMaterials.length} materials quantified`
                      : ''}
                  </div>
                )}
                {item.progressReported && (
                  <div className="mt-1 text-[11px] font-medium text-emerald-700 truncate">
                    Progress Reported
                    {item.progressEmailStatus === 'Sent' && item.progressEmailRecipients?.length
                      ? ` · Emailed ${item.progressEmailRecipients.length} approved`
                      : item.progressEmailStatus
                        ? ` · Email ${item.progressEmailStatus}`
                        : ''}
                  </div>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* 8-Agent Visual Before/After Inspector */}
      {selectedEvidence && (
        <section className="bg-white border border-slate-200 rounded-lg p-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-5 space-y-3">
              {selectedEvidence.beforeImageUrl ? (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <div className="text-[11px] font-mono text-slate-500 mb-1 truncate">
                      BEFORE · {selectedEvidence.beforeKbRef || 'Indexed Base'}
                    </div>
                    <img
                      src={selectedEvidence.beforeImageUrl}
                      alt={`Before ${selectedEvidence.title}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-52 object-cover rounded-md border border-slate-200"
                    />
                  </div>
                  <div>
                    <div className="text-[11px] font-mono text-blue-700 font-semibold mb-1 truncate">
                      AFTER · {selectedEvidence.kbRef}
                    </div>
                    {selectedEvidence.mediaKind === 'video' && selectedEvidence.videoUrl ? (
                      <video
                        src={selectedEvidence.videoUrl}
                        poster={selectedEvidence.imageUrl}
                        controls
                        className="w-full h-52 object-cover rounded-md border border-slate-200 bg-slate-950"
                      />
                    ) : (
                      <img
                        src={selectedEvidence.imageUrl}
                        alt={selectedEvidence.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-52 object-cover rounded-md border border-slate-200"
                      />
                    )}
                  </div>
                </div>
              ) : selectedEvidence.mediaKind === 'video' && selectedEvidence.videoUrl ? (
                <video
                  src={selectedEvidence.videoUrl}
                  poster={selectedEvidence.imageUrl}
                  controls
                  className="w-full h-72 object-cover rounded-md border border-slate-200 bg-slate-950"
                />
              ) : (
                <img
                  src={selectedEvidence.imageUrl}
                  alt={selectedEvidence.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-72 object-cover rounded-md border border-slate-200"
                />
              )}
              <div className="text-xs text-slate-500 flex items-center justify-between gap-2">
                <span className="truncate">
                  {selectedEvidence.area}
                  {selectedEvidence.viewpointTag ? ` · ${selectedEvidence.viewpointTag}` : ''} · {selectedEvidence.discipline}
                </span>
                <span className="font-mono text-slate-600 shrink-0">
                  {selectedEvidence.baseCaseStatus || 'Active Base Case'} · {selectedEvidence.kbRef}
                </span>
              </div>
            </div>

            <div className="lg:col-span-7 space-y-4">
              <div>
                <div className="flex items-center gap-2 text-xs font-mono text-blue-700">
                  <Camera className="w-3.5 h-3.5" />
                  <span>
                    {selectedEvidence.beforeImageUrl
                      ? 'Scope Agent Before-vs-After Change Detection & 8-Agent Audit'
                      : '8-Agent Automated Site Visual Inspection'}
                  </span>
                </div>
                <h2 className="text-lg font-semibold text-slate-900 mt-1">{selectedEvidence.title}</h2>

                {(selectedEvidence.baseCaseStatus === 'Unmatched Angle' || selectedEvidence.needsBaseCaseReview) &&
                  onPromoteBaseCase && (
                    <div className="mt-2.5 p-3 rounded-md bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                      <div className="text-amber-900">
                        <span className="font-semibold">Unmatched Angle (Not yet a Base Case): </span>
                        Stored in Site Captures without overwriting Folder 21 baselines. Promote only if this is a genuinely new reference viewpoint for this zone.
                      </div>
                      <button
                        type="button"
                        disabled={promotingId === selectedEvidence.id}
                        onClick={() => void handlePromoteSelectedToBaseCase(selectedEvidence.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {promotingId === selectedEvidence.id ? 'Promoting...' : 'Promote to Base Case'}
                      </button>
                    </div>
                  )}

                {(selectedEvidence.changeDetectionSummary || selectedEvidence.baseCaseMatchReason) && (
                  <div className="mt-2 p-2.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
                    {selectedEvidence.baseCaseMatchReason && (
                      <div>
                        <span className="font-semibold text-slate-900">Base Case Match: </span>
                        {selectedEvidence.baseCaseMatchReason}
                        {selectedEvidence.intakeKbRef && (
                          <span className="font-mono text-slate-500"> · Intake {selectedEvidence.intakeKbRef}</span>
                        )}
                      </div>
                    )}
                    {selectedEvidence.changeDetectionSummary && (
                      <div>
                        <span className="font-semibold text-slate-900">Scope Agent Summary: </span>
                        {selectedEvidence.changeDetectionSummary}
                      </div>
                    )}
                  </div>
                )}

                {selectedEvidence.crossCheck && (
                  <div className="mt-3 p-3.5 rounded-md border border-slate-200 bg-white space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                        <Link2 className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                        <span>Scope &amp; Schedule Baseline Cross-Check</span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                        {selectedEvidence.crossCheck.locationName} · {selectedEvidence.crossCheck.evaluatedAt}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                      <div className="space-y-1.5">
                        <div className="text-[11px] text-slate-500">Scope Agent vs Drawings &amp; Scope</div>
                        <div className="flex items-center gap-1.5 font-semibold">
                          {selectedEvidence.crossCheck.scopeConformance === 'Out-of-Scope / Unapproved' ? (
                            <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          ) : selectedEvidence.crossCheck.scopeConformance === 'Partial / Deviation' ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          )}
                          <span
                            className={
                              selectedEvidence.crossCheck.scopeConformance === 'Out-of-Scope / Unapproved'
                                ? 'text-red-700'
                                : selectedEvidence.crossCheck.scopeConformance === 'Partial / Deviation'
                                  ? 'text-amber-700'
                                  : selectedEvidence.crossCheck.scopeConformance === 'In Scope'
                                    ? 'text-emerald-700'
                                    : 'text-slate-600'
                            }
                          >
                            {selectedEvidence.crossCheck.scopeConformance}
                          </span>
                        </div>
                        <p className="text-slate-700 leading-relaxed">{selectedEvidence.crossCheck.scopeSummary}</p>
                        {selectedEvidence.crossCheck.outOfScopeFindings && (
                          <p className="text-red-800 bg-red-50 border border-red-200 rounded px-2 py-1 text-[11px]">
                            <span className="font-semibold">Out-of-Scope Flag: </span>
                            {selectedEvidence.crossCheck.outOfScopeFindings}
                          </p>
                        )}
                        <div className="text-[11px] font-mono text-slate-500 pt-0.5">
                          Drawings:{' '}
                          {selectedEvidence.crossCheck.matchedDrawingRefs.length > 0
                            ? selectedEvidence.crossCheck.matchedDrawingRefs.join(', ')
                            : 'No linked drawings'}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[11px] text-slate-500">Schedule Agent vs Planned Activities</div>
                        <div className="flex items-center gap-1.5 font-semibold tabular-nums">
                          {selectedEvidence.crossCheck.scheduleAlignment === 'Behind Schedule' ? (
                            <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          ) : selectedEvidence.crossCheck.scheduleAlignment === 'Ahead of Schedule' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                          ) : selectedEvidence.crossCheck.scheduleAlignment === 'On Schedule' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          )}
                          <span
                            className={
                              selectedEvidence.crossCheck.scheduleAlignment === 'Behind Schedule'
                                ? 'text-red-700'
                                : selectedEvidence.crossCheck.scheduleAlignment === 'Ahead of Schedule'
                                  ? 'text-blue-700'
                                  : selectedEvidence.crossCheck.scheduleAlignment === 'On Schedule'
                                    ? 'text-emerald-700'
                                    : 'text-slate-600'
                            }
                          >
                            {selectedEvidence.crossCheck.scheduleAlignment}
                            {typeof selectedEvidence.crossCheck.scheduleVarianceDays === 'number' &&
                            selectedEvidence.crossCheck.scheduleVarianceDays !== 0
                              ? ` (${
                                  selectedEvidence.crossCheck.scheduleVarianceDays > 0
                                    ? `+${selectedEvidence.crossCheck.scheduleVarianceDays}`
                                    : selectedEvidence.crossCheck.scheduleVarianceDays
                                }d)`
                              : ''}
                          </span>
                        </div>
                        <p className="text-slate-700 leading-relaxed">{selectedEvidence.crossCheck.scheduleSummary}</p>
                        <div className="text-[11px] font-mono text-slate-500 pt-0.5">
                          Activities:{' '}
                          {selectedEvidence.crossCheck.matchedActivityCodes.length > 0
                            ? selectedEvidence.crossCheck.matchedActivityCodes.join(', ')
                            : 'No linked activities'}
                          {selectedEvidence.crossCheck.matchedWbsNames.length > 0
                            ? ` · WBS: ${selectedEvidence.crossCheck.matchedWbsNames.slice(0, 2).join('; ')}`
                            : ''}
                        </div>
                      </div>
                    </div>

                    {selectedEvidence.crossCheck.recommendedAction && (
                      <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-700">
                        <span className="font-semibold text-slate-900">Recommended Action: </span>
                        {selectedEvidence.crossCheck.recommendedAction}
                      </div>
                    )}
                  </div>
                )}

                {(selectedEvidence.materialTakeoff || selectedEvidence.controlStatus) && (
                  <div className="mt-3">
                    <MaterialTakeoffPanel
                      materialTakeoff={selectedEvidence.materialTakeoff}
                      controlStatus={selectedEvidence.controlStatus ?? selectedEvidence.crossCheck?.controlStatus}
                      controlRationale={selectedEvidence.controlRationale ?? selectedEvidence.crossCheck?.controlRationale}
                      kbEvidenceRefs={selectedEvidence.crossCheck?.kbEvidenceRefs}
                    />
                  </div>
                )}

                <div className="divide-y divide-slate-200 mt-2">
                  {selectedEvidence.agentEvaluations.length > 0 ? (
                    <>
                      {selectedEvidence.agentEvaluations.map((ev) => (
                        <div key={ev.agentName} className="py-2.5 flex items-start justify-between gap-4">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-semibold text-slate-900">{ev.agentName}</span>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="text-slate-500">{ev.question}</span>
                            </div>
                            <p className="text-xs text-slate-700 mt-0.5">{ev.finding}</p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 text-xs font-medium">
                            {ev.severity === 'Critical' ? (
                              <ShieldAlert className="w-3.5 h-3.5 text-red-600" />
                            ) : ev.severity === 'Warning' ? (
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            )}
                            <span
                              className={
                                ev.severity === 'Critical'
                                  ? 'text-red-700'
                                  : ev.severity === 'Warning'
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                              }
                            >
                              {ev.severity}
                            </span>
                          </div>
                        </div>
                      ))}
                      <div className="pt-2.5 text-[11px] text-slate-500">
                        Workspaces synchronized across Scope, Schedule, Material, Safety, Quality, Cost, Risk, PMO Director &amp; Site Progress agents.
                      </div>
                    </>
                  ) : (
                    <div className="py-6 text-center space-y-3">
                      <p className="text-xs text-slate-600">
                        Visual capture saved to Knowledge Base (<span className="font-mono">{selectedEvidence.kbRef}</span>).
                        8-agent AI evaluation is pending.
                      </p>
                      <button
                        type="button"
                        disabled={analyzingVisual}
                        onClick={handleVisualAnalyze}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${analyzingVisual ? 'animate-spin' : ''}`} />
                        {analyzingVisual ? 'Evaluating 8 Agents...' : 'Run 8-Agent Visual Inspection'}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-4 border-t border-slate-200 space-y-2">
                <label htmlFor="visual-inspector-note" className="block text-xs font-medium text-slate-700">
                  Field Update or Inspector Observation (Live Multi-Agent Re-Evaluation)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="visual-inspector-note"
                    type="text"
                    value={inspectorNote}
                    onChange={(e) => setInspectorNote(e.target.value)}
                    placeholder="e.g. Lanyard tie-off verified by HSE officer; wind gusts rising to 38 km/h"
                    className="flex-1 px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                  />
                  <button
                    type="button"
                    disabled={analyzingVisual}
                    onClick={handleVisualAnalyze}
                    className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    {analyzingVisual ? 'Evaluating 8 Agents...' : 'Re-Run 8-Agent Check'}
                  </button>
                </div>
                {visualError && (
                  <div className="p-2.5 rounded-md bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900">
                    <span>{visualError}</span>
                    <button
                      type="button"
                      disabled={analyzingVisual}
                      onClick={handleVisualAnalyze}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-amber-900 bg-white border border-amber-300 rounded hover:bg-amber-100/60 disabled:opacity-50 shrink-0 self-start sm:self-auto"
                    >
                      <RefreshCw className={`w-3 h-3 ${analyzingVisual ? 'animate-spin' : ''}`} />
                      Retry
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Enlarged Printable QR Code Modal */}
      {showQrModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200">
              <div>
                <div className="text-[11px] font-mono text-blue-700">
                  PMO-Digital Twin · {state.projectCode}
                </div>
                <h2 className="text-base font-semibold text-slate-900 mt-0.5">
                  Site Engineer Field Capture QR Code
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close QR dialog"
                onClick={() => setShowQrModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="modal-qr-location-select" className="block text-xs font-medium text-slate-700 mb-1">
                  Target Site Location
                </label>
                <select
                  id="modal-qr-location-select"
                  value={linkScopeLocationId}
                  onChange={(e) => setLinkScopeLocationId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="all">All Site Locations (Engineer Picks)</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="p-4 rounded-lg border border-slate-200 bg-slate-50 flex flex-col items-center text-center space-y-2.5">
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt={`Scannable QR code for ${scopedLinkLocation ? scopedLinkLocation.name : 'All Site Locations'}`}
                    className="w-56 h-56 bg-white p-2 rounded-md border border-slate-200"
                  />
                )}
                <div className="text-xs font-semibold text-slate-900">
                  {scopedLinkLocation ? scopedLinkLocation.name : 'All Site Locations'}
                </div>
                <div className="text-[11px] font-mono text-slate-500 break-all px-2">
                  {liveCollectionUrl}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={handleCopyLiveLink}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedLink ? 'Copied URL' : 'Copy URL'}
              </button>
              <button
                type="button"
                disabled={!qrDataUrl}
                onClick={handleDownloadQrPoster}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                Download Printable QR Card
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
