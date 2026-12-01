export default function DashboardLoading() {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-4">
      <p className="text-[12.5px] text-muted">Loading dashboard…</p>
      <div aria-hidden="true" className="rounded-xl border border-line bg-panel p-5">
        <div className="mb-5 h-8 w-36 rounded bg-panel-2" />
        <div className="space-y-3">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="h-10 rounded bg-panel-2" />
          ))}
        </div>
      </div>
    </div>
  );
}
