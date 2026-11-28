import type { ReactElement, ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card.js';
import { cn } from '@/lib/utils.js';

/**
 * The pieces every dashboard is built from, so the Super Admin's and the Business
 * Admin's widgets look and behave as one system: a titled card, a one-line empty or
 * unavailable note, and a labelled bar list. A widget's data and its words are its own;
 * nothing here knows what a business sells.
 */

export function WidgetCard(props: { title: string; hint?: string; children: ReactNode; className?: string }): ReactElement {
  return (
    <Card className={cn('min-w-0 gap-0 border-border p-[18px] transition-shadow duration-200 hover:shadow-md', props.className)}>
      <CardHeader className="p-0">
        <CardTitle className="text-[13px] font-bold uppercase tracking-wider text-muted-foreground">
          {props.title}
        </CardTitle>
        {props.hint !== undefined && (
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{props.hint}</p>
        )}
      </CardHeader>
      <CardContent className="mt-3.5 p-0">{props.children}</CardContent>
    </Card>
  );
}

/** Nothing to show, and that is a true answer (as opposed to a read that failed). */
export function EmptyNote(props: { children: ReactNode }): ReactElement {
  return <p className="m-0 text-sm text-muted-foreground">{props.children}</p>;
}

/** A read that failed or that this sign-in may not make; never drawn as a zero. */
export function UnavailableNote(props: { reason: string }): ReactElement {
  return (
    <p role="status" className="m-0 text-sm text-muted-foreground">
      {props.reason === 'not-permitted' ? 'This sign-in cannot read this.' : 'Could not be read just now.'}
    </p>
  );
}

/**
 * Rows of label, bar and count. Colour never carries the meaning alone: every bar
 * has its label and number beside it.
 */
export function BarList(props: { rows: readonly { label: string; value: number }[] }): ReactElement {
  const max = Math.max(1, ...props.rows.map((row) => row.value));
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {props.rows.map((row) => (
        <li key={row.label} className="flex items-center gap-3">
          <span className="w-28 shrink-0 truncate text-sm sm:w-36">{row.label}</span>
          <div className="h-2 grow overflow-hidden rounded-full bg-muted" aria-hidden>
            <div className="h-full rounded-full bg-[color:var(--color-chart-1)]"
              style={{ width: `${(row.value / max) * 100}%` }} />
          </div>
          <span className="w-10 shrink-0 text-right font-mono text-sm tabular-nums text-muted-foreground">{row.value}</span>
        </li>
      ))}
    </ul>
  );
}
