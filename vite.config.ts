import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
// lovable-tagger is optional; guard require to avoid dev startup failure if absent
let componentTagger: (() => any) | undefined;
try {
  // Only load in development and if not in CI
  if (process.env.NODE_ENV !== 'production' && !process.env.CI) {
    componentTagger = require('lovable-tagger').componentTagger;
  }
} catch (e) {
  componentTagger = undefined;
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    // Docker Desktop on Windows does not forward filesystem events into the container.
    watch: {
      usePolling: process.env.CHOKIDAR_USEPOLLING === "true",
    },
    proxy: {
      "/agent/ollama": {
        target: "http://127.0.0.1:11434",
        rewrite: (requestPath) => requestPath.replace(/^\/agent\/ollama/, ""),
      },
    },
  },
  plugins: [
    react(),
    mode === 'development' && componentTagger ? componentTagger() : undefined,
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    // Production optimizations
    minify: 'esbuild',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          // React core libraries - keep together to avoid circular deps
          // MUST be loaded first before any React-dependent libraries
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/react-router-dom/')) {
            return 'react-vendor';
          }
          
          // React Query - keep with React
          if (id.includes('node_modules/@tanstack/react-query')) {
            return 'react-vendor';
          }
          
          // Supabase - standalone
          if (id.includes('node_modules/@supabase/')) {
            return 'supabase-vendor';
          }
          
          // Mapbox - heavy library, only used in map page
          if (id.includes('node_modules/mapbox-gl/')) {
            return 'mapbox-vendor';
          }
          
          // TipTap - rich text editor, only used in story editing
          // Keep all tiptap packages together
          if (id.includes('node_modules/@tiptap/')) {
            return 'tiptap-vendor';
          }
          
          // XLSX - Excel library, only used in import/export
          if (id.includes('node_modules/xlsx/')) {
            return 'xlsx-vendor';
          }
          
          // Recharts - charting library
          if (id.includes('node_modules/recharts/')) {
            return 'recharts-vendor';
          }
          
          // Radix UI components - group all together
          if (id.includes('node_modules/@radix-ui/')) {
            return 'radix-vendor';
          }
          
          // Form libraries - keep together as they depend on each other
          if (id.includes('node_modules/react-hook-form/') || 
              id.includes('node_modules/@hookform/') ||
              id.includes('node_modules/zod/')) {
            return 'form-vendor';
          }
          
          // NOTE: ReactFlow (@xyflow/react) is NOT manually chunked
          // It will be bundled with the lazy-loaded FamilyTreeViewPage
          // This ensures React is loaded first before ReactFlow tries to use it
          // Let Vite handle ReactFlow chunking automatically to maintain proper dependencies
        },
      },
    },
    // Increase chunk size warning limit
    chunkSizeWarningLimit: 1000,
    // Note: Console statements are handled by logger utility
    // For additional removal, consider using vite-plugin-remove-console in production
  },
}));
