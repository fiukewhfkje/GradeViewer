import { useState } from "react";
import { api, errorMessage, RequestError } from "./api";
import { Dialog } from "./Dialogs";

export function CarmenReport({
  available,
  busy,
}: {
  available: boolean;
  busy: boolean;
}) {
  const [report, setReport] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  if (!available) return null;
  return (
    <>
      <button
        className="settings-action"
        disabled={busy || loading}
        onClick={async () => {
          setError("");
          setLoading(true);
          try {
            const summary = await api<unknown>("carmen/compatibility");
            if (!summary) throw new RequestError("compatibilityUnavailable");
            setReport(JSON.stringify(summary, null, 2));
          } catch (e) {
            setError(errorMessage(e));
          } finally {
            setLoading(false);
          }
        }}
      >
        View compatibility report
      </button>
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
      {report && (
        <Dialog title="Carmen compatibility" close={() => setReport("")}>
          <pre className="carmen-report">{report}</pre>
        </Dialog>
      )}
    </>
  );
}
