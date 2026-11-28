import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { VitePWA } from "vite-plugin-pwa";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // Unregister legacy Workbox service workers so deployments never leave stale index.html or chunk URLs
      selfDestroying: true,

      // ============================================
      // PWA Manifest (Desktop App Experience)
      // ============================================
      manifest: {
        name: "نظام السرايا الطبي — Saraya Medical ERP",
        short_name: "السرايا الطبي",
        description: "نظام إدارة المستشفيات والمنشآت الصحية — Enterprise Medical ERP",
        theme_color: "#0f172a",
        background_color: "#0f172a",
        display: "standalone",
        orientation: "any",
        start_url: "/",
        scope: "/",
        dir: "rtl",
        lang: "ar",
        categories: ["medical", "business", "productivity"],
        icons: [
          {
            src: "/icon-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/icon-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/icon-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },

      // ============================================
      // Development Options
      // ============================================
      devOptions: {
        enabled: false, // يُفعّل فقط عند الاختبار: enabled: true
      },
    }),
  ],
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) {
            return undefined;
          }

          if (
            id.includes("react/") || 
            id.includes("react-dom/") || 
            id.includes("react-router-dom") ||
            id.includes("zustand")
          ) {
            return "vendor-react";
          }

          if (id.includes("lucide-react") || id.includes("date-fns")) {
            return "vendor-ui";
          }

          if (id.includes("cornerstone-tools")) {
            return "vendor-dicom-tools";
          }

          if (
            id.includes("cornerstone-wado-image-loader") ||
            id.includes("dicom-parser")
          ) {
            return "vendor-dicom-loader";
          }

          if (
            id.includes("cornerstone-core") ||
            id.includes("cornerstone-math") ||
            id.includes("hammerjs")
          ) {
            return "vendor-dicom-core";
          }

          return undefined;
        },
      },
    },
  },
  // ✅ هذا الجزء الجديد لحل مشاكل مكتبات الأشعة
  optimizeDeps: {
    include: [
      "cornerstone-core",
      "cornerstone-tools",
      "cornerstone-math",
      "cornerstone-wado-image-loader",
      "dicom-parser",
      "hammerjs",
    ],
  },
  // حل مشكلة استخدام fs في المتصفح لبعض مكتبات DICOM القديمة
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      fs: "memfs",
    },
  },
  server: {
    proxy: {
      "/socket.io": {
        target: "http://localhost:3000",
        ws: true,
      },
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
        // rewrite: (path) => path.replace(/^\/api/, ""), // REMOVED: Backend expects /api prefix
      },
    },
  },
});


// import { defineConfig } from 'vite'
// import react from '@vitejs/plugin-react'   // لو مشروعك React
// import tailwindcss from '@tailwindcss/vite'
//
// // https://vitejs.dev/config/
// export default defineConfig({
//   plugins: [
//     react(),
//     tailwindcss(),
//   ],
// })
