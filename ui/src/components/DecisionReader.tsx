import { useEffect, useRef, useState } from 'react';
import { ApiError, getDecisionRecall } from '../api/client';
import type { DecisionRecall } from '../api/types';
import './DecisionReader.css';

type ReadState =
  | { status: 'loading' | 'missing' | 'error' }
  | { status: 'ready'; recall: DecisionRecall };

export default function DecisionReader({
  id, title, onDismiss,
}: {
  id: string;
  title: string;
  onDismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ReadState>({ status: 'loading' });

  useEffect(() => {
    const reader = dialog.current;
    reader?.showModal();
    return () => reader?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    getDecisionRecall(id, controller.signal).then((recall) => {
      if (!controller.signal.aborted) setState({ status: 'ready', recall });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setState({ status: error instanceof ApiError && error.status === 404 ? 'missing' : 'error' });
    });
    return () => controller.abort();
  }, [id, attempt]);

  return (
    <dialog
      ref={dialog}
      className="decision-reader"
      aria-labelledby="decision-reader-title"
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
    >
      <header className="decision-reader-header">
        <h2 id="decision-reader-title">{state.status === 'ready' ? state.recall.decision.title : title}</h2>
        <button type="button" onClick={onDismiss} autoFocus>Close</button>
      </header>
      <div aria-live="polite">
        {state.status === 'loading' && <p>Loading decision…</p>}
        {state.status === 'missing' && <p>This result is no longer available.</p>}
        {state.status === 'error' && (
          <>
            <p>Could not load the decision.</p>
            <button type="button" onClick={() => {
              setState({ status: 'loading' });
              setAttempt(attempt + 1);
            }}>Retry</button>
          </>
        )}
        {state.status === 'ready' && (
          <>
            <h3>Current recorded decision</h3>
            <p className="decision-reader-text">{state.recall.decision.content || 'No decision text recorded.'}</p>
            <h3>Original recorded text</h3>
            {state.recall.original ? (
              <>
                {state.recall.original.title !== state.recall.decision.title && (
                  <p className="decision-reader-text">{state.recall.original.title}</p>
                )}
                <p className="decision-reader-text">{state.recall.original.content || 'No original text recorded.'}</p>
                <h3>Recorded source reference</h3>
                <p className="decision-reader-text">{state.recall.original.source}</p>
              </>
            ) : <p>The source could not be verified.</p>}
          </>
        )}
      </div>
    </dialog>
  );
}
