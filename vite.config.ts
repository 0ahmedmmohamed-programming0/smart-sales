import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

const SMARTSALES_VITE_FIREBASE_DEFAULTS = {
  VITE_FIREBASE_API_KEY: 'AIzaSyAB9RFQEn7_ADbwYhMZ-wukr0Fi8xKqGnA',
  VITE_FIREBASE_AUTH_DOMAIN: 'smart-6caa7.firebaseapp.com',
  VITE_FIREBASE_DATABASE_URL: 'https://smart-6caa7-default-rtdb.firebaseio.com',
  VITE_FIREBASE_PROJECT_ID: 'smart-6caa7',
  VITE_FIREBASE_STORAGE_BUCKET: 'smart-6caa7.firebasestorage.app',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '1056689007484',
  VITE_FIREBASE_APP_ID: '1:1056689007484:web:3b0034d584db31920952f9',
  VITE_FIREBASE_MEASUREMENT_ID: 'G-JRVKSHMJFH',
  VITE_FIREBASE_DATABASE_ID: '(default)',
} as const;

export default defineConfig(({mode}) => {
  const loadedEnv = loadEnv(mode, process.cwd(), 'VITE_');
  const candidateProjectId = (
    loadedEnv.VITE_FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    ''
  ).trim();
  const ignoreLegacyEnv = candidateProjectId === 'ultra-calculus-01w5c';

  const resolveViteVar = (
    key: keyof typeof SMARTSALES_VITE_FIREBASE_DEFAULTS
  ) => {
    if (!ignoreLegacyEnv) {
      const fromEnv = (loadedEnv[key] || process.env[key] || '').trim();
      if (fromEnv) return JSON.stringify(fromEnv);
    }
    return JSON.stringify(SMARTSALES_VITE_FIREBASE_DEFAULTS[key]);
  };

  return {
    define: {
      'import.meta.env.VITE_FIREBASE_API_KEY': resolveViteVar('VITE_FIREBASE_API_KEY'),
      'import.meta.env.VITE_FIREBASE_AUTH_DOMAIN': resolveViteVar('VITE_FIREBASE_AUTH_DOMAIN'),
      'import.meta.env.VITE_FIREBASE_DATABASE_URL': resolveViteVar('VITE_FIREBASE_DATABASE_URL'),
      'import.meta.env.VITE_FIREBASE_PROJECT_ID': resolveViteVar('VITE_FIREBASE_PROJECT_ID'),
      'import.meta.env.VITE_FIREBASE_STORAGE_BUCKET': resolveViteVar('VITE_FIREBASE_STORAGE_BUCKET'),
      'import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID': resolveViteVar('VITE_FIREBASE_MESSAGING_SENDER_ID'),
      'import.meta.env.VITE_FIREBASE_APP_ID': resolveViteVar('VITE_FIREBASE_APP_ID'),
      'import.meta.env.VITE_FIREBASE_MEASUREMENT_ID': resolveViteVar('VITE_FIREBASE_MEASUREMENT_ID'),
      'import.meta.env.VITE_FIREBASE_DATABASE_ID': resolveViteVar('VITE_FIREBASE_DATABASE_ID'),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
