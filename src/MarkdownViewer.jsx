import { useRef, useState, useEffect, useCallback } from 'react';
import Box from '@mui/material/Box';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';
import { MarkdownRenderer } from './MarkdownRenderer';

export function MarkdownViewer({ url, withCredentials = false, onUnauthorized }) {
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(0);
  const abortRef = useRef(null);

  const loadContent = useCallback(async () => {
    if (!url) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    setContent('');
    setProgress(0);

    try {
      const res = await fetch(url, {
        signal: controller.signal,
        credentials: withCredentials ? 'include' : 'same-origin',
      });

      if (res.status === 401 || res.status === 403) {
        onUnauthorized?.(
          res.status === 401
            ? 'برای مشاهده این فایل باید وارد شوید.'
            : 'به این فایل دسترسی ندارید.',
        );
        return;
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} — ${res.statusText}`);
      }

      const contentLength = res.headers.get('content-length');
      const totalBytes = contentLength ? parseInt(contentLength, 10) : null;

      const reader = res.body?.getReader();
      if (!reader) {
        const text = await res.text();
        setContent(text);
        setProgress(100);
        return;
      }

      const decoder = new TextDecoder('utf-8');
      let received = 0;
      let accumulated = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        received += value.byteLength;
        accumulated += decoder.decode(value, { stream: true });

        if (totalBytes) setProgress(Math.round((received / totalBytes) * 100));

        setContent(accumulated);
      }

      accumulated += decoder.decode();
      setContent(accumulated);
      setProgress(100);
    } catch (err) {
      if (err.name === 'AbortError') return;
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [url, withCredentials, onUnauthorized]);

  useEffect(() => {
    loadContent();
    return () => abortRef.current?.abort();
  }, [loadContent]);

  if (error) {
    return (
      <Box sx={{ p: 3, borderRadius: 2, bgcolor: 'error.lighter', color: 'error.dark' }}>
        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
          خطا در بارگذاری
        </Typography>
        <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
          {error}
        </Typography>
      </Box>
    );
  }

  return (
    <Box sx={{ position: 'relative' }}>
      {loading && (
        <LinearProgress
          variant={progress > 0 ? 'determinate' : 'indeterminate'}
          value={progress}
          sx={{ mb: 2, borderRadius: 1, height: 3 }}
        />
      )}

      {content && (
        <MarkdownRenderer content={content} baseUrl={url} dirMode="auto" />
      )}

      {!loading && !content && !error && (
        <Box sx={{ p: 4, textAlign: 'center', color: 'text.disabled' }}>
          <Typography variant="body2">محتوایی یافت نشد</Typography>
        </Box>
      )}
    </Box>
  );
}
