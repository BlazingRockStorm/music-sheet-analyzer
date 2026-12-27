import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = `http://127.0.0.1:${process.env.PORT ?? 5174}`;

export default defineConfig({
  plugins: [react()],
  // OpenSheetMusicDisplay alone is ~1.3 MB; this app is served locally.
  build: { chunkSizeWarningLimit: 2000 },
  server: {
    port: 5173,
    proxy: { '/api': api, '/files': api },
  },
});
