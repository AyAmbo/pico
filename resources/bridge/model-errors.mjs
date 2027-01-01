import * as modules from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// Use the same provider-specific overflow rules as the pi session. Only fixed
// messages cross the socket. Pi uses their wording to select its recovery path.
export async function modelErrors(piDir) {
  try {
    const manifest = modules.findPackageJSON("@earendil-works/pi-ai", join(piDir, "package.json"));
    const { isContextOverflow } = await import(pathToFileURL(join(dirname(manifest), "dist/index.js")).href);
    return (error) => publicFailure(error, isContextOverflow);
  } catch {
    // Older Node images and custom pi layouts can still run inference.
    return publicFailure;
  }
}

function commonOverflow(error) {
  return /context[_ ]length[_ ]exceeded|exceeds the context window|greater than the context length|prompt (?:is )?too long/i.test(error.errorMessage);
}

export function publicFailure(error, isContextOverflow = commonOverflow) {
  const msg = typeof error?.errorMessage === "string" ? error.errorMessage : "";
  // Token counts in the body can themselves be three-digit numbers.
  const status = msg.match(/(?:^\s*|\b(?:HTTP(?:\/\d(?:\.\d)?)?|status(?: code)?|API error)[:\s(]+)(401|403|404|408|413|429|5\d\d)\b/i)?.[1];
  if (status === "401" || status === "403" || /authentica|sign.?in|expired|invalid.*key|unauthorized|token.*refresh/i.test(msg))
    return "Provider sign-in failed. Check Providers & models.";
  if (/insufficient_quota|quota exceeded|exceeded your current quota|billing|out of budget|usage.limit.reached/i.test(msg))
    return "Provider quota exceeded. Check your account limits or choose another provider.";
  if (status === "429" || /rate.?limit|too many requests|throttling|tokens per minute/i.test(msg))
    return "Provider rate limit reached. Wait a moment and try again.";
  if (status === "413" || (msg && isContextOverflow(error)) || /context[_ ](?:limit|window)[_ ](?:reached|exceeded|(?:is )?full)|context overflow/i.test(msg))
    return "Input exceeds the context window. If this continues, compact the session or choose a larger model.";
  return "Model request failed" + (status ? " (HTTP " + status + ")" : "") + ". Check the provider and session network.";
}
