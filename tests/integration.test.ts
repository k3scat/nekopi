import { expect, test } from "bun:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createSdkFixture } from "./helpers/model-server.ts";

test("loads the package manifest through Pi's extension loader", async () => {
  const fixture = await createSdkFixture({ loadPackage: true });
  try {
    expect(fixture.loadDiagnostics).toEqual({ errors: [], warnings: [] });
    expect(fixture.session.getActiveToolNames().sort()).toEqual(["bash"]);
    fixture.setResponses([fauxAssistantMessage("Ready.")]);
    await fixture.session.prompt("Report readiness.");
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.errors).toEqual([]);
  } finally {
    await fixture.cleanup();
  }
});

test("a host's own tools and selection survive startup and reload", async () => {
  const own = (name: string) => defineTool({ name, label: name, description: `Own ${name}.`, defaultActive: false,
    parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }) });
  const fixture = await createSdkFixture({ customTools: [own("read"), own("grep")] });
  try {
    expect(fixture.session.getActiveToolNames()).toContain("read");
    expect(fixture.session.getToolDefinition("read")?.description).toBe("Own read.");
    fixture.session.setActiveToolsByName(["bash"]);
    await fixture.session.reload();
    expect(fixture.session.getActiveToolNames()).toEqual(["bash"]);
    expect(fixture.session.getToolDefinition("grep")?.description).toBe("Own grep.");
    expect(fixture.errors).toEqual([]);
  } finally { await fixture.cleanup(); }
});
