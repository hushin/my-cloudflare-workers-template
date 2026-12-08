import * as fs from 'node:fs';
import * as path from 'node:path';

type Severity = 'critical' | 'high' | 'moderate' | 'low' | 'info';

type SkipReason =
  | 'zero_major'
  | 'major_upgrade_required'
  | 'no_patch'
  | 'no_same_major_patch'
  | 'unparseable_version';

interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  raw: string;
}

interface AuditFinding {
  version: string;
  paths?: string[];
  dev?: boolean;
  optional?: boolean;
  bundled?: boolean;
}

interface AuditAdvisory {
  id: number | string;
  title?: string;
  module_name: string;
  vulnerable_versions?: string;
  patched_versions?: string;
  severity?: string;
  github_advisory_id?: string;
  url?: string;
  findings?: AuditFinding[];
}

interface AuditReport {
  advisories?: Record<string, AuditAdvisory>;
  metadata?: {
    vulnerabilities?: Partial<Record<Severity, number>>;
  };
}

interface AdvisorySummary {
  advisoryId: string;
  severity: Severity;
  title: string;
  url: string;
  patchedVersions: string;
}

interface AppliedOverride {
  packageName: string;
  major: number;
  installedVersions: string[];
  targetVersion: string;
  overrideKey: string;
  overrideValue: string;
  advisories: AdvisorySummary[];
}

interface SkippedAdvisory {
  packageName: string;
  installedVersion: string;
  patchedVersions: string;
  severity: Severity;
  advisoryId: string;
  title: string;
  url: string;
  reason: SkipReason;
  reasonLabel: string;
}

interface ApplyOverridesResult {
  applied: AppliedOverride[];
  skipped: SkippedAdvisory[];
}

interface Comparator {
  op: '>=' | '<=' | '>' | '<' | '=';
  version: SemVer;
}

interface ParsedOverrideEntry {
  key: string;
  value: string;
  rawLine: string;
  leadingComments: string[];
}

const SEVERITY_ORDER: readonly Severity[] = ['critical', 'high', 'moderate', 'low', 'info'];

const REASON_LABELS: Record<SkipReason, string> = {
  zero_major: '0.x 系のため自動 override 対象外',
  major_upgrade_required: 'メジャーバージョン上げが必要',
  no_patch: '修正版未公開',
  no_same_major_patch: '同一メジャー内の修正版なし',
  unparseable_version: 'バージョン形式を解析不可',
};

const MANAGED_OVERRIDE_KEY_RE =
  /^((?:@[^/]+\/)?[^@\s]+)@>=(\d+)\.0\.0\s+<(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

const BARE_PACKAGE_NAME_RE = /^(?:@[^/\s]+\/)?[^@\s>]+$/;

function normalizeSeverity(value: string | undefined): Severity {
  if (
    value === 'critical' ||
    value === 'high' ||
    value === 'moderate' ||
    value === 'low' ||
    value === 'info'
  ) {
    return value;
  }
  return 'info';
}

function severityRank(severity: Severity): number {
  return SEVERITY_ORDER.indexOf(severity);
}

function parseSemVer(input: string): SemVer | null {
  const trimmed = input.trim();
  const match = trimmed.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4] ? match[4].split('.') : [];
  const raw =
    prerelease.length > 0
      ? `${major}.${minor}.${patch}-${prerelease.join('.')}`
      : `${major}.${minor}.${patch}`;

  return { major, minor, patch, prerelease, raw };
}

function parsePartialSemVer(input: string): { version: SemVer; parts: number } | null {
  const trimmed = input.trim();
  const match = trimmed.match(
    /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/,
  );
  if (!match) return null;

  const major = Number(match[1]);
  const hasMinor = match[2] !== undefined;
  const hasPatch = match[3] !== undefined;
  const minor = hasMinor ? Number(match[2]) : 0;
  const patch = hasPatch ? Number(match[3]) : 0;
  const prerelease = match[4] ? match[4].split('.') : [];
  const raw =
    prerelease.length > 0
      ? `${major}.${minor}.${patch}-${prerelease.join('.')}`
      : `${major}.${minor}.${patch}`;

  const parts = hasPatch ? 3 : hasMinor ? 2 : 1;
  return {
    version: { major, minor, patch, prerelease, raw },
    parts,
  };
}

function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;

    const aId = aPre[i];
    const bId = bPre[i];
    if (aId === bId) continue;

    const aNum = /^\d+$/.test(aId);
    const bNum = /^\d+$/.test(bId);
    if (aNum && bNum) return Number(aId) - Number(bId);
    if (aNum) return -1;
    if (bNum) return 1;
    return aId < bId ? -1 : 1;
  }

  return 0;
}

function makeSemVer(major: number, minor: number, patch: number): SemVer {
  return {
    major,
    minor,
    patch,
    prerelease: [],
    raw: `${major}.${minor}.${patch}`,
  };
}

function satisfiesComparator(version: SemVer, comp: Comparator): boolean {
  const cmp = compareSemVer(version, comp.version);
  switch (comp.op) {
    case '>=':
      return cmp >= 0;
    case '<=':
      return cmp <= 0;
    case '>':
      return cmp > 0;
    case '<':
      return cmp < 0;
    case '=':
      return cmp === 0;
    default:
      return false;
  }
}

function expandComparatorToken(op: string, verStr: string): Comparator[] {
  const parsed = parsePartialSemVer(verStr);
  if (!parsed) return [];

  const { version, parts } = parsed;
  if (op === '^') {
    let upper: SemVer;
    if (version.major > 0) {
      upper = makeSemVer(version.major + 1, 0, 0);
    } else if (version.minor > 0 || parts >= 2) {
      upper = makeSemVer(0, version.minor + 1, 0);
    } else {
      upper = makeSemVer(1, 0, 0);
    }
    return [
      { op: '>=', version },
      { op: '<', version: upper },
    ];
  }

  if (op === '~') {
    const upper =
      parts === 1
        ? makeSemVer(version.major + 1, 0, 0)
        : makeSemVer(version.major, version.minor + 1, 0);
    return [
      { op: '>=', version },
      { op: '<', version: upper },
    ];
  }

  if (op === '<=' && parts < 3) {
    const upper =
      parts === 1
        ? makeSemVer(version.major + 1, 0, 0)
        : makeSemVer(version.major, version.minor + 1, 0);
    return [{ op: '<', version: upper }];
  }

  if (op === '>' && parts < 3) {
    const lower =
      parts === 1
        ? makeSemVer(version.major + 1, 0, 0)
        : makeSemVer(version.major, version.minor + 1, 0);
    return [{ op: '>=', version: lower }];
  }

  if (op === '' || op === '=') {
    if (parts === 1) {
      return [
        { op: '>=', version },
        { op: '<', version: makeSemVer(version.major + 1, 0, 0) },
      ];
    }
    if (parts === 2) {
      return [
        { op: '>=', version },
        { op: '<', version: makeSemVer(version.major, version.minor + 1, 0) },
      ];
    }
    return [{ op: '=', version }];
  }

  if (op === '>=' || op === '<=' || op === '>' || op === '<') {
    return [{ op, version }];
  }

  return [];
}

function parseRangeBranch(branch: string): Comparator[] | null {
  const trimmed = branch.trim();
  if (!trimmed) return null;

  const hyphenMatch = trimmed.match(
    /^v?(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)\s+-\s+v?(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)$/,
  );
  if (hyphenMatch) {
    const lower = expandComparatorToken('>=', hyphenMatch[1]);
    const upper = expandComparatorToken('<=', hyphenMatch[2]);
    if (lower.length === 0 || upper.length === 0) return null;
    return [...lower, ...upper];
  }

  const comparators: Comparator[] = [];
  const tokenRe =
    /(>=|<=|>|<|=|\^|~)?\s*v?(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/g;

  for (const match of trimmed.matchAll(tokenRe)) {
    const op = match[1] ?? '';
    const verStr = match[2];
    const expanded = expandComparatorToken(op, verStr);
    if (expanded.length === 0) return null;
    comparators.push(...expanded);
  }

  return comparators.length > 0 ? comparators : null;
}

function minimumCandidateForBranch(comparators: Comparator[]): SemVer | null {
  let lowerBound: SemVer | null = null;

  for (const comp of comparators) {
    if (comp.op === '<' || comp.op === '<=') {
      // `<0.0.0` is npm audit's sentinel for "no patched version"
      if (
        comp.version.major === 0 &&
        comp.version.minor === 0 &&
        comp.version.patch === 0 &&
        comp.version.prerelease.length === 0
      ) {
        return null;
      }
      continue;
    }

    let candidate: SemVer;
    if (comp.op === '>') {
      candidate =
        comp.version.prerelease.length > 0
          ? makeSemVer(comp.version.major, comp.version.minor, comp.version.patch)
          : makeSemVer(comp.version.major, comp.version.minor, comp.version.patch + 1);
    } else {
      candidate = comp.version;
    }

    if (!lowerBound || compareSemVer(candidate, lowerBound) > 0) {
      lowerBound = candidate;
    }
  }

  if (!lowerBound) return null;

  const resolvedLower = lowerBound;
  const satisfiesAll = comparators.every((comp) => satisfiesComparator(resolvedLower, comp));
  return satisfiesAll ? resolvedLower : null;
}

function findSameMajorPatch(
  installed: SemVer,
  patchedVersions: string | undefined,
): { target: SemVer | null; skipReason?: SkipReason } {
  if (installed.major < 1) {
    return { target: null, skipReason: 'zero_major' };
  }

  const rawRange = (patchedVersions ?? '').trim();
  if (!rawRange || rawRange === '<0.0.0') {
    return { target: null, skipReason: 'no_patch' };
  }

  const branches = rawRange.split('||');
  const allCandidates: SemVer[] = [];
  const sameMajorCandidates: SemVer[] = [];

  for (const branch of branches) {
    const comparators = parseRangeBranch(branch);
    if (!comparators) continue;

    const candidate = minimumCandidateForBranch(comparators);
    if (!candidate) continue;

    allCandidates.push(candidate);
    if (candidate.major === installed.major && compareSemVer(candidate, installed) > 0) {
      sameMajorCandidates.push(candidate);
    }
  }

  if (sameMajorCandidates.length > 0) {
    sameMajorCandidates.sort(compareSemVer);
    return { target: sameMajorCandidates[0] };
  }

  if (allCandidates.length === 0) {
    return { target: null, skipReason: 'no_patch' };
  }

  const hasHigherMajor = allCandidates.some((c) => c.major > installed.major);
  if (hasHigherMajor) {
    return { target: null, skipReason: 'major_upgrade_required' };
  }

  return { target: null, skipReason: 'no_same_major_patch' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function readJsonFile(filePath: string): unknown {
  const raw = fs.readFileSync(filePath, 'utf-8');
  return JSON.parse(raw) as unknown;
}

function parseAuditFindings(raw: unknown): AuditFinding[] {
  if (!Array.isArray(raw)) return [];
  const findings: AuditFinding[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const version = asString(item.version);
    if (!version) continue;
    findings.push({
      version,
      paths: Array.isArray(item.paths)
        ? item.paths.filter((p): p is string => typeof p === 'string')
        : undefined,
    });
  }
  return findings;
}

function readAuditReport(filePath: string): AuditReport {
  const parsed = readJsonFile(filePath);
  if (!isRecord(parsed)) {
    throw new Error(`Invalid audit JSON in ${filePath}: expected object`);
  }

  const advisories: Record<string, AuditAdvisory> = {};
  if (isRecord(parsed.advisories)) {
    for (const [key, val] of Object.entries(parsed.advisories)) {
      if (!isRecord(val)) continue;
      const moduleName = asString(val.module_name);
      if (!moduleName) continue;
      const id = typeof val.id === 'number' || typeof val.id === 'string' ? val.id : key;
      advisories[key] = {
        id,
        title: asString(val.title),
        module_name: moduleName,
        vulnerable_versions: asString(val.vulnerable_versions),
        patched_versions: asString(val.patched_versions),
        severity: asString(val.severity),
        github_advisory_id: asString(val.github_advisory_id),
        url: asString(val.url),
        findings: parseAuditFindings(val.findings),
      };
    }
  }

  let vulnerabilities: Partial<Record<Severity, number>> | undefined;
  if (isRecord(parsed.metadata) && isRecord(parsed.metadata.vulnerabilities)) {
    const rawVulns = parsed.metadata.vulnerabilities;
    vulnerabilities = {};
    for (const sev of SEVERITY_ORDER) {
      const count = asNumber(rawVulns[sev]);
      if (count !== undefined) {
        vulnerabilities[sev] = count;
      }
    }
  }

  return {
    advisories,
    metadata: vulnerabilities ? { vulnerabilities } : undefined,
  };
}

function parseAdvisorySummary(raw: unknown): AdvisorySummary | null {
  if (!isRecord(raw)) return null;
  const advisoryId = asString(raw.advisoryId);
  if (!advisoryId) return null;
  return {
    advisoryId,
    severity: normalizeSeverity(asString(raw.severity)),
    title: asString(raw.title) ?? '(no title)',
    url: asString(raw.url) ?? '',
    patchedVersions: asString(raw.patchedVersions) ?? '',
  };
}

function isSkipReason(value: string | undefined): value is SkipReason {
  return (
    value === 'zero_major' ||
    value === 'major_upgrade_required' ||
    value === 'no_patch' ||
    value === 'no_same_major_patch' ||
    value === 'unparseable_version'
  );
}

function readApplyOverridesResult(filePath: string): ApplyOverridesResult {
  const parsed = readJsonFile(filePath);
  if (!isRecord(parsed) || !Array.isArray(parsed.applied) || !Array.isArray(parsed.skipped)) {
    throw new Error(
      `Invalid apply-overrides result JSON in ${filePath}: expected { applied, skipped }`,
    );
  }

  const applied: AppliedOverride[] = [];
  for (const item of parsed.applied) {
    if (!isRecord(item)) continue;
    const packageName = asString(item.packageName);
    const major = asNumber(item.major);
    const targetVersion = asString(item.targetVersion);
    const overrideKey = asString(item.overrideKey);
    const overrideValue = asString(item.overrideValue);
    if (!packageName || major === undefined || !targetVersion || !overrideKey || !overrideValue) {
      continue;
    }
    const installedVersions = Array.isArray(item.installedVersions)
      ? item.installedVersions.filter((v): v is string => typeof v === 'string')
      : [];
    const advisories: AdvisorySummary[] = [];
    if (Array.isArray(item.advisories)) {
      for (const adv of item.advisories) {
        const summary = parseAdvisorySummary(adv);
        if (summary) advisories.push(summary);
      }
    }
    applied.push({
      packageName,
      major,
      installedVersions,
      targetVersion,
      overrideKey,
      overrideValue,
      advisories,
    });
  }

  const skipped: SkippedAdvisory[] = [];
  for (const item of parsed.skipped) {
    if (!isRecord(item)) continue;
    const packageName = asString(item.packageName);
    const installedVersion = asString(item.installedVersion);
    const advisoryId = asString(item.advisoryId);
    if (!packageName || !installedVersion || !advisoryId) continue;
    const rawReason = asString(item.reason);
    const reason: SkipReason = isSkipReason(rawReason) ? rawReason : 'no_same_major_patch';
    skipped.push({
      packageName,
      installedVersion,
      patchedVersions: asString(item.patchedVersions) ?? '',
      severity: normalizeSeverity(asString(item.severity)),
      advisoryId,
      title: asString(item.title) ?? '(no title)',
      url: asString(item.url) ?? '',
      reason,
      reasonLabel: asString(item.reasonLabel) ?? REASON_LABELS[reason],
    });
  }

  return { applied, skipped };
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\([\\"])/g, '$1');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function escapeYamlSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

function parseYamlMappingLine(line: string): { key: string; value: string } | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  if (trimmed.startsWith('"')) {
    let i = 1;
    let escaped = false;
    while (i < trimmed.length) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        break;
      }
      i++;
    }
    if (i >= trimmed.length) return null;
    const keyPart = trimmed.slice(0, i + 1);
    const rest = trimmed.slice(i + 1).trim();
    if (!rest.startsWith(':')) return null;
    const valuePart = rest.slice(1).trim();
    return {
      key: unquoteYamlScalar(keyPart),
      value: unquoteYamlScalar(valuePart),
    };
  }

  if (trimmed.startsWith("'")) {
    let i = 1;
    while (i < trimmed.length) {
      if (trimmed[i] === "'") {
        if (trimmed[i + 1] === "'") {
          i += 2;
          continue;
        }
        break;
      }
      i++;
    }
    if (i >= trimmed.length) return null;
    const keyPart = trimmed.slice(0, i + 1);
    const rest = trimmed.slice(i + 1).trim();
    if (!rest.startsWith(':')) return null;
    const valuePart = rest.slice(1).trim();
    return {
      key: unquoteYamlScalar(keyPart),
      value: unquoteYamlScalar(valuePart),
    };
  }

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx === -1) return null;
  const keyPart = trimmed.slice(0, colonIdx).trim();
  const valuePart = trimmed.slice(colonIdx + 1).trim();
  if (!keyPart) return null;

  return {
    key: unquoteYamlScalar(keyPart),
    value: unquoteYamlScalar(valuePart),
  };
}

function parseManagedOverrideKey(
  key: string,
): { packageName: string; major: number; target: SemVer } | null {
  const match = key.match(MANAGED_OVERRIDE_KEY_RE);
  if (!match) return null;
  const target = parseSemVer(match[3]);
  if (!target) return null;
  return {
    packageName: match[1],
    major: Number(match[2]),
    target,
  };
}

function formatQuotedOverrideLine(key: string, value: string): string {
  return `  '${escapeYamlSingleQuoted(key)}': '${escapeYamlSingleQuoted(value)}'`;
}

function formatBareOverrideLine(key: string, value: string): string {
  const formattedKey = key.startsWith('@') ? `'${escapeYamlSingleQuoted(key)}'` : key;
  return `  ${formattedKey}: ${value}`;
}

function mergeOverridesIntoWorkspaceYaml(content: string, applied: AppliedOverride[]): string {
  if (applied.length === 0) return content;

  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const overridesHeaderIndex = lines.findIndex((line) =>
    /^overrides:\s*(?:\{\s*\})?(?:#.*)?$/.test(line),
  );

  const existingEntries: ParsedOverrideEntry[] = [];
  let trailingComments: string[] = [];
  let blockStart = -1;
  let blockEnd = -1;

  if (overridesHeaderIndex !== -1) {
    blockStart = overridesHeaderIndex;
    let cursor = overridesHeaderIndex + 1;
    let lastContentLine = overridesHeaderIndex;
    let pendingComments: string[] = [];

    while (cursor < lines.length) {
      const line = lines[cursor];
      if (line.trim() === '') {
        cursor++;
        continue;
      }
      if (/^\s+/.test(line)) {
        if (line.trim().startsWith('#')) {
          pendingComments.push(line);
        } else {
          const parsed = parseYamlMappingLine(line);
          if (parsed) {
            existingEntries.push({
              key: parsed.key,
              value: parsed.value,
              rawLine: line,
              leadingComments: pendingComments,
            });
            pendingComments = [];
          }
        }
        lastContentLine = cursor;
        cursor++;
      } else {
        break;
      }
    }
    trailingComments = pendingComments;
    blockEnd = lastContentLine + 1;
  }

  const appliedByPkgMajor = new Map<string, AppliedOverride>();
  for (const item of applied) {
    appliedByPkgMajor.set(`${item.packageName}@${item.major}`, item);
  }
  const handledGroupKeys = new Set<string>();

  const outputEntries: { leadingComments: string[]; line: string }[] = [];

  for (const existing of existingEntries) {
    const managed = parseManagedOverrideKey(existing.key);
    if (managed) {
      const groupKey = `${managed.packageName}@${managed.major}`;
      const incoming = appliedByPkgMajor.get(groupKey);
      if (incoming) {
        const incomingTarget = parseSemVer(incoming.targetVersion);
        if (incomingTarget && compareSemVer(managed.target, incomingTarget) > 0) {
          incoming.targetVersion = managed.target.raw;
          incoming.overrideKey = `${managed.packageName}@>=${managed.major}.0.0 <${managed.target.raw}`;
          incoming.overrideValue = `>=${managed.target.raw} <${managed.major + 1}.0.0`;
        }
        outputEntries.push({
          leadingComments: existing.leadingComments,
          line: formatQuotedOverrideLine(incoming.overrideKey, incoming.overrideValue),
        });
        handledGroupKeys.add(groupKey);
        continue;
      }
    }

    // Existing bare exact-version override (e.g. `minimatch: 11.0.7`):
    // if an advisory targets the same package & major, bump it in place so
    // it does not shadow a range-scoped override.
    if (BARE_PACKAGE_NAME_RE.test(existing.key)) {
      const existingExact = parseSemVer(existing.value);
      if (existingExact && existingExact.major >= 1) {
        const groupKey = `${existing.key}@${existingExact.major}`;
        const incoming = appliedByPkgMajor.get(groupKey);
        if (incoming) {
          const incomingTarget = parseSemVer(incoming.targetVersion);
          const nextTarget =
            incomingTarget && compareSemVer(incomingTarget, existingExact) > 0
              ? incomingTarget.raw
              : existingExact.raw;
          incoming.targetVersion = nextTarget;
          incoming.overrideKey = existing.key;
          incoming.overrideValue = nextTarget;
          outputEntries.push({
            leadingComments: existing.leadingComments,
            line: formatBareOverrideLine(existing.key, nextTarget),
          });
          handledGroupKeys.add(groupKey);
          continue;
        }
      }
    }

    outputEntries.push({
      leadingComments: existing.leadingComments,
      line: existing.rawLine,
    });
  }

  const newEntries = applied
    .filter((item) => !handledGroupKeys.has(`${item.packageName}@${item.major}`))
    .toSorted((a, b) => a.overrideKey.localeCompare(b.overrideKey));

  for (const item of newEntries) {
    outputEntries.push({
      leadingComments: [],
      line: formatQuotedOverrideLine(item.overrideKey, item.overrideValue),
    });
  }

  const renderedSection: string[] = ['overrides:'];
  for (const entry of outputEntries) {
    renderedSection.push(...entry.leadingComments, entry.line);
  }
  renderedSection.push(...trailingComments);

  let nextLines: string[];
  if (overridesHeaderIndex !== -1) {
    nextLines = [...lines.slice(0, blockStart), ...renderedSection, ...lines.slice(blockEnd)];
  } else {
    const trimmedEnd = [...lines];
    while (trimmedEnd.length > 0 && trimmedEnd[trimmedEnd.length - 1].trim() === '') {
      trimmedEnd.pop();
    }
    nextLines = trimmedEnd.length > 0 ? [...trimmedEnd, '', ...renderedSection] : renderedSection;
  }

  return `${nextLines.join('\n')}\n`;
}

function runApplyOverrides(
  auditJsonPath: string,
  resultJsonPath: string,
  workspaceYamlPath: string,
): void {
  const report = readAuditReport(auditJsonPath);
  const advisories = Object.values(report.advisories ?? {});

  interface GroupAccumulator {
    packageName: string;
    major: number;
    installedVersions: Set<string>;
    target: SemVer;
    advisories: Map<string, AdvisorySummary>;
  }

  const groups = new Map<string, GroupAccumulator>();
  const skippedMap = new Map<string, SkippedAdvisory>();

  for (const advisory of advisories) {
    const packageName = advisory.module_name;
    const severity = normalizeSeverity(advisory.severity);
    const advisoryId = advisory.github_advisory_id || String(advisory.id);
    const title = advisory.title ?? '(no title)';
    const url = advisory.url ?? '';
    const patchedVersions = advisory.patched_versions ?? '';

    const findings = advisory.findings ?? [];
    const uniqueVersions = new Set<string>(findings.map((f) => f.version).filter(Boolean));

    for (const installedRaw of uniqueVersions) {
      const installed = parseSemVer(installedRaw);
      if (!installed) {
        const skipKey = `${advisoryId}::${packageName}::${installedRaw}`;
        skippedMap.set(skipKey, {
          packageName,
          installedVersion: installedRaw,
          patchedVersions,
          severity,
          advisoryId,
          title,
          url,
          reason: 'unparseable_version',
          reasonLabel: REASON_LABELS.unparseable_version,
        });
        continue;
      }

      const resolution = findSameMajorPatch(installed, patchedVersions);
      if (!resolution.target) {
        const reason = resolution.skipReason ?? 'no_same_major_patch';
        const skipKey = `${advisoryId}::${packageName}::${installed.raw}`;
        skippedMap.set(skipKey, {
          packageName,
          installedVersion: installed.raw,
          patchedVersions,
          severity,
          advisoryId,
          title,
          url,
          reason,
          reasonLabel: REASON_LABELS[reason],
        });
        continue;
      }

      const groupKey = `${packageName}@${installed.major}`;
      const existing = groups.get(groupKey);
      const summary: AdvisorySummary = {
        advisoryId,
        severity,
        title,
        url,
        patchedVersions,
      };

      if (!existing) {
        groups.set(groupKey, {
          packageName,
          major: installed.major,
          installedVersions: new Set([installed.raw]),
          target: resolution.target,
          advisories: new Map([[advisoryId, summary]]),
        });
      } else {
        existing.installedVersions.add(installed.raw);
        if (compareSemVer(resolution.target, existing.target) > 0) {
          existing.target = resolution.target;
        }
        existing.advisories.set(advisoryId, summary);
      }
    }
  }

  const applied: AppliedOverride[] = Array.from(groups.values())
    .toSorted((a, b) => {
      const nameCmp = a.packageName.localeCompare(b.packageName);
      return nameCmp !== 0 ? nameCmp : a.major - b.major;
    })
    .map((group) => {
      const sortedInstalled = Array.from(group.installedVersions).toSorted((a, b) => {
        const sa = parseSemVer(a);
        const sb = parseSemVer(b);
        if (sa && sb) return compareSemVer(sa, sb);
        return a.localeCompare(b);
      });
      const sortedAdvisories = Array.from(group.advisories.values()).toSorted((a, b) => {
        const sevCmp = severityRank(a.severity) - severityRank(b.severity);
        return sevCmp !== 0 ? sevCmp : a.advisoryId.localeCompare(b.advisoryId);
      });
      const targetVersion = group.target.raw;
      return {
        packageName: group.packageName,
        major: group.major,
        installedVersions: sortedInstalled,
        targetVersion,
        overrideKey: `${group.packageName}@>=${group.major}.0.0 <${targetVersion}`,
        overrideValue: `>=${targetVersion} <${group.major + 1}.0.0`,
        advisories: sortedAdvisories,
      };
    });

  const skipped: SkippedAdvisory[] = Array.from(skippedMap.values()).toSorted((a, b) => {
    const sevCmp = severityRank(a.severity) - severityRank(b.severity);
    if (sevCmp !== 0) return sevCmp;
    const pkgCmp = a.packageName.localeCompare(b.packageName);
    if (pkgCmp !== 0) return pkgCmp;
    return a.advisoryId.localeCompare(b.advisoryId);
  });

  if (applied.length > 0) {
    const currentYaml = fs.existsSync(workspaceYamlPath)
      ? fs.readFileSync(workspaceYamlPath, 'utf-8')
      : '';
    const updatedYaml = mergeOverridesIntoWorkspaceYaml(currentYaml, applied);
    if (updatedYaml !== currentYaml) {
      fs.writeFileSync(workspaceYamlPath, updatedYaml, 'utf-8');
    }
  }

  const result: ApplyOverridesResult = { applied, skipped };
  const resultDir = path.dirname(resultJsonPath);
  if (resultDir && resultDir !== '.') {
    fs.mkdirSync(resultDir, { recursive: true });
  }
  fs.writeFileSync(resultJsonPath, `${JSON.stringify(result, null, 2)}\n`, 'utf-8');

  console.log(
    `Applied ${applied.length} override(s), skipped ${skipped.length} advisory finding(s).`,
  );
}

function countVulnerabilities(report: AuditReport): Record<Severity, number> {
  const counts: Record<Severity, number> = {
    critical: 0,
    high: 0,
    moderate: 0,
    low: 0,
    info: 0,
  };

  const meta = report.metadata?.vulnerabilities;
  if (meta) {
    for (const sev of SEVERITY_ORDER) {
      counts[sev] = typeof meta[sev] === 'number' ? meta[sev] : 0;
    }
    return counts;
  }

  for (const advisory of Object.values(report.advisories ?? {})) {
    const sev = normalizeSeverity(advisory.severity);
    counts[sev] += 1;
  }
  return counts;
}

function totalCount(counts: Record<Severity, number>): number {
  return SEVERITY_ORDER.reduce((sum, sev) => sum + counts[sev], 0);
}

function formatDelta(before: number, after: number): string {
  const diff = after - before;
  if (diff > 0) return `+${diff}`;
  return String(diff);
}

function escapeMarkdownCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function formatAdvisoryLink(advisoryId: string, url: string): string {
  const safeId = escapeMarkdownCell(advisoryId);
  if (!url) return `\`${safeId}\``;
  return `[${safeId}](${url})`;
}

interface RemainingRow {
  packageName: string;
  installedVersion: string;
  patchedVersions: string;
  severity: Severity;
  advisoryId: string;
  title: string;
  url: string;
  reasonLabel: string;
}

function runRenderPrBody(
  beforePath: string,
  afterPath: string,
  resultPath: string,
  checksPassedArg: string,
  overrideInstallFailedArg: string,
): void {
  const beforeReport = readAuditReport(beforePath);
  const afterReport = readAuditReport(afterPath);
  const result = readApplyOverridesResult(resultPath);

  const checksPassed = checksPassedArg === 'true';
  const overrideInstallFailed = overrideInstallFailedArg === 'true';

  const beforeCounts = countVulnerabilities(beforeReport);
  const afterCounts = countVulnerabilities(afterReport);
  const beforeTotal = totalCount(beforeCounts);
  const afterTotal = totalCount(afterCounts);

  const lines: string[] = [];

  lines.push(
    'Dependabot が自動修正できない間接依存のセキュリティ脆弱性に対し、`pnpm update` と同一メジャー内（`major >= 1`）の `pnpm-workspace.yaml` `overrides` による自動更新を実施しました。',
  );
  lines.push('');

  if (!checksPassed) {
    lines.push('> [!WARNING]');
    lines.push(
      '> このワークフロー内で実行した CI 検証の一部が失敗したため、Draft PR として作成・維持しています。ログを確認のうえ手動で対応してください。',
    );
    lines.push('');
  }

  if (overrideInstallFailed) {
    lines.push('> [!WARNING]');
    lines.push(
      '> `overrides` 適用後の `pnpm install` が失敗したため（`minimumReleaseAge` のクールダウン期間中など）、`overrides` をロールバックして `pnpm update` のみの変更に留めています。',
    );
    lines.push('');
  }

  lines.push('## 脆弱性件数（Before / After）');
  lines.push('');
  lines.push('| Severity | Before | After | 差分 |');
  lines.push('| --- | ---: | ---: | ---: |');
  for (const sev of SEVERITY_ORDER) {
    lines.push(
      `| ${sev} | ${beforeCounts[sev]} | ${afterCounts[sev]} | ${formatDelta(beforeCounts[sev], afterCounts[sev])} |`,
    );
  }
  lines.push(
    `| **合計** | **${beforeTotal}** | **${afterTotal}** | **${formatDelta(beforeTotal, afterTotal)}** |`,
  );
  lines.push('');

  lines.push('## CI 検証結果');
  lines.push('');
  lines.push(
    checksPassed
      ? '- ステータス: **Passed**（全チェック通過）'
      : '- ステータス: **Failed**（一部チェック失敗・Draft PR）',
  );
  lines.push('- 実行項目: `pnpm install --frozen-lockfile` / `pnpm check` / `pnpm test`');
  lines.push(
    '- 備考: `GITHUB_TOKEN` で作成した PR は `ci.yml` を発火しないため、本ワークフロー内で同等チェックを実行しています。',
  );
  lines.push('');

  lines.push('## 適用した `overrides`（`pnpm-workspace.yaml`）');
  lines.push('');
  if (result.applied.length === 0) {
    lines.push('なし（`pnpm update` のみで解決、または自動 override 対象なし）。');
  } else {
    if (overrideInstallFailed) {
      lines.push(
        '以下の `overrides` を試行しましたが、`pnpm install` 失敗によりロールバックしました。',
      );
      lines.push('');
    }
    lines.push('| Package | Installed -> Target | Override | Advisories |');
    lines.push('| --- | --- | --- | --- |');
    for (const item of result.applied) {
      const installedStr = item.installedVersions.join(', ');
      const overrideExpr = `\`'${escapeMarkdownCell(item.overrideKey)}': '${escapeMarkdownCell(item.overrideValue)}'\``;
      const advisoryLinks = item.advisories
        .map((adv) => formatAdvisoryLink(adv.advisoryId, adv.url))
        .join(', ');
      lines.push(
        `| \`${escapeMarkdownCell(item.packageName)}\` | \`${escapeMarkdownCell(installedStr)}\` -> \`${escapeMarkdownCell(item.targetVersion)}\` | ${overrideExpr} | ${advisoryLinks} |`,
      );
    }
  }
  lines.push('');

  lines.push('## 見送り・残存アドバイザリ一覧');
  lines.push('');

  const skippedByKey = new Map<string, SkippedAdvisory>();
  for (const item of result.skipped) {
    const key = `${item.advisoryId}::${item.packageName}::${item.installedVersion}`;
    skippedByKey.set(key, item);
  }

  const appliedAdvisoryIds = new Set<string>();
  for (const item of result.applied) {
    for (const adv of item.advisories) {
      appliedAdvisoryIds.add(adv.advisoryId);
    }
  }

  const remainingMap = new Map<string, RemainingRow>();

  for (const advisory of Object.values(afterReport.advisories ?? {})) {
    const packageName = advisory.module_name;
    const severity = normalizeSeverity(advisory.severity);
    const advisoryId = advisory.github_advisory_id || String(advisory.id);
    const title = advisory.title ?? '(no title)';
    const url = advisory.url ?? '';
    const patchedVersions = advisory.patched_versions ?? '';

    const versions = new Set<string>(
      (advisory.findings ?? []).map((f) => f.version).filter(Boolean),
    );
    if (versions.size === 0) {
      versions.add('-');
    }

    for (const version of versions) {
      const normalizedVer = parseSemVer(version)?.raw ?? version;
      const key = `${advisoryId}::${packageName}::${normalizedVer}`;
      const matchedSkip = skippedByKey.get(key);
      let reasonLabel: string;
      if (matchedSkip) {
        reasonLabel = matchedSkip.reasonLabel;
      } else if (overrideInstallFailed && appliedAdvisoryIds.has(advisoryId)) {
        reasonLabel = 'overrides ロールバックにより残存（minimumReleaseAge 等）';
      } else {
        reasonLabel = '自動修正後も残存（要手動確認）';
      }

      remainingMap.set(key, {
        packageName,
        installedVersion: normalizedVer,
        patchedVersions: patchedVersions || '-',
        severity,
        advisoryId,
        title,
        url,
        reasonLabel,
      });
    }
  }

  for (const [key, item] of skippedByKey.entries()) {
    if (!remainingMap.has(key)) {
      remainingMap.set(key, {
        packageName: item.packageName,
        installedVersion: item.installedVersion,
        patchedVersions: item.patchedVersions || '-',
        severity: item.severity,
        advisoryId: item.advisoryId,
        title: item.title,
        url: item.url,
        reasonLabel: item.reasonLabel,
      });
    }
  }

  const remainingRows = Array.from(remainingMap.values()).toSorted((a, b) => {
    const sevCmp = severityRank(a.severity) - severityRank(b.severity);
    if (sevCmp !== 0) return sevCmp;
    const pkgCmp = a.packageName.localeCompare(b.packageName);
    if (pkgCmp !== 0) return pkgCmp;
    return a.advisoryId.localeCompare(b.advisoryId);
  });

  if (remainingRows.length === 0) {
    lines.push('残存・見送りアドバイザリはありません。');
  } else {
    lines.push('| Package | Installed | Patched | Severity | Advisory | 理由 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const row of remainingRows) {
      const advisoryCell = `${formatAdvisoryLink(row.advisoryId, row.url)}: ${escapeMarkdownCell(row.title)}`;
      lines.push(
        `| \`${escapeMarkdownCell(row.packageName)}\` | \`${escapeMarkdownCell(row.installedVersion)}\` | \`${escapeMarkdownCell(row.patchedVersions)}\` | ${row.severity} | ${advisoryCell} | ${escapeMarkdownCell(row.reasonLabel)} |`,
      );
    }
  }
  lines.push('');

  process.stdout.write(`${lines.join('\n')}\n`);
}

function printUsage(): void {
  console.error(
    [
      'Usage:',
      '  node --experimental-strip-types .github/scripts/security-deps.ts apply-overrides <audit-json-path> <result-json-path> [pnpm-workspace.yaml]',
      '  node --experimental-strip-types .github/scripts/security-deps.ts render-pr-body <before.json> <after.json> <result.json> <checksPassed> <overrideInstallFailed>',
    ].join('\n'),
  );
}

function main(): void {
  const [, , command, ...args] = process.argv;

  if (command === 'apply-overrides') {
    const [auditJsonPath, resultJsonPath, workspaceYamlPath] = args;
    if (!auditJsonPath || !resultJsonPath) {
      printUsage();
      process.exit(1);
    }
    runApplyOverrides(auditJsonPath, resultJsonPath, workspaceYamlPath ?? 'pnpm-workspace.yaml');
    return;
  }

  if (command === 'render-pr-body') {
    const [beforePath, afterPath, resultPath, checksPassedArg, overrideInstallFailedArg] = args;
    if (
      !beforePath ||
      !afterPath ||
      !resultPath ||
      checksPassedArg === undefined ||
      overrideInstallFailedArg === undefined
    ) {
      printUsage();
      process.exit(1);
    }
    runRenderPrBody(beforePath, afterPath, resultPath, checksPassedArg, overrideInstallFailedArg);
    return;
  }

  printUsage();
  process.exit(1);
}

main();
