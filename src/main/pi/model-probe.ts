import type { Podman } from "../container/podman";
import type { Worker } from "../container/software";
import { fields, isObject, stringValue, type ProbeRequest, type ProbeResult } from "@shared/model-config";
import { readCredentials } from "./credentials";

// Fixed program and stdin, never a shell or keys in command arguments. No redirects,
// no response bodies in errors and no host fallback, even if the worker has stopped.
export const PROBE_PROGRAM = `
(async () => {
  const {url, headers} = JSON.parse(require("node:fs").readFileSync(0,"utf8"));
  const res = await fetch(url,{headers, redirect:"manual",signal:AbortSignal.timeout(8000)});
  const result={status:res.status,listed:false,models:[]};
  if(res.ok) {
    const chunks=[];
    let size=0;
    for await(const part of res.body || []) {
      size+=part.length;
      if(size>2097152)break;
      chunks.push(part);
    }
    if(size<=2097152) {
      try {
        const body=JSON.parse(Buffer.concat(chunks).toString());
        const list=body.data??body.models;
        if(Array.isArray(list)){
          result.listed=true;
          for(const row of list){
            const id=row?.id??row?.name?.replace(/^models\\//,"");
            if(typeof id==="string"&&id.length>0&&id.length<=300)result.models.push(id);
            if(result.models.length>=1000)break;
          }
        }
      } catch {}
    }
  }
  process.stdout.write(JSON.stringify(result));
})().catch(err=>{process.exitCode=err.name==="TimeoutError"?2:1});
`;

function literal(value: string) {
  if (value.startsWith("!") || value.includes("$"))
    throw new Error("The connection check cannot evaluate commands or environment references. Try without credentials.");
  return value;
}

export function probeInput(req: ProbeRequest, storedKey?: string) {
  const c = req.connection;
  let url: URL;
  try {
    url = new URL(stringValue(c.baseUrl));
  } catch {
    throw new Error("Enter the API base URL first.");
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error("Use an HTTP(S) base URL without credentials, query or fragment.");
  url.pathname = url.pathname.replace(/\/+$/, "") + "/models";
  const headers: Record<string, string> = {};
  if (req.useStoredKey) {
    const key = literal(storedKey ?? stringValue(c.apiKey));
    if (c.api === "anthropic-messages") headers["anthropic-version"] = "2023-06-01";
    if (key) {
      if (c.api === "anthropic-messages" && !c.authHeader) headers["x-api-key"] = key;
      else if (c.api === "google-generative-ai" && !c.authHeader) headers["x-goog-api-key"] = key;
      else headers.authorization = "Bearer " + key;
    }
    for (const [k, v] of Object.entries(fields(c.headers))) {
      if (
        !/^[a-z0-9._-]+$/i.test(k) ||
        /^(host|connection|content-length|transfer-encoding|upgrade|proxy-.*|__proto__)$/i.test(k) ||
        typeof v !== "string" ||
        /[\r\n]/.test(v)
      )
        throw new Error("Request contains an unsupported header.");
      headers[k.toLowerCase()] = literal(v);
    }
  }
  return JSON.stringify({ url: url.href, headers });
}

export async function probeModels(
  podman: Podman,
  owner: string,
  worker: Worker & { helperImage?: string; network?: { name: string; dnsDisabled: boolean; resolverPath?: string } },
  req: ProbeRequest,
  dir: string,
  savedUrl?: string,
): Promise<ProbeResult> {
  let key: string | undefined;
  if (req.useStoredKey) {
    const auth = readCredentials(dir);
    if (Object.hasOwn(auth, req.provider)) {
      const cred = fields(auth[req.provider]);
      if (cred.type !== "api_key" || typeof cred.key !== "string")
        throw new Error("Subscription tokens are never used for discovery. Try without credentials.");
      if (!savedUrl || req.connection.baseUrl !== savedUrl) throw new Error("Save this endpoint first to use its stored profile key.");
      key = cred.key;
    }
  }
  const input = probeInput(req, key);
  const state = await podman.state(worker.name);
  if (!state.id || state.owner !== owner || state.networkFor || state.state !== "running")
    throw new Error("The selected session container is no longer running.");
  const user = worker.user ? ["--user", worker.user] : [];
  if (!worker.helperImage) throw Error("Restart pi to use isolated model discovery.");
  const net = worker.network;
  const files = net ? await podman.networkFiles(net.name, net.dnsDisabled, net.resolverPath) : [];
  // A probe may carry a profile key. Share only the session's network.
  const result = await podman.exec(
    [
      "run",
      "--rm",
      "-i",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--network",
      "container:" + state.id,
      ...(files.length ? ["--no-hosts", ...files] : []),
      ...user,
      "--entrypoint",
      "/usr/local/bin/node",
      worker.helperImage,
      "-e",
      PROBE_PROGRAM,
    ],
    {
      input,
      timeoutMs: 12000,
    },
  );
  if (result.timedOut || result.code === 2) throw new Error("The endpoint timed out from this session.");
  if (result.code !== 0) throw new Error("No response from this session. Check the URL, server, DNS, TLS and session network rules.");
  let data: unknown;
  try {
    data = JSON.parse(result.stdout);
  } catch {
    /* reject unexpected worker output */
  }
  if (!isObject(data) || typeof data.status !== "number" || !Array.isArray(data.models)) throw new Error("Unexpected response from the session container.");
  const ids = data.models.slice(0, 1000).filter((v): v is string => typeof v === "string" && v.length <= 300 && !!v.trim() && !/[\x00-\x1f]/.test(v));
  return { status: data.status, listed: data.listed === true, models: [...new Set(ids)] };
}
