export function LicenseStatusFilter({ value, onChange }: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
      License status
      <select aria-label="License status" value={value} onChange={(event) => onChange(event.target.value)}
        className="h-11 max-w-full rounded-md border border-input bg-card px-3 text-base">
        <option value="all">All license statuses</option>
        <option value="licensed">Licensed</option>
        <option value="unlicensed">Unlicensed</option>
        <option value="pending">Pending</option>
      </select>
    </label>
  );
}
