import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/view/',
  server: {
    host: '0.0.0.0',
    port: 3040,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
