import { AuditSection, AuditReportData, FactoryInfo, SectionScoreSummary, SCORE_DEFINITIONS } from '../types/audit';

export type AuditCategoryRank = 'Good' | 'Acceptable' | 'Below Expectation' | 'Not Accepted';

export interface ScoreBandMeta {
  band: 'red' | 'amber' | 'deep-green';
  category: AuditCategoryRank;
  label: string;
  rangeLabel: string;
  statusHeadline: string;
  pdfStatusLabel: string;
  colorHex: string;
  deepHex: string;
  rgb: [number, number, number];
  badgeClass: string;
  textClass: string;
  bgClass: string;
}

export interface AuditScoreRangeItem {
  category: AuditCategoryRank;
  range: string;
  statusText: string;
  badgeClass: string;
  dotClass: string;
  rgb: [number, number, number];
}

export const AUDIT_SCORE_RANGES: AuditScoreRangeItem[] = [
  {
    category: 'Good',
    range: '80% - 100%',
    statusText: 'Pass',
    badgeClass: 'bg-emerald-50 border-emerald-300 text-emerald-900',
    dotClass: 'bg-emerald-600',
    rgb: [21, 128, 61],
  },
  {
    category: 'Acceptable',
    range: '60% - 79.99%',
    statusText: 'Pass',
    badgeClass: 'bg-amber-50 border-amber-300 text-amber-900',
    dotClass: 'bg-amber-500',
    rgb: [217, 119, 6],
  },
  {
    category: 'Below Expectation',
    range: '40% - 59.99%',
    statusText: 'Action Required',
    badgeClass: 'bg-orange-50 border-orange-300 text-orange-900',
    dotClass: 'bg-orange-500',
    rgb: [234, 88, 12],
  },
  {
    category: 'Not Accepted',
    range: '39.99% & Below',
    statusText: 'Fail',
    badgeClass: 'bg-red-50 border-red-300 text-red-900',
    dotClass: 'bg-red-600',
    rgb: [220, 38, 38],
  },
];

/**
 * Strips any legacy "Conditional" status wording from stored summaries/grades at display/export time
 * so active ongoing or archived reports remain intact without showing "Conditional Pass".
 */
export function sanitizeAuditStatusText(text?: string | null): string {
  if (!text) return '';
  return text
    .replace(/Amber Mark\s*\(Conditional Pass\)/gi, 'Acceptable (Pass)')
    .replace(/Conditional Pass\s*\(Amber\)/gi, 'Acceptable (Pass)')
    .replace(/Conditional Pass/gi, 'Pass')
    .replace(/\bConditional\s+/gi, '');
}

export function getPdfScoreStatusLabel(percentage: number, criticalCount: number = 0): string {
  const scoreText = `${Number(percentage || 0).toFixed(1)}%`;
  if (criticalCount > 0) {
    return `Not Accepted (${scoreText} - Critical)`;
  } else if (percentage < 40) {
    return `Not Accepted (${scoreText})`;
  } else if (percentage < 60) {
    return `Below Expectation (${scoreText})`;
  } else if (percentage < 80) {
    return `Pass - Acceptable (${scoreText})`;
  } else {
    return `Pass - Good (${scoreText})`;
  }
}

export function getScoreBandMeta(percentage: number, criticalCount: number = 0): ScoreBandMeta {
  if (criticalCount > 0) {
    return {
      band: 'red',
      category: 'Not Accepted',
      label: 'Not Accepted (Critical Issue)',
      rangeLabel: 'Critical Non-Compliance',
      statusHeadline: 'Audit Status: Not Accepted (Critical Non-Compliance)',
      pdfStatusLabel: 'Not Accepted (Critical)',
      colorHex: '#dc2626',
      deepHex: '#991b1b',
      rgb: [220, 38, 38],
      badgeClass: 'bg-red-100 text-red-800 border-red-300',
      textClass: 'text-red-600',
      bgClass: 'bg-red-600',
    };
  } else if (percentage < 40) {
    return {
      band: 'red',
      category: 'Not Accepted',
      label: 'Not Accepted (39.99% & Below)',
      rangeLabel: '39.99% & Below',
      statusHeadline: 'Audit Status: Not Accepted (39.99% & Below)',
      pdfStatusLabel: 'Not Accepted (39.99% & Below)',
      colorHex: '#dc2626',
      deepHex: '#991b1b',
      rgb: [220, 38, 38],
      badgeClass: 'bg-red-100 text-red-800 border-red-300',
      textClass: 'text-red-600',
      bgClass: 'bg-red-600',
    };
  } else if (percentage < 60) {
    return {
      band: 'red',
      category: 'Below Expectation',
      label: 'Below Expectation (40% - 59.99%)',
      rangeLabel: '40% - 59.99%',
      statusHeadline: 'Audit Status: Below Expectation (40% - 59.99%)',
      pdfStatusLabel: 'Below Expectation (40% - 59.99%)',
      colorHex: '#ea580c',
      deepHex: '#9a3412',
      rgb: [234, 88, 12],
      badgeClass: 'bg-orange-100 text-orange-900 border-orange-300',
      textClass: 'text-orange-600',
      bgClass: 'bg-orange-600',
    };
  } else if (percentage < 80) {
    return {
      band: 'amber',
      category: 'Acceptable',
      label: 'Acceptable (Pass)',
      rangeLabel: '60% - 79.99%',
      statusHeadline: 'Audit Status: Pass — Acceptable (60% - 79.99%)',
      pdfStatusLabel: 'Pass - Acceptable (60% - 79.99%)',
      colorHex: '#d97706',
      deepHex: '#b45309',
      rgb: [217, 119, 6],
      badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
      textClass: 'text-amber-600',
      bgClass: 'bg-amber-600',
    };
  } else {
    // 80% - 100%
    return {
      band: 'deep-green',
      category: 'Good',
      label: 'Good (Pass)',
      rangeLabel: '80% - 100%',
      statusHeadline: 'Audit Status: Pass — Good (80% - 100%)',
      pdfStatusLabel: 'Pass - Good (80% - 100%)',
      colorHex: '#15803d',
      deepHex: '#14532d',
      rgb: [21, 128, 61],
      badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300',
      textClass: 'text-emerald-700',
      bgClass: 'bg-emerald-700',
    };
  }
}

export function calculateSectionSummary(section: AuditSection): SectionScoreSummary {
  let earnedPoints = 0;
  let evaluatedCount = 0;
  let criticalCount = 0;
  let majorCount = 0;
  let minorCount = 0;
  let noIssueCount = 0;
  let naCount = 0;

  section.checkpoints.forEach((cp) => {
    if (!cp.score) return;

    if (cp.score === 'na') {
      naCount++;
      return;
    }

    evaluatedCount++;
    const meta = SCORE_DEFINITIONS[cp.score];
    earnedPoints += meta.points;

    if (cp.score === 'critical') criticalCount++;
    else if (cp.score === 'major') majorCount++;
    else if (cp.score === 'minor') minorCount++;
    else if (cp.score === 'none') noIssueCount++;
  });

  const maxPoints = evaluatedCount * 10;
  const percentage = maxPoints > 0 ? Math.round((earnedPoints / maxPoints) * 1000) / 10 : 0;
  const band = getScoreBandMeta(percentage, criticalCount);

  let grade: SectionScoreSummary['grade'] = 'Deep Green';
  if (band.band === 'red') {
    grade = 'Red Mark';
  } else if (band.band === 'amber') {
    grade = 'Amber Mark';
  }

  return {
    sectionId: section.id,
    sectionName: section.name,
    earnedPoints,
    maxPoints,
    percentage,
    evaluatedCount,
    totalCheckpoints: section.checkpoints.length,
    criticalCount,
    majorCount,
    minorCount,
    noIssueCount,
    naCount,
    statusColor: band.colorHex,
    grade,
  };
}

export function calculateAuditReport(
  factoryInfo: FactoryInfo,
  sections: AuditSection[],
  existingId?: string,
  createdAt?: string
): AuditReportData {
  const sectionSummaries = sections.map(calculateSectionSummary);

  let totalEarned = 0;
  let totalMax = 0;
  let totalCritical = 0;
  let totalMajor = 0;
  let totalMinor = 0;
  let totalNoIssue = 0;

  sectionSummaries.forEach((s) => {
    totalEarned += s.earnedPoints;
    totalMax += s.maxPoints;
    totalCritical += s.criticalCount;
    totalMajor += s.majorCount;
    totalMinor += s.minorCount;
    totalNoIssue += s.noIssueCount;
  });

  const overallPercentage = totalMax > 0 ? Math.round((totalEarned / totalMax) * 1000) / 10 : 0;
  const bandMeta = getScoreBandMeta(overallPercentage, totalCritical);

  const passedAudit = bandMeta.band !== 'red';
  const overallGrade = bandMeta.label;
  const overallScoreColor = bandMeta.colorHex;

  const executiveSummary = generateExecutiveSummary(
    factoryInfo.name,
    overallPercentage,
    bandMeta.label,
    totalCritical,
    totalMajor,
    totalMinor,
    sectionSummaries
  );

  return {
    id: existingId || `AUD-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
    createdAt: createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'completed',
    factoryInfo,
    sections,
    totalScore: totalEarned,
    maxPossibleScore: totalMax,
    overallPercentage,
    overallGrade,
    overallScoreColor,
    passedAudit,
    sectionSummaries,
    totalCritical,
    totalMajor,
    totalMinor,
    totalNoIssue,
    executiveSummary,
  };
}

function generateExecutiveSummary(
  factoryName: string,
  percentage: number,
  grade: string,
  criticals: number,
  majors: number,
  minors: number,
  summaries: SectionScoreSummary[]
): string {
  const lowestSection = [...summaries].sort((a, b) => a.percentage - b.percentage)[0];
  const highestSection = [...summaries].sort((a, b) => b.percentage - a.percentage)[0];

  let summary = `Internal Technical Audit conducted for ${factoryName || 'Factory'} resulted in an overall score of ${percentage}% (${grade}). `;

  if (criticals > 0) {
    summary += `CRITICAL ALERT: ${criticals} critical issue(s) identified requiring immediate containment and corrective action plan (CAP). `;
  } else if (majors > 0) {
    summary += `${majors} major and ${minors} minor non-conformances identified requiring formal CAP submission within 14 working days. `;
  } else {
    summary += `The facility demonstrates robust quality management adherence across surveyed operational departments. `;
  }

  if (highestSection && highestSection.maxPoints > 0) {
    summary += `Strongest performance was observed in "${highestSection.sectionName}" (${highestSection.percentage}%). `;
  }
  if (lowestSection && lowestSection.maxPoints > 0 && lowestSection.sectionId !== highestSection?.sectionId) {
    summary += `Primary department requiring technical intervention is "${lowestSection.sectionName}" (${lowestSection.percentage}%).`;
  }

  return summary;
}
