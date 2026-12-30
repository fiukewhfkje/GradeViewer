import { LoadingIndicator } from "./LoadingIndicator";

export function AdminLoading() {
  return (
    <section className="hosted-card admin-overview" role="status">
      <div className="admin-loading">
        <LoadingIndicator />
        Loading host metrics and invite list…
      </div>
      <div className="admin-metrics-grid" aria-hidden="true">
        {["Invited seats", "Active connections", "Cloud Browser"].map((label) => (
          <div className="admin-metric" key={label}>
            <span className="admin-metric-label">{label}</span>
            <span className="admin-placeholder" />
            <span className="admin-placeholder" />
          </div>
        ))}
      </div>
    </section>
  );
}
