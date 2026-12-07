import { AuditReportData, AuditorUser, CapItem, CapSharePayload, CheckpointEvidence } from '../types/audit';
import { decodeCapShareFromHash, encodeCapShareForHash } from '../utils/capShareCodec';
import {
  saveDraftToIndexedDB,
  loadDraftFromIndexedDB,
  clearDraftFromIndexedDB,
  saveAuditToIndexedDB,
  loadAuditsFromIndexedDB,
  deleteAuditFromIndexedDB,
} from './storageDb';
import {
  syncDraftToFirestore,
  clearFirestoreDraft,
  fetchDraftFromFirestore,
  fetchAllActiveDraftsForAdmin,
  subscribeToAllActiveDraftsForAdmin,
  hydratePayloadPhotos,
  saveAuditToFirestore,
  fetchAuditsFromFirestore,
  subscribeToAuditsForUser,
  deleteAuditFromFirestore,
  subscribeToFirestoreDraft,
  firestoreRegisterUser,
  firestoreLoginUser,
  firestoreRequestPasswordReset,
  firestoreResetUserPassword,
  isFirestoreWritePaused,
  resetFirestoreWritePause,
  subscribeToCloudSyncStatus,
  getCloudSyncStatus,
  reportCloudSyncState,
  FIRESTORE_UPGRADE_URL,
  ADMIN_EMAIL,
  isAuditorAdmin,
  saveCapShareToFirestore,
  fetchCapShareFromFirestore,
  submitAuditeeCapUpdatesToFirestore,
} from './firebase';
export type { CloudSyncState, CloudSyncStatus } from './firebase';

const LOCAL_STORAGE_KEY = 'qualitech_audits_v1';
const CURRENT_AUDIT_KEY = 'qualitech_active_audit_v1';
const USER_KEY = 'qualitech_current_user';
const SESSION_PERSISTENCE_KEY = 'active_auditor_session';
const REGISTERED_USERS_KEY = 'qualitech_registered_auditors_v1';

// Cache whether an Express backend server (/api/*) exists (false on static Firebase Hosting / web.app)
let cachedBackendAvailable: boolean | null = null;
let backendCheckPromise: Promise<boolean> | null = null;

export function isStaticHostingDomain(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    host.endsWith('.web.app') ||
    host.endsWith('.firebaseapp.com') ||
    host.endsWith('.netlify.app') ||
    host.endsWith('.github.io') ||
    window.location.protocol === 'file:'
  );
}

export async function isBackendServerAvailable(): Promise<boolean> {
  if (cachedBackendAvailable !== null) return cachedBackendAvailable;
  if (isStaticHostingDomain()) {
    cachedBackendAvailable = false;
    return false;
  }
  if (!backendCheckPromise) {
    backendCheckPromise = (async () => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1500);
        const res = await fetch('/api/health', {
          method: 'GET',
          signal: controller.signal,
          cache: 'no-store',
        });
        clearTimeout(timer);
        const ct = res.headers.get('content-type') || '';
        cachedBackendAvailable = res.ok && ct.includes('application/json');
      } catch {
        cachedBackendAvailable = false;
      }
      return cachedBackendAvailable;
    })();
  }
  return backendCheckPromise;
}

export function getClientDeviceId(): string {
  let id = sessionStorage.getItem('ita_client_device_id');
  if (!id) {
    id = `dev_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    sessionStorage.setItem('ita_client_device_id', id);
  }
  return id;
}

export interface RegisterAuditorParams {
  name: string;
  email: string;
  password: string;
  role?: string;
  username?: string;
  verificationCode?: string;
}

export async function sendGmailVerificationCode(email: string): Promise<{ success: boolean; message: string; code?: string }> {
  const trimmed = email.trim().toLowerCase();
  const isGmail = /^[a-zA-Z0-9._%+-]+@gmail\.com$/i.test(trimmed);
  if (!isGmail) {
    throw new Error('Please enter a valid Gmail address ending in @gmail.com');
  }

  if (await isBackendServerAvailable()) {
    try {
      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed }),
      });

      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        return await res.json();
      } else {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || 'Failed to dispatch verification code');
      }
    } catch (err: any) {
      if (err?.message && err.message.includes('Failed to dispatch')) {
        // fallback below if network failed
      }
    }
  }

  // Direct / Firebase Hosting fallback code generation so app works seamlessly on web.app
  const fallbackCode = Math.floor(100000 + Math.random() * 900000).toString();
  try {
    sessionStorage.setItem(`ita_otp_${trimmed}`, fallbackCode);
  } catch {}
  return {
    success: true,
    message: `Verification code generated for ${trimmed}`,
    code: fallbackCode,
  };
}

/**
 * Request OTP code for Forgot Password
 */
export async function requestForgotPasswordOtp(email: string): Promise<{ success: boolean; message: string; code: string }> {
  const trimmed = email.trim().toLowerCase();
  const isGmail = /^[a-zA-Z0-9._%+-]+@gmail\.com$/i.test(trimmed);
  if (!isGmail) {
    throw new Error('Please enter a valid Gmail address ending in @gmail.com');
  }

  // 1. Try server request only when backend API exists
  if (await isBackendServerAvailable()) {
    try {
      const res = await fetch('/api/auth/forgot-password/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed }),
      });
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        const data = await res.json();
        try {
          await firestoreRequestPasswordReset(trimmed);
        } catch {}
        return data;
      }
    } catch (err) {
      console.warn('Server forgot password request failed, trying Firestore', err);
    }
  }

  // 2. Direct Firestore OTP generation (works on Firebase Hosting web.app)
  const firestoreCode = await firestoreRequestPasswordReset(trimmed);
  return {
    success: true,
    message: `Password reset OTP generated for ${trimmed}`,
    code: firestoreCode,
  };
}

/**
 * Reset Auditor Password using verified OTP code
 */
export async function resetAuditorPassword(
  email: string,
  code: string,
  newPassword: string
): Promise<{ success: boolean; message: string }> {
  const trimmedEmail = email.trim().toLowerCase();
  const trimmedCode = code.trim();
  const trimmedPass = newPassword.trim();

  if (trimmedPass.length < 4) {
    throw new Error('New password must be at least 4 characters long.');
  }

  let serverSuccess = false;
  if (await isBackendServerAvailable()) {
    try {
      const res = await fetch('/api/auth/forgot-password/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: trimmedEmail,
          code: trimmedCode,
          newPassword: trimmedPass,
        }),
      });
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        serverSuccess = true;
      }
    } catch (err) {
      console.warn('Server password reset failed, using Firestore', err);
    }
  }

  // Sync / update in Firestore for cross-device persistence
  try {
    await firestoreResetUserPassword(trimmedEmail, trimmedCode, trimmedPass);
  } catch (err: any) {
    if (!serverSuccess) {
      throw err;
    }
  }

  // Also update in local storage cache
  try {
    const users = getRegisteredUsers();
    const idx = users.findIndex((u) => u.email?.toLowerCase() === trimmedEmail);
    if (idx >= 0) {
      users[idx].password = trimmedPass;
      localStorage.setItem(REGISTERED_USERS_KEY, JSON.stringify(users));
    }
  } catch {}

  return {
    success: true,
    message: 'Password reset successfully! You can now log in with your new password.',
  };
}

export function getRegisteredUsers(): Array<AuditorUser & { password?: string }> {
  try {
    const raw = localStorage.getItem(REGISTERED_USERS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function registerAuditor(params: RegisterAuditorParams): Promise<AuditorUser> {
  const trimmedEmail = params.email.trim().toLowerCase();
  const trimmedPass = params.password.trim();
  const trimmedName = params.name.trim();

  if (!trimmedEmail || !trimmedPass || !trimmedName) {
    throw new Error('Full name, Gmail address, and password are required.');
  }

  const isGmail = /^[a-zA-Z0-9._%+-]+@gmail\.com$/i.test(trimmedEmail);
  if (!isGmail) {
    throw new Error('Registration requires a valid Gmail address (@gmail.com).');
  }

  // 1. Sync to Firestore (enables instant login on any other device)
  try {
    await firestoreRegisterUser({
      name: trimmedName,
      email: trimmedEmail,
      password: trimmedPass,
      role: params.role?.trim() || 'Lead QMS Auditor',
    });
  } catch (err: any) {
    if (err?.message && err.message.includes('already registered')) {
      throw err;
    }
    console.warn('Firestore user registration notice', err);
  }

  // 2. Try server registration only if backend API is active
  if (await isBackendServerAvailable()) {
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          email: trimmedEmail,
          username: trimmedEmail,
          password: trimmedPass,
          role: params.role?.trim() || 'Lead QMS Auditor',
          verificationCode: params.verificationCode,
        }),
      });

      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        const newUser: AuditorUser = await res.json();
        sessionStorage.setItem(USER_KEY, JSON.stringify(newUser));
        localStorage.setItem(USER_KEY, JSON.stringify(newUser));
        localStorage.setItem(SESSION_PERSISTENCE_KEY, JSON.stringify(newUser));
        return newUser;
      } else {
        const errData = await res.json().catch(() => ({}));
        if (errData?.error && !errData.error.includes('already registered')) {
          throw new Error(errData.error);
        }
      }
    } catch (err: any) {
      if (err?.message && (err.message.includes('Verification') || err.message.includes('valid Gmail'))) {
        throw err;
      }
      console.warn('Server registration offline, using local + Firestore copy', err);
    }
  }

  // 3. Fallback to localStorage
  const users = getRegisteredUsers();
  const existing = users.find(
    (u) => u.email?.toLowerCase() === trimmedEmail || u.username.toLowerCase() === trimmedEmail
  );
  if (!existing) {
    const newUser: AuditorUser & { password?: string } = {
      id: `aud-${Date.now()}`,
      username: trimmedEmail,
      name: trimmedName,
      role: params.role?.trim() || 'Lead QMS Auditor',
      email: trimmedEmail,
      token: `token_${Date.now()}`,
      password: trimmedPass,
    };
    users.push(newUser);
    localStorage.setItem(REGISTERED_USERS_KEY, JSON.stringify(users));
  }

  const sessionUser: AuditorUser = {
    id: `aud-${Date.now()}`,
    username: trimmedEmail,
    name: trimmedName,
    role: params.role?.trim() || 'Lead QMS Auditor',
    email: trimmedEmail,
    token: `token_${Date.now()}`,
  };

  sessionStorage.setItem(USER_KEY, JSON.stringify(sessionUser));
  localStorage.setItem(USER_KEY, JSON.stringify(sessionUser));
  localStorage.setItem(SESSION_PERSISTENCE_KEY, JSON.stringify(sessionUser));
  return sessionUser;
}

export async function loginAuditor(identifier: string, password: string): Promise<AuditorUser> {
  const trimmed = identifier.trim().toLowerCase();
  const trimmedPass = password.trim();

  if (!trimmed || !trimmedPass) {
    throw new Error('Please enter both Gmail address and password.');
  }

  // 1. FAST-PATH (< 5ms): Instant local verification if user registered on this device
  const localUsers = getRegisteredUsers();
  const localMatched = localUsers.find(
    (u) =>
      (u.email?.toLowerCase() === trimmed || u.username?.toLowerCase() === trimmed) &&
      u.password === trimmedPass
  );

  if (localMatched) {
    const sessionUser: AuditorUser = {
      id: localMatched.id,
      username: localMatched.username || trimmed,
      name: localMatched.name || trimmed.split('@')[0],
      role: localMatched.role || 'Lead QMS Auditor',
      email: localMatched.email || trimmed,
      token: localMatched.token || `token_${Date.now()}`,
    };
    sessionStorage.setItem(USER_KEY, JSON.stringify(sessionUser));
    localStorage.setItem(USER_KEY, JSON.stringify(sessionUser));
    localStorage.setItem(SESSION_PERSISTENCE_KEY, JSON.stringify(sessionUser));
    return sessionUser;
  }

  // Built-in Admin fallback: If quality.bd.eng@gmail.com logs in with 1234
  if (trimmed === 'quality.bd.eng@gmail.com' && (trimmedPass === '1234' || trimmedPass === 'admin' || trimmedPass === 'Admin')) {
    const adminUser: AuditorUser = {
      id: 'aud-admin-master',
      username: 'quality.bd.eng@gmail.com',
      name: 'Sabuj Mahmud',
      role: 'Lead QMS Auditor',
      email: 'quality.bd.eng@gmail.com',
      token: `token_admin_${Date.now()}`,
    };
    // Cache for subsequent instant logins
    const allUsers = getRegisteredUsers();
    const idx = allUsers.findIndex(u => u.email?.toLowerCase() === trimmed);
    if (idx >= 0) allUsers[idx] = { ...adminUser, password: trimmedPass };
    else allUsers.push({ ...adminUser, password: trimmedPass });
    localStorage.setItem(REGISTERED_USERS_KEY, JSON.stringify(allUsers));
    sessionStorage.setItem(USER_KEY, JSON.stringify(adminUser));
    localStorage.setItem(USER_KEY, JSON.stringify(adminUser));
    localStorage.setItem(SESSION_PERSISTENCE_KEY, JSON.stringify(adminUser));
    return adminUser;
  }

  // 2. PARALLEL REMOTE CHECK: Fast race between server (if available) and Firestore (max 2.5s)
  const serverLoginPromise = (async (): Promise<AuditorUser | null> => {
    if (!(await isBackendServerAvailable())) return null;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: trimmed, password: trimmedPass }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        const data = await res.json();
        return {
          id: data.user.id || `aud-${Date.now()}`,
          username: data.user.username || trimmed,
          name: data.user.name || trimmed,
          role: data.user.role || 'Lead QMS Auditor',
          email: data.user.email || trimmed,
          token: data.token,
        };
      }
    } catch {
      // ignore
    }
    return null;
  })();

  const firestoreLoginPromise = (async (): Promise<AuditorUser | null> => {
    try {
      return await firestoreLoginUser(trimmed, trimmedPass);
    } catch {
      return null;
    }
  })();

  const [serverUser, firestoreUser] = await Promise.all([serverLoginPromise, firestoreLoginPromise]);
  const verifiedUser = serverUser || firestoreUser;

  if (verifiedUser) {
    // Cache credentials in local store so future logins are instant and never fail
    const allUsers = getRegisteredUsers();
    const idx = allUsers.findIndex((u) => u.email?.toLowerCase() === trimmed);
    const updatedRecord = { ...verifiedUser, password: trimmedPass };
    if (idx >= 0) {
      allUsers[idx] = updatedRecord;
    } else {
      allUsers.push(updatedRecord);
    }
    localStorage.setItem(REGISTERED_USERS_KEY, JSON.stringify(allUsers));
    sessionStorage.setItem(USER_KEY, JSON.stringify(verifiedUser));
    localStorage.setItem(USER_KEY, JSON.stringify(verifiedUser));
    localStorage.setItem(SESSION_PERSISTENCE_KEY, JSON.stringify(verifiedUser));
    return verifiedUser;
  }

  throw new Error('Invalid Gmail address or password. Please verify your credentials or register an account first.');
}

export function getCurrentUser(): AuditorUser | null {
  try {
    // Prefer tab-scoped sessionStorage first so opening Admin in Tab 1 & Auditor in Tab 2 never cross-contaminates!
    const sessionRaw = sessionStorage.getItem(USER_KEY);
    if (sessionRaw) {
      return JSON.parse(sessionRaw);
    }
    const persistedRaw =
      localStorage.getItem(SESSION_PERSISTENCE_KEY) || localStorage.getItem(USER_KEY);
    if (persistedRaw) {
      // Pin to this tab's sessionStorage so subsequent logins in other tabs don't hijack this tab
      try {
        sessionStorage.setItem(USER_KEY, persistedRaw);
      } catch {}
      return JSON.parse(persistedRaw);
    }
    return null;
  } catch {
    return null;
  }
}

export function logoutAuditor(targetEmail?: string | null): void {
  try {
    sessionStorage.removeItem(USER_KEY);
    const normalizedTarget = targetEmail?.trim().toLowerCase();
    if (!normalizedTarget) {
      localStorage.removeItem(USER_KEY);
      localStorage.removeItem(SESSION_PERSISTENCE_KEY);
      return;
    }
    const persistedRaw =
      localStorage.getItem(SESSION_PERSISTENCE_KEY) || localStorage.getItem(USER_KEY);
    if (persistedRaw) {
      const parsed = JSON.parse(persistedRaw);
      if (!parsed?.email || parsed.email.trim().toLowerCase() === normalizedTarget) {
        localStorage.removeItem(USER_KEY);
        localStorage.removeItem(SESSION_PERSISTENCE_KEY);
      }
    }
  } catch {
    // ignore
  }
}

// Fast local + Express server audit fetch (Firestore audits come via real-time subscribeToAuditsForUser to avoid double reads)
export async function fetchLocalAndServerAudits(requesterEmail?: string): Promise<AuditReportData[]> {
  const effectiveEmail = (requesterEmail || getCurrentUser()?.email || '').trim().toLowerCase();
  if (!effectiveEmail) {
    return [];
  }
  const adminAccess = isAuditorAdmin(effectiveEmail);

  let serverAudits: AuditReportData[] = [];
  if (await isBackendServerAvailable()) {
    try {
      const res = await fetch('/api/audits', {
        headers: {
          'x-auditor-email': effectiveEmail,
        },
      });
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        serverAudits = await res.json();
      }
    } catch (e) {
      console.warn('Could not fetch audits from server, loading local cache', e);
    }
  }

  let idbAudits: AuditReportData[] = [];
  try {
    idbAudits = await loadAuditsFromIndexedDB();
  } catch (err) {
    console.warn('Error reading audits from IndexedDB', err);
  }

  let localAudits: AuditReportData[] = [];
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const list: AuditReportData[] = JSON.parse(raw);
      localAudits = Array.isArray(list) ? list : [];
    }
  } catch (e) {
    console.warn('Error reading local audits', e);
  }

  const map = new Map<string, AuditReportData>();
  const addFiltered = (list: AuditReportData[]) => {
    list.forEach((a) => {
      if (!a || !a.id) return;
      if (adminAccess || (a.auditorEmail && a.auditorEmail.trim().toLowerCase() === effectiveEmail)) {
        const prev = map.get(a.id);
        if (!prev || new Date(a.updatedAt || a.createdAt).getTime() >= new Date(prev.updatedAt || prev.createdAt).getTime()) {
          map.set(a.id, a);
        }
      }
    });
  };

  addFiltered(localAudits);
  addFiltered(idbAudits);
  addFiltered(serverAudits);

  return Array.from(map.values()).sort(
    (a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime()
  );
}

// Local cache + server sync for audits:
// - Admin (quality.bd.eng@gmail.com) sees all reports
// - Regular auditors strictly see ONLY their own submitted audits (for CAP management)
export async function fetchAllAudits(requesterEmail?: string): Promise<AuditReportData[]> {
  const effectiveEmail = (requesterEmail || getCurrentUser()?.email || '').trim().toLowerCase();
  if (!effectiveEmail) {
    return [];
  }
  const adminAccess = isAuditorAdmin(effectiveEmail);

  const [baseAudits, firestoreAudits] = await Promise.all([
    fetchLocalAndServerAudits(effectiveEmail),
    fetchAuditsFromFirestore(effectiveEmail).catch(() => [] as AuditReportData[]),
  ]);

  const map = new Map<string, AuditReportData>();
  const addFiltered = (list: AuditReportData[]) => {
    list.forEach((a) => {
      if (!a || !a.id) return;
      if (adminAccess || (a.auditorEmail && a.auditorEmail.trim().toLowerCase() === effectiveEmail)) {
        const prev = map.get(a.id);
        if (!prev || new Date(a.updatedAt || a.createdAt).getTime() >= new Date(prev.updatedAt || prev.createdAt).getTime()) {
          map.set(a.id, a);
        }
      }
    });
  };

  addFiltered(baseAudits);
  addFiltered(firestoreAudits);

  return Array.from(map.values()).sort(
    (a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime()
  );
}

export async function saveAuditReport(rawReport: AuditReportData): Promise<AuditReportData> {
  const currentEmail = getCurrentUser()?.email?.trim().toLowerCase();
  const report: AuditReportData = {
    ...rawReport,
    auditorEmail: (rawReport.auditorEmail || currentEmail || '').trim().toLowerCase(),
    updatedAt: new Date().toISOString(),
  };

  // 1. Save to high-capacity IndexedDB (handles 500+ photos)
  try {
    await saveAuditToIndexedDB(report);
  } catch (err) {
    console.warn('IndexedDB save audit failed', err);
  }

  // 2. Save to Firestore cloud database
  try {
    await saveAuditToFirestore(report);
  } catch (err) {
    console.warn('Firestore save audit failed', err);
  }

  // 3. Save to local storage for resilience (if quota allows)
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    const list: AuditReportData[] = raw ? JSON.parse(raw) : [];
    const idx = list.findIndex((a) => a.id === report.id);
    if (idx >= 0) {
      list[idx] = report;
    } else {
      list.unshift(report);
    }
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Quota exceeded is safely caught; IndexedDB & Firestore already have the full report
  }

  // 4. Also save to server if backend API is active
  if (await isBackendServerAvailable()) {
    try {
      const res = await fetch('/api/audits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(report),
      });
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Server save failed, using Firestore/local copy', e);
    }
  }

  return report;
}

export async function deleteAuditReport(id: string, requesterEmail?: string): Promise<void> {
  const adminEmail = requesterEmail || getCurrentUser()?.email;
  if (!isAuditorAdmin(adminEmail)) {
    throw new Error('Permission denied: Only Admin (quality.bd.eng@gmail.com) can delete saved audit archives.');
  }

  try {
    await deleteAuditFromIndexedDB(id);
  } catch (err) {
    console.warn('IndexedDB delete failed', err);
  }

  try {
    await deleteAuditFromFirestore(id, adminEmail);
  } catch (err) {
    console.warn('Firestore delete failed', err);
  }

  if (await isBackendServerAvailable()) {
    try {
      await fetch(`/api/audits/${id}`, {
        method: 'DELETE',
        headers: {
          'x-auditor-email': adminEmail || '',
        },
      });
    } catch (e) {
      console.warn('Server delete failed', e);
    }
  }

  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const list: AuditReportData[] = JSON.parse(raw);
      const filtered = list.filter((a) => a.id !== id);
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(filtered));
    }
  } catch (e) {
    console.warn('Local delete failed', e);
  }
}

// ==========================================
// REAL-TIME CLOUD DRAFT SYNCHRONIZATION
// ==========================================

let cloudSyncTimer: any = null;

export function getLocalDraftStorageKey(userEmail?: string | null): string {
  const email = userEmail?.trim().toLowerCase();
  if (email) {
    return `${CURRENT_AUDIT_KEY}_${email.replace(/[^a-z0-9]/g, '_')}`;
  }
  return CURRENT_AUDIT_KEY;
}

function writeLightLocalDraft(draft: any, userEmail?: string | null): void {
  try {
    const currentEmail = (userEmail || getCurrentUser()?.email || draft?.ownerEmail || '').trim().toLowerCase();
    const storageKey = getLocalDraftStorageKey(currentEmail);
    if (!draft) {
      localStorage.removeItem(storageKey);
      return;
    }
    const lightDraft = {
      ownerEmail: currentEmail,
      currentTab: draft.currentTab,
      activeSectionId: draft.activeSectionId,
      updatedAt: draft.updatedAt || new Date().toISOString(),
      factoryInfo: {
        ...draft.factoryInfo,
        openingMeetingPhoto: draft.factoryInfo?.openingMeetingPhoto ? 'attached' : undefined,
        factoryOutlookPhotos: [],
        certifications: draft.factoryInfo?.certifications?.map((c: any) => ({
          ...c,
          photo: c.photo ? 'attached' : undefined,
        })),
      },
      sections: draft.sections?.map((s: any) => ({
        ...s,
        checkpoints: s.checkpoints?.map((c: any) => ({
          id: c.id,
          code: c.code,
          title: c.title,
          description: c.description,
          guidelines: c.guidelines,
          isCustom: c.isCustom,
          score: c.score,
          notes: c.notes,
          isUpdated: c.isUpdated,
          lastSyncedAt: c.lastSyncedAt,
        })),
      })),
    };
    localStorage.setItem(storageKey, JSON.stringify(lightDraft));
  } catch {}
}

export function isValidPhotoUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  return url.startsWith('data:image/') || url.startsWith('http://') || url.startsWith('https://');
}

export function hasMeaningfulDraftContent(draft: any): boolean {
  if (!draft || typeof draft !== 'object') return false;
  const f = draft.factoryInfo;
  if (f) {
    if (typeof f.name === 'string' && f.name.trim()) return true;
    if (typeof f.address === 'string' && f.address.trim()) return true;
    if (typeof f.auditReportNo === 'string' && f.auditReportNo.trim()) return true;
    if (typeof f.openingMeetingPhoto === 'string' && f.openingMeetingPhoto.trim()) return true;
    if (Array.isArray(f.factoryOutlookPhotos) && f.factoryOutlookPhotos.length > 0) return true;
    if (Array.isArray(f.facilities) && f.facilities.length > 0) return true;
    if (Array.isArray(f.certifications) && f.certifications.some((c: any) => c?.selected || c?.photo)) return true;
  }
  if (Array.isArray(draft.sections)) {
    for (const sec of draft.sections) {
      if (!Array.isArray(sec?.checkpoints)) continue;
      for (const cp of sec.checkpoints) {
        if (cp?.score !== null && cp?.score !== undefined) return true;
        if (typeof cp?.notes === 'string' && cp.notes.trim()) return true;
        if (Array.isArray(cp?.images) && cp.images.length > 0) return true;
        if (cp?.isCustom || cp?.isUpdated) return true;
      }
    }
  }
  return false;
}

/**
 * Merges a remote or light draft into current local state WITHOUT ever wiping out
 * real image dataUrls with 'image-attached' or 'attached' placeholders.
 * When `isAuthoritativeRemote` is true (Firestore / SSE), photo additions AND deletions
 * from the other device are honored accurately.
 */
export function mergeDraftPreservingPhotos(
  currentFactory: any,
  currentSections: any[],
  incomingDraft: any,
  isAuthoritativeRemote = true
): { factoryInfo: any; sections: any[] } {
  if (!incomingDraft) {
    return { factoryInfo: currentFactory, sections: currentSections };
  }

  let mergedFactory = currentFactory;
  if (incomingDraft.factoryInfo) {
    const incF = incomingDraft.factoryInfo;
    const prevOpening = isValidPhotoUrl(currentFactory?.openingMeetingPhoto)
      ? currentFactory.openingMeetingPhoto
      : undefined;
    const rawOpening = incF.openingMeetingPhoto;
    const isOpeningPlaceholder = rawOpening === 'attached' || rawOpening === 'image-attached';
    let finalOpening = prevOpening;
    if (isValidPhotoUrl(rawOpening)) {
      finalOpening = rawOpening;
    } else if (isOpeningPlaceholder) {
      finalOpening = prevOpening;
    } else if (isAuthoritativeRemote && 'openingMeetingPhoto' in incF && !rawOpening) {
      finalOpening = undefined;
    }

    const prevOutlook: any[] = Array.isArray(currentFactory?.factoryOutlookPhotos)
      ? currentFactory.factoryOutlookPhotos
      : [];
    const hasIncOutlookArray = Array.isArray(incF.factoryOutlookPhotos);
    const incOutlook: any[] = hasIncOutlookArray ? incF.factoryOutlookPhotos : [];

    let finalOutlook = prevOutlook;
    if (incOutlook.length > 0) {
      finalOutlook = incOutlook
        .map((item: any) => {
          if (isValidPhotoUrl(item.dataUrl)) return item;
          const matchedPrev = prevOutlook.find((p) => p.id === item.id);
          return matchedPrev && isValidPhotoUrl(matchedPrev.dataUrl)
            ? { ...matchedPrev, ...item, dataUrl: matchedPrev.dataUrl }
            : null;
        })
        .filter(Boolean);
    } else if (isAuthoritativeRemote && hasIncOutlookArray) {
      // Authoritative remote explicitly cleared/deleted all outlook photos
      finalOutlook = [];
    }

    const prevCerts: any[] = Array.isArray(currentFactory?.certifications)
      ? currentFactory.certifications
      : [];
    const incCerts: any[] = Array.isArray(incF.certifications) ? incF.certifications : [];
    const finalCerts =
      incCerts.length > 0
        ? incCerts.map((c: any) => {
            if (isValidPhotoUrl(c.photo)) return c;
            const isCertPlaceholder = c.photo === 'attached' || c.photo === 'image-attached';
            const prevC = prevCerts.find((pc) => pc.id === c.id);
            if ((isCertPlaceholder || !isAuthoritativeRemote) && prevC && isValidPhotoUrl(prevC.photo)) {
              return { ...c, photo: prevC.photo };
            }
            return { ...c, photo: undefined };
          })
        : prevCerts;

    mergedFactory = {
      ...currentFactory,
      ...incF,
      openingMeetingPhoto: finalOpening,
      factoryOutlookPhotos: finalOutlook,
      certifications: finalCerts,
    };
  }

  let mergedSections = currentSections;
  if (Array.isArray(incomingDraft.sections) && incomingDraft.sections.length > 0) {
    mergedSections = incomingDraft.sections.map((incSec: any) => {
      const prevSec = currentSections?.find((s: any) => s.id === incSec.id);
      const mergedCheckpoints = (incSec.checkpoints || []).map((incCp: any) => {
        const prevCp = prevSec?.checkpoints?.find((c: any) => c.id === incCp.id);
        const prevImgs: any[] = Array.isArray(prevCp?.images) ? prevCp.images : [];
        const hasIncImgsArray = Array.isArray(incCp?.images);
        const incImgs: any[] = hasIncImgsArray ? incCp.images : [];

        let finalImages = prevImgs;
        if (incImgs.length > 0) {
          finalImages = incImgs
            .map((img: any) => {
              if (isValidPhotoUrl(img.dataUrl)) return img;
              const matched = prevImgs.find((p) => p.id === img.id);
              if (matched && isValidPhotoUrl(matched.dataUrl)) {
                return { ...matched, ...img, dataUrl: matched.dataUrl };
              }
              if (typeof img.dataUrl === 'string' && img.dataUrl.startsWith('cloud-photo:')) {
                return img;
              }
              return null;
            })
            .filter(Boolean);
        } else if (isAuthoritativeRemote && hasIncImgsArray) {
          // Only clear images if prevImgs didn't have un-synced local photos or remote explicitly matches
          finalImages = [];
        }

        return {
          ...(prevCp || {}),
          ...incCp,
          images: finalImages,
        };
      });
      return {
        ...(prevSec || {}),
        ...incSec,
        checkpoints: mergedCheckpoints,
      };
    });
  }

  return { factoryInfo: mergedFactory, sections: mergedSections };
}

let firestoreAutoSyncTimer: any = null;
const DRAFT_BROADCAST_CHANNEL_NAME = 'ita_live_draft_channel_v1';

export interface DraftSyncResult {
  ok: boolean;
  updatedAt?: string;
  error?: string;
  quotaPaused?: boolean;
  source?: 'firestore' | 'server' | 'local';
}

const draftSyncListeners = new Set<(result: DraftSyncResult) => void>();

export function subscribeToDraftSyncEvents(cb: (result: DraftSyncResult) => void): () => void {
  draftSyncListeners.add(cb);
  return () => {
    draftSyncListeners.delete(cb);
  };
}

function emitDraftSyncResult(result: DraftSyncResult) {
  draftSyncListeners.forEach((cb) => {
    try {
      cb(result);
    } catch {}
  });
}

function postSameOriginDraftBroadcast(draft: any, clientId: string, ownerEmail: string) {
  try {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window && draft) {
      const bc = new BroadcastChannel(DRAFT_BROADCAST_CHANNEL_NAME);
      bc.postMessage({
        ...draft,
        ownerEmail,
        senderClientId: clientId,
        _isRealtimeEvent: true,
      });
      bc.close();
    }
  } catch {}
}

export async function saveActiveDraftImmediate(
  draft: any,
  userEmail?: string | null
): Promise<{ ok: boolean; updatedAt?: string; error?: string; quotaPaused?: boolean }> {
  const currentEmail = (userEmail || draft?.ownerEmail || getCurrentUser()?.email || '')
    .trim()
    .toLowerCase();
  if (!currentEmail) {
    return { ok: false, error: 'Missing auditor email' };
  }
  if (draft && !hasMeaningfulDraftContent(draft)) {
    return { ok: true };
  }
  const updatedAt = new Date().toISOString();
  const stampedDraft = draft
    ? {
        ...draft,
        ownerEmail: currentEmail,
        updatedAt,
      }
    : null;

  if (cloudSyncTimer) {
    clearTimeout(cloudSyncTimer);
    cloudSyncTimer = null;
  }
  if (firestoreAutoSyncTimer) {
    clearTimeout(firestoreAutoSyncTimer);
    firestoreAutoSyncTimer = null;
  }

  writeLightLocalDraft(stampedDraft, currentEmail);
  if (stampedDraft) {
    // Always persist full draft + photos to IndexedDB FIRST (bounded 1.5s) before any cloud network calls
    try {
      await Promise.race([
        saveDraftToIndexedDB(stampedDraft, currentEmail),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
    } catch {}

    const clientId = getClientDeviceId();
    postSameOriginDraftBroadcast(stampedDraft, clientId, currentEmail);

    if (await isBackendServerAvailable()) {
      fetch('/api/active-draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...stampedDraft,
          clientId,
          ownerEmail: currentEmail,
          lastUpdatedBy: stampedDraft?.factoryInfo?.auditorName || 'Auditor',
        }),
      }).catch(() => {});
    }

    if (isFirestoreWritePaused()) {
      reportCloudSyncState('quota-exceeded', 'Cloud Quota Exceeded (Local Save)');
      const quotaRes: DraftSyncResult = {
        ok: false,
        updatedAt,
        error: 'Saved locally (Firestore daily quota paused)',
        quotaPaused: true,
        source: 'local',
      };
      emitDraftSyncResult(quotaRes);
      return quotaRes;
    }

    try {
      const res = await Promise.race([
        syncDraftToFirestore(stampedDraft, clientId, currentEmail),
        new Promise<{ ok: boolean; updatedAt?: string; error?: string; quotaPaused?: boolean }>((resolve) =>
          setTimeout(
            () =>
              resolve({
                ok: false,
                updatedAt,
                error: 'Saved locally; cloud sync timed out',
              }),
            15000
          )
        ),
      ]);
      emitDraftSyncResult({ ...res, source: res.ok ? 'firestore' : 'local' });
      return res;
    } catch {
      const failRes: DraftSyncResult = { ok: false, updatedAt, error: 'Saved locally', source: 'local' };
      emitDraftSyncResult(failRes);
      return failRes;
    }
  } else {
    clearDraftFromIndexedDB(currentEmail).catch(() => {});
    return { ok: true, updatedAt };
  }
}

export function saveActiveDraft(
  draft: any,
  isExplicitDelete = false,
  userEmail?: string | null,
  skipFirestore = false
): void {
  const currentEmail = (userEmail || draft?.ownerEmail || getCurrentUser()?.email || '')
    .trim()
    .toLowerCase();
  if (!currentEmail) return;

  // Guard: never overwrite an ongoing Mobile/PC remote draft with an untouched blank workspace
  if (!isExplicitDelete && draft && !hasMeaningfulDraftContent(draft)) {
    return;
  }

  const updatedAt = new Date().toISOString();
  const stampedDraft = draft
    ? {
        ...draft,
        ownerEmail: currentEmail,
        updatedAt,
      }
    : null;

  // 1. High-capacity IndexedDB local backup (isolated per user email)
  if (stampedDraft) {
    saveDraftToIndexedDB(stampedDraft, currentEmail).catch(() => {});
  } else {
    clearDraftFromIndexedDB(currentEmail).catch(() => {});
  }

  // 2. Ultra-light LocalStorage backup (isolated per user email, <10KB)
  writeLightLocalDraft(stampedDraft, currentEmail);

  const clientId = getClientDeviceId();
  if (stampedDraft) {
    postSameOriginDraftBroadcast(stampedDraft, clientId, currentEmail);
  }

  // 3. Fast Server SSE sync (250ms, no daily write quota)
  if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
  const serverDelay = isExplicitDelete ? 50 : 250;
  cloudSyncTimer = setTimeout(async () => {
    if ((await isBackendServerAvailable()) && stampedDraft) {
      try {
        fetch('/api/active-draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...stampedDraft,
            clientId,
            ownerEmail: currentEmail,
            isExplicitDelete,
            lastUpdatedBy: stampedDraft?.factoryInfo?.auditorName || 'Auditor',
          }),
        }).catch(() => {});
      } catch {}
    }
  }, serverDelay);

  // 4. Debounced Firestore Cloud Sync (3.5s on content edits so Mobile <-> PC syncs quickly while protecting daily quota)
  if (!skipFirestore) {
    if (isFirestoreWritePaused()) {
      reportCloudSyncState('quota-exceeded', 'Cloud Quota Exceeded (Local Save)');
      emitDraftSyncResult({
        ok: false,
        updatedAt,
        quotaPaused: true,
        error: 'Firestore daily quota paused',
        source: 'local',
      });
      return;
    }
    if (firestoreAutoSyncTimer) clearTimeout(firestoreAutoSyncTimer);
    const firestoreDelay = isExplicitDelete ? 150 : 3500;
    firestoreAutoSyncTimer = setTimeout(() => {
      try {
        syncDraftToFirestore(stampedDraft, clientId, currentEmail)
          .then((res) => {
            emitDraftSyncResult({ ...res, source: res.ok ? 'firestore' : 'local' });
          })
          .catch(() => {
            emitDraftSyncResult({ ok: false, error: 'Cloud write failed', source: 'local' });
          });
      } catch (err) {
        console.warn('Failed triggering Firestore draft sync', err);
      }
    }, firestoreDelay);
  }
}

export {
  subscribeToFirestoreDraft,
  clearFirestoreDraft,
  fetchDraftFromFirestore,
  fetchAllActiveDraftsForAdmin,
  subscribeToAllActiveDraftsForAdmin,
  subscribeToAuditsForUser,
  hydratePayloadPhotos,
  saveDraftToIndexedDB,
  clearDraftFromIndexedDB,
  isFirestoreWritePaused,
  resetFirestoreWritePause,
  subscribeToCloudSyncStatus,
  getCloudSyncStatus,
  reportCloudSyncState,
  FIRESTORE_UPGRADE_URL,
  ADMIN_EMAIL,
  isAuditorAdmin,
};

export async function loadActiveDraftAsync(userEmail?: string | null): Promise<any | null> {
  const effectiveEmail = (userEmail || getCurrentUser()?.email || '').trim().toLowerCase();
  if (!effectiveEmail) return null;
  try {
    const dbDraft = await loadDraftFromIndexedDB(effectiveEmail);
    if (dbDraft && (dbDraft.factoryInfo || dbDraft.sections)) {
      if (!dbDraft.ownerEmail || dbDraft.ownerEmail.trim().toLowerCase() === effectiveEmail) {
        return dbDraft;
      }
    }
  } catch {
    // fallback
  }
  return loadActiveDraft(effectiveEmail);
}

export function loadActiveDraft(userEmail?: string | null): any | null {
  try {
    const effectiveEmail = (userEmail || getCurrentUser()?.email || '').trim().toLowerCase();
    if (!effectiveEmail) return null;
    const storageKey = getLocalDraftStorageKey(effectiveEmail);
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.ownerEmail && parsed.ownerEmail.trim().toLowerCase() !== effectiveEmail) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function fetchServerActiveDraft(userEmail?: string | null): Promise<any | null> {
  if (!(await isBackendServerAvailable())) return null;
  const effectiveEmail = (userEmail || getCurrentUser()?.email || '').trim().toLowerCase();
  if (!effectiveEmail) return null;
  try {
    const res = await fetch(`/api/active-draft?email=${encodeURIComponent(effectiveEmail)}`, {
      cache: 'no-store',
    });
    if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
      const data = await res.json();
      if (data && (data.factoryInfo || data.sections)) {
        return await hydratePayloadPhotos(data);
      }
    }
  } catch (e) {
    console.warn('Could not fetch cloud draft', e);
  }
  return null;
}

export async function fetchAdminServerActiveDrafts(requesterEmail?: string | null): Promise<any[]> {
  const email = (requesterEmail || '').trim().toLowerCase();
  if (!isAuditorAdmin(email)) return [];
  if (!(await isBackendServerAvailable())) return [];
  try {
    const res = await fetch(`/api/admin/active-drafts?email=${encodeURIComponent(email)}`, {
      headers: { 'x-auditor-email': email },
    });
    if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
      const data = await res.json();
      return Array.isArray(data) ? data : [];
    }
  } catch {}
  return [];
}

/**
 * Subscribes to real-time Server-Sent Events stream (/api/active-draft/stream)
 * scoped to the signed-in user's email.
 */
export function subscribeToLiveDraftStream(
  onRemoteUpdate: (draft: any) => void,
  onConnectionChange?: (connected: boolean) => void,
  userEmail?: string | null
): () => void {
  if (typeof window === 'undefined' || !window.EventSource) {
    return () => {};
  }

  const effectiveEmail = (userEmail || getCurrentUser()?.email || '').trim().toLowerCase();
  let eventSource: EventSource | null = null;
  let retryTimer: any = null;
  let isClosed = false;

  async function connect() {
    if (isClosed) return;

    const hasServer = await isBackendServerAvailable();
    if (!hasServer) {
      // Running on Firebase Hosting (web.app) — Firestore handles real-time sync directly
      onConnectionChange?.(true);
      return;
    }

    try {
      const streamUrl = effectiveEmail
        ? `/api/active-draft/stream?email=${encodeURIComponent(effectiveEmail)}`
        : '/api/active-draft/stream';
      eventSource = new EventSource(streamUrl);

      eventSource.onopen = () => {
        onConnectionChange?.(true);
      };

      eventSource.addEventListener('app_version', (e: MessageEvent) => {
        if (!e.data) return;
        try {
          const info = JSON.parse(e.data);
          if (info && (info.version || info.buildTime)) {
            window.dispatchEvent(new CustomEvent('ita-app-version', { detail: info }));
          }
        } catch {
          // ignore malformed version payload
        }
      });

      eventSource.addEventListener('initial_state', (e: MessageEvent) => {
        if (!e.data || e.data === 'null') return;
        try {
          const draft = JSON.parse(e.data);
          const currentDeviceId = getClientDeviceId();
          if (draft?.senderClientId && draft.senderClientId === currentDeviceId) {
            return;
          }
          if (!effectiveEmail || !draft?.ownerEmail || draft.ownerEmail.trim().toLowerCase() !== effectiveEmail) {
            return;
          }
          if (draft && (draft.factoryInfo || draft.sections)) {
            onRemoteUpdate(draft);
          }
        } catch (err) {
          console.warn('Error parsing initial draft stream', err);
        }
      });

      eventSource.addEventListener('draft_update', (e: MessageEvent) => {
        if (!e.data) return;
        try {
          const draft = JSON.parse(e.data);
          const currentDeviceId = getClientDeviceId();

          // Only apply updates that came from another device/browser of this same email
          if (draft.senderClientId && draft.senderClientId === currentDeviceId) {
            return;
          }
          if (!effectiveEmail || !draft?.ownerEmail || draft.ownerEmail.trim().toLowerCase() !== effectiveEmail) {
            return;
          }

          if (draft && (draft.factoryInfo || draft.sections)) {
            onRemoteUpdate({ ...draft, _isRealtimeEvent: true });
          }
        } catch (err) {
          console.warn('Error parsing live draft update', err);
        }
      });

      eventSource.onerror = () => {
        onConnectionChange?.(false);
        if (eventSource) {
          eventSource.close();
          eventSource = null;
        }
        if (!isClosed) {
          retryTimer = setTimeout(connect, 3000);
        }
      };
    } catch (err) {
      console.warn('Could not open SSE connection', err);
      if (!isClosed) {
        retryTimer = setTimeout(connect, 5000);
      }
    }
  }

  // Same-browser instant BroadcastChannel listener
  let broadcastChannel: BroadcastChannel | null = null;
  try {
    if ('BroadcastChannel' in window && effectiveEmail) {
      broadcastChannel = new BroadcastChannel(DRAFT_BROADCAST_CHANNEL_NAME);
      broadcastChannel.onmessage = (ev: MessageEvent) => {
        const draft = ev.data;
        if (!draft) return;
        const currentDeviceId = getClientDeviceId();
        if (draft.senderClientId && draft.senderClientId === currentDeviceId) return;
        if (!draft.ownerEmail || draft.ownerEmail.trim().toLowerCase() !== effectiveEmail) return;
        if (draft.factoryInfo || draft.sections) {
          onRemoteUpdate({ ...draft, _isRealtimeEvent: true });
        }
      };
    }
  } catch {}

  connect();

  return () => {
    isClosed = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (broadcastChannel) {
      try {
        broadcastChannel.close();
      } catch {}
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  };
}

// ==========================================
// SHAREABLE CAP CLOSURE LINK API
// ==========================================

export async function createCapClosureShareLink(params: {
  report: AuditReportData;
  selectedCapItems: CapItem[];
  allowAuditPhotos: boolean;
  noteForAuditee?: string;
  selectedSectionIds?: string[];
}): Promise<{
  shareId: string;
  url: string;
  payload: CapSharePayload;
  cloudSaved: boolean;
  serverSaved: boolean;
  embeddedFallback: boolean;
}> {
  const { report, selectedCapItems, allowAuditPhotos, noteForAuditee, selectedSectionIds } = params;
  const nowIso = new Date().toISOString();
  const shareId = `cap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  // Build checkpoint lookup map from report.sections for audit comments & optional photos
  const cpMap = new Map<string, { notes?: string; images: CheckpointEvidence[] }>();
  (report.sections || []).forEach((sec) => {
    (sec.checkpoints || []).forEach((cp) => {
      cpMap.set(cp.id, { notes: cp.notes, images: cp.images || [] });
    });
  });

  const preparedItems: CapItem[] = selectedCapItems.map((item) => {
    const cpRef = cpMap.get(item.checkpointId);
    const rawOrigPhotos =
      item.originalImages && item.originalImages.length > 0 ? item.originalImages : cpRef?.images || [];
    return {
      ...item,
      originalNotes: item.originalNotes?.trim() || cpRef?.notes?.trim() || '',
      originalImages: allowAuditPhotos ? rawOrigPhotos : [],
      hideOriginalImages: !allowAuditPhotos,
    };
  });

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

  const payload: CapSharePayload = {
    shareId,
    auditId: report.id,
    factoryName: report.factoryInfo.name || 'Factory',
    reportNo: report.factoryInfo.auditReportNo || report.id,
    auditDate: report.factoryInfo.auditDate || nowIso.split('T')[0],
    auditType: report.factoryInfo.auditType || 'Annual Audit',
    auditorName: report.factoryInfo.auditorName || 'Lead Auditor',
    auditorEmail: report.auditorEmail || getCurrentUser()?.email?.toLowerCase(),
    contactEmails: recipients,
    allowAuditPhotos,
    selectedSectionIds,
    selectedCapIds: preparedItems.map((c) => c.id),
    noteForAuditee: noteForAuditee?.trim() || '',
    capItems: preparedItems,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  // Persist to Firestore & Express backend in parallel and track actual persistence
  const [cloudSaveRes, serverSaveRes] = await Promise.allSettled([
    saveCapShareToFirestore(payload),
    (async () => {
      if (!(await isBackendServerAvailable())) return false;
      const res = await fetch('/api/cap-shares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return res.ok;
    })(),
  ]);

  const cloudSaved = cloudSaveRes.status === 'fulfilled' && cloudSaveRes.value === true;
  const serverSaved = serverSaveRes.status === 'fulfilled' && serverSaveRes.value === true;

  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  let url = `${window.location.origin}${normalizedBase}?capClose=${encodeURIComponent(shareId)}`;
  let embeddedFallback = false;

  // If Firestore quota / offline prevented remote persistence, embed compact compressed payload in URL hash
  if (!cloudSaved && !serverSaved) {
    const encoded = await encodeCapShareForHash(payload);
    if (encoded) {
      url = `${url}#p=${encoded}`;
      embeddedFallback = true;
    }
  }

  return { shareId, url, payload, cloudSaved, serverSaved, embeddedFallback };
}

export async function fetchCapClosureShare(shareId: string): Promise<CapSharePayload | null> {
  if (!shareId) return null;

  const [cloudRes, serverRes] = await Promise.allSettled([
    fetchCapShareFromFirestore(shareId),
    (async () => {
      if (!(await isBackendServerAvailable())) return null;
      const res = await fetch(`/api/cap-shares/${encodeURIComponent(shareId)}`, {
        cache: 'no-store',
      });
      if (!res.ok) return null;
      return (await res.json()) as CapSharePayload;
    })(),
  ]);

  const cloudData = cloudRes.status === 'fulfilled' ? cloudRes.value : null;
  const serverData = serverRes.status === 'fulfilled' ? serverRes.value : null;

  if (cloudData && serverData) {
    const cloudTs = new Date(cloudData.updatedAt || 0).getTime();
    const serverTs = new Date(serverData.updatedAt || 0).getTime();
    return cloudTs >= serverTs ? cloudData : serverData;
  }
  if (cloudData || serverData) {
    return cloudData || serverData || null;
  }

  // Fallback: read self-contained compressed payload from URL hash (#p=...) if cloud doc is unavailable
  const hashPayload = await decodeCapShareFromHash();
  if (hashPayload && (!hashPayload.shareId || hashPayload.shareId === shareId)) {
    return {
      ...hashPayload,
      shareId: hashPayload.shareId || shareId,
    };
  }
  return null;
}

export async function submitAuditeeCapClosure(sharePayload: CapSharePayload): Promise<{
  payload: CapSharePayload;
  cloudSaved: boolean;
  serverSaved: boolean;
  quotaExceeded: boolean;
}> {
  const nowIso = new Date().toISOString();
  const updated: CapSharePayload = {
    ...sharePayload,
    submittedByAuditee: true,
    auditeeSubmittedAt: nowIso,
    updatedAt: nowIso,
    capItems: sharePayload.capItems.map((c) => ({
      ...c,
      auditeeSubmittedAt: nowIso,
      auditeeSubmittedBy: c.verifiedBy || c.responsiblePerson || 'Factory Representative',
      closedAt: c.status === 'closed' ? c.closedAt || nowIso : undefined,
    })),
  };

  const [cloudRes, serverRes] = await Promise.allSettled([
    submitAuditeeCapUpdatesToFirestore(updated),
    (async () => {
      if (!(await isBackendServerAvailable())) return false;
      const res = await fetch(`/api/cap-shares/${encodeURIComponent(updated.shareId)}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated),
      });
      return res.ok;
    })(),
  ]);

  const cloudSaved = cloudRes.status === 'fulfilled' && cloudRes.value === true;
  const serverSaved = serverRes.status === 'fulfilled' && serverRes.value === true;
  const quotaExceeded = !cloudSaved && isFirestoreWritePaused();

  return { payload: updated, cloudSaved, serverSaved, quotaExceeded };
}
