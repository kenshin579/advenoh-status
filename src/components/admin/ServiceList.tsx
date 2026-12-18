'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import GlassPanel from '../ui/GlassPanel';
import type { Service, ServiceWithStatus, StatusType } from '@/types';

interface ServiceListProps {
  services: Service[];
  loading: boolean;
  onEdit: (service: Service) => void;
  onDelete: (service: Service) => void;
  // 주면 행 왼쪽 손잡이로 순서를 바꿀 수 있다. 화면 순서 전체(id)를 넘기고 저장 성공 여부를 받는다.
  onReorder?: (ids: string[]) => Promise<boolean>;
  serviceStatuses?: Record<string, StatusType>;
}

const STATUS_COLOR: Record<StatusType, string> = {
  OK: 'var(--color-ok)',
  WARN: 'var(--color-warn)',
  ERROR: 'var(--color-error)',
};

const COLUMNS = '1.2fr 2fr 110px 130px 150px';
const GRIP_COLUMNS = `32px ${COLUMNS}`;

// 끄는 중 포인터가 창 위아래 끝에서 EDGE px 안으로 들어가면, 가까울수록 빠르게(프레임당 최대 MAX_SCROLL px) 굴린다.
const EDGE = 48;
const MAX_SCROLL = 16;
const NOTE_MS = 3000;

type NoteTone = 'busy' | 'ok' | 'error' | 'info';
interface Note {
  text: string;
  tone: NoteTone;
}

const NOTE_COLOR: Record<NoteTone | 'hint', string> = {
  hint: 'var(--color-text-dim)',
  info: 'var(--color-text-muted)',
  busy: 'var(--color-warn)',
  ok: 'var(--color-ok)',
  error: 'var(--color-error)',
};

// 렌더링에 필요한 끌기 상태. to 가 바뀔 때만 다시 그린다.
interface DragState {
  id: string;
  from: number;
  to: number;
  height: number;
}

// 포인터를 따라가는 값은 렌더링 없이 ref 로 들고 있는다.
interface Gesture extends DragState {
  y: number;
  grab: number;
  slots: { top: number; height: number }[];
  row: HTMLDivElement;
  raf: number;
}

const LIFT_SHADOW =
  'inset 0 0 0 1px var(--color-accent), 0 14px 34px rgba(0, 0, 0, 0.55), 0 0 0 4px color-mix(in srgb, var(--color-accent) 12%, transparent)';

function moveItem<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function GripIcon() {
  return (
    <svg width="12" height="18" viewBox="0 0 14 20" aria-hidden="true">
      <g fill="currentColor">
        <circle cx="4" cy="4" r="1.8" />
        <circle cx="10" cy="4" r="1.8" />
        <circle cx="4" cy="10" r="1.8" />
        <circle cx="10" cy="10" r="1.8" />
        <circle cx="4" cy="16" r="1.8" />
        <circle cx="10" cy="16" r="1.8" />
      </g>
    </svg>
  );
}

const buttonStyle = (variant: 'edit' | 'delete' = 'edit'): React.CSSProperties => ({
  background: 'rgba(255,255,255,0.04)',
  border: `1px solid ${
    variant === 'delete'
      ? 'color-mix(in srgb, var(--color-error) 40%, transparent)'
      : 'var(--color-glass-border)'
  }`,
  color: variant === 'delete' ? 'var(--color-error)' : 'var(--color-text)',
  padding: '6px 14px',
  borderRadius: 7,
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  cursor: 'pointer',
  fontFamily: 'inherit',
});

export default function ServiceList({
  services,
  loading,
  onEdit,
  onDelete,
  onReorder,
  serviceStatuses = {},
}: ServiceListProps) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const gripRefs = useRef(new Map<string, HTMLButtonElement>());
  const gesture = useRef<Gesture | null>(null);
  const releasedRow = useRef<HTMLDivElement | null>(null);
  const focusAfterMove = useRef<string | null>(null);
  const noteTimer = useRef<number | undefined>(undefined);

  const reorderable = !!onReorder;
  const formatDate = (dateString: string) =>
    new Date(dateString).toISOString().slice(0, 10);

  const showNote = useCallback((next: Note, sticky = false) => {
    window.clearTimeout(noteTimer.current);
    setNote(next);
    if (!sticky) noteTimer.current = window.setTimeout(() => setNote(null), NOTE_MS);
  }, []);

  useEffect(() => () => window.clearTimeout(noteTimer.current), []);

  // 전체 순서를 저장한다. 실패하면 부모(useAdminServices)가 원래 순서로 되돌리고 오류를 띄운다.
  const commit = async (from: number, to: number) => {
    if (!onReorder || from === to) return;
    const moved = services[from];
    const ids = moveItem(
      services.map((s) => s.id),
      from,
      to,
    );
    const where = `${moved.name} → #${to + 1}`;
    setSaving(true);
    showNote({ text: `Saving order · ${where}`, tone: 'busy' }, true);
    const ok = await onReorder(ids);
    setSaving(false);
    showNote(
      ok
        ? { text: `Order saved · ${where}`, tone: 'ok' }
        : { text: `Order not saved · ${moved.name} moved back`, tone: 'error' },
    );
    // 실패로 되돌아가는 렌더링까지 초점을 지킨 뒤 놓는다
    window.setTimeout(() => {
      focusAfterMove.current = null;
    }, 300);
  };

  const commitRef = useRef(commit);
  useLayoutEffect(() => {
    commitRef.current = commit;
  });

  // 키보드로 옮기면 React 가 행 DOM 을 옮기면서 초점이 빠질 수 있어 손잡이에 다시 둔다
  useLayoutEffect(() => {
    const id = focusAfterMove.current;
    if (!id) return;
    const grip = gripRefs.current.get(id);
    if (!grip) return;
    if (document.activeElement !== grip) grip.focus();
    grip.scrollIntoView({ block: 'nearest' });
  }, [services]);

  // 끄는 동안에만 창 전체의 포인터·키·스크롤을 듣는다.
  // layout effect 라 손잡이를 누른 직후 바로 붙어서, 아주 짧은 클릭의 pointerup 도 놓치지 않는다.
  const dragId = drag?.id;
  useLayoutEffect(() => {
    const g = gesture.current;
    if (!dragId || !g) return;

    const place = () => {
      const list = listRef.current;
      if (!list) return;
      const rect = list.getBoundingClientRect();
      const top = Math.min(Math.max(g.y - rect.top - g.grab, 0), rect.height - g.height);
      const mid = top + g.height / 2;
      let to = g.to;
      let best = Infinity;
      g.slots.forEach((slot, k) => {
        const distance = Math.abs(slot.top + slot.height / 2 - mid);
        if (distance < best) {
          best = distance;
          to = k;
        }
      });
      g.row.style.transform = `translateY(${top - g.slots[g.from].top}px)`;
      if (to !== g.to) {
        g.to = to;
        setDrag({ id: g.id, from: g.from, to, height: g.height });
      }
    };

    const autoScroll = () => {
      g.raf = 0;
      const up = EDGE - g.y;
      const down = g.y - (window.innerHeight - EDGE);
      const step =
        up > 0
          ? -Math.ceil(MAX_SCROLL * Math.min(up / EDGE, 1))
          : down > 0
            ? Math.ceil(MAX_SCROLL * Math.min(down / EDGE, 1))
            : 0;
      if (!step) return;
      const before = window.scrollY;
      window.scrollBy(0, step);
      if (window.scrollY === before) return;
      place();
      g.raf = requestAnimationFrame(autoScroll);
    };

    // 놓은 행의 transform 은 새 순서가 그려질 때(아래 layout effect) 함께 지워 중간 화면이 보이지 않게 한다
    const finish = (save: boolean) => {
      gesture.current = null;
      cancelAnimationFrame(g.raf);
      releasedRow.current = g.row;
      setDrag(null);
      if (save) void commitRef.current(g.from, g.to);
    };

    const onMove = (e: PointerEvent) => {
      g.y = e.clientY;
      place();
      if (!g.raf) g.raf = requestAnimationFrame(autoScroll);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      finish(false);
      showNote({ text: 'Move cancelled', tone: 'info' });
    };
    const onScroll = () => place();

    const body = document.body.style;
    const prev = { userSelect: body.userSelect, cursor: body.cursor };
    body.userSelect = 'none';
    body.cursor = 'grabbing';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      body.userSelect = prev.userSelect;
      body.cursor = prev.cursor;
      cancelAnimationFrame(g.raf);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [dragId, showNote]);

  useLayoutEffect(() => {
    if (drag || !releasedRow.current) return;
    releasedRow.current.style.transform = '';
    releasedRow.current = null;
  });

  const startDrag = (e: React.PointerEvent<HTMLButtonElement>, index: number) => {
    if (!reorderable || saving || drag || e.button !== 0 || services.length < 2) return;
    const list = listRef.current;
    const service = services[index];
    const row = rowRefs.current.get(service.id);
    if (!list || !row) return;
    e.preventDefault();

    const listTop = list.getBoundingClientRect().top;
    const slots = services.map((s) => {
      const rect = rowRefs.current.get(s.id)?.getBoundingClientRect();
      return { top: rect ? rect.top - listTop : 0, height: rect?.height ?? 0 };
    });
    const rect = row.getBoundingClientRect();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 캡처를 못 해도 창 전체에서 포인터를 듣고 있어 끌기는 된다
    }
    gesture.current = {
      id: service.id,
      from: index,
      to: index,
      height: rect.height,
      y: e.clientY,
      grab: e.clientY - rect.top,
      slots,
      row,
      raf: 0,
    };
    setDrag({ id: service.id, from: index, to: index, height: rect.height });
  };

  const onGripKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    if (!reorderable || saving || drag) return;
    const to = e.key === 'ArrowUp' ? index - 1 : index + 1;
    if (to < 0 || to >= services.length) return;
    focusAfterMove.current = services[index].id;
    void commit(index, to);
  };

  // 끄는 동안 다른 행은 빈자리를 채우도록 한 칸씩 밀린다(실제 순서는 놓을 때 바뀐다)
  const shiftFor = (index: number): number => {
    if (!drag || index === drag.from) return 0;
    if (drag.from < drag.to && index > drag.from && index <= drag.to) return -drag.height;
    if (drag.to < drag.from && index >= drag.to && index < drag.from) return drag.height;
    return 0;
  };

  if (loading) {
    return (
      <div
        className="mono"
        style={{
          textAlign: 'center',
          padding: 48,
          color: 'var(--color-text-muted)',
          letterSpacing: '0.2em',
          fontSize: 12,
        }}
      >
        // LOADING SERVICES
      </div>
    );
  }

  if (services.length === 0) {
    return (
      <GlassPanel style={{ padding: 48, textAlign: 'center', color: 'var(--color-text-muted)' }}>
        No services registered.
      </GlassPanel>
    );
  }

  const columns = reorderable ? GRIP_COLUMNS : COLUMNS;
  const padX = reorderable ? '24px 12px' : '24px';

  return (
    <div>
      {reorderable && (
        <div
          role="status"
          aria-live="polite"
          className="mono"
          style={{
            minHeight: 16,
            marginBottom: 10,
            fontSize: 10,
            letterSpacing: '0.2em',
            textTransform: 'uppercase',
            color: NOTE_COLOR[note?.tone ?? 'hint'],
          }}
        >
          {note ? `// ${note.text}` : '// Drag the handle or press ↑ ↓ on it to reorder'}
        </div>
      )}
      <GlassPanel style={{ overflow: 'hidden' }}>
        <div
          className="mono"
          style={{
            display: 'grid',
            gridTemplateColumns: columns,
            gap: 20,
            padding: `14px ${padX}`,
            borderBottom: '1px solid var(--color-glass-border)',
            fontSize: 9,
            letterSpacing: '0.22em',
            color: 'var(--color-text-dim)',
            textTransform: 'uppercase',
            fontWeight: 700,
          }}
        >
          {reorderable && <span aria-hidden="true" />}
          <span>Service</span>
          <span>Endpoint</span>
          <span>Threshold</span>
          <span>Created</span>
          <span style={{ textAlign: 'right' }}>Actions</span>
        </div>
        <div ref={listRef} style={{ position: 'relative' }}>
          {services.map((service, i) => {
            const status: StatusType | undefined =
              serviceStatuses[service.id] ?? (service as ServiceWithStatus).currentStatus;
            const dotColor = status ? STATUS_COLOR[status] : 'var(--color-text-dim)';
            const lifted = drag?.id === service.id;
            const shift = shiftFor(i);

            // 줄 구분선은 테두리 대신 inset 그림자로 그려 모든 행 높이를 같게 한다(끄는 동안 밀리는 거리 계산)
            const rowStyle: React.CSSProperties = {
              display: 'grid',
              gridTemplateColumns: columns,
              gap: 20,
              padding: `16px ${padX}`,
              alignItems: 'center',
              fontSize: 13,
              position: 'relative',
            };
            if (lifted) {
              // transform 은 포인터를 따라 직접 바꾸므로 여기서 건드리지 않는다
              Object.assign(rowStyle, {
                zIndex: 2,
                background: 'rgba(42, 20, 70, 0.97)',
                borderRadius: 10,
                boxShadow: LIFT_SHADOW,
              });
            } else {
              Object.assign(rowStyle, {
                boxShadow: i === 0 ? undefined : 'inset 0 1px 0 var(--color-glass-border)',
                transform: shift ? `translateY(${shift}px)` : undefined,
              });
            }

            return (
              <div
                key={service.id}
                ref={(el) => {
                  if (!el) return;
                  rowRefs.current.set(service.id, el);
                  return () => {
                    rowRefs.current.delete(service.id);
                  };
                }}
                className={drag && !lifted ? 'reorder-shift' : lifted ? 'reorder-lifted' : undefined}
                style={rowStyle}
              >
                {reorderable && (
                  <button
                    type="button"
                    ref={(el) => {
                      if (!el) return;
                      gripRefs.current.set(service.id, el);
                      return () => {
                        gripRefs.current.delete(service.id);
                      };
                    }}
                    className="reorder-grip"
                    aria-label={`Reorder ${service.name}, position ${i + 1} of ${services.length}`}
                    aria-disabled={saving || undefined}
                    title="Drag to reorder · ↑ ↓ to move"
                    onPointerDown={(e) => startDrag(e, i)}
                    onKeyDown={(e) => onGripKeyDown(e, i)}
                  >
                    <GripIcon />
                  </button>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: dotColor,
                      boxShadow: `0 0 10px ${dotColor}, 0 0 20px color-mix(in srgb, ${dotColor} 33%, transparent)`,
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontWeight: 600,
                      color: 'var(--color-text)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {service.name}
                  </span>
                </div>
                <a
                  href={service.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mono"
                  style={{
                    color: 'var(--color-cyan)',
                    textDecoration: 'none',
                    fontSize: 12,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {service.url}
                </a>
                <span
                  className="mono"
                  style={{
                    color: 'var(--color-text)',
                    fontSize: 12,
                  }}
                >
                  {service.threshold_ms}ms
                </span>
                <span
                  className="mono"
                  style={{
                    color: 'var(--color-text-dim)',
                    fontSize: 11,
                  }}
                >
                  {formatDate(service.created_at)}
                </span>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button onClick={() => onEdit(service)} style={buttonStyle('edit')}>
                    Edit
                  </button>
                  <button onClick={() => onDelete(service)} style={buttonStyle('delete')}>
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </GlassPanel>
    </div>
  );
}
