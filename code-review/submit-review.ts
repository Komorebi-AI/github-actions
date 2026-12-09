// pi extension: the final tool of a review. Its arguments are code-review/schema.json, enforced by
// OpenAI strict mode, and they are written to REVIEW_RESULT_FILE for the post job.
import { readFileSync, writeFileSync } from "node:fs";

export default function (pi: any) {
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
