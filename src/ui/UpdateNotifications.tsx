import { useCallback, useEffect, useState, type AnimationEvent } from 'react';
import './update-notifications.css';

export type UpdateNotification = {
  id: string;
  target: 'program' | 'plugins';
  title: string;
  description: string;
};

export type UpdateNotificationsProps = {
  items: UpdateNotification[];
  onDismiss: (ids: string[]) => void;
  onOpen: (target: UpdateNotification['target']) => void;
};

type ToastCardProps = {
  title: string;
  description?: string;
  target: UpdateNotification['target'];
  dismissIds: string[];
  showProgress: boolean;
  stacked?: boolean;
  onDismiss: (ids: string[]) => void;
  onOpen: UpdateNotificationsProps['onOpen'];
};

function ToastCard({ title, description, target, dismissIds, showProgress, stacked = false, onDismiss, onOpen }: ToastCardProps) {
  const [exiting, setExiting] = useState(false);
  const [focused, setFocused] = useState(false);
  const dismissKey = dismissIds.join('\u0000');
  useEffect(() => {
    if (focused) return;
    const exitTimer = window.setTimeout(() => setExiting(true), 5000);
    const dismissTimer = window.setTimeout(() => onDismiss(dismissKey.split('\u0000')), 5200);
    return () => {
      window.clearTimeout(exitTimer);
      window.clearTimeout(dismissTimer);
    };
  }, [dismissKey, focused, onDismiss]);

  const handleAnimationEnd = (event: AnimationEvent<HTMLElement>) => {
    if (event.target === event.currentTarget && event.animationName === 'update-toast-exit') {
      onDismiss(dismissKey.split('\u0000'));
    }
  };

  return (
    <article className={`update-toast${stacked ? ' update-toast--stack' : ''}${exiting ? ' is-exiting' : ''}`} onAnimationEnd={handleAnimationEnd}
      onFocus={() => { setExiting(false); setFocused(true); }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
      <div className="update-toast__copy">
        <strong>{title}</strong>
        {description !== undefined && <p>{description}</p>}
      </div>
      <button className="update-toast__open" type="button" onClick={() => { onOpen(target); onDismiss(dismissIds); }}>
        {target === 'program' ? '前往软件更新' : '前往插件中心'}
      </button>
      <button className="update-toast__close" type="button" aria-label={stacked ? `关闭这 ${dismissIds.length} 条更新通知` : `关闭：${title}`} onClick={() => onDismiss(dismissKey.split('\u0000'))}>
        <span aria-hidden="true">×</span>
      </button>
      {showProgress && !focused && <div className="update-toast__progress" />}
    </article>
  );
}

export function UpdateNotifications({ items, onDismiss, onOpen }: UpdateNotificationsProps) {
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

  // Keep the program action available even if multiple plugin results arrived first.
  const programIndex = items.findIndex(item => item.target === 'program');
  const topItems = stacked && programIndex >= 2 ? [items[0], items[programIndex], ...items.filter((_, i) => i !== 0 && i !== programIndex)] : items;
  const visibleItems = stacked ? topItems.slice(0, 2) : items;
  const hiddenItems = stacked ? topItems.slice(2) : [];
  const stackKey = hiddenItems.map((item) => item.id).join('\u0000');

  return (
    <div className="update-notifications" aria-live="polite" aria-label="更新通知">
      {visibleItems.map((item, index) => (
        <ToastCard
          key={stacked ? `${item.id}:${index === 0 ? 'top' : 'queued'}` : item.id}
          title={item.title}
          description={item.description}
          target={item.target}
          dismissIds={[item.id]}
          showProgress={!stacked || index === 0 || (stackProgress && index === 1)}
          onDismiss={dismissVisible}
          onOpen={onOpen}
        />
      ))}
      {stacked && (
        <ToastCard
          key={`stack-${stackKey}`}
          title={`另有 ${hiddenItems.length} 个更新`}
          target="plugins"
          dismissIds={hiddenItems.map((item) => item.id)}
          showProgress={stackProgress}
          stacked
          onDismiss={dismissVisible}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

export default UpdateNotifications;
