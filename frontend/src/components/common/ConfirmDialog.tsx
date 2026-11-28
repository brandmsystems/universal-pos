import type { ReactElement, ReactNode } from 'react';
import { Button } from '@/components/ui/button.js';
import { Modal } from '../platform/kit.js';

/**
 * One confirmation for an action that changes what other people can do. It says what
 * will happen, names the way back if there is one, and offers Cancel first; the action
 * is not started until the confirm button is pressed. Escape and the backdrop cancel
 * (the Modal does that, and holds both while the action is running).
 */
export function ConfirmDialog(props: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  /** A change that is hard to take back is drawn in the destructive colour. */
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): ReactElement | null {
  return (
    <Modal open={props.open} title={props.title} onClose={props.onCancel} busy={props.busy}
      footer={(
        <>
          <Button type="button" variant="ghost" onClick={props.onCancel} disabled={props.busy}>Cancel</Button>
          <Button type="button" variant={props.destructive === true ? 'destructive' : 'default'}
            onClick={props.onConfirm} disabled={props.busy}>
            {props.busy === true ? 'Working…' : props.confirmLabel}
          </Button>
        </>
      )}>
      <div className="text-sm leading-relaxed text-muted-foreground">{props.children}</div>
    </Modal>
  );
}
