'use client';
import './globals.css';

export default function GlobalError() {
  return <html lang="en"><body><div className="fullnote" role="alert"><div className="auth-logo">salesync</div><h1>Something went wrong</h1><p className="muted">Your data is safe. Please reload the page.</p><button className="btn primary" onClick={() => window.location.reload()}>Reload</button></div></body></html>;
}
