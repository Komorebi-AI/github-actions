// pi extension for code review: a final submit_review tool whose arguments are code-review/schema.json
// (enforced by OpenAI strict mode) and are written to REVIEW_RESULT_FILE; a read-only git tool; and a
// guard that keeps the read tools inside the checkout, so a symlink in the PR cannot expose files
// such as /proc/self/environ, which holds the API key.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";

const GIT_SUBCOMMANDS = ["diff", "log", "show", "blame"];
// Allowlist, since git accepts abbreviated options (--cont= for --contents, which reads any file).
const GIT_OPTIONS =
  /^(--|-p|--patch|--stat|--name-only|--name-status|--oneline|--no-merges|--first-parent|--reverse|--follow|-w|--ignore-all-space|-b|--word-diff|-M|-C|--merge-base|--cached|-s|--no-patch|-U\d+|--unified=\d+|-n\d*|-\d+|--max-count=\d+|--(format|pretty|since|until|after|before|author|grep|date|diff-filter)=[^\n]*|-L\d+,\d+:[^/][^\n]*)$/;
const OUTPUT_LIMIT = 100000;

// A path or revision argument must stay inside the repository: git diff switches to --no-index
// on its own when given a path outside it.
function insideRepo(arg: string): boolean {
  return !arg.startsWith("/") && !arg.startsWith("~") && !arg.split(/[/:]/).includes("..");
}

export default function (pi: any) {
  const root = realpathSync(process.cwd());

  pi.on("tool_call", async (event: any) => {
    if (!["read", "grep", "find", "ls"].includes(event.toolName)) return;
    // Normalise like pi's tools do (they drop a leading @ and expand ~), then check the real path;
    // a path that does not exist yet must still be inside the repository.
    let path = String(event.input.path ?? ".").replace(/^@/, "");
    if (path === "~" || path.startsWith("~/")) path = homedir() + path.slice(1);
    let target = resolve(root, path);
    try {
      target = realpathSync(target);
    } catch {
      // keep the unresolved path
    }
    const rel = relative(root, target);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      return { block: true, reason: "Only files inside the repository can be read." };
    }
  });

  pi.registerTool({
    name: "git",
    label: "git",
    description:
      "Run a read-only git command in the repository: diff, log, show or blame, e.g. " +
      '["diff", "BASE...HEAD"] or ["log", "--oneline", "BASE..HEAD"]. Long output is cut at ' +
      `${OUTPUT_LIMIT} characters; call again with offset to read the rest.`,
    parameters: {
      type: "object",
      properties: {
        args: { type: "array", items: { type: "string" }, description: "Subcommand and its arguments" },
        offset: { type: "integer", description: "Character offset to start the output at (default 0)" },
      },
      required: ["args"],
      additionalProperties: false,
    },
    async execute(_toolCallId: string, params: { args: string[]; offset?: number }, signal: AbortSignal) {
      const [sub, ...rest] = params.args;
      const bad = rest.find((a) => (a.startsWith("-") ? !GIT_OPTIONS.test(a) || a.includes("..") : !insideRepo(a)));
      if (!GIT_SUBCOMMANDS.includes(sub) || bad !== undefined) {
        throw new Error(
          `Not allowed: ${bad ?? sub}. Only ${GIT_SUBCOMMANDS.join(", ")} with common read options and paths inside the repository.`,
        );
      }
      const safe = sub === "blame" ? [] : ["--no-ext-diff", "--no-textconv"];
      const result = await pi.exec("git", ["--no-pager", sub, ...safe, ...rest], { cwd: root, signal, timeout: 60000 });
      let full = result.stdout + (result.code ? `\n${result.stderr}` : "");
      if (result.killed || result.truncated) {
        full += "\n[git was stopped (timeout or size limit): this output is incomplete. Narrow the command, e.g. one path at a time.]";
      }
      const start = params.offset ?? 0;
      let text = full.slice(start, start + OUTPUT_LIMIT) || "(no output)";
      if (start + OUTPUT_LIMIT < full.length) {
        text += `\n[Output truncated: characters ${start}-${start + OUTPUT_LIMIT} of ${full.length}. Call git again with offset=${start + OUTPUT_LIMIT} for the rest.]`;
      }
      return { content: [{ type: "text", text }], details: undefined };
    },
  });

  const schema = JSON.parse(readFileSync(process.env.REVIEW_SCHEMA_FILE!, "utf8"));
  pi.registerTool({
    name: "submit_review",
    label: "Submit review",
    description: "Submit the finished review. Call it exactly once, as your last action, with all findings.",
    parameters: schema,
    constrainedSampling: { type: "json_schema", strict: "require" },
    async execute(_toolCallId: string, params: unknown) {
      writeFileSync(process.env.REVIEW_RESULT_FILE!, JSON.stringify(params));
      return { content: [{ type: "text", text: "Review submitted." }], details: undefined, terminate: true };
    },
  });
}
