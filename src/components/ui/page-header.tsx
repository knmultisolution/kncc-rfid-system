export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="relative pl-4">
        <span className="absolute bottom-1 left-0 top-1 w-1 rounded-full bg-gradient-to-b from-brand-400 to-brand-600" />
        <h1 className="text-xl font-bold tracking-tight text-navy-950 dark:text-white sm:text-2xl">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500 dark:text-slate-400">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
