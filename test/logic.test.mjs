import { test } from "node:test";
import assert from "node:assert/strict";

import {
  extractLinkedIssues,
  summarizeBody,
  categorizePRByLabels,
  calculateFileStats,
  fileStatsWarning,
  formatStat,
  renderMarkdown,
} from "../dist/logic.js";

test("extractLinkedIssues returns an empty array for null or empty bodies", () => {
  assert.deepEqual(extractLinkedIssues(null), []);
  assert.deepEqual(extractLinkedIssues(""), []);
});

test("extractLinkedIssues ignores non-string runtime values", () => {
  assert.deepEqual(extractLinkedIssues(42), []);
});

test("summarizeBody ignores non-string runtime values", () => {
  assert.equal(summarizeBody(42), "");
});

test("extractLinkedIssues picks up close/fix/resolve keywords", () => {
  assert.deepEqual(extractLinkedIssues("closes #123"), [123]);
  assert.deepEqual(extractLinkedIssues("Fixes #456 and resolves #789"), [456, 789]);
  assert.deepEqual(extractLinkedIssues("CLOSES #5"), [5]);
  assert.deepEqual(extractLinkedIssues("fixes: #99"), [99]);
  assert.deepEqual(extractLinkedIssues("Resolves: #100"), [100]);
});

test("extractLinkedIssues accepts a closing keyword with no space after its colon", () => {
  assert.deepEqual(extractLinkedIssues("Closes:#123"), [123]);
});

test("extractLinkedIssues collects grouped references after one closing keyword", () => {
  assert.deepEqual(extractLinkedIssues("Closes #12, #34 and owner/repository#56"), [12, 34, 56]);
});

test("extractLinkedIssues collects grouped references with an Oxford comma", () => {
  assert.deepEqual(extractLinkedIssues("Closes #12, #34, and #56"), [12, 34, 56]);
});

test("extractLinkedIssues follows full issue and PR URLs", () => {
  assert.deepEqual(
    extractLinkedIssues("resolves https://github.com/owner/repo/issues/42"),
    [42]
  );
  assert.deepEqual(
    extractLinkedIssues("closes https://github.com/owner/repo/pull/123"),
    [123]
  );
});

test("extractLinkedIssues accepts valid URL paths after the issue number", () => {
  assert.deepEqual(
    extractLinkedIssues("resolves https://github.com/owner/repo/issues/42/comments"),
    [42]
  );
  assert.deepEqual(
    extractLinkedIssues("closes https://github.com/owner/repo/pull/123/files"),
    [123]
  );
});

test("extractLinkedIssues keeps grouped references after a URL path suffix", () => {
  assert.deepEqual(
    extractLinkedIssues(
      "closes https://github.com/owner/repo/issues/42/comments and #43"
    ),
    [42, 43]
  );
});

test("extractLinkedIssues keeps grouped references after a URL query suffix", () => {
  assert.deepEqual(
    extractLinkedIssues(
      "closes https://github.com/owner/repo/issues/42?notification=1 and #43"
    ),
    [42, 43]
  );
});

test("extractLinkedIssues follows cross-repository issue references", () => {
  assert.deepEqual(extractLinkedIssues("Fixes owner/repository#123"), [123]);
});

test("extractLinkedIssues deduplicates repeated references", () => {
  assert.deepEqual(extractLinkedIssues("closes #1 and also fixes #1"), [1]);
});

test("extractLinkedIssues ignores bare #numbers without a closing keyword", () => {
  // Regression guard for the old overly broad /#(\d+)/g pattern.
  assert.deepEqual(extractLinkedIssues("see #100 for context"), []);
});

test("extractLinkedIssues ignores closing references inside HTML comments", () => {
  assert.deepEqual(extractLinkedIssues("<!-- closes #123 -->"), []);
});

test("extractLinkedIssues ignores closing references inside unterminated HTML comments", () => {
  assert.deepEqual(extractLinkedIssues("<!-- closes #123"), []);
});

test("extractLinkedIssues ignores issue-like numbers embedded in words", () => {
  assert.deepEqual(extractLinkedIssues("fixes #123abc and resolves owner/repo#45-beta"), []);
});

test("extractLinkedIssues ignores issue-like numbers followed by a path separator", () => {
  assert.deepEqual(extractLinkedIssues("closes #123/extra and fixes owner/repo#45/details"), []);
});

test("extractLinkedIssues ignores adjacent issue references without a separator", () => {
  assert.deepEqual(extractLinkedIssues("closes #123#456"), []);
});

test("extractLinkedIssues ignores issue-like numbers embedded in Unicode words", () => {
  assert.deepEqual(extractLinkedIssues("fixes #123éclair and resolves owner/repo#45東京"), []);
});

test("extractLinkedIssues ignores issue numbers outside the safe integer range", () => {
  assert.deepEqual(extractLinkedIssues(`closes #${"9".repeat(400)}`), []);
});

test("extractLinkedIssues ignores closing keywords embedded in words", () => {
  assert.deepEqual(extractLinkedIssues("prefixes #123 and unfixes #456"), []);
});

test("categorizePRByLabels maps common GitHub labels", () => {
  assert.equal(categorizePRByLabels(["breaking"]), "breaking");
  assert.equal(categorizePRByLabels(["breaking-change"]), "breaking");
  assert.equal(categorizePRByLabels(["breaking change"]), "breaking");
  assert.equal(categorizePRByLabels(["enhancement"]), "feature");
  assert.equal(categorizePRByLabels(["bug"]), "fix");
  assert.equal(categorizePRByLabels(["fixed"]), "fix");
  assert.equal(categorizePRByLabels(["documentation"]), "docs");
  assert.equal(categorizePRByLabels(["dependencies"]), "dependencies");
  assert.equal(categorizePRByLabels(["chore"]), "chore");
});

test("categorizePRByLabels ignores surrounding label whitespace", () => {
  assert.equal(categorizePRByLabels([" breaking change "]), "breaking");
  assert.equal(categorizePRByLabels(["  bug  "]), "fix");
});

test("categorizePRByLabels avoids false positives from substrings", () => {
  assert.equal(categorizePRByLabels(["suffix"]), "other");
  assert.equal(categorizePRByLabels(["featureé"]), "other");
  assert.equal(categorizePRByLabels(["feature\u0301"]), "other");
  assert.equal(categorizePRByLabels(["defeat"]), "other");
  assert.equal(categorizePRByLabels(["docker"]), "other");
  assert.equal(categorizePRByLabels(["deploy"]), "other");
  assert.equal(categorizePRByLabels(["breaking-other"]), "other");
  assert.equal(categorizePRByLabels(["not breaking"]), "other");
  assert.equal(categorizePRByLabels(["non-breaking"]), "other");
});

test("categorizePRByLabels ignores explicitly negated category labels", () => {
  assert.equal(categorizePRByLabels(["not-a-bug"]), "other");
  assert.equal(categorizePRByLabels(["not-a-feature"]), "other");
  assert.equal(categorizePRByLabels(["not-docs"]), "other");
  assert.equal(categorizePRByLabels(["not:bug"]), "other");
});

test("categorizePRByLabels ignores malformed label entries", () => {
  assert.equal(categorizePRByLabels(["bug", undefined]), "fix");
});

test("categorizePRByLabels handles a malformed label list", () => {
  assert.equal(categorizePRByLabels(null, "random commit message"), "other");
  assert.equal(categorizePRByLabels(undefined, "feat: add login"), "feature");
});

test("categorizePRByLabels ignores a malformed commit message", () => {
  assert.equal(categorizePRByLabels([], 42), "other");
});

test("categorizePRByLabels falls back to conventional commit prefixes", () => {
  assert.equal(categorizePRByLabels([], "feat: add login"), "feature");
  assert.equal(categorizePRByLabels([], "fix: null crash"), "fix");
  assert.equal(categorizePRByLabels([], "docs: update readme"), "docs");
  assert.equal(categorizePRByLabels([], "chore: tidy scripts"), "chore");
  assert.equal(categorizePRByLabels([], "deps: bump zod"), "dependencies");
  assert.equal(categorizePRByLabels([], "feat!: drop legacy api"), "breaking");
  assert.equal(categorizePRByLabels([], "feat(auth)!: remove old login"), "breaking");
  assert.equal(categorizePRByLabels([], "BREAKING-CHANGE: remove old login"), "breaking");
  assert.equal(categorizePRByLabels([], "perf: reduce startup time"), "feature");
});

test("categorizePRByLabels recognizes dependency-scoped build commits", () => {
  assert.equal(categorizePRByLabels([], "build(deps): bump zod"), "dependencies");
  assert.equal(categorizePRByLabels([], "build(dependencies): bump zod"), "dependencies");
});

test("categorizePRByLabels trims conventional commit prefixes", () => {
  assert.equal(categorizePRByLabels([], "  feat: add login"), "feature");
});

test("categorizePRByLabels does not treat an embedded breaking-change phrase as a prefix", () => {
  assert.equal(
    categorizePRByLabels([], "docs: explain the BREAKING CHANGE: migration note"),
    "docs"
  );
});

test("categorizePRByLabels returns other when nothing matches", () => {
  assert.equal(categorizePRByLabels([], "random commit message"), "other");
  assert.equal(categorizePRByLabels(["good first issue"], "no prefix here"), "other");
});

test("summarizeBody returns an empty string for null or empty input", () => {
  assert.equal(summarizeBody(null), "");
  assert.equal(summarizeBody(""), "");
});

test("summarizeBody passes short bodies through untouched", () => {
  assert.equal(summarizeBody("short body"), "short body");
});

test("summarizeBody truncates long bodies with an ellipsis", () => {
  const result = summarizeBody("a".repeat(400));
  assert.equal(result.length, 303);
  assert.ok(result.endsWith("..."));
});

test("summarizeBody never exceeds a small custom maximum", () => {
  for (const [body, maxLength, expected] of [["abcdef", 2, "ab"], ["abcdef", 3.5, "abc"], ["a".repeat(30), 4, "a..."], ["a".repeat(30), 10, "aaaaaaa..."]]) {
    const result = summarizeBody(body, maxLength);
    assert.equal(result, expected);
    assert.ok(result.length <= maxLength);
  }
});

test("summarizeBody does not split surrogate pairs while truncating", () => {
  const result = summarizeBody("😀😀😀", 4);
  assert.equal(result, "...");
  assert.doesNotMatch(result, /[\uD800-\uDFFF]/);
});

test("summarizeBody uses the default limit for a NaN maximum", () => {
  assert.equal(summarizeBody("a".repeat(400), Number.NaN), `${"a".repeat(300)}...`);
});

test("summarizeBody uses the default limit for a negative maximum", () => {
  assert.equal(summarizeBody("a".repeat(400), -1), `${"a".repeat(300)}...`);
});

test("summarizeBody uses the default limit for an infinite maximum", () => {
  assert.equal(
    summarizeBody("a".repeat(400), Number.POSITIVE_INFINITY),
    `${"a".repeat(300)}...`
  );
});

test("summarizeBody preserves the custom result length for an explicit null maximum", () => {
  assert.equal(summarizeBody("a".repeat(400), null), `${"a".repeat(297)}...`);
});

test("summarizeBody strips HTML comments and normalizes line endings", () => {
  const result = summarizeBody("hello <!-- secret --> world\r\nsecond");
  assert.ok(!result.includes("secret"));
  assert.ok(result.includes("hello"));
  assert.ok(result.includes("world"));
  assert.ok(result.includes("\n"));
  assert.ok(!result.includes("\r"));
});

test("summarizeBody strips unterminated HTML comments", () => {
  assert.equal(summarizeBody("visible <!-- secret"), "visible");
});

test("summarizeBody normalizes lone carriage returns", () => {
  assert.equal(summarizeBody("first\rsecond"), "first\nsecond");
});

test("release PRs are categorized as releases, not fixes", () => {
  // PR "release: 0.122.0" with label "autorelease: tagged" was reported as a
  // bug fix by get_release_summary and as "other" by get_pull_requests_in_range.
  assert.equal(
    categorizePRByLabels(["autorelease: tagged"], "release: 0.122.0"),
    "release"
  );
  assert.equal(categorizePRByLabels([], "release: 1.4.0"), "release");
  assert.equal(categorizePRByLabels([], "chore(release): 1.4.0"), "release");
  assert.equal(categorizePRByLabels(["release-please"], "anything"), "release");
  assert.equal(categorizePRByLabels(["release"], "ordinary title"), "release");
});

test("ordinary PRs are unaffected by the release rule", () => {
  assert.equal(categorizePRByLabels([], "fix: handle empty input"), "fix");
  assert.equal(categorizePRByLabels([], "feat: add retry"), "feature");
  assert.equal(categorizePRByLabels(["bug"], "something"), "fix");
  assert.equal(categorizePRByLabels(["not-autorelease"], "something"), "other");
  assert.equal(categorizePRByLabels(["release-please-disabled"], "something"), "other");
  // "released" is not "release"
  assert.equal(categorizePRByLabels([], "docs: document released versions"), "docs");
});

test("fileStatsWarning says truncated statistics are omitted", () => {
  const warning = fileStatsWarning(Array.from({ length: 300 }, () => ({})));
  assert.equal(
    warning,
    "Warning: File comparison was truncated at 300 files due to GitHub API limits; file and line statistics are omitted."
  );
});

test("calculateFileStats computes addition, deletion, and file counts when under the limit", () => {
  const files = [
    { filename: "a.ts", additions: 10, deletions: 2 },
    { filename: "b.ts", additions: 5, deletions: 1 },
  ];
  const stats = calculateFileStats(files);
  assert.equal(stats.truncated, false);
  assert.equal(stats.total_files_changed, 2);
  assert.equal(stats.lines_added, 15);
  assert.equal(stats.lines_deleted, 3);
});

test("calculateFileStats flags truncation and omits counts when files reach or exceed the limit", () => {
  const files = Array.from({ length: 300 }, (_, i) => ({
    filename: `file_${i}.txt`,
    additions: 10,
    deletions: 5,
  }));
  const stats = calculateFileStats(files);
  assert.equal(stats.truncated, true);
  assert.equal(stats.total_files_changed, undefined);
  assert.equal(stats.lines_added, undefined);
  assert.equal(stats.lines_deleted, undefined);
});

test("calculateFileStats handles empty or null file lists", () => {
  const empty = calculateFileStats([]);
  assert.equal(empty.truncated, false);
  assert.equal(empty.total_files_changed, 0);
  assert.equal(empty.lines_added, 0);
  assert.equal(empty.lines_deleted, 0);

  const fromNull = calculateFileStats(null);
  assert.equal(fromNull.truncated, false);
  assert.equal(fromNull.total_files_changed, 0);
  assert.equal(fromNull.lines_added, 0);
  assert.equal(fromNull.lines_deleted, 0);
});

test("calculateFileStats treats a malformed top-level file list as empty", () => {
  const stats = calculateFileStats({});
  assert.deepEqual(stats, {
    truncated: false,
    total_files_changed: 0,
    lines_added: 0,
    lines_deleted: 0,
  });
});

test("calculateFileStats does not mark an empty list truncated at a zero limit", () => {
  const stats = calculateFileStats([], 0);
  assert.equal(stats.truncated, false);
  assert.equal(stats.total_files_changed, 0);
  assert.equal(stats.lines_added, 0);
  assert.equal(stats.lines_deleted, 0);
});

test("calculateFileStats uses the default limit when the custom limit is NaN", () => {
  const files = Array.from({ length: 300 }, () => ({ additions: 1, deletions: 1 }));
  const stats = calculateFileStats(files, Number.NaN);
  assert.equal(stats.truncated, true);
  assert.equal(stats.total_files_changed, undefined);
  assert.equal(stats.lines_added, undefined);
  assert.equal(stats.lines_deleted, undefined);
});

test("calculateFileStats uses the default limit for a negative custom limit", () => {
  const files = [{ additions: 1, deletions: 1 }];
  const stats = calculateFileStats(files, -1);
  assert.equal(stats.truncated, false);
  assert.equal(stats.total_files_changed, 1);
  assert.equal(stats.lines_added, 1);
  assert.equal(stats.lines_deleted, 1);
});

test("calculateFileStats uses the default limit for an infinite custom limit", () => {
  const files = Array.from({ length: 300 }, () => ({ additions: 1, deletions: 1 }));
  const stats = calculateFileStats(files, Number.POSITIVE_INFINITY);
  assert.equal(stats.truncated, true);
  assert.equal(stats.total_files_changed, undefined);
  assert.equal(stats.lines_added, undefined);
  assert.equal(stats.lines_deleted, undefined);
});

test("calculateFileStats uses the default limit for a fractional custom limit", () => {
  const stats = calculateFileStats(
    [{ additions: 1, deletions: 1 }, { additions: 2, deletions: 3 }],
    1.5
  );
  assert.equal(stats.truncated, false);
  assert.equal(stats.total_files_changed, 2);
  assert.equal(stats.lines_added, 3);
  assert.equal(stats.lines_deleted, 4);
});

test("calculateFileStats ignores non-finite per-file line counts", () => {
  const stats = calculateFileStats([
    { additions: Number.NaN, deletions: Number.POSITIVE_INFINITY },
    { additions: 4, deletions: 2 },
  ]);
  assert.equal(stats.lines_added, 4);
  assert.equal(stats.lines_deleted, 2);
});

test("calculateFileStats ignores malformed file entries", () => {
  const stats = calculateFileStats([
    null,
    undefined,
    7,
    "malformed",
    { additions: 4, deletions: 2 },
  ]);
  assert.equal(stats.total_files_changed, 5);
  assert.equal(stats.lines_added, 4);
  assert.equal(stats.lines_deleted, 2);
});

test("calculateFileStats omits totals when every line count is malformed", () => {
  const stats = calculateFileStats([
    { filename: "a.ts", additions: "unknown", deletions: null },
  ]);
  assert.equal(stats.total_files_changed, 1);
  assert.equal(stats.lines_added, undefined);
  assert.equal(stats.lines_deleted, undefined);
});

test("calculateFileStats ignores negative per-file line counts", () => {
  const stats = calculateFileStats([
    { additions: -3, deletions: -2 },
    { additions: 4, deletions: 1 },
  ]);
  assert.equal(stats.lines_added, 4);
  assert.equal(stats.lines_deleted, 1);
});

test("calculateFileStats ignores fractional per-file line counts", () => {
  const stats = calculateFileStats([
    { additions: 2.5, deletions: 1.25 },
    { additions: 4, deletions: 1 },
  ]);
  assert.equal(stats.lines_added, 4);
  assert.equal(stats.lines_deleted, 1);
});

test("calculateFileStats omits line totals that exceed safe integer precision", () => {
  const stats = calculateFileStats([
    { additions: Number.MAX_SAFE_INTEGER, deletions: Number.MAX_SAFE_INTEGER },
    { additions: 1, deletions: 1 },
  ]);
  assert.equal(stats.lines_added, undefined);
  assert.equal(stats.lines_deleted, undefined);
});

test("formatStat returns N/A for null or undefined and preserves numbers including zero", () => {
  assert.equal(formatStat(undefined), "N/A");
  assert.equal(formatStat(null), "N/A");
  assert.equal(formatStat(0), 0);
  assert.equal(formatStat(42), 42);
});

test("formatStat returns N/A for non-finite statistics", () => {
  assert.equal(formatStat(Number.NaN), "N/A");
  assert.equal(formatStat(Number.POSITIVE_INFINITY), "N/A");
  assert.equal(formatStat(Number.NEGATIVE_INFINITY), "N/A");
});

test("formatStat returns N/A for unsafe integer statistics", () => {
  assert.equal(formatStat(Number.MAX_SAFE_INTEGER + 1), "N/A");
});

test("formatStat returns N/A for fractional statistics", () => {
  assert.equal(formatStat(1.5), "N/A");
});

test("formatStat returns N/A for negative count statistics", () => {
  assert.equal(formatStat(-1), "N/A");
});

test("renderMarkdown formats release evidence table with numbers when file statistics are present", () => {
  const data = {
    repository: "owner/repo",
    from_tag: "v1.0.0",
    to_tag: "v1.1.0",
    stats: {
      total_commits: 10,
      total_prs: 2,
      total_files_changed: 5,
      lines_added: 120,
      lines_deleted: 30,
      total_contributors: 3,
    },
    contributors: [],
    breaking_changes: [],
    features: [],
    fixes: [],
    docs: [],
    dependencies: [],
    other: [],
    all_commits: [],
  };
  const markdown = renderMarkdown(data);
  assert.match(markdown, /\| 10 \| 2 \| 5 \| 120 \| 30 \| 3 \|/);
});

test("renderMarkdown handles omitted file statistics with N/A instead of misleading zeros", () => {
  const data = {
    repository: "owner/repo",
    from_tag: "v1.0.0",
    to_tag: "v2.0.0",
    stats: {
      total_commits: 500,
      total_prs: 45,
      total_contributors: 12,
    },
    contributors: [],
    breaking_changes: [],
    features: [],
    fixes: [],
    docs: [],
    dependencies: [],
    other: [],
    all_commits: [],
    warnings: [
      "Warning: File comparison was truncated at 300 files due to GitHub API limits; file and line statistics are omitted.",
    ],
  };
  const markdown = renderMarkdown(data);
  assert.match(markdown, /\| 500 \| 45 \| N\/A \| N\/A \| N\/A \| 12 \|/);
  assert.doesNotMatch(markdown, /\| 500 \| 45 \| 0 \| 0 \| 0 \| 12 \|/);
  assert.match(markdown, /## Warnings/);
});

test("renderMarkdown handles omitted aggregate statistics as unavailable", () => {
  const data = {
    repository: "owner/repo",
    from_tag: "v1.0.0",
    to_tag: "v2.0.0",
    stats: {},
    contributors: [],
    breaking_changes: [],
    features: [],
    fixes: [],
    docs: [],
    dependencies: [],
    other: [],
    all_commits: [],
  };

  const markdown = renderMarkdown(data);
  assert.match(markdown, /\| N\/A \| N\/A \| N\/A \| N\/A \| N\/A \| N\/A \|/);
  assert.doesNotMatch(markdown, /\| 0 \| 0 \| N\/A \| N\/A \| N\/A \| 0 \|/);
});

test("renderMarkdown handles non-finite aggregate statistics", () => {
  const data = {
    repository: "owner/repo",
    from_tag: "v1.0.0",
    to_tag: "v2.0.0",
    stats: {
      total_commits: Number.NaN,
      total_prs: Number.POSITIVE_INFINITY,
      total_contributors: Number.NEGATIVE_INFINITY,
    },
    contributors: [],
    breaking_changes: [],
    features: [],
    fixes: [],
    docs: [],
    dependencies: [],
    other: [],
    all_commits: [],
  };

  const markdown = renderMarkdown(data);
  assert.match(markdown, /\| N\/A \| N\/A \| N\/A \| N\/A \| N\/A \| N\/A \|/);
  assert.doesNotMatch(markdown, /NaN|Infinity/);
});

test("renderMarkdown includes chore and release pull request evidence", () => {
  const data = {
    repository: "owner/repo",
    from_tag: "v1.0.0",
    to_tag: "v2.0.0",
    stats: {},
    contributors: [],
    breaking_changes: [],
    features: [],
    fixes: [],
    docs: [],
    chores: [
      { number: 7, title: "Update tooling", url: "https://example.test/7", author: "alice" },
    ],
    dependencies: [],
    release_prs: [
      { number: 8, title: "Release v2", url: "https://example.test/8", author: "bob" },
    ],
    other: [],
    all_commits: [],
  };

  const markdown = renderMarkdown(data);
  assert.match(markdown, /### Chores\n\n- \[#7\]\(https:\/\/example\.test\/7\) Update tooling by @alice/);
  assert.match(markdown, /### Release pull requests\n\n- \[#8\]\(https:\/\/example\.test\/8\) Release v2 by @bob/);
  assert.doesNotMatch(markdown, /No merged pull requests were associated/);
});

test("renderMarkdown keeps multiline pull request titles on one Markdown line", () => {
  const data = {
    repository: "owner/repo",
    from_tag: "v1.0.0",
    to_tag: "v2.0.0",
    stats: {},
    contributors: [],
    breaking_changes: [],
    features: [],
    fixes: [
      { number: 9, title: "First line\nSecond line", url: "https://example.test/9", author: "alice" },
    ],
    docs: [],
    dependencies: [],
    other: [],
    all_commits: [],
  };

  const markdown = renderMarkdown(data);
  assert.match(markdown, /- \[#9\]\(https:\/\/example\.test\/9\) First line Second line by @alice/);
  assert.doesNotMatch(markdown, /^Second line by @alice$/m);
});

test("renderMarkdown keeps multiline commit messages on one Markdown line", () => {
  const data = {
    repository: "owner/repo",
    from_tag: "v1.0.0",
    to_tag: "v2.0.0",
    stats: {},
    contributors: [],
    breaking_changes: [],
    features: [],
    fixes: [],
    docs: [],
    dependencies: [],
    other: [],
    all_commits: [{ sha: "abc123", message: "First line\nSecond line", author: "alice" }],
  };

  const markdown = renderMarkdown(data);
  assert.match(markdown, /- `abc123` First line Second line by alice/);
  assert.doesNotMatch(markdown, /^Second line by alice$/m);
});
