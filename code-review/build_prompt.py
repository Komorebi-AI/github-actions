"""Fill code-review/prompt.md for one PR.

Reads pr.json, comments.json, reviews.json, conversation.json (GitHub API
responses; the last three from `gh api --paginate --slurp`) and issues.json (the
issues the PR closes) from RUNNER_TEMP and writes RUNNER_TEMP/prompt.md.
"""

import json
import os
import re
from pathlib import Path

REVIEW_MARKER = "<!-- komorebi-code-review -->"
FINDING_MARKER = re.compile(r"<!-- code-review-fp:[0-9a-f]+ -->")
FINDING_ICONS = ("🔴", "🟠", "🟡")
# Comment commands; GitHub expressions match them ignoring case, so these do too.
COMMAND = re.compile(r"/doraemon\b", re.IGNORECASE)
FEEDBACK = re.compile(r"/doraemon feedback(?:\s|$)", re.IGNORECASE)
REVIEW = re.compile(r"/doraemon review(?:\s|$)(.*)", re.IGNORECASE | re.DOTALL)
# Tags that delimit PR text in prompt.md; removed from that text so it cannot close them.
DATA_TAGS = re.compile(
    r"</?(pr-title|pr-description|closed-issues|earlier-findings|request)>", re.IGNORECASE
)


def user(item: dict) -> dict:
    """The author; GitHub returns null for deleted accounts."""
    return item.get("user") or {"login": "ghost", "type": "User"}


def title(body: str) -> str:
    """The bold title post-review.js puts at the start of each finding."""
    match = re.search(r"\*\*(.+?)\*\*", body)
    return match.group(1) if match else body[:120]


def previous_findings(
    comments: list[dict], reviews: list[dict], conversation: list[dict]
) -> str:
    """Findings posted by earlier runs, inline with their replies or in a review body,
    then the people's comments on the PR conversation, where body findings get answered."""
    found = []
    for comment in comments:
        if user(comment)["type"] != "Bot" or not FINDING_MARKER.search(comment["body"]):
            continue
        line = comment.get("line") or comment.get("original_line")
        replies = [
            f"    - reply by {user(reply)['login']}: {reply['body'].strip()}"
            for reply in comments
            if reply.get("in_reply_to_id") == comment["id"]
        ]
        found.append(
            "\n".join(
                [f"- {comment['path']}:{line}: {title(comment['body'])}", *replies]
            )
        )
    for review in reviews:
        body = review["body"] or ""
        if user(review)["type"] == "Bot" and REVIEW_MARKER in body:
            for chunk in body.split("\n\n"):
                if chunk.startswith(FINDING_ICONS):
                    where = re.search(r" — `([^`]+)`", chunk.split("\n")[0])
                    found.append(f"- {where[1] + ': ' if where else ''}{title(chunk)}")
    found += [
        f"- comment by {user(c)['login']}: {c['body'].strip()[:2000]}"
        for c in conversation
        if user(c)["type"] != "Bot"
        and not (COMMAND.match(c["body"]) and not FEEDBACK.match(c["body"]))
    ]
    return "\n".join(dict.fromkeys(found)) or "(none)"


def incremental() -> str:
    """After an earlier review, limit new findings to what changed since then.

    LAST_RANGE is "base...head" of the last posted review, set by the workflow only when both
    commits are in the checkout and head is not the current one.
    """
    last = os.environ.get("LAST_RANGE")
    if not last:
        return ""
    _base, head = last.split("...")
    return (
        f"The previous review was of commit {head}, when the PR's change was "
        f"`git diff {last}`. Report new findings only on code that is new or changed "
        "since that review (compare that diff with the current one), except "
        "high-severity ones.\n\n"
    )


def request() -> str:
    """The text after "/doraemon review" in the comment that asked for this review."""
    match = REVIEW.match(os.environ.get("COMMENT_BODY", ""))
    text = DATA_TAGS.sub("", match[1]).strip() if match else ""
    if not text:
        return ""
    return (
        "A member of the organization asked for this review with the request below. Give it "
        "priority, within the rules of this review, and answer it in the summary, also when "
        f"it leads to no findings.\n\n<request>\n{text}\n</request>\n\n"
    )


def linked_issues(issues: list[dict]) -> str:
    """Title and body of each issue the PR closes."""
    return (
        "\n\n".join(
            f"#{i['number']} {i['title']}\n{(i['body'] or '').strip()[:6000]}"
            for i in issues
        )
        or "(none)"
    )


def main() -> None:
    tmp = Path(os.environ["RUNNER_TEMP"])
    pr = json.loads((tmp / "pr.json").read_text())
    comments = [
        c for page in json.loads((tmp / "comments.json").read_text()) for c in page
    ]
    reviews = [
        r for page in json.loads((tmp / "reviews.json").read_text()) for r in page
    ]
    conversation = [
        c for page in json.loads((tmp / "conversation.json").read_text()) for c in page
    ]
    prompt = (tmp / "code-review" / "prompt.md").read_text()
    values = {
        "PR_NUMBER": str(pr["number"]),
        "REPOSITORY": os.environ["REPOSITORY"],
        "BASE_SHA": pr["base"]["sha"],
        "HEAD_SHA": pr["head"]["sha"],
        "LANGUAGE": os.environ["LANGUAGE"],
        "PR_TITLE": pr["title"],
        "PR_BODY": pr["body"] or "(none)",
        "LINKED_ISSUES": linked_issues(json.loads((tmp / "issues.json").read_text())),
        "PREVIOUS_FINDINGS": previous_findings(comments, reviews, conversation),
        "INCREMENTAL": incremental(),
        "REQUEST": request(),
    }
    for key in ("PR_TITLE", "PR_BODY", "LINKED_ISSUES", "PREVIOUS_FINDINGS"):
        values[key] = DATA_TAGS.sub("", values[key])
    # One pass, so placeholders inside the PR text are not filled in.
    prompt = re.sub(r"\{(" + "|".join(values) + r")\}", lambda m: values[m[1]], prompt)
    (tmp / "prompt.md").write_text(prompt)


if __name__ == "__main__":
    main()
