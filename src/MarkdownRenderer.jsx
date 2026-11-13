import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { franc } from 'franc-min';
import Box from '@mui/material/Box';

function detectDir(text) {
  if (!text || text.trim().length < 6) return 'ltr';
  const rtlPattern = /[\u0600-\u06FF\u0750-\u077F\u0590-\u05FF]/;
  if (rtlPattern.test(text.slice(0, 200))) return 'rtl';
  const lang = franc(text.slice(0, 300));
  return ['fas', 'ara', 'heb', 'urd', 'pus', 'kur'].includes(lang) ? 'rtl' : 'ltr';
}

function nodeText(node) {
  if (!node) return '';
  if (typeof node.value === 'string') return node.value;
  return (node.children || []).map(nodeText).join(' ');
}

function resolveImageSrc(src, baseUrl) {
  if (!src || !baseUrl) return src;
  try {
    if (/^https?:\/\//i.test(src)) return src;
    const base = baseUrl.replace(/\/[^/]*$/, '/');
    return new URL(src, base).href;
  } catch {
    return src;
  }
}

function DirectionalParagraph({ node, children, forceDir, ...props }) {
  const text = node?.children?.map((c) => c.value || '').join('') || '';
  const dir = forceDir || detectDir(text);
  return (
    <p dir={dir} style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }} {...props}>
      {children}
    </p>
  );
}

function DirectionalHeading({ level, node, children, forceDir, ...props }) {
  const Tag = `h${level}`;
  const text = node?.children?.map((c) => c.value || '').join('') || '';
  const dir = forceDir || detectDir(text);
  return (
    <Tag dir={dir} style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }} {...props}>
      {children}
    </Tag>
  );
}

function DirectionalList({ node, children, ...props }) {
  const dir = detectDir(nodeText(node));
  return (
    <ul dir={dir} style={{ direction: dir, textAlign: dir === 'rtl' ? 'right' : 'left' }} {...props}>
      {children}
    </ul>
  );
}

function DirectionalOrderedList({ node, children, ...props }) {
  const dir = detectDir(nodeText(node));
  return (
    <ol dir={dir} style={{ direction: dir, textAlign: dir === 'rtl' ? 'right' : 'left' }} {...props}>
      {children}
    </ol>
  );
}

// Raw HTML is allowed but filtered by an allow-list (no scripts, handlers, javascript: links).
// This view runs scripts, so the default id/name "user-content-" prefix stays on (DOM clobbering).
const sanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes['*'] || []), 'dir'],
    code: [...(defaultSchema.attributes.code || []), ['className', /^language-/]],
  },
};

export function MarkdownRenderer({ content, baseUrl, dirMode = 'auto' }) {
  const forceDir = dirMode === 'rtl' || dirMode === 'ltr' ? dirMode : null;

  const components = {
    p: (props) => <DirectionalParagraph forceDir={forceDir} {...props} />,
    h1: (props) => <DirectionalHeading level={1} forceDir={forceDir} {...props} />,
    h2: (props) => <DirectionalHeading level={2} forceDir={forceDir} {...props} />,
    h3: (props) => <DirectionalHeading level={3} forceDir={forceDir} {...props} />,
    h4: (props) => <DirectionalHeading level={4} forceDir={forceDir} {...props} />,
    h5: (props) => <DirectionalHeading level={5} forceDir={forceDir} {...props} />,
    h6: (props) => <DirectionalHeading level={6} forceDir={forceDir} {...props} />,
    ul: (props) => <DirectionalList {...props} />,
    ol: (props) => <DirectionalOrderedList {...props} />,
    img: ({ src, alt, ...props }) => (
      <img
        src={resolveImageSrc(src, baseUrl)}
        alt={alt || ''}
        style={{ maxWidth: '100%', borderRadius: 4 }}
        {...props}
      />
    ),
  };

  return (
    <Box
      sx={{
        fontFamily: 'inherit',
        fontSize: '1rem',
        lineHeight: 1.85,
        color: 'text.primary',
        wordBreak: 'break-word',

        'h1,h2,h3,h4,h5,h6': {
          fontWeight: 700,
          mt: 3,
          mb: 1.5,
          lineHeight: 1.4,
          color: 'text.primary',
        },
        h1: { fontSize: '1.875rem', borderBottom: '1px solid', borderColor: 'divider', pb: 1 },
        h2: { fontSize: '1.5rem', borderBottom: '1px solid', borderColor: 'divider', pb: 0.5 },
        h3: { fontSize: '1.25rem' },
        h4: { fontSize: '1.1rem' },

        p: { mb: 1.5, mt: 0 },

        a: {
          color: 'primary.main',
          textDecoration: 'underline',
          textUnderlineOffset: 2,
          '&:hover': { color: 'primary.dark' },
        },

        'code:not(pre code)': {
          px: 0.75,
          py: 0.2,
          borderRadius: 0.75,
          fontSize: '0.85em',
          fontFamily: '"Fira Code", "Courier New", monospace',
          bgcolor: 'grey.100',
          color: 'error.dark',
          border: '1px solid',
          borderColor: 'grey.200',
        },

        pre: {
          p: 2,
          borderRadius: 2,
          bgcolor: '#1e1e2e',
          color: '#cdd6f4',
          overflow: 'auto',
          fontSize: '0.85rem',
          lineHeight: 1.65,
          mb: 2,
          fontFamily: '"Fira Code", "Courier New", monospace',
          '& code': { bgcolor: 'transparent', color: 'inherit', border: 'none', p: 0 },
        },

        blockquote: {
          borderLeft: '3px solid',
          borderColor: 'primary.main',
          pl: 2,
          ml: 0,
          my: 2,
          color: 'text.secondary',
          fontStyle: 'italic',
          bgcolor: 'primary.lighter',
          py: 1,
          borderRadius: '0 8px 8px 0',
        },

        // Keep the column order defined by Markdown. The app theme is RTL,
        // but applying RTL to the table itself reverses cells into the next
        // column (especially visible in status/action tables).
        table: {
          width: '100%',
          borderCollapse: 'collapse',
          mb: 2,
          fontSize: '0.9rem',
          direction: 'ltr',
        },
        'th,td': {
          border: '1px solid',
          borderColor: 'divider',
          px: 1.5,
          py: 0.875,
          textAlign: 'right',
        },
        th: { bgcolor: 'grey.50', fontWeight: 600 },
        'tr:nth-of-type(even) td': { bgcolor: 'grey.50' },

        'ul,ol': { pl: 2.5, mb: 1.5 },
        li: { mb: 0.5, pl: 0.5 },

        hr: { border: 'none', borderTop: '1px solid', borderColor: 'divider', my: 3 },

        img: { maxWidth: '100%', borderRadius: 1, display: 'block', my: 1 },
      }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, sanitizeSchema], rehypeHighlight]}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </Box>
  );
}
