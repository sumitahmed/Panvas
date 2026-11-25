import { Sparkles } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { aiTriggerRef } from './activeSurfaceRegistry';
import { loadPanvasAiExtension, usePanvasAiState } from './loader';

function PanvasAiTriggerButtonInner() {
  const { snapshot } = usePanvasAiState();
  const shouldWiggle = snapshot.entitlement === 'locked' && !snapshot.isOpen;

  const handleClick = () => {
    void loadPanvasAiExtension().then((ext) => {
      if (ext.isAvailable) ext.toggle();
      else useUIStore.getState().showToast('Panvas AI is not available in this build.', 'info');
    });
  };

  return (
    <button
      ref={(node) => {
        aiTriggerRef.current = node;
      }}
      type="button"
      aria-label="Panvas AI"
      aria-expanded={snapshot.isOpen || snapshot.promoVisible}
      onClick={handleClick}
      className={`flex h-8 w-full items-center gap-2 px-2 rounded-md text-[11px] transition-colors duration-150 focus-ring ${
        snapshot.isOpen
          ? 'bg-panvas-bg-hover text-panvas-text-primary font-medium'
          : 'text-panvas-text-secondary hover:bg-panvas-bg-hover hover:text-panvas-text-primary active:bg-panvas-bg-active'
      }`}
    >
      <span
        className={shouldWiggle ? 'panvas-ai-trigger-icon inline-flex shrink-0' : 'inline-flex shrink-0'}
        aria-hidden="true"
      >
        <Sparkles size={14} />
      </span>
      <span className="truncate">Panvas AI</span>
    </button>
  );
}

export function PanvasAiTriggerButton() {
  if (import.meta.env.VITE_ENABLE_PANVAS_AI === 'false') return null;
  return <PanvasAiTriggerButtonInner />;
}
