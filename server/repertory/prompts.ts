import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NAMES = {
  extract: "prompt_extract_v1.txt",
  parse: "prompt_parse_v3.txt",
  select: "prompt_select_v1.txt",
  conclusion: "prompt_conclusion_v1.txt",
} as const;

export type PromptName = keyof typeof NAMES;

export function loadPrompt(name: PromptName): string {
  const file = path.join(promptDir(), NAMES[name]);
  return fs.readFileSync(file, "utf8");
}

export function fillPrompt(template: string, slots: Record<string, string>): string {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_match, key: string) => slots[key] ?? "");
}

function promptDir(): string {
  const besideModule = path.join(path.dirname(fileURLToPath(import.meta.url)), "prompts");
  if (fs.existsSync(path.join(besideModule, NAMES.extract))) return besideModule;
  const besideBundle = path.join(path.dirname(fileURLToPath(import.meta.url)), "prompts");
  if (fs.existsSync(path.join(besideBundle, NAMES.extract))) return besideBundle;
  return path.join(process.cwd(), "server", "repertory", "prompts");
}
