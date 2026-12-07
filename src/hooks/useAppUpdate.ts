import { useState, useEffect, useCallback, useRef } from 'react';
import { isStaticHostingDomain } from '../services/api';

export interface UpdateInfo {
  version: string;
  buildTime: number;
  buildDate?: string;
  appName?: string;
}

// Built-in bundle baseline version & timestamp
const CURRENT_APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '2.17.0';
const CURRENT_APP_BUILD_TIME =
  typeof __APP_BUILD_TIME__ !== 'undefined' ? Number(__APP_BUILD_TIME__) : 1793784180000;

const UPDATE_BROADCAST_CHANNEL = 'ita_app_update_channel_v1';

/**
 * Compares two semantic version strings (e.g. "2.15.0" vs "2.14.0").
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
function compareSemver(a?: string | null, b?: string | null): number {
  if (!a || !b) return 0;
  const pa = String(a)
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((part) => {
      const n = parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
  const pb = String(b)
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((part) => {
      const n = parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });

  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function useAppUpdate(onBeforeReload?: () => Promise<void> | void) {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [newVersion, setNewVersion] = useState<string>('Latest');
  const [detectedSig, setDetectedSig] = useState<string>('');
  const [dismissedSig, setDismissedSig] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);

  const checkInProgressRef = useRef(false);
  const onBeforeReloadRef = useRef(onBeforeReload);
  onBeforeReloadRef.current = onBeforeReload;

  // Store the version recorded when the app initially mounted
  const initialSessionVersionRef = useRef<string>(CURRENT_APP_VERSION);
  const initialSessionBuildTimeRef = useRef<number>(CURRENT_APP_BUILD_TIME);
  const latestDetectedVersionRef = useRef<string>(CURRENT_APP_VERSION);
  const latestDetectedBuildTimeRef = useRef<number>(CURRENT_APP_BUILD_TIME);
  const broadcastChannelRef = useRef<BroadcastChannel | null>(null);

  const evaluateVersionPayload = useCallback(
    (data: Partial<UpdateInfo> | null | undefined, fromBroadcast = false): boolean => {
      if (!data || (!data.version && !data.buildTime)) return false;

      const candidateVersion = data.version ? String(data.version).trim() : '';
      const candidateBuildTime =
        typeof data.buildTime === 'number' && Number.isFinite(data.buildTime) ? data.buildTime : 0;

      const semverVsInitial = candidateVersion
        ? compareSemver(candidateVersion, initialSessionVersionRef.current)
        : 0;

      const isVersionNewer = semverVsInitial > 0;
      const isSameVersionNewerBuild =
        semverVsInitial === 0 &&
        candidateBuildTime > 0 &&
        candidateBuildTime > initialSessionBuildTimeRef.current + 5000;

      if (!isVersionNewer && !isSameVersionNewerBuild) {
        return false;
      }

      // Only advance if this payload is at least as new as the newest already detected
      const semverVsLatest = candidateVersion
        ? compareSemver(candidateVersion, latestDetectedVersionRef.current)
        : 0;
      if (semverVsLatest < 0) {
        return true;
      }
      if (semverVsLatest === 0 && candidateBuildTime > 0 && candidateBuildTime < latestDetectedBuildTimeRef.current) {
        return true;
      }

      const resolvedVersion = candidateVersion || 'Latest';
      const sig = `${resolvedVersion}:${candidateBuildTime || 0}`;

      latestDetectedVersionRef.current = resolvedVersion;
      if (candidateBuildTime > 0) {
        latestDetectedBuildTimeRef.current = candidateBuildTime;
      }

      setNewVersion(resolvedVersion);
      setDetectedSig(sig);
      setUpdateAvailable(true);

      if (!fromBroadcast && broadcastChannelRef.current) {
        try {
          broadcastChannelRef.current.postMessage({
            type: 'UPDATE_DETECTED',
            info: { version: resolvedVersion, buildTime: candidateBuildTime },
          });
        } catch {
          // ignore
        }
      }

      return true;
    },
    []
  );

  const checkForUpdate = useCallback(async (): Promise<boolean> => {
    if (checkInProgressRef.current) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    checkInProgressRef.current = true;

    try {
      const ts = Date.now();
      const fetchOpts: RequestInit = {
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          Pragma: 'no-cache',
        },
      };

      const urlsToCheck = [`${import.meta.env.BASE_URL}version.json?_t=${ts}`];
      if (!isStaticHostingDomain()) {
        urlsToCheck.push(`/api/version?_t=${ts}`);
      }

      const results = await Promise.allSettled(
        urlsToCheck.map(async (url) => {
          const res = await fetch(url, fetchOpts);
          if (!res.ok) return null;
          const ct = res.headers.get('content-type') || '';
          if (!ct.includes('application/json')) return null;
          return (await res.json()) as Partial<UpdateInfo>;
        })
      );

      let foundUpdate = false;
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value) {
          if (evaluateVersionPayload(r.value)) {
            foundUpdate = true;
          }
        }
      }

      // Also ask the Service Worker to check for an updated sw.js in the background
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => {
            regs.forEach((reg) => {
              reg.update().catch(() => {});
            });
          })
          .catch(() => {});
      }

      return foundUpdate;
    } catch {
      // Offline / network fallback
      return false;
    } finally {
      checkInProgressRef.current = false;
    }
  }, [evaluateVersionPayload]);

  // Apply update immediately: flush active draft & photos first, clear outdated SW caches (never IndexedDB/localStorage), then reload
  const applyUpdate = useCallback(async () => {
    try {
      setIsUpdating(true);

      // 0. Guarantee active draft + all photos are safely flushed to IndexedDB / Cloud before reload
      if (onBeforeReloadRef.current) {
        try {
          await Promise.race([
            Promise.resolve(onBeforeReloadRef.current()),
            new Promise((resolve) => setTimeout(resolve, 2500)),
          ]);
        } catch {
          // continue reload
        }
      }

      // 1. Activate waiting Service Workers and pull latest sw.js
      if ('serviceWorker' in navigator) {
        try {
          const regs = await navigator.serviceWorker.getRegistrations();
          for (const reg of regs) {
            if (reg.waiting) {
              reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            }
            await reg.update();
          }
        } catch {
          // ignore
        }
      }

      // 2. Clear only non-precache runtime caches (never delete active workbox-precache while SW is controlling,
      // which would cause NavigationRoute /index.html lookups to fail with ERR_FAILED; Workbox cleans old precaches automatically)
      if ('caches' in window) {
        try {
          const keys = await caches.keys();
          await Promise.all(
            keys
              .filter((k) => !k.includes('workbox-precache'))
              .map((k) => caches.delete(k))
          );
        } catch {
          // ignore
        }
      }

      // 3. Reload page cleanly
      window.location.reload();
    } catch {
      window.location.reload();
    }
  }, []);

  const dismissUpdate = useCallback(() => {
    setDismissedSig(detectedSig || newVersion);
  }, [detectedSig, newVersion]);

  useEffect(() => {
    // 1. Cross-tab BroadcastChannel so one tab detecting an update alerts all open tabs
    let bc: BroadcastChannel | null = null;
    try {
      if ('BroadcastChannel' in window) {
        bc = new BroadcastChannel(UPDATE_BROADCAST_CHANNEL);
        broadcastChannelRef.current = bc;
        bc.onmessage = (ev: MessageEvent) => {
          if (ev.data?.type === 'UPDATE_DETECTED' && ev.data?.info) {
            evaluateVersionPayload(ev.data.info, true);
          }
        };
      }
    } catch {
      // ignore
    }

    // 2. Real-time SSE push listener from server (/api/active-draft/stream -> ita-app-version)
    const handleSseVersionEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<Partial<UpdateInfo>>)?.detail;
      if (detail) {
        evaluateVersionPayload(detail);
      }
    };
    window.addEventListener('ita-app-version', handleSseVersionEvent);

    // 3. Service Worker lifecycle listeners (updatefound & controllerchange)
    let isMounted = true;
    let removeSwControllerListener: (() => void) | null = null;
    let removeSwUpdateFoundListener: (() => void) | null = null;

    if ('serviceWorker' in navigator) {
      const hadController = Boolean(navigator.serviceWorker.controller);

      const handleControllerChange = () => {
        if (!hadController) return;
        setUpdateAvailable(true);
        setDetectedSig((prev) => prev || `sw_${Date.now()}`);
        checkForUpdate();
      };

      navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
      removeSwControllerListener = () => {
        navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      };

      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (!reg || !isMounted) return;
          if (reg.waiting && navigator.serviceWorker.controller) {
            setUpdateAvailable(true);
            setDetectedSig((prev) => prev || `sw_waiting_${Date.now()}`);
            checkForUpdate();
          }
          const handleUpdateFound = () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                setUpdateAvailable(true);
                setDetectedSig((prev) => prev || `sw_installed_${Date.now()}`);
                checkForUpdate();
              }
            });
          };
          reg.addEventListener('updatefound', handleUpdateFound);
          removeSwUpdateFoundListener = () => {
            reg.removeEventListener('updatefound', handleUpdateFound);
          };
        })
        .catch(() => {});
    }

    // 4. Initial quick check + 15s background polling
    const initialTimer = setTimeout(() => {
      checkForUpdate();
    }, 1500);

    const interval = setInterval(() => {
      checkForUpdate();
    }, 15000);

    // 5. Check whenever user returns to tab/app or regains internet connectivity
    const handleVisibilityOrNetwork = () => {
      if (document.visibilityState === 'visible') {
        checkForUpdate();
      }
    };
    const handleFocusOrOnline = () => {
      checkForUpdate();
    };

    document.addEventListener('visibilitychange', handleVisibilityOrNetwork);
    window.addEventListener('focus', handleFocusOrOnline);
    window.addEventListener('online', handleFocusOrOnline);

    return () => {
      isMounted = false;
      clearTimeout(initialTimer);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityOrNetwork);
      window.removeEventListener('focus', handleFocusOrOnline);
      window.removeEventListener('online', handleFocusOrOnline);
      window.removeEventListener('ita-app-version', handleSseVersionEvent);
      if (removeSwControllerListener) removeSwControllerListener();
      if (removeSwUpdateFoundListener) removeSwUpdateFoundListener();
      if (bc) {
        try {
          bc.close();
        } catch {}
        broadcastChannelRef.current = null;
      }
    };
  }, [checkForUpdate, evaluateVersionPayload]);

  const isDismissedForCurrentUpdate =
    Boolean(dismissedSig) && (dismissedSig === detectedSig || dismissedSig === newVersion);

  return {
    updateAvailable: updateAvailable && !isDismissedForCurrentUpdate,
    newVersion,
    isUpdating,
    checkForUpdate,
    applyUpdate,
    dismissUpdate,
  };
}
