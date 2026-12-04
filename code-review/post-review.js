// Posts the Codex review (JSON matching schema.json) as one PR review.
// Called from actions/github-script: require(path)({ github, context, core }).
const crypto = require("crypto");
const fs = require("fs");

const MARKER = "<!-- komorebi-code-review -->";
const SEVERITY_ICON = { high: "🔴", medium: "🟠", low: "🟡" };

const fingerprint = (f) =>
  crypto.createHash("sha1").update(`${f.path}\n${f.title.trim().toLowerCase()}`).digest("hex").slice(0, 12);
const fpMarker = (fp) => `<!-- code-review-fp:${fp} -->`;

// Lines on the PR side of the diff (added or context) that accept review comments.
function commentableLines(patch) {
  const lines = new Set();
  let line = 0;
  for (const row of (patch || "").split("\n")) {
    const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      line = Number(hunk[1]);
    } else if (row.startsWith("+") || row.startsWith(" ")) {
      lines.add(line++);
    }
  }
  return lines;
}

function formatFinding(f, withLocation) {
  const icon = SEVERITY_ICON[f.severity] || "";
  const where = withLocation ? ` — \`${f.path}:${f.line}\`` : "";
  return `${icon} **${f.title}** (${f.severity}, ${f.category})${where}\n\n${f.body}\n\n${fpMarker(fingerprint(f))}`;
}

module.exports = async ({ github, context, core }) => {
  const { owner, repo } = context.repo;
  const prNumber = Number(process.env.PR_NUMBER);
  const headSha = process.env.HEAD_SHA;
  const model = process.env.MODEL;

  let result;
  try {
    result = JSON.parse(fs.readFileSync(process.env.RESULT_FILE, "utf8"));
  } catch (error) {
    core.setFailed(`Could not parse the Codex output: ${error.message}`);
    return;
  }

  // A newer push may have landed while Codex was reviewing; its own run will post.
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  if (pr.head.sha !== headSha) {
    core.info(`PR head moved from ${headSha} to ${pr.head.sha}; not posting a stale review.`);
    return;
  }

  const files = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: prNumber, per_page: 100 });
  const diffLines = new Map(files.map((f) => [f.filename, commentableLines(f.patch)]));

  // Fingerprints of findings posted by earlier runs, inline or in a review body.
  const posted = new Set();
  const collect = (text) => {
    for (const m of (text || "").matchAll(/<!-- code-review-fp:([0-9a-f]+) -->/g)) posted.add(m[1]);
  };
  const reviews = await github.paginate(github.rest.pulls.listReviews, { owner, repo, pull_number: prNumber, per_page: 100 });
  const previousRuns = reviews.filter((r) => (r.body || "").includes(MARKER));
  previousRuns.forEach((r) => collect(r.body));
  const comments = await github.paginate(github.rest.pulls.listReviewComments, { owner, repo, pull_number: prNumber, per_page: 100 });
  comments.forEach((c) => collect(c.body));

  const minConfidence = Number(process.env.MIN_CONFIDENCE || 0);
  const confident = result.findings.filter((f) => f.confidence >= minConfidence);
  for (const f of result.findings.filter((f) => !confident.includes(f))) {
    core.info(`Dropped (confidence ${f.confidence} < ${minConfidence}): ${f.path}:${f.line} ${f.title}`);
  }
  const fresh = confident.filter((f) => !posted.has(fingerprint(f)));
  const repeated = confident.length - fresh.length;
  const inline = fresh.filter((f) => diffLines.get(f.path)?.has(f.line));
  const general = fresh.filter((f) => !inline.includes(f));

  if (previousRuns.length > 0 && fresh.length === 0) {
    core.info(`No new findings (${repeated} already posted); not posting a review.`);
    return;
  }

  const body = [
    MARKER,
    `### 🤖 Code review (${model})`,
    result.summary,
    `**Complexity:** ${result.complexity} — ${result.complexity_reason}`,
    fresh.length === 0 ? "No findings." : `**Findings:** ${inline.length} inline, ${general.length} below.`,
    repeated > 0 ? `_${repeated} finding(s) already reported in earlier reviews are not repeated._` : "",
    ...general.map((f) => formatFinding(f, true)),
  ]
    .filter(Boolean)
    .join("\n\n");

  const reviewComments = inline.map((f) => ({ path: f.path, line: f.line, side: "RIGHT", body: formatFinding(f, false) }));
  try {
    await github.rest.pulls.createReview({ owner, repo, pull_number: prNumber, commit_id: headSha, event: "COMMENT", body, comments: reviewComments });
  } catch (error) {
    // A line GitHub rejects fails the whole review: fall back to one review without inline comments.
    core.warning(`Inline review failed (${error.message}); posting all findings in the review body.`);
    const fallback = [body, ...inline.map((f) => formatFinding(f, true))].join("\n\n");
    await github.rest.pulls.createReview({ owner, repo, pull_number: prNumber, commit_id: headSha, event: "COMMENT", body: fallback });
  }
  core.info(`Posted ${inline.length} inline and ${general.length} general finding(s); skipped ${repeated} repeated.`);
};
