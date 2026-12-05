/**
 * Compact "Referenzen" button for the floating selection taskbar: an image icon with a
 * count badge that opens the same reference box as the generative fill panel
 * (InpaintReferencesPanel) in a popover above the bar. Both share one state
 * (`inpaintReferences` in PhotoWorkspace), so they stay in sync.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Images } from 'lucide-react';
import type { MediaItem } from '../../types';
import InpaintReferencesPanel from './InpaintReferencesPanel.tsx';
import { inpaintReferenceButtonState } from './inpaintModels.ts';
import type { InpaintReference } from './inpaintReferences.ts';

type Props = {
  model: string;
  references: InpaintReference[];
  onChange: (next: InpaintReference[]) => void;
  mediaItems?: MediaItem[];
  disabled?: boolean;
  onStatus: (message: string) => void;
};

const InpaintReferencesButton: React.FC<Props> = ({ model, references, onChange, mediaItems, disabled, onStatus }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const state = inpaintReferenceButtonState(model, references.length);

  // Model without reference input: close the popover.
  useEffect(() => { if (state.disabled) setOpen(false); }, [state.disabled]);

  // Click outside or Escape closes the popover.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'flex' }}>
      {/* A span carries the hint, since disabled buttons show no tooltip in some browsers. */}
      <span title={state.title} style={{ display: 'flex' }}>
        <button
          type="button"
          className="psx-btn"
          disabled={state.disabled || disabled}
          onClick={() => setOpen((v) => !v)}
          aria-label={state.title}
          aria-expanded={open}
          aria-haspopup="dialog"
          data-automation-id="photo.taskbar.references"
          style={{ position: 'relative', gap: 4, opacity: state.disabled ? 0.45 : undefined, background: open ? '#4a4a4d' : undefined }}
        >
          <Images size={13} />
          {state.badge && (
            <span
              data-automation-id="photo.taskbar.references.badge"
              style={{ minWidth: 15, height: 15, padding: '0 4px', borderRadius: 8, background: state.disabled ? '#666' : '#4ea1ff', color: '#fff', fontSize: 10, lineHeight: '15px', textAlign: 'center' }}
            >
              {state.badge}
            </span>
          )}
        </button>
      </span>
      {open && (
        <div
          role="dialog"
          aria-label="Referenzen für Generative Füllung"
          data-automation-id="photo.taskbar.references.popover"
          style={{ position: 'absolute', bottom: 'calc(100% + 10px)', left: '50%', transform: 'translateX(-50%)', width: 300, padding: 8, background: '#2b2b2d', border: '1px solid #1a1a1b', borderRadius: 8, boxShadow: '0 8px 24px rgb(0 0 0 / 0.5)', zIndex: 30 }}
        >
          <InpaintReferencesPanel model={model} references={references} onChange={onChange} mediaItems={mediaItems} disabled={disabled} onStatus={onStatus} />
        </div>
      )}
    </div>
  );
};

export default InpaintReferencesButton;
