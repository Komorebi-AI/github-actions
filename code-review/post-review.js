// Posts the review (JSON matching schema.json) as one PR review.
// Called from actions/github-script: require(path)({ github, context, core }).
const crypto = require("crypto");
const fs = require("fs");

const MARKER = "<!-- komorebi-code-review -->";
const SEVERITY_ICON = { high: "🔴", medium: "🟠", low: "🟡" };
const LABEL = "needs-human-review";
const BOT = /\[bot\]$|^(copilot|dependabot)/i;
const HALF_LIFE_DAYS = 90;

const fingerprint = (f) =>
  crypto.createHash("sha1").update(`${f.path}\n${f.title.trim().toLowerCase()}`).digest("hex").slice(0, 12);
const fpMarker = (fp) => `<!-- code-review-fp:${fp} -->`;

// Lines on the PR side of the diff (added or context) that accept review comments,
// mapped to their hunk: a multi-line comment must stay within one hunk.
function commentableLines(patch) {
  const lines = new Map();
  let line = 0;
  let hunkIndex = 0;
  for (const row of (patch || "").split("\n")) {
    const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      line = Number(hunk[1]);
      hunkIndex++;
    } else if (row.startsWith("+") || row.startsWith(" ")) {
      lines.set(line++, hunkIndex);
    }
  }
  return lines;
}

// A suggestion block replaces start_line..line, so the whole range must be in one hunk.
function canSuggest(f, lines) {
  const start = Math.min(f.start_line || f.line, f.line);
  if (!f.suggestion || f.suggestion.includes("```") || !lines) return false;
  for (let l = start; l <= f.line; l++) if (lines.get(l) !== lines.get(f.line)) return false;
  return true;
}

function formatFinding(f, withLocation, withSuggestion = false) {
  const icon = SEVERITY_ICON[f.severity] || "";
  const where = withLocation ? ` — \`${f.path}:${f.line}\`` : "";
  const suggestion = withSuggestion ? `\n\n\`\`\`suggestion\n${f.suggestion.replace(/\n$/, "")}\n\`\`\`` : "";
  return `${icon} **${f.title}** (${f.severity}, ${f.category})${where}\n\n${f.body}${suggestion}\n\n${fpMarker(fingerprint(f))}`;
}

// One paragraph per minor finding; its own marker keeps it out of the approval check.
const formatMinor = (f) =>
  `${SEVERITY_ICON.low} **${f.title}** — \`${f.path}:${f.line}\`: ${f.body} <!-- code-review-minor:${fingerprint(f)} -->`;

// Bot review threads on the PR that are still open.
async function openBotThreads(github, owner, repo, prNumber) {
  const query = `query($owner: String!, $repo: String!, $pr: Int!, $cursor: String) {
    repository(owner: $owner, name: $repo) { pullRequest(number: $pr) {
      reviewThreads(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor }
        nodes { isResolved comments(first: 1) { nodes { body author { __typename } } } } } } } }`;
  let open = 0;
  let cursor = null;
  do {
    const data = await github.graphql(query, { owner, repo, pr: prNumber, cursor });
    const threads = data.repository.pullRequest.reviewThreads;
    open += threads.nodes.filter((t) => {
      const first = t.comments.nodes[0];
      return !t.isResolved && first?.author?.__typename === "Bot" && /code-review-fp:/.test(first.body);
    }).length;
    cursor = threads.pageInfo.hasNextPage ? threads.pageInfo.endCursor : null;
  } while (cursor);
  return open;
}

// Who reviewed the last merged PRs that touched the same files, recent ones weighing more.
// Returns one login, or two when the second scores at least 3/4 of the first.
async function suggestReviewers(github, owner, repo, pr, files) {
  const query = `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) {
    pullRequests(states: MERGED, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { mergedAt author { login } files(first: 100) { nodes { path } }
        reviews(first: 50) { nodes { author { login } } } } } } }`;
  const data = await github.graphql(query, { owner, repo });
  const touched = new Set(files.map((f) => f.filename));
  const scores = new Map();
  for (const prev of data.repository.pullRequests.nodes) {
    const overlap = prev.files.nodes.filter((f) => touched.has(f.path)).length;
    if (!overlap) continue;
    const ageDays = (Date.now() - Date.parse(prev.mergedAt)) / 86400000;
    const weight = 0.5 ** (ageDays / HALF_LIFE_DAYS) * Math.sqrt(overlap);
    const reviewers = new Set(prev.reviews.nodes.map((r) => r.author?.login).filter(Boolean));
    for (const login of reviewers) {
      if (login === prev.author?.login || login === pr.user.login || BOT.test(login)) continue;
      scores.set(login, (scores.get(login) || 0) + weight);
    }
  }
  const ranked = [...scores].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) return [];
  return ranked.length > 1 && ranked[1][1] >= 0.75 * ranked[0][1] ? [ranked[0][0], ranked[1][0]] : [ranked[0][0]];
}

module.exports = async ({ github, context, core }) => {
  const { owner, repo } = context.repo;
  const prNumber = Number(process.env.PR_NUMBER);
  const headSha = process.env.HEAD_SHA;
  const baseSha = process.env.BASE_SHA;
  const model = process.env.MODEL;

  let result;
  try {
    result = JSON.parse(fs.readFileSync(process.env.RESULT_FILE, "utf8"));
  } catch (error) {
    core.setFailed(`Could not parse the review output: ${error.message}`);
    return;
  }

  // A newer push may have landed while pi was reviewing; its own run will post.
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  if (pr.head.sha !== headSha) {
    core.info(`PR head moved from ${headSha} to ${pr.head.sha}; not posting a stale review.`);
    return;
  }

  const files = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: prNumber, per_page: 100 });
  const diffLines = new Map(files.map((f) => [f.filename, commentableLines(f.patch)]));

  // Fingerprints of findings posted by earlier runs, inline or in a review body; only bots'
  // comments count, so nobody can silence a finding by posting its marker.
  // Minor ones are kept apart so a finding raised again with a higher severity is posted.
  const posted = { fp: new Set(), minor: new Set() };
  const collect = (text) => {
    for (const m of (text || "").matchAll(/<!-- code-review-(fp|minor):([0-9a-f]+) -->/g)) posted[m[1]].add(m[2]);
  };
  const reviews = await github.paginate(github.rest.pulls.listReviews, { owner, repo, pull_number: prNumber, per_page: 100 });
  const previousRuns = reviews.filter((r) => r.user?.type === "Bot" && (r.body || "").includes(MARKER));
  previousRuns.forEach((r) => collect(r.body));
  // Findings posted in a review body have no thread to resolve, so they block approval for good.
  const bodyFindings = previousRuns.some((r) => /code-review-fp:/.test(r.body));
  const comments = await github.paginate(github.rest.pulls.listReviewComments, { owner, repo, pull_number: prNumber, per_page: 100 });
  comments.filter((c) => c.user?.type === "Bot").forEach((c) => collect(c.body));

  // Low-severity findings are optional: listed collapsed in the body, they never block approval.
  const isMinor = (f) => f.severity === "low";
  const isPosted = (fp, minor) => posted.fp.has(fp) || (minor && posted.minor.has(fp));
  const fresh = result.findings.filter((f) => !isPosted(fingerprint(f), isMinor(f)));
  const repeated = result.findings.length - fresh.length;
  const minor = fresh.filter(isMinor);
  const inline = fresh.filter((f) => !isMinor(f) && diffLines.get(f.path)?.has(f.line));
  const general = fresh.filter((f) => !isMinor(f) && !inline.includes(f));

  core.info(`Complexity: ${result.complexity} (${result.complexity_reason})`);

  // Approve simple PRs with nothing left to fix: only minor findings now, none in earlier review bodies,
  // no open bot threads, and never one already labelled for human review.
  const approve =
    result.complexity === "simple" &&
    result.findings.every(isMinor) &&
    !bodyFindings &&
    !pr.labels.some((l) => l.name === LABEL) &&
    (await openBotThreads(github, owner, repo, prNumber)) === 0;

  // Branch rules may keep approvals after new pushes, so withdraw the bot's own when it no longer approves.
  if (!approve) {
    for (const r of previousRuns.filter((r) => r.state === "APPROVED")) {
      await github.rest.pulls.dismissReview({ owner, repo, pull_number: prNumber, review_id: r.id, message: "Superseded by a newer code review." });
      core.info(`Dismissed earlier approval ${r.id}.`);
    }
  }
  if (result.complexity === "complex") {
    await requestHumanReview(github, core, owner, repo, pr, files, reviews);
  }

  const last = previousRuns.at(-1);
  const alreadyApproved = last?.state === "APPROVED" && last.commit_id === headSha;
  // A review someone asked for with /doraemon review always gets an answer.
  const requested = process.env.REQUESTED === "true";
  if (previousRuns.length > 0 && fresh.length === 0 && (!approve || alreadyApproved) && !requested) {
    core.info(`No new findings (${repeated} already posted); not posting a review.`);
    return;
  }

  const body = [
    MARKER,
    // What this review covered, so the next run can limit itself to later changes.
    `<!-- code-review-range:${baseSha}...${headSha} -->`,
    `### 🤖 Code review (${model})`,
    result.summary,
    `**Complexity:** ${result.complexity}`,
    fresh.length === 0 ? "No findings." : `**Findings:** ${inline.length} inline, ${general.length} below, ${minor.length} minor.`,
    repeated > 0 ? `_${repeated} finding(s) already reported in earlier reviews are not repeated._` : "",
    ...general.map((f) => formatFinding(f, true)),
    minor.length > 0
      ? `<details><summary>Minor (optional): ${minor.length}</summary>\n\n${minor.map(formatMinor).join("\n\n")}\n\n</details>`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const reviewComments = inline.map((f) => {
    const lines = diffLines.get(f.path);
    const suggest = canSuggest(f, lines);
    const start = Math.min(f.start_line || f.line, f.line);
    const range = suggest && start < f.line ? { start_line: start, start_side: "RIGHT" } : {};
    return { path: f.path, line: f.line, side: "RIGHT", ...range, body: formatFinding(f, false, suggest) };
  });
  const event = approve ? "APPROVE" : "COMMENT";
  try {
    await github.rest.pulls.createReview({ owner, repo, pull_number: prNumber, commit_id: headSha, event, body, comments: reviewComments });
  } catch (error) {
    if (reviewComments.length === 0) throw error;
    // A line GitHub rejects fails the whole review: fall back to one review without inline comments.
    core.warning(`Inline review failed (${error.message}); posting all findings in the review body.`);
    const fallback = [body, ...inline.map((f) => formatFinding(f, true))].join("\n\n");
    await github.rest.pulls.createReview({ owner, repo, pull_number: prNumber, commit_id: headSha, event: "COMMENT", body: fallback });
  }
  core.info(`Posted ${inline.length} inline, ${general.length} general and ${minor.length} minor finding(s) (${event}); skipped ${repeated} repeated.`);
};

// Label a complex PR once and, unless a human is already on it, request the suggested reviewers.
async function requestHumanReview(github, core, owner, repo, pr, files, reviews) {
  if (pr.labels.some((l) => l.name === LABEL)) return;
  await github.rest.issues.addLabels({ owner, repo, issue_number: pr.number, labels: [LABEL] });
  const humanReviewed = reviews.some((r) => r.user && r.user.login !== pr.user.login && !BOT.test(r.user.login));
  if (humanReviewed || pr.requested_reviewers.length > 0 || pr.requested_teams.length > 0) return;
  const reviewers = await suggestReviewers(github, owner, repo, pr, files);
  if (reviewers.length === 0) {
    core.info("No earlier reviewers of these files; not requesting anyone.");
    return;
  }
  // One request each, so someone who lost access does not block the other.
  for (const reviewer of reviewers) {
    try {
      await github.rest.pulls.requestReviewers({ owner, repo, pull_number: pr.number, reviewers: [reviewer] });
      core.info(`Requested review from ${reviewer}.`);
    } catch (error) {
      core.warning(`Could not request ${reviewer}: ${error.message}`);
    }
  }
}
