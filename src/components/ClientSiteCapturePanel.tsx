import { useRef, useState } from 'react';
import {
  Camera,
  Upload,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  MapPin,
  Loader2,
  X,
  Image as ImageIcon,
  RefreshCw,
} from 'lucide-react';
import type {
  DuplicateCaptureRecord,
  ExecutiveReport,
  PlatformState,
  ProgressEmailDispatchResult,
  SiteVisualEvidence,
} from '../types/pmo.ts';
import type { VisualQueueItemPayload } from './SiteCaptureView.tsx';
import { MaterialTakeoffPanel } from './MaterialTakeoffPanel.tsx';

interface ClientSiteCapturePanelProps {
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
  onAnalyzeVisual: (evidenceId: string, fieldNote: string) => Promise<void>;
}

interface PendingUploadFile {
  id: string;
  fileName: string;
  mediaKind: 'image' | 'video';
  dataUrl: string;
  keyframeDataUrl?: string;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

async function extractVideoKeyframe(videoDataUrl: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.src = videoDataUrl;
    const cleanup = () => {
      video.src = '';
    };
    video.onloadeddata = () => {
      try {
        video.currentTime = Math.min(1, Number.isFinite(video.duration) ? video.duration / 3 : 0.2);
      } catch {
        cleanup();
        resolve(undefined);
      }
    };
    video.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(video.videoWidth || 960, 1280);
        canvas.height = Math.min(video.videoHeight || 540, 720);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const jpg = canvas.toDataURL('image/jpeg', 0.8);
          cleanup();
          resolve(jpg);
          return;
        }
      } catch {
        // ignore canvas errors
      }
      cleanup();
      resolve(undefined);
    };
    video.onerror = () => {
      cleanup();
      resolve(undefined);
    };
    window.setTimeout(() => {
      cleanup();
      resolve(undefined);
    }, 4000);
  });
}

export function ClientSiteCapturePanel({
  state,
  onIngestVisualBatch,
  onSuggestLocation,
  onAnalyzeVisual,
}: ClientSiteCapturePanelProps) {
  const [selectedLocationId, setSelectedLocationId] = useState<string>(state.siteLocations[0]?.id ?? '');
  const [fieldNote, setFieldNote] = useState('');
  const [queuedFiles, setQueuedFiles] = useState<PendingUploadFile[]>([]);
  const [detectingZone, setDetectingZone] = useState(false);
  const [zoneHint, setZoneHint] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latestResult, setLatestResult] = useState<{
    batchId: string;
    evidenceList: SiteVisualEvidence[];
    report?: ExecutiveReport;
    warnings?: string[];
  } | null>(null);
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | null>(null);
  const [reanalyzingId, setReanalyzingId] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const activeLocation =
    state.siteLocations.find((loc) => loc.id === selectedLocationId) ?? state.siteLocations[0] ?? null;

  const handleFilesAdded = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);
    const additions: PendingUploadFile[] = [];

    for (const file of Array.from(fileList).slice(0, 6)) {
      const isVideo = file.type.startsWith('video/');
      const isImage = file.type.startsWith('image/');
      if (!isImage && !isVideo) continue;
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const keyframeDataUrl = isVideo ? await extractVideoKeyframe(dataUrl) : undefined;
        additions.push({
          id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          fileName: file.name,
          mediaKind: isVideo ? 'video' : 'image',
          dataUrl,
          keyframeDataUrl,
        });
      } catch {
        setErrorMsg(`Could not read ${file.name}.`);
      }
    }

    if (additions.length > 0) {
      setQueuedFiles((prev) => [...prev, ...additions].slice(0, 8));
    }
  };

  const handleAutoDetectZone = async () => {
    const sample = queuedFiles[0];
    if (!sample) return;
    setDetectingZone(true);
    setZoneHint(null);
    setErrorMsg(null);
    try {
      const suggestion = await onSuggestLocation({
        mediaDataUrl: sample.mediaKind === 'image' ? sample.dataUrl : undefined,
        keyframeDataUrl: sample.keyframeDataUrl,
        fileName: sample.fileName,
      });
      if (suggestion.locationId) {
        setSelectedLocationId(suggestion.locationId);
        setZoneHint(`Matched ${suggestion.locationName} (${suggestion.confidence} confidence) · ${suggestion.reason}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to auto-detect zone.');
    } finally {
      setDetectingZone(false);
    }
  };

  const handleSubmitCapture = async () => {
    if (queuedFiles.length === 0 || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const loc = activeLocation;
      const items: VisualQueueItemPayload[] = queuedFiles.map((f, idx) => ({
        title: f.fileName.replace(/\.[^.]+$/, '') || `Field Capture ${idx + 1}`,
        locationId: loc?.id ?? '',
        area: loc?.name ?? 'Project Site',
        discipline: loc?.defaultDiscipline ?? 'General Construction',
        contractor: loc?.defaultContractor ?? 'Site Team',
        captureType: f.mediaKind === 'video' ? 'Site Video' : 'Site Photo',
        fieldNote: fieldNote.trim() || 'Submitted via Client Site Capture portal.',
        mediaKind: f.mediaKind,
        mediaDataUrl: f.dataUrl,
        keyframeDataUrl: f.keyframeDataUrl,
      }));

      const res = await onIngestVisualBatch({
        items,
        uploadMode: 'change_detection',
        matchingMode: 'auto',
        defaultLocationId: loc?.id,
        captureSource: 'Client Workspace Site Capture',
      });

      setLatestResult({
        batchId: res.batchId,
        evidenceList: res.evidenceList,
        report: res.report,
        warnings: res.warnings,
      });
      if (res.evidenceList[0]) {
        setSelectedEvidenceId(res.evidenceList[0].id);
      }
      setQueuedFiles([]);
      setFieldNote('');
      setZoneHint(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Site capture submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReevaluate = async (ev: SiteVisualEvidence) => {
    setReanalyzingId(ev.id);
    setErrorMsg(null);
    try {
      await onAnalyzeVisual(ev.id, 'Client requested fresh scope, schedule, and BOQ evaluation.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Re-evaluation failed.');
    } finally {
      setReanalyzingId(null);
    }
  };

  const inspectedEvidence =
    state.siteEvidence.find((e) => e.id === selectedEvidenceId) ??
    latestResult?.evidenceList[0] ??
    state.siteEvidence[0] ??
    null;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Site Capture</h1>
        <p className="text-sm text-slate-600 max-w-2xl">
          Submit site photos or short walkthrough clips. Your submission is automatically compared against project
          drawings, baseline schedule, approved materials, and BOQ quantities.
        </p>
      </div>

      {/* Capture Composer + Instant Assessment Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Clean Upload Form */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">1. Capture or Upload Site Media</h2>
            <p className="text-xs text-slate-500">Supports JPG, PNG, WebP photos and short MP4/MOV walkthroughs.</p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 px-4 py-3 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap"
            >
              <Camera className="w-4 h-4" />
              Take Photo
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 px-4 py-3 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              Choose Files
            </button>
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                void handleFilesAdded(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*"
              multiple
              className="hidden"
              onChange={(e) => {
                void handleFilesAdded(e.target.files);
                e.target.value = '';
              }}
            />
          </div>

          {/* Queued Thumbnails */}
          {queuedFiles.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span className="font-medium font-mono tabular-nums">{queuedFiles.length} file(s) ready</span>
                <button
                  type="button"
                  onClick={() => setQueuedFiles([])}
                  className="text-slate-500 hover:text-slate-800 transition-colors"
                >
                  Clear all
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                {queuedFiles.map((f) => (
                  <div key={f.id} className="relative rounded-lg overflow-hidden border border-slate-200 bg-slate-100 aspect-[4/3]">
                    {f.mediaKind === 'image' || f.keyframeDataUrl ? (
                      <img
                        src={f.mediaKind === 'image' ? f.dataUrl : f.keyframeDataUrl}
                        alt={f.fileName}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-slate-500">Video</div>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove ${f.fileName}`}
                      onClick={() => setQueuedFiles((prev) => prev.filter((item) => item.id !== f.id))}
                      className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-slate-900/75 text-white flex items-center justify-center hover:bg-slate-900"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Zone Selector */}
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="client-capture-zone" className="text-xs font-semibold text-slate-900">
                2. Project Zone
              </label>
              {queuedFiles.length > 0 && state.siteLocations.length > 0 && (
                <button
                  type="button"
                  disabled={detectingZone}
                  onClick={() => void handleAutoDetectZone()}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-800 disabled:opacity-50"
                >
                  {detectingZone ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <MapPin className="w-3.5 h-3.5" />}
                  {detectingZone ? 'Detecting...' : 'Auto-Detect Zone'}
                </button>
              )}
            </div>

            {state.siteLocations.length > 0 ? (
              <select
                id="client-capture-zone"
                value={selectedLocationId}
                onChange={(e) => setSelectedLocationId(e.target.value)}
                className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              >
                {state.siteLocations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name} · {loc.sector} ({loc.level})
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-xs text-slate-500">
                No predefined zones configured yet. Media will be logged under general project site progress.
              </p>
            )}

            {zoneHint && <p className="text-xs text-blue-700">{zoneHint}</p>}
          </div>

          {/* Field Note */}
          <div className="space-y-1.5">
            <label htmlFor="client-capture-note" className="text-xs font-semibold text-slate-900">
              3. Field Observation (Optional)
            </label>
            <textarea
              id="client-capture-note"
              rows={3}
              value={fieldNote}
              onChange={(e) => setFieldNote(e.target.value)}
              placeholder="Example: Blockwork partition completed along Grid B-4, MEP rough-in started..."
              className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700 resize-none"
            />
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{errorMsg}</div>
          )}

          <button
            type="button"
            disabled={queuedFiles.length === 0 || submitting}
            onClick={() => void handleSubmitCapture()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Evaluating Against Project Baseline...
              </>
            ) : (
              'Submit & Evaluate Site Progress'
            )}
          </button>

          {latestResult && (
            <div className="pt-3 border-t border-slate-100 text-xs text-emerald-700 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                Submission recorded ({latestResult.evidenceList.length} capture evaluated and synced to dashboard).
              </span>
            </div>
          )}
        </section>

        {/* Right: Clean Assessment Result View */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          {!inspectedEvidence ? (
            <div className="py-16 text-center space-y-3">
              <ImageIcon className="w-8 h-8 text-slate-300 mx-auto" />
              <div className="text-sm font-semibold text-slate-900">No Site Assessments Yet</div>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Upload your first site photo on the left to receive an automated scope, schedule, material, and BOQ
                evaluation.
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>{inspectedEvidence.area}</span>
                    <span aria-hidden="true">·</span>
                    <span>{inspectedEvidence.discipline}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{inspectedEvidence.capturedAt}</span>
                  </div>
                  <h2 className="text-lg font-bold text-slate-900 truncate">{inspectedEvidence.title}</h2>
                </div>
                <button
                  type="button"
                  disabled={reanalyzingId === inspectedEvidence.id}
                  onClick={() => void handleReevaluate(inspectedEvidence)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${reanalyzingId === inspectedEvidence.id ? 'animate-spin' : ''}`} />
                  Refresh Evaluation
                </button>
              </div>

              {/* Photo / Before-After Visual */}
              <div className={`grid gap-4 ${inspectedEvidence.beforeImageUrl ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
                {inspectedEvidence.beforeImageUrl && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-500">Baseline Reference</div>
                    <div className="aspect-[16/10] rounded-lg overflow-hidden border border-slate-200 bg-slate-100">
                      {!failedImages[`before-${inspectedEvidence.id}`] ? (
                        <img
                          src={inspectedEvidence.beforeImageUrl}
                          alt={`Baseline of ${inspectedEvidence.area}`}
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setFailedImages((prev) => ({ ...prev, [`before-${inspectedEvidence.id}`]: true }))
                          }
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                          Baseline preview unavailable
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-500">
                    {inspectedEvidence.beforeImageUrl ? 'Latest Site Capture' : 'Captured Site View'}
                  </div>
                  <div className="aspect-[16/10] rounded-lg overflow-hidden border border-slate-200 bg-slate-100">
                    {!failedImages[`curr-${inspectedEvidence.id}`] ? (
                      <img
                        src={inspectedEvidence.imageUrl}
                        alt={inspectedEvidence.title}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedImages((prev) => ({ ...prev, [`curr-${inspectedEvidence.id}`]: true }))
                        }
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                        Site preview unavailable
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Clean 3-Column Assessment Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 py-4 border-y border-slate-100">
                <div>
                  <div className="text-xs text-slate-500">Control Posture</div>
                  <div
                    className={`mt-1 inline-flex items-center gap-1.5 text-sm font-semibold ${
                      (inspectedEvidence.controlStatus ?? inspectedEvidence.crossCheck?.controlStatus) ===
                      'Out of Control'
                        ? 'text-red-700'
                        : (inspectedEvidence.controlStatus ?? inspectedEvidence.crossCheck?.controlStatus) ===
                            'Watch / Minor Variance'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                    }`}
                  >
                    {(inspectedEvidence.controlStatus ?? inspectedEvidence.crossCheck?.controlStatus) ===
                    'Out of Control' ? (
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                    ) : (inspectedEvidence.controlStatus ?? inspectedEvidence.crossCheck?.controlStatus) ===
                      'Watch / Minor Variance' ? (
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    )}
                    <span>
                      {inspectedEvidence.controlStatus ??
                        inspectedEvidence.crossCheck?.controlStatus ??
                        'Evaluated'}
                    </span>
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500">Scope Verification</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900">
                    {inspectedEvidence.crossCheck?.scopeConformance ?? 'Recorded'}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-slate-500">Schedule Alignment</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900 font-mono tabular-nums">
                    {inspectedEvidence.crossCheck?.scheduleAlignment ?? 'Pending Baseline'}
                    {typeof inspectedEvidence.crossCheck?.scheduleVarianceDays === 'number'
                      ? ` (${inspectedEvidence.crossCheck.scheduleVarianceDays > 0 ? '+' : ''}${inspectedEvidence.crossCheck.scheduleVarianceDays}d)`
                      : ''}
                  </div>
                </div>
              </div>

              {/* Plain-English Progress & Cross-Check Summary */}
              {(inspectedEvidence.changeDetectionSummary ||
                inspectedEvidence.crossCheck?.scopeSummary ||
                inspectedEvidence.controlRationale) && (
                <div className="space-y-2 text-sm text-slate-700 leading-relaxed">
                  {inspectedEvidence.controlRationale && (
                    <p className="font-medium text-slate-900">{inspectedEvidence.controlRationale}</p>
                  )}
                  {inspectedEvidence.changeDetectionSummary && <p>{inspectedEvidence.changeDetectionSummary}</p>}
                  {inspectedEvidence.crossCheck?.scopeSummary && (
                    <p className="text-xs text-slate-600">{inspectedEvidence.crossCheck.scopeSummary}</p>
                  )}
                  {inspectedEvidence.crossCheck?.scheduleSummary && (
                    <p className="text-xs text-slate-600">{inspectedEvidence.crossCheck.scheduleSummary}</p>
                  )}
                </div>
              )}

              {/* Material Recognition & BOQ Quantities */}
              {inspectedEvidence.materialTakeoff && (
                <div className="pt-2 border-t border-slate-100">
                  <MaterialTakeoffPanel
                    materialTakeoff={inspectedEvidence.materialTakeoff}
                    kbEvidenceRefs={inspectedEvidence.crossCheck?.kbEvidenceRefs}
                    compact
                  />
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {/* Recent Verified Captures Strip */}
      {state.siteEvidence.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Recent Site Submissions</h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {state.siteEvidence.length} total captures
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {state.siteEvidence.slice(0, 8).map((ev) => {
              const isSelected = inspectedEvidence?.id === ev.id;
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => setSelectedEvidenceId(ev.id)}
                  className={`text-left bg-white rounded-xl border transition-colors overflow-hidden ${
                    isSelected ? 'border-blue-700 ring-2 ring-blue-700/15' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="aspect-[16/10] bg-slate-100 overflow-hidden">
                    {!failedImages[`thumb-${ev.id}`] ? (
                      <img
                        src={ev.imageUrl}
                        alt={ev.title}
                        referrerPolicy="no-referrer"
                        onError={() => setFailedImages((prev) => ({ ...prev, [`thumb-${ev.id}`]: true }))}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                        Preview unavailable
                      </div>
                    )}
                  </div>
                  <div className="p-3.5 space-y-1">
                    <div className="text-xs text-slate-500 truncate">
                      {ev.area} · <span className="font-mono tabular-nums">{ev.capturedAt}</span>
                    </div>
                    <div className="text-sm font-semibold text-slate-900 truncate">{ev.title}</div>
                    <div className="text-xs text-slate-600 truncate">
                      {ev.controlStatus ?? ev.crossCheck?.scopeConformance ?? 'Evaluated'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
