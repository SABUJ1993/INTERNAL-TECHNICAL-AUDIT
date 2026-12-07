import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Copy,
  Download,
  Images,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  User,
} from 'lucide-react';
import {
  CapItem,
  CapSharePayload,
  CapStatus,
  CheckpointEvidence,
  SCORE_DEFINITIONS,
} from '../types/audit';
import { fetchCapClosureShare, submitAuditeeCapClosure } from '../services/api';
import { optimizeAuditImageWithMeta } from '../utils/imageCompressor';
import { EvidencePhotoThumbnail } from './EvidencePhotoThumbnail';
import { ImagePreviewModal } from './ImagePreviewModal';

interface Props {
  shareId: string;
  onExitToLogin: () => void;
}

export const PublicCapClosureView: React.FC<Props> = ({ shareId, onExitToLogin }) => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shareData, setShareData] = useState<CapSharePayload | null>(null);
  const [capItems, setCapItems] = useState<CapItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);
  const [submitSyncMode, setSubmitSyncMode] = useState<'cloud' | 'offline-fallback' | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [previewEvidence, setPreviewEvidence] = useState<CheckpointEvidence | null>(null);

  const cameraInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const galleryInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const loadShare = async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const data = await fetchCapClosureShare(shareId);
      if (!data || !Array.isArray(data.capItems)) {
        setLoadError('This CAP closure link is invalid, expired, or has not finished syncing yet.');
        return;
      }
      setShareData(data);
      setCapItems(data.capItems);
      if (data.auditeeSubmittedAt) {
        setSubmittedAt(data.auditeeSubmittedAt);
      }
    } catch {
      setLoadError('Could not load CAP items. Please check your internet connection and retry.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadShare();
  }, [shareId]);

  const handleFieldChange = (capId: string, field: keyof CapItem, value: any) => {
    setCapItems((prev) =>
      prev.map((item) => {
        if (item.id !== capId) return item;
        const next: CapItem = { ...item, [field]: value };
        if (field === 'status') {
          next.closedAt = value === 'closed' ? new Date().toISOString() : undefined;
        }
        return next;
      })
    );
  };

  const handleUploadClosurePhotos = async (capId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const newImages: CheckpointEvidence[] = [];
    for (let i = 0; i < files.length; i++) {
      try {
        const meta = await optimizeAuditImageWithMeta(files[i], 1200, 0.72);
        newImages.push({
          id: `cap-img-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          dataUrl: meta.dataUrl,
          aspectRatio: meta.aspectRatio,
          isConfirmed: true,
          timestamp: new Date().toISOString(),
          caption: `Factory Closure Evidence #${i + 1}`,
        });
      } catch (err) {
        console.warn('Error optimizing factory closure photo', err);
      }
    }

    if (newImages.length > 0) {
      setCapItems((prev) =>
        prev.map((item) =>
          item.id === capId
            ? { ...item, closureImages: [...(item.closureImages || []), ...newImages] }
            : item
        )
      );
    }
    e.target.value = '';
  };

  const handleRemoveClosurePhoto = (capId: string, photoId: string) => {
    setCapItems((prev) =>
      prev.map((item) =>
        item.id === capId
          ? { ...item, closureImages: (item.closureImages || []).filter((img) => img.id !== photoId) }
          : item
      )
    );
  };

  const handleToggleClosurePhotoConfirm = (capId: string, photoId: string) => {
    setCapItems((prev) =>
      prev.map((item) =>
        item.id === capId
          ? {
              ...item,
              closureImages: (item.closureImages || []).map((img) =>
                img.id === photoId ? { ...img, isConfirmed: !img.isConfirmed } : img
              ),
            }
          : item
      )
    );
  };

  const handleSubmit = async () => {
    if (!shareData) return;
    try {
      setSubmitting(true);
      const { payload, cloudSaved, serverSaved } = await submitAuditeeCapClosure({
        ...shareData,
        capItems,
      });
      setShareData(payload);
      setCapItems(payload.capItems);
      setSubmittedAt(payload.auditeeSubmittedAt || new Date().toISOString());
      setSubmitSyncMode(cloudSaved || serverSaved ? 'cloud' : 'offline-fallback');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadJsonResponse = () => {
    if (!shareData) return;
    const exportObj: CapSharePayload = {
      ...shareData,
      capItems,
      submittedByAuditee: true,
      auditeeSubmittedAt: submittedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = (shareData.factoryName || 'Factory').replace(/[^a-zA-Z0-9_-]/g, '_');
    a.download = `CAP_Response_${safeName}_${shareData.reportNo || shareData.shareId}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopyClosureSummary = () => {
    if (!shareData) return;
    const lines = [
      `CAP CLOSURE RESPONSE — ${shareData.factoryName} (${shareData.reportNo})`,
      `Date: ${new Date().toLocaleDateString()}`,
      '',
      ...capItems.map((c, idx) =>
        [
          `${idx + 1}. [${c.checkpointCode}] ${c.checkpointTitle} (${c.sectionName})`,
          `   Status: ${c.status.toUpperCase()}`,
          `   RCA: ${c.rootCause || '-'}`,
          `   CAP: ${c.correctiveAction || '-'}`,
          `   Responsible: ${c.responsiblePerson || '-'} | Target: ${c.targetDate || '-'}`,
          c.closureNotes ? `   Remarks: ${c.closureNotes}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      ),
    ];
    navigator.clipboard?.writeText(lines.join('\n')).then(() => {
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2500);
    });
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-6">
        <div className="bg-white rounded-2xl p-8 max-w-md w-full border border-slate-200 shadow-sm text-center space-y-3">
          <div className="w-10 h-10 border-4 border-blue-600/20 border-t-blue-600 rounded-full animate-spin mx-auto" />
          <h2 className="text-base font-black text-slate-900">Loading CAP Closure Portal...</h2>
          <p className="text-xs text-slate-500">Fetching corrective action items assigned to your factory.</p>
        </div>
      </div>
    );
  }

  if (loadError || !shareData) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-6">
        <div className="bg-white rounded-2xl p-8 max-w-md w-full border border-slate-200 shadow-sm text-center space-y-4">
          <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
          <h2 className="text-base font-black text-slate-900">CAP Link Unavailable</h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            {loadError || 'Unable to locate this CAP closure request.'}
          </p>
          <div className="flex items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={loadShare}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={onExitToLogin}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
            >
              Auditor Sign In
            </button>
          </div>
        </div>
      </div>
    );
  }

  const openCount = capItems.filter((c) => c.status === 'open').length;
  const inProgressCount = capItems.filter((c) => c.status === 'in-progress').length;
  const closedCount = capItems.filter((c) => c.status === 'closed').length;

  return (
    <div className="min-h-screen bg-slate-100 py-5 px-3 sm:px-6 pb-24">
      <div className="max-w-5xl mx-auto space-y-4">
        {/* Portal Header */}
        <div className="bg-white rounded-2xl p-4 sm:p-6 border border-slate-200 shadow-sm space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-indigo-100 text-indigo-800 border border-indigo-200 flex items-center gap-1">
                  <ClipboardCheck className="w-3 h-3" />
                  <span>Factory CAP Closure Portal</span>
                </span>
                <span className="text-xs font-mono font-bold text-slate-600">
                  Report: {shareData.reportNo}
                </span>
                <span className="text-xs text-slate-500">• Date: {shareData.auditDate}</span>
              </div>
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                {shareData.factoryName} — Corrective Action Plan
              </h1>
              <p className="text-xs text-slate-500">
                Lead Auditor: <strong className="text-slate-700">{shareData.auditorName}</strong> •{' '}
                {shareData.auditType}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleSubmit}
                disabled={submitting}
                className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs sm:text-sm font-black shadow-md flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Send className="w-4 h-4" />
                <span>{submitting ? 'Submitting...' : 'Submit CAP Updates'}</span>
              </button>
            </div>
          </div>

          {shareData.noteForAuditee && (
            <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900">
              <strong className="block mb-0.5">Auditor Note / Instructions:</strong>
              <span>{shareData.noteForAuditee}</span>
            </div>
          )}

          {!shareData.allowAuditPhotos && (
            <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>
                Audit comments are displayed for corrective action. Original audit inspection photos were excluded by the auditor.
              </span>
            </div>
          )}

          {submittedAt && submitSyncMode !== 'offline-fallback' && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                <strong>CAP Responses Submitted Successfully!</strong> Your Root Cause, Corrective Action Plan, and closure photos have been synced with the auditor (Last submitted:{' '}
                {new Date(submittedAt).toLocaleString()}).
              </span>
            </div>
          )}

          {submittedAt && submitSyncMode === 'offline-fallback' && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-2.5">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong className="block">Cloud Database Limit Reached — Download &amp; Send Your Response</strong>
                  <span>
                    Your CAP responses are ready, but automatic cloud upload is temporarily paused for today. Please download the response file or copy the summary below and send it to your auditor via Email or WhatsApp.
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadJsonResponse}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download CAP Response (.json)</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyClosureSummary}
                  className="px-3 py-1.5 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedSummary ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedSummary ? 'Summary Copied!' : 'Copy Summary Text'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Summary Bar */}
          <div className="grid grid-cols-4 gap-2 pt-1">
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-center">
              <span className="text-[10px] font-bold uppercase text-slate-500 block">Total</span>
              <span className="text-lg font-black text-slate-900">{capItems.length}</span>
            </div>
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-center">
              <span className="text-[10px] font-bold uppercase text-red-700 block">Open</span>
              <span className="text-lg font-black text-red-700">{openCount}</span>
            </div>
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-center">
              <span className="text-[10px] font-bold uppercase text-amber-800 block">In Progress</span>
              <span className="text-lg font-black text-amber-700">{inProgressCount}</span>
            </div>
            <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
              <span className="text-[10px] font-bold uppercase text-emerald-800 block">Closed</span>
              <span className="text-lg font-black text-emerald-700">{closedCount}</span>
            </div>
          </div>
        </div>

        {/* Shared CAP Item Cards */}
        {capItems.length === 0 ? (
          <div className="bg-white rounded-2xl p-10 text-center border border-slate-200">
            <ShieldCheck className="w-10 h-10 text-emerald-600 mx-auto mb-2" />
            <p className="text-sm font-bold text-slate-800">No CAP items are pending in this link.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {capItems.map((item, idx) => {
              const sevMeta = SCORE_DEFINITIONS[item.originalScore];
              const isClosed = item.status === 'closed';
              const isInProgress = item.status === 'in-progress';

              return (
                <div
                  key={item.id}
                  className={`bg-white rounded-2xl border-2 shadow-sm overflow-hidden ${
                    isClosed ? 'border-emerald-300' : isInProgress ? 'border-amber-300' : 'border-red-200'
                  }`}
                >
                  <div
                    className={`px-4 sm:px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2 ${
                      isClosed
                        ? 'bg-emerald-50/70 border-emerald-200'
                        : isInProgress
                        ? 'bg-amber-50/70 border-amber-200'
                        : 'bg-red-50/60 border-red-200'
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-white border border-slate-300 text-[10px] font-mono font-bold text-slate-800">
                          CAP #{idx + 1} • {item.checkpointCode}
                        </span>
                        <span className="text-xs font-bold text-slate-600">{item.sectionName}</span>
                        {sevMeta && (
                          <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase border ${sevMeta.badgeBg}`}>
                            {sevMeta.label} ({sevMeta.points} pts)
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm sm:text-base font-black text-slate-900">{item.checkpointTitle}</h3>
                    </div>

                    <span
                      className={`px-3 py-1 rounded-full text-[11px] font-black uppercase ${
                        isClosed
                          ? 'bg-emerald-600 text-white'
                          : isInProgress
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-red-600 text-white'
                      }`}
                    >
                      {isClosed ? 'Closed' : isInProgress ? 'In Progress' : 'Open'}
                    </span>
                  </div>

                  <div className="p-4 sm:p-5 space-y-4">
                    {/* Audit Comment + Optional Original Audit Photos */}
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                      <div className="text-xs text-slate-700">
                        <strong className="text-slate-900">Audit Comment / Finding: </strong>
                        <span>{item.originalNotes || 'Deviation flagged during inspection.'}</span>
                      </div>

                      {shareData.allowAuditPhotos && item.originalImages && item.originalImages.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <span className="text-[10px] font-bold uppercase text-slate-500 mr-1">
                            Audit Photos ({item.originalImages.length}):
                          </span>
                          {item.originalImages.map((img, pIdx) => (
                            <button
                              key={img.id || pIdx}
                              type="button"
                              onClick={() => setPreviewEvidence(img)}
                              className="w-14 h-14 rounded-lg overflow-hidden border border-slate-300 hover:border-blue-500 cursor-pointer shrink-0 bg-slate-900"
                            >
                              <img src={img.dataUrl} alt={`Audit ${pIdx + 1}`} className="w-full h-full object-cover" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Status Toggle */}
                    <div className="grid grid-cols-3 gap-2">
                      {(['open', 'in-progress', 'closed'] as CapStatus[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => handleFieldChange(item.id, 'status', st)}
                          className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                            item.status === st
                              ? st === 'closed'
                                ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
                                : st === 'in-progress'
                                ? 'bg-amber-500 text-slate-950 border-amber-600 shadow-sm'
                                : 'bg-red-600 text-white border-red-700 shadow-sm'
                              : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between text-xs font-black">
                            <span>
                              {st === 'closed' ? 'Closed (Fixed)' : st === 'in-progress' ? 'In Progress' : 'Open'}
                            </span>
                            {st === 'closed' ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : st === 'in-progress' ? (
                              <Clock className="w-3.5 h-3.5" />
                            ) : (
                              <AlertTriangle className="w-3.5 h-3.5" />
                            )}
                          </div>
                        </button>
                      ))}
                    </div>

                    {/* Editable RCA, CAP, Owner, Target Date */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Root Cause Analysis (RCA)
                        </label>
                        <textarea
                          rows={2}
                          value={item.rootCause}
                          onChange={(e) => handleFieldChange(item.id, 'rootCause', e.target.value)}
                          placeholder="Why did this issue happen?"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Corrective &amp; Preventive Action Plan
                        </label>
                        <textarea
                          rows={2}
                          value={item.correctiveAction}
                          onChange={(e) => handleFieldChange(item.id, 'correctiveAction', e.target.value)}
                          placeholder="What corrective action was taken to resolve & prevent recurrence?"
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Responsible Person / Dept
                        </label>
                        <div className="relative">
                          <User className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                          <input
                            type="text"
                            value={item.responsiblePerson}
                            onChange={(e) => handleFieldChange(item.id, 'responsiblePerson', e.target.value)}
                            placeholder="e.g. QA Manager / Maintenance"
                            className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Target / Completion Date
                        </label>
                        <div className="relative">
                          <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                          <input
                            type="date"
                            value={item.targetDate}
                            onChange={(e) => handleFieldChange(item.id, 'targetDate', e.target.value)}
                            className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Closure Notes + Closed Responsible Person + After-Fix Photos */}
                    <div className="pt-2 border-t border-slate-100 grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                      <div className="md:col-span-6 space-y-2.5">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
                            CAP Closed Responsible Person (Factory Name)
                          </label>
                          <input
                            type="text"
                            value={item.verifiedBy || ''}
                            onChange={(e) => handleFieldChange(item.id, 'verifiedBy', e.target.value)}
                            placeholder="Enter name of person closing this CAP"
                            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
                            Factory Closure Remarks
                          </label>
                          <textarea
                            rows={2}
                            value={item.closureNotes}
                            onChange={(e) => handleFieldChange(item.id, 'closureNotes', e.target.value)}
                            placeholder="Describe completed fix & verification remarks..."
                            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                          />
                        </div>
                      </div>

                      <div className="md:col-span-6 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1">
                            <Images className="w-3.5 h-3.5 text-emerald-600" />
                            <span>After-Fix Closure Photos ({item.closureImages?.length || 0})</span>
                          </label>

                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            ref={(el) => {
                              cameraInputRefs.current[item.id] = el;
                            }}
                            onChange={(e) => handleUploadClosurePhotos(item.id, e)}
                            className="hidden"
                          />
                          <input
                            type="file"
                            multiple
                            accept="image/*"
                            ref={(el) => {
                              galleryInputRefs.current[item.id] = el;
                            }}
                            onChange={(e) => handleUploadClosurePhotos(item.id, e)}
                            className="hidden"
                          />

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => cameraInputRefs.current[item.id]?.click()}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                            >
                              <Camera className="w-3.5 h-3.5" />
                              <span>Take Photo</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => galleryInputRefs.current[item.id]?.click()}
                              className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                            >
                              <Images className="w-3.5 h-3.5" />
                              <span>+ Add Photos</span>
                            </button>
                          </div>
                        </div>

                        {item.closureImages && item.closureImages.length > 0 ? (
                          <div className="flex flex-row flex-nowrap items-center gap-2 overflow-x-auto p-2 bg-emerald-50/50 rounded-xl border border-emerald-200 no-scrollbar">
                            {item.closureImages.map((img, imgIdx) => (
                              <EvidencePhotoThumbnail
                                key={img.id}
                                photo={img}
                                index={imgIdx}
                                total={item.closureImages.length}
                                onPreview={setPreviewEvidence}
                                onToggleConfirm={(photoId) => handleToggleClosurePhotoConfirm(item.id, photoId)}
                                onDelete={() => handleRemoveClosurePhoto(item.id, img.id)}
                                showActions={true}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="border border-dashed border-slate-300 rounded-xl p-3 text-center bg-slate-50/60 text-[11px] text-slate-500">
                            Capture or add after-fix photos to prove closure.
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Bottom Sticky Submit Bar */}
        <div className="sticky bottom-3 z-20 bg-white/95 backdrop-blur-md border border-slate-200 shadow-xl rounded-2xl p-3 sm:px-5 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-semibold text-slate-600">
            Completed {closedCount} of {capItems.length} shared CAP item(s)
          </span>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs sm:text-sm font-black shadow-md flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <Send className="w-4 h-4" />
            <span>{submitting ? 'Submitting Updates...' : 'Save & Submit CAP Closure'}</span>
          </button>
        </div>
      </div>

      <ImagePreviewModal image={previewEvidence} onClose={() => setPreviewEvidence(null)} />
    </div>
  );
};
