import {
  createRemoteJWKSet,
  customFetch,
  decodeJwt,
  jwtVerify,
  type JWTPayload,
} from "jose";
import { hash } from "./crypto";
import type { Fetcher } from "./provider";

declare const __GRADEVIEWER_REPO__: string | undefined;
declare const __GRADEVIEWER_BRANCH__: string | undefined;

const issuer = "https://token.actions.githubusercontent.com";
const workflow = ".github/workflows/gradeviewer-owner.yml";
export const setupCookie = "__Host-gradeviewer-setup";
export const setupLifetime = 15 * 60;
export const setupNonce = /^[\w-]{43}$/;

export function ownerRepository(origin: string) {
  const repository =
    typeof __GRADEVIEWER_REPO__ === "string" ? __GRADEVIEWER_REPO__ : "";
  const branch =
    typeof __GRADEVIEWER_BRANCH__ === "string" ? __GRADEVIEWER_BRANCH__ : "";
  if (
    !/^https:\/\/gradeviewer(?:-[a-z\d]+)*\.[a-z\d][a-z\d-]{0,62}\.workers\.dev$/.test(
      origin,
    ) ||
    !/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repository) ||
    /\/(?:\.|\.\.)$/.test(repository) ||
    repository.toLowerCase() === "fiukewhfkje/gradeviewer" ||
    !/^[\w./-]+$/.test(branch)
  )
    return undefined;
  return { repository, branch, owner: repository.split("/")[0] };
}

type OwnerRepository = NonNullable<ReturnType<typeof ownerRepository>>;

export async function setupChallenge(nonce: string) {
  return (await hash(nonce))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=$/, "");
}

export function ownerIssue(
  repository: string,
  origin: string,
  challenge: string,
) {
  const issue = new URL(`https://github.com/${repository}/issues/new`);
  issue.searchParams.set("title", "Verify GradeViewer ownership");
  issue.searchParams.set(
    "body",
    `${origin}/api/setup/verify?challenge=${challenge}`,
  );
  return issue.href;
}

function matchesOwner(claims: JWTPayload, copy: OwnerRepository) {
  return (
    typeof claims.repository === "string" &&
    claims.repository.toLowerCase() === copy.repository.toLowerCase() &&
    claims.repository_visibility === "private" &&
    typeof claims.actor === "string" &&
    claims.actor.toLowerCase() === copy.owner.toLowerCase() &&
    typeof claims.actor_id === "string" &&
    /^\d+$/.test(claims.actor_id) &&
    claims.actor_id === claims.repository_owner_id &&
    claims.event_name === "issues" &&
    claims.ref === `refs/heads/${copy.branch}` &&
    typeof claims.workflow_ref === "string" &&
    claims.workflow_ref.slice(copy.repository.length) ===
      `/${workflow}@refs/heads/${copy.branch}` &&
    claims.workflow_ref.slice(0, copy.repository.length).toLowerCase() ===
      copy.repository.toLowerCase()
  );
}

export function githubOwnerVerifier(fetcher: Fetcher) {
  const keys = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"), {
    [customFetch]: (url, options) => fetcher(new Request(url, options)),
  });
  return async (token: string, audience: string, copy: OwnerRepository) => {
    try {
      const claims = decodeJwt(token);
      if (
        claims.iss !== issuer ||
        claims.aud !== audience ||
        !matchesOwner(claims, copy)
      )
        return false;
      const { payload } = await jwtVerify(token, keys, {
        issuer,
        audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "iat"],
        maxTokenAge: "5m",
      });
      return matchesOwner(payload, copy);
    } catch {
      return false;
    }
  };
}
