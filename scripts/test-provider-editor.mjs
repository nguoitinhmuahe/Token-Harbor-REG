import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const editor = readFileSync("src/app/admin/providers/editor.tsx", "utf8");
const page = readFileSync("src/app/admin/providers/page.tsx", "utf8");

// Execute the form's actual state initializers without mounting Next's UI shell.
function initial(field, provider) {
  const expression = editor.match(new RegExp(`const \\[${field}, [^\\]]+\\] = useState\\(([^;]+)\\);`))?.[1];
  assert.ok(expression, `Missing ${field} state initializer`);
  return vm.runInNewContext(expression, { provider });
}
for (const path of ["/v1/messages", "/custom/chat", "/chat/completions"]) {
  const provider = { chat_path: path, notes: "Keep these notes" };
  assert.equal(initial("chatPath", provider), path);
  assert.equal(initial("notes", provider), provider.notes);
}
assert.equal(initial("chatPath", null), "/chat/completions");
assert.equal(initial("notes", null), "");
assert.equal(initial("notes", { notes: null }), "");
for (const field of ["chat_path", "notes"]) {
  assert.match(page, new RegExp(`${field}: row\\.${field}`), `Server must forward saved ${field}`);
}
console.log("PASS provider editor preserves saved chat paths and notes; new providers retain defaults");
