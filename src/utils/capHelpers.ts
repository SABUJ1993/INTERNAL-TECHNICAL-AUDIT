import { AuditReportData, CapItem } from '../types/audit';

/**
 * Generates or synchronizes CAP items from an AuditReportData:
 * - Auto-opens CAP ONLY for "Not Accepted" (critical, 0 pts) and "Below Expectation" (major, 3 pts).
 * - "Acceptable" (minor, 7 pts) and "Good" (none, 10 pts) do NOT auto-open CAP;
 *   auditors can manually open CAP on any Acceptable or Good point via "Issue New CAP".
 */
export function buildCapItemsFromReport(report: AuditReportData): CapItem[] {
  const dismissedSet = new Set<string>(report.dismissedCapIds || []);
  const existingMap = new Map<string, CapItem>();
  (report.capItems || []).forEach((item) => {
    existingMap.set(item.checkpointId || item.id, item);
  });

  const derived: CapItem[] = [];
  const seenIds = new Set<string>();

  report.sections.forEach((sec) => {
    sec.checkpoints.forEach((cp) => {
      if (cp.score === 'critical' || cp.score === 'major') {
        if (dismissedSet.has(cp.id) || dismissedSet.has(`cap-${cp.id}`)) {
          return;
        }
        const existing = existingMap.get(cp.id);
        seenIds.add(cp.id);

        if (existing) {
          derived.push({
            ...existing,
            sectionId: sec.id,
            sectionName: sec.name,
            checkpointCode: cp.code,
            checkpointTitle: cp.title,
            originalScore: cp.score,
            originalNotes: cp.notes || existing.originalNotes || '',
            originalImages: existing.hideOriginalImages
              ? []
              : cp.images && cp.images.length > 0
              ? cp.images
              : existing.originalImages || [],
          });
        } else {
          const defaultDays = cp.score === 'critical' ? 2 : 14;
          const targetDate = new Date(Date.now() + defaultDays * 86400000).toISOString().split('T')[0];
          derived.push({
            id: `cap-${cp.id}`,
            checkpointId: cp.id,
            sectionId: sec.id,
            sectionName: sec.name,
            checkpointCode: cp.code,
            checkpointTitle: cp.title,
            originalScore: cp.score,
            originalNotes: cp.notes || cp.description || '',
            originalImages: cp.images || [],
            rootCause: '',
            correctiveAction: '',
            responsiblePerson: report.factoryInfo.contactPerson || '',
            targetDate,
            status: 'open',
            closureNotes: '',
            closureImages: [],
          });
        }
      }
    });
  });

  // Preserve any manually-issued / custom CAP items (including manual CAPs on Good or Acceptable checkpoints)
  (report.capItems || []).forEach((item) => {
    const key = item.checkpointId || item.id;
    const isManualOrCustom =
      item.id.startsWith('cap-custom-') || Boolean(item.issuedAt) || Boolean(item.hideOriginalImages);
    if (!seenIds.has(key) && !dismissedSet.has(key) && !dismissedSet.has(item.id) && isManualOrCustom) {
      derived.push({
        ...item,
        originalImages: item.hideOriginalImages ? [] : item.originalImages || [],
      });
    }
  });

  return derived;
}
