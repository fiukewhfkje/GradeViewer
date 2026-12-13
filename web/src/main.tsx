import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { workspace, type WorkspaceData } from "./repository";

const root = createRoot(document.getElementById("root")!);

async function mount() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const initial = await Promise.race<WorkspaceData | undefined>([
    workspace().catch(() => undefined),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), 120);
    }),
  ]).finally(() => clearTimeout(timer));
  root.render(
    <React.StrictMode>
      <App initial={initial} />
    </React.StrictMode>,
  );
}

void mount();
