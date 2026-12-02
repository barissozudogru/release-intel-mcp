import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("pull request range tolerates a response without labels", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "missing-labels-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "const value=String(url);" +
          "if(value.includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[{sha:'commit',commit:{message:'feat: add thing',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'feat: Add thing',body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:'https://example.test/pr/1',user:{login:'author'}}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "missing-labels-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.deepEqual(data.categorized.feature[0].labels, []);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull request range tolerates a malformed author login", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-author-login-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[{sha:'commit',commit:{message:'feat: add thing',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'feat: Add thing',body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:'https://example.test/pr/1',user:{login:42},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-author-login-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.categorized.feature[0].author, "unknown");
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("PR processing paths ignore malformed entries without dropping valid pull requests", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-pr-entry-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[{sha:'commit',commit:{message:'feat: add thing',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([null,{number:2,title:42,body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:'https://example.test/pr/2',user:{login:'malformed'},labels:[],comments:0,draft:false},{number:3,title:'',body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:'https://example.test/pr/3',user:{login:'empty-title'},labels:[],comments:0,draft:false},{number:4,title:'feat: Missing URL',body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:42,user:{login:'missing-url'},labels:[],comments:0,draft:false},{number:5,title:'feat: Whitespace URL',body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:' https://example.test/pr/5 ',user:{login:'whitespace-url'},labels:[],comments:0,draft:false},{number:6,title:'feat: Malformed URL',body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:'not-a-url',user:{login:'malformed-url'},labels:[],comments:0,draft:false},{number:1,title:'feat: Add thing',body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-pr-entry-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text.slice(result.content[0].text.indexOf("{")));
    assert.deepEqual(data.categorized.feature.map((pr) => pr.number), [1]);
    assert.deepEqual(data.categorized.other.map((pr) => pr.number), []);

    const changes = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(changes.isError, undefined);
    const changesData = JSON.parse(changes.content[0].text);
    assert.equal(changesData.commits[0].pr_number, 1);

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    const summaryData = JSON.parse(summary.content[0].text);
    assert.deepEqual(summaryData.features.map((pr) => pr.number), [1]);
    assert.deepEqual(summaryData.other.map((pr) => pr.number), []);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary warns when a PR lookup returns a non-array response", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-pr-response-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[{sha:'commit',commit:{message:'feat: add thing',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify('malformed'),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-pr-response-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /1 commit-to-PR lookups failed/);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release tools ignore compare commits with malformed SHAs", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-sha-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:4,commits:[{sha:42},{sha:'   '},{sha:' valid-sha '},{sha:'valid-sha',commit:{message:'feat: keep this commit',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:4,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-sha-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const changes = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(changes.isError, undefined);
    assert.deepEqual(JSON.parse(changes.content[0].text).commits.map((commit) => commit.sha_full), ["valid-sha"]);

    const pullRequests = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(pullRequests.isError, undefined);
    assert.equal(JSON.parse(pullRequests.content[0].text).stats.direct_commits, 1);

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    assert.deepEqual(JSON.parse(summary.content[0].text).all_commits.map((commit) => commit.sha), ["valid-sh"]);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release tools tolerate a malformed compare commit list", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-compare-commits-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async()=>new Response(JSON.stringify({total_commits:0,commits:null,files:[],ahead_by:0,behind_by:0,status:'identical'}),{status:200})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-compare-commits-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const args = { owner: "owner", repo: "repo", base: "v1", head: "v2" };

    const changes = await client.callTool({ name: "get_changes_between_refs", arguments: args });
    assert.equal(changes.isError, undefined);
    assert.deepEqual(JSON.parse(changes.content[0].text).commits, []);

    const pullRequests = await client.callTool({ name: "get_pull_requests_in_range", arguments: args });
    assert.equal(pullRequests.isError, undefined);
    assert.equal(JSON.parse(pullRequests.content[0].text).total_prs, 0);

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    assert.deepEqual(JSON.parse(summary.content[0].text).all_commits, []);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("commit outputs normalize malformed commit URLs", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-commit-url-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>String(url).includes('/compare/')?new Response(JSON.stringify({total_commits:1,commits:[{sha:'commit',commit:{message:'direct commit',author:null},author:null,html_url:'not-a-url'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200}):new Response(JSON.stringify([]),{status:200})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-commit-url-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    assert.equal(JSON.parse(result.content[0].text).commits[0].commit_url, null);

    const pullRequests = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(pullRequests.isError, undefined);
    const data = JSON.parse(pullRequests.content[0].text);
    assert.equal(data.categorized.other[0].commit_url, null);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release tools ignore commit SHAs containing whitespace", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "whitespace-sha-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>String(url).includes('/compare/')?new Response(JSON.stringify({total_commits:1,commits:[{sha:'commit sha',commit:{message:'malformed',author:null},author:null,html_url:'not-a-url'}],files:[],ahead_by:1,status:'ahead'}),{status:200}):new Response(JSON.stringify([]),{status:200})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "whitespace-sha-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    assert.deepEqual(JSON.parse(result.content[0].text).commits, []);

    const pullRequests = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(pullRequests.isError, undefined);
    const pullRequestData = JSON.parse(pullRequests.content[0].text);
    assert.equal(pullRequestData.total_prs, 0);
    assert.equal(pullRequestData.stats.direct_commits, 0);

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    const summaryData = JSON.parse(summary.content[0].text);
    assert.deepEqual(summaryData.all_commits, []);
    assert.deepEqual(summaryData.contributors, []);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release tools tolerate a malformed compare response", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-compare-response-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async()=>new Response('null',{status:200})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-compare-response-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const args = { owner: "owner", repo: "repo", base: "v1", head: "v2" };

    const changes = await client.callTool({ name: "get_changes_between_refs", arguments: args });
    assert.equal(changes.isError, undefined);
    const changesData = JSON.parse(changes.content[0].text);
    assert.deepEqual(changesData.commits, []);
    assert.equal(changesData.files_changed, null);

    const pullRequests = await client.callTool({ name: "get_pull_requests_in_range", arguments: args });
    assert.equal(pullRequests.isError, undefined);
    assert.equal(JSON.parse(pullRequests.content[0].text).total_prs, 0);

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    const summaryData = JSON.parse(summary.content[0].text);
    assert.deepEqual(summaryData.all_commits, []);
    assert.equal(summaryData.stats.total_files_changed, undefined);
    assert.equal(summaryData.stats.lines_added, undefined);
    assert.equal(summaryData.stats.lines_deleted, undefined);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("change output omits a malformed compare status", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-compare-status-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async()=>new Response(JSON.stringify({total_commits:0,commits:[],files:[],ahead_by:0,status:{value:'ahead'}}),{status:200})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-compare-status-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(Object.hasOwn(data, "status"), false);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary omits a malformed compare commit count", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-compare-count-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async()=>new Response(JSON.stringify({total_commits:1.5,commits:[],files:[],ahead_by:0,behind_by:0,status:'identical'}),{status:200})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-compare-count-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const args = { owner: "owner", repo: "repo", base: "v1", head: "v2" };
    const changes = await client.callTool({
      name: "get_changes_between_refs",
      arguments: args,
    });
    assert.equal(changes.isError, undefined);
    assert.doesNotMatch(changes.content[0].text, /Only 0 of 1\.5 commits/);
    const changesData = JSON.parse(changes.content[0].text.slice(changes.content[0].text.indexOf("{")));
    assert.equal(Object.hasOwn(changesData, "total_commits"), false);

    const pullRequests = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: args,
    });
    assert.equal(pullRequests.isError, undefined);
    assert.doesNotMatch(pullRequests.content[0].text, /Only 0 of 1\.5 commits/);
    const pullRequestsData = JSON.parse(pullRequests.content[0].text.slice(pullRequests.content[0].text.indexOf("{")));
    assert.equal(Object.hasOwn(pullRequestsData, "total_commits_in_range"), false);

    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: args.owner, repo: args.repo, from_tag: args.base, to_tag: args.head },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text.slice(result.content[0].text.indexOf("{")));
    assert.equal(Object.hasOwn(data.stats, "total_commits"), false);
    assert.doesNotMatch(result.content[0].text, /Only 0 of 1\.5 commits/);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("change output omits a malformed compare ahead count", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "malformed-range-count-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async()=>new Response(JSON.stringify({total_commits:0,commits:[],files:[],ahead_by:'1',status:'behind'}),{status:200})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-range-count-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(Object.hasOwn(data, "ahead_by"), false);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("PR processing paths ignore entries with invalid numbers", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "invalid-pr-number-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[{sha:'commit',commit:{message:'feat: add thing',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:'invalid',title:'bad',body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:'https://example.test/pr/bad',user:{login:'bad'},labels:[],comments:0,draft:false},{number:1,title:'feat: Add thing',body:null,state:'closed',merged_at:'2026-01-02T00:00:00Z',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "invalid-pr-number-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const args = { owner: "owner", repo: "repo", base: "v1", head: "v2" };
    const pullRequests = await client.callTool({ name: "get_pull_requests_in_range", arguments: args });
    assert.equal(pullRequests.isError, undefined);
    const pullRequestData = JSON.parse(pullRequests.content[0].text);
    assert.deepEqual(pullRequestData.categorized.feature.map((pr) => pr.number), [1]);

    const changes = await client.callTool({ name: "get_changes_between_refs", arguments: args });
    assert.equal(changes.isError, undefined);
    assert.equal(JSON.parse(changes.content[0].text).commits[0].pr_number, 1);

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    assert.deepEqual(JSON.parse(summary.content[0].text).features.map((pr) => pr.number), [1]);
  } finally {
    await client.close().catch(() => undefined);
  }
});

const invalidRefCases = [
  {
    name: "get_release_summary",
    arguments: { owner: "a".repeat(40), repo: "repo", from_tag: "v1", to_tag: "v2" },
  },
  {
    name: "get_release_summary",
    arguments: { owner: "owner", repo: "a".repeat(101), from_tag: "v1", to_tag: "v2" },
  },
  {
    name: "get_release_summary",
    arguments: { owner: ".", repo: "repo", from_tag: "v1", to_tag: "v2" },
  },
  {
    name: "get_release_summary",
    arguments: { owner: "owner", repo: "-", from_tag: "v1", to_tag: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: ".", repo: "repo", base: "v1", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "-", base: "v1", head: "v2" },
  },
  {
    name: "get_pull_requests_in_range",
    arguments: { owner: ".", repo: "repo", base: "v1", head: "v2" },
  },
  {
    name: "get_pull_requests_in_range",
    arguments: { owner: "owner", repo: "-", base: "v1", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "", head: "v1" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v1.", head: "v1" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "release.lock", head: "v1" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v1/", head: "v1" },
  },
  {
    name: "get_pull_requests_in_range",
    arguments: { owner: "owner", repo: "repo", base: "v1", head: " v2" },
  },
  {
    name: "get_release_summary",
    arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2 " },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v1\u0000", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v1..v2", head: "v3" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v1:v2", head: "v3" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v?1", head: "v2" },
  },
  {
    name: "get_pull_requests_in_range",
    arguments: { owner: "owner", repo: "repo", base: "v1", head: "v*2" },
  },
  {
    name: "get_release_summary",
    arguments: { owner: "owner", repo: "repo", from_tag: "v?1", to_tag: "v2" },
  },
  {
    name: "get_release_summary",
    arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v*2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: ".", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "@", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v1@{", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v1^", head: "v2" },
  },
  {
    name: "get_release_summary",
    arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2~1" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v[1", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v1", head: "v[2" },
  },
  {
    name: "get_pull_requests_in_range",
    arguments: { owner: "owner", repo: "repo", base: "v[1", head: "v2" },
  },
  {
    name: "get_pull_requests_in_range",
    arguments: { owner: "owner", repo: "repo", base: "v1", head: "v[2" },
  },
  {
    name: "get_release_summary",
    arguments: { owner: "owner", repo: "repo", from_tag: "v[1", to_tag: "v2" },
  },
  {
    name: "get_release_summary",
    arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v[2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "v1\\bad", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "release/.hidden", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "release./candidate", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "release//candidate", head: "v2" },
  },
  {
    name: "get_changes_between_refs",
    arguments: { owner: "owner", repo: "repo", base: "release/ candidate", head: "v2" },
  },
];

test("MCP tools reject malformed refs before making an API request", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "input-validation-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=${encodeURI("data:text/javascript,globalThis.fetch=async()=>{throw new Error('FETCH_CALLED')}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "input-validation-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    for (const invalidRefCase of invalidRefCases) {
      const result = await client.callTool(invalidRefCase);
      assert.equal(result.isError, true, invalidRefCase.name);
      assert.match(result.content[0].text, /Input validation error/, invalidRefCase.name);
      assert.doesNotMatch(result.content[0].text, /FETCH_CALLED/, invalidRefCase.name);
    }
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary sorts equal-count contributors by login", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "contributor-order-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "const value=String(url);" +
          "if(value.includes('/compare/')) return new Response(JSON.stringify({total_commits:2,commits:[" +
          "{sha:'first',commit:{message:'first',author:{name:'First',email:'first@example.test',date:'2026-01-01'}},author:{login:'zulu'},html_url:'https://example.test/first'}," +
          "{sha:'second',commit:{message:'second',author:{name:'Second',email:'second@example.test',date:'2026-01-02'}},author:{login:'äda'},html_url:'https://example.test/second'}],files:[],ahead_by:2,behind_by:0,status:'ahead'}),{status:200,headers:{'content-type':'application/json'}});" +
          "await new Promise(resolve=>setTimeout(resolve,value.includes('/second/pulls')?0:20));" +
          "const login=value.includes('/second/pulls')?'dana':'charlie';" +
          "return new Response(JSON.stringify([{number:value.includes('/second/pulls')?2:1,title:'Feature',body:null,state:'closed',merged_at:'2026-01-03',html_url:'https://example.test/pr',user:{login},labels:[],comments:0,draft:false}]),{status:200,headers:{'content-type':'application/json'}});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "contributor-order-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.deepEqual(data.contributors.map((contributor) => contributor.login), [
      "zulu",
      "äda",
      "charlie",
      "dana",
    ]);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary keeps pull request order stable when lookups finish out of order", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "summary-pr-order-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "const value=String(url);" +
          "if(value.includes('/compare/')) return new Response(JSON.stringify({total_commits:2,commits:[" +
          "{sha:'first',commit:{message:'first',author:{name:'First',email:'first@example.test',date:'2026-01-01'}},author:{login:'first'},html_url:'https://example.test/first'}," +
          "{sha:'second',commit:{message:'second',author:{name:'Second',email:'second@example.test',date:'2026-01-02'}},author:{login:'second'},html_url:'https://example.test/second'}],files:[],ahead_by:2,behind_by:0,status:'ahead'}),{status:200});" +
          "await new Promise(resolve=>setTimeout(resolve,value.includes('/first/pulls')?20:0));" +
          "const number=value.includes('/first/pulls')?1:2;" +
          "return new Response(JSON.stringify([{number,title:'feat: PR '+number,body:null,state:'closed',merged_at:'2026-01-03T00:00:00Z',html_url:'https://example.test/pr/'+number,user:{login:'author'+number},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "summary-pr-order-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.deepEqual(data.features.map((pr) => pr.number), [1, 2]);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull requests with equal merge times use a stable number order", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "stable-pr-order-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "const value=String(url);" +
          "if(value.includes('/compare/')) return new Response(JSON.stringify({total_commits:2,commits:[" +
          "{sha:'first',commit:{message:'first',author:{name:'First',email:'first@example.test',date:'2026-01-01'}},author:{login:'first'},html_url:'https://example.test/first'}," +
          "{sha:'second',commit:{message:'second',author:{name:'Second',email:'second@example.test',date:'2026-01-02'}},author:{login:'second'},html_url:'https://example.test/second'}],files:[],ahead_by:2,behind_by:0,status:'ahead'}),{status:200});" +
          "await new Promise(resolve=>setTimeout(resolve,value.includes('/first/pulls')?20:0));" +
          "const number=value.includes('/first/pulls')?1:2;" +
          "return new Response(JSON.stringify([{number,title:'PR '+number,body:null,state:'closed',merged_at:'2026-01-03T00:00:00Z',html_url:'https://example.test/pr/'+number,user:{login:'author'+number},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "stable-pr-order-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.deepEqual(data.categorized.other.map((pr) => pr.number), [1, 2]);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull requests with invalid merge times still sort deterministically", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "invalid-merge-time-order-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "const value=String(url);" +
          "if(value.includes('/compare/')) return new Response(JSON.stringify({total_commits:3,commits:[" +
          "{sha:'first',commit:{message:'first',author:{name:'First',email:'first@example.test',date:'2026-01-01'}},author:{login:'first'},html_url:'https://example.test/first'}," +
          "{sha:'second',commit:{message:'second',author:{name:'Second',email:'second@example.test',date:'2026-01-02'}},author:{login:'second'},html_url:'https://example.test/second'}," +
          "{sha:'third',commit:{message:'third',author:{name:'Third',email:'third@example.test',date:'2026-01-03'}},author:{login:'third'},html_url:'https://example.test/third'}],files:[],ahead_by:3,behind_by:0,status:'ahead'}),{status:200});" +
          "const number=value.includes('/third/pulls')?3:(value.includes('/first/pulls')?1:2);" +
          "const mergedAt=number===1?'2026-02-30T00:00:00Z':(number===2?'2026-01-04T00:00:00Z':'0000-01-01T00:00:00Z');" +
          "return new Response(JSON.stringify([{number,title:'PR '+number,body:null,state:'closed',merged_at:mergedAt,html_url:'https://example.test/pr/'+number,user:{login:'author'+number},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "invalid-merge-time-order-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.deepEqual(data.categorized.other.map((pr) => pr.number), [2, 1, 3]);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary sorts invalid merge times deterministically", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "invalid-summary-merge-time-order-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "const value=String(url);" +
          "if(value.includes('/compare/')) return new Response(JSON.stringify({total_commits:2,commits:[" +
          "{sha:'first',commit:{message:'first',author:{name:'First',email:'first@example.test',date:'2026-01-01'}},author:{login:'first'},html_url:'https://example.test/first'}," +
          "{sha:'second',commit:{message:'second',author:{name:'Second',email:'second@example.test',date:'2026-01-02'}},author:{login:'second'},html_url:'https://example.test/second'}],files:[],ahead_by:2,behind_by:0,status:'ahead'}),{status:200});" +
          "const number=value.includes('/first/pulls')?1:2;" +
          "const mergedAt=number===1?'not-a-timestamp':'2026-01-03T00:00:00Z';" +
          "return new Response(JSON.stringify([{number,title:'PR '+number,body:null,state:'closed',merged_at:mergedAt,html_url:'https://example.test/pr/'+number,user:{login:'author'+number},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "invalid-summary-merge-time-order-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.deepEqual(data.other.map((pr) => pr.number), [2, 1]);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("change output falls back to the login when the commit author name is blank", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "author-fallback-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "const value=String(url);" +
          "if(value.includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'fix: sample',author:{name:'   ',email:'',date:'2026-01-01'}},author:{login:'alice'},html_url:'https://example.test/commit'}]," +
          "files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200,headers:{'content-type':'application/json'}});" +
          "return new Response(JSON.stringify([]),{status:200,headers:{'content-type':'application/json'}});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "author-fallback-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.commits[0].author_name, "alice");
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("change output ignores pull requests without merged status", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "missing-merged-status-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'change',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'Unmerged',body:null,state:'open',merged_at:'   ',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "missing-merged-status-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.commits[0].pr_number, null);

    const pullRequests = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(pullRequests.isError, undefined);
    assert.equal(JSON.parse(pullRequests.content[0].text).total_prs, 0);

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    assert.equal(JSON.parse(summary.content[0].text).stats.total_prs, 0);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release tools ignore pull requests whose state is not closed", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "open-pr-state-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'change',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'Unmerged',body:null,state:'open',merged_at:'2026-01-02T00:00:00Z',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "open-pr-state-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    assert.equal(JSON.parse(result.content[0].text).commits[0].pr_number, null);

    const pullRequests = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(pullRequests.isError, undefined);
    assert.equal(JSON.parse(pullRequests.content[0].text).total_prs, 0);

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    assert.equal(JSON.parse(summary.content[0].text).stats.total_prs, 0);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull request range does not classify failed lookups as direct commits", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "failed-pr-lookup-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[{sha:'commit',commit:{message:'change',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response('temporary failure',{status:500});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "failed-pr-lookup-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text.slice(result.content[0].text.indexOf("{")));
    assert.equal(data.stats.direct_commits, 0);
    assert.deepEqual(data.warnings, ["1 commit-to-PR lookups failed"]);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull request range does not classify malformed successful lookups as direct commits", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: "malformed-pr-lookup-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[{sha:'commit',commit:{message:'change',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response('{}',{status:200,headers:{'content-type':'application/json'}});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-pr-lookup-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text.slice(result.content[0].text.indexOf("{")));
    assert.equal(data.stats.direct_commits, 0);
    assert.deepEqual(data.warnings, ["1 commit-to-PR lookups failed"]);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("get changes warns when the compare file list reaches GitHub's limit", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "compare-files-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async()=>new Response(JSON.stringify({total_commits:0,commits:[],files:Array.from({length:300},()=>({filename:'file.txt',status:'modified',changes:1,additions:1,deletions:0})),ahead_by:0,behind_by:0,status:'identical'}),{status:200,headers:{'content-type':'application/json'}})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "compare-files-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    assert.match(result.content[0].text, /Warning: File comparison was truncated at 300 files/);
    assert.match(result.content[0].text, /"warnings":\["Warning: File comparison was truncated/);
    const data = JSON.parse(result.content[0].text.slice(result.content[0].text.indexOf("{")));
    assert.equal(data.files_changed, null);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("change output tolerates malformed commit metadata", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "missing-author-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:3,commits:[" +
          "{sha:'null-author',commit:{message:'null author',author:null},author:null,html_url:'https://example.test/null-author'}," +
          "{sha:'malformed-author',commit:{message:'malformed author',author:{name:null,email:42,date:'2026-01-01'}},author:{login:42},html_url:'https://example.test/malformed-author'}," +
          "{sha:'missing-commit',commit:null,author:null,html_url:'https://example.test/missing-commit'}],files:[],ahead_by:3,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "missing-author-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.commits[0].author_login, null);
    assert.equal(data.commits[0].author_email, "");
    assert.equal(data.commits[1].author_login, null);
    assert.equal(data.commits[1].author_email, "");
    assert.equal(data.commits[2].message, "");
    assert.equal(data.commits[2].author_name, "unknown");
    assert.equal(data.commits[2].author_email, "");
    assert.equal(data.commits[2].committed_at, "");

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    const summaryData = JSON.parse(summary.content[0].text);
    assert.equal(summaryData.all_commits[0].author, "unknown");
    assert.equal(summaryData.all_commits[1].author, "unknown");
    assert.equal(summaryData.all_commits[2].message, "");
    assert.equal(summaryData.all_commits[2].author, "unknown");
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary tolerates a malformed commit message", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "malformed-message-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>String(url).includes('/compare/')?new Response(JSON.stringify({total_commits:1,commits:[{sha:'bad-message',commit:{message:null,author:null},author:null,html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200}):new Response(JSON.stringify([]),{status:200})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-message-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.all_commits[0].message, "");
    assert.equal(data.contributors[0].login, "unknown");
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary omits malformed commit dates", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "malformed-date-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>String(url).includes('/compare/')?new Response(JSON.stringify({total_commits:1,commits:[{sha:'bad-date',commit:{message:'direct commit',author:{name:'Author',email:'author@example.test',date:{year:2026}}},author:null,html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200}):new Response(JSON.stringify([]),{status:200})")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-date-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.all_commits[0].date, "");
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary does not use an empty commit email as a contributor login", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "empty-author-email-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'abc12345',commit:{message:'direct commit',author:{name:'',email:'',date:''}},author:null,html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "empty-author-email-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.contributors[0].login, "unknown");
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary does not use a whitespace-only commit email as a contributor login", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "whitespace-author-email-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'abc12345',commit:{message:'direct commit',author:{name:'',email:'   ',date:''}},author:null,html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "whitespace-author-email-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.contributors[0].login, "unknown");
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("change and pull request tools tolerate commits without author metadata", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "missing-author-cross-tool-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'abc12345',commit:null,author:null,html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "missing-author-cross-tool-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const changes = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(changes.isError, undefined);
    const changesData = JSON.parse(changes.content[0].text);
    assert.deepEqual(changesData.commits[0], {
      sha: "abc12345",
      sha_full: "abc12345",
      message: "",
      author_name: "unknown",
      author_email: "",
      author_login: null,
      committed_at: "",
      commit_url: "https://example.test/commit",
      pr_number: null,
      pr_title: null,
      pr_labels: [],
      pr_body_summary: "",
      linked_issues: [],
    });

    const pullRequests = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(pullRequests.isError, undefined);
    const pullRequestData = JSON.parse(pullRequests.content[0].text);
    assert.deepEqual(pullRequestData.categorized.other[0], {
      sha: "abc12345",
      sha_full: "abc12345",
      message: "",
      author: "unknown",
      committed_at: "",
      commit_url: "https://example.test/commit",
      category: "other",
      is_direct_commit: true,
    });
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull request statistics do not count direct commits as pull requests", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "direct-commit-stats-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'abc12345',commit:{message:'direct commit',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "direct-commit-stats-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.total_prs, 0);
    assert.equal(data.stats.direct_commits, 1);
    assert.equal(data.stats.other, 0);
    assert.equal(data.categorized.other.length, 1);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("direct commit outputs ignore whitespace-only author logins", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "whitespace-author-login-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'abc12345',commit:{message:'direct commit',author:{name:'Fallback Name',email:'fallback@example.test',date:''}},author:{login:'   '},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "whitespace-author-login-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const pullRequests = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(pullRequests.isError, undefined);
    const pullRequestData = JSON.parse(pullRequests.content[0].text);
    assert.equal(pullRequestData.categorized.other[0].author, "Fallback Name");

    const summary = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(summary.isError, undefined);
    const summaryData = JSON.parse(summary.content[0].text);
    assert.equal(summaryData.all_commits[0].author, "Fallback Name");
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("change output does not expose whitespace-only author logins", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "whitespace-change-author-login-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'abc12345',commit:{message:'direct commit',author:{name:'Fallback Name',email:'fallback@example.test',date:''}},author:{login:'   '},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "whitespace-change-author-login-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.commits[0].author_login, null);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("change output normalizes whitespace-only author emails", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "whitespace-author-email-output-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'abc12345',commit:{message:'direct commit',author:{name:'Commit Author',email:'   ',date:''}},author:null,html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "whitespace-author-email-output-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_changes_between_refs",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.commits[0].author_email, "");
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary normalizes whitespace-only pull request author logins", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "whitespace-pr-author-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'abc12345',commit:{message:'feat: sample',author:{name:'Commit Author',email:'commit@example.test',date:'2026-01-01'}},author:{login:'commit-author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:7,title:'feat: Feature',body:null,state:'closed',merged_at:'2026-01-02',html_url:'https://example.test/pr',user:{login:'   '},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "whitespace-pr-author-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.features[0].author, "unknown");
    assert.equal(data.contributors.at(-1).login, "unknown");
    assert.equal(data.contributors.at(-1).prs, 1);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull request range defaults missing comment counts to zero", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "missing-comments-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'feat: sample',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'Feature',body:null,state:'closed',merged_at:'2026-01-02',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "missing-comments-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.categorized.other[0].total_comments, 0);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull request range defaults malformed comment counts to zero", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "malformed-comments-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'feat: sample',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'Feature',body:null,state:'closed',merged_at:'2026-01-02',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],comments:'not-a-count',draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-comments-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.categorized.other[0].total_comments, 0);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull request range defaults malformed changed file counts to zero", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "malformed-changed-files-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'feat: sample',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'Feature',body:null,state:'closed',merged_at:'2026-01-02',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],changed_files:'not-a-count',draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-changed-files-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.categorized.other[0].changed_files, 0);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary defaults malformed changed file counts to zero", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "malformed-summary-changed-files-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'feat: sample',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'Feature',body:null,state:'closed',merged_at:'2026-01-02',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],changed_files:'not-a-count',draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-summary-changed-files-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.other[0].changed_files, 0);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull request range defaults malformed review comment counts to zero", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "malformed-review-comments-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'feat: sample',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'Feature',body:null,state:'closed',merged_at:'2026-01-02',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],review_comments:'not-a-count',draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-review-comments-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.categorized.other[0].review_comments, 0);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("pull request range defaults malformed line counts to zero", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "malformed-line-counts-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "if(String(url).includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'feat: sample',author:{name:'Author',email:'author@example.test',date:'2026-01-01'}},author:{login:'author'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'Feature',body:null,state:'closed',merged_at:'2026-01-02',html_url:'https://example.test/pr/1',user:{login:'author'},labels:[],additions:'not-a-count',deletions:-1,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "malformed-line-counts-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_pull_requests_in_range",
      arguments: { owner: "owner", repo: "repo", base: "v1", head: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.categorized.other[0].additions, 0);
    assert.equal(data.categorized.other[0].deletions, 0);
  } finally {
    await client.close().catch(() => undefined);
  }
});

test("release summary merges contributor logins that differ only by case", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "pipe",
    env: {
      ...process.env,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "case-insensitive-contributor-test-token",
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import=data:text/javascript,${encodeURIComponent("globalThis.fetch=async(url)=>{" +
          "const value=String(url);" +
          "if(value.includes('/compare/')) return new Response(JSON.stringify({total_commits:1,commits:[" +
          "{sha:'commit',commit:{message:'feat: add feature',author:{name:'Alice',email:'alice@example.test',date:'2026-01-01'}},author:{login:'Alice'},html_url:'https://example.test/commit'}],files:[],ahead_by:1,behind_by:0,status:'ahead'}),{status:200});" +
          "return new Response(JSON.stringify([{number:1,title:'Feature',body:null,state:'closed',merged_at:'2026-01-02',html_url:'https://example.test/pr/1',user:{login:'alice'},labels:[],comments:0,draft:false}]),{status:200});" +
          "}")}`,
      ].filter(Boolean).join(" "),
    },
  });
  const client = new Client({ name: "case-insensitive-contributor-test", version: "1.0.0" });

  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "get_release_summary",
      arguments: { owner: "owner", repo: "repo", from_tag: "v1", to_tag: "v2" },
    });
    assert.equal(result.isError, undefined);
    const data = JSON.parse(result.content[0].text);
    assert.deepEqual(data.contributors, [{ login: "Alice", name: "Alice", commits: 1, prs: 1 }]);
  } finally {
    await client.close().catch(() => undefined);
  }
});
