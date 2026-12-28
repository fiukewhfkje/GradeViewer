import { equal, random } from "../worker/crypto";
import { failure, json, readBody, type Env } from "../worker/http";
import { PortalService } from "../worker/portal";
import { ApiError, type Fetcher } from "../worker/provider";

export class CredentialVault {
  protected upstream: Fetcher = fetch;
  private pending = false;
  private session?: string;
  constructor(
    private ctx: DurableObjectState,
    private env: Env & { APP_PASSWORD?: string },
  ) {
    if (import.meta.env?.MODE !== "test" || env.DIRECTORY || !env.APP_PASSWORD)
      throw new Error("Fixture only");
  }
  private service() {
    return new PortalService(
      this.ctx.storage,
      this.env.APP_PASSWORD!,
      this.env.BROWSER,
      this.upstream,
      "carmen",
      {
        acquisitionPending: () => this.pending,
        schedule: (task) => {
          this.pending = true;
          this.ctx.waitUntil(
            task
              .then((run) => run())
              .finally(() => {
                this.pending = false;
              }),
          );
        },
      },
    );
  }
  async alarm() {
    await this.service().expire();
  }
  async fetch(request: Request) {
    try {
      const path = new URL(request.url).pathname;
      const data = await readBody(request);
      if (
        path === "/api/login" &&
        typeof data.password === "string" &&
        (await equal(data.password, this.env.APP_PASSWORD!))
      ) {
        this.session = "fixture=" + random();
        return json({ ok: true }, 200, { "Set-Cookie": this.session });
      }
      if (
        !this.session ||
        request.headers.get("Cookie") !== this.session ||
        path !== "/api/carmen/start"
      )
        throw new ApiError(401, "signInRequired");
      return json(await this.service().handle("start", data));
    } catch (error) {
      return failure(error);
    }
  }
}
