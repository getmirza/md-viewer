import { useEffect, useState } from 'react';
import { ThemeProvider, CssBaseline } from '@mui/material';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Container from '@mui/material/Container';
import Typography from '@mui/material/Typography';
import { theme } from './theme';
import { MarkdownViewer } from './MarkdownViewer';
import '@fontsource-variable/vazirmatn';

const USSO_LOGIN_URL =
  import.meta.env.VITE_USSO_LOGIN_URL || 'https://sso.getmirza.ir/login';

function isAllowedUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    // Viewer has no Media API credentials — it only fetches the given URL.
    // Accept Media HTTPS URLs (and other uln.me hosts). Reject bare storage
    // credential leaks when possible by preferring media.uln.me.
    if (!(u.hostname === 'getmirza.ir' || u.hostname.endsWith('.getmirza.ir'))) return false;
    // Anonymous shared pages are only shown by the script-free server views (/view/p, /view/pub).
    return !/^\/view\/(api|pub|p)(\/|$)/.test(u.pathname);
  } catch {
    return false;
  }
}

function redirectToLogin() {
  const login = new URL(USSO_LOGIN_URL);
  login.searchParams.set('redirect_to', window.location.href);
  window.location.assign(login.toString());
}

function App() {
  const [url, setUrl] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [authError, setAuthError] = useState(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlParam = params.get('url');
    if (!urlParam) return;

    const decoded = decodeURIComponent(urlParam);
    if (isAllowedUrl(decoded)) {
      setUrl(decoded);
      setInvalid(false);
    } else {
      setInvalid(true);
    }
  }, []);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Box
        sx={{
          minHeight: '100vh',
          bgcolor: 'background.default',
          py: 4,
        }}
      >
        <Container
          maxWidth={false}
          sx={{
            maxWidth: '210mm',
            px: { xs: 1.5, sm: 3, md: '20mm' },
            bgcolor: 'background.paper',
            borderRadius: 2,
            boxShadow: '0 2px 8px rgba(0,0,0,0.08)',
            minHeight: '297mm',
          }}
        >
          {invalid && (
            <Box sx={{ textAlign: 'center', py: 10 }}>
              <Typography variant="h5" color="error">
                آدرس نامعتبر
              </Typography>
              <Typography variant="body2" color="text.disabled" sx={{ mt: 2 }}>
                فقط پارامتر url با آدرس مجاز پذیرفته می‌شود.
              </Typography>
            </Box>
          )}

          {needsLogin && (
            <Box sx={{ textAlign: 'center', py: 10 }}>
              <Typography variant="h5" sx={{ mb: 2 }}>
                برای مشاهده این فایل وارد شوید
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                {authError ||
                  'دسترسی به این فایل نیاز به ورود با حساب ULN دارد.'}
              </Typography>
              <Button variant="contained" onClick={redirectToLogin}>
                ورود
              </Button>
            </Box>
          )}

          {!invalid && !needsLogin && url ? (
            <MarkdownViewer
              url={url}
              withCredentials
              onUnauthorized={(message) => {
                setAuthError(message || null);
                setNeedsLogin(true);
              }}
            />
          ) : (
            !invalid &&
            !needsLogin && (
              <Box sx={{ textAlign: 'center', py: 10 }}>
                <Typography variant="h4" color="text.secondary">
                  نمایشگر مارک‌داون
                </Typography>
                <Typography variant="body2" color="text.disabled" sx={{ mt: 2 }}>
                  از پارامتر url استفاده کنید — مثلاً ?url=https://…
                </Typography>
              </Box>
            )
          )}
        </Container>
      </Box>
    </ThemeProvider>
  );
}

export default App;
