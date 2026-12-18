'use client';

import { useEffect, useState } from 'react';
import { fileUrl } from '@/lib/api';

/** An image served by the API, which needs the access token (files are never public). */
export function AuthImage({ path, alt, className }: { path: string; alt: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    fileUrl(path)
      .then((u) => {
        if (cancelled) URL.revokeObjectURL(u);
        else setSrc((url = u));
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);

  if (failed) return <div className={`flex items-center justify-center bg-stone-100 text-xs text-stone-400 ${className ?? ''}`}>×</div>;
  if (!src) return <div className={`animate-pulse bg-stone-100 ${className ?? ''}`} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} />;
}
