import { useCallback, useRef, useState } from 'react';
import type { NotebookEngine } from './engine/NotebookEngine';
import type { Stroke, TextObject } from './engine/drawingTypes';
import { getHandwritingBounds, type HandwritingToolPreferences } from '@/services/beautification/handwritingBeautification';
import { getEligibleSelectedHandwritingStrokes, type ReviewedHandwritingLine } from '@/services/recognition/bulkConversion';
import { getHandwritingRecognitionProvider } from '@/services/recognition';
import { useUIStore } from '@/stores/uiStore';

export type HandwritingConversionBarMode = 'text' | 'math';

export interface HandwritingConversionBarState {
  open: boolean;
  mode: HandwritingConversionBarMode;
  isRecognizing: boolean;
  initialValue: string;
  lines: ReviewedHandwritingLine[];
  strokes: Stroke[];
  providerId: string;
  lineCount: number;
  strokeCount: number;
  statusMessage: string | null;
  editingTextId: string | null;
}

const INITIAL_CONVERSION_BAR_STATE: HandwritingConversionBarState = {
  open: false,
  mode: 'text',
  isRecognizing: false,
  initialValue: '',
  lines: [],
  strokes: [],
  providerId: 'unknown',
  lineCount: 0,
  strokeCount: 0,
  statusMessage: null,
  editingTextId: null,
};

export interface UseHandwritingConversionOptions {
  engine: NotebookEngine;
  onAfterMutate: () => void;
}

export function useHandwritingConversion({ engine, onAfterMutate }: UseHandwritingConversionOptions) {
  const [isHandwritingDialogOpen, setIsHandwritingDialogOpen] = useState(false);
  const [handwritingStrokes, setHandwritingStrokes] = useState<Stroke[]>([]);
  const [conversionBarState, setConversionBarState] = useState<HandwritingConversionBarState>(INITIAL_CONVERSION_BAR_STATE);
  const conversionRequestGenRef = useRef(0);

  const openHandwritingConversion = useCallback(async (mode: HandwritingConversionBarMode = 'text') => {
    const selectedIds = new Set(
      engine.selection.getSelectedElements()
        .filter(el => el.type === 'stroke')
        .map(el => el.id),
    );
    const allStrokes = engine.drawing.getStrokes();
    let strokes = getEligibleSelectedHandwritingStrokes(
      allStrokes,
      selectedIds,
      stroke => engine.layers.isEditable(stroke.layerId),
    );
    if (strokes.length === 0) {
      const allIds = new Set(allStrokes.map(s => s.id));
      const allPageStrokes = getEligibleSelectedHandwritingStrokes(
        allStrokes,
        allIds,
        stroke => engine.layers.isEditable(stroke.layerId),
      );
      if (allPageStrokes.length > 0) {
        engine.selection.clearSelection(false);
        allPageStrokes.forEach((stroke, idx) => engine.selection.select(stroke.id, 'stroke', idx > 0));
        strokes = allPageStrokes;
      }
    }
    if (strokes.length === 0) {
      useUIStore.getState().showToast('Select handwriting strokes to convert them.', 'error');
      return;
    }

    const requestGen = ++conversionRequestGenRef.current;
    const preferences = engine.handwriting.getPreferences();
    setIsHandwritingDialogOpen(false);
    setHandwritingStrokes(strokes);
    setConversionBarState({
      open: true,
      mode,
      isRecognizing: true,
      initialValue: '',
      lines: [],
      strokes,
      providerId: 'unknown',
      lineCount: 0,
      strokeCount: strokes.length,
      statusMessage: null,
      editingTextId: null,
    });

    const patchBar = (patch: Partial<HandwritingConversionBarState>, requireRecognizing = false) =>
      setConversionBarState(prev => (
        prev.open && prev.mode === mode && (!requireRecognizing || prev.isRecognizing)
          ? { ...prev, ...patch }
          : prev
      ));

    try {
      const provider = getHandwritingRecognitionProvider();
      if (mode === 'math') {
        const { recognizeHandwritingToMath } = await import('@/services/handwriting/mathRecognizer');
        const result = await recognizeHandwritingToMath(strokes, {
          provider,
          language: preferences.language,
          onProgress: ({ currentLine, totalLines }) => {
            if (requestGen === conversionRequestGenRef.current) {
              patchBar(
                { lineCount: totalLines, statusMessage: totalLines > 1 ? `Recognizing line ${currentLine} of ${totalLines}…` : null },
                true,
              );
            }
          },
        });
        if (requestGen !== conversionRequestGenRef.current) return;
        patchBar({
          isRecognizing: false,
          initialValue: result.latex,
          lineCount: result.lineCount,
          strokeCount: result.strokeCount || strokes.length,
          statusMessage: result.warnings[0] ?? null,
        });
        return;
      }

      const { recognizeSelectedHandwritingMultiLine } = await import('@/services/handwriting/multiLineOrdering');
      const result = await recognizeSelectedHandwritingMultiLine(provider, strokes, { language: preferences.language });
      if (requestGen !== conversionRequestGenRef.current) return;
      patchBar({
        isRecognizing: false,
        initialValue: result.fullText,
        lines: result.lines,
        providerId: result.providerId,
        lineCount: result.lines.length,
        strokeCount: result.strokeCount || strokes.length,
        statusMessage: !result.isAvailable
          ? (result.error ?? 'Handwriting recognition is unavailable on this device. Edit text below to apply.')
          : (result.status === 'error' ? 'Recognition partially failed — review and edit below.' : null),
      });
    } catch (err) {
      if (requestGen !== conversionRequestGenRef.current) return;
      console.error(err);
      setConversionBarState(prev => ({
        ...prev,
        isRecognizing: false,
        statusMessage: 'Recognition failed — you can enter text manually below.',
      }));
    }
  }, [engine]);

  const openEditMathObject = useCallback(async (object: TextObject) => {
    const requestGen = ++conversionRequestGenRef.current;
    let latex = typeof object.metadata?.latex === 'string' ? object.metadata.latex : '';
    if (!latex.trim()) {
      const { extractLatexFromTipTapContent } = await import('@/services/handwriting/mathRecognizer');
      latex = extractLatexFromTipTapContent(object.content) ?? '';
      if (requestGen !== conversionRequestGenRef.current) return;
    }
    setConversionBarState({
      open: true,
      mode: 'math',
      isRecognizing: false,
      initialValue: latex,
      lines: [],
      strokes: [],
      providerId: 'math',
      lineCount: 1,
      strokeCount: 0,
      statusMessage: null,
      editingTextId: object.id,
    });
  }, []);

  const cancelConversionBar = useCallback(() => {
    conversionRequestGenRef.current += 1;
    setConversionBarState(prev => ({ ...prev, open: false, isRecognizing: false, editingTextId: null }));
  }, []);

  const convertHandwritingToText = useCallback(() => {
    void openHandwritingConversion('text');
  }, [openHandwritingConversion]);

  const convertHandwritingToMath = useCallback(() => {
    void openHandwritingConversion('math');
  }, [openHandwritingConversion]);

  const applyConversionBar = useCallback((editedValue: string) => {
    const trimmed = editedValue.trim();
    if (!trimmed) return;
    const preferences = engine.handwriting.getPreferences();

    if (conversionBarState.editingTextId) {
      if (!engine.updateMathTextObject(conversionBarState.editingTextId, trimmed)) {
        useUIStore.getState().showToast('Unable to update the math equation.', 'error');
        return;
      }
      engine.selection.clearSelection();
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      onAfterMutate();
      conversionRequestGenRef.current += 1;
      setConversionBarState(prev => ({ ...prev, open: false, editingTextId: null }));
      return;
    }

    const sourceStrokes = conversionBarState.strokes;
    let appliedOk = false;
    if (conversionBarState.mode === 'math') {
      appliedOk = engine.convertSelectedHandwritingToMath(trimmed, sourceStrokes, preferences);
    } else {
      let targetLines = conversionBarState.lines;
      if (targetLines.length === 0 && sourceStrokes.length > 0) {
        const bounds = getHandwritingBounds(sourceStrokes);
        if (bounds) {
          targetLines = [{
            id: 'handwriting-line-1',
            strokes: sourceStrokes,
            bounds,
            baseline: bounds.y + bounds.height * 0.82,
            blankLinesBefore: 0,
            layerId: sourceStrokes[0]?.layerId,
            text: editedValue,
            candidates: [editedValue],
            status: 'success',
          }];
        }
      }
      appliedOk = engine.convertSelectedHandwritingToEditedText(
        editedValue,
        targetLines,
        preferences,
        conversionBarState.providerId,
      );
    }
    if (!appliedOk) {
      useUIStore.getState().showToast('The selected handwriting is no longer available for conversion.', 'error');
      return;
    }

    engine.selection.clearSelection();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    onAfterMutate();
    conversionRequestGenRef.current += 1;
    setConversionBarState(prev => ({ ...prev, open: false, isRecognizing: false, editingTextId: null }));
    setHandwritingStrokes([]);
  }, [conversionBarState, engine, onAfterMutate]);

  const confirmHandwritingConversion = useCallback((
    lines: ReviewedHandwritingLine[],
    preferences: HandwritingToolPreferences,
    providerId: string,
  ) => {
    if (!engine.convertSelectedHandwritingLinesToText(lines, preferences, providerId)) {
      useUIStore.getState().showToast('The selected handwriting is no longer available for conversion.', 'error');
      return;
    }
    onAfterMutate();
    setIsHandwritingDialogOpen(false);
    setHandwritingStrokes([]);
  }, [engine, onAfterMutate]);

  const closeHandwritingDialog = useCallback(() => {
    setIsHandwritingDialogOpen(false);
  }, []);

  const tidyHandwriting = useCallback(() => {
    const changed = engine.selection.tidySelectedHandwriting();
    if (changed) {
      engine.input.notifyChange();
      onAfterMutate();
      useUIStore.getState().showToast('Handwriting tidied', 'info');
    } else {
      useUIStore.getState().showToast('Selected handwriting already looks tidy', 'info');
    }
    return changed;
  }, [engine, onAfterMutate]);

  return {
    isHandwritingDialogOpen,
    handwritingStrokes,
    conversionBarState,
    openHandwritingConversion,
    openEditMathObject,
    cancelConversionBar,
    convertHandwritingToText,
    convertHandwritingToMath,
    applyConversionBar,
    confirmHandwritingConversion,
    closeHandwritingDialog,
    tidyHandwriting,
  };
}
