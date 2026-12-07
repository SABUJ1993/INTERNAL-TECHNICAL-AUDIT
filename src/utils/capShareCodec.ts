import { CapItem, CapSharePayload } from '../types/audit';

function uint8ToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUint8(str: string): Uint8Array {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deflateRawBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    await writer.write(input as unknown as BufferSource);
    await writer.close();
    const res = new Response(cs.readable);
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function inflateRawBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    await writer.write(input as unknown as BufferSource);
    await writer.close();
    const res = new Response(ds.readable);
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

function buildCompactShareObject(payload: CapSharePayload) {
  return {
    v: 1,
    s: payload.shareId,
    a: payload.auditId,
    f: payload.factoryName,
    r: payload.reportNo,
    d: payload.auditDate,
    t: payload.auditType,
    an: payload.auditorName,
    ae: payload.auditorEmail || '',
    ce: payload.contactEmails || [],
    ap: Boolean(payload.allowAuditPhotos),
    n: payload.noteForAuditee || '',
    ca: payload.createdAt,
    i: (payload.capItems || []).map((c) => ({
      id: c.id,
      cp: c.checkpointId,
      cc: c.checkpointCode,
      ct: c.checkpointTitle,
      si: c.sectionId,
      sn: c.sectionName,
      os: c.originalScore,
      on: c.originalNotes || '',
      rc: c.rootCause || '',
      ca: c.correctiveAction || '',
      rp: c.responsiblePerson || '',
      td: c.targetDate || '',
      st: c.status,
      cn: c.closureNotes || '',
      vb: c.verifiedBy || '',
      ib: c.issuedBy || '',
      ia: c.issuedAt || '',
    })),
  };
}

function expandCompactShareObject(raw: any): CapSharePayload | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.i)) return null;
  const items: CapItem[] = raw.i.map((x: any, idx: number) => ({
    id: String(x.id || `cap-${idx + 1}`),
    checkpointId: String(x.cp || x.id || `cp-${idx + 1}`),
    checkpointCode: String(x.cc || `CAP-${idx + 1}`),
    checkpointTitle: String(x.ct || 'Audit Finding'),
    sectionId: String(x.si || 'general'),
    sectionName: String(x.sn || 'General'),
    originalScore: x.os || 'major',
    originalNotes: String(x.on || ''),
    originalImages: [],
    hideOriginalImages: !raw.ap,
    rootCause: String(x.rc || ''),
    correctiveAction: String(x.ca || ''),
    responsiblePerson: String(x.rp || ''),
    targetDate: String(x.td || ''),
    status: x.st === 'closed' || x.st === 'in-progress' ? x.st : 'open',
    closureNotes: String(x.cn || ''),
    closureImages: [],
    verifiedBy: x.vb || undefined,
    issuedBy: x.ib || undefined,
    issuedAt: x.ia || undefined,
  }));

  return {
    shareId: String(raw.s || ''),
    auditId: String(raw.a || ''),
    factoryName: String(raw.f || 'Factory'),
    reportNo: String(raw.r || ''),
    auditDate: String(raw.d || ''),
    auditType: String(raw.t || 'Annual Audit'),
    auditorName: String(raw.an || 'Lead Auditor'),
    auditorEmail: raw.ae || undefined,
    contactEmails: Array.isArray(raw.ce) ? raw.ce : [],
    allowAuditPhotos: Boolean(raw.ap),
    selectedCapIds: items.map((item) => item.id),
    noteForAuditee: String(raw.n || ''),
    capItems: items,
    createdAt: String(raw.ca || new Date().toISOString()),
    updatedAt: String(raw.ca || new Date().toISOString()),
  };
}

/**
 * Encodes a compact, photo-free CAP share payload for URL hash fallback (`#p=...`)
 * so shared CAP links remain readable even when cloud write quotas are exhausted.
 */
export async function encodeCapShareForHash(payload: CapSharePayload): Promise<string | null> {
  try {
    const compact = buildCompactShareObject(payload);
    const json = JSON.stringify(compact);
    const rawBytes = new TextEncoder().encode(json);
    const compressed = await deflateRawBytes(rawBytes);
    if (compressed && compressed.length < rawBytes.length) {
      return `z.${uint8ToBase64Url(compressed)}`;
    }
    return `j.${uint8ToBase64Url(rawBytes)}`;
  } catch {
    return null;
  }
}

/**
 * Decodes an embedded CAP share payload from a URL hash fragment (`#p=z...` or `#p=j...`).
 */
export async function decodeCapShareFromHash(hashString?: string): Promise<CapSharePayload | null> {
  try {
    const rawHash = (hashString ?? (typeof window !== 'undefined' ? window.location.hash : '')).replace(/^#/, '');
    if (!rawHash) return null;
    const params = new URLSearchParams(rawHash);
    const encoded = params.get('p');
    if (!encoded) return null;

    let jsonText = '';
    if (encoded.startsWith('z.')) {
      const bytes = base64UrlToUint8(encoded.slice(2));
      const inflated = await inflateRawBytes(bytes);
      if (!inflated) return null;
      jsonText = new TextDecoder().decode(inflated);
    } else if (encoded.startsWith('j.')) {
      const bytes = base64UrlToUint8(encoded.slice(2));
      jsonText = new TextDecoder().decode(bytes);
    } else {
      return null;
    }

    const parsed = JSON.parse(jsonText);
    return expandCompactShareObject(parsed);
  } catch {
    return null;
  }
}

export function extractCapShareIdFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const searchId = new URLSearchParams(window.location.search).get('capClose');
  if (searchId && searchId.trim()) return searchId.trim();

  const rawHash = window.location.hash.replace(/^#/, '');
  if (rawHash) {
    const hashParams = new URLSearchParams(rawHash);
    const hashId = hashParams.get('capClose');
    if (hashId && hashId.trim()) return hashId.trim();
  }
  return null;
}
