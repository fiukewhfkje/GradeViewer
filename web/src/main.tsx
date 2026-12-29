import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { api, errorMessage, type Status } from "./api";
import { bindUser, canReadCache, workspace, revokeAccess } from "./repository";

const root = createRoot(document.getElementById("root")!);

async function mount() {
  try {
    let initial = await workspace();
    let status: Status | undefined;
    if (
      !canReadCache(initial.saved, initial.receipt, Date.now(), initial.userId)
    ) {
      status = await api<Status>("status");
      if (!status.authenticated || !status.user) {
        if (initial.userId) {
          await revokeAccess(
            initial.receipt,
            initial.generation,
            () => true,
            initial.userId,
          );
        }
        root.render(<App initialStatus={status} />);
        return;
      }
      initial = await workspace(status.user.id);
    }
    if (!initial.userId || initial.receipt?.locked) {
      root.render(<App initialStatus={status} />);
      return;
    }
    bindUser(initial.userId);
    root.render(
      <React.StrictMode>
        <App initial={initial} initialStatus={status} />
      </React.StrictMode>,
    );
  } catch (error) {
    root.render(
      <main className="hosted-auth">
        <section className="hosted-card">
          <h1>GradeViewer</h1>
          <p role="alert">{errorMessage(error)}</p>
          <button className="primary" onClick={() => location.reload()}>
            Retry
          </button>
        </section>
      </main>,
    );
  }
}
void mount();
