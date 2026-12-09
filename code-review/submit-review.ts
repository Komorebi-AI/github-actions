// pi extension for code review: a final submit_review tool whose arguments are code-review/schema.json
// (enforced by OpenAI strict mode) and are written to REVIEW_RESULT_FILE; a read-only git tool; and a
// guard that keeps the read tools inside the checkout, so a symlink in the PR cannot expose files
// such as /proc/self/environ, which holds the API key.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

const GIT_SUBCOMMANDS = ["diff", "log", "show", "blame"];
// Options that write files, read outside the repository or run external programs.
const GIT_FORBIDDEN = /^(-o|--output|--no-index|--contents|--ext-diff|--textconv|--exec|--upload-pack)/;

export default function (pi: any) {
  const root = realpathSync(process.cwd());

  pi.on("tool_call", async (event: any) => {
    if (!["read", "grep", "find", "ls"].includes(event.toolName)) return;
    let target: string;
    try {
      target = realpathSync(resolve(root, event.input.path ?? "."));
    } catch {
      return; // the path does not exist; the tool reports that itself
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
      '["diff", "BASE...HEAD"] or ["log", "--oneline", "BASE..HEAD"].',
    parameters: {
      type: "object",
      properties: { args: { type: "array", items: { type: "string" }, description: "Subcommand and its arguments" } },
      required: ["args"],
      additionalProperties: false,
    },
    async execute(_toolCallId: string, params: { args: string[] }, signal: AbortSignal) {
      const [sub, ...rest] = params.args;
      if (!GIT_SUBCOMMANDS.includes(sub) || rest.some((a) => GIT_FORBIDDEN.test(a))) {
        throw new Error(`Only ${GIT_SUBCOMMANDS.join(", ")} are allowed, without options that write or read outside the repository.`);
      }
      const safe = sub === "blame" ? [] : ["--no-ext-diff", "--no-textconv"];
      const result = await pi.exec("git", ["--no-pager", sub, ...safe, ...rest], { cwd: root, signal, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
      const text = (result.stdout + (result.code ? `\n${result.stderr}` : "")).slice(0, 200000);
      return { content: [{ type: "text", text: text || "(no output)" }], details: undefined };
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
