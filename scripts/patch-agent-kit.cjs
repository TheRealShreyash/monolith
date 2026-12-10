// Patches for @inngest/agent-kit's Gemini adapter. Idempotent; runs on every
// install via the `postinstall` script.
//
// 1. Gemini 3 models reject function-call history that is missing a
//    `thoughtSignature` (HTTP 400), and agent-kit rebuilds that history
//    without one. Add Google's documented "skip validation" value.
// 2. Gemini rejects a request whose last turn is a model turn (HTTP 400
//    "Requests ending with a model turn are not supported"). agent-kit can
//    produce exactly that when the model answers with text and the agent
//    loop runs again. Append a short user turn in that case.
// 3. OpenAI-compatible providers (like DeepSeek) reject consecutive
//    `assistant` messages. When a model returns both text and tool_calls in one
//    turn, agent-kit's responseParser splits them into a text message followed
//    by a tool_call message, producing two back-to-back assistant turns in
//    requestParser2. Merge consecutive assistant turns back into one.
const fs = require("fs");
const path = require("path");

const dist = path.join(
  __dirname,
  "..",
  "node_modules",
  "@inngest",
  "agent-kit",
  "dist",
);

const SIGNATURE_MARKER = "skip_thought_signature_validator";
const signaturePattern =
  /(functionCall: \{\s*name: m\.tools\[0\]\.name,\s*args: m\.tools\[0\]\.input\s*\})/g;

const CONTINUE_MARKER = "monolith-continue-turn";
const contentsLine = "const contents = messages.map((m) => messageToContent(m));";
const contentsPatched = `${contentsLine}
  /* ${CONTINUE_MARKER} */
  if (contents.length > 0 && contents[contents.length - 1].role === "model") {
    contents.push({
      role: "user",
      parts: [
        {
          text: "Continue. If everything is finished, reply with the <task_summary>. Otherwise carry on and create any remaining files."
        }
      ]
    });
  }`;

const OPENAI_MERGE_MARKER = "monolith-openai-merge-assistant";
const openaiToolsAnchor = /(\r?\n  if \(tools == null \? void 0 : tools\.length\) \{\r?\n    request\.tool_choice = toolChoice2\(tool_choice\);)/;
const openaiMergeBlock = `
  /* ${OPENAI_MERGE_MARKER} */
  const merged = [];
  for (const msg of request.messages) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === "assistant" && msg.role === "assistant" && !prev.tool_calls) {
      if (typeof msg.content === "string" && msg.content) {
        prev.content = prev.content ? \`\${prev.content}\\n\${msg.content}\` : msg.content;
      }
      if (msg.tool_calls) {
        prev.tool_calls = msg.tool_calls;
      }
    } else {
      merged.push(msg);
    }
  }
  request.messages = merged;`;

if (!fs.existsSync(dist)) process.exit(0);

for (const file of fs.readdirSync(dist)) {
  if (!/\.(c?js)$/.test(file)) continue;
  const full = path.join(dist, file);
  let src = fs.readFileSync(full, "utf8");
  let changed = false;

  if (!src.includes(SIGNATURE_MARKER) && signaturePattern.test(src)) {
    signaturePattern.lastIndex = 0;
    src = src.replace(
      signaturePattern,
      `$1,\n                thoughtSignature: "${SIGNATURE_MARKER}"`,
    );
    changed = true;
  }

  if (!src.includes(CONTINUE_MARKER) && src.includes(contentsLine)) {
    src = src.replace(contentsLine, contentsPatched);
    changed = true;
  }

  if (!src.includes(OPENAI_MERGE_MARKER) && openaiToolsAnchor.test(src)) {
    src = src.replace(openaiToolsAnchor, `${openaiMergeBlock}$1`);
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(full, src);
    console.log(`[patch-agent-kit] patched ${file}`);
  }
}
