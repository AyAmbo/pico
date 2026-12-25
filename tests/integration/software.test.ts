import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { it, expect } from "vitest";
import { BUILTINS } from "@shared/templates";
import { ImageService } from "../../src/main/container/image";
import { TemplateImages } from "../../src/main/container/templates";
import { SoftwareService } from "../../src/main/container/software";
import { DEFAULT_CONTAINER } from "../../src/main/policy/policy-service";
import { installProbe, testSession } from "./session";

// Build the fixture wheel and npm package locally. No public package servers
// or model credentials are reachable from these restricted workers.
const installLocalTools = `set -eu
mkdir -p /tmp/smallnpm
echo '{"name":"pico-local-test","version":"1.0.0","bin":{"pico-local-test":"index.js"}}' >/tmp/smallnpm/package.json
printf '#!/usr/bin/env node\\nconsole.log(42)\\n' >/tmp/smallnpm/index.js
cd /tmp/smallnpm
npm pack --silent --offline
npm install --global --no-audit --ignore-scripts --offline ./pico-local-test-1.0.0.tgz
python3 - <<'PY'
from zipfile import ZipFile
with ZipFile('/tmp/pico_test_tools-1.0-py3-none-any.whl','w') as archive:
    prefix='pico_test_tools-1.0.dist-info/'
    archive.writestr('pico_test_tools.py','answer=42')
    archive.writestr(prefix+'METADATA','Metadata-Version: 2.1\\nName: pico-test-tools\\nVersion: 1.0\\n')
    archive.writestr(prefix+'WHEEL','Wheel-Version: 1.0\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')
    archive.writestr(prefix+'RECORD','')
PY
pip install --no-index /tmp/*.whl
touch ~/.cache/extra
`;
const check = `set -eu
python3 -c 'import PIL, pico_test_tools, sys; assert sys.prefix == "/pico/tools/python" and pico_test_tools.answer == 42'
test "$(pico-local-test)" = 42
for tool in tesseract file convert identify pdftoppm pdftotext;do command -v "$tool";done
`;

it("keeps a private Python and npm environment across changes and restores selected APT packages under the worker's network", async () => {
  const { plan, podman, inside, runtime, cleanup, name, ownerTag, image } = await testSession();
  try {
    const minimal = plan({});
    const dir = minimal.mounts.find((m) => m.agent === "/workspace")!.host;
    const tools = join(dir, "..", "tools");
    mkdirSync(tools);
    const template = BUILTINS.find((t) => t.id === "standard")!;
    const images = new TemplateImages(podman, new ImageService(podman, resolve("resources/container")), dir, () => {});
    const worker = await images.ensure(template, "slirp4netns");
    const container = { ...DEFAULT_CONTAINER, network: "lan" as const };
    const base = { template, container, image: worker, helperImage: image, lanSubnets: ["192.0.2.0/24"] };
    const first = plan({ ...base, modelsVersion: "v1" });
    const software = new SoftwareService(podman, ownerTag);
    const w = { name, user: null, persistent: true };
    const shell = (script: string) => inside("/usr/bin/env", ...Object.entries(first.env).map(([k, v]) => k + "=" + v), "bash", "-ec", script);
    await runtime.ensure(first);
    const original = await podman.state(name);
    expect(original.image).toBe(worker);
    expect((await podman.state(first.network!.name)).image).toBe(image);
    await software.prepare(first, null, []);
    await shell(installLocalTools);
    await shell(installProbe);
    await shell(check);
    const selected = ["pico-apt-check"];
    const info = await software.list(w, selected);
    expect(info).toMatchObject({ apt: selected, pip: ["pico-test-tools"], npm: ["pico-local-test"], missing: [] });
    expect(info.cacheBytes).toBeGreaterThan(0);
    await software.clearCache(w);
    expect(existsSync(join(tools, ".cache", "extra"))).toBe(false);
    await runtime.stop(name);
    const next = plan({ ...base, modelsVersion: "v2", container: { ...container, pidsLimit: 4090 } });
    await runtime.ensure(next);
    await software.prepare(next, null, selected);
    expect((await podman.state(name)).id).toBe(original.id);
    await shell(check);
    expect((await software.list(w, selected)).missing).toEqual([]);
    const replacement = plan({ ...base, activeGrants: [{ id: "g", name: "grant", mode: "ro", hostPath: dir, addedAt: "" }] });
    await runtime.ensure(replacement);
    expect((await podman.state(name)).id).not.toBe(original.id);
    await shell(check);
    // Simulate an unavailable mirror, then provide the local archive as an offline repository.
    await shell("rm -f /etc/apt/sources.list.d/* /etc/apt/sources.list");
    expect(await software.prepare(replacement, null, selected)).toContain("Could not restore");
    expect((await software.list(w, selected)).missing).toEqual(selected);
    await shell(
      installProbe.split("apt-get -y")[0]! +
        `
 mkdir -p /opt/mirror
 cd /opt/mirror
 cp /tmp/pico-apt-check.deb package.deb
 dpkg-deb -f package.deb >Packages
 echo 'Filename: ./package.deb' >>Packages
 echo "Size: $(stat -c %s package.deb)" >>Packages
 echo "SHA256: $(sha256sum package.deb | cut -d' ' -f1)" >>Packages
 echo 'deb [trusted=yes] file:/opt/mirror ./' >/etc/apt/sources.list`,
    );
    expect(await software.prepare(replacement, null, selected, true)).toBeUndefined();
    expect((await software.list(w, selected)).missing).toEqual([]);
    await shell(check);
    expect(await inside("cat", "/etc/resolv.conf")).toBe("");
    expect((await podman.exec(["exec", first.network!.name, "iptables", "-S", "OUTPUT"])).stdout).toContain("-P OUTPUT DROP");
  } finally {
    await cleanup();
  }
});
