import { brand } from "./ui.js";
import { socketRequest, socketAvailableHint } from "./socket-client.js";
import type { AgentMeta } from "./agents-store.js";
import { t } from "./i18n.js";

function printAgentsTable(agents: AgentMeta[]): void {
  if (agents.length === 0) {
    console.log(brand.dim(t("cli.agent.none")));
    return;
  }
  for (const agent of agents) {
    console.log(`${brand.accent(agent.id)} — ${agent.name}`);
    if (agent.description) console.log(`  ${brand.dim(agent.description)}`);
  }
}

export async function runAgentCli(args: string[]): Promise<void> {
  const [sub, ...rest] = args;

  try {
    if (sub === "list" || !sub) {
      const res = await socketRequest({ type: "list_agents" }, ["agents"]);
      printAgentsTable(res.agents as AgentMeta[]);
      return;
    }

    if (sub === "add") {
      const name = rest.find((a) => !a.startsWith("--"));
      if (!name) {
        console.error(brand.error(t("cli.agent.usageAdd")));
        process.exitCode = 1;
        return;
      }
      const descIndex = rest.indexOf("--description");
      const description = descIndex !== -1 ? rest[descIndex + 1] : undefined;
      const res = await socketRequest({ type: "create_agent", name, description }, ["agent_created"]);
      const agent = res.agent as AgentMeta;
      console.log(brand.success(`✔ ${t("cli.agent.created", { id: agent.id, name: agent.name })}`));
      return;
    }

    if (sub === "remove" || sub === "rm") {
      const agentId = rest[0];
      if (!agentId) {
        console.error(brand.error(t("cli.agent.usageRemove")));
        process.exitCode = 1;
        return;
      }
      await socketRequest({ type: "remove_agent", agentId }, ["ok"]);
      console.log(brand.success(`✔ ${t("cli.agent.removed", { id: agentId })}`));
      return;
    }

    console.error(brand.error(t("cli.agent.unknownSubcommand", { name: sub })));
    console.log(t("cli.agent.usage"));
    process.exitCode = 1;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT") {
      console.error(brand.error(socketAvailableHint()));
    } else {
      console.error(brand.error(error instanceof Error ? error.message : String(error)));
    }
    process.exitCode = 1;
  }
}
