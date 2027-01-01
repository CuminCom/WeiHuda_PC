import { useCallback, useEffect, useState, type AnimationEvent } from 'react';
import './update-notifications.css';

export type UpdateNotification = {
  id: string;
  title: string;
  description: string;
};

export type UpdateNotificationsProps = {
  items: UpdateNotification[];
  onDismiss: (ids: string[]) => void;
};

type ToastCardProps = {
  title: string;
  description?: string;
  dismissIds: string[];
  showProgress: boolean;
  stacked?: boolean;
  onDismiss: (ids: string[]) => void;
};

function ToastCard({ title, description, dismissIds, showProgress, stacked = false, onDismiss }: ToastCardProps) {
  const [exiting, setExiting] = useState(false);
  const dismissKey = dismissIds.join('\u0000');
  useEffect(() => {
    const exitTimer = window.setTimeout(() => setExiting(true), 5000);
    const dismissTimer = window.setTimeout(() => onDismiss(dismissKey.split('\u0000')), 5200);
    return () => {
      window.clearTimeout(exitTimer);
      window.clearTimeout(dismissTimer);
    };
  }, [dismissKey, onDismiss]);

  const handleAnimationEnd = (event: AnimationEvent<HTMLElement>) => {
    if (event.target === event.currentTarget && event.animationName === 'update-toast-exit') {
      onDismiss(dismissKey.split('\u0000'));
    }
  };

  return (
    <article className={`update-toast${stacked ? ' update-toast--stack' : ''}${exiting ? ' is-exiting' : ''}`} onAnimationEnd={handleAnimationEnd}>
      <button className="update-toast__close" type="button" aria-label={stacked ? `关闭这 ${dismissIds.length} 条更新通知` : `关闭：${title}`} onClick={() => onDismiss(dismissKey.split('\u0000'))}>
        <span aria-hidden="true">×</span>
      </button>
      <div className="update-toast__copy">
        <strong>{title}</strong>
        {description !== undefined && <p>{description}</p>}
      </div>
      {showProgress && <div className="update-toast__progress" />}
    </article>
  );
}

export function UpdateNotifications({ items, onDismiss }: UpdateNotificationsProps) {
  const [stackProgress, setStackProgress] = useState(false);
  const [overflowMode, setOverflowMode] = useState(false);
  const stacked = items.length > 3 || (overflowMode && items.length > 2);
  const dismissVisible = useCallback((ids: string[]) => {
    if (stacked && ids.length === 1) setStackProgress(true);
    onDismiss(ids);
  }, [onDismiss, stacked]);
  useEffect(() => {
    if (items.length > 3) setOverflowMode(true);
    else if (items.length <= 2) { setOverflowMode(false); setStackProgress(false); }
  }, [items.length]);
  if (items.length === 0) return null;

  const visibleItems = stacked ? items.slice(0, 2) : items;
  const hiddenItems = stacked ? items.slice(2) : [];
  const stackKey = hiddenItems.map((item) => item.id).join('\u0000');

  return (
    <div className="update-notifications" aria-live="polite" aria-label="更新通知">
      {visibleItems.map((item, index) => (
        <ToastCard
          key={stacked ? `${item.id}:${index === 0 ? 'top' : 'queued'}` : item.id}
          title={item.title}
          description={item.description}
          dismissIds={[item.id]}
          showProgress={!stacked || index === 0 || (stackProgress && index === 1)}
          onDismiss={dismissVisible}
        />
      ))}
      {stacked && (
        <ToastCard
          key={`stack-${stackKey}`}
          title={`另有 ${hiddenItems.length} 个更新`}
          dismissIds={hiddenItems.map((item) => item.id)}
          showProgress={stackProgress}
          stacked
          onDismiss={dismissVisible}
        />
      )}
    </div>
  );
}

export default UpdateNotifications;
