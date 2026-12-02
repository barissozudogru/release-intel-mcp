#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { createRequire } from "node:module";
import express from "express";
import {
  extractLinkedIssues,
  summarizeBody,
  categorizePRByLabels,
  calculateFileStats,
  fileStatsWarning,
} from "./logic.js";

const require = createRequire(import.meta.url);
const { version: VERSION } = require("../package.json");

const GITHUB_API = "https://api.github.com";
const githubOwnerSchema = z
  .string()
  .max(39)
  .regex(/^(?=.*[a-zA-Z0-9])[a-zA-Z0-9._-]+$/);
const githubRepoSchema = z
  .string()
  .max(100)
  .regex(/^(?=.*[a-zA-Z0-9])[a-zA-Z0-9._-]+$/);

const refSchema = z
  .string()
  .min(1)
  .refine((ref) => ref.trim() === ref, "Reference must not have surrounding whitespace")
  .refine((ref) => !ref.includes(":"), "Reference must not contain ':'")
  .refine((ref) => !ref.includes(".."), "Reference must not contain '..'")
  .refine((ref) => ref !== ".", "Reference must not be '.'")
  .refine((ref) => ref !== "@", "Reference must not be '@'")
  .refine((ref) => !ref.endsWith("."), "Reference must not end with '.'")
  .refine((ref) => ref.split("/").every((component) => !component.endsWith(".")), "Reference components must not end with '.'")
  .refine((ref) => !ref.split("/").some((component) => component.endsWith(".lock")), "Reference components must not end with '.lock'")
  .refine((ref) => !ref.endsWith("/"), "Reference must not end with '/'")
  .refine((ref) => !ref.includes("@{"), "Reference must not contain '@{'")
  .refine((ref) => !/\s/.test(ref), "Reference must not contain whitespace")
  .refine((ref) => ref.split("/").every((component) => component.length > 0), "Reference must not contain empty path components")
  .refine((ref) => ref.split("/").every((component) => !component.startsWith(".")), "Reference components must not start with '.'")
  .refine((ref) => !/[?*^~\[\\]/.test(ref), "Reference must not contain wildcard or revision operator characters")
  .refine((ref) => !/[\u0000-\u001F\u007F]/.test(ref), "Reference must not contain control characters");

// Fix #15: validate token at call-site (startup check is done in main())
function getToken(): string {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error("GITHUB_TOKEN environment variable is not set");
  }
  return token;
}

function githubHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${getToken()}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    // Fix #17: read version from package.json
    "User-Agent": `release-intel-mcp/${VERSION}`,
  };
}

// Fix #12: add 15 s timeout to every fetch
async function githubGet<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: githubHeaders(),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GitHub API error ${res.status} for ${url}: ${body}`);
  }
  return res.json() as Promise<T>;
}

// Fix #9: add maxPages guard to prevent infinite loops
async function githubGetPaginated<T>(url: string, maxPages = 100): Promise<T[]> {
  const results: T[] = [];
  let nextUrl: string | null = url;
  let page = 0;
  while (nextUrl) {
    if (page >= maxPages) {
      console.error(`githubGetPaginated: maxPages (${maxPages}) reached for ${url}, stopping early`);
      break;
    }
    // Fix #12: timeout on paginated calls too
    const response: Response = await fetch(nextUrl, {
      headers: githubHeaders(),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`GitHub API error ${response.status} for ${nextUrl}: ${body}`);
    }
    const data = (await response.json()) as T[];
    results.push(...data);
    const linkHeader: string = response.headers.get("link") ?? "";
    const nextMatch: RegExpMatchArray | null = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
    nextUrl = nextMatch ? nextMatch[1] : null;
    page++;
  }
  return results;
}

// Fix #2: concurrency limiter to avoid hitting rate limits with 250 simultaneous requests
async function batchAsync<T, R>(items: T[], fn: (item: T) => Promise<R>, concurrency = 10): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    results.push(...await Promise.all(batch.map(fn)));
  }
  return results;
}

interface GitHubCommit {
  sha: string;
  commit: {
    message: string;
    author: {
      name: string;
      email: string;
      date: string;
    } | null;
  } | null;
  author: {
    login: string;
  } | null;
  html_url: string;
}

// Fix #3: additions/deletions/changed_files/review_comments are not returned by the
// commits/{sha}/pulls summary endpoint: make them optional
interface GitHubPR {
  number: number;
  title: string;
  body: string | null;
  state: string;
  merged_at: string | null;
  html_url: string;
  user: {
    login: string;
  };
  labels?: Array<{ name: string }>;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  review_comments?: number;
  comments?: number;
  draft: boolean;
}

interface GitHubCompareResponse {
  commits: GitHubCommit[];
  files: Array<{ filename: string; status: string; changes: number; additions: number; deletions: number }>;
  ahead_by: number;
  behind_by: number;
  status: string;
  total_commits: number;
}

function commitAuthorName(commit: GitHubCommit): string {
  const name = commit?.commit?.author?.name;
  const login = commit.author?.login;
  return (typeof name === "string" ? name.trim() : "") || (typeof login === "string" ? login.trim() : "") || "unknown";
}

function commitAuthorLogin(commit: GitHubCommit): string {
  return (typeof commit.author?.login === "string" ? commit.author.login.trim() : "") || commitAuthorName(commit);
}

function pullRequestAuthorLogin(pr: Pick<GitHubPR, "user">): string {
  return (typeof pr.user?.login === "string" ? pr.user.login.trim() : "") || "unknown";
}

function pullRequestLabels(pr: Pick<GitHubPR, "labels">): string[] {
  return (Array.isArray(pr.labels) ? pr.labels : [])
    .filter((label): label is { name: string } =>
      typeof label === "object" && label !== null && typeof label.name === "string"
    )
    .map((label) => label.name);
}

function isValidPullRequestNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isUsableHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() !== value || value === "") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isValidMergedPullRequest(value: unknown): value is GitHubPR {
  if (value === null || typeof value !== "object") return false;
  const pr = value as GitHubPR;
  return isValidPullRequestNumber(pr.number) &&
    typeof pr.title === "string" &&
    pr.title.trim() !== "" &&
    isUsableHttpUrl(pr.html_url) &&
    pr.state === "closed" &&
    typeof pr.merged_at === "string" &&
    pr.merged_at.trim() !== "";
}

function validCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function isValidCommit(value: unknown): value is GitHubCommit {
  const sha = typeof value === "object" && value !== null ? (value as GitHubCommit).sha : undefined;
  return typeof sha === "string" && sha.trim() === sha && sha.length > 0 && !/\s/.test(sha);
}

function contributorKey(login: string): string {
  return login.toLowerCase();
}

function commitAuthorEmail(commit: GitHubCommit): string {
  return typeof commit?.commit?.author?.email === "string" ? commit.commit.author.email.trim() : "";
}

function commitAuthorDate(commit: GitHubCommit): string {
  const date = commit?.commit?.author?.date;
  return typeof date === "string" ? date : "";
}

function firstCommitLine(commit: GitHubCommit): string {
  const message = commit?.commit?.message;
  return typeof message === "string" ? message.split("\n")[0].trim() : "";
}

function mergeTimestamp(value: string | null): number {
  const dateMatch = value?.match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/);
  if (!dateMatch) {
    return Number.NEGATIVE_INFINITY;
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const daysInMonth = month === 2
    ? (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28)
    : [4, 6, 9, 11].includes(month) ? 30 : 31;
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth) {
    return Number.NEGATIVE_INFINITY;
  }
  const timestamp = Date.parse(value ?? "");
  return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
}

// Fix #17: use VERSION from package.json
const server = new McpServer(
  { name: "release-intel-mcp", version: VERSION },
  { capabilities: { logging: {} } }
);

// Tool 1: get_changes_between_refs
server.registerTool(
  "get_changes_between_refs",
  {
    title: "Get Changes Between Refs",
    description:
      "Get all commits between two git refs enriched with associated PR metadata, author information, and linked issues. Uses the GitHub compare API.",
    inputSchema: z.object({
      // Fix #11: validate owner/repo to safe characters
      owner: githubOwnerSchema.describe("GitHub repository owner (user or organization)"),
      repo: githubRepoSchema.describe("GitHub repository name"),
      base: refSchema.describe("Base ref (tag, branch, or commit SHA), the older point"),
      head: refSchema.describe("Head ref (tag, branch, or commit SHA), the newer point"),
    }),
  },
  async ({ owner, repo, base, head }) => {
    // Fix #8: wrap in try/catch and return structured error
    try {
      const compareUrl = `${GITHUB_API}/repos/${owner}/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
      const response = await githubGet<GitHubCompareResponse>(compareUrl);
      const comparison = response !== null && typeof response === "object"
        ? response
        : {} as GitHubCompareResponse;
      const compareCommits = Array.isArray(comparison.commits) ? comparison.commits : [];
      const commits = compareCommits.filter(isValidCommit);
      const totalCommits = validCount(comparison.total_commits);

      // Fix #1: detect truncated commits from GitHub 250-commit API limit
      const commitsTruncated = totalCommits !== undefined && totalCommits > compareCommits.length;
      const warnings: string[] = [];
      if (commitsTruncated) {
        warnings.push(
          `Warning: Only ${compareCommits.length} of ${totalCommits} commits were analyzed due to GitHub API limits.`
        );
      }
      const fileStats = Array.isArray(comparison.files)
        ? calculateFileStats(comparison.files)
        : undefined;
      const fileWarning = fileStats ? fileStatsWarning(comparison.files) : undefined;
      if (fileWarning) warnings.push(fileWarning);

      // Fix #10: track failed lookups to surface in output
      let failedLookups = 0;

      // Fix #2: use batchAsync instead of raw Promise.all
      const enrichedCommits = await batchAsync(commits, async (commit) => {
        let prNumber: number | null = null;
        let prTitle: string | null = null;
        let prLabels: string[] = [];
        let prBodySummary: string = "";
        let linkedIssues: number[] = [];

        try {
          const prs = await githubGet<GitHubPR[]>(
            `${GITHUB_API}/repos/${owner}/${repo}/commits/${commit.sha}/pulls`
          );
          // Fix #6: only pick merged PRs; no fallback to unmerged
          const mergedPR = prs.find(isValidMergedPullRequest) ?? null;
          if (mergedPR) {
            prNumber = mergedPR.number;
            prTitle = mergedPR.title;
            prLabels = pullRequestLabels(mergedPR);
            prBodySummary = summarizeBody(mergedPR.body);
            linkedIssues = extractLinkedIssues(mergedPR.body);
          }
        } catch (err) {
          // Fix #10: count and detect fatal status codes
          failedLookups++;
          const msg = err instanceof Error ? err.message : String(err);
          if (/GitHub API error (429|401|403)/.test(msg)) {
            // Re-throw so batchAsync bubbles it up and we stop processing
            throw err;
          }
        }

        const firstLine = firstCommitLine(commit);

        return {
          sha: commit.sha.slice(0, 8),
          sha_full: commit.sha,
          message: firstLine,
          author_name: commitAuthorName(commit),
          author_email: commitAuthorEmail(commit),
          author_login: typeof commit.author?.login === "string" ? commit.author.login.trim() || null : null,
          committed_at: commitAuthorDate(commit),
          commit_url: isUsableHttpUrl(commit.html_url) ? commit.html_url : null,
          pr_number: prNumber,
          pr_title: prTitle,
          pr_labels: prLabels,
          pr_body_summary: prBodySummary,
          linked_issues: linkedIssues,
        };
      }, 10);

      // Fix #10: append failed-lookup warning if any
      if (failedLookups > 0) {
        warnings.push(`${failedLookups} commit-to-PR lookups failed`);
      }

      const result: Record<string, unknown> = {
        base,
        head,
        repository: `${owner}/${repo}`,
        ...(typeof comparison.status === "string" ? { status: comparison.status } : {}),
        ahead_by: validCount(comparison.ahead_by),
        total_commits: totalCommits,
        files_changed: !fileStats || fileStats.truncated ? null : fileStats.total_files_changed ?? 0,
        commits: enrichedCommits,
      };

      if (warnings.length > 0) {
        result.warnings = warnings;
      }

      // Fix #18: compact JSON to save LLM context window
      const text = warnings.length > 0
        ? `${warnings.join("\n")}\n\n${JSON.stringify(result)}`
        : JSON.stringify(result);

      return {
        content: [{ type: "text" as const, text }],
      };
    } catch (err) {
      return {
        content: [{ type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
        isError: true,
      };
    }
  }
);

// Tool 2: get_pull_requests_in_range
server.registerTool(
  "get_pull_requests_in_range",
  {
    title: "Get Pull Requests in Range",
    description:
      "Get all merged pull requests between two refs with full metadata including labels, linked issues, review counts, and files changed. PRs are categorized by label into: breaking, feature, fix, docs, chore, dependencies, other.",
    inputSchema: z.object({
      // Fix #11: validate owner/repo
      owner: githubOwnerSchema.describe("GitHub repository owner (user or organization)"),
      repo: githubRepoSchema.describe("GitHub repository name"),
      base: refSchema.describe("Base ref (tag, branch, or commit SHA), the older point"),
      head: refSchema.describe("Head ref (tag, branch, or commit SHA), the newer point"),
    }),
  },
  async ({ owner, repo, base, head }) => {
    // Fix #8: wrap in try/catch
    try {
      const compareUrl = `${GITHUB_API}/repos/${owner}/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
      const response = await githubGet<GitHubCompareResponse>(compareUrl);
      const comparison = response !== null && typeof response === "object"
        ? response
        : {} as GitHubCompareResponse;
      const compareCommits = Array.isArray(comparison.commits) ? comparison.commits : [];
      const commits = compareCommits.filter(isValidCommit);
      const totalCommits = validCount(comparison.total_commits);

      // Fix #1: detect truncation
      const warnings: string[] = [];
      if (totalCommits !== undefined && totalCommits > compareCommits.length) {
        warnings.push(
          `Warning: Only ${compareCommits.length} of ${totalCommits} commits were analyzed due to GitHub API limits.`
        );
      }

      // Fix #10: track failed lookups
      let failedLookups = 0;

      // Collect PRs associated with each commit; track which SHAs have a merged PR
      const prMap = new Map<number, GitHubPR>();
      const commitShasWithPR = new Set<string>();
      const commitShasWithSuccessfulLookup = new Set<string>();

      // Fix #2: batchAsync instead of Promise.all
      await batchAsync(commits, async (commit) => {
        try {
          const prs = await githubGet<GitHubPR[]>(
            `${GITHUB_API}/repos/${owner}/${repo}/commits/${commit.sha}/pulls`
          );
          if (!Array.isArray(prs)) {
            throw new Error("GitHub PR lookup returned a non-array response");
          }
          for (const pr of prs) {
            if (isValidMergedPullRequest(pr)) {
              commitShasWithPR.add(commit.sha);
              if (!prMap.has(pr.number)) {
                prMap.set(pr.number, pr);
              }
            }
          }
          commitShasWithSuccessfulLookup.add(commit.sha);
        } catch (err) {
          // Fix #10: count failures; break on fatal codes
          failedLookups++;
          const msg = err instanceof Error ? err.message : String(err);
          if (/GitHub API error (429|401|403)/.test(msg)) {
            throw err;
          }
        }
      }, 10);

      if (failedLookups > 0) {
        warnings.push(`${failedLookups} commit-to-PR lookups failed`);
      }

      // Categorize PRs
      const categories: Record<string, typeof enrichedPRs> = {
        breaking: [],
        feature: [],
        fix: [],
        docs: [],
        chore: [],
        dependencies: [],
        release: [],
        other: [],
      };

      const enrichedPRs = Array.from(prMap.values()).map((pr) => {
        const labels = pullRequestLabels(pr);
        // Fix #14: pass first commit message for conventional commit fallback (title is closest available here)
        const category = categorizePRByLabels(labels, pr.title);
        return {
          number: pr.number,
          title: pr.title,
          url: pr.html_url,
          // Fix #7: use PR author (pr.user.login), not commit author
          author: pullRequestAuthorLogin(pr),
          merged_at: pr.merged_at,
          labels,
          category,
          body_summary: summarizeBody(pr.body),
          linked_issues: extractLinkedIssues(pr.body),
          // Fix #3: guard with ?? 0 for fields absent in summary response
          additions: validCount(pr.additions) ?? 0,
          deletions: validCount(pr.deletions) ?? 0,
          changed_files: validCount(pr.changed_files) ?? 0,
          review_comments: validCount(pr.review_comments) ?? 0,
          total_comments: validCount(pr.comments) ?? 0,
        };
      });

      // Sort by merged_at descending
      enrichedPRs.sort((a, b) => {
        const aTime = mergeTimestamp(a.merged_at);
        const bTime = mergeTimestamp(b.merged_at);
        return bTime - aTime || a.number - b.number;
      });

      for (const pr of enrichedPRs) {
        categories[pr.category].push(pr);
      }

      // Bug fix: categorize commits that have no associated merged PR (direct pushes)
      const directCommits = commits.filter(
        (c) => commitShasWithSuccessfulLookup.has(c.sha) && !commitShasWithPR.has(c.sha)
      );
      const directCommitObjects = directCommits.map((commit) => {
        const firstLine = firstCommitLine(commit);
        const category = categorizePRByLabels([], firstLine);
        const obj = {
          sha: commit.sha.slice(0, 8),
          sha_full: commit.sha,
          message: firstLine,
          author: commitAuthorLogin(commit),
          committed_at: commitAuthorDate(commit),
          commit_url: isUsableHttpUrl(commit.html_url) ? commit.html_url : null,
          category,
          is_direct_commit: true,
        };
        categories[category].push(obj as unknown as typeof enrichedPRs[0]);
        return obj;
      });

      const pullRequestStats = {
        breaking: enrichedPRs.filter((pr) => pr.category === "breaking").length,
        features: enrichedPRs.filter((pr) => pr.category === "feature").length,
        fixes: enrichedPRs.filter((pr) => pr.category === "fix").length,
        docs: enrichedPRs.filter((pr) => pr.category === "docs").length,
        chores: enrichedPRs.filter((pr) => pr.category === "chore").length,
        dependencies: enrichedPRs.filter((pr) => pr.category === "dependencies").length,
        releases: enrichedPRs.filter((pr) => pr.category === "release").length,
        other: enrichedPRs.filter((pr) => pr.category === "other").length,
      };

      // Keep pull-request category counts separate from direct commit evidence.
      const result: Record<string, unknown> = {
        repository: `${owner}/${repo}`,
        base,
        head,
        total_prs: enrichedPRs.length,
        total_commits_in_range: totalCommits,
        stats: {
          ...pullRequestStats,
          direct_commits: directCommitObjects.length,
        },
        categorized: categories,
      };

      if (warnings.length > 0) {
        result.warnings = warnings;
      }

      // Fix #18: compact JSON
      const text = warnings.length > 0
        ? `${warnings.join("\n")}\n\n${JSON.stringify(result)}`
        : JSON.stringify(result);

      return {
        content: [{ type: "text" as const, text }],
      };
    } catch (err) {
      return {
        content: [{ type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
        isError: true,
      };
    }
  }
);

// Tool 3: get_release_summary
server.registerTool(
  "get_release_summary",
  {
    title: "Get Release Summary",
    description:
      "Generate a structured release context object ready for AI synthesis into release notes. Combines commit data, PR metadata, linked issues, contributor list, and aggregate statistics for the range between two tags.",
    inputSchema: z.object({
      // Fix #11: validate owner/repo
      owner: githubOwnerSchema.describe("GitHub repository owner (user or organization)"),
      repo: githubRepoSchema.describe("GitHub repository name"),
      from_tag: refSchema.describe("The previous release tag (base / older ref)"),
      to_tag: refSchema.describe("The new release tag or HEAD (head / newer ref)"),
    }),
  },
  async ({ owner, repo, from_tag, to_tag }) => {
    // Fix #8: wrap in try/catch
    try {
      const compareUrl = `${GITHUB_API}/repos/${owner}/${repo}/compare/${encodeURIComponent(from_tag)}...${encodeURIComponent(to_tag)}`;
      const response = await githubGet<GitHubCompareResponse>(compareUrl);
      const comparison = response !== null && typeof response === "object"
        ? response
        : {} as GitHubCompareResponse;
      const compareCommits = Array.isArray(comparison.commits) ? comparison.commits : [];
      const commits = compareCommits.filter(isValidCommit);
      const totalCommits = validCount(comparison.total_commits);

      // Fix #1: detect truncation
      const warnings: string[] = [];
      if (totalCommits !== undefined && totalCommits > compareCommits.length) {
        warnings.push(
          `Warning: Only ${compareCommits.length} of ${totalCommits} commits were analyzed due to GitHub API limits.`
        );
      }

      const contributorMap = new Map<string, { login: string; name: string; commits: number; prs: number }>();
      const prMap = new Map<number, GitHubPR & { linked_issues: number[]; body_summary: string; category: string; first_commit_message: string }>();

      // Fix #10: track failures
      let failedLookups = 0;

      // Fix #2: batchAsync instead of Promise.all
      await batchAsync(commits, async (commit) => {
        const rawLogin = commit.author?.login;
        const login = (typeof rawLogin === "string" ? rawLogin.trim() : "") || commitAuthorEmail(commit) || commitAuthorName(commit).trim() || "unknown";
        const name = commitAuthorName(commit);
        const firstCommitMessage = firstCommitLine(commit);

        const key = contributorKey(login);
        const existing = contributorMap.get(key);
        if (existing) {
          existing.commits += 1;
        } else {
          contributorMap.set(key, { login, name, commits: 1, prs: 0 });
        }

        try {
          const prs = await githubGet<GitHubPR[]>(
            `${GITHUB_API}/repos/${owner}/${repo}/commits/${commit.sha}/pulls`
          );
          if (!Array.isArray(prs)) {
            throw new Error("GitHub PR lookup returned a non-array response");
          }
          for (const pr of prs) {
            if (isValidMergedPullRequest(pr) && !prMap.has(pr.number)) {
              const labels = pullRequestLabels(pr);
              prMap.set(pr.number, {
                ...pr,
                linked_issues: extractLinkedIssues(pr.body),
                body_summary: summarizeBody(pr.body),
                // Categorise by the PR's own title, matching
                // get_pull_requests_in_range. Passing the associated commit
                // message made a PR's category depend on which commit happened
                // to surface it during iteration, so the two tools disagreed
                // about the same PR.
                category: categorizePRByLabels(labels, pr.title),
                first_commit_message: firstCommitMessage,
              });
              // Fix #7: PR count goes to PR author, not commit author
              const prAuthorLogin = pullRequestAuthorLogin(pr);
              const prContributor = contributorMap.get(contributorKey(prAuthorLogin));
              if (prContributor) {
                prContributor.prs += 1;
              } else {
                // PR author may not appear in commits, add them
                contributorMap.set(contributorKey(prAuthorLogin), { login: prAuthorLogin, name: prAuthorLogin, commits: 0, prs: 1 });
              }
            }
          }
        } catch (err) {
          // Fix #10: count failures; break on fatal codes
          failedLookups++;
          const msg = err instanceof Error ? err.message : String(err);
          if (/GitHub API error (429|401|403)/.test(msg)) {
            throw err;
          }
        }
      }, 10);

      if (failedLookups > 0) {
        warnings.push(`${failedLookups} commit-to-PR lookups failed`);
      }

      const allPRs = Array.from(prMap.values());
      allPRs.sort((a, b) => {
        const aTime = mergeTimestamp(a.merged_at);
        const bTime = mergeTimestamp(b.merged_at);
        return bTime - aTime || a.number - b.number;
      });

      const breaking = allPRs.filter((pr) => pr.category === "breaking");
      const features = allPRs.filter((pr) => pr.category === "feature");
      const fixes = allPRs.filter((pr) => pr.category === "fix");
      const docs = allPRs.filter((pr) => pr.category === "docs");
      const chores = allPRs.filter((pr) => pr.category === "chore");
      const dependencies = allPRs.filter((pr) => pr.category === "dependencies");
      const releases = allPRs.filter((pr) => pr.category === "release");
      const other = allPRs.filter((pr) => pr.category === "other");

      // The /commits/{sha}/pulls endpoint does not return additions or deletions
      // (see GitHubPR above), so summing pr.additions is always 0. Use the Compare
      // API per-file totals, which are populated. When the comparison reaches the
      // GitHub API limit of 300 files, the file list is truncated, so omit file
      // and line statistics rather than returning partial counts.
      const compareFiles = comparison.files;
      const fileStats = Array.isArray(compareFiles)
        ? calculateFileStats(compareFiles)
        : { truncated: false, total_files_changed: undefined, lines_added: undefined, lines_deleted: undefined };
      if (fileStats.truncated) {
        warnings.push(
          `Warning: File comparison was truncated at ${compareFiles.length} files due to GitHub API limits; file and line statistics are omitted.`
        );
      }

      const allLinkedIssues = Array.from(
        new Set(allPRs.flatMap((pr) => pr.linked_issues))
      );

      const contributors = Array.from(contributorMap.values()).sort(
        (a, b) =>
          b.commits - a.commits ||
          (a.login < b.login ? -1 : a.login > b.login ? 1 : 0)
      );

      const formatPR = (pr: (typeof allPRs)[0]) => ({
        number: pr.number,
        title: pr.title,
        url: pr.html_url,
        // Fix #7: use PR author login
        author: pullRequestAuthorLogin(pr),
        merged_at: pr.merged_at,
        labels: pullRequestLabels(pr),
        body_summary: pr.body_summary,
        linked_issues: pr.linked_issues,
        // Fix #3: guard with ?? 0
        changed_files: validCount(pr.changed_files) ?? 0,
      });

      // Fix #13: include other count in stats
      const result: Record<string, unknown> = {
        repository: `${owner}/${repo}`,
        from_tag,
        to_tag,
        generated_at: new Date().toISOString(),
        stats: {
          total_commits: totalCommits,
          total_prs: allPRs.length,
          ...(fileStats.truncated
            ? {}
            : {
                total_files_changed: fileStats.total_files_changed,
                lines_added: fileStats.lines_added,
                lines_deleted: fileStats.lines_deleted,
              }),
          total_contributors: contributors.length,
          linked_issues: allLinkedIssues.length,
          breaking_changes: breaking.length,
          new_features: features.length,
          bug_fixes: fixes.length,
          docs_changes: docs.length,
          chores: chores.length,
          dependency_updates: dependencies.length,
          release_prs: releases.length,
          other: other.length,
        },
        contributors,
        breaking_changes: breaking.map(formatPR),
        features: features.map(formatPR),
        fixes: fixes.map(formatPR),
        docs: docs.map(formatPR),
        chores: chores.map(formatPR),
        dependencies: dependencies.map(formatPR),
        release_prs: releases.map(formatPR),
        other: other.map(formatPR),
        linked_issues: allLinkedIssues,
        all_commits: commits.map((c) => ({
          sha: c.sha.slice(0, 8),
          message: firstCommitLine(c),
          author: commitAuthorLogin(c),
          date: commitAuthorDate(c),
        })),
      };

      if (warnings.length > 0) {
        result.warnings = warnings;
      }

      // Fix #18: compact JSON
      const text = warnings.length > 0
        ? `${warnings.join("\n")}\n\n${JSON.stringify(result)}`
        : JSON.stringify(result);

      return {
        content: [{ type: "text" as const, text }],
      };
    } catch (err) {
      return {
        content: [{ type: "text" as const, text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
        isError: true,
      };
    }
  }
);

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    process.stdout.write([
      'release-intel-mcp - auditable GitHub release evidence over MCP',
      '',
      'Usage:',
      '  release-intel-mcp            Start the stdio MCP server',
      '  release-intel-mcp --http     Start the HTTP transport',
      '',
      'Source and documentation:',
      '  https://github.com/barissozudogru/release-intel-mcp',
      '',
    ].join('\n'));
    return;
  }

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    process.stderr.write('Warning: GITHUB_TOKEN not set. All tool calls will fail.\n');
  }

  const useHttp = process.argv.includes('--http') || (process.env.TRANSPORT ?? '').toLowerCase() === 'http';

  if (useHttp) {
    const app = express();
    app.use(express.json());
    const configuredPort = process.env.PORT || '3000';
    if (!/^\d+$/.test(configuredPort)) {
      throw new Error('PORT must be a whole number between 0 and 65535');
    }
    const port = Number(configuredPort);
    if (!Number.isSafeInteger(port) || port > 65535) {
      throw new Error('PORT must be a whole number between 0 and 65535');
    }

    app.post('/mcp', async (req, res) => {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });

    app.get('/health', (_req, res) => {
      res.json({ status: 'ok', server: 'release-intel-mcp', version: VERSION });
    });

    app.listen(port, () => {
      process.stderr.write(`release-intel-mcp v${VERSION} listening on http://0.0.0.0:${port}/mcp\n`);
    });
  } else {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write(`release-intel-mcp v${VERSION} running on stdio\n`);
  }
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
