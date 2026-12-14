import { expect, test } from "nsh/test";
import { applyLspUi, parseLspUi } from "./settings";

test("saving the language server form keeps a configured timeout", () => {
  const doc: Record<string, unknown> = {
    lsp: {
      servers: [
        { name: "ty", command: "ty", args: ["server"], languages: ["python"], features: ["hover"], timeout_ms: 20000 },
      ],
    },
  };
  const { builtIn, custom } = parseLspUi(doc);
  expect(builtIn.find((entry) => entry.name === "ty")?.timeoutMs).toBe(20000);
  applyLspUi(doc, builtIn, custom);
  const servers = (doc.lsp as { servers: { name: string; timeout_ms?: number }[] }).servers;
  expect(servers.find((server) => server.name === "ty")?.timeout_ms).toBe(20000);
});
