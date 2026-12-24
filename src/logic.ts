// Pure helpers for release intelligence. No I/O, no module-level state, so
// they can be unit-tested in isolation.

// Fix #4: remove the overly broad /#(\d+)/g pattern that causes false positives
export function extractLinkedIssues(body: string | null): number[] {
  if (typeof body !== "string" || !body) return [];
  const searchableBody = body.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const reference = String.raw`(?:[\w.-]+\/[\w.-]+)?#\d+(?![\p{L}\p{N}\p{M}_\/#-])|https?:\/\/github\.com\/[^/]+\/[^/]+\/(?:issues|pull)\/\d+(?![\p{L}\p{N}\p{M}_-])(?:[\/?#][^\s,)]*)*`;
  const pattern = new RegExp(
    String.raw`(?<![\p{L}\p{N}\p{M}_-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?:\s+|:\s*)((?:${reference})(?:\s*(?:,\s*and|,|and)\s*(?:${reference}))*)`,
    "giu"
  );
  const referencePattern = new RegExp(
    String.raw`(?:[\w.-]+\/[\w.-]+)?#(\d+)(?![\p{L}\p{N}\p{M}_\/#-])|https?:\/\/github\.com\/[^/]+\/[^/]+\/(?:issues|pull)\/(\d+)(?![\p{L}\p{N}\p{M}_-])(?:[\/?#][^\s,)]*)*`,
    "giu"
  );
  const issues = new Set<number>();
  let match;
  while ((match = pattern.exec(searchableBody)) !== null) {
    let referenceMatch;
    while ((referenceMatch = referencePattern.exec(match[1])) !== null) {
      const issueNumber = Number(referenceMatch[1] ?? referenceMatch[2]);
      if (Number.isSafeInteger(issueNumber) && issueNumber > 0) {
        issues.add(issueNumber);
      }
    }
  }
  return Array.from(issues);
}

export function summarizeBody(body: string | null, maxLength?: number): string {
  if (typeof body !== "string" || !body) return "";
  const useDefaultLimit =
    maxLength === undefined ||
    (maxLength !== null && !Number.isFinite(maxLength)) ||
    (maxLength !== null && maxLength < 0);
  const limit = useDefaultLimit ? 300 : Math.floor(maxLength ?? 300);
  const cleaned = body
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (cleaned.length <= limit) return cleaned;
  const safeSlice = (end: number): string => {
    const result = cleaned.slice(0, end);
    return /[\uD800-\uDBFF]$/.test(result) ? result.slice(0, -1) : result;
  };
  if (useDefaultLimit) return safeSlice(limit).trimEnd() + "...";
  if (limit <= 3) return safeSlice(Math.max(0, limit));
  return safeSlice(limit - 3).trimEnd() + "...";
}

// Fix #14: conventional commit prefix fallback when no labels match
export function categorizePRByLabels(labels: string[], commitMessage = ""): string {
  const lower = (Array.isArray(labels) ? labels : [])
    .filter((l): l is string => typeof l === "string")
    .map((l) => l.trim().toLowerCase())
    .filter((l) => !/^(?:not|non)[-_ :]/.test(l));
  const hasLabelTerm = (label: string, terms: string): boolean =>
    new RegExp(String.raw`(?<![\p{L}\p{N}\p{M}_])(?:${terms})(?![\p{L}\p{N}\p{M}_])`, "u").test(label);
  // Release PRs are bookkeeping, not change content. They are checked first
  // because their bodies quote the whole changelog, which otherwise pulls them
  // into whichever category the quoted text happens to match.
  if (lower.some((l) => /^(?:release|autorelease|release-please)(?:$|[: ])/.test(l))) return "release";
  if (lower.some((l) => /^breaking(?:[- ]change)?$/.test(l))) return "breaking";
  if (lower.some((l) => hasLabelTerm(l, String.raw`(?:feature|feat|enhancement)s?`))) return "feature";
  if (lower.some((l) => hasLabelTerm(l, String.raw`(?:fix(?:es|ed)?|bug(?:s|fix|fixes)?|hotfix(?:es)?)`))) return "fix";
  if (lower.some((l) => hasLabelTerm(l, String.raw`(?:doc|docs|documentation)`))) return "docs";
  if (lower.some((l) => hasLabelTerm(l, String.raw`(?:dep|deps|dependency|dependencies)`))) return "dependencies";
  if (lower.some((l) => hasLabelTerm(l, String.raw`(?:chore|ci|refactor|test|tests|testing)`))) return "chore";

  // Fallback: parse conventional commit prefix from commit message
  if (typeof commitMessage === "string" && commitMessage) {
    const firstLine = commitMessage.split("\n")[0].trim();
    // Checked before the other prefixes so chore(release): reads as a release
    // rather than a chore. The word boundary keeps "released" out.
    if (/^release\b\s*[:(]/i.test(firstLine) || /^chore\(release\)/i.test(firstLine)) {
      return "release";
    }
    if (/^BREAKING[- ]CHANGE:/i.test(firstLine) || /^[\w-]+(?:\([^)]+\))?!:/.test(firstLine)) return "breaking";
    if (/^build\((?:deps|dependencies)\):/i.test(firstLine)) return "dependencies";
    if (/^feat(?:ure)?[:(]/i.test(firstLine) || /^perf(?:\([^)]+\))?:/i.test(firstLine)) return "feature";
    if (/^fix(?:bug)?[:(]/i.test(firstLine)) return "fix";
    if (/^docs?[:(]/i.test(firstLine)) return "docs";
    if (/^(?:chore|ci|build|style|refactor)[:(]/i.test(firstLine)) return "chore";
    if (/^(?:dep|deps|bump)[:(]/i.test(firstLine)) return "dependencies";
  }

  return "other";
}

export interface FileStatItem {
  filename?: string;
  status?: string;
  changes?: number;
  additions?: number;
  deletions?: number;
}

export interface FileStats {
  total_files_changed?: number;
  lines_added?: number;
  lines_deleted?: number;
  truncated: boolean;
}

// Calculate file and line modification statistics from compare files. The GitHub
// compare API caps the files array at 300 items without pagination. When the
// limit is reached, statistics are omitted to avoid reporting partial sums.
export function calculateFileStats(
  files: FileStatItem[] | null | undefined,
  limit = 300
): FileStats {
  const list = Array.isArray(files) ? files : [];
  const effectiveLimit = !Number.isInteger(limit) || limit < 0 ? 300 : limit;
  if (list.length > 0 && list.length >= effectiveLimit) {
    return { truncated: true };
  }
  const sumSafeLineStats = (field: "additions" | "deletions"): number | undefined => {
    let sum = 0;
    let hasValidValue = false;
    for (const file of list) {
      if (file === null || typeof file !== "object") continue;
      const value = file[field];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
        hasValidValue = true;
        const next = sum + value;
        if (!Number.isSafeInteger(next)) return undefined;
        sum = next;
      }
    }
    return hasValidValue || list.length === 0 ? sum : undefined;
  };
  return {
    truncated: false,
    total_files_changed: list.length,
    lines_added: sumSafeLineStats("additions"),
    lines_deleted: sumSafeLineStats("deletions"),
  };
}

export function fileStatsWarning(files: FileStatItem[] | null | undefined): string | undefined {
  const stats = calculateFileStats(files);
  if (!stats.truncated) return undefined;
  return `Warning: File comparison was truncated at ${files?.length ?? 0} files due to GitHub API limits; file and line statistics may be incomplete.`;
}

export interface ReleaseItem {
  number: number;
  title: string;
  url: string;
  author: string;
}

export interface ReleaseContext {
  repository: string;
  from_tag: string;
  to_tag: string;
  stats: Record<string, number | undefined>;
  contributors: Array<{ login: string; commits: number; prs: number }>;
  breaking_changes: ReleaseItem[];
  features: ReleaseItem[];
  fixes: ReleaseItem[];
  docs: ReleaseItem[];
  chores?: ReleaseItem[];
  dependencies: ReleaseItem[];
  release_prs?: ReleaseItem[];
  other: ReleaseItem[];
  all_commits: Array<{ sha: string; message: string; author: string }>;
  warnings?: string[];
}

// Display N/A for unavailable, non-finite, fractional, or imprecise statistics.
export function formatStat(value: number | null | undefined): string | number {
  return value == null || !Number.isFinite(value) || !Number.isInteger(value) || !Number.isSafeInteger(value) || value < 0
    ? "N/A"
    : value;
}

export function renderItems(title: string, items: ReleaseItem[]): string[] {
  if (!items.length) return [];
  return [
    `### ${title}`,
    "",
    ...items.map((item) => `- [#${item.number}](${item.url}) ${item.title.replace(/\r?\n|\r/g, " ")} by @${item.author}`),
    "",
  ];
}

export function renderMarkdown(data: ReleaseContext): string {
  const stats = data.stats ?? {};
  const lines = [
    `# Release evidence for ${data.repository}`,
    "",
    `Range: \`${data.from_tag}...${data.to_tag}\``,
    "",
    "| Commits | Pull requests | Files changed | Lines added | Lines deleted | Contributors |",
    "|---:|---:|---:|---:|---:|---:|",
    `| ${formatStat(stats.total_commits)} | ${formatStat(stats.total_prs)} | ${formatStat(stats.total_files_changed)} | ${formatStat(stats.lines_added)} | ${formatStat(stats.lines_deleted)} | ${formatStat(stats.total_contributors)} |`,
    "",
  ];

  if (data.warnings?.length) {
    lines.push("## Warnings", "", ...data.warnings.map((warning) => `- ${warning}`), "");
  }

  lines.push("## Pull request evidence", "");
  lines.push(...renderItems("Breaking changes", data.breaking_changes));
  lines.push(...renderItems("Features", data.features));
  lines.push(...renderItems("Fixes", data.fixes));
  lines.push(...renderItems("Documentation", data.docs));
  lines.push(...renderItems("Chores", data.chores ?? []));
  lines.push(...renderItems("Dependencies", data.dependencies));
  lines.push(...renderItems("Release pull requests", data.release_prs ?? []));
  lines.push(...renderItems("Other", data.other));

  if (
    !data.breaking_changes.length &&
    !data.features.length &&
    !data.fixes.length &&
    !data.docs.length &&
    !(data.chores?.length ?? 0) &&
    !data.dependencies.length &&
    !(data.release_prs?.length ?? 0) &&
    !data.other.length
  ) {
    lines.push("No merged pull requests were associated with this range.", "");
  }

  lines.push("## Commit evidence", "");
  for (const commit of data.all_commits) {
    lines.push(`- \`${commit.sha}\` ${commit.message.replace(/\r?\n|\r/g, " ")} by ${commit.author}`);
  }
  lines.push("");

  return lines.join("\n");
}
