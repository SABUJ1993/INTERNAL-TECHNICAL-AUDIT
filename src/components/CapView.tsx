import React, { useMemo, useRef, useState } from 'react';
import {
  ClipboardCheck,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Download,
  Camera,
  Plus,
  Save,
  ArrowLeft,
  Calendar,
  User,
  Images,
  Check,
  ShieldCheck,
  Trash2,
  Link2,
  Copy,
  Mail,
  Share2,
  X,
  Lock,
} from 'lucide-react';
import {
  AuditReportData,
  AuditorUser,
  CapItem,
  CapStatus,
  CheckpointEvidence,
  SCORE_DEFINITIONS,
  ScoreOption,
} from '../types/audit';
import { buildCapItemsFromReport } from '../utils/capHelpers';
import { generateCapPdf } from '../utils/pdfGenerator';
import { optimizeAuditImageWithMeta } from '../utils/imageCompressor';
import { EvidencePhotoThumbnail } from './EvidencePhotoThumbnail';
import { isAuditorAdmin } from '../services/firebase';
import { createCapClosureShareLink } from '../services/api';

interface Props {
  report: AuditReportData;
  currentUser?: AuditorUser | null;
  onUpdateCapItems: (capItems: CapItem[], dismissedCapIds?: string[]) => Promise<void> | void;
  onBackToReport: () => void;
  onOpenPreviewImage: (evidence: CheckpointEvidence) => void;
}

export const CapView: React.FC<Props> = ({
  report,
  currentUser,
  onUpdateCapItems,
  onBackToReport,
  onOpenPreviewImage,
}) => {
  const isAdmin = isAuditorAdmin(currentUser?.email);
  const capItems = useMemo(() => buildCapItemsFromReport(report), [report]);
  const [filterStatus, setFilterStatus] = useState<'all' | CapStatus>('all');
  const [saving, setSaving] = useState(false);
  const [saveDone, setSaveDone] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [issueMode, setIssueMode] = useState<'checkpoint' | 'custom'>('checkpoint');
  const [modalSectionFilter, setModalSectionFilter] = useState<string>('all');
  const [modalSearch, setModalSearch] = useState('');
  const [selectedCheckpointRef, setSelectedCheckpointRef] = useState<{
    sectionId: string;
    sectionName: string;
    checkpointId: string;
    checkpointCode: string;
    checkpointTitle: string;
  } | null>(null);
  const [customTitle, setCustomTitle] = useState('');
  const [customNotes, setCustomNotes] = useState('');
  const [customSection, setCustomSection] = useState('General Quality & Compliance');
  const [customSeverity, setCustomSeverity] = useState<Exclude<ScoreOption, null | 'na'>>('major');
  const [customOwner, setCustomOwner] = useState(report.factoryInfo.contactPerson || '');
  const [customClosedBy, setCustomClosedBy] = useState(
    currentUser?.name || report.factoryInfo.auditorName || ''
  );
  const [customTargetDate, setCustomTargetDate] = useState(
    new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0]
  );

  // Selective Download CAP PDF modal state
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [downloadSelectedCapIds, setDownloadSelectedCapIds] = useState<string[]>([]);
  const [downloadIncludeAuditPhotos, setDownloadIncludeAuditPhotos] = useState(false);

  // Send CAP Closure Link to Auditee modal state
  const [showShareModal, setShowShareModal] = useState(false);
  const [shareSelectedCapIds, setShareSelectedCapIds] = useState<string[]>([]);
  const [shareAllowAuditPhotos, setShareAllowAuditPhotos] = useState(false);
  const [shareNoteForAuditee, setShareNoteForAuditee] = useState(
    'Please review each CAP finding below, enter Root Cause Analysis, Corrective Action Plan, and upload after-fix closure evidence photos.'
  );
  const [generatingLink, setGeneratingLink] = useState(false);
  const [generatedShareUrl, setGeneratedShareUrl] = useState<string | null>(null);
  const [shareLinkMode, setShareLinkMode] = useState<'cloud' | 'portable' | null>(null);
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);
  const [importStatusMsg, setImportStatusMsg] = useState<string | null>(null);

  const cameraInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const galleryInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const openCount = capItems.filter((c) => c.status === 'open').length;
  const inProgressCount = capItems.filter((c) => c.status === 'in-progress').length;
  const closedCount = capItems.filter((c) => c.status === 'closed').length;
  const closurePercent = capItems.length > 0 ? Math.round((closedCount / capItems.length) * 100) : 100;

  const filteredItems = capItems.filter((item) =>
    filterStatus === 'all' ? true : item.status === filterStatus
  );

  const commitCapChange = async (updatedList: CapItem[], nextDismissed?: string[]) => {
    await onUpdateCapItems(updatedList, nextDismissed ?? report.dismissedCapIds);
  };

  const handleFieldUpdate = (capId: string, field: keyof CapItem, value: any) => {
    const updated = capItems.map((item) => {
      if (item.id !== capId) return item;
      const next: CapItem = { ...item, [field]: value };
      if (field === 'status') {
        if (value === 'closed') {
          next.closedAt = new Date().toISOString();
          next.verifiedBy =
            item.verifiedBy?.trim() || currentUser?.name || report.factoryInfo.auditorName || 'Auditor';
        } else {
          next.closedAt = undefined;
        }
      }
      return next;
    });
    commitCapChange(updated);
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
          caption: `Closure Evidence #${i + 1}`,
        });
      } catch (err) {
        console.warn('Error optimizing closure photo', err);
      }
    }

    if (newImages.length > 0) {
      const updated = capItems.map((item) =>
        item.id === capId
          ? { ...item, closureImages: [...(item.closureImages || []), ...newImages] }
          : item
      );
      commitCapChange(updated);
    }
    e.target.value = '';
  };

  const handleRemoveClosurePhoto = (capId: string, photoId: string) => {
    const updated = capItems.map((item) =>
      item.id === capId
        ? {
            ...item,
            closureImages: (item.closureImages || []).filter((img) => img.id !== photoId),
          }
        : item
    );
    commitCapChange(updated);
  };

  const handleToggleClosurePhotoConfirm = (capId: string, photoId: string) => {
    const updated = capItems.map((item) =>
      item.id === capId
        ? {
            ...item,
            closureImages: (item.closureImages || []).map((img) =>
              img.id === photoId ? { ...img, isConfirmed: !img.isConfirmed } : img
            ),
          }
        : item
    );
    commitCapChange(updated);
  };

  const handleSaveCap = async () => {
    try {
      setSaving(true);
      await commitCapChange(capItems);
      setSaveDone(true);
      setTimeout(() => setSaveDone(false), 2500);
    } finally {
      setSaving(false);
    }
  };

  // Unique sections represented in current CAP items
  const capSectionGroups = useMemo(() => {
    const map = new Map<string, { sectionId: string; sectionName: string; items: CapItem[] }>();
    capItems.forEach((item) => {
      const key = item.sectionId || item.sectionName;
      const existing = map.get(key);
      if (existing) {
        existing.items.push(item);
      } else {
        map.set(key, {
          sectionId: key,
          sectionName: item.sectionName,
          items: [item],
        });
      }
    });
    return Array.from(map.values());
  }, [capItems]);

  const openDownloadCapModal = () => {
    setDownloadSelectedCapIds(capItems.map((c) => c.id));
    setDownloadIncludeAuditPhotos(false);
    setShowDownloadModal(true);
  };

  const handleConfirmDownloadCapPdf = async () => {
    const chosen = capItems.filter((c) => downloadSelectedCapIds.includes(c.id));
    if (chosen.length === 0) return;

    const chosenSections = Array.from(new Set(chosen.map((c) => c.sectionName)));
    const scopeLabel =
      chosen.length === capItems.length
        ? `All CAP Items (${chosen.length})`
        : chosenSections.length === 1
        ? `${chosenSections[0]} (${chosen.length} item${chosen.length > 1 ? 's' : ''})`
        : `${chosenSections.length} Sections (${chosen.length} points)`;

    try {
      setDownloadingPdf(true);
      await generateCapPdf(
        report,
        chosen,
        currentUser?.name || report.factoryInfo.auditorName || undefined,
        {
          includeOriginalAuditPhotos: downloadIncludeAuditPhotos,
          selectedScopeLabel: scopeLabel,
        }
      );
      setShowDownloadModal(false);
    } finally {
      setDownloadingPdf(false);
    }
  };

  const openShareCapModal = () => {
    const pendingIds = capItems.filter((c) => c.status !== 'closed').map((c) => c.id);
    setShareSelectedCapIds(pendingIds.length > 0 ? pendingIds : capItems.map((c) => c.id));
    setShareAllowAuditPhotos(false);
    setGeneratedShareUrl(null);
    setShareLinkMode(null);
    setCopiedShareUrl(false);
    setImportStatusMsg(null);
    setShowShareModal(true);
  };

  const handleGenerateCapLink = async () => {
    const chosen = capItems.filter((c) => shareSelectedCapIds.includes(c.id));
    if (chosen.length === 0) return;
    try {
      setGeneratingLink(true);
      // Persist latest CAP items locally & to cloud if not already saved
      try {
        if (!report.capItems || report.capItems.length !== capItems.length) {
          await commitCapChange(capItems);
        }
      } catch {}
      const selectedSectionIds = Array.from(new Set(chosen.map((c) => c.sectionId)));
      const { url, cloudSaved, serverSaved } = await createCapClosureShareLink({
        report,
        selectedCapItems: chosen,
        allowAuditPhotos: shareAllowAuditPhotos,
        noteForAuditee: shareNoteForAuditee,
        selectedSectionIds,
      });
      setGeneratedShareUrl(url);
      setShareLinkMode(cloudSaved || serverSaved ? 'cloud' : 'portable');
    } finally {
      setGeneratingLink(false);
    }
  };

  const handleImportFactoryCapFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const incomingList: CapItem[] = Array.isArray(parsed?.capItems) ? parsed.capItems : [];
      if (incomingList.length === 0) {
        setImportStatusMsg('No CAP items found in selected file.');
        return;
      }
      const incomingMap = new Map<string, CapItem>();
      incomingList.forEach((c) => {
        incomingMap.set(c.id, c);
        if (c.checkpointId) incomingMap.set(c.checkpointId, c);
      });
      const merged = capItems.map((orig) => {
        const inc = incomingMap.get(orig.id) || incomingMap.get(orig.checkpointId);
        if (!inc) return orig;
        return {
          ...orig,
          rootCause: inc.rootCause ?? orig.rootCause,
          correctiveAction: inc.correctiveAction ?? orig.correctiveAction,
          responsiblePerson: inc.responsiblePerson ?? orig.responsiblePerson,
          targetDate: inc.targetDate ?? orig.targetDate,
          status: inc.status ?? orig.status,
          closureNotes: inc.closureNotes ?? orig.closureNotes,
          closureImages: inc.closureImages?.length ? inc.closureImages : orig.closureImages,
          verifiedBy: inc.verifiedBy || orig.verifiedBy,
          closedAt: inc.status === 'closed' ? inc.closedAt || new Date().toISOString() : undefined,
          auditeeSubmittedAt: inc.auditeeSubmittedAt || new Date().toISOString(),
          auditeeSubmittedBy: inc.auditeeSubmittedBy || inc.verifiedBy,
        };
      });
      await commitCapChange(merged);
      setImportStatusMsg(`Imported ${incomingList.length} factory CAP response item(s) successfully.`);
    } catch {
      setImportStatusMsg('Invalid CAP response file. Please upload the .json file sent by the factory.');
    }
  };

  const handleCopyShareLink = () => {
    if (!generatedShareUrl) return;
    navigator.clipboard?.writeText(generatedShareUrl).then(() => {
      setCopiedShareUrl(true);
      setTimeout(() => setCopiedShareUrl(false), 2500);
    });
  };

  const handleEmailShareLink = () => {
    if (!generatedShareUrl) return;
    const recipients = Array.from(
      new Set(
        [
          ...(report.factoryInfo.contactEmails || []),
          ...(report.factoryInfo.contactEmail ? report.factoryInfo.contactEmail.split(/[,;\s]+/) : []),
        ]
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean)
      )
    );
    const factoryName = report.factoryInfo.name || 'Factory';
    const reportNo = report.factoryInfo.auditReportNo || report.id;
    const subject = `CAP Closure Request — ${factoryName} (${reportNo})`;
    const body = [
      `Dear Factory Management / Compliance Team,`,
      ``,
      `Please complete and submit the Corrective Action Plan (CAP) responses and after-fix closure evidence photos using the link below:`,
      ``,
      generatedShareUrl,
      ``,
      shareNoteForAuditee ? `Instructions: ${shareNoteForAuditee}` : '',
      ``,
      `Report No: ${reportNo}`,
      `Audit Date: ${report.factoryInfo.auditDate || report.createdAt.split('T')[0]}`,
      `Auditor: ${report.factoryInfo.auditorName || 'Lead Auditor'}`,
    ]
      .filter(Boolean)
      .join('\n');

    window.location.href = `mailto:${encodeURIComponent(recipients.join(','))}?subject=${encodeURIComponent(
      subject
    )}&body=${encodeURIComponent(body)}`;
  };

  const handleNativeShareLink = async () => {
    if (!generatedShareUrl) return;
    const factoryName = report.factoryInfo.name || 'Factory';
    if (navigator.share) {
      try {
        await navigator.share({
          title: `CAP Closure Link — ${factoryName}`,
          text: `Please submit CAP Root Cause, Corrective Actions & closure photos for ${factoryName}:\n${generatedShareUrl}`,
          url: generatedShareUrl,
        });
        return;
      } catch {}
    }
    handleCopyShareLink();
  };

  const openIssueCapModal = () => {
    setIssueMode('checkpoint');
    setModalSectionFilter('all');
    setModalSearch('');
    setSelectedCheckpointRef(null);
    setCustomTitle('');
    setCustomNotes('');
    setCustomSection('General Quality & Compliance');
    setCustomSeverity('major');
    setCustomOwner(report.factoryInfo.contactPerson || '');
    setCustomClosedBy(currentUser?.name || report.factoryInfo.auditorName || '');
    setCustomTargetDate(new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0]);
    setShowCustomModal(true);
  };

  const handleSelectModalCheckpoint = (
    sec: { id: string; name: string },
    cp: { id: string; code: string; title: string; score: ScoreOption; notes: string; description: string }
  ) => {
    setSelectedCheckpointRef({
      sectionId: sec.id,
      sectionName: sec.name,
      checkpointId: cp.id,
      checkpointCode: cp.code,
      checkpointTitle: cp.title,
    });
    const sev: Exclude<ScoreOption, null | 'na'> =
      cp.score === 'critical' || cp.score === 'major' || cp.score === 'minor' || cp.score === 'none'
        ? cp.score
        : 'major';
    setCustomSeverity(sev);
    const days = sev === 'critical' ? 2 : sev === 'major' ? 14 : 30;
    setCustomTargetDate(new Date(Date.now() + days * 86400000).toISOString().split('T')[0]);
    setCustomSection(sec.name);
    setCustomTitle(cp.title);
    setCustomNotes(cp.notes?.trim() || cp.description || '');
  };

  const handleAddCustomCap = () => {
    if (issueMode === 'checkpoint' && !selectedCheckpointRef) return;
    if (issueMode === 'custom' && !customTitle.trim()) return;

    const nowIso = new Date().toISOString();
    const issuerLabel = isAdmin
      ? `Admin (${currentUser?.name || currentUser?.email})`
      : currentUser?.name || report.factoryInfo.auditorName || undefined;

    if (issueMode === 'checkpoint' && selectedCheckpointRef) {
      const existingIndex = capItems.findIndex(
        (c) => c.checkpointId === selectedCheckpointRef.checkpointId
      );

      if (existingIndex >= 0) {
        const updatedList = capItems.map((c, idx) =>
          idx === existingIndex
            ? {
                ...c,
                originalScore: customSeverity,
                originalNotes:
                  customNotes.trim() || c.originalNotes || 'CAP issued for corrective action.',
                originalImages: [],
                hideOriginalImages: true,
                responsiblePerson:
                  customOwner.trim() || c.responsiblePerson || report.factoryInfo.contactPerson || '',
                targetDate: customTargetDate || c.targetDate,
                verifiedBy: customClosedBy.trim() || c.verifiedBy,
                issuedBy: issuerLabel,
                issuedAt: nowIso,
              }
            : c
        );
        commitCapChange(updatedList);
      } else {
        const newItem: CapItem = {
          id: `cap-custom-${Date.now()}`,
          checkpointId: selectedCheckpointRef.checkpointId,
          sectionId: selectedCheckpointRef.sectionId,
          sectionName: selectedCheckpointRef.sectionName,
          checkpointCode: selectedCheckpointRef.checkpointCode,
          checkpointTitle: selectedCheckpointRef.checkpointTitle,
          originalScore: customSeverity,
          originalNotes:
            customNotes.trim() || 'CAP issued for corrective action and closure verification.',
          originalImages: [],
          hideOriginalImages: true,
          rootCause: '',
          correctiveAction: '',
          responsiblePerson: customOwner.trim() || report.factoryInfo.contactPerson || '',
          targetDate:
            customTargetDate || new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
          status: 'open',
          closureNotes: '',
          closureImages: [],
          verifiedBy: customClosedBy.trim() || undefined,
          issuedBy: issuerLabel,
          issuedAt: nowIso,
        };
        const nextDismissed = (report.dismissedCapIds || []).filter(
          (id) =>
            id !== selectedCheckpointRef.checkpointId &&
            id !== `cap-${selectedCheckpointRef.checkpointId}`
        );
        commitCapChange([...capItems, newItem], nextDismissed);
      }
    } else {
      const newItem: CapItem = {
        id: `cap-custom-${Date.now()}`,
        checkpointId: `cap-custom-${Date.now()}`,
        sectionId: 'custom',
        sectionName: customSection.trim() || 'General Quality & Compliance',
        checkpointCode: `CAP-${capItems.length + 1}`,
        checkpointTitle: customTitle.trim(),
        originalScore: customSeverity,
        originalNotes:
          customNotes.trim() || 'CAP issued for corrective action and closure verification.',
        originalImages: [],
        hideOriginalImages: true,
        rootCause: '',
        correctiveAction: '',
        responsiblePerson: customOwner.trim() || report.factoryInfo.contactPerson || '',
        targetDate:
          customTargetDate || new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
        status: 'open',
        closureNotes: '',
        closureImages: [],
        verifiedBy: customClosedBy.trim() || undefined,
        issuedBy: issuerLabel,
        issuedAt: nowIso,
      };
      commitCapChange([...capItems, newItem]);
    }

    setSelectedCheckpointRef(null);
    setCustomTitle('');
    setCustomNotes('');
    setShowCustomModal(false);
  };

  const handleRemoveCapItem = async (item: CapItem) => {
    if (!isAdmin) return;
    const updatedList = capItems.filter((c) => c.id !== item.id);
    const existingDismissed = new Set<string>(report.dismissedCapIds || []);
    if (!item.id.startsWith('cap-custom-')) {
      existingDismissed.add(item.checkpointId || item.id);
      existingDismissed.add(item.id);
    }
    setConfirmRemoveId(null);
    await commitCapChange(updatedList, Array.from(existingDismissed));
  };

  const handleCloseAllCapItems = async () => {
    if (!isAdmin) return;
    const nowIso = new Date().toISOString();
    const verifier = currentUser?.name || 'Admin';
    const updated = capItems.map((item) =>
      item.status === 'closed'
        ? item
        : {
            ...item,
            status: 'closed' as CapStatus,
            closedAt: nowIso,
            verifiedBy: item.verifiedBy?.trim() || verifier,
          }
    );
    await commitCapChange(updated);
  };

  return (
    <div className="w-full max-w-[1720px] mx-auto space-y-5 pb-24 animate-in fade-in duration-200">
      {/* CAP Header Card */}
      <div className="bg-white rounded-2xl p-4 sm:p-6 border border-slate-200 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-blue-100 text-blue-800 border border-blue-200">
              CAP Management &amp; Closure
            </span>
            <span className="text-xs font-mono font-bold text-slate-600">
              {report.factoryInfo.auditReportNo || report.id}
            </span>
            <span className="text-xs text-slate-500">
              • Audit Date: {report.factoryInfo.auditDate || report.createdAt.split('T')[0]}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            Corrective Action Plan (CAP) — {report.factoryInfo.name || 'Factory'}
          </h1>
          <p className="text-xs text-slate-500">
            Open findings, document Root Cause &amp; Corrective Actions, upload after-fix closure evidence photos, close CAP items, and export CAP PDF.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onBackToReport}
            className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Report</span>
          </button>

          <button
            type="button"
            onClick={openIssueCapModal}
            className="px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Issue New CAP</span>
          </button>

          {capItems.length > 0 && (
            <button
              type="button"
              onClick={openShareCapModal}
              className="px-3.5 py-2 rounded-xl bg-cyan-50 hover:bg-cyan-100 text-cyan-800 border border-cyan-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              title="Generate & send a CAP Closure link to the auditee/factory"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>Send CAP Link</span>
            </button>
          )}

          {isAdmin && openCount + inProgressCount > 0 && (
            <button
              type="button"
              onClick={handleCloseAllCapItems}
              className="px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              title="Verify & close all remaining CAP items as Admin"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Close All CAPs</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleSaveCap}
            disabled={saving}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors ${
              saveDone
                ? 'bg-emerald-600 text-white'
                : 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm'
            }`}
          >
            {saveDone ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
            <span>{saveDone ? 'CAP Saved' : saving ? 'Saving...' : 'Save CAP'}</span>
          </button>

          <button
            type="button"
            onClick={openDownloadCapModal}
            disabled={downloadingPdf || capItems.length === 0}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-extrabold shadow-md flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{downloadingPdf ? 'Generating CAP PDF...' : 'Download CAP PDF'}</span>
          </button>
        </div>
      </div>

      {/* CAP Summary Metrics Strip */}
      <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 shadow-sm space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-center">
            <span className="text-[10px] font-bold uppercase text-slate-500 block">Total CAP Items</span>
            <span className="text-2xl font-black text-slate-900">{capItems.length}</span>
          </div>
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-center">
            <span className="text-[10px] font-bold uppercase text-red-700 block">Open</span>
            <span className="text-2xl font-black text-red-700">{openCount}</span>
          </div>
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-center">
            <span className="text-[10px] font-bold uppercase text-amber-800 block">In Progress</span>
            <span className="text-2xl font-black text-amber-700">{inProgressCount}</span>
          </div>
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
            <span className="text-[10px] font-bold uppercase text-emerald-800 block">Closed (Verified)</span>
            <span className="text-2xl font-black text-emerald-700">{closedCount}</span>
          </div>
        </div>

        {/* Progress Bar & Filter Pills */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
          <div className="flex-1 space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-700">CAP Closure Progress</span>
              <span className="font-black text-emerald-700">{closurePercent}% Closed</span>
            </div>
            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-600 rounded-full transition-all duration-300"
                style={{ width: `${closurePercent}%` }}
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {(['all', 'open', 'in-progress', 'closed'] as const).map((statusKey) => (
              <button
                key={statusKey}
                type="button"
                onClick={() => setFilterStatus(statusKey)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize cursor-pointer transition-all whitespace-nowrap ${
                  filterStatus === statusKey
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {statusKey === 'all'
                  ? `All (${capItems.length})`
                  : statusKey === 'open'
                  ? `Open (${openCount})`
                  : statusKey === 'in-progress'
                  ? `In Progress (${inProgressCount})`
                  : `Closed (${closedCount})`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Issue New CAP Modal — Shows ALL Sections & Checkpoints (Comments Only, No Audit Photos) */}
      {showCustomModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[92vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
            {/* Modal Header */}
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
              <div>
                <h3 className="text-base font-black text-slate-900">
                  Issue New CAP — Select Section &amp; Checkpoint
                </h3>
                <p className="text-[11px] text-slate-500">
                  All audit sections, checkpoints &amp; audit comments are shown below (audit photos excluded).
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setIssueMode('checkpoint')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                    issueMode === 'checkpoint'
                      ? 'bg-blue-600 text-white'
                      : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  From Audit Checkpoints
                </button>
                <button
                  type="button"
                  onClick={() => setIssueMode('custom')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                    issueMode === 'custom'
                      ? 'bg-blue-600 text-white'
                      : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Custom Finding
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
              {issueMode === 'checkpoint' ? (
                <>
                  {/* Search & Section Filter Pills */}
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={modalSearch}
                      onChange={(e) => setModalSearch(e.target.value)}
                      placeholder="Search checkpoint code, title, or audit comment..."
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                    />
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
                      <button
                        type="button"
                        onClick={() => setModalSectionFilter('all')}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap cursor-pointer ${
                          modalSectionFilter === 'all'
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        All Sections ({report.sections.length})
                      </button>
                      {report.sections.map((sec, idx) => (
                        <button
                          key={sec.id}
                          type="button"
                          onClick={() => setModalSectionFilter(sec.id)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap cursor-pointer ${
                            modalSectionFilter === sec.id
                              ? 'bg-blue-600 text-white'
                              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                          }`}
                        >
                          {idx + 1}. {sec.code} ({sec.checkpoints.length})
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* All Sections & Every Checkpoint List (Comments Only, Zero Photos) */}
                  <div className="border border-slate-200 rounded-xl max-h-64 overflow-y-auto divide-y divide-slate-100 bg-slate-50/40">
                    {report.sections
                      .filter((sec) => modalSectionFilter === 'all' || sec.id === modalSectionFilter)
                      .map((sec, secIdx) => {
                        const q = modalSearch.trim().toLowerCase();
                        const matchingCps = sec.checkpoints.filter((cp) => {
                          if (!q) return true;
                          return (
                            cp.code.toLowerCase().includes(q) ||
                            cp.title.toLowerCase().includes(q) ||
                            (cp.notes || '').toLowerCase().includes(q)
                          );
                        });
                        if (matchingCps.length === 0) return null;

                        return (
                          <div key={sec.id} className="bg-white">
                            <div className="px-3 py-1.5 bg-slate-100/90 border-b border-slate-200 sticky top-0 z-10 flex items-center justify-between">
                              <span className="text-[11px] font-black text-slate-800 uppercase tracking-wide">
                                {secIdx + 1}. {sec.name} ({sec.code})
                              </span>
                              <span className="text-[10px] font-semibold text-slate-500">
                                {matchingCps.length} checkpoints
                              </span>
                            </div>

                            <div className="divide-y divide-slate-100">
                              {matchingCps.map((cp) => {
                                const isSelected = selectedCheckpointRef?.checkpointId === cp.id;
                                const alreadyInCap = capItems.some((c) => c.checkpointId === cp.id);
                                const scoreMeta = cp.score ? SCORE_DEFINITIONS[cp.score] : null;

                                return (
                                  <button
                                    key={cp.id}
                                    type="button"
                                    onClick={() => handleSelectModalCheckpoint(sec, cp)}
                                    className={`w-full text-left px-3 py-2.5 transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                                      isSelected
                                        ? 'bg-blue-50 ring-1 ring-inset ring-blue-500'
                                        : 'hover:bg-slate-50'
                                    }`}
                                  >
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 font-mono text-[10px] font-bold">
                                          {cp.code}
                                        </span>
                                        <span className="text-xs font-bold text-slate-900">
                                          {cp.title}
                                        </span>
                                        {scoreMeta ? (
                                          <span
                                            className={`px-1.5 py-0.2 rounded text-[9px] font-bold border ${scoreMeta.badgeBg}`}
                                          >
                                            {scoreMeta.label}
                                          </span>
                                        ) : (
                                          <span className="px-1.5 py-0.2 rounded text-[9px] font-semibold bg-slate-100 text-slate-500 border border-slate-200">
                                            Not Evaluated
                                          </span>
                                        )}
                                        {alreadyInCap && (
                                          <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-indigo-100 text-indigo-700 border border-indigo-200">
                                            In CAP
                                          </span>
                                        )}
                                      </div>

                                      <p className="text-[11px] text-slate-600 line-clamp-2">
                                        <strong className="text-slate-700">Audit Comment: </strong>
                                        {cp.notes?.trim() ? cp.notes.trim() : 'No audit comment recorded'}
                                      </p>
                                    </div>

                                    {isSelected && (
                                      <span className="px-2 py-0.5 rounded-md bg-blue-600 text-white text-[10px] font-bold shrink-0 flex items-center gap-1">
                                        <Check className="w-3 h-3" /> Selected
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                  </div>

                  {selectedCheckpointRef && (
                    <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-bold">Selected: </span>
                        <span className="font-mono font-bold">[{selectedCheckpointRef.checkpointCode}]</span>{' '}
                        <span className="font-bold">{selectedCheckpointRef.checkpointTitle}</span>{' '}
                        <span className="text-blue-700">({selectedCheckpointRef.sectionName})</span>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Section / Department
                    </label>
                    <select
                      value={customSection}
                      onChange={(e) => setCustomSection(e.target.value)}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-blue-600 focus:outline-none"
                    >
                      <option value="General Quality & Compliance">General Quality &amp; Compliance</option>
                      {report.sections.map((sec) => (
                        <option key={sec.id} value={sec.name}>
                          {sec.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Issue / Finding Title *
                    </label>
                    <input
                      type="text"
                      value={customTitle}
                      onChange={(e) => setCustomTitle(e.target.value)}
                      placeholder="e.g. Broken needle log register incomplete"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {/* Common CAP Details Form */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Rating / Severity Level</label>
                  <select
                    value={customSeverity}
                    onChange={(e) => {
                      const val = e.target.value as Exclude<ScoreOption, null | 'na'>;
                      setCustomSeverity(val);
                      const days = val === 'critical' ? 2 : val === 'major' ? 14 : 30;
                      setCustomTargetDate(
                        new Date(Date.now() + days * 86400000).toISOString().split('T')[0]
                      );
                    }}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-blue-600 focus:outline-none font-semibold"
                  >
                    <option value="critical">Not Accepted (0 pts)</option>
                    <option value="major">Below Expectation (3 pts)</option>
                    <option value="minor">Acceptable (7 pts)</option>
                    <option value="none">Good (10 pts)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Target Completion Date
                  </label>
                  <input
                    type="date"
                    value={customTargetDate}
                    onChange={(e) => setCustomTargetDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Responsible Person (Owner)
                  </label>
                  <input
                    type="text"
                    value={customOwner}
                    onChange={(e) => setCustomOwner(e.target.value)}
                    placeholder="e.g. QA Manager / Production In-Charge"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    CAP Closed Responsible Person
                  </label>
                  <input
                    type="text"
                    value={customClosedBy}
                    onChange={(e) => setCustomClosedBy(e.target.value)}
                    placeholder="e.g. Sabuj Mahmud (Auditor / QA)"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Audit Comment / CAP Finding Description
                </label>
                <textarea
                  rows={2}
                  value={customNotes}
                  onChange={(e) => setCustomNotes(e.target.value)}
                  placeholder="Audit observation & required corrective action..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAddCustomCap}
                disabled={
                  (issueMode === 'checkpoint' && !selectedCheckpointRef) ||
                  (issueMode === 'custom' && !customTitle.trim())
                }
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold cursor-pointer"
              >
                Issue CAP Item
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CAP Items List */}
      {filteredItems.length === 0 ? (
        <div className="bg-white rounded-2xl p-10 text-center border border-slate-200 shadow-sm space-y-2">
          <ShieldCheck className="w-12 h-12 text-emerald-600 mx-auto" />
          <h3 className="text-base font-black text-slate-900">
            {capItems.length === 0 ? 'No Non-Conformances Requiring CAP' : 'No CAP Items Match Selected Filter'}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {capItems.length === 0
              ? 'No Below Expectation or Not Accepted findings were flagged. Good and Acceptable checkpoints do not auto-open CAP, but you can manually open a CAP on any checkpoint via Issue New CAP.'
              : 'Switch filter above to view Open, In Progress, or Closed items.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredItems.map((item, idx) => {
            const sevMeta = SCORE_DEFINITIONS[item.originalScore];
            const isClosed = item.status === 'closed';
            const isInProgress = item.status === 'in-progress';

            return (
              <div
                key={item.id}
                className={`bg-white rounded-2xl border-2 shadow-sm overflow-hidden transition-all ${
                  isClosed
                    ? 'border-emerald-300'
                    : isInProgress
                    ? 'border-amber-300'
                    : 'border-red-200'
                }`}
              >
                {/* Item Top Header */}
                <div
                  className={`px-4 sm:px-5 py-3 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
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
                      {item.issuedBy && (
                        <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
                          Issued by {item.issuedBy}
                        </span>
                      )}
                      {item.auditeeSubmittedAt && (
                        <span className="px-2 py-0.5 rounded bg-teal-100 text-teal-800 border border-teal-200 text-[10px] font-bold">
                          Updated via Factory Link
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm sm:text-base font-black text-slate-900">
                      {item.checkpointTitle}
                    </h3>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                    <span
                      className={`px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-wide ${
                        isClosed
                          ? 'bg-emerald-600 text-white'
                          : isInProgress
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-red-600 text-white'
                      }`}
                    >
                      {isClosed ? 'Closed (Verified)' : isInProgress ? 'In Progress' : 'Open'}
                    </span>

                    {isAdmin && (
                      confirmRemoveId === item.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleRemoveCapItem(item)}
                            className="px-2 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold cursor-pointer"
                          >
                            Remove?
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveId(null)}
                            className="px-2 py-1 rounded-lg bg-slate-200 text-slate-700 text-[10px] font-bold cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveId(item.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-100/70 transition-colors cursor-pointer"
                          title="Admin: Remove this CAP item"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )
                    )}
                  </div>
                </div>

                <div className="p-4 sm:p-5 space-y-4">
                  {/* Original Observation & Before-Fix Photos */}
                  <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                    <div className="text-xs text-slate-700">
                      <strong className="text-slate-900">Original Audit Finding: </strong>
                      <span>{item.originalNotes || 'Deviation flagged during inspection.'}</span>
                    </div>
                    {!item.hideOriginalImages && item.originalImages && item.originalImages.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <span className="text-[10px] font-bold uppercase text-slate-500 mr-1">
                          Audit Evidence ({item.originalImages.length}):
                        </span>
                        {item.originalImages.map((img, pIdx) => (
                          <button
                            key={img.id || pIdx}
                            type="button"
                            onClick={() => onOpenPreviewImage(img)}
                            className="w-14 h-14 rounded-lg overflow-hidden border border-slate-300 hover:border-blue-500 cursor-pointer shrink-0 bg-slate-900"
                            title="Preview Original Issue Photo"
                          >
                            <img src={img.dataUrl} alt={`Issue ${pIdx + 1}`} className="w-full h-full object-cover" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Interactive CAP Status Toggle Buttons (Auditing Style) */}
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                      CAP Status &amp; Closure Action (Select Status like Auditing):
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <button
                        type="button"
                        onClick={() => handleFieldUpdate(item.id, 'status', 'open')}
                        className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          item.status === 'open'
                            ? 'bg-red-600 text-white border-red-700 shadow-md ring-2 ring-red-300'
                            : 'bg-white hover:bg-red-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-black">Open</span>
                          <AlertTriangle className="w-4 h-4" />
                        </div>
                        <div className={`text-[10px] mt-1 ${item.status === 'open' ? 'text-red-100' : 'text-slate-500'}`}>
                          Correction Pending
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleFieldUpdate(item.id, 'status', 'in-progress')}
                        className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          item.status === 'in-progress'
                            ? 'bg-amber-500 text-slate-950 border-amber-600 shadow-md ring-2 ring-amber-300'
                            : 'bg-white hover:bg-amber-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-black">In Progress</span>
                          <Clock className="w-4 h-4" />
                        </div>
                        <div className={`text-[10px] mt-1 ${item.status === 'in-progress' ? 'text-slate-900' : 'text-slate-500'}`}>
                          Action Implemented / Reviewing
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleFieldUpdate(item.id, 'status', 'closed')}
                        className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          item.status === 'closed'
                            ? 'bg-emerald-600 text-white border-emerald-700 shadow-md ring-2 ring-emerald-300'
                            : 'bg-white hover:bg-emerald-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-black">Closed (Verified)</span>
                          <CheckCircle2 className="w-4 h-4" />
                        </div>
                        <div className={`text-[10px] mt-1 ${item.status === 'closed' ? 'text-emerald-100' : 'text-slate-500'}`}>
                          Resolved &amp; Verified by Auditor
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Root Cause, Corrective Action, Owner, Target Date */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Root Cause Analysis (RCA)
                      </label>
                      <textarea
                        rows={2}
                        value={item.rootCause}
                        onChange={(e) => handleFieldUpdate(item.id, 'rootCause', e.target.value)}
                        placeholder="Why did this non-compliance occur?"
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
                        onChange={(e) => handleFieldUpdate(item.id, 'correctiveAction', e.target.value)}
                        placeholder="Steps taken to fix and prevent recurrence..."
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
                          onChange={(e) => handleFieldUpdate(item.id, 'responsiblePerson', e.target.value)}
                          placeholder="e.g. QA Manager / Production In-Charge"
                          className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Target Completion Date
                      </label>
                      <div className="relative">
                        <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                        <input
                          type="date"
                          value={item.targetDate}
                          onChange={(e) => handleFieldUpdate(item.id, 'targetDate', e.target.value)}
                          className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Closure Verification Notes, Closed Responsible Person & Audit-Style Capture / Add Photos */}
                  <div className="pt-2 border-t border-slate-100 grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                    <div className="md:col-span-6 space-y-2.5">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          CAP Closed Responsible Person (Verified By Name)
                        </label>
                        <div className="relative">
                          <User className="w-3.5 h-3.5 text-emerald-600 absolute left-3 top-2.5 pointer-events-none" />
                          <input
                            type="text"
                            value={item.verifiedBy || ''}
                            onChange={(e) => handleFieldUpdate(item.id, 'verifiedBy', e.target.value)}
                            placeholder="e.g. Sabuj Mahmud / QA Head"
                            className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Auditor Closure / Follow-Up Verification Notes
                        </label>
                        <textarea
                          rows={2}
                          value={item.closureNotes}
                          onChange={(e) => handleFieldUpdate(item.id, 'closureNotes', e.target.value)}
                          placeholder="Record follow-up inspection verification remarks before closing CAP..."
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="md:col-span-6 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1">
                          <Images className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Closure Evidence Photos ({item.closureImages?.length || 0})</span>
                        </label>

                        {/* Separate Camera Capture & Gallery/Files Multi-Photo Inputs */}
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
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer shadow-xs"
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
                              onPreview={onOpenPreviewImage}
                              onToggleConfirm={(photoId) => handleToggleClosurePhotoConfirm(item.id, photoId)}
                              onDelete={() => handleRemoveClosurePhoto(item.id, img.id)}
                              showActions={true}
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="border border-dashed border-slate-300 rounded-xl p-3 text-center bg-slate-50/60 space-y-2">
                          <span className="text-[11px] font-semibold text-slate-600 block">
                            Capture or add after-fix closure evidence photos
                          </span>
                          <div className="flex items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => cameraInputRefs.current[item.id]?.click()}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                            >
                              <Camera className="w-3.5 h-3.5" />
                              <span>Capture Photo</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => galleryInputRefs.current[item.id]?.click()}
                              className="px-3 py-1.5 rounded-lg bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                            >
                              <Images className="w-3.5 h-3.5" />
                              <span>Add from Gallery</span>
                            </button>
                          </div>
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

      {/* Selective CAP PDF Download Modal (By Section or Point + Comments + Permissioned Audit Photos) */}
      {showDownloadModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-slate-900">
                  Download Selective CAP PDF
                </h3>
                <p className="text-[11px] text-slate-500">
                  Select specific section(s) or CAP point(s). Audit comments are always included.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowDownloadModal(false)}
                className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
              {/* Quick Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-700">
                  Selected: {downloadSelectedCapIds.length} of {capItems.length} CAP Point(s)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDownloadSelectedCapIds(capItems.map((c) => c.id))}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold cursor-pointer"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDownloadSelectedCapIds(
                        capItems.filter((c) => c.status !== 'closed').map((c) => c.id)
                      )
                    }
                    className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-bold cursor-pointer"
                  >
                    Open / Pending Only
                  </button>
                  <button
                    type="button"
                    onClick={() => setDownloadSelectedCapIds([])}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 text-[11px] font-bold cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {/* Section Quick Checkboxes */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold uppercase text-slate-500 block">
                  Select by Section:
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {capSectionGroups.map((grp) => {
                    const grpIds = grp.items.map((i) => i.id);
                    const allSelected = grpIds.every((id) => downloadSelectedCapIds.includes(id));
                    const someSelected =
                      !allSelected && grpIds.some((id) => downloadSelectedCapIds.includes(id));
                    return (
                      <button
                        key={grp.sectionId}
                        type="button"
                        onClick={() => {
                          setDownloadSelectedCapIds((prev) =>
                            allSelected
                              ? prev.filter((id) => !grpIds.includes(id))
                              : Array.from(new Set([...prev, ...grpIds]))
                          );
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer flex items-center gap-1.5 ${
                          allSelected
                            ? 'bg-emerald-600 text-white border-emerald-700'
                            : someSelected
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <Check className={`w-3 h-3 ${allSelected ? 'opacity-100' : 'opacity-30'}`} />
                        <span>
                          {grp.sectionName} ({grp.items.length})
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Individual CAP Points Checklist */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold uppercase text-slate-500 block">
                  Or Select Specific CAP Point(s):
                </span>
                <div className="border border-slate-200 rounded-xl max-h-56 overflow-y-auto divide-y divide-slate-100">
                  {capItems.map((item, idx) => {
                    const checked = downloadSelectedCapIds.includes(item.id);
                    const sevMeta = SCORE_DEFINITIONS[item.originalScore];
                    return (
                      <label
                        key={item.id}
                        className={`flex items-start gap-2.5 px-3 py-2.5 cursor-pointer transition-colors ${
                          checked ? 'bg-emerald-50/50' : 'hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setDownloadSelectedCapIds((prev) =>
                              prev.includes(item.id)
                                ? prev.filter((id) => id !== item.id)
                                : [...prev, item.id]
                            )
                          }
                          className="mt-0.5 w-4 h-4 rounded text-emerald-600 border-slate-300"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-800">
                              #{idx + 1} • {item.checkpointCode}
                            </span>
                            <span className="text-xs font-bold text-slate-900">
                              {item.checkpointTitle}
                            </span>
                            {sevMeta && (
                              <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold border ${sevMeta.badgeBg}`}>
                                {sevMeta.label}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 truncate">
                            {item.sectionName} • Comment: {item.originalNotes || 'No audit comment'}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Auditor Photo Permission Toggle */}
              <label className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={downloadIncludeAuditPhotos}
                  onChange={(e) => setDownloadIncludeAuditPhotos(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded text-blue-600 border-slate-300"
                />
                <div className="text-xs">
                  <span className="font-bold text-slate-900 block">
                    Allow Original Audit Evidence Photos in PDF
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Unchecked by default (Audit comments &amp; after-fix closure photos only). Enable to include photos captured during the audit.
                  </span>
                </div>
              </label>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDownloadModal(false)}
                className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDownloadCapPdf}
                disabled={downloadingPdf || downloadSelectedCapIds.length === 0}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>
                  {downloadingPdf
                    ? 'Generating PDF...'
                    : `Download CAP PDF (${downloadSelectedCapIds.length})`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Send CAP Closure Link to Auditee Modal */}
      {showShareModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div>
                <h3 className="text-base font-black text-slate-900 flex items-center gap-1.5">
                  <Link2 className="w-4 h-4 text-cyan-700" />
                  <span>Send CAP Closure Link to Auditee / Factory</span>
                </h3>
                <p className="text-[11px] text-slate-500">
                  Auditee can open this link without logging in to submit RCA, Corrective Actions &amp; closure photos.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowShareModal(false)}
                className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
              {/* Select Sections or Specific CAP Points */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-700">
                  CAP Points Included: {shareSelectedCapIds.length} of {capItems.length}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setShareSelectedCapIds(capItems.map((c) => c.id));
                      setGeneratedShareUrl(null);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold cursor-pointer"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShareSelectedCapIds(
                        capItems.filter((c) => c.status !== 'closed').map((c) => c.id)
                      );
                      setGeneratedShareUrl(null);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-bold cursor-pointer"
                  >
                    Pending Only
                  </button>
                </div>
              </div>

              {/* Section Quick Toggle */}
              <div className="flex flex-wrap gap-1.5">
                {capSectionGroups.map((grp) => {
                  const grpIds = grp.items.map((i) => i.id);
                  const allSelected = grpIds.every((id) => shareSelectedCapIds.includes(id));
                  return (
                    <button
                      key={grp.sectionId}
                      type="button"
                      onClick={() => {
                        setGeneratedShareUrl(null);
                        setShareSelectedCapIds((prev) =>
                          allSelected
                            ? prev.filter((id) => !grpIds.includes(id))
                            : Array.from(new Set([...prev, ...grpIds]))
                        );
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                        allSelected
                          ? 'bg-cyan-700 text-white border-cyan-800'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {grp.sectionName} ({grp.items.length})
                    </button>
                  );
                })}
              </div>

              {/* Point Checkboxes */}
              <div className="border border-slate-200 rounded-xl max-h-44 overflow-y-auto divide-y divide-slate-100">
                {capItems.map((item, idx) => {
                  const checked = shareSelectedCapIds.includes(item.id);
                  return (
                    <label
                      key={item.id}
                      className={`flex items-start gap-2.5 px-3 py-2 cursor-pointer ${
                        checked ? 'bg-cyan-50/40' : 'hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setGeneratedShareUrl(null);
                          setShareSelectedCapIds((prev) =>
                            prev.includes(item.id)
                              ? prev.filter((id) => id !== item.id)
                              : [...prev, item.id]
                          );
                        }}
                        className="mt-0.5 w-4 h-4 rounded text-cyan-700 border-slate-300"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-slate-900">
                          #{idx + 1} [{item.checkpointCode}] {item.checkpointTitle}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {item.sectionName} • {item.originalNotes || 'No audit comment'}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>

              {/* Permission Checkbox for Audit Photos in Link */}
              <label className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shareAllowAuditPhotos}
                  onChange={(e) => {
                    setShareAllowAuditPhotos(e.target.checked);
                    setGeneratedShareUrl(null);
                  }}
                  className="mt-0.5 w-4 h-4 rounded text-blue-600 border-slate-300"
                />
                <div className="text-xs">
                  <span className="font-bold text-slate-900 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-slate-500" />
                    <span>Allow Original Audit Evidence Photos in Link</span>
                  </span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Unchecked by default so the factory only sees checkpoint findings &amp; audit comments. Check to allow viewing original audit photos inside the link.
                  </span>
                </div>
              </label>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Instructions / Note for Factory (Optional)
                </label>
                <textarea
                  rows={2}
                  value={shareNoteForAuditee}
                  onChange={(e) => {
                    setShareNoteForAuditee(e.target.value);
                    setGeneratedShareUrl(null);
                  }}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-cyan-600 focus:outline-none"
                />
              </div>

              {generatedShareUrl && (
                <div
                  className={`p-3.5 rounded-xl border space-y-2.5 ${
                    shareLinkMode === 'portable'
                      ? 'bg-amber-50 border-amber-200'
                      : 'bg-emerald-50 border-emerald-200'
                  }`}
                >
                  <div
                    className={`text-xs font-black flex items-center gap-1.5 ${
                      shareLinkMode === 'portable' ? 'text-amber-900' : 'text-emerald-900'
                    }`}
                  >
                    <CheckCircle2
                      className={`w-4 h-4 ${
                        shareLinkMode === 'portable' ? 'text-amber-600' : 'text-emerald-600'
                      }`}
                    />
                    <span>
                      {shareLinkMode === 'portable'
                        ? 'Portable CAP Closure Link Ready (Cloud Quota Fallback)'
                        : 'CAP Closure Link Ready (Cloud Synced)!'}
                    </span>
                  </div>
                  {shareLinkMode === 'portable' && (
                    <p className="text-[11px] text-amber-800 leading-snug">
                      Daily cloud database write limit is currently full, so all selected CAP items and audit comments are embedded directly inside this link. The factory can open it right away and send back their response.
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={generatedShareUrl}
                      className={`flex-1 px-2.5 py-2 rounded-lg bg-white border text-xs font-mono text-slate-800 select-all ${
                        shareLinkMode === 'portable' ? 'border-amber-300' : 'border-emerald-300'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={handleCopyShareLink}
                      className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {copiedShareUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedShareUrl ? 'Copied!' : 'Copy'}</span>
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleEmailShareLink}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      <span>Email Link to Factory</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleNativeShareLink}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>Share via WhatsApp / Apps</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Import Offline Factory CAP Response File (.json) */}
              <div className="p-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-slate-600">
                  <strong className="text-slate-800 block">Received an offline CAP response file (.json)?</strong>
                  <span>Import factory RCA, corrective actions &amp; closure photos directly into this audit.</span>
                  {importStatusMsg && (
                    <span className="block mt-1 font-bold text-emerald-700">{importStatusMsg}</span>
                  )}
                </div>
                <label className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-bold cursor-pointer shrink-0">
                  <span>Import .json Response</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportFactoryCapFile}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowShareModal(false)}
                className="px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer hover:bg-slate-100"
              >
                Close
              </button>
              <button
                type="button"
                onClick={handleGenerateCapLink}
                disabled={generatingLink || shareSelectedCapIds.length === 0}
                className="px-4 py-2 rounded-xl bg-cyan-700 hover:bg-cyan-800 disabled:opacity-50 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>{generatingLink ? 'Generating Link...' : 'Generate CAP Closure Link'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
