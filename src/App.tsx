/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  AuditReportData,
  AuditSection,
  AuditorUser,
  FactoryInfo,
  AppTab,
  ViewMode,
  CheckpointEvidence,
  CapItem,
  ScoreOption,
} from './types/audit';
import { DEFAULT_CERTIFICATIONS } from './data/defaultCertifications';
import { DEFAULT_AUDIT_SECTIONS } from './data/defaultCheckpoints';
import { calculateAuditReport } from './utils/scoring';
import { buildCapItemsFromReport } from './utils/capHelpers';
import { generateAuditPdfBlob } from './utils/pdfGenerator';
import {
  getCurrentUser,
  logoutAuditor,
  fetchAllAudits,
  fetchLocalAndServerAudits,
  saveAuditReport,
  deleteAuditReport,
  saveActiveDraft,
  saveActiveDraftImmediate,
  loadActiveDraft,
  loadActiveDraftAsync,
  fetchServerActiveDraft,
  fetchAdminServerActiveDrafts,
  subscribeToLiveDraftStream,
  getClientDeviceId,
  mergeDraftPreservingPhotos,
  fetchDraftFromFirestore,
  fetchAllActiveDraftsForAdmin,
  subscribeToAllActiveDraftsForAdmin,
  subscribeToAuditsForUser,
  getLocalDraftStorageKey,
  hydratePayloadPhotos,
  saveDraftToIndexedDB,
  clearDraftFromIndexedDB,
  resetFirestoreWritePause,
  subscribeToCloudSyncStatus,
  subscribeToDraftSyncEvents,
  getCloudSyncStatus,
  CloudSyncStatus,
  FIRESTORE_UPGRADE_URL,
  isAuditorAdmin,
  hasMeaningfulDraftContent,
} from './services/api';
import { subscribeToFirestoreDraft, clearFirestoreDraft } from './services/firebase';

import { LoginScreen } from './components/LoginScreen';
import { Header } from './components/Header';
import { PreAuditForm } from './components/PreAuditForm';
import { AuditSectionView } from './components/AuditSectionView';
import { ReportView } from './components/ReportView';
import { CapView } from './components/CapView';
import { SavedAuditsView } from './components/SavedAuditsView';
import { ImagePreviewModal } from './components/ImagePreviewModal';
import { DeviceSimulatorWrapper } from './components/DeviceSimulatorWrapper';
import { ShareAppModal } from './components/ShareAppModal';
import { PhotoActionModal, PhotoLocation } from './components/PhotoActionModal';
import { EmailDispatchModal } from './components/EmailDispatchModal';
import { PublicCapClosureView } from './components/PublicCapClosureView';
import { extractCapShareIdFromLocation } from './utils/capShareCodec';
import { useAppUpdate } from './hooks/useAppUpdate';
import { UpdateNotificationToast } from './components/UpdateNotificationToast';

const DEFAULT_FACTORY_DATA: FactoryInfo = {
  name: '',
  address: '',
  numberOfWorkers: '',
  numberOfLines: '',
  capacityPerMonth: '',
  contactPerson: '',
  contactPhone: '',
  contactEmail: '',
  contactEmails: [],
  auditDate: new Date().toISOString().split('T')[0],
  auditDuration: '',
  auditorName: '',
  auditorTitle: '',
  auditor2Name: '',
  auditor2Title: '',
  auditType: 'Annual Audit',
  buyerBrand: '',
  auditReportNo: '',
  factoryRegistrationNo: '',
  facilities: [],
  certifications: DEFAULT_CERTIFICATIONS.map((c) => ({ ...c, selected: false, photo: undefined })),
  factoryOutlookPhotos: [],
};

function normalizeAuditSections(rawSections: AuditSection[]): AuditSection[] {
  if (!Array.isArray(rawSections) || rawSections.length === 0) {
    return DEFAULT_AUDIT_SECTIONS;
  }
  return rawSections.map((sec: AuditSection, secIdx: number) => {
    if (sec.id === 'ironing' || sec.code === 'IRN' || sec.code === 'IRN/FIN' || secIdx === 5) {
      return {
        ...sec,
        name: 'Ironing / Pressing / Finishing',
        code: 'FIN',
        checkpoints: sec.checkpoints.map((cp, idx: number) => ({
          ...cp,
          code: `FIN-6.${idx + 1}`,
        })),
      };
    }
    return sec;
  });
}

export default function App() {
  const [capShareId, setCapShareId] = useState<string | null>(() => extractCapShareIdFromLocation());

  useEffect(() => {
    const syncCapFromUrl = () => {
      setCapShareId(extractCapShareIdFromLocation());
    };
    window.addEventListener('popstate', syncCapFromUrl);
    window.addEventListener('hashchange', syncCapFromUrl);
    return () => {
      window.removeEventListener('popstate', syncCapFromUrl);
      window.removeEventListener('hashchange', syncCapFromUrl);
    };
  }, []);
  const [currentUser, setCurrentUser] = useState<AuditorUser | null>(() => getCurrentUser());
  const [currentTab, setCurrentTab] = useState<AppTab>(() => {
    const user = getCurrentUser();
    const draft = loadActiveDraft(user?.email);
    const savedTab = draft?.currentTab;
    if (savedTab === 'pre-audit' || savedTab === 'audit' || savedTab === 'report' || savedTab === 'cap') {
      return savedTab;
    }
    return 'pre-audit';
  });
  const [viewMode, setViewMode] = useState<ViewMode>('auto');
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);

  const flushBeforeUpdateRef = useRef<() => Promise<void>>(async () => {});
  const {
    updateAvailable,
    newVersion,
    isUpdating,
    applyUpdate,
    dismissUpdate,
  } = useAppUpdate(() => flushBeforeUpdateRef.current());

  const [factoryInfo, setFactoryInfo] = useState<FactoryInfo>(() => {
    const user = getCurrentUser();
    const draft = loadActiveDraft(user?.email);
    if (draft?.factoryInfo) {
      return {
        ...DEFAULT_FACTORY_DATA,
        ...draft.factoryInfo,
        openingMeetingPhoto:
          draft.factoryInfo.openingMeetingPhoto && draft.factoryInfo.openingMeetingPhoto !== 'attached'
            ? draft.factoryInfo.openingMeetingPhoto
            : undefined,
        auditType: draft.factoryInfo.auditType || 'Annual Audit',
        contactEmails: Array.isArray(draft.factoryInfo.contactEmails)
          ? draft.factoryInfo.contactEmails
          : draft.factoryInfo.contactEmail
          ? draft.factoryInfo.contactEmail.split(/[,;\s]+/).map((e: string) => e.trim()).filter(Boolean)
          : [],
        factoryOutlookPhotos: draft.factoryInfo.factoryOutlookPhotos || [],
      };
    }

    return {
      ...DEFAULT_FACTORY_DATA,
      auditorName: currentUser?.name || '',
      auditorTitle: currentUser?.role || '',
    };
  });

  const [sections, setSections] = useState<AuditSection[]>(() => {
    const user = getCurrentUser();
    const draft = loadActiveDraft(user?.email);
    if (draft?.sections && Array.isArray(draft.sections)) {
      return normalizeAuditSections(draft.sections);
    }
    return DEFAULT_AUDIT_SECTIONS;
  });

  const [savedAudits, setSavedAudits] = useState<AuditReportData[]>([]);
  const [adminLiveDrafts, setAdminLiveDrafts] = useState<any[]>([]);
  const [currentReport, setCurrentReport] = useState<AuditReportData | null>(null);
  const [editingReportId, setEditingReportId] = useState<string | null>(null);
  const [inspectingDraftEmail, setInspectingDraftEmail] = useState<string | null>(null);
  const [customExecutiveSummary, setCustomExecutiveSummary] = useState<string | null>(null);
  const [activePreviewImage, setActivePreviewImage] = useState<CheckpointEvidence | null>(null);
  const [isSaved, setIsSaved] = useState(true);
  const [isLiveConnected, setIsLiveConnected] = useState(true);
  const [cloudStatus, setCloudStatus] = useState<CloudSyncStatus>(() => getCloudSyncStatus());
  const [quotaBannerDismissed, setQuotaBannerDismissed] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string>(() =>
    getCloudSyncStatus().state === 'quota-exceeded' ? 'Cloud Quota Full' : 'Live Synced'
  );
  const [syncingCheckpointId, setSyncingCheckpointId] = useState<string | null>(null);
  const [activeSectionId, setActiveSectionId] = useState<string>(() => {
    const user = getCurrentUser();
    const draft = loadActiveDraft(user?.email);
    return draft?.activeSectionId || sections[0]?.id || 'warehouse';
  });

  const [photoActionState, setPhotoActionState] = useState<{
    isOpen: boolean;
    evidence: CheckpointEvidence | null;
    sourceLocation: PhotoLocation | null;
  }>({
    isOpen: false,
    evidence: null,
    sourceLocation: null,
  });

  const [emailModalState, setEmailModalState] = useState<{
    isOpen: boolean;
    report: AuditReportData | null;
    pdfBlob: Blob | null;
    pdfFileName: string;
    autoDownloaded: boolean;
  }>({
    isOpen: false,
    report: null,
    pdfBlob: null,
    pdfFileName: '',
    autoDownloaded: false,
  });

  const isRemoteUpdateRef = useRef(false);
  const isInitializedRef = useRef(false);
  const isCloudReconciledRef = useRef(false);
  const hasLocalEditsSinceMountRef = useRef(false);
  const hasUnsyncedCloudChangesRef = useRef(false);
  const syncTimeoutRef = useRef<any>(null);
  const editingReportIdRef = useRef<string | null>(null);
  editingReportIdRef.current = editingReportId;
  const lastLocalEditTsRef = useRef<number>(0);
  const lastLocalTypingAtRef = useRef<number>(0);
  const lastWakeFetchTsRef = useRef<number>(0);
  const lastFirestoreWakeTsRef = useRef<number>(0);

  const getIdleSyncLabel = (status: CloudSyncStatus = getCloudSyncStatus()): string => {
    if (status.state === 'quota-exceeded') return 'Cloud Quota Full';
    if (status.state === 'error') return 'Local Save Only';
    if (status.state === 'offline') return 'Offline (Local)';
    return 'Live Synced';
  };

  const setTransientSyncMessage = (msg: string, durationMs = 2500) => {
    setSyncMessage(msg);
    if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
    syncTimeoutRef.current = setTimeout(() => {
      setSyncMessage(getIdleSyncLabel(getCloudSyncStatus()));
    }, durationMs);
  };

  useEffect(() => {
    const unsubCloud = subscribeToCloudSyncStatus((next) => {
      setCloudStatus(next);
      if (next.state === 'quota-exceeded') {
        setQuotaBannerDismissed(false);
        setSyncMessage('Cloud Quota Full');
      } else if (next.state === 'synced') {
        setSyncMessage('Live Synced');
      } else if (next.state === 'offline') {
        setSyncMessage('Offline (Local)');
      } else if (next.state === 'error') {
        setSyncMessage('Local Save Only');
      }
    });
    const unsubDraftSync = subscribeToDraftSyncEvents((res) => {
      if (res.quotaPaused) {
        setSyncMessage('Cloud Quota Full');
      } else if (!res.ok && res.error) {
        setSyncMessage('Saved Locally');
      }
    });
    return () => {
      unsubCloud();
      unsubDraftSync();
    };
  }, []);

  // Refs holding latest state so mobile minimize / visibilitychange flush always saves fresh data & photos
  const latestDraftRef = useRef({
    ownerEmail: currentUser?.email?.trim().toLowerCase() || '',
    factoryInfo,
    sections,
    currentTab,
    activeSectionId,
  });
  useEffect(() => {
    latestDraftRef.current = {
      ownerEmail: currentUser?.email?.trim().toLowerCase() || '',
      factoryInfo,
      sections,
      currentTab,
      activeSectionId,
    };
  }, [currentUser, factoryInfo, sections, currentTab, activeSectionId]);

  // Sync auditor name into factory info on login
  useEffect(() => {
    if (currentUser?.name && !factoryInfo.auditorName) {
      setFactoryInfo((prev) => ({
        ...prev,
        auditorName: currentUser.name,
        auditorTitle: prev.auditorTitle || (currentUser.role || '').replace(/\s*\(Admin\)/gi, '').trim(),
      }));
    }
  }, [currentUser, factoryInfo.auditorName]);

  flushBeforeUpdateRef.current = async () => {
    const email = latestDraftRef.current.ownerEmail || currentUser?.email?.trim().toLowerCase() || '';
    if (!email || editingReportIdRef.current) return;
    if (!isInitializedRef.current && !hasLocalEditsSinceMountRef.current) return;
    await saveActiveDraftImmediate(latestDraftRef.current, email);
  };

  const handleLocalFactoryChange = (updated: FactoryInfo) => {
    const now = Date.now();
    lastLocalEditTsRef.current = now;
    lastLocalTypingAtRef.current = now;
    hasLocalEditsSinceMountRef.current = true;
    hasUnsyncedCloudChangesRef.current = true;
    latestDraftRef.current = {
      ...latestDraftRef.current,
      factoryInfo: updated,
    };
    setFactoryInfo(updated);
  };

  const handleLocalSectionsChange = (updated: AuditSection[]) => {
    const now = Date.now();
    lastLocalEditTsRef.current = now;
    lastLocalTypingAtRef.current = now;
    hasLocalEditsSinceMountRef.current = true;
    hasUnsyncedCloudChangesRef.current = true;
    latestDraftRef.current = {
      ...latestDraftRef.current,
      sections: updated,
    };
    setSections(updated);
  };

  // Real-time saved audits subscription (Admin sees ALL auditors' reports live; auditors see ONLY their own live)
  // + Strictly Admin-only real-time subscription to ALL auditors' in-progress live drafts
  useEffect(() => {
    if (!currentUser?.email) {
      setSavedAudits([]);
      setAdminLiveDrafts([]);
      return;
    }

    const email = currentUser.email.trim().toLowerCase();
    const adminAccess = isAuditorAdmin(email);

    const mergeVisibleAudits = (incoming: AuditReportData[], base: AuditReportData[]) => {
      const map = new Map<string, AuditReportData>();
      [...base, ...incoming].forEach((a) => {
        if (!a || !a.id) return;
        const owner = (a.auditorEmail || '').trim().toLowerCase();
        if (!adminAccess && owner !== email) return;
        const prev = map.get(a.id);
        if (!prev || new Date(a.updatedAt || a.createdAt).getTime() >= new Date(prev.updatedAt || prev.createdAt).getTime()) {
          map.set(a.id, a);
        }
      });
      return Array.from(map.values()).sort(
        (a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime()
      );
    };

    const mergeAdminDraftLists = (listA: any[], listB: any[]) => {
      const map = new Map<string, any>();
      [...listA, ...listB].forEach((d) => {
        if (!d || d.clearedAt || (!d.factoryInfo && !d.sections)) return;
        const ownerKey = (d.ownerEmail || d.id || '').trim().toLowerCase();
        if (!ownerKey) return;
        const prev = map.get(ownerKey);
        if (!prev || new Date(d.updatedAt || 0).getTime() >= new Date(prev.updatedAt || 0).getTime()) {
          map.set(ownerKey, d);
        }
      });
      return Array.from(map.values()).sort(
        (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
      );
    };

    // Fast local + Express hydration (Firestore comes from subscribeToAuditsForUser so we never double-read)
    fetchLocalAndServerAudits(email).then((list) =>
      setSavedAudits((prev) => mergeVisibleAudits(list, prev))
    );

    const unsubAudits = subscribeToAuditsForUser(email, (cloudAudits) => {
      setSavedAudits((prev) => mergeVisibleAudits(cloudAudits, prev));
    });

    let unsubAdminDrafts = () => {};
    let adminPollTimer: any = null;
    if (adminAccess) {
      fetchAdminServerActiveDrafts(email)
        .then((srvList) => {
          if (srvList.length > 0) {
            setAdminLiveDrafts((prev) => mergeAdminDraftLists(prev, srvList));
          }
        })
        .catch(() => {});

      unsubAdminDrafts = subscribeToAllActiveDraftsForAdmin(email, (drafts) => {
        setAdminLiveDrafts((prev) => mergeAdminDraftLists(prev, drafts));
      });

      adminPollTimer = setInterval(() => {
        fetchAdminServerActiveDrafts(email)
          .then((srvList) => {
            if (srvList.length > 0) {
              setAdminLiveDrafts((prev) => mergeAdminDraftLists(prev, srvList));
            }
          })
          .catch(() => {});
      }, 15000);
    } else {
      setAdminLiveDrafts([]);
      setInspectingDraftEmail(null);
    }

    return () => {
      unsubAudits();
      unsubAdminDrafts();
      if (adminPollTimer) clearInterval(adminPollTimer);
    };
  }, [currentUser]);

  // Admin real-time live inspection: when Admin opens an auditor's live draft, keep streaming updates live (Firestore + SSE)
  useEffect(() => {
    if (!currentUser?.email || !isAuditorAdmin(currentUser.email) || !inspectingDraftEmail) {
      return;
    }

    const handleInspectedDraft = (remoteDraft: any) => {
      if (!remoteDraft || (remoteDraft.clearedAt && !remoteDraft.factoryInfo && !remoteDraft.sections)) {
        return;
      }
      const nextSections = normalizeAuditSections(remoteDraft.sections || DEFAULT_AUDIT_SECTIONS);
      const nextFactory = {
        ...DEFAULT_FACTORY_DATA,
        ...(remoteDraft.factoryInfo || {}),
      };
      const syntheticId = `LIVE-${(remoteDraft.ownerEmail || inspectingDraftEmail).replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}`;
      const liveReport = calculateAuditReport(nextFactory, nextSections, syntheticId, remoteDraft.updatedAt);
      liveReport.auditorEmail = remoteDraft.ownerEmail || inspectingDraftEmail;
      isRemoteUpdateRef.current = true;
      setCurrentReport(liveReport);
      setFactoryInfo(nextFactory);
      setSections(nextSections);
      setTransientSyncMessage(`Live Update from ${liveReport.auditorEmail}`, 2500);
      setTimeout(() => {
        isRemoteUpdateRef.current = false;
      }, 400);
    };

    const unsubInspectFirestore = subscribeToFirestoreDraft(
      handleInspectedDraft,
      undefined,
      inspectingDraftEmail
    );
    const unsubInspectSse = subscribeToLiveDraftStream(
      handleInspectedDraft,
      undefined,
      inspectingDraftEmail
    );

    return () => {
      unsubInspectFirestore();
      unsubInspectSse();
    };
  }, [inspectingDraftEmail, currentUser]);

  const applyAuthoritativeDraft = (
    draftPayload: any,
    options?: { isAuthoritative?: boolean; persistToIdb?: boolean }
  ) => {
    if (!draftPayload) return;
    const isAuth = options?.isAuthoritative ?? true;
    const targetEmail = currentUser?.email?.trim().toLowerCase() || draftPayload.ownerEmail || '';
    const merged = mergeDraftPreservingPhotos(
      latestDraftRef.current.factoryInfo,
      latestDraftRef.current.sections,
      draftPayload,
      isAuth
    );
    const nextFactory = {
      ...DEFAULT_FACTORY_DATA,
      ...merged.factoryInfo,
    };
    const nextSections = normalizeAuditSections(merged.sections);
    isRemoteUpdateRef.current = true;
    const remoteTs = new Date(draftPayload.updatedAt || Date.now()).getTime();
    if (remoteTs > lastLocalEditTsRef.current) {
      lastLocalEditTsRef.current = remoteTs;
    }
    setFactoryInfo(nextFactory);
    setSections(nextSections);
    if (draftPayload.activeSectionId) {
      setActiveSectionId(draftPayload.activeSectionId);
    }
    if (options?.persistToIdb && targetEmail) {
      saveDraftToIndexedDB(
        {
          ...draftPayload,
          ownerEmail: targetEmail,
          factoryInfo: nextFactory,
          sections: nextSections,
          updatedAt: draftPayload.updatedAt || new Date().toISOString(),
        },
        targetEmail
      ).catch(() => {});
    }
    setTimeout(() => {
      isRemoteUpdateRef.current = false;
    }, 60);
  };

  // Two-phase startup reconciliation:
  // Phase 1: Immediately restore full IndexedDB draft + photos (~15ms) so slow network never blocks or causes 0-photo overwrites
  // Phase 2: Reconcile newer remote updates from Firestore / Server without ever wiping unsynced local photos
  useEffect(() => {
    if (!currentUser?.email) return;
    const normalizedEmail = currentUser.email.trim().toLowerCase();
    const thisClientId = getClientDeviceId();
    let cancelled = false;
    isInitializedRef.current = false;
    isCloudReconciledRef.current = false;

    const localDbPromise = loadActiveDraftAsync(normalizedEmail).catch(() => null);

    // Phase 1: Instant IndexedDB hydration
    localDbPromise.then((localDbDraft) => {
      if (cancelled) return;
      if (
        localDbDraft &&
        (localDbDraft.factoryInfo || localDbDraft.sections) &&
        (!localDbDraft.ownerEmail || localDbDraft.ownerEmail.trim().toLowerCase() === normalizedEmail) &&
        !editingReportIdRef.current &&
        !hasLocalEditsSinceMountRef.current
      ) {
        applyAuthoritativeDraft(localDbDraft, {
          isAuthoritative: true,
          persistToIdb: false,
        });
      }
      isInitializedRef.current = true;
    });

    // Phase 2: Cloud reconciliation
    Promise.all([
      localDbPromise,
      fetchDraftFromFirestore(normalizedEmail).catch(() => null),
      fetchServerActiveDraft(normalizedEmail).catch(() => null),
    ])
      .then(([localDbDraft, firestoreDraft, serverDraft]) => {
        if (cancelled || editingReportIdRef.current) return;

        const localDbValid =
          localDbDraft &&
          (localDbDraft.factoryInfo || localDbDraft.sections) &&
          (!localDbDraft.ownerEmail || localDbDraft.ownerEmail.trim().toLowerCase() === normalizedEmail);
        const localHasContent = localDbValid && hasMeaningfulDraftContent(localDbDraft);
        const localDbTs = localDbValid ? new Date(localDbDraft.updatedAt || 0).getTime() : 0;

        const cloudCandidates: Array<{ source: string; draft: any; ts: number; hasContent: boolean }> = [];
        if (firestoreDraft && (firestoreDraft.factoryInfo || firestoreDraft.sections)) {
          if (!firestoreDraft.ownerEmail || firestoreDraft.ownerEmail.trim().toLowerCase() === normalizedEmail) {
            cloudCandidates.push({
              source: 'firestore',
              draft: firestoreDraft,
              ts: new Date(firestoreDraft.updatedAt || 0).getTime(),
              hasContent: hasMeaningfulDraftContent(firestoreDraft),
            });
          }
        }
        if (serverDraft && (serverDraft.factoryInfo || serverDraft.sections)) {
          if (!serverDraft.ownerEmail || serverDraft.ownerEmail.trim().toLowerCase() === normalizedEmail) {
            cloudCandidates.push({
              source: 'server',
              draft: serverDraft,
              ts: new Date(serverDraft.updatedAt || 0).getTime(),
              hasContent: hasMeaningfulDraftContent(serverDraft),
            });
          }
        }

        // Prefer meaningful drafts over empty placeholders regardless of clock skew
        const meaningfulCloud = cloudCandidates.filter((c) => c.hasContent);
        const rankedCloud = meaningfulCloud.length > 0 ? meaningfulCloud : cloudCandidates;

        if (rankedCloud.length > 0) {
          rankedCloud.sort((a, b) => a.ts - b.ts);
          const newestCloud = rankedCloud[rankedCloud.length - 1];
          const fromAnotherDevice =
            !newestCloud.draft.senderClientId || newestCloud.draft.senderClientId !== thisClientId;

          const shouldApplyBecauseLocalEmpty = !localHasContent && newestCloud.hasContent;
          const shouldApplyBecauseNewer =
            fromAnotherDevice && newestCloud.ts > localDbTs;

          if (
            (shouldApplyBecauseLocalEmpty || shouldApplyBecauseNewer) &&
            (!hasLocalEditsSinceMountRef.current || newestCloud.ts > lastLocalEditTsRef.current)
          ) {
            applyAuthoritativeDraft(newestCloud.draft, {
              isAuthoritative: true,
              persistToIdb: true,
            });
            setTransientSyncMessage('Synced Mobile/PC Live Draft', 2500);
            return;
          }
        }

        // If IndexedDB had meaningfully newer unsynced local work, push it to Express SSE cleanly without burning Firestore startup writes
        if (localHasContent && !hasLocalEditsSinceMountRef.current) {
          const newestCloudTs = meaningfulCloud.length > 0 ? meaningfulCloud[meaningfulCloud.length - 1].ts : 0;
          if (localDbTs > newestCloudTs + 2000) {
            saveActiveDraft(localDbDraft, false, normalizedEmail, true);
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          isCloudReconciledRef.current = true;
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  // Real-time Server-Sent Events stream (when Express backend runs, scoped strictly per currentUser.email)
  useEffect(() => {
    if (!currentUser?.email) return;
    const normalizedEmail = currentUser.email.trim().toLowerCase();

    const unsubscribe = subscribeToLiveDraftStream(
      (remoteDraft) => {
        if (editingReportIdRef.current) return;
        if (!remoteDraft.ownerEmail || remoteDraft.ownerEmail.trim().toLowerCase() !== normalizedEmail) {
          return;
        }
        if (remoteDraft.senderClientId && remoteDraft.senderClientId === getClientDeviceId()) {
          return;
        }
        if (!hasMeaningfulDraftContent(remoteDraft)) {
          return;
        }
        const remoteTs = new Date(remoteDraft.updatedAt || 0).getTime();
        const localIsEmpty = !hasLocalEditsSinceMountRef.current && !hasMeaningfulDraftContent(latestDraftRef.current);
        const isRealtimeEvent = Boolean(remoteDraft?._isRealtimeEvent);
        const isActivelyTypingHere =
          lastLocalTypingAtRef.current > 0 && Date.now() - lastLocalTypingAtRef.current < 1200;

        if (isActivelyTypingHere) {
          return;
        }
        if (!isRealtimeEvent && !localIsEmpty && remoteTs <= lastLocalEditTsRef.current) {
          return;
        }

        applyAuthoritativeDraft(remoteDraft, { isAuthoritative: true, persistToIdb: true });

        const sender = remoteDraft.lastUpdatedBy || 'Mobile Device';
        setTransientSyncMessage(`Live update from ${sender}`, 3000);
      },
      (connected) => {
        setIsLiveConnected(connected);
      },
      normalizedEmail
    );

    return () => {
      unsubscribe();
      if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
    };
  }, [currentUser]);

  // Real-time Firestore Cloud Sync scoped to current user email (with full photo hydration + clear propagation)
  useEffect(() => {
    if (!currentUser?.email) return;
    const normalizedEmail = currentUser.email.trim().toLowerCase();
    const clientId = getClientDeviceId();

    const unsubscribeFirestore = subscribeToFirestoreDraft(
      (remoteDraft) => {
        if (editingReportIdRef.current) return;
        if (remoteDraft?.ownerEmail && remoteDraft.ownerEmail.trim().toLowerCase() !== normalizedEmail) {
          return;
        }
        if (remoteDraft?.senderClientId && remoteDraft.senderClientId === clientId) {
          return;
        }

        const remoteTs = new Date(remoteDraft?.updatedAt || remoteDraft?.clearedAt || 0).getTime();
        const localIsEmpty = !hasLocalEditsSinceMountRef.current && !hasMeaningfulDraftContent(latestDraftRef.current);
        const remoteHasContent = hasMeaningfulDraftContent(remoteDraft);
        const isRealtimeEvent = Boolean(remoteDraft?._isRealtimeEvent);
        const isActivelyTypingHere =
          lastLocalTypingAtRef.current > 0 && Date.now() - lastLocalTypingAtRef.current < 1200;

        if (isActivelyTypingHere) {
          return;
        }
        // Apply immediately on live remote events or when local workspace is empty; otherwise respect newer timestamp
        if (!isRealtimeEvent && !(localIsEmpty && remoteHasContent) && remoteTs <= lastLocalEditTsRef.current) {
          return;
        }

        // If the other device cleared/started a new audit AFTER our last edit, mirror reset cleanly
        if (remoteDraft?.clearedAt && !remoteDraft.factoryInfo && !remoteDraft.sections) {
          isRemoteUpdateRef.current = true;
          hasLocalEditsSinceMountRef.current = false;
          lastLocalEditTsRef.current = remoteTs;
          setFactoryInfo({
            ...DEFAULT_FACTORY_DATA,
            auditorName: currentUser.name || '',
            auditorTitle: (currentUser.role || '').replace(/\s*\(Admin\)/gi, '').trim(),
            auditDate: new Date().toISOString().split('T')[0],
            certifications: DEFAULT_CERTIFICATIONS.map((c) => ({ ...c, selected: false, photo: undefined })),
            factoryOutlookPhotos: [],
            contactEmails: [],
          });
          setSections(
            DEFAULT_AUDIT_SECTIONS.map((sec) => ({
              ...sec,
              checkpoints: sec.checkpoints.map((cp) => ({ ...cp, score: null, notes: '', images: [] })),
            }))
          );
          clearDraftFromIndexedDB(normalizedEmail).catch(() => {});
          try {
            localStorage.removeItem(getLocalDraftStorageKey(normalizedEmail));
          } catch {}
          setTimeout(() => {
            isRemoteUpdateRef.current = false;
          }, 100);
          return;
        }

        applyAuthoritativeDraft(remoteDraft, { isAuthoritative: true, persistToIdb: true });

        setTransientSyncMessage('Live Mobile/PC Synced', 3000);
      },
      clientId,
      normalizedEmail
    );

    return () => {
      unsubscribeFirestore();
    };
  }, [currentUser]);

  // Auto-save live draft on CONTENT changes ONLY when working in own live audit workspace (not when editing a saved report)
  useEffect(() => {
    if (!currentUser?.email || isRemoteUpdateRef.current || editingReportId) {
      return;
    }
    if (!isInitializedRef.current && !hasLocalEditsSinceMountRef.current) {
      return;
    }
    if (!hasLocalEditsSinceMountRef.current) {
      return;
    }

    const email = currentUser.email.trim().toLowerCase();
    lastLocalEditTsRef.current = Date.now();
    setIsSaved(false);
    const timer = setTimeout(() => {
      saveActiveDraft(
        {
          ownerEmail: email,
          factoryInfo,
          sections,
          currentTab: latestDraftRef.current.currentTab,
          activeSectionId: latestDraftRef.current.activeSectionId,
        },
        false,
        email,
        false
      );
      setIsSaved(true);
    }, 200);
    return () => clearTimeout(timer);
  }, [factoryInfo, sections, currentUser, editingReportId]);

  // Persist active tab & section locally (and via SSE) ONLY after cloud reconciliation and only if meaningful edits exist
  useEffect(() => {
    if (!currentUser?.email || isRemoteUpdateRef.current || editingReportId) {
      return;
    }
    if (!isInitializedRef.current || !isCloudReconciledRef.current) return;
    if (!hasLocalEditsSinceMountRef.current || !hasMeaningfulDraftContent(latestDraftRef.current)) {
      return;
    }
    const email = currentUser.email.trim().toLowerCase();
    saveActiveDraft(
      {
        ownerEmail: email,
        factoryInfo: latestDraftRef.current.factoryInfo,
        sections: latestDraftRef.current.sections,
        currentTab,
        activeSectionId,
      },
      false,
      email,
      true
    );
  }, [currentTab, activeSectionId, currentUser, editingReportId]);

  // Instant flush on mobile minimize + foreground wake-up cloud re-sync on visibility/focus/online
  useEffect(() => {
    if (!currentUser?.email) return;
    const email = currentUser.email.trim().toLowerCase();

    const flushNow = () => {
      if (editingReportIdRef.current) return;
      if (!hasUnsyncedCloudChangesRef.current) return;
      const targetEmail = latestDraftRef.current.ownerEmail || email;
      if (!targetEmail) return;
      hasUnsyncedCloudChangesRef.current = false;
      saveActiveDraftImmediate(latestDraftRef.current, targetEmail).catch(() => {});
    };

    const pullLatestOnWake = async () => {
      if (!isInitializedRef.current || editingReportIdRef.current) return;
      const now = Date.now();
      if (now - lastWakeFetchTsRef.current < 4000) return;
      if (hasLocalEditsSinceMountRef.current && now - lastLocalEditTsRef.current < 2500) return;
      lastWakeFetchTsRef.current = now;
      const shouldCheckFirestore = now - lastFirestoreWakeTsRef.current >= 60000;
      if (shouldCheckFirestore) {
        lastFirestoreWakeTsRef.current = now;
      }
      try {
        const [firestoreDraft, serverDraft] = await Promise.all([
          shouldCheckFirestore ? fetchDraftFromFirestore(email).catch(() => null) : Promise.resolve(null),
          fetchServerActiveDraft(email).catch(() => null),
        ]);
        const fsMeaningful = firestoreDraft && hasMeaningfulDraftContent(firestoreDraft);
        const srvMeaningful = serverDraft && hasMeaningfulDraftContent(serverDraft);
        const remoteDraft =
          fsMeaningful && srvMeaningful
            ? new Date(firestoreDraft.updatedAt || 0).getTime() >= new Date(serverDraft.updatedAt || 0).getTime()
              ? firestoreDraft
              : serverDraft
            : fsMeaningful
              ? firestoreDraft
              : srvMeaningful
                ? serverDraft
                : firestoreDraft || serverDraft;

        if (remoteDraft && !editingReportIdRef.current) {
          if (remoteDraft.senderClientId && remoteDraft.senderClientId === getClientDeviceId()) {
            return;
          }
          const remoteTs = new Date(remoteDraft.updatedAt || 0).getTime();
          const localIsEmpty = !hasLocalEditsSinceMountRef.current && !hasMeaningfulDraftContent(latestDraftRef.current);
          if ((localIsEmpty && hasMeaningfulDraftContent(remoteDraft)) || remoteTs > lastLocalEditTsRef.current) {
            applyAuthoritativeDraft(remoteDraft, { isAuthoritative: true, persistToIdb: true });
            setTransientSyncMessage('Live Mobile/PC Synced', 2500);
          }
        }
      } catch {
        // ignore transient network errors on wake
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      } else if (document.visibilityState === 'visible') {
        pullLatestOnWake();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', pullLatestOnWake);
    window.addEventListener('online', pullLatestOnWake);
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', pullLatestOnWake);
      window.removeEventListener('online', pullLatestOnWake);
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', flushNow);
    };
  }, [currentUser]);

  const handleSyncCheckpoint = async (checkpointId: string, updatedSections: AuditSection[]) => {
    setSyncingCheckpointId(checkpointId);
    lastLocalEditTsRef.current = Date.now();
    hasLocalEditsSinceMountRef.current = true;
    latestDraftRef.current = {
      ...latestDraftRef.current,
      sections: updatedSections,
    };
    setSyncMessage('Saving Draft & Syncing Live...');
    if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);

    let resultMsg = getIdleSyncLabel();
    try {
      const ownerEmail = currentUser?.email?.trim().toLowerCase() || '';
      if (!editingReportIdRef.current) {
        const res = await saveActiveDraftImmediate(
          {
            ownerEmail,
            factoryInfo: latestDraftRef.current.factoryInfo,
            sections: updatedSections,
            currentTab: latestDraftRef.current.currentTab,
            activeSectionId: latestDraftRef.current.activeSectionId,
          },
          ownerEmail
        );
        hasUnsyncedCloudChangesRef.current = false;
        setIsSaved(true);
        resultMsg = res.ok
          ? 'Draft Saved & Live Synced'
          : res.quotaPaused
            ? 'Cloud Quota Full (Local Saved)'
            : 'Saved Locally (Cloud Pending)';
      } else if (!editingReportIdRef.current.startsWith('LIVE-')) {
        const recalculated = calculateAuditReport(
          latestDraftRef.current.factoryInfo,
          updatedSections,
          currentReport?.id,
          currentReport?.createdAt
        );
        await handleSaveReportDirect({
          ...recalculated,
          executiveSummary: customExecutiveSummary ?? recalculated.executiveSummary,
          auditorEmail: currentReport?.auditorEmail || currentUser?.email?.toLowerCase(),
          submittedAt: currentReport?.submittedAt,
          capItems: currentReport?.capItems,
          capUpdatedAt: currentReport?.capUpdatedAt,
          dismissedCapIds: currentReport?.dismissedCapIds,
        });
        resultMsg = getIdleSyncLabel();
      }
    } catch {
      resultMsg = 'Saved Locally';
    } finally {
      setSyncingCheckpointId(null);
      setTransientSyncMessage(resultMsg, 3000);
    }
  };

  const handleOpenPhotoAction = (
    evidence: CheckpointEvidence,
    sourceLocation: PhotoLocation
  ) => {
    setPhotoActionState({
      isOpen: true,
      evidence,
      sourceLocation,
    });
  };

  const handleExecutePhotoAction = (
    action: 'move' | 'copy',
    source: PhotoLocation,
    target: PhotoLocation,
    evidence: CheckpointEvidence
  ) => {
    const newEvidence: CheckpointEvidence = {
      ...evidence,
      id: action === 'copy' ? `photo-${Date.now()}-${Math.random().toString(36).substring(5)}` : evidence.id,
      timestamp: new Date().toISOString(),
    };

    let updatedFactory = { ...factoryInfo };
    let updatedSections = [...sections];

    if (target.type === 'outlook') {
      const current = updatedFactory.factoryOutlookPhotos || [];
      updatedFactory.factoryOutlookPhotos = [...current, newEvidence];
    } else if (target.type === 'opening') {
      updatedFactory.openingMeetingPhoto = newEvidence.dataUrl;
      updatedFactory.openingMeetingPhotoTimestamp = newEvidence.timestamp;
    } else if (target.type === 'checkpoint') {
      updatedSections = updatedSections.map((sec) => ({
        ...sec,
        checkpoints: sec.checkpoints.map((cp) => {
          if (cp.id === target.id) {
            return {
              ...cp,
              images: [...cp.images, newEvidence],
            };
          }
          return cp;
        }),
      }));
    }

    if (action === 'move') {
      if (source.type === 'outlook') {
        updatedFactory.factoryOutlookPhotos = (updatedFactory.factoryOutlookPhotos || []).filter(
          (p) => p.id !== evidence.id
        );
      } else if (source.type === 'opening') {
        updatedFactory.openingMeetingPhoto = undefined;
        updatedFactory.openingMeetingPhotoTimestamp = undefined;
      } else if (source.type === 'checkpoint') {
        updatedSections = updatedSections.map((sec) => ({
          ...sec,
          checkpoints: sec.checkpoints.map((cp) => {
            if (cp.id === source.id) {
              return {
                ...cp,
                images: cp.images.filter((img) => img.id !== evidence.id),
              };
            }
            return cp;
          }),
        }));
      }
    }

    handleLocalFactoryChange(updatedFactory);
    handleLocalSectionsChange(updatedSections);
    if (!editingReportId) {
      const ownerEmail = currentUser?.email?.trim().toLowerCase() || '';
      saveActiveDraftImmediate(
        {
          ownerEmail,
          factoryInfo: updatedFactory,
          sections: updatedSections,
          currentTab,
          activeSectionId,
        },
        ownerEmail
      );
    }
    setTransientSyncMessage(`Photo ${action === 'copy' ? 'Copied' : 'Transferred'}`, 2500);
  };

  const handleManualSync = async () => {
    setSyncMessage('Checking cloud updates...');
    try {
      await resetFirestoreWritePause();
      const [firestoreDraft, serverDraft, refreshedAudits] = await Promise.all([
        currentUser?.email ? fetchDraftFromFirestore(currentUser.email).catch(() => null) : Promise.resolve(null),
        currentUser?.email ? fetchServerActiveDraft(currentUser.email).catch(() => null) : Promise.resolve(null),
        currentUser?.email ? fetchAllAudits(currentUser.email).catch(() => null) : Promise.resolve(null),
      ]);

      if (refreshedAudits) {
        setSavedAudits(refreshedAudits);
      }
      if (currentUser?.email && isAuditorAdmin(currentUser.email)) {
        Promise.all([
          fetchAllActiveDraftsForAdmin(currentUser.email).catch(() => []),
          fetchAdminServerActiveDrafts(currentUser.email).catch(() => []),
        ]).then(([fsList, srvList]) => {
          const map = new Map<string, any>();
          [...fsList, ...srvList].forEach((d) => {
            if (!d || d.clearedAt || (!d.factoryInfo && !d.sections)) return;
            const key = (d.ownerEmail || d.id || '').trim().toLowerCase();
            if (!key) return;
            const prev = map.get(key);
            if (!prev || new Date(d.updatedAt || 0).getTime() >= new Date(prev.updatedAt || 0).getTime()) {
              map.set(key, d);
            }
          });
          setAdminLiveDrafts(
            Array.from(map.values()).sort(
              (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
            )
          );
        });
      }

      const fsMeaningful = firestoreDraft && hasMeaningfulDraftContent(firestoreDraft);
      const srvMeaningful = serverDraft && hasMeaningfulDraftContent(serverDraft);
      const remoteDraft =
        fsMeaningful && srvMeaningful
          ? new Date(firestoreDraft.updatedAt || 0).getTime() >= new Date(serverDraft.updatedAt || 0).getTime()
            ? firestoreDraft
            : serverDraft
          : fsMeaningful
            ? firestoreDraft
            : srvMeaningful
              ? serverDraft
              : firestoreDraft || serverDraft;

      const latestCloudState = getCloudSyncStatus();
      if (remoteDraft && !editingReportIdRef.current && hasMeaningfulDraftContent(remoteDraft)) {
        applyAuthoritativeDraft(remoteDraft, { isAuthoritative: true, persistToIdb: true });
        setTransientSyncMessage('Cloud Data & Photos Synced', 2500);
      } else if (hasMeaningfulDraftContent(latestDraftRef.current) && currentUser?.email && !editingReportIdRef.current) {
        // Push local changes to cloud if this device has data and cloud had none
        const pushRes = await saveActiveDraftImmediate(latestDraftRef.current, currentUser.email);
        if (pushRes.quotaPaused || getCloudSyncStatus().state === 'quota-exceeded') {
          setTransientSyncMessage('Cloud Quota Full (Local Saved)', 3000);
        } else if (pushRes.ok) {
          setTransientSyncMessage('Draft Synced to Cloud', 2500);
        } else {
          setTransientSyncMessage(getIdleSyncLabel(getCloudSyncStatus()), 2500);
        }
      } else if (latestCloudState.state === 'quota-exceeded') {
        setTransientSyncMessage('Cloud Quota Full (Local Only)', 3000);
      } else {
        setTransientSyncMessage('Cloud is up to date', 2500);
      }
    } catch {
      setTransientSyncMessage(getIdleSyncLabel(getCloudSyncStatus()), 2500);
    }
  };

  // Live Score & Completion calculations
  const { totalCheckpoints, evaluatedCount, currentPercentage, hasCritical } = useMemo(() => {
    let totalCp = 0;
    let evalCp = 0;
    let earnedPoints = 0;
    let maxPoints = 0;
    let criticalCount = 0;

    sections.forEach((sec) => {
      sec.checkpoints.forEach((cp) => {
        totalCp++;
        if (cp.score && cp.score !== 'na') {
          evalCp++;
          if (cp.score === 'critical') {
            criticalCount++;
          } else if (cp.score === 'major') {
            earnedPoints += 3;
          } else if (cp.score === 'minor') {
            earnedPoints += 7;
          } else if (cp.score === 'none') {
            earnedPoints += 10;
          }
          maxPoints += 10;
        } else if (cp.score === 'na') {
          evalCp++;
        }
      });
    });

    const percent = maxPoints > 0 ? Math.round((earnedPoints / maxPoints) * 1000) / 10 : 0;
    return {
      totalCheckpoints: totalCp,
      evaluatedCount: evalCp,
      currentPercentage: percent,
      hasCritical: criticalCount > 0,
    };
  }, [sections]);

  // Active Report object
  const activeReportData: AuditReportData = useMemo(() => {
    const computed = calculateAuditReport(
      factoryInfo,
      sections,
      currentReport?.id,
      currentReport?.createdAt
    );
    return {
      ...computed,
      executiveSummary: customExecutiveSummary ?? computed.executiveSummary,
      auditorEmail: currentReport?.auditorEmail || currentUser?.email?.toLowerCase(),
      submittedAt: currentReport?.submittedAt,
      capItems: currentReport?.capItems,
      capUpdatedAt: currentReport?.capUpdatedAt,
      dismissedCapIds: currentReport?.dismissedCapIds,
    };
  }, [factoryInfo, sections, currentReport, currentUser, customExecutiveSummary]);

  const activeCapItems = useMemo(() => buildCapItemsFromReport(activeReportData), [activeReportData]);
  const openCapCount = useMemo(
    () => activeCapItems.filter((c) => c.status !== 'closed').length,
    [activeCapItems]
  );

  const resetWorkspaceState = (user: AuditorUser | null) => {
    isRemoteUpdateRef.current = true;
    hasLocalEditsSinceMountRef.current = false;
    lastLocalEditTsRef.current = 0;
    setEditingReportId(null);
    setInspectingDraftEmail(null);
    setCurrentReport(null);
    setCustomExecutiveSummary(null);
    setCurrentTab('pre-audit');
    setFactoryInfo({
      ...DEFAULT_FACTORY_DATA,
      auditorName: user?.name || '',
      auditorTitle: (user?.role || '').replace(/\s*\(Admin\)/gi, '').trim(),
      auditDate: new Date().toISOString().split('T')[0],
      certifications: DEFAULT_CERTIFICATIONS.map((c) => ({ ...c, selected: false, photo: undefined })),
      factoryOutlookPhotos: [],
      contactEmails: [],
    });
    setSections(
      DEFAULT_AUDIT_SECTIONS.map((sec) => ({
        ...sec,
        checkpoints: sec.checkpoints.map((cp) => ({
          ...cp,
          score: null,
          notes: '',
          images: [],
          isUpdated: false,
        })),
      }))
    );
    setTimeout(() => {
      isRemoteUpdateRef.current = false;
    }, 100);
  };

  const handleLoginSuccess = (user: AuditorUser) => {
    resetWorkspaceState(user);
    setCurrentUser(user);
  };

  const handleLogout = () => {
    const email = currentUser?.email?.trim().toLowerCase();
    if (!editingReportId && email && hasUnsyncedCloudChangesRef.current) {
      hasUnsyncedCloudChangesRef.current = false;
      saveActiveDraftImmediate(latestDraftRef.current, email).catch(() => {});
    }
    logoutAuditor(email);
    setSavedAudits([]);
    setAdminLiveDrafts([]);
    resetWorkspaceState(null);
    setCurrentUser(null);
  };

  const triggerOpenEmailModal = async (reportToSend: AuditReportData, autoDownload: boolean) => {
    try {
      const { blob, fileName } = await generateAuditPdfBlob(reportToSend);
      if (autoDownload) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setEmailModalState({
        isOpen: true,
        report: reportToSend,
        pdfBlob: blob,
        pdfFileName: fileName,
        autoDownloaded: autoDownload,
      });
    } catch (err) {
      console.error('Error preparing PDF for dispatch', err);
      setEmailModalState({
        isOpen: true,
        report: reportToSend,
        pdfBlob: null,
        pdfFileName: '',
        autoDownloaded: false,
      });
    }
  };

  const handleSaveDraft = async () => {
    const ownerEmail = currentUser?.email?.trim().toLowerCase() || '';
    lastLocalEditTsRef.current = Date.now();
    setSyncMessage('Saving Draft...');
    if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);

    let draftSaveMsg = getIdleSyncLabel();
    try {
      if (!editingReportIdRef.current) {
        const res = await saveActiveDraftImmediate(
          {
            ownerEmail,
            factoryInfo: latestDraftRef.current.factoryInfo,
            sections: latestDraftRef.current.sections,
            currentTab: latestDraftRef.current.currentTab,
            activeSectionId: latestDraftRef.current.activeSectionId,
          },
          ownerEmail
        );
        hasUnsyncedCloudChangesRef.current = false;
        setIsSaved(true);
        draftSaveMsg = res.ok
          ? 'Draft Saved & Live Synced'
          : res.quotaPaused
            ? 'Cloud Quota Full (Local Saved)'
            : 'Draft Saved Locally';
      } else if (!editingReportIdRef.current.startsWith('LIVE-')) {
        await handleSaveReportDirect(activeReportData);
        draftSaveMsg = getIdleSyncLabel();
      }
    } finally {
      setTransientSyncMessage(draftSaveMsg, 2500);
    }
  };

  const handleSubmitAndGenerateReport = async () => {
    const isLiveStreamId = currentReport?.id?.startsWith('LIVE-');
    const targetReportId = isLiveStreamId ? undefined : currentReport?.id;
    const targetCreatedAt = isLiveStreamId ? undefined : currentReport?.createdAt;
    const baseReport = calculateAuditReport(
      factoryInfo,
      sections,
      targetReportId,
      targetCreatedAt
    );
    const derivedCaps = buildCapItemsFromReport({
      ...baseReport,
      capItems: currentReport?.capItems,
      dismissedCapIds: currentReport?.dismissedCapIds,
    });

    const submittedReport: AuditReportData = {
      ...baseReport,
      executiveSummary: customExecutiveSummary ?? baseReport.executiveSummary,
      auditorEmail: currentReport?.auditorEmail || currentUser?.email?.trim().toLowerCase() || '',
      submittedAt: currentReport?.submittedAt || new Date().toISOString(),
      capItems: derivedCaps,
      capUpdatedAt: currentReport?.capUpdatedAt || new Date().toISOString(),
      dismissedCapIds: currentReport?.dismissedCapIds,
    };

    setCurrentReport(submittedReport);
    setEditingReportId(submittedReport.id);
    setCurrentTab('report');
    window.scrollTo({ top: 0, behavior: 'smooth' });

    const saved = await saveAuditReport(submittedReport);
    setSavedAudits((prev) => {
      const idx = prev.findIndex((a) => a.id === saved.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      }
      return [saved, ...prev];
    });

    // Check if contact emails exist -> auto-generate & download PDF and open dispatch dialog
    const hasContactEmails =
      (factoryInfo.contactEmails && factoryInfo.contactEmails.length > 0) ||
      Boolean(factoryInfo.contactEmail && factoryInfo.contactEmail.trim());

    if (hasContactEmails) {
      await triggerOpenEmailModal(saved, true);
    }
  };

  const handleSaveReportDirect = async (report: AuditReportData) => {
    const reportWithOwner: AuditReportData = {
      ...report,
      auditorEmail: report.auditorEmail || currentUser?.email?.trim().toLowerCase() || '',
    };
    const saved = await saveAuditReport(reportWithOwner);
    setCurrentReport(saved);
    setEditingReportId(saved.id);
    setSavedAudits((prev) => {
      const idx = prev.findIndex((a) => a.id === saved.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      }
      return [saved, ...prev];
    });
    setTransientSyncMessage('Report Updated & Saved', 2500);
  };

  const handleUpdateReportFields = async (updatedReport: AuditReportData) => {
    if (updatedReport.executiveSummary !== undefined) {
      setCustomExecutiveSummary(updatedReport.executiveSummary);
    }
    await handleSaveReportDirect(updatedReport);
  };

  const handleAddFindingToReport = async (payload: {
    sectionId: string;
    title: string;
    score: Exclude<ScoreOption, null>;
    notes: string;
  }) => {
    const updatedSections = sections.map((sec) => {
      if (sec.id !== payload.sectionId) return sec;
      const newCp = {
        id: `cp-admin-${Date.now()}`,
        code: `${sec.code || 'ADM'}-${sec.checkpoints.length + 1}`,
        title: payload.title,
        description: payload.notes || 'Added during technical review.',
        score: payload.score,
        notes: payload.notes,
        images: [],
        isCustom: true,
      };
      return {
        ...sec,
        checkpoints: [...sec.checkpoints, newCp],
      };
    });

    setSections(updatedSections);
    const recalculated = calculateAuditReport(
      factoryInfo,
      updatedSections,
      currentReport?.id,
      currentReport?.createdAt
    );
    const nextReport: AuditReportData = {
      ...recalculated,
      executiveSummary: customExecutiveSummary ?? recalculated.executiveSummary,
      auditorEmail: currentReport?.auditorEmail || currentUser?.email?.toLowerCase(),
      submittedAt: currentReport?.submittedAt,
      dismissedCapIds: currentReport?.dismissedCapIds,
      capItems: buildCapItemsFromReport({
        ...recalculated,
        capItems: currentReport?.capItems,
        dismissedCapIds: currentReport?.dismissedCapIds,
      }),
      capUpdatedAt: new Date().toISOString(),
    };
    await handleSaveReportDirect(nextReport);
  };

  const handleRemoveCheckpointFromReport = async (sectionId: string, checkpointId: string) => {
    const updatedSections = sections.map((sec) => {
      if (sec.id !== sectionId) return sec;
      return {
        ...sec,
        checkpoints: sec.checkpoints
          .map((cp) => {
            if (cp.id !== checkpointId) return cp;
            if (cp.isCustom) return null;
            return {
              ...cp,
              score: null,
              notes: '',
              images: [],
            };
          })
          .filter(Boolean) as AuditSection['checkpoints'],
      };
    });

    setSections(updatedSections);
    const recalculated = calculateAuditReport(
      factoryInfo,
      updatedSections,
      currentReport?.id,
      currentReport?.createdAt
    );
    const nextDismissed = Array.from(
      new Set([...(currentReport?.dismissedCapIds || []), checkpointId, `cap-${checkpointId}`])
    );
    const nextReport: AuditReportData = {
      ...recalculated,
      executiveSummary: customExecutiveSummary ?? recalculated.executiveSummary,
      auditorEmail: currentReport?.auditorEmail || currentUser?.email?.toLowerCase(),
      submittedAt: currentReport?.submittedAt,
      dismissedCapIds: nextDismissed,
      capItems: buildCapItemsFromReport({
        ...recalculated,
        capItems: (currentReport?.capItems || []).filter(
          (c) => c.checkpointId !== checkpointId && c.id !== checkpointId
        ),
        dismissedCapIds: nextDismissed,
      }),
      capUpdatedAt: new Date().toISOString(),
    };
    await handleSaveReportDirect(nextReport);
  };

  const handleUpdateCapItems = async (updatedCapItems: CapItem[], dismissedCapIds?: string[]) => {
    const updatedReport: AuditReportData = {
      ...activeReportData,
      auditorEmail: activeReportData.auditorEmail || currentUser?.email?.trim().toLowerCase() || '',
      capItems: updatedCapItems,
      dismissedCapIds: dismissedCapIds ?? activeReportData.dismissedCapIds,
      capUpdatedAt: new Date().toISOString(),
    };
    setCurrentReport(updatedReport);
    const saved = await saveAuditReport(updatedReport);
    setSavedAudits((prev) => {
      const idx = prev.findIndex((a) => a.id === saved.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      }
      return [saved, ...prev];
    });
  };

  const handleDeleteAudit = async (id: string) => {
    await deleteAuditReport(id, currentUser?.email);
    setSavedAudits((prev) => prev.filter((a) => a.id !== id));
    if (editingReportId === id) {
      setEditingReportId(null);
      setCurrentReport(null);
      setCustomExecutiveSummary(null);
    }
  };

  const handleLoadAudit = (audit: AuditReportData) => {
    setInspectingDraftEmail(null);
    setEditingReportId(audit.id);
    setCurrentReport(audit);
    setCustomExecutiveSummary(audit.executiveSummary || null);
    setFactoryInfo(audit.factoryInfo);
    setSections(normalizeAuditSections(audit.sections));
    setCurrentTab('report');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleEditAudit = (audit: AuditReportData) => {
    setInspectingDraftEmail(null);
    setEditingReportId(audit.id);
    setCurrentReport(audit);
    setCustomExecutiveSummary(audit.executiveSummary || null);
    setFactoryInfo(audit.factoryInfo);
    setSections(normalizeAuditSections(audit.sections));
    setCurrentTab('audit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenCapForAudit = (audit: AuditReportData) => {
    setInspectingDraftEmail(null);
    setEditingReportId(audit.id);
    setCurrentReport(audit);
    setCustomExecutiveSummary(audit.executiveSummary || null);
    setFactoryInfo(audit.factoryInfo);
    setSections(normalizeAuditSections(audit.sections));
    setCurrentTab('cap');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleInspectLiveDraft = async (draft: any, targetTab: 'report' | 'audit' = 'report') => {
    const ownerEmail = (draft?.ownerEmail || '').trim().toLowerCase();
    const myEmail = (currentUser?.email || '').trim().toLowerCase();

    // If a regular auditor (or Admin opening their own draft) clicks Resume/View on their own ongoing audit,
    // keep them in their live editable workspace so edits continue syncing cleanly between Mobile and PC!
    if (!isAuditorAdmin(myEmail) || (ownerEmail && ownerEmail === myEmail)) {
      const hydrated = await hydratePayloadPhotos(draft);
      const draftSections = normalizeAuditSections(hydrated.sections || sections || DEFAULT_AUDIT_SECTIONS);
      const draftFactory = {
        ...DEFAULT_FACTORY_DATA,
        ...(hydrated.factoryInfo || factoryInfo || {}),
      };
      isRemoteUpdateRef.current = true;
      setInspectingDraftEmail(null);
      setEditingReportId(null);
      setCurrentReport(null);
      setCustomExecutiveSummary(null);
      setFactoryInfo(draftFactory);
      setSections(draftSections);
      setCurrentTab(targetTab);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setTimeout(() => {
        isRemoteUpdateRef.current = false;
      }, 200);
      return;
    }

    const hydrated = await hydratePayloadPhotos(draft);
    const draftSections = normalizeAuditSections(hydrated.sections || DEFAULT_AUDIT_SECTIONS);
    const draftFactory = {
      ...DEFAULT_FACTORY_DATA,
      ...(hydrated.factoryInfo || {}),
    };
    const syntheticId = `LIVE-${(ownerEmail || 'AUDITOR').replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}`;
    const liveReport = calculateAuditReport(draftFactory, draftSections, syntheticId, hydrated.updatedAt);
    liveReport.auditorEmail = ownerEmail;
    isRemoteUpdateRef.current = true;
    setInspectingDraftEmail(ownerEmail || null);
    setEditingReportId(syntheticId);
    setCurrentReport(liveReport);
    setCustomExecutiveSummary(null);
    setFactoryInfo(draftFactory);
    setSections(draftSections);
    setCurrentTab(targetTab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => {
      isRemoteUpdateRef.current = false;
    }, 300);
  };

  const handleExitSavedReportWorkspace = async () => {
    setInspectingDraftEmail(null);
    setEditingReportId(null);
    setCurrentReport(null);
    setCustomExecutiveSummary(null);
    setCurrentTab('pre-audit');

    if (currentUser?.email) {
      const normalized = currentUser.email.trim().toLowerCase();
      const [cloudDraft, idbDraft] = await Promise.all([
        fetchDraftFromFirestore(normalized).catch(() => null),
        loadActiveDraftAsync(normalized).catch(() => null),
      ]);
      const chosen =
        cloudDraft && idbDraft
          ? new Date(cloudDraft.updatedAt || 0).getTime() >= new Date(idbDraft.updatedAt || 0).getTime()
            ? cloudDraft
            : idbDraft
          : cloudDraft || idbDraft;
      if (chosen && (chosen.factoryInfo || chosen.sections)) {
        isRemoteUpdateRef.current = true;
        hasLocalEditsSinceMountRef.current = false;
        lastLocalEditTsRef.current = new Date(chosen.updatedAt || 0).getTime();
        setFactoryInfo({
          ...DEFAULT_FACTORY_DATA,
          ...(chosen.factoryInfo || {}),
        });
        setSections(normalizeAuditSections(chosen.sections || DEFAULT_AUDIT_SECTIONS));
        setTimeout(() => {
          isRemoteUpdateRef.current = false;
        }, 100);
        return;
      }
    }

    setFactoryInfo({
      ...DEFAULT_FACTORY_DATA,
      auditorName: currentUser?.name || '',
      auditorTitle: currentUser?.role || '',
      auditDate: new Date().toISOString().split('T')[0],
      certifications: DEFAULT_CERTIFICATIONS.map((c) => ({ ...c, selected: false, photo: undefined })),
      factoryOutlookPhotos: [],
      contactEmails: [],
    });
    setSections(
      DEFAULT_AUDIT_SECTIONS.map((sec) => ({
        ...sec,
        checkpoints: sec.checkpoints.map((cp) => ({ ...cp, score: null, notes: '', images: [] })),
      }))
    );
  };

  const handleStartNewAudit = () => {
    const ownerEmail = currentUser?.email?.trim().toLowerCase() || '';
    const freshFactory: FactoryInfo = {
      ...DEFAULT_FACTORY_DATA,
      auditorName: currentUser?.name || '',
      auditorTitle: (currentUser?.role || '').replace(/\s*\(Admin\)/gi, '').trim(),
      auditDate: new Date().toISOString().split('T')[0],
      auditReportNo: '',
      factoryRegistrationNo: '',
      facilities: [],
      certifications: DEFAULT_CERTIFICATIONS.map((c) => ({ ...c, selected: false, photo: undefined })),
      factoryOutlookPhotos: [],
      contactEmails: [],
    };
    const freshSections = DEFAULT_AUDIT_SECTIONS.map((sec) => ({
      ...sec,
      checkpoints: sec.checkpoints.map((cp) => ({
        ...cp,
        score: null,
        notes: '',
        images: [],
        isUpdated: false,
      })),
    }));

    isRemoteUpdateRef.current = true;
    hasLocalEditsSinceMountRef.current = false;
    lastLocalEditTsRef.current = Date.now();
    setInspectingDraftEmail(null);
    setEditingReportId(null);
    setCustomExecutiveSummary(null);
    setFactoryInfo(freshFactory);
    setSections(freshSections);
    setCurrentReport(null);
    setCurrentTab('pre-audit');
    saveActiveDraft(null, true, ownerEmail);
    clearFirestoreDraft(ownerEmail, getClientDeviceId()).catch(() => {});
    try {
      localStorage.removeItem(getLocalDraftStorageKey(ownerEmail));
    } catch {}
    clearDraftFromIndexedDB(ownerEmail).catch(() => {});
    if (ownerEmail) {
      fetch(`/api/active-draft?email=${encodeURIComponent(ownerEmail)}`, { method: 'DELETE' }).catch(() => {});
    }
    setTimeout(() => {
      isRemoteUpdateRef.current = false;
    }, 350);
    setTransientSyncMessage('New Audit Initialized', 2000);
  };

  const handleClearAllData = async () => {
    const ownerEmail = currentUser?.email?.trim().toLowerCase() || '';
    const cleanFactory: FactoryInfo = {
      ...DEFAULT_FACTORY_DATA,
      auditorName: currentUser?.name || '',
      auditorTitle: (currentUser?.role || '').replace(/\s*\(Admin\)/gi, '').trim(),
      auditDate: new Date().toISOString().split('T')[0],
      auditReportNo: '',
      factoryRegistrationNo: '',
      facilities: [],
      certifications: DEFAULT_CERTIFICATIONS.map((c) => ({ ...c, selected: false, photo: undefined })),
      factoryOutlookPhotos: [],
      contactEmails: [],
    };

    const cleanSections = DEFAULT_AUDIT_SECTIONS.map((sec) => ({
      ...sec,
      checkpoints: sec.checkpoints.map((cp) => ({
        ...cp,
        score: null,
        notes: '',
        images: [],
        isUpdated: false,
      })),
    }));

    isRemoteUpdateRef.current = true;
    hasLocalEditsSinceMountRef.current = false;
    lastLocalEditTsRef.current = Date.now();
    setInspectingDraftEmail(null);
    setEditingReportId(null);
    setCustomExecutiveSummary(null);
    setFactoryInfo(cleanFactory);
    setSections(cleanSections);
    setCurrentReport(null);
    setCurrentTab('pre-audit');

    try {
      localStorage.removeItem(getLocalDraftStorageKey(ownerEmail));
    } catch {}

    try {
      await clearDraftFromIndexedDB(ownerEmail);
    } catch {}

    try {
      if (ownerEmail) {
        await fetch(`/api/active-draft?email=${encodeURIComponent(ownerEmail)}`, { method: 'DELETE' });
      }
    } catch {}

    try {
      await clearFirestoreDraft(ownerEmail, getClientDeviceId());
    } catch {}

    setTimeout(() => {
      isRemoteUpdateRef.current = false;
    }, 350);
    setTransientSyncMessage('All Data Cleared & Reset', 2500);
  };

  // Public Factory CAP Closure Portal mode (?capClose=<shareId>)
  if (capShareId) {
    return (
      <>
        <PublicCapClosureView
          shareId={capShareId}
          onExitToLogin={() => {
            setCapShareId(null);
            if (typeof window !== 'undefined') {
              const url = new URL(window.location.href);
              url.searchParams.delete('capClose');
              url.hash = '';
              window.history.replaceState({}, '', url.toString());
            }
          }}
        />
        <UpdateNotificationToast
          updateAvailable={updateAvailable}
          newVersion={newVersion}
          isUpdating={isUpdating}
          onApplyUpdate={applyUpdate}
          onDismiss={dismissUpdate}
        />
      </>
    );
  }

  // If not authenticated, render Login Screen with Update Toast
  if (!currentUser) {
    return (
      <>
        <LoginScreen onLoginSuccess={handleLoginSuccess} />
        <UpdateNotificationToast
          updateAvailable={updateAvailable}
          newVersion={newVersion}
          isUpdating={isUpdating}
          onApplyUpdate={applyUpdate}
          onDismiss={dismissUpdate}
        />
      </>
    );
  }

  const handleDeletePreviewImage = (imageId: string) => {
    const updatedSections = sections.map((sec) => ({
      ...sec,
      checkpoints: sec.checkpoints.map((cp) => ({
        ...cp,
        images: cp.images.filter(
          (img) => img.id !== imageId && (!activePreviewImage || img.dataUrl !== activePreviewImage.dataUrl)
        ),
      })),
    }));

    const isOpening =
      imageId === 'opening' ||
      Boolean(activePreviewImage && factoryInfo.openingMeetingPhoto === activePreviewImage.dataUrl);

    const updatedFactory: FactoryInfo = {
      ...factoryInfo,
      openingMeetingPhoto: isOpening ? undefined : factoryInfo.openingMeetingPhoto,
      openingMeetingPhotoTimestamp: isOpening ? undefined : factoryInfo.openingMeetingPhotoTimestamp,
      openingMeetingPhotoConfirmed: isOpening ? undefined : factoryInfo.openingMeetingPhotoConfirmed,
      openingMeetingPhotoAspectRatio: isOpening ? undefined : factoryInfo.openingMeetingPhotoAspectRatio,
      factoryOutlookPhotos: factoryInfo.factoryOutlookPhotos?.filter(
        (p) => p.id !== imageId && (!activePreviewImage || p.dataUrl !== activePreviewImage.dataUrl)
      ),
      certifications: factoryInfo.certifications.map((c) =>
        c.photo && activePreviewImage && c.photo === activePreviewImage.dataUrl
          ? { ...c, photo: undefined, photoTimestamp: undefined }
          : c
      ),
    };

    handleLocalSectionsChange(updatedSections);
    handleLocalFactoryChange(updatedFactory);
    setActivePreviewImage(null);
    if (!editingReportId) {
      const ownerEmail = currentUser?.email?.trim().toLowerCase() || '';
      saveActiveDraftImmediate(
        {
          ownerEmail,
          factoryInfo: updatedFactory,
          sections: updatedSections,
          currentTab,
          activeSectionId,
        },
        ownerEmail
      );
    }
    setTransientSyncMessage('Photo Deleted', 2500);
  };

  const effectiveLiveConnected =
    cloudStatus.state !== 'quota-exceeded' &&
    cloudStatus.state !== 'error' &&
    cloudStatus.state !== 'offline' &&
    isLiveConnected;

  return (
    <DeviceSimulatorWrapper viewMode={viewMode} onViewModeChange={setViewMode}>
      {/* Universal Top Header */}
      <Header
        currentTab={currentTab}
        onTabChange={setCurrentTab}
        user={currentUser}
        onLogout={handleLogout}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        evaluatedCount={evaluatedCount}
        totalCheckpoints={totalCheckpoints}
        currentPercentage={currentPercentage}
        hasCritical={hasCritical}
        isSaved={isSaved}
        onOpenShareModal={() => setIsShareModalOpen(true)}
        sections={sections}
        activeSectionId={activeSectionId}
        onSelectSection={setActiveSectionId}
        isLiveConnected={effectiveLiveConnected}
        syncMessage={syncMessage}
        onManualSync={handleManualSync}
        updateAvailable={updateAvailable}
        onApplyUpdate={applyUpdate}
        openCapCount={openCapCount}
        totalCapCount={activeCapItems.length}
        liveDraftCount={adminLiveDrafts.length}
        onSubmitAudit={handleSubmitAndGenerateReport}
      />

      {/* Cloud Quota / Offline Truthful Notice Banner */}
      {cloudStatus.state === 'quota-exceeded' && !quotaBannerDismissed && (
        <div className="bg-amber-50 border-b border-amber-200 px-3 sm:px-6 lg:px-8 xl:px-10 py-2.5 text-xs text-amber-950">
          <div className="max-w-[1720px] mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-start sm:items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-amber-500 mt-1 sm:mt-0 shrink-0" />
              <p className="leading-snug font-medium">
                <strong>Daily Cloud Database Limit Reached:</strong> Data &amp; photos are safely saved on this device. Cross-device cloud sync resumes automatically after Midnight PST (2:00 PM BD) or after upgrading your Firestore plan.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={FIRESTORE_UPGRADE_URL}
                target="_blank"
                rel="noreferrer"
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold transition-colors whitespace-nowrap"
              >
                Upgrade Plan
              </a>
              <button
                type="button"
                onClick={handleManualSync}
                className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 font-bold cursor-pointer transition-colors whitespace-nowrap"
              >
                Retry Sync
              </button>
              <button
                type="button"
                onClick={() => setQuotaBannerDismissed(true)}
                className="px-2 py-1 rounded-lg text-amber-700 hover:bg-amber-100 font-bold cursor-pointer"
                title="Dismiss notice"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Tab Content */}
      <main className="flex-1 w-full max-w-[1720px] mx-auto px-3 sm:px-6 lg:px-8 xl:px-10 py-4 sm:py-6">
        {editingReportId && currentTab !== 'saved-audits' && (
          <div className="mb-4 bg-indigo-900 text-white rounded-2xl px-4 py-2.5 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 rounded bg-indigo-700 font-mono font-bold text-[10px] uppercase flex items-center gap-1.5">
                {editingReportId.startsWith('LIVE-') && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                )}
                <span>{editingReportId.startsWith('LIVE-') ? 'Live Auditor Stream' : 'Saved Report Mode'}</span>
              </span>
              <span className="font-bold">
                {factoryInfo.name || 'Factory Report'}
              </span>
              {currentReport?.auditorEmail && (
                <span className="text-indigo-200">
                  (Auditor: {currentReport.auditorEmail})
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {!editingReportId.startsWith('LIVE-') && (
                <button
                  type="button"
                  onClick={() => handleSaveReportDirect(activeReportData)}
                  className="px-3 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-extrabold cursor-pointer transition-colors"
                >
                  Save Changes to Cloud
                </button>
              )}
              <button
                type="button"
                onClick={handleExitSavedReportWorkspace}
                className="px-3 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white font-bold cursor-pointer transition-colors"
              >
                Return to My Workspace
              </button>
            </div>
          </div>
        )}

        {currentTab === 'pre-audit' && (
          <PreAuditForm
            factoryInfo={factoryInfo}
            onChange={handleLocalFactoryChange}
            onProceedToAudit={() => setCurrentTab('audit')}
            onOpenPreviewImage={(evidence) => setActivePreviewImage(evidence)}
            onOpenPhotoAction={handleOpenPhotoAction}
            onClearAllData={handleClearAllData}
            onStartNewAudit={handleStartNewAudit}
          />
        )}

        {currentTab === 'audit' && (
          <AuditSectionView
            sections={sections}
            onUpdateSections={handleLocalSectionsChange}
            onSubmitAndGenerateReport={handleSubmitAndGenerateReport}
            onSaveDraft={handleSaveDraft}
            onOpenPreviewImage={setActivePreviewImage}
            onOpenPhotoAction={handleOpenPhotoAction}
            onSyncCheckpoint={handleSyncCheckpoint}
            syncingCheckpointId={syncingCheckpointId}
            activeSectionId={activeSectionId}
            onSelectSection={setActiveSectionId}
          />
        )}

        {currentTab === 'report' && (
          <ReportView
            report={activeReportData}
            currentUser={currentUser}
            onEditSection={(sectionId) => {
              setActiveSectionId(sectionId);
              setCurrentTab('audit');
            }}
            onEditPreAudit={() => setCurrentTab('pre-audit')}
            onSaveReport={handleSaveReportDirect}
            onUpdateReportFields={handleUpdateReportFields}
            onAddFindingToReport={handleAddFindingToReport}
            onRemoveCheckpointFromReport={handleRemoveCheckpointFromReport}
            onOpenPreviewImage={setActivePreviewImage}
            onOpenShareModal={() => setIsShareModalOpen(true)}
            onOpenCap={() => setCurrentTab('cap')}
            onEmailReport={() => triggerOpenEmailModal(activeReportData, true)}
          />
        )}

        {currentTab === 'cap' && (
          <CapView
            report={activeReportData}
            currentUser={currentUser}
            onUpdateCapItems={handleUpdateCapItems}
            onBackToReport={() => setCurrentTab('report')}
            onOpenPreviewImage={setActivePreviewImage}
          />
        )}

        {currentTab === 'saved-audits' && (
          <SavedAuditsView
            audits={savedAudits}
            liveDrafts={
              isAuditorAdmin(currentUser.email)
                ? adminLiveDrafts
                : hasMeaningfulDraftContent({ factoryInfo, sections })
                  ? [
                      {
                        id: `own_live_${currentUser.email.toLowerCase()}`,
                        ownerEmail: currentUser.email.toLowerCase(),
                        factoryInfo,
                        sections,
                        updatedAt: lastLocalEditTsRef.current
                          ? new Date(lastLocalEditTsRef.current).toISOString()
                          : new Date().toISOString(),
                      },
                    ]
                  : []
            }
            onLoadAudit={handleLoadAudit}
            onEditAudit={handleEditAudit}
            onOpenCap={handleOpenCapForAudit}
            onInspectLiveDraft={handleInspectLiveDraft}
            onDeleteAudit={handleDeleteAudit}
            onStartNewAudit={handleStartNewAudit}
            currentUser={currentUser}
          />
        )}
      </main>

      {/* Image Preview Lightbox */}
      <ImagePreviewModal
        image={activePreviewImage}
        onClose={() => setActivePreviewImage(null)}
        onDelete={handleDeletePreviewImage}
        onMove={(img) =>
          handleOpenPhotoAction(img, {
            type: 'outlook',
            id: img.id,
            title: img.caption || 'Photo Evidence',
          })
        }
        onCopy={(img) =>
          handleOpenPhotoAction(img, {
            type: 'outlook',
            id: img.id,
            title: img.caption || 'Photo Evidence',
          })
        }
      />

      {/* Universal Photo Action Modal */}
      <PhotoActionModal
        isOpen={photoActionState.isOpen}
        evidence={photoActionState.evidence}
        sourceLocation={photoActionState.sourceLocation}
        sections={sections}
        onConfirmAction={handleExecutePhotoAction}
        onClose={() =>
          setPhotoActionState({
            isOpen: false,
            evidence: null,
            sourceLocation: null,
          })
        }
      />

      {/* Email PDF Dispatch Modal */}
      <EmailDispatchModal
        isOpen={emailModalState.isOpen}
        report={emailModalState.report}
        pdfBlob={emailModalState.pdfBlob}
        pdfFileName={emailModalState.pdfFileName}
        autoDownloaded={emailModalState.autoDownloaded}
        onClose={() =>
          setEmailModalState((prev) => ({
            ...prev,
            isOpen: false,
          }))
        }
      />

      {/* Share & Download PWA Modal */}
      <ShareAppModal
        isOpen={isShareModalOpen}
        onClose={() => setIsShareModalOpen(false)}
      />

      {/* Floating In-App Live Update Notification Toast */}
      <UpdateNotificationToast
        updateAvailable={updateAvailable}
        newVersion={newVersion}
        isUpdating={isUpdating}
        onApplyUpdate={applyUpdate}
        onDismiss={dismissUpdate}
      />
    </DeviceSimulatorWrapper>
  );
}
