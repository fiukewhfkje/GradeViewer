import { execFileSync } from "node:child_process";

const config = "wrangler.gradeviewer.jsonc";
const confirm = "--confirm-replace-gradeviewer";
const required = {
  OWNER_EMAIL: "",
  OWNER_PASSWORD: "",
  MASTER_VAULT_SECRET: "",
  ADMIN_ENABLED: "=1",
  ALLOWED_ORIGIN: "=https://gradeviewer.fiukewhfkje.workers.dev",
};
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== confirm)) {
  console.error(`Usage: npm run cutover:primary [-- ${confirm}]`);
  process.exit(1);
}

async function checkSecrets() {
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const account = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!token || !account) {
    console.error(
      "Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID before cutover.",
    );
    process.exit(1);
  }
  let names;
  try {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/workers/scripts/gradeviewer/secrets`,
      {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      },
    );
    const data = await response.json();
    if (!response.ok || data.success !== true || !Array.isArray(data.result))
      throw new Error();
    names = new Set(data.result.map((item) => item.name));
  } catch {
    console.error(
      "Could not verify gradeviewer secret names. Check account and token permissions.",
    );
    process.exit(1);
  }
  const missing = Object.keys(required).filter((name) => !names.has(name));
  if (missing.length) {
    console.error("Missing gradeviewer secrets. Set them before retrying.");
    for (const name of missing)
      console.error(`npx wrangler secret put --config ${config} ${name}`);
    process.exit(1);
  }
}

const live = args[0] === confirm;
console.log(
  "Live cutover permanently deletes CredentialVault and its stored data. Export a backup first.",
);
console.log("Required gradeviewer secrets (only names can be verified)");
for (const [name, suffix] of Object.entries(required))
  console.log(name + suffix);
if (live) await checkSecrets();
execFileSync("npm", ["run", "build"], { stdio: "inherit" });
execFileSync(
  "npx",
  ["wrangler", "deploy", "--config", config, ...(live ? [] : ["--dry-run"])],
  { stdio: "inherit" },
);
if (!live)
  console.log(
    `To replace the live Worker, run npm run cutover:primary -- ${confirm}`,
  );
