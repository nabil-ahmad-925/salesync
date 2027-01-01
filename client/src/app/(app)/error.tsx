'use client';
import { useEffect } from 'react';

export default function ScreenError({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return <div className="fullnote inpage" role="alert"><h1>This screen ran into a problem</h1><p className="muted">Your data is safe. Try again, or open another screen from the menu.</p><button className="btn primary" onClick={reset}>Try again</button></div>;
}
