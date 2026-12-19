import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { searchNodes } from '../api/client';
import DecisionReader from '../components/DecisionReader';
import type { Node } from '../api/types';

type SearchState =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; results: Node[] };

export default function SearchPage() {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<SearchState>({ status: 'idle' });
  const [selection, setSelection] = useState<Node | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => () => inFlight.current?.abort(), []);

  function dismissReader() {
    const button = opener.current;
    setSelection(null);
    requestAnimationFrame(() => {
      if (opener.current === button) button?.focus();
    });
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const term = query.trim();
    if (!term) return;

    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    opener.current = null;
    setSelection(null);
    setSearch({ status: 'loading' });

    try {
      const results = await searchNodes(term, undefined, controller.signal);
      if (!controller.signal.aborted) setSearch({ status: 'ready', results });
    } catch (error) {
      if (!controller.signal.aborted) {
        setSearch({ status: 'error', message: (error as Error).message });
      }
    }
  }

  return (
    <div>
      <h1 style={{ marginBottom: '1rem' }}>Search</h1>
      <form onSubmit={handleSearch} style={{ marginBottom: '1.5rem', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search nodes..."
          style={{
            flex: '1 1 7rem',
            minWidth: 0,
            padding: '0.5rem 0.75rem',
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            borderRadius: '4px',
            color: 'var(--color-text)',
            fontSize: '0.9rem',
          }}
        />
        <button
          type="submit"
          style={{
            padding: '0.5rem 1rem',
            background: 'var(--color-accent)',
            color: '#fff',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
            fontSize: '0.9rem',
          }}
        >
          Search
        </button>
      </form>
      <div role="status">
        {search.status === 'loading' && <p>Searching…</p>}
        {search.status === 'error' && <p style={{ color: '#f87171' }}>Error: {search.message}</p>}
        {search.status === 'ready' && search.results.length === 0 && (
          <p style={{ color: 'var(--color-text-muted)' }}>No results found.</p>
        )}
      </div>
      {search.status === 'ready' && search.results.length > 0 && (
        <ul style={{ listStyle: 'none' }}>
          {search.results.map((node) => (
            <li
              key={node.id}
              style={{
                padding: '0.75rem',
                overflowWrap: 'anywhere',
                borderBottom: '1px solid var(--color-border)',
              }}
            >
              <div style={{ fontWeight: 500 }}>
                <Link to={`/nodes/${node.id}`}>{node.title}</Link>
              </div>
              <button
                type="button"
                className="decision-reader-open"
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  setSelection(node);
                }}
              >View without updating</button>
              <div style={{ color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>
                {node.type} &middot; {node.status} &middot; activation {node.activation.toFixed(2)}
              </div>
            </li>
          ))}
        </ul>
      )}
      {selection && (
        <DecisionReader key={selection.id} id={selection.id} title={selection.title} onDismiss={dismissReader} />
      )}
    </div>
  );
}
