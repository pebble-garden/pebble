import type { ReactNode } from 'react'
import { Icon } from '../icons/Icon'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import '../components/loading/skeletons.css'

export function ErrorMessage({ children }: { children?: ReactNode }) {
  return children ? (
    <p role="alert" className="account-error">
      {children}
    </p>
  ) : null;
}
// Generic placeholder for panels and dialogs without a page-specific skeleton.
function Loading() {
  return (
    <div className="inline-skeleton" role="status" aria-label="Loading">
      <span className="skeleton-shape skeleton-line" aria-hidden="true" />
      <span className="skeleton-shape skeleton-line" aria-hidden="true" />
      <span className="skeleton-shape skeleton-line short" aria-hidden="true" />
    </div>
  );
}
export function Empty({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <Card className="blank">
      <h3>{title}</h3>
      {children}
    </Card>
  );
}
// A friendly empty screen: gently animated icon, short title, optional next step.
export function EmptyState({ icon, title, text, action }: { icon: string; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-state-icon" aria-hidden="true"><Icon name={icon} /></span>
      <p className="empty-state-title">{title}</p>
      {text && <p className="empty-state-text">{text}</p>}
      {action}
    </div>
  );
}
export function ResourceState({
  loading,
  error,
  reload,
  skeleton,
}: {
  loading: boolean;
  error: string;
  reload: () => void;
  skeleton?: ReactNode;
}) {
  return (
    <>
      {loading && !error && (skeleton ?? <Loading />)}
      <ErrorMessage>{error}</ErrorMessage>
      {error && (
        <Button variant="secondary" onClick={reload}>
          Reload saved data
        </Button>
      )}
    </>
  );
}
