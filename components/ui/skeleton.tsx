import { cn } from '@/lib/utils';

function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-md bg-white/[0.06] after:pointer-events-none after:absolute after:inset-0 after:bg-gradient-to-r after:from-transparent after:via-white/[0.08] after:to-transparent after:motion-safe:animate-[shimmer_1.8s_ease-in-out_infinite] motion-reduce:after:hidden',
        className,
      )}
      {...props}
    />
  );
}

export { Skeleton };
